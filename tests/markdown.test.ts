import { describe, it, expect } from "vitest";
import { markdownHtml } from "../src/interfaces/html/markdown.js";

const LINKS = { origin: "https://gitlab.test", project: "https://gitlab.test/team/api", mergeRequests: "/team/api/-/merge_requests" };
const md = (s: string) => markdownHtml(s, LINKS);

describe("Markdown of descriptions and comments", () => {
  it("renders headings, emphasis, code, quotes and rules", () => {
    expect(md("## Why\n\nIt **failed** on *some* ~~old~~ `a<b>` input.\nSame paragraph.")).toBe(
      "<h2>Why</h2><p>It <strong>failed</strong> on <em>some</em> <del>old</del> <code>a&lt;b&gt;</code> input.\nSame paragraph.</p>",
    );
    expect(md("```ts\nconst a = '<b>';\n```")).toBe('<pre data-lang="ts"><code>const a = &#39;&lt;b&gt;&#39;;</code></pre>');
    expect(md("> quoted\n> more\n\n---\nafter")).toBe("<blockquote><p>quoted\nmore</p></blockquote><hr><p>after</p>");
    expect(md("snake_case_name and __bold__")).toBe("<p>snake_case_name and <strong>bold</strong></p>");
    expect(md("line one  \nline two")).toBe("<p>line one<br>\nline two</p>");
  });

  it("renders lists, nested lists and task lists", () => {
    expect(md("- a\n  - b\n- [x] done\n- [ ] todo")).toBe(
      '<ul><li>a<ul><li>b</li></ul></li><li class="task"><input type="checkbox" disabled checked> done</li><li class="task"><input type="checkbox" disabled> todo</li></ul>',
    );
    expect(md("3. three\n4. four")).toBe('<ol start="3"><li>three</li><li>four</li></ol>');
  });

  it("renders tables", () => {
    expect(md("| A | B |\n|---|:-:|\n| 1 | `x|y` |")).toBe(
      '<div class="mdtable"><table><thead><tr><th>A</th><th style="text-align:center">B</th></tr></thead>' +
        '<tbody><tr><td>1</td><td style="text-align:center"><code>x|y</code></td></tr></tbody></table></div>',
    );
  });

  it("escapes HTML and refuses links that could run script", () => {
    expect(md("<script>alert(1)</script>")).toBe("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
    expect(md('<img src=x onerror="alert(1)">')).toBe("<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p>");
    expect(md("[x](javascript:alert(1)) [y](data:text/html,hi) [z](//evil.test)")).not.toContain("<a");
    expect(md('[a"b](https://x.test/"onmouseover="alert(1))')).not.toMatch(/href="[^"]*"onmouseover/);
  });

  it("keeps merge requests in diffmap and sends the rest to GitLab or the web", () => {
    expect(md("See !43, #7 and https://gitlab.test/team/api/-/merge_requests/41?tab=x.")).toBe(
      '<p>See <a href="/team/api/-/merge_requests/43" class="mdref">!43</a>, ' +
        '<a href="https://gitlab.test/team/api/-/issues/7" target="_blank" rel="noopener noreferrer">#7</a> and ' +
        '<a href="/team/api/-/merge_requests/41?tab=x">https://gitlab.test/team/api/-/merge_requests/41?tab=x</a>.</p>',
    );
    expect(md("[docs](https://example.test/a_(b))")).toBe('<p><a href="https://example.test/a_(b)" target="_blank" rel="noopener noreferrer">docs</a></p>');
    // Attachments are on GitLab; images are shown as links, as the page loads none from elsewhere.
    expect(md("![shot](/uploads/abc/s.png)")).toBe(
      '<p><a href="https://gitlab.test/team/api/uploads/abc/s.png" title="Image" target="_blank" rel="noopener noreferrer"><span class="mdimg">shot</span></a></p>',
    );
  });

  it("links @mentions to the person, and leaves e-mail addresses alone", () => {
    expect(md("Thanks @sara_k, and @omar.h. Mail a@b.test")).toBe(
      '<p>Thanks <a href="https://gitlab.test/sara_k" class="mdmention" target="_blank" rel="noopener noreferrer">@sara_k</a>, and ' +
        '<a href="https://gitlab.test/omar.h" class="mdmention" target="_blank" rel="noopener noreferrer">@omar.h</a>. Mail a@b.test</p>',
    );
    expect(markdownHtml("hi @ali")).toBe('<p>hi <span class="mdmention">@ali</span></p>');
    expect(md("`@not` [@x](https://x.test)")).not.toContain("mdmention");
  });

  it("shows known :emoji: and leaves the rest as typed", () => {
    expect(markdownHtml("Ship it :rocket: at 10:30:00 :nope:", { emoji: { rocket: "🚀" } })).toBe(
      '<p>Ship it <span class="mdemoji" title=":rocket:">🚀</span> at 10:30:00 :nope:</p>',
    );
    expect(md("`:rocket:`")).toBe("<p><code>:rocket:</code></p>");
  });

  it("renders collapsible sections", () => {
    expect(md("<details>\n<summary>Logs **here**</summary>\n\n- one\n\n</details>\nafter")).toBe(
      '<details class="mddet"><summary>Logs <strong>here</strong></summary><ul><li>one</li></ul></details><p>after</p>',
    );
    expect(md("<details open>\nonly text\n</details>")).toBe('<details class="mddet" open><summary>Details</summary><p>only text</p></details>');
  });

  it("shows a suggested change as the lines it puts in", () => {
    expect(md("Try:\n```suggestion:-0+0\n  return <b>;\n```")).toBe(
      '<p>Try:</p><div class="mdsug"><div class="mdsugh">Suggested change</div><pre><code><span class="mdsa">  return &lt;b&gt;;</span></code></pre></div>',
    );
    expect(md("```suggestion:-1+1\n```")).toBe(
      '<div class="mdsug"><div class="mdsugh">Suggested change, for 3 lines</div><pre><code><span class="mdsd">Removes these lines</span></code></pre></div>',
    );
  });

  it("can be put in a page as code: it needs nothing from outside itself", () => {
    const again = new Function(`return ${markdownHtml.toString()}`)() as typeof markdownHtml;
    expect(again("**a** !1", LINKS)).toBe(md("**a** !1"));
  });
});
