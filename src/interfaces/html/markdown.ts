/**
 * Comments and descriptions as Markdown (GitLab's flavour, the common parts): headings,
 * bold, italic, strikethrough, inline code and fenced code blocks, links and bare URLs,
 * lists (nested, numbered, task lists), quotes, tables and rules. A line break is kept
 * as a line break, as GitLab does in comments.
 *
 * Safe by construction: the text is HTML-escaped before anything is turned into markup,
 * links go only to http(s), mailto or the same site, and images are shown as links
 * (GitLab's pictures need its sign-in, and the page loads no pictures from elsewhere).
 *
 * One implementation for both sides: MARKDOWN_SOURCE runs in the browser (the map and
 * the overview add comments without reloading) and, through renderMarkdown, on the server.
 * Kept free of template-literal syntax and backslash escapes that change inside a TS string.
 */
export const MARKDOWN_SOURCE = String.raw`
function diffmapMarkdown(src, opts) {
  opts = opts || {};
  var base = (opts.base || '').replace(/\/+$/, '');
  function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  /** A link target that is safe to follow, or null. GitLab's own "/uploads/..." are the project's. */
  function href(u) {
    u = u.trim();
    if (/^\/uploads\//.test(u) && base) return base + u;
    if (/^(https?:\/\/|mailto:)/i.test(u) || /^\/(?!\/)/.test(u) || /^#/.test(u)) return u;
    return null;
  }
  function link(text, u) {
    var h = href(u);
    return h ? '<a href="' + esc(h) + '" target="_blank" rel="noopener noreferrer">' + text + '</a>' : text;
  }

  function inline(s) {
    var keep = [];
    function hold(html) { keep.push(html); return '\u0000' + (keep.length - 1) + '\u0000'; }
    // Code spans first: nothing inside them is Markdown.
    s = s.replace(/(` + "`" + String.raw`+)([^` + "`" + String.raw`]|[^` + "`" + String.raw`][\s\S]*?[^` + "`" + String.raw`])\1(?!` + "`" + String.raw`)/g, function (_, t, code) {
      return hold('<code>' + esc(code.replace(/^ (.*) $/, '$1')) + '</code>');
    });
    // Images (as links), links and bare URLs, kept aside so their URLs are not read as Markdown.
    s = s.replace(/!\[([^\]\n]*)\]\(([^()\s]+)(?:\s+"[^"]*")?\)/g, function (_, alt, u) {
      return hold(link('<span class="mdimg">' + esc(alt || 'image') + '</span>', u));
    });
    s = s.replace(/\[([^\]\n]+)\]\(([^()\s]+)(?:\s+"[^"]*")?\)/g, function (_, t, u) {
      return hold(link(inline(t), u));
    });
    s = s.replace(/<(https?:\/\/[^\s>]+)>/g, function (_, u) { return hold(link(esc(u), u)); });
    s = s.replace(/\bhttps?:\/\/[^\s<]*[^\s<.,:;!?)\]'"]/g, function (u) { return hold(link(esc(u), u)); });
    s = esc(s);
    s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
      .replace(/\*(?=[^\s*])([^*]*?[^\s*])\*/g, '<em>$1</em>')
      .replace(/(^|[^\w])_(?=[^\s_])([^_]*?[^\s_])_(?!\w)/g, '$1<em>$2</em>')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
    return s.replace(/\u0000(\d+)\u0000/g, function (_, i) { return keep[Number(i)]; });
  }

  var lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  var out = [];
  var i = 0;
  function blank(l) { return !l || /^\s*$/.test(l); }
  var LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  var FENCE = /^\s{0,3}(` + "`" + String.raw`{3,}|~{3,})\s*([\w+#.-]*)/;
  var RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
  var TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  function startsBlock(l) {
    return FENCE.test(l) || /^\s{0,3}#{1,6}\s/.test(l) || /^\s{0,3}>/.test(l) || LIST.test(l) || RULE.test(l);
  }
  function cells(l) { return l.trim().replace(/^\||\|$/g, '').split('|').map(function (c) { return c.trim(); }); }

  while (i < lines.length) {
    var l = lines[i];
    if (blank(l)) { i++; continue; }
    var m;
    if ((m = FENCE.exec(l))) {
      var fence = m[1], body = [];
      i++;
      while (i < lines.length && !(lines[i].trim().indexOf(fence) === 0 && lines[i].trim().replace(new RegExp('^' + fence[0] + '+'), '') === '')) body.push(lines[i++]);
      i++;
      var lang = m[2] && m[2] !== 'suggestion' ? ' data-lang="' + esc(m[2]) + '"' : '';
      out.push('<pre' + lang + '><code>' + esc(body.join('\n')) + '</code></pre>');
      continue;
    }
    if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l))) {
      var n = m[1].length;
      out.push('<h' + n + '>' + inline(m[2]) + '</h' + n + '>');
      i++;
      continue;
    }
    if (RULE.test(l)) { out.push('<hr>'); i++; continue; }
    if (/^\s{0,3}>/.test(l)) {
      var quoted = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) quoted.push(lines[i++].replace(/^\s{0,3}>\s?/, ''));
      out.push('<blockquote>' + diffmapMarkdown(quoted.join('\n'), opts) + '</blockquote>');
      continue;
    }
    if (l.indexOf('|') >= 0 && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].indexOf('-') >= 0) {
      var head = cells(l);
      var aligns = cells(lines[i + 1]).map(function (c) { return /^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : ''; });
      var td = function (tag, c, k) { return '<' + tag + (aligns[k] ? ' style="text-align:' + aligns[k] + '"' : '') + '>' + inline(c) + '</' + tag + '>'; }
      var t = '<table><thead><tr>' + head.map(function (c, k) { return td('th', c, k); }).join('') + '</tr></thead><tbody>';
      i += 2;
      while (i < lines.length && !blank(lines[i]) && lines[i].indexOf('|') >= 0) {
        t += '<tr>' + cells(lines[i++]).map(function (c, k) { return td('td', c, k); }).join('') + '</tr>';
      }
      out.push(t + '</tbody></table>');
      continue;
    }
    if (LIST.test(l)) {
      // Items with their indentation; a deeper item opens a list inside the one above it.
      var items = [];
      while (i < lines.length) {
        var li = LIST.exec(lines[i]);
        // A list of the other kind at the same depth is a list of its own.
        if (li && items.length && li[1].replace(/\t/g, '    ').length <= items[0].indent && /\d/.test(li[2]) !== items[0].ordered) break;
        if (li) { items.push({ indent: li[1].replace(/\t/g, '    ').length, ordered: /\d/.test(li[2]), start: parseInt(li[2], 10), text: li[3] }); i++; continue; }
        // A line that goes on with the item above (indented, or right after it).
        if (!blank(lines[i]) && !startsBlock(lines[i]) && items.length) { items[items.length - 1].text += '\n' + lines[i].trim(); i++; continue; }
        if (blank(lines[i]) && i + 1 < lines.length && LIST.test(lines[i + 1])) { i++; continue; }
        break;
      }
      var html = '', stack = [];
      items.forEach(function (it) {
        while (stack.length && it.indent < stack[stack.length - 1].indent) { html += '</li></' + stack.pop().tag + '>'; }
        var top = stack[stack.length - 1];
        if (!top || it.indent > top.indent) {
          var tag = it.ordered ? 'ol' : 'ul';
          stack.push({ indent: it.indent, tag: tag });
          html += '<' + tag + (it.ordered && it.start !== 1 ? ' start="' + it.start + '"' : '') + '>';
        } else html += '</li>';
        var text = it.text, task = /^\[([ xX])\]\s+/.exec(text);
        var box = task ? '<input type="checkbox" disabled' + (task[1] === ' ' ? '' : ' checked') + '> ' : '';
        if (task) text = text.slice(task[0].length);
        html += '<li' + (task ? ' class="task"' : '') + '>' + box + inline(text).replace(/\n/g, '<br>');
      });
      while (stack.length) html += '</li></' + stack.pop().tag + '>';
      out.push(html);
      continue;
    }
    var para = [];
    while (i < lines.length && !blank(lines[i]) && (!para.length || !startsBlock(lines[i]))) para.push(lines[i++]);
    out.push('<p>' + inline(para.join('\n')).replace(/\n/g, '<br>') + '</p>');
  }
  return out.join('');
}
`;

