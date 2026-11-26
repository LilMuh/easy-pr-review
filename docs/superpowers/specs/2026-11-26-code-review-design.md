# 设计：审核页的「代码审查」一节

## 目的

审核页加一节「代码审查」。这一节的内容由 AI 分两轮生成：

- **第 1 轮**：AI 按第一段 prompt 审查 PR 的改动，列出问题。每个问题有行号和修复建议。
- **第 2 轮**：AI 按第二段 prompt，逐条质疑第 1 轮的结果，然后纠正第 1 轮。

第 1 轮常常列出不会真正出问题的项，或者对代码的理解有错。第 2 轮的作用是把这些项找出来，放到后面。

这个工具只让审核人看代码更方便，不是一个必须的过程。工具不判断 PR 能不能合并。

## 术语

- **第一段 prompt**：用户给的审查要求。原文见本文附录，实现时写进 `prompts/code-review-1.zh.md`。
- **第二段 prompt**：用户给的质疑要求。原文见本文附录，实现时写进 `prompts/code-review-2.zh.md`。
- **问题**：第 1 轮列出的一项。
- **结论**：第 2 轮对一个问题的判断：成立、存疑或不成立。
- **隔离**：第 1 轮看不到第二段 prompt，也不知道后面还有第 2 轮。

## 目标

1. 两轮在同一个对话中进行。第 1 轮出结果以后，第二段 prompt 作为下一条用户消息发出。
2. 第 1 轮看不到第二段 prompt。隔离由代码保证，不依靠 agent 自觉。
3. 页面按结论排序：成立的问题在前，存疑的问题在中间，不成立的问题在最后（低优先级，但是仍然显示）。
4. 每个问题可以跳到对应的代码行。
5. 每个问题可以发成 GitHub 评论。审核人先编辑，然后自己点「添加单条评论」。
6. 两条路线（有 API key、没有 API key）都能运行。

## 不做的事

- 不判断 PR 能不能合并。「代码审查」一节没有「已看」，不计入审查进度，也不影响状态检查。
- 不自动发评论。不自动修改代码。
- 不改用户给的两段 prompt 的原文。

## 反目标（做到了这些也算失败）

- 第 1 轮的输入中出现第二段 prompt，或者出现“后面还有一轮检查”之类的提示。第 1 轮的格式说明也不能提到第 2 轮。
- 页面删掉或隐藏了被第 2 轮否掉的问题。
- 页面让审核人觉得这一节必须看完才能合并。
- 页面显示过期的审查结果，但没有提示。

例外：审查本功能自己的代码（例如 `src/codereview.js`）时，第 1 轮能从被审的代码中知道有第 2 轮。第 1 轮仍然看不到第二段 prompt 的原文（见第 2 节）。

## 约束

- 本仓库是 Node.js 20.12+ 的 ESM 项目。依赖只有 `@anthropic-ai/sdk`，这次不加新依赖。
- 审核页是单文件，由 `renderHtml` 内联生成。新的样式写进 `template/review.css`，新的界面文字写进 `template/i18n.js`，新的逻辑写进 `template/review.js`。
- 文档、注释和界面文字用中文，按 ASD-STE100 写。注释用中文和英文各写一行。
- 语言在 `.env` 中用 `language` 设置一次（见第 9 节）。
- 两轮的输入都是上下文包中的 `context.md`。PR #4 的 `context.md` 大约 190KB。第 2 轮也要读代码，否则它判断不了“技术解释是否准确”。

## 做法

### 考虑过的做法

**输出格式**

- **A（选定）**：每一轮输出 JSON。两段 prompt 的原文不改，后面各附一段固定的输出格式说明。第 1 轮的每个问题有一个可选字段「agent 的想法」，用来写和格式不同的看法。页面可以按结论排序、跳到代码行、填进评论框。代价：模型按格式写，表达受一点约束。「agent 的想法」字段减轻这一点。
- B：两轮都输出自由文本，再调用一次模型整理成 JSON。多一次调用，整理时可能改掉原意或漏掉条目。
- C：两轮都输出自由文本，页面原样显示。做不到排序、跳转和发评论。

用户选了 A，并要求加「agent 的想法」字段。

**隔离方法**

