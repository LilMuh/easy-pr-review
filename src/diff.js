/** 解析一个文件的 patch，返回新增行、可以评论的行和新增块。行号都是 head 上的行号。 */
export function parsePatch(patch) {
  const added = new Set();
  const commentable = new Set();
  const blocks = [];
  let line = 0;
  let block = null;

  // 逐行读 patch。@@ 行给出新文件的起始行号。
  for (const raw of patch.split('\n')) {
    const head = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (head) {
      line = Number(head[1]);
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
    // 删除行只在旧文件中，不占新文件的行号
    if (raw.startsWith('-')) {
      block = null;
      continue;
    }
    // 上下文行
    if (raw.startsWith(' ')) {
      commentable.add(line);
      line++;
    }
    block = null;
  }
  return { added, commentable, blocks };
}
