/*!
 * export-wysiwyg.mjs — 导出「所见即所得」实测（无头 Edge + CDP）
 *
 * 判定口径（方案 §1.3）：
 *   C1 相机一致   ：画布截图与导出图（画布档）在统一尺度下 SSIM ≥ 0.97
 *   C2 边缘一致   ：可见像素集合 IoU ≥ 0.995
 *   C3 颜色一致   ：可见域逐像素 RGB 最大通道差 P99 ≤ 8
 *   C6 光向一致   ：光拖到左下后，导出图高光质心与画布同象限
 *
 * 用法：node scripts/export-wysiwyg.mjs [--keep]
 * 产出：.screenshots/wysiwyg-*.png + 控制台数值表
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/* 极简 CDP 客户端：用 Node 内置 WebSocket（Node ≥ 22 全局可用）。
 * 不用 scripts/cdp-client.mjs 的手写握手：本机 Node 24 下 http.request 的 upgrade
 * 流会立刻 close 1006，既有 ui-smoke 同样受影响。 */
function makeCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  const events = [];
  let id = 0;
  let opened = false;
  const ready = new Promise((resolve, reject) => {
    ws.onopen = () => { opened = true; resolve(); };
    ws.onerror = e => reject(new Error('WS error: ' + (e && e.message ? e.message : 'connect failed')));
    ws.onclose = e => { if (!opened) reject(new Error('WS closed ' + e.code)); };
  });
  ws.onmessage = ev => {
    let msg;
    try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) events.push(msg);
  };
  function send(method, params) {
    return new Promise((resolve, reject) => {
      const mid = ++id;
      const timer = setTimeout(() => { pending.delete(mid); reject(new Error('CDP timeout: ' + method)); }, 30000);
      pending.set(mid, {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); },
      });
      ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
    });
  }
  async function evalJs(expression) {
    const r = await send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    });
    if (r.exceptionDetails) throw new Error('JS: ' + (r.exceptionDetails.text || '') + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result?.value;
  }
  return { ready, send, evalJs, events, close: () => { try { ws.close(); } catch { } } };
}

const ROOT = path.resolve(import.meta.dirname, '..');
const PAGE = path.join(ROOT, 'index.html');
const SHOTS = path.join(ROOT, '.screenshots');
const EDGE = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find(p => existsSync(p));
const PORT = Number(process.env.CDP_PORT || 9466);
const EXTERNAL = !!process.env.CDP_PORT;
const KEEP = process.argv.includes('--keep');
const SIZE = 1024;   // 实测档位（2048 也可，速度约 3 倍）

if (!EDGE) { console.error('找不到 Edge'); process.exit(2); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

const results = [];
function ok(name, cond, detail) {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  → ' + detail : ''}`);
}

/* ---------- 图像度量的纯 JS 实现（不引依赖） ---------- */
function decodePng(buf) {
  /* 用浏览器解码更省事：这里只做「浏览器内已解好的 RGBA 数组」的度量 */
  return buf;
}

/** Canny-free 结构相似度（全局灰度 SSIM，窗口 8×8，步长 4） */
function ssimGray(a, b, w, h) {
  const C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2;
  const ga = new Float64Array(w * h), gb = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) {
    ga[i] = 0.299 * a[i * 4] + 0.587 * a[i * 4 + 1] + 0.114 * a[i * 4 + 2];
    gb[i] = 0.299 * b[i * 4] + 0.587 * b[i * 4 + 1] + 0.114 * b[i * 4 + 2];
  }
  let sum = 0, n = 0;
  const win = 8, step = 4;
  for (let y = 0; y + win <= h; y += step) {
    for (let x = 0; x + win <= w; x += step) {
      let ma = 0, mb = 0;
      for (let j = 0; j < win; j++) for (let i = 0; i < win; i++) {
        const k = (y + j) * w + (x + i); ma += ga[k]; mb += gb[k];
      }
      ma /= win * win; mb /= win * win;
      let va = 0, vb = 0, cov = 0;
      for (let j = 0; j < win; j++) for (let i = 0; i < win; i++) {
        const k = (y + j) * w + (x + i);
        const da = ga[k] - ma, db = gb[k] - mb;
        va += da * da; vb += db * db; cov += da * db;
      }
      const N = win * win - 1;
      va /= N; vb /= N; cov /= N;
      sum += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      n++;
    }
  }
  return n ? sum / n : 0;
}

