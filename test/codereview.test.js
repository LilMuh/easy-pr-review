import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codeReviewPage } from '../src/codereview-page.js';
import { REVIEW_SCHEMA, CRITIQUE_SCHEMA, readPrompt, hidePrompt, round1Message, round2Message, cliArgs, cliBackend, parseCliOutput, apiBackend, codeReview, CLI_MODEL, runCommand } from '../src/codereview.js';

test('中文 prompt 是用户给的原文', () => {
  assert.ok(readPrompt(1, 'zh_CN').startsWith('对代码变更进行全面审查，重点关注：'));
  assert.ok(readPrompt(2, 'zh_CN').includes('保持怀疑态度。指出任何幻觉式的内容或过度设计。'));
});

test('第 1 轮的消息中没有第二段 prompt，也不提第 2 轮', () => {
  for (const lang of ['zh_CN', 'en_US']) {
    const p2 = readPrompt(2, lang);
    const msg = round1Message(readPrompt(1, lang), '## a.js\n\ncode', lang);
    for (const line of p2.split('\n').map((l) => l.trim()).filter(Boolean)) assert.ok(!msg.includes(line), line);
    assert.ok(!/第 ?2 ?轮|第二轮|质疑|批判|second round|critique|critic/i.test(msg), lang);
  }
});

test('第 2 轮的消息以第二段 prompt 开头', () => {
  for (const lang of ['zh_CN', 'en_US']) {
    assert.ok(round2Message(readPrompt(2, lang), lang).startsWith(readPrompt(2, lang).trim()));
  }
});

test('hidePrompt 去掉含有第二段 prompt 的段落', () => {
  const p2 = '第一行\n\n保持怀疑态度。指出任何幻觉。';
  const ctx = '# 细看\n\n## a.js（detail）\n\nconst a = 1;\n\n# 略看\n\n## docs/x.md\n\n+保持怀疑态度。指出任何幻觉。\n';
  const { text, hidden } = hidePrompt(ctx, p2);
  assert.deepEqual(hidden, ['docs/x.md']);
  assert.ok(text.includes('const a = 1;'));
  assert.ok(text.includes('# 略看'));
  assert.ok(!text.includes('保持怀疑态度。'));
});

test('两个 schema 的字段都必填', () => {
  const f = REVIEW_SCHEMA.properties.findings.items;
  assert.deepEqual([...f.required].sort(), ['category', 'code', 'file', 'fix', 'id', 'line', 'reason', 'severity', 'thoughts', 'title']);
  assert.ok(CRITIQUE_SCHEMA.properties.verdicts.items.required.includes('correction'));
  assert.deepEqual(CRITIQUE_SCHEMA.required, ['verdicts', 'summary']);
});

// claude -p --output-format json 的输出样例（2.1.280 实测的字段）
// A sample of the claude -p --output-format json output (fields checked on 2.1.280)
const CLI_OUT = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: 'x', result: '{"findings":[]}', structured_output: { findings: [] } });

test('cliArgs 第 1 轮不给工具，第 2 轮接着同一个会话', () => {
  const a = cliArgs({ sessionId: 'x', schema: REVIEW_SCHEMA });
  const b = cliArgs({ resume: 'x', schema: CRITIQUE_SCHEMA });
  assert.deepEqual(a.slice(0, 6), ['-p', '--session-id', 'x', '--tools', '', '--strict-mcp-config']);
  assert.deepEqual(b.slice(0, 3), ['-p', '--resume', 'x']);
  assert.equal(JSON.parse(b[b.indexOf('--json-schema') + 1]).required[1], 'summary');
});

test('cli 路线用 CLI_MODEL 指定的模型', () => {
  const a = cliArgs({ sessionId: 'x', schema: REVIEW_SCHEMA, model: CLI_MODEL });
  assert.equal(a[a.indexOf('--model') + 1], 'claude-opus-4-8');
  assert.equal(cliBackend({ run: async () => CLI_OUT }).model, 'claude-opus-4-8');
});

test('parseCliOutput 取出 structured_output，出错时抛出', () => {
  assert.deepEqual(parseCliOutput(CLI_OUT), { findings: [] });
  assert.throws(() => parseCliOutput(JSON.stringify({ is_error: true, subtype: 'error_max_turns', result: 'boom' })), /boom|error_max_turns/);
});

