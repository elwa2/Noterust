import test from "node:test";
import assert from "node:assert/strict";
import { multiDelete, multiInsert, normalizeCursors } from "../src/lib/multiCursor.ts";

test("normalizeCursors sorts, clamps and removes duplicates", () => {
  assert.deepEqual(normalizeCursors([5, -2, 5, 99, 1], 10), [0, 1, 5, 10]);
});

test("multiInsert types at every caret and moves all carets", () => {
  const result = multiInsert("abcdef", 2, [4], "X");
  assert.equal(result.text, "abXcdXef");
  assert.equal(result.primary, 3);
  assert.deepEqual(result.extras, [6]);
});

test("multiInsert works with wrapped selection and primary in the middle", () => {
  const result = multiInsert("one two three", 0, [8], "!");
  assert.equal(result.text, "!one two !three");
  assert.equal(result.primary, 1);
  assert.deepEqual(result.extras, [10]);
});

test("multiDelete backspace deletes once at each caret", () => {
  const result = multiDelete("abcdef", 1, [4], "backward");
  assert.equal(result.text, "bcef");
  assert.equal(result.primary, 0);
  assert.deepEqual(result.extras, [2]);
});

test("multiDelete forward removes following characters", () => {
  const result = multiDelete("abcd", 0, [2], "forward");
  assert.equal(result.text, "bd");
  assert.equal(result.primary, 0);
  assert.deepEqual(result.extras, [1]);
});

test("adjacent carets collapse safely without overlapping deletions", () => {
  const result = multiDelete("abc", 1, [2], "backward");
  assert.equal(result.text, "c");
  assert.equal(result.primary, 0);
  assert.deepEqual(result.extras, [0]);
});

test("newlines can be inserted at all carets", () => {
  const result = multiInsert("ab", 1, [1], "\n");
  assert.equal(result.text, "a\nb");
  assert.equal(result.primary, 2);
  assert.deepEqual(result.extras, []);
});
