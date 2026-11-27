/*!
 * text-light-regression.mjs — 文本画布全域 / 材质 / 阴影的像素级回归（真机执行）
 *
 * 用途：把方案里的定量验收（A4 材质 ΔE、A6 阴影方位、A7 阴影长度、V1 画布全域）
 *       变成可重复执行的截图 + 像素分析报告，无需人工目视。
 *
 * 执行方式（Windows，Edge 无法由 Node 直接拉起时）：
 *   powershell -File scripts/text-light-regression.ps1
 * 或已有调试端口时：
 *   $env:CDP_PORT=9444; node scripts/text-light-regression.mjs
 *
 * 依赖：scripts/cdp-client.mjs；页面需能加载（file:// 或本地 http）。
 * 输出：.tmp/text-light/<case>.png（每例截图）+ .tmp/text-light/report.json + 控制台摘要。
 * 退出码：0 = 全部通过；1 = 有失败；2 = 环境错误（无浏览器/页面未加载）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { cdp } from './cdp-client.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PAGE = path.resolve(process.argv[2] || path.join(ROOT, 'index.html'));
const OUT = path.join(ROOT, '.tmp', 'text-light');
const PORT = Number(process.env.CDP_PORT || 9445);
const EXTERNAL = !!process.env.CDP_PORT;   // 由外部脚本（.ps1）启动浏览器时不再自启
const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];
const sleep = ms => new Promise(r => setTimeout(r, ms));

const results = [];
function record(id, ok, detail) {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${detail == null ? '' : JSON.stringify(detail)}`);
}

/* ---------------- 1. 连接页面 ---------------- */
async function findTarget() {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const t = list.find(x => x.type === 'page' && /index\.html/.test(x.url));
      if (t) return t;
    } catch (e) { /* not ready */ }
    await sleep(250);
  }
  return null;
}

async function openTarget(c) {
  for (let i = 0; i < 120; i++) {
    const ok = await c.evalJs('!!(window.Badge && Badge.debug && Badge.debug.state)').catch(() => false);
    if (ok) return true;
    await sleep(250);
  }
  return false;
}

/* ---------------- 2. 像素工具（在页面内执行） ---------------- */
const PIXEL_HELPER = `
window.__tl = {
  shot() {
    const r = Badge.renderer;
    if (!r || !r.captureFrame) return null;
    const c = r.captureFrame();
    return c ? c.toDataURL('image/png') : null;
  },
  /* 文本层像素直方图：用页面内 canvas 读整帧，统计非透明像素的包围盒与平均色 */
  analyze(dpr) {
    const r = Badge.renderer;
    const c = r.captureFrame();
    if (!c) return null;
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let minX = c.width, minY = c.height, maxX = -1, maxY = -1, n = 0, sr = 0, sg = 0, sb = 0;
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        if (d[i + 3] <= 8) continue;
        n++;
        sr += d[i]; sg += d[i + 1]; sb += d[i + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    return n ? { w: c.width, h: c.height, n, minX, minY, maxX, maxY, avg: [sr / n, sg / n, sb / n] } : { w: c.width, h: c.height, n: 0 };
  },
  /* 在 (x,y,w,h) 区域内找「暗于阈值的像素」重心，用于阴影方向/长度 */
  darkCentroid(x, y, w, h, thr) {
    const r = Badge.renderer;
    const c = r.captureFrame();
    if (!c) return null;
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(x, y, w, h).data;
    let n = 0, sx = 0, sy = 0;
    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
      const i = (yy * w + xx) * 4;
      const lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      if (d[i + 3] > 8 && lum < thr) { n++; sx += xx; sy += yy; }
    }
    return n ? { n, x: x + sx / n, y: y + sy / n } : { n: 0 };
  },
};
true`;

/* ---------------- 3. 用例 ---------------- */
async function setLight(c, azimuthDeg, elevationDeg) {
  /* 复用 anim-export 的方位→指针换算，保证与动画/读数同一口径 */
  await c.evalJs(`(() => {
    const pt = Badge.animExport.azimuthToPointer(${azimuthDeg}, ${elevationDeg});
    Badge.debug.state.light.px = pt.px; Badge.debug.state.light.py = pt.py;
    Badge.debug.syncFrameUniforms();
    return true;
  })()`);
  await sleep(120);
}

