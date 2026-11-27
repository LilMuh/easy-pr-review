import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePrUrl, fetchPr, fetchContent } from './github.js';
import { parsePatch } from './diff.js';
import { classify, mergeRules } from './classify.js';
import { FLOWS_SCHEMA } from './schema.js';
import { langInfo } from './language.js';
import { translateUi } from './translate.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * 大文件只给改动块前后这么多行。
 * For a large file, give only this many lines before and after each changed block.
 */
const EXCERPT_CONTEXT = 40;
/**
 * 文件超过这么多行时，算作大文件。
 * A file with more lines than this is a large file.
 */
const FULL_FILE_MAX_LINES = 600;

/**
 * 拉取 PR，给文件分级，写出上下文包。返回上下文包的目录。
 * Fetch the PR, give each file a tier, and write the context package. Return the directory of the context package.
 */
export async function prepare(url, { lang = 'zh_CN', rulesPath, outRoot = '.review' } = {}) {
  const ref = parsePrUrl(url);
  const pr = await fetchPr(ref);
  const rules = await loadRules(ref, pr.headSha, rulesPath);
  const dir = path.resolve(outRoot, `${ref.owner}-${ref.repo}-${ref.number}`);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });

  // 逐个文件读取 head 上的全文，解析 patch，定级别
  // For each file, read the full text at head, parse the patch, and set the tier.
  for (const file of pr.files) {
    const content = file.status === 'removed' ? null : await fetchContent(ref, pr.headSha, file.path);
    const diff = parsePatch(file.patch);
    file.tier = classify(file, content, rules);
    file.added = [...diff.added];
    file.commentable = [...diff.commentable];
    file.blocks = diff.blocks;
    file.removed = diff.removed;
    // 删除的文件和读不到的文件不写 src
    // Do not write deleted files or files that cannot be read to src.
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
  // 界面文字没有现成翻译时，让 AI 翻译一次并缓存。翻译失败不影响 prepare。
  // If the interface text has no built-in translation, let the AI translate it once and cache it. A failure does not stop prepare.
  if (!langInfo(lang).builtinUi) {
    try {
      await translateUi(lang, { cacheDir: path.join(path.dirname(dir), '_ui') });
    } catch (e) {
      console.log(`界面文字没有翻译成 ${lang}，页面先用默认的界面文字：${e.message}`);
    }
  }
  return dir;
}

// 读出分级规则，和默认规则合并。
// Read the tier rules and merge them with the default rules.
async function loadRules(ref, sha, rulesPath) {
  // 命令行给的规则文件优先，其次是被审仓库根目录的 .easy-pr-review.json
  // A rules file from the command line comes first. Next is .easy-pr-review.json in the root of the reviewed repository.
  if (rulesPath) return mergeRules(JSON.parse(fs.readFileSync(rulesPath, 'utf8')));
  const text = await fetchContent(ref, sha, '.easy-pr-review.json');
  return mergeRules(text ? JSON.parse(text) : null);
}

/**
 * 写作要求。方式 1（api key）把它作为 system prompt；方式 2（cli）读这个文件。
 * The writing instructions. Method 1 (api key) uses them as the system prompt. Method 2 (cli) reads this file.
 */
export function instructions(lang) {
  const { file, name } = langInfo(lang);
  const text = fs.readFileSync(path.join(ROOT, 'prompts', `instructions.${file}.md`), 'utf8');
  // 写作要求只有中文和英文两份。最后一行告诉 AI 用哪个语言写。
  // The writing instructions exist only in Chinese and English. The last line tells the AI which language to write in.
  return `${text.trimEnd()}\n\n${file === 'zh' ? `全部文字用${name}写。` : `Write all text in ${name}.`}\n`;
}

// 给代码加行号，标出新增行和删除行。context.md 用这个格式。
// Add line numbers to the code, and mark the added and deleted lines. context.md uses this format.
function numbered(content, added, blocks, removed) {
  const lines = content.split('\n');
  const addedSet = new Set(added);
  // 删除的行画在它后面那一行的前面
  // Show a deleted line above the line that follows it.
  const removedAt = {};
  for (const r of removed) (removedAt[r.before] ||= []).push(r.text);
  // keep 是要保留的行号。null 表示保留全部行。
  // keep holds the line numbers to keep. null means keep all lines.
  let keep = null;
  // 大文件只保留新增块和删除位置附近的行。只有删除的地方也要让 AI 看到。
  // For a large file, keep only the lines near the added blocks and the deletion points. The AI must also see places with only deletions.
  if (lines.length > FULL_FILE_MAX_LINES) {
    keep = new Set();
    const spans = [...blocks, ...removed.map((r) => ({ start: r.before, end: r.before }))];
    for (const b of spans) {
      for (let n = b.start - EXCERPT_CONTEXT; n <= b.end + EXCERPT_CONTEXT; n++) keep.add(n);
    }
  }
  const out = [];
  // skipped 表示前面有省略的行。输出下一行之前，先输出一个 ⋯。
  // skipped means that lines were left out. Write ⋯ before the next line.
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

// context.md 中的标题和说明，按语言选择。
// The headings and notes in context.md, by language.
const CONTEXT_TEXT = {
  zh: {
    title: '标题：', files: '# 文件和级别\n\n| 文件 | 状态 | 增减 | 级别 |\n|---|---|---|---|',
    detail: '\n# 细看和入口文件\n\n行号是 head 上的行号。行号后面的 + 表示这一行是这个 PR 新增的。没有行号、只有 - 的行是这个 PR 删除的旧代码。',
    tier: (t) => `（${t}）`, skim: '\n# 略看文件的改动\n',
  },
  en: {
    title: 'Title: ', files: '# Files and tiers\n\n| File | Status | Changes | Tier |\n|---|---|---|---|',
    detail: '\n# Detail and entry files\n\nLine numbers are head line numbers. A + after the line number marks a line that this PR adds. A line with only - and no line number is old code that this PR deletes.',
    tier: (t) => ` (${t})`, skim: '\n# Changes in skim files\n',
  },
};

/**
 * 给 AI 的上下文：PR 说明、文件级别、带行号的代码。
 * The context for the AI: the PR description, the file tiers, and the code with line numbers.
 */
export function context(meta, dir) {
  const text = CONTEXT_TEXT[langInfo(meta.lang).file];
  const parts = [];
  parts.push(`# PR\n\n${meta.url}\n\n${text.title}${meta.title}\n\n${meta.body.trim()}\n`);
  parts.push(text.files);
  for (const f of meta.files) parts.push(`| ${f.path} | ${f.status} | +${f.additions} −${f.deletions} | ${f.tier} |`);

  parts.push(text.detail);
  for (const f of meta.files) {
    if (!['detail', 'entry'].includes(f.tier) || f.status === 'removed') continue;
    const file = path.join(dir, 'src', f.path);
    if (!fs.existsSync(file)) continue;
    parts.push(`\n## ${f.path}${text.tier(f.tier)}\n\n\`\`\`\n${numbered(fs.readFileSync(file, 'utf8'), f.added, f.blocks, f.removed)}\n\`\`\``);
  }

  parts.push(text.skim);
  for (const f of meta.files) {
    if (f.tier !== 'skim') continue;
    parts.push(`## ${f.path}\n\n\`\`\`diff\n${f.patch}\n\`\`\`\n`);
  }
  return parts.join('\n') + '\n';
}
