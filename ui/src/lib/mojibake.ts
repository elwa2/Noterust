/* Repairs text that was decoded with Windows-1252 / Latin-1 instead of UTF-8.
   Arabic pasted from some pages arrives as "Ø¨Ø¯Ø§ÙŠØ©" instead of "بداية".
   Each UTF-8 byte is shown as the Windows-1252 character with the same value,
   so reading those characters back as bytes and decoding them as UTF-8 gives
   the original text. */

/** Windows-1252 characters for bytes 0x80..0x9F mapped back to their byte. */
const CP1252_BYTES: Record<number, number> = {
  0x20ac: 0x80,
  0x201a: 0x82,
  0x0192: 0x83,
  0x201e: 0x84,
  0x2026: 0x85,
  0x2020: 0x86,
  0x2021: 0x87,
  0x02c6: 0x88,
  0x2030: 0x89,
  0x0160: 0x8a,
  0x2039: 0x8b,
  0x0152: 0x8c,
  0x017d: 0x8e,
  0x2018: 0x91,
  0x2019: 0x92,
  0x201c: 0x93,
  0x201d: 0x94,
  0x2022: 0x95,
  0x2013: 0x96,
  0x2014: 0x97,
  0x02dc: 0x98,
  0x2122: 0x99,
  0x0161: 0x9a,
  0x203a: 0x9b,
  0x0153: 0x9c,
  0x017e: 0x9e,
  0x0178: 0x9f,
};

/** The byte a Windows-1252 character stands for, or -1 for other characters. */
function byteOf(code: number): number {
  if (code >= 0x80 && code <= 0xff) return code;
  return CP1252_BYTES[code] ?? -1;
}

/** A UTF-8 lead byte is shown as a Latin-1 letter in the range Â..ô. */
const QUICK_RE = /[\u00c2-\u00f4]/;

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

interface DecodedChar {
  char: string;
  length: number;
}

/** Decodes the UTF-8 sequence that starts at `start`, or null when invalid. */
function decodeAt(bytes: number[], start: number): DecodedChar | null {
  const lead = bytes[start];
  let length = 0;
  if (lead >= 0xc2 && lead <= 0xdf) length = 2;
  else if (lead >= 0xe0 && lead <= 0xef) length = 3;
  else if (lead >= 0xf0 && lead <= 0xf4) length = 4;
  else return null;
  if (start + length > bytes.length) return null;
  for (let index = 1; index < length; index += 1) {
    if ((bytes[start + index] & 0xc0) !== 0x80) return null;
  }
  try {
    const char = strictUtf8.decode(new Uint8Array(bytes.slice(start, start + length)));
    return { char, length };
  } catch {
    return null;
  }
}

/** Arabic letters, dashes, quotes and other non-Latin characters. A decoded
    sequence is only kept when it becomes one of them, so real Latin text is
    never touched. */
function worthRepairing(char: string): boolean {
  return (char.codePointAt(0) ?? 0) >= 0x0600;
}

function repairOnce(text: string): string {
  const chars = Array.from(text);
  const bytes = chars.map((char) => byteOf(char.codePointAt(0) ?? 0));
  let out = "";
  let changed = false;
  let index = 0;
  while (index < chars.length) {
    if (bytes[index] >= 0) {
      const decoded = decodeAt(bytes, index);
      if (decoded && worthRepairing(decoded.char)) {
        out += decoded.char;
        index += decoded.length;
        changed = true;
        continue;
      }
    }
    out += chars[index];
    index += 1;
  }
  return changed ? out : text;
}

/** Repairs UTF-8 text that was mis-read as Windows-1252/Latin-1. Text without
    such garbage comes back unchanged. */
export function repairMojibake(text: string): string {
  if (!text || !QUICK_RE.test(text)) return text;
  let current = text;
  // Pasted text can be damaged twice (mojibake of mojibake); undo a few layers.
  for (let pass = 0; pass < 3; pass += 1) {
    const next = repairOnce(current);
    if (next === current) break;
    current = next;
  }
  return current;
}
