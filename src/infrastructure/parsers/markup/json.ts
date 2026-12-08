import { endOf, lineEnd, quotedEnd, type Paints } from "./paints.js";

const NUMBER = /[-+]?(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|Infinity|NaN)/y;
const WORD = /[A-Za-z_$][\w$]*/y;
const CONSTANT = /^(true|false|null|Infinity|NaN)$/;

/** The next character that is not white space, from `at`. */
function nextSolid(s: string, at: number): string | undefined {
  while (at < s.length && /\s/.test(s[at])) at++;
  return s[at];
}

/**
 * JSON, and the comments and unquoted keys of JSONC and JSON5: a key is coloured as the
 * name of what it defines, strings as strings, numbers, and `true` / `false` / `null`.
 */
export function lexJson(s: string, out: Paints): void {
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'") {
      const end = quotedEnd(s, i, true);
      if (nextSolid(s, end) === ":") out.paint(i, end, "function", "definition");
      else out.paint(i, end, "string");
      i = end;
      continue;
    }
    if (c === "/" && s[i + 1] === "/") {
      const end = lineEnd(s, i);
      out.paint(i, end, "comment");
      i = end;
      continue;
    }
    if (c === "/" && s[i + 1] === "*") {
      const end = endOf(s, "*/", i + 2);
      out.paint(i, end, "comment");
      i = end;
      continue;
    }
    if (/[-+.\d]/.test(c) || c === "I" || c === "N") {
      NUMBER.lastIndex = i;
      const m = NUMBER.exec(s);
      if (m && !/[\w$]/.test(s[i - 1] ?? "") && !/[\w$]/.test(s[i + m[0].length] ?? "")) {
        out.paint(i, i + m[0].length, CONSTANT.test(m[0]) ? "keyword" : "number");
        i += m[0].length;
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(c)) {
      WORD.lastIndex = i;
      const word = WORD.exec(s)![0];
      const end = i + word.length;
      if (CONSTANT.test(word)) out.paint(i, end, "keyword");
      else if (nextSolid(s, end) === ":") out.paint(i, end, "function", "definition");
      i = end;
      continue;
    }
    i++;
  }
}
