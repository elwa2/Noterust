/* Arabic-friendly formatting helpers: Arabic month names everywhere, and the
   digits the user picked in settings — Latin by default, `٠١٢٣` on request. */

export type DigitStyle = "latin" | "arabic";

/** Storage key for the chosen numerals. */
const DIGITS_KEY = "noterust.digits";

/** Latin digits unless settings say otherwise. */
let digitStyle: DigitStyle = "latin";

try {
  if (localStorage.getItem(DIGITS_KEY) === "arabic") digitStyle = "arabic";
} catch {
  /* storage blocked: keep Latin digits */
}

export function getDigitStyle(): DigitStyle {
  return digitStyle;
}

/** Picks the numerals every formatter uses; the window is reloaded afterwards. */
export function setDigitStyle(style: DigitStyle) {
  const next: DigitStyle = style === "arabic" ? "arabic" : "latin";
  if (next === digitStyle) return;
  digitStyle = next;
  try {
    localStorage.setItem(DIGITS_KEY, next);
  } catch {
    /* keep it for this run */
  }
}

/** `ar-EG` keeps the Arabic month names; `-u-nu-latn` swaps in Latin digits. */
function numerals(): string {
  return digitStyle === "arabic" ? "ar-EG" : "ar-EG-u-nu-latn";
}

const numberFormats = new Map<string, Intl.NumberFormat>();

/** A number in the chosen numerals; `options` are the usual `Intl` ones. */
export function formatNumber(value: number, options: Intl.NumberFormatOptions = {}): string {
  const key = `${numerals()}|${JSON.stringify(options)}`;
  let formatter = numberFormats.get(key);
  if (!formatter) {
    try {
      formatter = new Intl.NumberFormat(numerals(), options);
    } catch {
      // An unusable option (a broken currency code, say) must never throw here:
      // this runs while the UI draws, and a throw would freeze the screen.
      formatter = new Intl.NumberFormat("en-US");
    }
    numberFormats.set(key, formatter);
  }
  return formatter.format(value);
}

/** ISO-4217 code, falling back to `EGP` when settings hold something else. */
export function currencyCode(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z]{3}$/.test(text) ? text.toUpperCase() : "EGP";
}

