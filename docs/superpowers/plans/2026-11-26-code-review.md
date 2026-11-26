# 代码审查一节 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 审核页加「代码审查」一节。AI 先按第一段 prompt 审查，再在同一个对话中按第二段 prompt 纠正；第 1 轮的输入中没有第二段 prompt。语言在 `.env` 中用 `language` 设置一次。

**架构：** 新命令 `codereview <dir>` 由代码运行两轮（prompt chaining）。有 API key 时用 Anthropic SDK，没有时用 `claude -p` 和 `--resume`。结果写进 `<dir>/codereview.json`；`buildPage` 合并两轮、校正行号、排序；`review.js` 画出这一节。

**技术栈：** Node.js 20.12+ ESM，`node:test`，`@anthropic-ai/sdk`，Claude Code CLI（`claude -p`）。不加新依赖。

**设计文档：** `docs/superpowers/specs/2026-11-26-code-review-design.md`。执行者要同时读设计文档和本计划。

## 全局约束

- Node.js 20.12+，ESM，依赖只有 `@anthropic-ai/sdk`。
- 文档、注释和界面文字按 ASD-STE100 写。注释用中文和英文各写一行，中文在前。方法注释每种语言只写一行。
- 审核页是单文件。样式写进 `template/review.css`，界面文字写进 `template/i18n.js`（中英文两份），逻辑写进 `template/review.js`。
- 两段 prompt 的中文原文见设计文档附录，一字不改。
- `language` 的值：`zh_CN`、`en_US`；`zh_TW` 报错 “zh_TW 还不支持，请用 zh_CN 或 en_US。”；没有设置时为 `zh_CN`。
- 「代码审查」一节没有「已看」，不计入审查进度、「全部看完」和状态检查。
- 每个任务结束时运行 `npm test`，全部通过后提交。提交说明用中文。

## 与设计文档的差异

- 设计文档第 4 节写“第 1 轮返回以后，代码才读第二段 prompt”，第 7 节的测试检查读取顺序。但第 2 节要求在拼第 1 轮的消息之前，按第二段 prompt 的原文去掉段落，所以代码必须先读第二段 prompt。隔离的对象是模型的输入，不是代码的读取顺序。本计划改为：代码可以先读第二段 prompt，用来过滤；测试检查第 1 轮发给模型的消息中没有第二段 prompt 的任何一行，并且第二段 prompt 只出现在第 2 轮的消息中。
- 第 1 轮没有问题时（`findings` 为空），不运行第 2 轮，`critique` 写 `{ verdicts: [], summary: '' }`。设计文档没有说这种情况。

## Review Focus

1. `context.md` 很大（PR #4 约 190KB）：`claude -p` 从 stdin 读消息，不能放进命令行参数，否则超过参数长度限制。Task 3 的测试检查消息不在 args 中。
2. 本机没有 `claude` 命令或没有登录：`codereview` 打印清楚的原因，`review` 继续 `render`。Task 3 和 Task 4 测试。
3. 第 2 轮返回的 `id` 和第 1 轮对不上（多出、缺少、重复）：多出的结论忽略，缺少的按存疑处理，重复的只用第一个。Task 5 测试。
4. AI 写的文字中有 HTML（例如 `</style`、`<script>`）：页面必须转义。Task 6 测试 `renderHtml` 的输出中这段文字已转义。
5. 第 1 轮没有问题：不运行第 2 轮，页面显示“没有发现问题”。Task 4 和 Task 6 测试。

---

### Task 1: 语言在 `.env` 中设置

