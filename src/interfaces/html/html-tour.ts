/**
 * A short tour of the review page, for people who know GitLab: it shows only what
 * diffmap adds (Overview and Changes, the functions under each file, names you can
 * click, the Usages panel, how sure the calls are, viewed files, the keys).
 *
 * It starts by itself the first time someone opens a review in this browser, can be
 * skipped at any step, and comes back with the "?" button in the top bar. Each step
 * points at a part of the page; a step whose part is not on the page is left out.
 */

export const TOUR_BUTTON = `<button class="hbtn tourbtn" id="tourbtn" type="button" title="A short tour of this page" aria-label="Show the tour of this page">?</button>`;

export const TOUR_STYLE = `
  .tourbtn { width:32px; padding:0; font-weight:600; }
  .tour-block { position:fixed; inset:0; z-index:40; background:rgba(0,0,0,.5); }
  .tour-spot { position:fixed; z-index:41; border-radius:6px; pointer-events:none; box-shadow:0 0 0 2px var(--confirm); }
  .tour-spot.none { display:none; }
  .tour { position:fixed; z-index:42; width:360px; max-width:calc(100vw - 24px); box-sizing:border-box; padding:16px 16px 12px;
          border:1px solid var(--line); border-radius:8px; background:var(--panel); color:var(--fg2, var(--fg));
          box-shadow:0 8px 24px rgba(0,0,0,.2); font:14px/20px var(--sans); }
  .tour .tn { font-size:12px; color:var(--muted); margin-bottom:4px; }
  .tour h2 { margin:0 0 6px; font-size:16px; line-height:24px; font-weight:600; color:var(--fg); }
  .tour p { margin:0 0 8px; }
  .tour kbd { margin-right:1px; }
  .tour .tb { display:flex; align-items:center; gap:8px; margin-top:12px; }
  .tour .tb .skip { margin-right:auto; border:0; background:none; padding:0; color:var(--muted); font:13px var(--sans); cursor:pointer; }
  .tour .tb .skip:hover { color:var(--fg); text-decoration:underline; }
  `;