test('cliBackend 从 stdin 传消息，两轮用同一个 id', async () => {
  const calls = [];
  const run = async (args, opts) => { calls.push({ args, opts }); return CLI_OUT; };
  const be = cliBackend({ run });
  await be.first('M1', REVIEW_SCHEMA);
  await be.next('M2', CRITIQUE_SCHEMA);
  await be.close();
  assert.equal(calls[0].opts.input, 'M1');
  assert.equal(calls[1].opts.input, 'M2');
  assert.ok(!calls[0].args.includes('M1'));
  assert.equal(calls[0].args[2], calls[1].args[2]);
  assert.equal(calls[0].opts.cwd, calls[1].opts.cwd);
  assert.ok(!fs.existsSync(calls[0].opts.cwd));
});

test('没有 claude 命令时给出清楚的原因', async () => {
  const run = async () => { throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }); };
  const be = cliBackend({ run });
  await assert.rejects(be.first('M', REVIEW_SCHEMA), /没有找到 claude 命令/);
  await be.close();
});

test('apiBackend 第 2 次请求带上第 1 轮的问答', async () => {
  const sent = [];
  const client = { beta: { messages: { stream: (params) => {
    sent.push(structuredClone(params));
    return { finalMessage: async () => ({ stop_reason: 'end_turn', model: 'm', content: [{ type: 'text', text: '{"ok":' + sent.length + '}' }] }) };
  } } } };
  const be = apiBackend({ model: 'm', client });
  assert.deepEqual(await be.first('M1', REVIEW_SCHEMA), { ok: 1 });
  assert.deepEqual(await be.next('M2', CRITIQUE_SCHEMA), { ok: 2 });
  assert.deepEqual(sent[0].messages.map((m) => m.role), ['user']);
  assert.deepEqual(sent[1].messages.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.equal(sent[1].messages[2].content, 'M2');
  assert.deepEqual(sent[1].output_config.format.schema, CRITIQUE_SCHEMA);
});

// 带 pr.json 和 context.md 的临时上下文包。
// A temporary context package with pr.json and context.md.
function crFixture(contextText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epr-cr-test-'));
  fs.writeFileSync(path.join(dir, 'pr.json'), JSON.stringify({ headSha: 'abc1234', lang: 'zh_CN', files: [] }));
  fs.writeFileSync(path.join(dir, 'context.md'), contextText);
  return dir;
}

// 假的 backend：按顺序记下每一次调用。
// A fake backend that logs each call in order.
function fakeBackend(review, critique, log = []) {
  return { route: 'api', model: 'm',
    first: async (m) => { log.push(['first', m]); return review; },
    next: async (m) => { log.push(['next', m]); return critique; },
    close: async () => { log.push(['close']); } };
}

const FINDING = { file: 'a.js', line: 1, code: 'const a = 1;', severity: 'high', category: 'bug', title: 't', reason: 'r', fix: 'f', thoughts: '' };
const REVIEW_1 = { findings: [{ ...FINDING, id: 'c1' }, { ...FINDING, id: 'c2' }] };
const CRITIQUE_1 = { verdicts: [{ id: 'c1', real: 'yes', accurate: 'yes', worth: 'yes', verdict: 'keep', reason: 'r', correction: '' }], summary: 's' };

test('codeReview 先发第一段，再在同一个对话中发第二段', async () => {
  const log = [];
  const dir = crFixture('## a.js\n\nconst a = 1;\n');
  const res = await codeReview(dir, { backend: fakeBackend(REVIEW_1, CRITIQUE_1, log) });
  assert.deepEqual(log.map((x) => x[0]), ['first', 'next', 'close']);
  const p2 = readPrompt(2, 'zh_CN');
  for (const line of p2.split('\n').map((l) => l.trim()).filter(Boolean)) assert.ok(!log[0][1].includes(line), line);
  assert.ok(log[1][1].startsWith(p2.trim().split('\n')[0]));
  assert.equal(fs.readFileSync(path.join(dir, 'codereview/round1-input.md'), 'utf8'), log[0][1]);
  assert.equal(fs.readFileSync(path.join(dir, 'codereview/round2-input.md'), 'utf8'), log[1][1]);
  const out = JSON.parse(fs.readFileSync(path.join(dir, 'codereview.json'), 'utf8'));
  assert.equal(out.headSha, 'abc1234');
  assert.equal(out.lang, 'zh_CN');
  assert.deepEqual(out.hidden, []);
  assert.deepEqual(out.critique, CRITIQUE_1);
  // c2 没有结论，按存疑统计
  // c2 has no verdict, so it counts as doubt
  assert.deepEqual([res.findings, res.keep, res.doubt, res.reject], [2, 1, 1, 0]);
});

test('codeReview 从第 1 轮的输入中去掉含有第二段 prompt 的文件', async () => {
  const log = [];
  const line = readPrompt(2, 'zh_CN').split('\n').find((l) => l.trim().length >= 8);
  const dir = crFixture(`## a.js\n\nx\n\n## prompts/code-review-2.zh.md\n\n+${line}\n`);
  await codeReview(dir, { backend: fakeBackend({ findings: [] }, null, log) });
  assert.ok(!log[0][1].includes(line));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'codereview.json'), 'utf8')).hidden, ['prompts/code-review-2.zh.md']);
});

