import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * 把 PR 链接拆成 owner、repo 和编号。
 * Split a PR link into owner, repo, and number.
 */
export function parsePrUrl(url) {
  const m = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url);
  if (!m) throw new Error(`不是 PR 链接：${url}`);
  return { owner: m[1], repo: m[2], number: Number(m[3]) };
}

// 运行 gh 命令，返回 stdout。有 input 时，把 input 写进 gh 的 stdin，给 --input - 用。
// Run a gh command and return stdout. If input is given, write it to the stdin of gh for --input -.
async function gh(args, input) {
  const child = run('gh', args, { maxBuffer: 64 * 1024 * 1024 });
  if (input !== undefined) {
    // promisify 返回的 Promise 有 child 属性，它是子进程。
    // The promise from promisify has a child property. It is the child process.
    child.child.stdin.end(input);
  }
  const { stdout } = await child;
  return stdout;
}

// 调用 gh api，返回解析后的 JSON。
// Call gh api and return the parsed JSON.
async function ghJson(path, { paginate = false } = {}) {
  const args = ['api', path];
  // 分页接口一次返回多页，用 --slurp 合成一个数组
  // A paginated endpoint returns many pages. --slurp puts the pages into one array.
  if (paginate) args.push('--paginate', '--slurp');
  const out = JSON.parse(await gh(args));
  return paginate ? out.flat() : out;
}

/**
 * 读取 PR 的标题、说明、head 和改动文件。
 * Read the title, description, head, and changed files of the PR.
 */
export async function fetchPr({ owner, repo, number }) {
  const base = `repos/${owner}/${repo}`;
  const pr = await ghJson(`${base}/pulls/${number}`);
  const files = await ghJson(`${base}/pulls/${number}/files?per_page=100`, { paginate: true });
  return {
    owner, repo, number,
    url: pr.html_url,
    // GitHub 把合并的 PR 也标为 closed，所以用 merged_at 区分。
    // GitHub marks a merged PR as closed too, so merged_at tells them apart.
    state: pr.merged_at ? 'merged' : pr.state,
    title: pr.title,
    body: pr.body || '',
    author: pr.user.login,
    headRef: pr.head.ref,
    baseRef: pr.base.ref,
    headSha: pr.head.sha,
    baseSha: pr.base.sha,
    files: files.map((f) => ({
      path: f.filename,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      patch: f.patch || '',
    })),
  };
}

/**
 * 读取 head 上一个文件的全文。删除的文件返回 null。
 * Read the full text of one file at head. Return null for a deleted file.
 */
export async function fetchContent({ owner, repo }, sha, path) {
  try {
    // 这个 Accept 头让 GitHub 返回文件原文，不返回 base64。
    // This Accept header makes GitHub return the raw file, not base64.
    return await gh(['api', `repos/${owner}/${repo}/contents/${encodeURI(path)}?ref=${sha}`, '-H', 'Accept: application/vnd.github.raw']);
  } catch {
    // 文件不存在或者读取失败时，返回 null。
    // Return null when the file does not exist or the read fails.
    return null;
  }
}

/**
 * 读取 PR 上的行评论。
 * Read the line comments of the PR.
 */
export async function fetchReviewComments({ owner, repo, number }) {
  const list = await ghJson(`repos/${owner}/${repo}/pulls/${number}/comments?per_page=100`, { paginate: true });
  return list.map((c) => ({
    id: c.id,
    path: c.path,
    line: c.line,
    side: c.side,
    author: c.user.login,
    body: c.body,
    createdAt: c.created_at,
    url: c.html_url,
  }));
}

/**
 * 在 PR 的一行上发一条评论。行必须在 diff 中。
 * Post one comment on a line of the PR. The line must be in the diff.
 */
export async function postReviewComment(pr, { path, line, side = 'RIGHT', body }) {
  // RIGHT 是新文件一侧，line 是 head 上的行号；LEFT 是旧文件一侧，line 是旧文件的行号
  // RIGHT is the new-file side, and line is a head line number. LEFT is the old-file side, and line is an old-file line number.
  const payload = JSON.stringify({ body, commit_id: pr.headSha, path, line, side });
  const out = await gh(['api', '-X', 'POST', `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/comments`, '--input', '-'], payload);
  const c = JSON.parse(out);
  return { id: c.id, path: c.path, line: c.line, side: c.side, author: c.user.login, body: c.body, createdAt: c.created_at, url: c.html_url };
}

/**
 * 在 head commit 上设置状态检查。
 * Set a status check on the head commit.
 */
export async function setStatus(pr, { state, description, context }) {
  const payload = JSON.stringify({ state, description, context });
  await gh(['api', '-X', 'POST', `repos/${pr.owner}/${pr.repo}/statuses/${pr.headSha}`, '--input', '-'], payload);
}
