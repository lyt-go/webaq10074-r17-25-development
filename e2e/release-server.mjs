#!/usr/bin/env node
// 正式发布包静态服务：只提供 frontend/dist（公开目录），可对指定资源注入延迟，
// 用于复现「北门材料下载迟到（2 秒以上）」的现场网络情形。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? './dist');
const port = Number(process.argv[3] ?? process.env.PORT ?? 4173);
const delayRules = new Map();
for (const rule of (process.env.DELAY_RULES ?? '').split(',').filter(Boolean)) {
  const [path, ms] = rule.split('=');
  delayRules.set(path, Number(ms));
}

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const delay = delayRules.get(url.pathname);
  if (delay) await new Promise(done => setTimeout(done, delay));
  const safePath = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(root, safePath);
  if (!file.startsWith(root)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  }
}).listen(port, '127.0.0.1', () => {
  console.log(JSON.stringify({ root, port, delayRules: Object.fromEntries(delayRules) }));
});
