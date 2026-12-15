/* Lightweight syntax colouring for fenced code blocks. Each token is escaped
   before it is wrapped, so the result is safe HTML. */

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

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const COMMON = new Set([
  "if", "else", "for", "while", "return", "function", "const", "let", "var", "class",
  "import", "export", "from", "as", "async", "await", "try", "catch", "finally", "throw",
  "true", "false", "null", "undefined", "new", "this", "switch", "case", "break", "continue",
  "do", "in", "of", "typeof", "instanceof", "extends", "static", "public", "private",
  "protected", "interface", "type", "enum", "implements", "void", "yield", "default",
  "def", "elif", "except", "lambda", "None", "True", "False", "with", "pass", "raise",
  "and", "or", "not", "is", "fn", "mut", "pub", "use", "mod", "match", "struct", "impl",
  "trait", "where", "loop", "move", "ref", "crate", "super", "self", "Self", "unsafe",
  "extern", "dyn", "SELECT", "FROM", "WHERE", "INSERT", "UPDATE", "DELETE", "JOIN", "ON",
  "AS", "ORDER", "BY", "GROUP", "LIMIT", "CREATE", "TABLE", "VALUES", "INTO", "SET",
]);

const HASH_LANGS = new Set(["py", "python", "sh", "bash", "shell", "zsh", "yaml", "yml", "toml", "rb", "ruby"]);
const DASH_LANGS = new Set(["sql", "lua"]);
const NO_LINE_COMMENT = new Set(["html", "xml", "css", "scss", "json"]);

/** Returns safe HTML with syntax token spans for a code block body. */
export function highlightCode(code: string, lang = ""): string {
  const language = lang.trim().toLowerCase();
  const lineComment = HASH_LANGS.has(language)
    ? "#"
    : DASH_LANGS.has(language)
      ? "--"
      : NO_LINE_COMMENT.has(language)
        ? ""
        : "//";
  const alternatives: string[] = [];
  if (!NO_LINE_COMMENT.has(language)) alternatives.push("\\/\\*[\\s\\S]*?\\*\\/");
  if (lineComment) alternatives.push(`${escapeRegex(lineComment)}[^\\n]*`);
  alternatives.push(
    '"(?:\\\\.|[^"\\\\])*"',
    "'(?:\\\\.|[^'\\\\])*'",
    "`(?:\\\\.|[^`\\\\])*`",
    "\\b(?:0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?)\\b",
    "\\b[A-Za-z_$][A-Za-z0-9_$]*\\b",
  );
  const pattern = new RegExp(alternatives.join("|"), "g");
  let output = "";
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(code)) !== null) {
    output += escapeHtml(code.slice(last, match.index));
    const token = match[0];
    const nextChar = code[match.index + token.length] ?? "";
    let cls = "";
    if (token.startsWith("/*") || (lineComment && token.startsWith(lineComment))) cls = "tok-com";
    else if (/^["'`]/.test(token)) cls = "tok-str";
    else if (/^(?:0x|\d)/.test(token)) cls = "tok-num";
    else if (COMMON.has(token) || COMMON.has(token.toUpperCase())) cls = "tok-kw";
    else if (nextChar === "(") cls = "tok-fn";
    output += cls ? `<span class="${cls}">${escapeHtml(token)}</span>` : escapeHtml(token);
    last = match.index + token.length;
    if (token.length === 0) pattern.lastIndex += 1;
  }
  output += escapeHtml(code.slice(last));
  return output;
}
