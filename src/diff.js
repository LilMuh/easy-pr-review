/**
 * 解析一个文件的 patch，返回新增行、可以评论的行、新增块和删除的行。行号都是 head 上的行号，删除的行另记旧文件的行号。
 * Parse the patch of one file. Return the added lines, the lines that can get comments, the added blocks, and the deleted lines. All line numbers are head line numbers. A deleted line also keeps its old-file line number.
 */
export function parsePatch(patch) {
  const added = new Set();
  const commentable = new Set();
  const blocks = [];
  const removed = [];
  // line 是新文件的行号，oldLine 是旧文件的行号。block 是正在收集的新增块。
  // line is the line number in the new file. oldLine is the line number in the old file. block is the added block that is being collected.
  let line = 0;
  let oldLine = 0;
  let block = null;

  // 逐行读 patch。@@ 行给出旧文件和新文件的起始行号。
  // Read the patch line by line. An @@ line gives the first line number in the old file and in the new file.
  for (const raw of patch.split('\n')) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (head) {
      oldLine = Number(head[1]);
      line = Number(head[2]);
      block = null;
      continue;
    }
    // 新增行：记入当前新增块
    // Added line: add it to the current added block.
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
    // A deleted line is only in the old file. before is the new-file line number of the next line. The page shows the deleted line above that line.
    if (raw.startsWith('-')) {
      removed.push({ before: line, old: oldLine, text: raw.slice(1) });
      oldLine++;
      block = null;
      continue;
    }
    // 上下文行
    // Context line.
    if (raw.startsWith(' ')) {
      commentable.add(line);
      line++;
      oldLine++;
    }
    // 新增行以外的行都结束当前新增块。
    // Any line that is not an added line ends the current added block.
    block = null;
  }
  return { added, commentable, blocks, removed };
}

/**
 * 把 patch 拆成改动块，每一行带旧行号和新行号，供「改动对照」显示。
 * Split a patch into hunks. Each row has an old and a new line number. The "All changes" view shows them.
 */
export function parseHunks(patch) {
  // 每一行是 [类型, 旧行号, 新行号, 文本]。新增行没有旧行号，删除行没有新行号。
  // Each row is [type, old line number, new line number, text]. An added row has no old line number. A deleted row has no new line number.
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
    // Skip the lines before the first @@ line and the line "\ No newline at end of file".
    if (!hunk || raw.startsWith('\\')) continue;
    const type = raw[0];
    if (type === '+') hunk.rows.push(['+', null, newNo++, raw.slice(1)]);
    else if (type === '-') hunk.rows.push(['-', oldNo++, null, raw.slice(1)]);
    else if (type === ' ') hunk.rows.push([' ', oldNo++, newNo++, raw.slice(1)]);
  }
  return hunks;
}
