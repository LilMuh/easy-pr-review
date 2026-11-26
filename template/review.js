const KEY = `epr:${D.pr.owner}/${D.pr.repo}#${D.pr.number}`;
const SERVE = Boolean(D.mode && D.mode.serve);
const STATUS = Boolean(D.mode && D.mode.status);
// serve 每次启动生成的 token。本地服务只接受带这个 token 的请求。
const API_HEADERS = { 'Content-Type': 'application/json', 'X-EPR-Token': (D.mode && D.mode.token) || '' };

// 审查进度按 PR 保存，按指纹判断是否还有效。done 记下勾「已看」时的指纹，seen 记下看过的步骤的指纹。
function load() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}
const saved = load();
const S = {
  done: saved.done || {}, open: saved.open || {}, pos: saved.pos || {}, seen: saved.seen || {},
  comments: SERVE ? {} : (saved.comments || {}),
  draft: null, statusSent: false, focus: null,
};
const FP = { ...D.itemFps };
D.flows.forEach((f) => { FP[f.id] = f.fp; });
const isDone = (id) => Boolean(FP[id]) && S.done[id] === FP[id];

// 上次保存时每条流程有哪些步骤。指纹不在其中的步骤，是作者推了新 commit 后代码变了的步骤。
const CHANGED = new Set();
for (const f of D.flows) {
  const known = saved.known && saved.known[f.id];
  if (known) f.steps.forEach((s) => { if (!known.includes(s.fp)) CHANGED.add(s.fp); });
}

