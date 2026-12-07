import { describe, it, expect } from "vitest";
import { renderMarkdown as md } from "../src/interfaces/html/markdown.js";

describe("comments as Markdown", () => {
  it("bold, italic, strikethrough and code; snake_case stays as it is", () => {
    expect(md("**b** *i* ~~s~~ `a*b*` snake_case_name")).toBe(
      "<p><strong>b</strong> <em>i</em> <del>s</del> <code>a*b*</code> snake_case_name</p>",
    );
  });

  it("keeps line breaks, and splits paragraphs on a blank line", () => {
    expect(md("one\ntwo\n\nthree")).toBe("<p>one<br>two</p><p>three</p>");
  });

  it("fenced code, headings, quotes, rules", () => {
    expect(md("```ts\nconst a = <b>1</b>;\n```")).toBe('<pre data-lang="ts"><code>const a = &lt;b&gt;1&lt;/b&gt;;</code></pre>');
    expect(md("## Title")).toBe("<h2>Title</h2>");
    expect(md("> quoted\n> more")).toBe("<blockquote><p>quoted<br>more</p></blockquote>");
    expect(md("---")).toBe("<hr>");
  });

  it("lists: nested, numbered, tasks, and a numbered list after a bulleted one", () => {
    expect(md("- a\n  - b\n- [x] done\n\n1. one\n2. two")).toBe(
      '<ul><li>a<ul><li>b</li></ul></li><li class="task"><input type="checkbox" disabled checked> done</li></ul><ol><li>one</li><li>two</li></ol>',
    );
  });

  it("tables", () => {
    expect(md("| a | b |\n|---|--:|\n| 1 | 2 |")).toBe(
      '<table><thead><tr><th>a</th><th style="text-align:right">b</th></tr></thead><tbody><tr><td>1</td><td style="text-align:right">2</td></tr></tbody></table>',
    );
  });

  it("links: http(s) and the project's uploads; images become links", () => {
    expect(md("[spec](https://e.com/a?b=1&c=2) https://e.com/x.")).toBe(
      '<p><a href="https://e.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">spec</a> <a href="https://e.com/x" target="_blank" rel="noopener noreferrer">https://e.com/x</a>.</p>',
    );
    expect(md("![shot](/uploads/ab/s.png)", { base: "https://gl/team/api" })).toBe(
      '<p><a href="https://gl/team/api/uploads/ab/s.png" target="_blank" rel="noopener noreferrer"><span class="mdimg">shot</span></a></p>',
    );
  });

  it("never lets HTML or script links through", () => {
    expect(md("<script>alert(1)</script><img src=x onerror=alert(1)>")).toBe(
      "<p>&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;</p>",
    );
    expect(md("[x](javascript:alert)")).toBe("<p>x</p>");
    expect(md('[x](//evil.com) [y](https://e.com/"onmouseover=alert(1))')).not.toMatch(/href="\/\/|" onmouseover/);
    expect(md("`</code><script>`")).toBe("<p><code>&lt;/code&gt;&lt;script&gt;</code></p>");
  });
});