test('第 1 轮没有问题时不运行第 2 轮', async () => {
  const log = [];
  const dir = crFixture('## a.js\n\nx\n');
  await codeReview(dir, { backend: fakeBackend({ findings: [] }, null, log) });
  assert.deepEqual(log.map((x) => x[0]), ['first', 'close']);
  assert.ok(!fs.existsSync(path.join(dir, 'codereview/round2-input.md')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'codereview.json'), 'utf8')).critique, { verdicts: [], summary: '' });
});

test('codeReview 失败时删除旧结果，不写新结果', async () => {
  const log = [];
  const dir = crFixture('## a.js\n\nx\n');
  fs.writeFileSync(path.join(dir, 'codereview.json'), '{}');
  const be = { ...fakeBackend(null, null, log), first: async () => { throw new Error('boom'); } };
  await assert.rejects(codeReview(dir, { backend: be }), /boom/);
  assert.ok(!fs.existsSync(path.join(dir, 'codereview.json')));
  assert.deepEqual(log.map((x) => x[0]), ['close']);
});

// codeReviewPage 的测试数据：a.js 第 5 行是新增行，第 4–6 行可以评论，一步覆盖第 4–6 行。
// Test data for codeReviewPage: line 5 of a.js is added, lines 4-6 can get comments, and one step covers lines 4-6.
const META = { headSha: 'abc1234', files: [{ path: 'a.js', status: 'modified', added: [5], commentable: [4, 5, 6] }] };
const SOURCES = { 'a.js': ['l1', 'l2', 'l3', 'l4', 'const target = 1;', 'l6', 'l7', 'l8', 'l9'] };
const FLOWS = [{ id: 'f', steps: [{ file: 'a.js', start: 4, end: 6 }] }];
const V = { real: 'yes', accurate: 'yes', worth: 'yes', reason: 'r', correction: '' };
const DOC = {
  headSha: 'abc1234', hidden: [],
  review: { findings: [
    { ...FINDING, id: 'c1', severity: 'high', line: 1, code: 'l1' },
    { ...FINDING, id: 'c2', severity: 'low', line: 3, code: 'const target = 1;' },
    { ...FINDING, id: 'c3', severity: 'medium', line: 2, code: 'nothing like this' },
  ] },
  critique: { verdicts: [{ ...V, id: 'c1', verdict: 'reject' }, { ...V, id: 'c2', verdict: 'keep' }], summary: 's' },
};

test('codeReviewPage 按结论和严重程度排序，没有结论的按存疑', () => {
  const page = codeReviewPage(DOC, META, SOURCES, FLOWS);
  assert.deepEqual(page.findings.map((f) => [f.id, f.verdict]), [['c2', 'keep'], ['c3', 'doubt'], ['c1', 'reject']]);
  assert.equal(page.findings.find((f) => f.id === 'c3').noVerdict, true);
  assert.deepEqual(page.counts, { keep: 1, doubt: 1, reject: 1 });
  assert.equal(page.summary, 's');
});

