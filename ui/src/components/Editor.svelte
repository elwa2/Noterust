<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { api } from "../lib/api";
  import * as store from "../lib/store";
  import {
    activeNote,
    activeTab,
    tabs,
    folders,
    saveStatus,
    lastSavedAt,
    settings,
    fileChangeNotice,
    alwaysOnTop,
    compact,
  } from "../lib/store";
  import { arabicDateTime, NOUNS, plural } from "../lib/format";
  import {
    renderMarkdown,
    setImageOptions,
    removeImageAt,
    restoreImageAt,
    attachmentName,
    imageTransform,
  } from "../lib/markdown";
  import type { RemovedImage } from "../lib/markdown";
  import { escapeText, htmlToMarkdown } from "../lib/htmlToMarkdown";
  import { clipboardLink, markdownLink, siteName } from "../lib/links";
  import { shortcutKey } from "../lib/keys";
  import { TextHistory } from "../lib/editorHistory";
  import { clearDraft, loadDraft, saveDraft } from "../lib/editorDraft";
  import { multiDelete, multiInsert, normalizeCursors } from "../lib/multiCursor";
  import type { MultiCursorResult } from "../lib/multiCursor";
  import { repairMojibake } from "../lib/mojibake";
  import { previewFrameUrl } from "../lib/preview";
  import { editorCommand } from "../lib/bus";
  import type { EditorCommand } from "../lib/bus";
  import type { Note } from "../lib/types";
  import StatusBar from "./StatusBar.svelte";
  import FindReplace from "./FindReplace.svelte";
  import SlashMenu from "./SlashMenu.svelte";
  import LockDialog from "./LockDialog.svelte";
  import VersionHistory from "./VersionHistory.svelte";
  import Modal from "./Modal.svelte";
  import Icon from "./Icon.svelte";

  let note: Note | null = null;
  let content = "";
  let loadedKey = "";
  /** The note `content` currently belongs to, used to flush edits on tab switches. */
  let loadedNote: Note | null = null;
  let dirty = false;
  /** Grows on every edit so a slow save cannot mark newer text as saved. */
  let saveRevision = 0;
  let textarea: HTMLTextAreaElement | null = null;
  /** Caret and scroll of the textarea, so minimizing the window and coming
      back never sends the cursor to the start of the note. */
  let savedCaret: {
    id: number | null;
    start: number;
    end: number;
    scrollTop: number;
    value: string;
  } | null = null;
  let restoreCaretOnFocus = false;
  let lastPointerAt = 0;

  /** Undo/redo engine shared by both editor modes. */
  const history = new TextHistory();
  const EDIT_PAIRS: Record<string, string> = {
    "(": ")",
    "[": "]",
    "{": "}",
    '"': '"',
    "'": "'",
    "«": "»",
    "`": "`",
  };
  const AUTO_MARKERS = new Set(["*", "_"]);
  const CLOSING_KEYS = new Set([")", "]", "}", '"', "'", "»", "`"]);

  /** Session passwords for notes unlocked during this run. */
  let passwords: Record<number, string> = {};

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let listTimer: ReturnType<typeof setTimeout> | undefined;
  let draftTimer: ReturnType<typeof setTimeout> | undefined;
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  let composing = false;
  let extraCursors: number[] = [];
  let cursorMarks: { left: number; top: number; height: number }[] = [];
  let cursorMirror: HTMLDivElement | null = null;
  let findMirror: HTMLDivElement | null = null;
  let rawFindMarks: { left: number; top: number; width: number; height: number; current: boolean }[] = [];
  let sourcePeek = "";
  let rawScrollLeft = 0;
  let rawScrollTop = 0;
  let findMarksTimer: ReturnType<typeof setTimeout> | undefined;
  let clickPrimary: number | null = null;

  let findOpen = false;
  let showReplace = false;
  let findText = "";
  let replaceText = "";
  let useRegex = false;
  let caseSensitive = false;
  let findError = "";
  let matches: { start: number; end: number }[] = [];
  let findCurrent = -1;
  let previewRevision = 0;

  let slashOpen = false;
  let slashQuery = "";
  let slashPos = { top: 12, left: 24 };

  let wikiOpen = false;
  let wikiQuery = "";
  let wikiItems: { id: number; title: string }[] = [];
  let wikiIndex = 0;
  let wikiPos = { top: 12, left: 24 };
  let wikiCache: { id: number; title: string }[] | null = null;
  let backlinksOpen = false;
  let backlinksLoading = false;
  let backlinks: { id: number; title: string }[] = [];

  let gotoOpen = false;
  let gotoValue = "";

  let moreOpen = false;
  let formatOpen = false;
  /** Rendered Markdown preview instead of the raw textarea. */
  const PREVIEW_KEY = "noterust.preview";
  /** The formatting toolbar can be opened or closed; the choice is remembered. */
  const FORMAT_BAR_KEY = "noterust.formatbar";
  let formatBar = readFormatBar();
  let emojiOpen = false;
  /** Emojis offered by the toolbar's emoji button. */
  const EMOJIS = [
    "😀", "😄", "😉", "😍", "🤔", "👍", "👌", "🙏",
    "🔥", "✅", "❌", "⚠️", "💡", "📌", "⭐", "❤️",
    "📷", "🎉", "🚀", "📝", "⏰", "💰", "🔗", "📎",
  ];
  /** The app opens in the mode the last session was left in. */
  let preview = readPreviewChoice();
  /** Rendered preview HTML; refreshed only when the user is not editing it. */
  let previewHtml = "";
  /** True while the caret is inside the editable preview. */
  let readerEditing = false;
  /** Hides the chrome and keeps the current line in the middle of the screen. */
  let focusMode = false;
  /** Plain text currently selected in the active editor pane. */
  let selectedText = "";
  let colorOpen = false;
  /** Pasted images, loaded from disk as `data:` URLs for the preview. */
  let imageAssets: Record<string, string> = {};
  /** The manual title field is hidden by default; it is shown on demand. */
  let titleOpen = false;
  let titleInput: HTMLInputElement | null = null;
  /** True for the single paste that follows Ctrl+Shift+V: it keeps bare text. */
  let plainPaste = false;
  let plainPasteTimer: ReturnType<typeof setTimeout> | undefined;

  /** Where the caret last sat inside the preview, kept across redraws. */
  let savedRange: Range | null = null;
  /** Caret block and offset of every note, so opening it again finds the place. */
  const caretMemory = new Map<number, ReaderCaretModel>();
  /** Caret to put back once a newly opened note has been drawn. */
  let pendingCaret: ReaderCaretModel | null = null;
  const loadingImages = new Set<string>();
  let readerEl: HTMLElement | null = null;
  /** Image the user picked in the preview; the Delete key removes it. */
  let selectedImage: number | null = null;
  /** Eyedropper sampling the colours of one preview image, or null. */
  let picker: ColorPicker | null = null;

  /** A running eyedropper: the image, its bitmap and the floating loupe. */
  interface ColorPicker {
    index: number;
    figure: HTMLElement;
    img: HTMLImageElement;
    canvas: HTMLCanvasElement;
    context: CanvasRenderingContext2D;
    zoom: CanvasRenderingContext2D;
    swatch: HTMLSpanElement;
    hex: HTMLSpanElement;
    loupe: HTMLDivElement;
    onMove: (event: PointerEvent) => void;
    onLeave: () => void;
    onClick: (event: MouseEvent) => void;
    onKey: (event: KeyboardEvent) => void;
  }
  /** HTML preview split pane: the code on one side, the live page on the other.
      HTML files always open as code; the preview is switched on by hand. */
  let htmlPreview = false;
  let htmlPreviewUrl = "";
  let htmlTimer: ReturnType<typeof setTimeout> | undefined;
  /** Content the preview was last scheduled for, so a toggle does not run twice. */
  let htmlPreviewInput = "";
  /** The file is too big for auto refresh; the preview waits for the button. */
  let htmlPreviewStale = false;
  /** Per-note wrap choice; null follows the global setting. Long-line files
      turn wrapping off so the textarea does not freeze. */
  let wrapOverride: boolean | null = null;
  // The preview frame lives on its own origin so the app CSP cannot block
  // the page's scripts, fonts and images.
  const previewOrigin = navigator.userAgent.includes("Windows")
    ? "http://htmlpreview.localhost"
    : "htmlpreview://localhost";

  let lockMode: "lock" | "remove" | null = null;
  let versionsOpen = false;

  let unlockPassword = "";
  let unlockError = "";
  let unlocking = false;

  let tagDraft = "";

  const colors = ["#e8b830", "#e07a5f", "#57c785", "#4fa8e0", "#b48ce8", "#8ab4f8", "#f2a65a", null];

  $: note = $activeNote;
  let wrapSetting = true;
  let wrap = true;
  $: wrapSetting = ($settings["word_wrap"] ?? "true") === "true";
  $: wrap = wrapOverride ?? wrapSetting;
  $: fontFamilySetting = $settings["font_family"] ?? "Cairo";
  $: fontSizeSetting = Number($settings["font_size"] ?? 16) || 16;
  $: lineHeightSetting = $settings["line_height"] ?? "1.55";
  let directionAttr: "ltr" | "rtl" | "auto" = "auto";
  $: directionAttr =
    note?.direction === "ltr" ? "ltr" : note?.direction === "rtl" ? "rtl" : "auto";
  $: sessionPassword = note ? (passwords[note.id] ?? null) : null;
  $: lockedView = !!note && note.isLocked && !sessionPassword;
  // Explicit inputs keep Svelte's reactivity in sync with the match scanner.
  $: matches =
    findOpen && [findText, useRegex, caseSensitive, content, preview, previewRevision, readerEl]
      ? computeMatches()
      : [];
  $: {
    findOpen;
    matches;
    findCurrent;
    preview;
    previewRevision;
    applyFindHighlights();
  }
  // While the preview has the caret, its DOM is the source of truth: re-rendering
  // it would throw the caret away mid-typing.
  $: if (preview && !htmlPreview && !readerEditing) previewHtml = renderMarkdown(content, imageAssets);
  $: if (!preview) {
    previewHtml = "";
    stopColorPicker();
  }
  $: if (preview && extraCursors.length > 0) clearExtraCursors();
  $: if (!preview && textarea && extraCursors.length > 0) {
    content;
    extraCursors;
    updateCursorMarks();
  }
  $: if (!preview && textarea && findOpen) {
    content;
    matches;
    findCurrent;
    wrap;
    focusMode;
    fontFamilySetting;
    fontSizeSetting;
    lineHeightSetting;
    scheduleRawFindMarks();
  }
  $: if ((!findOpen || preview) && rawFindMarks.length > 0) rawFindMarks = [];
  $: if (!preview && sourcePeek) sourcePeek = "";
  $: externalChanged = !!note && $fileChangeNotice === note.id;
  $: trashed = !!note?.deletedAt;
  $: trashDaysLeft = note?.deletedAt
    ? Math.max(
        0,
        Number($settings["trash_retention_days"] ?? 30) -
          Math.floor((Date.now() - note.deletedAt) / 86_400_000),
      )
    : 0;

  $: if (content) void loadNoteImages(content);
  $: if (preview) {
    void previewHtml;
    void refreshReader();
  }
  // HTML notes open as code; the split preview follows edits on request.
  $: htmlCapable = isHtmlNote(note, content);
  $: if (htmlPreview && content && content !== htmlPreviewInput) {
    htmlPreviewInput = content;
    scheduleHtmlPreview(content);
  }

  $: if (note) {
    const key = `${note.id}:${passwords[note.id] ?? ""}`;
    if (key !== loadedKey) {
      // Switching tabs while a debounce is pending used to drop the last edits.
      if (dirty && loadedNote && !loadedNote.deletedAt) {
        void flushSave(loadedNote, content);
      }
      loadedKey = key;
      void hydrate(note);
    }
  }

  $: if (note?.folderId !== undefined && note) {
    /* keeps the move-select in sync with the loaded note */
  }

  /** Saves the note being edited, then closes every open tab in one go. */
  async function closeAllTabs() {
    if (dirty) await saveNow();
    await store.closeAllTabs();
  }

  /** Saves an older note's pending edits before its tab is switched away. */
  async function flushSave(target: Note, text: string) {
    clearTimeout(saveTimer);
    dirty = false;
    const password = passwords[target.id];
    try {
      let saved: Note | null = null;
      if (target.isLocked && password) {
        saved = await api.saveLockedNote(target.id, password, text);
      } else if (target.sourcePath) {
        saved = await api.saveExternalFile(target.id, text);
      } else if (!target.isLocked) {
        saved = await api.updateNoteContent(target.id, text);
      }
      if (saved) {
        clearDraft(target.id);
        // Keep the tab's cached copy in sync without stealing the window title.
        tabs.update((list) => list.map((item) => (item.id === saved!.id ? saved! : item)));
        scheduleListRefresh();
      }
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function hydrate(current: Note) {
    unlockError = "";
    pendingCaret = null;
    readerEditing = false;
    sourcePeek = "";
    loadedNote = current;
    clearTimeout(htmlTimer);
    htmlPreview = false;
    htmlPreviewUrl = "";
    htmlPreviewInput = "";
    htmlPreviewStale = false;
    wrapOverride = null;
    if (current.isLocked) {
      clearDraft(current.id);
      const password = passwords[current.id];
      if (!password) {
        content = "";
        dirty = false;
        saveStatus.set("saved");
        resetHistory();
        if (preview) refreshPreview();
        return;
      }
      try {
        content = await api.unlockNote(current.id, password);
        saveStatus.set("saved");
      } catch (error) {
        passwords = withoutKey(passwords, current.id);
        content = "";
        unlockError = "تعذر فك القفل";
        store.toast(store.errorMessage(error), "error");
      }
      dirty = false;
      resetHistory();
      if (preview) refreshPreview();
      return;
    }
    const savedText = current.content;
    const draft = loadDraft(current.id);
    const restoreDraft =
      !!draft && draft.savedAt > current.updatedAt && draft.text !== savedText;
    if (draft && !restoreDraft) clearDraft(current.id);
    content = restoreDraft ? draft!.text : savedText;
    const repaired = repairMojibake(content);
    const fixedEncoding = repaired !== content;
    if (fixedEncoding) {
      content = repaired;
      store.toast("تم تصحيح ترميز النص إلى العربية");
    }
    selectedText = "";
    saveStatus.set(restoreDraft || fixedEncoding ? "unsaved" : "saved");
    dirty = restoreDraft || fixedEncoding;
    resetHistory();
    if (fixedEncoding) scheduleAutosave();
    if (restoreDraft) {
      // Keep the saved note as the undo baseline behind the restored draft.
      history.reset(savedText);
      history.recordStep(savedText, content);
      scheduleAutosave();
      store.toast("تم استرجاع مسودة غير محفوظة");
    }
    // Long single lines freeze wrapped text layout, so they start unwrapped.
    if (hasVeryLongLine(content)) {
      wrapOverride = false;
      if (wrapSetting) {
        store.toast("الملف فيه أسطر طويلة جداً — تم إيقاف التفاف الأسطر لمنع التجميد");
      }
    }
    // HTML files always open as code. The live page sits beside the code only
    // when the user turns it on, so a huge page never freezes the editor on open.
    if (isHtmlNote(current, content)) {
      preview = false;
      previewHtml = "";
      htmlPreviewUrl = "";
    } else if (preview && content.length > MARKDOWN_PREVIEW_MAX) {
      // Rendering megabytes of Markdown would block the window; keep the code.
      preview = false;
      previewHtml = "";
    } else if (preview) {
      refreshPreview();
    }
    // The note opens where the user left the caret, not at the top.
    pendingCaret = preview && !htmlPreview ? (caretMemory.get(current.id) ?? null) : null;
    if (pendingCaret) {
      const model = pendingCaret;
      pendingCaret = null;
      void tick().then(() => {
        if (preview && !htmlPreview) restoreReaderCaret(model, true);
      });
    }
  }

  function withoutKey(map: Record<number, string>, id: number) {
    const copy = { ...map };
    delete copy[id];
    return copy;
  }

  function markDirty(typing = false) {
    recordHistory(typing);
    scheduleAutosave();
  }

  /** Flags the note as unsaved and queues the debounced write. */
  function scheduleAutosave() {
    dirty = true;
    saveRevision += 1;
    saveStatus.set("unsaved");
    scheduleSave();
    scheduleDraft();
  }

  /** Very large notes skip the browser draft copy: writing megabytes to
      localStorage on every pause freezes typing, and autosave still keeps the
      note. */
  const DRAFT_MAX_CHARS = 500_000;

  function draftAllowed(text: string): boolean {
    return text.length <= DRAFT_MAX_CHARS;
  }

  /** Longer pauses for bigger notes keep the serialisation off the typing path. */
  function draftDelay(text: string): number {
    return 700 + Math.min(1800, Math.floor(text.length / 20_000) * 200);
  }

  /** Writes a local crash-recovery copy after typing settles. Locked notes
      never get a draft so their clear text stays off browser storage. */
  function scheduleDraft() {
    clearTimeout(draftTimer);
    const current = note;
    if (!current || current.isLocked) return;
    const text = content;
    if (!draftAllowed(text)) return;
    draftTimer = setTimeout(() => {
      if (dirty && note?.id === current.id && !current.isLocked) {
        saveDraft(current.id, content);
      }
    }, draftDelay(text));
  }

  function flushDraft() {
    const current = note;
    if (current && !current.isLocked && dirty && draftAllowed(content)) {
      saveDraft(current.id, content);
    }
  }

  /** Remembers the text a change started from. Typing is grouped by word and
      by pauses; a paste, formatting button or deletion starts its own step. */
  function recordHistory(typing: boolean) {
    history.record(content, typing);
  }

  /** Remembers one explicit undo step that returns to `before`. */
  function recordHistoryFrom(before: string) {
    history.recordStep(before, content);
  }

  /** A newly loaded note starts with a clean history. */
  function resetHistory() {
    clearExtraCursors();
    history.reset(content);
  }

  /** Puts one history snapshot back and keeps the shown editor in sync. */
  function applyHistory(text: string) {
    clearExtraCursors();
    content = text;
    void restoreHistoryImages(text);
    scheduleAutosave();
    if (preview) {
      refreshPreview();
      void tick().then(() => {
        if (!readerEl) return;
        readerEl.focus();
        const selection = window.getSelection();
        if (!selection) return;
        const range = document.createRange();
        range.selectNodeContents(readerEl);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
        readerEditing = true;
      });
      return;
    }
    const caret = Math.min(Math.max(textarea?.selectionStart ?? text.length, 0), text.length);
    void tick().then(() => {
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(caret, caret);
    });
  }

  /** Undo can bring back a picture the user deleted, so its file returns too and
      the note never ends up with a broken image. */
  async function restoreHistoryImages(text: string) {
    const names = new Set<string>();
    for (const match of text.matchAll(/!\[[^\]]*\]\(noteimg:\/\/([^)\s]+)/g)) names.add(match[1]);
    if (names.size === 0) return;
    const pruned = { ...imageAssets };
    const missing: string[] = [];
    for (const name of names) {
      if (imageAssets[name]) continue;
      missing.push(name);
      delete pruned[name];
    }
    if (missing.length === 0) return;
    // The file is only readable again once it leaves the trash.
    for (const name of missing) {
      try {
        await api.restoreAttachment(name);
      } catch {
        /* gone for good: the note text is still restored */
      }
    }
    imageAssets = pruned;
    void loadNoteImages(text);
  }

  function undoEdit() {
    if (!note || trashed || lockedView) return;
    const previous = history.undo(content);
    if (previous === undefined) return;
    applyHistory(previous);
  }

  function redoEdit() {
    if (!note || trashed || lockedView) return;
    const next = history.redo(content);
    if (next === undefined) return;
    applyHistory(next);
  }

  /** Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y, shared by both editor panes. */
  function handleHistoryKeys(event: KeyboardEvent): boolean {
    const ctrl = event.ctrlKey || event.metaKey;
    if (!ctrl || event.altKey) return false;
    const key = shortcutKey(event);
    if (key === "z") {
      event.preventDefault();
      if (event.shiftKey) redoEdit();
      else undoEdit();
      return true;
    }
    if (key === "y") {
      event.preventDefault();
      redoEdit();
      return true;
    }
    return false;
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void saveNow(), 500);
  }

  /**
   * The list is rebuilt from a fresh query, which reads every note body, so it
   * waits until typing has really stopped instead of firing between pauses.
   */
  function scheduleListRefresh() {
    clearTimeout(listTimer);
    listTimer = setTimeout(() => void store.refreshNotes(), 2000);
  }

  function applySavedNote(updated: Note) {
    loadedKey = "";
    store.updateTab(updated);
    void store.refreshNotes();
  }

  async function saveNow() {
    const current = note;
    if (!current || current.deletedAt) return;
    if (current.isLocked && !sessionPassword) {
      saveStatus.set("error");
      return;
    }
    clearTimeout(saveTimer);
    const revision = saveRevision;
    const text = content;
    saveStatus.set("saving");
    try {
      let updated: Note;
      if (current.isLocked && sessionPassword) {
        updated = await api.saveLockedNote(current.id, sessionPassword, text);
      } else if (current.sourcePath) {
        updated = await api.saveExternalFile(current.id, text);
      } else {
        updated = await api.updateNoteContent(current.id, text);
      }
      const sameNote = note?.id === current.id;
      if (sameNote && revision !== saveRevision) {
        // The user kept typing while the write was running. Never mark the
        // newer text as saved; queue one more write for it.
        saveStatus.set("unsaved");
        scheduleSave();
        return;
      }
      store.updateTab(updated);
      if (sameNote) {
        loadedKey = `${updated.id}:${passwords[updated.id] ?? ""}`;
        dirty = false;
        clearDraft(current.id);
        lastSavedAt.set(Date.now());
        saveStatus.set("saved");
      }
      scheduleListRefresh();
    } catch (error) {
      saveStatus.set("error");
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function saveAs() {
    const current = note;
    if (!current) return;
    try {
      const suggested = `${(current.title || "ملاحظة").slice(0, 60).trim() || "ملاحظة"}.txt`;
      const path = await api.saveFileAs(
        content,
        suggested,
        current.encoding ?? "UTF-8",
        current.lineEnding ?? "CRLF",
      );
      if (path) store.toast(`تم الحفظ في ${path}`);
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function updateTitle(title: string) {
    const current = note;
    if (!current) return;
    try {
      const updated = await api.updateNoteTitle(current.id, title);
      store.updateTab(updated);
      void store.refreshNotes();
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function moveTo(value: string) {
    const current = note;
    if (!current) return;
    const folderId = value === "" ? null : Number(value);
    try {
      const updated = await api.moveNote(current.id, folderId);
      store.updateTab(updated);
      await store.refreshAll();
      store.toast("تم نقل الملاحظة");
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function togglePin() {
    const current = note;
    if (!current) return;
    try {
      const updated = await api.pinNote(current.id, !current.isPinned);
      store.updateTab(updated);
      void store.refreshNotes();
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function toggleArchive() {
    const current = note;
    if (!current) return;
    try {
      const updated = await api.archiveNote(current.id, !current.isArchived);
      store.updateTab(updated);
      await store.refreshAll();
      store.toast(updated.isArchived ? "تمت الأرشفة" : "تم إلغاء الأرشفة");
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function setColor(color: string | null) {
    const current = note;
    if (!current) return;
    colorOpen = false;
    try {
      const updated = await api.setNoteColor(current.id, color);
      store.updateTab(updated);
      void store.refreshNotes();
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function cycleDirection() {
    const current = note;
    if (!current) return;
    const next =
      current.direction === "auto" ? "rtl" : current.direction === "rtl" ? "ltr" : "auto";
    try {
      const updated = await api.setNoteDirection(current.id, next);
      store.updateTab(updated);
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  function toggleWrap() {
    // A per-note override flips from what is shown; the global setting still
    // applies to every other note.
    wrapOverride = !wrap;
  }

  async function deleteNote() {
    const current = note;
    if (!current) return;
    try {
      await api.deleteNote(current.id);
      await store.removeNoteFromUi(current.id);
      store.toast("نُقلت إلى سلة المحذوفات", "ok", {
        label: "تراجع",
        run: () => {
          void api
            .restoreNote(current.id)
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

  async function restoreFromTrash() {
    const current = note;
    if (!current) return;
    try {
      await api.restoreNote(current.id);
      loadedKey = "";
      await store.openNote(current.id, true);
      await store.refreshAll();
      store.toast("تم استرجاع الملاحظة");
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function purgeForever() {
    const current = note;
    if (!current) return;
    try {
      await api.purgeNote(current.id);
      await store.removeNoteFromUi(current.id);
      store.toast("حُذفت الملاحظة نهائياً");
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function duplicateNote() {
    const current = note;
    if (!current) return;
    try {
      const copy = await api.duplicateNote(current.id);
      await store.refreshAll();
      await store.openNote(copy.id);
      store.toast("تم إنشاء نسخة");
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function exportNote(format: "txt" | "md") {
    const current = note;
    if (!current) return;
    moreOpen = false;
    try {
      const path = await api.exportNoteFile(current.id, format);
      if (path) store.toast(`تم التصدير إلى ${path}`);
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function unlockNote() {
    const current = note;
    if (!current) return;
    unlocking = true;
    unlockError = "";
    try {
      const plain = await api.unlockNote(current.id, unlockPassword);
      passwords = { ...passwords, [current.id]: unlockPassword };
      content = plain;
      unlockPassword = "";
    } catch (error) {
      unlockError = "كلمة المرور غير صحيحة";
      void error;
    } finally {
      unlocking = false;
    }
  }

  async function addTag() {
    const current = note;
    const name = tagDraft.trim();
    if (!current || !name) return;
    tagDraft = "";
    const names = [...current.tags.map((tag) => tag.name), name];
    try {
      const tags = await api.setNoteTags(current.id, names);
      store.updateTab({ ...current, tags });
      void store.refreshNotes();
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function removeTag(name: string) {
    const current = note;
    if (!current) return;
    const names = current.tags.filter((tag) => tag.name !== name).map((tag) => tag.name);
    try {
      const tags = await api.setNoteTags(current.id, names);
      store.updateTab({ ...current, tags });
      void store.refreshNotes();
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  // -------------------------------------------------------------------------
  // Text helpers
  // -------------------------------------------------------------------------

  /** Types at the caret of the rendered preview when the textarea is not shown. */
  function typeIntoReader(text: string): boolean {
    if (!preview || !readerEl || trashed || lockedView) return false;
    readerEl.focus();
    document.execCommand("insertText", false, text);
    onReaderInput();
    return true;
  }

  function insertText(text: string, caretOffset = text.length) {
    const element = textarea;
    if (!element) {
      typeIntoReader(text);
      return;
    }
    const start = element.selectionStart ?? content.length;
    const end = element.selectionEnd ?? start;
    content = content.slice(0, start) + text + content.slice(end);
    const caret = start + (caretOffset >= 0 ? caretOffset : text.length + caretOffset);
    markDirty();
    void tick().then(() => {
      element.focus();
      element.setSelectionRange(caret, caret);
    });
  }

  function wrapSelection(prefix: string, suffix = prefix) {
    const element = textarea;
    if (!element) {
      // Formatting in the preview wraps a selected range through Markdown and
      // re-renders it, so markers are not saved as escaped literal text.
      const selection = window.getSelection();
      const selected = selection?.toString() ?? "";
      if (
        selected.trim() !== "" &&
        readerEl &&
        selection &&
        selection.anchorNode &&
        readerEl.contains(selection.anchorNode)
      ) {
        insertMarkdownInReader(`${prefix}${selected}${suffix}`);
      } else {
        typeIntoReader(`${prefix}${suffix}`);
      }
      return;
    }
    const start = element.selectionStart ?? 0;
    const end = element.selectionEnd ?? start;
    const selected = content.slice(start, end);
    content = content.slice(0, start) + prefix + selected + suffix + content.slice(end);
    markDirty();
    const caret = start + prefix.length + selected.length;
    void tick().then(() => {
      element.focus();
      element.setSelectionRange(start + prefix.length, caret);
    });
  }

  /** Adds a Markdown line marker to every selected line, so selecting several
      lines turns all of them into list items at once. */
  function insertLinePrefix(prefix: string) {
    const element = textarea;
    if (!element) {
      // An HTML note shows its own page, which has no Markdown text to edit.
      if (!preview) return;
      // The rendered preview keeps the note in blocks of its own: the selected
      // lines become checklist items, and so does the line under a bare caret.
      if (prefix === "- [ ] ") {
        // A selection converts every line it touches; a bare caret converts
        // the line it sits in — never a marker typed into the middle of it.
        if (checklistSelection()) return;
        if (checklistCaret()) return;
        insertMarkdownInReader(prefix);
        return;
      }
      typeIntoReader(prefix);
      return;
    }
    const start = element.selectionStart ?? content.length;
    const end = Math.max(element.selectionEnd ?? start, start);
    const lineStart = content.lastIndexOf("\n", start - 1) + 1;
    // The start of every line the selection touches; the caret's line when it
    // is collapsed.
    const lineStarts = [lineStart];
    for (let index = lineStart; index < end; index += 1) {
      if (content[index] === "\n" && index + 1 < end) lineStarts.push(index + 1);
    }
    const block = content.slice(lineStart, end);
    let updated = "";
    let last = 0;
    for (const offset of lineStarts) {
      const local = offset - lineStart;
      updated += block.slice(last, local) + prefix;
      last = local;
    }
    updated += block.slice(last);
    content = content.slice(0, lineStart) + updated + content.slice(end);
    markDirty();
    const caretStart = start + prefix.length;
    const caretEnd = end + prefix.length * lineStarts.length;
    void tick().then(() => {
      element.focus();
      element.setSelectionRange(caretStart, caretEnd);
    });
  }

  /** A checklist item that shows `nodes` as its text. */
  function taskItem(nodes: Node[]): HTMLLIElement {
    const item = document.createElement("li");
    item.className = "md-task";
    const check = document.createElement("span");
    check.className = "md-check";
    check.setAttribute("role", "checkbox");
    check.setAttribute("aria-checked", "false");
    // A box the caret cannot enter: typing beside it belongs in the text span.
    check.contentEditable = "false";
    const text = document.createElement("span");
    text.className = "md-task-text";
    for (const node of nodes) {
      // A heading's fold arrow belongs to the heading, not to the task.
      if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).classList.contains("md-fold"))
        continue;
      text.appendChild(node);
    }
    item.append(check, text);
    return item;
  }

  /** Copies the child nodes of an element, so they can move to a new one. */
  function clonedChildren(element: Element): Node[] {
    return Array.from(element.childNodes).map((node) => node.cloneNode(true));
  }

  /** Where every text node sits in the preview's plain text, in order. */
  function textOffsets(root: Element): Map<Node, { start: number; end: number }> {
    const offsets = new Map<Node, { start: number; end: number }>();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let position = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text;
      offsets.set(text, { start: position, end: position + text.length });
      position += text.length;
    }
    return offsets;
  }

  /** The plain-text position of one edge of the selection. */
  function boundaryOffset(
    range: Range,
    offsets: Map<Node, { start: number; end: number }>,
    start: boolean,
  ): number {
    const container = start ? range.startContainer : range.endContainer;
    const point = start ? range.startOffset : range.endOffset;
    const own = offsets.get(container);
    if (own) return own.start + Math.min(point, own.end - own.start);
    // An element boundary sits between two text nodes; it snaps to the one that
    // starts there.
    const probe = document.createRange();
    probe.setStart(container, point);
    probe.collapse(true);
    for (const [node, span] of offsets) {
      if (probe.comparePoint(node, 0) >= 0) return span.start;
    }
    return Number.MAX_SAFE_INTEGER;
  }

  /** The plain-text span of a run of nodes, or null when it holds no text. */
  function nodeSpan(
    nodes: Node[],
    offsets: Map<Node, { start: number; end: number }>,
  ): { start: number; end: number } | null {
    let start = Infinity;
    let end = -Infinity;
    const visit = (node: Node) => {
      const own = offsets.get(node);
      if (own) {
        start = Math.min(start, own.start);
        end = Math.max(end, own.end);
        return;
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        for (const child of Array.from(node.childNodes)) visit(child);
      }
    };
    for (const node of nodes) visit(node);
    return Number.isFinite(start) ? { start, end } : null;
  }

  /** The lines of one paragraph, in the order the preview shows them. */
  function paragraphLines(block: HTMLElement): Node[][] {
    const groups: Node[][] = [];
    let group: Node[] = [];
    for (const node of Array.from(block.childNodes)) {
      if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName.toLowerCase() === "br") {
        groups.push(group);
        group = [];
        continue;
      }
      group.push(node);
    }
    groups.push(group);
    return groups;
  }

  function filled(nodes: Node[]): boolean {
    return nodes.some(
      (node) => node.nodeType !== Node.TEXT_NODE || (node.textContent ?? "").trim() !== "",
    );
  }

  /** A paragraph that shows `lines` as its lines. */
  function paragraphFor(lines: Node[][]): HTMLElement {
    const paragraph = document.createElement("p");
    lines.forEach((nodes, index) => {
      if (index > 0) paragraph.appendChild(document.createElement("br"));
      for (const node of nodes) paragraph.appendChild(node.cloneNode(true));
    });
    return paragraph;
  }

  /** The line index a bare caret sits on: the last line that starts at or
      before it. */
  function caretLine(
    groups: Node[][],
    caret: number,
    offsets: Map<Node, { start: number; end: number }>,
  ): number {
    let index = 0;
    groups.forEach((nodes, position) => {
      const span = nodeSpan(nodes, offsets);
      if (span && span.start <= caret) index = position;
    });
    return index;
  }

  /** The nodes a paragraph becomes: only the picked lines turn into checklist
      items, the lines around them stay in a paragraph as they were. A bare
      caret converts the single line it sits on (`single`). */
  function paragraphNodes(
    block: HTMLElement,
    picked: (nodes: Node[]) => boolean,
    single: number,
  ): Node[] {
    const groups = paragraphLines(block);
    const chosen = groups.map((_, index) =>
      single >= 0 ? index === single : picked(groups[index]),
    );
    const first = chosen.indexOf(true);
    if (first === -1) return [];
    const last = chosen.lastIndexOf(true);
    const parts: Node[] = [];
    const before = groups.slice(0, first).filter(filled);
    const after = groups.slice(last + 1).filter(filled);
    if (before.length > 0) parts.push(paragraphFor(before));
    const list = document.createElement("ul");
    for (let index = first; index <= last; index += 1) {
      if (!filled(groups[index])) continue;
      list.appendChild(taskItem(groups[index].map((node) => node.cloneNode(true))));
    }
    if (list.children.length > 0) parts.push(list);
    if (after.length > 0) parts.push(paragraphFor(after));
    return parts;
  }

  /** The nodes a list becomes: the picked items turn into checklist items and
      the rest of the list stays a list. */
  function listNodes(
    list: HTMLElement,
    picked: (nodes: Node[]) => boolean,
    single: number,
  ): Node[] {
    const ordered = list.tagName.toLowerCase() === "ol";
    const parts: Node[] = [];
    let run: HTMLLIElement[] = [];
    let runTasks = false;
    const flush = () => {
      if (run.length === 0) return;
      if (runTasks) {
        const tasks = document.createElement("ul");
        for (const item of run) {
          tasks.appendChild(
            item.classList.contains("md-task") ? item.cloneNode(true) : taskItem(clonedChildren(item)),
          );
        }
        parts.push(tasks);
      } else {
        const copy = document.createElement(ordered ? "ol" : "ul");
        for (const item of run) copy.appendChild(item.cloneNode(true));
        parts.push(copy);
      }
      run = [];
    };
    let position = 0;
    for (const child of Array.from(list.children) as HTMLElement[]) {
      if (child.tagName.toLowerCase() !== "li") continue;
      const task = single >= 0 ? position === single : picked([child]);
      position += 1;
      if (run.length > 0 && task !== runTasks) flush();
      runTasks = task;
      run.push(child as HTMLLIElement);
    }
    flush();
    return parts;
  }

  /** Turns the selected lines of the preview into checklist items. A bare caret
      converts the line it sits on; the rest of the note is left untouched. */
  function checklistSelection(): boolean {
    const root = readerEl;
    if (!root || trashed || lockedView) return false;
    const range = readerCaret();
    if (!range || !root.contains(range.commonAncestorContainer)) return false;
    const caretBefore = captureReaderCaret();
    const offsets = textOffsets(root);
    const start = boundaryOffset(range, offsets, true);
    const end = boundaryOffset(range, offsets, false);
    const picked = (nodes: Node[]): boolean => {
      const span = nodeSpan(nodes, offsets);
      if (!span) return false;
      // A bare caret sits on the block that holds it (its very end included).
      return range.collapsed
        ? start >= span.start && start <= span.end
        : span.end > start && span.start < end;
    };
    const caretOn = (groups: Node[][]): number => {
      const span = nodeSpan(groups.flat(), offsets);
      if (!span || start < span.start || start > span.end) return -1;
      return caretLine(groups, start, offsets);
    };
    const caretItem = (list: HTMLElement): number => {
      let position = 0;
      let index = -1;
      for (const item of Array.from(list.children) as HTMLElement[]) {
        if (item.tagName.toLowerCase() !== "li") continue;
        const span = nodeSpan([item], offsets);
        if (span && span.start <= start) index = position;
        position += 1;
      }
      return index;
    };
    const replacements: { block: HTMLElement; nodes: Node[] }[] = [];
    for (const child of Array.from(root.children) as HTMLElement[]) {
      if (!picked([child])) continue;
      const tag = child.tagName.toLowerCase();
      const isList = tag === "ul" || tag === "ol";
      const isParagraph = /^(p|h[1-6]|blockquote)$/.test(tag);
      if (!isList && !isParagraph) continue;
      // A bare caret converts only the line (or list item) it sits on.
      const single = range.collapsed
        ? isList
          ? caretItem(child)
          : caretOn(paragraphLines(child))
        : -1;
      if (range.collapsed && single < 0) continue;
      const nodes = isList
        ? listNodes(child, picked, single)
        : paragraphNodes(child, picked, single);
      if (nodes.length > 0) replacements.push({ block: child, nodes });
      // A bare caret belongs to one line only.
      if (range.collapsed && replacements.length > 0) break;
    }
    const before = content;
    if (replacements.length === 0) {
      // The caret sits on an empty line: its checklist item becomes a line of
      // its own right after that block.
      const block = Array.from(root.children).find((child) => range.intersectsNode(child));
      if (!block) return false;
      const list = document.createElement("ul");
      list.appendChild(taskItem([]));
      root.insertBefore(list, block.nextSibling);
    } else {
      for (const { block, nodes } of replacements) {
        for (const node of nodes) root.insertBefore(node, block);
        block.remove();
      }
    }
    content = htmlToMarkdown(root);
    recordHistoryFrom(before);
    // Saving now means the task page already lists the new items.
    void saveNow();
    refreshPreview();
    // The redraw drops the caret; an empty new box gets it back, ready to type.
    focusEmptyTask(caretBefore);
    store.toast("تحوّلت السطور المحددة إلى قائمة تحقق");
    return true;
  }

  /** The lines of a paragraph are separated by `<br>`, so the caret's line is
      the group of nodes between two of them. Returns the block split into
      parts: the lines above, the task item, and the lines below. */
  function caretLineTasks(block: HTMLElement, caret: Node): Node[] {
    const tag = block.tagName.toLowerCase();
    const isBr = (node: Node): boolean =>
      node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName.toLowerCase() === "br";
    if (tag === "ul" || tag === "ol") {
      // Only the item under the caret becomes a task; the rest stays a list.
      const list = document.createElement("ul");
      for (const child of Array.from(block.children)) {
        if (child.tagName.toLowerCase() !== "li") continue;
        const item = child as HTMLLIElement;
        const target = item.contains(caret) || caret === item;
        list.appendChild(
          target
            ? item.classList.contains("md-task")
              ? item.cloneNode(true)
              : taskItem(clonedChildren(item))
            : item.cloneNode(true),
        );
      }
      return list.children.length > 0 ? [list] : [];
    }
    const groups: Node[][] = [];
    let group: Node[] = [];
    for (const child of Array.from(block.childNodes)) {
      if (isBr(child)) {
        groups.push(group);
        group = [];
        continue;
      }
      group.push(child);
    }
    groups.push(group);
    let chosen = -1;
    groups.forEach((nodes, index) => {
      if (chosen !== -1) return;
      if (nodes.some((node) => node === caret || node.contains(caret))) chosen = index;
    });
    if (chosen === -1) chosen = groups.length - 1;
    const filled = (nodes: Node[]): boolean =>
      nodes.some((node) => node.nodeType !== Node.TEXT_NODE || (node.textContent ?? "").trim() !== "");
    const paragraphFor = (lines: Node[][]): HTMLElement => {
      const paragraph = document.createElement("p");
      lines.forEach((nodes, index) => {
        if (index > 0) paragraph.appendChild(document.createElement("br"));
        for (const node of nodes) paragraph.appendChild(node.cloneNode(true));
      });
      return paragraph;
    };
    if (tag !== "p") {
      // A heading, quote or other block becomes the task's text as a whole.
      if (!filled(groups[chosen])) return [taskItem([])];
      return [taskItem(groups[chosen].map((node) => node.cloneNode(true)))];
    }
    const parts: Node[] = [];
    const before = groups.slice(0, chosen).filter(filled);
    const after = groups.slice(chosen + 1).filter(filled);
    if (before.length > 0) parts.push(paragraphFor(before));
    parts.push(taskItem(groups[chosen].map((node) => node.cloneNode(true))));
    if (after.length > 0) parts.push(paragraphFor(after));
    return parts;
  }

  /** Turns the preview line under the caret into a checklist item. Unlike
      `checklistSelection` this needs no selection: clicking the toolbar with
      the caret anywhere in the line converts that whole line. */
  function checklistCaret(): boolean {
    const root = readerEl;
    if (!root || trashed || lockedView) return false;
    const range = readerCaret();
    if (!range) return false;
    const caretBefore = captureReaderCaret();
    // The preview block the caret sits in (`p`, `ul`, `h2`, …).
    let block: HTMLElement | null = null;
    let node: Node | null = range.startContainer;
    while (node && node !== root) {
      if (node.parentNode === root && node.nodeType === Node.ELEMENT_NODE) {
        block = node as HTMLElement;
        break;
      }
      node = node.parentNode;
    }
    if (!block) return false;
    const holder =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as HTMLElement)
        : range.startContainer.parentElement;
    if (holder?.closest("li.md-task")) {
      store.toast("السطر قائمة تحقق بالفعل");
      return true;
    }
    const nodes = caretLineTasks(block, range.startContainer);
    if (nodes.length === 0) return false;
    const before = content;
    for (const replacement of nodes) root.insertBefore(replacement, block);
    block.remove();
    content = htmlToMarkdown(root);
    recordHistoryFrom(before);
    // Saving now means the task page already lists the new item.
    void saveNow();
    refreshPreview();
    focusEmptyTask(caretBefore);
    store.toast("تحوّل السطر إلى قائمة تحقق");
    return true;
  }

  /** After a redraw the caret goes into the checklist item that was made, so
      typing starts there. `near` is the block the user converted. */
  function focusEmptyTask(near: ReaderCaretModel | null = null) {
    void tick().then(() => {
      const root = readerEl;
      if (!root) return;
      const items = Array.from(root.querySelectorAll<HTMLElement>("li.md-task"));
      if (items.length === 0) return;
      const blockIndex = (item: HTMLElement): number => {
        let block: Element | null = item;
        while (block && block.parentElement !== root) block = block.parentElement;
        return block ? Array.from(root.children).indexOf(block) : -1;
      };
      let chosen = items[0];
      if (near) {
        let best = Infinity;
        for (const item of items) {
          // The closest task to the converted line wins; an empty one wins a
          // tie, because it is the new box that waits for text.
          const distance = Math.abs(blockIndex(item) - near.block);
          const score = distance * 2 + (listItemText(item) === "" ? 0 : 1);
          if (score < best) {
            best = score;
            chosen = item;
          }
        }
      }
      const text = chosen.querySelector<HTMLElement>(".md-task-text");
      if (text) placeReaderCaretAt(text, listItemText(chosen) !== "");
    });
  }

  /** Keeps text typed right beside a check box inside the item's text span, so
      Enter and Backspace keep working on the item itself. Real blocks (a
      nested list, a picture) are left where they are. */
  function normalizeReaderTasks(root: HTMLElement) {
    const blocks = new Set([
      "UL",
      "OL",
      "P",
      "DIV",
      "TABLE",
      "PRE",
      "BLOCKQUOTE",
      "H1",
      "H2",
      "H3",
      "H4",
      "H5",
      "H6",
      "HR",
    ]);
    for (const item of root.querySelectorAll<HTMLElement>("li.md-task")) {
      let text = item.querySelector<HTMLElement>(".md-task-text");
      if (!text) {
        text = document.createElement("span");
        text.className = "md-task-text";
        item.appendChild(text);
      }
      let stray = text.nextSibling;
      while (stray) {
        const next = stray.nextSibling;
        if (stray.nodeType === Node.ELEMENT_NODE && blocks.has((stray as HTMLElement).tagName)) break;
        text.appendChild(stray);
        stray = next;
      }
    }
  }

  function duplicateLine() {
    const element = textarea;
    if (!element) return;
    const position = element.selectionStart ?? 0;
    const lineStart = content.lastIndexOf("\n", position - 1) + 1;
    let lineEnd = content.indexOf("\n", position);
    if (lineEnd === -1) lineEnd = content.length;
    const line = content.slice(lineStart, lineEnd);
    content = `${content.slice(0, lineEnd)}\n${line}${content.slice(lineEnd)}`;
    markDirty();
    void tick().then(() => {
      element.focus();
      const caret = position + line.length + 1;
      element.setSelectionRange(caret, caret);
    });
  }

  function insertDate() {
    insertText(arabicDateTime(Date.now()));
  }

  function selectRange(start: number, end: number) {
    const element = textarea;
    if (!element) return;
    element.focus();
    element.setSelectionRange(start, end);
    const line = content.slice(0, start).split("\n").length;
    const lineHeight = parseFloat(getComputedStyle(element).lineHeight) || 26;
    element.scrollTop = Math.max(0, (line - 3) * lineHeight);
  }

  interface ReaderTextMap {
    text: string;
    spans: { node: Text; start: number; end: number }[];
  }

  /** Visible preview text plus the DOM text node behind each offset. */
  function readerTextMap(root: HTMLElement | null): ReaderTextMap {
    const map: ReaderTextMap = { text: "", spans: [] };
    if (!root) return map;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = (node as Text).parentElement;
        if (parent?.closest(".md-fold, .md-check")) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let node = walker.nextNode() as Text | null;
    let position = 0;
    const parts: string[] = [];
    while (node) {
      const start = position;
      parts.push(node.data);
      position += node.data.length;
      map.spans.push({ node, start, end: position });
      node = walker.nextNode() as Text | null;
    }
    map.text = parts.join("");
    return map;
  }

  function previewRangeFromMap(map: ReaderTextMap, start: number, end: number): Range | null {
    if (map.spans.length === 0) return null;
    const pick = (position: number): { node: Text; offset: number } => {
      for (const span of map.spans) {
        if (position <= span.end) {
          return { node: span.node, offset: Math.max(0, position - span.start) };
        }
      }
      const last = map.spans[map.spans.length - 1];
      return { node: last.node, offset: last.node.length };
    };
    const from = pick(Math.max(0, start));
    const to = pick(Math.max(start, end));
    const range = document.createRange();
    range.setStart(from.node, Math.min(from.offset, from.node.length));
    range.setEnd(to.node, Math.min(to.offset, to.node.length));
    return range;
  }

  function computeMatches(): { start: number; end: number }[] {
    const query = findText;
    if (!query) {
      findError = "";
      return [];
    }
    const source = preview ? readerTextMap(readerEl).text : content;
    const flags = caseSensitive ? "g" : "gi";
    try {
      if (useRegex) {
        const pattern = new RegExp(query, flags);
        const output: { start: number; end: number }[] = [];
        let match: RegExpExecArray | null;
        let guard = 0;
        while ((match = pattern.exec(source)) !== null && guard < 5000) {
          guard += 1;
          if (match[0].length === 0) {
            pattern.lastIndex += 1;
            continue;
          }
          output.push({ start: match.index, end: match.index + match[0].length });
        }
        findError = "";
        return output;
      }
      const haystack = caseSensitive ? source : source.toLowerCase();
      const needle = caseSensitive ? query : query.toLowerCase();
      const output: { start: number; end: number }[] = [];
      let from = 0;
      while (output.length < 5000) {
        const index = haystack.indexOf(needle, from);
        if (index === -1) break;
        output.push({ start: index, end: index + needle.length });
        from = index + Math.max(1, needle.length);
      }
      findError = "";
      return output;
    } catch {
      findError = "تعبير نمطي غير صالح";
      return [];
    }
  }

  function clearFindHighlights() {
    const registry = (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)
      ?.highlights;
    if (!registry) return;
    registry.delete("noterust-find");
    registry.delete("noterust-find-current");
  }

  /** Highlights every match in the rendered preview without touching its DOM. */
  function applyFindHighlights() {
    const registry = (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)
      ?.highlights;
    const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown })
      .Highlight;
    clearFindHighlights();
    if (!registry || !HighlightCtor || !findOpen || !preview || !readerEl || matches.length === 0) {
      return;
    }
    const map = readerTextMap(readerEl);
    const ranges: Range[] = [];
    const currentRanges: Range[] = [];
    matches.forEach((hit, index) => {
      const range = previewRangeFromMap(map, hit.start, hit.end);
      if (!range) return;
      if (index === findCurrent) currentRanges.push(range);
      else ranges.push(range);
    });
    try {
      if (ranges.length > 0) registry.set("noterust-find", new HighlightCtor(...ranges));
      if (currentRanges.length > 0) {
        registry.set("noterust-find-current", new HighlightCtor(...currentRanges));
      }
    } catch {
      /* older webviews have no custom highlight support */
    }
  }

  function selectPreviewMatch(index: number) {
    const hit = matches[index];
    if (!hit || !readerEl) return;
    const range = previewRangeFromMap(readerTextMap(readerEl), hit.start, hit.end);
    if (!range) return;
    readerEl.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) return;
    selection.removeAllRanges();
    selection.addRange(range);
    savedRange = range.cloneRange();
    readerEditing = true;
    const anchor = range.startContainer;
    const element =
      anchor.nodeType === Node.ELEMENT_NODE
        ? (anchor as HTMLElement)
        : anchor.parentElement;
    element?.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  function findNext(backwards = false) {
    if (matches.length === 0) return;
    if (preview) {
      const step = backwards ? -1 : 1;
      const valid = findCurrent >= 0 && findCurrent < matches.length;
      const from = valid ? findCurrent : backwards ? 0 : -1;
      findCurrent = ((from + step) % matches.length + matches.length) % matches.length;
      selectPreviewMatch(findCurrent);
      applyFindHighlights();
      return;
    }
    const position = textarea?.selectionStart ?? 0;
    let index = backwards
      ? matches.findIndex((item) => item.end < position)
      : matches.findIndex((item) => item.start > position);
    if (backwards && index === -1) index = matches.length - 1;
    if (!backwards && index === -1) index = 0;
    const hit = matches[index];
    findCurrent = index;
    selectRange(hit.start, hit.end);
  }

  function replacementForMatch(matched: string): string {
    if (!useRegex) return replaceText;
    try {
      return matched.replace(new RegExp(findText, caseSensitive ? "" : "i"), replaceText);
    } catch {
      return replaceText;
    }
  }

  function replacementFor(hit: { start: number; end: number }): string {
    return replacementForMatch(content.slice(hit.start, hit.end));
  }

  function replacePreviewRange(range: Range, replacement: string): Text {
    range.deleteContents();
    const text = document.createTextNode(replacement);
    range.insertNode(text);
    return text;
  }

  function replaceOne() {
    if (matches.length === 0) return;
    if (preview) {
      const root = readerEl;
      if (!root) return;
      const map = readerTextMap(root);
      let index = findCurrent >= 0 && findCurrent < matches.length ? findCurrent : -1;
      if (index === -1) {
        let position = 0;
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0) {
          const range = selection.getRangeAt(0);
          if (root.contains(range.commonAncestorContainer)) {
            const offsets = textOffsets(root);
            const value = boundaryOffset(range, offsets, true);
            if (value !== Number.MAX_SAFE_INTEGER) position = value;
          }
        }
        const found = matches.findIndex((item) => item.start >= position);
        index = found === -1 ? 0 : found;
      }
      const hit = matches[index];
      const range = previewRangeFromMap(map, hit.start, hit.end);
      if (!range) return;
      const before = content;
      const replacement = replacementForMatch(map.text.slice(hit.start, hit.end));
      const text = replacePreviewRange(range, replacement);
      const selection = window.getSelection();
      if (selection) {
        const caret = document.createRange();
        caret.setStart(text, replacement.length);
        caret.collapse(true);
        selection.removeAllRanges();
        selection.addRange(caret);
        savedRange = caret.cloneRange();
      }
      root.normalize();
      content = htmlToMarkdown(root);
      recordHistoryFrom(before);
      scheduleAutosave();
      refreshPreview();
      findCurrent = -1;
      store.toast("تم الاستبدال");
      return;
    }
    const element = textarea;
    const position = element?.selectionStart ?? 0;
    const hit =
      matches.find((item) => item.start === position) ??
      matches.find((item) => item.start >= position) ??
      matches[0];
    const replacement = replacementFor(hit);
    content = content.slice(0, hit.start) + replacement + content.slice(hit.end);
    markDirty();
    selectRange(hit.start + replacement.length, hit.start + replacement.length);
  }

  function replaceAll() {
    if (matches.length === 0) return;
    if (preview) {
      const root = readerEl;
      if (!root) return;
      const map = readerTextMap(root);
      const before = content;
      for (let index = matches.length - 1; index >= 0; index -= 1) {
        const hit = matches[index];
        const range = previewRangeFromMap(map, hit.start, hit.end);
        if (!range) continue;
        replacePreviewRange(range, replacementForMatch(map.text.slice(hit.start, hit.end)));
      }
      root.normalize();
      content = htmlToMarkdown(root);
      recordHistoryFrom(before);
      scheduleAutosave();
      refreshPreview();
      findCurrent = -1;
      store.toast("تم الاستبدال");
      return;
    }
    let result = "";
    let last = 0;
    for (const hit of matches) {
      result += content.slice(last, hit.start);
      result += replacementFor(hit);
      last = hit.end;
    }
    result += content.slice(last);
    content = result;
    markDirty();
    store.toast("تم الاستبدال");
  }

  function goToLine() {
    const total = content.split("\n").length;
    const line = Number(gotoValue);
    gotoOpen = false;
    if (!line || line < 1) return;
    const target = Math.min(line, total);
    const start = content.split("\n").slice(0, target - 1).join("\n").length + (target > 1 ? 1 : 0);
    selectRange(start, start);
  }

  // -------------------------------------------------------------------------
  // Slash menu
  // -------------------------------------------------------------------------

  /** Zero-based line number of `offset`, counted without splitting the text. */
  function lineNumberAt(text: string, offset: number): number {
    let line = 0;
    for (let index = 0; index < offset; index += 1) {
      if (text.charCodeAt(index) === 10) line += 1;
    }
    return line;
  }

  function updateSlash() {
    const element = textarea;
    if (!element) return;
    const position = element.selectionStart ?? 0;
    // Only the current line is scanned: a huge file must stay cheap per key.
    const lineStart = content.lastIndexOf("\n", position - 1) + 1;
    const line = content.slice(lineStart, position);
    if (line.startsWith("/") && !line.includes(" ") && !line.includes("\t")) {
      slashQuery = line.slice(1);
      const lineIndex = lineNumberAt(content, lineStart);
      const lineHeight = parseFloat(getComputedStyle(element).lineHeight) || 26;
      const top = Math.max(8, Math.min(lineIndex * lineHeight - element.scrollTop - 4, element.clientHeight - 320));
      slashPos = { top, left: 26 };
      slashOpen = true;
      wikiOpen = false;
    } else {
      slashOpen = false;
    }
  }

  async function loadWikiTitles() {
    try {
      const list = await api.listNotes({
        folderId: null,
        trash: false,
        sort: "title",
        limit: 1000,
      });
      wikiCache = list
        .filter((item) => item.title.trim() !== "" && item.id !== (note?.id ?? -1))
        .map((item) => ({ id: item.id, title: item.title.trim() }));
    } catch {
      wikiCache = [];
    }
    if (wikiOpen) updateWiki();
  }

  /** Detects an unfinished [[note]] query at the caret. */
  function updateWiki() {
    const element = textarea;
    if (!element) {
      wikiOpen = false;
      return;
    }
    const position = element.selectionStart ?? 0;
    if (position !== (element.selectionEnd ?? position)) {
      wikiOpen = false;
      return;
    }
    const lineStart = content.lastIndexOf("\n", position - 1) + 1;
    const line = content.slice(lineStart, position);
    const match = /\[\[([^\]\n]*)$/.exec(line);
    if (!match) {
      wikiOpen = false;
      return;
    }
    wikiQuery = match[1];
    slashOpen = false;
    if (!wikiCache) void loadWikiTitles();
    const needle = wikiQuery.trim().toLowerCase();
    wikiItems = (wikiCache ?? [])
      .filter((item) => item.title.toLowerCase().includes(needle))
      .slice(0, 8);
    if (wikiIndex >= wikiItems.length) wikiIndex = 0;
    const lineIndex = lineNumberAt(content, lineStart);
    const lineHeight = parseFloat(getComputedStyle(element).lineHeight) || 26;
    const top = Math.max(
      8,
      Math.min(lineIndex * lineHeight - element.scrollTop + lineHeight + 4, element.clientHeight - 220),
    );
    wikiPos = { top, left: 26 };
    wikiOpen = true;
  }

  function chooseWiki(title: string) {
    const element = textarea;
    if (!element) return;
    const position = element.selectionStart ?? 0;
    const lineStart = content.lastIndexOf("\n", position - 1) + 1;
    const match = /\[\[([^\]\n]*)$/.exec(content.slice(lineStart, position));
    if (!match) {
      wikiOpen = false;
      return;
    }
    const start = position - match[0].length;
    const insertion = `[[${title}]]`;
    wikiOpen = false;
    applyTextareaEdit(start, position, insertion, start + insertion.length);
  }

  async function openBacklinks() {
    const current = note;
    if (!current) return;
    backlinksOpen = true;
    backlinksLoading = true;
    backlinks = [];
    try {
      const title = current.title.trim();
      const hits = title ? await api.searchNotes(`[[${title}`, null) : [];
      backlinks = hits
        .filter((hit) => hit.id !== current.id)
        .map((hit) => ({ id: hit.id, title: hit.title || "بدون عنوان" }));
    } catch {
      backlinks = [];
    } finally {
      backlinksLoading = false;
    }
  }

  function chooseSlash(event: CustomEvent<{ template: string; caret: number }>) {
    const element = textarea;
    if (!element) return;
    const position = element.selectionStart ?? 0;
    const before = content.slice(0, position);
    const lineStart = before.lastIndexOf("\n") + 1;
    const { template, caret } = event.detail;
    content = content.slice(0, lineStart) + template + content.slice(position);
    slashOpen = false;
    markDirty();
    const target = lineStart + (caret > 0 ? caret : template.length);
    void tick().then(() => {
      element.focus();
      element.setSelectionRange(target, target);
    });
  }

  /** Replaces a raw-editor range and puts the caret where the caller wants. */
  function commitTextareaContent(
    nextContent: string,
    selectionStart: number,
    selectionEnd = selectionStart,
  ) {
    const element = textarea;
    if (!element) return;
    content = nextContent;
    markDirty();
    updateSlash();
    rememberCaret();
    const max = content.length;
    const start = Math.min(Math.max(selectionStart, 0), max);
    const end = Math.min(Math.max(selectionEnd, start), max);
    void tick().then(() => {
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(start, end);
    });
  }

  function applyTextareaEdit(
    start: number,
    end: number,
    text: string,
    selectionStart: number,
    selectionEnd = selectionStart,
  ) {
    commitTextareaContent(
      content.slice(0, start) + text + content.slice(end),
      selectionStart,
      selectionEnd,
    );
  }

  /** Enter continues lists, checklists and numbered lists; an empty item exits. */
  function handleSmartEnter(event: KeyboardEvent): boolean {
    const element = textarea;
    if (!element || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
    if (element.selectionStart !== element.selectionEnd) return false;
    const position = element.selectionStart ?? 0;
    const lineStart = content.lastIndexOf("\n", position - 1) + 1;
    const lineEndIndex = content.indexOf("\n", position);
    const lineEnd = lineEndIndex === -1 ? content.length : lineEndIndex;
    if (position !== lineEnd) return false;
    const line = content.slice(lineStart, lineEnd);
    const match = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?(.*)$/.exec(line);
    if (!match) return false;
    const [, indent, marker, gap, task, itemText] = match;
    if (itemText.trim() === "") {
      event.preventDefault();
      applyTextareaEdit(lineStart, lineEnd, indent, lineStart + indent.length);
      return true;
    }
    let nextMarker = marker;
    if (/^\d/.test(marker)) {
      const number = parseInt(marker, 10) + 1;
      const suffix = marker.endsWith(")") ? ")" : ".";
      nextMarker = `${number}${suffix}`;
    }
    const nextTask = task ? "[ ] " : "";
    event.preventDefault();
    const insertion = `\n${indent}${nextMarker}${gap}${nextTask}`;
    applyTextareaEdit(position, position, insertion, position + insertion.length);
    return true;
  }

  /** Tab / Shift+Tab indent and outdent selected lines or list items. */
  function handleIndent(event: KeyboardEvent): boolean {
    const element = textarea;
    if (!element) return false;
    const start = element.selectionStart ?? 0;
    const end = element.selectionEnd ?? start;
    const outdent = event.shiftKey;
    const lineStart = content.lastIndexOf("\n", start - 1) + 1;
    const scanEnd = end > start && content[end - 1] === "\n" ? end - 1 : end;
    const lineEndIndex = content.indexOf("\n", scanEnd);
    const lineEnd = lineEndIndex === -1 ? content.length : lineEndIndex;
    const block = content.slice(lineStart, lineEnd);
    const lines = block.split("\n");
    const listLine = /^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[0] ?? "");
    if (!outdent && start === end && !listLine) {
      applyTextareaEdit(start, end, "  ", start + 2);
      return true;
    }
    const updated = lines.map((line) => {
      if (outdent) return line.replace(/^ {1,2}/, "");
      return line.length > 0 ? `  ${line}` : line;
    });
    const replacement = updated.join("\n");
    if (replacement === block) return true;
    const firstDelta = updated[0].length - lines[0].length;
    const totalDelta = replacement.length - block.length;
    const nextStart = Math.max(lineStart, start + firstDelta);
    const nextEnd = Math.max(nextStart, end + totalDelta);
    applyTextareaEdit(lineStart, lineEnd, replacement, nextStart, nextEnd);
    return true;
  }

  /** Typing paired brackets/quotes closes them, skips over closers and wraps
      the selected text. Markdown star/underscore markers avoid list starts. */
  function handleAutoPair(event: KeyboardEvent): boolean {
    const element = textarea;
    if (!element || event.ctrlKey || event.metaKey || event.altKey) return false;
    const start = element.selectionStart ?? 0;
    const end = element.selectionEnd ?? start;
    const key = event.key;
    if (key === "Backspace" && start === end && start > 0) {
      const previous = content[start - 1];
      const next = content[start] ?? "";
      if (
        EDIT_PAIRS[previous] === next ||
        (previous === next && (previous === "*" || previous === "_" || previous === "`"))
      ) {
        event.preventDefault();
        applyTextareaEdit(start - 1, start + 1, "", start - 1);
        return true;
      }
      return false;
    }
    if (key.length !== 1) return false;
    if (start === end && CLOSING_KEYS.has(key) && content[start] === key) {
      const symmetric = key === '"' || key === "'" || key === "`";
      if (!symmetric || content[start - 1] === key) {
        event.preventDefault();
        void tick().then(() => {
          if (!textarea) return;
          textarea.focus();
          textarea.setSelectionRange(start + 1, start + 1);
        });
        return true;
      }
    }
    if (
      start === end &&
      (key === "*" || key === "_" || key === "`") &&
      content[start] === key &&
      content[start - 1] === key
    ) {
      event.preventDefault();
      void tick().then(() => {
        if (!textarea) return;
        textarea.focus();
        textarea.setSelectionRange(start + 1, start + 1);
      });
      return true;
    }
    let close = EDIT_PAIRS[key];
    if (!close && AUTO_MARKERS.has(key)) {
      const lineStart = content.lastIndexOf("\n", start - 1) + 1;
      const linePrefix = content.slice(lineStart, start);
      if (linePrefix.trim() === "" || /\s$/.test(linePrefix)) return false;
      close = key;
    }
    if (!close) return false;
    if (start !== end) {
      const selected = content.slice(start, end);
      event.preventDefault();
      applyTextareaEdit(start, end, `${key}${selected}${close}`, start + 1, start + 1 + selected.length);
      return true;
    }
    event.preventDefault();
    applyTextareaEdit(start, end, `${key}${close}`, start + 1);
    return true;
  }

  /** Alt+Up/Down moves the current line(s); Shift+Alt+Down duplicates them. */
  function handleMoveLine(event: KeyboardEvent): boolean {
    if (!event.altKey || event.ctrlKey || event.metaKey) return false;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return false;
    const element = textarea;
    if (!element) return false;
    event.preventDefault();
    const start = element.selectionStart ?? 0;
    const end = element.selectionEnd ?? start;
    const effectiveEnd = end > start && content[end - 1] === "\n" ? end - 1 : end;
    const lines = content.split("\n");
    const lineStarts = [0];
    for (let index = 0; index < content.length; index += 1) {
      if (content[index] === "\n") lineStarts.push(index + 1);
    }
    const startLine = content.slice(0, start).split("\n").length - 1;
    const endLine = content.slice(0, effectiveEnd).split("\n").length - 1;
    const block = lines.slice(startLine, endLine + 1);
    const blockText = block.join("\n");
    const columnStart = start - lineStarts[startLine];
    const columnEnd = effectiveEnd - lineStarts[endLine];
    if (event.shiftKey) {
      lines.splice(endLine + 1, 0, ...block);
      const newContent = lines.join("\n");
      const newStarts = [0];
      for (let index = 0; index < newContent.length; index += 1) {
        if (newContent[index] === "\n") newStarts.push(index + 1);
      }
      const targetStart = newStarts[endLine + 1] ?? newContent.length;
      const nextStart = start === end ? targetStart + columnStart : targetStart;
      const nextEnd = start === end ? nextStart : targetStart + blockText.length;
      commitTextareaContent(newContent, nextStart, nextEnd);
      return true;
    }
    const direction = event.key === "ArrowUp" ? -1 : 1;
    if (direction === -1 && startLine === 0) return true;
    if (direction === 1 && endLine >= lines.length - 1) return true;
    lines.splice(startLine, block.length);
    const targetLine = direction === -1 ? startLine - 1 : startLine + 1;
    lines.splice(targetLine, 0, ...block);
    const newContent = lines.join("\n");
    const newStarts = [0];
    for (let index = 0; index < newContent.length; index += 1) {
      if (newContent[index] === "\n") newStarts.push(index + 1);
    }
    const targetStart = newStarts[targetLine] ?? newContent.length;
    const nextStart = start === end ? targetStart + columnStart : targetStart;
    const nextEnd = start === end ? nextStart : targetStart + (endLine > startLine ? blockText.length : blockText.length);
    commitTextareaContent(newContent, nextStart, nextEnd);
    return true;
  }

  /** Ctrl+B / Ctrl+I / Ctrl+K / Ctrl+Shift+X formatting shortcuts. */
  function handleFormatShortcut(event: KeyboardEvent): boolean {
    const ctrl = event.ctrlKey || event.metaKey;
    if (!ctrl || event.altKey) return false;
    const key = shortcutKey(event);
    if (!event.shiftKey && key === "b") {
      event.preventDefault();
      wrapSelection("**");
      return true;
    }
    if (!event.shiftKey && key === "i") {
      event.preventDefault();
      wrapSelection("*");
      return true;
    }
    if (!event.shiftKey && key === "k") {
      event.preventDefault();
      insertLink();
      return true;
    }
    if (event.shiftKey && key === "x") {
      event.preventDefault();
      toggleCheckbox();
      return true;
    }
    return false;
  }

  /** Turns the selected lines into checklist items or ticks them on/off. */
  function toggleCheckbox() {
    const element = textarea;
    if (!element) {
      insertLinePrefix("- [ ] ");
      return;
    }
    const start = element.selectionStart ?? 0;
    const end = element.selectionEnd ?? start;
    const effectiveEnd = end > start && content[end - 1] === "\n" ? end - 1 : end;
    const lines = content.split("\n");
    const lineStarts = [0];
    for (let index = 0; index < content.length; index += 1) {
      if (content[index] === "\n") lineStarts.push(index + 1);
    }
    const startLine = content.slice(0, start).split("\n").length - 1;
    const endLine = content.slice(0, effectiveEnd).split("\n").length - 1;
    const block = lines.slice(startLine, endLine + 1);
    const updated = block.map((line) => {
      if (/^\s*- \[[xX]\]\s+/.test(line)) return line.replace(/^(\s*)- \[[xX]\]\s+/, "$1- [ ] ");
      if (/^\s*- \[ \]\s+/.test(line)) return line.replace(/^(\s*)- \[ \]\s+/, "$1- [x] ");
      const match = /^(\s*)(.*)$/.exec(line);
      return `${match?.[1] ?? ""}- [ ] ${match?.[2] ?? line}`;
    });
    const replacement = updated.join("\n");
    const blockStart = lineStarts[startLine];
    const blockEnd = blockStart + block.join("\n").length;
    const firstDelta = updated[0].length - block[0].length;
    const totalDelta = replacement.length - block.join("\n").length;
    const nextStart = Math.max(0, start + firstDelta);
    const nextEnd = Math.max(nextStart, end + totalDelta);
    commitTextareaContent(
      content.slice(0, blockStart) + replacement + content.slice(blockEnd),
      start === end ? nextStart : nextStart,
      start === end ? nextStart : nextEnd,
    );
  }

  function onTextareaKeydown(event: KeyboardEvent) {
    if (handleHistoryKeys(event)) return;
    if (handleMultiCursorKey(event)) return;
    if (wikiOpen && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (wikiItems.length > 0) wikiIndex = (wikiIndex + 1) % wikiItems.length;
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (wikiItems.length > 0) wikiIndex = (wikiIndex - 1 + wikiItems.length) % wikiItems.length;
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        wikiOpen = false;
        return;
      }
      event.preventDefault();
      const picked = wikiItems[wikiIndex];
      if (picked) chooseWiki(picked.title);
      else wikiOpen = false;
      return;
    }
    if (slashOpen && ["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key)) {
      // Handled by SlashMenu's window listener.
      return;
    }
    if (handleFormatShortcut(event)) return;
    if (handleMoveLine(event)) return;
    if (event.key === "Enter" && handleSmartEnter(event)) return;
    if (event.key === "Tab") {
      event.preventDefault();
      handleIndent(event);
      return;
    }
    if (handleAutoPair(event)) return;
    if (event.key === "Escape" && findOpen) {
      findOpen = false;
    }
  }

  function onTextareaInput(event: Event) {
    if (trashed) return;
    clearExtraCursors();
    const element = event.currentTarget as HTMLTextAreaElement;
    const raw = element.value;
    const value = repairMojibake(raw);
    if (value !== raw) {
      // Keep the caret after the repaired text.
      const caret = Math.max(0, Math.min(value.length, (element.selectionStart ?? raw.length) + value.length - raw.length));
      element.value = value;
      element.setSelectionRange(caret, caret);
    }
    content = value;
    markDirty(true);
    updateSlash();
    updateWiki();
    rememberCaret();
    centerCaretInFocus();
  }

  /** Typing in the rendered preview writes Markdown back into the note. */
  function onReaderInput() {
    if (trashed || lockedView || !readerEl) return;
    readerEditing = true;
    // Moving nodes while an IME composes would break the composition.
    if (!composing) normalizeReaderTasks(readerEl);
    content = htmlToMarkdown(readerEl);
    markDirty(true);
    centerCaretInFocus();
    scheduleLivePreview();
    // A finished marker turns into its block at once, so the checklist shows
    // before the first task letter is typed.
    if (LIVE_RENDER_RE.test(caretBlockText())) {
      clearTimeout(liveTimer);
      liveTimer = setTimeout(runLivePreview, 20);
    }
    rememberReaderPosition();
  }

  /** True when the note has Markdown that renders differently from its source. */
  function hasLiveMarkdown(text: string): boolean {
    return /(^|\n)\s*(#{1,6}\s|[-*+]\s+|\d+[.)]\s+|>\s|```)|\[[^\]\n]+\]\([^)\s]+\)|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|`[^`\n]+`/.test(
      text,
    );
  }

  /** Sets a selection inside the preview from plain-text character offsets. */
  function restoreReaderPlainSelection(root: HTMLElement, start: number, end: number) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let total = 0;
    let node = walker.nextNode() as Text | null;
    while (node) {
      total += node.length;
      node = walker.nextNode() as Text | null;
    }
    const clampedStart = Math.min(Math.max(start, 0), total);
    const clampedEnd = Math.min(Math.max(end, clampedStart), total);
    let startNode: Text | null = null;
    let endNode: Text | null = null;
    let startOffset = 0;
    let endOffset = 0;
    let position = 0;
    walker.currentNode = root;
    node = walker.nextNode() as Text | null;
    while (node) {
      const nextPosition = position + node.length;
      if (!startNode && clampedStart <= nextPosition) {
        startNode = node;
        startOffset = clampedStart - position;
      }
      if (clampedEnd <= nextPosition) {
        endNode = node;
        endOffset = clampedEnd - position;
        break;
      }
      position = nextPosition;
      node = walker.nextNode() as Text | null;
    }
    root.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    if (startNode && endNode) {
      range.setStart(startNode, startOffset);
      range.setEnd(endNode, endOffset);
    } else {
      range.selectNodeContents(root);
      range.collapse(false);
    }
    selection.removeAllRanges();
    selection.addRange(range);
    savedRange = range.cloneRange();
  }

  /** A block whose marker is complete becomes a real element at once. */
  const LIVE_RENDER_RE = /(^|\n)\s*(#{1,6}\s|[-*+]\s+\[[ xX]\])\s*$/;

  /** The caret place is a block plus a character offset inside it. A redraw
      keeps the same blocks, so this place survives it; a flat offset over the
      whole note did not, and the caret jumped to another line. */
  interface ReaderCaretModel {
    block: number;
    offset: number;
    /** The caret sat at the end of a rule line ("---"). */
    ruleAtEnd?: boolean;
  }

  /** Text nodes of one block, in order, without the check boxes and fold
      arrows the renderer adds. */
  function blockTextNodes(block: Element): Text[] {
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = (node as Text).parentElement;
        if (parent?.closest(".md-check, .md-fold")) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
    return nodes;
  }

  /** Text of a block, with a line break for every `<br>`. Markdown typed at the
      start of a new line inside one paragraph still has to be seen. */
  function blockPlainText(block: Element): string {
    let text = "";
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const parent = (node as Text).parentElement;
        if (parent?.closest(".md-check, .md-fold")) return;
        text += node.nodeValue ?? "";
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const element = node as HTMLElement;
      if (element.tagName === "BR") {
        text += "\n";
        return;
      }
      for (const child of Array.from(element.childNodes)) walk(child);
    };
    walk(block);
    return text;
  }

  /** Where the caret sits now, as a block plus a character offset. */
  function captureReaderCaret(): ReaderCaretModel | null {
    const root = readerEl;
    if (!root) return null;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return null;
    let block: Element | null =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as Element)
        : range.startContainer.parentElement;
    while (block && block.parentElement !== root) block = block.parentElement;
    if (!block) return null;
    const index = Array.from(root.children).indexOf(block);
    if (index < 0) return null;
    const texts = blockTextNodes(block);
    let offset = 0;
    for (const text of texts) {
      if (text === range.startContainer) {
        offset += Math.min(range.startOffset, text.length);
        break;
      }
      // A caret after this whole text node counts all of it.
      if (range.comparePoint(text, text.length) < 0) offset += text.length;
      else break;
    }
    const total = texts.reduce((sum, node) => sum + node.length, 0);
    // A rule typed on the last line becomes a block of its own, and the caret
    // has to pass it instead of going back to the word before it.
    const lastLine = blockPlainText(block).split("\n").pop() ?? "";
    const ruleAtEnd = offset >= total && /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(lastLine);
    return { block: index, offset, ruleAtEnd };
  }

  /** Puts the caret back on a block and offset from `captureReaderCaret`.
      `editing` keeps the preview live; a blur only puts the place back. */
  function restoreReaderCaret(
    model: ReaderCaretModel | null,
    focus = false,
    editing = true,
  ): boolean {
    const root = readerEl;
    if (!root || !model) return false;
    const blocks = Array.from(root.children);
    if (blocks.length === 0) return false;
    const block = blocks[Math.min(Math.max(model.block, 0), blocks.length - 1)];
    const texts = blockTextNodes(block);
    let remaining = Math.max(0, model.offset);
    let target: Text | null = null;
    let targetOffset = 0;
    for (const text of texts) {
      if (remaining <= text.length) {
        target = text;
        targetOffset = remaining;
        break;
      }
      remaining -= text.length;
    }
    if (focus) root.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) return false;
    const range = document.createRange();
    if (target) {
      range.setStart(target, targetOffset);
    } else if (block instanceof HTMLElement) {
      // An empty block still takes the caret; in a task the text span is the
      // place to type in, not the item around the box.
      const editable = block.querySelector<HTMLElement>(".md-task-text") ?? block;
      range.selectNodeContents(editable);
      range.collapse(false);
    } else {
      return false;
    }
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    savedRange = range.cloneRange();
    if (editing) readerEditing = true;
    if (focus) {
      const holder: Element = target?.parentElement ?? block;
      const box = holder.getBoundingClientRect();
      const pane = root.getBoundingClientRect();
      if (box.top < pane.top + 24 || box.bottom > pane.bottom - 24) {
        holder.scrollIntoView({ block: "nearest" });
      }
    }
    return true;
  }

  /** Text of the block under the caret, without check boxes and fold arrows. */
  function caretBlockText(): string {
    const root = readerEl;
    const model = captureReaderCaret();
    if (!root || !model) return "";
    const block = root.children[model.block] as HTMLElement | undefined;
    if (!block) return "";
    return blockPlainText(block);
  }

  /** Remembers the caret place of the open note. */
  function rememberReaderPosition() {
    const current = note;
    if (!current) return;
    const model = captureReaderCaret();
    if (model) caretMemory.set(current.id, model);
  }

  /** Re-renders formatted Markdown after the user pauses in the preview. */
  function scheduleLivePreview() {
    clearTimeout(liveTimer);
    if (!preview || composing || !readerEditing) return;
    liveTimer = setTimeout(runLivePreview, 450);
  }

  /** Redraws the note once the block under the caret became real Markdown.
      Plain typing never redraws, so the caret cannot jump mid-word. */
  function runLivePreview() {
    if (!preview || composing || !readerEditing || !readerEl) return;
    const caret = captureReaderCaret();
    if (!caret) return;
    const block = readerEl.children[caret.block] as HTMLElement | undefined;
    const blockText = block ? blockPlainText(block) : "";
    if (!hasLiveMarkdown(blockText)) return;
    const html = renderMarkdown(content, imageAssets);
    if (html === previewHtml && readerEl.innerHTML === html) return;
    // A checklist line becomes a list, so the caret belongs in the new box.
    const taskLine = /(^|\n)\s*[-*+]\s+\[[ xX]\]/.test(blockText);
    refreshPreview();
    void tick().then(() => {
      if (!preview || !readerEl) return;
      if (taskLine) focusEmptyTask(caret);
      else restoreReaderCaret(caret);
      readerEditing = true;
      layoutImages();
      centerCaretInFocus();
    });
  }

  /** Saves a clipboard image and links it in the note. */
  async function attachImage(image: File, at: "textarea" | "reader") {
    const ext = (image.type.split("/")[1] ?? "png").toLowerCase();
    try {
      const base64 = (await readFileAsBase64(image)).split(",")[1] ?? "";
      const name = await api.saveAttachment(base64, ext);
      const markdown = `![صورة](noteimg://${name})`;
      if (at === "textarea") {
        insertText(`\n${markdown}\n`);
      } else {
        // The file is loaded before the picture is placed, so the preview shows
        // it straight away instead of an empty frame.
        try {
          imageAssets = { ...imageAssets, [name]: await api.readAttachment(name) };
        } catch {
          imageAssets = { ...imageAssets, [name]: "" };
        }
        insertMarkdownInReader(markdown);
      }
      store.toast("أُضيفت الصورة");
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  /** A picture dropped on the window arrives as a stored attachment name. */
  function onAttachedImage(event: Event) {
    const name = (event as CustomEvent<string>).detail;
    if (!name || trashed || note?.isLocked) return;
    insertDroppedImage(`![صورة](noteimg://${name})`);
    store.toast("أُضيفت الصورة");
  }

  /** A dropped picture goes where the caret is; when the editor does not have
      the caret it is appended, so it never turns the first line into the title. */
  function insertDroppedImage(markdown: string) {
    if (textarea && document.activeElement === textarea) {
      insertText(`\n${markdown}\n`);
      return;
    }
    const base = content.replace(/\s+$/, "");
    content = `${base}${base ? "\n\n" : ""}${markdown}\n`;
    markDirty();
  }

  /**
   * Puts text at the caret of the editable preview. Typing Markdown in directly
   * would come back escaped (`\[`, `\]`), so a plain marker goes in first and
   * is swapped for the real Markdown before the preview is drawn again. The
   * marker pass is not an undo step of its own: Ctrl+Z must return to the text
   * as it was before the paste, never to the marker.
   */
  function insertMarkdownInReader(markdown: string) {
    const marker = `NRMD${Date.now().toString(36).toUpperCase()}END`;
    const { before, placed } = insertReaderNodes([document.createTextNode(marker)]);
    if (placed && content.includes(marker)) {
      content = content.replace(marker, markdown);
    } else {
      // No caret inside the preview: the text goes after the last line.
      const base = content.replace(/\s+$/, "");
      content = `${base}${base ? "\n\n" : ""}${markdown}`;
    }
    // The preview is redrawn for Markdown that only renders after a conversion
    // (bold, headings, …).
    finishReaderInsert(before, true);
  }

  /** The caret, when it sits inside the editable preview. */
  function readerCaret(): Range | null {
    const root = readerEl;
    if (!root) return null;
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      if (root.contains(range.commonAncestorContainer)) return range;
    }
    // Redrawing the preview drops the selection; the last place the caret was
    // seen inside the note is still where a paste belongs.
    const saved = savedRange;
    if (!saved) return null;
    const node = saved.commonAncestorContainer;
    if (!node.isConnected || !root.contains(node)) return null;
    return saved;
  }

  /** Remembers the caret's place so a redraw cannot lose where a paste goes. */
  function rememberReaderCaret() {
    const root = readerEl;
    if (!root) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      selectedText = "";
      if (preview) sourcePeek = "";
      return;
    }
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) {
      if (preview) sourcePeek = "";
      return;
    }
    savedRange = range.cloneRange();
    if (preview) {
      selectedText = range.collapsed ? "" : selection.toString();
      if (range.collapsed && !trashed && !lockedView) {
        const node = range.startContainer;
        const element =
          node.nodeType === Node.ELEMENT_NODE
            ? (node as HTMLElement)
            : node.parentElement;
        const block = element?.closest<HTMLElement>("h1,h2,h3,h4,h5,h6,p,li,blockquote,pre");
        if (block && root.contains(block) && !element?.closest("table")) {
          const source = markdownForBlock(block);
          sourcePeek = source && source !== (block.textContent ?? "").trim() ? source : "";
        } else {
          sourcePeek = "";
        }
      } else {
        sourcePeek = "";
      }
      if (focusMode) centerCaretInFocus();
    }
  }

  /** Markdown source of one rendered block, for the current-line peek. */
  function markdownForBlock(block: HTMLElement): string {
    if (!readerEl || block.closest("table")) return "";
    const temp = document.createElement("div");
    const clone = block.cloneNode(true) as HTMLElement;
    if (block.tagName === "LI") {
      const list = document.createElement(block.parentElement?.tagName === "OL" ? "ol" : "ul");
      list.appendChild(clone);
      temp.appendChild(list);
    } else if (block.tagName === "P" && block.parentElement?.tagName === "BLOCKQUOTE") {
      const quote = document.createElement("blockquote");
      quote.appendChild(clone);
      temp.appendChild(quote);
    } else {
      temp.appendChild(clone);
    }
    return htmlToMarkdown(temp).trim();
  }

  /**
   * Places nodes at the caret of the editable preview and writes the result
   * back into the note. The browser's own command-based insertion dropped the
   * caret now and then (the paste then landed at the end of the note), so the
   * selection range is used directly. `placed` is false when the preview does
   * not hold the caret; the caller then appends its text instead.
   */
  function insertReaderNodes(nodes: Node[]): { before: string; placed: boolean } {
    const before = content;
    const range = readerCaret();
    if (!readerEl || !range) return { before, placed: false };
    range.deleteContents();
    const fragment = document.createDocumentFragment();
    for (const node of nodes) fragment.appendChild(node);
    const last = fragment.lastChild;
    range.insertNode(fragment);
    if (last) {
      const selection = window.getSelection();
      const after = document.createRange();
      after.setStartAfter(last);
      after.collapse(true);
      savedRange = after.cloneRange();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(after);
      }
    }
    readerEditing = true;
    content = htmlToMarkdown(readerEl);
    return { before, placed: true };
  }

  /**
   * A single undo step and save for anything inserted into the preview.
   * `render` redraws the preview from the Markdown; when the nodes are already
   * in the preview (a pasted link or text) it is skipped, because redrawing
   * would throw away the caret that was just placed after them.
   */
  function finishReaderInsert(before: string, render = false) {
    recordHistoryFrom(before);
    scheduleAutosave();
    if (render) refreshPreview();
  }

  /** A pasted link becomes a real link at the caret, labelled with the site. */
  function pasteLinkInReader(url: string, label: string, markdown: string) {
    const anchor = document.createElement("a");
    anchor.setAttribute("href", url);
    anchor.textContent = label || url;
    const { before, placed } = insertReaderNodes([anchor]);
    if (placed) {
      // The link is already in the preview and the caret is right after it, so
      // a redraw would only undo that.
      finishReaderInsert(before);
      return;
    }
    const base = content.replace(/\s+$/, "");
    content = `${base}${base ? "\n\n" : ""}${markdown}`;
    finishReaderInsert(before, true);
    placeCaretAtEnd();
  }

  /** Pasted lines become text plus breaks, which is what the renderer draws. */
  function textNodes(text: string): Node[] {
    const nodes: Node[] = [];
    text.split(/\r?\n/).forEach((line, index) => {
      if (index > 0) nodes.push(document.createElement("br"));
      if (line) nodes.push(document.createTextNode(line));
    });
    return nodes;
  }

  /** Pasted text stays text; a bare address is kept exactly as it was copied. */
  function pasteTextInReader(text: string, bareUrl = false) {
    const { before, placed } = insertReaderNodes(textNodes(text));
    if (!placed) {
      const base = content.replace(/\s+$/, "");
      content = `${base}${base ? "\n\n" : ""}${text}`;
      finishReaderInsert(before, true);
      placeCaretAtEnd();
      return;
    }
    if (bareUrl) {
      // The renderer escapes Markdown characters; a copied address must not be
      // saved with backslashes in it.
      content = content.replace(escapeText(text), text);
    }
    finishReaderInsert(before);
  }

  /** Text appended to the note ends the note, so the caret goes there too. */
  function placeCaretAtEnd() {
    void tick().then(() => {
      const root = readerEl;
      if (!root) return;
      root.focus();
      const selection = window.getSelection();
      if (!selection) return;
      const range = document.createRange();
      range.selectNodeContents(root);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
      savedRange = range.cloneRange();
      readerEditing = true;
    });
  }

  /** Ctrl+Shift+V marks the paste that follows as plain, so it keeps the URL. */
  function onPasteShortcut(event: KeyboardEvent) {
    if (!(event.ctrlKey || event.metaKey) || !event.shiftKey) return;
    if (shortcutKey(event) !== "v") return;
    plainPaste = true;
    clearTimeout(plainPasteTimer);
    plainPasteTimer = setTimeout(() => (plainPaste = false), 500);
  }

  /** Reads and resets the plain-paste mark for one paste event. */
  function takePlainPaste(): boolean {
    const plain = plainPaste;
    plainPaste = false;
    clearTimeout(plainPasteTimer);
    return plain;
  }

  /** Undo also works when the caret left the note (a toolbar button keeps the
      focus), without touching other text fields such as search or tags. */
  function onWindowHistoryKey(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target === textarea || target.closest(".reader")) return;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable) {
      return;
    }
    handleHistoryKeys(event);
  }

  /** Remembers where the caret sits in the raw editor. */
  function rememberCaret() {
    if (!textarea) return;
    savedCaret = {
      id: note?.id ?? null,
      start: textarea.selectionStart,
      end: textarea.selectionEnd,
      scrollTop: textarea.scrollTop,
      value: textarea.value,
    };
    selectedText =
      textarea.selectionStart !== textarea.selectionEnd
        ? textarea.value.slice(textarea.selectionStart, textarea.selectionEnd)
        : "";
  }

  function onTextareaCaret() {
    rememberCaret();
    centerCaretInFocus();
    if (wikiOpen) updateWiki();
    if (extraCursors.length > 0) updateCursorMarks();
  }

  function clearExtraCursors() {
    if (extraCursors.length === 0 && cursorMarks.length === 0) return;
    extraCursors = [];
    cursorMarks = [];
  }

  /** Copies textarea typography and wrapping into a hidden measuring div. */
  function styleTextMirror(element: HTMLTextAreaElement, mirror: HTMLDivElement) {
    const style = getComputedStyle(element);
    mirror.style.cssText =
      "position:fixed;top:0;left:-9999px;visibility:hidden;pointer-events:none;margin:0;" +
      "overflow:hidden;white-space:pre-wrap;overflow-wrap:break-word;border-style:solid;";
    mirror.style.boxSizing = style.boxSizing;
    mirror.style.width = `${element.clientWidth}px`;
    mirror.style.padding = style.padding;
    mirror.style.borderWidth = style.borderWidth;
    mirror.style.borderColor = "transparent";
    mirror.style.fontFamily = style.fontFamily;
    mirror.style.fontSize = style.fontSize;
    mirror.style.fontWeight = style.fontWeight;
    mirror.style.fontStyle = style.fontStyle;
    mirror.style.fontVariant = style.fontVariant;
    mirror.style.fontKerning = style.fontKerning;
    mirror.style.lineHeight = style.lineHeight;
    mirror.style.letterSpacing = style.letterSpacing;
    mirror.style.wordSpacing = style.wordSpacing;
    mirror.style.tabSize = style.tabSize;
    mirror.style.whiteSpace = element.wrap === "off" ? "pre" : style.whiteSpace;
    mirror.style.overflowWrap = style.overflowWrap || "break-word";
    mirror.style.wordBreak = style.wordBreak;
    mirror.style.direction = style.direction;
    mirror.style.textAlign = style.textAlign;
    mirror.style.textIndent = style.textIndent;
    mirror.style.unicodeBidi = style.unicodeBidi;
  }

  function scheduleRawFindMarks() {
    clearTimeout(findMarksTimer);
    findMarksTimer = setTimeout(() => {
      if (!preview && textarea && findOpen) measureRawFindMarks();
    }, 60);
  }

  /** Computes content-space boxes for search matches behind the raw textarea. */
  function measureRawFindMarks() {
    const element = textarea;
    if (!element || preview || !findOpen || matches.length === 0) {
      rawFindMarks = [];
      return;
    }
    if (!findMirror) {
      const mirror = document.createElement("div");
      mirror.setAttribute("aria-hidden", "true");
      document.body.appendChild(mirror);
      findMirror = mirror;
    }
    const mirror = findMirror;
    styleTextMirror(element, mirror);
    mirror.textContent = content;
    const textNode = mirror.firstChild as Text | null;
    if (!textNode) {
      rawFindMarks = [];
      return;
    }
    const box = element.getBoundingClientRect();
    const parentBox = element.parentElement?.getBoundingClientRect() ?? box;
    const mirrorBox = mirror.getBoundingClientRect();
    const range = document.createRange();
    const marks: typeof rawFindMarks = [];
    const limit = Math.min(matches.length, 300);
    let totalRects = 0;
    for (let index = 0; index < limit; index += 1) {
      const hit = matches[index];
      range.setStart(textNode, Math.min(Math.max(hit.start, 0), textNode.length));
      range.setEnd(textNode, Math.min(Math.max(hit.end, 0), textNode.length));
      for (const rect of Array.from(range.getClientRects())) {
        if (totalRects >= 600) break;
        totalRects += 1;
        marks.push({
          left: box.left - parentBox.left + (rect.left - mirrorBox.left),
          top: box.top - parentBox.top + (rect.top - mirrorBox.top),
          width: rect.width,
          height: rect.height,
          current: index === findCurrent,
        });
      }
      if (totalRects >= 600) break;
    }
    rawFindMarks = marks;
  }

  function onTextareaScroll() {
    const element = textarea;
    if (element) {
      rawScrollLeft = element.scrollLeft;
      rawScrollTop = element.scrollTop;
    }
    updateCursorMarks();
  }

  /** Measures extra caret positions in a hidden copy of the textarea text. */
  function updateCursorMarks() {
    const element = textarea;
    if (!element || preview || extraCursors.length === 0) {
      cursorMarks = [];
      return;
    }
    if (!cursorMirror) {
      const mirror = document.createElement("div");
      mirror.setAttribute("aria-hidden", "true");
      document.body.appendChild(mirror);
      cursorMirror = mirror;
    }
    const mirror = cursorMirror;
    styleTextMirror(element, mirror);
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const parentBox = element.parentElement?.getBoundingClientRect() ?? box;
    const lineHeight = parseFloat(style.lineHeight) || 24;
    cursorMarks = extraCursors.map((position) => {
      const clamped = Math.min(Math.max(position, 0), content.length);
      mirror.textContent = content.slice(0, clamped);
      const marker = document.createElement("span");
      marker.textContent = "\u200b";
      mirror.appendChild(marker);
      return {
        left: box.left - parentBox.left + marker.offsetLeft - element.scrollLeft,
        top: box.top - parentBox.top + marker.offsetTop - element.scrollTop,
        height: lineHeight,
      };
    });
  }

  function onTextareaMouseDown(event: MouseEvent) {
    if (!event.ctrlKey && !event.metaKey) {
      clickPrimary = null;
      return;
    }
    clickPrimary = textarea?.selectionStart ?? 0;
  }

  /** Ctrl+Click adds or removes an extra cursor; a plain click clears them. */
  function onTextareaClick(event: MouseEvent) {
    if (!event.ctrlKey && !event.metaKey) {
      clearExtraCursors();
      onTextareaCaret();
      return;
    }
    const element = textarea;
    if (!element) return;
    const clicked = element.selectionStart ?? 0;
    const base = clickPrimary ?? clicked;
    clickPrimary = null;
    if (clicked === base) return;
    if (extraCursors.includes(clicked)) {
      extraCursors = extraCursors.filter((position) => position !== clicked);
    } else {
      extraCursors = normalizeCursors([...extraCursors, clicked], content.length).filter(
        (position) => position !== base,
      );
    }
    element.setSelectionRange(base, base);
    rememberCaret();
    updateCursorMarks();
  }

  function applyMultiEdit(result: MultiCursorResult) {
    const before = content;
    content = result.text;
    extraCursors = normalizeCursors(result.extras, content.length).filter(
      (position) => position !== result.primary,
    );
    recordHistoryFrom(before);
    scheduleAutosave();
    slashOpen = false;
    wikiOpen = false;
    void tick().then(() => {
      const element = textarea;
      if (!element) return;
      element.focus({ preventScroll: true });
      element.setSelectionRange(result.primary, result.primary);
      rememberCaret();
      updateCursorMarks();
      centerCaretInFocus();
    });
  }

  /** Typing, Enter, Tab and deletion apply to every active cursor. */
  function handleMultiCursorKey(event: KeyboardEvent): boolean {
    if (extraCursors.length === 0) return false;
    const element = textarea;
    if (!element) return false;
    if (event.isComposing || event.key === "Process") {
      clearExtraCursors();
      return false;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      clearExtraCursors();
      return true;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      clearExtraCursors();
      return false;
    }
    const start = element.selectionStart ?? 0;
    const end = element.selectionEnd ?? start;
    if (start !== end) {
      clearExtraCursors();
      return false;
    }
    let result: MultiCursorResult | null = null;
    if (event.key === "Backspace") {
      result = multiDelete(content, start, extraCursors, "backward");
    } else if (event.key === "Delete") {
      result = multiDelete(content, start, extraCursors, "forward");
    } else if (event.key === "Enter") {
      result = multiInsert(content, start, extraCursors, "\n");
    } else if (event.key === "Tab") {
      if (event.shiftKey) {
        clearExtraCursors();
        return false;
      }
      result = multiInsert(content, start, extraCursors, "\t");
    } else if (event.key.length === 1) {
      result = multiInsert(content, start, extraCursors, event.key);
    }
    if (!result) return false;
    event.preventDefault();
    applyMultiEdit(result);
    return true;
  }

  /** Focus / typewriter mode: keeps the caret line near the screen centre. */
  function centerCaretInFocus() {
    if (!focusMode) return;
    requestAnimationFrame(() => {
      if (!focusMode) return;
      if (textarea && !preview && document.activeElement === textarea) {
        const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 24;
        const before = textarea.value.slice(0, textarea.selectionStart ?? 0);
        const line = before.split("\n").length - 1;
        const target = line * lineHeight - textarea.clientHeight / 2 + lineHeight / 2;
        textarea.scrollTop = Math.max(0, target);
        return;
      }
      if (!preview || !readerEl) return;
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);
      if (!readerEl.contains(range.commonAncestorContainer)) return;
      const rects = range.getClientRects();
      let top = 0;
      if (rects.length > 0) {
        top = rects[rects.length - 1].top;
      } else {
        const node = range.startContainer;
        const element =
          node.nodeType === Node.ELEMENT_NODE
            ? (node as HTMLElement)
            : node.parentElement;
        const box = element?.getBoundingClientRect();
        if (!box) return;
        top = box.top;
      }
      const rootRect = readerEl.getBoundingClientRect();
      readerEl.scrollTop += top - rootRect.top - readerEl.clientHeight / 2 + 12;
    });
  }

  function toggleFocusMode() {
    focusMode = !focusMode;
    if (focusMode) {
      closePopovers();
      store.toast("وضع التركيز — اضغط Esc للخروج");
    }
    void tick().then(() => {
      if (!preview) textarea?.focus();
      else readerEl?.focus();
      centerCaretInFocus();
    });
  }

  /** The window lost focus (minimize, desktop, another app): keep the caret. */
  function onEditorWindowBlur() {
    if (textarea) rememberCaret();
    // The preview keeps its place per note, even when no element blur fires.
    if (preview && readerEl) rememberReaderPosition();
    restoreCaretOnFocus = !!savedCaret && savedCaret.id === (note?.id ?? null);
  }

  /** A click after coming back decides the caret itself; remember when. */
  function onEditorPointerDown() {
    lastPointerAt = Date.now();
  }

  /** Back in the app: WebView2 can put the focused textarea at offset 0, so
      put the remembered caret back once the focus settles. */
  function onEditorWindowFocus() {
    if (!restoreCaretOnFocus) return;
    restoreCaretOnFocus = false;
    const saved = savedCaret;
    if (!saved) return;
    setTimeout(() => {
      // A fresh click places the caret itself: never override it.
      if (Date.now() - lastPointerAt < 200) return;
      if (!textarea || !saved) return;
      if (saved.id !== (note?.id ?? null)) return;
      if (textarea.value !== saved.value) return;
      const active = document.activeElement as HTMLElement | null;
      const tag = active?.tagName ?? "";
      if (
        active !== textarea &&
        (tag === "INPUT" || tag === "TEXTAREA" || active?.isContentEditable)
      ) {
        return;
      }
      const max = textarea.value.length;
      const start = Math.min(Math.max(saved.start, 0), max);
      const end = Math.min(Math.max(saved.end, start), max);
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(start, end);
      textarea.scrollTop = saved.scrollTop;
    }, 0);
  }

  onMount(() => {
    window.addEventListener("noterust:attach-image", onAttachedImage);
    window.addEventListener("keydown", onPasteShortcut, true);
    window.addEventListener("keydown", onWindowHistoryKey);
    window.addEventListener("blur", onEditorWindowBlur);
    window.addEventListener("focus", onEditorWindowFocus);
    window.addEventListener("pointerdown", onEditorPointerDown, true);
    window.addEventListener("beforeunload", flushDraft);
    window.addEventListener("pagehide", flushDraft);
    const onFocusEscape = (event: KeyboardEvent) => {
      if (focusMode && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        toggleFocusMode();
      }
    };
    const onCompositionStart = () => {
      composing = true;
      clearExtraCursors();
      clearTimeout(liveTimer);
    };
    const onCompositionEnd = () => {
      composing = false;
      scheduleLivePreview();
    };
    window.addEventListener("keydown", onFocusEscape, true);
    window.addEventListener("compositionstart", onCompositionStart, true);
    window.addEventListener("compositionend", onCompositionEnd, true);
    document.addEventListener("selectionchange", rememberReaderCaret);
    return () => {
      window.removeEventListener("noterust:attach-image", onAttachedImage);
      window.removeEventListener("keydown", onPasteShortcut, true);
      window.removeEventListener("keydown", onWindowHistoryKey);
      window.removeEventListener("blur", onEditorWindowBlur);
      window.removeEventListener("focus", onEditorWindowFocus);
      window.removeEventListener("pointerdown", onEditorPointerDown, true);
      window.removeEventListener("beforeunload", flushDraft);
      window.removeEventListener("pagehide", flushDraft);
      window.removeEventListener("keydown", onFocusEscape, true);
      window.removeEventListener("compositionstart", onCompositionStart, true);
      window.removeEventListener("compositionend", onCompositionEnd, true);
      document.removeEventListener("selectionchange", rememberReaderCaret);
      clearTimeout(plainPasteTimer);
    };
  });

  function clipboardImage(event: ClipboardEvent): File | undefined {
    const items = event.clipboardData?.items;
    if (!items) return undefined;
    return Array.from(items)
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .find((file): file is File => !!file);
  }

  /**
   * Images are saved and linked; a pasted link keeps the site's name
   * (`[gmxios](https://…)`). Ctrl+Shift+V keeps the bare text instead.
   */
  async function onTextareaPaste(event: ClipboardEvent) {
    if (trashed || note?.isLocked) return;
    clearExtraCursors();
    const plain = takePlainPaste();
    const image = clipboardImage(event);
    if (image) {
      event.preventDefault();
      await attachImage(image, "textarea");
      return;
    }
    const data = event.clipboardData;
    if (!data) return;
    const html = data.getData("text/html");
    const url = clipboardLink(data.getData("text/plain") ?? "", html);
    // Anything that is not one link is exactly what the browser pastes itself.
    if (!url) return;
    event.preventDefault();
    if (plain) {
      // Ctrl+Shift+V keeps the bare address.
      insertText(url);
      return;
    }
    const element = textarea;
    const start = element?.selectionStart ?? 0;
    const end = element?.selectionEnd ?? start;
    const selected = element && end > start ? content.slice(start, end) : "";
    if (selected.trim() !== "") {
      // Pasting a link on selected text makes that text the link label.
      const label = selected.replace(/([\\\[\]`*_])/g, "\\$1");
      insertText(`[${label}](${url})`);
    } else {
      insertText(markdownLink(url, html));
    }
  }

  /** Inside the preview, images and links are placed, text pastes as plain. */
  async function onReaderPaste(event: ClipboardEvent) {
    if (trashed || lockedView) return;
    const plain = takePlainPaste();
    const image = clipboardImage(event);
    if (image) {
      event.preventDefault();
      await attachImage(image, "reader");
      return;
    }
    const data = event.clipboardData;
    if (!data) return;
    const text = repairMojibake(data.getData("text/plain") ?? "");
    const html = data.getData("text/html");
    const url = clipboardLink(text, html);
    // No text and no single link: the webview's own rich paste does better.
    if (!url && !text) return;
    event.preventDefault();
    if (plain) {
      // Ctrl+Shift+V: the bare address, with no site name and no link around it.
      pasteTextInReader(url || text, !!url);
      return;
    }
    if (url) {
      const selection = window.getSelection();
      const selected =
        selection && !selection.isCollapsed && readerEl?.contains(selection.anchorNode)
          ? selection.toString().replace(/\n+/g, " ").trim()
          : "";
      if (selected) {
        const label = selected.replace(/([\\\[\]`*_])/g, "\\$1");
        insertMarkdownInReader(`[${label}](${url})`);
      } else {
        pasteLinkInReader(url, siteName(url, html), markdownLink(url, html));
      }
      return;
    }
    pasteTextInReader(text);
  }

  function readFileAsBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(reader.error ?? new Error("تعذر قراءة الصورة"));
      reader.readAsDataURL(file);
    });
  }

  /** Loads every `noteimg://` file the note references, once per file. */
  async function loadNoteImages(text: string) {
    // Runs on every keystroke: notes without pictures must cost almost nothing.
    if (!text.includes("noteimg://")) return;
    const names = new Set<string>();
    for (const match of text.matchAll(/!\[[^\]]*\]\(noteimg:\/\/([^)\s]+)/g)) {
      names.add(match[1]);
    }
    for (const name of names) {
      if (imageAssets[name] !== undefined || loadingImages.has(name)) continue;
      loadingImages.add(name);
      try {
        const url = await api.readAttachment(name);
        imageAssets = { ...imageAssets, [name]: url };
      } catch {
        imageAssets = { ...imageAssets, [name]: "" };
      } finally {
        loadingImages.delete(name);
      }
    }
  }

  async function copyCode(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      store.toast("تم نسخ الكود كاملاً");
    } catch {
      store.toast("تعذر النسخ", "error");
    }
  }

  /** Puts the caret right after an element inside the editable preview. */
  function placeCaretAfter(element: HTMLElement) {
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.setStartAfter(element);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    readerEditing = true;
  }

  /** Blank space under the note becomes the next line the user types on. */
  function placeCaretOnNewLine() {
    if (!readerEl) return;
    let last = readerEl.lastElementChild as HTMLElement | null;
    const reusable =
      !!last &&
      last.tagName === "P" &&
      !(last.textContent ?? "").trim() &&
      !last.querySelector("img, table, ul, ol, pre");
    if (!reusable) {
      const paragraph = document.createElement("p");
      paragraph.appendChild(document.createElement("br"));
      readerEl.appendChild(paragraph);
      last = paragraph;
    }
    readerEl.focus();
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(last);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    readerEditing = true;
  }

  /** A note link goes to the system browser with Ctrl (or ⌘) held. */
  async function openLink(href: string) {
    const url = href.trim();
    if (!/^https?:\/\//i.test(url)) {
      store.toast("رابط غير مدعوم", "error");
      return;
    }
    try {
      await api.openExternal(url);
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  /** Zoom/rotate buttons and the code-block copy button live in the preview. */
  function toggleHeadingFold(heading: HTMLElement) {
    const root = readerEl;
    if (!root) return;
    const match = /^H([1-6])$/.exec(heading.tagName);
    if (!match) return;
    const level = Number(match[1]);
    const collapsed = !heading.classList.contains("is-folded");
    heading.classList.toggle("is-folded", collapsed);
    heading.querySelector<HTMLElement>(".md-fold")?.classList.toggle("is-folded", collapsed);
    let sibling = heading.nextElementSibling as HTMLElement | null;
    while (sibling) {
      const headingMatch = /^H([1-6])$/.exec(sibling.tagName);
      if (headingMatch && Number(headingMatch[1]) <= level) break;
      sibling.hidden = collapsed;
      sibling = sibling.nextElementSibling as HTMLElement | null;
    }
  }

  function onReaderClick(event: MouseEvent) {
    const target = event.target as HTMLElement;
    const fold = target.closest<HTMLElement>(".md-fold");
    if (fold) {
      event.preventDefault();
      event.stopPropagation();
      const heading = fold.closest<HTMLElement>("h1, h2, h3, h4, h5, h6");
      if (heading) toggleHeadingFold(heading);
      return;
    }
    // The preview is editable, so a click on a link must never navigate the
    // window itself: Ctrl (⌘) hands the address to the default browser, any
    // other click only puts the caret in the text as usual.
    const anchor = target.closest<HTMLAnchorElement>("a[href]");
    if (anchor) {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) void openLink(anchor.getAttribute("href") ?? "");
      return;
    }
    // Clicking a checklist box ticks the task off: the note text follows, so
    // the task page and the next redraw show the same state.
    const check = target.closest<HTMLElement>(".md-check");
    if (check) {
      event.preventDefault();
      if (trashed || lockedView) return;
      const root = readerEl;
      const task = check.closest<HTMLElement>(".md-task");
      if (!root || !task) return;
      const done = !check.classList.contains("on");
      check.classList.toggle("on", done);
      check.textContent = done ? "✓" : "";
      check.setAttribute("aria-checked", done ? "true" : "false");
      task.querySelector<HTMLElement>(".md-task-text")?.classList.toggle("done", done);
      const before = content;
      content = htmlToMarkdown(root);
      recordHistoryFrom(before);
      // Saving now means the task page shows the tick straight away.
      void saveNow();
      return;
    }
    const button = target.closest<HTMLElement>("button[data-act]");
    if (!button) {
      // A drag that selected text also ends with a click. That selection is
      // what the user wants to copy, so releasing the mouse must keep it.
      const highlight = window.getSelection();
      if (highlight && !highlight.isCollapsed && highlight.toString().trim() !== "") return;
      const image = target.closest<HTMLElement>("img");
      const figure = image ? image.closest<HTMLElement>(".md-image") : null;
      // Clicking an image selects it; clicking anywhere else drops the selection.
      selectImage(image ? imageIndex(figure) : null);
      // A click on a picture still has to be a place to write: the caret goes
      // right after it, and clicking the blank space starts a new line, so a
      // note whose text sits around an image is never a dead end.
      if (!trashed && !lockedView) {
        if (figure) placeCaretAfter(figure);
        else if (target === readerEl) placeCaretOnNewLine();
      }
      return;
    }
    if (button.dataset.act === "copy-code") {
      event.preventDefault();
      const code = button.parentElement?.querySelector("code")?.textContent ?? "";
      void copyCode(code);
      return;
    }
    const figure = button.closest<HTMLElement>(".md-image");
    if (!figure) return;
    event.preventDefault();
    const index = imageIndex(figure);
    if (index < 0) return;
    if (button.dataset.act === "delete-image") {
      event.stopPropagation();
      askDeleteImage(index);
      return;
    }
    if (button.dataset.act === "pick-color") {
      event.stopPropagation();
      startColorPicker(index, figure);
      return;
    }
    const image = figure.querySelector("img");
    const width = Number(figure.dataset.w ?? "0") || Math.round(image?.clientWidth ?? 0);
    const rotation = Number(figure.dataset.r ?? "0");
    const flipX = figure.dataset.fx === "1";
    const flipY = figure.dataset.fy === "1";
    let nextWidth = width;
    let nextRotation = rotation;
    let nextFlipX = flipX;
    let nextFlipY = flipY;
    switch (button.dataset.act) {
      case "zoom-in":
        nextWidth = Math.min(4000, Math.round(width * 1.25));
        break;
      case "zoom-out":
        nextWidth = Math.max(40, Math.round(width / 1.25));
        break;
      case "rotate-left":
        nextRotation = (rotation + 270) % 360;
        break;
      case "rotate-right":
        nextRotation = (rotation + 90) % 360;
        break;
      case "flip-horizontal":
        nextFlipX = !flipX;
        break;
      case "flip-vertical":
        nextFlipY = !flipY;
        break;
      case "reset":
        nextWidth = 0;
        nextRotation = 0;
        nextFlipX = false;
        nextFlipY = false;
        break;
      default:
        return;
    }
    content = setImageOptions(content, index, {
      width: nextWidth,
      rotation: nextRotation,
      flipX: nextFlipX,
      flipY: nextFlipY,
    });
    markDirty();
    // The picture is redrawn in place. Re-rendering the whole preview would
    // rebuild the tool bar under the pointer, so the next click would miss it
    // and the layout would jump on every press.
    readerEditing = true;
    figure.dataset.w = String(nextWidth);
    figure.dataset.r = String(nextRotation);
    figure.dataset.fx = nextFlipX ? "1" : "0";
    figure.dataset.fy = nextFlipY ? "1" : "0";
    const picture = figure.querySelector<HTMLImageElement>(".md-image-frame img");
    if (picture) {
      picture.style.width = nextWidth > 0 ? `${nextWidth}px` : "";
      picture.style.transform = imageTransform(nextRotation, nextFlipX, nextFlipY);
    }
    const zoomLabel = figure.querySelector<HTMLElement>(".md-image-zoom");
    if (zoomLabel) zoomLabel.textContent = nextWidth > 0 ? `${nextWidth}px` : "تلقائي";
    syncToggle(figure, "flip-horizontal", nextFlipX);
    syncToggle(figure, "flip-vertical", nextFlipY);
    layoutImages();
    void tick().then(refreshReader);
  }

  /** Keeps a mirror button's pressed look in step with the picture. */
  function syncToggle(figure: HTMLElement, act: string, on: boolean) {
    const toggle = figure.querySelector<HTMLElement>(`button[data-act="${act}"]`);
    if (!toggle) return;
    toggle.classList.toggle("is-on", on);
    toggle.setAttribute("aria-pressed", on ? "true" : "false");
  }

  /** Index of the image a preview element belongs to, or -1. */
  function imageIndex(figure: HTMLElement | null): number {
    const index = Number(figure?.dataset.img ?? "-1");
    return index >= 0 ? index : -1;
  }

  /** Highlights one image so the Delete key knows which one to remove. */
  function selectImage(index: number | null) {
    selectedImage = index === null || index < 0 ? null : index;
    if (!readerEl) return;
    for (const figure of readerEl.querySelectorAll<HTMLElement>(".md-image")) {
      figure.classList.toggle("is-selected", imageIndex(figure) === selectedImage);
    }
  }

  // -------------------------------------------------------------------------
  // Eyedropper: pick any colour out of an image in the preview
  // -------------------------------------------------------------------------

  /** `#rrggbb` for one pixel, the form colours are copied in. */
  function rgbToHex(red: number, green: number, blue: number): string {
    return `#${[red, green, blue]
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()}`;
  }

  /** The image pixel under the pointer, read from a canvas copy of the image.
      `offsetX/offsetY` are local to the picture, so a rotation is handled. */
  function sampleColor(
    current: ColorPicker,
    offsetX: number,
    offsetY: number,
  ): { hex: string; x: number; y: number } | null {
    const displayWidth = current.img.offsetWidth || 1;
    const displayHeight = current.img.offsetHeight || 1;
    const x = Math.floor((offsetX / displayWidth) * current.canvas.width);
    const y = Math.floor((offsetY / displayHeight) * current.canvas.height);
    if (x < 0 || y < 0 || x >= current.canvas.width || y >= current.canvas.height) return null;
    const pixel = current.context.getImageData(x, y, 1, 1).data;
    return { hex: rgbToHex(pixel[0], pixel[1], pixel[2]), x, y };
  }

  /** Repaints the loupe: the pixel blown up, its colour and its hex code. */
  function paintLoupe(current: ColorPicker, x: number, y: number, hex: string): void {
    const size = 11;
    const half = Math.floor(size / 2);
    current.zoom.clearRect(0, 0, size, size);
    current.zoom.imageSmoothingEnabled = false;
    current.zoom.drawImage(current.canvas, x - half, y - half, size, size, 0, 0, size, size);
    current.swatch.style.background = hex;
    current.hex.textContent = hex;
  }

  /** Copies a picked colour and says which one it was. */
  async function copyColor(hex: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(hex);
      store.toast(`تم نسخ اللون ${hex}`);
    } catch {
      store.toast(`اللون ${hex} — تعذر النسخ`, "error");
    }
  }

  /** Turns the eyedropper on for one image; the next click copies its colour. */
  function startColorPicker(index: number, figure: HTMLElement): void {
    if (picker?.index === index) {
      stopColorPicker();
      return;
    }
    stopColorPicker();
    if (trashed || lockedView) return;
    const img = figure.querySelector<HTMLImageElement>(".md-image-frame img");
    if (!img || !img.complete || img.naturalWidth === 0) {
      store.toast("انتظر اكتمال تحميل الصورة ثم أعد المحاولة", "error");
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    try {
      context.drawImage(img, 0, 0);
      // Pictures from another site taint the canvas, so fail before the loupe opens.
      context.getImageData(0, 0, 1, 1);
    } catch {
      store.toast("ألوان الصور من روابط خارجية غير متاحة — ألصق الصورة داخل الملاحظة أولاً", "error");
      return;
    }

    const loupe = document.createElement("div");
    loupe.className = "md-picker-loupe";
    loupe.dir = "ltr";
    const zoomCanvas = document.createElement("canvas");
    zoomCanvas.className = "md-picker-zoom";
    zoomCanvas.width = 11;
    zoomCanvas.height = 11;
    const zoom = zoomCanvas.getContext("2d");
    if (!zoom) return;
    const swatch = document.createElement("span");
    swatch.className = "md-picker-swatch";
    const hex = document.createElement("span");
    hex.className = "md-picker-hex";
    hex.textContent = "—";
    loupe.append(zoomCanvas, swatch, hex);
    document.body.append(loupe);

    const current: ColorPicker = {
      index,
      figure,
      img,
      canvas,
      context,
      zoom,
      swatch,
      hex,
      loupe,
      onMove: () => {},
      onLeave: () => {},
      onClick: () => {},
      onKey: () => {},
    };

    current.onMove = (event: PointerEvent) => {
      const sample = sampleColor(current, event.offsetX, event.offsetY);
      if (!sample) {
        loupe.style.display = "none";
        return;
      }
      loupe.style.display = "";
      paintLoupe(current, sample.x, sample.y, sample.hex);
      loupe.style.left = `${Math.max(8, Math.min(event.clientX + 18, window.innerWidth - 148))}px`;
      loupe.style.top = `${Math.max(8, Math.min(event.clientY + 18, window.innerHeight - 64))}px`;
    };
    current.onLeave = () => {
      loupe.style.display = "none";
    };
    current.onClick = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const sample = sampleColor(current, event.offsetX, event.offsetY);
      if (!sample) return;
      void copyColor(sample.hex);
      stopColorPicker();
    };
    current.onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      stopColorPicker();
    };

    picker = current;
    figure.classList.add("is-picking");
    img.addEventListener("pointermove", current.onMove);
    img.addEventListener("pointerleave", current.onLeave);
    img.addEventListener("click", current.onClick, true);
    document.addEventListener("keydown", current.onKey, true);
    store.toast("القطارة جاهزة: انقر على أي لون في الصورة لنسخه (Esc للإلغاء)");
  }

  /** Removes the loupe and every listener of the running eyedropper. */
  function stopColorPicker(): void {
    const current = picker;
    if (!current) return;
    picker = null;
    current.img.removeEventListener("pointermove", current.onMove);
    current.img.removeEventListener("pointerleave", current.onLeave);
    current.img.removeEventListener("click", current.onClick, true);
    document.removeEventListener("keydown", current.onKey, true);
    current.loupe.remove();
    current.figure.classList.remove("is-picking");
  }

  /** Puts the preview caret at the start or end of one element. */
  function placeReaderCaretAt(element: HTMLElement, atEnd: boolean) {
    const root = readerEl;
    if (!root) return;
    root.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(!atEnd);
    selection.removeAllRanges();
    selection.addRange(range);
    savedRange = range.cloneRange();
    readerEditing = true;
    rememberReaderCaret();
  }

  /** The text of one list item, without its check box and tick. */
  function listItemText(li: HTMLElement): string {
    return Array.from(li.childNodes)
      .filter(
        (child) =>
          !(
            child.nodeType === Node.ELEMENT_NODE &&
            (child as HTMLElement).classList.contains("md-check")
          ),
      )
      .map((child) => child.textContent ?? "")
      .join("")
      .trim();
  }

  /** Turns an empty list item into a paragraph of its own. The items above stay
      a list, the items below become a second list, and the paragraph sits
      between them — the place where normal typing goes on. */
  function liftEmptyItem(li: HTMLElement): HTMLElement {
    const list = li.parentElement as HTMLElement | null;
    const paragraph = document.createElement("p");
    paragraph.appendChild(document.createElement("br"));
    const tailItems: HTMLElement[] = [];
    let cursor = li.nextElementSibling as HTMLElement | null;
    while (cursor) {
      tailItems.push(cursor);
      cursor = cursor.nextElementSibling as HTMLElement | null;
    }
    if (!list) {
      li.replaceWith(paragraph);
      return paragraph;
    }
    li.remove();
    if (list.children.length === 0) list.replaceWith(paragraph);
    else list.after(paragraph);
    if (tailItems.length > 0) {
      const tail = document.createElement(list.tagName.toLowerCase());
      for (const item of tailItems) tail.appendChild(item);
      paragraph.after(tail);
    }
    // A list with no items left must not stay an empty block of space.
    if (list.children.length === 0) list.remove();
    return paragraph;
  }

  /** Enter at the end of a heading, quote or paragraph starts a normal
      paragraph. The browser would make an unstyled block instead, so the gap
      between paragraphs looked different while typing. */
  function handleReaderBlockEnter(event: KeyboardEvent): boolean {
    const root = readerEl;
    if (!root || trashed || lockedView) return false;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return false;
    const range = selection.getRangeAt(0);
    if (!range.collapsed || !root.contains(range.commonAncestorContainer)) return false;
    const node = range.startContainer;
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
    if (element?.closest("li, td, th, pre, table, .md-image")) return false;
    const block = element?.closest<HTMLElement>("p, h1, h2, h3, h4, h5, h6, blockquote") ?? null;
    if (!block || !root.contains(block)) return false;
    event.preventDefault();
    const before = content;
    const paragraph = document.createElement("p");
    paragraph.appendChild(document.createElement("br"));
    // Enter at the very start of a block opens an empty line above it.
    const head = document.createRange();
    head.selectNodeContents(block);
    head.setEnd(range.startContainer, range.startOffset);
    const emptyBlock = (block.textContent ?? "").trim() === "";
    if (!emptyBlock && head.cloneContents().childNodes.length === 0) {
      block.before(paragraph);
    } else {
      // The rest of the line moves into the new paragraph below.
      const tail = document.createRange();
      tail.setStart(range.startContainer, range.startOffset);
      tail.setEnd(block, block.childNodes.length);
      const rest = tail.extractContents();
      if ((rest.textContent ?? "") !== "" || rest.childNodes.length > 0) {
        paragraph.textContent = "";
        paragraph.appendChild(rest);
      }
      block.after(paragraph);
    }
    content = htmlToMarkdown(root);
    recordHistoryFrom(before);
    scheduleAutosave();
    placeReaderCaretAt(paragraph, false);
    rememberReaderPosition();
    return true;
  }

  /** Backspace on an empty checklist item removes the box and leaves a plain
      paragraph, like every other notes editor. */
  function handleReaderEmptyTaskBackspace(event: KeyboardEvent): boolean {
    const root = readerEl;
    if (!root || trashed || lockedView) return false;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return false;
    const range = selection.getRangeAt(0);
    if (!range.collapsed || !root.contains(range.commonAncestorContainer)) return false;
    const node = range.startContainer;
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
    const item = element?.closest<HTMLElement>("li.md-task") ?? null;
    if (!item || !root.contains(item) || listItemText(item) !== "") return false;
    event.preventDefault();
    const before = content;
    const paragraph = liftEmptyItem(item);
    content = htmlToMarkdown(root);
    recordHistoryFrom(before);
    scheduleAutosave();
    placeReaderCaretAt(paragraph, false);
    rememberReaderPosition();
    return true;
  }

  /** Enter inside a preview list continues the list or exits an empty item. */
  function handleReaderListEnter(event: KeyboardEvent): boolean {
    const root = readerEl;
    if (!root || trashed || lockedView) return false;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return false;
    const range = selection.getRangeAt(0);
    if (!range.collapsed || !root.contains(range.commonAncestorContainer)) return false;
    const node = range.startContainer;
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
    const li = element?.closest<HTMLElement>("li") ?? null;
    if (!li || !root.contains(li)) return false;
    const list = li.parentElement;
    if (!list || (list.tagName !== "UL" && list.tagName !== "OL")) return false;
    const isTask = li.classList.contains("md-task");
    const textEl = (isTask ? li.querySelector<HTMLElement>(".md-task-text") : li) ?? li;
    if (element?.closest(".md-check")) return false;
    // Text typed beside the box can sit in the item itself, so the whole item
    // counts, less the box and its tick.
    const plain = listItemText(li);
    const before = content;
    if (!plain) {
      // Enter on an empty item steps out of the list: the box goes away and a
      // paragraph takes its place, so the next Enter writes normal text.
      event.preventDefault();
      const paragraph = liftEmptyItem(li);
      content = htmlToMarkdown(root);
      recordHistoryFrom(before);
      scheduleAutosave();
      placeReaderCaretAt(paragraph, false);
      rememberReaderPosition();
      return true;
    }
    event.preventDefault();
    try {
      // A browser can leave typed text in the item itself, beside the box. When
      // the caret sits after the text span, the item is split at the caret.
      let container: HTMLElement = textEl;
      if (isTask && !textEl.contains(range.startContainer) && range.startContainer !== textEl) {
        const probe = document.createRange();
        probe.selectNodeContents(textEl);
        if (probe.comparePoint(range.startContainer, range.startOffset) <= 0) return false;
        container = li;
      }
      const tailRange = document.createRange();
      tailRange.setStart(range.startContainer, range.startOffset);
      tailRange.setEnd(container, container.childNodes.length);
      const tail = tailRange.extractContents();
      const nextItem = document.createElement("li");
      if (li.classList.contains("md-nested")) nextItem.classList.add("md-nested");
      let target: HTMLElement = nextItem;
      if (isTask) {
        nextItem.classList.add("md-task");
        const check = document.createElement("span");
        check.className = "md-check";
        check.setAttribute("role", "checkbox");
        check.setAttribute("aria-checked", "false");
        check.setAttribute("title", "تحديد كمكتمل");
        check.contentEditable = "false";
        const text = document.createElement("span");
        text.className = "md-task-text";
        text.appendChild(tail);
        nextItem.appendChild(check);
        nextItem.appendChild(text);
        target = text;
      } else {
        nextItem.appendChild(tail);
      }
      li.after(nextItem);
      content = htmlToMarkdown(root);
      recordHistoryFrom(before);
      scheduleAutosave();
      placeReaderCaretAt(target, false);
      return true;
    } catch {
      return false;
    }
  }

  /** Delete removes the image that was clicked, without asking first. */
  function onReaderKeydown(event: KeyboardEvent) {
    if (handleHistoryKeys(event)) return;
    if (handleFormatShortcut(event)) return;
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.isComposing &&
      handleReaderListEnter(event)
    ) {
      return;
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.isComposing &&
      handleReaderBlockEnter(event)
    ) {
      return;
    }
    if (
      event.key === "Backspace" &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      handleReaderEmptyTaskBackspace(event)
    ) {
      return;
    }
    if (event.key === "Tab") {
      const currentSelection = window.getSelection();
      const anchor = currentSelection?.anchorNode ?? null;
      const anchorElement = anchor
        ? anchor.nodeType === Node.ELEMENT_NODE
          ? (anchor as HTMLElement)
          : anchor.parentElement
        : null;
      const cell = anchorElement?.closest<HTMLElement>("td, th") ?? null;
      const table = cell?.closest("table");
      if (cell && table) {
        event.preventDefault();
        const cells = Array.from(table.querySelectorAll<HTMLElement>("td, th"));
        const index = cells.indexOf(cell as HTMLElement);
        const next = cells[index + (event.shiftKey ? -1 : 1)];
        if (next) {
          if (!next.hasAttribute("tabindex")) next.setAttribute("tabindex", "-1");
          next.focus();
          const selection = window.getSelection();
          if (selection) {
            const range = document.createRange();
            range.selectNodeContents(next);
            range.collapse(false);
            selection.removeAllRanges();
            selection.addRange(range);
            savedRange = range.cloneRange();
            readerEditing = true;
          }
        }
        return;
      }
      const listItem = anchorElement?.closest<HTMLElement>("li") ?? null;
      if (listItem && readerEl?.contains(listItem)) {
        event.preventDefault();
        const before = content;
        if (event.shiftKey) listItem.classList.remove("md-nested");
        else listItem.classList.add("md-nested");
        content = htmlToMarkdown(readerEl);
        recordHistoryFrom(before);
        scheduleAutosave();
        rememberReaderCaret();
        return;
      }
    }
    // Selected text belongs to the browser: Delete must remove that text, not
    // the image that was clicked earlier.
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim() !== "") return;
    if (event.key !== "Delete" || selectedImage === null) return;
    event.preventDefault();
    event.stopPropagation();
    askDeleteImage(selectedImage);
  }

  /** Removes an image straight away; the toast that follows carries the undo. */
  function askDeleteImage(index: number) {
    if (trashed || lockedView) return;
    void confirmDeleteImage(index);
  }

  /** Removes the image from the note text and its file, then offers an undo. */
  async function confirmDeleteImage(index: number) {
    if (index < 0) return;
    const result = removeImageAt(content, index);
    const removed = result.removed;
    if (!removed) return;
    content = result.text;
    selectImage(null);
    markDirty();
    refreshPreview();
    const attachment = attachmentName(removed.snippet);
    // The file goes only when nothing else in the note points at it.
    const stillUsed = attachment !== "" && content.includes(`noteimg://${attachment}`);
    if (attachment && !stillUsed) {
      try {
        await api.deleteAttachment(attachment);
      } catch (error) {
        store.toast(store.errorMessage(error), "error");
      }
    }
    store.toast(
      "تم حذف الصورة",
      "ok",
      {
        label: "تراجع",
        run: () => {
          void undoDeleteImage(removed, attachment && !stillUsed ? attachment : "");
        },
      },
      5000,
    );
  }

  /** Puts a deleted image back, in the very same spot. */
  async function undoDeleteImage(removed: RemovedImage, attachment: string) {
    if (attachment) {
      try {
        await api.restoreAttachment(attachment);
      } catch {
        /* the file is already gone; the note text is restored anyway */
      }
    }
    content = restoreImageAt(content, removed);
    markDirty();
    refreshPreview();
    store.toast("تم استرجاع الصورة");
  }

  /** Repaints the preview after the note text changed outside the caret. */
  function refreshPreview() {
    stopColorPicker();
    readerEditing = false;
    sourcePeek = "";
    // The picture nodes are rebuilt, so any earlier pick is gone with them.
    selectedImage = null;
    // A redraw must not throw the reader back to the top of a long note, nor
    // lose the caret a toolbar button left behind.
    const scrollTop = readerEl?.scrollTop ?? 0;
    const keepCaret =
      readerEl && document.activeElement === readerEl ? captureReaderCaret() : null;
    const html = renderMarkdown(content, imageAssets);
    previewHtml = html;
    // Svelte skips {@html} when the string is unchanged. Typing in the preview
    // changes the DOM while previewHtml stays old, so an undo back to the old
    // text (often empty) must write the DOM itself or stale lines stay visible.
    if (readerEl && readerEl.innerHTML !== html) readerEl.innerHTML = html;
    if (readerEl) readerEl.scrollTop = scrollTop;
    previewRevision += 1;
    void tick().then(() => {
      if (readerEl && Math.abs(readerEl.scrollTop - scrollTop) > 1) readerEl.scrollTop = scrollTop;
      if (keepCaret && preview && readerEl) restoreReaderCaret(keepCaret);
      layoutImages();
      void refreshReader();
    });
  }

  /** A single line longer than this makes wrapped text layout freeze. */
  const LONG_LINE_MAX = 20_000;
  /** Above this size the HTML preview waits for the refresh button. */
  const HTML_AUTO_MAX = 400_000;
  /** Above this size Markdown rendering is too heavy for the window. */
  const MARKDOWN_PREVIEW_MAX = 400_000;

  function hasVeryLongLine(text: string): boolean {
    let length = 0;
    for (let index = 0; index < text.length; index += 1) {
      if (text.charCodeAt(index) === 10) length = 0;
      else {
        length += 1;
        if (length > LONG_LINE_MAX) return true;
      }
    }
    return false;
  }

  /** True for HTML documents: they can be previewed beside the code. */
  function isHtmlNote(current: Note | null, text: string): boolean {
    const path = current?.sourcePath ?? "";
    if (/\.html?$/i.test(path)) return true;
    return /^\s*(<!doctype\s+html|<html[\s>])/i.test(text.slice(0, 256));
  }

  /** Sends the note text to the preview frame and reloads it. */
  async function refreshHtmlPreview(text: string) {
    htmlPreviewStale = false;
    try {
      await api.setHtmlPreview(text);
      htmlPreviewUrl = previewFrameUrl(text, previewOrigin);
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  /** Re-renders the HTML preview shortly after the last edit. Huge files are
      left to the refresh button so typing stays smooth. */
  function scheduleHtmlPreview(text: string) {
    clearTimeout(htmlTimer);
    if (text.length > HTML_AUTO_MAX) {
      htmlPreviewStale = true;
      return;
    }
    htmlTimer = setTimeout(() => {
      if (htmlPreview && htmlPreviewInput === text) void refreshHtmlPreview(text);
    }, 800);
  }

  /** Switches the side-by-side HTML preview on or off. */
  function toggleHtmlPreview() {
    if (!htmlCapable) return;
    clearTimeout(htmlTimer);
    htmlPreview = !htmlPreview;
    if (htmlPreview) {
      closePopovers();
      htmlPreviewInput = content;
      htmlPreviewStale = false;
      void refreshHtmlPreview(content);
    } else {
      htmlPreviewUrl = "";
      htmlPreviewInput = "";
      void tick().then(() => textarea?.focus());
    }
  }

  /** Rotated images are painted turned, so their box height follows the width. */
  function layoutImages() {
    if (!readerEl) return;
    const available = Math.max(220, readerEl.clientWidth - 56);
    const visualLimit = Math.max(240, Math.round(window.innerHeight * 0.62));
    for (const figure of readerEl.querySelectorAll<HTMLElement>(".md-image")) {
      const frame = figure.querySelector<HTMLElement>(".md-image-frame");
      const image = frame?.querySelector("img");
      if (!frame || !image) continue;
      const rotation = ((Number(figure.dataset.r ?? "0") % 360) + 360) % 360;
      if (rotation % 180 === 0) {
        frame.style.height = "";
        image.style.maxWidth = "";
        continue;
      }
      const ratio = image.naturalWidth ? image.naturalHeight / image.naturalWidth : 1;
      const wanted = Number(figure.dataset.w ?? "0") || image.offsetWidth || available;
      const width = Math.round(
        Math.min(wanted, visualLimit, available / Math.max(ratio, 0.05)),
      );
      image.style.maxWidth = `${width}px`;
      frame.style.height = `${width}px`;
    }
  }

  async function refreshReader() {
    await tick();
    if (!preview || !readerEl) return;
    for (const image of readerEl.querySelectorAll("img")) {
      if (!image.complete) image.addEventListener("load", layoutImages, { once: true });
    }
    layoutImages();
  }

  function onWheel(event: WheelEvent) {
    if (!event.ctrlKey) return;
    event.preventDefault();
    const size = Number($settings["font_size"] ?? "16") || 16;
    const next = Math.max(12, Math.min(30, size + (event.deltaY < 0 ? 1 : -1)));
    void store.updateSetting("font_size", String(next));
  }

  // -------------------------------------------------------------------------
  // External file changes
  // -------------------------------------------------------------------------

  async function reloadExternal() {
    const current = note;
    if (!current) return;
    try {
      const text = await api.reloadExternalFile(current.id);
      content = text;
      resetHistory();
      loadedKey = `${current.id}:`;
      dirty = false;
      saveStatus.set("saved");
      await store.openNote(current.id, true);
      content = text;
      store.toast("تم إعادة تحميل الملف");
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
    fileChangeNotice.set(null);
  }

  async function discardExternal() {
    const current = note;
    if (!current) return;
    try {
      const updated = await api.discardExternalLink(current.id);
      store.updateTab(updated);
      store.toast("تم فصل الملاحظة عن الملف");
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
    fileChangeNotice.set(null);
  }

  // -------------------------------------------------------------------------
  // Commands from the global shortcut handler
  // -------------------------------------------------------------------------

  const unsubscribe = editorCommand.subscribe((command) => {
    if (!command) return;
    handleCommand(command.name);
  });
  onDestroy(() => {
    flushDraft();
    stopColorPicker();
    unsubscribe();
    clearTimeout(htmlTimer);
    clearTimeout(saveTimer);
    clearTimeout(listTimer);
    clearTimeout(draftTimer);
    clearTimeout(liveTimer);
    clearFindHighlights();
    clearTimeout(findMarksTimer);
    cursorMirror?.remove();
    cursorMirror = null;
    findMirror?.remove();
    findMirror = null;
  });

  function handleCommand(name: EditorCommand) {
    if (name === "toggle-focus") {
      toggleFocusMode();
      return;
    }
    switch (name) {
      case "find":
        if (!note || lockedView) return;
        findOpen = true;
        showReplace = false;
        void tick().then(() => document.querySelector<HTMLInputElement>(".find input")?.focus());
        break;
      case "replace":
        if (!note || lockedView) return;
        findOpen = true;
        showReplace = true;
        void tick().then(() => document.querySelector<HTMLInputElement>(".find input")?.focus());
        break;
      case "go-to-line":
        if (!note || lockedView) return;
        gotoValue = "";
        gotoOpen = true;
        break;
      case "duplicate-line":
        if (!note || lockedView) return;
        duplicateLine();
        break;
      case "insert-date":
        if (!note || lockedView) return;
        insertDate();
        break;
      case "toggle-wrap":
        void toggleWrap();
        break;
      case "toggle-preview":
        togglePreview();
        break;
      case "save":
        void saveNow();
        break;
      case "save-as":
        void saveAs();
        break;
      case "focus":
        textarea?.focus();
        break;
    }
  }

  function closePopovers() {
    moreOpen = false;
    formatOpen = false;
    colorOpen = false;
    emojiOpen = false;
  }

  /** True when the last session ended in the rendered preview. */
  function readPreviewChoice(): boolean {
    try {
      return localStorage.getItem(PREVIEW_KEY) === "1";
    } catch {
      return false;
    }
  }

  function savePreviewChoice(value: boolean) {
    try {
      localStorage.setItem(PREVIEW_KEY, value ? "1" : "0");
    } catch {
      /* storage is optional */
    }
  }

  /** Shows or hides the title field; the tab still shows the note's name. */
  async function toggleTitle() {
    titleOpen = !titleOpen;
    if (!titleOpen) return;
    await tick();
    titleInput?.focus();
    titleInput?.select();
  }

  function readFormatBar(): boolean {
    try {
      return localStorage.getItem(FORMAT_BAR_KEY) !== "0";
    } catch {
      return true;
    }
  }

  function toggleFormatBar() {
    formatBar = !formatBar;
    try {
      localStorage.setItem(FORMAT_BAR_KEY, formatBar ? "1" : "0");
    } catch {
      /* storage is optional */
    }
  }

  /** Inserts Markdown in whichever editor pane is showing. */
  function insertBlock(markdown: string) {
    if (textarea) insertText(markdown);
    else insertMarkdownInReader(markdown);
  }

  /** `[النص](https://…)` with the address selected, ready to be typed over. */
  function insertLink() {
    const element = textarea;
    const selected = window.getSelection()?.toString().replace(/\n+/g, " ") ?? "";
    const address = "https://";
    if (!element) {
      insertMarkdownInReader(`[${selected.trim() || "رابط"}](${address})`);
      return;
    }
    const start = element.selectionStart ?? 0;
    const end = element.selectionEnd ?? start;
    const label = (content.slice(start, end) || selected).trim() || "رابط";
    const markdown = `[${label}](${address})`;
    content = content.slice(0, start) + markdown + content.slice(end);
    markDirty();
    const addressStart = start + label.length + 3;
    void tick().then(() => {
      element.focus();
      element.setSelectionRange(addressStart, addressStart + address.length);
    });
  }

  /** A ready-to-fill Markdown table. */
  function insertTable() {
    const table = "| عمود ١ | عمود ٢ | عمود ٣ |\n| --- | --- | --- |\n|  |  |  |\n";
    insertBlock(table);
    store.toast("أُدرج جدول — اكتب داخل الخلايا");
  }

  /** A fenced code block with the caret on its empty line. */
  function insertCodeBlock() {
    if (textarea) insertText("```\n\n```", -4);
    else insertBlock("```\n\n```\n");
  }

  function togglePreview() {
    // HTML notes preview beside the code, never as rendered Markdown.
    if (htmlCapable) {
      toggleHtmlPreview();
      return;
    }
    if (!preview && content.length > MARKDOWN_PREVIEW_MAX) {
      store.toast("النص كبير جداً لمعاينة Markdown — أكمل في وضع الكود", "error");
      return;
    }
    preview = !preview;
    savePreviewChoice(preview);
    closePopovers();
    readerEditing = false;
    if (preview) {
      previewHtml = renderMarkdown(content, imageAssets);
      void tick().then(refreshReader);
    } else {
      void tick().then(() => textarea?.focus());
    }
  }
</script>

<svelte:window on:click={closePopovers} />

<section
  class="editor-pane"
  class:compact={$compact}
  class:focus-mode={focusMode}
  style={`--read-line:${lineHeightSetting}`}
>
  <div class="tabs">
    <div class="tab-strip">
      {#each $tabs as tab (tab.id)}
        <div class="tab" class:active={$activeTab === tab.id}>
          <button class="tab-label" on:click={() => store.openNote(tab.id)} title={tab.title}>
            {#if tab.isLocked}<span class="tiny"><Icon name="lock" size={11} /></span>{/if}
            {#if tab.sourcePath}<span class="tiny"><Icon name="book" size={11} /></span>{/if}
            <span class="ellipsis">{tab.title || "بدون عنوان"}</span>
          </button>
          <button class="tab-close" title="إغلاق (Ctrl+W)" on:click={() => store.closeTab(tab.id)}>✕</button>
        </div>
      {/each}
    </div>
    {#if $tabs.length > 1}
      <button class="icon-btn close-all" title="إغلاق كل التابات" on:click={closeAllTabs}>
        <Icon name="close" size={15} />
      </button>
    {/if}
    <button class="icon-btn" title="ملاحظة جديدة (Ctrl+N)" on:click={() => store.createNote()}>＋</button>
  </div>

  {#if !note}
    <div
      class="empty click-target"
      role="button"
      tabindex="0"
      aria-label="إنشاء ملاحظة جديدة"
      title="اضغط في أي مكان لإنشاء ملاحظة جديدة"
      on:click={() => void store.createNote()}
      on:keydown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          void store.createNote();
        }
      }}
    >
      <div class="empty-mark"><Icon name="notes" size={44} /></div>
      <h3>لا ملاحظة مفتوحة</h3>
      <p class="muted">اضغط في أي مكان هنا لإنشاء ملاحظة جديدة فوراً.</p>
      <div class="row">
        <button class="btn primary" on:click|stopPropagation={() => store.createNote()}>
          ＋ ملاحظة جديدة
        </button>
        <button class="btn" on:click|stopPropagation={() => store.setView("tasks")}>المهام</button>
      </div>
    </div>
  {:else}
    <div class="toolbar">
      <button class="icon-btn" title="حذف إلى السلة" on:click={deleteNote} disabled={trashed}>
        <Icon name="trash" />
      </button>
      <select
        class="move"
        value={note.folderId ?? ""}
        on:change={(event) => moveTo((event.currentTarget as HTMLSelectElement).value)}
        title="نقل إلى مجلد"
      >
        <option value="">بدون مجلد</option>
        {#each store.flattenFolders($folders) as folder (folder.id)}
          <option value={folder.id}>{"—".repeat(folder.depth)} {folder.name}</option>
        {/each}
      </select>
      <span class="sep"></span>
      <button class="icon-btn" class:active={note.isPinned} title="تثبيت" on:click={togglePin}>
        <Icon name="pin" />
      </button>
      <button class="icon-btn" class:active={note.isArchived} title="أرشفة" on:click={toggleArchive}>
        <Icon name="archive" />
      </button>
      <button
        class="icon-btn"
        title="قائمة تحقق"
        on:mousedown|preventDefault
        on:click={() => insertLinePrefix("- [ ] ")}><Icon name="checklist" /></button
      >
      <button
        class="icon-btn format-toggle"
        class:active={formatBar}
        aria-pressed={formatBar}
        title={formatBar ? "إغلاق أدوات تنسيق النص" : "فتح أدوات تنسيق النص"}
        on:click={toggleFormatBar}>T</button
      >
      <div class="menu-wrap" on:click|stopPropagation>
        <button class="icon-btn" class:active={formatOpen} title="تنسيق النص" on:click={() => (formatOpen = !formatOpen)}>Aa</button>
        {#if formatOpen}
          <div class="popover format">
            <div class="format-settings" on:mousedown|stopPropagation>
              <label class="format-row">
                <span>الخط</span>
                <select
                  value={fontFamilySetting}
                  on:change={(event) =>
                    void store.updateSetting("font_family", (event.currentTarget as HTMLSelectElement).value)}
                >
                  <option value="Cairo">Cairo</option>
                  <option value="IBM Plex Sans Arabic">IBM Plex Sans Arabic</option>
                  <option value="Segoe UI">Segoe UI</option>
                  <option value="Noto Naskh Arabic">Noto Naskh Arabic</option>
                  <option value="Tahoma">Tahoma</option>
                </select>
              </label>
              <label class="format-row">
                <span>الحجم</span>
                <select
                  value={String(fontSizeSetting)}
                  on:change={(event) =>
                    void store.updateSetting("font_size", (event.currentTarget as HTMLSelectElement).value)}
                >
                  {#each [13, 14, 15, 16, 17, 18, 20, 22, 24, 26] as size (size)}
                    <option value={String(size)}>{size}</option>
                  {/each}
                </select>
              </label>
              <label class="format-row">
                <span>تباعد الأسطر</span>
                <select
                  value={lineHeightSetting}
                  on:change={(event) =>
                    void store.updateSetting("line_height", (event.currentTarget as HTMLSelectElement).value)}
                >
                  <option value="1.4">مضغوط</option>
                  <option value="1.55">عادي</option>
                  <option value="1.8">مريح</option>
                  <option value="2.1">واسع</option>
                </select>
              </label>
            </div>
            <div class="separator"></div>
            <button on:click={() => { wrapSelection("**"); formatOpen = false; }}>**عريض**</button>
            <button on:click={() => { wrapSelection("_"); formatOpen = false; }}>_مائل_</button>
            <button on:click={() => { wrapSelection("~~"); formatOpen = false; }}>~~يتوسطه خط~~</button>
            <button on:click={() => { insertLinePrefix("# "); formatOpen = false; }}>عنوان ١</button>
            <button on:click={() => { insertLinePrefix("## "); formatOpen = false; }}>عنوان ٢</button>
            <button on:click={() => { insertLinePrefix("- "); formatOpen = false; }}>قائمة نقطية</button>
            <button on:click={() => { insertLinePrefix("1. "); formatOpen = false; }}>قائمة مرقمة</button>
            <button on:click={() => { insertLinePrefix("> "); formatOpen = false; }}>اقتباس</button>
            <button on:click={() => { wrapSelection("`"); formatOpen = false; }}>`كود`</button>
            <button on:click={() => { insertText("---\n"); formatOpen = false; }}>فاصل</button>
            <button on:click={() => { insertDate(); formatOpen = false; }}>التاريخ والوقت</button>
          </div>
        {/if}
      </div>
      <div class="menu-wrap" on:click|stopPropagation>
        <button class="icon-btn" class:active={colorOpen} title="لون الملاحظة" on:click={() => (colorOpen = !colorOpen)}><Icon name="sun" /></button>
        {#if colorOpen}
          <div class="popover colors">
            {#each colors as color (color ?? "none")}
              <button
                class="swatch"
                class:selected={(note.color ?? null) === color}
                style={color ? `background:${color}` : ""}
                title={color ?? "بلا لون"}
                on:click={() => setColor(color)}
              >{color ? "" : "✕"}</button>
            {/each}
          </div>
        {/if}
      </div>
      {#if htmlCapable}
        <button
          class="icon-btn"
          class:active={htmlPreview}
          title={htmlPreview ? "إخفاء معاينة HTML" : "معاينة HTML جنب الكود"}
          on:click={toggleHtmlPreview}
          ><Icon name={htmlPreview ? "code" : "html"} /></button
        >
      {/if}
      <button
        class="icon-btn"
        class:active={htmlCapable ? htmlPreview : preview}
        title={htmlCapable
          ? htmlPreview
            ? "إخفاء معاينة HTML"
            : "معاينة HTML جنب الكود (Ctrl+E)"
          : preview
            ? "تحرير النص (Ctrl+E)"
            : "معاينة Markdown منسّقة (Ctrl+E)"}
        on:click={togglePreview}
        >{htmlCapable ? "🌐" : preview ? "✎" : "👁"}</button
      >
      <button
        class="icon-btn"
        class:active={focusMode}
        title={focusMode ? "الخروج من وضع التركيز (Esc)" : "وضع التركيز (Typewriter)"}
        aria-label="وضع التركيز"
        on:click={toggleFocusMode}>◎</button
      >
      <button
        class="icon-btn"
        class:active={$alwaysOnTop}
        title={$alwaysOnTop ? "إلغاء البقاء فوق كل البرامج" : "البقاء فوق كل البرامج (Ctrl+Shift+T)"}
        on:click={() => store.setAlwaysOnTop(!$alwaysOnTop)}>📌</button
      >
      <button
        class="icon-btn"
        class:active={$compact}
        title="وضع الملاحظة البسيطة فوق كل شي (Ctrl+Shift+M)"
        on:click={() => store.setCompact(!$compact)}>🗗</button
      >
      <button
        class="icon-btn"
        title="فتح كملاحظة صغيرة (استيكي)"
        on:click={() => {
          if (!note) return;
          void saveNow();
          void store.openStickyNote(note.id);
        }}
      ><Icon name="notes" /></button
      >
      <button
        class="icon-btn"
        title={note.isLocked ? "إدارة القفل" : "قفل الملاحظة"}
        class:active={note.isLocked}
        on:click={() => (lockMode = note!.isLocked ? "remove" : "lock")}><Icon name="lock" /></button
      >
      <button class="icon-btn" title="تاريخ الإصدارات" on:click={() => (versionsOpen = true)}>
        <Icon name="history" />
      </button>
      <button
        class="icon-btn"
        title="الروابط الواردة (Backlinks)"
        aria-label="الروابط الواردة"
        on:click={() => void openBacklinks()}
      ><Icon name="book" /></button
      >
      <span class="spacer"></span>
      <button class="icon-btn" class:active={findOpen} title="بحث (Ctrl+F)" on:click={() => (findOpen = !findOpen)}>
        <Icon name="search" />
      </button>
      <div class="menu-wrap" on:click|stopPropagation>
        <button class="icon-btn" class:active={moreOpen} title="المزيد" on:click={() => (moreOpen = !moreOpen)}>
          <Icon name="more" />
        </button>
        {#if moreOpen}
          <div class="popover more">
            <button on:click={() => { void saveAs(); moreOpen = false; }}>حفظ باسم…</button>
            <button on:click={() => exportNote("txt")}>تصدير إلى .txt</button>
            <button on:click={() => exportNote("md")}>تصدير إلى .md</button>
            <button on:click={() => { void duplicateNote(); moreOpen = false; }}>إنشاء نسخة</button>
            <button on:click={() => { void toggleArchive(); moreOpen = false; }}>
              {note.isArchived ? "إلغاء الأرشفة" : "أرشفة"}
            </button>
            <div class="separator"></div>
            <button on:click={() => { void store.openNote(note!.id); moreOpen = false; }}>تحديث</button>
          </div>
        {/if}
      </div>
    </div>

    {#if formatBar && !lockedView && !htmlPreview}
      <div
        class="format-bar"
        role="toolbar"
        aria-label="أدوات تنسيق النص"
        on:mousedown|preventDefault
      >
        <div class="fb-group" aria-label="نمط النص">
          <button class="fb bold" title="عريض" on:click={() => wrapSelection("**")}>B</button>
          <button class="fb italic" title="مائل" on:click={() => wrapSelection("_")}>I</button>
          <button class="fb strike" title="يتوسطه خط" on:click={() => wrapSelection("~~")}>S</button>
          <button class="fb mono" title="كود داخل السطر" on:click={() => wrapSelection("`")}>
            &lt;/&gt;
          </button>
        </div>

        <span class="fb-sep"></span>

        <div class="fb-group" aria-label="العناوين">
          <button class="fb" title="عنوان ١" on:click={() => insertLinePrefix("# ")}>H1</button>
          <button class="fb" title="عنوان ٢" on:click={() => insertLinePrefix("## ")}>H2</button>
          <button class="fb" title="عنوان ٣" on:click={() => insertLinePrefix("### ")}>H3</button>
        </div>

        <span class="fb-sep"></span>

        <div class="fb-group" aria-label="القوائم">
          <button class="fb" title="قائمة نقطية" on:click={() => insertLinePrefix("- ")}>•</button>
          <button class="fb" title="قائمة مرقمة" on:click={() => insertLinePrefix("1. ")}>1.</button>
          <button class="fb" title="قائمة تحقق" on:click={() => insertLinePrefix("- [ ] ")}>☑</button>
          <button class="fb" title="اقتباس" on:click={() => insertLinePrefix("> ")}>❝</button>
        </div>

        <span class="fb-sep"></span>

        <div class="fb-group" aria-label="إدراج">
          <button class="fb" title="رابط" on:click={insertLink}>🔗</button>
          <button class="fb" title="جدول" on:click={insertTable}>▦</button>
          <button class="fb" title="كتلة كود" on:click={insertCodeBlock}>⌨</button>
          <button class="fb" title="فاصل أفقي" on:click={() => insertBlock("---\n")}>―</button>
          <button class="fb" title="التاريخ والوقت" on:click={insertDate}>🕒</button>
          <div class="menu-wrap" on:click|stopPropagation>
            <button class="fb" title="إيموجي" on:click={() => (emojiOpen = !emojiOpen)}>😀</button>
            {#if emojiOpen}
              <div class="popover emojis">
                {#each EMOJIS as emoji (emoji)}
                  <button
                    on:click={() => {
                      insertBlock(emoji);
                      emojiOpen = false;
                    }}>{emoji}</button
                  >
                {/each}
              </div>
            {/if}
          </div>
        </div>

        <span class="spacer"></span>
        <button class="fb" title="إغلاق أدوات التنسيق" on:click={toggleFormatBar}>✕</button>
      </div>
    {/if}

    {#if lockedView}
      <div class="locked">
        <div class="lock-card">
          <div class="lock-icon"><Icon name="lock" size={30} /></div>
          <h3>هذه الملاحظة مقفلة</h3>
          <p class="muted">أدخل كلمة المرور لعرض النص وتحريره.</p>
          <input
            type="password"
            placeholder="كلمة المرور"
            bind:value={unlockPassword}
            autocomplete="off"
            on:keydown={(event) => event.key === "Enter" && unlockNote()}
          />
          {#if unlockError}<p class="error">{unlockError}</p>{/if}
          <button class="btn primary" on:click={unlockNote} disabled={unlocking}>فتح</button>
          <button class="link danger" on:click={() => (lockMode = "remove")}>إزالة القفل نهائياً</button>
        </div>
      </div>
    {:else}
      <div class="head" class:compact-head={!titleOpen}>
        {#if titleOpen}
          <input
            class="title-input"
            bind:this={titleInput}
            value={note.title}
            placeholder="بدون عنوان"
            on:change={(event) => updateTitle((event.currentTarget as HTMLInputElement).value)}
            on:keydown={(event) => {
              if (event.key === "Enter") (event.currentTarget as HTMLInputElement).blur();
              if (event.key === "Escape") {
                // Closes the field only, never the whole view.
                event.stopPropagation();
                titleOpen = false;
              }
            }}
          />
        {/if}
        <div class="meta">
          <span>{arabicDateTime(note.updatedAt)}</span>
          {#if note.sourcePath}
            <span class="path" title={note.sourcePath}>📄 {note.sourcePath}</span>
          {/if}
          <span class="spacer"></span>
          <button
            class="chip"
            class:on={titleOpen}
            on:click={toggleTitle}
            title={titleOpen ? "إخفاء عنوان الملاحظة" : "كتابة عنوان للملاحظة (اختياري)"}
          >
            {titleOpen ? "إخفاء العنوان" : "عنوان"}
          </button>
          <button class="chip" on:click={cycleDirection} title="تبديل اتجاه النص">
            {note.direction === "ltr" ? "LTR" : note.direction === "rtl" ? "RTL" : "اتجاه تلقائي"}
          </button>
          <button class="chip" class:on={wrap} on:click={toggleWrap} title="التفاف الأسطر">
            التفاف
          </button>
        </div>
        <div class="tags">
          {#each note.tags as tag (tag.id)}
            <span class="tag" style="border-color:{tag.color}; color:{tag.color}">
              #{tag.name}
              <button class="tag-x" title="إزالة الوسم" on:click={() => removeTag(tag.name)}>✕</button>
            </span>
          {/each}
          <input
            class="tag-input"
            placeholder="+ وسم"
            bind:value={tagDraft}
            on:keydown={(event) => {
              if (event.key === "Enter") addTag();
            }}
          />
        </div>
      </div>

      {#if trashed}
        <div class="banner trash-banner">
          <span>
            <Icon name="trash" size={14} />
            في «المحذوفة مؤخراً» — ستُحذف نهائياً بعد {plural(trashDaysLeft, NOUNS.day)}.
          </span>
          <button class="btn small" on:click={restoreFromTrash}>استعادة</button>
          <button class="btn small ghost" on:click={purgeForever}>حذف نهائي</button>
        </div>
      {/if}

      {#if externalChanged}
        <div class="banner">
          <span>⚠️ تغيّر الملف الموجود على القرص من خارج التطبيق.</span>
          <button class="btn small" on:click={reloadExternal}>إعادة التحميل</button>
          <button class="btn small ghost" on:click={discardExternal}>فصل الارتباط</button>
        </div>
      {/if}

      <div class="body" class:split={htmlPreview}>
        {#if preview && !htmlPreview}
          <div
            class="reader scroll"
            class:auto-dir={directionAttr === "auto"}
            class:editing={readerEditing}
            class:empty={!content.trim() && !trashed && !lockedView}
            dir={directionAttr}
            bind:this={readerEl}
            role="textbox"
            aria-multiline="true"
            aria-label="محرر المعاينة"
            tabindex="0"
            contenteditable={!trashed && !lockedView}
            spellcheck="false"
            on:click={onReaderClick}
            on:keydown={onReaderKeydown}
            on:input={onReaderInput}
            on:paste={onReaderPaste}
            on:focus={() => (readerEditing = true)}
            on:blur={() => {
              rememberReaderPosition();
              const place = captureReaderCaret();
              const keepScroll = readerEl?.scrollTop ?? 0;
              readerEditing = false;
              sourcePeek = "";
              if (dirty) void saveNow();
              // Leaving the note redraws it; the caret and the scroll go back,
              // so coming back finds the same place. Focus is not stolen.
              if (place) {
                void tick().then(() => {
                  if (!preview || htmlPreview || !readerEl) return;
                  readerEl.scrollTop = keepScroll;
                  restoreReaderCaret(place, false, false);
                });
              }
            }}
          >
            {@html previewHtml}
          </div>
        {:else}
          <textarea
            bind:this={textarea}
            class="text"
            class:auto-dir={directionAttr === "auto"}
            class:nowrap={!wrap}
            value={content}
            dir={directionAttr}
            wrap={wrap ? "soft" : "off"}
            spellcheck="false"
            readonly={trashed}
            placeholder="اكتب، أو اضغط «/» لإدراج عنصر"
            on:input={onTextareaInput}
            on:paste={onTextareaPaste}
            on:keydown={onTextareaKeydown}
            on:wheel={onWheel}
            on:mousedown={onTextareaMouseDown}
            on:focus={onTextareaCaret}
            on:keyup={onTextareaCaret}
            on:click={onTextareaClick}
            on:select={onTextareaCaret}
            on:scroll={onTextareaScroll}
            on:blur={() => {
              rememberCaret();
              clearExtraCursors();
              if (dirty) void saveNow();
            }}
          ></textarea>
          {#if findOpen && rawFindMarks.length > 0}
            <div class="find-layer" aria-hidden="true">
              {#each rawFindMarks as mark, index (index)}
                <span
                  class="find-box"
                  class:current={mark.current}
                  style="left:{mark.left - rawScrollLeft}px; top:{mark.top - rawScrollTop}px; width:{mark.width}px; height:{mark.height}px"
                ></span>
              {/each}
            </div>
          {/if}
          {#if extraCursors.length > 0 && cursorMarks.length > 0}
            <div class="multi-cursors" aria-hidden="true">
              {#each cursorMarks as mark, index (index)}
                <span
                  class="multi-caret"
                  style="left:{mark.left}px; top:{mark.top}px; height:{mark.height}px"
                ></span>
              {/each}
            </div>
          {/if}

          {#if slashOpen}
            <SlashMenu query={slashQuery} top={slashPos.top} left={slashPos.left} on:choose={chooseSlash} />
          {/if}
          {#if wikiOpen}
            <div class="wiki-menu" style="top:{wikiPos.top}px; left:{wikiPos.left}px" role="listbox" aria-label="ربط بملاحظة">
              <div class="wiki-head">ربط بملاحظة</div>
              {#each wikiItems as item, index (item.id)}
                <button
                  class="wiki-item"
                  class:selected={index === wikiIndex}
                  role="option"
                  aria-selected={index === wikiIndex}
                  on:mousedown|preventDefault
                  on:click={() => chooseWiki(item.title)}
                >{item.title}</button>
              {/each}
              {#if wikiItems.length === 0}
                <div class="wiki-empty">{wikiCache ? "لا توجد ملاحظة مطابقة" : "جارٍ التحميل…"}</div>
              {/if}
            </div>
          {/if}
        {/if}
        {#if htmlPreview}
          <div class="html-preview">
            {#if htmlPreviewUrl}
              <iframe
                title="معاينة HTML"
                sandbox="allow-scripts allow-same-origin allow-modals allow-forms allow-popups allow-downloads"
                src={htmlPreviewUrl}
              ></iframe>
            {:else}
              <div class="html-preview-wait">جارٍ تحضير المعاينة…</div>
            {/if}
            <div class="html-preview-foot">
              <span class="muted">
                {#if htmlPreviewStale}
                  الملف كبير — التحديث التلقائي متوقف. اضغط «تحديث المعاينة» بعد تعديل الكود.
                {:else}
                  المعاينة تعمل في إطار معزول جنب الكود.
                {/if}
              </span>
              <span class="spacer"></span>
              <button class="btn small" on:click={() => void refreshHtmlPreview(content)}>تحديث المعاينة</button>
            </div>
          </div>
        {/if}
        {#if preview && sourcePeek}
          <div class="source-peek" dir="auto" aria-hidden="true">
            <span>المصدر</span>
            <code>{sourcePeek}</code>
          </div>
        {/if}
      </div>

      {#if findOpen}
        <FindReplace
          bind:find={findText}
          bind:replace={replaceText}
          bind:showReplace
          bind:useRegex
          bind:caseSensitive
          matchCount={matches.length}
          error={findError}
          on:findNext={() => findNext(false)}
          on:findPrev={() => findNext(true)}
          on:replaceOne={replaceOne}
          on:replaceAll={replaceAll}
          on:close={() => (findOpen = false)}
          on:changed={() => {
            /* match count is reactive */
          }}
        />
      {/if}

      <StatusBar {content} {note} {wrap} {selectedText} />
    {/if}
  {/if}
</section>

{#if gotoOpen}
  <Modal title="الذهاب إلى سطر" on:close={() => (gotoOpen = false)}>
    <div class="field">
      <label for="goto-line">رقم السطر (من ١ إلى {content.split("\n").length})</label>
      <input id="goto-line" type="number" min="1" bind:value={gotoValue} on:keydown={(event) => event.key === "Enter" && goToLine()} />
    </div>
    <svelte:fragment slot="footer">
      <button class="btn primary" on:click={goToLine}>انتقال</button>
      <button class="btn ghost" on:click={() => (gotoOpen = false)}>إلغاء</button>
    </svelte:fragment>
  </Modal>
{/if}

{#if lockMode && note}
  <LockDialog
    {note}
    mode={lockMode}
    on:close={() => (lockMode = null)}
    on:saved={(event) => {
      passwords = withoutKey(passwords, note!.id);
      applySavedNote(event.detail);
      lockMode = null;
    }}
  />
{/if}

{#if backlinksOpen}
  <Modal title="الروابط الواردة" on:close={() => (backlinksOpen = false)}>
    {#if backlinksLoading}
      <p class="muted">جارٍ البحث…</p>
    {:else if backlinks.length === 0}
      <p class="muted">لا توجد ملاحظات تشير إلى هذه الملاحظة.</p>
    {:else}
      <div class="backlinks">
        {#each backlinks as item (item.id)}
          <button
            class="btn small ghost backlink"
            on:click={() => {
              backlinksOpen = false;
              void store.openNote(item.id);
            }}
          >{item.title}</button>
        {/each}
      </div>
    {/if}
  </Modal>
{/if}

{#if versionsOpen && note}
  <VersionHistory
    noteId={note.id}
    on:close={() => (versionsOpen = false)}
    on:restored={(event) => {
      applySavedNote(event.detail);
      versionsOpen = false;
    }}
  />
{/if}

<style>
  .editor-pane {
    display: flex;
    flex-direction: column;
    min-width: 0;
    background: var(--bg);
    position: relative;
    /* Shared by the preview and the raw editor, so switching modes never
       changes the note's line spacing. */
    --read-line: 1.55;
  }

  /* Sticky-note mode: no tab strip, no folder picker — just the note. */
  .editor-pane.compact .tabs,
  .editor-pane.compact .move {
    display: none;
  }

  .tabs {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 8px 0;
    background: var(--bg-elevated);
    border-bottom: 1px solid var(--border);
    min-height: 40px;
  }

  .tab-strip {
    display: flex;
    gap: 3px;
    overflow-x: auto;
    scrollbar-width: none;
    flex: 1;
  }

  .tab-strip::-webkit-scrollbar {
    display: none;
  }

  .tab {
    display: flex;
    align-items: center;
    gap: 2px;
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-bottom: none;
    border-radius: 8px 8px 0 0;
    max-width: 190px;
    flex-shrink: 0;
  }

  .tab.active {
    background: var(--bg);
    border-color: var(--border-strong);
  }

  .tab-label {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 6px 8px;
    font-size: 0.82em;
    color: var(--text-muted);
    max-width: 160px;
  }

  .tab.active .tab-label {
    color: var(--text);
  }

  .tiny {
    font-size: 0.8em;
  }

  .ellipsis {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tab-close {
    padding: 4px 6px;
    color: var(--text-faint);
    font-size: 0.7em;
  }

  .tab-close:hover {
    color: var(--danger);
  }

  .close-all {
    color: var(--text-faint);
  }

  .close-all:hover {
    color: var(--danger);
  }

  .toolbar {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated);
    flex-wrap: wrap;
  }

  .move {
    font-size: 0.78em;
    padding: 4px 6px;
    max-width: 138px;
  }

  .sep {
    width: 1px;
    height: 18px;
    background: var(--border);
    margin: 0 4px;
  }

  .menu-wrap {
    position: relative;
  }

  .popover {
    position: absolute;
    top: 34px;
    inset-inline-end: 0;
    z-index: 45;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    box-shadow: var(--shadow);
    padding: 5px;
    min-width: 160px;
    display: flex;
    flex-direction: column;
  }

  .popover button {
    text-align: right;
    padding: 7px 10px;
    border-radius: 5px;
    font-size: 0.85em;
  }

  .popover button:hover {
    background: var(--bg-hover);
  }

  .popover.format {
    min-width: 180px;
  }

  .popover.colors {
    flex-direction: row;
    flex-wrap: wrap;
    min-width: 0;
    width: 168px;
    gap: 6px;
  }

  /* ---- أدوات تنسيق النص ---- */
  .format-toggle {
    font-weight: 700;
    font-size: 0.92em;
  }

  .format-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px;
    padding: 5px 10px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-raised);
  }

  .fb-group {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .fb-sep {
    width: 1px;
    height: 18px;
    background: var(--border);
    margin: 0 6px;
  }

  .fb {
    min-width: 28px;
    height: 26px;
    padding: 0 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 6px;
    color: var(--text-muted);
    font-size: 0.85em;
    line-height: 1;
  }

  .fb:hover {
    background: var(--bg-hover);
    color: var(--text);
  }

  .fb.bold {
    font-weight: 700;
  }

  .fb.italic {
    font-style: italic;
    font-family: Georgia, serif;
  }

  .fb.strike {
    text-decoration: line-through;
  }

  .fb.mono {
    font-family: ui-monospace, "Cascadia Code", monospace;
    font-size: 0.76em;
  }

  .format-bar .popover.emojis {
    top: 32px;
    inset-inline-start: 0;
    inset-inline-end: auto;
    flex-direction: row;
    flex-wrap: wrap;
    width: 214px;
    gap: 2px;
  }

  .format-bar .popover.emojis button {
    width: 30px;
    height: 30px;
    padding: 0;
    display: grid;
    place-items: center;
    font-size: 1.05em;
  }

  .swatch {
    width: 26px;
    height: 26px;
    border-radius: 7px;
    border: 2px solid transparent;
    background: var(--bg-hover);
    display: grid;
    place-items: center;
    font-size: 0.7em;
    color: var(--text-muted);
  }

  .swatch.selected {
    border-color: var(--text);
  }

  .head {
    padding: 10px 20px 8px;
    border-bottom: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  /* The title field is hidden by default, so the note starts one row higher. */
  .head.compact-head {
    padding: 6px 20px 6px;
  }

  .title-input {
    border: none;
    background: none;
    padding: 0;
    font-size: 1.02em;
    font-weight: 700;
    color: var(--text);
  }

  .title-input:focus {
    border: none;
  }

  .meta {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--text-faint);
    font-size: 0.74em;
    flex-wrap: wrap;
  }

  .path {
    max-width: 320px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: ltr;
  }

  .chip {
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 1px 9px;
    font-size: 0.95em;
    color: var(--text-muted);
  }

  .chip.on {
    border-color: var(--accent);
    color: var(--accent);
  }

  .tags {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 1px solid var(--border-strong);
    border-radius: 999px;
    padding: 0 8px;
    font-size: 0.72em;
  }

  .tag-x {
    font-size: 0.85em;
    opacity: 0.6;
  }

  .tag-x:hover {
    opacity: 1;
  }

  .tag-input {
    width: 88px;
    border: none;
    background: none;
    padding: 1px 4px;
    font-size: 0.74em;
    color: var(--text-muted);
  }

  .tag-input:focus {
    border: none;
  }

  .banner {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 18px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 0.8em;
    border-bottom: 1px solid var(--border);
  }

  .banner span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .trash-banner {
    background: rgba(224, 122, 95, 0.12);
    color: var(--danger);
  }

  .icon-btn:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }

  .tiny {
    display: grid;
    place-items: center;
  }

  .btn.small {
    font-size: 0.78em;
    padding: 3px 10px;
  }

  .body {
    flex: 1;
    position: relative;
    display: flex;
    min-height: 0;
    background: var(--bg);
  }

  /* Rendered HTML file: the page runs in an isolated frame beside the code. */
  .body.split .text {
    flex: 1 1 50%;
    width: auto;
    min-width: 0;
    border-inline-end: 1px solid var(--border);
  }

  .html-preview {
    flex: 1 1 50%;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
  }

  .html-preview-wait {
    flex: 1;
    display: grid;
    place-items: center;
    color: var(--text-faint);
    font-size: 0.86em;
    padding: 20px;
  }

  @media (max-width: 900px) {
    .body.split {
      flex-direction: column;
    }

    .body.split .text {
      flex: 1 1 50%;
      width: 100%;
      border-inline-end: 0;
      border-bottom: 1px solid var(--border);
    }

    .body.split .html-preview {
      flex: 1 1 50%;
      width: 100%;
    }
  }

  .html-preview iframe {
    flex: 1;
    min-height: 0;
    width: 100%;
    border: 0;
    background: #ffffff;
  }

  .html-preview-foot {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 14px;
    border-top: 1px solid var(--border);
    background: var(--bg-elevated);
    font-size: 0.78em;
  }

  .html-preview-foot .spacer {
    flex: 1;
  }

  /* Rendered Markdown preview */
  .reader {
    flex: 1;
    min-height: 0;
    /* The note always scrolls, even when a tall image fills the pane. */
    overflow: auto;
    overscroll-behavior: contain;
    padding: 24px 34px 70px;
    background: var(--bg);
    line-height: var(--read-line);
    font-size: 1.06em;
    overflow-wrap: anywhere;
    /* One knob for the gap between paragraphs and blocks, so the note keeps
       the same rhythm everywhere. */
    --read-gap: 0.95em;
  }

  .reader[contenteditable="true"] {
    outline: none;
    cursor: text;
  }

  /* An empty note still has to accept typing: the hint is CSS-only, so the
     editor itself stays empty and editable. */
  .reader.empty::before {
    content: "اكتب هنا…";
    color: var(--text-faint);
    pointer-events: none;
  }

  /* Image controls stay clickable while the preview is editable. */
  .reader :global(.md-image) {
    user-select: none;
  }

  .reader :global(h1),
  .reader :global(h2),
  .reader :global(h3),
  .reader :global(h4),
  .reader :global(h5),
  .reader :global(h6) {
    margin: 1.5em 0 0.55em;
    line-height: 1.4;
    color: var(--text);
  }

  .reader :global(h1) {
    font-size: 1.75em;
    font-weight: 800;
    border-bottom: 1px solid var(--border);
    padding-bottom: 0.25em;
  }

  .reader :global(h2) {
    font-size: 1.45em;
    font-weight: 800;
  }

  .reader :global(h3) {
    font-size: 1.24em;
    font-weight: 700;
  }

  .reader :global(h4) {
    font-size: 1.1em;
    font-weight: 700;
  }

  .reader :global(h5) {
    font-size: 1em;
    font-weight: 700;
  }

  .reader :global(h6) {
    font-size: 0.92em;
    font-weight: 700;
    letter-spacing: 0.03em;
    color: var(--text-muted);
  }

  .reader :global(p) {
    margin: 0 0 var(--read-gap);
  }

  /* Images: pasted screenshots plus zoom/rotate controls under each one. */
  .reader :global(.md-image) {
    margin: 0.9em 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }

  .reader :global(.md-image-frame) {
    display: flex;
    align-items: center;
    justify-content: center;
    max-width: 100%;
    position: relative;
    /* The picture paints above text that wraps around it, so its buttons and
       the bar under it always receive the pointer. */
    z-index: 1;
  }

  /* An explicit zoom width may exceed the pane; the reader scrolls sideways. */
  .reader :global(.md-image[data-w]:not([data-w="0"]) .md-image-frame),
  .reader :global(.md-image[data-w]:not([data-w="0"]) img) {
    max-width: none;
  }

  .reader :global(.md-image img) {
    display: block;
    max-width: 100%;
    height: auto;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg-hover);
  }

  /* The controls stay fully visible and above everything else: a translucent
     bar that fades with hover is unusable when text overlaps the picture. */
  .reader :global(.md-image-tools) {
    position: relative;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 2px;
    row-gap: 2px;
    max-width: 100%;
    padding: 3px 7px;
    border: 1px solid var(--border-strong);
    border-radius: 14px;
    background: var(--bg-raised);
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
    font-size: 0.8em;
    color: var(--text-muted);
  }

  .reader :global(.md-image-tools button) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 26px;
    background: transparent;
    border: 0;
    color: var(--text-muted, var(--text-faint));
    cursor: pointer;
    padding: 2px 8px;
    border-radius: 999px;
    font-family: inherit;
    font-size: 1em;
    line-height: 1.7;
  }

  .reader :global(.md-image-tools svg) {
    width: 15px;
    height: 15px;
    display: block;
  }

  /* Thin rules split the bar into zoom · rotate · flip · reset · tools. */
  .reader :global(.md-image-sep) {
    flex: 0 0 auto;
    width: 1px;
    height: 14px;
    margin: 0 3px;
    background: var(--border-strong);
    opacity: 0.55;
  }

  .reader :global(.md-image-tools button:focus-visible) {
    outline: 1px solid var(--accent);
  }

  .reader :global(.md-image-tools button:hover) {
    background: var(--border);
    color: var(--text);
  }

  /* A mirror that is currently on. */
  .reader :global(.md-image-tools button.is-on) {
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    color: var(--accent);
  }

  .reader :global(.md-image-zoom) {
    min-width: 52px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }

  /* Eyedropper: the picture turns into a crosshair while it samples colours. */
  .reader :global(.md-image.is-picking .md-image-frame) {
    outline: 2px solid var(--text-faint);
    outline-offset: 4px;
    border-radius: 8px;
  }

  .reader :global(.md-image.is-picking .md-image-frame img) {
    cursor: crosshair;
  }

  /* The loupe follows the cursor, so it lives on <body> outside the scoped
     tree and must never swallow the pointer it is tracking. */
  :global(.md-picker-loupe) {
    position: fixed;
    z-index: 80;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px 6px 6px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--bg-elevated);
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.38);
    pointer-events: none;
    font-size: 12px;
    line-height: 1;
  }

  :global(.md-picker-zoom) {
    width: 42px;
    height: 42px;
    border: 1px solid var(--border);
    border-radius: 7px;
    image-rendering: pixelated;
  }

  :global(.md-picker-swatch) {
    width: 18px;
    height: 18px;
    border: 1px solid rgba(255, 255, 255, 0.35);
    border-radius: 50%;
  }

  :global(.md-picker-hex) {
    color: var(--text);
    font-family: ui-monospace, "SFMono-Regular", Consolas, monospace;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.5px;
  }

  /* Delete button over the image: a small dark disc that turns red on hover.
     Its size is fixed, so zooming the image never scales the button. */
  .reader :global(.md-image-delete) {
    position: absolute;
    top: 8px;
    inset-inline-start: 8px;
    width: 28px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: 1px solid rgba(255, 255, 255, 0.28);
    border-radius: 50%;
    background: rgba(18, 18, 18, 0.62);
    color: #ffffff;
    cursor: pointer;
    opacity: 0;
    transform: scale(0.88);
    transition: opacity 0.15s ease, transform 0.15s ease, background 0.15s ease,
      border-color 0.15s ease;
  }

  .reader :global(.md-image:hover .md-image-delete),
  .reader :global(.md-image-delete:focus-visible) {
    opacity: 1;
    transform: scale(1);
  }

  .reader :global(.md-image-delete:hover) {
    background: var(--danger);
    border-color: var(--danger);
  }

  /* Touch screens have no hover, so the button stays visible there. */
  @media (hover: none) {
    .reader :global(.md-image-delete) {
      opacity: 1;
      transform: scale(1);
    }
  }

  /* The same trash button inside the toolbar under the image. */
  .reader :global(.md-image-tools .md-image-del) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted, var(--text-faint));
  }

  .reader :global(.md-image-tools .md-image-del:hover) {
    background: var(--danger);
    color: #ffffff;
  }

  /* The image picked with the mouse, so the Delete key has a target. */
  .reader :global(.md-image.is-selected img) {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .confirm-text {
    margin: 0 0 6px;
    font-size: 1.02em;
  }

  .confirm-hint {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.85em;
  }

  :global(.btn.danger-solid) {
    background: var(--danger);
    border-color: var(--danger);
    color: #ffffff;
    font-weight: 600;
  }

  :global(.btn.danger-solid:hover) {
    filter: brightness(1.08);
  }

  .reader :global(a) {
    color: var(--accent);
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-underline-offset: 3px;
  }

  .reader :global(a:hover) {
    background: var(--accent-soft);
    border-radius: 3px;
  }

  .reader :global(strong),
  .reader :global(b) {
    color: var(--text);
    font-weight: 800;
  }

  .reader :global(em),
  .reader :global(i) {
    color: var(--text);
    font-style: italic;
  }

  .reader :global(del) {
    color: var(--text-faint);
    text-decoration: line-through;
  }

  .reader :global(ul),
  .reader :global(ol) {
    margin: 0 0 var(--read-gap);
    padding-inline-start: 1.6em;
  }

  .reader :global(li) {
    margin: 0.3em 0;
  }

  .reader :global(li::marker) {
    color: var(--accent);
  }

  .reader :global(li.md-nested) {
    margin-inline-start: 1.3em;
    list-style-type: circle;
  }

  .reader :global(.md-fold) {
    display: inline-block;
    margin-inline-end: 5px;
    color: var(--text-faint);
    font-size: 0.65em;
    font-weight: 400;
    cursor: pointer;
    user-select: none;
    vertical-align: middle;
  }

  .reader :global(.md-fold)::before {
    content: "▾";
  }

  .reader :global(.md-fold.is-folded)::before {
    content: "▸";
  }

  .reader :global(.md-fold:hover) {
    color: var(--accent);
  }

  .reader :global(li.md-task) {
    list-style: none;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin-inline-start: -1.1em;
  }

  .reader :global(.md-check) {
    width: 17px;
    height: 17px;
    border-radius: 5px;
    border: 1.5px solid var(--border-strong);
    display: inline-grid;
    place-items: center;
    font-size: 0.7em;
    margin-top: 4px;
    flex: 0 0 auto;
    cursor: pointer;
    /* The box is not a place to type, so it never takes the caret. */
    user-select: none;
  }

  /* The task text fills the rest of the row, so a click anywhere beside the box
     puts the caret in it; an empty task shows a hint of its own. */
  .reader :global(.md-task-text) {
    flex: 1 1 0;
    min-width: 0;
    min-height: 1.5em;
  }

  .reader :global(.md-task-text:empty::before) {
    content: "اكتب المهمة…";
    color: var(--text-faint);
    pointer-events: none;
  }

  .reader :global(.md-check:not(.on):hover) {
    border-color: var(--accent);
  }

  .reader :global(.md-check.on) {
    background: var(--success);
    border-color: var(--success);
    color: #10240f;
  }

  .reader :global(.md-task-text.done) {
    color: var(--text-faint);
    text-decoration: line-through;
  }

  .reader :global(blockquote) {
    margin: 0 0 var(--read-gap);
    padding: 8px 14px;
    border-inline-start: 3px solid var(--accent);
    background: var(--bg-elevated);
    border-radius: var(--radius-sm);
    color: var(--text-muted);
  }

  .reader :global(hr) {
    border: none;
    border-top: 1px solid var(--border);
    margin: 1.2em 0;
  }

  .reader :global(code) {
    direction: ltr;
    unicode-bidi: embed;
    display: inline-block;
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 0 5px;
    font-family: "Cascadia Code", Consolas, monospace;
    font-size: 0.86em;
  }

  .reader :global(.md-code-block) {
    position: relative;
    margin: 0 0 var(--read-gap);
  }

  .reader :global(.md-copy) {
    position: absolute;
    top: 7px;
    left: 8px;
    z-index: 2;
    padding: 3px 10px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--bg-elevated);
    color: var(--text-muted);
    font-size: 0.72em;
    cursor: pointer;
  }

  .reader :global(.md-copy:hover) {
    color: var(--accent);
    border-color: var(--accent);
  }

  /* The gap under a code block belongs to its wrapper, so the block keeps one
     bottom margin whether it is followed by text or sits at the note's end. */
  .reader :global(pre.md-code) {
    direction: ltr;
    text-align: left;
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 14px 16px;
    overflow-x: auto;
    margin: 0;
    line-height: 1.65;
  }

  .reader :global(pre.md-code code) {
    display: block;
    background: none;
    border: none;
    padding: 0;
    font-size: 0.88em;
    white-space: pre;
  }

  .reader :global(pre.md-code .tok-kw) {
    color: #c586c0;
  }

  .reader :global(pre.md-code .tok-str) {
    color: #98c379;
  }

  .reader :global(pre.md-code .tok-com) {
    color: var(--text-faint);
    font-style: italic;
  }

  .reader :global(pre.md-code .tok-num) {
    color: #d19a66;
  }

  .reader :global(pre.md-code .tok-fn) {
    color: #61afef;
  }

  .reader :global(.md-table-wrap) {
    overflow-x: auto;
    margin: 0 0 var(--read-gap);
  }

  .reader :global(table) {
    border-collapse: collapse;
    width: 100%;
    font-size: 0.92em;
  }

  .reader :global(th),
  .reader :global(td) {
    border: 1px solid var(--border);
    padding: 7px 11px;
    caret-color: var(--accent);
  }

  .reader :global(td:focus),
  .reader :global(th:focus) {
    outline: 2px solid var(--accent-soft);
    outline-offset: -2px;
  }

  .reader :global(th) {
    background: var(--bg-elevated);
    font-weight: 700;
  }

  .reader :global(img) {
    max-width: 100%;
    border-radius: var(--radius-sm);
  }

  .text {
    flex: 1;
    width: 100%;
    border: none;
    border-radius: 0;
    position: relative;
    z-index: 1;
    background: transparent;
    padding: 18px 24px 28px;
    resize: none;
    line-height: var(--read-line);
    font-family: var(--font-family);
    font-size: 1em;
    caret-color: var(--accent);
  }

  .text:focus {
    border: none;
  }

  .source-peek {
    position: absolute;
    bottom: 10px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 6;
    max-width: min(680px, 90%);
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 12px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--bg-raised);
    color: var(--text-muted);
    font-size: 0.76em;
    box-shadow: var(--shadow);
    pointer-events: none;
    overflow: hidden;
  }

  .source-peek span {
    color: var(--accent);
    font-weight: 600;
    flex-shrink: 0;
  }

  .source-peek code {
    font-family: inherit;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    unicode-bidi: plaintext;
  }

  .editor-pane.focus-mode .source-peek {
    display: none;
  }

  .find-layer {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
    z-index: 0;
  }

  .find-box {
    position: absolute;
    border-radius: 2px;
    background: rgba(232, 184, 48, 0.28);
  }

  .find-box.current {
    background: rgba(232, 184, 48, 0.55);
    box-shadow: inset 0 0 0 1px var(--accent);
  }

  .multi-cursors {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
    z-index: 4;
  }

  .multi-caret {
    position: absolute;
    width: 2px;
    border-radius: 1px;
    background: var(--accent);
    animation: multi-blink 1s step-end infinite;
  }

  @keyframes multi-blink {
    50% {
      opacity: 0.35;
    }
  }

  .reader {
    scroll-behavior: smooth;
  }

  .editor-pane.focus-mode .tabs,
  .editor-pane.focus-mode .toolbar,
  .editor-pane.focus-mode .format-bar,
  .editor-pane.focus-mode .head,
  .editor-pane.focus-mode .status,
  .editor-pane.focus-mode :global(.find) {
    display: none;
  }

  .editor-pane.focus-mode .text,
  .editor-pane.focus-mode .reader {
    width: min(780px, 100%);
    align-self: center;
    padding-top: 42vh;
    padding-bottom: 46vh;
    scroll-behavior: auto;
  }

  .format-settings {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 6px 8px 8px;
    min-width: 190px;
  }

  .format-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-size: 0.78em;
    color: var(--text-muted);
  }

  .format-row select {
    min-width: 112px;
    font-size: 0.95em;
    padding: 3px 6px;
  }

  .wiki-menu {
    position: absolute;
    z-index: 41;
    width: 260px;
    max-height: 240px;
    overflow-y: auto;
    padding: 5px;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
  }

  .wiki-head {
    padding: 6px 8px 4px;
    color: var(--text-faint);
    font-size: 0.72em;
  }

  .wiki-item {
    display: block;
    width: 100%;
    padding: 7px 9px;
    border-radius: 6px;
    text-align: right;
    font-size: 0.86em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .wiki-item:hover,
  .wiki-item.selected {
    background: var(--accent-soft);
    color: var(--accent);
  }

  .wiki-empty {
    padding: 10px;
    color: var(--text-faint);
    font-size: 0.82em;
  }

  .backlinks {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .backlink {
    justify-content: flex-start;
    text-align: right;
  }

  .text.nowrap {
    white-space: pre;
    overflow-x: auto;
  }

  /* In automatic mode each line takes its direction from its first strong
     character, so Arabic and English lines can share one note safely. */
  .text.auto-dir {
    unicode-bidi: plaintext;
  }

  .reader.auto-dir :global(p),
  .reader.auto-dir :global(h1),
  .reader.auto-dir :global(h2),
  .reader.auto-dir :global(h3),
  .reader.auto-dir :global(h4),
  .reader.auto-dir :global(h5),
  .reader.auto-dir :global(h6),
  .reader.auto-dir :global(li),
  .reader.auto-dir :global(blockquote) {
    unicode-bidi: plaintext;
  }

  .empty.click-target {
    cursor: pointer;
  }

  .empty.click-target:hover {
    background: color-mix(in srgb, var(--bg-hover) 45%, transparent);
  }

  .empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    text-align: center;
    padding: 24px;
  }

  .empty-mark {
    font-size: 2.6em;
    opacity: 0.5;
  }

  .empty h3 {
    margin: 4px 0 0;
    font-size: 1.05em;
  }

  .empty p {
    margin: 0 0 10px;
    font-size: 0.86em;
  }

  .locked {
    flex: 1;
    display: grid;
    place-items: center;
    padding: 24px;
  }

  .lock-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    text-align: center;
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 26px 30px;
    width: min(360px, 88%);
  }

  .lock-icon {
    font-size: 2em;
  }

  .lock-card h3 {
    margin: 0;
    font-size: 1.02em;
  }

  .lock-card p {
    margin: 0;
    font-size: 0.84em;
  }

  .lock-card input {
    width: 100%;
    text-align: center;
  }

  .link {
    font-size: 0.78em;
    color: var(--text-muted);
    text-decoration: underline;
  }

  .link.danger {
    color: var(--danger);
  }

  .error {
    margin: 0;
    color: var(--danger);
    font-size: 0.78em;
  }
</style>
