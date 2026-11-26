import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';

export const DEFAULT_MODEL = 'claude-opus-5';

/**
 * 有可用的 API key 时返回 true。ANTHROPIC_API_KEY=null 表示走 Claude Code 路线。
 * Return true when a usable API key exists. ANTHROPIC_API_KEY=null selects the Claude Code route.
 */
export function hasApiKey() {
  const key = process.env.ANTHROPIC_API_KEY;
  return Boolean(key) && key !== 'null';
}

/**
 * 调用 Claude，按上下文包写出 flows.json。
 * Call Claude and write flows.json from the context package.
 */
export async function analyze(dir, { model = process.env.EASY_PR_REVIEW_MODEL || DEFAULT_MODEL } = {}) {
  const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
  const client = new Anthropic();

  // 输出可能很长，用流式请求避免 HTTP 超时；Claude 拒答时，服务端换模型重试
  // The output can be long, so a streaming request prevents an HTTP timeout. If Claude refuses, the server retries with a different model.
  const stream = client.beta.messages.stream({
    model,
    max_tokens: 64000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    thinking: { type: 'adaptive' },
    output_config: {
      effort: 'high',
      format: { type: 'json_schema', schema: JSON.parse(read('schema.json')) },
    },
    system: read('instructions.md'),
    messages: [{ role: 'user', content: read('context.md') }],
  });
  const message = await stream.finalMessage();

  if (message.stop_reason === 'refusal') {
    throw new Error(`Claude 拒绝了这个请求：${message.stop_details?.explanation || '没有说明'}`);
  }
  if (message.stop_reason === 'max_tokens') {
    throw new Error('输出超过 max_tokens，flows.json 不完整。请减少 PR 的改动，或分开审核。');
  }
  // 只取文本块，跳过思考块。
  // Use only the text blocks. Skip the thinking blocks.
  const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const flows = JSON.parse(text);
  fs.writeFileSync(path.join(dir, 'flows.json'), JSON.stringify(flows, null, 2));
  return { flows, usage: message.usage, model: message.model };
}
