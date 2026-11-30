import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parsePatch, parseHunks } from '../src/diff.js';
import http from 'node:http';
import { classify, globToRegex, mergeRules } from '../src/classify.js';
import { fixStep, coverage, buildPage, renderHtml } from '../src/build.js';
import { parsePrUrl } from '../src/github.js';
import { serve } from '../src/server.js';
import { resolveLanguage, normalizeLang, langInfo } from '../src/language.js';
import { instructions, context } from '../src/prepare.js';

const PATCH = `@@ -1,3 +1,5 @@
 a
+b
+c
 d
-e
+f
@@ -10,2 +12,3 @@
 x
+y
 z`;

test('parsePatch 返回新增行、可以评论的行和新增块', () => {
  const d = parsePatch(PATCH);
  assert.deepEqual([...d.added], [2, 3, 5, 13]);
  assert.deepEqual([...d.commentable].sort((a, b) => a - b), [1, 2, 3, 4, 5, 12, 13, 14]);
  assert.deepEqual(d.blocks, [{ start: 2, end: 3 }, { start: 5, end: 5 }, { start: 13, end: 13 }]);
  // 删除的 e 是旧文件第 3 行，画在新文件第 5 行（f）的前面
  // The deleted e is old line 3. It shows above new line 5 (f).
  assert.deepEqual(d.removed, [{ before: 5, old: 3, text: 'e' }]);
});

test('parseHunks 给每一行带上旧行号和新行号', () => {
  const [first, second] = parseHunks(PATCH);
  assert.deepEqual(first.rows, [[' ', 1, 1, 'a'], ['+', null, 2, 'b'], ['+', null, 3, 'c'], [' ', 2, 4, 'd'], ['-', 3, null, 'e'], ['+', null, 5, 'f']]);
  assert.deepEqual(second.rows.map((r) => r[0]), [' ', '+', ' ']);
});

test('globToRegex 支持 ** 和 *', () => {
  assert.ok(globToRegex('**/models/**').test('src/main/models/User.java'));
  assert.ok(globToRegex('**/models/**').test('models/User.java'));
  assert.ok(globToRegex('**/*Test.java').test('a/b/FooTest.java'));
  assert.ok(!globToRegex('*.md').test('docs/a.md'));
});

test('classify 按顺序匹配，删除的文件归到 auto', () => {
  assert.equal(classify({ path: 'src/FooTest.java', status: 'modified' }, ''), 'test');
  assert.equal(classify({ path: 'src/models/User.java', status: 'added' }, ''), 'skim');
  assert.equal(classify({ path: 'src/Service.java', status: 'added' }, 'public interface Service {}'), 'skim');
  assert.equal(classify({ path: 'src/ServiceImpl.java', status: 'added' }, 'public class ServiceImpl {}'), 'detail');
  assert.equal(classify({ path: 'src/ServiceImpl.java', status: 'removed' }, null), 'auto');
});

test('classify 识别 Python 和 Go 的测试文件', () => {
  for (const p of ['app/test_order.py', 'app/order_test.py', 'pkg/order_test.go']) {
    assert.equal(classify({ path: p, status: 'added' }, ''), 'test', p);
  }
});

test('classify 把样式和界面文字归到 skim', () => {
  for (const p of ['a.css', 'web/b.scss', 'web/c.less', 'messages.zh.xlf', 'src/i18n/zh.json', 'web/src/locales/zh.json', 'src/i18n.ts']) {
    assert.equal(classify({ path: p, status: 'added' }, ''), 'skim', p);
  }
  // test 排在 skim 前面
  // test comes before skim.
  assert.equal(classify({ path: 'src/i18n.test.js', status: 'added' }, ''), 'test');
});

