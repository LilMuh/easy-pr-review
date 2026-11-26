/** 解析一个文件的 patch，返回新增行、可以评论的行、新增块和删除的行。行号都是 head 上的行号，删除的行另记旧文件的行号。 */
export function parsePatch(patch) {
  const added = new Set();
  const commentable = new Set();
  const blocks = [];
  const removed = [];
  let line = 0;
  let oldLine = 0;
  let block = null;

  // 逐行读 patch。@@ 行给出旧文件和新文件的起始行号。
  for (const raw of patch.split('\n')) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (head) {
      oldLine = Number(head[1]);
      line = Number(head[2]);
      block = null;
      continue;
    }
    // 新增行：记入当前新增块
    if (raw.startsWith('+')) {
      added.add(line);
      commentable.add(line);
      if (!block) {
        block = { start: line, end: line };
        blocks.push(block);
      }
      block.end = line;
      line++;
      continue;
    }
    // 删除行只在旧文件中。before 是它后面那一行在新文件中的行号，页面把它画在这一行前面。
    if (raw.startsWith('-')) {
      removed.push({ before: line, old: oldLine, text: raw.slice(1) });
      oldLine++;
      block = null;
      continue;
    }
    // 上下文行
    if (raw.startsWith(' ')) {
      commentable.add(line);
      line++;
      oldLine++;
    }
    block = null;
  }
  return { added, commentable, blocks, removed };
}

/** 把 patch 拆成改动块，每一行带旧行号和新行号，供「改动对照」显示。 */
export function parseHunks(patch) {
  const hunks = [];
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;
  for (const raw of patch.split('\n')) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (head) {
      oldNo = Number(head[1]);
      newNo = Number(head[2]);
      hunk = { header: raw, rows: [] };
      hunks.push(hunk);
      continue;
    }
    // patch 开头没有 @@ 的行和“\ No newline at end of file”不显示
    if (!hunk || raw.startsWith('\\')) continue;
    const type = raw[0];
    if (type === '+') hunk.rows.push(['+', null, newNo++, raw.slice(1)]);
    else if (type === '-') hunk.rows.push(['-', oldNo++, null, raw.slice(1)]);
    else if (type === ' ') hunk.rows.push([' ', oldNo++, newNo++, raw.slice(1)]);
  }
  return hunks;
}
