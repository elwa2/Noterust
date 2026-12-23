import { derived, get, writable } from "svelte/store";
import { api } from "./api";
import type { Counts, FolderNode, Note, NoteSummary, SearchHit } from "./types";

export type View =
  | "notes"
  | "tasks"
  | "finance"
  | "snippets"
  | "board"
  | "html"
  | "code"
  | "notepad"
  | "settings"
  | "trash";

export const folders = writable<FolderNode[]>([]);
export const notes = writable<(NoteSummary | SearchHit)[]>([]);
export const counts = writable<Counts>({ all: 0, trash: 0, archived: 0, tasksOpen: 0 });
export const view = writable<View>("notes");
export const activeFolder = writable<number | null>(null);
export const searchQuery = writable("");
export const sortBy = writable("updated");
export const tabs = writable<Note[]>([]);
export const activeTab = writable<number | null>(null);
export const settings = writable<Record<string, string>>({});
export const saveStatus = writable<"saved" | "saving" | "unsaved" | "error">("saved");
export const lastSavedAt = writable<number>(Date.now());
export const fileChangeNotice = writable<number | null>(null);
export const loading = writable(false);

export const activeNote = derived(
  [tabs, activeTab],
  ([$tabs, $activeTab]) => $tabs.find((note) => note.id === $activeTab) ?? null,
);

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  text: string;
  kind: "ok" | "error";
  action?: ToastAction;
}

export const toasts = writable<Toast[]>([]);
let toastId = 0;

export function toast(
  text: string,
  kind: "ok" | "error" = "ok",
  action?: ToastAction,
  durationMs?: number,
) {
  const id = ++toastId;
  toasts.update((list) => [...list, { id, text, kind, action }]);
  setTimeout(() => {
    toasts.update((list) => list.filter((item) => item.id !== id));
  }, durationMs ?? (action ? 6500 : 3800));
}

/** Storage key for the mode the last session ended in. */
const COMPACT_KEY = "noterust.compact";

/** True when the last session was closed in the small sticky mode. */
function storedCompact(): boolean {
  try {
    return localStorage.getItem(COMPACT_KEY) === "1";
  } catch {
    return false;
  }
}

/** Window pinned above every other program on the desktop. */
export const alwaysOnTop = writable(storedCompact());
/** Small "sticky note" mode: only the open note, always on top. */
export const compact = writable(storedCompact());