export const TOUR_SCRIPT = `
(function () {
  'use strict';
  var KEY = 'diffmap:tour:v1';
  var btn = document.getElementById('tourbtn');
  var mr = !!document.getElementById('tabov');
  var hasCode = !!document.querySelector('#ed .fsec');

  // Each step: what to point at (nothing: the middle of the page), a title and a few lines.
  var STEPS = [
    { title: 'Welcome to diffmap',
      text: '<p>This page works like a merge request in GitLab: diffs, comments, approvals. On top of that, diffmap shows how the changed code connects.</p><p>Here is what is new, in under a minute.</p>' },
    { at: '.mrtabs', title: 'Overview and Changes',
      text: '<p><b>Overview</b> is the page you know from GitLab: the description, the activity, approvals, assignees, reviewers and labels.</p><p><b>Changes</b> is where you read the code. Let\\'s go there.</p>',
      leave: function () { var t = document.getElementById('tabch'); if (t && document.body.classList.contains('tab-ov')) t.click(); } },
    { at: '.work .side', title: 'Functions, not only files',
      text: '<p>Under each file are the functions, classes and methods this change touches. The number next to one is how many places use it.</p><p>Click one to go straight to it.</p>' },
    { at: '#ed', find: firstName, title: 'Click a name to follow it',
      text: '<p>In the code, the underlined names are functions this change touches. Click one: the code goes to where it is defined, and the panel below lists every place that calls it.</p>' },
    { at: '#dock', title: 'Usages, Comments and Search',
      text: '<p><b>Usages</b> lists the callers, with the code around each one. <kbd>↑</kbd> <kbd>↓</kbd> step through them; <kbd>←</kbd> <kbd>→</kbd> go back and forward, like in a browser.</p><p><b>Comments</b> lists every comment of the merge request. <b>Search</b> <kbd>/</kbd> finds text in the changed files.</p>' },
    { at: '.dbar .calls', title: 'How sure the links are',
      text: '<p><b>Exact</b>: the TypeScript compiler (or an index made in CI) found each call, so the usages are complete and right.</p><p><b>By name</b>: calls are matched by the function\\'s name, so a function with the same name elsewhere can show up too.</p>' },
    { at: '#brokenpill', title: 'Calls to removed code',
      text: '<p>Some code still calls a function this change removed or renamed. Click here to list those calls.</p>' },
    { at: '.dbar .vprog', title: 'Viewed files',
      text: '<p>As in GitLab, tick <b>Viewed</b> on a file when you are done with it (or press <kbd>V</kbd>). The bar counts how far you are; diffmap remembers it for you.</p>' },
    { at: 'footer.status .keys', title: 'Keys',
      text: '<p><kbd>N</kbd> <kbd>P</kbd> next and previous file, <kbd>C</kbd> collapse a file, <kbd>/</kbd> search, <kbd>Esc</kbd> closes the panel.</p>' },
    { at: '#tourbtn', title: 'That\\'s it',
      text: '<p>You can see this tour again any time with <b>?</b> up here.</p>' }
  ];

  /** The first underlined name the reader can see in the code; else the code as a whole. */
  function firstName() {
    var all = document.querySelectorAll('#ed .dl.def .sym, #ed .dl .sym');
    for (var k = 0; k < all.length; k++) if (all[k].offsetParent !== null) return all[k];
    return document.getElementById('ed');
  }

  function done() { try { localStorage.setItem(KEY, '1'); } catch (e) { /* private mode: it shows again next time */ } }
  function seen() { try { return localStorage.getItem(KEY) === '1'; } catch (e) { return true; } }

  var steps = [], i = 0, block = null, spot = null, box = null, before = null;

  /** The steps whose part is on this page (the Overview step only on a merge request). */
  function pick() {
    return STEPS.filter(function (s) {
      if (!s.at) return true;
      if (s.at === '.mrtabs') return mr;
      var el = document.querySelector(s.at);
      return !!el && !el.closest('[hidden]');
    });
  }

  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; return e; }

  function start() {
    if (box) return;
    steps = pick(); i = 0;
    before = document.activeElement;
    block = el('div', 'tour-block'); spot = el('div', 'tour-spot');
    box = el('div', 'tour');
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', 'tourh');
    document.body.appendChild(block); document.body.appendChild(spot); document.body.appendChild(box);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    show();
  }

  function stop() {
    done();
    if (!box) return;
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', place);
    block.remove(); spot.remove(); box.remove();
    block = spot = box = null;
    if (before && before.focus) before.focus();
  }

  function go(d) {
    var s = steps[i];
    if (d > 0 && s.leave) s.leave();
    i += d;
    if (i >= steps.length) { stop(); return; }
    if (i < 0) i = 0;
    show();
  }

  function show() {
    var s = steps[i], last = i === steps.length - 1;
    box.innerHTML = '';
    box.appendChild(el('div', 'tn', (i + 1) + ' of ' + steps.length));
    var h = el('h2', '', ''); h.id = 'tourh'; h.textContent = s.title; box.appendChild(h);
    box.appendChild(el('div', '', s.text));
    var bar = el('div', 'tb');
    var skip = el('button', 'skip'); skip.type = 'button'; skip.textContent = last ? 'Close' : 'Skip tour'; skip.onclick = stop;
    bar.appendChild(skip);
    if (i > 0) { var b = el('button', 'hbtn'); b.type = 'button'; b.textContent = 'Back'; b.onclick = function () { go(-1); }; bar.appendChild(b); }
    var n = el('button', 'hbtn primary'); n.type = 'button'; n.textContent = i === 0 ? 'Show me' : last ? 'Done' : 'Next'; n.onclick = function () { go(1); };
    bar.appendChild(n);
    box.appendChild(bar);
    var t = target();
    if (t && t.scrollIntoView && t.id !== 'ed') t.scrollIntoView({ block: s.find ? 'center' : 'nearest' });
    place();
    n.focus();
  }

  function target() { var s = steps[i]; return !s || !s.at ? null : s.find ? s.find() : document.querySelector(s.at); }

  /** Ring the part this step is about, and put the box next to it, inside the window. */
  function place() {
    if (!box) return;
    var t = target(), vw = window.innerWidth, vh = window.innerHeight, bw = box.offsetWidth, bh = box.offsetHeight, m = 12;
    var r = t ? t.getBoundingClientRect() : null;
    if (!r || (!r.width && !r.height)) {
      spot.className = 'tour-spot none';
      block.style.clipPath = '';
      box.style.left = Math.max(m, (vw - bw) / 2) + 'px'; box.style.top = Math.max(m, (vh - bh) / 2) + 'px';
      return;
    }
    var pad = 4, x = Math.max(r.left - pad, 2), y = Math.max(r.top - pad, 2);
    var w = Math.min(r.right + pad, vw - 2) - x, hh = Math.min(r.bottom + pad, vh - 2) - y;
    spot.className = 'tour-spot';
    spot.style.left = x + 'px'; spot.style.top = y + 'px'; spot.style.width = w + 'px'; spot.style.height = hh + 'px';
    // The dimmed backdrop, with a hole where the part is.
    block.style.clipPath = 'polygon(0 0, 0 100%, ' + x + 'px 100%, ' + x + 'px ' + y + 'px, ' + (x + w) + 'px ' + y + 'px, ' +
      (x + w) + 'px ' + (y + hh) + 'px, ' + x + 'px ' + (y + hh) + 'px, ' + x + 'px 100%, 100% 100%, 100% 0)';
    var left, top;
    if (t.id === 'ed') { left = x + 24; top = y + 24; }
    else if (y + hh + m + bh <= vh) { top = y + hh + m; left = x; }          // below
    else if (y - m - bh >= 0) { top = y - m - bh; left = x; }               // above
    else if (x + w + m + bw <= vw) { left = x + w + m; top = y; }           // right
    else if (x - m - bw >= 0) { left = x - m - bw; top = y; }               // left
    else { left = (vw - bw) / 2; top = vh - bh - m; }
    box.style.left = Math.min(Math.max(m, left), vw - bw - m) + 'px';
    box.style.top = Math.min(Math.max(m, top), vh - bh - m) + 'px';
  }

  /** While the tour is open, its keys are its own: Esc closes, Enter and the arrows move. */
  function onKey(e) {
    if (!box) return;
    var k = e.key;
    if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); stop(); }
    else if (k === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); go(1); }
    else if (k === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); if (i > 0) go(-1); }
    else if (k === 'Tab') {
      var f = box.querySelectorAll('button');
      if (!f.length) return;
      var a = f[0], z = f[f.length - 1];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    } else if (!box.contains(e.target)) { e.stopPropagation(); }
  }

  if (btn) btn.addEventListener('click', start);
  // The first review in this browser: show it once the page has settled.
  if (hasCode && !seen()) setTimeout(start, 600);
})();
`;
