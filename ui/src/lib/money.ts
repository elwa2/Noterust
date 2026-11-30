/**
 * Cash counting helpers.
 *
 * The counter works with Egyptian banknotes only (no coins): the change that
 * cannot be paid in notes is written in the "مبلغ فكة" field and added to the
 * total as it is. Every number is rendered with Latin digits.
 */

import { evaluate } from "./calc";
import { formatDecimal, formatInteger, parseAmount, toLatinDigits } from "./format";

/** فئات الأوراق بالجنيه المصري (بدون فئة 1 — الفكة بتتكتب في «مبلغ فكة»). */
export const NOTE_VALS = [200, 100, 50, 20, 10, 5];

/** عدد الورق في الباكو الواحد. */
export const NOTES_PER_PACK = 100;

/** عدد الباكوهات في الربطة الواحدة. */
export const PACKS_PER_BUNDLE = 5;

/** عدد الورق في الربطة الواحدة (5 باكوهات × 100 ورقة). */
export const NOTES_PER_BUNDLE = NOTES_PER_PACK * PACKS_PER_BUNDLE;

/** قيمة الرباط: الفئة × عدد الروابط × 100 × 5. */
export function bundleTotal(value: number, bundles: number): number {
  return value * bundles * NOTES_PER_PACK * PACKS_PER_BUNDLE;
}

/** قيمة الباكوهات: الفئة × عدد الباكوهات × 100. */
export function packTotal(value: number, packs: number): number {
  return value * packs * NOTES_PER_PACK;
}

/** قيمة الأوراق المفردة: الفئة × عدد الأوراق. */
export function notesTotal(value: number, notes: number): number {
  return value * notes;
}

export interface NoteRow {
  value: number;
  count: number;
  subtotal: number;
}

export interface BreakdownPlan {
  key: "least" | "big" | "small" | "varied";
  label: string;
  hint: string;
  rows: NoteRow[];
  /** Total number of notes used. */
  count: number;
  /** Value covered by the notes. */
  total: number;
  /** The part of the amount that cannot be paid in notes. */
  left: number;
}

/** `1545` → `1,545.00` — always two decimals, in the numerals from settings. */
export function formatMoney(value: number): string {
  return formatDecimal(value, 2);
}

/** `1500` → `1,500` */
export function formatCount(value: number): string {
  return formatInteger(value);
}

/** Characters that make a cell a formula instead of a plain number. */
const OPERATORS = /[+\-*/×÷()]/;

/** True when the typed cell is a formula such as `49.5*2`. */
export function isExpression(input: string | null): boolean {
  return input != null && OPERATORS.test(toLatinDigits(input));
}

/** A typed cell: a plain amount, or a formula worked out on the spot. */
function parseCell(input: string | null): number | null {
  if (!isExpression(input)) return parseAmount(input);
  const value = evaluate(input ?? "");
  return value === null || !Number.isFinite(value) ? null : value;
}

/** `49.5*2` → `99` — the formula written as its result, ready to read back. */
export function settleExpression(input: string | null): string | null {
  if (!isExpression(input)) return null;
  const value = parseCell(input);
  if (value === null) return null;
  return String(Math.round(value * 1e6) / 1e6);
}

