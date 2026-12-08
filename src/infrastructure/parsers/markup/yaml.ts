import type { Paints } from "./paints.js";

const CONSTANT = /^(true|false|yes|no|on|off|null|~)$/i;
const NUMBER = /^[-+]?(?:0x[0-9a-fA-F_]+|0o[0-7_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][-+]?\d+)?|\.inf|\.nan)$/i;
/** `|`, `>-`, `|+2`: a block scalar; the lines below it that are indented more are its text. */
const BLOCK_SCALAR = /^[|>][-+0-9]*(?=\s*(#|$))/;

/** Where a quoted scalar that opens at `at` ends: `''` is a quote in a single-quoted one, `\` escapes in a double-quoted one. */
function quoteEnd(line: string, at: number): number {
  const q = line[at];
  for (let i = at + 1; i < line.length; i++) {
    if (q === '"' && line[i] === "\\") i++;
    else if (line[i] === q) {
      if (q === "'" && line[i + 1] === "'") i++;
      else return i + 1;
    }
  }
  return line.length;
}

/**
 * Where the key of a `key: value` line that starts at `at` ends (before its colon), or -1.
 * A colon is the key's only when a space or the line's end follows it (`http://x` is not a key).
 */
function keyEnd(line: string, at: number): number {
  let i = at;
  if (line[i] === '"' || line[i] === "'") i = quoteEnd(line, i);
  else if (/[[\]{},#&*!|>%@`]/.test(line[i] ?? "#")) return -1;
  for (; i < line.length; i++) {
    if (line[i] === "#" && /\s/.test(line[i - 1] ?? " ")) return -1;
    if (line[i] === ":" && (i + 1 === line.length || /\s/.test(line[i + 1]))) {
      let end = i;
      while (end > at && /\s/.test(line[end - 1])) end--;
      return end > at ? end : -1;
    }
  }
  return -1;
}

/**
 * YAML: keys as the names of what they define, values as strings, numbers or constants
 * (`true`, `null`, `~`), anchors and aliases (`&base`, `*base`), tags (`!!str`, `!Ref`),
 * comments, document markers and directives, and the text of block scalars (`run: |`).
 */
export function lexYaml(s: string, out: Paints): void {
  /** While inside a block scalar: the column its lines must be indented past. */
  let block: number | null = null;
  let offset = 0;
  for (const line of s.split("\n")) {
    const at = offset;
    offset += line.length + 1;
    const indent = line.length - line.trimStart().length;
    if (block !== null) {
      if (line.trim() === "" || indent > block) {
        out.paint(at + indent, at + line.length, "string");
        continue;
      }
      block = null;
    }
    if (line.startsWith("%")) {
      out.paint(at, at + line.length, "keyword", "preprocessor");
      continue;
    }
    let i = indent;
    let node = indent;
    if (/^(---|\.\.\.)(\s|$)/.test(line)) {
      out.paint(at, at + 3, "keyword");
      i = 3;
    }
    // `- - item`: the dashes of sequence entries.
    while (line[i] === "-" && (i + 1 === line.length || /\s/.test(line[i + 1]))) {
      node = i;
      i++;
      while (line[i] === " " || line[i] === "\t") i++;
    }
    if (line[i] === "?" && /\s/.test(line[i + 1] ?? " ")) i += 2;
    const key = keyEnd(line, i);
    if (key > 0) {
      out.paint(at + i, at + key, "function", "definition");
      node = i;
      i = line.indexOf(":", key) + 1;
    }
    if (value(line, i, at, out)) block = node;
  }
}

/** Colours a value from `i` to the line's end; true when it opens a block scalar. */
function value(line: string, i: number, at: number, out: Paints): boolean {
  while (i < line.length) {
    const c = line[i];
    if (c === " " || c === "\t") {
      i++;
      continue;
    }
    if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      out.paint(at + i, at + line.length, "comment");
      return false;
    }
    // `&anchor`, `*alias`, `!tag`
    if (c === "&" || c === "*" || c === "!") {
      const end = i + (line.slice(i).match(/^\S+/)?.[0].length ?? 1);
      out.paint(at + i, at + end, c === "!" ? "keyword" : "type");
      i = end;
      continue;
    }
    const block = line.slice(i).match(BLOCK_SCALAR);
    if (block) {
      out.paint(at + i, at + i + block[0].length, "keyword");
      value(line, i + block[0].length, at, out);
      return true;
    }
    if (c === "[" || c === "{") {
      flow(line, i, at, out);
      return false;
    }
    if (c === '"' || c === "'") {
      const end = quoteEnd(line, i);
      out.paint(at + i, at + end, "string");
      i = end;
      continue;
    }
    // A plain scalar, up to a comment.
    let end = i;
    while (end < line.length && !(line[end] === "#" && /\s/.test(line[end - 1]))) end++;
    while (end > i && /\s/.test(line[end - 1])) end--;
    scalar(line.slice(i, end), at + i, out);
    i = end;
  }
  return false;
}

/** `[a, b]`, `{ key: 1 }`: values and keys inside flow collections. */
function flow(line: string, i: number, at: number, out: Paints): void {
  while (i < line.length) {
    const c = line[i];
    if (c === "#" && /\s/.test(line[i - 1] ?? " ")) {
      out.paint(at + i, at + line.length, "comment");
      return;
    }
    if (c === '"' || c === "'") {
      const end = quoteEnd(line, i);
      let next = end;
      while (line[next] === " ") next++;
      out.paint(at + i, at + end, line[next] === ":" ? "function" : "string", line[next] === ":" ? "definition" : undefined);
      i = end;
      continue;
    }
    if (/[\s[\]{},:]/.test(c)) {
      i++;
      continue;
    }
    let end = i;
    while (end < line.length && !/[[\]{},]/.test(line[end]) && !(line[end] === ":" && /[\s[\]{},]/.test(line[end + 1] ?? " "))) end++;
    let last = end;
    while (last > i && /\s/.test(line[last - 1])) last--;
    if (line[end] === ":") out.paint(at + i, at + last, "function", "definition");
    else scalar(line.slice(i, last), at + i, out);
    i = end;
  }
}

function scalar(text: string, at: number, out: Paints): void {
  if (!text) return;
  if (CONSTANT.test(text)) out.paint(at, at + text.length, "keyword");
  else if (NUMBER.test(text)) out.paint(at, at + text.length, "number");
  else if (/^[&*!]/.test(text)) out.paint(at, at + text.length, "type");
  else out.paint(at, at + text.length, "string");
}
