/* Developer tools: CSS/JS minifiers, JS "obfuscation" (base64 + eval wrapper)
   and SVG → data-URI, ported from the code-manager tools without any
   dependency so nothing new has to be downloaded. */

// ---------------------------------------------------------------------------
// CSS
// ---------------------------------------------------------------------------

export interface CssOptions {
  stripComments: boolean;
  superCompact: boolean;
  keepIndent: boolean;
  removeLastSemi: boolean;
}

export const CSS_DEFAULTS: CssOptions = {
  stripComments: true,
  superCompact: true,
  keepIndent: false,
  removeLastSemi: true,
};

export function minifyCss(input: string, options: CssOptions = CSS_DEFAULTS): string {
  let out = input;
  if (options.stripComments || options.superCompact) {
    out = out.replace(/\/\*[\w\W]*?\*\//gm, "");
  } else {
    out = out.replace(/(\n+)?(\/\*[\w\W]*?\*\/)(\n+)?/gm, "\n$2\n");
  }
  out = out.replace(/([\n\r\t\s ]+)?([,:;{}]+?)([\n\r\t\s ]+)?/g, "$2");
  if (!options.superCompact) out = out.replace(/\}(?!\})/g, "}\n");
  const nested = /@(media|-w|-m|-o|keyframes|page)(.*?)\{([\s\S]+?)?\}\}/gi;
  if (options.keepIndent) {
    out = out.replace(nested, (block) => block.replace(/\n+/g, "\n  "));
    if (!options.superCompact) {
      out = out.replace(/\}\}/g, "}\n}");
      out = out.replace(/@(media|-w|-m|-o|keyframes)(.*?)\{/g, "@$1$2{\n  ");
    }
  } else {
    out = out.replace(nested, (block) => block.replace(/\n+/g, ""));
  }
  if (options.removeLastSemi) out = out.replace(/;\}/g, "}");
  else out = out.replace(/\}/g, ";}").replace(/;+\}/g, ";}").replace(/\};}/g, "}}");
  out = out.replace(/:0(px|em|pt|rem|%|vh|vw)/gi, ":0").replace(/ 0(px|em|pt|rem|%|vh|vw)/gi, " 0");
  out = out.replace(/\s+!important/gi, "!important");
  return out.trim();
}

// ---------------------------------------------------------------------------
// JavaScript
// ---------------------------------------------------------------------------

export interface JsOptions {
  keepComments: boolean;
  dropConsole: boolean;
  dropDebugger: boolean;
}

export const JS_DEFAULTS: JsOptions = {
  keepComments: true,
  dropConsole: true,
  dropDebugger: true,
};

/** Characters that never need a space on either side of them. */
const TIGHT = "{}()[];,:.=<>!&|^~?%*";

function isWordChar(char: string): boolean {
  return /[A-Za-z0-9_$\\]/.test(char);
}

/** `true` when a space is needed before a quoted chunk so nothing merges. */
function needsSpaceBeforeLiteral(previous: string): boolean {
  return Boolean(previous) && (isWordChar(previous) || ")]}".includes(previous));
}

/** Characters after which a `/` starts a regular expression, not a division. */
const REGEX_PRECEDERS = "(,=:[!&|?{};+-*%<>~^";
const REGEX_KEYWORDS = new Set([
  "return",
  "typeof",
  "case",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "else",
  "do",
  "yield",
  "await",
  "instanceof",
]);

function regexAllowed(emitted: string): boolean {
  const previous = emitted[emitted.length - 1] ?? "";
  if (!previous) return true;
  if (REGEX_PRECEDERS.includes(previous)) return true;
  const word = /[A-Za-z0-9_$]+$/.exec(emitted);
  return Boolean(word) && REGEX_KEYWORDS.has(word![0]);
}

/** Removes `console.log(…)` style calls, keeping the code balanced. */
function removeConsoleCalls(code: string): string {
  let out = "";
  let index = 0;
  const pattern = /\bconsole\s*\.\s*(?:log|debug|info|warn|trace)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(code)) !== null) {
    const open = match.index + match[0].length - 1;
    let depth = 0;
    let end = -1;
    let quote = "";
    for (let i = open; i < code.length; i += 1) {
      const char = code[i];
      if (quote) {
        if (char === "\\") i += 1;
        else if (char === quote) quote = "";
        continue;
      }
      if (char === '"' || char === "'" || char === "`") {
        quote = char;
        continue;
      }
      if (char === "(") depth += 1;
      else if (char === ")") {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) break;
    out += code.slice(index, match.index);
    index = end + 1;
    // An empty statement left behind would be harmless, but `;` is tidier.
    if (code[index] === ";") index += 1;
    pattern.lastIndex = index;
  }
  return out + code.slice(index);
}

