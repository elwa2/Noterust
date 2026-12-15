/* Small text helpers for the editor that are pure functions and can be
   tested without a browser. */

const RTL_RE = /[\u0591-\u07ff\ufb1d-\ufdff\ufe70-\ufefc]/;
const LTR_RE = /[A-Za-z\u00c0-\u024f\u1e00-\u1eff]/;

export type LineDirection = "rtl" | "ltr" | "neutral";

/** Direction of one paragraph, from its first strong character. Numbers and
    punctuation are neutral, so a line of digits keeps the base direction. */
export function lineDirection(line: string): LineDirection {
  for (const char of line) {
    if (RTL_RE.test(char)) return "rtl";
    if (LTR_RE.test(char)) return "ltr";
  }
  return "neutral";
}

/** First strong characters of every line, used by tests and preview helpers. */
export function textLineDirections(text: string): LineDirection[] {
  return text.split(/\r?\n/).map(lineDirection);
}