**Files:**
- Create: `src/language.js`
- Modify: `bin/cli.js`（删除 `--lang`，读 `process.env.language`，改帮助文字）
- Modify: `src/prepare.js:26`（`prepare` 的 `lang`）、`src/prepare.js:74`（`instructions`）、`src/prepare.js:122`（`context` 的标题按语言）
- Modify: `src/build.js`（`page.lang`、`page.htmlLang`）
- Modify: `template/i18n.js:3`、`template/review.js`（`document.documentElement.lang`）
- Modify: `.env.example`（只在末尾追加 `language=zh_CN`，不读取、不改其他行；本会话的规则不允许读这个文件，用 `printf '\nlanguage=zh_CN\n' >> .env.example`）
- Modify: `README.md`、`CLAUDE.md`（命令表去掉 `--lang`，写明 `language`）
- Test: `test/core.test.js`

**Interfaces:**
- Produces:
  - `LANGUAGES`：`{ zh_CN: { file: 'zh', html: 'zh-CN' }, en_US: { file: 'en', html: 'en' } }`
  - `resolveLanguage(value: string | undefined) -> 'zh_CN' | 'en_US'`：`undefined` 或空字符串返回 `'zh_CN'`；`'zh_TW'` 抛出 “zh_TW 还不支持，请用 zh_CN 或 en_US。”；其他值抛出 “language 只能是 zh_CN 或 en_US：<值>”。
  - `normalizeLang(lang: string) -> 'zh_CN' | 'en_US'`：`'zh'` → `'zh_CN'`，`'en'` → `'en_US'`，已经是新值时原样返回，其他值返回 `'zh_CN'`。
  - `prepare(url, { lang, rulesPath, outRoot })`：`lang` 是 `'zh_CN' | 'en_US'`，默认 `'zh_CN'`。
  - `instructions(lang)`：按 `LANGUAGES[normalizeLang(lang)].file` 选文件。
  - `context(meta, dir)`：标题和说明按 `meta.lang` 选中文或英文。
  - `buildPage` 返回的 `page.lang` 是 `normalizeLang(meta.lang)`，新增 `page.htmlLang`。

- [ ] **Step 1: 写失败的测试**

```js
test('resolveLanguage 读 language 的值', () => {
  assert.equal(resolveLanguage(undefined), 'zh_CN');
  assert.equal(resolveLanguage('en_US'), 'en_US');
  assert.throws(() => resolveLanguage('zh_TW'), /zh_TW 还不支持/);
  assert.throws(() => resolveLanguage('fr_FR'), /只能是 zh_CN 或 en_US/);
});

test('旧的 lang 值按新的值处理', () => {
  assert.equal(normalizeLang('zh'), 'zh_CN');
  assert.equal(normalizeLang('en'), 'en_US');
});

test('instructions 和 context 按语言选文字', () => {
  assert.match(instructions('en_US'), /[A-Za-z]/);
  assert.equal(instructions('zh'), instructions('zh_CN'));
  const meta = { url: 'u', title: 't', body: '', files: [], lang: 'en_US' };
  assert.ok(!/[一-鿿]/.test(context(meta, os.tmpdir())));
});
```

另外修改已有测试的 `fixture`：`pr.json` 的 `lang` 改为 `'zh_CN'`，并加一句 `assert.equal(a.lang, 'zh_CN')` 和 `assert.equal(a.htmlLang, 'zh-CN')`。

- [ ] **Step 2: 运行测试，确认失败**

Run: `npm test`
Expected: FAIL，`resolveLanguage` 没有定义。

- [ ] **Step 3: 实现 `src/language.js`，修改 `prepare.js`、`build.js`、`bin/cli.js`**

`bin/cli.js`：`main()` 在 `loadEnv()` 之后调用 `resolveLanguage(process.env.language)`，所有命令都先做这一步。`prepare` 和 `review` 把结果传给 `prepare()`。帮助文字去掉 `--lang`，加一行 `language  语言：zh_CN 或 en_US，默认 zh_CN`。

- [ ] **Step 4: 修改 `template/i18n.js` 和 `template/review.js`**

`i18n.js`：`const ZH = D.lang !== 'en_US';`。`review.js`：`document.documentElement.lang = D.htmlLang;`。两处的注释同步修改。

- [ ] **Step 5: 追加 `.env.example`，修改 README 和 CLAUDE.md**

