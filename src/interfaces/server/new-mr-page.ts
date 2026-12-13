import type {
  BranchComparison,
  Label,
  MergeRequestSummary,
  Milestone,
  Person,
  ProjectSummary,
  UserRef,
} from "../../application/ports/merge-request.port.js";
import type { HostProfile } from "./host-profile.js";
import { LIST_WIDTH, ago, crumbs, esc, letterIcon, projectParents, shell, userMenu } from "./pages.js";

/**
 * GitLab's "New merge request", in two steps like GitLab's: pick the source and the
 * target branch, then see what merging would bring (commits, files) and fill in the
 * title, description, people, labels and options.
 */
export interface NewMergeRequestView {
  user: Person;
  host: HostProfile;
  project: ProjectSummary;
  admin?: boolean;
  source: string;
  target: string;
  /** Why the branches can't be compared (step 1 shown again). */
  error?: string;
  /** Step 2: what merging source into target brings. */
  compare?: BranchComparison;
  /** An open merge request for the same branches already. */
  existing?: MergeRequestSummary;
  choices?: { labels: Label[]; milestones: Milestone[]; members: UserRef[] };
  /** The signed-in user with their id, for "Assign to me". */
  me?: UserRef | null;
}

/** The title GitLab gives a new merge request: one commit's title, else the branch's name, readable. */
export function suggestedTitle(source: string, compare: BranchComparison): string {
  if (compare.commits.length === 1) return compare.commits[0].title;
  const words = source.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The description GitLab gives it: one commit's message after its title. */
export function suggestedDescription(compare: BranchComparison): string {
  if (compare.commits.length !== 1) return "";
  return compare.commits[0].message.split("\n").slice(1).join("\n").trim();
}

const STYLE = `
<style>
  .nmr h1 { margin:0 0 4px; }
  .nmr .lead { margin:0 0 20px; }
  .nmr .brs { display:grid; grid-template-columns:1fr 1fr; gap:16px; margin:0 0 16px; }
  .nmr .br { padding:16px; border:1px solid var(--line); border-radius:4px; background:var(--side); }
  .nmr .br h2 { margin:0 0 4px; font-size:15px; color:var(--fg); }
  .nmr .br p { margin:0 0 10px; font-size:13px; }
  .nmr .field { margin:0 0 20px; }
  .nmr .field > label, .nmr .field > .lbl { display:block; font-weight:600; color:var(--fg); margin:0 0 6px; }
  .nmr .hint { font-size:13px; color:var(--muted); margin:6px 0 0; }
  .nmr textarea { width:100%; min-height:180px; padding:8px 10px; border:1px solid var(--input); border-radius:4px; background:var(--panel);
                  color:var(--fg); font:14px/20px 'Inter', system-ui, sans-serif; resize:vertical; }
  .nmr select { min-height:36px; padding:0 8px; border:1px solid var(--input); border-radius:4px; background:var(--panel); color:var(--fg); font:14px 'Inter', system-ui, sans-serif; }
  .nmr .check, .nmr .field > label.check { display:flex; align-items:center; gap:8px; font-weight:400; color:var(--text); margin:0 0 6px; }
  .nmr .check input { width:auto; min-height:0; margin:0; }
  .nmr .check input:disabled + span { color:var(--muted); }
  .nmr .grid { display:grid; grid-template-columns:1fr 1fr; gap:0 24px; }
  .nmr .refs { display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin:0 0 20px; color:var(--muted); }
  .nmr .refs code { padding:1px 6px; border-radius:4px; background:var(--accent-bg); color:var(--accent); }
  .nmr .actions { display:flex; gap:8px; align-items:center; padding:16px 0; border-top:1px solid var(--line); }
  .nmr .actions .btn { margin-top:0; }
  .nmr .btn2 { display:inline-flex; align-items:center; min-height:36px; padding:0 16px; border:1px solid var(--line-strong); border-radius:4px;
               color:var(--text); background:var(--panel); font-weight:500; }
  .nmr .btn2:hover { background:var(--hover); text-decoration:none; }
  .nmr .btn:disabled { opacity:.6; cursor:default; }
  .nmr .form-err { margin:0 0 16px; }
  .nmr h3 { margin:28px 0 8px; font-size:16px; color:var(--fg); }
  .nmr .commits .sha { flex:none; font-family:'JetBrains Mono', ui-monospace, monospace; font-size:12.5px; color:var(--accent); }
  .nmr .files .row, .nmr .commits .row { min-height:0; padding:8px 16px; }
  .nmr .files .st { flex:none; width:72px; font-size:12px; color:var(--muted); }
  .nmr .files .num { flex:none; font-family:'JetBrains Mono', ui-monospace, monospace; font-size:12.5px; }
  .nmr .files .add { color:var(--ok); } .nmr .files .del { color:var(--err); }
  /* People and label pickers: what is picked as chips, then a box to search with a list under it. */
  .pick { position:relative; display:flex; flex-wrap:wrap; align-items:center; gap:6px; min-height:36px; padding:3px 6px;
          border:1px solid var(--input); border-radius:4px; background:var(--panel); }
  .pick:focus-within { outline:2px solid var(--accent); outline-offset:1px; }
  .pick .chips { display:contents; }
  .pick .chip { display:inline-flex; align-items:center; gap:4px; padding:1px 4px 1px 2px; border-radius:999px; background:var(--hover); font-size:13px; color:var(--fg); }
  .pick .chip.lbl { padding:0; background:none; }
  .pick .chip button { border:0; background:none; padding:0 2px; color:var(--muted); font:inherit; cursor:pointer; line-height:1; }
  .pick .chip button:hover { color:var(--fg); }
  .pick input { flex:1 1 120px; width:auto; min-height:28px; border:0; padding:0 4px; outline:none; background:transparent; }
  .pick input:focus-visible { outline:none; }
  .pick .dd { position:absolute; z-index:5; left:-1px; right:-1px; top:calc(100% + 4px); max-height:260px; overflow:auto; padding:4px 0;
              background:var(--panel); border:1px solid var(--line-strong); border-radius:4px; box-shadow:0 4px 12px rgba(0,0,0,.16); }
  .pick .it { display:flex; align-items:center; gap:8px; width:100%; padding:6px 12px; border:0; background:none; color:var(--text);
              font:14px 'Inter', system-ui, sans-serif; text-align:left; cursor:pointer; }
  .pick .it.on, .pick .it:hover { background:var(--hover); }
  .pick .it .un { color:var(--muted); font-size:13px; }
  .pick .none { padding:6px 12px; color:var(--muted); font-size:13px; }
  .self { border:0; background:none; padding:0; color:var(--accent); font:13px 'Inter', system-ui, sans-serif; cursor:pointer; }
  .self:hover { text-decoration:underline; }
  @media (max-width:760px) { .nmr .brs, .nmr .grid { grid-template-columns:1fr; } }
</style>`;

/** A box to type a branch in, offering the project's branches as you type. */
function branchInput(id: string, name: string, value: string, placeholder: string): string {
  return `<input id="${id}" name="${esc(name)}" value="${esc(value)}" list="${id}-list" placeholder="${esc(placeholder)}" required autocomplete="off" spellcheck="false" data-branches>
<datalist id="${id}-list"></datalist>`;
}

/** The project's "New merge request" page: step 1 (branches) or step 2 (the form). */
export function newMergeRequestPage(v: NewMergeRequestView): string {
  const { host, project } = v;
  const name = project.name.split(" / ").pop()!;
  const listPath = host.projectPathFor(project.path);
  const apiBase = `/api/${project.path.split("/").map(encodeURIComponent).join("/")}/-/merge_requests`;
  const top = crumbs(host, projectParents(project), `New ${host.reviewName}`, [{ href: listPath, name }]);
  const head = `<div class="head"><div class="proj">${letterIcon(name, project.path)}<div><h1>New ${host.reviewName}</h1><p class="lead"><bdi>${esc(project.name)}</bdi></p></div></div></div>`;

  let body: string;
  if (!v.compare) {
    // Step 1: which branch, into which.
    body = `<form method="get" action="${esc(host.newPathFor(project.path))}">
${v.error ? `<p class="notice form-err" role="alert">${esc(v.error)}</p>` : ""}
<div class="brs">
  <div class="br"><h2>Source branch</h2><p>The branch with your changes, in <code>${esc(project.path)}</code>.</p>
    <label for="src" class="sr">Source branch</label>${branchInput("src", "merge_request[source_branch]", v.source, "Select source branch")}</div>
  <div class="br"><h2>Target branch</h2><p>The branch it will be merged into, in <code>${esc(project.path)}</code>.</p>
    <label for="tgt" class="sr">Target branch</label>${branchInput("tgt", "merge_request[target_branch]", v.target, "Select target branch")}</div>
</div>
<button class="btn" type="submit">Compare branches and continue</button>
</form>`;
  } else {
    const c = v.compare;
    const change = `<a href="${esc(host.newPathFor(project.path, v.source, v.target))}&amp;change=1">Change branches</a>`;
    const refs = `<p class="refs">From <code>${esc(v.source)}</code> into <code>${esc(v.target)}</code> · ${change}</p>`;
    if (v.existing) {
      const e = v.existing;
      body = `${refs}<p class="notice">There is already an open ${host.reviewName} for these branches: <a href="${esc(host.pathFor(project.path, e.iid))}">${esc(host.refPrefix)}${e.iid} <bdi>${esc(e.title)}</bdi></a>. Push to <code>${esc(v.source)}</code> to add to it, or pick other branches.</p>`;
    } else if (!c.commits.length) {
      body = `${refs}<p class="notice">There isn't anything to merge: <code>${esc(v.source)}</code> has no commits that <code>${esc(v.target)}</code> doesn't. Pick other branches, or push your changes first.</p>`;
    } else {
      const squash = project.squashOption ?? "default_off";
      const removeSource = project.removeSourceBranchAfterMerge ?? true;
      const milestones = v.choices?.milestones ?? [];
      body = `${refs}<form id="nmr" novalidate>
<p class="notice form-err" role="alert" id="nmr-err" hidden></p>
<div class="field"><label for="title">Title</label><input id="title" name="title" value="${esc(suggestedTitle(v.source, c))}" required maxlength="255" autocomplete="off">
  <label class="check" style="margin-top:8px"><input type="checkbox" id="draft"><span>Mark as draft: it can't be merged until it is marked ready</span></label></div>
<div class="field"><label for="desc">Description</label><textarea id="desc" name="description" placeholder="Describe the goal of the changes and what reviewers should be aware of.">${esc(suggestedDescription(c))}</textarea>
  <p class="hint">Markdown, as in ${host.name}.</p></div>
<div class="grid">
  <div class="field"><span class="lbl" id="as-l">Assignees</span><div class="pick" data-kind="people" data-name="assignees" aria-labelledby="as-l"><span class="chips"></span><input placeholder="Search people…" aria-labelledby="as-l" autocomplete="off"><div class="dd" hidden role="listbox"></div></div>
    ${v.me ? `<p class="hint"><button type="button" class="self" data-self="assignees">Assign to me</button></p>` : ""}</div>
  <div class="field"><span class="lbl" id="rv-l">Reviewers</span><div class="pick" data-kind="people" data-name="reviewers" aria-labelledby="rv-l"><span class="chips"></span><input placeholder="Search people…" aria-labelledby="rv-l" autocomplete="off"><div class="dd" hidden role="listbox"></div></div></div>
  <div class="field"><span class="lbl" id="lb-l">Labels</span><div class="pick" data-kind="labels" data-name="labels" aria-labelledby="lb-l"><span class="chips"></span><input placeholder="Search labels…" aria-labelledby="lb-l" autocomplete="off"><div class="dd" hidden role="listbox"></div></div></div>
  <div class="field"><label for="ms">Milestone</label><select id="ms"><option value="">No milestone</option>${milestones
        .map((m) => `<option value="${m.id}">${esc(m.title)}</option>`)
        .join("")}</select></div>
</div>
<div class="field"><span class="lbl">Merge options</span>
  <label class="check"><input type="checkbox" id="rmsrc"${removeSource ? " checked" : ""}><span>Delete source branch when ${host.reviewName} is accepted.</span></label>
  <label class="check"><input type="checkbox" id="squash"${squash === "always" || squash === "default_on" ? " checked" : ""}${squash === "always" || squash === "never" ? " disabled" : ""}><span>Squash commits when ${host.reviewName} is accepted.${
        squash === "always" ? " (Required by the project.)" : squash === "never" ? " (Not allowed in this project.)" : ""
      }</span></label></div>
<div class="actions"><button class="btn" type="submit" id="create">Create ${host.reviewName}</button><a class="btn2" href="${esc(listPath)}">Cancel</a></div>
<noscript><p class="notice">Creating needs JavaScript.</p></noscript>
</form>
<script type="application/json" id="nmr-data">${JSON.stringify({
        api: apiBase,
        source: v.source,
        target: v.target,
        me: v.me ?? null,
        members: v.choices?.members ?? [],
        labels: v.choices?.labels ?? [],
        squashFixed: squash === "always" || squash === "never",
      }).replace(/</g, "\\u003c")}</script>
<script>${FORM_SCRIPT}</script>`;
    }
    // What merging brings, under the form: GitLab's Commits and Changes tabs, one after the other.
    const commits = c.commits.length
      ? `<h3>Commits · ${c.commits.length}</h3><ul class="list commits">${c.commits
          .map(
            (x) => `<li><div class="row"><span class="main"><span class="name"><bdi>${esc(x.title)}</bdi></span><span class="sub">${esc(x.authorName)} · ${esc(ago(x.createdAt))}</span></span><span class="sha">${esc(x.shortId)}</span></div></li>`,
          )
          .join("")}</ul>`
      : "";
    const files = c.files.length
      ? `<h3>Changes · ${c.files.length} file${c.files.length === 1 ? "" : "s"}</h3>${c.timedOut ? `<p class="hint">${host.name} stopped comparing: the change is too big to list in full.</p>` : ""}<ul class="list files">${c.files
          .map(
            (f) => `<li><div class="row"><span class="st">${f.status}</span><span class="main"><span class="name mono"><bdi>${esc(f.status === "renamed" ? `${f.oldPath} → ${f.path}` : f.path)}</bdi></span></span><span class="num"><span class="add">+${f.added}</span> <span class="del">−${f.removed}</span></span></div></li>`,
          )
          .join("")}</ul>`
      : "";
    body += commits + files;
  }
  return shell(
    `New ${host.reviewName} · ${project.name} · diffmap`,
    `${STYLE}${top}<div class="nmr">${head}${body}</div>${v.compare ? "" : branchScript(apiBase)}`,
    LIST_WIDTH,
    "top",
    userMenu(v.user, v.admin ?? false),
  );
}

/** Offer the project's branches in the step 1 boxes, as you type. */
function branchScript(apiBase: string): string {
  return `<script>
(function () {
  var api = ${JSON.stringify(apiBase).replace(/</g, "\\u003c")};
  [].forEach.call(document.querySelectorAll('input[data-branches]'), function (input) {
    var list = document.getElementById(input.getAttribute('list')), timer = null, last = null;
    function ask() {
      var q = input.value.trim();
      if (q === last) return;
      last = q;
      fetch(api + '/branches?q=' + encodeURIComponent(q), { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          if (!j || q !== last) return;
          list.textContent = '';
          (j.branches || []).forEach(function (b) { var o = document.createElement('option'); o.value = b; list.appendChild(o); });
        }).catch(function () {});
    }
    input.addEventListener('focus', ask);
    input.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(ask, 150); });
  });
})();
</script>`;
}

/** The pickers and the button of step 2. */
const FORM_SCRIPT = `
(function () {
  var D = JSON.parse(document.getElementById('nmr-data').textContent);
  var form = document.getElementById('nmr'), err = document.getElementById('nmr-err');
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function avatar(u) {
    var a = el('span', 'av sm', (u.name || u.username || '?').split(/\\s+/).map(function (w) { return w[0]; }).join('').slice(0, 2).toUpperCase());
    a.setAttribute('aria-hidden', 'true');
    if (u.avatarUrl) { var i = document.createElement('img'); i.src = '/avatar?src=' + encodeURIComponent(u.avatarUrl); i.alt = ''; i.onerror = function () { i.remove(); }; a.appendChild(i); }
    return a;
  }
  function labelEl(l) {
    var cut = l.name.lastIndexOf('::'), s;
    var ok = function (c, f) { return /^#[0-9a-f]{3,8}$/i.test(c) ? c : f; };
    if (cut > 0) {
      s = el('span', 'gl-label scoped'); s.style.setProperty('--lb', ok(l.color, '#6699cc'));
      var k = el('span', 'k', l.name.slice(0, cut)); k.style.background = ok(l.color, '#6699cc'); k.style.color = ok(l.textColor, '#FFFFFF');
      s.appendChild(k); s.appendChild(el('span', 'v', l.name.slice(cut + 2)));
    } else {
      s = el('span', 'gl-label', l.name); s.style.background = ok(l.color, '#6699cc'); s.style.color = ok(l.textColor, '#FFFFFF');
    }
    return s;
  }
  var pickers = {};
  [].forEach.call(document.querySelectorAll('.pick'), function (box) {
    var kind = box.getAttribute('data-kind'), name = box.getAttribute('data-name');
    var input = box.querySelector('input'), dd = box.querySelector('.dd'), chips = box.querySelector('.chips');
    var picked = [], items = [], at = -1, timer = null;
    var keyOf = function (x) { return kind === 'people' ? x.id : x.name; };
    function draw() {
      chips.textContent = '';
      picked.forEach(function (x) {
        var c = el('span', 'chip' + (kind === 'labels' ? ' lbl' : ''));
        if (kind === 'people') { c.appendChild(avatar(x)); c.appendChild(el('span', '', x.name)); } else c.appendChild(labelEl(x));
        var b = el('button', '', '×'); b.type = 'button'; b.setAttribute('aria-label', 'Remove ' + (x.name || ''));
        b.addEventListener('click', function () { picked = picked.filter(function (p) { return keyOf(p) !== keyOf(x); }); draw(); input.focus(); });
        c.appendChild(b); chips.appendChild(c);
      });
    }
    function add(x) { if (!picked.some(function (p) { return keyOf(p) === keyOf(x); })) picked.push(x); draw(); }
    function close() { dd.hidden = true; dd.textContent = ''; items = []; at = -1; }
    function hl(i) { if (items[at]) items[at].classList.remove('on'); at = i; if (items[at]) { items[at].classList.add('on'); items[at].scrollIntoView({ block: 'nearest' }); } }
    function show(list) {
      dd.textContent = ''; items = []; at = -1;
      list = list.filter(function (x) { return !picked.some(function (p) { return keyOf(p) === keyOf(x); }); }).slice(0, 30);
      if (!list.length) dd.appendChild(el('div', 'none', kind === 'people' ? 'No matching people' : 'No matching labels'));
      list.forEach(function (x) {
        var b = el('button', 'it'); b.type = 'button'; b.setAttribute('role', 'option'); b.tabIndex = -1;
        if (kind === 'people') { b.appendChild(avatar(x)); b.appendChild(el('span', '', x.name)); b.appendChild(el('span', 'un', '@' + x.username)); } else b.appendChild(labelEl(x));
        b.addEventListener('mousedown', function (e) { e.preventDefault(); });
        b.addEventListener('click', function () { add(x); input.value = ''; close(); input.focus(); });
        b._x = x; dd.appendChild(b); items.push(b);
      });
      dd.hidden = false;
      if (items.length) hl(0);
    }
    function search() {
      var q = input.value.trim().toLowerCase();
      if (kind === 'labels') return show(D.labels.filter(function (l) { return !q || l.name.toLowerCase().indexOf(q) >= 0; }));
      var local = D.members.filter(function (u) { return !q || (u.name + ' ' + u.username).toLowerCase().indexOf(q) >= 0; });
      show(local);
      if (!q) return;
      clearTimeout(timer);
      timer = setTimeout(function () {
        fetch(D.api + '/users?q=' + encodeURIComponent(q), { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
          if (!j || input.value.trim().toLowerCase() !== q || document.activeElement !== input) return;
          var seen = {}, all = [];
          local.concat(j.users || []).forEach(function (u) { if (!seen[u.id]) { seen[u.id] = 1; all.push(u); } });
          show(all);
        }).catch(function () {});
      }, 200);
    }
    input.addEventListener('focus', search);
    input.addEventListener('input', search);
    input.addEventListener('blur', function () { setTimeout(close, 100); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (dd.hidden) search(); else hl(Math.min(items.length - 1, at + 1)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); hl(Math.max(0, at - 1)); }
      else if (e.key === 'Enter') { e.preventDefault(); if (!dd.hidden && items[at]) items[at].click(); }
      else if (e.key === 'Escape') close();
      else if (e.key === 'Backspace' && !input.value && picked.length) { picked.pop(); draw(); }
    });
    pickers[name] = { add: add, get: function () { return picked; } };
  });
  [].forEach.call(document.querySelectorAll('[data-self]'), function (b) {
    b.addEventListener('click', function () { if (D.me) pickers[b.getAttribute('data-self')].add(D.me); });
  });
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var title = document.getElementById('title').value.trim();
    err.hidden = true;
    if (!title) { err.textContent = 'Give it a title.'; err.hidden = false; document.getElementById('title').focus(); return; }
    var btn = document.getElementById('create');
    btn.disabled = true;
    var ms = document.getElementById('ms').value;
    var body = {
      sourceBranch: D.source, targetBranch: D.target, title: title,
      description: document.getElementById('desc').value,
      draft: document.getElementById('draft').checked,
      assigneeIds: pickers.assignees.get().map(function (u) { return u.id; }),
      reviewerIds: pickers.reviewers.get().map(function (u) { return u.id; }),
      labels: pickers.labels.get().map(function (l) { return l.name; }),
      milestoneId: ms ? Number(ms) : null,
      removeSourceBranch: document.getElementById('rmsrc').checked
    };
    if (!D.squashFixed) body.squash = document.getElementById('squash').checked;
    fetch(D.api, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (x.ok && x.j.path) { location.href = x.j.path; return; }
        err.textContent = (x.j && x.j.error) || 'The merge request could not be created.';
        if (x.j && x.j.existing) { var a = el('a', '', ' Open it'); a.href = x.j.existing; err.appendChild(a); }
        err.hidden = false; btn.disabled = false; err.scrollIntoView({ block: 'center' });
      })
      .catch(function () { err.textContent = 'Could not reach diffmap. Try again.'; err.hidden = false; btn.disabled = false; });
  });
})();
`;

/** A group's "New merge request": pick the project first, as GitLab asks. */
export function pickProjectPage(v: { user: Person; host: HostProfile; group: { path: string; name: string; fullName: string }; projects: ProjectSummary[]; admin?: boolean }): string {
  const { host, group } = v;
  const parents = [...projectParents({ path: group.path, name: group.fullName }), { path: group.path, name: group.name }];
  const rows = v.projects
    .map((p) => {
      const rel = p.path.slice(group.path.length + 1);
      return `<li><a class="row" href="${esc(host.newPathFor(p.path))}">${letterIcon(p.name.split(" / ").pop()!, p.path)}<span class="main"><span class="name"><bdi>${esc(p.name.split(" / ").pop()!)}</bdi></span><span class="sub">${esc(rel)}</span></span><span class="chev" aria-hidden="true">›</span></a></li>`;
    })
    .join("");
  return shell(
    `New ${host.reviewName} · ${group.fullName} · diffmap`,
    `${crumbs(host, parents, `New ${host.reviewName}`)}
<h1>New ${host.reviewName}</h1>
<p>Pick the project to open it in, in <bdi>${esc(group.fullName)}</bdi> and its subgroups.</p>
${rows ? `<ul class="list">${rows}</ul>` : `<p class="empty">You are not a member of any project in this group.</p>`}`,
    LIST_WIDTH,
    "top",
    userMenu(v.user, v.admin ?? false),
  );
}
