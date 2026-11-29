/* Language detection and a small dependency-free syntax highlighter for the
   code lab. Everything is escaped before any tag is emitted, so the highlighted
   HTML can be dropped straight into `{@html}`. */

export type LanguageId =
  | "js"
  | "ts"
  | "python"
  | "css"
  | "html"
  | "json"
  | "sql"
  | "bash"
  | "text";

export const LANGUAGES: { id: LanguageId; label: string }[] = [
  { id: "js", label: "JavaScript" },
  { id: "ts", label: "TypeScript" },
  { id: "python", label: "Python" },
  { id: "css", label: "CSS" },
  { id: "html", label: "HTML" },
  { id: "json", label: "JSON" },
  { id: "sql", label: "SQL" },
  { id: "bash", label: "Shell" },
  { id: "text", label: "نص عادي" },
];

export function languageLabel(id: LanguageId): string {
  return LANGUAGES.find((item) => item.id === id)?.label ?? "نص عادي";
}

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

interface Rule {
  re: RegExp;
  cls: string;
}

/** A sticky rule: it only matches at the scanner's current position. */
function rule(source: string, cls: string, flags = ""): Rule {
  return { re: new RegExp(source, `y${flags}`), cls };
}

const words = (list: string) => `\\b(?:${list.split(" ").join("|")})\\b`;

const JS_KEYWORDS =
  "as async await break case catch class const continue debugger default delete do else enum export extends finally for from function get if implements import in instanceof interface keyof let namespace new of readonly return satisfies set static super switch this throw try type typeof var void while with yield";
const TS_KEYWORDS = `${JS_KEYWORDS} declare abstract public private protected override`;
const PY_KEYWORDS =
  "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case";
const PY_BUILTINS =
  "abs all any bool bytes dict enumerate filter float format frozenset input int isinstance len list map max min next object open ord print range repr reversed round set slice sorted str sum super tuple type zip self cls";
const SQL_KEYWORDS =
  "select from where insert into values update set delete create table alter drop index view join left right inner outer on group by order having limit offset as distinct union all and or not null is in like between exists primary key foreign references default constraint unique check cascade auto_increment";
const SH_KEYWORDS =
  "if then else elif fi for while do done case esac function return in export local readonly echo set unset shift source cd pwd exit sudo apt npm yarn git chmod mkdir rm cp mv cat grep sed awk curl";

const NUMBER = "\\b(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b";
const DQ = '"(?:\\\\[\\s\\S]|[^"\\\\\\n])*"';
const SQ = "'(?:\\\\[\\s\\S]|[^'\\\\\\n])*'";

function rulesFor(lang: LanguageId): Rule[] {
  switch (lang) {
    case "js":
    case "ts":
      return [
        rule("/\\*[\\s\\S]*?\\*/", "tok-com"),
        rule("//[^\\n]*", "tok-com"),
        rule("`(?:\\\\[\\s\\S]|[^`\\\\])*`", "tok-str"),
        rule(DQ, "tok-str"),
        rule(SQ, "tok-str"),
        rule(NUMBER, "tok-num"),
        rule(words(lang === "ts" ? TS_KEYWORDS : JS_KEYWORDS), "tok-kw"),
        rule("\\b(?:true|false|null|undefined|NaN|Infinity|this)\\b", "tok-const"),
        rule("[A-Za-z_$][\\w$]*(?=\\s*\\()", "tok-fn"),
      ];
    case "python":
      return [
        rule("#[^\\n]*", "tok-com"),
        rule('"""[\\s\\S]*?"""', "tok-str"),
        rule("'''[\\s\\S]*?'''", "tok-str"),
        rule(DQ, "tok-str"),
        rule(SQ, "tok-str"),
        rule("@[\\w.]+", "tok-meta"),
        rule(NUMBER, "tok-num"),
        rule(words(PY_KEYWORDS), "tok-kw"),
        rule("\\b(?:None|True|False)\\b", "tok-const"),
        rule("\\b[A-Za-z_]\\w*(?=\\s*\\()", "tok-fn"),
        rule(words(PY_BUILTINS), "tok-const"),
      ];
    case "css":
      return [
        rule("/\\*[\\s\\S]*?\\*/", "tok-com"),
        rule(`${DQ}|${SQ}`, "tok-str"),
        rule("@[\\w-]+", "tok-kw"),
        rule("!important\\b", "tok-kw"),
        rule("#[0-9a-fA-F]{3,8}\\b", "tok-num"),
        rule(
          "\\b\\d+(?:\\.\\d+)?(?:px|em|rem|ex|ch|vh|vw|vmin|vmax|%|s|ms|deg|rad|fr|pt|cm|mm)\\b",
          "tok-num",
        ),
        rule("--[\\w-]+", "tok-attr"),
        rule("[A-Za-z-]+(?=\\s*:)", "tok-prop"),
        rule("[.#][\\w-]+", "tok-tag"),
      ];
    case "html":
      return [
        rule("<!--[\\s\\S]*?-->", "tok-com"),
        rule("<![Dd][Oo][Cc][Tt][Yy][Pp][Ee][^>]*>", "tok-meta"),
        rule("</?[A-Za-z][\\w:-]*", "tok-tag"),
        rule("/?>", "tok-tag"),
        rule(`${DQ}|'[^']*'`, "tok-str"),
        rule("[A-Za-z-]+(?=\\s*=)", "tok-attr"),
        rule("&[A-Za-z#\\d]+;", "tok-const"),
      ];
    case "json":
      return [
        rule(DQ, "tok-str"),
        rule(NUMBER, "tok-num"),
        rule("\\b(?:true|false|null)\\b", "tok-const"),
      ];
    case "sql":
      return [
        rule("--[^\\n]*", "tok-com"),
        rule("/\\*[\\s\\S]*?\\*/", "tok-com"),
        rule("'(?:''|[^'])*'", "tok-str"),
        rule(NUMBER, "tok-num"),
        rule(words(SQL_KEYWORDS), "tok-kw", "i"),
      ];
    case "bash":
      return [
        rule("#[^\\n]*", "tok-com"),
        rule(`${DQ}|'[^']*'`, "tok-str"),
        rule("\\$\\{[^}]*\\}|\\$[A-Za-z_]\\w*", "tok-const"),
        rule(NUMBER, "tok-num"),
        rule(words(SH_KEYWORDS), "tok-kw"),
      ];
    default:
      return [];
  }
}