- [ ] **Step 6: 运行测试，确认通过**

Run: `npm test`
Expected: 全部通过。再运行 `node bin/cli.js render .review/LilMuh-easy-pr-review-2`，确认旧的上下文包（`lang: 'zh'`）照样生成中文页面。

- [ ] **Step 7: 提交**

```bash
git add -A && git commit -m "语言改为在 .env 中用 language 设置一次；删除 --lang 参数"
```

---

### Task 2: Prompt 文件、输出格式和每一轮的消息

**Files:**
- Create: `prompts/code-review-1.zh.md`、`prompts/code-review-2.zh.md`（设计文档附录的原文，一字不改）
- Create: `prompts/code-review-1.en.md`、`prompts/code-review-2.en.md`（翻译，按 STE 写，交用户确认）
- Modify: `src/schema.js`（导出 `obj`、`str`、`strs`）
- Create: `src/codereview.js`（本任务只写消息和 schema 部分）
- Test: `test/codereview.test.js`

**Interfaces:**
- Consumes: `LANGUAGES`、`normalizeLang`（Task 1）。
- Produces（都从 `src/codereview.js` 导出）：
  - `REVIEW_SCHEMA`、`CRITIQUE_SCHEMA`：字段和枚举值按设计文档第 3 节，含 `thoughts` 和 `correction`。
  - `readPrompt(round: 1 | 2, lang) -> string`：读 `prompts/code-review-<round>.<file>.md`。
  - `hidePrompt(contextText: string, prompt2: string) -> { text: string, hidden: string[] }`：按 `## ` 开头的段落检查，段落中含有 `prompt2` 的任意一行非空原文（去掉首尾空白后比较）时，整段换成 `## <路径>\n\n<说明>`；说明中文为“这个文件的改动没有提供给本次审查。”，英文为 “The changes of this file are not part of this review.”。
  - `round1Message(prompt1, contextText, lang) -> string`：顺序是 prompt1、格式说明、`contextText`。
  - `round2Message(prompt2, lang) -> string`：顺序是 prompt2、格式说明。

- [ ] **Step 1: 写失败的测试**

