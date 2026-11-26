import test from 'node:test';
import assert from 'node:assert/strict';
import { REVIEW_SCHEMA, CRITIQUE_SCHEMA, readPrompt, hidePrompt, round1Message, round2Message } from '../src/codereview.js';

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
