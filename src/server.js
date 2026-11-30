import crypto from 'node:crypto';
import http from 'node:http';
import { fetchReviewComments, postReviewComment, setStatus } from './github.js';
import { renderHtml } from './build.js';

// 状态检查在 GitHub 上的名字。
// The name of the status check on GitHub.
const CONTEXT = 'easy-pr-review';

// 读出请求体，解析成 JSON。请求体为空时返回 {}。
// Read the request body and parse it as JSON. Return {} for an empty body.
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

// 发出一个 JSON 响应。
// Send a JSON response.
function send(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

/**
 * 在本地打开审核页。评论直接发到 GitHub；开启 status 时，全部看完后状态检查才通过。
 * Open the review page locally. Comments go directly to GitHub. With status on, the status check passes only after every item is viewed.
 */
export async function serve(page, { port = 4173, status = false } = {}) {
  const pr = page.pr;
  // token 每次启动随机生成，只写进 serve 返回的页面。别的网站读不到这个页面，所以拿不到 token。
  // The token is random for each start. Only the page from serve contains it. Other websites cannot read this page, so they cannot get the token.
  const token = crypto.randomBytes(16).toString('hex');
  const html = renderHtml(page, { serve: true, status, token });
  // 只接受 127.0.0.1 和 localhost 两个 Host，端口在启动后确定。这样，把自己的域名解析到 127.0.0.1 的网站（DNS 重绑定）也会被拒绝。
  // Accept only the Hosts 127.0.0.1 and localhost. The port is known after the start. This also rejects a website that points its own domain to 127.0.0.1 (DNS rebinding).
  let hosts = new Set();

  // 开启状态检查时，先把检查设为没有通过
  // When the status check is on, first set it to pending.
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
        // side 不是 LEFT 时，都按 RIGHT 处理。
        // Any side that is not LEFT becomes RIGHT.
        return send(res, 200, await postReviewComment(pr, { path, line, side: side === 'LEFT' ? 'LEFT' : 'RIGHT', body }));
      }
      // 只接受“全部看完”这一种状态，页面不能把检查改回其他状态
      // Accept only the "all viewed" state. The page cannot set the check to a different state.
      if (req.method === 'POST' && req.url === '/api/status' && status) {
        await setStatus(pr, { state: 'success', description: '作者已经看完审核导览', context: CONTEXT });
        return send(res, 200, { ok: true });
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, 500, { error: String(e.stderr || e.message || e) });
    }
  });

  // 端口被占用时（例如另一个审核页还开着），依次试后面的端口，最多试 10 个。
  // If the port is in use (for example by another review page), try the next ports, up to 10.
  let at = port;
  for (;; at++) {
    try {
      await listen(server, at);
      break;
    } catch (e) {
      if (e.code !== 'EADDRINUSE' || at >= port + 9) throw e;
    }
  }
  // 用实际监听的端口。port 为 0 时，系统分配的端口和 at 不同。
  // Use the port that the server listens on. With port 0, the system picks a port that is not at.
  const real = server.address().port;
  hosts = new Set([`127.0.0.1:${real}`, `localhost:${real}`]);
  return { url: `http://127.0.0.1:${real}/`, server };
}

// 在 127.0.0.1 的一个端口上开始监听。端口被占用时 Promise 失败。
// Start to listen on one port of 127.0.0.1. The promise fails if the port is in use.
function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}
