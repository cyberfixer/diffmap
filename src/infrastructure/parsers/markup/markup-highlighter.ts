import { extname } from "node:path";
import type { HighlightToken, SyntaxHighlighterPort } from "../../../application/ports/syntax-highlighter.port.js";
import { lexJson } from "./json.js";
import { lexMarkup, type Embed } from "./markup.js";
import { Paints } from "./paints.js";
import { lexPrisma } from "./prisma.js";
import { lexYaml } from "./yaml.js";

type Lexer = (text: string, out: Paints, embed: Embed) => void;

const html: Lexer = (text, out, embed) => lexMarkup(text, out, true, embed);
const xml: Lexer = (text, out) => lexMarkup(text, out, false);
const json: Lexer = (text, out) => lexJson(text, out);
const yaml: Lexer = (text, out) => lexYaml(text, out);
const prisma: Lexer = (text, out) => lexPrisma(text, out);

const LEXERS: Record<string, Lexer> = {
  ".html": html,
  ".htm": html,
  ".xhtml": html,
  ".xml": xml,
  ".svg": xml,
  ".xsd": xml,
  ".xsl": xml,
  ".xslt": xml,
  ".wsdl": xml,
  ".plist": xml,
  ".entitlements": xml,
  ".storyboard": xml,
  ".xib": xml,
  ".xaml": xml,
  ".axaml": xml,
  ".csproj": xml,
  ".vbproj": xml,
  ".fsproj": xml,
  ".props": xml,
  ".targets": xml,
  ".resx": xml,
  ".json": json,
  ".jsonc": json,
  ".json5": json,
  ".geojson": json,
  ".webmanifest": json,
  ".yaml": yaml,
  ".yml": yaml,
  ".prisma": prisma,
};

/** The language of a `<script>`'s content, by its `type` or `lang`: an extension, or null when it is not code. */
function scriptLanguage(attrs: Map<string, string>): string | null {
  const lang = (attrs.get("lang") ?? "").toLowerCase();
  const type = (attrs.get("type") ?? "").toLowerCase();
  if (lang === "ts" || lang === "tsx" || /typescript/.test(type)) return ".ts";
  if (/json/.test(type)) return ".json";
  if (!type || /^(module|text\/babel|(text|application)\/(x-)?(java|ecma)script)$/.test(type)) return ".js";
  return null;
}

/**
 * Colours languages that describe data and documents rather than code: HTML and XML,
 * JSON, YAML, and Prisma schemas. Their code is not searched for symbols; this only
 * colours it. In HTML, a `<script>` is coloured by the highlighter of its language
 * among `embedded` (JavaScript, TypeScript).
 */
export class MarkupHighlighter implements SyntaxHighlighterPort {
  readonly supportedExtensions = Object.keys(LEXERS);

  constructor(private readonly embedded: readonly SyntaxHighlighterPort[] = []) {}

  highlight(path: string, lines: string[]): HighlightToken[][] | null {
    const lexer = LEXERS[extname(path).toLowerCase()];
    if (!lexer) return null;
    if (lines.length === 0) return [];
    const text = lines.join("\n");
    const out = new Paints(text);
    lexer(text, out, (tag, attrs, from, to) => this.embed(tag, attrs, text, from, to, out));
    const result = out.lines();
    return result.length === lines.length ? result : null;
  }

  private embed(tag: string, attrs: Map<string, string>, text: string, from: number, to: number, out: Paints): void {
    if (tag !== "script" || from >= to) return;
    const ext = scriptLanguage(attrs);
    const code = text.slice(from, to);
    if (ext === ".json") {
      const part = new Paints(code);
      lexJson(code, part);
      out.paste(part, from);
      return;
    }
    const hl = ext ? this.embedded.find((h) => h.supportedExtensions.includes(ext)) : undefined;
    const tokens = hl?.highlight(`script${ext}`, code.split("\n"));
    if (!tokens) return;
    let at = from;
    for (const line of tokens) {
      for (const t of line) {
        if (t.kind !== "plain" || t.detail) out.paint(at, at + t.text.length, t.kind, t.detail);
        at += t.text.length;
      }
      at++; // the line break
    }
  }
}
