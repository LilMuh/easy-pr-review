// flows.json 的格式。方式 1（api key）用它约束输出；方式 2（cli）按它手写。所有对象都关闭额外字段，字段全部必填。
// The format of flows.json. Method 1 (api key) uses it to limit the output. Method 2 (cli) writes the file by hand with it. No object allows extra fields, and all fields are required.

// str 和 strs 是字符串和字符串数组的简写。
// str and strs are short forms for a string and an array of strings.
export const str = { type: 'string' };
export const strs = { type: 'array', items: str };

// 生成一个对象的 schema：全部字段必填，不允许额外字段。
// Make an object schema. All fields are required. Extra fields are not allowed.
export function obj(properties) {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

const step = obj({
  file: { type: 'string', description: '文件在仓库中的路径' },
  start: { type: 'integer', description: '当前行范围的第一行，head 上的行号' },
  end: { type: 'integer', description: '当前行范围的最后一行' },
  line: { type: 'integer', description: '断点停在哪一行，在 start 和 end 之间。start 到 end 是这一步涉及的代码，line 是执行停住的那一行' },
  anchor: { type: 'string', description: 'start 那一行的原文（去掉行首空格），用来校正行号' },
  title: { type: 'string', description: '步骤标题，一个短句' },
  text: { type: 'string', description: '这一步做什么，用 STE 短句' },
  kind: { type: 'string', enum: ['normal', 'new', 'branch', 'note'] },
  stack: { ...strs, description: '调用栈，栈顶在前' },
  vars: { type: 'array', items: obj({ name: str, value: str }) },
  move: obj({
    from: { type: 'string', description: '数据从哪个 actor 发出。这一步没有跨系统的数据流动时为空字符串' },
    to: str,
    payload: str,
  }),
  data: {
    type: 'array',
    description: '这一步之后的数据快照。没有变化时为空数组，页面沿用上一个快照',
    items: obj({
      table: str,
      cols: strs,
      rows: { type: 'array', items: strs },
      newRows: { type: 'array', items: { type: 'integer' } },
      changed: { type: 'array', items: obj({ row: { type: 'integer' }, col: { type: 'integer' } }) },
    }),
  },
});

export const FLOWS_SCHEMA = obj({
  terms: { type: 'array', items: obj({ word: str, text: str }) },
  actors: {
    type: 'array',
    description: '数据流向图中的节点，按从左到右的顺序',
    items: obj({ name: str, kind: { type: 'string', enum: ['client', 'service', 'external', 'db', 'message'] } }),
  },
  map: {
    type: 'array',
    description: '总览表，一行对应一条流程',
    items: obj({ flow: str, who: str, entry: str, external: str, data: str }),
  },
  flows: {
    type: 'array',
    items: obj({
      id: { type: 'string', description: '小写字母和短横线' },
      title: str,
      trigger: str,
      what: str,
      chain: { type: 'array', items: obj({ text: str, kind: { type: 'string', enum: ['code', 'external', 'db', 'message'] } }) },
      files: strs,
      steps: { type: 'array', items: step },
    }),
  },
  skim: {
    type: 'array',
    description: '略看级别的文件，一行可以合并几个同类文件',
    items: obj({ name: str, tags: strs, what: str, files: strs }),
  },
});
