# easy-pr-review

AI 写代码很快。作者常常不看代码就提交 PR。easy-pr-review 把一个 PR 变成一份审核导览，让作者和审核人一步一步看完改动。

审核导览是一个 HTML 页面：

- 页面按数据流动的顺序列出流程。每条流程从一个入口开始，例如一个请求、一个事件或一个定时任务。
- 每条流程可以像断点调试一样单步执行。黄色是这一步涉及的代码，▶ 是执行停住的那一行。数据流向显示在步骤说明下面。右边显示调用栈、变量和数据快照，变化的值用黄色标出。
- 调试器默认只显示现在的代码，方便看清流向。新增的行在行号旁边有一条绿线；打开「显示改动」可以看到删除的旧代码。
- 「改动对照」按文件列出全部改动，样式和 GitHub 的 diff 相同。每个改动块标出它属于哪一步，可以点击跳过去。
- 长代码行自动换行，不用左右拖动。也可以关掉自动换行。
- 本例不走的分支、这次新增的调用和审查注意事项都有标记。
- 模型、DTO、配置等文件放在“略看”中，一个文件只有一句说明。
- 覆盖检查把新增的代码按空行分段，确认每一段都在某一步中；删除的代码也要在某一步中说明。漏掉的段和删除会列在页面上。读不到内容的文件和 GitHub 没有返回 diff 的文件也列在这里，覆盖检查不算通过。
- 鼠标移到代码行上，点行首的 + 可以添加评论，也可以写建议修改，用法和 GitHub 相同。删除的行也可以评论。
- 每一项看完后勾「已看」，这一项收起。想再看时点展开，不用取消「已看」。全部看完后，可以让 PR 上的状态检查通过。
- 使用说明和术语表默认收起，页面一打开就是流程总览。
- 「代码审查」一节由 AI 分两轮生成：第 1 轮列出问题，第 2 轮在同一个对话中逐条质疑并纠正第 1 轮。成立的问题排在前面，被否掉的问题排在最后。每个问题可以跳到对应的步骤，也可以填进评论框发到 GitHub。这一节不计入审查进度。
- 页面有浅色和深色两种外观，颜色和 GitHub 相同。默认跟随系统设置，也可以在页头切换。

示例：[`examples/pr-2/`](examples/pr-2/) 中是这个仓库的 PR #2 的审核导览，由方式 2（cli）生成。PR #2 修改了已有的代码，是这个工具的典型使用场景。下载其中的 `review.html`，用浏览器打开即可。`flows.json` 是生成审核页用的数据。

