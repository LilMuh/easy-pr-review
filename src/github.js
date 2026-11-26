import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** 把 PR 链接拆成 owner、repo 和编号。 */
export function parsePrUrl(url) {
  const m = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url);
  if (!m) throw new Error(`不是 PR 链接：${url}`);
  return { owner: m[1], repo: m[2], number: Number(m[3]) };
}

async function gh(args, input) {
  const child = run('gh', args, { maxBuffer: 64 * 1024 * 1024 });
  if (input !== undefined) {
    child.child.stdin.end(input);
  }
  const { stdout } = await child;
  return stdout;
}

async function ghJson(path, { paginate = false } = {}) {
  const args = ['api', path];
  // 分页接口一次返回多页，用 --slurp 合成一个数组
  if (paginate) args.push('--paginate', '--slurp');
  const out = JSON.parse(await gh(args));
  return paginate ? out.flat() : out;
}

/** 读取 PR 的标题、说明、head 和改动文件。 */
export async function fetchPr({ owner, repo, number }) {
  const base = `repos/${owner}/${repo}`;
  const pr = await ghJson(`${base}/pulls/${number}`);
  const files = await ghJson(`${base}/pulls/${number}/files?per_page=100`, { paginate: true });
  return {
    owner, repo, number,
    url: pr.html_url,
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

/** 读取 head 上一个文件的全文。删除的文件返回 null。 */
export async function fetchContent({ owner, repo }, sha, path) {
  try {
    return await gh(['api', `repos/${owner}/${repo}/contents/${encodeURI(path)}?ref=${sha}`, '-H', 'Accept: application/vnd.github.raw']);
  } catch {
    return null;
  }
}

/** 读取 PR 上的行评论。 */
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

/** 在 PR 的一行上发一条评论。行必须在 diff 中。 */
export async function postReviewComment(pr, { path, line, side = 'RIGHT', body }) {
  // RIGHT 是新文件一侧，line 是 head 上的行号；LEFT 是旧文件一侧，line 是旧文件的行号
  const payload = JSON.stringify({ body, commit_id: pr.headSha, path, line, side });
  const out = await gh(['api', '-X', 'POST', `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/comments`, '--input', '-'], payload);
  const c = JSON.parse(out);
  return { id: c.id, path: c.path, line: c.line, side: c.side, author: c.user.login, body: c.body, createdAt: c.created_at, url: c.html_url };
}

/** 在 head commit 上设置状态检查。 */
export async function setStatus(pr, { state, description, context }) {
  const payload = JSON.stringify({ state, description, context });
  await gh(['api', '-X', 'POST', `repos/${pr.owner}/${pr.repo}/statuses/${pr.headSha}`, '--input', '-'], payload);
}