同一次模型调用中，没有办法让模型只看到两段中的一段。所以只能分两次调用，按顺序发出（prompt chaining）。

- **选定**：一个命令 `codereview` 运行两轮。代码先读第一段 prompt，发出第 1 轮；第 1 轮返回以后，代码才读第二段 prompt，在同一个对话中发出第 2 轮。
  - 路线 1（有 API key）：用项目已有的 Anthropic SDK，调用两次 Messages API。第 2 次请求带上第 1 次的问答。
  - 路线 2（没有 API key）：用 Claude Code CLI 的 `claude -p` 运行一个新会话，不给工具。第 2 轮用 `claude -p --resume <会话 id>` 接着同一个对话。
- 不选 Claude Agent SDK：它和 `claude -p` 能力相同，但要加一个依赖。
- 不选 Claude Code subagent：隔离靠主会话不在委派的 prompt 中写出第二段，代码不能强制。
- 不选 LangGraph：两步流程用不到一个编排框架。

## 设计

### 1. Prompt 文件

- `prompts/code-review-1.zh.md`：第一段 prompt，用户给的原文，一字不改。
- `prompts/code-review-2.zh.md`：第二段 prompt，用户给的原文，一字不改。
- `prepare` 不把这两个文件复制进上下文包目录。
- 英文版是 `prompts/code-review-1.en.md` 和 `prompts/code-review-2.en.md`。这两个文件是中文原文的翻译，由实现者翻译，交用户确认。语言的选择见第 9 节。

### 2. 每一轮的消息

第 1 轮的用户消息由 3 部分组成，按这个顺序：

1. 第一段 prompt 的原文。
2. 第 1 轮的格式说明：输出一个 JSON，格式见下面的 `REVIEW_SCHEMA`；行号用 `context.md` 中 head 上的行号；`code` 字段写这一行的原文；没有不同的看法时，`thoughts` 写空字符串；文字的语言。格式说明不提第 2 轮。
3. `context.md` 的内容，去掉含有第二段 prompt 的文件段落（见下面）。

**去掉含有第二段 prompt 的段落**：被审的 PR 可能修改了第二段 prompt 的文件，或者修改了含有它原文的文档（例如本设计文档）。`context.md` 中有这些文件的代码或 patch。拼第 1 轮的消息时，代码按文件段落（`## <路径>`）检查：段落中含有第二段 prompt 的任意一行非空原文时，把这一段换成一行说明：“这个文件的改动没有提供给本次审查。”被去掉的文件名写进 `codereview.json` 的 `hidden` 字段，页面列出这些文件。

第 2 轮的用户消息由 2 部分组成：

1. 第二段 prompt 的原文。
2. 第 2 轮的格式说明：输出一个 JSON，格式见 `CRITIQUE_SCHEMA`；第 1 轮的每个问题都要有一个结论，用 `id` 对应；第 1 轮的解释或修复建议不准确时，在 `correction` 中写出更正后的内容；文字的语言。第 2 轮只判断第 1 轮的问题，不补充新问题，因为第二段 prompt 没有这个要求。

第 2 轮在同一个对话中进行，所以它能看到第 1 轮的输入（包括 `context.md`）和第 1 轮的输出。

### 3. 输出格式

`REVIEW_SCHEMA`（第 1 轮）：

```
{
  findings: [{
    id: string            // c1、c2……
    file: string          // 仓库中的路径
    line: integer         // head 上的行号
    code: string          // 这一行的原文，用来校正行号
    severity: 'high' | 'medium' | 'low'
    category: 'bug' | 'concurrency' | 'null-error' | 'resource-perf'
            | 'pattern' | 'naming' | 'maintainability'
            | 'security' | 'architecture' | 'breaking'
    title: string         // 一句话
    reason: string        // 为什么会出问题
    fix: string           // 修复建议
    thoughts: string      // agent 的想法，可以为空字符串
  }]
}
```

`category` 的 10 个值对应第一段 prompt 中的 10 个关注点。

`CRITIQUE_SCHEMA`（第 2 轮）：

