// KEY 是这个 PR 的进度在 localStorage 中的 key。SERVE 表示页面由 serve 打开。STATUS 表示开启了状态检查。
// KEY is the localStorage key for the progress of this PR. SERVE means that serve opened the page. STATUS means that the status check is on.
const KEY = `epr:${D.pr.owner}/${D.pr.repo}#${D.pr.number}`;
const SERVE = Boolean(D.mode && D.mode.serve);
const STATUS = Boolean(D.mode && D.mode.status);
// serve 每次启动生成的 token。本地服务只接受带这个 token 的请求。
// serve makes a new token at each start. The local server accepts only requests with this token.
// SENDING 是正在发到 GitHub 的 pending 评论，值是 "key#id"。它不存进 localStorage，所以重新打开页面后不会卡住。
// SENDING holds the pending comments that are being posted, as "key#id". It is not saved to localStorage, so the page does not get stuck after a reload.
const SENDING = new Set();
const API_HEADERS = { 'Content-Type': 'application/json', 'X-EPR-Token': (D.mode && D.mode.token) || '' };

// 审查进度按 PR 保存，按指纹判断是否还有效。done 记下勾「已看」时的指纹，seen 记下看过的步骤的指纹。
// Progress is saved per PR. Fingerprints tell if it is still valid. done keeps the fingerprint at the time of "Viewed". seen keeps the fingerprints of the viewed steps.
function load() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}
const saved = load();
// S 是页面状态。open 是展开的项，pos 是每条流程停在第几步，draft 是正在写的评论，focus 是要恢复焦点的调试器。
// S is the page state. open holds the expanded items. pos holds the current step of each flow. draft is the comment being written. focus is the debugger that gets the focus back.
// comments 是显示的评论：serve 时来自 GitHub，否则来自这个浏览器。pending 是 serve 时还没有发到 GitHub 的本地评论。
// comments holds the shown comments: from GitHub with serve, otherwise from this browser. pending holds the local comments that are not on GitHub yet, with serve.
// posted 记下已经发出的本地评论（"key#本地 id"）。发出后评论带的是 GitHub 的 id，所以导入时要用它去重。
// posted holds the local comments that were posted, as "key#local id". A posted comment has a GitHub id, so import uses this list to skip it.
const S = {
  done: saved.done || {}, open: saved.open || {}, pos: saved.pos || {}, seen: saved.seen || {},
  comments: SERVE ? {} : (saved.comments || {}), pending: SERVE ? (saved.comments || {}) : {}, posted: saved.posted || [],
  draft: null, statusSent: false, focus: null, importError: '',
};
// FP 是每一项现在的指纹。isDone 检查勾「已看」时的指纹和现在的指纹相同。
// FP holds the current fingerprint of each item. isDone checks that the fingerprint at the time of "Viewed" is the same as now.
const FP = { ...D.itemFps };
D.flows.forEach((f) => { FP[f.id] = f.fp; });
const isDone = (id) => Boolean(FP[id]) && S.done[id] === FP[id];

// 上次保存时每条流程有哪些步骤。指纹不在其中的步骤，是作者推了新 commit 后代码变了的步骤。
// known holds the steps of each flow at the last save. A step whose fingerprint is not in known has code that changed after a new commit.
const CHANGED = new Set();
for (const f of D.flows) {
  const known = saved.known && saved.known[f.id];
  if (known) f.steps.forEach((s) => { if (!known.includes(s.fp)) CHANGED.add(s.fp); });
}

// 把进度写进 localStorage。serve 时发出的评论在 GitHub 上，只保存还没有发出的评论。
// Write the progress to localStorage. With serve, posted comments are on GitHub, so save only the comments that are not posted.
function save() {
  const known = Object.fromEntries(D.flows.map((f) => [f.id, f.steps.map((s) => s.fp)]));
  const data = { done: S.done, open: S.open, pos: S.pos, seen: S.seen, known };
  data.comments = SERVE ? S.pending : S.comments;
  data.posted = S.posted;
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {}
}

// 转义 HTML 特殊字符。
// Escape the HTML special characters.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const KW = new Set('public private protected static final return if else elif for while new try catch except finally throw throws raise void boolean int long class def import from as with in not and or is None True False null true false switch case default break continue async await const let var function yield lambda pass'.split(' '));
// 给一行代码着色。正则的 4 组依次匹配：字符串、行尾注释、注解、单词。单词在 KW 中时是关键字。
// Color one line of code. The 4 regex groups match a string, an end-of-line comment, an annotation, and a word. A word in KW is a keyword.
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

// ---------- 条目 / Items ----------
// ITEMS 是页面上要勾「已看」的项，按显示顺序排列。没有内容的项不列出。
// ITEMS holds the items that need "Viewed", in display order. Items without content are not in the list.
const ITEMS = [];
D.flows.forEach((f) => ITEMS.push({ id: f.id, kind: 'flow', title: f.title, flow: f }));
if (D.hunks.some((f) => f.hunks.length)) ITEMS.push({ id: '_diff', kind: 'diff', title: T.diffTitle });
// 代码审查是 optional 的项：出现在目录中，但没有「已看」，不计入进度。
// Code review is an optional item. It is in the contents, but it has no "Viewed" and is not part of the progress.
if (D.codereview) ITEMS.push({ id: '_review', kind: 'review', title: T.cr.title, optional: true });
if (D.skim && D.skim.length) ITEMS.push({ id: '_skim', kind: 'skim', title: T.skim });
if (D.tests.length || D.auto.length || D.removed.length) ITEMS.push({ id: '_checks', kind: 'checks', title: T.checks });
if (D.uncovered.length) ITEMS.push({ id: '_uncovered', kind: 'uncovered', title: T.uncoveredTitle });

