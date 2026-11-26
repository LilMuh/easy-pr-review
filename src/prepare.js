import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePrUrl, fetchPr, fetchContent } from './github.js';
import { parsePatch } from './diff.js';
import { classify, mergeRules } from './classify.js';
import { FLOWS_SCHEMA } from './schema.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** 大文件只给改动块前后这么多行。 */
const EXCERPT_CONTEXT = 40;
const FULL_FILE_MAX_LINES = 600;

/** 拉取 PR，给文件分级，写出上下文包。返回上下文包的目录。 */
export async function prepare(url, { lang = 'zh', rulesPath, outRoot = '.review' } = {}) {
  const ref = parsePrUrl(url);
  const pr = await fetchPr(ref);
  const rules = await loadRules(ref, pr.headSha, rulesPath);
  const dir = path.resolve(outRoot, `${ref.owner}-${ref.repo}-${ref.number}`);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });

  // 逐个文件读取 head 上的全文，解析 patch，定级别
  for (const file of pr.files) {
    const content = file.status === 'removed' ? null : await fetchContent(ref, pr.headSha, file.path);
    const diff = parsePatch(file.patch);
    file.tier = classify(file, content, rules);
    file.added = [...diff.added];
    file.commentable = [...diff.commentable];
    file.blocks = diff.blocks;
    file.removed = diff.removed;
    // 删除的文件和读不到的文件不写 src
    if (content !== null) {
      const dest = path.join(dir, 'src', file.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content);
    }
  }

  const meta = { ...pr, lang, preparedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, 'pr.json'), JSON.stringify(meta, null, 2));
  fs.writeFileSync(path.join(dir, 'schema.json'), JSON.stringify(FLOWS_SCHEMA, null, 2));
  fs.writeFileSync(path.join(dir, 'instructions.md'), instructions(lang));
  fs.writeFileSync(path.join(dir, 'context.md'), context(meta, dir));
  return dir;
}

async function loadRules(ref, sha, rulesPath) {
  // 命令行给的规则文件优先，其次是被审仓库根目录的 .easy-pr-review.json
  if (rulesPath) return mergeRules(JSON.parse(fs.readFileSync(rulesPath, 'utf8')));
  const text = await fetchContent(ref, sha, '.easy-pr-review.json');
  return mergeRules(text ? JSON.parse(text) : null);
}

/** 写作要求。API 路线把它作为 system prompt；Claude Code 路线读这个文件。 */
export function instructions(lang) {
  const file = lang === 'en' ? 'instructions.en.md' : 'instructions.zh.md';
  return fs.readFileSync(path.join(ROOT, 'prompts', file), 'utf8');
}

function numbered(content, added, blocks, removed) {
  const lines = content.split('\n');
  const addedSet = new Set(added);
  // 删除的行画在它后面那一行的前面
  const removedAt = {};
  for (const r of removed) (removedAt[r.before] ||= []).push(r.text);
  let keep = null;
  // 大文件只保留改动块附近的行
  if (lines.length > FULL_FILE_MAX_LINES) {
    keep = new Set();
    for (const b of blocks) {
      for (let n = b.start - EXCERPT_CONTEXT; n <= b.end + EXCERPT_CONTEXT; n++) keep.add(n);
    }
  }
  const out = [];
  let skipped = false;
  lines.forEach((text, i) => {
    const no = i + 1;
    if (keep && !keep.has(no)) {
      skipped = true;
      return;
    }
    if (skipped) out.push('     ⋯');
    skipped = false;
    for (const text of removedAt[no] || []) out.push(`     -| ${text}`);
    out.push(`${String(no).padStart(5)}${addedSet.has(no) ? '+' : ' '}| ${text}`);
  });
  if (skipped) out.push('     ⋯');
  return out.join('\n');
}

/** 给 AI 的上下文：PR 说明、文件级别、带行号的代码。 */
export function context(meta, dir) {
  const parts = [];
  parts.push(`# PR\n\n${meta.url}\n\n标题：${meta.title}\n\n${meta.body.trim()}\n`);
  parts.push('# 文件和级别\n\n| 文件 | 状态 | 增减 | 级别 |\n|---|---|---|---|');
  for (const f of meta.files) parts.push(`| ${f.path} | ${f.status} | +${f.additions} −${f.deletions} | ${f.tier} |`);

  parts.push('\n# 细看和入口文件\n\n行号是 head 上的行号。行号后面的 + 表示这一行是这个 PR 新增的。没有行号、只有 - 的行是这个 PR 删除的旧代码。');
  for (const f of meta.files) {
    if (!['detail', 'entry'].includes(f.tier) || f.status === 'removed') continue;
    const file = path.join(dir, 'src', f.path);
    if (!fs.existsSync(file)) continue;
    parts.push(`\n## ${f.path}（${f.tier}）\n\n\`\`\`\n${numbered(fs.readFileSync(file, 'utf8'), f.added, f.blocks, f.removed)}\n\`\`\``);
  }

  parts.push('\n# 略看文件的改动\n');
  for (const f of meta.files) {
    if (f.tier !== 'skim') continue;
    parts.push(`## ${f.path}\n\n\`\`\`diff\n${f.patch}\n\`\`\`\n`);
  }
  return parts.join('\n') + '\n';
}
