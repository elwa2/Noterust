/* Crash-safe drafts kept in localStorage while a note has unsaved edits.
   Only unlocked notes use drafts, so protected text is never written in clear
   into browser storage. */

export interface EditorDraft {
  noteId: number;
  text: string;
  savedAt: number;
}

const PREFIX = "noterust.draft.";

function keyFor(noteId: number): string {
  return `${PREFIX}${noteId}`;
}

export function saveDraft(noteId: number, text: string, now = Date.now()): void {
  try {
    const draft: EditorDraft = { noteId, text, savedAt: now };
    localStorage.setItem(keyFor(noteId), JSON.stringify(draft));
  } catch {
    /* storage is optional or full */
  }
}

export function loadDraft(noteId: number): EditorDraft | null {
  try {
    const raw = localStorage.getItem(keyFor(noteId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<EditorDraft>;
    if (
      parsed.noteId === noteId &&
      typeof parsed.text === "string" &&
      typeof parsed.savedAt === "number"
    ) {
      return { noteId, text: parsed.text, savedAt: parsed.savedAt };
    }
  } catch {
    /* corrupt draft: ignore it */
  }
  return null;
}

export function clearDraft(noteId: number): void {
  try {
    localStorage.removeItem(keyFor(noteId));
  } catch {
    /* storage is optional */
  }
}
