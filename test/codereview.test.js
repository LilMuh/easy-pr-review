import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { REVIEW_SCHEMA, CRITIQUE_SCHEMA, readPrompt, hidePrompt, round1Message, round2Message, cliArgs, cliBackend, parseCliOutput, apiBackend } from '../src/codereview.js';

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
