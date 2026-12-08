import type { HighlightDetail, HighlightKind, HighlightToken } from "../../../application/ports/syntax-highlighter.port.js";

/** What a lexer found in a whole text: a kind (and detail) for each character it coloured. */
export class Paints {
  private readonly kind: (HighlightKind | undefined)[];
  private readonly detail: (HighlightDetail | undefined)[];

  constructor(readonly text: string) {
    this.kind = new Array(text.length);
    this.detail = new Array(text.length);
  }

  paint(from: number, to: number, kind: HighlightKind, detail?: HighlightDetail): void {
    for (let i = Math.max(0, from); i < to && i < this.text.length; i++) {
      this.kind[i] = kind;
      this.detail[i] = detail;
    }
  }

  /** Puts what was found in a part of the text (`part`, which starts at `at`) in its place. */
  paste(part: Paints, at: number): void {
    for (let i = 0; i < part.text.length; i++) {
      if (part.kind[i]) this.paint(at + i, at + i + 1, part.kind[i]!, part.detail[i]);
    }
  }

  /** One token list per line, runs of the same colour joined. */
  lines(): HighlightToken[][] {
    const s = this.text;
    const out: HighlightToken[][] = [[]];
    let i = 0;
    while (i < s.length) {
      if (s[i] === "\n") {
        out.push([]);
        i++;
        continue;
      }
      const kind = this.kind[i] ?? "plain";
      const detail = this.detail[i];
      let j = i + 1;
      while (j < s.length && s[j] !== "\n" && (this.kind[j] ?? "plain") === kind && this.detail[j] === detail) j++;
      out[out.length - 1].push(detail ? { text: s.slice(i, j), kind, detail } : { text: s.slice(i, j), kind });
      i = j;
    }
    return out;
  }
}

/** Where a quoted string that opens at `at` ends (after its closing quote), backslash escapes skipped; at the line's end if `oneLine`. */
export function quotedEnd(s: string, at: number, oneLine: boolean, escapes = true): number {
  const q = s[at];
  let i = at + 1;
  while (i < s.length) {
    const c = s[i];
    if (escapes && c === "\\") i += 2;
    else if (c === q) return i + 1;
    else if (oneLine && c === "\n") return i;
    else i++;
  }
  return s.length;
}

/** Where `close` ends, searching from `from`; the text's end if it never comes. */
export function endOf(s: string, close: string, from: number): number {
  const at = s.indexOf(close, from);
  return at < 0 ? s.length : at + close.length;
}

/** Where the line that `at` is on ends (its "\n", or the text's end). */
export function lineEnd(s: string, at: number): number {
  const n = s.indexOf("\n", at);
  return n < 0 ? s.length : n;
}
