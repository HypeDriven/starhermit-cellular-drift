import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';

const dir = resolve('.');
const { chromium } = createRequire(join(dir, 'package.json'))('playwright-core');
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
  '.ttf': 'font/ttf', '.woff2': 'font/woff2',
};
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  if (path === 'api/v1/time') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ serverTime: Date.now(), serverTimeIso: new Date().toISOString() }));
    return;
  }
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.') || p === '..') || ['tests', 'tools', 'node_modules'].includes(parts[0])) {
    res.writeHead(404).end();
    return;
  }
  const file = join(dir, path);
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
const gpuChrome = existsSync(join(dir, '..', 'tools', 'gpu-chrome.mjs'))
  ? join(dir, '..', 'tools', 'gpu-chrome.mjs')
  : join(homedir(), 'games/tools/gpu-chrome.mjs');
const { launchChrome } = await import(gpuChrome);
const { browser, gpu, close } = await launchChrome(chromium);
console.log('# casual chrome on', gpu);
const out = 'out/playtest/casual';
mkdirSync(out, { recursive: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`console ${m.type()}:`, m.text()); });
page.on('pageerror', (e) => console.log('pageerror:', e.message));

let n = 0;
const shot = async (tag) => {
  const f = join(out, String(n++).padStart(2, '0') + '.png');
  await page.screenshot({ path: f });
  console.log('shot', f, tag);
};
const key = async (k, hold = 150) => {
  await page.keyboard.down(k);
  await page.waitForTimeout(hold);
  await page.keyboard.up(k);
};

await page.goto(url, { waitUntil: 'load' });
const started = await page.waitForFunction(() => {
  const s = document.getElementById('starhermit-status');
  return document.documentElement.dataset.starhermit === 'error' || (s && s.hidden);
}, null, { timeout: 120000 }).then(() => true, () => false);
await page.waitForTimeout(6000);
const state = await page.evaluate(() => document.documentElement.dataset.starhermit ?? '');
console.log(`# loaded started=${started} state=${state}`);

await page.mouse.click(4, 4);
await page.waitForTimeout(4000);
await shot('title');

// Play -> Modes -> Journey (Tab once from Learn) -> Stage 1
await key('Enter');
await page.waitForTimeout(4000);
await shot('modes');

await key('Tab');
await page.waitForTimeout(1000);
await key('Enter');
await page.waitForTimeout(4000);
await shot('journey-list');

await key('Enter');
await page.waitForTimeout(5000);
await shot('journey-play-start');

// Play for ~60s steering with pointer, trying split, eject, hint
const t0 = Date.now();
let i = 0;
while (Date.now() - t0 < 60000) {
  i++;
  const a = i * 0.45;
  await page.mouse.move(720 + Math.cos(a) * 420, 450 + Math.sin(a * 1.2) * 280, { steps: 6 });
  if (i % 8 === 0) await key('Space');
  if (i % 13 === 0) await key('KeyE');
  if (i === 5) await key('KeyH');
  await page.waitForTimeout(800);
  if (i % 5 === 0) await shot(`play-${i}`);
}
await shot('play-end');

await key('Escape');
await page.waitForTimeout(3000);
await shot('pause');

await close();
server.close();
