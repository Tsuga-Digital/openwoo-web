import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSiteHeader } from './site-header.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootArg = process.argv[2] || '.';
const rootDir = path.resolve(__dirname, '..', rootArg);
const port = Number(process.env.PORT || 8080);
const host = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${host}:${port}`);
  const routes = new Map([['/', '/index.html'], ['/app', '/app/index.html'],
    ['/app/', '/app/index.html'], ['/setup', '/setup/index.html'], ['/setup/', '/setup/index.html'], ['/about', '/about/index.html'], ['/about/', '/about/index.html'],
    ['/privacy', '/privacy/index.html'], ['/privacy/', '/privacy/index.html'],
    ['/support', '/support/index.html'], ['/support/', '/support/index.html']]);
  let relPath;
  try {
    relPath = routes.get(reqUrl.pathname) || decodeURIComponent(reqUrl.pathname);
  } catch {
    res.writeHead(400).end('Bad Request');
    return;
  }
  const safePath = path.resolve(rootDir, '.' + relPath);
  if (!safePath.startsWith(rootDir + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(safePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404).end('Not Found');
      return;
    }
    const filePath = safePath;
    fs.readFile(filePath, (readErr, data) => {
      if (readErr) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      if (ext === '.html' && rootDir === path.resolve(__dirname, '..')) {
        const page = relPath.replace(/\/index\.html$/, '') || '/';
        data = renderSiteHeader(data.toString('utf8'), page);
      }
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    });
  });
});

server.listen(port, host, () => {
  console.log(`OpenWoo web serving ${rootDir} at http://${host}:${port}`);
});