/** A typed note count: a whole, non-negative number (Arabic digits allowed). */
export function parseCount(input: string | null): number {
  const value = parseCell(input);
  if (value === null || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

/** A typed amount: never negative (Arabic digits and separators allowed). */
export function parseMoney(input: string | null): number {
  const value = parseCell(input);
  if (value === null || !Number.isFinite(value)) return 0;
  return Math.max(0, value);
}

/** Largest note first, as many as fit — the classic breakdown. */
function greedyDown(amount: number, values: number[]): Map<number, number> {
  const counts = new Map<number, number>();
  let rest = amount;
  for (const value of values) {
    const count = Math.floor(rest / value);
    if (count <= 0) continue;
    counts.set(value, count);
    rest -= count * value;
  }
  return counts;
}

/**
 * Fewest notes that cover `amount`: exact search for normal amounts, and the
 * greedy result for very large ones (where the search table would be wasteful).
 */
function fewestNotes(amount: number, values: number[]): Map<number, number> {
  if (values.length === 0) return new Map();
  if (amount > 100_000) return greedyDown(amount, values);
  const best = new Array<number>(amount + 1).fill(Infinity);
  const pick = new Array<number>(amount + 1).fill(0);
  best[0] = 0;
  for (let total = 1; total <= amount; total++) {
    for (const value of values) {
      if (value > total) continue;
      const previous = best[total - value];
      if (previous === Infinity || previous + 1 >= best[total]) continue;
      best[total] = previous + 1;
      pick[total] = value;
    }
  }
  let reach = amount;
  while (reach > 0 && best[reach] === Infinity) reach--;
  const counts = new Map<number, number>();
  for (let total = reach; total > 0; ) {
    const value = pick[total];
    counts.set(value, (counts.get(value) ?? 0) + 1);
    total -= value;
  }
  return counts;
}

/** One note of every denomination that still leaves room, then the rest greedily. */
function variedNotes(amount: number, values: number[]): Map<number, number> {
  const smallest = values[values.length - 1];
  const counts = new Map<number, number>();
  let rest = amount;
  for (const value of values) {
    if (value === smallest) continue;
    if (rest - value < smallest) continue;
    counts.set(value, 1);
    rest -= value;
  }
  for (const [value, count] of fewestNotes(rest, values)) {
    counts.set(value, (counts.get(value) ?? 0) + count);
  }
  return counts;
}

function toPlan(
  key: BreakdownPlan["key"],
  label: string,
  hint: string,
  amount: number,
  counts: Map<number, number>,
): BreakdownPlan {
  const rows: NoteRow[] = [...counts.entries()]
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[0] - a[0])
    .map(([value, count]) => ({ value, count, subtotal: value * count }));
  const total = rows.reduce((sum, row) => sum + row.subtotal, 0);
  const count = rows.reduce((sum, row) => sum + row.count, 0);
  const left = Math.round((amount - total) * 100) / 100;
  return { key, label, hint, rows, count, total, left };
}

/**
 * Several different ways to break `amount` into banknotes using only the
 * denominations the user actually has. Duplicate plans are dropped, so the
 * result always holds the genuinely distinct options.
 */
export function breakdownPlans(amount: number, allowed: number[] = NOTE_VALS): BreakdownPlan[] {
  const values = NOTE_VALS.filter((value) => allowed.includes(value));
  const whole = Math.floor(amount + 1e-9);
  if (whole <= 0 || values.length === 0) return [];
  const candidates: BreakdownPlan[] = [
    toPlan("least", "أقل عدد أوراق", "أقل ورق ممكن — أسهل في الحمل والعد", amount, fewestNotes(whole, values)),
    toPlan("big", "أوراق كبيرة أولًا", "يبدأ بأكبر فئة متاحة وينزل للصغيرة", amount, greedyDown(whole, values)),
    toPlan(
      "small",
      "فكة صغيرة أولًا",
      "يبدأ بأصغر فئة متاحة — مناسب للفكة",
      amount,
      greedyDown(whole, [...values].sort((a, b) => a - b)),
    ),
    toPlan("varied", "فئات متنوعة", "يحاول يستخدم أكبر عدد من الفئات المختلفة", amount, variedNotes(whole, values)),
  ];
  const leastCount = candidates[0].count;
  const seen = new Set<string>();
  return candidates.filter((plan) => {
    if (plan.rows.length === 0) return false;
    // «فكة صغيرة» becomes absurd on big amounts (thousands of 5s) — drop it then.
    if (plan.key === "small" && plan.count > Math.max(20, leastCount * 12)) return false;
    const signature = plan.rows.map((row) => `${row.value}x${row.count}`).join("|");
    if (seen.has(signature)) return false;
    seen.add(signature);
    return true;
  });
}
