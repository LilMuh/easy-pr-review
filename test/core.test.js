import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parsePatch } from '../src/diff.js';
import { classify, globToRegex } from '../src/classify.js';
import { fixStep, coverage, buildPage, renderHtml } from '../src/build.js';
import { parsePrUrl } from '../src/github.js';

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

test('parsePrUrl 拆出 owner、repo 和编号', () => {
  assert.deepEqual(parsePrUrl('https://github.com/LilMuh/easy-pr-review/pull/1/files'), { owner: 'LilMuh', repo: 'easy-pr-review', number: 1 });
  assert.throws(() => parsePrUrl('https://github.com/LilMuh/easy-pr-review'));
});

test('fixStep 用 anchor 校正偏了的行号', () => {
  const lines = ['a', 'b', 'def send():', '  x = 1', '  return x'];
  const step = { start: 1, end: 3, anchor: 'def send():' };
  assert.deepEqual(fixStep(step, lines), { ...step, start: 3, end: 5, moved: 2 });
  assert.equal(fixStep({ start: 1, end: 1, anchor: 'nothing' }, lines).missing, true);
});

test('coverage 只列出不在任何一步中、也不只是 import 的新增块', () => {
  const files = [{ path: 'a.py', tier: 'detail', status: 'modified', blocks: [{ start: 1, end: 1 }, { start: 3, end: 4 }, { start: 6, end: 6 }] }];
  const sources = { 'a.py': ['import os', 'x', 'y = 1', 'z = 2', 'w', 'v = 3'] };
  const flows = [{ steps: [{ file: 'a.py', start: 4, end: 4 }] }];
  assert.deepEqual(coverage(files, flows, sources), [{ path: 'a.py', start: 6, end: 6 }]);
});

test('coverage 把新增块按空行分段', () => {
  const files = [{ path: 'b.py', tier: 'detail', status: 'added', blocks: [{ start: 1, end: 5 }] }];
  const sources = { 'b.py': ['def a():', '    pass', '', 'def b():', '    pass'] };
  const flows = [{ steps: [{ file: 'b.py', start: 1, end: 1 }] }];
  assert.deepEqual(coverage(files, flows, sources), [{ path: 'b.py', start: 4, end: 5 }]);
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