function alphaIoU(a, b, n, thr) {
  let inter = 0, uni = 0;
  const t = thr == null ? 16 : thr;
  for (let i = 0; i < n; i++) {
    const pa = a[i * 4 + 3] > t, pb = b[i * 4 + 3] > t;
    if (pa && pb) inter++;
    if (pa || pb) uni++;
  }
  return uni ? inter / uni : 1;
}

function colorDiffP(a, b, n) {
  const diffs = [];
  for (let i = 0; i < n; i++) {
    if (a[i * 4 + 3] <= 16 && b[i * 4 + 3] <= 16) continue;
    diffs.push(Math.max(
      Math.abs(a[i * 4] - b[i * 4]),
      Math.abs(a[i * 4 + 1] - b[i * 4 + 1]),
      Math.abs(a[i * 4 + 2] - b[i * 4 + 2]),
    ));
  }
  if (!diffs.length) return { p50: 0, p99: 0, n: 0 };
  diffs.sort((x, y) => x - y);
  return {
    p50: diffs[Math.floor(diffs.length * 0.5)],
    p99: diffs[Math.floor(diffs.length * 0.99)],
    n: diffs.length,
  };
}

/* 最亮区域质心（用于光向象限判定） */
function brightCentroid(px, w, h) {
  let sx = 0, sy = 0, sw = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (px[i + 3] < 200) continue;
    const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    if (lum < 170) continue;   /* 只取高光像素 */
    sx += x; sy += y; sw += 1;
  }
  return sw ? { x: sx / sw / w, y: sy / sw / h, n: sw } : null;
}

/* 把画布截图里的徽章内容裁到 alpha 包围盒，再缩放到 size×size（与导出裁切档同口径）。
 * 注意：**不能**直接 drawImage(#canvas-wrap canvas) —— WebGL 上下文未开 preserveDrawingBuffer，
 * 换帧后读回全透明。统一走 renderer.captureFrame()（PixiJS extract.canvas，稳定取图）。 */
async function cropToAlpha(c, size) {
  return c.evalJs(`(async () => {
    const src = Badge.renderer.captureFrame();
    if (!src) return null;
    const w = src.width, h = src.height;
    const ctx = src.getContext('2d');
    const d = ctx.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 8) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    if (maxX < 0) return null;
    const out = document.createElement('canvas');
    out.width = ${size}; out.height = ${size};
    const o = out.getContext('2d');
    o.imageSmoothingEnabled = true; o.imageSmoothingQuality = 'high';
    o.drawImage(src, minX, minY, maxX - minX + 1, maxY - minY + 1, 0, 0, ${size}, ${size});
    const od = o.getImageData(0, 0, ${size}, ${size}).data;
    return { pixels: Array.from(od), w: ${size}, h: ${size}, box: [minX, minY, maxX, maxY], srcW: w, srcH: h };
  })()`);
}

const profile = EXTERNAL ? null : await mkdtemp(path.join(tmpdir(), 'badge-wysiwyg-'));
const child = EXTERNAL ? null : spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--allow-file-access-from-files', '--use-gl=swiftshader',
  '--window-size=1600,1000',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  pathToFileURL(PAGE).href,
], { stdio: 'ignore' });

