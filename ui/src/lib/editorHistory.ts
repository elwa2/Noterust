/* Undo / redo history for the note editor.
   Kept free of DOM access so the same logic is used by the raw editor and the
   preview, and can be tested directly. Typing is grouped by word and pause;
   paste, formatting and deletion start their own steps.

   Steps are stored as small text patches instead of whole copies of the note.
   A large note used to keep up to 200 full copies in memory, which slowed the
   editor down; now each step holds only the characters that changed. */

export type EditKind = "insert" | "delete" | "other";

/** Describes a one-character insertion or deletion between two snapshots. */
export function singleCharEdit(
  before: string,
  after: string,
): { kind: EditKind; char: string } | null {
  if (after.length === before.length + 1) {
    // Fast path for typing at the end, the most common edit in a long note.
    if (after.startsWith(before)) {
      return { kind: "insert", char: after[before.length] };
    }
    let index = 0;
    while (index < before.length && before[index] === after[index]) index += 1;
    if (before.slice(index) === after.slice(index + 1)) {
      return { kind: "insert", char: after[index] };
    }
  } else if (before.length === after.length + 1) {
    // Fast path for backspace at the end.
    if (before.startsWith(after)) {
      return { kind: "delete", char: before[after.length] };
    }
    let index = 0;
    while (index < after.length && after[index] === before[index]) index += 1;
    if (after.slice(index) === before.slice(index + 1)) {
      return { kind: "delete", char: before[index] };
    }
  }
  return null;
}

/** How to turn one version of the text into the next one:
    `next = before.slice(0, start) + inserted + before.slice(start + removed.length)`. */
interface Patch {
  start: number;
  removed: string;
  inserted: string;
}

function makePatch(before: string, after: string): Patch {
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before.charCodeAt(start) === after.charCodeAt(start)) {
    start += 1;
  }
  let tail = 0;
  const maxTail = shortest - start;
  while (
    tail < maxTail &&
    before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)
  ) {
    tail += 1;
  }
  return {
    start,
    removed: before.slice(start, before.length - tail),
    inserted: after.slice(start, after.length - tail),
  };
}

function applyPatch(text: string, patch: Patch): string {
  return (
    text.slice(0, patch.start) +
    patch.inserted +
    text.slice(patch.start + patch.removed.length)
  );
}

function revertPatch(text: string, patch: Patch): string {
  return (
    text.slice(0, patch.start) +
    patch.removed +
    text.slice(patch.start + patch.inserted.length)
  );
}

export interface HistoryOptions {
  limit?: number;
  pauseMs?: number;
}

/** Snapshot history with word-level typing grouping. */
export class TextHistory {
  private undoStack: Patch[] = [];
  private redoStack: Patch[] = [];
  private mark: string;
  /** Text before the typing step that is still being grouped, or null. */
  private groupBase: string | null = null;
  private lastEditAt = -Infinity;
  private lastEditKind: EditKind = "other";
  private readonly limit: number;
  private readonly pauseMs: number;

  constructor(initial = "", options: HistoryOptions = {}) {
    this.mark = initial;
    this.limit = options.limit ?? 200;
    this.pauseMs = options.pauseMs ?? 900;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0 || this.groupBase !== null;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  reset(text: string): void {
    this.undoStack = [];
    this.redoStack = [];
    this.groupBase = null;
    this.mark = text;
    this.lastEditAt = -Infinity;
    this.lastEditKind = "other";
  }

  private pushUndo(patch: Patch): void {
    if (patch.removed === "" && patch.inserted === "") return;
    this.undoStack.push(patch);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
  }

  /** Commits the typing step being grouped as one patch from its start text
      to the current text. Called before a new step or an undo/redo. */
  private finalizeGroup(): void {
    if (this.groupBase === null) return;
    const base = this.groupBase;
    this.groupBase = null;
    this.pushUndo(makePatch(base, this.mark));
  }

  /** Records a change from the previous mark to `current`. */
  record(current: string, typing: boolean, now = Date.now()): void {
    if (current === this.mark) return;
    const change = singleCharEdit(this.mark, current);
    const kind = change?.kind ?? "other";
    const continuing =
      typing &&
      now - this.lastEditAt < this.pauseMs &&
      this.canUndo &&
      change !== null &&
      kind === this.lastEditKind;
    // The first non-space character after a space or line break starts a new
    // word, so one Ctrl+Z removes one word instead of the whole note.
    const newWord =
      kind === "insert" &&
      change !== null &&
      !/[\s\u00a0]/.test(change.char) &&
      /[\s\u00a0]$/.test(this.mark);
    if (!continuing || newWord) {
      this.finalizeGroup();
      this.groupBase = this.mark;
    }
    this.mark = current;
    this.lastEditAt = now;
    this.lastEditKind = kind;
    this.redoStack = [];
  }

  /** Records one explicit undo step that returns to `before`. */
  recordStep(before: string, after: string): void {
    if (before === after) return;
    this.finalizeGroup();
    this.pushUndo(makePatch(before, after));
    this.mark = after;
    this.lastEditAt = Date.now();
    this.lastEditKind = "other";
    this.redoStack = [];
  }

  /** Returns the previous text, or undefined when there is nothing to undo. */
  undo(current: string): string | undefined {
    this.finalizeGroup();
    const patch = this.undoStack.pop();
    if (patch === undefined) return undefined;
    const previous = revertPatch(current, patch);
    this.redoStack.push(patch);
    this.mark = previous;
    this.lastEditAt = -Infinity;
    this.lastEditKind = "other";
    return previous;
  }

  /** Returns the next text, or undefined when there is nothing to redo. */
  redo(current: string): string | undefined {
    const patch = this.redoStack.pop();
    if (patch === undefined) return undefined;
    const next = applyPatch(current, patch);
    this.pushUndo(patch);
    this.mark = next;
    this.lastEditAt = -Infinity;
    this.lastEditKind = "other";
    return next;
  }
}
