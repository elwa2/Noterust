/* A small, dependency-free Markdown renderer for the note preview.
   Everything is escaped before any tag is emitted, so note text can never
   inject HTML (the preview is rendered with `{@html}`). */

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

/* Images pasted into notes are referenced as `![alt](noteimg://file.png)` and
   stored outside the note text. Their files are loaded on demand and mapped
   from file name to `data:` URL in `imageAssets` before rendering. */
let imageAssets: Record<string, string> = {};
let imageIndex = 0;

/** `{w=320 r=90 fx=1 fy=1}` after an image adds a width in pixels, a rotation
    and the two mirrors. Missing keys keep the picture as it is. */
export interface ImageOptions {
  width: number;
  rotation: number;
  /** Mirrored left to right. */
  flipX: boolean;
  /** Mirrored top to bottom. */
  flipY: boolean;
}

const IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)(?:\{([^}]*)\})?/g;
const ATTACHMENT_PREFIX = "noteimg://";

/* A whole line that is nothing but a picture. It stands on its own instead of
   sitting inside a paragraph, where the text that follows would overlap it. */
const IMAGE_ONLY_RE = /^\s*!\[[^\]]*\]\([^)\s]+\)(?:\{[^}]*\})?\s*$/;

/* The trash glyph used by both delete buttons, drawn in-house like the rest
   of the app icons so it stays crisp in both themes. */
const TRASH_ICON =
  '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" ' +
  'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
  'focusable="false"><path d="M3.9 5.7h12.2M8 5.7V4h4v1.7M5.5 5.7l.8 10c.1.8.7 1.4 1.5 1.4h4.4' +
  'c.8 0 1.4-.6 1.5-1.4l.8-10M8.4 8.9v5.2M11.6 8.9v5.2"/></svg>';

/* The mirror glyphs: two solid halves around a dashed axis. */
const FLIP_H_ICON =
  '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" ' +
  'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
  'focusable="false"><path d="M10 2.7v14.6" stroke-dasharray="2 2.4"/>' +
  '<path d="M7.6 5.5 3.4 10l4.2 4.5V5.5Z" fill="currentColor" stroke="none"/>' +
  '<path d="M12.4 5.5 16.6 10l-4.2 4.5V5.5Z" fill="currentColor" stroke="none"/></svg>';
const FLIP_V_ICON =
  '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" ' +
  'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
  'focusable="false"><path d="M2.7 10h14.6" stroke-dasharray="2 2.4"/>' +
  '<path d="M5.5 7.6 10 3.4l4.5 4.2H5.5Z" fill="currentColor" stroke="none"/>' +
  '<path d="M5.5 12.4 10 16.6l4.5-4.2H5.5Z" fill="currentColor" stroke="none"/></svg>';

/* Quarter-turn arrows, drawn in-house like the rest of the toolbar. */
const ROTATE_LEFT_ICON =
  '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
  'focusable="false"><path d="M4.3 8.1a6.1 6.1 0 1 1 .7 5.2"/><path d="M3.6 4.2v4.1h4.1"/></svg>';
const ROTATE_RIGHT_ICON =
  '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
  'focusable="false"><path d="M15.7 8.1a6.1 6.1 0 1 0-.7 5.2"/><path d="M16.4 4.2v4.1h-4.1"/></svg>';

/* The colour pipette that opens the eyedropper under an image. */
const PIPETTE_ICON =
  '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
  'focusable="false"><path d="M12.2 3.6a2.1 2.1 0 0 1 3 0l1.2 1.2a2.1 2.1 0 0 1 0 3l-2.1 2.1' +
  '-4.2-4.2 2.1-2.1Z"/><path d="M10.1 5.7 4.6 11.2a2.3 2.3 0 0 0-.6 1.1l-.5 2.5a.6.6 0 0 0 ' +
  '.7.7l2.5-.5a2.3 2.3 0 0 0 1.1-.6l5.5-5.5"/></svg>';

