import { derived, get, writable } from "svelte/store";
import { api } from "./api";
import { repairMojibake } from "./mojibake";
import * as store from "./store";

/** One open notepad tab: a scratch pad or a plain text file on disk. */
export interface NotepadTab {
  id: string;
  /** Disk file the tab is bound to, or null for a new scratch pad. */
  path: string | null;
  name: string;
  text: string;
  /** Last text known to be written to the file (detects unsaved edits at startup). */
  savedText: string;
  caret: number;
  encoding: string;
  lineEnding: string;
  truncated: boolean;
  saveState: "saved" | "saving" | "error";
}

const TABS_KEY = "noterust.notepad.tabs.v1";
/** The old single-pad storage, migrated once into a scratch tab. */
const LEGACY_KEY = "noterust.notepad";

export const notepadTabs = writable<NotepadTab[]>([]);
export const notepadActive = writable<string | null>(null);
export const activeNotepad = derived(
  [notepadTabs, notepadActive],
  ([$tabs, $active]) => $tabs.find((tab) => tab.id === $active) ?? null,
);

let localId = 0;

function newId(): string {
  localId += 1;
  return `pad-${Date.now().toString(36)}-${localId}`;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** Windows paths compare case-insensitively and may use either slash. */
function samePath(left: string, right: string): boolean {
  const norm = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return norm(left) === norm(right);
}

export function notepadExtension(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** Extensions that open in the Notepad view, from the settings (default: txt). */
export function notepadExtensions(): string[] {
  const raw = store.setting("notepad_extensions", "txt");
  return raw
    .split(/[,;\s]+/)
    .map((item) => item.trim().replace(/^\./, "").toLowerCase())
    .filter(Boolean);
}

export function opensInNotepad(path: string): boolean {
  const ext = notepadExtension(path);
  return ext !== "" && notepadExtensions().includes(ext);
}

function makeScratch(text = "", caret = 0): NotepadTab {
  return {
    id: newId(),
    path: null,
    name: "مفكرة جديدة",
    text,
    savedText: text,
    caret,
    encoding: "UTF-8",
    lineEnding: "CRLF",
    truncated: false,
    saveState: "saved",
  };
}

function normalizeTab(raw: Partial<NotepadTab>): NotepadTab | null {
  if (!raw || typeof raw.id !== "string") return null;
  const path = typeof raw.path === "string" && raw.path.trim() !== "" ? raw.path : null;
  const text = repairMojibake(typeof raw.text === "string" ? raw.text : "");
  return {
    id: raw.id,
    path,
    name:
      typeof raw.name === "string" && raw.name.trim() !== ""
        ? raw.name
        : path
          ? baseName(path)
          : "مفكرة جديدة",
    text,
    savedText: repairMojibake(typeof raw.savedText === "string" ? raw.savedText : text),
    caret: typeof raw.caret === "number" && raw.caret >= 0 ? raw.caret : 0,
    encoding: typeof raw.encoding === "string" ? raw.encoding : "UTF-8",
    lineEnding: typeof raw.lineEnding === "string" ? raw.lineEnding : "CRLF",
    truncated: raw.truncated === true,
    saveState: raw.saveState === "error" ? "error" : "saved",
  };
}

// ---- Persistence (localStorage) -------------------------------------------

let persistTimer: ReturnType<typeof setTimeout> | undefined;

function persistNow() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = undefined;
  }
  try {
    localStorage.setItem(
      TABS_KEY,
      JSON.stringify({ tabs: get(notepadTabs), active: get(notepadActive) }),
    );
  } catch {
    /* storage is full or blocked: the text stays in memory */
  }
}

function schedulePersist() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(persistNow, 250);
}

export function flushNotepad() {
  persistNow();
}

notepadTabs.subscribe(schedulePersist);
notepadActive.subscribe(schedulePersist);

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", persistNow);
}

