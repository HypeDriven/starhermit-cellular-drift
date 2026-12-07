import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';
const dir = resolve('.');
const OUT = resolve('out/playtest/desktop'); mkdirSync(OUT, { recursive: true });
function findPlaywright() {
  const roots = [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))];
  for (const r of roots) { const p = join(r, 'node_modules', 'playwright-core'); if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core'); }
  throw new Error('no playwright-core');
}
const { chromium } = findPlaywright();
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.glb': 'model/gltf-binary', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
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
const { browser, close } = await launchChrome(chromium);
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
let n = 0;
const shot = async (label = '') => { n++; const f = join(OUT, String(n).padStart(2, '0') + '.png'); await page.screenshot({ path: f }); console.log('shot', n, label); };
const key = async (k, hold = 120) => { await page.keyboard.down(k); await page.waitForTimeout(hold); await page.keyboard.up(k); await page.waitForTimeout(400); };
const W = 1440, H = 900;
const wait = (ms) => page.waitForTimeout(ms);
// steer with mouse around the dish in a wandering path, shots periodically
async function play(seconds, { split = false, eject = false, shotEvery = 6 } = {}) {
  const t0 = Date.now(); let i = 0, last = 0;
  while ((Date.now() - t0) / 1000 < seconds) {
    const a = i * 0.5;
    await page.mouse.move(W / 2 + Math.cos(a) * 350, H / 2 + Math.sin(a * 1.3) * 250, { steps: 6 });
    if (split && i % 12 === 5) await page.keyboard.press('Space');
    if (eject && i % 9 === 3) await page.keyboard.press('KeyE');
    await wait(250); i++;
    if ((Date.now() - t0) / 1000 - last >= shotEvery) { last = (Date.now() - t0) / 1000; await shot('play'); }
  }
}
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => { const s = document.getElementById('starhermit-status'); return document.documentElement.dataset.starhermit === 'error' || (s && s.hidden); }, null, { timeout: 120000 }).catch(() => {});
await wait(6000);
await page.mouse.click(4, 4); await wait(3000);
await shot('title');
await key('Enter'); await wait(4000); await shot('modes');
await key('Enter'); await wait(4000); await shot('learn');
await key('Enter'); await wait(5000); await shot('lesson1');
await play(25, { shotEvery: 8 });
await key('KeyH'); await wait(2000); await shot('hint');
await key('Escape'); await wait(3000); await shot('pause');
await key('Escape'); await wait(3000);
// back out to menus and try other modes
for (let m = 1; m <= 4; m++) {
  await key('Escape'); await wait(3000); await key('Escape'); await wait(3000);
  await shot('menu before mode ' + m);
  for (let t = 0; t < m; t++) await key('Tab');
  await key('Enter'); await wait(4000); await shot('mode ' + m + ' list');
  await key('Enter'); await wait(5000); await shot('mode ' + m + ' start');
  await key('Enter'); await wait(5000); await shot('mode ' + m + ' entered');
  await play(40, { split: true, eject: true, shotEvery: 8 });
  await key('Space'); await wait(2500); await shot('split');
  await key('KeyE'); await wait(2500); await shot('eject');
}
console.log('problems', JSON.stringify(problems.slice(0, 10)));
await close(); server.close();