test('codeReviewPage 用 code 校正行号，并找出覆盖这一行的步骤', () => {
  const page = codeReviewPage(DOC, META, SOURCES, FLOWS);
  const f = page.findings.find((x) => x.id === 'c2');
  assert.equal(f.line, 5);
  assert.equal(f.lineFixed, true);
  assert.deepEqual(f.step, { flow: 'f', n: 0 });
  assert.deepEqual(f.snippet.find((r) => r[0] === 5), [5, '+', 'const target = 1;', 1]);
  assert.deepEqual(f.snippet.map((r) => r[0]), [2, 3, 4, 5, 6, 7, 8]);
  const c3 = page.findings.find((x) => x.id === 'c3');
  assert.equal(c3.line, 2);
  assert.equal(c3.lineFixed, false);
  assert.equal(c3.step, null);
});

test('codeReviewPage 处理过期、缺文件和重复的结论', () => {
  assert.deepEqual(codeReviewPage({ ...DOC, headSha: 'old' }, META, SOURCES, FLOWS), { stale: true });
  // 改了语言并重新 prepare 以后，旧结果也过期
  // After a new language and a new prepare, the old results are also stale
  assert.deepEqual(codeReviewPage({ ...DOC, lang: 'en_US' }, { ...META, lang: 'zh_CN' }, SOURCES, FLOWS), { stale: true });
  assert.notDeepEqual(codeReviewPage({ ...DOC, lang: 'zh_CN' }, { ...META, lang: 'zh' }, SOURCES, FLOWS), { stale: true });
  assert.equal(codeReviewPage(null, META, SOURCES, FLOWS), null);
  const doc = {
    ...DOC,
    review: { findings: [...DOC.review.findings, { ...FINDING, id: 'c9', file: 'gone.js' }] },
    critique: { ...DOC.critique, verdicts: [...DOC.critique.verdicts, { ...V, id: 'c2', verdict: 'reject' }, { ...V, id: 'c99', verdict: 'keep' }] },
  };
  const p = codeReviewPage(doc, META, SOURCES, FLOWS);
  assert.equal(p.findings.find((f) => f.id === 'c2').verdict, 'keep');
  const c9 = p.findings.find((f) => f.id === 'c9');
  assert.equal(c9.missingFile, true);
  assert.deepEqual(c9.snippet, []);
  assert.equal(p.findings.length, 4);
});

test('codeReview 也去掉另一种语言的第二段 prompt', async () => {
  const log = [];
  const en = readPrompt(2, 'en_US').split('\n').find((l) => l.trim().length >= 8);
  const dir = crFixture(`## a.js\n\nx\n\n## prompts/code-review-2.en.md\n\n+${en}\n`);
  await codeReview(dir, { backend: fakeBackend({ findings: [] }, null, log) });
  assert.ok(!log[0][1].includes(en));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'codereview.json'), 'utf8')).hidden, ['prompts/code-review-2.en.md']);
});

test('codeReview 也去掉 PR 说明中的第二段 prompt', async () => {
  const log = [];
  const line = readPrompt(2, 'zh_CN').split('\n').find((l) => l.trim().length >= 8);
  const dir = crFixture(`# PR\n\n标题：改 prompt\n\n新的要求：${line}\n\n# 细看和入口文件\n\n## a.js\n\nx\n`);
  await codeReview(dir, { backend: fakeBackend({ findings: [] }, null, log) });
  assert.ok(!log[0][1].includes(line));
  assert.ok(log[0][1].includes('标题：改 prompt'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'codereview.json'), 'utf8')).hidden, ['PR']);
});

test('子进程不读 stdin 就退出时，不会让进程崩溃', async () => {
  const out = await runCommand('sh', ['-c', 'echo hi; exit 1'], { input: 'x'.repeat(300000) });
  assert.equal(out, 'hi\n');
});