/** Highlights `source` as `lang`; the result is safe to render as HTML. */
export function highlightCode(source: string, lang: LanguageId): string {
  const rules = rulesFor(lang);
  if (rules.length === 0) return escapeHtml(source);
  let out = "";
  let plain = "";
  let index = 0;
  while (index < source.length) {
    let matched = false;
    for (const item of rules) {
      item.re.lastIndex = index;
      const match = item.re.exec(source);
      if (!match || match[0].length === 0) continue;
      if (plain) {
        out += escapeHtml(plain);
        plain = "";
      }
      out += `<span class="${item.cls}">${escapeHtml(match[0])}</span>`;
      index += match[0].length;
      matched = true;
      break;
    }
    if (matched) continue;
    plain += source[index];
    index += 1;
  }
  if (plain) out += escapeHtml(plain);
  return out;
}

/** The language a pasted snippet most looks like. */
export function detectLanguage(source: string): LanguageId {
  const text = source.trim();
  if (!text) return "text";
  if (/<(!doctype|html|head|body|div|span|p|script|style|section|main|ul|li|a)\b/i.test(text)) {
    return "html";
  }
  if (/^[[{][\s\S]*[\]}]\s*$/.test(text) && /"\s*:/.test(text)) {
    try {
      JSON.parse(text);
      return "json";
    } catch {
      /* not strict JSON: keep looking */
    }
  }
  if (/^\s*(?:def |class \w+.*:|from \w+ import|import \w+$)/m.test(text) && !/[;{]\s*$/m.test(text)) {
    return "python";
  }
  if (/\b(?:SELECT|INSERT INTO|UPDATE|DELETE FROM|CREATE TABLE|ALTER TABLE)\b/i.test(text)) {
    return "sql";
  }
  if (/^\s*#!.*\b(?:ba|z|k)?sh\b/m.test(text) || /^\s*(?:sudo|apt-get|npm install|git clone|chmod)\s/m.test(text)) {
    return "bash";
  }
  if (/\b(?:interface|type)\s+[A-Z]\w*\s*[={<]|\b(?:const|let)\s+\w+\s*:\s*(?:string|number|boolean)\b/.test(text)) {
    return "ts";
  }
  if (/\b(?:const|let|var|function)\s|=>|\bconsole\.|\bdocument\.|\bwindow\.|\brequire\(/.test(text)) {
    return "js";
  }
  // CSS: declarations terminated with `;` inside braces, plus at-rules.
  if (
    /[\w-]+\s*:\s*[^;{}\n]+;/m.test(text) &&
    (/\{[\s\S]*\}/.test(text) || /^\s*@(?:media|import|font-face|keyframes)/m.test(text))
  ) {
    return "css";
  }
  return "text";
}

/** Line count, used for the gutter. */
export function countLines(source: string): number {
  if (!source) return 1;
  return source.split("\n").length;
}
