/**
 * 支持的语言。file 是 prompts/ 中文件名的后缀，html 是页面 <html lang> 的值。
 * The supported languages. file is the file name suffix in prompts/. html is the value of <html lang> on the page.
 */
export const LANGUAGES = {
  zh_CN: { file: 'zh', html: 'zh-CN' },
  en_US: { file: 'en', html: 'en' },
};

/**
 * 读 .env 中 language 的值。没有设置时用 zh_CN，不支持的值抛出错误。
 * Read the language value from .env. Use zh_CN when it is not set. Throw an error for a value that is not supported.
 */
export function resolveLanguage(value) {
  if (!value) return 'zh_CN';
  if (LANGUAGES[value]) return value;
  if (value === 'zh_TW') throw new Error('zh_TW 还不支持，请用 zh_CN 或 en_US。');
  throw new Error(`language 只能是 zh_CN 或 en_US：${value}`);
}

/**
 * 把 pr.json 中的 lang 转成支持的语言。以前的上下文包写的是 zh 或 en。
 * Convert the lang in pr.json to a supported language. Older context packages use zh or en.
 */
export function normalizeLang(lang) {
  if (LANGUAGES[lang]) return lang;
  return lang === 'en' ? 'en_US' : 'zh_CN';
}
