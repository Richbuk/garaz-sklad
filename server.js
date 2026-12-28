import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let APP_VERSION = process.env.APP_VERSION || '1.1.0';
try {
  const pkgRaw = await fs.readFile(path.join(__dirname, 'package.json'), 'utf8');
  const pkg = JSON.parse(pkgRaw);
  if (pkg.version) APP_VERSION = pkg.version;
} catch {
  // Keep default version
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.svg']);

const ALLOWED_STATIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/manifest.webmanifest', 'public/manifest.webmanifest'],
  ['/icon.svg', 'public/icon.svg'],
  ['/firebase-applet-config.json', 'firebase-applet-config.json'],
  ['/src/style.css', 'src/style.css'],
  ['/src/firebase.js', 'src/firebase.js'],
  ['/src/schema.js', 'src/schema.js'],
  ['/src/catalog.js', 'src/catalog.js'],
  ['/src/main.js', 'src/main.js']
]);

function setCommonHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
}

const server = http.createServer(async (req, res) => {
  setCommonHeaders(res);

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const reqUrl = new URL(req.url || '/', 'http://localhost');
  const pathname = reqUrl.pathname;

  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ status: 'ok', version: APP_VERSION }));
    return;
  }

  const relFile = ALLOWED_STATIC_FILES.get(pathname);
  if (!relFile) {
    // SPA fallback to index.html for clean routes, 404 for unknown assets
    if (path.extname(pathname)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
  }

  const targetRel = relFile || 'index.html';
  const fullPath = path.join(__dirname, targetRel);
  const ext = path.extname(fullPath);

  try {
    const content = await fs.readFile(fullPath);
    const etag = `"${crypto.createHash('sha1').update(content).digest('hex').slice(0, 16)}"`;
    const isMutable = ext === '.html' || ext === '.webmanifest' || ext === '.json';
    const hasVersionQuery = reqUrl.searchParams.has('v');
    const cacheControl = isMutable
      ? 'no-cache'
      : hasVersionQuery
        ? 'public, max-age=86400'
        : 'public, max-age=300, must-revalidate';

    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl });
      res.end();
      return;
    }

    const headers = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': cacheControl,
      ETag: etag,
      Vary: 'Accept-Encoding'
    };

    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    const shouldGzip =
      COMPRESSIBLE_EXTS.has(ext) && content.length > 512 && acceptEncoding.includes('gzip');

    if (shouldGzip) {
      const zipped = gzipSync(content, { level: 6 });
      headers['Content-Encoding'] = 'gzip';
      headers['Content-Length'] = String(zipped.length);
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : zipped);
    } else {
      headers['Content-Length'] = String(content.length);
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : content);
    }
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }
});

const port = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

server.listen(port, host, () => {
  console.log(`Server listening on http://localhost:${port}`);
});