```
{
  verdicts: [{
    id: string                         // 对应第 1 轮的 id
    real: 'yes' | 'no' | 'unsure'      // 是否真会在生产环境中导致 bug
    accurate: 'yes' | 'partly' | 'no'  // 技术解释是否准确
    worth: 'yes' | 'no'                // 修复是否有实际价值
    verdict: 'keep' | 'doubt' | 'reject'  // 成立、存疑、不成立
    reason: string                     // 理由，指出幻觉或过度设计
    correction: string                 // 更正后的说明或修复建议，没有时为空字符串
  }],
  summary: string                      // 对整份审查的一段总结
}
```

两个 schema 都和 `src/schema.js` 的写法相同：全部字段必填，不允许额外字段。

### 4. 命令 `codereview <dir>`

新文件 `src/codereview.js`，导出 `codeReview(dir, options)`：

1. 读第一段 prompt 和 `context.md`，拼出第 1 轮的消息。
2. 把第 1 轮的消息原样写进 `<dir>/codereview/round1-input.md`。审核人可以打开这个文件，确认其中没有第二段 prompt。
3. 发出第 1 轮，等待结果，解析 JSON。
4. 读第二段 prompt，拼出第 2 轮的消息，写进 `<dir>/codereview/round2-input.md`。
5. 在同一个对话中发出第 2 轮，等待结果，解析 JSON。
6. 写出 `<dir>/codereview.json`：

```
{ route: 'api' | 'cli', model: string, createdAt: string, headSha: string,
  hidden: [string],   // 第 1 轮输入中去掉的文件
  review: <第 1 轮的 JSON>, critique: <第 2 轮的 JSON> }
```

`headSha` 取自 `pr.json`。

**失败时**：任何一步失败（`claude -p` 没有登录、模型拒答、超出 max_tokens、JSON 解析失败），命令打印原因，退出码为 1，不写 `codereview.json`。如果目录中有旧的 `codereview.json`，命令先删除它。两个输入文件保留，方便排查。

运行模型的部分叫 backend，有两种。`codeReview` 的 options 可以传入 backend，测试用假的 backend。

- **api backend**（`hasApiKey()` 为 true 时）：用 `@anthropic-ai/sdk`，参数和 `analyze.js` 相同（流式请求、`output_config.format` 用对应的 JSON schema）。第 2 次请求的 messages 是 `[第 1 轮用户消息, 第 1 轮助手回复, 第 2 轮用户消息]`。
- **cli backend**（没有 API key 时）：
  - 第 1 轮：`claude -p --session-id <新 uuid> --tools "" --strict-mcp-config --output-format json --json-schema <REVIEW_SCHEMA>`，消息从 stdin 传入，工作目录是一个新建的空临时目录。
  - 第 2 轮：`claude -p --resume <同一个 uuid>`，其他参数相同，`--json-schema` 换成 `CRITIQUE_SCHEMA`。
  - 两轮结束以后，删除临时目录。

`bin/cli.js`：

- 加命令 `codereview <dir>`。命令结束时打印：问题数，成立、存疑、不成立各几个，以及两个输入文件的路径。
- `review` 命令在 `analyze` 之后、`render` 之前运行 `codereview`。`codereview` 失败时，`review` 打印原因，然后继续 `render`。

`.claude/commands/review-pr.md`（路线 2）：

- `prepare` 之后，在后台运行 `node bin/cli.js codereview <dir>`，然后主会话写 `flows.json`。两件事同时进行。
- `render` 之前，等 `codereview` 结束。`codereview` 失败时，告诉用户原因，然后照样运行 `render`。
- 主会话不读两段 prompt 的文件，也不自己审查代码。

### 5. `render`：合并两轮的结果

`buildPage` 读 `<dir>/codereview.json`。文件不存在时，页面没有这一节。文件中的 `headSha` 和 `pr.json` 的 `headSha` 不同时，页面不使用这个文件，只显示一行：“代码审查的结果已经过期。请重新运行 codereview。”`render` 的输出中也打印这一句。

1. 用 `id` 把每个问题和它的结论合在一起。没有结论的问题按「存疑」处理，并标为“第 2 轮没有给结论”。
2. 用 `code` 校正行号，方法和 `fixStep` 用 anchor 校正步骤相同。找不到 `code` 时，保留 AI 给的行号，并标为“行号没有校正”。文件不在 PR 中时，标为“PR 中没有这个文件”，这个问题没有代码片段。
3. 排序：先按结论（成立、存疑、不成立），再按严重程度（high、medium、low）。
4. 每个问题带一个代码片段：所在行前后各 3 行，每一行标出是否新增、能否评论。
5. 每个问题记下覆盖这一行的步骤（流程 id 和第几步），没有时为空。

