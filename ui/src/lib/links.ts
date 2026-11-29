/* Pasting a URL into a note: a normal paste keeps the site's name and links
   it (`[gmxios](https://gmxios.com/#gxHome)`), while a plain-text paste
   (Ctrl+Shift+V) keeps the bare URL. */

/** Markdown-special characters inside a link label. */
function escapeLabel(text: string): string {
  return text.replace(/([\\[\]`*_])/g, "\\$1");
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}

function sameUrl(left: string, right: string): boolean {
  return normalizeUrl(left) === normalizeUrl(right);
}

/** The text the user selected when copying a link, when the clipboard has HTML. */
function copiedAnchorText(html: string, url: string): string {
  if (!html) return "";
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    for (const anchor of Array.from(doc.querySelectorAll("a[href]"))) {
      if (!sameUrl(anchor.getAttribute("href") ?? "", url)) continue;
      const text = (anchor.textContent ?? "").replace(/\s+/g, " ").trim();
      if (text && text.length <= 80 && !sameUrl(text, url)) return text;
    }
  } catch {
    /* a broken clipboard snippet is not worth an error */
  }
  return "";
}

/** Labels that only point at the real name (`co.uk`, `com.eg`, …). */
const SECOND_LEVEL = new Set([
  "co",
  "com",
  "net",
  "org",
  "gov",
  "edu",
  "ac",
  "or",
  "ne",
  "go",
  "gob",
  "mil",
  "sch",
  "info",
  "biz",
]);

function hostLabel(hostname: string): string {
  const host = hostname.replace(/^www\./i, "");
  const parts = host.split(".").filter(Boolean);
  if (parts.length < 2) return host;
  let index = parts.length - 2;
  while (index > 0 && SECOND_LEVEL.has(parts[index].toLowerCase())) index -= 1;
  return parts[index];
}

/** The site's name: the copied anchor text, else the main part of the host. */
export function siteName(url: string, html = ""): string {
  const copied = copiedAnchorText(html, url);
  if (copied) return copied;
  try {
    return hostLabel(new URL(url).hostname) || url;
  } catch {
    return url;
  }
}

/** A pasted line that is nothing but one http(s) link. */
export function loneUrl(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || /\s/.test(trimmed) || !/^https?:\/\//i.test(trimmed)) return "";
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? trimmed : "";
  } catch {
    return "";
  }
}

/** `[اسم الموقع](https://…)` — what a normal paste writes. */
export function markdownLink(url: string, html = ""): string {
  return `[${escapeLabel(siteName(url, html))}](${url})`;
}