test('mergeRules 让仓库规则和默认规则同时生效', () => {
  const rules = mergeRules({ tiers: { skim: [{ path: 'schemas/**' }] } });
  assert.equal(classify({ path: 'schemas/order.py', status: 'added' }, '', rules), 'skim');
  // 仓库没写 test 规则，默认的 test 规则仍然生效
  // The repository has no test rules, but the default test rules still apply.
  assert.equal(classify({ path: 'src/OrderTest.java', status: 'added' }, '', rules), 'test');
});

test('mergeRules 在 extends 为 false 时只用仓库规则', () => {
  const rules = mergeRules({ extends: false, tiers: { skim: [{ path: 'schemas/**' }] } });
  assert.equal(classify({ path: 'src/OrderTest.java', status: 'added' }, '', rules), 'detail');
});

test('mergeRules 允许规则文件不写 tiers', () => {
  assert.equal(classify({ path: 'src/OrderTest.java', status: 'added' }, '', mergeRules({})), 'test');
  assert.equal(classify({ path: 'src/OrderTest.java', status: 'added' }, '', mergeRules({ extends: false })), 'detail');
});

test('parsePrUrl 拆出 owner、repo 和编号', () => {
  assert.deepEqual(parsePrUrl('https://github.com/LilMuh/easy-pr-review/pull/1/files'), { owner: 'LilMuh', repo: 'easy-pr-review', number: 1 });
  assert.throws(() => parsePrUrl('https://github.com/LilMuh/easy-pr-review'));
});

test('fixStep 用 anchor 校正偏了的行号', () => {
  const lines = ['a', 'b', 'def send():', '  x = 1', '  return x'];
  const step = { start: 1, end: 3, line: 2, anchor: 'def send():' };
  // line 和 start 一起移动，仍然停在范围中的第 2 行
  // line moves with start and stays on line 2 of the range.
  assert.deepEqual(fixStep(step, lines), { ...step, start: 3, end: 5, line: 4, moved: 2 });
  // 没有 line 时停在 start
  // Without line, the stop is at start.
  assert.equal(fixStep({ start: 3, end: 5, anchor: 'def send():' }, lines).line, 3);
  assert.equal(fixStep({ start: 1, end: 1, anchor: 'nothing' }, lines).missing, true);
});

test('coverage 只列出不在任何一步中、也不只是 import 的新增块', () => {
  const files = [{ path: 'a.py', tier: 'detail', status: 'modified', blocks: [{ start: 1, end: 1 }, { start: 3, end: 4 }, { start: 6, end: 6 }] }];
  const sources = { 'a.py': ['import os', 'x', 'y = 1', 'z = 2', 'w', 'v = 3'] };
  const flows = [{ steps: [{ file: 'a.py', start: 4, end: 4 }] }];
  assert.deepEqual(coverage(files, flows, sources), [{ path: 'a.py', start: 6, end: 6, kind: 'added' }]);
});

test('coverage 列出不在任何一步中的删除', () => {
  // 第 11 行前面删掉了一个权限检查，这个文件没有新增的行
  // A permission check was deleted above line 11. The file has no added lines.
  const removed = [{ before: 11, old: 11, text: '  if (!u.admin)' }, { before: 11, old: 12, text: '    throw new Error("no");' }, { before: 15, old: 16, text: '}' }];
  const files = [{ path: 'p.js', tier: 'detail', status: 'modified', additions: 0, deletions: 3, blocks: [], removed }];
  const sources = { 'p.js': Array(20).fill('x();') };
  const at = (start, end) => [{ steps: [{ file: 'p.js', start, end }] }];
  const miss = { path: 'p.js', start: 11, end: 11, kind: 'deleted', lines: [[11, '  if (!u.admin)'], [12, '    throw new Error("no");']] };
  // 只有括号的删除不用管
  // A deletion of only brackets does not count.
  assert.deepEqual(coverage(files, at(1, 3), sources), [miss]);
  assert.deepEqual(coverage(files, at(12, 14), sources), [miss]);
  // 步骤的范围碰到删除的位置（第 10 行和第 11 行之间）时，算作覆盖
  // A step whose range touches the deletion point (between line 10 and line 11) covers it.
  assert.deepEqual(coverage(files, at(8, 10), sources), []);
  assert.deepEqual(coverage(files, at(11, 13), sources), []);
});

