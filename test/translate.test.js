import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadUi, uiSource, checkUi, translateUi } from '../src/translate.js';

// 假的 backend：把英文界面文字原样返回，只改 tour 的值。
// A fake backend that returns the English UI text and changes only the value of tour.
function fakeBackend(log, change = (src) => src.replace("tour: 'Review tour'", "tour: '審核導覽'")) {
  return { route: 'api', model: 'm',
    first: async (message) => { log.push(message); return { code: change(uiSource(loadUi().en)) }; },
    close: async () => { log.push('close'); } };
}

test('uiSource 把界面文字写成可以执行的 JS', () => {
  const en = loadUi().en;
  const copy = checkUi(uiSource(en), en);
  assert.equal(copy.debug(3), en.debug(3));
  assert.equal(copy.tour, 'Review tour');
});

test('translateUi 翻译后写入缓存，第二次不再调用 backend', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epr-ui-'));
  const log = [];
  const code = await translateUi('zh_TW', { cacheDir: dir, backend: fakeBackend(log) });
  assert.ok(code.includes('審核導覽'));
  assert.ok(log[0].includes('繁體中文（台灣用語）'));
  assert.equal(fs.readdirSync(dir).length, 1);
  assert.equal(await translateUi('zh_TW', { cacheDir: dir, backend: fakeBackend(log) }), code);
  assert.equal(log.filter((x) => x !== 'close').length, 1);
});

test('翻译结果缺少键或者函数参数不对时报错，不缓存', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epr-ui-'));
  const drop = (src) => src.replace(/\n  tour: [^\n]*\n/, '\n');
  await assert.rejects(translateUi('zh_TW', { cacheDir: dir, backend: fakeBackend([], drop) }), /tour/);
  const arity = (src) => src.replace('debug: (n) =>', 'debug: () =>');
  await assert.rejects(translateUi('zh_TW', { cacheDir: dir, backend: fakeBackend([], arity) }), /debug/);
  assert.equal(fs.readdirSync(dir).length, 0);
});

test('翻译成中文的地区时，把中文界面文字一起发过去作为参照', async () => {
  const log = [];
  await translateUi('zh_TW', { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'epr-ui-')), backend: fakeBackend(log) });
  assert.ok(log[0].includes("prev: '◀ 上一步'"));
  const log2 = [];
  await translateUi('ja_JP', { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'epr-ui-')), backend: fakeBackend(log2) });
  assert.ok(!log2[0].includes('上一步'));
});
