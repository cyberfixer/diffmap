/**
 * GitLab-flavoured Markdown for descriptions and comments: headings, paragraphs, emphasis,
 * code, fenced code blocks, quotes, lists and task lists, tables, links, rules, @mentions,
 * collapsible sections (<details>) and suggested changes (```suggestion).
 *
 * Safe by construction: every character of the text is escaped, and only the markup made
 * here is HTML. Links go to http(s), mailto or a path; anything else (javascript:) stays text.
 * Images are shown as links (the page loads no images from elsewhere).
 *
 * The same function renders a description on the server and comments in the browser
 * (its source is put in the page), so it uses nothing from outside its own body.
 */
/** GitLab's names of the emoji diffmap knows: shown for :name: in Markdown, offered for reactions and as you type. */
export const EMOJI: Record<string, string> = {
  thumbsup: "👍", "+1": "👍", thumbsdown: "👎", "-1": "👎", smile: "😄", laughing: "😆", joy: "😂", slight_smile: "🙂",
  sweat_smile: "😅", tada: "🎉", heart: "❤️", rocket: "🚀", eyes: "👀", confused: "😕", thinking: "🤔", sob: "😭",
  white_check_mark: "✅", x: "❌", "100": "💯", fire: "🔥", pray: "🙏", clap: "👏", raised_hands: "🙌", ok_hand: "👌",
  muscle: "💪", sparkles: "✨", bulb: "💡", warning: "⚠️", question: "❓", bug: "🐛", star: "⭐", wave: "👋",
};

export interface MarkdownLinks {
  /** GitLab's address, e.g. "https://gitlab.company.com": its merge request links open in diffmap. */
  origin?: string;
  /** The project's page on GitLab, for `#12` (issues) and `/uploads/...` (attachments). */
  project?: string;
  /** diffmap's path of the project's merge requests, for `!12`, e.g. "/team/api/-/merge_requests". */
  mergeRequests?: string;
  /** Emoji by name, for `:rocket:` (EMOJI; passed in, as the function uses nothing from outside itself). */
  emoji?: Record<string, string>;
}

