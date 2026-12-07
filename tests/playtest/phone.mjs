import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';
const dir = resolve('.');
const out = resolve('out/playtest/phone'); mkdirSync(out, { recursive: true });
let pw;
for (const r of [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))]) {
  const p = join(r, 'node_modules', 'playwright-core');
  if (existsSync(p)) { pw = createRequire(join(r, 'package.json'))('playwright-core'); break; }
}
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  if (path === 'api/v1/time') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ serverTime: Date.now(), serverTimeIso: new Date().toISOString() })); return; }
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.') || p === '..') || ['tests', 'tools', 'node_modules'].includes(parts[0])) { res.writeHead(404).end(); return; }
  const file = join(dir, path);
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
const gpuChrome = existsSync(join(dir, '..', 'tools', 'gpu-chrome.mjs')) ? join(dir, '..', 'tools', 'gpu-chrome.mjs') : join(homedir(), 'games/tools/gpu-chrome.mjs');
const { launchChrome } = await import(gpuChrome);
const { browser, close } = await launchChrome(pw.chromium);
const W = 390, H = 844;
const ctx = await browser.newContext({ viewport: { width: W, height: H }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
const page = await ctx.newPage();
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.log('console', m.type(), m.text()); });
page.on('pageerror', (e) => console.log('pageerror', e.message));
const cdp = await ctx.newCDPSession(page);
let n = 0;
const shot = async (tag = '') => { await page.screenshot({ path: join(out, `${String(n++).padStart(2, '0')}.png`) }); console.log('shot', n - 1, tag); };
const tap = async (fx, fy) => { await page.touchscreen.tap(W * fx, H * fy); await page.waitForTimeout(700); };
// press and drag a finger from (fx,fy) toward (tx,ty) and hold for ms
const drag = async (fx, fy, tx, ty, ms) => {
  const pt = (x, y) => [{ x: W * x, y: H * y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(fx, fy) });
  const steps = 8;
  for (let i = 1; i <= steps; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(fx + (tx - fx) * i / steps, fy + (ty - fy) * i / steps) }); await page.waitForTimeout(ms / steps); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
};
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => { const s = document.getElementById('starhermit-status'); return document.documentElement.dataset.starhermit === 'error' || (s && s.hidden); }, null, { timeout: 120000 });
await page.waitForTimeout(6000);
await shot('loaded');
await page.mouse.click(4, 4); await page.waitForTimeout(4000);
await shot('title');
const key = async (k) => { await page.keyboard.press(k); await page.waitForTimeout(4000); };
await key('Enter'); await shot('modes');
await key('Enter'); await shot('learn');
await key('Enter'); await page.waitForTimeout(3000); await shot('lesson1');
for (let i = 0; i < 16; i++) {
  await drag(0.5, 0.6, 0.15 + 0.7 * ((i * 0.37) % 1), 0.2 + 0.6 * ((i * 0.61) % 1), 2500);
  await page.waitForTimeout(1500);
  if (i % 4 === 3) { await tap(0.85, 0.92); await page.waitForTimeout(2500); }
  await shot(`play ${i}`);
}
await key('Escape'); await shot('pause');
await close(); server.close();
