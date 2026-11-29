/*!
 * materials-smoke.mjs — 素材栏冒烟测试（Edge headless，CDP）
 *
 * 用法：
 *   node scripts/materials-smoke.mjs [http://127.0.0.1:8080/]
 *
 * 断言：
 *   1. 应用 boot 完成；
 *   2. 素材栏出现「全部 + 10 类」chips、117 张卡片；
 *   3. 首屏缩略图已加载（naturalWidth > 0）；
 *   4. 点类别 chip 过滤网格；
 *   5. 点素材卡片 → state.svgSource === 'builtin-material' 且画布非空。
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cdp } from './cdp-client.mjs';

const PAGE = process.argv[2] || 'http://127.0.0.1:8080/';
const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const PORT = Number(process.env.CDP_PORT || 9445);
const EXTERNAL = !!process.env.CDP_PORT;

const edge = EDGE_CANDIDATES.find(p => existsSync(p));
if (!edge) { console.error('找不到 Edge'); process.exit(2); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function ok(name, cond, detail) {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail && !cond ? '  → ' + detail : ''}`);
}

async function fetchTargets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return res.json();
}

const profile = EXTERNAL ? null : await mkdtemp(path.join(tmpdir(), 'badge-mat-smoke-'));
const child = EXTERNAL ? null : spawn(edge, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--allow-file-access-from-files',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, PAGE,
], { stdio: 'ignore' });

let c;
try {
  let target = null;
  for (let i = 0; i < 160 && !target; i++) {
    try {
      const list = await fetchTargets();
      target = list.find(t => t.type === 'page') || null;
    } catch { /* not ready */ }
    if (!target) await sleep(250);
  }
  if (!target) throw new Error('未发现页面 target（请确认后端已启动：node server/server.js）');

  c = cdp(target.webSocketDebuggerUrl);
  await c.ready;
  await c.send('Runtime.enable');
  await c.send('Page.enable');

  /* 等 boot + 素材库渲染完成 */
  let ready = false;
  for (let i = 0; i < 120; i++) {
    ready = await c.evalJs(`!!(window.Badge && Badge.debug && Badge.debug.state) && document.querySelectorAll('#material-grid .mat-card').length > 0`).catch(() => false);
    if (ready) break;
    await sleep(250);
  }
  ok('应用 boot 且素材网格已渲染', ready);

  if (ready) {
    const cats = await c.evalJs(`document.querySelectorAll('#material-cats .mat-chip').length`);
    ok('类别 chips = 11（全部 + 10 类）', cats === 11, '实际 ' + cats);

    const cards = await c.evalJs(`document.querySelectorAll('#material-grid .mat-card').length`);
    ok('素材卡片 = 117', cards === 117, '实际 ' + cards);

    /* 首屏缩略图加载（等懒加载完成） */
    await sleep(600);
    const thumbOk = await c.evalJs(`(() => {
      const img = document.querySelector('#material-grid .mat-card .mat-thumb');
      return !!img && img.naturalWidth > 0;
    })()`);
    ok('首屏缩略图已加载（naturalWidth>0）', thumbOk);

    /* 类别过滤：点「书籍类」chip */
    await c.evalJs(`(() => {
      const chip = [...document.querySelectorAll('#material-cats .mat-chip')].find(b => b.textContent === '书籍类');
      if (chip) chip.click();
      return !!chip;
    })()`);
    await sleep(150);
    const filtered = await c.evalJs(`document.querySelectorAll('#material-grid .mat-card').length`);
    ok('点「书籍类」过滤为 11 张', filtered === 11, '实际 ' + filtered);

    /* 点第一张卡片载入 */
    const name = await c.evalJs(`(() => {
      const card = document.querySelector('#material-grid .mat-card');
      const n = card ? card.dataset.id : null;
      if (card) card.click();
      return n;
    })()`);
    ok('点击卡片已触发', !!name);

    /* 等 loadSvg + SDF 重建完成 */
    let loaded = false;
    for (let i = 0; i < 120; i++) {
      loaded = await c.evalJs(`window.Badge && Badge.debug && Badge.debug.state && Badge.debug.state.svgSource === 'builtin-material'`).catch(() => false);
      if (loaded) break;
      await sleep(250);
    }
    ok('state.svgSource === builtin-material', loaded);

    const vis = await c.evalJs(`(() => {
      try { const s = Badge.renderer.readStats(); return s ? s.visible : -1; } catch (e) { return -1; }
    })()`);
    ok('画布非空（visible>0）', vis > 0, 'visible=' + vis);
  }

  const errors = c.events.filter(e => e.method === 'Runtime.exceptionThrown');
  ok('无浏览器异常', errors.length === 0, errors.slice(0, 2).map(e => e.params?.exceptionDetails?.text || '').join(' | '));

  const failed = results.filter(r => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  process.exitCode = failed.length ? 1 : 0;
} catch (err) {
  console.error('SMOKE ERROR:', err.message);
  process.exitCode = 2;
} finally {
  try { c?.ws.close(); } catch { /* ignore */ }
  try {
    if (child) {
      if (process.platform === 'win32') spawn('C:\\Windows\\System32\\taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else child.kill('SIGKILL');
    }
  } catch { /* ignore */ }
  await sleep(400);
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {});
}