test('格式说明要求用设置的语言写，第 1 轮仍然不提第 2 轮', () => {
  const msg = round1Message(readPrompt(1, 'zh_TW'), '## a.js\n\ncode', 'zh_TW');
  assert.ok(msg.startsWith('对代码变更进行全面审查'));
  assert.ok(msg.includes('全部文字用繁體中文（台灣用語）写。'));
  assert.ok(!/第 ?2 ?轮|第二轮|质疑|批判/.test(msg));
  assert.ok(round2Message(readPrompt(2, 'ja_JP'), 'ja_JP').includes('Write all text in 日本語.'));
});

test('结论的 id 重复时，命令行的数量也只用第一个结论', async () => {
  const dir = crFixture('## a.js\n\nx\n');
  const critique = { verdicts: [{ ...CRITIQUE_1.verdicts[0] }, { ...CRITIQUE_1.verdicts[0], verdict: 'reject' }], summary: '' };
  const res = await codeReview(dir, { backend: fakeBackend(REVIEW_1, critique) });
  assert.deepEqual([res.keep, res.doubt, res.reject], [1, 1, 0]);
});

test('en_US 时 codeReview 读英文 prompt，cli 的系统提示写明项目语言优先', async () => {
  const log = [];
  const dir = crFixture('## a.js\n\nx\n');
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'pr.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'pr.json'), JSON.stringify({ ...meta, lang: 'en_US' }));
  await codeReview(dir, { backend: fakeBackend({ findings: [] }, null, log) });
  assert.ok(log[0][1].startsWith('Do a complete review of the code changes.'));
  const args = cliArgs({ sessionId: 'x', schema: REVIEW_SCHEMA, lang: 'en_US' });
  assert.match(args[args.indexOf('--append-system-prompt') + 1], /Write all output text in English\..*priority/);
});

test('EASY_PR_REVIEW_CLI_MODEL 可以覆盖 cli 的模型', () => {
  process.env.EASY_PR_REVIEW_CLI_MODEL = 'claude-sonnet-5';
  try {
    const a = cliArgs({ sessionId: 'x', schema: REVIEW_SCHEMA });
    assert.equal(a[a.indexOf('--model') + 1], 'claude-sonnet-5');
    assert.equal(cliBackend({ run: async () => CLI_OUT }).model, 'claude-sonnet-5');
  } finally {
    delete process.env.EASY_PR_REVIEW_CLI_MODEL;
  }
});

test('子进程超时时给出清楚的原因', async () => {
  await assert.rejects(runCommand('sh', ['-c', 'sleep 5'], { input: '', timeout: 300 }), /超过 0 秒|超过 1 秒|没有结束/);
});

test('apiBackend 给第 1 轮的消息加缓存标记', async () => {
  const sent = [];
  const client = { beta: { messages: { stream: (params) => {
    sent.push(structuredClone(params));
    return { finalMessage: async () => ({ stop_reason: 'end_turn', model: 'm', content: [{ type: 'text', text: '{}' }] }) };
  } } } };
  const be = apiBackend({ model: 'm', client });
  await be.first('M1', REVIEW_SCHEMA);
  await be.next('M2', CRITIQUE_SCHEMA);
  assert.deepEqual(sent[1].messages[0].content, [{ type: 'text', text: 'M1', cache_control: { type: 'ephemeral' } }]);
  assert.equal(sent[1].messages[2].content, 'M2');
});

test('codeReviewPage 处理重复的问题 id 和不认识的结论', () => {
  const doc = {
    ...DOC,
    review: { findings: [{ ...FINDING, id: 'c1', line: 1, code: 'l1' }, { ...FINDING, id: 'c1', line: 2, code: 'l2' }] },
    critique: { verdicts: [{ ...V, id: 'c1', verdict: 'weird' }], summary: '' },
  };
  const p = codeReviewPage(doc, META, SOURCES, FLOWS);
  assert.deepEqual(p.findings.map((f) => f.id).sort(), ['c1', 'c1-2']);
  assert.ok(p.findings.every((f) => f.verdict === 'doubt'));
  assert.deepEqual(p.counts, { keep: 0, doubt: 2, reject: 0 });
});

test('第 2 轮没有运行时，页面只列出第 1 轮的输入', () => {
  const p = codeReviewPage({ ...DOC, review: { findings: [] }, critique: { verdicts: [], summary: '' } }, META, SOURCES, FLOWS);
  assert.deepEqual(p.inputs, ['codereview/round1-input.md']);
});