// 评论的 key：新文件一侧是 "文件:行号"，旧文件一侧是 "文件:L旧行号"
// A comment key is "file:line" on the new-file side and "file:L<old line>" on the old-file side.
function parseKey(key) {
  const i = key.lastIndexOf(':');
  const tail = key.slice(i + 1);
  return { file: key.slice(0, i), side: tail[0] === 'L' ? 'LEFT' : 'RIGHT', line: Number(tail.replace('L', '')) };
}

// 删除的行按它后面那一行归组。返回旧行号所在的组，也就是它在新文件中的位置。
// Deleted lines are grouped under the line that follows them. Return the group of the old line number, which is its position in the new file.
function removedAt(file, old) {
  for (const [at, group] of Object.entries((D.files[file] && D.files[file].removed) || {})) {
    if (group[old] !== undefined) return { at: Number(at), text: group[old] };
  }
  return null;
}

// 返回评论 key 对应的那一行代码。建议修改用它填初始代码。
// Return the code line of a comment key. "Suggest change" uses it as the start text.
function keyText(key) {
  const { file, side, line } = parseKey(key);
  const row = D.files[file] && D.files[file].lines[line];
  if (side === 'RIGHT' && row) return row[1];
  const removed = side === 'LEFT' && removedAt(file, line);
  if (removed) return removed.text;
  // 这一行不在任何一步的代码窗口中，到改动对照中找
  // This line is not in the code window of a step, so find it in "All changes".
  for (const h of (D.hunks.find((x) => x.path === file) || { hunks: [] }).hunks) {
    const r = h.rows.find((x) => (side === 'LEFT' ? x[1] : x[2]) === line);
    if (r) return r[3];
  }
  return '';
}

// 统计一条流程的代码窗口中有多少条评论。代码窗口是每一步前后 8 行。
// Count the comments in the code windows of one flow. A code window is 8 lines before and after each step.
function commentCount(flow) {
  let n = 0;
  for (const [key, list] of [...Object.entries(S.comments), ...Object.entries(S.pending)]) {
    const { file, side, line } = parseKey(key);
    const no = side === 'RIGHT' ? line : (removedAt(file, line) || { at: NaN }).at;
    if (flow.steps.some((s) => s.file === file && no >= s.start - 8 && no <= s.end + 8)) n += list.length;
  }
  return n;
}

// ---------- 调试器 / Debugger ----------
// 画一行代码。cls 是样式，key 是评论 key（空时不能评论），label 是读屏用的行名，no 是行号，title 是行号的提示，gm 是行号旁的标记（▶、+、−）。
// Draw one code line. cls is the style. key is the comment key (empty means no comments). label is the line name for screen readers. no is the line number. title is the tip on the line number. gm is the mark next to the number (▶, +, −).
function lineHtml(cls, key, label, no, title, gm, text) {
  const add = key ? `<button type="button" data-act="add" data-key="${esc(key)}" aria-label="${esc(T.addAt(label))}">+</button>` : '';
  // 换行时保留缩进：去掉行首空白，用 padding 缩进同样的宽度
  // Keep the indent when a line wraps: remove the leading spaces, and indent the same width with padding.
  const lead = text.match(/^[ \t]*/)[0];
  const indent = lead.replace(/\t/g, '    ').length;
  return `<div class="${cls}"${cls.includes('cur') ? ' data-cur="1"' : ''}><span class="c-add">${add}</span><span class="c-bp"><i></i></span><span class="c-no"${title ? ` title="${esc(title)}"` : ''}>${no}</span><span class="c-gm">${gm}</span><span class="c-tx" style="--ind:${indent}ch">${highlight(text.slice(lead.length))}</span></div>`;
}

// 画调试器的代码框：第 i 步前后 8 行，以及这些行上的评论。
// Draw the code box of the debugger: 8 lines before and after step i, and the comments on these lines.
function codeLines(f, i) {
  const s = f.steps[i];
  const at = s.line ?? s.start;
  const file = D.files[s.file];
  // 红点画在每一步停住的那一行
  // Draw a red dot on the stop line of each step.
  const bps = new Set(f.steps.filter((x) => x.file === s.file).map((x) => x.line ?? x.start));
  // nos 是要画的行号。removedRows 画第 no 行前面的删除行，只在打开「显示改动」时画。
  // nos holds the line numbers to draw. removedRows draws the deleted lines above line no, only when "Show changes" is on.
  const nos = Object.keys(file.lines).map(Number).filter((n) => n >= s.start - 8 && n <= s.end + 8).sort((a, b) => a - b);
  const diff = diffOn();
  const removedRows = (no) => !diff ? '' : Object.entries((file.removed || {})[no] || {}).map(([old, text]) => {
    const key = `${s.file}:L${old}`;
    return lineHtml('ln del', key, T.oldLabel(old), '', T.oldLabel(old), '−', text) + threadHtml(key, T.oldLabel(old), text);
  }).join('');
  let html = '', prev = null;
  for (const no of nos) {
    // 不连续的行之间画一个省略行
    // Draw a gap line between lines that are not next to each other.
    if (prev !== null && no !== prev + 1) html += '<div class="ln gap"><span class="c-add"></span><span class="c-bp"></span><span class="c-no"></span><span class="c-gm"></span><span class="c-tx">⋯</span></div>';
    prev = no;
    html += removedRows(no);
    const [mark, text, commentable] = file.lines[no];
    const added = mark === '+';
    // 行的样式：cur 是停住的行，hl 是这一步的范围，add 是显示改动时的新增行，new 是不显示改动时的新增行，bp 是断点。
    // Line styles: cur is the stop line. hl is the range of this step. add is an added line when changes show. new is an added line when changes do not show. bp is a breakpoint.
    const cls = ['ln', no === at ? 'cur' : no >= s.start && no <= s.end ? 'hl' : added && diff ? 'add' : '', added && !diff ? 'new' : '', bps.has(no) ? 'bp' : ''].join(' ');
    const key = commentable ? `${s.file}:${no}` : '';
    html += lineHtml(cls, key, T.lineLabel(no), no, '', no === at ? '▶' : added && diff ? '+' : '', text);
    if (key) html += threadHtml(key, T.lineLabel(no), text);
  }
  // 文件末尾删除的行
  // Deleted lines at the end of the file.
  if (prev !== null) html += removedRows(prev + 1);
  return html;
}