`page.codereview` 的内容：合并后的问题列表、第 2 轮的 `summary`、成立、存疑和不成立的数量，以及两个输入文件的路径。

### 6. 页面

「代码审查」一节放在流程和「改动对照」之后、「略看」之前。

```
代码审查                                         成立 3 · 存疑 2 · 不成立 4
AI 分两轮生成：第 1 轮列出问题，第 2 轮逐条质疑。第 1 轮看不到第 2 轮的要求。
第 2 轮总结：……
▸ 看问题列表

  [成立] [high] [bug]  renderHtml 没有转义 </style        src/build.js:184
  理由：……
  修复建议：……
  agent 的想法：……（为空时不显示）
  第 2 轮：真会出问题 · 解释准确 · 值得修。理由：……
  ┌ 182 │ …
  │ 184 │ …   ← 这一行，行首有 +，可以评论
  └ 186 │ …
  [在调试器中看]  [发成评论]

  ─── 低优先级：第 2 轮认为不成立（4 条） ───
  （同样的卡片，颜色变淡）
```

- 这一节没有「已看」。它出现在右边的目录中，但不计入审查进度、「全部看完」和状态检查。
- 结论的颜色：成立用红色，存疑用黄色，不成立用灰色。
- 「在调试器中看」：只在有步骤覆盖这一行时显示。点击以后，页面展开那条流程，调试器跳到那一步。
- 「发成评论」：打开这一行的评论框，并预先填好文字：标题、理由和修复建议。第 2 轮的 `correction` 不为空时，用它代替第 1 轮的理由和修复建议。审核人可以编辑，然后点「添加单条评论」。评论的发送方式和现在相同：用 `serve` 打开时发到 GitHub，直接打开文件时只保存在浏览器中。这一行不在 PR 的 diff 中时，GitHub 不能在这一行评论，所以按钮不可用，并显示原因。
- 代码片段的每一行都能用行首的 + 添加评论，规则和调试器相同。
- 页面说明两个输入文件的路径，供审核人检查隔离。

### 7. 测试

- **隔离**：用假的 backend 和记录读取顺序的 prompt 读取函数，检查 3 件事：
  1. 顺序是：读第一段、第 1 轮、读第二段、第 2 轮。
  2. 第 1 轮的消息中没有第二段 prompt 的文字。
  3. 第 1 轮的消息中没有第二段 prompt 的任何一行非空原文。
  4. `context.md` 中有一个文件段落含有第二段 prompt 的一行时，第 1 轮的消息中这一段被换成说明，`hidden` 列出这个文件。
  5. 格式说明中没有“第 2 轮”“质疑”“批判”这类提示第 2 轮的词。
- **cli backend 的参数**：拼出的参数包含 `--tools ""`、`--strict-mcp-config`，第 2 轮用 `--resume` 和第 1 轮相同的 id。
- **合并和排序**：成立在前，不成立在最后；没有结论的问题按存疑处理；`code` 能校正偏了的行号。
- **render**：没有 `codereview.json` 时，页面数据中没有这一节。`headSha` 不同时，页面数据只有“已经过期”的标记。
- **语言**：`language=en_US` 时，`prepare` 写出的 `pr.json` 的 `lang` 是 `en_US`，`codereview` 读英文 prompt；`zh_TW` 和不合法的值报错；旧的 `lang: 'zh'` 按 `zh_CN` 处理。
- **失败**：假的 backend 抛出错误时，命令删除旧的 `codereview.json`，不写新文件。

### 8. 文档

- README：功能列表加一条；命令表加 `codereview`；写明两轮的隔离方法和两个输入文件。
- CLAUDE.md：代码结构加 `src/codereview.js` 和两个 prompt 文件；写明主会话不读这两个 prompt 文件。

### 9. 语言：在 `.env` 中设置一次

用户在 `.env` 中设置一次语言，整个流程都用这个语言。