/**
 * A conservative minifier: comments go, whitespace collapses to the single
 * space that keeps the syntax valid. Strings, template literals and regular
 * expressions are copied untouched, and names are never renamed (renaming
 * without a real JS parser would break code).
 */
export function minifyJs(input: string, options: JsOptions = JS_DEFAULTS): string {
  let code = options.dropDebugger ? input.replace(/\bdebugger\s*;?/g, "") : input;
  if (options.dropConsole) code = removeConsoleCalls(code);

  let out = "";
  let index = 0;
  let pendingSpace = false;
  while (index < code.length) {
    const char = code[index];
    const next = code[index + 1];

    // A regular expression literal is copied whole, so `//` and `/*` inside
    // it cannot be mistaken for a comment.
    if (char === "/" && regexAllowed(out)) {
      let end = index + 1;
      let inClass = false;
      while (end < code.length) {
        const current = code[end];
        if (current === "\\") {
          end += 2;
          continue;
        }
        if (current === "[") inClass = true;
        else if (current === "]") inClass = false;
        else if (current === "/" && !inClass) {
          end += 1;
          break;
        } else if (current === "\n") break;
        end += 1;
      }
      while (end < code.length && /[a-z]/i.test(code[end])) end += 1;
      if (pendingSpace && needsSpaceBeforeLiteral(out[out.length - 1] ?? "")) out += " ";
      pendingSpace = false;
      out += code.slice(index, end);
      index = end;
      continue;
    }

    // Comments.
    if (char === "/" && next === "/") {
      while (index < code.length && code[index] !== "\n") index += 1;
      pendingSpace = true;
      continue;
    }
    if (char === "/" && next === "*") {
      const close = code.indexOf("*/", index + 2);
      const end = close < 0 ? code.length : close + 2;
      if (options.keepComments && code[index + 2] === "!") out += code.slice(index, end);
      index = end;
      pendingSpace = true;
      continue;
    }

    // Strings, template literals and regular expressions are copied as they
    // are, so nothing inside them can be damaged.
    if (char === '"' || char === "'" || char === "`") {
      let end = index + 1;
      while (end < code.length) {
        if (code[end] === "\\") end += 2;
        else if (code[end] === char) {
          end += 1;
          break;
        } else end += 1;
      }
      if (pendingSpace && needsSpaceBeforeLiteral(out[out.length - 1] ?? "")) out += " ";
      pendingSpace = false;
      out += code.slice(index, end);
      index = end;
      continue;
    }

    if (/\s/.test(char)) {
      pendingSpace = true;
      index += 1;
      continue;
    }

    if (pendingSpace) {
      const prev = out[out.length - 1] ?? "";
      if (prev) {
        // `a + +b`, `a - -b` and `a++ +b` would change meaning without a space.
        const mustKeep =
          (char === "+" || char === "-" || char === "/") && (prev === char || prev === "+" || prev === "-" || prev === "/");
        const tight = !mustKeep && (TIGHT.includes(char) || TIGHT.includes(prev) || char === "/" || prev === "/");
        if (!tight) out += " ";
      }
      pendingSpace = false;
    }

    out += char;
    index += 1;
  }
  return out.trim();
}

// ---------------------------------------------------------------------------
// JS encode / decode (base64 + eval wrapper, like the original tool)
// ---------------------------------------------------------------------------

export function encodeJs(code: string): string {
  const bytes = new TextEncoder().encode(code);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `eval(decodeURIComponent(escape(atob("${btoa(binary)}"))));`;
}

