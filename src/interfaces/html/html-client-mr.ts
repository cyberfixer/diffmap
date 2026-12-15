/**
 * Browser script added only when the page shows a merge/pull request from the service:
 * shows existing comment threads on their lines and files, lets the reviewer comment on
 * any line (click its line number) or on a file as a whole (Comment, by its name),
 * reply, react, edit or delete a comment, resolve a thread, and approve; the Details panel shows the pipeline, approvals, assignees,
 * reviewers, labels and participants, and edits labels, assignees and reviewers.
 * Talks to the diffmap server, which calls GitLab as the signed-in user.
 * Kept free of template-literal syntax so it can live in a TS string.
 */
import { EMOJI, markdownHtml } from "./markdown.js";
import { QUICK_ACTIONS } from "../../application/quick-actions.js";

export const MR_CLIENT_SCRIPT = `
(function () {
  var M = DIFFMAP.mr, G = window.diffmap;
  if (!M || !G) return;
  var markdownHtml = ${markdownHtml.toString()};

  function byId(i) { return document.getElementById(i); }
  function qa(q, root) { return [].slice.call((root || document).querySelectorAll(q)); }
  function h(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function when(iso) {
    var d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }
  function toast(msg) {
    var t = h('div', 'toast', msg);
    t.setAttribute('role', 'status');
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 5000);
  }

  function post(path, body) { return send('POST', path, body); }
  // Changes made from this page (comments, approvals...): a copy of the page loaded
  // before one of them is out of date.
  var writes = 0;
  function send(method, path, body) {
    return fetch(M.apiBase + path, {
      method: method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401) throw new Error('Your sign-in has expired. Reload the page to sign in again.');
        if (!r.ok) throw new Error(j.error || ('Request failed (' + r.status + ')'));
        writes++;
        return j;
      });
    });
  }

  // ── find code rows ──
  var cardByPath = {};
  qa('.fsec').forEach(function (c) { cardByPath[c.dataset.path] = c; });
  /** Where the comments on a file as a whole go: under its name, above its code. */
  function fileBox(card) {
    var box = card.querySelector('.fcs');
    if (!box) { box = h('div', 'fcs'); card.insertBefore(box, card.querySelector('.fh').nextSibling); }
    return box;
  }
  function onFile(p) { return p.oldLine === null && p.newLine === null; }
  /** The row of a comment's line: in this page, or in card (of a page loaded in the background). */
  function rowFor(p, card) {
    card = card || cardByPath[p.path];
    if (!card || onFile(p)) return null;
    var rows = qa('.code > .dl', card); // not the rows of "what changed since you viewed it"
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], o = r.querySelector('.lo').textContent, n = r.querySelector('.ln').textContent;
      if (p.newLine !== null ? n === String(p.newLine) : (o === String(p.oldLine) && r.classList.contains('del'))) return r;
    }
    return null;
  }
  function lineInfo(row) {
    var card = row.closest('.fsec, .caller');
    var o = row.querySelector('.lo').textContent, n = row.querySelector('.ln').textContent;
    var out = card.classList.contains('caller'); // a caller outside the diff, shown in the usages panel
    return {
      path: card.dataset.path,
      oldLine: out || row.classList.contains('add') || !o ? null : Number(o),
      newLine: row.classList.contains('del') || !n ? null : Number(n),
      code: row.querySelector('.tx').textContent,
      outside: out
    };
  }
  function insertAfterRow(row, el) {
    var at = row, n = row.nextElementSibling;
    while (n && (n.classList.contains('thread') || n.classList.contains('composer'))) { at = n; n = n.nextElementSibling; }
    at.parentNode.insertBefore(el, at.nextSibling);
  }

  // ── threads ──
  // A thread can show twice (on its line and in the Overview), so each comment and
  // thread keeps its elements, and a change (edit, reaction, resolve) redraws them all.
  var notesById = {};   // note id -> { n: note, d: its thread, els: [elements] }
  var threadsById = {}; // thread id -> { d: thread, els: [elements], rsv: [resolve buttons] }

  function mine(u) { return !!(M.user && u && u.username === M.user.username); }
  function svg(paths) {
    return '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">' + paths + '</svg>';
  }
  var ICON = {
    smile: svg('<circle cx="8" cy="8" r="6.25"></circle><path d="M5.5 9.5c.6.9 1.5 1.4 2.5 1.4s1.9-.5 2.5-1.4"></path><path class="dot" d="M6 6.4h.01M10 6.4h.01"></path>'),
    edit: svg('<path d="M10.5 2.5l3 3L6 13H3v-3z"></path><path d="M9 4l3 3"></path>'),
    more: svg('<path class="dot" d="M8 3.5h.01M8 8h.01M8 12.5h.01"></path>'),
    resolve: svg('<circle cx="8" cy="8" r="6.25"></circle><path d="M5.4 8.2l1.8 1.8 3.5-3.7"></path>'),
    redo: svg('<path d="M12.5 3.5v3h-3"></path><path d="M12.3 6.4A5 5 0 1 0 13 9.5"></path>'),
    copy: svg('<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"></rect><path d="M10.5 3.5v-.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5"></path>')
  };
  function iconBtn(cls, label, icon) {
    var b = h('button', 'nbtn ' + cls);
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.innerHTML = icon;
    return b;
  }

  // GitLab's names for emoji, and the ones offered in the picker.
  var EMOJI = ${JSON.stringify(EMOJI)};
  var PICK = ['thumbsup', 'thumbsdown', 'smile', 'laughing', 'joy', 'tada', 'heart', 'rocket', 'eyes', 'confused',
    'thinking', 'sweat_smile', 'white_check_mark', 'x', '100', 'fire', 'pray', 'clap', 'raised_hands', 'ok_hand',
    'muscle', 'sparkles', 'bulb', 'warning', 'question', 'bug', 'star', 'wave'];
  function emoji(name) { return EMOJI[name] || ':' + name + ':'; }
  /** "You, Sara K and 2 others" */
  function names(users) {
    var list = users.map(function (u) { return mine(u) ? 'You' : u.name; });
    if (list.length <= 3) return list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1] : list[0] || '';
    return list.slice(0, 2).join(', ') + ' and ' + (list.length - 2) + ' others';
  }
  function hasMine(rec, name) {
    return (rec.n.awards || []).some(function (a) { return a.name === name && a.users.some(mine); });
  }

  // ── small pop-overs: the emoji picker and a comment's ⋮ menu ──
  var pop = null;
  function closePop() { if (pop) { pop.anchor.setAttribute('aria-expanded', 'false'); pop.el.remove(); pop = null; } }
  function openPop(anchor, el) {
    var again = pop && pop.anchor === anchor;
    closePop();
    if (again) return; // a second click on the same button closes it
    document.body.appendChild(el);
    var r = anchor.getBoundingClientRect(), w = el.offsetWidth, hgt = el.offsetHeight;
    var left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
    var top = r.bottom + 4 + hgt > window.innerHeight - 8 ? Math.max(8, r.top - 4 - hgt) : r.bottom + 4;
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    pop = { el: el, anchor: anchor };
    anchor.setAttribute('aria-expanded', 'true');
    var first = el.querySelector('button');
    if (first) first.focus();
  }
  document.addEventListener('mousedown', function (e) {
    if (pop && !pop.el.contains(e.target) && !pop.anchor.contains(e.target)) closePop();
  }, true);
  document.addEventListener('keydown', function (e) {
    if (pop && e.key === 'Escape') { e.stopPropagation(); var a = pop.anchor; closePop(); a.focus(); }
  }, true);
  window.addEventListener('scroll', function (e) { if (pop && !pop.el.contains(e.target)) closePop(); }, true);
  window.addEventListener('resize', closePop);

  function openPicker(anchor, rec) {
    var p = h('div', 'epick');
    p.setAttribute('role', 'dialog');
    p.setAttribute('aria-label', 'Add reaction');
    PICK.forEach(function (name) {
      var on = hasMine(rec, name);
      var b = h('button', on ? 'me' : '', EMOJI[name]);
      b.type = 'button';
      b.title = ':' + name + ':';
      b.setAttribute('aria-label', name.replace(/_/g, ' '));
      b.setAttribute('aria-pressed', String(on));
      b.addEventListener('click', function () { closePop(); toggleAward(rec, name, !on); });
      p.appendChild(b);
    });
    openPop(anchor, p);
  }

  function openMenu(anchor, rec, el) {
    var m = h('div', 'nmenu');
    m.setAttribute('role', 'menu');
    function item(label, cls, fn) {
      var b = h('button', cls, label);
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.addEventListener('click', function () { closePop(); fn(); });
      m.appendChild(b);
    }
    item('Copy link', '', function () {
      var link = M.webUrl + '#note_' + rec.n.id;
      var p = navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject(new Error());
      p.then(function () { toast('Link copied.'); }, function () { window.prompt('Copy the link to this comment:', link); });
    });
    if (mine(rec.n.author)) {
      item('Edit comment', '', function () { startEdit(el, rec); });
      item('Delete comment', 'danger', function () { deleteNote(rec); });
    }
    openPop(anchor, m);
  }

  // ── a confirmation, like GitLab's "Delete comment?" ──
  function confirmBox(title, text, okLabel) {
    return new Promise(function (resolve) {
      var dlg = h('dialog', 'cdlg');
      dlg.setAttribute('aria-label', title);
      dlg.appendChild(h('h2', '', title));
      dlg.appendChild(h('p', '', text));
      var row = h('div', 'row');
      var no = h('button', 'hbtn', 'Cancel'), ok = h('button', 'hbtn danger', okLabel);
      no.type = ok.type = 'button';
      no.addEventListener('click', function () { dlg.close('no'); });
      ok.addEventListener('click', function () { dlg.close('ok'); });
      row.appendChild(no); row.appendChild(ok);
      dlg.appendChild(row);
      dlg.addEventListener('keydown', function (e) { if (e.key === 'Escape') e.stopPropagation(); });
      dlg.addEventListener('close', function () { resolve(dlg.returnValue === 'ok'); dlg.remove(); });
      document.body.appendChild(dlg);
      if (dlg.showModal) { dlg.showModal(); no.focus(); }
      else { dlg.remove(); resolve(window.confirm(title + '\\n' + text)); }
    });
  }

  // ── one comment: who and when, its actions, its text, its reactions ──
  function noteEl(n, d) {
    var rec = notesById[n.id];
    if (!rec) rec = notesById[n.id] = { n: n, d: d, els: [] };
    var el = h('div', 'note');
    el.dataset.note = n.id;
    rec.els.push(el);
    fillNote(el, rec);
    return el;
  }
  function fillNote(el, rec) {
    var n = rec.n;
    el.textContent = '';
    el.classList.remove('editing');
    var hd = h('div', 'nh'), who = h('span', 'who');
    if (window.diffmapBadges) who.appendChild(window.diffmapBadges.avatar(n.author, 'sm'));
    who.appendChild(h('b', '', n.author.name));
    var meta = ['@' + n.author.username, when(n.createdAt), rec.edited ? 'edited' : ''].filter(Boolean);
    who.appendChild(document.createTextNode(' ' + meta.join(' · ')));
    hd.appendChild(who);
    if (!M.readOnly) {
      var acts = h('span', 'nact');
      var d = rec.d;
      if (d && d.resolvable && d.notes[0] && d.notes[0].id === n.id) { // like GitLab: on the thread's first comment
        var rv = iconBtn('rsvic' + (d.resolved ? ' on' : ''), d.resolved ? 'Unresolve thread' : 'Resolve thread', ICON.resolve);
        rv.setAttribute('aria-pressed', String(!!d.resolved));
        rv.addEventListener('click', function () { toggleResolved(d, rv); });
        acts.appendChild(rv);
      }
      var react = iconBtn('eadd', 'Add reaction', ICON.smile);
      react.addEventListener('click', function () { openPicker(react, rec); });
      acts.appendChild(react);
      if (mine(n.author)) {
        var ed = iconBtn('', 'Edit comment', ICON.edit);
        ed.addEventListener('click', function () { startEdit(el, rec); });
        acts.appendChild(ed);
      }
      var more = iconBtn('', 'More actions', ICON.more);
      more.setAttribute('aria-haspopup', 'menu');
      more.addEventListener('click', function () { openMenu(more, rec, el); });
      acts.appendChild(more);
      hd.appendChild(acts);
    }
    el.appendChild(hd);
    var body = h('div', 'nb md');
    body.innerHTML = markdownHtml(n.body, M.md); // every character escaped; only its own markup is HTML
    body.dir = 'auto'; // Arabic and Hebrew comments read right to left
    el.appendChild(body);
    var aw = awardsEl(rec);
    if (aw) el.appendChild(aw);
  }
  function redraw(rec) {
    rec.els.forEach(function (el) { if (!el.classList.contains('editing')) fillNote(el, rec); });
  }

  function awardsEl(rec) {
    var list = rec.n.awards || [];
    if (!list.length) return null;
    var w = h('div', 'awards');
    list.forEach(function (a) {
      var me = a.users.some(mine);
      var b = h('button', 'aw' + (me ? ' me' : ''));
      b.type = 'button';
      b.appendChild(h('span', 'e', emoji(a.name)));
      b.appendChild(h('span', 'c', String(a.users.length)));
      b.title = names(a.users) + ' reacted with :' + a.name + ':';
      b.setAttribute('aria-pressed', String(me));
      if (M.readOnly) b.disabled = true;
      else b.addEventListener('click', function () { toggleAward(rec, a.name, !me); });
      w.appendChild(b);
    });
    if (!M.readOnly) {
      var add = iconBtn('eadd', 'Add reaction', ICON.smile);
      add.addEventListener('click', function () { openPicker(add, rec); });
      w.appendChild(add);
    }
    return w;
  }

  /** Give or take back a reaction: shown at once, then set to what GitLab says. */
  function toggleAward(rec, name, on) {
    var before = rec.n.awards || [];
    var me = { name: M.user.name, username: M.user.username, avatarUrl: M.user.avatarUrl };
    var after = before.map(function (a) {
      return { name: a.name, users: a.name === name ? a.users.filter(function (u) { return !mine(u); }) : a.users };
    });
    var g = after.filter(function (a) { return a.name === name; })[0];
    if (on) { if (!g) after.push(g = { name: name, users: [] }); g.users.push(me); }
    rec.n.awards = after.filter(function (a) { return a.users.length; });
    redraw(rec);
    send('POST', '/notes/' + rec.n.id + '/award', { name: name, on: on }).then(function (r) {
      rec.n.awards = r.awards;
      redraw(rec);
    }, function (e) {
      rec.n.awards = before;
      redraw(rec);
      toast(e.message);
    });
  }

  function startEdit(el, rec) {
    if (el.classList.contains('editing')) return;
    el.classList.add('editing');
    qa('.nb, .awards', el).forEach(function (x) { x.hidden = true; });
    var c = composer({
      label: 'Save changes',
      value: rec.n.body,
      suggest: rec.d ? suggestFor(rec.d.position, rec.d.outdated) : null,
      submit: function (body) { return send('PUT', '/notes/' + rec.n.id, { body: body }); },
      done: function (note) {
        rec.n.body = note.body;
        rec.edited = true;
        el.classList.remove('editing');
        redraw(rec);
        indexThreads();
      },
      cancel: function () { fillNote(el, rec); }
    });
    el.appendChild(c);
    var ta = c.querySelector('textarea');
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function deleteNote(rec) {
    confirmBox('Delete comment?', 'Are you sure you want to delete this comment?', 'Delete comment').then(function (ok) {
      if (!ok) return;
      send('DELETE', '/notes/' + rec.n.id, {}).then(function () {
        var d = rec.d;
        d.notes = d.notes.filter(function (x) { return x.id !== rec.n.id; });
        rec.els.forEach(function (el) { el.remove(); });
        delete notesById[rec.n.id];
        if (!d.notes.length) removeThread(d);
        else paintResolved(d); // the new first comment carries the ✓
        indexThreads();
        toast('Comment deleted.');
      }, function (e) { toast(e.message); });
    });
  }

  /** A thread whose last comment was deleted goes away everywhere it shows. */
  function removeThread(d) {
    var rec = threadsById[d.id];
    if (!rec) return;
    rec.els.forEach(function (t) {
      var row = t.previousElementSibling;
      while (row && (row.classList.contains('thread') || row.classList.contains('composer'))) row = row.previousElementSibling;
      var li = act && t.parentNode && t.parentNode.parentNode === act ? t.parentNode : null;
      (li || t).remove();
      if (row && row.classList.contains('dl')) {
        var n = row.nextElementSibling;
        if (!n || !n.classList.contains('thread')) row.classList.remove('has-c');
      }
    });
    delete threadsById[d.id];
    bump(-1);
    if (act && !act.children.length) act.appendChild(h('li', 'nil', 'No comments or approvals yet.'));
  }

  function paintResolved(d) {
    var rec = threadsById[d.id];
    if (!rec) return;
    rec.els.forEach(function (t) {
      t.classList.toggle('resolved', !!d.resolved);
      t.title = d.resolved ? 'Resolved' : '';
    });
    rec.rsv.forEach(function (b) { b.textContent = d.resolved ? 'Reopen thread' : 'Resolve thread'; });
    showUnresolved();
    var first = d.notes[0] && notesById[d.notes[0].id];
    if (first) redraw(first); // its ✓ icon
  }
  /** Resolve or reopen a thread; btn is disabled meanwhile. */
  function toggleResolved(d, btn) {
    btn.disabled = true;
    send('POST', '/discussions/' + encodeURIComponent(d.id) + '/resolve', { resolved: !d.resolved }).then(function (r) {
      d.resolved = r.resolved;
      paintResolved(d);
      indexThreads();
      toast(d.resolved ? 'Thread resolved.' : 'Thread reopened.');
    }, function (e) { toast(e.message); }).then(function () { btn.disabled = false; });
  }

  /** A new reply shows in every copy of its thread. */
  function addNote(d, note, except) {
    threadsById[d.id].els.forEach(function (t) {
      if (t === except) return;
      t.insertBefore(noteEl(note, d), t.querySelector(':scope > .tfoot, :scope > .composer'));
    });
  }

  /** Where an outdated thread was written: the commit, file and line of that earlier version. */
  function thenAt(d) {
    var p = d.position;
    if (onFile(p)) return null;
    return p.newLine !== null
      ? { sha: p.headSha, path: p.path, line: p.newLine }
      : { sha: p.baseSha, path: p.oldPath || p.path, line: p.oldLine };
  }
  var oldCode = {}; // thread id -> the request for its code then (a thread can show twice)
  /** "Outdated", and the code the thread was written on, as it was then. */
  function outdatedBox(d) {
    var box = h('div', 'tout'), at = thenAt(d), hd = h('div', 'toh');
    hd.appendChild(h('span', 'pill', 'Outdated'));
    hd.appendChild(h('span', '', d.newer
      ? (at ? 'On line ' + at.line + ' of a newer version, pushed after this page loaded. Reload to see it.' : 'On this file in a newer version, pushed after this page loaded.')
      : at
        ? 'On line ' + at.line + ' of an earlier version. The code has changed since.'
        : 'On this file in an earlier version. The file has changed since.'));
    box.appendChild(hd);
    if (!at || !at.sha) return box;
    if (!oldCode[d.id]) {
      oldCode[d.id] = fetch(M.apiBase + '/code?sha=' + encodeURIComponent(at.sha) + '&path=' + encodeURIComponent(at.path) + '&line=' + at.line,
        { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; });
    }
    oldCode[d.id].then(function (c) {
      if (!c || !c.lines || !c.lines.length) {
        box.appendChild(h('div', 'tom', 'The code of that version is not available here.'));
        return;
      }
      var pre = h('div', 'toc');
      c.lines.forEach(function (text, i) {
        var n = c.start + i, row = h('div', 'tol' + (n === at.line ? ' here' : ''));
        row.appendChild(h('span', 'ton', String(n)));
        row.appendChild(h('span', 'tot', text || ' '));
        pre.appendChild(row);
      });
      box.appendChild(pre);
    });
    return box;
  }

  function threadEl(d) {
    var rec = threadsById[d.id];
    if (!rec) rec = threadsById[d.id] = { d: d, els: [], rsv: [] };
    var t = h('div', 'thread' + (d.outdated ? ' outdated' : ''));
    t.dataset.id = d.id;
    if (d.outdated && d.position) t.appendChild(outdatedBox(d));
    rec.els.push(t);
    d.notes.forEach(function (n) { t.appendChild(noteEl(n, d)); });
    // Your pending replies to it (shown in each copy of the thread).
    if (draftsById) Object.keys(draftsById).forEach(function (k) { if (draftsById[k].dr.discussionId === d.id) t.appendChild(draftEl(draftsById[k].dr)); });
    if (!M.readOnly) { // view mode: read the thread, answer on the host
      var foot = h('div', 'tfoot');
      var rb = h('button', 'link', 'Reply…');
      rb.type = 'button';
      rb.addEventListener('click', function () {
        var c = composer({
          label: 'Reply',
          resolve: d.resolvable && !d.resolved,
          suggest: suggestFor(d.position, d.outdated),
          submit: function (body, andResolve) {
            return post('/discussions/' + encodeURIComponent(d.id) + '/notes', { body: body }).then(function (note) {
              if (!andResolve) return note;
              // Answered and settled in one step: the reply is kept even if resolving fails.
              return send('POST', '/discussions/' + encodeURIComponent(d.id) + '/resolve', { resolved: true }).then(function (r) {
                d.resolved = r.resolved;
                return note;
              }, function (e) { toast(e.message); return note; });
            });
          },
          done: function (note) {
            d.notes.push(note);
            t.insertBefore(noteEl(note, d), c);
            addNote(d, note, t);
            c.replaceWith(foot);
            paintResolved(d);
            indexThreads();
          },
          draft: function (body, andResolve) {
            return post('/drafts', { body: body, discussionId: d.id, resolve: andResolve });
          },
          drafted: function (r) { c.replaceWith(foot); addDraft(r.draft); },
          cancel: function () { c.replaceWith(foot); paintResolved(d); } // quick actions only may still have resolved it
        });
        foot.replaceWith(c);
        c.querySelector('textarea').focus();
      });
      foot.appendChild(rb);
      if (d.resolvable) {
        var rs = h('button', 'hbtn rsv');
        rs.type = 'button';
        rs.addEventListener('click', function () { toggleResolved(d, rs); });
        rec.rsv.push(rs);
        foot.appendChild(rs);
      }
      t.appendChild(foot);
    }
    paintResolved(d);
    return t;
  }

  /** A comment box. opts: label, hint, value, submit(body) -> Promise, done(result), cancel(). */
  // ── suggested changes: a block the author can apply in GitLab ──
  /**
   * The code of the line a comment is on, for "Insert suggestion": only a line of the new
   * version shown here (GitLab applies suggestions there), not a removed line, a file, or
   * a thread written on another version.
   */
  function suggestFor(p, outdated) {
    if (!p || outdated || onFile(p) || p.newLine === null) return null;
    var row = rowFor(p);
    var tx = row && row.querySelector('.tx');
    return tx ? tx.textContent : null;
  }
  // ── the comment editor, like GitLab's: Write and Preview, a Markdown toolbar with its
  // shortcuts, lists that carry on with Enter, and suggestions as you type (@ people,
  // : emoji, ~ labels). Every box that takes a comment uses it. ──
  function mdIcon(paths) { return '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">' + paths + '</svg>'; }
  var TOOL_ICON = {
    suggest: mdIcon('<path d="M3 4.5h6M3 8h4"></path><path d="M10.5 6.5l3 3-3 3"></path><path d="M3 11.5h7.5"></path>'),
    bold: '<b class="tg">B</b>',
    italic: '<i class="tg">I</i>',
    strike: '<s class="tg">S</s>',
    quote: mdIcon('<path d="M6 4.5h8M6 8h8M6 11.5h6"></path><path d="M2.75 3.5v9"></path>'),
    code: mdIcon('<path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5"></path>'),
    link: mdIcon('<path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.8.8"></path><path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.3 9a2.6 2.6 0 0 0 3.7 3.7l.8-.8"></path>'),
    ul: mdIcon('<path d="M6 4h8M6 8h8M6 12h8"></path><path class="dot" d="M2.5 4h.01M2.5 8h.01M2.5 12h.01"></path>'),
    ol: mdIcon('<path d="M6.5 4h7.5M6.5 8h7.5M6.5 12h7.5"></path><path d="M2.2 2.9l1-.5v3M2 8.6c.3-.5 1.6-.5 1.6.3 0 .7-1.6 1.2-1.6 1.8h1.7"></path>'),
    task: mdIcon('<rect x="2" y="2.5" width="4" height="4" rx=".8"></rect><path d="M2.4 11.4l1.1 1.1 2-2.3M8.5 4.5h5.5M8.5 11.5h5.5"></path>'),
    table: mdIcon('<rect x="2" y="3" width="12" height="10" rx="1"></rect><path d="M2 6.5h12M2 10h12M6.5 3v10"></path>'),
    details: mdIcon('<path d="M2.5 4.5l2 2 2-2"></path><path d="M9 5.5h4.5M2.5 10h11M2.5 13h8"></path>'),
    attach: mdIcon('<path d="M13 7.6l-5.3 5.3a3.2 3.2 0 0 1-4.6-4.6l5.6-5.6a2.1 2.1 0 0 1 3 3l-5.5 5.5a1 1 0 0 1-1.5-1.5l5-5"></path>')
  };
  var MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');
  var MOD = MAC ? '⌘' : 'Ctrl+';

  /** Put text in place of start..end and select selA..selB, keeping the browser's undo where it can. */
  function replaceRange(ta, start, end, text, selA, selB) {
    ta.focus();
    ta.setSelectionRange(start, end);
    var want = ta.value.slice(0, start) + text + ta.value.slice(end);
    if (typeof document.execCommand === 'function') {
      try { document.execCommand(text ? 'insertText' : 'delete', false, text); } catch (e) { /* set below */ }
    }
    if (ta.value !== want) ta.value = want; // no undo there, but the right text
    ta.setSelectionRange(selA, selB === undefined ? selA : selB);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  /** Bold, italic and the like: marks round the selection (or a word to type over); again takes them off. */
  function wrapSel(ta, pre, post, placeholder) {
    var a = ta.selectionStart, b = ta.selectionEnd, v = ta.value, sel = v.slice(a, b);
    if (v.slice(a - pre.length, a) === pre && v.slice(b, b + post.length) === post) {
      replaceRange(ta, a - pre.length, b + post.length, sel, a - pre.length, b - pre.length);
      return;
    }
    if (sel.length > pre.length + post.length && sel.indexOf(pre) === 0 && sel.slice(sel.length - post.length) === post) {
      var inner = sel.slice(pre.length, sel.length - post.length);
      replaceRange(ta, a, b, inner, a, a + inner.length);
      return;
    }
    var text = sel || placeholder;
    replaceRange(ta, a, b, pre + text + post, a + pre.length, a + pre.length + text.length);
  }
  /** A block (a table, a code block...) on lines of its own; sel is what to select in it. */
  function insertBlock(ta, text, selFrom, selTo, blankAround) {
    var a = ta.selectionStart, b = ta.selectionEnd, v = ta.value;
    var before = v.slice(0, a), after = v.slice(b);
    var lead = !before || /\\n\\n$/.test(before) ? '' : /\\n$/.test(before) ? (blankAround ? '\\n' : '') : (blankAround ? '\\n\\n' : '\\n');
    var tail = !after ? '' : /^\\n/.test(after) ? '' : '\\n';
    replaceRange(ta, a, b, lead + text + tail, a + lead.length + selFrom, a + lead.length + selTo);
  }
  var LIST_MARK = /^(\\s*)(> ?|[-*+] \\[[ xX]\\] |[-*+] |\\d+[.)] )/;
  /** Quote, bulleted, numbered and task lists: on each line of the selection; again takes them off. */
  function prefixLines(ta, kind) {
    var v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
    var s = v.lastIndexOf('\\n', a - 1) + 1;
    var e = v.indexOf('\\n', b > a && v.charAt(b - 1) === '\\n' ? b - 1 : b);
    if (e < 0) e = v.length;
    var lines = v.slice(s, e).split('\\n');
    var is = {
      quote: /^\\s*> ?/, ul: /^\\s*[-*+] (?!\\[[ xX]\\] )/, ol: /^\\s*\\d+[.)] /, task: /^\\s*[-*+] \\[[ xX]\\] /
    }[kind];
    var all = lines.every(function (l) { return is.test(l); });
    var n = 0;
    var out = lines.map(function (l) {
      if (all) return l.replace(is, function (m) { return m.match(/^\\s*/)[0]; });
      if (kind === 'quote') return '> ' + l;
      var m = l.match(LIST_MARK), indent = m ? m[1] : l.match(/^\\s*/)[0];
      var bare = m && !/^>/.test(m[2]) ? l.slice(m[0].length) : l.slice(indent.length);
      if (!bare && lines.length > 1) return l;
      n++;
      return indent + (kind === 'ul' ? '- ' : kind === 'ol' ? n + '. ' : '- [ ] ') + bare;
    }).join('\\n');
    if (a === b) replaceRange(ta, s, e, out, s + out.length);
    else replaceRange(ta, s, e, out, s, s + out.length);
  }
  var FENCE3 = '\\u0060\\u0060\\u0060';
  var TOOLS = [
    { k: 'bold', t: 'Bold', key: 'b', run: function (ta) { wrapSel(ta, '**', '**', 'bold text'); } },
    { k: 'italic', t: 'Italic', key: 'i', run: function (ta) { wrapSel(ta, '_', '_', 'italic text'); } },
    { k: 'strike', t: 'Strikethrough', key: 'X', run: function (ta) { wrapSel(ta, '~~', '~~', 'strikethrough'); } },
    { k: 'quote', t: 'Insert a quote', run: function (ta) { prefixLines(ta, 'quote'); } },
    { k: 'code', t: 'Insert code', key: 'e', run: function (ta) {
      var sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
      if (sel.indexOf('\\n') < 0 && (sel || ta.value.charAt(ta.selectionStart - 1) !== '\\n' && ta.selectionStart > 0)) wrapSel(ta, '\\u0060', '\\u0060', 'code');
      else insertBlock(ta, FENCE3 + '\\n' + sel + '\\n' + FENCE3, 4, 4 + sel.length);
    } },
    { k: 'link', t: 'Add a link', key: 'k', run: function (ta) {
      var a = ta.selectionStart, b = ta.selectionEnd, sel = ta.value.slice(a, b);
      if (/^https?:\\/\\/\\S+$/.test(sel)) replaceRange(ta, a, b, '[text](' + sel + ')', a + 1, a + 5);
      else replaceRange(ta, a, b, '[' + sel + '](url)', a + sel.length + 3, a + sel.length + 6);
    } },
    { k: 'ul', t: 'Add a bullet list', run: function (ta) { prefixLines(ta, 'ul'); } },
    { k: 'ol', t: 'Add a numbered list', run: function (ta) { prefixLines(ta, 'ol'); } },
    { k: 'task', t: 'Add a checklist', run: function (ta) { prefixLines(ta, 'task'); } },
    { k: 'details', t: 'Add a collapsible section', run: function (ta) {
      var sel = ta.value.slice(ta.selectionStart, ta.selectionEnd), open = '<details>\\n<summary>';
      var text = open + 'Click to expand</summary>\\n\\n' + sel + '\\n\\n</details>';
      insertBlock(ta, text, open.length, open.length + 15, true);
    } },
    { k: 'table', t: 'Add a table', run: function (ta) {
      insertBlock(ta, '| header | header |\\n| ------ | ------ |\\n| cell | cell |\\n| cell | cell |', 2, 8, true);
    } }
  ];

  /** The paperclip: pick files to attach (shown only where diffmap can upload them). */
  var ATTACH_TOOL = { k: 'attach', t: 'Attach a file or image', run: function (ta) {
    var f = ta.parentNode.querySelector('.mdfile');
    if (f) f.click();
  } };

  // ── attaching files: the paperclip, files dropped on the box, an image pasted ──
  // Each file goes to GitLab through diffmap. Meanwhile "{Uploading name…}" holds its place
  // in the text; then it becomes GitLab's Markdown for the file, or goes if the upload fails.
  /** Send one file; answers what GitLab said: { markdown, url, alt }. */
  function uploadFile(file, name) {
    return fetch(M.apiBase + '/uploads', {
      method: 'POST',
      credentials: 'same-origin',
      // X-File-Name is also how diffmap knows the request comes from its own page (see the server).
      headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(name) },
      body: file
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401) throw new Error('Your sign-in has expired. Reload the page to sign in again.');
        if (!r.ok || !j.markdown) throw new Error(j.error || ('Could not attach ' + name + ' (' + r.status + ').'));
        return j;
      });
    }, function () { throw new Error('Could not attach ' + name + ': diffmap could not be reached.'); });
  }
  function sizeText(n) { return n >= 1048576 ? Math.round(n / 104857.6) / 10 + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
  /** Put text in place of "old", wherever it is now (the person may have typed meanwhile), keeping their cursor. */
  function swapText(ta, old, text) {
    var at = ta.value.indexOf(old);
    if (at < 0) return; // they deleted it
    var d = text.length - old.length;
    function moved(p) { return p >= at + old.length ? p + d : p > at ? at + text.length : p; }
    var a = moved(ta.selectionStart), b = moved(ta.selectionEnd);
    if (document.activeElement === ta) { replaceRange(ta, at, at + old.length, text, a, b); return; }
    ta.value = ta.value.slice(0, at) + text + ta.value.slice(at + old.length); // not where they are typing: don't take the focus
    ta.setSelectionRange(a, b);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  /** A failed upload: said under the box (its .err), else in a toast; '' clears it. */
  function attachError(ta, msg) {
    var wrap = ta.parentNode, e = wrap.parentNode ? wrap.parentNode.querySelector('.err') : null;
    if (e && !wrap.contains(e)) e.textContent = msg;
    else if (msg) toast(msg);
  }
  function attachFiles(ta, files) {
    var wrap = ta.parentNode, big = [], ok = [];
    [].forEach.call(files || [], function (f) { (f.size > M.uploadMax ? big : ok).push(f); });
    attachError(ta, big.length ? big.map(function (f) { return f.name; }).join(', ') + (big.length === 1 ? ' is' : ' are') +
      ' too big: files up to ' + sizeText(M.uploadMax) + ' can be attached.' : '');
    ok.forEach(function (file, i) {
      var name = file.name || 'image.png', mark = '{Uploading ' + name + '…}';
      for (var n = 2; ta.value.indexOf(mark) >= 0; n++) mark = '{Uploading ' + name + ' (' + n + ')…}';
      var a = ta.selectionStart, ins = mark + (i < ok.length - 1 ? '\\n' : '');
      replaceRange(ta, a, ta.selectionEnd, ins, a + ins.length);
      ta.uploading = (ta.uploading || 0) + 1;
      wrap.classList.add('uploading');
      uploadFile(file, name).then(function (j) { swapText(ta, mark, j.markdown); }, function (e) {
        swapText(ta, mark, '');
        attachError(ta, e.message);
      }).then(function () {
        if (!--ta.uploading) wrap.classList.remove('uploading');
      });
    });
  }
  /** Sending waits for the box's uploads: true (and says so) while some are still going. */
  function stillUploading(ta, err) {
    if (!ta.uploading) return false;
    var msg = 'Wait for the files to finish uploading, then send.';
    if (err) err.textContent = msg; else toast(msg);
    return true;
  }

  /** A suggestion block holding the line's code where the cursor is, the cursor after the code. */
  function insertSuggestion(ta, code) {
    var open = FENCE3 + 'suggestion:-0+0\\n';
    insertBlock(ta, open + code + '\\n' + FENCE3, open.length + code.length, open.length + code.length);
  }

  // ── suggestions as you type ──
  function knownPeople() {
    var seen = {}, out = [];
    [M.author].concat(M.participants || [], M.reviewers || [], M.assignees || []).forEach(function (u) {
      if (u && u.username && !seen[u.username] && !mine(u)) { seen[u.username] = true; out.push(u); }
    });
    return out;
  }
  var memberAsks = {}, labelAsk = null;
  function askMembers(q) {
    if (!memberAsks[q]) {
      memberAsks[q] = fetch(M.apiBase + '/members?q=' + encodeURIComponent(q), { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : {}; }).then(function (j) { return j.users || []; }, function () { return []; });
    }
    return memberAsks[q];
  }
  function askLabels() {
    if (!labelAsk) {
      labelAsk = fetch(M.apiBase + '/labels', { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : {}; }).then(function (j) { return j.labels || M.labels || []; }, function () { return M.labels || []; });
    }
    return labelAsk;
  }
  var milestoneAsk = null, refAsks = {};
  function askMilestones() {
    if (!milestoneAsk) {
      milestoneAsk = fetch(M.apiBase + '/milestones', { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : {}; }).then(function (j) { return j.milestones || []; }, function () { return []; });
    }
    return milestoneAsk;
  }
  /** The project's merge requests ('merge_requests', for !) or issues ('issues', for #) matching q. */
  function askRefs(what, q) {
    var k = what + ' ' + q;
    if (!refAsks[k]) {
      refAsks[k] = fetch(M.apiBase + '/' + what + '?q=' + encodeURIComponent(q), { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : {}; })
        .then(function (j) { return j.mergeRequests || j.issues || []; }, function () { return []; });
    }
    return refAsks[k];
  }
  /** %title, or %"title" when it holds more than letters, digits, _ and - (or only digits, which GitLab reads as a number). */
  function milestoneRef(t) { return '%' + (/^[\\w-]+$/.test(t) && !/^\\d+$/.test(t) ? t : '"' + t + '"'); }
  // GitLab's quick actions for merge requests: { name, hint, text, aliases }.
  var QUICK_ACTIONS = ${JSON.stringify(QUICK_ACTIONS).replace(/</g, "\\u003c")};
  /** The quick actions in a comment, e.g. ['label', 'assign']: lines that start with one, outside code blocks. */
  function actionNames(body) {
    var known = {}, out = [], fence = false;
    QUICK_ACTIONS.forEach(function (a) { [a.name].concat(a.aliases || []).forEach(function (n) { known[n] = a.name; }); });
    String(body || '').split('\\n').forEach(function (l) {
      if (/^ {0,3}(\\u0060{3,}|~{3,})/.test(l)) { fence = !fence; return; }
      var m = !fence && /^\\/([a-z_]+)(\\s|$)/.exec(l);
      if (m && known[m[1]]) out.push(known[m[1]]);
    });
    return out;
  }
  /** Where the cursor is in a textarea, in pixels from its top left (for the list of suggestions). */
  function caretAt(ta) {
    var cs = window.getComputedStyle(ta), m = h('div');
    ['boxSizing', 'width', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingRight',
      'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'tabSize'
    ].forEach(function (k) { m.style[k] = cs[k]; });
    m.style.position = 'absolute'; m.style.visibility = 'hidden'; m.style.whiteSpace = 'pre-wrap'; m.style.overflowWrap = 'break-word';
    m.style.top = '0'; m.style.left = '-9999px';
    m.textContent = ta.value.slice(0, ta.selectionStart);
    var mark = h('span', '', '\\u200b');
    m.appendChild(mark);
    document.body.appendChild(m);
    var at = { x: mark.offsetLeft - ta.scrollLeft, y: mark.offsetTop + mark.offsetHeight - ta.scrollTop };
    m.remove();
    return at;
  }
  function autocomplete(ta, wrap) {
    var menu = h('ul', 'acmenu');
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;
    wrap.appendChild(menu);
    var items = [], at = 0, tok = null, seq = 0;
    function close() { menu.hidden = true; items = []; tok = null; }
    function tokenAt() {
      if (ta.selectionStart !== ta.selectionEnd) return null;
      var a = ta.selectionStart, before = ta.value.slice(0, a), ls = before.lastIndexOf('\\n') + 1;
      // A quick action: / at the start of a line, outside a code block.
      var c = /^\\/(\\w*)$/.exec(before.slice(ls));
      if (c) {
        if ((before.slice(0, ls).match(/^ {0,3}(\\u0060{3,}|~{3,})/gm) || []).length % 2) return null;
        return { kind: '/', q: c[1], start: ls, end: a };
      }
      var m = /(^|[\\s(\\[])([@:~%!#])([\\w.+-]*)$/.exec(before);
      if (!m || (m[2] === ':' && m[3].length < 2)) return null;
      // The quick action of the line, if any: /unassign @ offers the assignees there are.
      var cmd = /^\\/([a-z_]+)\\s/.exec(before.slice(ls));
      return { kind: m[2], q: m[3], start: a - m[3].length - 1, end: a, cmd: cmd ? cmd[1] : '' };
    }
    function show(list, max) {
      items = list.slice(0, max || 8);
      if (!items.length) { menu.hidden = true; return; }
      at = 0;
      menu.textContent = '';
      menu.classList.toggle('cmds', !!(tok && tok.kind === '/'));
      items.forEach(function (it, i) {
        var li = h('li', 'acitem');
        li.setAttribute('role', 'option');
        if (it.user && window.diffmapBadges) li.appendChild(window.diffmapBadges.avatar(it.user, 'sm'));
        if (it.emoji) li.appendChild(h('span', 'acemoji', it.emoji));
        if (it.color) { var sw = h('span', 'acsw'); sw.style.background = it.color; li.appendChild(sw); }
        li.appendChild(h('b', '', it.main));
        if (it.hint) li.appendChild(h('span', 'achint', it.hint));
        if (it.sub) li.appendChild(h('span', 'acsub', it.sub));
        li.addEventListener('mousedown', function (e) { e.preventDefault(); pick(i); });
        menu.appendChild(li);
      });
      mark();
      var c = caretAt(ta);
      menu.style.left = Math.max(0, Math.min(ta.offsetLeft + c.x, ta.offsetLeft + ta.clientWidth - 260)) + 'px';
      menu.style.top = (ta.offsetTop + Math.min(c.y, ta.clientHeight) + 4) + 'px';
      menu.hidden = false;
    }
    function mark() {
      [].forEach.call(menu.children, function (li, i) { li.setAttribute('aria-selected', String(i === at)); });
    }
    function pick(i) {
      var it = items[i], t = tok;
      close();
      if (it && t) replaceRange(ta, t.start, t.end, it.insert, t.start + it.insert.length);
    }
    function has(s, q) { return String(s || '').toLowerCase().indexOf(q) >= 0; }
    function update() {
      tok = tokenAt();
      if (!tok) { close(); return; }
      var q = tok.q.toLowerCase(), my = ++seq, kind = tok.kind;
      if (kind === '/') {
        // Names that start with what was typed first, then those that have it; picking one
        // writes its sign (@, ~, %...) after it, so the next list comes up at once.
        var starts = [], within = [];
        QUICK_ACTIONS.forEach(function (c) {
          var all = [c.name].concat(c.aliases || []);
          if (all.some(function (n) { return n.indexOf(q) === 0; })) starts.push(c);
          else if (all.some(function (n) { return n.indexOf(q) > 0; })) within.push(c);
        });
        show(starts.concat(within).map(function (c) {
          var sign = /^[@~%!:]/.test(c.hint) ? c.hint.charAt(0) : '';
          return { main: '/' + c.name, hint: c.hint, sub: c.text, insert: '/' + c.name + ' ' + sign };
        }), 40);
        return;
      }
      if (kind === '@') {
        var person = function (u) { return { user: u, main: u.name, sub: '@' + u.username, insert: '@' + u.username + ' ' }; };
        // After /unassign or /unassign_reviewer: the people who are assignees or reviewers now.
        var now = tok.cmd === 'unassign' ? M.assignees : /^(unassign_reviewer|remove_reviewer)$/.test(tok.cmd) ? M.reviewers : null;
        if (now) {
          show((now || []).filter(function (u) { return has(u.username, q) || has(u.name, q); }).map(person));
          return;
        }
        var local = knownPeople().filter(function (u) { return has(u.username, q) || has(u.name, q); });
        show(local.map(person));
        if (q) askMembers(q).then(function (found) {
          if (my !== seq) return;
          var seen = {};
          show(local.concat(found).filter(function (u) {
            if (seen[u.username] || mine(u)) return false;
            return (seen[u.username] = true);
          }).map(person));
        });
      } else if (kind === ':') {
        var names = Object.keys(EMOJI), first = names.filter(function (n) { return n.indexOf(q) === 0; });
        show(first.concat(names.filter(function (n) { return n.indexOf(q) > 0; })).map(function (n) {
          return { emoji: EMOJI[n], main: ':' + n + ':', insert: ':' + n + ': ' };
        }));
      } else if (kind === '~') {
        // After /unlabel: the labels it has.
        (/^(unlabel|remove_label)$/.test(tok.cmd) ? Promise.resolve(M.labels || []) : askLabels()).then(function (labels) {
          if (my !== seq) return;
          show(labels.filter(function (l) { return has(l.name, q); }).map(function (l) {
            return { color: l.color, main: l.name, insert: '~' + (/[\\s~"]/.test(l.name) ? '"' + l.name + '"' : l.name) + ' ' };
          }));
        });
      } else if (kind === '%') {
        askMilestones().then(function (list) {
          if (my !== seq) return;
          show(list.filter(function (m) { return has(m.title, q); }).map(function (m) {
            return { main: m.title, sub: m.dueDate ? 'due ' + m.dueDate : '', insert: milestoneRef(m.title) + ' ' };
          }));
        });
      } else {
        // ! a merge request, # an issue: by number or by words of the title, from GitLab.
        askRefs(kind === '!' ? 'merge_requests' : 'issues', tok.q).then(function (list) {
          if (my !== seq) return;
          show(list.map(function (x) {
            var st = x.state === 'opened' ? (x.draft ? 'draft' : '') : x.state;
            return { main: kind + x.iid, sub: x.title + (st ? ' · ' + st : ''), insert: kind + x.iid + ' ' };
          }));
        });
      }
    }
    ta.addEventListener('input', update);
    ta.addEventListener('click', update);
    ta.addEventListener('blur', function () { setTimeout(close, 150); });
    ta.addEventListener('keydown', function (e) {
      if (menu.hidden || !items.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        at = (at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        mark();
        var cur = menu.children[at]; // a long list (quick actions) scrolls to it
        if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
      } else if ((e.key === 'Enter' || e.key === 'Tab') && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        pick(at);
      } else if (e.key === 'Escape') {
        close();
        e.stopPropagation();
      } else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    });
  }

  /**
   * Make a textarea a comment editor: Write / Preview, the toolbar (and Insert suggestion
   * when opts.suggest holds the line's code), shortcuts, lists that carry on, a box that
   * grows with its text, and suggestions as you type. Answers the element to put in its place.
   */
  function mdEditor(ta, opts) {
    opts = opts || {};
    var wrap = h('div', 'mded');
    var head = h('div', 'mdhead'), tabs = h('div', 'mdtabs'), tools = h('div', 'mdtools');
    tabs.setAttribute('role', 'tablist');
    var wTab = h('button', 'mdtab', 'Write'), pTab = h('button', 'mdtab', 'Preview');
    [wTab, pTab].forEach(function (b, i) {
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(i === 0));
      tabs.appendChild(b);
    });
    pTab.title = 'Preview (' + MOD + (MAC ? '⇧P' : 'Shift+P') + ')';
    head.appendChild(tabs);
    var list = (typeof opts.suggest === 'string' ? [{ k: 'suggest', t: 'Insert suggestion', run: function (t) { insertSuggestion(t, opts.suggest); } }] : []).concat(TOOLS);
    if (M.uploadMax) list = list.concat([ATTACH_TOOL]);
    list.forEach(function (tool) {
      var b = h('button', 'mdtool tool-' + tool.k);
      b.type = 'button';
      var keys = tool.key ? ' (' + MOD + (tool.key === 'X' ? (MAC ? '⇧X' : 'Shift+X') : tool.key.toUpperCase()) + ')' : '';
      b.title = tool.t + keys;
      b.setAttribute('aria-label', tool.t);
      b.innerHTML = TOOL_ICON[tool.k];
      if (tool.k === 'suggest') b.appendChild(h('span', 'mdtl', 'Insert suggestion'));
      b.addEventListener('mousedown', function (e) { e.preventDefault(); }); // keep the selection in the text
      b.addEventListener('click', function () { tool.run(ta); });
      if (tool.k === 'attach') tools.appendChild(h('span', 'mdsep'));
      tools.appendChild(b);
      if (tool.k === 'suggest' || tool.k === 'strike' || tool.k === 'link') tools.appendChild(h('span', 'mdsep'));
    });
    head.appendChild(tools);
    wrap.appendChild(head);
    ta.classList.add('mdta');
    wrap.appendChild(ta);
    var pv = h('div', 'mdprev md');
    pv.hidden = true;
    pv.dir = 'auto';
    wrap.appendChild(pv);
    var hint = h('div', 'mdhint', 'Markdown is supported. Type / for a quick action, @ to mention someone, # for an issue, ! for a merge request, ~ for a label, % for a milestone, : for an emoji.');
    wrap.appendChild(hint);
    function preview(on) {
      wTab.setAttribute('aria-selected', String(!on));
      pTab.setAttribute('aria-selected', String(on));
      wrap.classList.toggle('previewing', on);
      if (on) {
        pv.style.minHeight = (ta.offsetHeight || 80) + 'px';
        pv.innerHTML = ta.value.trim() ? markdownHtml(ta.value, M.md) : '<p class="mdnone">Nothing to preview.</p>';
      }
      ta.hidden = tools.hidden = hint.hidden = on;
      pv.hidden = !on;
      if (on) pTab.focus(); else ta.focus();
    }
    wTab.addEventListener('click', function () { preview(false); });
    pTab.addEventListener('click', function () { preview(true); });
    if (M.uploadMax) attachable(ta, wrap, hint, preview);
    wrap.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'p' || e.key === 'P')) { e.preventDefault(); preview(!wrap.classList.contains('previewing')); }
    });
    function grow() {
      ta.style.height = '';
      if (ta.scrollHeight > ta.clientHeight) ta.style.height = Math.min(ta.scrollHeight + 2, 420) + 'px';
    }
    ta.addEventListener('input', grow);
    autocomplete(ta, wrap); // before the keys below, so its Enter and arrows come first
    ta.addEventListener('keydown', function (e) {
      var mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey) {
        var key = e.shiftKey ? e.key.toUpperCase() : e.key.toLowerCase();
        var tool = TOOLS.filter(function (x) { return x.key && (x.key === 'X' ? e.shiftKey && key === 'X' : !e.shiftKey && x.key === key); })[0];
        if (tool) { e.preventDefault(); tool.run(ta); }
        return;
      }
      if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.isComposing) return;
      // A list carries on: the next item gets the same mark (the next number; an empty box).
      var v = ta.value, a = ta.selectionStart;
      if (a !== ta.selectionEnd) return;
      var ls = v.lastIndexOf('\\n', a - 1) + 1;
      var fences = (v.slice(0, ls).match(/^ {0,3}(\\u0060{3,}|~{3,})/gm) || []).length;
      if (fences % 2) return; // inside a code block
      var m = /^(\\s*)(> |[-*+] |\\d+[.)] )(\\[[ xX]\\] )?(.*)$/.exec(v.slice(ls, a));
      if (!m) return;
      e.preventDefault();
      if (!m[4].trim()) { // an empty item: the list ends here
        replaceRange(ta, ls, a, m[1], ls + m[1].length);
        return;
      }
      var num = /^\\d/.test(m[2]) ? (parseInt(m[2], 10) + 1) + m[2].replace(/^\\d+/, '') : m[2];
      var ins = '\\n' + m[1] + num + (m[3] ? '[ ] ' : '');
      replaceRange(ta, a, a, ins, a + ins.length);
    });
    setTimeout(grow, 0);
    return wrap;
  }

  /** Files into the box: the paperclip's file picker, dropping files on it, pasting an image. */
  function attachable(ta, wrap, hint, preview) {
    var picker = h('input', 'mdfile');
    picker.type = 'file';
    picker.multiple = true;
    picker.hidden = true;
    picker.tabIndex = -1;
    picker.addEventListener('change', function () {
      attachFiles(ta, picker.files);
      picker.value = ''; // the same file again is a change too
    });
    wrap.appendChild(picker);
    hint.appendChild(document.createTextNode(' Drag files here, paste an image, or '));
    var pick = h('button', 'link mdattach', 'attach a file');
    pick.type = 'button';
    pick.addEventListener('click', function () { picker.click(); });
    hint.appendChild(pick);
    hint.appendChild(document.createTextNode('.'));
    // The box lights up while files are dragged over it (counted: dragging over its parts enters and leaves them).
    var over = 0;
    function files(e) { return !!(e.dataTransfer && [].indexOf.call(e.dataTransfer.types || [], 'Files') >= 0); }
    wrap.addEventListener('dragenter', function (e) {
      if (!files(e)) return;
      e.preventDefault();
      over++;
      wrap.classList.add('dropping');
    });
    wrap.addEventListener('dragover', function (e) {
      if (!files(e)) return;
      e.preventDefault(); // allows the drop
      e.dataTransfer.dropEffect = 'copy';
    });
    wrap.addEventListener('dragleave', function (e) {
      if (files(e) && --over <= 0) { over = 0; wrap.classList.remove('dropping'); }
    });
    wrap.addEventListener('drop', function (e) {
      if (!files(e)) return;
      e.preventDefault(); // not opened by the browser
      over = 0;
      wrap.classList.remove('dropping');
      if (wrap.classList.contains('previewing')) preview(false);
      attachFiles(ta, e.dataTransfer.files);
    });
    ta.addEventListener('paste', function (e) {
      var cd = e.clipboardData;
      // Text copied from a spreadsheet or a document often comes with a picture of it: the text is what was meant.
      if (!cd || [].indexOf.call(cd.types || [], 'text/plain') >= 0) return;
      var images = [].filter.call(cd.files || [], function (f) { return /^image\\//.test(f.type); });
      if (!images.length) return;
      e.preventDefault();
      attachFiles(ta, images);
    });
  }

  // The signed-in user's pending comments (their review so far); null where they can't be kept.
  var DRAFTS = M.readOnly ? null : M.drafts;
  function reviewing() { return !!(DRAFTS && DRAFTS.length); }
  /**
   * A box to write a comment in. opts.submit posts it now; with opts.draft it can also be
   * added to the review (pending until the review is submitted), which is what Ctrl+Enter
   * does while a review is under way. opts.resolve offers "Resolve thread" with it.
   */
  function composer(opts) {
    var c = h('div', 'composer');
    var ta = h('textarea');
    ta.placeholder = 'Write a comment… (Markdown, Ctrl+Enter to send)';
    ta.setAttribute('aria-label', 'Comment');
    ta.dir = 'auto';
    if (opts.value) ta.value = opts.value;
    c.appendChild(mdEditor(ta, { suggest: opts.suggest }));
    if (opts.hint) c.appendChild(h('div', 'hint', opts.hint));
    var row = h('div', 'row');
    var err = h('span', 'err');
    var cancel = h('button', 'hbtn cbtn', 'Cancel');
    var send = h('button', 'hbtn primary', opts.label || 'Comment');
    var later = null, rsv = null;
    cancel.type = send.type = 'button';
    row.appendChild(err);
    if (opts.resolve) {
      var lab = h('label', 'crsv');
      rsv = h('input');
      rsv.type = 'checkbox';
      lab.appendChild(rsv);
      lab.appendChild(document.createTextNode(' Resolve thread'));
      row.appendChild(lab);
    }
    row.appendChild(cancel);
    if (opts.draft && DRAFTS) {
      later = h('button', 'hbtn draftbtn', reviewing() ? 'Add to review' : 'Start a review');
      later.type = 'button';
      later.title = 'Keep it pending: only you see it until you submit your review, then it is posted with the rest';
      if (reviewing()) { // a review is under way: adding to it is the usual step
        later.className = 'hbtn primary draftbtn';
        send.className = 'hbtn';
        send.textContent = (opts.label || 'Comment') + ' now';
      }
      row.appendChild(later);
    }
    row.appendChild(send);
    c.appendChild(row);
    function go(asDraft) {
      var body = ta.value.trim();
      if (!body) { ta.focus(); return; }
      if (stillUploading(ta, err)) return;
      send.disabled = cancel.disabled = true;
      if (later) later.disabled = true;
      err.textContent = '';
      (asDraft ? opts.draft : opts.submit)(body, !!(rsv && rsv.checked)).then(function (r) {
        if (!asDraft && r && r.actions) {
          ranActions(r.actions, body);
          // Only quick actions: no comment was kept, so the box closes (one kept but not given back comes with the threads).
          if (!r.discussion && typeof r.id !== 'number') {
            send.disabled = cancel.disabled = false;
            if (later) later.disabled = false;
            ta.value = '';
            opts.cancel();
            return;
          }
        }
        (asDraft ? opts.drafted : opts.done)(r);
      }, function (e) {
        err.textContent = e.message;
        send.disabled = cancel.disabled = false;
        if (later) later.disabled = false;
      });
    }
    send.addEventListener('click', function () { go(false); });
    if (later) later.addEventListener('click', function () { go(true); });
    cancel.addEventListener('click', opts.cancel);
    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) go(!!later && reviewing());
      if (e.key === 'Escape') { e.stopPropagation(); opts.cancel(); }
    });
    return c;
  }

  var count = M.discussions.length;
  function bump(by) {
    count += by === undefined ? 1 : by;
    var el = byId('ccount');
    if (el) el.textContent = count;
    indexThreads();
  }

  // ── the Comments tab: every thread on a line (click to go there), then general comments ──
  var pane = byId('cpane');
  // Say how to comment, where people look for it.
  var how = h('p', 'chint');
  if (M.readOnly) how.textContent = 'This diffmap is view-only. To comment, open the review in ' + M.hostName + '.';
  else {
    how.appendChild(h('span', 'plus', '+'));
    how.appendChild(document.createTextNode('To comment on a line, point at it in the code and click the blue + or its line number. To comment on a whole file, click Comment next to its name. Click Reply under a thread to answer it; the buttons at the right of a comment react to it, or edit or delete your own.'));
  }
  pane.appendChild(how);
  // How many threads are still open, the next one, and resolved ones out of the way.
  var cbar = h('div', 'cbar'), cbn = h('span', 'cbn'), cbNext = h('button', 'hbtn', 'Next unresolved'), hideLab = h('label'), hideBox = h('input');
  cbNext.type = 'button';
  cbNext.title = 'Go to the next unresolved thread (U)';
  cbNext.addEventListener('click', function () { nextUnresolved(); });
  hideBox.type = 'checkbox';
  hideLab.appendChild(hideBox);
  hideLab.appendChild(document.createTextNode(' Hide resolved'));
  cbar.appendChild(cbn); cbar.appendChild(cbNext); cbar.appendChild(hideLab);
  pane.appendChild(cbar);
  var HIDE_KEY = 'diffmap:hideResolved';
  function hideResolved(on) {
    hideBox.checked = on;
    document.body.classList.toggle('hide-res', on);
    try { if (on) localStorage.setItem(HIDE_KEY, '1'); else localStorage.removeItem(HIDE_KEY); } catch (e) { /* not kept */ }
  }
  hideBox.addEventListener('change', function () { hideResolved(hideBox.checked); });
  try { if (localStorage.getItem(HIDE_KEY)) hideResolved(true); } catch (e) { /* not kept */ }
  var onLines = h('div');
  pane.appendChild(onLines);
  /** One line per thread that sits on a file or on a code line, in file order. */
  function indexThreads() {
    showUnresolved();
    onLines.textContent = '';
    var n = 0;
    function entry(t, where, target) {
      var first = t.querySelector('.note');
      if (!first) return;
      if (!n++) onLines.appendChild(h('h3', '', 'On files and lines'));
      var b = h('button', 'ref' + (t.classList.contains('resolved') ? ' resolved' : ''));
      b.type = 'button';
      b.appendChild(h('span', 'rn', where + (t.classList.contains('outdated') ? ' · outdated' : '')));
      b.appendChild(h('span', 'rt', first.querySelector('.nh b').textContent + ': ' + first.querySelector('.nb').textContent));
      b.addEventListener('click', function () { G.setShut(target.closest('.fsec'), false); G.reveal(target); });
      onLines.appendChild(b);
    }
    qa('.fsec').forEach(function (card) {
      qa('.fcs .thread', card).forEach(function (t) { entry(t, G.lp(card.dataset.path), card); });
      qa('.dl.has-c', card).forEach(function (row) {
        var info = lineInfo(row), t = row.nextElementSibling;
        for (; t && (t.classList.contains('thread') || t.classList.contains('composer')); t = t.nextElementSibling) {
          entry(t, G.lp(info.path) + ':' + (info.newLine !== null ? info.newLine : info.oldLine), row);
        }
      });
    });
    onLines.hidden = !n;
  }
  var gen = h('div');
  gen.appendChild(h('h3', '', 'On the whole merge request'));
  var genList = h('div');
  gen.appendChild(genList);
  var newGen = h('button', 'hbtn', 'Write a comment');
  newGen.type = 'button';
  newGen.addEventListener('click', function () {
    var c = composer({
      submit: function (body) { return post('/discussions', { body: body }); },
      done: function (r) { genList.appendChild(threadEl(r.discussion)); c.replaceWith(newGen); bump(); ovAdd(r.discussion); },
      draft: function (body) { return post('/drafts', { body: body }); },
      drafted: function (r) { c.replaceWith(newGen); addDraft(r.draft); },
      cancel: function () { c.replaceWith(newGen); }
    });
    newGen.replaceWith(c);
    c.querySelector('textarea').focus();
  });
  if (!M.readOnly) gen.appendChild(newGen);
  pane.appendChild(gen);

  // ── place existing threads ──
  /** Threads that can be resolved and aren't: their count is shown, and U goes through them. */
  function openCount() {
    var n = 0, all = 0;
    Object.keys(threadsById).forEach(function (k) {
      var d = threadsById[k].d;
      if (!d.resolvable) return;
      all++;
      if (!d.resolved) n++;
    });
    return { open: n, all: all };
  }
  function showUnresolved() {
    var c = openCount(), btn = byId('unres');
    cbn.textContent = '';
    if (!c.all) cbn.textContent = 'No threads to resolve.';
    else if (!c.open) cbn.textContent = 'All ' + c.all + (c.all === 1 ? ' thread' : ' threads') + ' resolved.';
    else {
      cbn.appendChild(h('b', '', String(c.open)));
      cbn.appendChild(document.createTextNode(' of ' + c.all + (c.all === 1 ? ' thread' : ' threads') + ' unresolved'));
    }
    cbNext.hidden = !c.open;
    if (btn) {
      btn.hidden = !c.open;
      btn.textContent = c.open + ' unresolved ' + (c.open === 1 ? 'thread' : 'threads') + ' ↓';
    }
  }
  var lastOpen = null; // the thread "next unresolved" went to last
  /**
   * Go to the next unresolved thread after the last one gone to: in the Overview, its
   * activity; in Changes, the threads in the code (file order), then the general ones.
   */
  function nextUnresolved() {
    var ov = document.body.classList.contains('tab-ov');
    var seen = {}, list = qa(ov ? '#ovact .thread[data-id]' : '#ed .thread[data-id], #cpane .thread[data-id]').filter(function (t) {
      var rec = threadsById[t.dataset.id];
      if (!rec || seen[t.dataset.id] || !rec.d.resolvable || rec.d.resolved) return false;
      return (seen[t.dataset.id] = true);
    });
    if (!list.length) { toast('No unresolved threads.'); return; }
    var at = -1;
    list.forEach(function (t, i) { if (t.dataset.id === lastOpen) at = i; });
    var t = list[(at + 1) % list.length];
    lastOpen = t.dataset.id;
    if (!ov && t.closest('#cpane') && byId('cpane').hidden && byId('tabc')) byId('tabc').click();
    if (!ov && t.closest('#ed')) G.reveal(t);
    else if (t.scrollIntoView) t.scrollIntoView({ block: 'center', behavior: 'smooth' });
    t.classList.remove('flash'); void t.offsetWidth; t.classList.add('flash');
    var first = t.querySelector('.tfoot .link');
    if (first && first.focus) first.focus({ preventScroll: true });
  }
  var unresBtn = byId('unres');
  if (unresBtn) unresBtn.addEventListener('click', function () { nextUnresolved(); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'u' && e.key !== 'U') return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    nextUnresolved();
  });

  function placeThread(d) {
    // An outdated thread's line numbers are another version's: it goes under its file's name.
    var row = d.position && !d.outdated ? rowFor(d.position) : null;
    var card = d.position && (d.outdated || onFile(d.position)) ? cardByPath[d.position.path] : null;
    if (row) { insertAfterRow(row, threadEl(d)); row.classList.add('has-c'); }
    else if (card) fileBox(card).appendChild(threadEl(d));
    else genList.appendChild(threadEl(d));
  }
  M.discussions.forEach(placeThread);
  indexThreads();

  // ── your review: pending comments, posted together when you submit it ──
  var draftsById = {}; // id -> { dr: pending comment, els: [elements] }
  function draftEl(dr) {
    var rec = draftsById[dr.id];
    var el = h('div', 'note pending');
    el.dataset.draft = dr.id;
    rec.els.push(el);
    fillDraft(el, rec);
    return el;
  }
  function fillDraft(el, rec) {
    var dr = rec.dr;
    el.textContent = '';
    var hd = h('div', 'nh'), who = h('span', 'who');
    if (window.diffmapBadges && M.user) who.appendChild(window.diffmapBadges.avatar(M.user, 'sm'));
    who.appendChild(h('b', '', M.user ? M.user.name : 'You'));
    who.appendChild(document.createTextNode(' '));
    who.appendChild(h('span', 'pill pend', 'Pending'));
    if (dr.resolve) who.appendChild(h('span', 'pill pend', 'Resolves the thread'));
    hd.appendChild(who);
    var acts = h('span', 'nact');
    var ed = iconBtn('', 'Edit pending comment', ICON.edit);
    ed.addEventListener('click', function () {
      if (el.classList.contains('editing')) return;
      el.classList.add('editing');
      body.hidden = true;
      var c = composer({
        value: dr.body,
        label: 'Save',
        suggest: suggestFor(dr.position || (dr.discussionId && threadsById[dr.discussionId] && threadsById[dr.discussionId].d.position),
          dr.discussionId && threadsById[dr.discussionId] && threadsById[dr.discussionId].d.outdated),
        submit: function (text) { return send('PUT', '/drafts/' + dr.id, { body: text }); },
        done: function (saved) {
          rec.dr.body = saved.body;
          rec.els.forEach(function (x) { fillDraft(x, rec); });
        },
        cancel: function () { fillDraft(el, rec); }
      });
      el.appendChild(c);
      c.querySelector('textarea').focus();
    });
    acts.appendChild(ed);
    var del = h('button', 'link', 'Delete');
    del.type = 'button';
    del.addEventListener('click', function () {
      confirmBox('Delete pending comment?', 'It has not been posted. It will be gone for good.', 'Delete').then(function (ok) {
        if (!ok) return;
        send('DELETE', '/drafts/' + dr.id, {}).then(function () { dropDraft(dr.id); }, function (e) { toast(e.message); });
      });
    });
    acts.appendChild(del);
    hd.appendChild(acts);
    el.appendChild(hd);
    var body = h('div', 'nb md');
    body.innerHTML = markdownHtml(dr.body, M.md); // every character escaped; only its own markup is HTML
    body.dir = 'auto';
    el.appendChild(body);
  }
  /** Show a pending comment where it will go: in its thread, on its line or file, or with the general comments. */
  function placeDraft(dr) {
    draftsById[dr.id] = { dr: dr, els: [] };
    var p = dr.position, rec = dr.discussionId && threadsById[dr.discussionId];
    if (rec) {
      rec.els.forEach(function (t) { t.insertBefore(draftEl(dr), t.querySelector(':scope > .tfoot, :scope > .composer')); });
      return;
    }
    var box = h('div', 'thread pending');
    box.appendChild(draftEl(dr));
    var old = p && p.headSha && p.headSha !== M.headSha; // added before the latest push
    var row = p && !old ? rowFor(p) : null, card = p && cardByPath[p.path];
    if (row) insertAfterRow(row, box);
    else if (card) fileBox(card).appendChild(box);
    else genList.appendChild(box);
  }
  function addDraft(dr) {
    DRAFTS.push(dr);
    placeDraft(dr);
    showReview();
    toast(DRAFTS.length === 1 ? 'Review started: your comment is pending until you submit the review.' : 'Added to your review.');
  }
  function dropDraft(id) {
    var rec = draftsById[id];
    if (rec) rec.els.forEach(function (el) {
      var box = el.parentNode;
      el.remove();
      if (box && box.classList.contains('pending') && !box.children.length) box.remove();
    });
    delete draftsById[id];
    DRAFTS = DRAFTS.filter(function (x) { return x.id !== id; });
    showReview();
  }
  var rvBtn = byId('review');
  /** The header's "Submit review" says how many comments are pending, and only shows while some are. */
  function showReview() {
    if (!rvBtn) return;
    var n = DRAFTS ? DRAFTS.length : 0;
    rvBtn.hidden = !n;
    rvBtn.textContent = 'Submit review';
    if (n) rvBtn.appendChild(h('em', 'rvn', String(n)));
    rvBtn.title = n === 1 ? '1 pending comment: post it as your review' : n + ' pending comments: post them together, as your review';
  }
  if (DRAFTS) { DRAFTS.forEach(placeDraft); showReview(); }

  // Collapsed large files say how many comments they hide.
  qa('.fsec.big').forEach(function (c) {
    var n = c.querySelectorAll('.thread').length;
    if (n) c.querySelector('.bigbar').appendChild(document.createTextNode(' · ' + n + (n === 1 ? ' comment' : ' comments')));
  });

  // ── click a line number to comment on that line ──
  if (!M.readOnly) document.addEventListener('click', function (e) {
    var g = e.target.closest('.lo, .ln, .sg');
    if (!g) return;
    var row = g.closest('.dl');
    if (!row || !row.closest('.fsec, .caller')) return; // not the read-only copies in the usages panel
    if (row.closest('.since')) return; // what changed since a file was viewed: its lines go to the whole change
    e.stopPropagation();
    qa('.composer.new').forEach(function (c) { c.remove(); });
    var info = lineInfo(row);
    var c = composer({
      suggest: !info.outside && info.newLine !== null ? info.code : null,
      hint: info.outside ? 'This file is not part of the merge request, so this is posted as a general comment that quotes the line.' : null,
      submit: function (body) {
        return post('/discussions', {
          body: body,
          code: info.code,
          position: { path: info.path, oldLine: info.oldLine, newLine: info.newLine },
          outside: info.outside
        });
      },
      done: function (r) {
        c.replaceWith(threadEl(r.discussion));
        row.classList.add('has-c');
        bump();
        ovAdd(r.discussion);
        if (r.fallback && !info.outside) toast(M.hostName + " can't attach a comment to this line, so it was posted as a general comment that quotes it.");
      },
      draft: function (body) {
        return post('/drafts', { body: body, code: info.code, position: { path: info.path, oldLine: info.oldLine, newLine: info.newLine }, outside: info.outside });
      },
      drafted: function (r) {
        c.remove();
        addDraft(r.draft);
        if (r.fallback && !info.outside) toast(M.hostName + " can't attach a comment to this line, so it will be posted as a general comment that quotes it.");
      },
      cancel: function () { c.remove(); }
    });
    c.classList.add('new');
    insertAfterRow(row, c);
    c.querySelector('textarea').focus();
  }, true);

  // ── "Comment" next to a file's name: a comment on the file as a whole ──
  if (!M.readOnly) document.addEventListener('click', function (e) {
    var b = e.target.closest('.fcomment');
    if (!b) return;
    var card = b.closest('.fsec'), box = fileBox(card);
    G.setShut(card, false);
    qa('.composer.new').forEach(function (c) { c.remove(); });
    var c = composer({
      hint: 'A comment on ' + card.dataset.path + ' as a whole.',
      submit: function (body) {
        return post('/discussions', { body: body, position: { path: card.dataset.path, oldLine: null, newLine: null } });
      },
      done: function (r) {
        c.replaceWith(threadEl(r.discussion));
        bump();
        ovAdd(r.discussion);
        if (r.fallback) toast(M.hostName + " can't attach a comment to a file here, so it was posted as a general comment that names the file.");
      },
      draft: function (body) {
        return post('/drafts', { body: body, position: { path: card.dataset.path, oldLine: null, newLine: null } });
      },
      drafted: function (r) {
        c.remove();
        addDraft(r.draft);
        if (r.fallback) toast(M.hostName + " can't attach a comment to a file here, so it will be posted as a general comment that names the file.");
      },
      cancel: function () { c.remove(); }
    });
    c.classList.add('new');
    box.appendChild(c);
    c.querySelector('textarea').focus();
  });

  // ── approve ──
  var ab = byId('approve');
  function approvalsText(a) {
    var n = a.approvedBy.length;
    if (a.required) return n + ' of ' + a.required + ' approval' + (a.required === 1 ? '' : 's');
    return n ? 'Approved by ' + n : '';
  }
  function showApprovals(a) {
    M.approvals = a;
    if (ab) {
      ab.textContent = a.userHasApproved ? 'Revoke approval' : 'Approve';
      ab.classList.toggle('primary', !a.userHasApproved);
      ab.setAttribute('aria-pressed', String(a.userHasApproved));
      ab.disabled = !a.userHasApproved && !a.userCanApprove;
    }
    var by = byId('approvedby'), text = approvalsText(a);
    by.hidden = !text;
    by.textContent = text;
    by.classList.toggle('ok', a.required ? a.left === 0 : a.approvedBy.length > 0);
    by.title = a.approvedBy.map(function (u) { return u.name; }).join(', ');
    renderApprovals();
    if (side && !side.hidden) render();
  }
  if (ab) ab.addEventListener('click', function () {
    ab.disabled = true;
    post(M.approvals.userHasApproved ? '/unapprove' : '/approve', {}).then(function (a) {
      showApprovals(a);
      live(); // its line in the activity, with its time
    }, function (e) {
      toast(e.message);
      showApprovals(M.approvals);
    });
  });

  // ── reports of wrong or missing usages ──
  // A reviewer flags a usage as wrong, or says one is missing and clicks its line. The page
  // works out the case's shape (languages, kind, parameters, how the call is written, how the
  // file imports it) and sends only that: no code, no names, no paths. The server keeps only
  // those fields (see link-report.ts); the admins copy the reports from the dashboard.
  var D = window.DIFFMAP;
  function extOf(p) { var m = /(\\.[A-Za-z0-9+]+)$/.exec(p || ''); return m ? m[1].toLowerCase() : '.txt'; }
  function dirOf(p) { var i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); }
  function placeOf(a, b) { return a === b ? 'same-file' : dirOf(a) === dirOf(b) ? 'same-folder' : 'other-folder'; }
  function escRe(t) { return t.replace(/[.*+?^$|()[\\]{}\\\\]/g, '\\\\$&'); }
  function rowText(r) { var c = r && r.lastElementChild; return c ? c.textContent : (r ? r.textContent : ''); }
  function callsMode() {
    var c = document.querySelector('.dbar .calls'), t = c ? c.textContent : '';
    if (/exact in/.test(t)) return 'mixed';
    if (/exact/.test(t) && !/by name/.test(t)) return M.indexState === 'found' ? 'index' : 'exact';
    return /name/.test(t) ? 'name' : 'unknown';
  }
  function kindOf(sy) {
    var k = sy.kind || '', last = sy.name.split('.').pop();
    if (last === 'constructor' || last === 'init' || /constructor/.test(k)) return 'constructor';
    var map = [[/method/, 'method'], [/arrow/, 'arrow'], [/function/, 'function'], [/class/, 'class'], [/interface/, 'interface'],
      [/^type/, 'type'], [/enum/, 'enum'], [/struct/, 'struct'], [/protocol/, 'protocol'], [/extension/, 'extension'],
      [/property|field|getter|setter|var/, 'property'], [/module|namespace/, 'module'], [/variable|const/, 'variable']];
    for (var i = 0; i < map.length; i++) if (map[i][0].test(k)) return map[i][1];
    return 'other';
  }
  /** The name a use writes: the last part ("save" of "Repo.save"), the class for a constructor. */
  function writtenName(sy) {
    var parts = sy.name.split('.');
    return kindOf(sy) === 'constructor' && parts.length > 1 ? parts[parts.length - 2] : parts[parts.length - 1];
  }
  /** Where the word "name" is in "text" (not inside a longer word), or -1. */
  function wordAt(text, name) {
    var m = new RegExp('(^|[^A-Za-z0-9_$])' + escRe(name) + '(?![A-Za-z0-9_$])').exec(text);
    return m ? m.index + m[1].length : -1;
  }
  /** The text between the bracket at "open" and its match, or null when it does not close here. */
  function inside(text, open) {
    var depth = 0, q = '';
    for (var i = open; i < text.length; i++) {
      var ch = text[i];
      if (q) { if (ch === q && text[i - 1] !== '\\\\') q = ''; continue; }
      if (ch === '"' || ch === "'" || ch === '\\x60') { q = ch; continue; }
      if ('([{'.indexOf(ch) >= 0) depth++;
      else if (')]}'.indexOf(ch) >= 0 && --depth === 0) return text.slice(open + 1, i);
    }
    return null;
  }
  /** Top-level parts of a list: "a, b = f(1, 2), c" -> 3. */
  function parts(list) {
    var out = [], depth = 0, q = '', cur = '';
    for (var i = 0; i < list.length; i++) {
      var ch = list[i];
      if (q) { if (ch === q && list[i - 1] !== '\\\\') q = ''; cur += ch; continue; }
      if (ch === '"' || ch === "'" || ch === '\\x60') q = ch;
      if ('([{<'.indexOf(ch) >= 0) depth++;
      if (')]}>'.indexOf(ch) >= 0 && list[i - 1] !== '=') depth--;
      if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out.map(function (x) { return x.trim(); }).filter(function (x) { return x; });
  }
  /** The definition's parameters, read from its rows: how many, how many optional, a rest one. */
  function paramsOf(k) {
    var sy = D.syms[k], row = G.defRow ? G.defRow(k) : null, text = '';
    for (var n = 0; row && n < 10; row = row.nextElementSibling) {
      if (!row.classList.contains('dl')) continue;
      text += rowText(row) + '\\n'; n++;
    }
    var name = sy.name.split('.').pop(), at = wordAt(text, name);
    var open = text.indexOf('(', at < 0 ? 0 : at);
    if (open < 0 || /^(class|interface|type|enum|struct|protocol|extension|module)$/.test(kindOf(sy))) return { text: text, params: null };
    var list = inside(text, open);
    if (list === null) return { text: text, params: null };
    var ps = parts(list).filter(function (x, i) { return !(i === 0 && /^(self|cls|this\\s*:.*|&?(mut )?self)$/.test(x)); });
    return {
      text: text,
      params: {
        total: ps.length,
        optional: ps.filter(function (x) { return /^[^:=(]*\\?\\s*(:|$)/.test(x) || /[^=!<>]=[^=>]/.test(x) || /^\\w+\\s*=/.test(x); }).length,
        rest: ps.some(function (x) { return /^(\\.\\.\\.|\\*)|\\.\\.\\.\\s*$|\\bparams\\b|\\bvararg\\b/.test(x); })
      }
    };
  }
  /** How the use is written on its line: the form, the call's shape, its arguments. */
  function siteOf(text, sy, ext) {
    var name = writtenName(sy), at = wordAt(text, name);
    if (at < 0) return { form: 'not-on-line', shape: 'unknown', args: null };
    var before = text.slice(0, at), after = text.slice(at + name.length), form;
    if (ext === '.html') form = 'template';
    else if (/\\bnew\\s+$/.test(before)) form = 'new';
    else if (/\\bsuper\\s*\\.\\s*$/.test(before)) form = 'super';
    else if (/\\b(this|self)\\s*\\.\\s*$/.test(before)) form = 'this';
    else if (/\\b(this|self)\\s*\\.\\s*[A-Za-z_$][\\w$]*\\s*\\.\\s*$/.test(before)) form = 'this-field';
    else if (/\\?\\.\\s*$/.test(before)) form = 'optional-chain';
    else if (/\\)\\s*\\.\\s*$/.test(before)) form = 'chained';
    else if (/\\b[A-Z][\\w$]*\\s*(\\.|::)\\s*$/.test(before)) form = 'static';
    else if (/(\\.|->|::)\\s*$/.test(before)) form = 'member';
    else form = 'bare';
    var shape = 'not-called', args = null, open = -1;
    var oc = /^\\s*\\?\\.\\s*\\(/.exec(after), gc = /^\\s*<[^()]*>\\s*\\(/.exec(after), pc = /^\\s*\\(/.exec(after);
    if (oc) { shape = 'optional-call'; open = at + name.length + oc[0].length - 1; }
    else if (gc) { shape = 'generic-call'; open = at + name.length + gc[0].length - 1; }
    else if (pc) { shape = 'call'; open = at + name.length + pc[0].length - 1; }
    if (open >= 0) {
      var inner = inside(text, open);
      if (inner === null) shape = 'multi-line';
      else args = parts(inner).length;
    } else if (form === 'bare' && /[=(,:{\\[]\\s*$/.test(before)) form = 'value';
    return { form: form, shape: shape, args: args };
  }
  /** How the file with the use gets the name: its import lines, read from its rows on this page. */
  function importOf(siteFile, sy, form) {
    if (siteFile === sy.file) return 'same-file';
    if (form === 'this' || form === 'super') return 'n/a';
    var sec = null;
    qa('.fsec').forEach(function (x) { if (x.getAttribute('data-path') === siteFile) sec = x; });
    if (!sec) return 'unknown';
    var name = writtenName(sy), top = sy.name.split('.')[0], base = sy.file.split('/').pop().replace(/\\.[^.]+$/, '');
    var lines = qa('.dl', sec).map(rowText).filter(function (t) { return /^\\s*(import\\b|from\\b|export\\b.*\\bfrom\\b|const\\b.*\\brequire\\(|using\\b|#import|#include|use\\b)/.test(t); });
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i];
      if (/\\bimport\\s+\\*\\s+as\\s+\\w+/.test(t)) {
        var ns = /\\*\\s+as\\s+(\\w+)/.exec(t)[1];
        if (form === 'member' || form === 'static') return 'namespace';
        if (ns === name) return 'namespace';
      }
      if (wordAt(t, name) < 0 && wordAt(t, top) < 0) continue;
      if (/\\brequire\\(/.test(t)) return 'require';
      if (/^\\s*from\\s+\\S+\\s+import\\b/.test(t)) return 'from-import';
      var spec = /from\\s+['"]([^'"]+)['"]/.exec(t);
      if (/^\\s*import\\s+[A-Za-z_$][\\w$]*\\s*(,|from)/.test(t) && !/\\{/.test(t.split('from')[0].replace(/^\\s*import\\s+[A-Za-z_$][\\w$]*\\s*,?/, ''))) {
        if (wordAt(t.split('from')[0].replace(/\\{[^}]*\\}/, ''), name) >= 0 || wordAt(t.split('from')[0].replace(/\\{[^}]*\\}/, ''), top) >= 0) return 'default';
      }
      if (!spec) return 'unknown';
      var sp = spec[1];
      if (/^\\./.test(sp)) return sp.split('/').pop().replace(/\\.[^.]+$/, '') === base ? 'named-relative-direct' : 'named-relative-other';
      if (/^(@\\/|~\\/|@app\\/|@src\\/|src\\/|app\\/)/.test(sp) || /^@[\\w-]+\\/(?!.*node_modules)/.test(sp) && sp.split('/').length > 2) return 'named-alias';
      return 'named-package';
    }
    return 'not-imported';
  }
  function buildReport(kind, k, siteFile, siteText, inDiff, tag) {
    var sy = D.syms[k], sig = paramsOf(k), first = sig.text.split('\\n')[0] || '';
    var site = siteOf(siteText, sy, extOf(siteFile));
    return {
      kind: kind,
      calls: callsMode(),
      target: {
        ext: extOf(sy.file), kind: kindOf(sy), status: sy.status, inType: sy.name.indexOf('.') >= 0,
        exported: /\\b(export|public|pub|open)\\b/.test(first), isStatic: /\\bstatic\\b|\\bclass func\\b/.test(first),
        isAsync: /\\basync\\b|\\bsuspend\\b/.test(first), params: sig.params, usages: sy.refs.length
      },
      site: {
        ext: extOf(siteFile), place: placeOf(sy.file, siteFile), form: site.form, shape: site.shape, args: site.args,
        imported: importOf(siteFile, sy, site.form), inDiff: inDiff, tag: tag
      }
    };
  }
  function sendReport(rep, done) {
    fetch('/api/reports', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rep)
    }).then(function (r) {
      if (!r.ok) throw new Error();
      done();
      toast('Reported, thank you. Only the shape of the case was sent, no code.');
    }).catch(function () { toast('Could not send the report. Try again in a moment.'); });
  }

  /**
   * Nothing is sent on one click: a dialog shows the line and what will be reported, and
   * waits for "Report". opts: title, text, file, line, code, more (an extra button: [label, fn]), send.
   */
  function confirmReport(opts) {
    var dlg = h('dialog', 'cdlg rpdlg');
    dlg.setAttribute('aria-label', opts.title);
    dlg.appendChild(h('h2', '', opts.title));
    var body = h('div', 'dbody');
    body.appendChild(h('p', '', opts.text));
    var ln = h('div', 'rpline');
    ln.appendChild(h('div', 'rpwhere mono', opts.file + (opts.line ? ':' + opts.line : '')));
    ln.appendChild(h('pre', 'mono', (opts.code || '').trim() || '(empty line)'));
    body.appendChild(ln);
    body.appendChild(h('p', 'rpnote', 'Only the shape of the case is sent to diffmap’s admins, to improve how usages are found: ' +
      'the languages, the kind of symbol, how the call is written. Not the code, names or paths.'));
    dlg.appendChild(body);
    var row = h('div', 'row'), no = h('button', 'hbtn', 'Cancel'), ok = h('button', 'hbtn primary', 'Report');
    no.type = ok.type = 'button';
    if (opts.more) {
      var mb = h('button', 'hbtn rpmore', opts.more[0]);
      mb.type = 'button';
      mb.addEventListener('click', function () { dlg.close(); opts.more[1](); });
      row.appendChild(mb);
    }
    row.appendChild(no); row.appendChild(ok);
    dlg.appendChild(row);
    no.addEventListener('click', function () { dlg.close(); });
    ok.addEventListener('click', function () { dlg.close(); opts.send(); });
    dlg.addEventListener('keydown', function (e) { if (e.key === 'Escape') e.stopPropagation(); });
    dlg.addEventListener('close', function () { dlg.remove(); if (opts.closed) opts.closed(); });
    document.body.appendChild(dlg);
    dlg.showModal();
    no.focus(); // Enter right away cancels, it doesn't send
  }

  // Missing: the reviewer clicks the line in the code that uses it, then confirms.
  var picking = null, pickBar = null, pickMsg = null;
  function stopPick() {
    picking = null;
    document.body.classList.remove('picking');
    if (pickBar) { pickBar.remove(); pickBar = null; }
  }
  function startPick(k) {
    stopPick();
    picking = k;
    document.body.classList.add('picking');
    pickBar = h('div', 'pickbar');
    pickBar.setAttribute('role', 'status');
    var t = h('div', 'ptx');
    var b = h('b', '', 'Report a missing usage of ' + D.syms[k].name);
    t.appendChild(b);
    pickMsg = h('span', '', 'Click the line in the code that uses it but isn’t listed under Usages. You can check it before it is sent.');
    t.appendChild(pickMsg);
    pickBar.appendChild(t);
    var x = h('button', 'hbtn', 'Cancel'); x.type = 'button'; x.title = 'Cancel (Esc)'; x.addEventListener('click', stopPick);
    pickBar.appendChild(x);
    var main = document.querySelector('.main');
    (main || document.body).insertBefore(pickBar, byId('ed'));
  }
  document.addEventListener('click', function (e) {
    if (picking === null) return;
    var row = e.target.closest && e.target.closest('#ed .dl');
    if (!row) return;
    e.preventDefault(); e.stopPropagation();
    var k = picking, sy = D.syms[k];
    var sec = row.closest('.fsec'), file = sec ? sec.getAttribute('data-path') : sy.file;
    var lnEl = row.querySelector('.ln'), line = lnEl ? lnEl.textContent : '';
    // Not a missing usage: say so and keep picking.
    var why = file === sy.file && String(sy.line) === line ? 'That is where ' + sy.name + ' is defined.'
      : sy.refs.some(function (r) { return r.file === file && String(r.line) === line; }) ? 'That line is already listed under Usages.' : '';
    if (why) {
      pickMsg.textContent = why + ' Click another line, or Cancel.';
      return;
    }
    stopPick();
    row.classList.add('picked');
    confirmReport({
      title: 'Report a missing usage',
      text: 'This line uses ' + sy.name + ', but diffmap doesn’t list it under Usages.',
      file: G.lp(file), line: line, code: rowText(row),
      more: ['Pick another line', function () { startPick(k); }],
      closed: function () { row.classList.remove('picked'); },
      send: function () { sendReport(buildReport('missing', k, file, rowText(row), true, null), function () {}); }
    });
  }, true);
  document.addEventListener('keydown', function (e) { if (picking !== null && e.key === 'Escape') { e.stopPropagation(); stopPick(); } }, true);

  document.addEventListener('diffmap:report', function (e) {
    var d = e.detail;
    if (d.kind === 'missing') { startPick(d.sym); return; }
    var sy = D.syms[d.sym], r = sy.refs[d.ref];
    if (!r) return;
    var tag = r.bad ? 'removed' : r.impl ? 'implements' : r.type ? 'type' : 'call';
    confirmReport({
      title: 'Report a wrong usage',
      text: 'diffmap lists this line as a usage of ' + sy.name + '. Report it if it isn’t one (for example, it uses something else with the same name).',
      file: G.lp(r.file), line: r.line, code: r.text,
      send: function () { sendReport(buildReport('wrong', d.sym, r.file, r.text, !r.out, tag), function () { G.markReported(d.sym, d.ref); }); }
    });
  });

  // ── the Overview tab: description, activity, a comment box, the changes in short ──
  var tov = byId('tabov'), tch = byId('tabch');
  /**
   * Show the Overview ("ov") or the code ("ch"). While the changes are still being got
   * ready, "ch" shows how far that is, and opens them (at pos, the line of a comment) once they are.
   * The address says the tab, so a reload or a link someone is sent keeps it; moving to the
   * other tab is a step in the browser's history ("push"), so its Back button returns to
   * the tab before. "replace" only says where the page is; "none" is for a step the browser
   * has taken already (Back or Forward).
   */
  function setTab(which, pos, how) {
    var ov = which === 'ov', was = document.body.classList.contains('tab-ov') ? 'ov' : 'ch';
    document.body.classList.toggle('tab-ov', ov);
    if (tov) tov.setAttribute('aria-selected', String(ov));
    if (tch) tch.setAttribute('aria-selected', String(!ov));
    var url = location.pathname + location.search + (ov ? '' : '#changes');
    try {
      if (how === 'push' && was !== which) history.pushState({ dmTab: which, dmFrom: was }, '', url);
      else if (how !== 'none') history.replaceState(history.state && history.state.dmTab === which ? history.state : { dmTab: which }, '', url);
    } catch (e) { /* ignore */ }
    retarget();
    backLink();
    if (P) { if (ov) wantChanges = false; else openChanges(pos); }
  }
  /** Back to the Overview: the browser's own Back when that is where the reader came from. */
  function toOverview() {
    if (history.state && history.state.dmTab === 'ch' && history.state.dmFrom === 'ov') history.back();
    else setTab('ov', null, 'push');
    var ovp = byId('ov');
    if (ovp) ovp.scrollTop = 0;
  }
  window.addEventListener('popstate', function () {
    // Only the tab's own steps: a link to a heading in the description changes the address too.
    if (tov && tch && (!location.hash || location.hash === '#changes')) setTab(location.hash ? 'ch' : 'ov', null, 'none');
  });

  // ── the way back, at the top left: from Changes to the Overview, from the Overview to the list ──
  // The list is the one the reader came from (a group's, or one with filters or on page 3),
  // also through other merge requests opened from here (the stack); else the project's list.
  var backA = document.querySelector('.hbtn.back'), BACK_KEY = 'diffmap:back:';
  var listHref = backA ? backA.getAttribute('href') : '';
  try {
    var ref = document.referrer ? new URL(document.referrer) : null, keep = null, mr;
    if (ref && ref.origin === location.origin) {
      if (/\\/-\\/merge_requests\\/?$/.test(ref.pathname)) keep = ref.pathname + ref.search;
      else if ((mr = /^(.*\\/-\\/merge_requests\\/[0-9]+)\\/?$/.exec(ref.pathname)) && '/api' + mr[1] !== M.apiBase) keep = sessionStorage.getItem(BACK_KEY + '/api' + mr[1]);
    }
    if (keep) sessionStorage.setItem(BACK_KEY + M.apiBase, keep);
    listHref = keep || sessionStorage.getItem(BACK_KEY + M.apiBase) || listHref;
  } catch (e) { /* keep the project's list */ }
  function backLink() {
    if (!backA) return;
    var ov = document.body.classList.contains('tab-ov'), label = backA.lastChild;
    backA.setAttribute('href', ov ? listHref : location.pathname + location.search);
    backA.title = ov ? 'Back to the merge requests' : 'Back to the Overview of this merge request';
    label.textContent = ov ? 'Merge requests' : 'Overview';
  }
  if (backA) backA.addEventListener('click', function (e) {
    if (document.body.classList.contains('tab-ov') || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    toOverview();
  });

  // ── the changes, while they are got ready: the Overview works in the meantime ──
  // The page polls how far the download and analysis are. When they are done it loads the
  // whole page (with the changes) in the background, and shows it the moment the reviewer
  // opens Changes. A copy loaded before a comment or approval from here, or a while ago,
  // is loaded again first.
  var P = M.pending, prepared = null, wantChanges = false, gotoPos = null, swapped = false, prepTimer = 0;
  var DRAFT_KEY = 'diffmap:ovdraft:' + M.apiBase, GOTO_KEY = 'diffmap:goto:' + M.apiBase;
  function showPrep(s) {
    var at = s.state === 'downloading' ? 1 : s.state === 'analysing' ? 2 : 3;
    [1, 2, 3].forEach(function (i) { var li = byId('prs' + i); if (li) li.className = i < at ? 'done' : i === at ? 'on' : ''; });
    var step = byId('prstep'), more = byId('prmore'), ovs = byId('ovstep');
    if (step) step.textContent = s.step;
    if (more) more.textContent = s.detail || '';
    if (ovs) ovs.textContent = s.step + (typeof s.percent === 'number' && s.state !== 'ready' ? ' · ' + s.percent + '%' : '');
    ['prfill', 'ovfill'].forEach(function (id) {
      var f = byId(id);
      if (!f) return;
      if (typeof s.percent === 'number') { f.className = 'fill'; f.style.width = s.percent + '%'; }
      else { f.className = 'fill unknown'; f.style.width = ''; }
    });
    if (s.startedAt) P.status.startedAt = s.startedAt;
  }
  function prepTick() {
    var t = byId('prtime');
    if (!t) return;
    var sec = Math.max(0, Math.round((Date.now() - P.status.startedAt) / 1000));
    t.textContent = sec < 60 ? sec + ' s' : Math.floor(sec / 60) + ' min ' + (sec % 60) + ' s';
  }
  function prepFailed(e) {
    if (swapped) return;
    var box = byId('prerr'), msg = byId('prerrmsg'), ovs = byId('ovstep'), n = byId('tabchn');
    if (msg) msg.textContent = 'Could not get the changes ready: ' + e.message;
    if (box) box.hidden = false;
    if (ovs) ovs.textContent = 'Could not get the changes ready. Open Changes to try again.';
    if (n) { n.className = 'bad'; n.textContent = '!'; }
  }
  function pollPrep() {
    if (swapped) return;
    fetch(P.statusUrl, { credentials: 'same-origin' }).then(function (r) {
      if (r.status === 401) throw new Error('Your sign-in has expired. Reload the page to sign in again.');
      return r.json();
    }).then(function (s) {
      if (s.error && !s.state) throw new Error(s.error);
      showPrep(s);
      if (s.state === 'error') throw new Error(s.error || 'Something went wrong.');
      if (s.state === 'ready') return loadChanges();
      setTimeout(pollPrep, 900);
    }).catch(prepFailed);
  }
  /** Load the whole page, with the changes, in the background. */
  function loadChanges() {
    var at = Date.now(), w = writes;
    return fetch(location.pathname + location.search, { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error('the page answered ' + r.status + '. Reload the page.');
      return r.text();
    }).then(function (html) {
      if (swapped) return;
      // Analysed, then dropped from memory before this load: wait for it again.
      if (/<body class="[^"]*pending/.test(html)) { setTimeout(pollPrep, 900); return; }
      if (!/<body class="mr/.test(html)) throw new Error('the page could not be loaded. Reload the page.');
      prepared = { html: html, at: at, writes: w };
      if (codeWaiting.length && window.DOMParser) {
        try { fillCode(new DOMParser().parseFromString(html, 'text/html')); } catch (e) { /* the windows stay without code */ }
      }
      var m = /aria-controls="work">Changes<em>([0-9]+)/.exec(html), n = byId('tabchn'), ovs = byId('ovstep');
      if (n) { n.className = ''; n.removeAttribute('title'); n.textContent = m ? m[1] : '✓'; }
      if (ovs) ovs.textContent = m ? 'Ready: ' + m[1] + (m[1] === '1' ? ' changed file' : ' changed files') : 'Ready';
      var sp = document.querySelector('.ovprep .spin'), tr = document.querySelector('.ovsum .track');
      if (sp) sp.className = 'spin ok';
      if (tr) tr.hidden = true;
      if (wantChanges) openChanges();
    });
  }
  function openChanges(pos) {
    if (pos) gotoPos = pos;
    wantChanges = true;
    if (!prepared) {
      // Failed before: start again.
      var box = byId('prerr');
      if (box && !box.hidden) { box.hidden = true; var n = byId('tabchn'); if (n) { n.className = 'wait'; n.innerHTML = '<span class="spin"></span>'; } pollPrep(); }
      return;
    }
    if (prepared.writes !== writes || Date.now() - prepared.at > 120000) {
      prepared = null;
      showPrep({ state: 'ready', step: 'Opening the changes', percent: 100, detail: '' });
      loadChanges().catch(prepFailed);
      return;
    }
    swap();
  }
  /** Put the loaded page in place of this one, on its Changes tab. */
  function swap() {
    var ovnew = byId('ovnew');
    var unsent = qa('textarea').filter(function (t) { return t.value.trim() && !(ovnew && ovnew.contains(t)); });
    function go() {
      if (!prepared || swapped) return;
      swapped = true;
      clearInterval(prepTimer);
      var ta = ovnew && ovnew.querySelector('textarea');
      try {
        if (ta && ta.value.trim()) sessionStorage.setItem(DRAFT_KEY, ta.value);
        if (gotoPos) sessionStorage.setItem(GOTO_KEY, JSON.stringify(gotoPos));
      } catch (e) { /* private mode: nothing kept */ }
      var html = prepared.html.replace('<body class="mr tab-ov', '<body class="mr');
      document.open();
      document.write(html);
      document.close();
    }
    if (!unsent.length) return go();
    confirmBox('Open the changes?', 'A reply or an edit you have not sent will be lost.', 'Open the changes').then(function (ok) {
      if (ok) go(); else if (history.state && history.state.dmFrom === 'ov') history.back(); else setTab('ov', null, 'replace');
    });
  }
  if (P) {
    showPrep(P.status);
    prepTimer = setInterval(prepTick, 1000);
    prepTick();
    setTimeout(pollPrep, 600);
    var retry = byId('prretry');
    if (retry) retry.addEventListener('click', function () { openChanges(); });
  }
  if (tov && tch) {
    setTab(document.body.classList.contains('tab-ov') ? 'ov' : 'ch', null, 'replace');
    tov.addEventListener('click', function () { if (!document.body.classList.contains('tab-ov')) toOverview(); });
    tch.addEventListener('click', function () { setTab('ch', null, 'push'); });
    var go = byId('ovgo');
    if (go) go.addEventListener('click', function () { setTab('ch', null, 'push'); });
    // The title is the merge request's own page here: its Overview.
    var tt = byId('mrtitle');
    if (tt) tt.addEventListener('click', function (e) {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (document.body.classList.contains('tab-ov')) { var ovp = byId('ov'); if (ovp) ovp.scrollTop = 0; }
      else toOverview();
    });
  }
  qa('#ov time[datetime]').forEach(function (t) { t.textContent = when(t.getAttribute('datetime')); });
  // The viewed count follows the one in the toolbar of the code.
  var vc = byId('vcount'), vb = byId('vbar'), oc = byId('ovcount'), ob = byId('ovbar');
  function mirror() { if (oc && vc) oc.textContent = vc.textContent; if (ob && vb) ob.style.width = vb.style.width; }
  if (vc && window.MutationObserver) new MutationObserver(mirror).observe(vc, { childList: true, characterData: true, subtree: true });
  mirror();

  var act = byId('ovact');
  // ── a comment on code, in the activity: a small window on its line and the lines above it ──
  var CODE_ABOVE = 3;
  /** Copies of the line's row and the rows above it, without what makes rows of the code clickable. */
  function codeWin(row) {
    var rows = [row], at = row.previousElementSibling;
    for (; at && rows.length <= CODE_ABOVE; at = at.previousElementSibling) {
      if (at.classList.contains('dl')) rows.unshift(at); // not the gaps, threads and comment boxes between
    }
    var body = h('div', 'code ocb');
    rows.forEach(function (r) {
      var c = r.cloneNode(true);
      ['id', 'title', 'data-sel', 'data-defs'].forEach(function (a) { c.removeAttribute(a); });
      c.className = 'dl ' + (r.classList.contains('add') ? 'add' : r.classList.contains('del') ? 'del' : 'ctx') + (r === row ? ' here' : '');
      qa('.bl', c).forEach(function (x) { x.remove(); });
      qa('.sym', c).forEach(function (x) { x.classList.remove('sym', 'cur', 'land'); x.removeAttribute('data-k'); x.removeAttribute('data-def'); });
      body.appendChild(c);
    });
    return body;
  }
  // While the changes are got ready the code isn't on the page: these windows wait for it.
  var codeWaiting = [];
  function fillCode(doc) {
    var cards = {};
    qa('.fsec', doc).forEach(function (c) { cards[c.getAttribute('data-path')] = c; });
    codeWaiting.forEach(function (w) {
      var row = cards[w.p.path] && rowFor(w.p, cards[w.p.path]);
      if (row) w.box.appendChild(codeWin(row));
    });
    codeWaiting = [];
  }
  /**
   * Bring the threads on the page up to date with list (from GitLab): new threads are
   * placed, new replies added, edited comments, reactions and resolved states redrawn.
   * Answers how many threads and replies are new.
   */
  function mergeDiscussions(list) {
    var threads = 0, replies = 0, others = 0;
    list.forEach(function (d) {
      var rec = threadsById[d.id];
      if (!rec) {
        placeThread(d);
        ovAdd(d);
        threads++;
        others += d.notes.filter(function (n) { return !mine(n.author); }).length;
        return;
      }
      var known = rec.d;
      d.notes.forEach(function (n) {
        var nr = notesById[n.id];
        if (!nr) {
          known.notes.push(n);
          addNote(known, n);
          replies++;
          if (!mine(n.author)) others++;
        } else if (nr.n.body !== n.body || JSON.stringify(nr.n.awards || []) !== JSON.stringify(n.awards || [])) {
          if (nr.n.body !== n.body) nr.edited = true;
          nr.n.body = n.body;
          nr.n.awards = n.awards;
          redraw(nr);
        }
      });
      if (!!known.resolved !== !!d.resolved) { known.resolved = d.resolved; paintResolved(known); }
    });
    if (threads) bump(threads); else indexThreads();
    return { threads: threads, replies: replies, others: others };
  }
  /** One comment thread in the activity; one on code says where, shows it, and goes there. */
  function ovAdd(d) {
    if (!act) return;
    var empty = act.querySelector('li.nil');
    if (empty) empty.remove();
    var li = h('li'), t = threadEl(d);
    if (d.position) {
      // An outdated thread carries the code it was written on; its line isn't one of today's.
      var p = d.position, line = onFile(p) || d.outdated ? null : p.newLine !== null ? p.newLine : p.oldLine;
      var box = h('div', 'ocode'), head = h('button', 'och');
      head.type = 'button';
      head.title = 'Open ' + (line === null ? 'this file' : 'this line') + ' in Changes';
      head.appendChild(h('span', 'ocp', G.lp(p.path)));
      if (line !== null) head.appendChild(h('span', 'ocl', 'line ' + line));
      var to = d.outdated ? { path: p.path, oldLine: null, newLine: null } : p; // its file: the line is another version's
      var goThere = function () {
        setTab('ch', to, 'push');
        var target = rowFor(to) || cardByPath[p.path];
        if (!target) return;
        G.setShut(target.closest('.fsec'), false);
        G.reveal(target);
      };
      head.addEventListener('click', goThere);
      box.appendChild(head);
      if (line !== null) {
        var row = rowFor(p);
        if (row) box.appendChild(codeWin(row));
        else if (P) codeWaiting.push({ box: box, p: p });
      }
      // A click on the code goes there too, unless it selects some of it to copy.
      box.addEventListener('click', function (e) {
        if (!e.target.closest('.ocb') || (window.getSelection && window.getSelection().toString())) return;
        goThere();
      });
      t.insertBefore(box, t.firstChild);
    }
    li.appendChild(t);
    li.setAttribute('data-at', (d.notes[0] && d.notes[0].createdAt) || '');
    placeByTime(li);
  }

  // ── the rest of the activity: commits pushed, labels, reviewers, approvals, merged... ──
  // GitLab's system notes and its label, milestone and state events: each a line with an
  // icon for its kind, who did it, what (in GitLab's words) and when, among the threads.
  var EV_ICON = {
    commit: '<circle cx="8" cy="8" r="2.5"></circle><path d="M1.5 8h4M10.5 8h4"></path>',
    label: '<path d="M2.5 2.5h5.25l5.75 5.75-5.25 5.25L2.5 7.75z"></path><circle cx="5.5" cy="5.5" r=".75"></circle>',
    milestone: '<path d="M8 14.5v-13"></path><path d="M8 3h4.25l1.5 2-1.5 2H8"></path>',
    assignee: '<circle cx="8" cy="5.5" r="2.75"></circle><path d="M2.75 14c.6-2.9 2.7-4.5 5.25-4.5s4.65 1.6 5.25 4.5"></path>',
    review: '<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z"></path><circle cx="8" cy="8" r="2"></circle>',
    draft: '<path d="M3.5 1.5h6l3 3v10h-9z"></path><path d="M9.5 1.5v3h3"></path>',
    edit: '<path d="M10.5 2.5l3 3L6 13H3v-3z"></path><path d="M9 4l3 3"></path>',
    approval: '<path d="M3.5 8.5l3 3 6-6.5"></path>',
    unapproval: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"></path>',
    merge: '<circle cx="4.5" cy="3.5" r="1.75"></circle><circle cx="4.5" cy="12.5" r="1.75"></circle><circle cx="11.5" cy="8.5" r="1.75"></circle><path d="M4.5 5.25v5.5M4.5 5.5c0 2 2 3 5.25 3"></path>',
    closed: '<circle cx="8" cy="8" r="6.25"></circle><path d="M5.75 5.75l4.5 4.5M10.25 5.75l-4.5 4.5"></path>',
    reopened: '<circle cx="8" cy="8" r="6.25"></circle><circle cx="8" cy="8" r="1.5"></circle>',
    branch: '<circle cx="4.5" cy="3.5" r="1.75"></circle><circle cx="4.5" cy="12.5" r="1.75"></circle><circle cx="11.5" cy="4.5" r="1.75"></circle><path d="M4.5 5.25v5.5M11.5 6.25c0 3-3 3.5-6.5 5"></path>',
    mention: '<path d="M6.5 9.5l3-3"></path><path d="M7 4.5L8.5 3A2.5 2.5 0 0 1 12 6.5L10.5 8M9 11.5L7.5 13A2.5 2.5 0 0 1 4 9.5L5.5 8"></path>',
    resolve: '<circle cx="8" cy="8" r="6.25"></circle><path d="M5.4 8.2l1.8 1.8 3.5-3.7"></path>',
    other: '<circle cx="8" cy="8" r="2"></circle>'
  };
  var STATE_ICON = { merged: 'merge', closed: 'closed', reopened: 'reopened' };
  var STATE_TEXT = { locked: 'locked this merge request', unlocked: 'unlocked this merge request' };
  var eventsById = {}; // event id -> event, for the ones shown
  /** When something happened, to place it; an unknown time goes last. */
  function atOf(iso) { var t = Date.parse(iso || ''); return isNaN(t) ? Infinity : t; }
  /** Put a line of the activity (a thread or an event) where its time says. */
  function placeByTime(li) {
    var at = atOf(li.getAttribute('data-at')), k = act.lastElementChild;
    // From the end, as the newest come last; the lines without a time stay at the top.
    while (k && k.hasAttribute('data-at') && atOf(k.getAttribute('data-at')) > at) k = k.previousElementSibling;
    act.insertBefore(li, k ? k.nextSibling : act.firstChild);
  }
  function evIcon(e) {
    if (e.kind === 'state') return STATE_ICON[e.state || (e.text || '').split(' ')[0]] || 'other';
    return EV_ICON[e.kind] ? e.kind : 'other';
  }
  /** "added bug and removed wip labels", the labels in their colours. */
  function labelText(box, l) {
    [['added', l.added], ['removed', l.removed]].filter(function (p) { return p[1].length; }).forEach(function (p, i) {
      box.appendChild(document.createTextNode((i ? ' and ' : '') + p[0] + ' '));
      p[1].forEach(function (lab) {
        box.appendChild(window.diffmapBadges ? window.diffmapBadges.label(lab) : h('b', '', lab.name));
        box.appendChild(document.createTextNode(' '));
      });
      box.appendChild(document.createTextNode(p[1].length === 1 ? 'label' : 'labels'));
    });
  }
  function milestoneText(box, m) {
    box.appendChild(document.createTextNode(m.removed ? 'removed milestone ' : 'changed milestone to '));
    var link = /^https?:/i.test(m.webUrl || '');
    var a = h(link ? 'a' : 'b', 'evm', '%' + m.title);
    if (link) { a.href = m.webUrl; a.target = '_blank'; a.rel = 'noopener'; }
    box.appendChild(a);
  }
  /** One event: its icon, who, what and when; what GitLab lists under it (commits) below. */
  function evEl(e) {
    var li = h('li', 'ev sys'), ic = h('span', 'evi');
    li.setAttribute('data-id', e.id);
    li.setAttribute('data-kind', e.kind);
    li.setAttribute('data-at', e.createdAt || '');
    ic.innerHTML = svg(EV_ICON[evIcon(e)]);
    li.appendChild(ic);
    var body = h('div', 'evb'), head = h('div', 'evh'), x = h('span', 'evx'), more = null;
    if (e.author && window.diffmapBadges) head.appendChild(window.diffmapBadges.avatar(e.author, 'sm'));
    head.appendChild(h('b', '', e.author ? e.author.name : 'Someone'));
    head.appendChild(document.createTextNode(' '));
    head.appendChild(x);
    if (e.labels) labelText(x, e.labels);
    else if (e.milestone) milestoneText(x, e.milestone);
    else if (e.text) {
      more = h('div', 'evmore md');
      more.innerHTML = markdownHtml(e.text, M.md); // every character escaped; only its own markup is HTML
      var first = more.firstElementChild;
      if (first && first.tagName === 'P') {
        while (first.firstChild) x.appendChild(first.firstChild);
        first.remove();
      }
      if (!more.children.length) more = null;
    } else x.textContent = STATE_TEXT[e.state] || e.state || '';
    if (e.createdAt) {
      var t = h('time', 'evt', when(e.createdAt));
      t.setAttribute('datetime', e.createdAt);
      head.appendChild(document.createTextNode(' · '));
      head.appendChild(t);
    }
    body.appendChild(head);
    if (more) body.appendChild(more);
    li.appendChild(body);
    return li;
  }
  /** Add an event to the activity, once. Answers whether it is new. */
  function evAdd(e) {
    if (!act || !e || !e.id || eventsById[e.id]) return false;
    var empty = act.querySelector('li.nil');
    if (empty) empty.remove();
    eventsById[e.id] = e;
    placeByTime(evEl(e));
    return true;
  }
  /** The events GitLab has now: the new ones (by id) go where their time says. Answers how many. */
  function mergeActivity(list) {
    var n = 0;
    list.forEach(function (e) { if (evAdd(e)) n++; });
    if (n) approvalLines();
    return n;
  }
  /** Whether the activity says it with its time: an event of this kind (by this person). */
  function inActivity(kind, user, re) {
    return Object.keys(eventsById).some(function (id) {
      var e = eventsById[id];
      return e.kind === kind && (!user || (e.author && e.author.username === user.username)) && (!re || re.test(e.text || ''));
    });
  }
  /**
   * Approvals come from the activity, with their time. Where it has none (an older GitLab,
   * or the activity couldn't be read), those who approved are listed at the top, as before.
   */
  function approvalLines() {
    qa('li.ev.appr', act).forEach(function (li) { li.remove(); });
    if (inActivity('approval')) return;
    M.approvals.approvedBy.slice().reverse().forEach(function (u) {
      var li = h('li', 'ev appr'), ok = h('span', 'ok');
      ok.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>';
      li.appendChild(ok);
      var txt = h('span');
      txt.appendChild(h('b', '', u.name));
      txt.appendChild(document.createTextNode(' approved this merge request'));
      li.appendChild(txt);
      act.insertBefore(li, act.firstChild);
    });
  }
  // Which of it to show, as GitLab's filter has it: everything, the comments, or the history.
  var ovFilter = byId('ovfilter'), SHOW_KEY = 'diffmap:activity';
  function showActivity(v) {
    if (v !== 'comments' && v !== 'history') v = 'all';
    if (ovFilter) ovFilter.value = v;
    if (act) act.setAttribute('data-show', v);
  }
  if (ovFilter) ovFilter.addEventListener('change', function () {
    showActivity(ovFilter.value);
    try { localStorage.setItem(SHOW_KEY, ovFilter.value); } catch (e) { /* not kept */ }
  });
  try { showActivity(localStorage.getItem(SHOW_KEY)); } catch (e) { showActivity('all'); }
  if (act) {
    // One timeline, oldest first like GitLab's: the threads and the events by time.
    var acts = M.activity || [];
    M.discussions.map(function (d) { return { at: atOf(d.notes[0] && d.notes[0].createdAt), d: d }; })
      .concat(acts.map(function (e) { return { at: atOf(e.createdAt), e: e }; }))
      .sort(function (a, b) { return (a.at - b.at) || 0; })
      .forEach(function (it) { if (it.d) ovAdd(it.d); else evAdd(it.e); });
    approvalLines();
    if (!act.children.length) act.appendChild(h('li', 'nil', 'No comments or approvals yet.'));
  }
  // A comment on the whole merge request, straight from the Overview.
  var ovnew = byId('ovnew');
  function ovBox() {
    var c = composer({
      submit: function (body) { return post('/discussions', { body: body }); },
      done: function (r) {
        genList.appendChild(threadEl(r.discussion)); bump();
        ovAdd(r.discussion);
        c.replaceWith(ovBox());
      },
      draft: function (body) { return post('/drafts', { body: body }); },
      drafted: function (r) { addDraft(r.draft); c.replaceWith(ovBox()); },
      cancel: function () { c.querySelector('textarea').value = ''; }
    });
    return c;
  }
  if (ovnew && !M.readOnly) ovnew.appendChild(ovBox());

  // Coming from the Overview shown while the changes were got ready: keep what was being
  // written there, and go to the line of the comment that was picked.
  if (!P) {
    try {
      var draft = sessionStorage.getItem(DRAFT_KEY), goto = sessionStorage.getItem(GOTO_KEY);
      sessionStorage.removeItem(DRAFT_KEY); sessionStorage.removeItem(GOTO_KEY);
      var dta = draft && ovnew && ovnew.querySelector('textarea');
      if (dta) dta.value = draft;
      var gp = goto && JSON.parse(goto), gt = gp && (rowFor(gp) || cardByPath[gp.path]);
      if (gt) { G.setShut(gt.closest('.fsec'), false); G.reveal(gt); }
    } catch (e) { /* nothing kept */ }
  }

  // ── the stack, the merge box, reviewers' states and Request changes (filled from /state) ──
  M.reviewerStates = {}; // username -> GitLab's review state
  var REVIEW_STATE = {
    approved: ['Approved', 'ok'], requested_changes: ['Requested changes', 'bad'],
    reviewed: ['Reviewed', ''], review_started: ['Reviewing', '']
  };
  function setReviewers(list) {
    if (!list) return;
    M.reviewerStates = {};
    list.forEach(function (r) { M.reviewerStates[r.user.username] = r.state; });
    M.reviewers = list.map(function (r) { return r.user; }); // GitLab's own list, with anyone just added
    reviewEvents(list);
    if (side && B) render();
  }
  /** "X requested changes", in the activity, like the approvals. */
  function reviewEvents(list) {
    if (!act) return;
    qa('li.ev.rc', act).forEach(function (li) { li.remove(); });
    list.filter(function (r) {
      // Said in the activity already, with its time.
      return r.state === 'requested_changes' && !inActivity('review', r.user, /^requested changes/);
    }).forEach(function (r) {
      var empty = act.querySelector('li.nil');
      if (empty) empty.remove();
      var li = h('li', 'ev rc'), ic = h('span', 'no');
      ic.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 7v6M12 16.5v.5"></path></svg>';
      li.appendChild(ic);
      var txt = h('span');
      txt.appendChild(h('b', '', r.user.name));
      txt.appendChild(document.createTextNode(' requested changes'));
      li.appendChild(txt);
      act.insertBefore(li, act.firstChild);
    });
  }

  /** Where diffmap shows another merge request of this project, on the tab shown now. */
  function mapUrl(iid) {
    return location.pathname.replace(/\\/\\d+\\/?$/, '/' + iid) + (document.body.classList.contains('tab-ov') ? '' : '#changes');
  }
  /** Links to other merge requests follow the tab: from Changes, they open on Changes. */
  function retarget() {
    qa('a[data-iid]').forEach(function (a) { a.href = mapUrl(Number(a.dataset.iid)); });
  }

  function renderStack(stack) {
    var box = byId('ovstack');
    if (!box || !stack || stack.length < 2) return;
    var at = 0;
    stack.forEach(function (s, i) { if (s.iid === M.iid) at = i; });
    box.textContent = '';
    var head = h('h3');
    head.appendChild(document.createTextNode('Stack'));
    head.appendChild(h('span', 'cnt', (at + 1) + ' of ' + stack.length));
    box.appendChild(head);
    box.appendChild(h('p', 'hint', 'Each merge request targets the branch of the one below it. Merge from the bottom up.'));
    var ol = h('ol', 'stk');
    // Top of the stack first, like a pile; the bottom one targets the default branch.
    stack.slice().reverse().forEach(function (s) {
      var li = h('li', s.iid === M.iid ? 'cur' : '');
      var a = h(s.iid === M.iid ? 'span' : 'a', 'si');
      if (s.iid !== M.iid) { a.href = mapUrl(s.iid); a.dataset.iid = s.iid; a.title = 'Open ' + M.refPrefix + s.iid + ' in diffmap'; }
      else a.setAttribute('aria-current', 'page');
      a.appendChild(h('span', 'dot'));
      var t = h('span', 'st');
      var top = h('span', 'tt');
      top.appendChild(h('span', 'sref', M.refPrefix + s.iid));
      top.appendChild(h('bdi', '', ' ' + s.title));
      if (s.draft) top.appendChild(h('span', 'pill', 'Draft'));
      t.appendChild(top);
      t.appendChild(h('span', 'br', s.sourceBranch + ' → ' + s.targetBranch));
      a.appendChild(t);
      li.appendChild(a);
      ol.appendChild(li);
    });
    box.appendChild(ol);
    box.hidden = false;
    // In the title too, with the ones below and above it a click away (on either tab).
    var m = byId('mrmeta');
    if (m) {
      var old = m.querySelector('.stknav');
      if (old) old.remove();
      var nav = h('span', 'stknav');
      nav.setAttribute('role', 'group');
      nav.setAttribute('aria-label', 'Stack');
      function step(s, sign, where) {
        var b = h(s ? 'a' : 'span', 'stkstep' + (s ? '' : ' off'), sign);
        if (s) {
          b.href = mapUrl(s.iid);
          b.dataset.iid = s.iid;
          b.title = where + ': ' + M.refPrefix + s.iid + ' · ' + s.title + (s.draft ? ' (draft)' : '');
          b.setAttribute('aria-label', where + ': ' + M.refPrefix + s.iid);
        } else b.setAttribute('aria-hidden', 'true');
        return b;
      }
      nav.appendChild(step(stack[at - 1], '‹', 'Below in the stack'));
      var p = h('span', 'stkpill', 'Stack ' + (at + 1) + '/' + stack.length);
      p.title = stack.map(function (s) { return M.refPrefix + s.iid + (s.iid === M.iid ? ' (this one)' : ''); }).join(' → ');
      nav.appendChild(p);
      nav.appendChild(step(stack[at + 1], '›', 'Above in the stack'));
      m.insertBefore(nav, m.firstChild);
    }
  }

  // ── the merge box ──
  var mbox = byId('ovmerge'), checks = 0, conflictFiles;
  var BLOCKED = {
    not_approved: 'It needs more approvals before it can be merged.',
    draft_status: "It's a draft. Mark it as ready in " + M.hostName + ' to merge it.',
    discussions_not_resolved: 'All threads must be resolved before it can be merged.',
    ci_must_pass: 'The pipeline must succeed before it can be merged.',
    ci_still_running: 'The pipeline is still running.',
    need_rebase: 'The source branch is behind ' + M.targetBranch + ' and must be rebased first.',
    requested_changes: 'A reviewer requested changes. It can be merged once they approve or remove their request.',
    blocked_status: 'Other merge requests must be merged first.',
    not_open: 'It is not open.',
    commits_status: 'The source branch has no commits, or does not exist.',
    jira_association_missing: 'The title or description must name a Jira issue.',
    external_status_checks: 'External status checks must pass first.',
    security_policy_violations: 'Security policies must be satisfied first.',
    merge_request_blocked: 'Another merge request blocks it.',
    locked_paths: 'It changes files someone has locked.',
    locked_lfs_files: 'It changes LFS files someone has locked.',
    title_regex: "Its title doesn't match the project's rules."
  };
  var CHECKING = /^(checking|unchecked|preparing|approvals_syncing|cannot_be_merged_recheck)$/;
  // What auto-merge waits for. Before GitLab 17 it waits for the pipeline only, and GitLab refuses the rest.
  var AUTO_WAITS = /^(ci_must_pass|ci_still_running|not_approved|discussions_not_resolved|draft_status|blocked_status|requested_changes)$/;
  var RUNNING = /^(running|pending|created|waiting_for_resource|preparing|scheduled|waiting_for_callback)$/;
  function mrow(icon, title, text) {
    var r = h('div', 'mrow'), ic = h('span', 'mic ' + icon);
    ic.setAttribute('aria-hidden', 'true');
    r.appendChild(ic);
    var t = h('div', 'mtx');
    t.appendChild(h('b', '', title));
    if (text) t.appendChild(h('div', 'msub', text));
    r.appendChild(t);
    return r;
  }
  function gitlabLink(text, path) {
    var a = h('a', 'hbtn', text);
    a.href = M.webUrl + (path || '');
    a.target = '_blank';
    a.rel = 'noopener';
    return a;
  }
  function renderMerge(ms) {
    if (!mbox) return;
    mbox.textContent = '';
    mbox.className = 'msec mbox';
    if (!ms) { mbox.appendChild(mrow('wait', "Can't tell whether it can be merged", 'Look in ' + M.hostName + '.')); return; }
    showConflictPill(ms.hasConflicts || ms.status === 'conflict');
    if (ms.state !== 'opened') { // nothing left to approve or ask for
      ['approve', 'reqchg'].forEach(function (id) { var b = byId(id); if (b) b.hidden = true; });
    }
    if (ms.state === 'merged') {
      mbox.classList.add('merged');
      var by = ms.mergedBy ? ' by ' + ms.mergedBy.name : '';
      mbox.appendChild(mrow('merged', 'Merged' + by, ms.mergedAt ? when(ms.mergedAt) : ''));
      return;
    }
    if (ms.state !== 'opened') { mbox.appendChild(mrow('bad', 'Closed', 'This merge request was closed without merging.')); return; }
    if (ms.autoMerge) { renderAutoMerge(ms); return; }
    if (ms.hasConflicts || ms.status === 'conflict') { renderConflicts(ms); return; }
    if (CHECKING.test(ms.status)) {
      mbox.appendChild(mrow('wait', 'Checking whether it can be merged…'));
      if (checks++ < 6) setTimeout(loadState, 2000 * checks);
      return;
    }
    var newer = ms.headSha && M.headSha && ms.headSha !== M.headSha;
    var ready = ms.status === 'mergeable' || ms.status === 'can_be_merged';
    var pipeline = ms.status === 'ci_must_pass' || ms.status === 'ci_still_running';
    // Auto-merge: blocked only by what it can wait for, or ready while a pipeline still runs (like GitLab).
    var waits = AUTO_WAITS.test(ms.status);
    var running = ready && RUNNING.test(ms.pipeline || '');
    if (ready) mbox.classList.add('ok');
    mbox.appendChild(ready
      ? mrow('ok', 'Ready to merge into ' + ms.targetBranch)
      : mrow(pipeline ? 'wait' : 'warn', 'Merge blocked', BLOCKED[ms.status] || (M.hostName + " says it can't be merged yet (" + ms.status.replace(/_/g, ' ') + ').')));
    if (ms.status === 'discussions_not_resolved' && openCount().open) {
      var gu = h('div', 'mact'), gb = h('button', 'hbtn', 'Show the unresolved threads');
      gb.type = 'button';
      gb.addEventListener('click', function () { nextUnresolved(); });
      gu.appendChild(gb);
      mbox.appendChild(gu);
    }
    if (newer) {
      mbox.appendChild(h('p', 'mnote', 'New commits were pushed since this page loaded. Reload it and review them before merging.'));
      return;
    }
    if (ms.status === 'need_rebase') { var nr = h('div', 'mact'); nr.appendChild(gitlabLink('Rebase in ' + M.hostName)); mbox.appendChild(nr); }
    if (!ready && !waits) return;
    if (!ms.canMerge) {
      mbox.appendChild(h('p', 'mnote', "You can't merge into " + ms.targetBranch + '. Someone with the Developer role or more on it can.'));
      return;
    }
    if (M.readOnly) return;
    if (!ready) mbox.appendChild(h('p', 'mnote', 'Set it to auto-merge and ' + M.hostName + ' merges it by itself once this is sorted out and every other check passes.'));
    else if (running) mbox.appendChild(h('p', 'mnote', (ms.pipeline === 'running' ? 'The pipeline is still running.' : "The pipeline hasn't finished (" + ms.pipeline.replace(/_/g, ' ') + ').') + ' Auto-merge waits for it to succeed; Merge now does not.'));
    var actsRow = h('div', 'mact');
    function opt(label, on) {
      var l = h('label', 'mopt'), cb = h('input');
      cb.type = 'checkbox'; cb.checked = !!on;
      l.appendChild(cb); l.appendChild(document.createTextNode(' ' + label));
      actsRow.appendChild(l);
      return cb;
    }
    function button(auto, primary) {
      var label = auto ? 'Set to auto-merge' : running ? 'Merge now' : 'Merge';
      var b = h('button', 'hbtn' + (primary ? ' primary' : ''), label);
      b.type = 'button';
      b.dataset.label = label;
      b.title = auto
        ? 'Merge into ' + ms.targetBranch + ' by itself once the pipeline succeeds and every check passes'
        : 'Merge into ' + ms.targetBranch + ' now' + (running ? ', without waiting for the pipeline' : '');
      b.addEventListener('click', function () { send(b, auto); });
      actsRow.appendChild(b);
      return b;
    }
    var buttons = [];
    if (!ready || running) buttons.push(button(true, true));
    if (ready) buttons.push(button(false, !running));
    var del = opt('Delete source branch', ms.removeSourceBranch), squash = opt('Squash commits', ms.squash);
    var err = h('span', 'err');
    actsRow.appendChild(err);
    function send(b, auto) {
      buttons.forEach(function (x) { x.disabled = true; });
      b.textContent = auto ? 'Setting…' : 'Merging…';
      err.textContent = '';
      post('/merge', { sha: M.headSha, squash: squash.checked, removeSourceBranch: del.checked, whenPipelineSucceeds: auto }).then(function (r) {
        toast(r.merge.state === 'merged' ? 'Merged into ' + ms.targetBranch + '.' : r.merge.autoMerge ? 'Set to auto-merge: it merges once the pipeline succeeds and every check passes.' : 'Sent to ' + M.hostName + '.');
        renderMerge(r.merge);
        if (r.merge.state !== 'merged' && !r.merge.autoMerge) setTimeout(loadState, 2000);
      }, function (e) {
        err.textContent = e.message;
        buttons.forEach(function (x) { x.disabled = false; x.textContent = x.dataset.label; });
      });
    }
    mbox.appendChild(actsRow);
  }

  /** Set to auto-merge: who set it, what it waits for, and a button to cancel it. */
  function renderAutoMerge(ms) {
    mbox.classList.add('auto');
    var by = ms.autoMergeBy ? ' by ' + ms.autoMergeBy.name : '';
    var waits = ms.status === 'mergeable' || ms.status === 'can_be_merged'
      ? (RUNNING.test(ms.pipeline || '') ? 'Waiting for the pipeline to succeed.' : 'Merging…')
      : (BLOCKED[ms.status] || 'Waiting for: ' + ms.status.replace(/_/g, ' ') + '.');
    mbox.appendChild(mrow('auto', 'Set to auto-merge' + by,
      'It merges into ' + ms.targetBranch + ' by itself once the pipeline succeeds and every check passes. ' + waits));
    if (M.readOnly || !ms.canMerge) return;
    var row = h('div', 'mact'), b = h('button', 'hbtn', 'Cancel auto-merge'), err = h('span', 'err');
    b.type = 'button';
    b.title = "Stop it from merging by itself; it can still be merged by hand";
    b.addEventListener('click', function () {
      b.disabled = true; b.textContent = 'Cancelling…'; err.textContent = '';
      post('/cancel_auto_merge', {}).then(function (r) {
        toast('Auto-merge cancelled.');
        renderMerge(r.merge);
      }, function (e) {
        err.textContent = e.message;
        b.disabled = false; b.textContent = 'Cancel auto-merge';
      });
    });
    row.appendChild(b); row.appendChild(err);
    mbox.appendChild(row);
    // Look again now and then, so the box shows when it has merged.
    if (autoChecks++ < 20) setTimeout(loadState, 15000);
  }
  var autoChecks = 0;

  function renderConflicts(ms) {
    mbox.classList.add('bad');
    mbox.appendChild(mrow('bad', 'Merge conflicts',
      'This branch has conflicts with ' + ms.targetBranch + ' that must be resolved before it can be merged.'));
    var list = h('div', 'mfiles');
    mbox.appendChild(list);
    function fill(files) {
      list.textContent = '';
      if (files === undefined) { list.appendChild(h('p', 'mnote', 'Finding the files that conflict…')); return; }
      if (!files || !files.length) return;
      list.appendChild(h('p', 'mnote', files.length === 1 ? 'This file conflicts:' : 'These ' + files.length + ' files conflict:'));
      var ul = h('ul');
      files.slice(0, 50).forEach(function (f) {
        var li = h('li'), card = cardByPath[f];
        if (card) {
          var b = h('button', 'mono', G.lp(f));
          b.type = 'button';
          b.title = 'Show its changes';
          b.addEventListener('click', function () { setTab('ch', null, 'push'); G.setShut(card, false); G.reveal(card); });
          li.appendChild(b);
        } else li.appendChild(h('span', 'mono', G.lp(f)));
        ul.appendChild(li);
      });
      if (files.length > 50) ul.appendChild(h('li', 'nil', 'and ' + (files.length - 50) + ' more'));
      list.appendChild(ul);
    }
    fill(conflictFiles);
    if (conflictFiles === undefined) get('/conflicts').then(function (j) { conflictFiles = j.files; fill(conflictFiles); }, function () { conflictFiles = null; fill(null); });
    var row = h('div', 'mact');
    row.appendChild(gitlabLink('Resolve in ' + M.hostName, '/conflicts'));
    row.appendChild(h('span', 'mnote', 'or merge ' + ms.targetBranch + ' into your branch locally, fix the files and push.'));
    mbox.appendChild(row);
  }
  function showConflictPill(on) {
    var m = byId('mrmeta'), p = m && m.querySelector('.cfpill');
    if (on && m && !p) {
      p = h('button', 'pill bad cfpill', 'Merge conflicts');
      p.type = 'button';
      p.title = 'Show the conflicts in the Overview';
      p.addEventListener('click', function () { setTab('ov', null, 'push'); if (mbox) mbox.scrollIntoView({ block: 'center' }); });
      m.appendChild(p);
    } else if (!on && p) p.remove();
  }

  // ── pipeline and approvals, in the merge widget, like GitLab ──
  var PIPE_WORD = {
    success: ['passed', 'ok'], failed: ['failed', 'bad'], running: ['running', 'wait'], pending: ['pending', 'wait'],
    created: ['created', 'wait'], preparing: ['preparing', 'wait'], waiting_for_resource: ['waiting for a runner', 'wait'],
    scheduled: ['scheduled', 'wait'], canceled: ['canceled', 'neutral'], skipped: ['skipped', 'neutral'],
    manual: ['waiting for a manual action', 'neutral']
  };
  function renderPipeline() {
    var box = byId('ovpipe');
    if (!box) return;
    box.textContent = '';
    var p = M.pipeline;
    if (!p) { box.appendChild(mrow('neutral', 'No pipeline ran for this commit')); return; }
    var w = PIPE_WORD[p.status] || [p.status.replace(/_/g, ' '), 'neutral'];
    var r = mrow(w[1], 'Pipeline #' + p.id + ' ' + w[0]);
    if (p.webUrl) {
      var a = h('a', 'mlink', 'View pipeline');
      a.href = p.webUrl; a.target = '_blank'; a.rel = 'noopener';
      r.querySelector('.mtx').appendChild(a);
    }
    box.appendChild(r);
  }
  function renderApprovals() {
    var box = byId('ovappr');
    if (!box) return;
    box.textContent = '';
    var a = M.approvals, n = a.approvedBy.length;
    var done = a.required ? a.left === 0 : n > 0;
    var title = a.required
      ? (a.left ? 'Requires ' + a.left + ' more approval' + (a.left === 1 ? '' : 's') + ' (' + n + ' of ' + a.required + ')' : 'Approved')
      : (n ? 'Approved' : 'Approval is optional');
    var r = mrow(done ? 'ok' : 'neutral', title);
    if (n) {
      var by = h('div', 'msub mby');
      by.appendChild(document.createTextNode('Approved by '));
      a.approvedBy.forEach(function (u) { if (window.diffmapBadges) by.appendChild(window.diffmapBadges.avatar(u, 'sm')); });
      by.appendChild(document.createTextNode(' ' + a.approvedBy.map(function (u) { return u.name; }).join(', ')));
      r.querySelector('.mtx').appendChild(by);
    }
    box.appendChild(r);
  }
  renderPipeline();
  renderApprovals();

  function loadState() {
    // The stack came with the page: only the merge box and the reviewers are asked for.
    return get(M.stack ? '/state?stack=0' : '/state').then(function (j) {
      if (j.stack) renderStack(j.stack);
      renderMerge(j.merge);
      setReviewers(j.reviewers);
    }, function () { renderMerge(null); });
  }

  // ── quick actions: GitLab ran them when the comment was posted; show what they did ──
  /** Say what GitLab did (in its own words when it gives them), and show again what may have changed. */
  function ranActions(a, body) {
    var said = (a.summary || []).filter(function (x) { return x; }).join(' ');
    var list = actionNames(body).map(function (n) { return '/' + n; });
    toast(said || (list.length ? 'Quick actions sent to ' + M.hostName + ': ' + list.join(', ') + '.' : 'Quick actions sent to ' + M.hostName + '.'));
    refreshDetails();
    if (DRAFTS && list.indexOf('/submit_review') >= 0) reloadDrafts();
    live(); // a comment kept with them, and anything else that came in
  }
  /** Labels, people, milestone, title and approvals as GitLab has them now; the merge box and reviewers too. */
  function refreshDetails() {
    loadState();
    get('/details').then(function (d) {
      M.labels = d.labels || [];
      M.assignees = d.assignees || [];
      M.reviewers = d.reviewers || [];
      M.milestone = d.milestone || null;
      var t = byId('mrtitle'), tb = t && t.querySelector('bdi');
      if (tb && d.title) tb.textContent = d.title;
      if (B) refreshMeta();
      if (d.approvals) showApprovals(d.approvals);
      if (side && B) render();
    }, function () { /* the page keeps what it shows */ });
  }
  /** /submit_review posted the pending comments: those GitLab no longer has go (they come back as threads). */
  function reloadDrafts() {
    get('/drafts').then(function (j) {
      var still = {};
      (j.drafts || []).forEach(function (d) { still[d.id] = true; });
      (DRAFTS || []).slice().forEach(function (d) { if (!still[d.id]) dropDraft(d.id); });
    }, function () { /* kept as they are */ });
  }

  // ── Request changes: a comment that says what must change, posted as a review ──
  var rq = byId('reqchg');
  if (rq) rq.addEventListener('click', function () {
    var dlg = h('dialog', 'cdlg rqdlg');
    dlg.setAttribute('aria-label', 'Request changes');
    dlg.appendChild(h('h2', '', 'Request changes'));
    var body = h('div', 'dbody');
    body.appendChild(h('p', '', 'Say what needs to change. It is posted as a comment, and ' + M.hostName +
      ' shows you as requesting changes, which blocks merging until you approve. You are added as a reviewer if you aren’t one.' +
      (reviewing() ? ' Your ' + (DRAFTS.length === 1 ? 'pending comment is' : DRAFTS.length + ' pending comments are') + ' posted with it.' : '')));
    var ta = h('textarea');
    ta.placeholder = 'What needs to change? (Markdown)';
    ta.setAttribute('aria-label', 'What needs to change');
    ta.dir = 'auto';
    body.appendChild(mdEditor(ta));
    var err = h('div', 'err');
    body.appendChild(err);
    dlg.appendChild(body);
    var row = h('div', 'row');
    var no = h('button', 'hbtn', 'Cancel'), ok = h('button', 'hbtn danger', 'Request changes');
    no.type = ok.type = 'button';
    row.appendChild(no); row.appendChild(ok);
    dlg.appendChild(row);
    function close() { dlg.close(); }
    function send() {
      var text = ta.value.trim();
      if (!text) { err.textContent = 'Say what needs to change.'; ta.focus(); return; }
      if (stillUploading(ta, err)) return;
      ok.disabled = no.disabled = true;
      ok.textContent = 'Sending…';
      err.textContent = '';
      // With a review under way, its pending comments go with it (GitLab posts them all).
      (reviewing() ? post('/review', { verdict: 'request_changes', body: text }) : post('/request_changes', { body: text })).then(function (r) {
        close();
        if (r.discussions) afterReview(r);
        else {
          if (r.discussion) { genList.appendChild(threadEl(r.discussion)); bump(); ovAdd(r.discussion); }
          if (r.approvals) showApprovals(r.approvals);
          setReviewers(r.reviewers);
          loadState();
        }
        toast(r.applied ? 'Changes requested.' : 'Your comment is posted, but this ' + M.hostName + " can't mark it as requesting changes (that needs a newer " + M.hostName + ').');
      }, function (e) {
        err.textContent = e.message;
        ok.disabled = no.disabled = false;
        ok.textContent = 'Request changes';
      });
    }
    no.addEventListener('click', close);
    ok.addEventListener('click', send);
    ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send(); });
    dlg.addEventListener('keydown', function (e) { if (e.key === 'Escape') e.stopPropagation(); });
    dlg.addEventListener('close', function () { dlg.remove(); });
    document.body.appendChild(dlg);
    dlg.showModal();
    ta.focus();
  });

  // ── submit your review: the pending comments at once, with a summary and a verdict ──
  /** Bring the page up to date after a review was posted: pending comments became comments. */
  function afterReview(r) {
    // GitLab runs the quick actions of the pending comments as it posts them.
    var acted = (DRAFTS || []).some(function (d) { return actionNames(d.body).length; });
    Object.keys(draftsById).forEach(function (id) { dropDraft(Number(id)); });
    if (DRAFTS) DRAFTS = [];
    showReview();
    if (r.discussions) mergeDiscussions(r.discussions);
    if (r.approvals) showApprovals(r.approvals);
    setReviewers(r.reviewers);
    if (acted) refreshDetails(); else loadState();
  }
  if (rvBtn) rvBtn.addEventListener('click', function () {
    var n = DRAFTS ? DRAFTS.length : 0;
    var dlg = h('dialog', 'cdlg rqdlg rvdlg');
    dlg.setAttribute('aria-label', 'Submit your review');
    dlg.appendChild(h('h2', '', 'Submit your review'));
    var body = h('div', 'dbody');
    body.appendChild(h('p', '', (n === 1 ? 'Your pending comment is' : 'Your ' + n + ' pending comments are') +
      ' posted together, and ' + M.hostName + ' lets the author know once.'));
    var ta = h('textarea');
    ta.placeholder = 'Summary (optional, Markdown)';
    ta.setAttribute('aria-label', 'Summary');
    ta.dir = 'auto';
    body.appendChild(mdEditor(ta));
    var picks = h('div', 'rvpick');
    picks.setAttribute('role', 'radiogroup');
    picks.setAttribute('aria-label', 'Your verdict');
    [
      ['comment', 'Comment', 'Post the comments without approving.'],
      ['approve', 'Approve', 'Post the comments and approve the changes.'],
      ['request_changes', 'Request changes', 'Post the comments and block merging until you approve. You are added as a reviewer if you aren’t one.']
    ].forEach(function (o, i) {
      var lab = h('label', 'rvopt'), r = h('input');
      r.type = 'radio'; r.name = 'verdict'; r.value = o[0]; r.checked = i === 0;
      if (o[0] === 'approve' && ((M.approvals.userHasApproved) || !M.approvals.userCanApprove)) r.disabled = true;
      lab.appendChild(r);
      var txt = h('span');
      txt.appendChild(h('b', '', o[1]));
      txt.appendChild(h('span', 'rvwhy', o[2]));
      lab.appendChild(txt);
      picks.appendChild(lab);
    });
    body.appendChild(picks);
    var err = h('div', 'err');
    body.appendChild(err);
    dlg.appendChild(body);
    var row = h('div', 'row');
    var drop = h('button', 'link danger rvdrop', 'Discard review');
    var no = h('button', 'hbtn', 'Cancel'), ok = h('button', 'hbtn primary', 'Submit review');
    drop.type = no.type = ok.type = 'button';
    row.appendChild(drop); row.appendChild(no); row.appendChild(ok);
    dlg.appendChild(row);
    function close() { if (dlg.open && dlg.close) dlg.close(); else dlg.remove(); }
    function busy(on) { ok.disabled = no.disabled = drop.disabled = on; }
    function submit() {
      if (stillUploading(ta, err)) return;
      var v = picks.querySelector('input:checked').value;
      busy(true);
      ok.textContent = 'Submitting…';
      err.textContent = '';
      post('/review', { verdict: v, body: ta.value.trim() }).then(function (r) {
        close();
        afterReview(r);
        toast(v === 'request_changes' && !r.applied
          ? 'Your comments are posted, but this ' + M.hostName + " can't mark them as requesting changes (that needs a newer " + M.hostName + ').'
          : v === 'approve' ? 'Review submitted, and approved.' : v === 'request_changes' ? 'Review submitted: changes requested.' : 'Review submitted.');
      }, function (e) {
        err.textContent = e.message;
        busy(false);
        ok.textContent = 'Submit review';
      });
    }
    function discard() {
      confirmBox('Discard your review?', 'Your pending comments have not been posted. They will be gone for good.', 'Discard review').then(function (yes) {
        if (!yes) return;
        busy(true);
        var ids = (DRAFTS || []).map(function (x) { return x.id; });
        // One at a time: each deleted is gone from the page at once, so a failure leaves the rest to try again.
        ids.reduce(function (p, id) {
          return p.then(function () { return send('DELETE', '/drafts/' + id, {}).then(function () { dropDraft(id); }); });
        }, Promise.resolve()).then(function () { close(); toast('Review discarded.'); }, function (e) {
          err.textContent = e.message;
          busy(false);
        });
      });
    }
    drop.addEventListener('click', discard);
    no.addEventListener('click', close);
    ok.addEventListener('click', submit);
    ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(); });
    dlg.addEventListener('keydown', function (e) { if (e.key === 'Escape') e.stopPropagation(); });
    dlg.addEventListener('close', function () { dlg.remove(); });
    document.body.appendChild(dlg);
    if (dlg.showModal) dlg.showModal();
    ta.focus();
  });

  // ── live: what others write, and new pushes, while the page is open ──
  // Every 30 s while the page is in view (at once when it comes back into view), the threads
  // are asked for again: new ones and new replies show where they belong, and edits,
  // reactions and resolved states are redrawn; so is the activity, whose new events are
  // put where their time says. A push since the page loaded is said once.
  var LIVE_MS = 30000, liveTimer = 0, liveFails = 0, pushShown = false;
  function liveSoon() {
    if (!liveTimer && !swapped) liveTimer = setTimeout(live, LIVE_MS * Math.min(4, 1 + liveFails));
  }
  function live() {
    clearTimeout(liveTimer);
    liveTimer = 0;
    if (swapped || document.visibilityState === 'hidden') return; // picked up again when in view
    fetch(M.apiBase + '/discussions', { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error('status ' + r.status);
      return r.json();
    }).then(function (j) {
      if (swapped || !j || !j.discussions) return;
      liveFails = 0;
      var pushed = !!(j.headSha && M.headSha && j.headSha !== M.headSha);
      // Lines of another version than the code shown here are not today's lines.
      j.discussions.forEach(function (d) {
        var at = d.position && d.position.headSha;
        if (at && at !== M.headSha && !threadsById[d.id]) { d.outdated = true; if (at === j.headSha) d.newer = true; }
      });
      var got = mergeDiscussions(j.discussions);
      var events = j.activity ? mergeActivity(j.activity) : 0; // commits, labels, approvals... since
      if (got.others) toast(got.others === 1 ? 'A new comment came in.' : got.others + ' new comments came in.');
      if (pushed && !pushShown) { pushShown = true; showPushed(); }
      if (got.threads || got.replies || pushed || events) loadState();
    }).catch(function () { liveFails++; }).then(liveSoon);
  }
  /** New commits came after the page loaded: say so, with a way to load them. */
  function showPushed() {
    var bar = h('div', 'pushbar');
    bar.setAttribute('role', 'status');
    bar.appendChild(h('span', '', 'New commits were pushed since this page loaded.'));
    var go = h('button', 'hbtn primary', 'Reload to review them');
    go.type = 'button';
    go.addEventListener('click', function () {
      var unsent = qa('textarea').filter(function (t) { return t.value.trim(); });
      if (!unsent.length) { location.reload(); return; }
      confirmBox('Reload the page?', 'A comment you have not sent will be lost.', 'Reload').then(function (ok) { if (ok) location.reload(); });
    });
    var x = h('button', 'link', 'Later');
    x.type = 'button';
    x.addEventListener('click', function () { bar.remove(); });
    bar.appendChild(go);
    bar.appendChild(x);
    document.body.appendChild(bar);
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') live(); });
  liveSoon();

  if (M.stack) renderStack(M.stack);
  loadState(); // answers after this script has run, so everything below is set up

  // ── blame: who last changed each line, and in which commit (the Blame button, or B) ──
  // Asked from diffmap's own copy of the code, one file at a time as it comes near the
  // screen: added and unchanged lines at the head of the merge request, removed lines
  // where the change starts from. A commit shows on the first of its lines in a row.
  var blameBtn = byId('blame'), edEl = byId('ed'), BLAME_KEY = 'diffmap:blame';
  var blameOn = false, near = [], blameQueue = [], blameBusy = 0, blameWarned = false;
  var commitUrl = M.webUrl.split('/-/merge_requests/')[0] + '/-/commit/';
  var RTF = window.Intl && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' }) : null;
  function ago(t) {
    var s = t - Date.now() / 1000, a = Math.abs(s);
    var u = a < 3600 ? ['minute', 60] : a < 86400 ? ['hour', 3600] : a < 2592000 ? ['day', 86400] : a < 31536000 ? ['month', 2592000] : ['year', 31536000];
    var n = Math.round(s / u[1]);
    if (RTF) return RTF.format(n, u[0]);
    n = Math.abs(n);
    return n + ' ' + u[0] + (n === 1 ? '' : 's') + ' ago';
  }
  function paintBlame(sec, nb, ob) {
    var times = [];
    [nb, ob].forEach(function (b) { if (b) b.commits.forEach(function (c) { if (c.time) times.push(c.time); }); });
    sec._blame = { nb: nb, lo: Math.min.apply(null, times.concat([Infinity])), hi: Math.max.apply(null, times.concat([0])) };
    qa('.code > .dl', sec).forEach(function (r) { blameRow(sec, r, r.classList.contains('del') ? ob : nb); });
    blameRuns(sec);
    blameSince(sec);
    // "What changed since you viewed it" can come later; its rows get the blame too.
    if (window.MutationObserver) new MutationObserver(function () { blameSince(sec); }).observe(sec, { childList: true, subtree: true });
  }
  /**
   * The rows of what changed since the file was viewed: their added and unchanged lines are
   * the head's, so they take its blame; their removed lines are from the version viewed,
   * which isn't blamed, and keep an empty cell so the code stays in line.
   */
  function blameSince(sec) {
    var x = sec._blame;
    qa('.since .dl', sec).forEach(function (r) {
      if (r.querySelector('.bl')) return;
      blameRow(sec, r, r.classList.contains('del') ? null : x.nb);
    });
    qa('.since', sec).forEach(function (box) { blameRuns(sec, box); });
  }
  function blameRow(sec, r, b) {
    var x = sec._blame, lo = x.lo, hi = x.hi;
    var del = r.classList.contains('del');
    var n = Number(r.querySelector(del ? '.lo' : '.ln').textContent);
    var i = b && n ? b.lines[n - 1] : -1, c = i >= 0 && b ? b.commits[i] : null;
    var el = r.querySelector('.bl');
    if (!el) { el = h('a', 'bl'); r.insertBefore(el, r.firstChild); }
    el.textContent = '';
    if (!c) { el.removeAttribute('href'); el.removeAttribute('title'); el.removeAttribute('data-sha'); return; }
    el.dataset.sha = c.sha;
    el.href = commitUrl + c.sha;
    el.target = '_blank';
    el.rel = 'noopener';
    el.title = c.sha.slice(0, 8) + ' · ' + c.author + ' · ' + (c.time ? new Date(c.time * 1000).toLocaleString() : '') + '\\n' + c.summary;
    el.style.setProperty('--age', String(hi > lo && c.time ? (c.time - lo) / (hi - lo) : 1));
    el.appendChild(h('span', 'ba', c.author));
    el.appendChild(h('span', 'bs', c.summary));
    el.appendChild(h('span', 'bt', c.time ? ago(c.time) : ''));
  }
  /** A commit shows on the first line of each run of its lines that are on screen together. */
  function blameRuns(sec, box) {
    var prev = null, whole = !box && sec.classList.contains('whole');
    [].forEach.call((box || sec.querySelector('.code')).children, function (r) {
      if (r.classList.contains('gap') || r.classList.contains('sgap')) { if (!whole) prev = null; return; }
      if (!r.classList.contains('dl') || (!whole && G.hiddenRow(r))) return; // comment threads and folded lines keep the run going
      var el = r.querySelector('.bl'), sha = el && el.dataset.sha || null;
      if (el) el.classList.toggle('cont', !!sha && sha === prev);
      prev = sha;
    });
  }
  function blameNext() {
    while (blameBusy < 3 && blameQueue.length) {
      var sec = blameQueue.shift();
      if (sec.classList.contains('shut')) { sec.dataset.bl = ''; continue; }
      blameBusy++;
      blameFile(sec).then(function () { blameBusy--; blameNext(); });
    }
  }
  function blameFile(sec) {
    var rows = qa('.code > .dl', sec);
    var path = sec.dataset.path, oldPath = sec.dataset.oldPath || path;
    var wantNew = rows.some(function (r) { return !r.classList.contains('del'); });
    var wantOld = rows.some(function (r) { return r.classList.contains('del'); });
    sec.classList.add('bl-wait');
    function one(side, p) { return get('/blame?side=' + side + '&path=' + encodeURIComponent(p)); }
    return Promise.all([wantNew ? one('new', path) : null, wantOld ? one('old', oldPath) : null]).then(function (r) {
      paintBlame(sec, r[0], r[1]);
      sec.dataset.bl = 'done';
      sec.classList.add('bl-done');
    }, function (e) {
      sec.dataset.bl = '';
      if (!blameWarned) { blameWarned = true; toast('Could not get the blame of ' + G.lp(path) + ': ' + e.message); }
    }).then(function () { sec.classList.remove('bl-wait'); });
  }
  /** Blame the files near the screen that are open and not blamed yet. */
  function blameNear() {
    if (!blameOn) return;
    near.forEach(function (sec) {
      if (sec.dataset.bl || sec.classList.contains('shut')) return;
      sec.dataset.bl = 'queued';
      blameQueue.push(sec);
    });
    blameNext();
  }
  function setBlame(on) {
    blameOn = on;
    document.body.classList.toggle('blame-on', on);
    if (blameBtn) blameBtn.setAttribute('aria-pressed', String(on));
    try { localStorage.setItem(BLAME_KEY, on ? '1' : ''); } catch (e) { /* not kept */ }
    blameNear();
  }
  if (blameBtn && edEl) {
    if (window.IntersectionObserver) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          var i = near.indexOf(en.target);
          if (en.isIntersecting && i < 0) near.push(en.target);
          else if (!en.isIntersecting && i >= 0) near.splice(i, 1);
        });
        blameNear();
      }, { root: edEl, rootMargin: '800px 0px' });
      qa('.fsec', edEl).forEach(function (sec) { io.observe(sec); });
    } else near = qa('.fsec', edEl);
    blameBtn.addEventListener('click', function () { setBlame(!blameOn); });
    edEl.addEventListener('diffmap:regap', function (e) { if (e.target.dataset.bl === 'done') blameRuns(e.target); });
    // Opening a collapsed file blames it too.
    document.addEventListener('click', function () { if (blameOn) setTimeout(blameNear, 0); });
    // A click on a commit opens it, and does nothing else (select, comment).
    edEl.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('.bl')) e.stopPropagation(); }, true);
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'b' && e.key !== 'B') return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.body.classList.contains('tab-ov') || document.querySelector('dialog[open]')) return;
      setBlame(!blameOn);
    });
    var keep = '';
    try { keep = localStorage.getItem(BLAME_KEY) || ''; } catch (e) { /* not kept */ }
    if (keep) setBlame(true);
  }

  // ── details, in the Overview: pipeline, approvals, assignees, reviewers, labels, participants ──
  var side = byId('mrside'), B = window.diffmapBadges;
  if (!side || !B) return;
  var editing = null; // the section being edited, so a re-render keeps its picker

  function get(path) {
    return fetch(M.apiBase + path, { credentials: 'same-origin' }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401) throw new Error('Your sign-in has expired. Reload the page to sign in again.');
        if (!r.ok) throw new Error(j.error || ('Request failed (' + r.status + ')'));
        return j;
      });
    });
  }
  // Profile pictures come through diffmap (/avatar); the initials show when there is none.
  function av(u) { var e = B.avatar(u); e.setAttribute('aria-hidden', 'true'); return e; }
  function person(u) {
    var r = h('div', 'u');
    r.appendChild(av(u));
    r.appendChild(h('span', 'nm', u.name));
    r.appendChild(h('span', 'un', '@' + u.username));
    return r;
  }
  function none(text) { return h('div', 'nil', text); }

  function refreshMeta() {
    var m = byId('mrmeta');
    if (!m) return;
    var old = m.querySelector('.labels');
    if (old) old.remove();
    if (M.labels.length) {
      var l = h('span', 'labels');
      M.labels.forEach(function (x) { l.appendChild(B.label(x)); });
      m.appendChild(l);
    }
  }

  function section(title, edit, fill) {
    var sec = h('section'), head = h('div', 'st');
    sec.setAttribute('aria-label', title);
    head.appendChild(h('span', '', title));
    if (edit && !M.readOnly) {
      var b = h('button', '', 'Edit');
      b.type = 'button';
      b.setAttribute('aria-label', 'Edit ' + title.toLowerCase());
      b.addEventListener('click', function () { editing = title; render(); });
      head.appendChild(b);
    }
    sec.appendChild(head);
    var body = h('div');
    if (editing === title && edit) edit(body); else fill(body);
    sec.appendChild(body);
    side.appendChild(sec);
  }

  function users(list, empty) {
    return function (body) {
      if (!list().length) return body.appendChild(none(empty));
      var w = h('div', 'ppl');
      list().forEach(function (u) { w.appendChild(person(u)); });
      body.appendChild(w);
    };
  }

  /**
   * A searchable checklist: what is chosen stays on top, the rest match the search.
   * o: { placeholder, chosen, key, view, search(q) -> Promise of items, save(items) -> Promise }
   */
  function picker(body, o) {
    var box = h('div', 'pick'), q = h('input'), ul = h('ul'), row = h('div', 'row');
    var chosen = o.chosen.slice(), timer = 0, ask = 0;
    q.type = 'search'; q.placeholder = o.placeholder; q.setAttribute('aria-label', o.placeholder);
    function isChosen(it) { return chosen.some(function (c) { return o.key(c) === o.key(it); }); }
    function draw(found) {
      ul.innerHTML = '';
      var term = q.value.trim().toLowerCase();
      var list = chosen.filter(function (c) { return !term || o.text(c).toLowerCase().indexOf(term) >= 0; })
        .concat(found.filter(function (it) { return !isChosen(it); }));
      if (!list.length) { var m = h('li'); m.appendChild(h('div', 'msg', 'Nothing found.')); ul.appendChild(m); return; }
      list.forEach(function (it) {
        var li = h('li'), lab = h('label'), cb = h('input');
        cb.type = 'checkbox'; cb.checked = isChosen(it);
        cb.addEventListener('change', function () {
          if (cb.checked) { if (!isChosen(it)) chosen.push(it); }
          else chosen = chosen.filter(function (c) { return o.key(c) !== o.key(it); });
        });
        lab.appendChild(cb); lab.appendChild(o.view(it));
        li.appendChild(lab); ul.appendChild(li);
      });
    }
    function search() {
      var n = ++ask;
      var m = h('li'); m.appendChild(h('div', 'msg', 'Loading…'));
      if (!ul.children.length) ul.appendChild(m);
      o.search(q.value.trim()).then(function (found) { if (n === ask) draw(found); }, function (e) {
        if (n !== ask) return;
        ul.innerHTML = ''; var li = h('li'); li.appendChild(h('div', 'msg', e.message)); ul.appendChild(li);
      });
    }
    q.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(search, 250); });
    q.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); search(); } });
    var cancel = h('button', '', 'Cancel'), save = h('button', 'primary', 'Apply');
    cancel.type = save.type = 'button';
    cancel.addEventListener('click', function () { editing = null; render(); });
    save.addEventListener('click', function () {
      save.disabled = cancel.disabled = true;
      save.textContent = 'Saving…';
      o.save(chosen).then(function () { editing = null; render(); toast('Saved in ' + M.hostName + '.'); }, function (e) {
        toast(e.message);
        save.disabled = cancel.disabled = false;
        save.textContent = 'Apply';
      });
    });
    row.appendChild(cancel); row.appendChild(save);
    box.appendChild(q); box.appendChild(ul); box.appendChild(row);
    body.appendChild(box);
    search();
    setTimeout(function () { q.focus(); }, 0);
  }

  function saved(r) {
    M.labels = r.labels; M.assignees = r.assignees; M.reviewers = r.reviewers;
    if (r.milestone !== undefined) M.milestone = r.milestone;
    refreshMeta();
  }
  var labelsOnce = null;
  function userPicker(field, key) {
    return function (body) {
      picker(body, {
        placeholder: 'Search people',
        chosen: M[field],
        key: function (u) { return u.id; },
        text: function (u) { return u.name + ' ' + u.username; },
        view: function (u) { return person(u); },
        search: function (q) { return get('/members?q=' + encodeURIComponent(q)).then(function (j) { return j.users; }); },
        save: function (list) {
          var body = {}; body[key] = list.map(function (u) { return u.id; });
          return post('/details', body).then(saved);
        }
      });
    };
  }

  /** "None - assign yourself", like GitLab. */
  function noneSelf(field, label) {
    return function (body) {
      var d = h('div', 'nil');
      d.appendChild(document.createTextNode('None'));
      if (!M.readOnly) {
        d.appendChild(document.createTextNode(' - '));
        var b = h('button', 'lnk', 'assign yourself');
        b.type = 'button';
        b.addEventListener('click', function () {
          b.disabled = true;
          post('/details', { assignSelf: field }).then(function (r) { saved(r); render(); toast('You are now ' + label + '.'); },
            function (e) { toast(e.message); b.disabled = false; });
        });
        d.appendChild(b);
      }
      body.appendChild(d);
    };
  }
  var REVIEW_ICON = {
    approved: ['ok', svg('<circle cx="8" cy="8" r="6.25"></circle><path d="M5.4 8.2l1.8 1.8 3.5-3.7"></path>')],
    requested_changes: ['bad', svg('<circle cx="8" cy="8" r="6.25"></circle><path d="M8 4.8v3.9M8 11h.01"></path>')],
    reviewed: ['', svg('<path d="M3 3.5h10v7H7.5L5 13v-2.5H3z"></path>')],
    review_started: ['', svg('<path d="M1.8 8s2.3-4 6.2-4 6.2 4 6.2 4-2.3 4-6.2 4-6.2-4-6.2-4z"></path><circle cx="8" cy="8" r="1.8"></circle>')]
  };
  function reviewerRow(u) {
    var r = person(u), state = M.reviewerStates[u.username], ic = REVIEW_ICON[state];
    var end = h('span', 'rend');
    if (ic) {
      var s = h('span', 'rsi ' + ic[0]);
      s.innerHTML = ic[1];
      s.title = REVIEW_STATE[state][0];
      s.setAttribute('role', 'img');
      s.setAttribute('aria-label', REVIEW_STATE[state][0]);
      end.appendChild(s);
    }
    // Ask again once they have reviewed (not yourself), like GitLab's ↻.
    if (!M.readOnly && state && state !== 'unreviewed' && !mine(u)) {
      var b = iconBtn('rrq', 'Re-request review from ' + u.name, ICON.redo);
      b.addEventListener('click', function () {
        b.disabled = true;
        post('/rereview', { userId: u.id }).then(function (j) {
          if (j.reviewers) setReviewers(j.reviewers);
          toast('Asked ' + u.name + ' to review again.');
        }, function (e) { toast(e.message); b.disabled = false; });
      });
      end.appendChild(b);
    }
    r.appendChild(end);
    return r;
  }
  function milestonePicker(body) {
    var box = h('div', 'pick'), ul = h('ul'), row = h('div', 'row'), chosen = M.milestone ? M.milestone.id : null;
    ul.appendChild(h('li')).appendChild(h('div', 'msg', 'Loading…'));
    function item(id, text, sub) {
      var li = h('li'), lab = h('label'), rb = h('input');
      rb.type = 'radio'; rb.name = 'milestone'; rb.checked = chosen === id;
      rb.addEventListener('change', function () { chosen = id; });
      lab.appendChild(rb);
      var t = h('span', '', text);
      if (sub) t.appendChild(h('span', 'un', ' ' + sub));
      lab.appendChild(t);
      li.appendChild(lab);
      ul.appendChild(li);
    }
    get('/milestones').then(function (j) {
      ul.textContent = '';
      item(null, 'No milestone');
      j.milestones.forEach(function (m) { item(m.id, m.title, m.dueDate ? 'due ' + m.dueDate : ''); });
    }, function (e) { ul.textContent = ''; ul.appendChild(h('li')).appendChild(h('div', 'msg', e.message)); });
    var cancel = h('button', '', 'Cancel'), save = h('button', 'primary', 'Apply');
    cancel.type = save.type = 'button';
    cancel.addEventListener('click', function () { editing = null; render(); });
    save.addEventListener('click', function () {
      save.disabled = cancel.disabled = true;
      post('/details', { milestoneId: chosen }).then(function (r) { saved(r); editing = null; render(); toast('Saved in ' + M.hostName + '.'); },
        function (e) { toast(e.message); save.disabled = cancel.disabled = false; });
    });
    row.appendChild(cancel); row.appendChild(save);
    box.appendChild(ul); box.appendChild(row);
    body.appendChild(box);
  }
  function copyRow(label, shown, copied) {
    var r = h('div', 'cprow');
    r.appendChild(h('span', 'cl', label));
    r.appendChild(h('span', 'cv', shown));
    var b = iconBtn('', 'Copy ' + label.toLowerCase(), ICON.copy);
    b.addEventListener('click', function () {
      var p = navigator.clipboard ? navigator.clipboard.writeText(copied) : Promise.reject(new Error());
      p.then(function () { toast('Copied ' + copied); }, function () { window.prompt('Copy:', copied); });
    });
    r.appendChild(b);
    return r;
  }
  function plural(n, one) { return n === 1 ? one : n + ' ' + one + 's'; }

  function render() {
    side.innerHTML = '';
    section(plural(M.assignees.length || 1, 'Assignee'), userPicker('assignees', 'assigneeIds'), function (body) {
      if (!M.assignees.length) return noneSelf('assignees', 'an assignee')(body);
      users(function () { return M.assignees; }, 'None')(body);
    });
    section(plural(M.reviewers.length || 1, 'Reviewer'), userPicker('reviewers', 'reviewerIds'), function (body) {
      if (!M.reviewers.length) return noneSelf('reviewers', 'a reviewer')(body);
      var w = h('div', 'ppl');
      M.reviewers.forEach(function (u) { w.appendChild(reviewerRow(u)); });
      body.appendChild(w);
    });
    section('Labels', function (body) {
      picker(body, {
        placeholder: 'Search labels',
        chosen: M.labels,
        key: function (l) { return l.name; },
        text: function (l) { return l.name; },
        view: function (l) { return B.label(l); },
        search: function (q) {
          labelsOnce = labelsOnce || get('/labels').then(function (j) { return j.labels; }, function (e) { labelsOnce = null; throw e; });
          return labelsOnce.then(function (all) {
            var t = q.toLowerCase();
            return all.filter(function (l) { return !t || l.name.toLowerCase().indexOf(t) >= 0; });
          });
        },
        save: function (list) { return post('/details', { labels: list.map(function (l) { return l.name; }) }).then(saved); }
      });
    }, function (body) {
      if (!M.labels.length) return body.appendChild(none('None'));
      var l = h('div', 'labels');
      M.labels.forEach(function (x) { l.appendChild(B.label(x)); });
      body.appendChild(l);
    });
    section('Milestone', milestonePicker, function (body) {
      var m = M.milestone;
      if (!m) return body.appendChild(none('None'));
      var a = h(m.webUrl ? 'a' : 'span', 'mst', m.title);
      if (m.webUrl) { a.href = m.webUrl; a.target = '_blank'; a.rel = 'noopener'; }
      body.appendChild(a);
      if (m.dueDate) body.appendChild(h('div', 'un', 'Due ' + m.dueDate));
    });
    section(plural(M.participants.length, 'Participant'), null, function (body) {
      if (!M.participants.length) return body.appendChild(none('None'));
      var w = h('div', 'avs');
      M.participants.forEach(function (u) { var e = av(u); e.removeAttribute('aria-hidden'); e.setAttribute('role', 'img'); e.setAttribute('aria-label', u.name); w.appendChild(e); });
      body.appendChild(w);
    });
    section('Notifications', null, function (body) {
      var l = h('label', 'sw'), cb = h('input');
      cb.type = 'checkbox'; cb.checked = !!M.subscribed; cb.setAttribute('role', 'switch');
      cb.disabled = !!M.readOnly;
      l.appendChild(h('span', '', 'Notify me about this merge request'));
      l.appendChild(cb);
      cb.addEventListener('change', function () {
        cb.disabled = true;
        post('/subscribe', { on: cb.checked }).then(function (r) {
          M.subscribed = r.subscribed; cb.checked = r.subscribed;
          toast(r.subscribed ? 'Notifications turned on.' : 'Notifications turned off.');
        }, function (e) { cb.checked = !!M.subscribed; toast(e.message); }).then(function () { cb.disabled = false; });
      });
      body.appendChild(l);
    });
    section('Reference', null, function (body) {
      body.appendChild(copyRow('Reference', M.refPrefix + M.iid, M.projectPath + M.refPrefix + M.iid));
      body.appendChild(copyRow('Source branch', M.sourceBranch, M.sourceBranch));
    });
  }

  render();
})();
`;
