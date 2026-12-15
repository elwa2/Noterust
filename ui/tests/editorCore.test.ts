import test from "node:test";
import assert from "node:assert/strict";
import { TextHistory } from "../src/lib/editorHistory.ts";
import { lineDirection, textLineDirections } from "../src/lib/editorText.ts";

function typeText(
  history: TextHistory,
  start: string,
  typed: string,
  startAt: number,
  stepMs = 50,
): { text: string; time: number } {
  let text = start;
  let time = startAt;
  for (const char of typed) {
    time += stepMs;
    text += char;
    history.record(text, true, time);
  }
  return { text, time };
}

test("undo removes one word at a time and redo restores it", () => {
  const history = new TextHistory("");
  const first = typeText(history, "", "5435", 0);
  const second = typeText(history, first.text, "\n435435", first.time);
  assert.equal(history.undo(second.text), "5435\n");
  assert.equal(history.undo("5435\n"), "");
  assert.equal(history.redo(""), "5435\n");
  assert.equal(history.redo("5435\n"), "5435\n435435");
});

test("a pause starts a new undo step", () => {
  const history = new TextHistory("");
  const first = typeText(history, "", "abc", 0);
  const second = typeText(history, first.text, "d", first.time);
  history.record("abcde", true, 5000);
  assert.equal(history.undo("abcde"), "abcd");
  assert.equal(history.undo("abcd"), "");
  assert.equal(history.undo(""), undefined);
});

test("paste and formatting are one step each", () => {
  const history = new TextHistory("hello");
  history.record("hello world", false, 10);
  history.record("hello world!", false, 20);
  assert.equal(history.undo("hello world!"), "hello world");
  assert.equal(history.undo("hello world"), "hello");
});

test("deleting starts its own step after typing", () => {
  const history = new TextHistory("");
  const typed = typeText(history, "", "word", 0);
  history.record("wor", true, typed.time + 20);
  assert.equal(history.undo("wor"), "word");
  assert.equal(history.undo("word"), "");
});

test("history keeps at most 200 steps", () => {
  const history = new TextHistory("", { limit: 200, pauseMs: 1 });
  let current = "";
  for (let index = 1; index <= 205; index += 1) {
    const next = `${current}x`;
    history.record(next, true, index * 1000);
    current = next;
  }
  let undone = current;
  let count = 0;
  while (true) {
    const previous = history.undo(undone);
    if (previous === undefined) break;
    undone = previous;
    count += 1;
  }
  assert.equal(count, 200);
  assert.equal(undone, "xxxxx");
});

test("mixed Arabic and English lines detect their own direction", () => {
  assert.equal(lineDirection("مرحبا بالعالم"), "rtl");
  assert.equal(lineDirection("Hello world"), "ltr");
  assert.equal(lineDirection("12345!?"), "neutral");
  assert.deepEqual(textLineDirections("مرحبا\nHello\n2026"), ["rtl", "ltr", "neutral"]);
});
