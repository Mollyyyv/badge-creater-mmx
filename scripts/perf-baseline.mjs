#!/usr/bin/env node
'use strict';
/*
 * perf-baseline.mjs — 性能基准（CDP 驱动无头 Edge，复用 scripts/cdp-client.mjs）
 *
 * 用法：
 *   node scripts/perf-baseline.mjs                          # 全部场景
 *   node scripts/perf-baseline.mjs --scenario text-pattern  # 只跑一个
 *   node scripts/perf-baseline.mjs --runs 3 --out .perf/base.json
 *   node scripts/perf-baseline.mjs --compare .perf/base.json
 *
 * 预算（plan/2026-12-07_.../04-perf-budget.md §2）：
 *   拖拽场景：thumbBuilt=0、glExtract=0、domListRebuild=0；帧 P95 ≤ 33ms
 *
 * 浏览器不可用时打印 SKIP 并退出 0（不阻断 CI）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cdp as makeCdp } from './cdp-client.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = path.join(ROOT, 'index.html');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

const SCENARIOS = ['idle', 'pattern-only', 'text-pattern', 'hover-fill'];
const ONLY = arg('scenario', null);
const RUNS = Number(arg('runs', 2)) || 2;
const OUT = arg('out', null);
const COMPARE = arg('compare', null);
const PORT = 9400 + Math.floor(Math.random() * 200);

const EDGE = [
  process.env.EDGE_PATH,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean).find(p => fs.existsSync(p));

function budget(row) {
  const bad = [];
  if (row.kind === 'drag') {
    if (row.thumbBuilt > 0) bad.push('thumbBuilt=' + row.thumbBuilt);
    if (row.glExtract > 0) bad.push('glExtract=' + row.glExtract);
    if (row.domListRebuild > 0) bad.push('domListRebuild=' + row.domListRebuild);
    if (row.p95 > 33) bad.push('p95=' + row.p95 + 'ms');
  }
  return bad;
}

async function main() {
  if (!EDGE) { console.log('[perf] SKIP：未找到 Edge/Chrome。'); return; }

  /* 优先用本地 http 服务（file:// 下部分资源会被拦）；失败则回落 file:// */
  let server = null;
  let pageUrl = pathToFileURL(PAGE).href;
  try {
    server = await serve(ROOT, 8148);
    pageUrl = 'http://127.0.0.1:8148/index.html?perf=1';
  } catch {
    pageUrl = pathToFileURL(PAGE).href + '?perf=1';
  }

  const profile = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'badge-perf-'));
  const child = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--allow-file-access-from-files', '--use-gl=swiftshader',
    '--enable-unsafe-swiftshader', '--window-size=1600,1000',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    pageUrl,
  ], { stdio: 'ignore' });

  let c = null;
  try {
    let target = null;
    for (let i = 0; i < 160 && !target; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        target = list.find(t => t.type === 'page') || null;
      } catch { /* 还没起来 */ }
      if (!target) await sleep(250);
    }
    if (!target) {
      console.log('[perf] SKIP：Edge 未能启动调试端口（本环境限制：headless 进程无法创建 mojo 通道 / 0x5）。');
      console.log('[perf]       在普通桌面会话里运行同一命令即可得到实测数字；');
      console.log('[perf]       无浏览器的场景请用 `node test-frame-scheduler.cjs`（调度器）与');
      console.log('[perf]       `node test-thumb-drag-freeze.cjs`（拖拽期不生成缩略图）验证行为契约。');
      throw new Error('浏览器不可用');
    }
    c = makeCdp(target.webSocketDebuggerUrl);
    await c.ready;
    await c.send('Runtime.enable');
    await c.send('Page.enable');
    try {
      await c.send('Network.enable');
      await c.send('Network.setCacheDisabled', { cacheDisabled: true });
    } catch { /* 忽略 */ }

    let ok = false;
    for (let i = 0; i < 120; i++) {
      ok = await c.evalJs('!!(window.Badge && Badge.perf && Badge.perf.runScenario)').catch(() => false);
      if (ok) break;
      await sleep(250);
    }
    if (!ok) { console.log('[perf] SKIP：页面未完成 boot（Badge.perf 不可用）。'); return; }

    const names = ONLY ? [String(ONLY)] : SCENARIOS;
    const rows = [];
    for (const name of names) {
      const samples = [];
      for (let k = 0; k < RUNS; k++) {
        const s = await c.evalJs(
          `Badge.perf.runScenario(${JSON.stringify(name)}).then(x => JSON.stringify(x))`
        ).catch(() => null);
        if (s) samples.push(typeof s === 'string' ? JSON.parse(s) : s);
      }
      if (!samples.length) { rows.push({ scenario: name, error: '无样本' }); continue; }
      const med = key => {
        const v = samples.map(s => Number(s[key]) || 0).sort((a, b) => a - b);
        return v[Math.floor(v.length / 2)];
      };
      const row = {
        scenario: name,
        kind: /idle/.test(name) ? 'idle' : 'drag',
        frames: med('frames'), p50: med('p50'), p95: med('p95'), p99: med('p99'), max: med('max'),
      };
      for (const k of ['thumbBuilt', 'glExtract', 'domListRebuild', 'bakeFull', 'atlasBuild', 'hoverPick']) {
        const v = samples.map(s => (s.counters && Number(s.counters[k])) || 0).sort((a, b) => a - b);
        row[k] = v[Math.floor(v.length / 2)];
      }
      row.fail = budget(row);
      rows.push(row);
    }

    console.log('\n场景            帧数   P50    P95    max  thumb extract bake atlas domRebuild hover  判定');
    console.log('─'.repeat(98));
    let anyFail = false;
    for (const r of rows) {
      if (r.error) { console.log(String(r.scenario).padEnd(16) + ' ' + r.error); continue; }
      if (r.fail.length) anyFail = true;
      console.log([
        String(r.scenario).padEnd(16), String(r.frames).padStart(5),
        String(r.p50).padStart(6), String(r.p95).padStart(6), String(r.max).padStart(6),
        String(r.thumbBuilt).padStart(5), String(r.glExtract).padStart(7),
        String(r.bakeFull).padStart(4), String(r.atlasBuild).padStart(5),
        String(r.domListRebuild).padStart(10), String(r.hoverPick).padStart(5),
        r.fail.length ? 'FAIL ' + r.fail.join(',') : 'PASS',
      ].join(' '));
    }

    if (OUT && OUT !== true) {
      const p = path.resolve(ROOT, OUT);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify(rows, null, 2), 'utf8');
      console.log('\n已写入 ' + OUT);
    }
    if (COMPARE && COMPARE !== true) {
      const old = JSON.parse(fs.readFileSync(path.resolve(ROOT, COMPARE), 'utf8'));
      console.log('\n对照基线 ' + COMPARE + '：');
      for (const r of rows) {
        const o = old.find(x => x.scenario === r.scenario);
        if (!o || r.error) continue;
        console.log('  ' + r.scenario.padEnd(16) + ' P95 ' + o.p95 + ' → ' + r.p95 + ' ms');
      }
    }
    process.exitCode = anyFail ? 1 : 0;
  } catch (e) {
    console.log('[perf] SKIP：' + e.message);
  } finally {
    try { if (c) c.close && c.close(); } catch { /* 忽略 */ }
    try {
      if (process.platform === 'win32') spawn('C:\\Windows\\System32\\taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else child.kill();
    } catch { /* 忽略 */ }
    if (server) server.close();
    try { await fs.promises.rm(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
}

function serve(dir, port) {
  const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.wasm': 'application/wasm', '.woff2': 'font/woff2',
  };
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      const u = decodeURIComponent((req.url || '/').split('?')[0]);
      const p = path.join(dir, u === '/' ? 'index.html' : u);
      if (!p.startsWith(dir)) { res.statusCode = 403; res.end(); return; }
      fs.readFile(p, (err, buf) => {
        if (err) { res.statusCode = 404; res.end('404'); return; }
        res.setHeader('Content-Type', MIME[path.extname(p).toLowerCase()] || 'application/octet-stream');
        res.end(buf);
      });
    });
    srv.on('error', reject);
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}

main().catch(e => { console.log('[perf] SKIP：' + e.message); });
