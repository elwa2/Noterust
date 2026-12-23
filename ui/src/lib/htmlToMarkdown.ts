/* Turns the editable Markdown preview back into Markdown source.
   Only the elements produced by `renderMarkdown` are understood; anything
   else falls back to its text content so no note can be corrupted. */

const ESCAPABLE = /[\\`*_~]/;
const ESCAPE_ALL = /([\\`*_~])/g;

/** Escapes the characters Markdown would otherwise read as formatting.
    Square brackets are left alone: without `](` they format nothing, and
    escaping them broke `- [ ]` typed in the preview (the line stopped being a
    checklist). The renderer lifts every escape back out in `inline`. */
export function escapeText(text: string): string {
  // Most text has nothing to escape; the check avoids a regex pass per node.
  return ESCAPABLE.test(text) ? text.replace(ESCAPE_ALL, "\\$1") : text;
}

/** Markdown of an element's children, walked without building a node array. */
function childrenOf(el: Node): string {
  let out = "";
  for (let child = el.firstChild; child; child = child.nextSibling) out += inline(child);
  return out;
}

function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const raw = node.textContent ?? "";
    return escapeText(raw.includes("\u00a0") ? raw.replace(/\u00a0/g, " ") : raw);
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  switch (tag) {
    case "br":
      return "\n";
    case "strong":
    case "b":
      return `**${childrenOf(el)}**`;
    case "em":
    case "i":
      return `*${childrenOf(el)}*`;
    case "del":
    case "s":
      return `~~${childrenOf(el)}~~`;
    case "code":
      return `\`${el.textContent ?? ""}\``;
    case "a": {
      const href = el.getAttribute("href") ?? "";
      return `[${childrenOf(el)}](${href})`;
    }
    case "img": {
      const alt = el.getAttribute("alt") ?? "";
      return `![${alt}](${el.getAttribute("src") ?? ""})`;
    }
    case "span": {
      if (el.classList.contains("md-image")) {
        const image = el.querySelector("img");
        const source = el.dataset.src ?? image?.getAttribute("src") ?? "";
        const alt = image?.getAttribute("alt") ?? "";
        const width = Number(el.dataset.w ?? "0");
        const rotation = Number(el.dataset.r ?? "0");
        const options: string[] = [];
        if (width > 0) options.push(`w=${Math.round(width)}`);
        if (rotation !== 0) options.push(`r=${((rotation % 360) + 360) % 360}`);
        if (el.dataset.fx === "1") options.push("fx=1");
        if (el.dataset.fy === "1") options.push("fy=1");
        const suffix = options.length > 0 ? `{${options.join(" ")}}` : "";
        return `![${alt}](${source})${suffix}`;
      }
      if (el.classList.contains("md-check") || el.classList.contains("md-fold")) return "";
      return childrenOf(el);
    }
    default:
      return childrenOf(el);
  }
}

function listBlock(list: Element): string {
  const ordered = list.tagName.toLowerCase() === "ol";
  const items: string[] = [];
  let counter = 1;
  for (const item of Array.from(list.children)) {
    if (item.tagName.toLowerCase() !== "li") continue;
    const indent = item.classList.contains("md-nested") ? "  " : "";
    const marker = ordered ? `${counter}.` : "-";
    counter += 1;
    let body: string;
    if (item.classList.contains("md-task")) {
      const check = item.querySelector(".md-check");
      const done = !!check && check.classList.contains("on");
      // Every child but the box counts: a browser can put typed text straight
      // into the item, beside the non-editable box, and reading only
      // `.md-task-text` threw that text away on the next redraw.
      const parts: string[] = [];
      for (let child = item.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === Node.ELEMENT_NODE) {
          const el = child as HTMLElement;
          if (el.classList.contains("md-check") || el.classList.contains("md-fold")) continue;
        }
        parts.push(inline(child));
      }
      body = `[${done ? "x" : " "}] ${parts.join("").trim()}`;
    } else {
      body = inline(item).trim();
    }
    items.push(`${indent}${marker} ${body}`);
  }
  return items.join("\n");
}

function tableBlock(table: Element): string {
  const rows = Array.from(table.querySelectorAll("tr")).map((row) =>
    Array.from(row.children).map((cell) => inline(cell).trim().replace(/\|/g, "\\|")),
  );
  const header = rows[0];
  if (!header || header.length === 0) return "";
  const separator = header.map(() => "---");
  const lines = [`| ${header.join(" | ")} |`, `| ${separator.join(" | ")} |`];
  for (const row of rows.slice(1)) lines.push(`| ${row.join(" | ")} |`);
  return lines.join("\n");
}

function block(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) {
    return `${"#".repeat(Number(tag[1]))} ${inline(el).trim()}`;
  }
  switch (tag) {
    case "hr":
      return "---";
    case "pre": {
      const lang = el.getAttribute("data-lang") ?? "";
      return `\`\`\`${lang}\n${el.textContent ?? ""}\n\`\`\``;
    }
    case "blockquote":
      return inline(el)
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    case "ul":
    case "ol":
      return listBlock(el);
    case "table":
      return tableBlock(el);
    case "p":
      return inline(el).replace(/^\n+|\n+$/g, "");
    default: {
      // Tables and code blocks are wrapped in a container by the renderer.
      const table = el.querySelector("table");
      if (table) return tableBlock(table);
      const pre = el.querySelector("pre");
      if (pre) return block(pre);
      return inline(el).trim();
    }
  }
}

/** Converts the rendered preview back to Markdown. */
export function htmlToMarkdown(root: Element): string {
  const blocks: string[] = [];
  for (let node = root.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? "").trim();
      if (text) blocks.push(escapeText(text));
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const element = node as Element;
    // Images are atomic `contenteditable="false"` blocks, but they still
    // belong to the note; only helper elements are skipped here.
    if (
      element.getAttribute("contenteditable") === "false" &&
      !element.classList.contains("md-image")
    ) {
      continue;
    }
    const value = block(element).replace(/\s+$/, "");
    if (value.trim()) blocks.push(value);
  }
  return blocks.join("\n\n");
}