- 新的环境变量 `language`（小写）。值的写法是语言在前、地区在后，和系统 locale 相同：
  - `zh_CN`：简体中文。
  - `en_US`：英文。
  - `zh_TW`：繁体中文。名字先预留，这次不做。填 `zh_TW` 时，命令报错：“zh_TW 还不支持，请用 zh_CN 或 en_US。”
- `.env.example` 中写 `language=zh_CN`，所以 `cp .env.example .env` 以后就有这个设置。
- 没有设置时，按 `zh_CN` 处理。值不在上面的列表中时，命令一开始就报错并停止。
- 代码中有一张语言表，每种语言对应：文件名后缀（`zh_CN` 对应 `zh`，`en_US` 对应 `en`，现有的 `instructions.zh.md` 这类文件不改名），以及页面 `<html lang>` 的值（`zh-CN`、`en`）。以后加 `zh_TW` 时，只在这张表中加一行，再加对应的文件。
- 删除 `prepare` 和 `review` 的 `--lang` 参数，语言只有 `.env` 一个来源。README、`bin/cli.js` 的帮助文字和命令表同步修改。
- `prepare` 读 `language`，写进 `pr.json` 的 `lang`（值是 `zh_CN` 或 `en_US`）。后面的步骤（`analyze`、`codereview`、`render`、`serve`）都读 `pr.json` 的 `lang`，不再读环境变量。这样，一个上下文包从头到尾用同一个语言；中途改了 `.env`，只影响下一次 `prepare`。
- 以前的上下文包中，`lang` 是 `zh` 或 `en`。读到这两个值时，分别按 `zh_CN` 和 `en_US` 处理。
- `i18n.js` 现在用 `D.lang !== 'en'` 选文字，要改为按新的值选。
- 语言决定这些内容：
  - 写作要求：`instructions.zh.md` 或 `instructions.en.md`（现在已经这样）。
  - `context.md` 中的标题和说明文字（现在只有中文）。
  - 代码审查的两段 prompt：`code-review-*.zh.md` 或 `code-review-*.en.md`。
  - 两轮格式说明的文字。
  - 审核页的界面文字和 `<html lang>`。
- 不受影响：命令行打印的提示文字仍然是中文。
- 变量名是小写的 `language`。它和 GNU gettext 的 `LANGUAGE`（大写）是两个变量，在 macOS 和 Linux 上不冲突。

### 10. 分支

- 在 `feature/code-review` 上做。这个分支从 main 的 `1fc9c39`（PR #4 合并以后）拉出。PR 的目标分支是 `main`。

## 留给实现者决定的事

- 格式说明的具体文字。要求：按 STE 写，不提第 2 轮。
- `claude -p --output-format json` 的输出中，结构化结果放在哪个字段。实现前先运行一次，确认字段名。
- `--tools ""` 是否真的去掉了全部工具。实现前先运行一次确认。如果不行，改用 `--disallowedTools` 列出全部工具。
- 用户的全局 hooks 和插件是否会加载进 `claude -p` 会话（例如 SessionStart hook）。它们不含第二段 prompt，不影响隔离；但如果它们加入了和审查无关的大段文字，可以试 `--setting-sources` 把它们关掉，以实测为准。
- 卡片的具体样式。要求：沿用页面现有的颜色变量，浅色和深色外观都要能看清。
- 代码片段的行数（暂定前后各 3 行）。

## 附录：两段 prompt 的原文

实现时把下面两段原样写进文件，一字不改。

### 第一段：`prompts/code-review-1.zh.md`

```
对代码变更进行全面审查，重点关注：

**关键问题：**
- Bug 和边界情况
- 线程安全与竞态条件
- 空值安全与错误处理
- 资源泄漏或性能问题

**代码质量：**
- 是否遵循该代码库的既有模式
- 是否使用正确的命名规范
- 可维护性方面的顾虑

**安全性与架构：**
- 安全漏洞
- 架构方面的顾虑
- 潜在的破坏性变更

重点关注可能导致生产环境问题的事项，并解释你的理由。
请明确指出行号并给出修复建议。
```

### 第二段：`prompts/code-review-2.zh.md`

```
对这份代码审查进行批判性分析。针对每个问题回答：

1. 这是否是真正会在生产环境中导致 bug 的问题？
2. 技术解释是否准确？
3. 修复这个问题是否能带来实际价值？

保持怀疑态度。指出任何幻觉式的内容或过度设计。
```