/** `1545.5` → `1,545.50` — fixed decimals in the chosen numerals. */
export function formatDecimal(value: number, digits = 2): string {
  return formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** `1500` → `1,500` — a grouped integer in the chosen numerals. */
export function formatInteger(value: number): string {
  return formatNumber(value, { maximumFractionDigits: 0 });
}

const dateFormats = new Map<string, Intl.DateTimeFormat>();

function dateFormat(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${numerals()}|${JSON.stringify(options)}`;
  let formatter = dateFormats.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(numerals(), options);
    dateFormats.set(key, formatter);
  }
  return formatter;
}

/** `٢٣ نوفمبر ٢٠٢٦ في ٢:١١` — Date and time in Arabic, digits as chosen. */
export function arabicDateTime(millis: number): string {
  if (!millis) return "";
  const date = new Date(millis);
  const time = dateFormat({ hour: "2-digit", minute: "2-digit", hour12: false })
    .format(date)
    .replace(/\s/g, " ");
  return `${dateFormat({ day: "numeric", month: "long", year: "numeric" }).format(date)} في ${time}`;
}

/** `نوفمبر ٢٠٢٦` — the month header of the finance view. */
export function monthYear(millis: number): string {
  return dateFormat({ month: "long", year: "numeric" }).format(millis);
}

export function shortDay(millis: number): string {
  if (!millis) return "";
  const date = new Date(millis);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return dateFormat({ hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
  return dateFormat({ day: "numeric", month: "short" }).format(date);
}

/** Bucket label used by the note list grouping. */
export function dateGroup(millis: number): string {
  const date = new Date(millis);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  if (millis >= startOfToday) return "اليوم";
  if (millis >= startOfYesterday) return "أمس";
  if (millis >= startOfToday - 7 * 86_400_000) return "آخر ٧ أيام";
  return "أقدم";
}

/** Digits in the style picked in settings: `١٢٣` in Arabic, `123` by default. */
export function displayDigits(value: string | number): string {
  const text = String(value);
  return digitStyle === "arabic"
    ? text.replace(/[0-9]/g, (digit) => "٠١٢٣٤٥٦٧٨٩"[Number(digit)])
    : text.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660));
}

/** `500.00 ج.م.` from 50000 piastres. */
export function money(amountMinor: number, currency = "EGP"): string {
  return formatNumber(amountMinor / 100, {
    style: "currency",
    currency: currencyCode(currency),
    maximumFractionDigits: 2,
  });
}

/** Plain amount without the currency symbol. */
export function amount(amountMinor: number): string {
  return formatNumber(amountMinor / 100, { maximumFractionDigits: 2 });
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${displayDigits(bytes)} بايت`;
  if (bytes < 1024 * 1024) return `${displayDigits((bytes / 1024).toFixed(1))} ك.ب`;
  return `${displayDigits((bytes / 1024 / 1024).toFixed(1))} م.ب`;
}

/** `yyyy-mm-dd` for `<input type="date">`. */
export function toInputDate(millis: number | null): string {
  if (!millis) return "";
  const date = new Date(millis);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Parses a `<input type="date">` value into local midnight millis. */
export function fromInputDate(value: string): number | null {
  if (!value) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day, 12, 0, 0).getTime();
}

export function todayStamp(): string {
  return arabicDateTime(Date.now());
}

/** `١٬٢٥٠` / `1,250` — grouped integer in the chosen numerals. */
export function fmtInt(value: number): string {
  return formatInteger(value);
}

/** `اليوم` / `أمس` / weekday within a week / short date. */
export function relativeDay(millis: number): string {
  if (!millis) return "";
  const date = new Date(millis);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diff = Math.round((target - startOfToday) / 86_400_000);
  if (diff === 0) return "اليوم";
  if (diff === -1) return "أمس";
  if (diff === 1) return "غدًا";
  if (diff > 1 && diff < 7) return dateFormat({ weekday: "long" }).format(date);
  if (diff < -1 && diff > -7) return dateFormat({ weekday: "long" }).format(date);
  return dateFormat({ day: "numeric", month: "short" }).format(date);
}

/** Compact timestamp for list rows: time today, «أمس», weekday, then date. */
export function listTime(millis: number): string {
  if (!millis) return "";
  const date = new Date(millis);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return dateFormat({ hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
  return relativeDay(millis);
}

export interface PluralForms {
  zero: string;
  one: string;
  two: string;
  few: string;
  many: string;
  other: string;
}

const pluralRules = new Intl.PluralRules("ar");

/** Arabic plural agreement: `plural(3, NOUNS.note) → «٣ ملاحظات»`. */
export function plural(
  count: number,
  forms: PluralForms,
  format: (value: number) => string = fmtInt,
): string {
  const category = pluralRules.select(count);
  const template = forms[category as keyof PluralForms] ?? forms.other;
  return template.replace("{n}", format(count));
}

export const NOUNS = {
  note: {
    zero: "لا توجد ملاحظات",
    one: "ملاحظة واحدة",
    two: "ملاحظتان",
    few: "{n} ملاحظات",
    many: "{n} ملاحظة",
    other: "{n} ملاحظة",
  },
  task: {
    zero: "لا توجد مهام",
    one: "مهمة واحدة",
    two: "مهمتان",
    few: "{n} مهام",
    many: "{n} مهمة",
    other: "{n} مهمة",
  },
  entry: {
    zero: "لا توجد معاملات",
    one: "معاملة واحدة",
    two: "معاملتان",
    few: "{n} معاملات",
    many: "{n} معاملة",
    other: "{n} معاملة",
  },
  snippet: {
    zero: "لا يوجد محفوظ",
    one: "عنصر واحد",
    two: "عنصران",
    few: "{n} عناصر",
    many: "{n} عنصراً",
    other: "{n} عنصر",
  },
  day: {
    zero: "{n} يوم",
    one: "يوم واحد",
    two: "يومان",
    few: "{n} أيام",
    many: "{n} يومًا",
    other: "{n} يوم",
  },
  file: {
    zero: "لا ملفات",
    one: "ملف واحد",
    two: "ملفان",
    few: "{n} ملفات",
    many: "{n} ملفًا",
    other: "{n} ملف",
  },
};

/** Currencies offered in settings and the finance view. */
export const CURRENCIES: { code: string; symbol: string; name: string }[] = [
  { code: "EGP", symbol: "ج.م", name: "جنيه مصري" },
  { code: "SAR", symbol: "ر.س", name: "ريال سعودي" },
  { code: "AED", symbol: "د.إ", name: "درهم إماراتي" },
  { code: "KWD", symbol: "د.ك", name: "دينار كويتي" },
  { code: "QAR", symbol: "ر.ق", name: "ريال قطري" },
  { code: "BHD", symbol: "د.ب", name: "دينار بحريني" },
  { code: "OMR", symbol: "ر.ع", name: "ريال عماني" },
  { code: "JOD", symbol: "د.أ", name: "دينار أردني" },
  { code: "MAD", symbol: "د.م", name: "درهم مغربي" },
  { code: "USD", symbol: "$", name: "دولار أمريكي" },
  { code: "EUR", symbol: "€", name: "يورو" },
  { code: "GBP", symbol: "£", name: "جنيه إسترليني" },
];

/** Converts Arabic-Indic and Persian digits to ASCII. */
export function toLatinDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

export interface GroupedInput {
  text: string;
  caret: number;
}

/**
 * Adds the thousands comma to a number being typed — `20000` → `20,000` — and
 * says where the caret belongs afterwards. Returns null for anything that is
 * not a plain Latin-digit number (a formula, or Arabic-Indic digits), so those
 * keep the text the user wrote.
 */
export function groupTyped(raw: string, caret: number): GroupedInput | null {
  if (/[+\-*/×÷()]/.test(raw)) return null;
  const text = raw
    .replace(/[\s\u00a0\u200e\u200f\u061c]/g, "")
    // A comma is always the grouping this function adds, never a decimal point:
    // removing a digit from «20,000» must stay two thousand, not twenty.
    .replace(/,/g, "");
  const match = /^(-?)(\d+)(?:[.٫](\d*))?$/.exec(text);
  if (!match) return null;
  const digitsBefore = (raw.slice(0, caret).match(/\d/g) ?? []).length;
  const whole = match[2].replace(/^0+(?=\d)/, "");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const next = `${match[1]}${grouped}${match[3] === undefined ? "" : `.${match[3]}`}`;
  let position = 0;
  for (let seen = 0; digitsBefore > 0 && position < next.length; position += 1) {
    if (next[position] >= "0" && next[position] <= "9") {
      seen += 1;
      if (seen === digitsBefore) {
        position += 1;
        break;
      }
    }
  }
  return { text: next, caret: Math.min(position, next.length) };
}

/** `<input use:thousands>` — groups the number with commas while it is typed. */
export function thousands(node: HTMLInputElement) {
  let handled = "";
  const onInput = () => {
    if (node.value === handled) return;
    const grouped = groupTyped(node.value, node.selectionStart ?? node.value.length);
    if (!grouped || grouped.text === node.value) {
      handled = node.value;
      return;
    }
    handled = grouped.text;
    node.value = grouped.text;
    node.setSelectionRange(grouped.caret, grouped.caret);
    // Let `bind:value` see the rewritten text.
    node.dispatchEvent(new Event("input", { bubbles: true }));
  };
  node.addEventListener("input", onInput);
  return {
    destroy() {
      node.removeEventListener("input", onInput);
    },
  };
}

/**
 * Parses a typed amount: accepts Arabic digits, `٫` decimal and `٬` grouping,
 * comma/dot separators and stray spaces. Returns a plain number or null.
 */
export function parseAmount(input: string | null): number | null {
  if (input == null) return null;
  let text = toLatinDigits(String(input))
    .replace(/[\s\u00a0\u200e\u200f\u061c]/g, "")
    .replace(/٫/g, ".")
    .replace(/٬/g, ",")
    .replace(/[^\d.,-]/g, "");
  if (!/\d/.test(text)) return null;
  const negative = text.startsWith("-");
  text = text.replace(/-/g, "");
  const lastDot = text.lastIndexOf(".");
  const lastComma = text.lastIndexOf(",");
  if (lastDot > -1 && lastComma > -1) {
    const decimal = lastDot > lastComma ? "." : ",";
    const grouping = decimal === "." ? "," : ".";
    text = text.split(grouping).join("");
    if (decimal === ",") text = text.replace(",", ".");
  } else if (lastComma > -1) {
    const parts = text.split(",");
    text = parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2
      ? parts.join(".")
      : parts.join("");
  } else if (text.split(".").length > 2) {
    text = text.split(".").join("");
  }
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  const rounded = Math.round(value * 1000) / 1000;
  return negative ? -rounded : rounded;
}
