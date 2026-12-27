// Serves any copy of the site, so a test can run against a state that does not change underneath it. The tools in
// dev/webkit/ always come from here, whatever the copy holds.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = fileURLToPath(new URL('../..', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};

export function site(root = REPO, port = 5245) {
  root = resolve(root);
  const missing = [];
  const server = createServer(async (req, res) => {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const own = path.startsWith('/dev/webkit/');
    const base = own ? resolve(HERE) : root;
    const file = normalize(join(base, own ? path.slice('/dev/webkit'.length) : path));
    if (!file.startsWith(base)) { res.writeHead(403).end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
    } catch { missing.push(path); res.writeHead(404).end('not found'); }
  });
  return new Promise((done, no) => {
    server.on('error', no);
    server.listen(port, '127.0.0.1', () => done({ url: `http://localhost:${server.address().port}`, root, missing, close: () => { server.close(); server.closeAllConnections(); } }));
  });
}
