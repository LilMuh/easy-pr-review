import crypto from 'node:crypto';
import http from 'node:http';
import { fetchReviewComments, postReviewComment, setStatus } from './github.js';
import { renderHtml } from './build.js';

const CONTEXT = 'easy-pr-review';

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
}

function send(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

/** 在本地打开审核页。评论直接发到 GitHub；开启 status 时，全部看完后状态检查才通过。 */
export async function serve(page, { port = 4173, status = false } = {}) {
  const pr = page.pr;
  // token 每次启动随机生成，只写进 serve 返回的页面。别的网站读不到这个页面，所以拿不到 token。
  const token = crypto.randomBytes(16).toString('hex');
  const html = renderHtml(page, { serve: true, status, token });
  // 只接受这两个 Host。这样，把自己的域名解析到 127.0.0.1 的网站（DNS 重绑定）也会被拒绝。
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  // 开启状态检查时，先把检查设为没有通过
  if (status) {
    await setStatus(pr, { state: 'pending', description: '作者还没有看完审核导览', context: CONTEXT });
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!hosts.has(req.headers.host)) {
        return send(res, 403, { error: 'host not allowed' });
      }
      if (req.url.startsWith('/api/') && req.headers['x-epr-token'] !== token) {
        return send(res, 403, { error: 'bad token' });
      }
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      if (req.method === 'GET' && req.url === '/api/comments') {
        return send(res, 200, await fetchReviewComments(pr));
      }
      if (req.method === 'POST' && req.url === '/api/comments') {
        const { path, line, side, body } = await readBody(req);
        return send(res, 200, await postReviewComment(pr, { path, line, side: side === 'LEFT' ? 'LEFT' : 'RIGHT', body }));
      }
      // 只接受“全部看完”这一种状态，页面不能把检查改回其他状态
      if (req.method === 'POST' && req.url === '/api/status' && status) {
        await setStatus(pr, { state: 'success', description: '作者已经看完审核导览', context: CONTEXT });
        return send(res, 200, { ok: true });
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, 500, { error: String(e.stderr || e.message || e) });
    }
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${port}/`, server };
}
