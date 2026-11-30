#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepare } from '../src/prepare.js';
import { analyze, hasApiKey } from '../src/analyze.js';
import { buildPage, renderHtml } from '../src/build.js';
import { serve } from '../src/server.js';
import { resolveLanguage } from '../src/language.js';
import { codeReview } from '../src/codereview.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const HELP = `用法：
  easy-pr-review review <PR链接> [--serve] [--status]                 一键：准备、分析、生成
  easy-pr-review prepare <PR链接> [--rules 规则文件]                   拉取 PR，写出上下文包
  easy-pr-review analyze <上下文包目录>                                 调用 Claude API，写出 flows.json
  easy-pr-review codereview <上下文包目录>                              两轮代码审查，写出 codereview.json
  easy-pr-review render <上下文包目录> [--flows 文件] [--out 文件]       覆盖检查，生成审核页
  easy-pr-review serve <上下文包目录> [--port 4173] [--status] [--no-open]  在本地打开审核页，评论同步到 GitHub

环境变量（可以写在 .env 中）：
  ANTHROPIC_API_KEY      Claude API key。设置时走方式 1（api key）；不设置或留空时走方式 2（cli），AI 这一步交给 Claude Code
  EASY_PR_REVIEW_MODEL   模型，默认 claude-opus-5
  language               语言，格式“语言_地区”，例如 zh_CN、zh_TW、en_US，默认 zh_CN。整个流程都用这个语言`;

// 把命令行参数拆成位置参数 _ 和选项。--x 后面有值时，x 取这个值。--x 后面没有值时，x 为 true。
// Split the arguments into positional arguments (_) and options. If a value follows --x, x gets that value. If no value follows --x, x is true.
function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      args._.push(a);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      args[a.slice(2)] = argv[++i];
    } else {
      args[a.slice(2)] = true;
    }
  }
  return args;
}

function loadEnv() {
  // 先读当前目录的 .env，再读工具目录的 .env；已经设置的变量不覆盖
  // Read .env in the current directory first, then .env in the tool directory. Variables that are already set do not change.
  for (const file of [path.resolve('.env'), path.join(ROOT, '.env')]) {
    if (fs.existsSync(file)) process.loadEnvFile(file);
  }
}

// render 命令：生成审核页，然后打印问题和覆盖检查的结果。
// The render command: write the review page, then print the problems and the coverage result.
function render(dir, { flows, out } = {}) {
  const flowsPath = flows || path.join(dir, 'flows.json');
  if (!fs.existsSync(flowsPath)) throw new Error(`没有 ${flowsPath}。先运行 analyze，或用 Claude Code 写出这个文件。`);
  const { page, problems } = buildPage(dir, JSON.parse(fs.readFileSync(flowsPath, 'utf8')));
  const file = out || path.join(dir, 'review.html');
  fs.writeFileSync(file, renderHtml(page));

  const steps = page.flows.reduce((n, f) => n + f.steps.length, 0);
  console.log(`审核页：${file}`);
  console.log(`${page.flows.length} 条流程，${steps} 步。`);
  for (const p of problems) console.log(`问题：${p}`);
  if (page.codereview && page.codereview.stale) console.log('代码审查的结果已经过期。请重新运行 codereview。');
  if (page.uncovered.length) {
    console.log(`覆盖检查：${page.uncovered.length} 处改动不在任何一步中，或者没有检查：`);
    const say = {
      added: (b) => `${b.path}:${b.start}-${b.end} 新增的代码`,
      deleted: (b) => `${b.path}:${b.start} 前面删除了 ${b.lines.length} 行`,
      unreadable: (b) => `${b.path} 读不到 head 上的内容，没有检查。请重新运行 prepare。`,
      nopatch: (b) => `${b.path} GitHub 没有返回 diff（改动太大），没有检查。请在 GitHub 上直接看。`,
    };
    for (const b of page.uncovered) console.log(`  ${say[b.kind](b)}`);
  } else {
    console.log('覆盖检查：通过。');
  }
  return { page, problems };
}

// codereview 命令：运行两轮代码审查，然后打印结果的数量和两个输入文件。
// The codereview command: run the two review rounds, then print the counts and the two input files.
async function runCodeReview(dir) {
  console.log('正在运行代码审查（两轮）。这一步可能需要几分钟。');
  const r = await codeReview(dir);
  console.log(`代码审查：${r.findings} 个问题。成立 ${r.keep}，存疑 ${r.doubt}，不成立 ${r.reject}。`);
  console.log(`第 1 轮的输入：${r.inputs[0]}`);
  if (r.findings) console.log(`第 2 轮的输入：${r.inputs[1]}`);
}

// serve 命令：启动本地服务，然后打印审核页的地址。
// The serve command: start the local server, then print the address of the review page.
async function startServer(dir, args) {
  const { page } = buildPage(dir, JSON.parse(fs.readFileSync(path.join(dir, 'flows.json'), 'utf8')));
  // --port 后面没有值时，args.port 是 true。不是 1 到 65535 的整数时，报错退出。
  // If --port has no value, args.port is true. Stop with an error if it is not an integer from 1 to 65535.
  const port = args.port === undefined ? 4173 : Number(args.port);
  if (args.port === true || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port 要填 1 到 65535 之间的整数，例如 --port 4173。');
  const { url } = await serve(page, { port, status: Boolean(args.status) });
  console.log(`审核页：${url}`);
  if (!args['no-open']) openBrowser(url);
  console.log(args.status ? '状态检查已经设为没有通过。全部看完后，页面把它设为通过。' : '按 Ctrl+C 停止。');
}

// 用系统的默认浏览器打开一个地址。打不开时只打印提示，不影响服务。
// Open a URL in the default browser of the system. If that fails, print a note and keep the server running.
function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', () => console.log('没有自动打开浏览器。请手动打开上面的地址。'));
  child.unref();
}

// 按第一个位置参数选择命令。
// Select the command from the first positional argument.
async function main() {
  loadEnv();
  const args = parseArgs(process.argv.slice(2));
  const [cmd, target] = args._;
  // --lang 已经删除。旧脚本还在传它时，提示改用 .env。
  // --lang was removed. If an old script still passes it, tell the user to use .env.
  if (args.lang) console.log('--lang 已经删除，这个参数不起作用。请在 .env 中设置 language，例如 language=en_US。');
  // 语言只在 .env 中设置，只有 prepare 和 review 读它。其他命令读 pr.json 中的语言。
  // The language is set only in .env, and only prepare and review read it. Other commands read the language in pr.json.
  const lang = () => resolveLanguage(process.env.language);

  if (cmd === 'prepare') {
    const dir = await prepare(target, { lang: lang(), rulesPath: args.rules });
    console.log(dir);
  } else if (cmd === 'analyze') {
    const { usage, model } = await analyze(target);
    console.log(`flows.json 已经写出。模型 ${model}，输入 ${usage.input_tokens} tokens，输出 ${usage.output_tokens} tokens。`);
  } else if (cmd === 'codereview') {
    await runCodeReview(target);
  } else if (cmd === 'render') {
    const { problems, page } = render(target, { flows: args.flows, out: args.out });
    // 有问题或覆盖检查没有通过时，退出码是 2。脚本用退出码判断结果。
    // Exit code 2 means problems or uncovered code. Scripts use the exit code to check the result.
    if (problems.length || page.uncovered.length) process.exitCode = 2;
  } else if (cmd === 'serve') {
    await startServer(target, args);
  } else if (cmd === 'review') {
    const dir = await prepare(target, { lang: lang(), rulesPath: args.rules });
    console.log(`上下文包：${dir}`);
    // 没有 API key 时走方式 2（cli），AI 这一步交给 Claude Code。
    // Without an API key, use method 2 (cli): Claude Code does the AI step.
    if (!hasApiKey()) {
      console.log('没有设置 ANTHROPIC_API_KEY，所以走方式 2（cli）：AI 这一步交给 Claude Code。');
      console.log(`在 Claude Code 中打开这个仓库，然后输入：/review-pr ${target}`);
      return;
    }
    console.log('正在调用 Claude 生成流程。这一步可能需要几分钟。');
    await analyze(dir);
    // 代码审查不是必须的步骤。它失败时，打印原因，然后照样生成审核页。
    // The code review is not a required step. If it fails, print the reason and still write the review page.
    try {
      await runCodeReview(dir);
    } catch (e) {
      console.log(`代码审查没有完成：${e.message}`);
    }
    render(dir);
    if (args.serve) await startServer(dir, args);
  } else {
    console.log(HELP);
    // 没有命令时，退出码是 0。命令不认识时，退出码是 1。
    // Exit code 0 means no command. Exit code 1 means an unknown command.
    process.exitCode = cmd ? 1 : 0;
  }
}

main().catch((e) => {
  // gh 失败时，错误信息在 e.stderr 中。
  // When gh fails, the error text is in e.stderr.
  console.error(e.stderr || e.message || e);
  process.exit(1);
});
