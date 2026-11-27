import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHunks } from './diff.js';
import { langInfo, normalizeLang } from './language.js';
import { readCachedUi } from './translate.js';
import { codeReviewPage } from './codereview-page.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * 每一步在当前行前后显示这么多行代码。
 * Each step shows this many lines before and after its line range.
 */
const WINDOW = 8;

/**
 * anchor 出现多次、并且离 start 超过这么多行才找到时，报告为问题。
 * Report a problem when the anchor occurs more than once and is found more than this many lines from start.
 */
const MAX_MOVE = 10;

/**
 * 只有空行、import、括号或注释的行。新增块全是这种行时，不算漏掉。
 * A line that is only blank, import, brackets, or a comment. An added block of only these lines does not count as uncovered.
 */
const TRIVIAL = /^\s*($|(import|package|from\s+\S+\s+import)\b|[{}()[\];,]+\s*$|(\/\/|#|\/\*|\*))/;

// 指纹：sha1 的前 12 位。
// A fingerprint: the first 12 characters of the sha1.
const hash = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);

/**
 * 用 anchor 校正行号。AI 给的行号偏了时，在附近找 anchor 所在的行。
 * Fix the line numbers with the anchor. If the line number from the AI is wrong, find the anchor line near it.
 */
export function fixStep(step, lines) {
  const anchor = step.anchor.trim();
  // span 是范围的行数减 1。at(n) 检查第 n 行有没有 anchor。
  // span is the number of lines in the range minus 1. at(n) checks if line n contains the anchor.
  const span = Math.max(0, step.end - step.start);
  const at = (n) => n >= 1 && n <= lines.length && lines[n - 1].includes(anchor);
  // line 记的是相对 start 的位置，校正 start 时一起移动
  // line keeps the same offset from start, so line moves together with start.
  const off = Math.min(Math.max((step.line ?? step.start) - step.start, 0), span);
  if (!anchor || at(step.start)) return { ...step, end: Math.min(step.start + span, lines.length), line: step.start + off };

  // 从 start 向两边找最近的 anchor
  // Search in both directions from start for the nearest anchor.
  for (let d = 1; d < lines.length; d++) {
    for (const n of [step.start - d, step.start + d]) {
      if (at(n)) return { ...step, start: n, end: Math.min(n + span, lines.length), line: n + off, moved: n - step.start };
    }
  }
  return { ...step, missing: true };
}

/**
 * 把新增块按空行分段。新文件整个是一个新增块，不分段的话覆盖检查没有意义。
 * Split an added block at blank lines. A new file is one large added block. Without the split, the coverage check is not useful.
 */
function paragraphs(block, lines) {
  const out = [];
  let cur = null;
  for (let n = block.start; n <= block.end; n++) {
    // 空行结束当前段
    // A blank line ends the current paragraph.
    if (!(lines[n - 1] || '').trim()) {
      cur = null;
      continue;
    }
    if (!cur) out.push((cur = { start: n, end: n }));
    cur.end = n;
  }
  return out;
}

/**
 * 覆盖检查：detail 和 entry 文件中不在任何一步中的新增段和删除，以及没有检查的文件。kind 是 added、deleted、unreadable 或 nopatch。
 * Coverage check: find the added paragraphs and deletions in detail and entry files that are in no step, and the files that were not checked. kind is added, deleted, unreadable, or nopatch.
 */
export function coverage(files, flows, sources) {
  // ranges 是每个文件中各步骤的行范围。
  // ranges holds the line ranges of the steps for each file.
  const ranges = {};
  for (const f of flows) {
    for (const s of f.steps) (ranges[s.file] ||= []).push([s.start, s.end]);
  }
  const uncovered = [];
  for (const file of files) {
    if (!['detail', 'entry'].includes(file.tier) || file.status === 'removed') continue;
    const lines = sources[file.path];
    const removed = file.removed || [];
    // 读不到 head 上的内容时，不能检查这个文件，所以不能算通过。
    // Without the content at head, the file cannot be checked, so it cannot pass.
    if (!lines) {
      uncovered.push({ path: file.path, kind: 'unreadable' });
      continue;
    }
    // 有增减但没有新增块和删除行时，GitHub 没有返回 patch（diff 太大）。
    // Changes without added blocks or deleted lines mean that GitHub did not return the patch (the diff is too large).
    if (file.additions + file.deletions > 0 && !file.blocks.length && !removed.length) {
      uncovered.push({ path: file.path, kind: 'nopatch' });
      continue;
    }
    const hits = (start, end) => (ranges[file.path] || []).some(([a, z]) => a <= end && z >= start);
    for (const b of file.blocks.flatMap((x) => paragraphs(x, lines))) {
      // trivial 表示这一段只有空行、import、括号或注释。
      // trivial means the paragraph has only blank, import, bracket, or comment lines.
      const trivial = lines.slice(b.start - 1, b.end).every((t) => TRIVIAL.test(t));
      if (!hits(b.start, b.end) && !trivial) uncovered.push({ path: file.path, start: b.start, end: b.end, kind: 'added' });
    }
    // 连续删除的行有相同的 before。删除的位置在 before - 1 和 before 两行之间，步骤的范围碰到其中一行就算覆盖。
    // Consecutive deleted lines share one before value. The deletion is between line before - 1 and line before. A step that touches one of these lines covers it.
    const groups = {};
    for (const r of removed) (groups[r.before] ||= []).push([r.old, r.text]);
    for (const [key, rows] of Object.entries(groups)) {
      const before = Number(key);
      const trivial = rows.every(([, t]) => TRIVIAL.test(t));
      if (!hits(before - 1, before) && !trivial) uncovered.push({ path: file.path, start: before, end: before, kind: 'deleted', lines: rows });
    }
  }
  return uncovered;
}

/**
 * 读取上下文包和 flows.json，算出审核页要用的全部数据。
 * Read the context package and flows.json, and calculate all data for the review page.
 */
export function buildPage(dir, flowsDoc) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'pr.json'), 'utf8'));
  const sources = {};
  for (const f of meta.files) {
    const p = path.join(dir, 'src', f.path);
    if (fs.existsSync(p)) sources[f.path] = fs.readFileSync(p, 'utf8').split('\n');
  }
  const byPath = Object.fromEntries(meta.files.map((f) => [f.path, f]));

  const problems = [];
  const flows = flowsDoc.flows.map((flow) => ({
    ...flow,
    steps: flow.steps.map((step, i) => {
      const lines = sources[step.file];
      if (!lines) {
        problems.push(`${flow.id} 第 ${i + 1} 步：PR 中没有文件 ${step.file}`);
        return { ...step, missing: true };
      }
      const fixed = fixStep(step, lines);
      if (fixed.missing) problems.push(`${flow.id} 第 ${i + 1} 步：${step.file} 中找不到 anchor「${step.anchor}」`);
      // anchor 出现多次又离得远时，最近的一处不一定是 AI 指的那一处。保留这一步，但要求检查。
      // When the anchor occurs more than once and the nearest match is far, that match may not be the line the AI meant. Keep the step, but ask for a check.
      const count = lines.filter((t) => t.includes(step.anchor.trim())).length;
      if (count > 1 && Math.abs(fixed.moved || 0) > MAX_MOVE) {
        problems.push(`${flow.id} 第 ${i + 1} 步：anchor「${step.anchor}」在 ${step.file} 中出现 ${count} 次，最近的一处在第 ${fixed.start} 行，离 start（${step.start}）${Math.abs(fixed.moved)} 行。请检查 start、end 和 anchor。`);
      }
      // 指纹只取决于文件名和这几行代码。作者推了新 commit 后，页面用它判断哪一步的代码变了。
      // The fingerprint depends only on the file name and these lines. After a new commit, the page uses it to find the steps whose code changed.
      return { ...fixed, fp: hash(`${step.file}\n${lines.slice(fixed.start - 1, fixed.end).join('\n')}`) };
    }).filter((s) => !s.missing),
  })).map((flow) => ({ ...flow, fp: hash(flow.steps.map((s) => s.fp).join(',')) }));

  // 只带上每一步前后的代码行，审核页不需要整个文件
  // Include only the lines around each step. The review page does not need the full file.
  const files = {};
  for (const flow of flows) {
    for (const s of flow.steps) {
      const info = byPath[s.file];
      const lines = sources[s.file];
      const added = new Set(info.added);
      const commentable = new Set(info.commentable);
      const out = (files[s.file] ||= {
        isNew: info.status === 'added', additions: info.additions, deletions: info.deletions, lines: {}, removed: {},
      });
      const from = Math.max(1, s.start - WINDOW), to = Math.min(lines.length, s.end + WINDOW);
      // 删除的行按它后面那一行归组；文件末尾删除的行归到最后一行之后
      // Group each deleted line under the line that follows it. Deleted lines at the end of the file go after the last line.
      for (const r of info.removed || []) {
        if (r.before >= from && r.before <= to + 1) (out.removed[r.before] ||= {})[r.old] = r.text;
      }
      // 每一行是 [标记, 代码, 能否评论]。+ 表示新增行。新文件的行全是新增，所以不标 +。
      // Each line is [mark, code, can comment]. + marks an added line. Every line of a new file is added, so it gets no +.
      for (let n = Math.max(1, s.start - WINDOW); n <= Math.min(lines.length, s.end + WINDOW); n++) {
        out.lines[n] = [added.has(n) && !out.isNew ? '+' : ' ', lines[n - 1], commentable.has(n) ? 1 : 0];
      }
    }
  }

  // 新增段带上 head 上的代码；删除带的是旧文件的行；没有检查的文件没有代码。
  // An added paragraph gets its code at head. A deletion already has its old-file lines. A file that was not checked has no code.
  const uncovered = coverage(meta.files, flows, sources).map((b) => ({
    ...b,
    lines: b.kind === 'added' ? sources[b.path].slice(b.start - 1, b.end).map((t, i) => [b.start + i, t]) : b.lines || [],
  }));

  // 略看、测试和没覆盖的段没有步骤，用对应文件的 patch 算指纹
  // Skim files, tests, and uncovered paragraphs have no steps. Their fingerprints come from the patches of their files.
  const patches = (pred) => hash(meta.files.filter(pred).map((f) => `${f.path}\n${f.patch}`).join('\n'));
  const itemFps = {
    _skim: patches((f) => f.tier === 'skim'),
    _checks: patches((f) => ['test', 'auto'].includes(f.tier)),
    _uncovered: hash(JSON.stringify(uncovered)),
  };

  // 改动对照：detail 和 entry 文件的每个改动块，标出它属于哪些步骤
  // All changes: for each hunk of a detail or entry file, find the steps that it belongs to.
  const hunks = meta.files.filter((f) => ['detail', 'entry'].includes(f.tier) && f.patch).map((f) => ({
    path: f.path,
    hunks: parseHunks(f.patch).map((h) => {
      // lo 和 hi 是这个改动块在新文件中的行号范围。
      // lo and hi are the new-file line range of this hunk.
      const nos = h.rows.map((r) => r[2]).filter((n) => n !== null);
      const lo = Math.min(...nos), hi = Math.max(...nos);
      const steps = [];
      for (const flow of flows) {
        flow.steps.forEach((s, n) => { if (s.file === f.path && s.start <= hi && s.end >= lo) steps.push({ flow: flow.id, n, title: flow.title }); });
      }
      return { ...h, steps };
    }),
  }));
  itemFps._diff = patches((f) => ['detail', 'entry'].includes(f.tier));

  // 列出一个级别中没有删除的文件。
  // List the files of one tier that are not deleted.
  // 代码审查的结果。没有 codereview.json 时为 null。
  // The code review results. null when there is no codereview.json.
  const reviewFile = path.join(dir, 'codereview.json');
  const reviewDoc = fs.existsSync(reviewFile) ? JSON.parse(fs.readFileSync(reviewFile, 'utf8')) : null;

  const list = (tier) => meta.files.filter((f) => f.tier === tier && f.status !== 'removed')
    .map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions }));

  return {
    page: {
      lang: normalizeLang(meta.lang),
      htmlLang: langInfo(meta.lang).html,
      // 界面文字的翻译。zh_CN、en_US 和没有翻译的语言为 null。
      // The interface translation. null for zh_CN, en_US, and languages without a translation.
      uiText: readCachedUi(normalizeLang(meta.lang), path.join(path.dirname(dir), '_ui')),
      pr: {
        owner: meta.owner, repo: meta.repo, number: meta.number, url: meta.url, state: meta.state,
        title: meta.title, author: meta.author, headRef: meta.headRef, baseRef: meta.baseRef,
        headSha: meta.headSha, fileCount: meta.files.length,
      },
      terms: flowsDoc.terms,
      actors: flowsDoc.actors,
      map: flowsDoc.map,
      flows,
      skim: flowsDoc.skim,
      tests: list('test'),
      auto: list('auto'),
      removed: meta.files.filter((f) => f.status === 'removed').map((f) => ({ path: f.path, deletions: f.deletions })),
      uncovered,
      files,
      itemFps,
      hunks,
      codereview: codeReviewPage(reviewDoc, meta, sources, flows),
    },
    problems,
  };
}