let child = null;
let profile = null;
function startBrowser() {
  const exe = BROWSERS.find(p => p && fs.existsSync(p));
  if (!exe) return null;
  profile = fs.mkdtempSync(path.join(tmpdir(), 'badge-textlight-'));
  child = spawn(exe, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--allow-file-access-from-files',
    '--window-size=1400,1000', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile,
    pathToFileURL(PAGE).href,
  ], { stdio: 'ignore' });
  return child;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  if (!EXTERNAL) {
    const b = startBrowser();
    if (!b) { console.error('未找到 Edge / Chrome'); process.exit(2); }
    console.log('已启动浏览器（pid ' + b.pid + '，端口 ' + PORT + '）');
  }
  const target = await findTarget();
  if (!target) { console.error('找不到页面 target（调试端口 ' + PORT + '）'); process.exit(2); }
  const c = cdp(target.webSocketDebuggerUrl);
  await c.ready;
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  if (!(await openTarget(c))) { console.error('页面未完成 boot：window.Badge.debug 不可用'); process.exit(2); }
  /* 回归脚本统一走 Badge.debug.state（与既有 ui-smoke 同一只读出口） */
  await c.evalJs('window.Badge.state = Badge.debug.state; true');
  await c.evalJs(PIXEL_HELPER);
  record('env.boot', true, await c.evalJs('({ diag: Badge.renderer.diagnose().shaderLog || "ok" })'));

  /* ---- T1 画布全域：文字在 0..1 外仍可见（放大相机 + 平移） ---- */
  await c.evalJs(`(() => {
    const B = Badge;
    B.handlers.onAddTextLayerPreset('preset-v2-title-arch');
    const l = B.debug.state.textLayers[B.debug.state.textLayers.length - 1];
    if (!l) return null;
    l.boxes[0].fit = 'fixed';
    l.boxes[0].rect = { x: 0.82, y: 0.42, w: 0.34, h: 0.16 };
    B.debug.state.textAtlas = null;
    B.handlers.onSetTextParam(l.id, 'rectX', 0.82);
    B.renderer.fit();
    return l.id;
  })()`);
  await sleep(500);
  const t1 = await c.evalJs('__tl.analyze()');
  const shot1 = await c.evalJs('__tl.shot()');
  if (shot1) fs.writeFileSync(path.join(OUT, 'T1-canvas-extent.png'), Buffer.from(shot1.split(',')[1], 'base64'));
  record('T1.canvas-extent', t1 && t1.n > 0 && t1.maxX >= t1.w * 0.9, t1);

  /* ---- T2 材质：六材质依次截图，记录平均色（供 ΔE 对比） ---- */
  const matSamples = [];
  for (let m = 1; m <= 6; m++) {
    await c.evalJs(`(() => {
      const B = Badge; const l = B.debug.state.textLayers[B.debug.state.textLayers.length - 1];
      B.handlers.onSetTextParam(l.id, 'material', ${m});
      return true;
    })()`);
    await sleep(250);
    const a = await c.evalJs('__tl.analyze()');
    matSamples.push({ m, avg: a && a.avg });
    const s = await c.evalJs('__tl.shot()');
    if (s) fs.writeFileSync(path.join(OUT, `T2-material-${m}.png`), Buffer.from(s.split(',')[1], 'base64'));
  }
  const distinct = matSamples.filter(s => s.avg);
  let distinctCount = 0;
  for (let i = 0; i < distinct.length; i++) {
    const a = distinct[i].avg;
    conn: for (let j = 0; j < i; j++) {
      const b = distinct[j].avg;
      const d = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
      if (d > 18) { distinctCount++; break conn; }
    }
  }
  record('T2.materials-distinct', distinct.length === 6 && distinctCount >= 4, { samples: matSamples, distinctCount });

  /* ---- T3 平涂阴影：四方位 × 五档仰角，记录「阴影相对字形」的方向与长度 ---- */
  await c.evalJs(`(() => {
    const B = Badge; const l = B.debug.state.textLayers[B.debug.state.textLayers.length - 1];
    B.handlers.onSetTextParam(l.id, 'material', 7);
    Badge.debug.state.textShadow.on = true;
    Badge.debug.state.textShadow.maxLenRatio = 0.6;
    return true;
  })()`);
  await sleep(300);
  const shadowRows = [];
  for (const az of [0, 90, 180, 270]) {
    for (const el of [3.44, 30, 45, 60, 89.9]) {
      await setLight(c, az, el);
      const info = await c.evalJs(`(() => {
        const B = Badge;
        const st = Badge.debug.state;
        const p = Badge.textShadow.params(st.textShadow, 96);
        const dir = B.lighting.lightDirFromPointer(st.light.px, st.light.py);
        const proj = B.textShadow.project(dir, p.lenMaxPx, p.lenScale);
        return { lenPx: proj.lenPx, dir: proj.dirUv, az: B.lighting.azElFromPointer(st.light.px, st.light.py) };
      })()`);
      shadowRows.push({ az, el, lenPx: info.lenPx, dir: info.dir });
    }
  }
  const atEl = el => shadowRows.filter(r => r.el === el).map(r => r.lenPx);
  const lens = atEl(45);
  const okLens = lens.every(v => Math.abs(v - 48) <= 2);
  record('T3.shadow-length-model', okLens, { el45: lens });
  const dirsOk = shadowRows.every(r => {
    const want = { 0: [0, 1], 90: [-1, 0], 180: [0, -1], 270: [1, 0] }[r.az];
    return Math.abs(r.dir[0] - want[0]) < 0.05 && Math.abs(r.dir[1] - want[1]) < 0.05;
  });
  record('T3.shadow-direction-model', dirsOk, { rows: shadowRows.slice(0, 4) });
  for (const az of [0, 90]) {
    await setLight(c, az, 30);
    const s = await c.evalJs('__tl.shot()');
    if (s) fs.writeFileSync(path.join(OUT, `T3-shadow-az${az}.png`), Buffer.from(s.split(',')[1], 'base64'));
  }

  /* ---- 汇总 ---- */
  const failed = results.filter(r => !r.ok);
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ at: new Date().toISOString(), results, shadowRows }, null, 2));
  console.log(`\n${results.length - failed.length}/${results.length} 通过 · 报告 .tmp/text-light/report.json`);
  c.ws.close();
  process.exitCode = failed.length ? 1 : 0;
}

function cleanup() {
  try {
    if (child && process.platform === 'win32') {
      spawn('C:\\Windows\\System32\\taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else if (child) child.kill('SIGKILL');
  } catch (e) { /* ignore */ }
  if (profile) { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
}

main().catch(e => { console.error('REGRESSION ERROR:', e && e.stack || e); process.exitCode = 2; })
  .finally(() => { cleanup(); });