function parseImageOptions(raw: string | undefined): ImageOptions {
  const options: ImageOptions = { width: 0, rotation: 0, flipX: false, flipY: false };
  if (!raw) return options;
  for (const part of raw.split(/[\s,;]+/)) {
    const [key, value] = part.split("=");
    const number = Math.round(Number(value));
    if (!Number.isFinite(number)) continue;
    if (key === "w" || key === "width") options.width = Math.max(40, Math.min(4000, number));
    if (key === "r" || key === "rotate") options.rotation = ((number % 360) + 360) % 360;
    if (key === "fx" || key === "flipx") options.flipX = number !== 0;
    if (key === "fy" || key === "flipy") options.flipY = number !== 0;
  }
  return options;
}

/** The CSS transform that applies a picture's rotation and both mirrors. */
export function imageTransform(rotation: number, flipX: boolean, flipY: boolean): string {
  const angle = ((Math.round(rotation) % 360) + 360) % 360;
  const parts: string[] = [];
  if (angle !== 0) parts.push(`rotate(${angle}deg)`);
  if (flipX) parts.push("scaleX(-1)");
  if (flipY) parts.push("scaleY(-1)");
  return parts.join(" ");
}

function imageMarkup(alt: string, src: string, source: string, options: ImageOptions): string {
  const { width, rotation, flipX, flipY } = options;
  const transform = imageTransform(rotation, flipX, flipY);
  const style = [width > 0 ? `width:${width}px` : "", transform ? `transform:${transform}` : ""]
    .filter(Boolean)
    .join(";");
  const index = imageIndex;
  imageIndex += 1;
  // A mirror is a toggle: the button shows whether it is on, so pressing it
  // twice is obviously back where it started.
  const mirror = (act: string, on: boolean, title: string, icon: string): string =>
    `<button type="button" class="md-image-toggle${on ? " is-on" : ""}" data-act="${act}" ` +
    `title="${title}" aria-label="${title}" aria-pressed="${on}">${icon}</button>`;
  return (
    // The picture is one atomic block: without contenteditable="false" a
    // newline typed next to it makes the browser split the span and clone the
    // controls, which then drop below the note.
    `<span class="md-image" dir="rtl" data-img="${index}" data-w="${width}" data-r="${rotation}" ` +
    `data-fx="${flipX ? 1 : 0}" data-fy="${flipY ? 1 : 0}" data-src="${source}" contenteditable="false">` +
    `<span class="md-image-frame">` +
    `<img alt="${alt}" src="${src}" loading="lazy"${style ? ` style="${style}"` : ""} />` +
    `<button type="button" class="md-image-delete" data-act="delete-image" title="حذف الصورة" ` +
    `aria-label="حذف الصورة" contenteditable="false">${TRASH_ICON}</button>` +
    `</span>` +
    `<span class="md-image-tools" dir="ltr">` +
    `<button type="button" data-act="zoom-out" title="تصغير الصورة" aria-label="تصغير الصورة">−</button>` +
    `<span class="md-image-zoom" title="عرض الصورة">${width > 0 ? `${width}px` : "تلقائي"}</span>` +
    `<button type="button" data-act="zoom-in" title="تكبير الصورة" aria-label="تكبير الصورة">+</button>` +
    `<span class="md-image-sep" aria-hidden="true"></span>` +
    `<button type="button" data-act="rotate-left" title="تدوير 90° لليسار" ` +
    `aria-label="تدوير 90 درجة لليسار">${ROTATE_LEFT_ICON}</button>` +
    `<button type="button" data-act="rotate-right" title="تدوير 90° لليمين" ` +
    `aria-label="تدوير 90 درجة لليمين">${ROTATE_RIGHT_ICON}</button>` +
    `<span class="md-image-sep" aria-hidden="true"></span>` +
    mirror("flip-horizontal", flipX, "قلب أفقي", FLIP_H_ICON) +
    mirror("flip-vertical", flipY, "قلب رأسي", FLIP_V_ICON) +
    `<span class="md-image-sep" aria-hidden="true"></span>` +
    `<button type="button" data-act="reset" title="إعادة الحجم والاتجاه والقلب">إعادة</button>` +
    `<span class="md-image-sep" aria-hidden="true"></span>` +
    `<button type="button" data-act="pick-color" title="قطارة الألوان — انقر على اللون لنسخه" ` +
    `aria-label="قطارة الألوان">${PIPETTE_ICON}</button>` +
    `<button type="button" class="md-image-del" data-act="delete-image" title="حذف الصورة" ` +
    `aria-label="حذف الصورة" contenteditable="false">${TRASH_ICON}</button>` +
    `</span>` +
    `</span>`
  );
}

