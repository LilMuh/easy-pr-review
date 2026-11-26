/**
 * 有现成界面文字的语言。file 是 prompts/ 中文件名的后缀，html 是页面 <html lang> 的值。
 * The languages with built-in interface text. file is the file name suffix in prompts/. html is the value of <html lang> on the page.
 */
export const LANGUAGES = {
  zh_CN: { file: 'zh', html: 'zh-CN' },
  en_US: { file: 'en', html: 'en' },
};

// 告诉 AI 的语言名。表中没有的语言直接用代码。
// The language names that the AI gets. A language that is not in this table uses its code.
const NAMES = {
  zh_CN: '简体中文',
  zh_TW: '繁體中文（台灣用語）',
  zh_HK: '繁體中文（香港用語）',
  en_US: 'English',
  en_GB: 'British English',
  ja_JP: '日本語',
  ko_KR: '한국어',
};

/**
 * 读 .env 中 language 的值。没有设置时用 zh_CN，格式不是“语言_地区”时抛出错误。
 * Read the language value from .env. Use zh_CN when it is not set. Throw an error when the format is not "language_REGION".
 */
export function resolveLanguage(value) {
  if (!value) return 'zh_CN';
  if (/^[a-z]{2,3}_[A-Z]{2}$/.test(value)) return value;
  throw new Error(`language 的格式是 语言_地区，例如 zh_CN、zh_TW、en_US：${value}`);
}

/**
 * 把 pr.json 中的 lang 转成新的值。以前的上下文包写的是 zh 或 en。
 * Convert the lang in pr.json to the new value. Older context packages use zh or en.
 */
export function normalizeLang(lang) {
  if (lang === 'en') return 'en_US';
  if (!lang || lang === 'zh') return 'zh_CN';
  return lang;
}

/**
 * 一个语言的设置：提示词文件的后缀、<html lang>、告诉 AI 的语言名、有没有现成的界面文字。
 * The settings of one language: the prompt file suffix, <html lang>, the name for the AI, and whether built-in interface text exists.
 */
export function langInfo(lang) {
  const code = normalizeLang(lang);
  return {
    // 中文的各个地区用中文的提示词，其他语言用英文的。
    // Chinese of every region uses the Chinese prompts. Other languages use the English prompts.
    file: code.startsWith('zh_') ? 'zh' : 'en',
    html: LANGUAGES[code] ? LANGUAGES[code].html : code.replace('_', '-'),
    name: NAMES[code] || code,
    builtinUi: Boolean(LANGUAGES[code]),
  };
}