test('coverage 列出读不到内容和没有 diff 的文件，不算通过', () => {
  const files = [
    { path: 'gone.js', tier: 'detail', status: 'modified', additions: 30, deletions: 0, blocks: [{ start: 1, end: 30 }], removed: [] },
    { path: 'big.js', tier: 'entry', status: 'modified', additions: 5000, deletions: 10, blocks: [], removed: [] },
    { path: 'img.png', tier: 'detail', status: 'added', additions: 0, deletions: 0, blocks: [], removed: [] },
  ];
  const sources = { 'big.js': ['a'], 'img.png': [''] };
  assert.deepEqual(coverage(files, [], sources), [{ path: 'gone.js', kind: 'unreadable' }, { path: 'big.js', kind: 'nopatch' }]);
});

test('buildPage 报告出现多次、离 start 很远才找到的 anchor', () => {
  const code = Array(40).fill('x = 1');
  code[29] = 'return result';
  code[37] = 'return result';
  code[2] = 'def unique():';
  const page = (start, anchor = 'return result') => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epr-'));
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'a.py'), code.join('\n'));
    fs.writeFileSync(path.join(dir, 'pr.json'), JSON.stringify({
      lang: 'zh_CN', owner: 'o', repo: 'r', number: 1, url: 'u', state: 'open', title: 't', author: 'u', headRef: 'h', baseRef: 'm', headSha: 'abc',
      files: [{ path: 'a.py', status: 'added', additions: 40, deletions: 0, tier: 'detail', patch: '', added: [], commentable: [], blocks: [{ start: 30, end: 30 }], removed: [] }],
    }));
    const step = { file: 'a.py', start, end: start, anchor, title: 's', text: 't', kind: 'normal', stack: [], vars: [], move: { from: '', to: '', payload: '' }, data: [] };
    return buildPage(dir, { terms: [], actors: [], map: [], skim: [], flows: [{ id: 'f', title: 'F', trigger: 'x', what: 'w', chain: [], files: [], steps: [step] }] });
  };
  // 偏了 3 行：正常校正，不报告
  // 3 lines off: a normal fix, no report.
  assert.deepEqual(page(27).problems, []);
  // anchor 只出现一次：离得再远也只能是这一行，不报告
  // The anchor occurs once: however far, it can only be that line, so no report.
  assert.deepEqual(page(30, 'def unique():').problems, []);
  // anchor 出现 2 次，偏了 25 行：可能匹配错了。保留这一步，但报告
  // The anchor occurs twice and is 25 lines off: it can be the wrong match. Keep the step, but report it.
  const far = page(5);
  assert.equal(far.page.flows[0].steps.length, 1);
  assert.equal(far.problems.length, 1);
  assert.match(far.problems[0], /2 次.*第 30 行.*25 行/);
});

test('context 给大文件的删除位置也带上前后的代码', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epr-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'big.js'), Array.from({ length: 1000 }, (_, i) => `line${i + 1}();`).join('\n'));
  const meta = {
    lang: 'zh_CN', url: 'u', title: 't', body: '',
    files: [{ path: 'big.js', status: 'modified', additions: 0, deletions: 1, tier: 'detail', added: [], blocks: [], removed: [{ before: 500, old: 500, text: 'checkAuth();' }], patch: '' }],
  };
  const text = context(meta, dir);
  assert.ok(text.includes('-| checkAuth();'));
  assert.ok(text.includes('line499();'));
});