// 把评论拆成正文和 ```suggestion 代码块。
// Split a comment into the text and the ```suggestion code block.
function splitSuggestion(body) {
  const m = /```suggestion\n([\s\S]*?)\n?```/.exec(body);
  return m ? { text: body.replace(m[0], '').trim(), sug: m[1] } : { text: body, sug: null };
}

// 画一行代码下面的评论线程。这一行正在写评论时，再画评论框。
// Draw the comment thread below one code line. If a comment is being written on this line, also draw the comment form.
function threadHtml(key, label, lineText) {
  const list = [...(S.comments[key] || []), ...(S.pending[key] || []).map((c) => ({ ...c, pending: true }))];
  const drafting = S.draft && S.draft.key === key;
  let html = '';
  if (list.length) {
    html += '<div class="inline"><div class="thread">';
    for (const c of list) {
      const { text, sug } = splitSuggestion(c.body);
      html += `<div class="cm"><span class="avatar" aria-hidden="true">${esc((c.author || '?')[0].toUpperCase())}</span><div class="body">
        <div class="meta"><b>${esc(c.author)}</b><span class="when">${esc(c.when)}</span>${c.url ? `<a class="when" href="${esc(c.url)}" target="_blank" rel="noopener">GitHub</a>` : ''}
        ${c.pending ? `<span class="tag">${T.pending}</span><button type="button" class="btn" data-act="publish" data-key="${esc(key)}" data-id="${esc(c.id)}" ${SENDING.has(`${key}#${c.id}`) ? 'disabled' : ''}>${T.publish}</button>` : ''}
        ${!SERVE || c.pending ? `<button type="button" class="link-btn" data-act="del" data-key="${esc(key)}" data-id="${esc(c.id)}"${c.pending ? ' data-pending="1"' : ''}>${T.del}</button>` : ''}</div>
        ${c.error ? `<span class="err">${esc(c.error)}</span>` : ''}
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
          <button type="button" class="btn primary" data-act="submit" id="draft-submit" ${(!d.body.trim() && !d.sug) || d.sending ? 'disabled' : ''}>${T.submit}</button></div>
      </div></div></div>`;
  }
  return html;
}

// 数据面板用的快照。第 i 步没有 data 时，沿用前面最近一个有 data 的步骤。own 表示快照属于第 i 步，这时才标出新增的行和修改的格子。
// The snapshot for the data panel. If step i has no data, use the nearest earlier step with data. own means the snapshot belongs to step i. Only then are added rows and changed cells marked.
function snapshot(f, i) {
  for (let j = i; j >= 0; j--) {
    if (f.steps[j].data && f.steps[j].data.length) return { tables: f.steps[j].data, own: j === i };
  }
  return null;
}

// 画一条流程的调试器。
// Draw the debugger of one flow.
function debuggerHtml(f) {
  const i = Math.min(S.pos[f.id] || 0, f.steps.length - 1);
  const s = f.steps[i];
  const file = D.files[s.file];
  const last = i === f.steps.length - 1;
  const where = `${s.file}:${s.start === s.end ? s.start : s.start + '–' + s.end}`;

  // 数据流向在步骤说明下面占一行：发出方 → 接收方，然后是 payload。这一步没有跨系统的数据流动时，不显示这一行。
  // The data flow is one line below the step text: sender → receiver, then the payload. If no data moves between systems in this step, the line is hidden.
  const m = s.move && s.move.from ? s.move : null;
  const kind = (name) => (D.actors.find((a) => a.name === name) || {}).kind || '';
  const flow = m ? `<div class="flow"><span class="h">${T.flow}</span><span class="node ${esc(kind(m.from))}">${esc(m.from)}</span><span aria-hidden="true">→</span><span class="node ${esc(kind(m.to))}">${esc(m.to)}</span><code>${esc(m.payload)}</code></div>` : '';

  // 和上一步相比，值变了的变量标为 chg。
  // Mark a variable as chg if its value differs from the previous step.
  const prevVars = Object.fromEntries(((i > 0 && f.steps[i - 1].vars) || []).map((v) => [v.name, v.value]));
  const vars = (s.vars || []).map((v) => `<div><span class="k">${esc(v.name)}</span><span class="v ${prevVars[v.name] !== v.value ? 'chg' : ''}">${esc(v.value)}</span></div>`).join('');

  const snap = snapshot(f, i);
  const tables = snap ? snap.tables.map((t) => `<div class="tbl"><div class="tn">${esc(t.table)}</div><div class="scroll"><table>
    <tr>${t.cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>
    ${t.rows.map((r, ri) => `<tr class="${snap.own && t.newRows.includes(ri) ? 'new' : ''}">${r.map((v, ci) => `<td class="${snap.own && t.changed.some((c) => c.row === ri && c.col === ci) ? 'chg' : ''}">${esc(v)}</td>`).join('')}</tr>`).join('')}
    </table></div>${t.rows.length ? '' : `<div class="pb muted">${T.empty}</div>`}</div>`).join('') : `<div class="pb muted">${T.noData}</div>`;

  const seen = S.seen[f.id] || {};
  // chips 是调试器底部的步骤按钮。
  // chips are the step buttons at the bottom of the debugger.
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
      ${flow}
    </div>
    <div class="dbg-main">
      <div class="box code">
        <div class="tab"><span class="fn">${esc(s.file)}</span><span class="tag ${file.isNew ? '' : 'mod'}">${file.isNew ? T.newFile(file.additions) : T.modFile(file.additions, file.deletions)}</span><label class="wrap-t"><input type="checkbox" data-act="diff" ${diffOn() ? 'checked' : ''}>${T.showDiff}</label><label class="wrap-t" style="margin-left:8px"><input type="checkbox" data-act="wrap" ${wrap() ? 'checked' : ''}>${T.wrap}</label></div>
        <div class="lines" data-lines="${esc(f.id)}">${codeLines(f, i)}</div>
      </div>
      <div class="side">
        <div class="box panel"><h6>${T.stack}</h6><div class="pb stack">${(s.stack || []).map((x, k) => `<span>${k === 0 ? '▶ ' : '  '}${esc(x)}</span>`).join('')}</div></div>
        <div class="box panel"><h6>${T.vars}</h6><div class="pb vars">${vars || `<span class="muted" style="font-family:var(--sans)">${T.noVars}</span>`}</div></div>
        <div class="box panel"><h6>${T.dataPanel}</h6>${tables}</div>
      </div>
    </div>
    <ol class="chips">${chips}</ol>
  </div>`;
}

// ---------- 页面 / Page ----------
// 画代码审查的问题列表。每个问题像 GitHub 的评论线程：代码在上，第 1 轮是第一条评论，第 2 轮是回复。
// Draw the list of code review issues. Each issue looks like a GitHub comment thread: the code first, round 1 as the first comment, round 2 as the reply.
function reviewHtml(r) {
  if (!r.findings.length) return `<div class="cr"><p class="cr-none muted">${T.cr.none}</p></div>`;
  // 第 2 轮判断的标记：好的结果是绿色 ✓，部分准确是黄色 ~，会出问题是红色 !，其他是灰色 ✕。
  // The marks of the round 2 answers: a good answer is a green ✓, partly accurate is a yellow ~, a real bug is a red !, others are a gray ✕.
  const mark = (cls, icon, text) => `<span class="cr-mark ${cls}"><b aria-hidden="true">${icon}</b>${text}</span>`;
  const marks = (c) => [
    c.real === 'yes' ? mark('bad', '!', T.cr.real.yes) : mark('', '✕', T.cr.real[c.real]),
    c.accurate === 'yes' ? mark('ok', '✓', T.cr.accurate.yes) : c.accurate === 'partly' ? mark('warn', '~', T.cr.accurate.partly) : mark('', '✕', T.cr.accurate.no),
    c.worth === 'yes' ? mark('ok', '✓', T.cr.worth.yes) : mark('', '✕', T.cr.worth.no),
  ].join('');
  const field = (label, text) => (text ? `<div><p class="lbl">${label}</p><p class="cr-txt">${esc(text)}</p></div>` : '');
  const card = (f) => {
    const c = f.critique;
    const id = `cr:${f.id}`;
    // 成立的问题默认展开，其他默认收起。审核人切换以后，按 S.open 中的记录。
    // A valid issue is open by default. Others are closed. After the reviewer toggles it, S.open decides.
    const open = S.open[id] ?? f.verdict === 'keep';
    const head = `<button type="button" class="cr-head" data-act="toggle" data-id="${esc(id)}" aria-expanded="${open}">
      <span class="verdict ${esc(f.verdict)}">${T.cr.verdicts[f.verdict]}</span><span class="tag">${T.cr.severity[f.severity] || esc(f.severity)}</span><span class="tag">${esc(f.category)}</span>
      <span class="ttl">${esc(f.title)}</span>${!open && c ? `<span class="muted cr-short">${T.cr.round2}${T.cr.worth[c.worth]}</span>` : ''}<span class="where">${esc(f.file)}:${f.line}</span><span class="chev" aria-hidden="true">▸</span></button>`;
    if (!open) return `<div class="cr-card ${f.verdict === 'reject' ? 'low' : ''}">${head}</div>`;
    // 这一行能评论时，「发成评论」才可用。
    // "Comment on this line" works only when the line can get comments.
    const canComment = f.snippet.some((row) => row[0] === f.line && row[3]);
    const notes = [f.noVerdict && T.cr.noVerdict, !f.missingFile && !f.lineFixed && T.cr.lineNotFixed, f.missingFile && T.cr.missingFile].filter(Boolean);
    const snippet = f.snippet.map(([no, m, text, commentable]) => {
      const key = commentable ? `${f.file}:${no}` : '';
      const cls = ['ln', no === f.line ? 'hl' : '', m === '+' ? 'new' : ''].join(' ');
      return lineHtml(cls, key, T.lineLabel(no), no, '', '', text) + (key ? threadHtml(key, T.lineLabel(no), text) : '');
    }).join('');
    const acts = `<div class="acts">${f.step ? `<button type="button" class="btn" data-act="gostep" data-flow="${esc(f.step.flow)}" data-n="${f.step.n}">${T.cr.inDebugger}</button>` : ''}<button type="button" class="btn" data-act="review-comment" data-id="${esc(f.id)}" ${canComment ? '' : `disabled title="${esc(T.cr.cantComment)}"`}>${T.cr.comment}</button></div>`;
    const round1 = `<div class="cr-msg"><span class="cr-av r1" aria-hidden="true">1</span><div class="cr-body">
      <div class="cr-who"><b>${T.cr.r1}</b><span class="muted">${T.cr.r1what}</span></div>
      ${field(T.cr.reason, f.reason)}${field(T.cr.fix, f.fix)}
      ${f.thoughts ? `<details><summary class="muted">${T.cr.thoughts}</summary><p class="cr-txt muted">${esc(f.thoughts)}</p></details>` : ''}
      ${notes.map((n) => `<p class="cr-note">${n}</p>`).join('')}</div></div>`;
    const round2 = `<div class="cr-msg r2"><span class="cr-av r2" aria-hidden="true">2</span><div class="cr-body">
      <div class="cr-who"><b>${T.cr.r2}</b><span class="muted">${T.cr.reply}</span>${c ? marks(c) : ''}</div>
      ${c ? `<p class="cr-txt">${esc(c.reason)}</p>${c.correction ? `<div class="cr-fix"><p class="lbl">${T.cr.correctionTitle}</p><p class="cr-txt">${esc(c.correction)}</p></div>` : ''}` : ''}
      ${acts}</div></div>`;
    return `<div class="cr-card open ${f.verdict === 'reject' ? 'low' : ''}">${head}${snippet ? `<div class="lines diff">${snippet}</div>` : ''}${round1}${round2}</div>`;
  };
  const top = r.findings.filter((f) => f.verdict !== 'reject');
  const low = r.findings.filter((f) => f.verdict === 'reject');
  // 不成立的问题整组默认收起。
  // The issues that are not valid are closed as a group by default.
  const lowOpen = Boolean(S.open['cr:low']);
  const lowHtml = low.length ? `<button type="button" class="cr-low" data-act="toggle" data-id="cr:low" aria-expanded="${lowOpen}"><span class="chev" aria-hidden="true">▸</span>${T.cr.low(low.length)}</button>${lowOpen ? low.map(card).join('') : ''}` : '';
  return `<div class="cr">${top.map(card).join('')}${lowHtml}</div>`;
}

// 画页面上的一项。
// Draw one item of the page.
function itemHtml(it) {
  const done = isDone(it.id);
  const open = Boolean(S.open[it.id]);
  // trig 是标题旁的说明，count 是评论数和代码变了的步数，outer 是收起时显示的内容，more 是展开按钮的文字，inner 是展开后的内容。
  // trig is the text next to the title. count shows the comments and the changed steps. outer shows when the item is closed. more is the text of the expand button. inner shows when the item is open.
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
  } else if (it.kind === 'review') {
    const r = D.codereview;
    if (r.stale) {
      outer = `<p>${T.cr.stale}</p>`;
    } else {
      trig = T.cr.counts(r.counts);
      outer = `<p>${T.cr.what}</p>${r.summary ? `<p><b>${T.cr.summary}</b>${esc(r.summary)}</p>` : ''}${r.hidden.length ? `<p class="muted">${T.cr.hidden}${r.hidden.map(esc).join(' · ')}</p>` : ''}<p class="muted">${T.cr.inputs}<span class="mono">${r.inputs.map(esc).join(' · ')}</span></p>`;
      more = open ? T.hide : T.cr.list;
      if (open) inner = reviewHtml(r);
    }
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
    // 新增段显示 head 上的代码，删除显示旧文件的行，没有检查的文件只显示原因。
    // An added paragraph shows its code at head. A deletion shows the old-file lines. A file that was not checked shows only the reason.
    const row = (b) => {
      if (b.kind === 'unreadable' || b.kind === 'nopatch') return `<div class="r"><span class="name">${esc(b.path)}</span><span class="muted">${T.unchecked[b.kind]}</span></div>`;
      const del = b.kind === 'deleted';
      const name = del ? `${esc(b.path)}:${b.start} · ${T.deletedHere(b.lines.length)}` : `${esc(b.path)}:${b.start}–${b.end}`;
      return `<div class="r"><span class="name">${name}</span><pre class="uncovered"><code>${b.lines.map(([n, t]) => `${String(n).padStart(5)}${del ? '-' : ' '} ${esc(t)}`).join('\n')}</code></pre></div>`;
    };
    if (open) inner = `<div class="rows">${D.uncovered.map(row).join('')}</div>`;
  }
  return `<section class="box item ${done ? 'done' : ''}" id="item-${esc(it.id)}">
    <div class="item-head"><h3>${esc(it.title)}</h3>${trig ? `<span class="trig">${esc(trig)}</span>` : ''}${count}
      ${it.optional ? '' : `<label class="viewed"><input type="checkbox" data-act="viewed" data-id="${esc(it.id)}" ${done ? 'checked' : ''}><span>${T.viewed}</span></label>`}</div>
    ${done && !open ? '' : `<div class="outer">${outer}</div>`}
    ${more ? `<button type="button" class="more" data-act="toggle" data-id="${esc(it.id)}" aria-expanded="${open}"><span class="chev">▸</span><span>${more}</span></button>` : ''}${inner}
  </section>`;
}

// 重画整个页面。状态每次变化后都调用它。
// Draw the full page again. Call it after each state change.
function render() {
  const p = D.pr;
  // 进度、「全部看完」和状态检查只统计必须看的项。
  // The progress, "all viewed", and the status check count only the required items.
  const required = ITEMS.filter((it) => !it.optional);
  const doneCount = required.filter((it) => isDone(it.id)).length;
  const all = doneCount === required.length;
  const count = (store) => Object.values(store).reduce((n, list) => n + list.length, 0);
  const pendingCount = count(S.pending);
  const localCount = SERVE ? 0 : count(S.comments);
  const introOpen = Boolean(S.open._intro);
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
      ${pendingCount ? `<span class="err">${T.pendingCount(pendingCount)}</span><button type="button" class="btn" data-act="publish-all">${T.publishAll}</button>` : ''}
      ${!SERVE && localCount ? `<button type="button" class="btn" data-act="export">${T.exportComments(localCount)}</button>` : ''}
      ${SERVE ? `<label class="btn">${T.importComments}<input type="file" accept=".json,application/json" data-act="import" hidden></label>` : ''}
      ${S.importError ? `<span class="err">${esc(S.importError)}</span>` : ''}
    </div>
  </header>
  <nav class="tabs" aria-label="PR">
    <a href="${esc(p.url)}">${T.conversation}</a>
    <a href="${esc(p.url)}/commits">Commits</a>
    <span class="cur" aria-current="page">${T.tour} <span class="count">${doneCount}/${required.length}</span></span>
    <a href="${esc(p.url)}/files">${T.files} <span class="count">${p.fileCount}</span></a>
  </nav>
  <div class="layout">
    <main>
      <div class="box intro-box">
        <button type="button" class="more" data-act="toggle" data-id="_intro" aria-expanded="${introOpen}"><span class="chev">▸</span><span>${T.intro}</span></button>
        ${introOpen ? `<div class="intro">
          <div class="how">${T.how.map((x) => `<span>${x}</span>`).join('')}</div>
          <div class="box terms"><div style="font-weight:600;margin-bottom:6px">${T.terms}</div>${D.terms.map((t) => `<div class="row"><b>${esc(t.word)}</b><span class="muted">${esc(t.text)}</span></div>`).join('')}</div>
        </div>` : ''}
      </div>
      <div class="box map">
        <div class="grid head"><span>${T.who}</span><span>${T.entry}</span><span>${T.external}</span><span>${T.data}</span></div>
        ${D.map.map((r) => `<a class="grid ${isDone(r.flow) ? 'done' : ''}" href="#item-${esc(r.flow)}" data-act="jump" data-id="${esc(r.flow)}"><span>${esc(r.who)}</span><span class="mono" style="font-size:12px;color:var(--accent)">${esc(r.entry)}</span><span>${esc(r.external)}</span><span>${esc(r.data)}</span></a>`).join('')}
      </div>
      ${ITEMS.map(itemHtml).join('')}
      <section class="box gate" style="border-color:${all ? 'var(--green)' : 'var(--line)'}">
        <span class="dot" style="background:${all ? 'var(--green)' : 'var(--red)'}" aria-hidden="true">${all ? '✓' : '✕'}</span>
        <div class="txt"><b>${all ? T.gateOk : T.gateBad}</b><span class="muted">${all ? T.gateOkText(STATUS && S.statusSent) : T.gateBadText(required.length - doneCount)}</span></div>
      </section>
    </main>
    <aside>
      <section><h2>${T.progress}</h2><div class="progress"><i style="width:${Math.round(doneCount / required.length * 100)}%"></i></div><span>${T.done(doneCount, required.length - doneCount)}</span>${STATUS ? `<span class="muted">${T.statusOn}</span>` : ''}</section>
      <section class="toc"><h2>${T.toc}</h2>${ITEMS.map((it) => `<a href="#item-${esc(it.id)}" class="${isDone(it.id) ? 'done' : ''}" data-act="jump" data-id="${esc(it.id)}"><span class="sq"></span><span>${esc(it.title)}</span></a>`).join('')}</section>
      <section><h2>${T.coverage}</h2>${D.uncovered.length ? `<span class="bad">${T.covBad(D.uncovered.length)}</span>` : `<span class="ok">${T.covOk}</span>`}<span>${T.covFiles(p.fileCount)}</span></section>
    </aside>
  </div>`;

  const app = document.getElementById('app');
  app.innerHTML = html;
  // 当前行滚到代码框上部
  // Scroll the stop line to the top part of the code box.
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
  // 全部看完并开启了状态检查时，把检查设为通过。
  // When every item is viewed and the status check is on, set the check to success.
  if (all && STATUS && !S.statusSent) sendStatus();
}

// ---------- 动作 / Actions ----------
// 审核人点「上一步」「下一步」「重来」、步骤按钮、改动对照中的步骤链接，或者按 → ← 键时调用。
// Called when the reviewer clicks Back, Next, Restart, a step button, a step link in "All changes", or presses → or ←.
// 调试器切到流程 flowId 的第 n 步（从 0 开始）。n 超出范围时不做任何事。
// The debugger moves to step n (from 0) of flow flowId. If n is out of range, nothing happens.
// 它记下位置，重新打开页面时回到这一步。它把这一步记为看过，作者推了新 commit 后用来找代码变了的步骤。
// It saves the position, so the page opens at this step again. It marks the step as seen, which helps to find changed steps after a new commit.
function showStep(flowId, n) {
  const f = D.flows.find((x) => x.id === flowId);
  if (n < 0 || n >= f.steps.length) return;
  S.pos[flowId] = n;
  (S.seen[flowId] ||= {})[f.steps[n].fp] = true;
  S.focus = flowId;
  save();
  render();
}

// 勾选或取消「已看」。勾选时记下现在的指纹，并收起这一项。
// Set or clear "Viewed". When set, keep the current fingerprint and close the item.
function setDone(id, on) {
  S.done[id] = on ? FP[id] : null;
  if (on) S.open[id] = false;
  save();
  render();
}

// 发出正在写的评论。serve 时发到 GitHub，否则只存在 localStorage 中。
// Send the comment being written. With serve, it goes to GitHub. Otherwise it stays in localStorage.
async function submitDraft() {
  const d = S.draft;
  // 请求还没有返回时，再点一次不发第二条。
  // While the request has not returned, another click does not post a second comment.
  if (d.sending) return;
  const body = d.body.trim() + (d.sug ? `\n\n\`\`\`suggestion\n${d.code}\n\`\`\`` : '');
  let comment;
  if (SERVE) {
    d.sending = true;
    render();
    try {
      comment = await postComment(d.key, body);
    } catch (e) {
      d.error = T.postFail + e.message;
      d.sending = false;
      render();
      return;
    }
  } else {
    comment = { id: Date.now(), author: 'you', body, when: new Date().toLocaleString() };
  }
  (S.comments[d.key] ||= []).push(comment);
  S.draft = null;
  save();
  render();
}

// 把一条评论发到 GitHub，返回页面用的评论。失败时抛出带原因的错误。
// Post one comment to GitHub and return the comment for the page. On a failure, throw an error with the reason.
async function postComment(key, body) {
  const { file, side, line } = parseKey(key);
  const res = await fetch('/api/comments', { method: 'POST', headers: API_HEADERS, body: JSON.stringify({ path: file, line, side, body }) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return { id: data.id, author: data.author, body: data.body, when: T.justNow, url: data.url };
}

// 把一条本地评论发到 GitHub。成功后它从 pending 移到 comments；失败时在评论下面显示原因。
// Post one local comment to GitHub. On success it moves from pending to comments. On a failure, the reason shows below the comment.
async function publish(key, id) {
  const c = (S.pending[key] || []).find((x) => String(x.id) === String(id));
  // 这一条正在发时，再点一次不发第二条。
  // While this comment is being posted, another click does not post it again.
  const mark = `${key}#${id}`;
  if (!c || SENDING.has(mark)) return;
  SENDING.add(mark);
  render();
  try {
    (S.comments[key] ||= []).push(await postComment(key, c.body));
    S.posted.push(mark);
    S.pending[key] = S.pending[key].filter((x) => x !== c);
    if (!S.pending[key].length) delete S.pending[key];
  } catch (e) {
    c.error = T.postFail + e.message;
  } finally {
    SENDING.delete(mark);
  }
  save();
  render();
}

// 直接打开的页面（file://）和 serve 的页面（http://127.0.0.1）不共用 localStorage，所以本地评论用文件带过去。
// The page opened directly (file://) and the serve page (http://127.0.0.1) do not share localStorage, so the local comments move in a file.
function exportComments() {
  const blob = new Blob([JSON.stringify({ pr: KEY, comments: S.comments }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `epr-comments-${D.pr.repo}-${D.pr.number}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// 读导出的评论文件，加进 pending。评论不自动发出，审核人确认后再发。
// Read an exported comments file and add it to pending. The comments are not posted automatically. The reviewer posts them after a check.
async function importComments(file) {
  S.importError = '';
  try {
    const doc = JSON.parse(await file.text());
    if (doc.pr !== KEY || !doc.comments) throw new Error(T.importWrongPr);
    for (const [key, list] of Object.entries(doc.comments)) {
      const have = new Set([...(S.pending[key] || []).map((c) => String(c.id)), ...S.posted.filter((m) => m.startsWith(`${key}#`)).map((m) => m.slice(key.length + 1))]);
      for (const c of list) if (!have.has(String(c.id))) (S.pending[key] ||= []).push({ id: c.id, author: c.author, body: c.body, when: c.when });
    }
  } catch (e) {
    S.importError = T.importFail + e.message;
  }
  save();
  render();
}

// serve 时读出 PR 上已有的行评论。
// With serve, read the line comments that are already on the PR.
async function loadComments() {
  if (!SERVE) return;
  try {
    const list = await (await fetch('/api/comments', { headers: API_HEADERS })).json();
    for (const c of list) {
      // line 为空表示评论所在的行已经不在 diff 中，跳过。
      // An empty line means that the line of the comment is no longer in the diff. Skip it.
      if (!c.line) continue;
      (S.comments[c.side === 'LEFT' ? `${c.path}:L${c.line}` : `${c.path}:${c.line}`] ||= []).push({ id: c.id, author: c.author, body: c.body, when: new Date(c.createdAt).toLocaleString(), url: c.url });
    }
    render();
  } catch {}
}

// 把状态检查设为通过。请求失败时，下次重画页面时再试。
// Set the status check to success. If the request fails, try again at the next render.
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
// This handler dispatches the clicks on all elements with data-act.
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.dataset.act === 'viewed') return;
  const act = el.dataset.act;
  // 导入的错误提示只显示到下一次操作。
  // The import error shows only until the next action.
  S.importError = '';
  if (act === 'toggle') {
    // 按按钮现在的状态取反。有些项默认展开，S.open 中没有记录。
    // Flip the current state of the button. Some items are open by default and have no record in S.open.
    S.open[el.dataset.id] = el.getAttribute('aria-expanded') !== 'true';
    S.focus = S.open[el.dataset.id] ? el.dataset.id : null;
    save();
    render();
  // 跳到一项：展开这一项，然后滚过去。「已看」不变。
  // Jump to an item: expand the item, then scroll to it. "Viewed" does not change.
  } else if (act === 'jump') {
    const id = el.dataset.id;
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
    // Jump from "All changes" to the matching step.
    const id = el.dataset.flow;
    S.open[id] = true;
    showStep(id, Number(el.dataset.n));
    document.getElementById(`item-${id}`).scrollIntoView({ block: 'start' });
  }
  else if (act === 'finish') setDone(el.dataset.flow, true);
  else if (act === 'review-comment') {
    // 打开这一行的评论框，预填问题的文字。第 2 轮有更正时，用更正代替理由和修复建议。
    // Open the comment form of this line with the text of the issue. If round 2 has a correction, use it in place of the reason and the fix.
    const f = D.codereview.findings.find((x) => x.id === el.dataset.id);
    const c = f.critique && f.critique.correction;
    const body = c ? `**${f.title}**\n\n${c}` : `**${f.title}**\n\n${f.reason}\n\n**${T.cr.fix}**\n${f.fix}`;
    S.draft = { key: `${f.file}:${f.line}`, body, code: '', sug: false, focus: true };
    render();
  }
  else if (act === 'add') {
    S.draft = { key: el.dataset.key, body: '', code: '', sug: false, focus: true };
    render();
  } else if (act === 'sug') {
    S.draft.sug = !S.draft.sug;
    // 打开建议修改时，先填上这一行原来的代码
    // When "Suggest change" opens, fill in the current code of this line first.
    if (S.draft.sug) {
      S.draft.code = keyText(S.draft.key);
    }
    render();
  } else if (act === 'cancel') {
    S.draft = null;
    render();
  } else if (act === 'submit') submitDraft();
  else if (act === 'del') {
    const store = el.dataset.pending ? S.pending : S.comments;
    store[el.dataset.key] = store[el.dataset.key].filter((c) => String(c.id) !== el.dataset.id);
    save();
    render();
  } else if (act === 'publish') publish(el.dataset.key, el.dataset.id);
  else if (act === 'export') exportComments();
  else if (act === 'publish-all') {
    // 一条一条发，按评论的顺序。
    // Post the comments one by one, in order.
    (async () => {
      for (const [key, list] of Object.entries(S.pending)) {
        for (const c of [...list]) await publish(key, c.id);
      }
    })();
  }
});

// 调试器默认只显示现在的代码；打开后显示新增和删除。设置对所有审核页生效。
// By default the debugger shows only the current code. When on, it shows added and deleted lines. The setting applies to all review pages.
function diffOn() {
  try { return localStorage.getItem('epr:diff') === 'on'; } catch { return false; }
}

function setDiff(on) {
  try { localStorage.setItem('epr:diff', on ? 'on' : 'off'); } catch {}
  render();
}

// 自动换行默认开启。设置对所有审核页生效。
// Line wrap is on by default. The setting applies to all review pages.
function wrap() {
  try { return localStorage.getItem('epr:wrap') !== 'off'; } catch { return true; }
}

function setWrap(on) {
  try { localStorage.setItem('epr:wrap', on ? 'on' : 'off'); } catch {}
  if (on) delete document.documentElement.dataset.wrap;
  else document.documentElement.dataset.wrap = 'off';
}

// 外观设置对所有审核页生效，所以不放在某个 PR 的进度中
// The appearance setting applies to all review pages, so it is not in the progress of one PR.
function theme() {
  try { return localStorage.getItem('epr:theme') || 'auto'; } catch { return 'auto'; }
}

function setTheme(value) {
  try { localStorage.setItem('epr:theme', value); } catch {}
  // auto 时去掉 data-theme，CSS 按系统设置选择颜色
  // For auto, remove data-theme so that CSS selects the colors from the system setting.
  if (value === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = value;
}

// 勾选框和下拉框：外观、自动换行、显示改动和「已看」。
// Check boxes and the select: appearance, line wrap, show changes, and "Viewed".
document.addEventListener('change', (e) => {
  if (e.target.dataset.act === 'theme') setTheme(e.target.value);
  if (e.target.dataset.act === 'wrap') setWrap(e.target.checked);
  if (e.target.dataset.act === 'diff') setDiff(e.target.checked);
  if (e.target.dataset.act === 'viewed') setDone(e.target.dataset.id, e.target.checked);
  if (e.target.dataset.act === 'import' && e.target.files[0]) importComments(e.target.files[0]);
});

// 输入时只改数据，不重画页面，这样输入框不会失去焦点
// While typing, change only the data and do not render, so the text box keeps the focus.
document.addEventListener('input', (e) => {
  if (!S.draft) return;
  if (e.target.id === 'draft-body') S.draft.body = e.target.value;
  if (e.target.id === 'draft-code') S.draft.code = e.target.value;
  const btn = document.getElementById('draft-submit');
  if (btn) btn.disabled = (!S.draft.body.trim() && !S.draft.sug) || Boolean(S.draft.sending);
});

// 键盘单步。焦点在调试器中时，→ 和 j 走到下一步，← 和 k 回到上一步。焦点在输入框中时，按键用于输入，不单步。
// Keyboard stepping. With the focus in a debugger, → and j go to the next step, ← and k go back. With the focus in a text box, keys type text and do not step.
document.addEventListener('keydown', (e) => {
  const dbg = e.target.closest && e.target.closest('[data-dbg]');
  if (!dbg || /^(TEXTAREA|INPUT)$/.test(e.target.tagName)) return;
  const id = dbg.dataset.dbg;
  if (e.key === 'ArrowRight' || e.key === 'j') { e.preventDefault(); showStep(id, (S.pos[id] || 0) + 1); }
  if (e.key === 'ArrowLeft' || e.key === 'k') { e.preventDefault(); showStep(id, (S.pos[id] || 0) - 1); }
});

// 设置标题和语言，画出页面，然后读评论。
// Set the title and the language, draw the page, then read the comments.
document.title = `${T.tour} · ${D.pr.repo}#${D.pr.number}`;
document.documentElement.lang = D.htmlLang;
render();
loadComments();
