import { endOf, quotedEnd, type Paints } from "./paints.js";

const NAME = /[A-Za-z_:][\w:.-]*/y;
const ATTRIBUTE = /[^\s"'<>\/=]+/y;
const ENTITY = /&(?:#\d+|#[xX][0-9a-fA-F]+|[A-Za-z][\w]*);/y;

/**
 * The text of an element whose content is code (`<script>`, `<style>` in HTML), from
 * `from` to `to`, and its attributes in lowercase (`type`, `lang`), for the caller to colour.
 */
export type Embed = (tag: string, attributes: Map<string, string>, from: number, to: number) => void;

/**
 * HTML and XML: tag names, attribute names and values, comments, `<!DOCTYPE>`, `<?xml ?>`,
 * CDATA sections and character references (`&amp;`). In HTML, the content of `<script>`
 * and `<style>` goes to `embed`.
 */
export function lexMarkup(s: string, out: Paints, html: boolean, embed?: Embed): void {
  let i = 0;
  let amp = -1; // the next "&" (searched again only once passed, so a long file is read once)
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (amp !== Infinity && amp < i) amp = s.indexOf("&", i);
    if (amp < 0) amp = Infinity;
    if (amp !== Infinity && (lt < 0 || amp < lt)) {
      ENTITY.lastIndex = amp;
      const m = ENTITY.exec(s);
      if (m) out.paint(amp, amp + m[0].length, "string", "character");
      i = amp + (m ? m[0].length : 1);
      continue;
    }
    if (lt < 0) return;
    i = lt;
    if (s.startsWith("<!--", i)) {
      const end = endOf(s, "-->", i + 4);
      out.paint(i, end, "comment");
      i = end;
    } else if (s.startsWith("<![CDATA[", i)) {
      const close = s.indexOf("]]>", i + 9);
      out.paint(i, i + 9, "keyword");
      if (close >= 0) out.paint(close, close + 3, "keyword");
      i = close < 0 ? s.length : close + 3;
    } else if (s[i + 1] === "!") {
      // <!DOCTYPE html>, <!ENTITY ...>
      const end = endOf(s, ">", i);
      out.paint(i, end, "keyword", "preprocessor");
      i = end;
    } else if (s[i + 1] === "?") {
      // <?xml version="1.0"?>
      NAME.lastIndex = i + 2;
      const name = NAME.exec(s);
      const nameEnd = i + 2 + (name ? name[0].length : 0);
      out.paint(i, nameEnd, "keyword", "preprocessor");
      i = attributes(s, nameEnd, out, new Map());
      if (s.startsWith("?>", i - 2)) out.paint(i - 2, i, "keyword", "preprocessor");
    } else {
      const closing = s[i + 1] === "/";
      NAME.lastIndex = i + (closing ? 2 : 1);
      const name = NAME.exec(s);
      if (!name) {
        i++;
        continue;
      }
      out.paint(name.index, name.index + name[0].length, "keyword");
      const attrs = new Map<string, string>();
      i = attributes(s, name.index + name[0].length, out, attrs);
      const tag = name[0].toLowerCase();
      if (html && !closing && (tag === "script" || tag === "style") && s[i - 1] === ">" && s[i - 2] !== "/") {
        // Raw text up to its closing tag.
        const close = s.toLowerCase().indexOf(`</${tag}`, i);
        const to = close < 0 ? s.length : close;
        embed?.(tag, attrs, i, to);
        i = to;
      }
    }
  }
}

/** Colours a tag's attributes from `i`; returns where the tag ends (after its `>`), and fills `attrs`. */
function attributes(s: string, i: number, out: Paints, attrs: Map<string, string>): number {
  while (i < s.length) {
    const c = s[i];
    if (c === ">") return i + 1;
    if ((c === "/" || c === "?") && s[i + 1] === ">") return i + 2;
    if (c === "<") return i; // a tag left open
    if (/\s/.test(c) || c === "/" || c === "?") {
      i++;
      continue;
    }
    ATTRIBUTE.lastIndex = i;
    const name = ATTRIBUTE.exec(s);
    if (!name) {
      // A stray quote or "=": the rest of it is a value.
      if (c === '"' || c === "'") {
        const end = quotedEnd(s, i, false, false);
        out.paint(i, end, "string");
        i = end;
      } else i++;
      continue;
    }
    out.paint(i, i + name[0].length, "function");
    i += name[0].length;
    let j = i;
    while (/\s/.test(s[j] ?? "")) j++;
    if (s[j] !== "=") {
      attrs.set(name[0].toLowerCase(), "");
      continue;
    }
    j++;
    while (/\s/.test(s[j] ?? "")) j++;
    let end = j;
    if (s[j] === '"' || s[j] === "'") end = quotedEnd(s, j, false, false);
    else while (end < s.length && !/[\s>]/.test(s[end])) end++;
    out.paint(j, end, "string");
    attrs.set(name[0].toLowerCase(), s.slice(j, end).replace(/^["']|["']$/g, ""));
    i = end;
  }
  return i;
}