```js
test('中文 prompt 是用户给的原文', () => {
  assert.ok(readPrompt(1, 'zh_CN').startsWith('对代码变更进行全面审查，重点关注：'));
  assert.ok(readPrompt(2, 'zh_CN').includes('保持怀疑态度。指出任何幻觉式的内容或过度设计。'));
});

test('第 1 轮的消息中没有第二段 prompt，也不提第 2 轮', () => {
  for (const lang of ['zh_CN', 'en_US']) {
    const p2 = readPrompt(2, lang);
    const msg = round1Message(readPrompt(1, lang), '## a.js\n\ncode', lang);
    for (const line of p2.split('\n').map((l) => l.trim()).filter(Boolean)) assert.ok(!msg.includes(line), line);
    assert.ok(!/第 ?2 ?轮|第二轮|质疑|批判|second round|critique|critic/i.test(msg));
  }
});

test('hidePrompt 去掉含有第二段 prompt 的段落', () => {
  const p2 = '第一行\n\n保持怀疑态度。';
  const ctx = '## a.js\n\nconst a = 1;\n\n## docs/x.md\n\n+保持怀疑态度。\n';
  const { text, hidden } = hidePrompt(ctx, p2);
  assert.deepEqual(hidden, ['docs/x.md']);
  assert.ok(text.includes('const a = 1;'));
  assert.ok(!text.includes('保持怀疑态度。'));
});

test('两个 schema 的字段都必填', () => {
  const f = REVIEW_SCHEMA.properties.findings.items;
  assert.deepEqual(f.required.sort(), ['category', 'code', 'file', 'fix', 'id', 'line', 'reason', 'severity', 'thoughts', 'title']);
  assert.ok(CRITIQUE_SCHEMA.properties.verdicts.items.required.includes('correction'));
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `npm test`
Expected: FAIL，`src/codereview.js` 不存在。

- [ ] **Step 3: 写 4 个 prompt 文件，实现上面的导出**

格式说明的要求（中英文各一份，按 STE 写）：输出一个 JSON；行号用 head 上的行号；`code` 写这一行的原文；没有不同的看法时 `thoughts` 写空字符串；第 2 轮每个问题都要有结论，用 `id` 对应，解释或修复建议不准确时写 `correction`；全部文字用这个语言写。第 1 轮的格式说明不提第 2 轮。

- [ ] **Step 4: 运行测试，确认通过**

Run: `npm test`
Expected: 全部通过。

- [ ] **Step 5: 提交**

```bash
git add -A && git commit -m "代码审查：两段 prompt、输出格式和每一轮的消息"
```

---

### Task 3: 两种 backend

**Files:**
- Modify: `src/codereview.js`
- Test: `test/codereview.test.js`

**Interfaces:**
- Consumes: `REVIEW_SCHEMA`、`CRITIQUE_SCHEMA`（Task 2），`hasApiKey`、`DEFAULT_MODEL`（`src/analyze.js`）。
- Produces:
  - backend 对象：`{ route: 'api' | 'cli', model: string, first(message: string, schema) -> Promise<object>, next(message: string, schema) -> Promise<object>, close() -> Promise<void> }`。`first` 开始对话，`next` 在同一个对话中继续。
  - `apiBackend({ model }) -> backend`：`first` 发 `[user]`；`next` 发 `[user1, assistant1, user2]`。参数和 `analyze.js` 相同。拒答或 `max_tokens` 时抛出错误，文字和 `analyze.js` 相同。
  - `cliArgs({ sessionId, resume, schema }) -> string[]`：
    - 第 1 轮：`['-p', '--session-id', id, '--tools', '', '--strict-mcp-config', '--output-format', 'json', '--json-schema', JSON.stringify(schema)]`
    - 第 2 轮：把 `'--session-id', id` 换成 `'--resume', id`，其他相同。
  - `parseCliOutput(stdout: string) -> object`：从 `claude -p --output-format json` 的输出中取出结构化结果。字段名在 Step 1 中确认。
  - `cliBackend({ run }) -> backend`：`run(args, { input, cwd }) -> Promise<string>` 默认用 `child_process.execFile('claude', …)`，消息从 stdin 传入。`first` 之前用 `fs.mkdtempSync(os.tmpdir() + '/epr-cr-')` 建工作目录，`close` 删除它。`claude` 不存在（`ENOENT`）时抛出 “没有找到 claude 命令。请安装 Claude Code 并登录，或者在 .env 中设置 ANTHROPIC_API_KEY。”
  - `pickBackend() -> backend`：`hasApiKey()` 为 true 时用 `apiBackend`，否则用 `cliBackend`。

- [ ] **Step 1: 先确认 `claude -p` 的行为（不写代码）**

在一个空临时目录中运行两次，确认 3 件事：输出 JSON 中结构化结果所在的字段；`--tools ''` 以后会话没有工具（问它“列出你能用的工具”）；`--resume` 能接着同一个对话（第 2 次问“我第一句话说了什么”）。

```bash
cd "$(mktemp -d)" && id=$(uuidgen | tr A-Z a-z)
echo '列出你能用的工具，没有就回答 none。' | claude -p --session-id $id --tools '' --strict-mcp-config --output-format json --json-schema '{"type":"object","properties":{"tools":{"type":"string"}},"required":["tools"],"additionalProperties":false}'
echo '我第一句话问了什么？' | claude -p --resume $id --tools '' --strict-mcp-config --output-format json --json-schema '{"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"],"additionalProperties":false}'
```

Expected: 第 1 次的结构化结果是 none；第 2 次的回答提到“工具”。把字段名写进 `parseCliOutput`。如果 `--tools ''` 没有去掉工具，改用 `--disallowedTools` 列出全部工具，并改测试。

- [ ] **Step 2: 写失败的测试**

```js
test('cliArgs 第 1 轮不给工具，第 2 轮接着同一个会话', () => {
  const a = cliArgs({ sessionId: 'x', schema: REVIEW_SCHEMA });
  const b = cliArgs({ resume: 'x', schema: CRITIQUE_SCHEMA });
  assert.deepEqual(a.slice(0, 6), ['-p', '--session-id', 'x', '--tools', '', '--strict-mcp-config']);
  assert.deepEqual(b.slice(0, 3), ['-p', '--resume', 'x']);
});

