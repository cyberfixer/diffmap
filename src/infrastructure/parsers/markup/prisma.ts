import { quotedEnd, type Paints } from "./paints.js";

/** The words that open a block at the top of a schema. */
const BLOCKS = new Set(["model", "enum", "type", "view", "datasource", "generator"]);
/** Blocks whose lines are fields: a name, then its type. */
const WITH_FIELDS = new Set(["model", "type", "view"]);
const CONSTANT = /^(true|false|null)$/;
const TOKEN = /\/\/\/?[^\n]*|"|@@?[A-Za-z_][\w]*(?:\.[A-Za-z_]\w*)*|-?\d+(?:\.\d+)?|[A-Za-z_]\w*|[{}()\n]/g;

/**
 * Prisma schemas: the words that open blocks (`model`, `enum`, `datasource`, ...) and the
 * names they give, field names and their types (`String`, `User`), attributes (`@id`,
 * `@@index`, `@db.VarChar`), functions (`autoincrement()`, `env("URL")`), strings, numbers,
 * `true` / `false`, and comments (`///` ones are documentation).
 */
export function lexPrisma(s: string, out: Paints): void {
  let block: string | null = null; // the kind of block we are in
  let depth = 0; // of braces
  let parens = 0;
  let words = 0; // words on this line so far, outside parentheses
  let naming = false; // the next word is the name of a block
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(s); m; m = TOKEN.exec(s)) {
    const t = m[0];
    const at = m.index;
    const end = at + t.length;
    if (t === "\n") {
      words = 0;
      continue;
    }
    if (t.startsWith("//")) {
      out.paint(at, end, "comment", t.startsWith("///") ? "doc" : undefined);
      continue;
    }
    if (t === '"') {
      const close = quotedEnd(s, at, true);
      out.paint(at, close, "string");
      TOKEN.lastIndex = close;
      continue;
    }
    if (t[0] === "@") {
      out.paint(at, end, "decorator");
      words++;
      continue;
    }
    if (t === "{") {
      depth++;
      naming = false;
      continue;
    }
    if (t === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) block = null;
      continue;
    }
    if (t === "(") {
      parens++;
      continue;
    }
    if (t === ")") {
      parens = Math.max(0, parens - 1);
      continue;
    }
    if (/^-?\d/.test(t)) {
      out.paint(at, end, "number");
      continue;
    }
    // A word.
    const first = parens === 0 && words === 0;
    if (parens === 0) words++;
    if (depth === 0 && first && BLOCKS.has(t)) {
      out.paint(at, end, "keyword");
      block = t;
      naming = true;
    } else if (naming) {
      out.paint(at, end, "type", "type-definition");
      naming = false;
    } else if (/^\s*\(/.test(s.slice(end, end + 8))) {
      out.paint(at, end, "function");
    } else if (CONSTANT.test(t)) {
      out.paint(at, end, "keyword");
    } else if (depth > 0 && first) {
      out.paint(at, end, "plain", "definition");
    } else if (depth > 0 && parens === 0 && words === 2 && block && WITH_FIELDS.has(block)) {
      out.paint(at, end, "type");
    }
  }
}
