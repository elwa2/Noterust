/** Editing helpers for a primary caret plus extra Ctrl+Click carets. */

export interface MultiCursorResult {
  text: string;
  primary: number;
  extras: number[];
}

export function normalizeCursors(cursors: number[], length: number): number[] {
  const max = Math.max(0, length);
  return [...new Set(cursors.map((value) => Math.min(Math.max(Math.trunc(value), 0), max)))].sort(
    (a, b) => a - b,
  );
}

interface CaretPositions {
  all: number[];
  primaryIndex: number;
}

function caretPositions(primary: number, extras: number[], length: number): CaretPositions {
  const max = Math.max(0, length);
  const safePrimary = Math.min(Math.max(Math.trunc(primary), 0), max);
  const all = normalizeCursors([safePrimary, ...extras], length);
  const primaryIndex = all.indexOf(safePrimary);
  return { all, primaryIndex };
}

function splitResult(all: number[], primaryIndex: number, next: number[]): MultiCursorResult {
  return {
    primary: next[primaryIndex] ?? 0,
    extras: next.filter((_, index) => index !== primaryIndex),
    text: "",
  };
}

export function multiInsert(
  text: string,
  primary: number,
  extras: number[],
  insert: string,
): MultiCursorResult {
  const { all, primaryIndex } = caretPositions(primary, extras, text.length);
  if (all.length === 0) return { text, primary: 0, extras: [] };
  if (insert === "") {
    const result = splitResult(all, primaryIndex, all);
    result.text = text;
    return result;
  }
  let output = "";
  let last = 0;
  const next: number[] = [];
  all.forEach((position, index) => {
    output += text.slice(last, position) + insert;
    last = position;
    next.push(position + (index + 1) * insert.length);
  });
  output += text.slice(last);
  const result = splitResult(all, primaryIndex, next);
  result.text = output;
  return result;
}

export function multiDelete(
  text: string,
  primary: number,
  extras: number[],
  direction: "backward" | "forward",
): MultiCursorResult {
  const { all, primaryIndex } = caretPositions(primary, extras, text.length);
  if (all.length === 0) return { text, primary: 0, extras: [] };
  const ranges: [number, number][] = [];
  for (const position of all) {
    if (direction === "backward") {
      if (position > 0) ranges.push([position - 1, position]);
    } else if (position < text.length) {
      ranges.push([position, position + 1]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const previous = merged[merged.length - 1];
    if (previous && range[0] <= previous[1]) {
      previous[1] = Math.max(previous[1], range[1]);
    } else {
      merged.push([range[0], range[1]]);
    }
  }
  let output = "";
  let last = 0;
  for (const [start, end] of merged) {
    output += text.slice(last, start);
    last = end;
  }
  output += text.slice(last);
  const removedBefore = (position: number): number => {
    let removed = 0;
    for (const [start, end] of merged) {
      if (start >= position) break;
      const clippedEnd = Math.min(end, position);
      if (clippedEnd > start) removed += clippedEnd - start;
    }
    return removed;
  };
  const next = all.map((position) => position - removedBefore(position));
  const result = splitResult(all, primaryIndex, next);
  result.text = output;
  return result;
}
