/**
 * 依存パッケージゼロの軽量ローカルWebサーバー（PC＋同一Wi-Fiのスマホ/タブレット対応）
 * 起動: node server.js (デフォルト 0.0.0.0:3000)
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function getLanUrls(port) {
  const nets = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

function resolveFilePath(urlPath) {
  const cleanUrl = decodeURIComponent(urlPath.split('?')[0]);
  if (cleanUrl === '/' || cleanUrl === '/index.html') {
    return path.join(__dirname, 'public', 'index.html');
  }
  if (cleanUrl.startsWith('/src/')) {
    return path.join(__dirname, cleanUrl);
  }
  return path.join(__dirname, 'public', cleanUrl);
}

const server = http.createServer((req, res) => {
  const cleanUrl = decodeURIComponent((req.url || '/').split('?')[0]);

  if (cleanUrl === '/api/network-info') {
    const urls = getLanUrls(PORT);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ port: PORT, urls }));
    return;
  }

  const filePath = resolveFilePath(cleanUrl);
  const normalized = path.normalize(filePath);

  if (!normalized.startsWith(__dirname)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(normalized, (err, content) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(err.code === 'ENOENT' ? 'Not Found' : 'Internal Server Error');
      return;
    }
    const ext = path.extname(normalized).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  });
});

server.listen(PORT, HOST, () => {
  console.log('====================================================');
  console.log(`🀄 雀理（JANRI）麻雀トレーニング起動中`);
  console.log(`  PCから開く       : http://127.0.0.1:${PORT}`);
  const lanUrls = getLanUrls(PORT);
  if (lanUrls.length > 0) {
    for (const u of lanUrls) {
      console.log(`  スマホ/タブレット : ${u}`);
    }
  }
  console.log('====================================================');
});
