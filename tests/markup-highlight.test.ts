import { describe, it, expect } from "vitest";
import { MarkupHighlighter } from "../src/infrastructure/parsers/markup/markup-highlighter.js";
import { TsHighlighter } from "../src/infrastructure/parsers/typescript/ts-highlighter.js";
import { loadLanguageSupport } from "../src/infrastructure/language-support.js";
import type { HighlightToken } from "../src/application/ports/syntax-highlighter.port.js";

const hl = new MarkupHighlighter([new TsHighlighter()]);
/** Each coloured token as "kind/detail:text". */
const painted = (line: HighlightToken[]) =>
  line.filter((t) => t.kind !== "plain" || t.detail).map((t) => `${t.kind}${t.detail ? "/" + t.detail : ""}:${t.text}`);
const run = (path: string, src: string) => {
  const lines = src.split("\n");
  const out = hl.highlight(path, lines)!;
  expect(out).toHaveLength(lines.length);
  expect(out.map((l) => l.map((t) => t.text).join(""))).toEqual(lines);
  return out.map(painted);
};

describe("MarkupHighlighter", () => {
  it("is loaded with the other highlighters, for every language it names", async () => {
    const { highlighters } = await loadLanguageSupport();
    for (const ext of [".html", ".xml", ".svg", ".json", ".yaml", ".yml", ".prisma"]) {
      expect(highlighters.some((h) => h.supportedExtensions.includes(ext))).toBe(true);
    }
    expect(hl.highlight("a.ts", ["x"])).toBeNull();
    expect(hl.highlight("a.json", [])).toEqual([]);
  });

  it("colours HTML: tags, attributes, values, comments, entities and the doctype", () => {
    const [doctype, comment, div] = run(
      "page.html",
      ['<!DOCTYPE html>', "<!-- a", "b -->", '<div class="a" (click)="go()" hidden>Tom &amp; Jerry</div>'].join("\n"),
    ).filter((_, i) => i !== 1);
    expect(doctype).toEqual(["keyword/preprocessor:<!DOCTYPE html>"]);
    expect(comment).toEqual(["comment:b -->"]);
    expect(div).toEqual([
      "keyword:div",
      "function:class",
      'string:"a"',
      "function:(click)",
      'string:"go()"',
      "function:hidden",
      "string/character:&amp;",
      "keyword:div",
    ]);
  });

  it("colours a page's scripts in their own language, and JSON-LD as JSON", () => {
    const out = run("page.html", ['<script lang="ts">', "const n: number = f(1);", "</script>", '<script type="application/ld+json">{"a": 1}</script>'].join("\n"));
    expect(out[1]).toEqual(expect.arrayContaining(["keyword:const", "keyword:number", "function:f", "number:1"]));
    expect(out[3]).toEqual(expect.arrayContaining(["function/definition:\"a\"", "number:1"]));
  });

  it("colours XML: the declaration, namespaced tags and CDATA", () => {
    const out = run("a.xml", ['<?xml version="1.0"?>', "<ns:root xmlns:ns='urn:x'><![CDATA[ a < b ]]><item/></ns:root>"].join("\n"));
    expect(out[0]).toEqual(["keyword/preprocessor:<?xml", "function:version", 'string:"1.0"', "keyword/preprocessor:?>"]);
    expect(out[1]).toEqual(["keyword:ns:root", "function:xmlns:ns", "string:'urn:x'", "keyword:<![CDATA[", "keyword:]]>", "keyword:item", "keyword:ns:root"]);
  });

  it("colours JSON: keys, strings, numbers, constants and the comments of JSONC", () => {
    const out = run("tsconfig.json", ['{ "a": "x", "b": -1.5e3, // note', '  "c": [true, null, "y"] }'].join("\n"));
    expect(out[0]).toEqual(['function/definition:"a"', 'string:"x"', 'function/definition:"b"', "number:-1.5e3", "comment:// note"]);
    expect(out[1]).toEqual(['function/definition:"c"', "keyword:true", "keyword:null", 'string:"y"']);
  });

  it("colours YAML: keys, values, comments, anchors, tags, flow collections and block scalars", () => {
    const out = run(
      "ci.yml",
      [
        "---",
        "on: [push, pull_request] # when",
        "env: { NODE: 20, DEBUG: 'true' }",
        "steps:",
        "  - uses: actions/checkout@v4",
        "  - run: |",
        "      npm test: all",
        "",
        "      echo done",
        "base: &base",
        "  url: http://x.com:8080",
        "other: *base",
        "tag: !!str 123",
        "off: ~",
      ].join("\n"),
    );
    expect(out[0]).toEqual(["keyword:---"]);
    expect(out[1]).toEqual(["function/definition:on", "string:push", "string:pull_request", "comment:# when"]);
    expect(out[2]).toEqual(["function/definition:env", "function/definition:NODE", "number:20", "function/definition:DEBUG", "string:'true'"]);
    expect(out[4]).toEqual(["function/definition:uses", "string:actions/checkout@v4"]);
    expect(out[5]).toEqual(["function/definition:run", "keyword:|"]);
    // The block's lines are its text, even one that looks like a key.
    expect(out[6]).toEqual(["string:npm test: all"]);
    expect(out[8]).toEqual(["string:echo done"]);
    expect(out[9]).toEqual(["function/definition:base", "type:&base"]);
    expect(out[10]).toEqual(["function/definition:url", "string:http://x.com:8080"]);
    expect(out[11]).toEqual(["function/definition:other", "type:*base"]);
    expect(out[12]).toEqual(["function/definition:tag", "keyword:!!str", "number:123"]);
    expect(out[13]).toEqual(["function/definition:off", "keyword:~"]);
  });

  it("colours Prisma: blocks, fields and their types, attributes, functions and comments", () => {
    const out = run(
      "schema.prisma",
      [
        "datasource db {",
        '  url = env("DATABASE_URL")',
        "}",
        "/// A user",
        "model User {",
        "  id    Int    @id @default(autoincrement())",
        "  posts Post[] // theirs",
        "  @@index([email])",
        "}",
        "enum Role {",
        "  ADMIN",
        "}",
      ].join("\n"),
    );
    expect(out[0]).toEqual(["keyword:datasource", "type/type-definition:db"]);
    expect(out[1]).toEqual(["plain/definition:url", "function:env", 'string:"DATABASE_URL"']);
    expect(out[3]).toEqual(["comment/doc:/// A user"]);
    expect(out[4]).toEqual(["keyword:model", "type/type-definition:User"]);
    expect(out[5]).toEqual(["plain/definition:id", "type:Int", "decorator:@id", "decorator:@default", "function:autoincrement"]);
    expect(out[6]).toEqual(["plain/definition:posts", "type:Post", "comment:// theirs"]);
    expect(out[7]).toEqual(["decorator:@@index"]);
    expect(out[9]).toEqual(["keyword:enum", "type/type-definition:Role"]);
    expect(out[10]).toEqual(["plain/definition:ADMIN"]);
  });

  it("reads a large file in one pass", () => {
    const lines = Array.from({ length: 20000 }, (_, i) => `<p a="${i}">x</p>`);
    const started = Date.now();
    expect(hl.highlight("big.html", lines)).toHaveLength(lines.length);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