/** Only addresses a browser can follow safely become links, so a note can
    never smuggle a `javascript:` URL into the preview. */
function safeHref(raw: string): string {
  const url = raw.trim();
  if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) return url;
  // A relative address, a fragment or a bare domain has no scheme to abuse.
  if (url === "" || /^[^:]*$/.test(url)) return url;
  return "";
}

function inline(text: string): string {
<<<<<<< HEAD
  // A backslash keeps the next character literal (`\[not a link\]`). Those
  // characters are put aside before links, emphasis and pictures are matched,
  // and come back as plain text at the end. Without this the preview showed
  // the backslashes themselves, and every edit in the preview put one more
  // backslash in front of every bracket of the note.
  const literals: string[] = [];
  let value = text.replace(/\\([\\`*_[\]()#!~>|+.\-])/g, (_match, char: string) => {
    literals.push(char);
=======
  // `htmlToMarkdown` writes a backslash before characters Markdown would
  // otherwise read as formatting. Those characters are lifted out first so no
  // rule below can see them, then put back as plain text at the end. Without
  // this the backslashes stayed on screen (typing `*` or pasting a link showed
  // `\*`) and the editable preview escaped them again on every keystroke, so
  // `[` became `\[`, then `\\\[`, growing without end.
  const literals: string[] = [];
  let value = text.replace(/\\([\\`*_[\]~])/g, (_match, char: string) => {
    literals.push(escapeHtml(char));
>>>>>>> 733382c3d919e17189aca0d305e45dcd8f5525a3
    return `\u0001${literals.length - 1}\u0001`;
  });

  const codes: string[] = [];
  value = value.replace(/`([^`]+)`/g, (_match, code: string) => {
    codes.push(escapeHtml(code));
    return `\u0000${codes.length - 1}\u0000`;
  });

  value = escapeHtml(value);
  value = value.replace(IMAGE_RE, (_match, alt: string, src: string, raw?: string) => {
    const name = src.startsWith(ATTACHMENT_PREFIX) ? src.slice(ATTACHMENT_PREFIX.length) : "";
    const resolved = name ? (imageAssets[name] ?? "") : src;
    return imageMarkup(alt, resolved, src, parseImageOptions(raw));
  });
  value = value.replace(
    /\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g,
    (_match, label: string, href: string) => {
      const url = safeHref(href);
      return url
        ? `<a href="${url}" target="_blank" rel="noreferrer noopener">${label}</a>`
        : label;
    },
  );
  value = value.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  value = value.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  value = value.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  value = value.replace(/(^|[^_])_([^_\n]+)_/g, "$1<em>$2</em>");
  value = value.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  value = value.replace(
    /\u0000(\d+)\u0000/g,
    (_match, index: string) => `<code>${codes[Number(index)] ?? ""}</code>`,
  );
<<<<<<< HEAD
  value = value.replace(
    /\u0001(\d+)\u0001/g,
    (_match, index: string) => escapeHtml(literals[Number(index)] ?? ""),
  );
=======
  value = value.replace(/\u0001(\d+)\u0001/g, (_match, index: string) => literals[Number(index)] ?? "");
>>>>>>> 733382c3d919e17189aca0d305e45dcd8f5525a3
  return value;
}

const isTableStart = (line: string, next: string | undefined): boolean =>
  line.includes("|") && !!next && /^\s*\|?[\s:-]*-[\s|:-]*\|?\s*$/.test(next) && next.includes("-");

const isBlockStart = (line: string, next?: string): boolean =>
  IMAGE_ONLY_RE.test(line) ||
  /^\s*$/.test(line) ||
  /^```/.test(line) ||
  /^#{1,6}\s/.test(line) ||
  /^\s*([-*+]|\d+[.)])\s+/.test(line) ||
  /^\s*>/.test(line) ||
  /^\s*(---+|\*\*\*+|___+)\s*$/.test(line) ||
  isTableStart(line, next);

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

/** Rewrites the `{w=… r=…}` suffix of the nth image in the note text. */
export function setImageOptions(source: string, index: number, options: ImageOptions): string {
  const parts: string[] = [];
  if (options.width > 0) parts.push(`w=${Math.round(options.width)}`);
  const rotation = ((Math.round(options.rotation) % 360) + 360) % 360;
  if (rotation !== 0) parts.push(`r=${rotation}`);
  if (options.flipX) parts.push("fx=1");
  if (options.flipY) parts.push("fy=1");
  const suffix = parts.length > 0 ? `{${parts.join(" ")}}` : "";
  // Count only images the preview actually renders. `findImages` skips fenced
  // code, so using IMAGE_RE on the whole note would edit the wrong picture
  // as soon as a code block contains `![...]` text.
  const hit = findImages(source)[index];
  if (!hit) return source;
  const partsOfImage = /^!\[([^\]]*)\]\(([^)\s]+)(\s+&quot;[^&]*&quot;)?\)/.exec(hit.snippet);
  if (!partsOfImage) return source;
  const replacement = `![${partsOfImage[1]}](${partsOfImage[2]}${partsOfImage[3] ?? ""})${suffix}`;
  return source.slice(0, hit.start) + replacement + source.slice(hit.end);
}