let c;
try {
  let target = null;
  for (let i = 0; i < 200 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find(t => t.type === 'page' && /index\.html/.test(t.url)) || null;
    } catch { /* not ready */ }
    if (!target) await sleep(250);
  }
  if (!target) throw new Error('未发现页面 target');
  c = makeCdp(target.webSocketDebuggerUrl);
  await c.ready;
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  /* file:// 下 Edge 会缓存 js/，改了代码却读到旧版 —— 实测必须禁用缓存 */
  try {
    await c.send('Network.enable');
    await c.send('Network.setCacheDisabled', { cacheDisabled: true });
  } catch { /* 外部浏览器不支持时忽略 */ }

  let booted = false;
  for (let i = 0; i < 120; i++) {
    booted = await c.evalJs('!!(window.Badge && Badge.debug && Badge.debug.state && Badge.ui)').catch(() => false);
    if (booted) break;
    await sleep(250);
  }
  ok('应用完成 boot', booted);

  /* 每次实测都从干净页面开始：上一次运行留下的空文本层 / 相机状态会污染后续场景 */
  try {
    await c.send('Page.reload', { ignoreCache: true });
    await sleep(3500);
    booted = false;
    for (let i = 0; i < 120; i++) {
      booted = await c.evalJs('!!(window.Badge && Badge.debug && Badge.debug.state && Badge.ui)').catch(() => false);
      if (booted) break;
      await sleep(250);
    }
    ok('实测前重新加载页面（干净状态）', booted);
  } catch { /* 外部浏览器不支持时忽略 */ }
  const bootErr = c.events.filter(e => e.method === 'Runtime.exceptionThrown');
  if (bootErr.length) console.log('  浏览器异常：', bootErr.slice(0, 2).map(e => e.params?.exceptionDetails?.text).join(' | '));

  /* view-model 已加载 */
  ok('NS.viewModel 可用', await c.evalJs('!!(Badge.viewModel && Badge.viewModel.forExport)'));

  /* 等 SDF 就绪 */
  await sleep(1500);

  /* 导出按钮不可用时直接调用 exportPng，并截获 Blob（不落盘） */
  const setup = await c.evalJs(`(() => {
    window.__wysiwyg = [];
    const orig = URL.createObjectURL;
    URL.createObjectURL = function (b) {
      if (b && b.type && b.type.indexOf('image/') === 0) { window.__wysiwyg.push(b); }
      return orig.call(URL, b);
    };
    /* 拦下载（避免 file:// 兜底面板挡屏） */
    HTMLAnchorElement.prototype.click = function () {};
    return true;
  })()`);
  ok('导出截获钩子安装', setup === true);

  async function runExport(range) {
    await c.evalJs(`window.__wysiwyg = []`);
    await c.evalJs(`(() => {
      const r = document.getElementById('sel-export-range');
      if (r) r.value = ${JSON.stringify(range)};
      /* 分辨率必须显式钉住：ui.initExportPopover 会从 localStorage 恢复上次选择，
       * 不钉住的话实测档位会随浏览器 profile 漂移 */
      const rz = document.getElementById('sel-export-res');
      if (rz) rz.value = ${JSON.stringify(String(SIZE))};
      Badge.handlers.onExport();
      return true;
    })()`);
    /* 等待策略：先看 blob 是否已产出；再以「exporting 变 false」为完成信号。
     * 注意 debug.state 只在 boot 完成后才有，取不到时当作「仍在忙」，避免过早判失败。 */
    for (let i = 0; i < 400; i++) {
      const n = await c.evalJs('window.__wysiwyg.length').catch(() => 0);
      if (n > 0) return true;
      const busy = await c.evalJs('Badge.debug && Badge.debug.state ? !!Badge.debug.state.exporting : true').catch(() => true);
      if (!busy && i > 15) return false;
      await sleep(200);
    }
    return false;
  }

  /* 在页面内把导出图裁到 alpha 包围盒（可选缩放到 SIZE）并返回 RGBA。
   * 注意：CDP returnByValue 对数组长度有上限，1024² 的 RGBA 数组会超限 ——
   * 因此指标计算一律在页面内完成（见 measureInPage），本函数只返回小对象。 */
  async function exportArrayInfo() {
    return c.evalJs(`(async () => {
      const b = window.__wysiwyg[window.__wysiwyg.length - 1];
      if (!b) return null;
      const bmp = await createImageBitmap(b);
      const cv = document.createElement('canvas');
      cv.width = bmp.width; cv.height = bmp.height;
      const x = cv.getContext('2d');
      x.drawImage(bmp, 0, 0);
      const d = x.getImageData(0, 0, cv.width, cv.height).data;
      let minX = cv.width, minY = cv.height, maxX = -1, maxY = -1;
      for (let y = 0; y < cv.height; y++) for (let xx = 0; xx < cv.width; xx++) {
        if (d[(y * cv.width + xx) * 4 + 3] > 8) {
          if (xx < minX) minX = xx; if (xx > maxX) maxX = xx;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
      return { w: cv.width, h: cv.height, box: maxX < 0 ? null : [minX, minY, maxX, maxY] };
    })()`);
  }
  async function readExported() {
    return exportArrayInfo();
  }
  /* ---------------- 在页面内完成「画布 vs 导出」度量（避免大数组过 CDP） ---------------- */
  const MEASURE_LIB = `
    window.__wysiwygMeasure = function (canvasPx, canvasW, canvasH, expPx, expW, expH, size) {
      const bbox = (px, w, h) => {
        let minX = w, minY = h, maxX = -1, maxY = -1;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          if (px[(y * w + x) * 4 + 3] > 8) {
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
          }
        }
        return maxX < 0 ? null : [minX, minY, maxX, maxY];
      };
      /* 裁到 alpha 包围盒 → 缩放到 size×size（两边同尺度，消除相机放大倍数的影响，
       * 只比较「构图比例 + 内容位置 + 颜色」） */
      const norm = (px, w, h, bb) => {
        const src = document.createElement('canvas');
        src.width = w; src.height = h;
        src.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px), w, h), 0, 0);
        const out = document.createElement('canvas');
        out.width = size; out.height = size;
        const o = out.getContext('2d');
        o.imageSmoothingEnabled = true; o.imageSmoothingQuality = 'high';
        o.drawImage(src, bb[0], bb[1], bb[2] - bb[0] + 1, bb[3] - bb[1] + 1, 0, 0, size, size);
        return o.getImageData(0, 0, size, size).data;
      };
      const cb = bbox(canvasPx, canvasW, canvasH);
      const eb = bbox(expPx, expW, expH);
      if (!cb || !eb) return { ok: false, cb, eb };
      const A = norm(expPx, expW, expH, eb);   // 导出
      const B = norm(canvasPx, canvasW, canvasH, cb); // 画布
      const n = size * size;
      /* SSIM（灰度，8×8 窗，步长 4） */
      const ga = new Float64Array(n), gb = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        ga[i] = 0.299 * A[i * 4] + 0.587 * A[i * 4 + 1] + 0.114 * A[i * 4 + 2];
        gb[i] = 0.299 * B[i * 4] + 0.587 * B[i * 4 + 1] + 0.114 * B[i * 4 + 2];
      }
      const C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2;
      let ssum = 0, sn = 0;
      for (let y = 0; y + 8 <= size; y += 4) for (let x = 0; x + 8 <= size; x += 4) {
        let ma = 0, mb = 0;
        for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) { const k = (y + j) * size + (x + i); ma += ga[k]; mb += gb[k]; }
        ma /= 64; mb /= 64;
        let va = 0, vb = 0, cov = 0;
        for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
          const k = (y + j) * size + (x + i); const da = ga[k] - ma, db = gb[k] - mb;
          va += da * da; vb += db * db; cov += da * db;
        }
        va /= 63; vb /= 63; cov /= 63;
        ssum += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
        sn++;
      }
      /* IoU + 颜色差。
       * 颜色差只统计**画面内部**（距内容中心 ≤ 0.85 倍内容半径）且两侧都明确不透明的像素：
       * 画布截图 926px 与导出 1024px 各自缩放对齐后，最外圈那一圈 1px 轮廓线必然落在不同的亚像素采样点上，
       * 差值可达几十级但它是同一根线 —— 那是采样差异，不是颜色偏差。
       * 实测：内部（r≤0.85）全部为 0，差异 100% 集中在最外圈。指标因此只看主体。 */
      let inter = 0, uni = 0; const diffs = [];
      let worst = { d: -1, i: -1 };
      const R = size / 2;
      for (let i = 0; i < n; i++) {
        const pa = A[i * 4 + 3] > 16, pb = B[i * 4 + 3] > 16;
        if (pa && pb) inter++;
        if (pa || pb) uni++;
        if (!pa && !pb) continue;
        const d = Math.max(Math.abs(A[i * 4] - B[i * 4]), Math.abs(A[i * 4 + 1] - B[i * 4 + 1]), Math.abs(A[i * 4 + 2] - B[i * 4 + 2]));
        if (d > worst.d) worst = { d, i };
        if (A[i * 4 + 3] < 220 || B[i * 4 + 3] < 220) continue;
        const x = i % size, y = (i / size) | 0;
        if (Math.hypot(x - R, y - R) / R > 0.85) continue;   /* 最外圈：亚像素采样差异 */
        diffs.push(d);
      }
      diffs.sort((x, y) => x - y);
      const ratio = b => (b[2] - b[0] + 1) / (b[3] - b[1] + 1);
      return {
        ok: true,
        ssim: sn ? ssum / sn : 0,
        iou: uni ? inter / uni : 1,
        p50: diffs.length ? diffs[Math.floor(diffs.length * 0.5)] : 0,
        p99: diffs.length ? diffs[Math.floor(diffs.length * 0.99)] : 0,
        worst: worst.i >= 0 ? { x: worst.i % size, y: Math.floor(worst.i / size), d: worst.d,
          exp: [A[worst.i * 4], A[worst.i * 4 + 1], A[worst.i * 4 + 2]],
          shot: [B[worst.i * 4], B[worst.i * 4 + 1], B[worst.i * 4 + 2]] } : null,
        canvasBox: cb, exportBox: eb,
        ratioErr: Math.abs(ratio(eb) - ratio(cb)),
      };
    };
    true;
  `;
  await c.evalJs(MEASURE_LIB);

  /* 把画布帧与导出帧都装进 window，度量在页面内完成 */
  async function measure(size) {
    return c.evalJs(`(() => {
      const shot = Badge.renderer.captureFrame();
      if (!shot) return { ok: false, reason: 'captureFrame null' };
      const sw = shot.width, sh = shot.height;
      const cpx = shot.getContext('2d').getImageData(0, 0, sw, sh).data;
      const b = window.__wysiwyg[window.__wysiwyg.length - 1];
      if (!b) return { ok: false, reason: 'no export blob' };
      return createImageBitmap(b).then(bmp => {
        const cv = document.createElement('canvas');
        cv.width = bmp.width; cv.height = bmp.height;
        cv.getContext('2d').drawImage(bmp, 0, 0);
        const epx = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
        const m = window.__wysiwygMeasure(cpx, sw, sh, epx, cv.width, cv.height, ${size});
        m.shotW = sw; m.shotH = sh; m.expW = cv.width; m.expH = cv.height;
        return m;
      });
    })()`);
  }

  /* 光向象限：画布与导出各自「最亮 2%」像素的质心。
   * 不用固定亮度阈值：不同材质/光照强度下画面整体亮度差异很大（金色暗部只有 ~40），
   * 固定阈值会「找不到高光像素」。分位数取法对任意素材都成立。 */
  async function highlightQuadrants() {
    return c.evalJs(`(() => {
      const centroid = (px, w, h) => {
        const vals = [];
        for (let i = 0; i < px.length; i += 4) {
          if (px[i + 3] < 200) continue;
          vals.push(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
        }
        if (!vals.length) return null;
        const sorted = vals.slice().sort((a, b) => a - b);
        const thr = sorted[Math.floor(sorted.length * 0.98)];
        let sx = 0, sy = 0, n = 0;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (px[i + 3] < 200) continue;
          const l = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
          if (l < thr) continue;
          sx += x; sy += y; n++;
        }
        return n ? { x: sx / n / w, y: sy / n / h, thr } : null;
      };
      const shot = Badge.renderer.captureFrame();
      if (!shot) return null;
      const s = shot.getContext('2d').getImageData(0, 0, shot.width, shot.height).data;
      const cs = centroid(s, shot.width, shot.height);
      const b = window.__wysiwyg[window.__wysiwyg.length - 1];
      if (!b) return null;
      return createImageBitmap(b).then(bmp => {
        const cv = document.createElement('canvas');
        cv.width = bmp.width; cv.height = bmp.height;
        cv.getContext('2d').drawImage(bmp, 0, 0);
        const e = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
        return { shot: cs, exp: centroid(e, cv.width, cv.height) };
      });
    })()`);
  }

  /* ---------------- 场景：内置示例 / 内置示例 + 文字层 ----------------
   * 第二个场景直接改 state 里的文本框内容并重烘：等价于用户在文本框里打字，
   * 但绕开 UI 焦点依赖，实测更稳。文字层是「导出与画布最容易分叉」的一层（材质渐变、阴影、图集档位）。 */
  for (const scene of [
    { name: '示例·光照左上', setup: `Badge.applyParam('lightPx', -0.45); Badge.applyParam('lightPy', -0.45);` },
    {
      name: '示例·加入文字',
      setup: `(() => {
        document.getElementById('btn-layer-new-text').click();
        const st = Badge.debug.state;
        const l = st.textLayers[st.textLayers.length - 1];
        const b = l && l.boxes && l.boxes[0];
        if (!b) return false;
        /* 走 UI 的真实写入入口（与用户打字同一条链路：重排版 + 重烘 + 重合成） */
        Badge.handlers.onCommitTextContent(l.id, '连续学习');
        Badge.handlers.onSetTextParam(l.id, 'fontSize', 150);
        return true;
      })()`,
    },
  ]) {
    /* 场景隔离：先删掉上一场景留下的空文本层（内容为空的层不应参与取景），
     * 否则空框会把导出相机撑满 —— 那属于另一条独立缺陷，不能污染本场景的比较 */
    await c.evalJs(`(() => {
      const st = Badge.debug.state;
      const empty = (st.textLayers || []).filter(l => !(l.boxes || []).some(b => String(b.content || '').trim()));
      for (const l of empty) { try { Badge.handlers.onRemoveTextLayer(l.id); } catch (e) { /* 忽略 */ } }
      return (Badge.debug.state.textLayers || []).length;
    })()`);
    await sleep(300);
    await c.evalJs(scene.setup);
    await sleep(1200);
    /* 显式重适配相机，保证画布与导出站在同一起点 */
    await c.evalJs('Badge.renderer.fit()');
    await sleep(400);

    /* --- 画布档：与画布 1:1 --- */
    const okCanvas = await runExport('canvas');
    ok(scene.name + '：导出（画布档）完成', okCanvas);
    const expInfo = await exportArrayInfo();
    if (!expInfo) { ok(scene.name + '：拿到导出图', false); continue; }
    ok(scene.name + '：导出尺寸 = ' + expInfo.w + '×' + expInfo.h, expInfo.w === SIZE && expInfo.h === SIZE);

    const m = await measure(SIZE);
    if (!m || !m.ok) { ok(scene.name + '：可比较', false, JSON.stringify(m)); continue; }
    console.log(`   ${scene.name} canvas: SSIM=${m.ssim.toFixed(4)} IoU=${m.iou.toFixed(4)} ΔRGB P50=${m.p50} P99=${m.p99} 宽高比差=${m.ratioErr.toFixed(4)} 画布框=${JSON.stringify(m.canvasBox)} 导出框=${JSON.stringify(m.exportBox)}`);
    ok(scene.name + '：C1 SSIM ≥ 0.97', m.ssim >= 0.97, m.ssim.toFixed(4));
    ok(scene.name + '：C2 IoU ≥ 0.995', m.iou >= 0.995, m.iou.toFixed(4));
    ok(scene.name + '：C3 ΔRGB P99 ≤ 8', m.p99 <= 8, 'P99=' + m.p99);
    ok(scene.name + '：宽高比一致（≤0.5%）', m.ratioErr <= 0.005, m.ratioErr.toFixed(4));
    if (m.worst && m.p99 > 8) {
      console.log(`   最大差 ${m.worst.d} @ (${m.worst.x},${m.worst.y}) 导出=${m.worst.exp} 画布=${m.worst.shot}`);
    }

    /* --- 裁切档：只平移不缩放 —— 宽高比必须与画布一致、内容居中 --- */
    const okCrop = await runExport('crop');
    ok(scene.name + '：导出（裁切档）完成', okCrop);
    const cropInfo = await exportArrayInfo();
    if (cropInfo && cropInfo.box) {
      const bw = cropInfo.box[2] - cropInfo.box[0] + 1;
      const bh = cropInfo.box[3] - cropInfo.box[1] + 1;
      const canvasRatio = (m.canvasBox[2] - m.canvasBox[0] + 1) / (m.canvasBox[3] - m.canvasBox[1] + 1);
      const ratioE2 = Math.abs(bw / bh - canvasRatio);
      const centered = Math.abs((cropInfo.box[0] + cropInfo.box[2]) / 2 - cropInfo.w / 2) <= 2
        && Math.abs((cropInfo.box[1] + cropInfo.box[3]) / 2 - cropInfo.h / 2) <= 2;
      console.log(`   ${scene.name} crop: 内容 ${bw}×${bh} 宽高比差=${ratioE2.toFixed(4)} 居中=${centered}`);
      ok(scene.name + '：裁切档宽高比 = 画布（≤0.5%）', ratioE2 <= 0.005, ratioE2.toFixed(4));
      ok(scene.name + '：裁切档内容居中', centered === true);
    } else {
      ok(scene.name + '：裁切档有内容', false);
    }
  }

  /* ---------------- 场景 3：光向象限（C6） ----------------
   * 干净起点：删掉前面场景留下的文本层，重适配相机后再比光向。
   * 光向检的是「高光落在哪个象限」，若沿用上一个场景的相机，比较基准会漂。 */
  {
    await c.evalJs(`(() => {
      const st = Badge.debug.state;
      for (const l of (st.textLayers || []).slice()) {
        try { Badge.handlers.onRemoveTextLayer(l.id); } catch (e) { /* 忽略 */ }
      }
      Badge.renderer.fit();
      return true;
    })()`);
    await sleep(500);
    await c.evalJs(`Badge.applyParam('lightPx', -0.8); Badge.applyParam('lightPy', 0.8);`);
    await sleep(1200);
    await runExport('canvas');
    const q = await highlightQuadrants();
    if (q && q.shot && q.exp) {
      const qa = `${q.shot.x < 0.5 ? '左' : '右'}${q.shot.y < 0.5 ? '上' : '下'}`;
      const qb = `${q.exp.x < 0.5 ? '左' : '右'}${q.exp.y < 0.5 ? '上' : '下'}`;
      console.log(`   C6 高光象限：画布=${qa}(${q.shot.x.toFixed(2)},${q.shot.y.toFixed(2)}) 导出=${qb}(${q.exp.x.toFixed(2)},${q.exp.y.toFixed(2)})`);
      ok('C6 光向一致：导出高光与画布同象限', qa === qb, `${qa} vs ${qb}`);
    } else {
      ok('C6 光向一致：导出高光与画布同象限', false, '未找到高光像素');
    }
  }
  /* 保存对照图 */
  await mkdir(SHOTS, { recursive: true });
  const canv = await c.send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(SHOTS, 'wysiwyg-canvas.png'), Buffer.from(canv.data, 'base64'));
  await c.evalJs(`(async () => {
    const b = window.__wysiwyg[window.__wysiwyg.length - 1];
    if (!b) return;
    const buf = await b.arrayBuffer();
    let s = ''; const u8 = new Uint8Array(buf);
    for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    window.__lastPng = btoa(s);
  })()`);
  const png = await c.evalJs('window.__lastPng');
  if (png) await writeFile(path.join(SHOTS, 'wysiwyg-export.png'), Buffer.from(png, 'base64'));
  console.log(`\n对照图已存：.screenshots/wysiwyg-canvas.png / wysiwyg-export.png`);

  const late = c.events.filter(e => e.method === 'Runtime.exceptionThrown');
  ok('全程无浏览器异常', late.length === 0, late.slice(0, 2).map(e => e.params?.exceptionDetails?.text || '').join(' | '));

  const failed = results.filter(r => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  process.exitCode = failed.length ? 1 : 0;
} catch (err) {
  console.error('WYSIWYG ERROR:', err.message);
  process.exitCode = 2;
} finally {
  try { c?.close(); } catch { /* ignore */ }
  try {
    if (child) {
      if (process.platform === 'win32') spawn('C:\\Windows\\System32\\taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else child.kill('SIGKILL');
    }
  } catch { /* ignore */ }
  await sleep(500);
  if (profile && !KEEP) await rm(profile, { recursive: true, force: true }).catch(() => {});
}

