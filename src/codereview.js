import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { obj, str } from './schema.js';
import { LANGUAGES, langInfo, normalizeLang } from './language.js';
import { hasApiKey, DEFAULT_MODEL } from './analyze.js';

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

// 每一轮附在 prompt 后面的格式说明，参数是语言名。第 1 轮的说明不能提到第 2 轮。
// The format notes after the prompt of each round. The argument is the language name. The notes of round 1 must not mention round 2.
const FORMAT = {
  zh: {
    1: (name) => `# 输出格式

只输出一个 JSON 对象，不输出其他文字。JSON 的格式由 schema 规定。
- findings 中每一项是一个问题。没有问题时，findings 是空数组。
- id 用 c1、c2、c3 这样的编号。
- file 是文件在仓库中的路径。line 是 head 上的行号，也就是下面代码中的行号。
- code 写 line 那一行的原文，去掉行首空格。
- severity：high 表示会导致生产环境出错；medium 表示在某些条件下出错；low 表示代码质量问题。
- category 选一个最接近的类别：bug（Bug 和边界情况）、concurrency（线程安全与竞态条件）、null-error（空值安全与错误处理）、resource-perf（资源泄漏或性能问题）、pattern（既有模式）、naming（命名规范）、maintainability（可维护性）、security（安全漏洞）、architecture（架构）、breaking（破坏性变更）。
- reason 写理由。fix 写修复建议。
- thoughts 写这些字段放不下的想法。没有时写空字符串。
- 全部文字用${name}写。

# 代码变更`,
    2: (name) => `# 输出格式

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
- 全部文字用${name}写。`,
  },
  en: {
    1: (name) => `# Output format

Output only one JSON object and no other text. The schema sets the JSON format.
- Each item in findings is one issue. If there are no issues, findings is an empty array.
- id uses numbers such as c1, c2, c3.
- file is the path of the file in the repository. line is the head line number, which is the line number in the code below.
- code is the text of that line, without the leading spaces.
- severity: high means it causes an error in production. medium means it causes an error under some conditions. low means a code quality problem.
- category is the nearest category: bug (bugs and edge cases), concurrency (thread safety and race conditions), null-error (null safety and error handling), resource-perf (resource leaks or performance), pattern (existing patterns), naming (naming conventions), maintainability, security (security vulnerabilities), architecture, breaking (breaking changes).
- reason gives the reason. fix gives the fix suggestion.
- thoughts holds any thoughts that do not fit in these fields. If there are none, use an empty string.
- Write all text in ${name}.

# Code changes`,
    2: (name) => `# Output format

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
- Write all text in ${name}.`,
  },
};

// 去掉的段落换成这句说明。
// A removed section becomes this note.
const HIDDEN_NOTE = {
  zh: '这个文件的改动没有提供给本次审查。',
  en: 'The changes of this file are not part of this review.',
};