export function decodeJs(text: string): string | null {
  const match = /atob\(\s*["']([^"']+)["']\s*\)/.exec(text);
  if (!match) return null;
  const binary = atob(match[1]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

// ---------------------------------------------------------------------------
// SVG → data URI
// ---------------------------------------------------------------------------

export type SvgMode = "solid" | "gradient" | "original";

export interface SvgPaletteEntry {
  from: string;
  to: string;
}

export interface SvgOptions {
  mode: SvgMode;
  color: string;
  color2: string;
  color3: string;
  opacity: number;
  gradientType: "linear" | "radial";
  angle: number;
  gradientSize: number;
  quotes: "single" | "double";
  palette: SvgPaletteEntry[];
}

export function svgDefaults(): SvgOptions {
  return {
    mode: "solid",
    color: "#8b5cf6",
    color2: "#38bdf8",
    color3: "#facc15",
    opacity: 1,
    gradientType: "linear",
    angle: 90,
    gradientSize: 100,
    quotes: "double",
    palette: [],
  };
}

export const SVG_SAMPLE =
  '<svg width="100" height="100" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">\n' +
  '  <circle cx="50" cy="50" r="40" fill="#8b5cf6" />\n' +
  "</svg>";

export const SVG_SAMPLE_MULTI =
  '<svg width="120" height="120" viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg">\n' +
  '  <path d="M60 8 106 38v44L60 112 14 82V38z" fill="#0f172a"/>\n' +
  '  <path d="M60 22 96 45v30L60 98 24 75V45z" fill="#38bdf8"/>\n' +
  '  <circle cx="60" cy="60" r="16" fill="#facc15"/>\n' +
  '  <path d="M14 38 60 8l46 30-12 8-34-22-34 22z" fill="#ef4444"/>\n' +
  "</svg>";

/** Every colour the picture uses, in the order it appears. */
export function extractSvgColors(svg: string): string[] {
  const found: string[] = [];
  const pattern = /\b(?:fill|stroke|stop-color|flood-color)\s*[:=]\s*["']?(#[0-9a-fA-F]{3,8})/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(svg)) !== null) {
    let hex = match[1].toLowerCase();
    if (hex.length === 4 || hex.length === 5) {
      hex = `#${hex
        .slice(1)
        .split("")
        .map((char) => char + char)
        .join("")}`;
    } else if (hex.length === 8 && hex.slice(7) === "ff") hex = hex.slice(0, 7);
    else if (hex.length === 9) {
      hex = `#${hex
        .slice(1)
        .split("")
        .map((char) => char + char)
        .join("")}`;
    }
    if (!found.includes(hex)) found.push(hex);
  }
  return found;
}

/** Keeps the user's replacements while the picture's colours change. */
export function syncPalette(current: SvgPaletteEntry[], colors: string[]): SvgPaletteEntry[] {
  const previous = new Map(current.map((entry) => [entry.from.toLowerCase(), entry.to]));
  return colors.map((color) => ({ from: color, to: previous.get(color) || color }));
}

function colorVariants(hex: string): string[] {
  const list = [hex.toLowerCase()];
  if (hex.length === 4) {
    list.push(
      `#${hex
        .slice(1)
        .split("")
        .map((char) => char + char)
        .join("")}`,
    );
  }
  if (hex.length === 9) {
    const full = `#${hex
      .slice(1)
      .split("")
      .map((char) => char + char)
      .join("")}`;
    if (full.slice(7, 9) === "ff") list.push(full.slice(0, 7));
  }
  return list.sort((a, b) => b.length - a.length);
}

function applyPalette(svg: string, palette: SvgPaletteEntry[]): string {
  let out = svg;
  for (const entry of palette) {
    if (!entry.from || !entry.to) continue;
    if (entry.from.toLowerCase() === entry.to.toLowerCase()) continue;
    for (const variant of colorVariants(entry.from)) {
      const pattern = new RegExp(`([\\s"'=:,(])(${variant})([\\s"';),])`, "gi");
      out = out.replace(pattern, (_match, before: string, _color: string, after: string) => {
        return before + entry.to + after;
      });
    }
  }
  return out;
}

function buildGradient(options: SvgOptions): string {
  const stops =
    `<stop offset="0%" stop-color="${options.color}"/>` +
    `<stop offset="50%" stop-color="${options.color3}"/>` +
    `<stop offset="100%" stop-color="${options.color2}"/>`;
  if (options.gradientType === "radial") {
    return `<radialGradient id="svgGrad" cx="50%" cy="50%" r="${
      options.gradientSize / 2
    }%">${stops}</radialGradient>`;
  }
  const angle = (options.angle * Math.PI) / 180;
  const extent = options.gradientSize / 100;
  const round = (value: number) => Math.round(value * 10) / 10;
  const x1 = round(50 - 50 * extent * Math.cos(angle));
  const y1 = round(50 - 50 * extent * Math.sin(angle));
  const x2 = round(50 + 50 * extent * Math.cos(angle));
  const y2 = round(50 + 50 * extent * Math.sin(angle));
  return (
    `<linearGradient id="svgGrad" x1="${x1}%" y1="${y1}%" x2="${x2}%" y2="${y2}%">` +
    `${stops}</linearGradient>`
  );
}

/** Rewrites the picture's colours (single colour, gradient, or palette). */
export function applySvgOptions(svg: string, options: SvgOptions): string {
  let out = svg;
  if (options.opacity < 1) {
    if (/\bopacity\s*=/.test(out)) {
      out = out.replace(/\bopacity\s*=\s*["'][^"']*["']/, `opacity="${options.opacity}"`);
    } else {
      out = out.replace(/<svg\b/, `<svg opacity="${options.opacity}"`);
    }
  }
  if (options.mode === "original") return applyPalette(out, options.palette);
  if (options.mode === "gradient") {
    const definition = buildGradient(options);
    if (!out.includes('id="svgGrad"') && !out.includes("id='svgGrad'")) {
      out = out.replace(/<svg\b[^>]*>/, (tag) => `${tag}<defs>${definition}</defs>`);
    } else {
      const attribute = `id=["']svgGrad["']`;
      let pattern = new RegExp(
        `<linearGradient\\b[^>]*${attribute}[^>]*>[\\s\\S]*?</linearGradient>`,
        "i",
      );
      if (!pattern.test(out)) {
        pattern = new RegExp(
          `<radialGradient\\b[^>]*${attribute}[^>]*>[\\s\\S]*?</radialGradient>`,
          "i",
        );
      }
      out = out.replace(pattern, definition);
    }
    out = out.replace(
      /\bfill\s*=\s*["'](?:#[0-9a-fA-F]{3,8}|url\([^"']*\))["']/g,
      'fill="url(#svgGrad)"',
    );
    out = out.replace(/\bfill\s*:\s*(?:#[0-9a-fA-F]{3,8}|url\([^)]*\))/g, "fill:url(#svgGrad)");
    return out;
  }
  out = out.replace(/\bfill\s*=\s*["']url\([^"']*\)["']/g, `fill="${options.color}"`);
  out = out.replace(/\bfill\s*=\s*["']#[0-9a-fA-F]{3,8}["']/g, `fill="${options.color}"`);
  out = out.replace(/\bfill\s*:\s*(?:#[0-9a-fA-F]+|url\([^)]*\))/g, `fill:${options.color}`);
  return out;
}

export interface SvgResult {
  dataUri: string;
  css: string;
  variable: string;
  /** The picture after the options, good enough to preview directly. */
  preview: string;
}

/** Builds the encoded URL, the CSS declaration and the `:root` variable. */
export function svgToResult(svg: string, options: SvgOptions, variableName = "logo"): SvgResult {
  let data = applySvgOptions(svg, options);
  const outer = options.quotes === "double" ? '"' : "'";
  const inner = options.quotes === "double" ? "'" : '"';
  if (!data.includes("http://www.w3.org/2000/svg")) {
    data = data.replace(/<svg/g, `<svg xmlns=${inner}http://www.w3.org/2000/svg${inner}`);
  }
  const symbols = /[\r\n%#()<>?[\]\\^`{|}]/g;
  data = options.quotes === "double" ? data.replace(/"/g, "'") : data.replace(/'/g, '"');
  data = data.replace(/>\s{1,}</g, "><").replace(/\s{2,}/g, " ");
  const escaped = data.replace(symbols, (char) => encodeURIComponent(char));
  const dataUri = `data:image/svg+xml,${escaped}`;
  const name = variableName.replace(/[^A-Za-z0-9_-]/g, "") || "logo";
  return {
    dataUri,
    css: `background-image: url(${outer}${dataUri}${outer});`,
    variable: `:root {\n  --${name}: url(${outer}${dataUri}${outer});\n}`,
    preview: dataUri,
  };
}