function save() {
  const known = Object.fromEntries(D.flows.map((f) => [f.id, f.steps.map((s) => s.fp)]));
  const data = { done: S.done, open: S.open, pos: S.pos, seen: S.seen, known };
  if (!SERVE) data.comments = S.comments;
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {}
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const KW = new Set('public private protected static final return if else elif for while new try catch except finally throw throws raise void boolean int long class def import from as with in not and or is None True False null true false switch case default break continue async await const let var function yield lambda pass'.split(' '));
function highlight(line) {
  const t = line.trim();
  if (/^(\/\/|#|\/\*|\*)/.test(t)) return `<span class="tx-c">${esc(line)}</span>`;
  let out = '', last = 0, m;
  const re = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|((?:\/\/|#).*$)|(@[A-Za-z_]+)|(\b[A-Za-z_]+\b)/g;
  while ((m = re.exec(line))) {
    out += esc(line.slice(last, m.index));
    if (m[1]) out += `<span class="tx-s">${esc(m[1])}</span>`;
    else if (m[2]) out += `<span class="tx-c">${esc(m[2])}</span>`;
    else if (m[3]) out += `<span class="tx-a">${esc(m[3])}</span>`;
    else out += KW.has(m[4]) ? `<span class="tx-k">${m[4]}</span>` : m[4];
    last = re.lastIndex;
  }
  return out + esc(line.slice(last)) || ' ';
}

// ---------- 条目 ----------
const ITEMS = [];
D.flows.forEach((f) => ITEMS.push({ id: f.id, kind: 'flow', title: f.title, flow: f }));
if (D.hunks.some((f) => f.hunks.length)) ITEMS.push({ id: '_diff', kind: 'diff', title: T.diffTitle });
if (D.skim && D.skim.length) ITEMS.push({ id: '_skim', kind: 'skim', title: T.skim });
if (D.tests.length || D.auto.length || D.removed.length) ITEMS.push({ id: '_checks', kind: 'checks', title: T.checks });
if (D.uncovered.length) ITEMS.push({ id: '_uncovered', kind: 'uncovered', title: T.uncoveredTitle });

// 评论的 key：新文件一侧是 "文件:行号"，旧文件一侧是 "文件:L旧行号"
function parseKey(key) {
  const i = key.lastIndexOf(':');
  const tail = key.slice(i + 1);
  return { file: key.slice(0, i), side: tail[0] === 'L' ? 'LEFT' : 'RIGHT', line: Number(tail.replace('L', '')) };
}

// 删除的行按它后面那一行归组。返回旧行号所在的组，也就是它在新文件中的位置。
function removedAt(file, old) {
  for (const [at, group] of Object.entries((D.files[file] && D.files[file].removed) || {})) {
    if (group[old] !== undefined) return { at: Number(at), text: group[old] };
  }
  return null;
}

function keyText(key) {
  const { file, side, line } = parseKey(key);
  const row = D.files[file] && D.files[file].lines[line];
  if (side === 'RIGHT' && row) return row[1];
  const removed = side === 'LEFT' && removedAt(file, line);
  if (removed) return removed.text;
  // 这一行不在任何一步的代码窗口中，到改动对照中找
  for (const h of (D.hunks.find((x) => x.path === file) || { hunks: [] }).hunks) {
    const r = h.rows.find((x) => (side === 'LEFT' ? x[1] : x[2]) === line);
    if (r) return r[3];
  }
  return '';
}

function commentCount(flow) {
  let n = 0;
  for (const [key, list] of Object.entries(S.comments)) {
    const { file, side, line } = parseKey(key);
    const no = side === 'RIGHT' ? line : (removedAt(file, line) || { at: NaN }).at;
    if (flow.steps.some((s) => s.file === file && no >= s.start - 8 && no <= s.end + 8)) n += list.length;
  }
  return n;
}

// ---------- 调试器 ----------
function lineHtml(cls, key, label, no, title, gm, text) {
  const add = key ? `<button type="button" data-act="add" data-key="${esc(key)}" aria-label="${esc(T.addAt(label))}">+</button>` : '';
  // 换行时保留缩进：去掉行首空白，用 padding 缩进同样的宽度
  const lead = text.match(/^[ \t]*/)[0];
  const indent = lead.replace(/\t/g, '    ').length;
  return `<div class="${cls}"${cls.includes('cur') ? ' data-cur="1"' : ''}><span class="c-add">${add}</span><span class="c-bp"><i></i></span><span class="c-no"${title ? ` title="${esc(title)}"` : ''}>${no}</span><span class="c-gm">${gm}</span><span class="c-tx" style="--ind:${indent}ch">${highlight(text.slice(lead.length))}</span></div>`;
}

function codeLines(f, i) {
  const s = f.steps[i];
  const at = s.line ?? s.start;
  const file = D.files[s.file];
  // 红点画在每一步停住的那一行
  const bps = new Set(f.steps.filter((x) => x.file === s.file).map((x) => x.line ?? x.start));
  const nos = Object.keys(file.lines).map(Number).filter((n) => n >= s.start - 8 && n <= s.end + 8).sort((a, b) => a - b);
  const diff = diffOn();
  const removedRows = (no) => !diff ? '' : Object.entries((file.removed || {})[no] || {}).map(([old, text]) => {
    const key = `${s.file}:L${old}`;
    return lineHtml('ln del', key, T.oldLabel(old), '', T.oldLabel(old), '−', text) + threadHtml(key, T.oldLabel(old), text);
  }).join('');
  let html = '', prev = null;
  for (const no of nos) {
    // 不连续的行之间画一个省略行
    if (prev !== null && no !== prev + 1) html += '<div class="ln gap"><span class="c-add"></span><span class="c-bp"></span><span class="c-no"></span><span class="c-gm"></span><span class="c-tx">⋯</span></div>';
    prev = no;
    html += removedRows(no);
    const [mark, text, commentable] = file.lines[no];
    const added = mark === '+';
    const cls = ['ln', no === at ? 'cur' : no >= s.start && no <= s.end ? 'hl' : added && diff ? 'add' : '', added && !diff ? 'new' : '', bps.has(no) ? 'bp' : ''].join(' ');
    const key = commentable ? `${s.file}:${no}` : '';
    html += lineHtml(cls, key, T.lineLabel(no), no, '', no === at ? '▶' : added && diff ? '+' : '', text);
    if (key) html += threadHtml(key, T.lineLabel(no), text);
  }
  // 文件末尾删除的行
  if (prev !== null) html += removedRows(prev + 1);
  return html;
}

function splitSuggestion(body) {
  const m = /```suggestion\n([\s\S]*?)\n?```/.exec(body);
  return m ? { text: body.replace(m[0], '').trim(), sug: m[1] } : { text: body, sug: null };
}

function threadHtml(key, label, lineText) {
  const list = S.comments[key] || [];
  const drafting = S.draft && S.draft.key === key;
  let html = '';
  if (list.length) {
    html += '<div class="inline"><div class="thread">';
    for (const c of list) {
      const { text, sug } = splitSuggestion(c.body);
      html += `<div class="cm"><span class="avatar" aria-hidden="true">${esc((c.author || '?')[0].toUpperCase())}</span><div class="body">
        <div class="meta"><b>${esc(c.author)}</b><span class="when">${esc(c.when)}</span>${c.url ? `<a class="when" href="${esc(c.url)}" target="_blank" rel="noopener">GitHub</a>` : ''}
        ${!SERVE ? `<button type="button" class="link-btn" data-act="del" data-key="${esc(key)}" data-id="${esc(c.id)}">${T.del}</button>` : ''}</div>
        ${text ? `<div class="text">${esc(text)}</div>` : ''}
        ${sug !== null ? `<div class="sug"><div class="h">${T.sugTitle}</div><div style="overflow-x:auto"><div class="l del"><span>−</span><span>${esc(lineText)}</span></div>${sug.split('\n').map((l) => `<div class="l ins"><span>+</span><span>${esc(l)}</span></div>`).join('')}</div></div>` : ''}
      </div></div>`;
    }
    if (!drafting) html += `<div class="reply"><button type="button" data-act="add" data-key="${esc(key)}">${T.reply}</button></div>`;
    html += '</div></div>';
  }
  if (drafting) {
    const d = S.draft;
    html += `<div class="inline"><div class="thread form">
      <div class="fh"><span>${T.addAt(label)}</span><button type="button" class="btn" data-act="sug" aria-pressed="${d.sug}">${T.suggest}</button></div>
      <div class="fb">
        <textarea rows="3" id="draft-body" placeholder="${T.placeholder}" aria-label="${T.placeholder}">${esc(d.body)}</textarea>
        ${d.sug ? `<span class="muted" style="font-size:12px">${T.sugLabel(label)}</span><textarea rows="2" id="draft-code" class="code-in" aria-label="${T.sugTitle}">${esc(d.code)}</textarea>` : ''}
        <div class="actions"><span class="err" id="draft-err">${esc(d.error || '')}</span>
          <button type="button" class="btn" data-act="cancel">${T.cancel}</button>
          <button type="button" class="btn primary" data-act="submit" id="draft-submit" ${!d.body.trim() && !d.sug ? 'disabled' : ''}>${T.submit}</button></div>
      </div></div></div>`;
  }
  return html;
}

// 数据面板用的快照。第 i 步没有 data 时，沿用前面最近一个有 data 的步骤。own 表示快照属于第 i 步，这时才标出新增的行和修改的格子。
function snapshot(f, i) {
  for (let j = i; j >= 0; j--) {
    if (f.steps[j].data && f.steps[j].data.length) return { tables: f.steps[j].data, own: j === i };
  }
  return null;
}

function debuggerHtml(f) {
  const i = Math.min(S.pos[f.id] || 0, f.steps.length - 1);
  const s = f.steps[i];
  const file = D.files[s.file];
  const last = i === f.steps.length - 1;
  const where = `${s.file}:${s.start === s.end ? s.start : s.start + '–' + s.end}`;

  const m = s.move && s.move.from ? s.move : null;
  const names = D.actors.map((a) => a.name);
  const from = m ? names.indexOf(m.from) : -1, to = m ? names.indexOf(m.to) : -1;
  let lanes = D.actors.map((a) => `<span class="node ${a.kind} ${m && (a.name === m.from || a.name === m.to) ? 'on' : ''}">${esc(a.name)}</span>`).join('');
  if (m && from >= 0 && to >= 0) {
    const dir = to > from ? 'row' : 'row-reverse';
    lanes += `<div class="arrow" style="grid-column:${Math.min(from, to) + 1} / ${Math.max(from, to) + 2};flex-direction:${dir}"><span></span>${to > from ? '▶' : '◀'}</div>`;
    lanes += `<div class="payload" style="grid-column:1 / ${names.length + 1}">${esc(m.payload)}</div>`;
  } else {
    lanes += `<div class="idle" style="grid-column:1 / ${names.length + 1}">${T.idle}</div>`;
  }

  const prevVars = Object.fromEntries(((i > 0 && f.steps[i - 1].vars) || []).map((v) => [v.name, v.value]));
  const vars = (s.vars || []).map((v) => `<div><span class="k">${esc(v.name)}</span><span class="v ${prevVars[v.name] !== v.value ? 'chg' : ''}">${esc(v.value)}</span></div>`).join('');

  const snap = snapshot(f, i);
  const tables = snap ? snap.tables.map((t) => `<div class="tbl"><div class="tn">${esc(t.table)}</div><div class="scroll"><table>
    <tr>${t.cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>
    ${t.rows.map((r, ri) => `<tr class="${snap.own && t.newRows.includes(ri) ? 'new' : ''}">${r.map((v, ci) => `<td class="${snap.own && t.changed.some((c) => c.row === ri && c.col === ci) ? 'chg' : ''}">${esc(v)}</td>`).join('')}</tr>`).join('')}
    </table></div>${t.rows.length ? '' : `<div class="pb muted">${T.empty}</div>`}</div>`).join('') : `<div class="pb muted">${T.noData}</div>`;

  const seen = S.seen[f.id] || {};
  const chips = f.steps.map((x, n) => `<li><button type="button" data-act="go" data-flow="${esc(f.id)}" data-n="${n}" class="${[n === i ? 'cur' : '', seen[x.fp] ? 'seen' : '', x.kind === 'branch' ? 'branch' : '', x.kind === 'note' ? 'note' : ''].join(' ')}"><span class="n">${n + 1}</span>${esc(x.title)}${CHANGED.has(x.fp) ? `<span class="dot-changed" title="${T.changed}"></span>` : ''}</button></li>`).join('');

  return `<div class="dbg" tabindex="0" data-dbg="${esc(f.id)}">
    <div class="bar">
      <button type="button" class="btn" data-act="prev" data-flow="${esc(f.id)}" ${i === 0 ? 'disabled' : ''}>${T.prev}</button>
      ${last ? `<button type="button" class="btn primary" data-act="finish" data-flow="${esc(f.id)}">${T.finish}</button>`
             : `<button type="button" class="btn" data-act="next" data-flow="${esc(f.id)}">${T.next}</button>`}
      <button type="button" class="btn" data-act="restart" data-flow="${esc(f.id)}">${T.restart}</button>
      <span class="pos">${i + 1} / ${f.steps.length}</span>
      ${last ? `<span class="hint">${T.lastHint}</span>` : ''}
    </div>
    <div class="now ${s.kind === 'note' ? 'note' : ''}">
      <div class="ttl"><span>${i + 1}. ${esc(s.title)}</span>${T.kinds[s.kind] ? `<span class="kind ${s.kind}">${T.kinds[s.kind]}</span>` : ''}${CHANGED.has(s.fp) ? `<span class="kind changed">${T.changed}</span>` : ''}<span class="where">${esc(where)}</span></div>
      <p>${esc(s.text)}</p>
    </div>
    <div class="dbg-main">
      <div class="box code">
        <div class="tab"><span class="fn">${esc(s.file)}</span><span class="tag ${file.isNew ? '' : 'mod'}">${file.isNew ? T.newFile(file.additions) : T.modFile(file.additions, file.deletions)}</span><label class="wrap-t"><input type="checkbox" data-act="diff" ${diffOn() ? 'checked' : ''}>${T.showDiff}</label><label class="wrap-t" style="margin-left:8px"><input type="checkbox" data-act="wrap" ${wrap() ? 'checked' : ''}>${T.wrap}</label></div>
        <div class="lines" data-lines="${esc(f.id)}">${codeLines(f, i)}</div>
      </div>
      <div class="side">
        <div class="box panel"><h6>${T.flow}</h6><div class="lanes" style="grid-template-columns:repeat(${names.length},minmax(0,1fr))">${lanes}</div></div>
        <div class="box panel"><h6>${T.stack}</h6><div class="pb stack">${(s.stack || []).map((x, k) => `<span>${k === 0 ? '▶ ' : '  '}${esc(x)}</span>`).join('')}</div></div>
        <div class="box panel"><h6>${T.vars}</h6><div class="pb vars">${vars || `<span class="muted" style="font-family:var(--sans)">${T.noVars}</span>`}</div></div>
        <div class="box panel"><h6>${T.dataPanel}</h6>${tables}</div>
      </div>
    </div>
    <ol class="chips">${chips}</ol>
  </div>`;
}

// ---------- 页面 ----------
function itemHtml(it) {
  const done = isDone(it.id);
  const open = Boolean(S.open[it.id]);
  let trig = '', count = '', outer = '', more = '', inner = '';
  if (it.kind === 'flow') {
    const f = it.flow;
    trig = f.trigger;
    const changed = f.steps.filter((s) => CHANGED.has(s.fp)).length;
    if (changed) count += `<span class="kind changed">${T.changedSteps(changed)}</span>`;
    const n = commentCount(f);
    if (n) count += `<span class="ccount"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/></svg>${T.comments(n)}</span>`;
    outer = `<p>${esc(f.what)}</p>
      <div class="chain">${f.chain.map((c, k) => `${k ? '<i aria-hidden="true">→</i>' : ''}<b class="k-${esc(c.kind)}">${esc(c.text)}</b>`).join('')}</div>
      <div class="files">${f.files.map((x) => `<span>${esc(x)}</span>`).join('')}</div>`;
    more = open ? T.collapse : T.debug(f.steps.length);
    if (open) inner = debuggerHtml(f);
  } else if (it.kind === 'diff') {
    trig = T.hunkCount(D.hunks.reduce((n, f) => n + f.hunks.length, 0));
    outer = `<p>${T.diffWhat}</p>`;
    more = open ? T.hide : T.list;
    if (open) inner = D.hunks.map((f) => `<div class="box file-diff"><div class="fd-h">${esc(f.path)}</div>${f.hunks.map((h) => `<div class="hunk">
      <div class="hunk-h"><span>${esc(h.header)}</span><span>· ${h.steps.length ? T.inStep : T.noStep}</span>${h.steps.map((x) => `<button type="button" data-act="gostep" data-flow="${esc(x.flow)}" data-n="${x.n}">${esc(x.title)} · ${x.n + 1}</button>`).join('')}</div>
      <div class="lines diff">${h.rows.map(([type, oldNo, newNo, text]) => {
        const key = type === '-' ? `${f.path}:L${oldNo}` : `${f.path}:${newNo}`;
        const label = type === '-' ? T.oldLabel(oldNo) : T.lineLabel(newNo);
        const cls = type === '-' ? 'ln del' : type === '+' ? 'ln add' : 'ln';
        return lineHtml(cls, key, label, type === '-' ? '' : newNo, type === '-' ? label : '', type === ' ' ? '' : type === '-' ? '−' : '+', text) + threadHtml(key, label, text);
      }).join('')}</div></div>`).join('')}</div>`).join('');
  } else if (it.kind === 'skim') {
    trig = `${D.skim.reduce((n, r) => n + r.files.length, 0)} files`;
    outer = `<p>${T.skimWhat}</p>`;
    more = open ? T.hide : T.list;
    if (open) inner = `<div class="rows">${D.skim.map((r) => `<div class="r"><div class="top"><span class="name">${esc(r.name)}</span>${r.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div><span>${esc(r.what)}</span><span class="muted mono" style="font-size:11.5px">${r.files.map(esc).join(' · ')}</span></div>`).join('')}</div>`;
  } else if (it.kind === 'checks') {
    trig = `${D.tests.length + D.auto.length + D.removed.length} files`;
    outer = `<p>${T.checksWhat}</p>`;
    more = open ? T.hide : T.list;
    const row = (p, tag, plus) => `<div class="r"><div class="top"><span class="name">${esc(p)}</span><span class="tag">${tag}</span><span class="plus">${plus}</span></div></div>`;
    if (open) inner = `<div class="rows">${D.tests.map((x) => row(x.path, T.test, `+${x.additions} −${x.deletions}`)).join('')}${D.auto.map((x) => row(x.path, T.auto, `+${x.additions} −${x.deletions}`)).join('')}${D.removed.map((x) => row(x.path, T.removed, `−${x.deletions}`)).join('')}</div>`;
  } else {
    trig = `${D.uncovered.length} blocks`;
    outer = `<p>${T.uncoveredWhat}</p>`;
    more = open ? T.hide : T.list;
    if (open) inner = `<div class="rows">${D.uncovered.map((b) => `<div class="r"><span class="name">${esc(b.path)}:${b.start}–${b.end}</span><pre class="uncovered"><code>${b.lines.map(([n, t]) => `${String(n).padStart(5)}  ${esc(t)}`).join('\n')}</code></pre></div>`).join('')}</div>`;
  }
  return `<section class="box item ${done ? 'done' : ''}" id="item-${esc(it.id)}">
    <div class="item-head"><h3>${esc(it.title)}</h3><span class="trig">${esc(trig)}</span>${count}
      <label class="viewed"><input type="checkbox" data-act="viewed" data-id="${esc(it.id)}" ${done ? 'checked' : ''}><span>${T.viewed}</span></label></div>
    ${done ? '' : `<div class="outer">${outer}</div>
      <button type="button" class="more" data-act="toggle" data-id="${esc(it.id)}" aria-expanded="${open}"><span class="chev">▸</span><span>${more}</span></button>${inner}`}
  </section>`;
}

function render() {
  const p = D.pr;
  const doneCount = ITEMS.filter((it) => isDone(it.id)).length;
  const all = doneCount === ITEMS.length;
  const stateColor = { open: 'var(--green)', merged: 'var(--purple)', closed: 'var(--red)' }[p.state] || 'var(--green)';
  const html = `
  <header>
    <div class="top-row">
      <div class="muted"><a href="https://github.com/${esc(p.owner)}/${esc(p.repo)}">${esc(p.owner)} / ${esc(p.repo)}</a></div>
      <label class="theme">${T.theme}<select data-act="theme">${['auto', 'light', 'dark'].map((v) => `<option value="${v}" ${theme() === v ? 'selected' : ''}>${T.themes[v]}</option>`).join('')}</select></label>
    </div>
    <h1>${esc(p.title)} <span class="num">#${p.number}</span></h1>
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px" class="muted">
      <span class="state" style="background:${stateColor}">${T[p.state] || p.state}</span>
      <span class="ref">${esc(p.headRef)}</span> → <span class="ref">${esc(p.baseRef)}</span>
      <span class="mono" style="font-size:12px">${esc(p.headSha.slice(0, 7))}</span>
      <span>· ${SERVE ? T.synced : T.local}</span>
    </div>
  </header>
  <nav class="tabs" aria-label="PR">
    <a href="${esc(p.url)}">${T.conversation}</a>
    <a href="${esc(p.url)}/commits">Commits</a>
    <span class="cur" aria-current="page">${T.tour} <span class="count">${doneCount}/${ITEMS.length}</span></span>
    <a href="${esc(p.url)}/files">${T.files} <span class="count">${p.fileCount}</span></a>
  </nav>
  <div class="layout">
    <main>
      <div class="intro">
        <div class="how">${T.how.map((x) => `<span>${x}</span>`).join('')}</div>
        <div class="box terms"><div style="font-weight:600;margin-bottom:6px">${T.terms}</div>${D.terms.map((t) => `<div class="row"><b>${esc(t.word)}</b><span class="muted">${esc(t.text)}</span></div>`).join('')}</div>
      </div>
      <div class="box map">
        <div class="grid head"><span>${T.who}</span><span>${T.entry}</span><span>${T.external}</span><span>${T.data}</span></div>
        ${D.map.map((r) => `<a class="grid ${isDone(r.flow) ? 'done' : ''}" href="#item-${esc(r.flow)}" data-act="jump" data-id="${esc(r.flow)}"><span>${esc(r.who)}</span><span class="mono" style="font-size:12px;color:var(--accent)">${esc(r.entry)}</span><span>${esc(r.external)}</span><span>${esc(r.data)}</span></a>`).join('')}
      </div>
      ${ITEMS.map(itemHtml).join('')}
      <section class="box gate" style="border-color:${all ? 'var(--green)' : 'var(--line)'}">
        <span class="dot" style="background:${all ? 'var(--green)' : 'var(--red)'}" aria-hidden="true">${all ? '✓' : '✕'}</span>
        <div class="txt"><b>${all ? T.gateOk : T.gateBad}</b><span class="muted">${all ? T.gateOkText(STATUS && S.statusSent) : T.gateBadText(ITEMS.length - doneCount)}</span></div>
      </section>
    </main>
    <aside>
      <section><h2>${T.progress}</h2><div class="progress"><i style="width:${Math.round(doneCount / ITEMS.length * 100)}%"></i></div><span>${T.done(doneCount, ITEMS.length - doneCount)}</span>${STATUS ? `<span class="muted">${T.statusOn}</span>` : ''}</section>
      <section class="toc"><h2>${T.toc}</h2>${ITEMS.map((it) => `<a href="#item-${esc(it.id)}" class="${isDone(it.id) ? 'done' : ''}" data-act="jump" data-id="${esc(it.id)}"><span class="sq"></span><span>${esc(it.title)}</span></a>`).join('')}</section>
      <section><h2>${T.coverage}</h2>${D.uncovered.length ? `<span class="bad">${T.covBad(D.uncovered.length)}</span>` : `<span class="ok">${T.covOk}</span>`}<span>${T.covFiles(p.fileCount)}</span></section>
    </aside>
  </div>`;

  const app = document.getElementById('app');
  app.innerHTML = html;
  // 当前行滚到代码框上部
  app.querySelectorAll('.lines').forEach((box) => {
    const cur = box.querySelector('[data-cur]');
    if (cur) box.scrollTop = Math.max(0, cur.offsetTop - box.clientHeight * 0.3);
  });
  if (S.focus) {
    const el = app.querySelector(`[data-dbg="${CSS.escape(S.focus)}"]`);
    if (el) el.focus({ preventScroll: true });
  }
  const ta = document.getElementById('draft-body');
  if (ta && S.draft && S.draft.focus) {
    ta.focus();
    S.draft.focus = false;
  }
  if (all && STATUS && !S.statusSent) sendStatus();
}

// ---------- 动作 ----------
// 调试器显示流程 flowId 的第 n 步（从 0 开始），保存进度，然后重画页面。n 超出范围时不做任何事。
function showStep(flowId, n) {
  const f = D.flows.find((x) => x.id === flowId);
  if (n < 0 || n >= f.steps.length) return;
  S.pos[flowId] = n;
  (S.seen[flowId] ||= {})[f.steps[n].fp] = true;
  S.focus = flowId;
  save();
  render();
}

function setDone(id, on) {
  S.done[id] = on ? FP[id] : null;
  if (on) S.open[id] = false;
  save();
  render();
}

async function submitDraft() {
  const d = S.draft;
  const body = d.body.trim() + (d.sug ? `\n\n\`\`\`suggestion\n${d.code}\n\`\`\`` : '');
  const { file, side, line } = parseKey(d.key);
  let comment;
  if (SERVE) {
    const res = await fetch('/api/comments', { method: 'POST', headers: API_HEADERS, body: JSON.stringify({ path: file, line, side, body }) });
    const data = await res.json();
    if (!res.ok) {
      d.error = T.postFail + data.error;
      render();
      return;
    }
    comment = { id: data.id, author: data.author, body: data.body, when: T.justNow, url: data.url };
  } else {
    comment = { id: Date.now(), author: 'you', body, when: new Date().toLocaleString() };
  }
  (S.comments[d.key] ||= []).push(comment);
  S.draft = null;
  save();
  render();
}

async function loadComments() {
  if (!SERVE) return;
  try {
    const list = await (await fetch('/api/comments', { headers: API_HEADERS })).json();
    for (const c of list) {
      if (!c.line) continue;
      (S.comments[c.side === 'LEFT' ? `${c.path}:L${c.line}` : `${c.path}:${c.line}`] ||= []).push({ id: c.id, author: c.author, body: c.body, when: new Date(c.createdAt).toLocaleString(), url: c.url });
    }
    render();
  } catch {}
}

async function sendStatus() {
  S.statusSent = true;
  try {
    await fetch('/api/status', { method: 'POST', headers: API_HEADERS });
  } catch {
    S.statusSent = false;
  }
  render();
}

// 页面上所有带 data-act 的按钮都由这个处理器分派。
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.dataset.act === 'viewed') return;
  const act = el.dataset.act;
  if (act === 'toggle') {
    S.open[el.dataset.id] = !S.open[el.dataset.id];
    S.focus = S.open[el.dataset.id] ? el.dataset.id : null;
    save();
    render();
  } else if (act === 'jump') {
    const id = el.dataset.id;
    S.done[id] = null;
    S.open[id] = true;
    save();
    render();
    document.getElementById(`item-${id}`).scrollIntoView({ block: 'start' });
    e.preventDefault();
  } else if (act === 'prev') showStep(el.dataset.flow, (S.pos[el.dataset.flow] || 0) - 1);
  else if (act === 'next') showStep(el.dataset.flow, (S.pos[el.dataset.flow] || 0) + 1);
  else if (act === 'restart') showStep(el.dataset.flow, 0);
  else if (act === 'go') showStep(el.dataset.flow, Number(el.dataset.n));
  else if (act === 'gostep') {
    // 从改动对照跳到对应的步骤
    const id = el.dataset.flow;
    S.open[id] = true;
    S.done[id] = null;
    showStep(id, Number(el.dataset.n));
    document.getElementById(`item-${id}`).scrollIntoView({ block: 'start' });
  }
  else if (act === 'finish') setDone(el.dataset.flow, true);
  else if (act === 'add') {
    S.draft = { key: el.dataset.key, body: '', code: '', sug: false, focus: true };
    render();
  } else if (act === 'sug') {
    S.draft.sug = !S.draft.sug;
    // 打开建议修改时，先填上这一行原来的代码
    if (S.draft.sug) {
      S.draft.code = keyText(S.draft.key);
    }
    render();
  } else if (act === 'cancel') {
    S.draft = null;
    render();
  } else if (act === 'submit') submitDraft();
  else if (act === 'del') {
    S.comments[el.dataset.key] = S.comments[el.dataset.key].filter((c) => String(c.id) !== el.dataset.id);
    save();
    render();
  }
});

// 调试器默认只显示现在的代码；打开后显示新增和删除。设置对所有审核页生效。
function diffOn() {
  try { return localStorage.getItem('epr:diff') === 'on'; } catch { return false; }
}

function setDiff(on) {
  try { localStorage.setItem('epr:diff', on ? 'on' : 'off'); } catch {}
  render();
}

// 自动换行默认开启。设置对所有审核页生效。
function wrap() {
  try { return localStorage.getItem('epr:wrap') !== 'off'; } catch { return true; }
}

function setWrap(on) {
  try { localStorage.setItem('epr:wrap', on ? 'on' : 'off'); } catch {}
  if (on) delete document.documentElement.dataset.wrap;
  else document.documentElement.dataset.wrap = 'off';
}

// 外观设置对所有审核页生效，所以不放在某个 PR 的进度中
function theme() {
  try { return localStorage.getItem('epr:theme') || 'auto'; } catch { return 'auto'; }
}

function setTheme(value) {
  try { localStorage.setItem('epr:theme', value); } catch {}
  // auto 时去掉 data-theme，CSS 按系统设置选择颜色
  if (value === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = value;
}

document.addEventListener('change', (e) => {
  if (e.target.dataset.act === 'theme') setTheme(e.target.value);
  if (e.target.dataset.act === 'wrap') setWrap(e.target.checked);
  if (e.target.dataset.act === 'diff') setDiff(e.target.checked);
  if (e.target.dataset.act === 'viewed') setDone(e.target.dataset.id, e.target.checked);
});

// 输入时只改数据，不重画页面，这样输入框不会失去焦点
document.addEventListener('input', (e) => {
  if (!S.draft) return;
  if (e.target.id === 'draft-body') S.draft.body = e.target.value;
  if (e.target.id === 'draft-code') S.draft.code = e.target.value;
  const btn = document.getElementById('draft-submit');
  if (btn) btn.disabled = !S.draft.body.trim() && !S.draft.sug;
});

// 键盘单步。焦点在调试器中时，→ 和 j 走到下一步，← 和 k 回到上一步。焦点在输入框中时，按键用于输入，不单步。
document.addEventListener('keydown', (e) => {
  const dbg = e.target.closest && e.target.closest('[data-dbg]');
  if (!dbg || /^(TEXTAREA|INPUT)$/.test(e.target.tagName)) return;
  const id = dbg.dataset.dbg;
  if (e.key === 'ArrowRight' || e.key === 'j') { e.preventDefault(); showStep(id, (S.pos[id] || 0) + 1); }
  if (e.key === 'ArrowLeft' || e.key === 'k') { e.preventDefault(); showStep(id, (S.pos[id] || 0) - 1); }
});

document.title = `${T.tour} · ${D.pr.repo}#${D.pr.number}`;
document.documentElement.lang = ZH ? 'zh-CN' : 'en';
render();
loadComments();
