/* Undo / redo history for the note editor.
   Kept free of DOM access so the same logic is used by the raw editor and the
   preview, and can be tested directly. Typing is grouped by word and pause;
   paste, formatting and deletion start their own steps. */

export type EditKind = "insert" | "delete" | "other";

/** Describes a one-character insertion or deletion between two snapshots. */
export function singleCharEdit(
  before: string,
  after: string,
): { kind: EditKind; char: string } | null {
  if (after.length === before.length + 1) {
    let index = 0;
    while (index < before.length && before[index] === after[index]) index += 1;
    if (before.slice(index) === after.slice(index + 1)) {
      return { kind: "insert", char: after[index] };
    }
  } else if (before.length === after.length + 1) {
    let index = 0;
    while (index < after.length && after[index] === before[index]) index += 1;
    if (after.slice(index) === before.slice(index + 1)) {
      return { kind: "delete", char: before[index] };
    }
  }
  return null;
}

export interface HistoryOptions {
  limit?: number;
  pauseMs?: number;
}

/** Snapshot history with word-level typing grouping. */
export class TextHistory {
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private mark: string;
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
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  reset(text: string): void {
    this.undoStack = [];
    this.redoStack = [];
    this.mark = text;
    this.lastEditAt = -Infinity;
    this.lastEditKind = "other";
  }

  private pushUndo(snapshot: string): void {
    if (this.undoStack[this.undoStack.length - 1] === snapshot) return;
    this.undoStack.push(snapshot);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
  }

  /** Records a change from the previous mark to `current`. */
  record(current: string, typing: boolean, now = Date.now()): void {
    if (current === this.mark) return;
    const change = singleCharEdit(this.mark, current);
    const kind = change?.kind ?? "other";
    const continuing =
      typing &&
      now - this.lastEditAt < this.pauseMs &&
      this.undoStack.length > 0 &&
      change !== null &&
      kind === this.lastEditKind;
    // The first non-space character after a space or line break starts a new
    // word, so one Ctrl+Z removes one word instead of the whole note.
    const newWord =
      kind === "insert" &&
      change !== null &&
      !/[\s\u00a0]/.test(change.char) &&
      /[\s\u00a0]$/.test(this.mark);
    if (!continuing || newWord) this.pushUndo(this.mark);
    this.mark = current;
    this.lastEditAt = now;
    this.lastEditKind = kind;
    this.redoStack = [];
  }

  /** Records one explicit undo step that returns to `before`. */
  recordStep(before: string, after: string): void {
    if (before === after) return;
    this.pushUndo(before);
    this.mark = after;
    this.lastEditAt = Date.now();
    this.lastEditKind = "other";
    this.redoStack = [];
  }

  /** Returns the previous text, or undefined when there is nothing to undo. */
  undo(current: string): string | undefined {
    const previous = this.undoStack.pop();
    if (previous === undefined) return undefined;
    this.redoStack.push(current);
    this.mark = previous;
    this.lastEditAt = -Infinity;
    this.lastEditKind = "other";
    return previous;
  }

  /** Returns the next text, or undefined when there is nothing to redo. */
  redo(current: string): string | undefined {
    const next = this.redoStack.pop();
    if (next === undefined) return undefined;
    this.pushUndo(current);
    this.mark = next;
    this.lastEditAt = -Infinity;
    this.lastEditKind = "other";
    return next;
  }
}