function initNotepad() {
  try {
    const raw = localStorage.getItem(TABS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { tabs?: Partial<NotepadTab>[]; active?: string | null };
      const tabs = (parsed.tabs ?? [])
        .map(normalizeTab)
        .filter((tab): tab is NotepadTab => tab !== null);
      notepadTabs.set(tabs);
      const active = tabs.find((tab) => tab.id === parsed.active)?.id ?? tabs[0]?.id ?? null;
      notepadActive.set(active);
      return;
    }
    // First run after the update: carry over the old single scratch pad.
    let legacyText = "";
    let legacyCaret = 0;
    const legacy = localStorage.getItem(LEGACY_KEY);
    if (legacy) {
      try {
        const parsed = JSON.parse(legacy) as { text?: unknown; caret?: unknown };
        if (typeof parsed.text === "string") legacyText = parsed.text;
        if (typeof parsed.caret === "number") legacyCaret = parsed.caret;
      } catch {
        /* ignore corrupt legacy pad */
      }
      localStorage.removeItem(LEGACY_KEY);
    }
    const tab = makeScratch(legacyText, legacyCaret);
    notepadTabs.set([tab]);
    notepadActive.set(tab.id);
  } catch {
    const tab = makeScratch();
    notepadTabs.set([tab]);
    notepadActive.set(tab.id);
  }
}

initNotepad();

// ---- Tab operations -------------------------------------------------------

function patchTab(id: string, patch: Partial<NotepadTab>) {
  notepadTabs.update((list) =>
    list.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)),
  );
}

export function newNotepadTab(): NotepadTab {
  const tab = makeScratch();
  notepadTabs.update((list) => [...list, tab]);
  notepadActive.set(tab.id);
  return tab;
}

export function activateNotepadTab(id: string) {
  if (get(notepadTabs).some((tab) => tab.id === id)) notepadActive.set(id);
}

export function setNotepadCaret(id: string, caret: number) {
  patchTab(id, { caret });
}

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearSaveTimer(id: string) {
  const timer = saveTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    saveTimers.delete(id);
  }
}

function scheduleDiskSave(id: string) {
  clearSaveTimer(id);
  saveTimers.set(
    id,
    setTimeout(() => {
      saveTimers.delete(id);
      void saveTab(id, false, true);
    }, 800),
  );
}

/** Edits update the tab; file-backed tabs also save straight to their file. */
export function updateNotepadTab(id: string, text: string, caret: number) {
  const tab = get(notepadTabs).find((item) => item.id === id);
  if (!tab) return;
  patchTab(id, { text, caret, saveState: tab.path ? "saving" : "saved" });
  if (tab.path) scheduleDiskSave(id);
}

/**
 * Ctrl+S: a file-backed tab is written to its own file. A new scratch pad (or
 * Ctrl+Shift+S) opens the save dialog on the Desktop folder so the user can
 * pick any place, and the tab is bound to the chosen file from then on.
 */
export async function saveTab(id: string, saveAs = false, silent = false): Promise<boolean> {
  const tab = get(notepadTabs).find((item) => item.id === id);
  if (!tab) return false;
  clearSaveTimer(id);

  if (tab.path && !saveAs) {
    if (tab.truncated) {
      patchTab(id, { saveState: "error" });
      if (!silent) store.toast("الملف كبير جداً — لا يمكن حفظ تعديلات فوقه.", "error");
      return false;
    }
    patchTab(id, { saveState: "saving" });
    try {
      await api.saveNotepadFile(tab.path, tab.text, tab.encoding, tab.lineEnding);
      const current = get(notepadTabs).find((item) => item.id === id);
      if (current && current.text !== tab.text) {
        // More text arrived while writing: one more save is scheduled.
        patchTab(id, { savedText: tab.text });
        scheduleDiskSave(id);
      } else {
        patchTab(id, { savedText: tab.text, saveState: "saved" });
      }
      if (!silent) store.toast("تم الحفظ");
      return true;
    } catch (error) {
      patchTab(id, { saveState: "error" });
      if (!silent) store.toast(store.errorMessage(error), "error");
      return false;
    }
  }

  try {
    const suggested = tab.path ? baseName(tab.path) : `${tab.name || "مفكرة"}.txt`;
    const path = await api.saveNotepadAs(tab.text, suggested, tab.encoding, tab.lineEnding);
    if (!path) return false;
    patchTab(id, {
      path,
      name: baseName(path),
      saveState: "saved",
      truncated: false,
      savedText: tab.text,
    });
    store.toast(`تم الحفظ في ${path}`);
    return true;
  } catch (error) {
    patchTab(id, { saveState: "error" });
    store.toast(store.errorMessage(error), "error");
    return false;
  }
}

export async function saveActive(saveAs = false): Promise<void> {
  let id = get(notepadActive);
  if (!id) id = newNotepadTab().id;
  await saveTab(id, saveAs);
}