test('coverage 把新增块按空行分段', () => {
  const files = [{ path: 'b.py', tier: 'detail', status: 'added', blocks: [{ start: 1, end: 5 }] }];
  const sources = { 'b.py': ['def a():', '    pass', '', 'def b():', '    pass'] };
  const flows = [{ steps: [{ file: 'b.py', start: 1, end: 1 }] }];
  assert.deepEqual(coverage(files, flows, sources), [{ path: 'b.py', start: 4, end: 5, kind: 'added' }]);
});

test('buildPage 和 renderHtml 生成审核页', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epr-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'a.py'), 'def f():\n    return "$&"\n');
  fs.writeFileSync(path.join(dir, 'pr.json'), JSON.stringify({
    lang: 'zh', owner: 'o', repo: 'r', number: 1, url: 'https://github.com/o/r/pull/1', state: 'open',
    title: 't', author: 'u', headRef: 'h', baseRef: 'main', headSha: 'abc1234',
    files: [{ path: 'a.py', status: 'added', additions: 2, deletions: 0, tier: 'detail', added: [1, 2], commentable: [1, 2], blocks: [{ start: 1, end: 2 }] }],
  }));
  const step = { file: 'a.py', start: 1, end: 2, anchor: 'def f():', title: 's', text: 't', kind: 'normal', stack: [], vars: [], move: { from: '', to: '', payload: '' }, data: [] };
  const doc = { terms: [], actors: [], map: [], skim: [], flows: [{ id: 'f', title: 'F', trigger: 'x', what: 'w', chain: [], files: [], steps: [step] }] };
  const { page, problems } = buildPage(dir, doc);
  assert.deepEqual(problems, []);
  assert.deepEqual(page.uncovered, []);
  assert.deepEqual(page.files['a.py'].lines[2], [' ', '    return "$&"', 1]);
  const html = renderHtml(page);
  assert.ok(html.includes('return \\"$&\\"'));
  assert.ok(!html.includes('/*__DATA__*/'));
});

test('renderHtml 把样式和脚本内联，输出单个文件', () => {
  const html = renderHtml(fixture('def f():\n    return 1\n'));
  assert.ok(!/<link[^>]*href/i.test(html));
  assert.ok(!/<script[^>]*src/i.test(html));
  assert.ok(html.includes('const UI = {'));
  assert.ok(html.includes('loadComments();'));
});

function fixture(code, setup = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epr-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'a.py'), code);
  fs.writeFileSync(path.join(dir, 'pr.json'), JSON.stringify({
    lang: 'zh_CN', owner: 'o', repo: 'r', number: 1, url: 'https://github.com/o/r/pull/1', state: 'open',
    title: 't', author: 'u', headRef: 'h', baseRef: 'main', headSha: 'abc1234',
    files: [{ path: 'a.py', status: 'added', additions: 2, deletions: 0, tier: 'detail', patch: '', added: [1, 2], commentable: [1, 2], blocks: [{ start: 1, end: 2 }] }],
  }));
  const step = { file: 'a.py', start: 1, end: 2, anchor: 'def f():', title: 's', text: 't', kind: 'normal', stack: [], vars: [], move: { from: '', to: '', payload: '' }, data: [] };
  setup(dir);
  return buildPage(dir, { terms: [], actors: [], map: [], skim: [], flows: [{ id: 'f', title: 'F', trigger: 'x', what: 'w', chain: [], files: [], steps: [step] }] }).page;
}

test('指纹只在代码变了时变化', () => {
  const a = fixture('def f():\n    return 1\n');
  const b = fixture('def f():\n    return 1\n');
  const c = fixture('def f():\n    return 2\n');
  assert.equal(a.flows[0].steps[0].fp, b.flows[0].steps[0].fp);
  assert.notEqual(a.flows[0].steps[0].fp, c.flows[0].steps[0].fp);
  assert.notEqual(a.flows[0].fp, c.flows[0].fp);
  assert.ok(a.itemFps._skim && a.itemFps._checks);
  assert.equal(a.lang, 'zh_CN');
  assert.equal(a.htmlLang, 'zh-CN');
});