test('cliBackend 从 stdin 传消息，两轮用同一个 id', async () => {
  const calls = [];
  const run = async (args, opts) => { calls.push({ args, opts }); return '<Step 1 确认的输出样例>'; };
  const be = cliBackend({ run });
  await be.first('M1', REVIEW_SCHEMA);
  await be.next('M2', CRITIQUE_SCHEMA);
  await be.close();
  assert.equal(calls[0].opts.input, 'M1');
  assert.ok(!calls[0].args.includes('M1'));
  assert.equal(calls[0].args[2], calls[1].args[2]);
  assert.ok(!fs.existsSync(calls[0].opts.cwd));
});

test('没有 claude 命令时给出清楚的原因', async () => {
  const run = async () => { throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }); };
  await assert.rejects(cliBackend({ run }).first('M', REVIEW_SCHEMA), /没有找到 claude 命令/);
});
```

- [ ] **Step 3: 运行测试，确认失败**

Run: `npm test`
Expected: FAIL，`cliArgs` 没有定义。

- [ ] **Step 4: 实现 Interfaces 中的函数**

- [ ] **Step 5: 运行测试，确认通过**

Run: `npm test`
Expected: 全部通过。

- [ ] **Step 6: 提交**

```bash
git add -A && git commit -m "代码审查：api 和 cli 两种 backend"
```

---

### Task 4: `codeReview` 运行两轮，命令 `codereview`

**Files:**
- Modify: `src/codereview.js`
- Modify: `bin/cli.js`（命令 `codereview`；`review` 在 `analyze` 之后运行它，失败时打印原因并继续 `render`；帮助文字）
- Modify: `.claude/commands/review-pr.md`（`prepare` 之后在后台运行 `codereview`；`render` 之前等它结束；失败时照样 `render`；主会话不读两段 prompt 的文件，也不自己审查代码）
- Modify: `README.md`（功能列表、命令表、隔离方法和两个输入文件）、`CLAUDE.md`（代码结构加 `src/language.js`、`src/codereview.js`、`src/codereview-page.js` 和 4 个 prompt 文件；写明主会话不读这些 prompt 文件）
- Test: `test/codereview.test.js`

**Interfaces:**
- Consumes: Task 2 的消息函数，Task 3 的 backend。
- Produces:
  - `codeReview(dir, { backend = pickBackend(), prompts = readPrompt } = {}) -> Promise<{ findings: number, keep: number, doubt: number, reject: number, inputs: [string, string] }>`
  - 写出 `<dir>/codereview/round1-input.md`、`<dir>/codereview/round2-input.md`、`<dir>/codereview.json`（字段按设计文档第 4 节：`route`、`model`、`createdAt`、`headSha`、`hidden`、`review`、`critique`）。
  - 开始时删除旧的 `codereview.json`。任何一步失败时不写 `codereview.json`，抛出原错误。无论成功失败都调用 `backend.close()`。
  - `findings` 为空时不调用 `backend.next`，`critique` 写 `{ verdicts: [], summary: '' }`，`round2-input.md` 不写。

- [ ] **Step 1: 写失败的测试**

用一个带 `pr.json`（`headSha: 'abc1234'`，`lang: 'zh_CN'`）和 `context.md` 的临时目录，以及假的 backend：

```js
function fakeBackend(review, critique, log = []) {
  return { route: 'api', model: 'm',
    first: async (m) => { log.push(['first', m]); return review; },
    next: async (m) => { log.push(['next', m]); return critique; },
    close: async () => { log.push(['close']); } };
}

