import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { obj, str } from './schema.js';
import { LANGUAGES, normalizeLang } from './language.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const int = { type: 'integer' };
const oneOf = (...values) => ({ type: 'string', enum: values });

/**
 * 第 1 轮的输出格式：问题列表。
 * The output format of round 1: the list of issues.
 */
export const REVIEW_SCHEMA = obj({
  findings: {
    type: 'array',
    items: obj({
      id: str,
      file: str,
      line: int,
      code: str,
      severity: oneOf('high', 'medium', 'low'),
      category: oneOf('bug', 'concurrency', 'null-error', 'resource-perf', 'pattern', 'naming', 'maintainability', 'security', 'architecture', 'breaking'),
      title: str,
      reason: str,
      fix: str,
      thoughts: str,
    }),
  },
});

/**
 * 第 2 轮的输出格式：每个问题的结论和一段总结。
 * The output format of round 2: a verdict for each issue and a summary.
 */
export const CRITIQUE_SCHEMA = obj({
  verdicts: {
    type: 'array',
    items: obj({
      id: str,
      real: oneOf('yes', 'no', 'unsure'),
      accurate: oneOf('yes', 'partly', 'no'),
      worth: oneOf('yes', 'no'),
      verdict: oneOf('keep', 'doubt', 'reject'),
      reason: str,
      correction: str,
    }),
  },
  summary: str,
});

// 每一轮附在 prompt 后面的格式说明。第 1 轮的说明不能提到第 2 轮。
// The format notes after the prompt of each round. The notes of round 1 must not mention round 2.
const FORMAT = {
  zh: {
    1: `# 输出格式

只输出一个 JSON 对象，不输出其他文字。JSON 的格式由 schema 规定。
- findings 中每一项是一个问题。没有问题时，findings 是空数组。
- id 用 c1、c2、c3 这样的编号。
- file 是文件在仓库中的路径。line 是 head 上的行号，也就是下面代码中的行号。
- code 写 line 那一行的原文，去掉行首空格。
- severity：high 表示会导致生产环境出错；medium 表示在某些条件下出错；low 表示代码质量问题。
- category 选一个最接近的类别：bug（Bug 和边界情况）、concurrency（线程安全与竞态条件）、null-error（空值安全与错误处理）、resource-perf（资源泄漏或性能问题）、pattern（既有模式）、naming（命名规范）、maintainability（可维护性）、security（安全漏洞）、architecture（架构）、breaking（破坏性变更）。
- reason 写理由。fix 写修复建议。
- thoughts 写这些字段放不下的想法。没有时写空字符串。
- 全部文字用简体中文写。

# 代码变更`,
    2: `# 输出格式

只输出一个 JSON 对象，不输出其他文字。JSON 的格式由 schema 规定。
- verdicts 中每一项对应上面的一个问题，用 id 对应。每个问题都要有一项。
- real：yes 表示真会在生产环境中导致 bug；no 表示不会；unsure 表示不能确定。
- accurate：技术解释准确时写 yes，部分准确时写 partly，不准确时写 no。
- worth：修复能带来实际价值时写 yes，否则写 no。
- verdict：keep 表示问题成立；doubt 表示存疑；reject 表示不成立。
- reason 写理由。指出幻觉式的内容或过度设计。
- correction：理由或修复建议不准确时，写出更正后的内容。没有时写空字符串。
- summary 用一段话总结整份审查。
- 只判断上面的问题，不补充新问题。
- 全部文字用简体中文写。`,
  },
  en: {
    1: `# Output format

Output only one JSON object and no other text. The schema sets the JSON format.
- Each item in findings is one issue. If there are no issues, findings is an empty array.
- id uses numbers such as c1, c2, c3.
- file is the path of the file in the repository. line is the head line number, which is the line number in the code below.
- code is the text of that line, without the leading spaces.
- severity: high means it causes an error in production. medium means it causes an error under some conditions. low means a code quality problem.
- category is the nearest category: bug (bugs and edge cases), concurrency (thread safety and race conditions), null-error (null safety and error handling), resource-perf (resource leaks or performance), pattern (existing patterns), naming (naming conventions), maintainability, security (security vulnerabilities), architecture, breaking (breaking changes).
- reason gives the reason. fix gives the fix suggestion.
- thoughts holds any thoughts that do not fit in these fields. If there are none, use an empty string.
- Write all text in English.

# Code changes`,
    2: `# Output format

Output only one JSON object and no other text. The schema sets the JSON format.
- Each item in verdicts matches one issue above by id. Every issue must have one item.
- real: yes means it will cause a bug in production. no means it will not. unsure means you cannot tell.
- accurate: yes if the technical explanation is accurate, partly if it is partly accurate, no if it is not accurate.
- worth: yes if a fix gives real value, otherwise no.
- verdict: keep means the issue is valid. doubt means it is uncertain. reject means it is not valid.
- reason gives the reason. Point out hallucinated content or over-engineering.
- correction: if the reason or the fix suggestion is not accurate, write the corrected text. Otherwise use an empty string.
- summary is one paragraph about the full review.
- Judge only the issues above. Do not add new issues.
- Write all text in English.`,
  },
};

// 去掉的段落换成这句说明。
// A removed section becomes this note.
const HIDDEN_NOTE = {
  zh: '这个文件的改动没有提供给本次审查。',
  en: 'The changes of this file are not part of this review.',
};

const fileOf = (lang) => LANGUAGES[normalizeLang(lang)].file;

/**
 * 读一轮的 prompt。round 是 1 或 2。
 * Read the prompt of one round. round is 1 or 2.
 */
export function readPrompt(round, lang) {
  return fs.readFileSync(path.join(ROOT, 'prompts', `code-review-${round}.${fileOf(lang)}.md`), 'utf8');
}

/**
 * 去掉 context.md 中含有第二段 prompt 的文件段落，返回新的文字和去掉的文件。
 * Remove the file sections of context.md that contain the second prompt. Return the new text and the removed files.
 */
export function hidePrompt(contextText, prompt2, lang = 'zh_CN') {
  // 只用 8 个字符以上的行比较，避免短行误判。
  // Compare only lines with 8 or more characters, so that short lines do not match by chance.
  const marks = prompt2.split('\n').map((l) => l.trim()).filter((l) => l.length >= 8);
  // 文件段落从 "## " 行开始，到下一个 "# " 或 "## " 行之前结束。
  // A file section starts at a "## " line and ends before the next "# " or "## " line.
  const parts = contextText.split(/^(?=#{1,2} )/m);
  const hidden = [];
  const out = parts.map((part) => {
    if (!part.startsWith('## ') || !marks.some((m) => part.includes(m))) return part;
    const file = part.slice(3, part.indexOf('\n') < 0 ? undefined : part.indexOf('\n')).replace(/(（[^）]*）| \([^)]*\))$/, '').trim();
    hidden.push(file);
    return `## ${file}\n\n${HIDDEN_NOTE[fileOf(lang)]}\n\n`;
  });
  return { text: out.join(''), hidden };
}

/**
 * 第 1 轮的消息：第一段 prompt、格式说明、代码变更。
 * The message of round 1: the first prompt, the format notes, and the code changes.
 */
export function round1Message(prompt1, contextText, lang) {
  return `${prompt1.trim()}\n\n${FORMAT[fileOf(lang)][1]}\n\n${contextText}`;
}

/**
 * 第 2 轮的消息：第二段 prompt 和格式说明。
 * The message of round 2: the second prompt and the format notes.
 */
export function round2Message(prompt2, lang) {
  return `${prompt2.trim()}\n\n${FORMAT[fileOf(lang)][2]}`;
}