function request(port, { host, token, path: p = '/' }) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host };
    if (token !== undefined) headers['X-EPR-Token'] = token;
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('serve 拒绝别的 Host 和没有 token 的请求', async () => {
  const page = fixture('def f():\n    return 1\n');
  const port = 40000 + Math.floor(Math.random() * 10000);
  const { server } = await serve(page, { port });
  try {
    const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    const token = /"token":"([0-9a-f]{32})"/.exec(html)[1];
    assert.equal((await request(port, { host: `evil.com:${port}`, token, path: '/api/status' })).status, 403);
    assert.equal((await request(port, { host: `127.0.0.1:${port}`, path: '/api/status' })).status, 403);
    assert.equal((await request(port, { host: `127.0.0.1:${port}`, token: 'wrong', path: '/api/status' })).status, 403);
    // token 和 Host 都对，但没有开启 status，所以返回 404
    // The token and Host are correct, but status is off, so the result is 404.
    assert.equal((await request(port, { host: `localhost:${port}`, token, path: '/api/status' })).status, 404);
  } finally {
    server.close();
  }
});

test('serve 的端口被占用时，用下一个端口', async () => {
  const page = fixture('def f():\n    return 1\n');
  const port = 40000 + Math.floor(Math.random() * 10000);
  const busy = http.createServer().listen(port, '127.0.0.1');
  await new Promise((resolve) => busy.once('listening', resolve));
  const { server, url } = await serve(page, { port });
  try {
    assert.equal(url, `http://127.0.0.1:${port + 1}/`);
    // Host 检查用实际的端口
    // The Host check uses the actual port.
    assert.equal((await fetch(url)).status, 200);
  } finally {
    server.close();
    busy.close();
  }
});

test('serve 用实际监听的端口生成地址和 Host', async () => {
  // port 为 0 时，系统分配一个端口
  // With port 0, the system picks a port.
  const { server, url } = await serve(fixture('def f():\n    return 1\n'), { port: 0 });
  try {
    const port = server.address().port;
    assert.equal(url, `http://127.0.0.1:${port}/`);
    assert.equal((await fetch(url)).status, 200);
  } finally {
    server.close();
  }
});

test('resolveLanguage 读 language 的值', () => {
  assert.equal(resolveLanguage(undefined), 'zh_CN');
  assert.equal(resolveLanguage(''), 'zh_CN');
  assert.equal(resolveLanguage('en_US'), 'en_US');
  assert.equal(resolveLanguage('zh_TW'), 'zh_TW');
  assert.equal(resolveLanguage('ja_JP'), 'ja_JP');
  assert.throws(() => resolveLanguage('fr'), /语言_地区/);
  assert.throws(() => resolveLanguage('zh-TW'), /语言_地区/);
});

test('旧的 lang 值按新的值处理', () => {
  assert.equal(normalizeLang('zh'), 'zh_CN');
  assert.equal(normalizeLang('en'), 'en_US');
  assert.equal(normalizeLang('en_US'), 'en_US');
});

test('instructions 和 context 按语言选文字', () => {
  assert.notEqual(instructions('en_US'), instructions('zh_CN'));
  assert.equal(instructions('zh'), instructions('zh_CN'));
  const meta = { url: 'u', title: 't', body: '', files: [], lang: 'en_US' };
  assert.ok(!/[\u4e00-\u9fff]/.test(context(meta, os.tmpdir())));
});

test('buildPage 读 codereview.json，没有时为 null', () => {
  const page = fixture('def f():\n    return 1\n');
  assert.equal(page.codereview, null);
});