/** Where a removed image used to sit, so it can be put back exactly. */
export interface RemovedImage {
  /** The Markdown text of the image, options suffix included. */
  snippet: string;
  /** Line the image lived on. */
  lineIndex: number;
  /** Character offset of the image inside that line. */
  offset: number;
  /** True when the image was alone on its line, so the line went with it. */
  tookLine: boolean;
}

interface ImageHit {
  lineIndex: number;
  lineStart: number;
  start: number;
  end: number;
  snippet: string;
}

/** Finds every image the preview renders, in the same order it renders them.
    Images inside fenced code blocks are skipped, exactly like the renderer. */
function findImages(source: string): ImageHit[] {
  const hits: ImageHit[] = [];
  const lines = source.split("\n");
  let lineStart = 0;
  let inFence = false;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (/^```(\S*)\s*$/.test(line)) {
      inFence = !inFence;
    } else if (!inFence) {
      // Inline code is rendered as <code>, never as a picture. Blank it out
      // without changing its length so the offsets still point at the source.
      const scannable = line.replace(/`[^`]+`/g, (code) => " ".repeat(code.length));
      const scanner = new RegExp(IMAGE_RE.source, "g");
      let match: RegExpExecArray | null;
      while ((match = scanner.exec(scannable)) !== null) {
        hits.push({
          lineIndex,
          lineStart,
          start: lineStart + match.index,
          end: lineStart + match.index + match[0].length,
          snippet: line.slice(match.index, match.index + match[0].length),
        });
      }
    }
    lineStart += line.length + 1;
  }
  return hits;
}

/** Removes the nth image from the note text and remembers where it was. */
export function removeImageAt(
  source: string,
  index: number,
): { text: string; removed: RemovedImage | null } {
  const hit = findImages(source)[index];
  if (!hit) return { text: source, removed: null };
  const lines = source.split("\n");
  const line = lines[hit.lineIndex] ?? "";
  const localStart = hit.start - hit.lineStart;
  const localEnd = hit.end - hit.lineStart;
  const rest = line.slice(0, localStart) + line.slice(localEnd);
  const tookLine = rest.trim() === "";
  if (tookLine) lines.splice(hit.lineIndex, 1);
  else lines[hit.lineIndex] = rest;
  return {
    text: lines.join("\n"),
    removed: { snippet: hit.snippet, lineIndex: hit.lineIndex, offset: localStart, tookLine },
  };
}

/** Puts a removed image back where it used to be. */
export function restoreImageAt(source: string, removed: RemovedImage): string {
  const lines = source.split("\n");
  if (removed.tookLine) {
    lines.splice(Math.min(removed.lineIndex, lines.length), 0, removed.snippet);
  } else {
    const index = Math.min(removed.lineIndex, Math.max(lines.length - 1, 0));
    const line = lines[index] ?? "";
    const at = Math.min(removed.offset, line.length);
    lines[index] = line.slice(0, at) + removed.snippet + line.slice(at);
  }
  return lines.join("\n");
}

