---
description: 为一个 PR 生成审核导览（不调用 Claude API，由 Claude Code 完成 AI 这一步）
argument-hint: <PR 链接>
---

为这个 PR 生成审核导览：$ARGUMENTS

按顺序做下面的步骤。

1. 运行 `node bin/cli.js prepare $ARGUMENTS`。命令最后一行输出上下文包的目录，下面称为 `<dir>`。如果命令报错说 gh 没有权限，停下来，告诉用户先用 `gh auth login` 登录一个能访问这个仓库的账户。
2. 在后台运行 `node bin/cli.js codereview <dir>`，然后马上做下一步。这个命令运行两轮代码审查，需要几分钟。
   - 不要读 `prompts/code-review-*.md`，也不要自己审查代码。两轮审查由这个命令运行，第 1 轮不能看到第二段 prompt。
3. 读 `<dir>/instructions.md`。这是写作要求，你必须遵守。
4. 读 `<dir>/schema.json`。这是输出格式。
5. 读 `<dir>/context.md`。里面有 PR 说明、文件级别和带行号的代码。需要完整文件时，读 `<dir>/src/` 下的文件。
6. 按 schema 写出 `<dir>/flows.json`。行号用 head 上的行号，也就是 context.md 和 `<dir>/src/` 中的行号。
7. 等第 2 步的命令结束。命令失败时，告诉用户原因，然后照样做下一步。代码审查不是必须的步骤。
8. 运行 `node bin/cli.js render <dir>`。
   - 输出中有“问题”时，按提示修改 flows.json 中的 file 或 anchor。
   - 覆盖检查列出没有归类的新增段时，把这些段加进合适的步骤，或者新增一步。
   - 改完后再运行 render，直到没有问题，覆盖检查通过。
9. 在浏览器中打开 `<dir>/review.html`。macOS 用 `open`，Linux 用 `xdg-open`，Windows 用 `start ""`。
10. 告诉用户三件事：
   - 审核页的路径 `<dir>/review.html`。
   - 代码审查的结果：问题数，以及成立、存疑、不成立各几个。
   - 要把评论发到 GitHub 时，运行 `node bin/cli.js serve <dir>`。要开启状态检查时，加 `--status`。