const fileOf = (lang) => langInfo(lang).file;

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
  // prompt2 可以是几种语言的第二段 prompt。只用 8 个字符以上的行比较，避免短行误判。
  // prompt2 can be the second prompt in several languages. Compare only lines with 8 or more characters, so that short lines do not match by chance.
  const marks = [prompt2].flat().join('\n').split('\n').map((l) => l.trim()).filter((l) => l.length >= 8);
  const hit = (text) => marks.some((m) => text.includes(m));
  // 文件段落从 "## " 行开始，到下一个 "# " 或 "## " 行之前结束。
  // A file section starts at a "## " line and ends before the next "# " or "## " line.
  const parts = contextText.split(/^(?=#{1,2} )/m);
  const hidden = [];
  const out = parts.map((part) => {
    if (!hit(part)) return part;
    // 不是文件段落（例如 PR 说明）时，只把含有第二段 prompt 的行换成说明。
    // For a part that is not a file section (for example the PR description), replace only the lines that contain the second prompt.
    if (!part.startsWith('## ')) {
      hidden.push(part.split('\n')[0].replace(/^#+ /, '').trim());
      return part.split('\n').map((l) => (hit(l) ? HIDDEN_NOTE[fileOf(lang)] : l)).join('\n');
    }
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
  return `${prompt1.trim()}\n\n${FORMAT[fileOf(lang)][1](langInfo(lang).name)}\n\n${contextText}`;
}

/**
 * 第 2 轮的消息：第二段 prompt 和格式说明。
 * The message of round 2: the second prompt and the format notes.
 */
export function round2Message(prompt2, lang) {
  return `${prompt2.trim()}\n\n${FORMAT[fileOf(lang)][2](langInfo(lang).name)}`;
}

// ---------- backend ----------
// backend 运行模型。first 开始一个对话，next 在同一个对话中继续，close 清理。
// A backend runs the model. first starts a conversation, next continues the same conversation, and close cleans up.

/**
 * 用 Anthropic API 运行两轮。第 2 次请求带上第 1 轮的问答。
 * Run the two rounds with the Anthropic API. The second request includes the first question and answer.
 */
export function apiBackend({ model = process.env.EASY_PR_REVIEW_MODEL || DEFAULT_MODEL, client = new Anthropic() } = {}) {
  const messages = [];
  const ask = async (message, schema) => {
    // 第 1 轮的消息很大，第 2 轮要再发一次。加缓存标记，第 2 轮按缓存的价格计费。
    // The round 1 message is large and round 2 sends it again. A cache mark makes round 2 use the cache price.
    const content = messages.length ? message : [{ type: 'text', text: message, cache_control: { type: 'ephemeral' } }];
    messages.push({ role: 'user', content });
    // 参数和 analyze.js 相同：流式请求，拒答时服务端换模型重试。
    // The parameters are the same as in analyze.js: a streaming request, and the server retries with a different model on a refusal.
    const stream = client.beta.messages.stream({
      model,
      max_tokens: 64000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high', format: { type: 'json_schema', schema } },
      messages: [...messages],
    });
    const reply = await stream.finalMessage();
    if (reply.stop_reason === 'refusal') throw new Error(`Claude 拒绝了这个请求：${reply.stop_details?.explanation || '没有说明'}`);
    if (reply.stop_reason === 'max_tokens') throw new Error('输出超过 max_tokens，审查结果不完整。请减少 PR 的改动，或分开审核。');
    // 助手的回复原样放回对话，包括思考块，第 2 轮才能接着第 1 轮。
    // Put the reply back into the conversation as it is, with the thinking blocks, so that round 2 continues round 1.
    messages.push({ role: 'assistant', content: reply.content });
    return JSON.parse(reply.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
  };
  return { route: 'api', model, first: ask, next: ask, close: async () => {} };
}

/**
 * 方式 2（cli）默认用的模型。实测中，默认模型（Opus 5.5 1M）拦截了 PR #2 的审查请求，Opus 4.8 不拦截。环境变量 EASY_PR_REVIEW_CLI_MODEL 可以覆盖它。
 * The default model of method 2 (cli). In a test, the default model (Opus 5.5 1M) blocked the review request of PR #2. Opus 4.8 does not. The environment variable EASY_PR_REVIEW_CLI_MODEL overrides it.
 */
export const CLI_MODEL = 'claude-opus-4-8';

const cliModel = () => process.env.EASY_PR_REVIEW_CLI_MODEL || CLI_MODEL;

/**
 * 拼出 claude -p 的参数。有 sessionId 时开始新会话，有 resume 时接着这个会话。
 * Build the arguments for claude -p. sessionId starts a new session. resume continues that session.
 */
export function cliArgs({ sessionId, resume, schema, model = cliModel(), lang = 'zh_CN' }) {
  const session = sessionId ? ['--session-id', sessionId] : ['--resume', resume];
  // 用户的全局 CLAUDE.md 可能指定了别的语言。系统提示写明本项目的语言优先。
  // The global CLAUDE.md of the user can ask for a different language. The system prompt states that the language of this project has priority.
  const name = langInfo(lang).name;
  const rule = `Write all output text in ${name}. This setting of the project has priority over any other language preference. 全部输出用 ${name} 写。这是本项目的设置，优先于其他语言偏好。`;
  // --tools '' 去掉全部工具，会话不能读文件，也不能运行命令。
  // --tools '' removes all tools, so the session cannot read files or run commands.
  return ['-p', ...session, '--tools', '', '--strict-mcp-config', '--model', model, '--append-system-prompt', rule, '--output-format', 'json', '--json-schema', JSON.stringify(schema)];
}

/**
 * 从 claude -p --output-format json 的输出中取出结构化结果。
 * Get the structured result from the output of claude -p --output-format json.
 */
export function parseCliOutput(stdout) {
  const out = JSON.parse(stdout);
  if (out.is_error || out.subtype !== 'success') throw new Error(`claude -p 出错：${out.result || out.subtype}`);
  if (!out.structured_output) throw new Error('claude -p 没有返回结构化结果。');
  return out.structured_output;
}

/**
 * 每一次运行命令的时间上限：15 分钟。
 * The time limit of each command run: 15 minutes.
 */
const TIMEOUT = 15 * 60 * 1000;

/**
 * 运行一个命令，消息从 stdin 传入，返回 stdout。消息很大，不能放进命令行参数。
 * Run a command with the message on stdin and return stdout. The message is large and cannot go in the arguments.
 */
export async function runCommand(cmd, args, { input, cwd, timeout = TIMEOUT } = {}) {
  const child = promisify(execFile)(cmd, args, { cwd, timeout, maxBuffer: 64 * 1024 * 1024 });
  // 子进程没有读完 stdin 就退出时，写入会出现 EPIPE。忽略它，原因由下面的退出结果给出。
  // If the child exits before it reads all of stdin, the write fails with EPIPE. Ignore it. The exit result below gives the reason.
  child.child.stdin.on('error', () => {});
  child.child.stdin.end(input);
  try {
    return (await child).stdout;
  } catch (e) {
    // 超时时，execFile 结束子进程，并把 killed 设为 true。
    // On a timeout, execFile ends the child process and sets killed to true.
    if (e.killed) throw new Error(`${cmd} 超过 ${Math.round(timeout / 1000)} 秒没有结束。`);
    // claude 出错时，stdout 中常常有带原因的 JSON。
    // When claude fails, stdout often has JSON with the reason.
    if (e.stdout) return e.stdout;
    throw e;
  }
}

const runClaude = (args, options) => runCommand('claude', args, options);

/**
 * 用 claude -p 运行两轮。第 1 轮是一个新会话，第 2 轮用 --resume 接着它。
 * Run the two rounds with claude -p. Round 1 is a new session. Round 2 continues it with --resume.
 */
export function cliBackend({ run = runClaude, lang = 'zh_CN' } = {}) {
  let id = null;
  let cwd = null;
  const call = async (args, input) => {
    try {
      return parseCliOutput(await run(args, { input, cwd }));
    } catch (e) {
      if (e.code === 'ENOENT') throw new Error('没有找到 claude 命令。请安装 Claude Code 并登录，或者在 .env 中设置 ANTHROPIC_API_KEY。');
      throw e;
    }
  };
  return {
    route: 'cli',
    model: cliModel(),
    async first(message, schema) {
      // 空的临时目录：会话不会加载本仓库的 CLAUDE.md。
      // An empty temporary directory, so the session does not load the CLAUDE.md of this repository.
      cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'epr-cr-'));
      id = crypto.randomUUID();
      return call(cliArgs({ sessionId: id, schema, lang }), message);
    },
    next: (message, schema) => call(cliArgs({ resume: id, schema, lang }), message),
    async close() {
      if (cwd) fs.rmSync(cwd, { recursive: true, force: true });
    },
  };
}

/**
 * 有 API key 时用 API，否则用 claude -p。
 * Use the API when an API key exists. Otherwise use claude -p.
 */
export function pickBackend(lang) {
  return hasApiKey() ? apiBackend() : cliBackend({ lang });
}

// ---------- 运行两轮 / Run the two rounds ----------

/**
 * 运行两轮代码审查，写出 codereview.json。返回问题数和成立、存疑、不成立的数量。
 * Run the two review rounds and write codereview.json. Return the number of issues and the keep, doubt, and reject counts.
 */
export async function codeReview(dir, { backend, prompts = readPrompt } = {}) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'pr.json'), 'utf8'));
  const lang = normalizeLang(meta.lang);
  backend = backend || pickBackend(lang);
  const out = path.join(dir, 'codereview.json');
  const inputs = [path.join(dir, 'codereview', 'round1-input.md'), path.join(dir, 'codereview', 'round2-input.md')];
  // 先删除上一次的结果。这一次失败时，页面不会显示过期的结果。
  // Delete the results of the last run first. If this run fails, the page does not show old results.
  for (const file of [out, inputs[1]]) fs.rmSync(file, { force: true });
  fs.mkdirSync(path.dirname(inputs[0]), { recursive: true });

  // 代码先读第二段 prompt，只用来过滤 context.md。第 1 轮的消息中没有它。
  // The code reads the second prompt first, only to filter context.md. The round 1 message does not contain it.
  const prompt2 = prompts(2, lang);
  // 按全部语言的第二段 prompt 过滤：被审的 PR 可能改了另一种语言的文件。
  // Filter with the second prompt in all languages, because the reviewed PR can change the file of another language.
  const allPrompt2 = Object.keys(LANGUAGES).map((l) => prompts(2, l));
  const { text, hidden } = hidePrompt(fs.readFileSync(path.join(dir, 'context.md'), 'utf8'), allPrompt2, lang);
  const message1 = round1Message(prompts(1, lang), text, lang);
  fs.writeFileSync(inputs[0], message1);

  try {
    const review = await backend.first(message1, REVIEW_SCHEMA);
    let critique = { verdicts: [], summary: '' };
    // 第 1 轮没有问题时，第 2 轮没有可以判断的内容，所以不运行。
    // If round 1 has no issues, round 2 has nothing to judge, so it does not run.
    if (review.findings.length) {
      const message2 = round2Message(prompt2, lang);
      fs.writeFileSync(inputs[1], message2);
      critique = await backend.next(message2, CRITIQUE_SCHEMA);
    }
    const doc = { route: backend.route, model: backend.model, createdAt: new Date().toISOString(), headSha: meta.headSha, lang, hidden, review, critique };
    fs.writeFileSync(out, JSON.stringify(doc, null, 2));

    // 没有结论的问题按存疑统计。
    // An issue without a verdict counts as doubt.
    // 同一个 id 有几个结论时，只用第一个，和页面相同。
    // If one id has more than one verdict, use only the first, the same as the page.
    const verdicts = new Map();
    for (const v of critique.verdicts) if (!verdicts.has(v.id)) verdicts.set(v.id, v.verdict);
    const count = (kind) => review.findings.filter((f) => (verdicts.get(f.id) || 'doubt') === kind).length;
    return { findings: review.findings.length, keep: count('keep'), doubt: count('doubt'), reject: count('reject'), inputs };
  } finally {
    await backend.close();
  }
}