export async function setAlwaysOnTop(value: boolean) {
  try {
    await api.setAlwaysOnTop(value);
    alwaysOnTop.set(value);
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

export async function setCompact(value: boolean) {
  try {
    await api.setCompactMode(value);
    compact.set(value);
    // Entering sticky mode pins the window; leaving it unpins.
    alwaysOnTop.set(value);
    try {
      localStorage.setItem(COMPACT_KEY, value ? "1" : "0");
    } catch {
      /* storage is optional */
    }
    toast(value ? "وضع الملاحظة البسيطة — زر ⤢ للخروج" : "رجعت للنافذة الكاملة");
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

/** True when the app was closed as a small sticky-mode window. */
export function wasCompactAtExit(): boolean {
  return storedCompact();
}

/** Re-enters the small mode after a launch that ended in it. */
export async function restoreCompactSession() {
  compact.set(true);
  alwaysOnTop.set(true);
  try {
    await api.setCompactMode(true, true);
  } catch {
    /* the compact UI still works even if the window call fails */
  }
}

/** Opens one note in its own small yellow sticky window. */
export async function openStickyNote(id: number) {
  try {
    await api.openStickyNote(id);
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

/** Creates a new note and opens it straight away as a small sticky window. */
export async function createStickyNote() {
  try {
    const note = await api.createNote(null);
    await api.openStickyNote(note.id);
    await refreshAll();
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

/** Reopens every sticky window that was open when the app last closed. */
export async function reopenStickyNotes() {
  try {
    const ids = await api.listStickyNotes();
    for (const id of ids) await api.openStickyNote(id);
  } catch {
    /* nothing to reopen */
  }
}

export function dismissToast(id: number) {
  toasts.update((list) => list.filter((item) => item.id !== id));
}

/** Storage key for the restored session. */
const SESSION_KEY = "noterust.session";

/** Storage key for the hidden notes list. */
const LIST_HIDDEN_KEY = "noterust.listHidden";

/**
 * Whether the notes list column is hidden. When it is, the editor takes the
 * whole width and a small floating button brings the list back.
 */
export const listHidden = writable(false);

try {
  listHidden.set(localStorage.getItem(LIST_HIDDEN_KEY) === "1");
} catch {
  /* keep the default */
}

listHidden.subscribe((hidden) => {
  try {
    localStorage.setItem(LIST_HIDDEN_KEY, hidden ? "1" : "0");
  } catch {
    /* storage blocked: keep the choice for this run */
  }
});

/** Hiding the list leaves only the note in front, so the row of tabs does not
    outlive the panel that was used to pick those notes. */
export function setListHidden(hidden: boolean) {
  listHidden.set(hidden);
}

export function toggleListHidden() {
  const hidden = !get(listHidden);
  listHidden.set(hidden);
  if (hidden) keepActiveTabOnly();
}

/** Closes every tab but the one being read. */
function keepActiveTabOnly() {
  const open = get(tabs);
  if (open.length <= 1) return;
  const current = get(activeTab);
  const keep = open.find((note) => note.id === current) ?? open[open.length - 1];
  const dropped = open.filter((note) => note.id !== keep.id);
  tabs.set([keep]);
  activeTab.set(keep.id);
  updateWindowTitle(keep);
  saveSession();
  for (const note of dropped) {
    void api.stopWatching(note.id).catch(() => undefined);
  }
}

interface Session {
  view: View;
  folderId: number | null;
  tabs: number[];
  activeTab: number | null;
  sortBy: string;
}

export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

/** Storage key for how many tabs come back after the app is closed. */
const KEEP_TABS_KEY = "noterust.keepTabs";

/**
 * How many of the most recent tabs reopen after the app is closed — `0` keeps
 * every tab, `1` keeps only the last one. The note being read is always among
 * them. The rest are closed with the app instead of piling up next time.
 */
export const keepTabsOnClose = writable(1);

try {
  const saved = Number(localStorage.getItem(KEEP_TABS_KEY));
  if (Number.isInteger(saved) && saved >= 0 && saved <= 20) keepTabsOnClose.set(saved);
} catch {
  /* keep the default */
}

keepTabsOnClose.subscribe((count) => {
  try {
    localStorage.setItem(KEEP_TABS_KEY, String(count));
  } catch {
    /* storage blocked: keep the choice for this run */
  }
});

/** The tab ids written to the session: the newest `keepTabsOnClose` tabs. */
function sessionTabIds(list: Note[]): number[] {
  const keep = get(keepTabsOnClose);
  const ids = list.map((note) => note.id);
  if (keep <= 0 || ids.length <= keep) return ids;
  const kept = ids.slice(ids.length - keep);
  const active = get(activeTab);
  // The note being read survives even when it is not one of the newest tabs.
  if (active !== null && ids.includes(active) && !kept.includes(active)) {
    kept.shift();
    kept.push(active);
  }
  return ids.filter((id) => kept.includes(id));
}

export function saveSession() {
  const session: Session = {
    view: get(view),
    folderId: get(activeFolder),
    tabs: sessionTabIds(get(tabs)),
    activeTab: get(activeTab),
    sortBy: get(sortBy),
  };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export async function refreshFolders() {
  folders.set(await api.listFolders());
}

export async function refreshCounts() {
  counts.set(await api.counts());
}

/** Orders list refreshes, so a slower older response never wins. */
let notesRequest = 0;

export async function refreshNotes() {
  const request = ++notesRequest;
  const query = get(searchQuery).trim();
  if (query.length > 0) {
    const hits = await api.searchNotes(query, get(activeFolder));
    if (request === notesRequest) notes.set(hits);
    return;
  }
  const list = await api.listNotes({
    folderId: get(activeFolder),
    trash: get(view) === "trash",
    sort: get(sortBy),
    limit: 1000,
  });
  if (request === notesRequest) notes.set(list);
}

export async function refreshAll() {
  loading.set(true);
  try {
    await Promise.all([refreshFolders(), refreshNotes(), refreshCounts()]);
  } catch (error) {
    toast(errorMessage(error), "error");
  } finally {
    loading.set(false);
  }
  saveSession();
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function selectFolder(folderId: number | null) {
  activeFolder.set(folderId);
  view.set("notes");
  searchQuery.set("");
  await refreshNotes();
  saveSession();
}

export async function setView(next: View) {
  view.set(next);
  searchQuery.set("");
  // The trash and the other views are global, never scoped to a folder —
  // keeping a selected folder here hid every note deleted outside it.
  activeFolder.set(null);
  if (next === "notes" || next === "trash") {
    await refreshNotes();
  }
  saveSession();
}

/** Restores a saved view, skipping one that no longer exists (the old AI tab). */
export function restoreView(saved: string | undefined | null) {
  const known: View[] = [
    "notes",
    "tasks",
    "finance",
    "snippets",
    "board",
    "html",
    "code",
    "notepad",
    "settings",
    "trash",
  ];
  view.set(known.includes(saved as View) ? (saved as View) : "notes");
}

export async function openNote(id: number, silent = false) {
  try {
    const note = await api.getNote(id);
    tabs.update((list) => {
      const index = list.findIndex((item) => item.id === id);
      if (index === -1) return [...list, note];
      const copy = [...list];
      copy[index] = note;
      return copy;
    });
    activeTab.set(id);
    saveSession();
    updateWindowTitle(note);
  } catch (error) {
    if (!silent) toast(errorMessage(error), "error");
  }
}

export function updateTab(note: Note) {
  tabs.update((list) => list.map((item) => (item.id === note.id ? note : item)));
  updateWindowTitle(note);
  saveSession();
}

export function updateWindowTitle(note: Note | null) {
  const title = note?.title?.trim();
  void api
    .setWindowTitle(title ? `${title} — NoteRust` : "NoteRust")
    .catch(() => undefined);
}

export async function closeTab(id: number) {
  const remaining = get(tabs).filter((note) => note.id !== id);
  tabs.set(remaining);
  if (get(activeTab) === id) {
    const next = remaining[remaining.length - 1] ?? null;
    activeTab.set(next ? next.id : null);
    updateWindowTitle(next);
  }
  saveSession();
  void api.stopWatching(id).catch(() => undefined);
}

/** Closes every open tab at once, and the list with them: with nothing open
    there is nothing to pick from the side. */
export async function closeAllTabs() {
  const open = get(tabs);
  if (open.length === 0) return;
  tabs.set([]);
  activeTab.set(null);
  updateWindowTitle(null);
  saveSession();
  setListHidden(true);
  for (const note of open) {
    void api.stopWatching(note.id).catch(() => undefined);
  }
}

export async function createNote() {
  try {
    const folder = get(view) === "notes" ? get(activeFolder) : null;
    const note = await api.createNote(folder);
    await openNote(note.id);
    await refreshAll();
    return note;
  } catch (error) {
    toast(errorMessage(error), "error");
    return null;
  }
}

export async function removeNoteFromUi(id: number) {
  await closeTab(id);
  await refreshAll();
}

/** Drops several notes at once: their tabs close together, then one refresh. */
export async function removeNotesFromUi(ids: number[]) {
  if (ids.length === 0) return;
  const gone = new Set(ids);
  const remaining = get(tabs).filter((note) => !gone.has(note.id));
  tabs.set(remaining);
  const current = get(activeTab);
  if (current !== null && gone.has(current)) {
    const next = remaining[remaining.length - 1] ?? null;
    activeTab.set(next ? next.id : null);
    updateWindowTitle(next);
  }
  saveSession();
  for (const id of gone) {
    void api.stopWatching(id).catch(() => undefined);
  }
  await refreshAll();
}

export async function loadSettings() {
  try {
    settings.set(await api.getSettings());
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

export async function updateSetting(key: string, value: string) {
  try {
    await api.setSetting(key, value);
    settings.update((current) => ({ ...current, [key]: value }));
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

export function setting(key: string, fallback = ""): string {
  return get(settings)[key] ?? fallback;
}

/** Flattens the folder tree for selects and pickers. */
export function flattenFolders(nodes: FolderNode[], depth = 0): (FolderNode & { depth: number })[] {
  return nodes.flatMap((node) => [
    { ...node, depth },
    ...flattenFolders(node.children, depth + 1),
  ]);
}

export function findFolder(nodes: FolderNode[], id: number | null): FolderNode | null {
  if (id === null) return null;
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findFolder(node.children, id);
    if (found) return found;
  }
  return null;
}