export function closeNotepadTab(id: string) {
  const hadPendingSave = saveTimers.has(id);
  clearSaveTimer(id);
  const closing = get(notepadTabs).find((item) => item.id === id);
  if (closing?.path && !closing.truncated && (hadPendingSave || closing.saveState === "saving")) {
    // Write the last edits before the tab goes away.
    void api
      .saveNotepadFile(closing.path, closing.text, closing.encoding, closing.lineEnding)
      .catch(() => undefined);
  }
  const remaining = get(notepadTabs).filter((item) => item.id !== id);
  notepadTabs.set(remaining);
  if (get(notepadActive) === id) {
    notepadActive.set(remaining.length ? remaining[remaining.length - 1].id : null);
  }
  persistNow();
}

export function closeActiveNotepadTab() {
  const id = get(notepadActive);
  if (id) closeNotepadTab(id);
}

export function cycleNotepadTab(direction: number) {
  const list = get(notepadTabs);
  if (list.length < 2) return;
  const index = list.findIndex((tab) => tab.id === get(notepadActive));
  const next = (index + direction + list.length) % list.length;
  notepadActive.set(list[next].id);
}

// ---- Opening files in the Notepad -----------------------------------------

/** Refreshes file-backed tabs from disk at startup; a missing file keeps its draft. */
export async function refreshNotepadFiles(): Promise<void> {
  const fileTabs = get(notepadTabs).filter((tab) => tab.path !== null);
  await Promise.all(
    fileTabs.map(async (tab) => {
      if (!tab.path) return;
      try {
        const file = await api.readNotepadFile(tab.path);
        if (tab.text !== tab.savedText) {
          // The app closed before the last edit reached the disk: keep the
          // local draft and write it now instead of losing the edit.
          if (!file.truncated && !tab.truncated) scheduleDiskSave(tab.id);
          return;
        }
        patchTab(tab.id, {
          path: file.path,
          name: file.name,
          text: repairMojibake(file.text),
          savedText: repairMojibake(file.text),
          encoding: file.encoding || "UTF-8",
          lineEnding: file.lineEnding || "CRLF",
          truncated: file.truncated,
          saveState: "saved",
        });
      } catch {
        /* file moved or removed: keep the local draft text */
      }
    }),
  );
}

/** Opens a text file from disk in a Notepad tab (or focuses its open tab). */
export async function openNotepadPath(path: string): Promise<boolean> {
  const name = baseName(path);
  const applyFile = (id: string, file: Awaited<ReturnType<typeof api.readNotepadFile>>) =>
    patchTab(id, {
      path: file.path,
      name: file.name,
      text: repairMojibake(file.text),
      savedText: repairMojibake(file.text),
      encoding: file.encoding || "UTF-8",
      lineEnding: file.lineEnding || "CRLF",
      truncated: file.truncated,
      caret: 0,
      saveState: "saved",
    });

  try {
    const existing = get(notepadTabs).find(
      (tab) => tab.path !== null && samePath(tab.path, path),
    );
    if (existing) {
      // Only reread from disk when there is no pending save on this tab.
      const pending = saveTimers.has(existing.id) || existing.saveState === "saving";
      if (!pending) {
        try {
          const file = await api.readNotepadFile(path);
          applyFile(existing.id, file);
          if (file.truncated) {
            store.toast("الملف كبير جداً — حُمّل جزء منه فقط وقد يُمنع الحفظ.", "error");
          }
        } catch {
          /* keep the text already on screen */
        }
      }
      notepadActive.set(existing.id);
      await store.setView("notepad");
      return true;
    }

    const file = await api.readNotepadFile(path);
    const tab: NotepadTab = {
      id: newId(),
      path: file.path,
      name: file.name,
      text: repairMojibake(file.text),
      savedText: repairMojibake(file.text),
      caret: 0,
      encoding: file.encoding || "UTF-8",
      lineEnding: file.lineEnding || "CRLF",
      truncated: file.truncated,
      saveState: "saved",
    };
    notepadTabs.update((list) => [...list, tab]);
    notepadActive.set(tab.id);
    await store.setView("notepad");
    if (file.truncated) {
      store.toast("الملف كبير جداً — حُمّل جزء منه فقط وقد يُمنع الحفظ.", "error");
    }
    return true;
  } catch (error) {
    const message = store.errorMessage(error);
    if (message.includes("ليس ملفاً نصياً")) {
      store.toast(`نوع الملف غير مدعوم: ${name}`, "error");
    } else {
      store.toast(`تعذر فتح ${name} — ${message}`, "error");
    }
    return false;
  }
}
