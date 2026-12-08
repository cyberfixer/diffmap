/**
 * Browser script added only when the page shows a merge/pull request from the service:
 * shows existing comment threads on their lines and files, lets the reviewer comment on
 * any line (click its line number) or on a file as a whole (Comment, by its name),
 * reply, react, edit or delete a comment, resolve a thread, and approve; the Details panel shows the pipeline, approvals, assignees,
 * reviewers, labels and participants, and edits labels, assignees and reviewers.
 * Talks to the diffmap server, which calls GitLab as the signed-in user.
 * Kept free of template-literal syntax so it can live in a TS string.
 */
export const MR_CLIENT_SCRIPT = `
(function () {
  var M = DIFFMAP.mr, G = window.diffmap;
  if (!M || !G) return;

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
  function rowFor(p) {
    var card = cardByPath[p.path];
    if (!card || onFile(p)) return null;
    var rows = qa('.dl', card);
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
    more: svg('<path class="dot" d="M8 3.5h.01M8 8h.01M8 12.5h.01"></path>')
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
  var EMOJI = {
    thumbsup: '👍', '+1': '👍', thumbsdown: '👎', '-1': '👎', smile: '😄', laughing: '😆', joy: '😂', slight_smile: '🙂',
    sweat_smile: '😅', tada: '🎉', heart: '❤️', rocket: '🚀', eyes: '👀', confused: '😕', thinking: '🤔', sob: '😭',
    white_check_mark: '✅', x: '❌', '100': '💯', fire: '🔥', pray: '🙏', clap: '👏', raised_hands: '🙌', ok_hand: '👌',
    muscle: '💪', sparkles: '✨', bulb: '💡', warning: '⚠️', question: '❓', bug: '🐛', star: '⭐', wave: '👋'
  };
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
    var body = h('div', 'nb', n.body);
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
    rec.els.forEach(function (t) {
      t.classList.toggle('resolved', !!d.resolved);
      t.title = d.resolved ? 'Resolved' : '';
    });
    rec.rsv.forEach(function (b) { b.textContent = d.resolved ? 'Reopen thread' : 'Resolve thread'; });
  }

  /** A new reply shows in every copy of its thread. */
  function addNote(d, note, except) {
    threadsById[d.id].els.forEach(function (t) {
      if (t === except) return;
      t.insertBefore(noteEl(note, d), t.querySelector(':scope > .tfoot, :scope > .composer'));
    });
  }

  function threadEl(d) {
    var rec = threadsById[d.id];
    if (!rec) rec = threadsById[d.id] = { d: d, els: [], rsv: [] };
    var t = h('div', 'thread');
    t.dataset.id = d.id;
    rec.els.push(t);
    d.notes.forEach(function (n) { t.appendChild(noteEl(n, d)); });
    if (!M.readOnly) { // view mode: read the thread, answer on the host
      var foot = h('div', 'tfoot');
      var rb = h('button', 'link', 'Reply…');
      rb.type = 'button';
      rb.addEventListener('click', function () {
        var c = composer({
          label: 'Reply',
          submit: function (body) { return post('/discussions/' + encodeURIComponent(d.id) + '/notes', { body: body }); },
          done: function (note) {
            d.notes.push(note);
            t.insertBefore(noteEl(note, d), c);
            addNote(d, note, t);
            c.replaceWith(foot);
            indexThreads();
          },
          cancel: function () { c.replaceWith(foot); }
        });
        foot.replaceWith(c);
        c.querySelector('textarea').focus();
      });
      foot.appendChild(rb);
      if (d.resolvable) {
        var rs = h('button', 'hbtn rsv');
        rs.type = 'button';
        rs.addEventListener('click', function () {
          rs.disabled = true;
          send('POST', '/discussions/' + encodeURIComponent(d.id) + '/resolve', { resolved: !d.resolved }).then(function (r) {
            d.resolved = r.resolved;
            paintResolved(d);
            indexThreads();
          }, function (e) { toast(e.message); }).then(function () { rs.disabled = false; });
        });
        rec.rsv.push(rs);
        foot.appendChild(rs);
      }
      t.appendChild(foot);
    }
    paintResolved(d);
    return t;
  }

  /** A comment box. opts: label, hint, value, submit(body) -> Promise, done(result), cancel(). */
  function composer(opts) {
    var c = h('div', 'composer');
    var ta = h('textarea');
    ta.placeholder = 'Write a comment… (Markdown, Ctrl+Enter to send)';
    ta.setAttribute('aria-label', 'Comment');
    ta.dir = 'auto';
    if (opts.value) ta.value = opts.value;
    c.appendChild(ta);
    if (opts.hint) c.appendChild(h('div', 'hint', opts.hint));
    var row = h('div', 'row');
    var err = h('span', 'err');
    var cancel = h('button', 'hbtn', 'Cancel');
    var send = h('button', 'hbtn primary', opts.label || 'Comment');
    cancel.type = send.type = 'button';
    row.appendChild(err); row.appendChild(cancel); row.appendChild(send);
    c.appendChild(row);
    function go() {
      var body = ta.value.trim();
      if (!body) { ta.focus(); return; }
      send.disabled = cancel.disabled = true;
      err.textContent = '';
      opts.submit(body).then(opts.done, function (e) {
        err.textContent = e.message;
        send.disabled = cancel.disabled = false;
      });
    }
    send.addEventListener('click', go);
    cancel.addEventListener('click', opts.cancel);
    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) go();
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
  var onLines = h('div');
  pane.appendChild(onLines);
  /** One line per thread that sits on a file or on a code line, in file order. */
  function indexThreads() {
    onLines.textContent = '';
    var n = 0;
    function entry(t, where, target) {
      var first = t.querySelector('.note');
      if (!first) return;
      if (!n++) onLines.appendChild(h('h3', '', 'On files and lines'));
      var b = h('button', 'ref' + (t.classList.contains('resolved') ? ' resolved' : ''));
      b.type = 'button';
      b.appendChild(h('span', 'rn', where));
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
      cancel: function () { c.replaceWith(newGen); }
    });
    newGen.replaceWith(c);
    c.querySelector('textarea').focus();
  });
  if (!M.readOnly) gen.appendChild(newGen);
  pane.appendChild(gen);

  // ── place existing threads ──
  M.discussions.forEach(function (d) {
    var row = d.position ? rowFor(d.position) : null;
    var card = d.position && onFile(d.position) ? cardByPath[d.position.path] : null;
    if (row) { insertAfterRow(row, threadEl(d)); row.classList.add('has-c'); }
    else if (card) fileBox(card).appendChild(threadEl(d));
    else genList.appendChild(threadEl(d));
  });
  indexThreads();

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
    e.stopPropagation();
    qa('.composer.new').forEach(function (c) { c.remove(); });
    var info = lineInfo(row);
    var c = composer({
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
    if (side && !side.hidden) render();
  }
  if (ab) ab.addEventListener('click', function () {
    ab.disabled = true;
    post(M.approvals.userHasApproved ? '/unapprove' : '/approve', {}).then(showApprovals, function (e) {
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

  // Missing: the reviewer clicks the line in the code that uses it.
  var picking = null, pickBar = null;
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
    pickBar.appendChild(h('span', '', 'Click the line that uses ' + D.syms[k].name + ' but is not listed.'));
    var x = h('button', 'link', 'Cancel'); x.type = 'button'; x.addEventListener('click', stopPick);
    pickBar.appendChild(x);
    var main = document.querySelector('.main');
    (main || document.body).insertBefore(pickBar, byId('ed'));
  }
  document.addEventListener('click', function (e) {
    if (picking === null) return;
    var row = e.target.closest && e.target.closest('#ed .dl');
    if (!row) return;
    e.preventDefault(); e.stopPropagation();
    var sec = row.closest('.fsec'), file = sec ? sec.getAttribute('data-path') : D.syms[picking].file;
    var k = picking;
    stopPick();
    sendReport(buildReport('missing', k, file, rowText(row), true, null), function () {});
  }, true);
  document.addEventListener('keydown', function (e) { if (picking !== null && e.key === 'Escape') { e.stopPropagation(); stopPick(); } }, true);

  document.addEventListener('diffmap:report', function (e) {
    var d = e.detail;
    if (d.kind === 'missing') { startPick(d.sym); return; }
    var r = D.syms[d.sym].refs[d.ref];
    if (!r) return;
    var tag = r.bad ? 'removed' : r.impl ? 'implements' : r.type ? 'type' : 'call';
    sendReport(buildReport('wrong', d.sym, r.file, r.text, !r.out, tag), function () { G.markReported(d.sym, d.ref); });
  });

  // ── the Overview tab: description, activity, a comment box, the changes in short ──
  var tov = byId('tabov'), tch = byId('tabch');
  /** Show the Overview ("ov") or the code ("ch"). */
  function setTab(which) {
    var ov = which === 'ov';
    document.body.classList.toggle('tab-ov', ov);
    if (tov) tov.setAttribute('aria-selected', String(ov));
    if (tch) tch.setAttribute('aria-selected', String(!ov));
  }
  if (tov && tch) {
    setTab(document.body.classList.contains('tab-ov') ? 'ov' : 'ch');
    tov.addEventListener('click', function () { setTab('ov'); });
    tch.addEventListener('click', function () { setTab('ch'); });
    var go = byId('ovgo');
    if (go) go.addEventListener('click', function () { setTab('ch'); });
  }
  qa('#ov time[datetime]').forEach(function (t) { t.textContent = when(t.getAttribute('datetime')); });
  // The viewed count follows the one in the toolbar of the code.
  var vc = byId('vcount'), vb = byId('vbar'), oc = byId('ovcount'), ob = byId('ovbar');
  function mirror() { if (oc && vc) oc.textContent = vc.textContent; if (ob && vb) ob.style.width = vb.style.width; }
  if (vc && window.MutationObserver) new MutationObserver(mirror).observe(vc, { childList: true, characterData: true, subtree: true });
  mirror();

  var act = byId('ovact');
  /** One comment thread in the activity; one on code says where, and goes there. */
  function ovAdd(d) {
    if (!act) return;
    var empty = act.querySelector('li.nil');
    if (empty) empty.remove();
    var li = h('li'), t = threadEl(d);
    if (d.position) {
      var where = h('span', 'where', 'on ');
      var b = h('button', '', G.lp(d.position.path) + (onFile(d.position) ? '' : ':' + (d.position.newLine !== null ? d.position.newLine : d.position.oldLine)));
      b.type = 'button';
      b.addEventListener('click', function () {
        setTab('ch');
        var target = rowFor(d.position) || cardByPath[d.position.path];
        if (!target) return;
        G.setShut(target.closest('.fsec'), false);
        G.reveal(target);
      });
      where.appendChild(b);
      t.insertBefore(where, t.firstChild);
    }
    li.appendChild(t);
    act.appendChild(li);
  }
  if (act) {
    M.approvals.approvedBy.forEach(function (u) {
      var li = h('li', 'ev'), ok = h('span', 'ok');
      ok.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>';
      li.appendChild(ok);
      var txt = h('span');
      txt.appendChild(h('b', '', u.name));
      txt.appendChild(document.createTextNode(' approved this merge request'));
      li.appendChild(txt);
      act.appendChild(li);
    });
    M.discussions.slice().sort(function (a, b) {
      return String(a.notes[0] && a.notes[0].createdAt).localeCompare(String(b.notes[0] && b.notes[0].createdAt));
    }).forEach(ovAdd);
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
      cancel: function () { c.querySelector('textarea').value = ''; }
    });
    return c;
  }
  if (ovnew && !M.readOnly) ovnew.appendChild(ovBox());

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

  function render() {
    side.innerHTML = '';

    section('Pipeline', null, function (body) {
      if (!M.pipeline) return body.appendChild(none('No pipeline for this commit.'));
      var r = h('div', 'u');
      r.appendChild(B.pipeline(M.pipeline));
      r.appendChild(h('span', 'un', '#' + M.pipeline.id));
      body.appendChild(r);
    });
    section('Approvals', null, function (body) {
      var a = M.approvals;
      body.appendChild(h('div', a.approvedBy.length ? '' : 'nil', approvalsText(a) || 'No approvals yet.'));
      if (a.required && a.left) body.lastChild.textContent += ' · ' + a.left + ' more needed';
      if (a.approvedBy.length) {
        var w = h('div', 'ppl'); w.style.marginTop = '8px';
        a.approvedBy.forEach(function (u) { w.appendChild(person(u)); });
        body.appendChild(w);
      }
    });
    section('Assignees', userPicker('assignees', 'assigneeIds'), users(function () { return M.assignees; }, 'None'));
    section('Reviewers', userPicker('reviewers', 'reviewerIds'), users(function () { return M.reviewers; }, 'None'));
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
    section('Participants · ' + M.participants.length, null, function (body) {
      if (!M.participants.length) return body.appendChild(none('None'));
      var w = h('div', 'avs');
      M.participants.forEach(function (u) { var e = av(u); e.removeAttribute('aria-hidden'); e.setAttribute('role', 'img'); e.setAttribute('aria-label', u.name); w.appendChild(e); });
      body.appendChild(w);
    });
  }

  render();
})();
`;