test('codeReview 先发第一段，再在同一个对话中发第二段', async () => {
  const log = [];
  const dir = crFixture('## a.js\n\nconst a = 1;\n');
  await codeReview(dir, { backend: fakeBackend(REVIEW_1, CRITIQUE_1, log) });
  assert.deepEqual(log.map((x) => x[0]), ['first', 'next', 'close']);
  const p2 = readPrompt(2, 'zh_CN');
  assert.ok(!log[0][1].includes('保持怀疑态度'));
  assert.ok(log[1][1].startsWith(p2.trim().split('\n')[0]));
  assert.equal(fs.readFileSync(path.join(dir, 'codereview/round1-input.md'), 'utf8'), log[0][1]);
  const out = JSON.parse(fs.readFileSync(path.join(dir, 'codereview.json'), 'utf8'));
  assert.equal(out.headSha, 'abc1234');
  assert.deepEqual(out.hidden, []);
});

test('第 1 轮没有问题时不运行第 2 轮', async () => {
  const log = [];
  const dir = crFixture('## a.js\n\nx\n');
  await codeReview(dir, { backend: fakeBackend({ findings: [] }, null, log) });
  assert.deepEqual(log.map((x) => x[0]), ['first', 'close']);
});

test('codeReview 失败时删除旧结果，不写新结果', async () => {
  const dir = crFixture('## a.js\n\nx\n');
  fs.writeFileSync(path.join(dir, 'codereview.json'), '{}');
  const be = { ...fakeBackend(), first: async () => { throw new Error('boom'); } };
  await assert.rejects(codeReview(dir, { backend: be }), /boom/);
  assert.ok(!fs.existsSync(path.join(dir, 'codereview.json')));
});
```

`REVIEW_1` 有两个问题（`c1`、`c2`），`CRITIQUE_1` 对应两个结论。`crFixture(contextText)` 在测试文件中定义。

- [ ] **Step 2: 运行测试，确认失败**

Run: `npm test`
Expected: FAIL，`codeReview` 没有定义。

- [ ] **Step 3: 实现 `codeReview`，接上 `bin/cli.js`**

`codereview` 命令打印：问题数，成立、存疑、不成立各几个，两个输入文件的路径。失败时打印原因，退出码为 1。

- [ ] **Step 4: 改 `review-pr.md`、README 和 CLAUDE.md**

- [ ] **Step 5: 运行测试，确认通过**

Run: `npm test`
Expected: 全部通过。

- [ ] **Step 6: 提交**

```bash
git add -A && git commit -m "代码审查：codereview 命令运行两轮，review 和 /review-pr 接上这一步"
```

---

### Task 5: 合并两轮的结果给页面用

**Files:**
- Create: `src/codereview-page.js`
- Modify: `src/build.js`（`buildPage` 调用它，结果放在 `page.codereview`；过期时 `problems` 加一条“代码审查的结果已经过期。请重新运行 codereview。”）
- Test: `test/codereview.test.js`

**Interfaces:**
- Consumes: `fixStep`（`src/build.js`）。
- Produces:
  - `codeReviewPage(doc, meta, sources, flows) -> null | { stale: true } | { summary, counts: { keep, doubt, reject }, hidden, inputs, findings }`
    - `doc` 为 null 时返回 null；`doc.headSha !== meta.headSha` 时返回 `{ stale: true }`。
    - `findings` 的每一项：第 1 轮的全部字段，加 `verdict`（`'keep' | 'doubt' | 'reject'`）、`critique`（第 2 轮的那一条或 null）、`noVerdict`（布尔）、`lineFixed`（布尔）、`missingFile`（布尔）、`snippet`（`[[行号, 标记 '+'|' ', 代码, 能否评论 0|1]]`，前后各 3 行）、`step`（`{ flow, n } | null`）。
    - 排序：`keep`、`doubt`、`reject`；同一结论中按 `high`、`medium`、`low`。
    - 结论的 `id` 重复时只用第一个；多出的结论忽略。

- [ ] **Step 1: 写失败的测试**

```js
test('codeReviewPage 按结论和严重程度排序，没有结论的按存疑', () => {
  const page = codeReviewPage(DOC, META, SOURCES, FLOWS);
  assert.deepEqual(page.findings.map((f) => [f.id, f.verdict]), [['c2', 'keep'], ['c3', 'doubt'], ['c1', 'reject']]);
  assert.equal(page.findings.find((f) => f.id === 'c3').noVerdict, true);
  assert.deepEqual(page.counts, { keep: 1, doubt: 1, reject: 1 });
});

