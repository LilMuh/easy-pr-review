/**
 * 级别。按这个顺序匹配，第一个匹配的级别生效。都不匹配时归到 detail。
 * The tiers. Match them in this order. The first tier that matches applies. A file that matches no tier is detail.
 */
export const TIERS = ['auto', 'test', 'skim', 'entry', 'detail'];

/**
 * 默认规则。path 是对文件路径的 glob，contains 是对文件内容的正则。
 * The default rules. path is a glob for the file path. contains is a regex for the file content.
 */
export const DEFAULT_RULES = {
  auto: [
    { path: '**/schema-baseline/**' },
    { path: '**/guard-inventory.txt' },
    { path: '**/*ProxyAssertionTest.java' },
    { path: '**/package-lock.json' },
    { path: '**/*.lock' },
    { path: '**/generated/**' },
  ],
  test: [
    { path: '**/*Test.java' },
    { path: '**/*.test.*' },
    { path: '**/*.spec.*' },
    { path: '**/__tests__/**' },
    { path: '**/test_*.py' },
    { path: '**/*_test.py' },
    { path: '**/*_test.go' },
    { path: 'test/**' },
    { path: 'tests/**' },
  ],
  skim: [
    { path: '**/models/**' },
    { path: '**/dto/**' },
    { path: '**/*Repository.java' },
    { path: '**/*.graphqls' },
    { path: '**/*.yml' },
    { path: '**/*.yaml' },
    { path: '**/*.md' },
    { path: '**/*.css' },
    { path: '**/*.scss' },
    { path: '**/*.less' },
    { path: '**/*.xlf' },
    { path: '**/i18n/**' },
    { path: '**/locales/**' },
    { path: '**/i18n.*' },
    { contains: '^public (interface|enum|record) ' },
    { contains: '^@Entity' },
  ],
  entry: [
    { path: '**/controllers/**' },
    { path: '**/tasks/**' },
  ],
  detail: [],
};

/**
 * 把仓库的规则文件和默认规则合并。同一级别的规则同时生效；规则文件写了 "extends": false 时只用规则文件。
 * Merge the rules file of the repository with the default rules. All rules of the same tier apply. If the rules file has "extends": false, use only the rules file.
 */
export function mergeRules(config) {
  if (!config) return DEFAULT_RULES;
  const tiers = config.tiers || {};
  if (config.extends === false) return tiers;
  return Object.fromEntries(TIERS.map((tier) => [tier, [...(tiers[tier] || []), ...DEFAULT_RULES[tier]]]));
}

/**
 * 把 glob 转成正则。** 匹配任意层目录，* 匹配一层中的任意字符。
 * Convert a glob to a regex. ** matches any number of directories. * matches any characters in one directory level.
 */
export function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    // 先检查 **/ 和 **，再检查单个 *。i 跳过已经转换的字符。
    // Check **/ and ** before a single *. i skips the characters that are converted.
    if (glob.startsWith('**/', i)) {
      re += '(?:.*/)?';
      i += 2;
    } else if (glob.startsWith('**', i)) {
      re += '.*';
      i += 1;
    } else if (c === '*') {
      re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else {
      // 其他字符按原样匹配，所以转义正则特殊字符。
      // Other characters match as they are, so escape the regex special characters.
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp('^' + re + '$');
}

// 检查一条规则是否匹配一个文件。规则有 path 和 contains 时，两个都要匹配。两个都没有的规则不匹配任何文件。
// Check if one rule matches a file. If the rule has path and contains, both must match. A rule with neither matches no file.
function matches(rule, file, content) {
  if (rule.path && !globToRegex(rule.path).test(file.path)) return false;
  if (rule.contains && !(content && new RegExp(rule.contains, 'm').test(content))) return false;
  return Boolean(rule.path || rule.contains);
}

/**
 * 给一个文件定级别。删除的文件归到 auto。
 * Set the tier of one file. A deleted file is auto.
 */
export function classify(file, content, rules = DEFAULT_RULES) {
  if (file.status === 'removed') return 'auto';
  for (const tier of TIERS) {
    if ((rules[tier] || []).some((rule) => matches(rule, file, content))) return tier;
  }
  return 'detail';
}
