<script lang="ts">
  import { onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { api } from "./lib/api";
  import * as store from "./lib/store";
  import {
    settings,
    view,
    tabs,
    activeTab,
    activeNote,
    notes,
    sortBy,
    activeFolder,
    toasts,
    compact,
    alwaysOnTop,
    listHidden,
  } from "./lib/store";
  import { sendEditorCommand } from "./lib/bus";
  import * as notepad from "./lib/notepad";
  import { shortcutKey } from "./lib/keys";
  import { sidebarPrefs, setSidebarCollapsed } from "./lib/sidebarPrefs";
  import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import Sidebar from "./components/Sidebar.svelte";
  import NoteList from "./components/NoteList.svelte";
  import Editor from "./components/Editor.svelte";
  import TasksView from "./components/TasksView.svelte";
  import FinanceView from "./components/FinanceView.svelte";
  import SnippetsView from "./components/SnippetsView.svelte";
  import WhiteboardView from "./components/WhiteboardView.svelte";
  import HtmlView from "./components/HtmlView.svelte";
  import NotepadView from "./components/NotepadView.svelte";
  import CodeLab from "./components/CodeLab.svelte";
  import SettingsView from "./components/SettingsView.svelte";
  import CommandPalette from "./components/CommandPalette.svelte";
  import HelpDialog from "./components/HelpDialog.svelte";
  import CalculatorDialog from "./components/CalculatorDialog.svelte";
  import UpdateCard from "./components/UpdateCard.svelte";
  import Icon from "./components/Icon.svelte";

  let paletteOpen = false;
  let helpOpen = false;
  let calcOpen = false;
  /** Which tab the calculator opens on. */
  let calcTab: "calc" | "money" = "calc";
  /** Always choose the tab explicitly: the money view leaves `calcTab` on
      "money", so a later Ctrl+Shift+C must not silently reopen that tab. */
  function openCalculator(tab: "calc" | "money" = "calc") {
    calcTab = tab;
    calcOpen = true;
  }
  let themeMedia: MediaQueryList | null = null;

  // ---- Ctrl launch: open the sticky notes directly -------------------------
  /** Whether the app was started with Ctrl held (Rust answers once). */
  let stickyRequest: Promise<boolean> = Promise.resolve(false);
  /** Resolves when the first sticky attempt is over (or was not requested). */
  let stickyAttemptDone: Promise<void> = Promise.resolve();
  let resolveStickyAttempt: (() => void) | null = null;
  let stickyWanted = false;
  /** True when only sticky windows are shown and the main window stays hidden. */
  let stickyOnly = false;

  /** Opens the saved sticky notes, or one for the last note (or a new note).
      Returns true when at least one sticky window is open. */
  async function enterStickyOnly(hideMain: boolean): Promise<boolean> {
    let opened = false;
    try {
      const ids = await api.listStickyNotes();
      for (const id of ids) {
        try {
          await api.openStickyNote(id);
          opened = true;
        } catch {
          /* one broken note must not stop the rest */
        }
      }
      if (!opened) {
        let target = $activeTab ?? $tabs[$tabs.length - 1]?.id ?? null;
        if (target === null) {
          const first = $notes[0];
          if (first) {
            await store.openNote(first.id, true);
            target = first.id;
          }
        }
        if (target === null) {
          const created = await store.createNote();
          target = created?.id ?? null;
        }
        if (target !== null) {
          await api.openStickyNote(target);
          opened = true;
        }
      }
    } catch {
      opened = false;
    }
    if (opened) {
      stickyOnly = true;
      if (hideMain) {
        try {
          await appWindow.hide();
        } catch {
          /* the window may already be hidden */
        }
      }
    }
    return opened;
  }

  // Drag-and-drop file support.
  let dragOver = false;

  let sidebarWidth = 246;
  let listWidth = 322;
  const UI_KEY = "noterust.ui";

  function loadUi() {
    try {
      const raw = localStorage.getItem(UI_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as Partial<{
        sidebarWidth: number;
        listWidth: number;
      }>;
      if (typeof saved.sidebarWidth === "number") sidebarWidth = clamp(saved.sidebarWidth, 200, 380);
      if (typeof saved.listWidth === "number") listWidth = clamp(saved.listWidth, 260, 520);
    } catch {
      /* ignore corrupt prefs */
    }
  }

  function saveUi() {
    localStorage.setItem(UI_KEY, JSON.stringify({ sidebarWidth, listWidth }));
  }

  function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
  }

  let resizing: "sidebar" | "list" | null = null;

  function startResize(kind: "sidebar" | "list", event: PointerEvent) {
    event.preventDefault();
    resizing = kind;
    const onMove = (move: PointerEvent) => {
      if (kind === "sidebar") {
        sidebarWidth = clamp(window.innerWidth - move.clientX, 200, 380);
      } else {
        const sidebar = document.querySelector(".sidebar");
        const right = sidebar ? sidebar.getBoundingClientRect().left : window.innerWidth;
        listWidth = clamp(right - move.clientX, 260, 520);
      }
    };
    const onUp = () => {
      resizing = null;
      document.body.classList.remove("col-resizing");
      window.removeEventListener("pointermove", onMove);
      saveUi();
    };
    document.body.classList.add("col-resizing");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  }

  function toggleSidebar() {
    setSidebarCollapsed(!$sidebarPrefs.collapsed);
  }

  // ---- Narrow windows belong to the open note -------------------------------
  /** Under this width the sidebar folds to its rail and the notes list steps
      aside, so the note keeps the room. Widening the window brings the user's
      own layout back. */
  const NARROW_WIDTH = 980;
  /** Marks a fold we made ourselves, so a wide restart can undo it. */
  const NARROW_FOLD_KEY = "noterust.narrowFold";
  let narrow: boolean | null = null;
  let foldedSidebar = false;
  let foldedList = false;

  function syncNarrowLayout() {
    const next = window.innerWidth < NARROW_WIDTH;
    if (next === narrow) return;
    narrow = next;
    if (next) {
      if (!$sidebarPrefs.collapsed) {
        foldedSidebar = true;
        setSidebarCollapsed(true);
      }
      if (!$listHidden) {
        foldedList = true;
        store.setListHidden(true);
      }
      markNarrowFold(foldedSidebar || foldedList);
      return;
    }
    if (foldedSidebar) {
      setSidebarCollapsed(false);
      foldedSidebar = false;
    }
    if (foldedList) {
      store.setListHidden(false);
      foldedList = false;
    }
    markNarrowFold(false);
  }

  function markNarrowFold(folded: boolean) {
    try {
      if (folded) localStorage.setItem(NARROW_FOLD_KEY, "1");
      else localStorage.removeItem(NARROW_FOLD_KEY);
    } catch {
      /* storage is optional */
    }
  }

  /** A fold left behind by an earlier narrow session is still ours: a wide
      start undoes it, a narrow one keeps it so widening can undo it later. */
  function adoptLeftoverFold() {
    let leftover = false;
    try {
      leftover = localStorage.getItem(NARROW_FOLD_KEY) === "1";
    } catch {
      return;
    }
    if (!leftover) return;
    if (window.innerWidth < NARROW_WIDTH) {
      foldedSidebar = true;
      foldedList = true;
      return;
    }
    markNarrowFold(false);
    setSidebarCollapsed(false);
    store.setListHidden(false);
  }

  // ---- Frameless window: the app draws its own title bar ----
  const appWindow = getCurrentWindow();
  let maximized = false;

  $: windowTitle = $activeNote?.title?.trim() || "NoteRust";

  function startWindowDrag(event: PointerEvent) {
    if (event.button !== 0) return;
    void appWindow.startDragging().catch(() => undefined);
  }

  async function toggleMaximize() {
    try {
      await appWindow.toggleMaximize();
      maximized = await appWindow.isMaximized();
    } catch {
      /* ignore unavailable window control */
    }
  }

  function minimizeWindow() {
    void appWindow.minimize().catch(() => undefined);
  }

  function closeWindow() {
    void appWindow.close().catch(() => undefined);
  }

  /** The last session ended as a sticky note, so the window-state plugin
      restores that small box; put the window back to a normal size first. */
  async function leaveStickyWindow() {
    try {
      await api.setCompactMode(false);
    } catch {
      /* nothing to restore, the window still has to be resized */
    }
    try {
      const width = Math.max(900, Math.min(1280, Math.round(window.screen.availWidth * 0.9)));
      const height = Math.max(560, Math.min(820, Math.round(window.screen.availHeight * 0.86)));
      await appWindow.setSize(new LogicalSize(width, height));
      await appWindow.center();
      maximized = await appWindow.isMaximized();
    } catch {
      /* ignore unavailable window control */
    }
  }

  function startWindowResize(direction: "North" | "South" | "East" | "West" | "NorthEast" | "NorthWest" | "SouthEast" | "SouthWest") {
    void appWindow.startResizeDragging(direction).catch(() => undefined);
  }

  $: theme = $settings["theme"] ?? "dark";
  $: fontFamily = $settings["font_family"] ?? "Cairo";
  $: fontSize = Number($settings["font_size"] ?? 16) || 16;
  $: fontStack =
    fontFamily === "Cairo"
      ? '"Cairo", "Segoe UI", "Noto Naskh Arabic", system-ui, sans-serif'
      : `"${fontFamily}", "Cairo", "Segoe UI", system-ui, sans-serif`;
  $: notesMode = $view === "notes" || $view === "trash";

  $: if (theme !== undefined && typeof document !== "undefined") applyTheme();

  function applyTheme() {
    const prefersDark = themeMedia?.matches ?? true;
    const resolved = theme === "system" ? (prefersDark ? "dark" : "light") : theme;
    document.documentElement.dataset.theme = resolved;
  }

  onMount(() => {
    loadUi();
    adoptLeftoverFold();
    syncNarrowLayout();
    window.addEventListener("resize", syncNarrowLayout);
    themeMedia = window.matchMedia("(prefers-color-scheme: dark)");
    themeMedia.addEventListener("change", applyTheme);
    // The window is created hidden, so nobody ever sees an unpainted black
    // frame: the first painted frame reveals it. A Ctrl launch keeps it
    // hidden and shows only the sticky notes instead.
    stickyAttemptDone = new Promise<void>((resolve) => (resolveStickyAttempt = resolve));
    stickyRequest = api.takeStickyRequest().catch(() => false);
    let revealed = false;
    const revealWindow = async () => {
      if (revealed) return;
      const wantSticky = await stickyRequest;
      if (wantSticky) {
        stickyWanted = true;
        await stickyAttemptDone;
        if (stickyOnly) {
          revealed = true;
          return;
        }
      }
      revealed = true;
      void api.uiReady("window").catch(() => undefined);
    };
    requestAnimationFrame(() => requestAnimationFrame(revealWindow));
    // A hidden window can stop animation frames, so the reveal never depends
    // on them alone.
    setTimeout(revealWindow, 250);
    void bootstrap();
    // Safety net: a slow or broken start must never leave the hidden window
    // without its sticky notes either.
    setTimeout(() => {
      if (!stickyOnly) resolveStickyAttempt?.();
    }, 3500);

    const unlisteners = [
      listen<number>("file-changed", (event) => store.fileChangeNotice.set(event.payload)),
      listen("open-files", () => void openPendingFiles()),
      listen<number>("open-note", (event) => {
        void store.setView("notes");
        void store.openNote(event.payload);
      }),
      listen("new-note", () => void store.createNote()),
      // Another launch with Ctrl held while the app was already running.
      listen("sticky-mode", () => void enterStickyOnly(true)),
    ];

    // Tauri v2 native drag-and-drop: receives real file paths from the OS.
    // This is the primary mechanism; HTML5 drag events below are a fallback
    // for environments where the Tauri handler is not available.
    let dropUnlisten: (() => void) | null = null;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "drop") {
          // A drop ends the drag, whether or not it carried file paths: the
          // HTML5 `drop` listener never runs for OS drops (the native handler
          // owns them), so leaving the flag on hid the app behind the drop
          // plate until a restart.
          dragOver = false;
          if (event.payload.paths.length > 0) {
            // The window may sit behind others while a file is dragged over it.
            void appWindow.unminimize().catch(() => undefined);
            void appWindow.setFocus().catch(() => undefined);
            void handleDroppedFiles(event.payload.paths);
          }
        } else if (event.payload.type === "enter" || event.payload.type === "over") {
          dragOver = true;
        } else if (event.payload.type === "leave") {
          dragOver = false;
        }
      })
      .then((fn) => (dropUnlisten = fn))
      .catch(() => {
        // Fallback to HTML5 drag-and-drop if the Tauri handler is not
        // supported (e.g. during development with a non-Tauri webview).
        dropUnlisten = null;
      });

    // Keep the HTML5 fallback listeners for development environments.
    // These are harmless when the Tauri handler is active because the
    // dataTransfer will not contain file paths on Windows for external drops.
    const onHtmlDragOver = (event: DragEvent) => handleDragOver(event);
    const onHtmlDragEnter = (event: DragEvent) => handleDragEnter(event);
    const onHtmlDragLeave = (event: DragEvent) => handleDragLeave(event);
    const onHtmlDrop = (event: DragEvent) => handleDrop(event);
    document.addEventListener("dragover", onHtmlDragOver);
    document.addEventListener("dragenter", onHtmlDragEnter);
    document.addEventListener("dragleave", onHtmlDragLeave);
    document.addEventListener("drop", onHtmlDrop);

    const onKeydown = (event: KeyboardEvent) => handleShortcut(event);
    window.addEventListener("keydown", onKeydown);

    const openCalc = () => openCalculator("calc");
    window.addEventListener("noterust:calc", openCalc);
    const openMoney = () => openCalculator("money");
    window.addEventListener("noterust:money", openMoney);
    window.addEventListener("contextmenu", onContextMenu);

    return () => {
      window.removeEventListener("keydown", onKeydown);
      window.removeEventListener("resize", syncNarrowLayout);
      window.removeEventListener("noterust:calc", openCalc);
      window.removeEventListener("noterust:money", openMoney);
      window.removeEventListener("contextmenu", onContextMenu);
      themeMedia?.removeEventListener("change", applyTheme);
      for (const pending of unlisteners) {
        void pending.then((unlisten) => unlisten());
      }
      dropUnlisten?.();
      document.removeEventListener("dragover", onHtmlDragOver);
      document.removeEventListener("dragenter", onHtmlDragEnter);
      document.removeEventListener("dragleave", onHtmlDragLeave);
      document.removeEventListener("drop", onHtmlDrop);
    };
  });

  /** The webview's own menu (Back/Refresh/Print) is never useful here; keep it
   *  only inside text fields where copy/paste matters. */
  function onContextMenu(event: MouseEvent) {
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName ?? "";
    if (tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable) return;
    event.preventDefault();
  }

  async function bootstrap() {
    // The settings only shape how the next paint looks, so the note data starts
    // loading in the same tick instead of waiting for them.
    const settingsReady = store.loadSettings().then(applyTheme);
    const wantSticky = await stickyRequest.catch(() => false);
    if (wantSticky) stickyWanted = true;

    const session = store.loadSession();
    if (session) {
      sortBy.set(session.sortBy ?? "updated");
      activeFolder.set(session.folderId ?? null);
      store.restoreView(session.view);
    }

    // The notes list loads while the session tabs are restored and while the
    // window is put back in place, so nothing waits for anything else.
    const listReady = store.refreshAll();

    const stickyAtExit = store.wasCompactAtExit();
    // A session closed in the small sticky mode opens in the same small mode.
    if (stickyAtExit) void store.restoreCompactSession();
    // Anything narrower than the normal minimum can only come from an older
    // session that ended small without the saved flag: put it back to normal.
    else if (window.innerWidth < 880) void leaveStickyWindow();
    if (!wantSticky) void store.reopenStickyNotes();

    if (session?.tabs?.length) {
      // Every tab is restored in one batch: waiting for each note in turn added
      // a full round trip per tab to every start.
      await Promise.all(session.tabs.map((id) => store.openNote(id, true)));
      if (session.activeTab !== null && session.tabs.includes(session.activeTab)) {
        activeTab.set(session.activeTab);
        // The note is already in the tab list, so it does not need a second read.
        store.updateWindowTitle($tabs.find((item) => item.id === session.activeTab) ?? null);
        // The list may have saved its own snapshot after the tabs arrived.
        store.saveSession();
      }
    }

    await listReady;
    if (wantSticky) {
      // Sticky-only launch: skip the main window and show the sticky notes.
      try {
        await enterStickyOnly(false);
      } finally {
        resolveStickyAttempt?.();
      }
    } else {
      resolveStickyAttempt?.();
    }
    const pendingNote = await api.takePendingNote().catch(() => null);
    if (pendingNote !== null) {
      await store.setView("notes");
      await store.openNote(pendingNote);
    }
    void api.uiReady("notes").catch(() => undefined);
    // The notepad extension setting decides where a launched file goes.
    await settingsReady.catch(() => undefined);
    await notepad.refreshNotepadFiles();
    await openPendingFiles();
    void appWindow
      .isMaximized()
      .then((value) => (maximized = value))
      .catch(() => undefined);
  }

  async function openPendingFiles() {
    try {
      const files = await api.openStartupFiles();
      let opened = 0;
      for (const file of files) {
        // One unreadable file must not stop the rest of the batch.
        if (await openExternalFile(file)) opened += 1;
      }
      if (opened > 0) await store.refreshAll();
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  function isTypingTarget(target: EventTarget | null): boolean {
    const element = target as HTMLElement | null;
    if (!element) return false;
    return (
      element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.isContentEditable
    );
  }

  function handleShortcut(event: KeyboardEvent) {
    const ctrl = event.ctrlKey || event.metaKey;
    const key = shortcutKey(event);

    if (event.key === "F1") {
      event.preventDefault();
      helpOpen = true;
      return;
    }
    if (ctrl && event.shiftKey && key === "t") {
      event.preventDefault();
      void store.setAlwaysOnTop(!$alwaysOnTop);
      return;
    }
    if (ctrl && event.shiftKey && key === "m") {
      event.preventDefault();
      void store.setCompact(!$compact);
      return;
    }
    if (event.key === "Escape" && $compact) {
      event.preventDefault();
      void store.setCompact(false);
      return;
    }
    if (ctrl && key === "b") {
      event.preventDefault();
      toggleSidebar();
      return;
    }
    if (ctrl && ["1", "2", "3", "4", "5", "6", "7"].includes(key) && !event.shiftKey) {
      event.preventDefault();
      void store.setView(
        (["notes", "tasks", "finance", "snippets", "board", "html", "code"] as const)[
          Number(key) - 1
        ],
      );
      return;
    }
    if (ctrl && event.shiftKey && key === "f") {
      event.preventDefault();
      void store.setView("notes");
      // The notes list has no search field of its own: the palette searches it.
      paletteOpen = true;
      return;
    }
    if (ctrl && key === "p") {
      event.preventDefault();
      paletteOpen = true;
      return;
    }
    if (ctrl && event.shiftKey && key === "n") {
      event.preventDefault();
      window.dispatchEvent(new CustomEvent("noterust:new-folder"));
      return;
    }
    if (ctrl && event.shiftKey && key === "l") {
      event.preventDefault();
      if (notesMode) store.toggleListHidden();
      return;
    }
    if (ctrl && event.shiftKey && key === "c") {
      event.preventDefault();
      openCalculator("calc");
      return;
    }
    if (ctrl && key === "n") {
      event.preventDefault();
      if ($view === "notepad") notepad.newNotepadTab();
      else void store.createNote();
      return;
    }
    if (ctrl && key === "o") {
      event.preventDefault();
      void openFile();
      return;
    }
    if (ctrl && key === ",") {
      event.preventDefault();
      void store.setView("settings");
      return;
    }
    if (ctrl && key === "w") {
      event.preventDefault();
      if ($view === "notepad") notepad.closeActiveNotepadTab();
      else if ($activeTab !== null) void store.closeTab($activeTab);
      return;
    }
    if (ctrl && key === "tab") {
      event.preventDefault();
      if ($view === "notepad") notepad.cycleNotepadTab(event.shiftKey ? -1 : 1);
      else cycleTab(event.shiftKey ? -1 : 1);
      return;
    }
    if (ctrl && key === "s") {
      event.preventDefault();
      if ($view === "notepad") void notepad.saveActive(event.shiftKey);
      else sendEditorCommand(event.shiftKey ? "save-as" : "save");
      return;
    }
    if (ctrl && key === "e" && notesMode) {
      event.preventDefault();
      sendEditorCommand("toggle-preview");
      return;
    }
    if (ctrl && key === "f") {
      event.preventDefault();
      sendEditorCommand("find");
      return;
    }
    if (ctrl && key === "h") {
      event.preventDefault();
      sendEditorCommand("replace");
      return;
    }
    if (ctrl && key === "g") {
      event.preventDefault();
      sendEditorCommand("go-to-line");
      return;
    }
    if (ctrl && key === "d" && isTypingTarget(event.target)) {
      event.preventDefault();
      sendEditorCommand("duplicate-line");
      return;
    }
    if (event.key === "F5") {
      event.preventDefault();
      sendEditorCommand("insert-date");
      return;
    }
    if (event.key === "Delete" && !isTypingTarget(event.target) && $activeTab !== null) {
      event.preventDefault();
      void removeActiveNote();
      return;
    }
    if (event.key === "Escape") {
      if (calcOpen) {
        calcOpen = false;
        return;
      }
      paletteOpen = false;
      helpOpen = false;
      if ($view !== "notes" && $view !== "trash") void store.setView("notes");
    }
  }

  async function removeActiveNote() {
    const note = $activeNote;
    if (!note) return;
    try {
      await api.deleteNote(note.id);
      await store.removeNoteFromUi(note.id);
      store.toast("نُقلت إلى سلة المحذوفات", "ok", {
        label: "تراجع",
        run: () => {
          void api
            .restoreNote(note.id)
            .then(async () => {
              await store.refreshAll();
              store.toast("تم الاسترجاع");
            })
            .catch((error) => store.toast(store.errorMessage(error), "error"));
        },
      });
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  function cycleTab(direction: number) {
    const list = $tabs;
    if (list.length < 2) return;
    const index = list.findIndex((note) => note.id === $activeTab);
    const next = (index + direction + list.length) % list.length;
    activeTab.set(list[next].id);
    store.updateWindowTitle(list[next]);
    store.saveSession();
  }

  async function openFile() {
    try {
      const path = await api.pickFilePath();
      if (!path) return;
      const opened = await openExternalFile(path);
      if (opened && !notepad.opensInNotepad(path)) await store.refreshAll();
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  // ---- Drag-and-drop file handling ----

  /** Windows paths compare case-insensitively and may use either slash. */
  function samePath(left: string, right: string): boolean {
    const norm = (value: string) =>
      value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    return norm(left) === norm(right);
  }

  function fileName(path: string): string {
    return path.split(/[\\/]/).pop() || path;
  }

  /**
   * Opens a file from disk in a tab bound to its path. This is the one way
   * files enter the app, so "Open with NoteRust", the file dialog and a
   * drag-and-drop all behave exactly the same.
   */
  async function openExternalFile(path: string): Promise<boolean> {
    // Plain text files go to the Notepad view; other files stay in Notes.
    if (notepad.opensInNotepad(path)) {
      return await notepad.openNotepadPath(path);
    }
    try {
      if ($view === "notepad") await store.setView("notes");
      const opened = await api.openPath(path);
      // The same file must never open twice: focus the tab that holds it.
      const existing = $tabs.find(
        (item) => item.sourcePath && samePath(item.sourcePath, opened.path),
      );
      if (existing) {
        store.activeTab.set(existing.id);
        store.updateWindowTitle(existing);
        // Pick up any change that happened on disk since the tab opened.
        try {
          await api.reloadExternalFile(existing.id);
          const note = await api.getNote(existing.id);
          store.updateTab(note);
        } catch {
          /* the file may have been moved; the tab stays as it is */
        }
      } else {
        await store.openNote(opened.noteId);
      }
      if (opened.truncated) {
        store.toast("الملف كبير جداً — حُمّل جزء منه فقط وقد يُمنع الحفظ.", "error");
      }
      return true;
    } catch (error) {
      const message = store.errorMessage(error);
      if (message.includes("ليس ملفاً نصياً")) {
        store.toast(`نوع الملف غير مدعوم: ${fileName(path)}`, "error");
      } else {
        store.toast(`تعذر فتح ${fileName(path)} — ${message}`, "error");
      }
      return false;
    }
  }

  // HTML5 drag-and-drop fallback handlers (used only when the Tauri
  // onDragDropEvent handler is not available, e.g. in a browser dev server).
  // On Windows with WebView2, file paths are not exposed through the
  // DataTransfer API for external drops, so this is purely for visual feedback
  // in that case.
  function handleDragOver(event: DragEvent) {
    if (!event.dataTransfer) return;
    if (event.dataTransfer.types.includes("text/noterust-note")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    dragOver = true;
  }

  function handleDragEnter(event: DragEvent) {
    if (!event.dataTransfer) return;
    if (event.dataTransfer.types.includes("text/noterust-note")) return;
    event.preventDefault();
    dragOver = true;
  }

  function handleDragLeave(event: DragEvent) {
    if (event.relatedTarget === null || event.relatedTarget === document.body) {
      dragOver = false;
    }
  }

  function handleDrop(event: DragEvent) {
    dragOver = false;
    if (!event.dataTransfer) return;
    event.preventDefault();

    // Internal note/tabs drag should keep their own handling.
    if (event.dataTransfer.types.includes("text/noterust-note")) return;

    // On Windows with WebView2, file paths are not exposed through the
    // DataTransfer API for external drops. The Tauri onDragDropEvent
    // handler (registered above) will process these files. If we reach
    // here without the Tauri handler, just show a message.
    const items = event.dataTransfer.items;
    if (items) {
      for (const item of Array.from(items)) {
        if (item.kind === "file") {
          // Plain browser only (Tauri owns OS drops): hand the file straight
          // to the whiteboard so a dropped picture lands on the board.
          if ($view === "board" && item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (file) window.dispatchEvent(new CustomEvent("noterust:board-image-file", { detail: file }));
            return;
          }
          // File detected but path not available via HTML5 API on Windows.
          // The Tauri handler will have already processed it.
          return;
        }
      }
    }
  }

  const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"]);

  function isImagePath(path: string): boolean {
    const dot = path.lastIndexOf(".");
    return dot > 0 && IMAGE_EXTENSIONS.has(path.slice(dot + 1).toLowerCase());
  }

  /** A dropped picture belongs inside the open note, not in a tab of its own. */
  async function attachDroppedImage(path: string): Promise<void> {
    if ($view === "board") {
      try {
        const name = await api.importAttachment(path);
        window.dispatchEvent(new CustomEvent("noterust:board-image", { detail: name }));
      } catch (error) {
        store.toast(store.errorMessage(error), "error");
      }
      return;
    }
    if (!$activeTab || $view !== "notes") {
      store.toast("افتح ملاحظة أولاً لإضافة الصورة", "error");
      return;
    }
    try {
      const name = await api.importAttachment(path);
      window.dispatchEvent(new CustomEvent("noterust:attach-image", { detail: name }));
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  let lastDropKey = "";
  let lastDropAt = 0;

  /** Windows reports one drop twice; the same batch must not count twice. */
  function isRepeatedDrop(paths: string[]): boolean {
    const key = paths.join("|");
    const now = Date.now();
    if (key === lastDropKey && now - lastDropAt < 1500) return true;
    lastDropKey = key;
    lastDropAt = now;
    return false;
  }

  /** Opens every dropped file, one tab each, exactly like "Open with", and
      adds dropped pictures to the note that is open. */
  async function handleDroppedFiles(paths: string[]) {
    if (paths.length === 0) return;
    if (isRepeatedDrop(paths)) return;
    let opened = 0;
    for (const path of paths) {
      if (isImagePath(path)) {
        await attachDroppedImage(path);
      } else if (await openExternalFile(path)) {
        opened += 1;
      }
    }
    if (opened > 0) {
      await store.refreshAll();
    }
  }
</script>

<div
  class="shell"
  class:drag-over={dragOver}
  on:dragover|preventDefault={handleDragOver}
  on:dragenter={handleDragEnter}
  on:dragleave={handleDragLeave}
  on:drop={handleDrop}
>
  <div class="drop-plate" aria-hidden="true">
    <span><Icon name="importIcon" size={18} /> أفلت الملف هنا للفتح، أو صورة لإضافتها</span>
  </div>
  {#if !$compact}
    <header
      class="titlebar"
      on:pointerdown={startWindowDrag}
      on:dblclick={() => void toggleMaximize()}
    >
      <span class="tb-logo">N</span>
      <span class="tb-title">{windowTitle}</span>
      <div class="tb-actions" on:pointerdown|stopPropagation>
        <button
          class="tb-btn"
          title="ملاحظة صغيرة جديدة (استيكي)"
          aria-label="ملاحظة صغيرة جديدة"
          on:click={() => void store.createStickyNote()}
        >
          <Icon name="notes" size={14} />
        </button>
        <button class="tb-btn" title="تصغير" aria-label="تصغير" on:click={minimizeWindow}>
          <Icon name="minimize" size={14} />
        </button>
        <button
          class="tb-btn"
          title={maximized ? "استعادة" : "تكبير"}
          aria-label={maximized ? "استعادة" : "تكبير"}
          on:click={() => void toggleMaximize()}
        >
          <Icon name={maximized ? "restore" : "maximize"} size={14} />
        </button>
        <button class="tb-btn close" title="إغلاق" aria-label="إغلاق" on:click={closeWindow}>
          <Icon name="close" size={14} />
        </button>
      </div>
    </header>
  {/if}

<div
  class="app"
  class:notes-mode={notesMode}
  class:compact={$compact}
  class:sidebar-collapsed={$sidebarPrefs.collapsed}
  class:list-hidden={$listHidden}
  style="--sidebar-w:{$sidebarPrefs.collapsed ? 64 : sidebarWidth}px; --list-w:{listWidth}px; --font-size:{fontSize}px; --font-family:{fontStack}"
>
  {#if !$compact}
    <Sidebar />
    {#if !$sidebarPrefs.collapsed}
      <div
        class="resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="تغيير عرض الشريط الجانبي"
        class:dragging={resizing === "sidebar"}
        on:pointerdown={(event) => startResize("sidebar", event)}
      ></div>
    {:else}
      <div class="rail-gap"></div>
    {/if}
  {/if}

  {#if notesMode && $compact}
    <div class="compact-wrap">
      <div role="presentation" class="compact-bar" on:pointerdown={startWindowDrag}>
        <span>وضع الملاحظة البسيطة</span>
        <div class="compact-actions" on:pointerdown|stopPropagation>
          <button title="رجوع للنافذة الكاملة (Esc)" on:click={() => void store.setCompact(false)}>
            ⤢ رجوع
          </button>
          <button
            class="compact-icon"
            title={maximized ? "استعادة" : "تكبير"}
            aria-label={maximized ? "استعادة" : "تكبير"}
            on:click={() => void toggleMaximize()}
          >
            <Icon name={maximized ? "restore" : "maximize"} size={12} />
          </button>
          <button class="compact-icon close" title="إغلاق" aria-label="إغلاق" on:click={closeWindow}>
            <Icon name="close" size={12} />
          </button>
        </div>
      </div>
      <Editor />
    </div>
  {:else if notesMode}
    {#if !$listHidden}
      <NoteList />
      <div
        class="resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="تغيير عرض قائمة الملاحظات"
        class:dragging={resizing === "list"}
        on:pointerdown={(event) => startResize("list", event)}
      ></div>
    {/if}
    <Editor />
    {#if $listHidden}
      <!-- The hidden list takes no space: this button floats over the editor. -->
      <button
        class="list-restore"
        title="إظهار قائمة الملاحظات (Ctrl+Shift+L)"
        aria-label="إظهار قائمة الملاحظات"
        on:click={() => store.setListHidden(false)}
      >
        <Icon name="sidebar" size={16} />
      </button>
    {/if}
  {:else if $view === "tasks"}
    <TasksView />
  {:else if $view === "finance"}
    <FinanceView />
  {:else if $view === "snippets"}
    <SnippetsView />
  {:else if $view === "board"}
    <WhiteboardView />
  {:else if $view === "html"}
    <HtmlView />
  {:else if $view === "code"}
    <CodeLab />
  {:else if $view === "notepad"}
    <NotepadView />
  {:else if $view === "settings"}
    <SettingsView />
  {/if}
</div>

  {#if !$compact}
    <!-- Frameless windows lose the native resize border, so the edges are
         hot zones that start the same native resize drag. -->
    <div role="presentation" class="rz n" on:pointerdown={() => startWindowResize("North")}></div>
    <div role="presentation" class="rz s" on:pointerdown={() => startWindowResize("South")}></div>
    <div role="presentation" class="rz e" on:pointerdown={() => startWindowResize("East")}></div>
    <div role="presentation" class="rz w" on:pointerdown={() => startWindowResize("West")}></div>
    <div role="presentation" class="rz ne" on:pointerdown={() => startWindowResize("NorthEast")}></div>
    <div role="presentation" class="rz nw" on:pointerdown={() => startWindowResize("NorthWest")}></div>
    <div role="presentation" class="rz se" on:pointerdown={() => startWindowResize("SouthEast")}></div>
    <div role="presentation" class="rz sw" on:pointerdown={() => startWindowResize("SouthWest")}></div>
  {/if}
</div>

{#if paletteOpen}
  <CommandPalette
    on:close={() => (paletteOpen = false)}
    on:openFile={() => {
      paletteOpen = false;
      void openFile();
    }}
    on:newFolder={() => {
      paletteOpen = false;
      window.dispatchEvent(new CustomEvent("noterust:new-folder"));
    }}
    on:help={() => {
      paletteOpen = false;
      helpOpen = true;
    }}
  />
{/if}

{#if helpOpen}
  <HelpDialog on:close={() => (helpOpen = false)} />
{/if}

{#if calcOpen}
  <CalculatorDialog initialTab={calcTab} on:close={() => (calcOpen = false)} />
{/if}

<UpdateCard />

<div class="toasts">
  {#each $toasts as item (item.id)}
    <div class="toast" class:error={item.kind === "error"}>
      <span>{item.text}</span>
      {#if item.action}
        <button
          class="toast-action"
          on:click={() => {
            item.action?.run();
            store.dismissToast(item.id);
          }}
          >{item.action.label}</button
        >
      {/if}
    </div>
  {/each}
</div>

<style>
  .app {
    display: grid;
    grid-template-columns: var(--sidebar-w) 6px var(--list-w) 6px 1fr;
    grid-template-rows: 100%;
    height: 100vh;
    overflow: hidden;
    background: var(--bg);
    font-family: var(--font-family);
    font-size: var(--font-size);
  }

  .app:not(.notes-mode) {
    grid-template-columns: var(--sidebar-w) 6px 0 0 1fr;
  }

  /* The notes list is hidden: its columns collapse to zero and the editor
     takes the whole width. */
  .app.list-hidden {
    grid-template-columns: var(--sidebar-w) 6px 0 0 1fr;
  }

  /* Only the note editor is a direct child of the grid: a nested pane with the
     same class (the HTML lab) must keep its own column. */
  .app.list-hidden > :global(.editor-pane) {
    grid-column: 5;
  }

  .app {
    position: relative;
  }

  .list-restore {
    position: absolute;
    inset-inline-start: calc(var(--sidebar-w) + 16px);
    bottom: 42px;
    z-index: 6;
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg-elevated);
    color: var(--text-muted);
    box-shadow: var(--shadow);
  }

  .list-restore:hover {
    color: var(--accent);
    border-color: var(--accent);
  }

  /* One row only: every pane stays beside the sidebar instead of wrapping below it. */
  .app > :global(*) {
    grid-row: 1;
    min-height: 0;
  }

  /* Small sticky-note mode: one column, only the open note. */
  .app.compact {
    grid-template-columns: 1fr;
  }

  .app.compact > :global(*) {
    grid-column: 1;
  }

  /* ---- Frameless shell: custom title bar + resize hot zones ---- */
  .shell {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
    background: var(--bg);
  }

  .shell > .app {
    flex: 1;
    height: auto;
    min-height: 0;
    grid-template-rows: minmax(0, 1fr);
  }

  .titlebar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 9px;
    height: 36px;
    padding: 0 12px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated);
    user-select: none;
  }

  .tb-logo {
    width: 22px;
    height: 22px;
    border-radius: 6px;
    background: var(--accent);
    color: var(--accent-text);
    font-size: 0.72em;
    font-weight: 700;
    display: grid;
    place-items: center;
    flex-shrink: 0;
  }

  .tb-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.8em;
    color: var(--text-muted);
  }

  .tb-actions {
    display: flex;
    align-items: stretch;
    align-self: stretch;
    margin-right: 8px;
  }

  .tb-btn {
    width: 44px;
    display: grid;
    place-items: center;
    border-radius: 0;
    color: var(--text-muted);
    background: transparent;
  }

  .tb-btn:hover {
    background: var(--bg-hover);
    color: var(--text);
  }

  .tb-btn.close:hover {
    background: #e81123;
    color: #fff;
  }

  .rz {
    position: absolute;
    z-index: 30;
  }

  .rz.n,
  .rz.s {
    left: 8px;
    right: 8px;
    height: 5px;
  }

  .rz.n {
    top: 0;
    cursor: ns-resize;
  }

  .rz.s {
    bottom: 0;
    cursor: ns-resize;
  }

  .rz.e,
  .rz.w {
    top: 8px;
    bottom: 8px;
    width: 5px;
  }

  .rz.e {
    right: 0;
    cursor: ew-resize;
  }

  .rz.w {
    left: 0;
    cursor: ew-resize;
  }

  .rz.ne,
  .rz.nw,
  .rz.se,
  .rz.sw {
    width: 10px;
    height: 10px;
  }

  .rz.ne {
    top: 0;
    right: 0;
    cursor: nesw-resize;
  }

  .rz.nw {
    top: 0;
    left: 0;
    cursor: nwse-resize;
  }

  .rz.se {
    bottom: 0;
    right: 0;
    cursor: nwse-resize;
  }

  .rz.sw {
    bottom: 0;
    left: 0;
    cursor: nesw-resize;
  }

  .compact-wrap {
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
  }

  .compact-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 3px 10px;
    background: var(--bg-elevated);
    border-bottom: 1px solid var(--border);
    color: var(--text-muted);
    font-size: 0.74em;
    flex: 0 0 auto;
  }

  .compact-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .compact-bar button {
    background: transparent;
    border: 1px solid var(--border);
    color: var(--text-muted);
    border-radius: 999px;
    padding: 1px 10px;
    font-family: inherit;
    font-size: 1em;
    cursor: pointer;
  }

  /* Restore/maximize and close sit beside the pill, at the same size. */
  .compact-bar button.compact-icon {
    width: 22px;
    height: 20px;
    padding: 0;
    display: grid;
    place-items: center;
    border-radius: 6px;
  }

  .compact-bar button.compact-icon.close:hover {
    background: #e81123;
    border-color: #e81123;
    color: #ffffff;
  }

  .compact-bar button:hover {
    color: var(--text);
    border-color: var(--accent);
  }

  .compact-wrap > :global(.editor-pane) {
    flex: 1;
    min-height: 0;
  }


  .resizer {
    cursor: col-resize;
    background: transparent;
    position: relative;
    z-index: 5;
    touch-action: none;
  }

  .resizer::after {
    content: "";
    position: absolute;
    inset: 0 2px;
    border-radius: 2px;
    background: transparent;
    transition: background 120ms ease;
  }

  .resizer:hover::after,
  .resizer.dragging::after {
    background: var(--accent);
  }

  .rail,
  .rail-gap {
    background: var(--bg-elevated);
  }

  .sidebar-reopen {
    position: fixed;
    top: 8px;
    left: 8px;
    z-index: 50;
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border-radius: 8px;
    background: var(--bg-raised);
    border: 1px solid var(--border);
    color: var(--text-muted);
  }

  .sidebar-reopen:hover {
    color: var(--accent);
    border-color: var(--accent);
  }

  .toasts {
    position: fixed;
    bottom: 46px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    gap: 8px;
    z-index: 90;
    pointer-events: none;
  }

  .toast {
    display: flex;
    align-items: center;
    gap: 12px;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-inline-start: 3px solid var(--accent);
    color: var(--text);
    padding: 9px 16px;
    border-radius: var(--radius-sm);
    box-shadow: var(--shadow);
    font-size: 0.9em;
    max-width: 70vw;
    pointer-events: auto;
  }

  .toast.error {
    border-inline-start-color: var(--danger);
  }

  .toast-action {
    color: var(--accent);
    font-size: 0.92em;
    font-weight: 600;
    white-space: nowrap;
  }

  .toast-action:hover {
    text-decoration: underline;
  }

  :global(body.col-resizing) {
    cursor: col-resize;
    user-select: none;
  }

  /* Drag-and-drop file drop overlay. */
  .shell.drag-over {
    background: rgba(232, 184, 48, 0.06);
  }

  .shell.drag-over::before {
    content: "";
    position: absolute;
    inset: 0;
    border: 3px dashed var(--accent);
    border-radius: 6px;
    pointer-events: none;
    z-index: 50;
    opacity: 0.85;
  }

  .shell.drag-over::after {
    content: "";
    position: absolute;
    inset: 0;
    background: rgba(0, 0, 0, 0.35);
    pointer-events: none;
    z-index: 51;
  }

  /* The hint sits on its own plate so it reads over any picture. */
  .drop-plate {
    display: none;
    position: absolute;
    inset: 0;
    place-items: center;
    pointer-events: none;
    z-index: 52;
  }

  .shell.drag-over .drop-plate {
    display: grid;
  }

  .drop-plate span {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 22px;
    border-radius: 12px;
    background: var(--bg-elevated);
    border: 1px solid var(--accent);
    box-shadow: var(--shadow);
    color: var(--accent);
    font-size: 1.05em;
    font-weight: 600;
  }
</style>