/** The attachment file a `noteimg://` reference points at, if any. */
export function attachmentName(snippet: string): string {
  const match = /noteimg:\/\/([^)\s]+)/.exec(snippet);
  return match?.[1] ?? "";
}

/** Renders Markdown to safe HTML. */
export function renderMarkdown(
  source: string,
  images: Record<string, string> = {},
): string {
  imageAssets = images;
  imageIndex = 0;
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (/^\s*$/.test(line)) {
      i += 1;
      continue;
    }

    const fence = /^```(\S*)\s*$/.exec(line);
    if (fence) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      i += 1;
      const lang = fence[1] ? ` data-lang="${escapeHtml(fence[1])}"` : "";
      out.push(
        `<div class="md-code-block"><button type="button" class="md-copy" data-act="copy-code" title="نسخ الكود كاملاً" aria-label="نسخ الكود كاملاً">نسخ</button>` +
          `<pre class="md-code"${lang} dir="ltr"><code>${escapeHtml(body.join("\n"))}</code></pre></div>`,
      );
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
      out.push("<hr />");
      i += 1;
      continue;
    }

    if (isTableStart(line, lines[i + 1])) {
      const header = splitRow(line);
      const aligns = splitRow(lines[i + 1]).map((cell) => {
        const left = cell.startsWith(":");
        const right = cell.endsWith(":");
        if (left && right) return "center";
        if (right) return "right";
        return "start";
      });
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && !/^\s*$/.test(lines[i])) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      const head = header
        .map((cell, index) => `<th style="text-align:${aligns[index] ?? "start"}">${inline(cell)}</th>`)
        .join("");
      const body = rows
        .map(
          (row) =>
            `<tr>${row
              .map(
                (cell, index) =>
                  `<td style="text-align:${aligns[index] ?? "start"}">${inline(cell)}</td>`,
              )
              .join("")}</tr>`,
        )
        .join("");
      out.push(`<div class="md-table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`);
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote>${inline(quoted.join("\n")).replace(/\n/g, "<br />")}</blockquote>`);
      continue;
    }

    const listMatch = /^\s*([-*+]|\d+[.)])\s+/.exec(line);
    if (listMatch) {
      const ordered = /\d/.test(listMatch[1]);
      const items: string[] = [];
      while (i < lines.length) {
        const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (!item) break;
        if (/\d/.test(item[2]) !== ordered) break;
        const nested = item[1].length >= 2;
        const task = /^\[( |x|X)\]\s+(.*)$/.exec(item[3]);
        if (task) {
          const checked = task[1].toLowerCase() === "x";
          items.push(
            `<li class="md-task${nested ? " md-nested" : ""}"><span class="md-check${checked ? " on" : ""}" role="checkbox" aria-checked="${checked ? "true" : "false"}" title="${checked ? "تحديد كغير مكتمل" : "تحديد كمكتمل"}">${checked ? "✓" : ""}</span><span class="md-task-text${checked ? " done" : ""}">${inline(task[2])}</span></li>`,
          );
        } else {
          items.push(`<li${nested ? ' class="md-nested"' : ""}>${inline(item[3])}</li>`);
        }
        i += 1;
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.join("")}</${tag}>`);
      continue;
    }

    // A picture on its own line is a block of its own: inside a paragraph the
    // following text would be laid out over it and steal its buttons.
    if (IMAGE_ONLY_RE.test(line)) {
      out.push(inline(line.trim()));
      i += 1;
      continue;
    }

    const paragraph: string[] = [];
    while (i < lines.length && !isBlockStart(lines[i], lines[i + 1])) {
      paragraph.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${inline(paragraph.join("\n")).replace(/\n/g, "<br />")}</p>`);
  }

  return out.join("\n");
}

/** First heading or first line, used for previews. */
export function markdownSummary(source: string, max = 120): string {
  const line = source
    .replace(/\r/g, "")
    .split("\n")
    .map((item) => item.replace(/^#+\s*/, "").trim())
    .find((item) => item.length > 0);
  return (line ?? "").slice(0, max);
}
