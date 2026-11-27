# CLAUDE.md

## 项目

easy-pr-review 从 PR 链接生成审核导览。审核导览是一个 HTML 页面：它按数据流动的顺序列出流程，每条流程可以像断点调试一样单步执行，并显示代码、数据流向、调用栈、变量和数据快照。

## 两个流程

- **流程 1（api key）：有 API key。** `ANTHROPIC_API_KEY` 有值。`review` 命令调用 Claude API 生成 `flows.json`。
- **流程 2（cli）：没有 API key。** 不设置 `ANTHROPIC_API_KEY`，或者留空。由 Claude Code 生成 `flows.json`。用户输入 `/review-pr <PR链接>`，步骤见 `.claude/commands/review-pr.md`。用户直接给出 PR 链接、要求生成审核导览时，也按这个文件中的步骤做。

## 命令

```bash
npm install
npm test                                   # 单元测试
node bin/cli.js review <PR链接>             # 一键：prepare、analyze、codereview、render
node bin/cli.js prepare <PR链接>            # 写出上下文包 .review/<owner>-<repo>-<n>/
node bin/cli.js analyze <dir>              # 调用 Claude API，写出 flows.json
node bin/cli.js codereview <dir>           # 两轮代码审查，写出 codereview.json
node bin/cli.js render <dir>               # 覆盖检查，写出 review.html
node bin/cli.js serve <dir> [--status]     # 本地打开审核页，评论发到 GitHub
```

## 代码结构

- `src/github.js`：通过 `gh` 读 PR、文件内容和评论，发评论，设置状态检查。
- `src/diff.js`：解析 patch，得到新增行、可以评论的行、新增块和删除的行；`parseHunks` 给「改动对照」拆出改动块。
- `src/language.js`：语言的设置。语言在 `.env` 中用 `language` 设置（格式“语言_地区”），`prepare` 把它写进 `pr.json`。提示词只有中文和英文两份，AI 按设置的语言写。
- `src/translate.js`：没有内置界面文字的语言，由 AI 翻译 `template/i18n.js` 中的英文界面文字，检查结构以后缓存在 `.review/_ui/`。
- `src/classify.js`：按规则给文件分级（auto、test、skim、entry、detail）。仓库的规则和默认规则合并。默认规则把样式文件和界面文字文件归到 skim。
- `src/prepare.js`：写出上下文包：`pr.json`、`src/`、`context.md`、`instructions.md`、`schema.json`。
- `src/analyze.js`：流程 1（api key）的 Claude API 调用。
- `src/schema.js`：`flows.json` 的格式。
- `src/build.js`：用 anchor 校正行号，算每一步的指纹，做覆盖检查，组装页面数据。
- `src/server.js`：`serve` 命令的本地服务。检查 Host 和每次启动随机生成的 token。
- `template/`：审核页模板。`build.js` 注入数据，并把下面 4 个文件合并成单个 HTML 文件。
  - `review.html`：页面骨架和避免闪白的小脚本。归到 skim。
  - `review.css`：样式。归到 skim。
  - `i18n.js`：中英文界面文字 `T`。归到 skim。
  - `review.js`：页面逻辑。归到 detail。
- `src/codereview.js`：两轮代码审查。第 1 轮按 `prompts/code-review-1.*.md` 审查，第 2 轮在同一个对话中按 `prompts/code-review-2.*.md` 纠正第 1 轮。有 API key 时用 API，没有时用 `claude -p`。
- `src/codereview-page.js`：把两轮的结果合成页面数据：按 id 合并，用 `code` 校正行号，按结论和严重程度排序。结果的 head 和 PR 不同时标为过期。
- `prompts/`：写作要求和代码审查的两段 prompt，中文和英文各一份。
- 主会话不读 `prompts/code-review-*.md`，也不自己做代码审查。第 1 轮不能看到第二段 prompt，所以两轮只由 `codereview` 命令运行。

## 约定

- 文档、注释、提示文字和生成的内容都用中文，按 ASD-STE100 的规则写：一句话只说一件事，用主动语态，术语固定。
- 注释用中文和英文各写一行，中文在前，英文也按 STE 写。方法注释每种语言只写一行。只注释代码中看不出来的部分，以及命名不清楚的变量和复杂的逻辑。
- 改了 `schema.js` 时，同时改两份 `prompts/` 和 `.claude/commands/review-pr.md`。
