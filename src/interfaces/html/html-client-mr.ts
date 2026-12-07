/**
 * Browser script added only when the page shows a merge/pull request from the service:
 * shows existing comment threads on their lines and files, lets the reviewer comment on
 * any line (click its line number) or on a file as a whole (Comment, by its name),
 * reply, and approve; the Details panel shows the pipeline, approvals, assignees,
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

  function post(path, body) {
    return fetch(M.apiBase + path, {
      method: 'POST',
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
  function noteEl(n) {
    var d = h('div', 'note');
    var hd = h('div', 'nh');
    if (window.diffmapBadges) hd.appendChild(window.diffmapBadges.avatar(n.author, 'sm'));
    hd.appendChild(h('b', '', n.author.name));
    hd.appendChild(document.createTextNode(' @' + n.author.username + ' · ' + when(n.createdAt)));
    d.appendChild(hd);
    var body = h('div', 'nb', n.body);
    body.dir = 'auto'; // Arabic and Hebrew comments read right to left
    d.appendChild(body);
    return d;
  }
  function threadEl(d) {
    var t = h('div', 'thread' + (d.resolved ? ' resolved' : ''));
    t.dataset.id = d.id;
    if (d.resolved) t.title = 'Resolved';
    d.notes.forEach(function (n) { t.appendChild(noteEl(n)); });
    if (M.readOnly) return t; // view mode: read the thread, answer on the host
    var rb = h('button', 'link', 'Reply');
    rb.type = 'button';
    rb.addEventListener('click', function () {
      var c = composer({
        label: 'Reply',
        submit: function (body) { return post('/discussions/' + encodeURIComponent(d.id) + '/notes', { body: body }); },
        done: function (note) { t.insertBefore(noteEl(note), c); c.replaceWith(rb); },
        cancel: function () { c.replaceWith(rb); }
      });
      rb.replaceWith(c);
      c.querySelector('textarea').focus();
    });
    t.appendChild(rb);
    return t;
  }

  /** A comment box. opts: label, hint, submit(body) -> Promise, done(result), cancel(). */
  function composer(opts) {
    var c = h('div', 'composer');
    var ta = h('textarea');
    ta.placeholder = 'Write a comment… (Markdown, Ctrl+Enter to send)';
    ta.setAttribute('aria-label', 'Comment');
    ta.dir = 'auto';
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
  function bump() {
    count++;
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
    how.appendChild(document.createTextNode('To comment on a line, point at it in the code and click the blue + or its line number. To comment on a whole file, click Comment next to its name. Click Reply under a thread to answer it.'));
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
    var li = h('li'), t = h('div', 'thread' + (d.resolved ? ' resolved' : ''));
    if (d.position) {
      var row = rowFor(d.position), card = cardByPath[d.position.path];
      var where = h('span', 'where', 'on ');
      var b = h('button', '', G.lp(d.position.path) + (onFile(d.position) ? '' : ':' + (d.position.newLine !== null ? d.position.newLine : d.position.oldLine)));
      b.type = 'button';
      b.addEventListener('click', function () {
        setTab('ch');
        var target = row || card;
        if (!target) return;
        G.setShut(target.closest('.fsec'), false);
        G.reveal(target);
      });
      where.appendChild(b);
      t.appendChild(where);
    }
    d.notes.forEach(function (n) { t.appendChild(noteEl(n)); });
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
        var empty = act && act.querySelector('li.nil');
        if (empty) empty.remove();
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
