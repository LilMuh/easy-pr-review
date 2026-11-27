import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { obj, str } from './schema.js';
import { langInfo } from './language.js';
import { pickBackend } from './codereview.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * 翻译结果的格式：一段 JS 对象字面量。
 * The format of the translation: one JS object literal.
 */
const UI_SCHEMA = obj({ code: str });

/**
 * 读 template/i18n.js，返回内置的界面文字 { zh, en }。
 * Read template/i18n.js and return the built-in interface text { zh, en }.
 */
export function loadUi() {
  const code = fs.readFileSync(path.join(ROOT, 'template', 'i18n.js'), 'utf8');
  return vm.runInNewContext(`${code}\n;UI`, { D: { lang: 'en_US' } });
}

/**
 * 把界面文字写成 JS 对象字面量。函数用它的源码，字符串用单引号。
 * Write the interface text as a JS object literal. A function uses its source code. A string uses single quotes.
 */
export function uiSource(value, pad = '') {
  if (typeof value === 'function') return value.toString();
  if (typeof value === 'string') return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;
  const inner = `${pad}  `;
  if (Array.isArray(value)) return `[\n${value.map((v) => `${inner}${uiSource(v, inner)},\n`).join('')}${pad}]`;
  return `{\n${Object.entries(value).map(([k, v]) => `${inner}${k}: ${uiSource(v, inner)},\n`).join('')}${pad}}`;
}

/**
 * 执行翻译结果，检查它和英文版的结构相同：键名、数组长度和函数的参数个数。返回翻译后的对象。
 * Run the translation and check that its structure is the same as the English one: keys, array lengths, and function parameter counts. Return the translated object.
 */
export function checkUi(code, en) {
  const ui = vm.runInNewContext(`(${code})`, {});
  const walk = (a, b, key) => {
    const bad = (why) => { throw new Error(`界面翻译不对：${key || '(根)'} ${why}`); };
    if (typeof b === 'function') {
      if (typeof a !== 'function' || a.length !== b.length) bad(`应该是有 ${b.length} 个参数的函数`);
    } else if (Array.isArray(b)) {
      if (!Array.isArray(a) || a.length !== b.length) bad(`应该是有 ${b.length} 项的数组`);
      b.forEach((x, i) => walk(a[i], x, `${key}[${i}]`));
    } else if (b && typeof b === 'object') {
      if (!a || typeof a !== 'object') bad('应该是对象');
      for (const k of Object.keys(b)) {
        if (!(k in a)) bad(`缺少 ${k}`);
        walk(a[k], b[k], key ? `${key}.${k}` : k);
      }
    } else if (typeof a !== typeof b) {
      bad(`应该是 ${typeof b}`);
    }
  };
  walk(ui, en, '');
  return ui;
}

// 缓存文件名带上英文界面文字的 hash。英文文字改了以后，旧的翻译不再使用。
// The cache file name includes a hash of the English interface text. After the English text changes, the old translation is not used.
const cacheFile = (lang, cacheDir) => {
  const hash = crypto.createHash('sha1').update(uiSource(loadUi().en)).digest('hex').slice(0, 8);
  return path.join(cacheDir, `${lang}-${hash}.js`);
};

/**
 * 读缓存的界面翻译。有内置界面文字的语言，或者没有缓存时，返回 null。
 * Read the cached interface translation. Return null for a language with built-in text, or when there is no cache.
 */
export function readCachedUi(lang, cacheDir) {
  if (langInfo(lang).builtinUi) return null;
  const file = cacheFile(lang, cacheDir);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

/**
 * 让 AI 把英文界面文字翻译成 lang，检查以后写进缓存。有缓存时直接返回缓存。
 * Let the AI translate the English interface text into lang, check it, and write it to the cache. If a cache exists, return it.
 */
export async function translateUi(lang, { cacheDir, backend = pickBackend(lang) }) {
  const file = cacheFile(lang, cacheDir);
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  const ui = loadUi();
  const en = ui.en;
  // 翻译成中文的地区时，附上中文界面文字作为参照。英文的短词（例如 Back）意思不清楚，中文版写明了每一项的意思。
  // For a Chinese region, add the Chinese interface text as a reference. Short English words (for example Back) are not clear. The Chinese text shows the meaning of each item.
  const reference = langInfo(lang).file === 'zh' ? `\n\nFor reference, this is the same interface text in Simplified Chinese. Use it to understand the meaning of each item:\n\n${uiSource(ui.zh)}` : '';
  const message = `Translate the interface text of a code review page below from English into ${langInfo(lang).name}.
- Translate only the string values, including the text inside template strings.
- Keep every key, function, parameter, \${...} placeholder, and HTML tag the same.
- Return the full JS object literal in the field code.

${uiSource(en)}${reference}`;
  try {
    const { code } = await backend.first(message, UI_SCHEMA);
    checkUi(code, en);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(file, code);
    return code;
  } finally {
    await backend.close();
  }
}