export function markdownHtml(src: string, links: MarkdownLinks = {}): string {
  const esc = (s: string): string =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const origin = (links.origin || "").replace(/\/+$/, "");
  const project = (links.project || "").replace(/\/+$/, "");
  const mrBase = (links.mergeRequests || "").replace(/\/+$/, "");

  /** Where a link goes, or null when it may not be a link. In-diffmap paths come back with `inside`. */
  function target(raw: string): { href: string; inside: boolean } | null {
    let url = raw.trim().replace(/^<|>$/g, "");
    if (!url) return null;
    if (/^\/uploads\//.test(url) && project) url = project + url;
    if (/^(https?:|mailto:)/i.test(url)) {
      // A merge request (or a project's list of them) on this GitLab: its page in diffmap.
      if (origin && url.toLowerCase().startsWith(origin.toLowerCase() + "/")) {
        const path = url.slice(origin.length);
        if (/^\/(?!-\/)[^?#]+?\/-\/merge_requests(\/\d+)?\/?([?#].*)?$/.test(path)) return { href: path, inside: true };
      }
      return { href: url, inside: false };
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return null; // javascript:, data: and the like
    if (url.startsWith("//")) return null;
    return { href: url, inside: url.startsWith("#") || url.startsWith("/") };
  }
  function anchor(t: { href: string; inside: boolean }, inner: string, title?: string): string {
    const out = t.inside ? "" : ' target="_blank" rel="noopener noreferrer"';
    return `<a href="${esc(t.href)}"${title ? ` title="${esc(title)}"` : ""}${out}>${inner}</a>`;
  }

  // ── text within a block ──
  /** `inLink`: the text of a link, which can't hold another (a mention). */
  function inline(text: string, inLink = false): string {
    const held: string[] = [];
    const hold = (html: string): string => `\u0000${held.push(html) - 1}\u0000`;
    let s = text;
    // Code first: nothing inside it is markup.
    s = s.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_m, _t: string, code: string) => hold(`<code>${esc(code.replace(/^ (.*) $/, "$1"))}</code>`));
    // A backslash keeps the next character as it is.
    s = s.replace(/\\([\\`*_{}[\]()#+\-.!~|<>])/g, (_m, c: string) => hold(esc(c)));
    s = s.replace(/<br\s*\/?>/gi, () => hold("<br>"));
    // <https://...>
    s = s.replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/gi, (m, url: string) => {
      const t = target(url);
      return t ? hold(anchor(t, esc(url))) : m;
    });
    // ![alt](src) and [text](href "title")
    s = s.replace(/(!?)\[((?:[^[\]\u0000]|\[[^[\]]*\])*)\]\(\s*(<[^>]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"([^"]*)")?\s*\)/g,
      (m, bang: string, label: string, url: string, title?: string) => {
        const t = target(url);
        if (!t) return m;
        if (bang) return hold(anchor(t, `<span class="mdimg">${esc(label || "image")}</span>`, title || "Image"));
        return hold(anchor(t, inline(label, true), title));
      });
    s = esc(s);
    // Bare web addresses.
    s = s.replace(/\bhttps?:\/\/[^\s<>"\u0000]*[^\s<>"\u0000.,;:!?'")\]]/g, (url) => {
      const raw = url.replace(/&amp;/g, "&");
      const t = target(raw);
      return t ? hold(anchor(t, url)) : url;
    });
    // @mentions, before emphasis so a_name_like_this stays whole: to the person's GitLab page.
    if (!inLink) s = s.replace(/(^|[^\w.\/@])@([A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_-])?)/g, (_m, before: string, user: string) =>
      before + hold(origin
        ? `<a href="${esc(origin)}/${esc(user)}" class="mdmention" target="_blank" rel="noopener noreferrer">@${esc(user)}</a>`
        : `<span class="mdmention">@${esc(user)}</span>`));
    // :name: of a known emoji.
    const emoji = links.emoji || {};
    s = s.replace(/:([a-z0-9_+-]+):/g, (m, name: string) =>
      Object.prototype.hasOwnProperty.call(emoji, name) ? hold(`<span class="mdemoji" title=":${esc(name)}:">${esc(emoji[name])}</span>`) : m);
    s = s
      .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, "$1<strong>$2</strong>")
      .replace(/(^|[^*\w])\*(?=[^\s*])([\s\S]*?[^\s*])\*(?!\*)/g, "$1<em>$2</em>")
      .replace(/(^|[^\w])_(?=[^\s_])([\s\S]*?[^\s_])_(?!\w)/g, "$1<em>$2</em>")
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
    // GitLab references within the project: !12 (in diffmap) and #12 (an issue, on GitLab).
    s = s.replace(/(^|[\s([])([!#])(\d+)\b/g, (m, before: string, kind: string, n: string) => {
      if (kind === "!" && mrBase) return before + hold(`<a href="${esc(mrBase)}/${n}" class="mdref">!${n}</a>`);
      if (kind === "#" && project) return before + hold(anchor({ href: `${project}/-/issues/${n}`, inside: false }, `#${n}`));
      return m;
    });
    // Two spaces or a backslash at the end of a line: a line break.
    s = s.replace(/(?: {2,}|\\)\n/g, "<br>\n").replace(/ +$/, "");
    for (let i = 0; i < 5 && s.includes("\u0000"); i++) s = s.replace(/\u0000(\d+)\u0000/g, (_m, i2: string) => held[Number(i2)]);
    return s;
  }

  // ── blocks ──
  const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
  const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
  const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const QUOTE = /^ {0,3}>/;
  const ITEM = /^( *)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
  const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const indentOf = (l: string): number => (l.match(/^ */) as RegExpMatchArray)[0].length;
  const cells = (l: string): string[] => {
    const t = l.trim().replace(/^\|/, "").replace(/\|$/, "");
    const out: string[] = [];
    let cur = "";
    let code = false;
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (c === "\\" && t[i + 1] === "|") { cur += "|"; i++; continue; }
      if (c === "`") code = !code;
      if (c === "|" && !code) { out.push(cur.trim()); cur = ""; continue; }
      cur += c;
    }
    out.push(cur.trim());
    return out;
  };
  const startsBlock = (l: string, next: string | undefined): boolean =>
    FENCE.test(l) || /^ {0,3}<details( open)?>\s*$/i.test(l) || HEADING.test(l) || RULE.test(l) || QUOTE.test(l) || ITEM.test(l) || (l.includes("|") && next !== undefined && TABLE_SEP.test(next) && next.includes("-"));

  function blocks(lines: string[], depth: number): string {
    if (depth > 12) return `<p>${inline(lines.join("\n"))}</p>`;
    const out: string[] = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const fence = line.match(FENCE);
      if (fence) {
        const close = new RegExp(`^ {0,3}${fence[1][0] === "`" ? "`" : "~"}{${fence[1].length},}\\s*$`);
        const code: string[] = [];
        for (i++; i < lines.length && !close.test(lines[i]); i++) code.push(lines[i]);
        i++;
        // A suggested change (GitLab's ```suggestion:-0+0): the lines it puts in place of the commented ones.
        const sug = /^suggestion(?::-(\d+)\+(\d+))?$/.exec(fence[2]);
        if (sug) {
          const more = Number(sug[1] || 0) + Number(sug[2] || 0);
          const what = more ? `Suggested change, for ${more + 1} lines` : "Suggested change";
          const body = code.length
            ? code.map((l) => `<span class="mdsa">${esc(l) || " "}</span>`).join("")
            : `<span class="mdsd">Removes ${more ? "these lines" : "this line"}</span>`;
          out.push(`<div class="mdsug"><div class="mdsugh">${what}</div><pre><code>${body}</code></pre></div>`);
          continue;
        }
        const lang = fence[2] ? ` data-lang="${esc(fence[2])}"` : "";
        out.push(`<pre${lang}><code>${esc(code.join("\n"))}</code></pre>`);
        continue;
      }
      // A collapsible section, as GitLab allows: <details>, an optional <summary>, then Markdown.
      const det = line.match(/^ {0,3}<details( open)?>\s*$/i);
      if (det) {
        const inner: string[] = [];
        let level = 1;
        for (i++; i < lines.length; i++) {
          if (/^ {0,3}<details( open)?>\s*$/i.test(lines[i])) level++;
          if (/^ {0,3}<\/details>\s*$/i.test(lines[i]) && --level === 0) break;
          inner.push(lines[i]);
        }
        i++;
        let summary = "Details";
        const at = inner.findIndex((l) => l.trim());
        const sm = at >= 0 ? inner[at].match(/^\s*<summary>(.*)<\/summary>\s*$/i) : null;
        if (sm) { summary = sm[1]; inner.splice(at, 1); }
        out.push(`<details class="mddet"${det[1] ? " open" : ""}><summary>${inline(summary)}</summary>${blocks(inner, depth + 1)}</details>`);
        continue;
      }
      const heading = line.match(HEADING);
      if (heading) {
        out.push(`<h${heading[1].length}>${inline(heading[2] || "")}</h${heading[1].length}>`);
        i++;
        continue;
      }
      if (RULE.test(line)) { out.push("<hr>"); i++; continue; }
      if (QUOTE.test(line)) {
        const inner: string[] = [];
        for (; i < lines.length && lines[i].trim() && (QUOTE.test(lines[i]) || !startsBlock(lines[i], lines[i + 1])); i++) {
          inner.push(lines[i].replace(/^ {0,3}> ?/, ""));
        }
        out.push(`<blockquote>${blocks(inner, depth + 1)}</blockquote>`);
        continue;
      }
      if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes("-")) {
        const head = cells(line);
        const align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : /^:-/.test(c) ? "left" : ""));
        const style = (k: number) => (align[k] ? ` style="text-align:${align[k]}"` : "");
        let html = `<div class="mdtable"><table><thead><tr>${head.map((c, k) => `<th${style(k)}>${inline(c)}</th>`).join("")}</tr></thead><tbody>`;
        for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) {
          const row = cells(lines[i]);
          html += `<tr>${head.map((_c, k) => `<td${style(k)}>${inline(row[k] ?? "")}</td>`).join("")}</tr>`;
        }
        out.push(html + "</tbody></table></div>");
        continue;
      }
      const item = line.match(ITEM);
      if (item) {
        const base = item[1].length;
        const ordered = /\d/.test(item[2]);
        const start = ordered ? parseInt(item[2], 10) : 1;
        const items: { lines: string[]; loose: boolean; width: number }[] = [];
        let blankBefore = false;
        while (i < lines.length) {
          const l = lines[i];
          const m = l.match(ITEM);
          if (m && m[1].length === base && /\d/.test(m[2]) === ordered) {
            if (items.length && blankBefore) items[items.length - 1].loose = true;
            items.push({ lines: [m[3] ?? ""], loose: false, width: m[1].length + m[2].length + 1 });
            blankBefore = false;
            i++;
            continue;
          }
          if (!l.trim()) {
            // A blank line ends the list unless what follows still belongs to it.
            const next = lines.slice(i + 1).find((x) => x.trim());
            if (next === undefined) break;
            const nm = next.match(ITEM);
            if (indentOf(next) > base || (nm && nm[1].length === base && /\d/.test(nm[2]) === ordered)) {
              items[items.length - 1].lines.push("");
              blankBefore = true;
              i++;
              continue;
            }
            break;
          }
          const cur = items[items.length - 1];
          if (indentOf(l) > base) {
            cur.lines.push(l.slice(Math.min(indentOf(l), cur.width)));
            if (blankBefore) cur.loose = true;
            blankBefore = false;
            i++;
            continue;
          }
          // Lazy continuation of the item's paragraph.
          if (!blankBefore && !startsBlock(l, lines[i + 1])) { cur.lines.push(l.trim()); i++; continue; }
          break;
        }
        const loose = items.some((it) => it.loose);
        const lis = items.map((it) => {
          let body = it.lines;
          let box = "";
          const task = (body[0] || "").match(/^\[([ xX])\](?:\s+|$)(.*)$/);
          if (task) {
            box = `<input type="checkbox" disabled${task[1] === " " ? "" : " checked"}> `;
            body = [task[2], ...body.slice(1)];
          }
          let html = blocks(body, depth + 1);
          if (!loose) html = html.replace(/^<p>([\s\S]*?)<\/p>/, "$1");
          return `<li${task ? ' class="task"' : ""}>${box}${html}</li>`;
        });
        const attrs = ordered && start !== 1 ? ` start="${start}"` : "";
        out.push(ordered ? `<ol${attrs}>${lis.join("")}</ol>` : `<ul>${lis.join("")}</ul>`);
        continue;
      }
      // A paragraph: up to a blank line or the start of another block.
      const para: string[] = [line.replace(/^\s+/, "")];
      for (i++; i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1]); i++) para.push(lines[i].replace(/^\s+/, ""));
      out.push(`<p>${inline(para.join("\n"))}</p>`);
    }
    return out.join("");
  }

  return blocks(String(src || "").replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"), 0);
}