设计稿：[easy-pr-review 设计稿](https://claude.ai/artifact/D6CM8LrJH9G1nCLDSAVA9X)。第一行是审核页的第一版设计和从 PR 链接生成审核页的步骤；第二行是「代码审查」一节的两个排版方案，审核页用了方案 B（评论线程）。

## 安装

需要 Node.js 20.12 或更高版本，以及已经登录的 [GitHub CLI](https://cli.github.com/)（`gh auth login`）。`gh` 的账户必须能访问要审核的仓库。

```bash
git clone https://github.com/LilMuh/easy-pr-review.git
cd easy-pr-review
npm install
cp .env.example .env
```

然后在 `.env` 中设置语言，格式是“语言_地区”，例如 `language=zh_CN`（简体中文）、`language=zh_TW`（繁體中文）、`language=en_US`（英文）。默认是 `zh_CN`。整个流程都用这个语言：

- AI 写的流程和审查结果用这个语言。提示词只有中文和英文两份：中文的各个地区用中文的提示词，其他语言用英文的提示词，再要求 AI 用这个语言写。
- 审核页的界面文字内置简体中文和英文。其他语言在第一次 `prepare` 时由 AI 翻译，翻译结果检查以后缓存在 `.review/_ui/` 中。翻译失败时，界面先用内置的文字。
- `prepare` 把语言写进上下文包，所以以后修改 `.env`，只影响下一次 `prepare`。

## 两种方式

生成流程这一步需要 AI。你可以选择下面任意一种方式。

### 方式 1（api key）：有 Claude API key

1. 在 `.env` 中填入 key：`ANTHROPIC_API_KEY=sk-ant-...`。Claude Code 的订阅登录不是 API key，要用 Claude Console 中创建的 key。
2. 运行：

   ```bash
   node bin/cli.js review https://github.com/<owner>/<repo>/pull/<n> --serve
   ```

工具依次拉取 PR、调用 Claude 生成流程、生成审核页，然后在本地打开审核页。默认模型是 `claude-opus-5`，可以用 `EASY_PR_REVIEW_MODEL` 修改。

### 方式 2（cli）：没有 API key，用 Claude Code

1. 不设置 `ANTHROPIC_API_KEY`，或者留空。不需要创建 `.env`；复制 `.env.example` 也可以，这一行在里面是注释掉的。
2. 在这个仓库的目录中打开 Claude Code。
3. 输入：

   ```
   /review-pr https://github.com/<owner>/<repo>/pull/<n>
   ```

Claude Code 运行 `prepare`，读取上下文，写出 `flows.json`，运行 `render`，然后用 `serve` 在浏览器中打开审核页。步骤见 [`.claude/commands/review-pr.md`](.claude/commands/review-pr.md)。

## 命令

| 命令 | 作用 |
|---|---|
| `review <PR链接> [--serve] [--status]` | 一键完成全部步骤。没有 API key 时，在 prepare 之后停下来 |
| `prepare <PR链接> [--rules 文件]` | 拉取 PR，给文件分级，写出上下文包 `.review/<owner>-<repo>-<n>/` |
| `analyze <dir>` | 调用 Claude API，写出 `<dir>/flows.json` |
| `codereview <dir>` | 两轮代码审查，写出 `<dir>/codereview.json` |
| `render <dir> [--flows 文件] [--out 文件]` | 校正行号，做覆盖检查，写出 `<dir>/review.html` |
| `serve <dir> [--port 4173] [--status] [--no-open]` | 在本地打开审核页，并自动打开浏览器。端口被占用时用下一个端口 |

## 代码审查怎样保证第 1 轮看不到第二段 prompt

同一次模型调用中，没有办法让模型只看到两段中的一段。所以 `codereview` 命令分两次发出，在同一个对话中进行：

1. 第 1 轮的消息只有第一段 prompt、输出格式说明和 `context.md`。`context.md` 中含有第二段 prompt 原文的文件段落被换成一行说明，页面列出这些文件。
2. 第 1 轮返回以后，命令把第二段 prompt 作为下一条消息发出。
3. 有 API key 时，命令调用两次 Claude API，第 2 次请求带上第 1 轮的问答。没有 API key 时，命令用 `claude -p` 运行一个新会话：不给工具，在空的临时目录中运行，第 2 轮用 `--resume` 接着同一个会话。
   - `claude -p` 默认用 `claude-opus-4-8`，可以用环境变量 `EASY_PR_REVIEW_CLI_MODEL` 改。默认模型（Opus 5.5 1M）在实测中拦截了审查请求。
   - 系统提示写明用项目的语言输出。全局 CLAUDE.md 指定了别的语言时，以项目的 `language` 为准。
   - 每一轮最多运行 15 分钟。

两轮的完整输入保存在 `<dir>/codereview/round1-input.md` 和 `round2-input.md` 中，可以打开检查。

`codereview` 失败时，不影响其他步骤，页面不显示这一节。`codereview.json` 记下 PR 的 head 和语言。作者推了新 commit，或者在 `.env` 中改了语言，然后重新运行 `prepare` 以后，旧的结果标为过期，页面不使用它。

## 评论和状态检查

- 直接打开 `review.html` 时，评论和勾选只保存在这个浏览器中。要把这些评论发到 GitHub，点页头的「导出评论」，再在 `serve` 打开的页面中点「导入本地评论」。导入的评论标为“还没有发出”，可以一条一条发，也可以全部发出。两个页面的地址不同，浏览器不让它们共用存储，所以要用文件带过去。
- 用 `serve` 打开时，评论会发到 PR 对应的代码行上。PR 上已有的行评论也会显示在审核页中。
- 加 `--status` 时，工具先把状态检查 `easy-pr-review` 设为没有通过。全部看完后，页面把它设为通过。要让这个检查拦住合并，在 GitHub 的分支保护规则中把 `easy-pr-review` 设为必须通过的检查。
- 勾选进度保存在浏览器中，按 PR 保存。每一步有一个指纹，由文件名和这一步的代码算出。作者推了新 commit、重新生成审核页后，代码变了的步骤标为“代码变了”，所在的项要重新勾「已看」。代码没变的步骤保留进度。
- 本地服务只监听 127.0.0.1。它每次启动时生成一个随机 token，只写进它返回的页面；没有这个 token 的请求都被拒绝。它还检查 `Host`，只接受 `127.0.0.1` 和 `localhost`。这样，你在浏览器中打开的其他网站不能用你的 GitHub 账户发评论，也不能改状态检查。
- 状态检查只能约束正常的流程。作者自己可以用 `gh` 直接设置状态，工具不能阻止。

## 分级规则

工具按规则把每个文件分到一个级别：

| 级别 | 含义 | 页面上怎么显示 |
|---|---|---|
| `detail` | 要细看的业务代码 | 流程中的步骤和分支 |
| `entry` | 只注册入口的代码 | 流程的入口步骤 |
| `skim` | 模型、DTO、查询、接口、配置、文档、样式、界面文字 | 略看：名字、标签和一句话 |
| `test` | 测试 | 测试和自动核对 |
| `auto` | 生成的文件、基线文件、删除的文件 | 测试和自动核对 |

工具自带一套默认规则，见 `src/classify.js`。默认的 test 规则包括 `*Test.java`、`*.test.*`、`*.spec.*`、`test_*.py`、`*_test.py`、`*_test.go`，以及 `__tests__/`、`test/`、`tests/` 目录。默认的 skim 规则包括样式文件 `*.css`、`*.scss`、`*.less`，翻译文件 `*.xlf`，`i18n/` 和 `locales/` 目录，以及 `i18n.*` 文件。

每个项目的目录结构不同。被审仓库的根目录可以放一个 `.easy-pr-review.json`，补充默认规则没有覆盖的文件。这个文件中的规则和默认规则同时生效。格式：

```json
{
  "tiers": {
    "auto": [{ "path": "examples/**" }],
    "skim": [{ "path": "**/dto/**" }, { "contains": "^@Entity" }],
    "entry": [{ "path": "**/controllers/**" }]
  }
}
```

`path` 是 glob，`contains` 是对文件内容的正则。工具按 auto、test、skim、entry、detail 的顺序匹配，第一个匹配的级别生效。都不匹配的文件归到 `detail`。因为 test 排在 skim 和 detail 前面，测试文件总是归到 test。

不想用默认规则时，在文件中写 `"extends": false`。这时只用这个文件中的规则。

## 限制

- 工具只读 head 上的文件。大文件只把新增块和删除位置前后 40 行交给 AI。
- AI 写的行号可能有偏差。render 用 anchor 校正行号；找不到 anchor 的步骤会被去掉，并在输出中列出。anchor 在文件中出现多次、最近的一处又离 start 超过 10 行时，可能匹配了另一处相同的代码，render 保留这一步，也在输出中列出。
- 页面中的变量和数据是 AI 编的示例值，不是真实数据。
- 分级规则按文件分级。样式和逻辑写在同一个文件中时（例如 Vue 单文件组件、Angular 组件的内联样式），工具不能把它们分开。这个文件归到 detail，其中的样式段不在任何一步中，所以列在“没有归类的改动”中。

## 待办

- [ ] 实际测试方式 1（api key）。作者目前没有 API key，所以 `analyze` 还没有真正调用过 Claude API。要确认的是：在 beta 流式接口上，`fallbacks: 'default'` 和 `output_config.format` 能不能一起使用。
- [ ] 悬停变量名，看它后面用在哪里。现在每一步只带当前行前后 8 行代码，看不到变量后面的用法。做法分两步：
  - 第一版按名字匹配：render 把细看文件的全文放进页面。悬停一个名字时，代码中同名的地方全部高亮；弹出的小框列出同一个方法内后面用到它的每一行，属于某一步的行可以点击跳过去。方法范围按大括号或缩进确定。限制：不同作用域中的同名变量会混在一起，跨文件的调用找不到。
  - 以后改成精确分析：prepare 时用 tree-sitter 这类工具算出每个变量真正的定义和引用。结果准确，但每种语言要单独支持。
- [ ] 跨电脑、多人共享审查进度。现在进度只保存在一个浏览器中。可以考虑把进度存到 GitHub 上，例如 PR 的一条隐藏评论。
- [ ] 审核页改用 React + Primer React，再用 Vite 打包成单文件。现在的审核页没有用框架，只是照着 Primer 的颜色和尺寸手写了样式。满足下面任意一条时，做这项改动：
  - 页面要加更多交互，例如多人同时审核、筛选、键盘快捷键面板。
  - 外观要和 GitHub 完全一致，直接用 Primer 的组件。
  - 还有别人要一起维护这个模板。
