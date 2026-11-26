/** 级别。按这个顺序匹配，第一个匹配的级别生效。都不匹配时归到 detail。 */
export const TIERS = ['auto', 'test', 'skim', 'entry', 'detail'];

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

/** 把仓库的规则文件和默认规则合并。同一级别的规则同时生效；规则文件写了 "extends": false 时只用规则文件。 */
export function mergeRules(config) {
  if (!config) return DEFAULT_RULES;
  const tiers = config.tiers || {};
  if (config.extends === false) return tiers;
  return Object.fromEntries(TIERS.map((tier) => [tier, [...(tiers[tier] || []), ...DEFAULT_RULES[tier]]]));
}

/** 把 glob 转成正则。** 匹配任意层目录，* 匹配一层中的任意字符。 */
export function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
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
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp('^' + re + '$');
}

function matches(rule, file, content) {
  if (rule.path && !globToRegex(rule.path).test(file.path)) return false;
  if (rule.contains && !(content && new RegExp(rule.contains, 'm').test(content))) return false;
  return Boolean(rule.path || rule.contains);
}

/** 给一个文件定级别。删除的文件归到 auto。 */
export function classify(file, content, rules = DEFAULT_RULES) {
  if (file.status === 'removed') return 'auto';
  for (const tier of TIERS) {
    if ((rules[tier] || []).some((rule) => matches(rule, file, content))) return tier;
  }
  return 'detail';
}