test('codeReviewPage 用 code 校正行号，并找出覆盖这一行的步骤', () => {
  const f = codeReviewPage(DOC, META, SOURCES, FLOWS).findings.find((x) => x.id === 'c2');
  assert.equal(f.line, 5);
  assert.equal(f.lineFixed, true);
  assert.deepEqual(f.step, { flow: 'f', n: 0 });
  assert.equal(f.snippet.find((r) => r[0] === 5)[3], 1);
});

test('codeReviewPage 处理过期、缺文件和重复的结论', () => {
  assert.deepEqual(codeReviewPage({ ...DOC, headSha: 'old' }, META, SOURCES, FLOWS), { stale: true });
  assert.equal(codeReviewPage(null, META, SOURCES, FLOWS), null);
  const p = codeReviewPage(DOC_WITH_MISSING_FILE_AND_DUP, META, SOURCES, FLOWS);
  assert.equal(p.findings.find((f) => f.id === 'c9').missingFile, true);
  assert.deepEqual(p.findings.find((f) => f.id === 'c9').snippet, []);
});
```

`DOC`、`META`、`SOURCES`、`FLOWS` 在测试文件中定义：`c1` 不成立，`c2` 成立且 AI 给的行号是 3、`code` 在第 5 行，`c3` 没有结论；`FLOWS` 有一步覆盖第 4–6 行；`META.files` 中第 5 行可以评论。

- [ ] **Step 2: 运行测试，确认失败**

Run: `npm test`
Expected: FAIL，`codeReviewPage` 没有定义。

- [ ] **Step 3: 实现 `codeReviewPage`，接进 `buildPage`**

行号校正调用 `fixStep({ start: line, end: line, line, anchor: code }, lines)`；返回 `missing` 时保留原行号，`lineFixed` 为 false。

- [ ] **Step 4: 运行测试，确认通过**

Run: `npm test`
Expected: 全部通过。

- [ ] **Step 5: 提交**

```bash
git add -A && git commit -m "代码审查：合并两轮的结果，校正行号，排序"
```

---

### Task 6: 页面上的「代码审查」一节

**Files:**
- Modify: `template/review.js`（新的条目种类 `review`；画卡片；「在调试器中看」；「发成评论」）
- Modify: `template/i18n.js`（中英文界面文字）
- Modify: `template/review.css`（卡片、结论颜色、低优先级的分隔线和淡色）
- Test: `test/core.test.js`

**Interfaces:**
- Consumes: `page.codereview`（Task 5）；`review.js` 中已有的 `lineHtml`、`threadHtml`、`showStep`、`S.draft`。
- Produces:
  - 条目 `{ id: '_review', kind: 'review', optional: true }`，放在 `_diff` 之后、`_skim` 之前。`optional` 的条目出现在目录中，但进度、「全部看完」和状态检查只统计非 optional 的条目；这一项不画「已看」。
  - `data-act="review-step"`（带 `data-flow`、`data-n`）：展开那条流程，调用 `showStep`，滚到那条流程。
  - `data-act="review-comment"`（带 `data-key`、`data-id`）：打开这一行的评论框，`S.draft.body` 预填 `**标题**\n\n理由\n\n修复建议：…`；第 2 轮的 `correction` 不为空时，用它代替理由和修复建议。这一行不能评论时，按钮 `disabled`，`title` 写原因。
  - `page.codereview.stale` 为 true 时，这一节只显示一行过期提示。

- [ ] **Step 1: 写失败的测试**

```js
test('renderHtml 转义代码审查中的 HTML', () => {
  const page = fixture('def f():\n    return 1\n');
  page.codereview = { summary: '', counts: { keep: 1, doubt: 0, reject: 0 }, hidden: [], inputs: ['a', 'b'],
    findings: [{ id: 'c1', title: '</script><b>x', verdict: 'keep', critique: null, snippet: [], step: null }] };
  const html = renderHtml(page);
  assert.ok(!html.includes('</script><b>x'));
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `npm test`
Expected: FAIL（数据中的 `</script` 没有转义，或者测试读到原文）。如果 `renderHtml` 已经把 `<` 转成 `<`，这项测试会直接通过；这时把它保留为回归测试，然后继续 Step 3。

- [ ] **Step 3: 实现页面**

按设计文档第 6 节的示意图。结论颜色：成立用 `--red`，存疑用 `--hl` 一类的黄色变量，不成立用 `--muted`。不成立的问题前面有一条分隔线 “低优先级：第 2 轮认为不成立（N 条）”，卡片颜色变淡。第 1 轮没有问题时显示“没有发现问题”。`hidden` 不为空时列出文件名。卡片中所有 AI 写的文字都用 `esc()`。

- [ ] **Step 4: 运行测试，确认通过**

Run: `npm test`
Expected: 全部通过。

- [ ] **Step 5: 在浏览器中检查**

用 Task 4 和 Task 5 的测试数据写一个 `codereview.json` 到 `.review/LilMuh-easy-pr-review-2/`（`headSha` 和 `pr.json` 相同），运行 `render` 和 `serve --port 4183`，检查：
- 这一节在「改动对照」之后，目录中有它，进度的总数不包括它。
- 成立、存疑、不成立的顺序和颜色；不成立的在分隔线下面，颜色变淡。
- 「在调试器中看」跳到对应的步骤。
- 「发成评论」打开评论框，文字已预填；有 `correction` 时用它；不能评论的行按钮不可用。
- 浅色和深色外观都能看清。
- 把 `codereview.json` 的 `headSha` 改掉，页面只显示过期提示。
检查完删除这个测试用的 `codereview.json`。

- [ ] **Step 6: 提交**

```bash
git add -A && git commit -m "审核页：代码审查一节，按结论排序，可以跳到步骤和发成评论"
```

---

### Task 7: 端到端运行

**Files:**
- Modify: `examples/pr-2/review.html`（重新生成）

- [ ] **Step 1: 用路线 2 审查 PR #2**

Run: `node bin/cli.js codereview .review/LilMuh-easy-pr-review-2`
Expected: 打印问题数和成立、存疑、不成立的数量；退出码 0。

- [ ] **Step 2: 检查隔离**

Run: `grep -c '保持怀疑态度' .review/LilMuh-easy-pr-review-2/codereview/round1-input.md`
Expected: `0`。再确认 `round2-input.md` 以第二段 prompt 的第一行开头。

- [ ] **Step 3: 生成页面并在浏览器中检查**

运行 `render` 和 `serve`，按 Task 6 Step 5 的清单检查真实数据。

- [ ] **Step 4: 复制示例，运行全部测试，提交并推送**

```bash
cp .review/LilMuh-easy-pr-review-2/review.html examples/pr-2/
npm test
git add -A && git commit -m "示例：PR #2 的审核页加上代码审查一节"
git push -u origin feature/code-review
```

然后开 PR，目标分支 main，标题和说明用中文，只写改了什么、为什么改。