const render = new Function(`${MARKDOWN_SOURCE}; return diffmapMarkdown;`)() as (src: string, opts?: { base?: string }) => string;

/**
 * Markdown as safe HTML. `base`: the project's web address, for GitLab's own
 * `/uploads/...` links in comments.
 */
export function renderMarkdown(src: string, opts: { base?: string } = {}): string {
  return render(src, opts);
}

/** How rendered Markdown looks, for any page that shows it (inside an element of class "md"). */
export const MARKDOWN_STYLE = `
  .md { overflow-wrap:anywhere; }
  .md > :first-child { margin-top:0; } .md > :last-child { margin-bottom:0; }
  .md p, .md ul, .md ol, .md pre, .md blockquote, .md table { margin:0 0 8px; }
  .md p { color:inherit; }
  .md h1, .md h2, .md h3, .md h4, .md h5, .md h6 { margin:12px 0 6px; font-weight:600; line-height:1.3; }
  .md h1 { font-size:1.35em; } .md h2 { font-size:1.2em; } .md h3 { font-size:1.08em; } .md h4, .md h5, .md h6 { font-size:1em; }
  .md ul, .md ol { padding-left:22px; } .md li + li { margin-top:2px; } .md li > ul, .md li > ol { margin:2px 0 0; }
  .md li.task { list-style:none; margin-left:-18px; } .md li.task input { margin:0 4px 0 0; vertical-align:-1px; }
  .md code { font-family:var(--mono, 'IBM Plex Mono', ui-monospace, monospace); font-size:.92em; padding:1px 4px; border-radius:4px;
             background:var(--hover); }
  .md pre { padding:8px 10px; border-radius:6px; background:var(--hover); overflow:auto; white-space:pre; }
  .md pre code { padding:0; background:none; font-size:12.5px; }
  .md blockquote { padding:0 0 0 10px; border-left:3px solid var(--line-strong); color:var(--muted); }
  .md table { border-collapse:collapse; display:block; overflow:auto; }
  .md th, .md td { border:1px solid var(--line); padding:4px 8px; text-align:left; }
  .md th { font-weight:600; background:var(--hover); }
  .md hr { border:0; border-top:1px solid var(--line); margin:10px 0; }
  .md a { color:var(--accent); }
  .md .mdimg::before { content:"🖼 "; }`;
