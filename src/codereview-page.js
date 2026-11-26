import { fixStep } from './build.js';
import { normalizeLang } from './language.js';

/**
 * 代码片段在问题所在行前后各显示这么多行。
 * The code snippet shows this many lines before and after the line of the issue.
 */
const SNIPPET = 3;

// 排序用的顺序：结论在前，严重程度在后。
// The sort order: first by verdict, then by severity.
const VERDICT_ORDER = { keep: 0, doubt: 1, reject: 2 };
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };

/**
 * 把 codereview.json 的两轮结果合成页面数据。没有结果时返回 null，结果过期时返回 { stale: true }。
 * Merge the two rounds in codereview.json into page data. Return null without results, and { stale: true } for old results.
 */
export function codeReviewPage(doc, meta, sources, flows) {
  if (!doc) return null;
  // 作者推了新 commit，或者 .env 换了语言并重新运行了 prepare，旧结果都不能用。
  // After a new commit, or after a new language in .env and a new prepare, the old results cannot be used.
  if (doc.headSha !== meta.headSha || normalizeLang(doc.lang) !== normalizeLang(meta.lang)) return { stale: true };

  // 同一个 id 有几个结论时，只用第一个。
  // If one id has more than one verdict, use only the first.
  const verdicts = new Map();
  for (const v of doc.critique.verdicts) if (!verdicts.has(v.id)) verdicts.set(v.id, v);
  const byPath = Object.fromEntries(meta.files.map((f) => [f.path, f]));

  // 第 1 轮给出重复的 id 时，后面的问题加后缀，例如 c1-2。页面按 id 找问题，所以 id 必须唯一。
  // If round 1 gives a duplicate id, later issues get a suffix such as c1-2. The page finds issues by id, so ids must be unique.
  const seen = new Map();
  const unique = doc.review.findings.map((f) => {
    const n = (seen.get(f.id) || 0) + 1;
    seen.set(f.id, n);
    return n === 1 ? f : { ...f, id: `${f.id}-${n}`, origId: f.id };
  });

  const findings = unique.map((f) => {
    // 结论只对应第一个使用这个 id 的问题。
    // A verdict matches only the first issue with that id.
    const critique = (!f.origId && verdicts.get(f.id)) || null;
    const lines = sources[f.file];
    // 不认识的结论按存疑处理。
    // An unknown verdict counts as doubt.
    const verdict = critique && VERDICT_ORDER[critique.verdict] !== undefined ? critique.verdict : 'doubt';
    const base = { ...f, verdict, critique, noVerdict: !critique, step: null };
    if (!lines) return { ...base, missingFile: true, lineFixed: false, snippet: [] };

    // 用 code 校正行号，方法和步骤的 anchor 相同。code 为空时不能校正。
    // Fix the line number with code, the same way as the anchor of a step. An empty code cannot fix it.
    const fixed = f.code.trim() ? fixStep({ start: f.line, end: f.line, line: f.line, anchor: f.code }, lines) : { missing: true };
    const line = fixed.missing ? f.line : fixed.line;
    const info = byPath[f.file];
    const added = new Set(info.added);
    const commentable = new Set(info.commentable);
    // 每一行是 [行号, 标记, 代码, 能否评论]。新文件的行全是新增，所以不标 +。
    // Each row is [line number, mark, code, can comment]. Every line of a new file is added, so it gets no +.
    const snippet = [];
    for (let n = Math.max(1, line - SNIPPET); n <= Math.min(lines.length, line + SNIPPET); n++) {
      snippet.push([n, added.has(n) && info.status !== 'added' ? '+' : ' ', lines[n - 1], commentable.has(n) ? 1 : 0]);
    }
    // 第一个覆盖这一行的步骤，用于「在调试器中看」。
    // The first step that covers this line, for "Show in debugger".
    let step = null;
    for (const flow of flows) {
      const n = flow.steps.findIndex((s) => s.file === f.file && s.start <= line && s.end >= line);
      if (n >= 0) {
        step = { flow: flow.id, n };
        break;
      }
    }
    return { ...base, line, lineFixed: !fixed.missing, missingFile: false, snippet, step };
  });

  findings.sort((a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  const count = (kind) => findings.filter((f) => f.verdict === kind).length;
  return {
    summary: doc.critique.summary,
    counts: { keep: count('keep'), doubt: count('doubt'), reject: count('reject') },
    hidden: doc.hidden,
    // 第 1 轮没有问题时，第 2 轮没有运行，也就没有第 2 轮的输入。
    // If round 1 has no issues, round 2 did not run, so there is no round 2 input.
    inputs: doc.review.findings.length ? ['codereview/round1-input.md', 'codereview/round2-input.md'] : ['codereview/round1-input.md'],
    findings,
  };
}