// 读 template/ 下的一个文件。
// Read one file in template/.
const read = (name) => fs.readFileSync(path.join(ROOT, 'template', name), 'utf8');

/**
 * 把数据、样式和脚本放进模板，返回单个 HTML 文件。
 * Put the data, styles, and scripts into the template. Return one HTML file.
 */
export function renderHtml(page, mode = {}) {
  const { uiText, ...rest } = page;
  const data = JSON.stringify({ ...rest, mode }).replace(/</g, '\\u003c');
  // 界面翻译是 JS 代码，不能放进 JSON，所以单独放在 i18n.js 前面的 <script> 中。
  // The interface translation is JS code and cannot go in the JSON, so it goes in its own <script> before i18n.js.
  const ui = uiText ? `<script>\nconst UI_T = ${uiText.replace(/<\/script/gi, '<\\/script')};\n</script>\n` : '';
  // 用函数替换，避免数据中的 $& 之类被当成替换模式
  // A function as the replacement prevents $& and similar text in the data from acting as a replacement pattern.
  return read('review.html')
    .replace('/*__DATA__*/null', () => data)
    .replace('<script src="i18n.js"></script>', (tag) => ui + tag)
    .replace('<link rel="stylesheet" href="review.css">', () => `<style>\n${read('review.css')}</style>`)
    // 脚本中的 </script 会提前结束 <script>，所以转义
    // </script in a script ends the <script> too early, so escape it.
    .replace(/<script src="([\w.]+)"><\/script>/g, (_, name) => `<script>\n${read(name).replace(/<\/script/gi, '<\\/script')}</script>`);
}