test('buildPage 把 codereview.json 合进页面数据', () => {
  const finding = { id: 'c1', file: 'a.py', line: 2, code: 'return 1', severity: 'high', category: 'bug', title: 't', reason: 'r', fix: 'f', thoughts: '' };
  const doc = { headSha: 'abc1234', hidden: [], review: { findings: [finding] }, critique: { verdicts: [], summary: '' } };
  const page = fixture('def f():\n    return 1\n', (dir) => fs.writeFileSync(path.join(dir, 'codereview.json'), JSON.stringify(doc)));
  assert.equal(page.codereview.findings[0].id, 'c1');
  assert.deepEqual(page.codereview.findings[0].step, { flow: 'f', n: 0 });
});

test('renderHtml 转义代码审查中的 HTML', () => {
  const page = fixture('def f():\n    return 1\n');
  page.codereview = { summary: '', counts: { keep: 1, doubt: 0, reject: 0 }, hidden: [], inputs: ['a', 'b'],
    findings: [{ id: 'c1', title: '</script><b>x', verdict: 'keep', critique: null, snippet: [], step: null }] };
  const html = renderHtml(page);
  assert.ok(!html.includes('</script><b>x'));
});

test('langInfo 给出提示词文件、html lang 和语言名', () => {
  assert.deepEqual(langInfo('zh_TW'), { file: 'zh', html: 'zh-TW', name: '繁體中文（台灣用語）', builtinUi: false });
  assert.deepEqual(langInfo('zh_CN'), { file: 'zh', html: 'zh-CN', name: '简体中文', builtinUi: true });
  assert.deepEqual(langInfo('fr_FR'), { file: 'en', html: 'fr-FR', name: 'fr_FR', builtinUi: false });
});

test('instructions 要求 AI 用设置的语言写', () => {
  assert.ok(instructions('zh_TW').trim().endsWith('全部文字用繁體中文（台灣用語）写。'));
  assert.ok(instructions('zh_TW').startsWith(fs.readFileSync(new URL('../prompts/instructions.zh.md', import.meta.url), 'utf8').slice(0, 20)));
  assert.ok(instructions('ja_JP').includes('Write all text in 日本語.'));
});

test('没有翻译时，zh_TW 的页面用简体界面', () => {
  const page = fixture('def f():\n    return 1\n', (dir) => {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'pr.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'pr.json'), JSON.stringify({ ...meta, lang: 'zh_TW' }));
  });
  assert.equal(page.lang, 'zh_TW');
  assert.equal(page.htmlLang, 'zh-TW');
  assert.equal(page.uiText, null);
});

test('renderHtml 把界面翻译内联在 i18n.js 前面', () => {
  const page = fixture('def f():\n    return 1\n');
  page.uiText = "{ tour: '審核導覽 </script>' }";
  const html = renderHtml(page);
  assert.ok(html.indexOf('const UI_T = {') < html.indexOf('const UI = {'));
  assert.ok(!html.includes('審核導覽 </script>'));
  assert.ok(!/<script[^>]*src/i.test(html));
  assert.ok(!html.includes('"uiText"'));
});

test('代码审查的卡片用评论线程的排版', () => {
  const html = renderHtml(fixture('def f():\n    return 1\n'));
  for (const cls of ['cr-msg', 'cr-av', 'cr-who', 'cr-fix', 'cr-head']) assert.ok(html.includes(cls), cls);
});

test('hasApiKey 只看有没有值：没有设置或留空时走方式 2（cli）', async () => {
  const { hasApiKey } = await import('../src/analyze.js');
  const old = process.env.ANTHROPIC_API_KEY;
  try {
    delete process.env.ANTHROPIC_API_KEY;
    assert.equal(hasApiKey(), false);
    process.env.ANTHROPIC_API_KEY = '';
    assert.equal(hasApiKey(), false);
    // 不给 null 兜底：用户自己写 null 时，按有 key 处理，由 API 报错
    // No special case for null: a null written by the user counts as a key, and the API reports the error
    process.env.ANTHROPIC_API_KEY = 'null';
    assert.equal(hasApiKey(), true);
  } finally {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = old;
  }
});
