/*!
 * server/render/render-badge.js — 徽章在线渲染服务（无头 Edge + CDP）
 *
 * 把 scripts/export-wysiwyg.mjs 里已验证的无头导出链路封装成可复用函数：
 *   无头 Edge（SwiftShader）+ 极简 CDP（Node 内置 WebSocket）+ boot 轮询
 *   + 截获导出 blob。唯一差异：这里不落盘、不跑度量，而是
 *   applySnapshot(id, { applyDoc: Badge.restoreProjectDoc }) 载入快照后，
 *   直接把导出 PNG 作为 Buffer 返回（含 sha256 / 尺寸 / 耗时）。
 *
 * 用法（本模块是 ESM；server.js 用动态 import() 加载）：
 *   const { renderBadge } = await import('./render/render-badge.js');
 *   const { png, sha256, width, height, elapsedMs } = await renderBadge({ snapshotId, size, traceId, apiBase });
 *
 * 错误约定：所有可分类失败都抛带 code 的 Error（BADGE_SPEC_INVALID /
 * BADGE_ASSET_MISSING / BADGE_RESOURCE_EXHAUSTED / BADGE_RENDER_FAILED），
 * 并附 stage 标明失败阶段，供 server.js 打结构化日志。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PAGE = path.join(ROOT, 'index.html');

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

const SNAPSHOT_ID_RE = /^snp_[a-z0-9]+_[a-z0-9]{6}$/;
const DEFAULT_SIZE = 2048;
const MIN_SIZE = 256;
/* 上限 2048：无头 SwiftShader（软件渲染）实测 4096² 会导出失败（见 task-1-report），
 * 2048² 已是徽章 4 倍余量，且与交互式导出默认档一致。 */
const MAX_SIZE = 2048;

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 造一个带 code / stage 的 Error，供 server.js 映射 HTTP 与打日志 */
function renderError(code, message, stage) {
  const e = new Error(message || code);
  e.code = code;
  if (stage) e.stage = stage;
  return e;
}

/* ---------- 极简 CDP 客户端（Node 内置 WebSocket，Node ≥22 全局可用） ----------
 * 直接从 scripts/export-wysiwyg.mjs 抽来，不另写握手。 */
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

/** 定位 Edge 可执行文件；找不到返回 null */
export function findEdge() {
  return EDGE_CANDIDATES.find(p => existsSync(p)) || null;
}

/** CDP 调试端口：允许 CDP_PORT 覆盖（测试/沙箱连外部浏览器），否则随机取高位端口 */
function pickPort() {
  const env = Number(process.env.CDP_PORT);
  if (Number.isFinite(env) && env > 0) return Math.trunc(env);
  return 9400 + Math.floor(Math.random() * 500);
}

/** 从 PNG Buffer 读 IHDR 宽高（不做完整解码） */
function pngSize(buf) {
  if (!buf || buf.length < 24) return { width: 0, height: 0 };
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return { width: 0, height: 0 };
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/* 进程内串行化：无头 Edge 很重、且端口/资源有限，同一时刻只跑一枚渲染。 */
let chain = Promise.resolve();

/**
 * 渲染一枚徽章快照为 PNG。
 * @param {{snapshotId:string, size?:number, traceId?:string, apiBase?:string}} opts
 * @returns {Promise<{png:Buffer, sha256:string, width:number, height:number, elapsedMs:number}>}
 */
export function renderBadge(opts) {
  const run = () => renderBadgeInner(opts);
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

async function renderBadgeInner({ snapshotId, size = DEFAULT_SIZE, traceId, apiBase = 'http://127.0.0.1:8080' }) {
  const t0 = Date.now();

  /* 1. 入参校验：快照 id 非法直接拒绝，不浪费一次 Edge 冷启动 */
  if (typeof snapshotId !== 'string' || !SNAPSHOT_ID_RE.test(snapshotId)) {
    throw renderError('BADGE_SPEC_INVALID', '非法快照 id：' + String(snapshotId) + '（格式应为 snp_xxx_xxxxxx，与生成器渲染环境无关；请从设计工作台快照卡上的「复制」取得）', 'validate');
  }
  let res = Number(size);
  if (!Number.isFinite(res) || res < 1) res = DEFAULT_SIZE;
  res = Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.trunc(res)));

  /* 2. Edge 可执行文件缺失 → 资源耗尽（无法渲染） */
  const EDGE = findEdge();
  if (!EDGE) {
    throw renderError('BADGE_RESOURCE_EXHAUSTED', '生成器服务端无法无头渲染：找不到 Microsoft Edge（请安装 Edge，并确认生成器进程有权启动它）', 'spawn');
  }

  const port = pickPort();
  const profile = await mkdtemp(path.join(tmpdir(), 'badge-render-'));
  const child = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--allow-file-access-from-files', '--use-gl=swiftshader',
    '--window-size=1600,1000',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    pathToFileURL(PAGE).href,
  ], { stdio: 'ignore' });

  let c = null;
  try {
    /* 等页面 target */
    let target = null;
    for (let i = 0; i < 200 && !target; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })).json();
        target = list.find(t => t.type === 'page' && /index\.html/.test(t.url)) || null;
      } catch { /* not ready */ }
      if (!target) await sleep(250);
    }
    if (!target) throw renderError('BADGE_RENDER_FAILED', '生成器服务端无头渲染未就绪：Edge 无头进程没有拉起页面（检查 msedge.exe 是否被安全软件拦截）', 'spawn');

    c = makeCdp(target.webSocketDebuggerUrl);
    await c.ready;
    await c.send('Runtime.enable');
    await c.send('Page.enable');
    /* file:// 下 Edge 会缓存 js/：禁用缓存后再重载，保证读到的是本次代码（同 export-wysiwyg） */
    try {
      await c.send('Network.enable');
      await c.send('Network.setCacheDisabled', { cacheDisabled: true });
    } catch { /* 忽略 */ }

    await c.send('Page.reload', { ignoreCache: true });

    /* boot 轮询：应用完成 boot（Badge.debug.state / Badge.ui 就绪） */
    const bootExpr = '!!(window.Badge && Badge.debug && Badge.debug.state && Badge.ui)';
    let booted = false;
    for (let i = 0; i < 160; i++) {
      booted = await c.evalJs(bootExpr).catch(() => false);
      if (booted) break;
      await sleep(250);
    }
    if (!booted) throw renderError('BADGE_RENDER_FAILED', '生成器页面未完成 boot：无头渲染环境没有加载出工作台（检查生成器进程是否有权限读取工作区文件）', 'boot');

    /* SDF / view-model 就绪（export-wysiwyg 口径：sleep 1500 后校验 viewModel） */
    await sleep(1500);
    const ready = await c.evalJs('!!(Badge.viewModel && Badge.viewModel.forExport && Badge.renderer && typeof Badge.renderer.captureFrame === "function")').catch(() => false);
    for (let i = 0; i < 40 && !ready; i++) { await sleep(250); }
    const ready2 = await c.evalJs('!!(Badge.viewModel && Badge.viewModel.forExport && Badge.renderer && typeof Badge.renderer.captureFrame === "function")').catch(() => false);
    if (!ready2) throw renderError('BADGE_RENDER_FAILED', '生成器页面渲染器 / viewModel 未就绪：无头渲染环境异常（与浏览器 WebGL 无关，看生成器进程 stderr）', 'boot');

    /* 3. 截获导出 blob（不落盘）+ 拦下载（避免 file:// 兜底面板挡屏） */
    const hooked = await c.evalJs(`(() => {
      window.__renderBlobs = [];
      const orig = URL.createObjectURL;
      URL.createObjectURL = function (b) {
        if (b && b.type && b.type.indexOf('image/') === 0) { window.__renderBlobs.push(b); }
        return orig.call(URL, b);
      };
      HTMLAnchorElement.prototype.click = function () {};
      return true;
    })()`);
    if (hooked !== true) throw renderError('BADGE_RENDER_FAILED', '生成器服务端导出链路异常：导出截获钩子安装失败（看生成器进程 stderr 定位页面脚本）', 'export');

    /* 4. 载入快照：file:// 页面需把 dbClient 指向后端，再走 applySnapshot(id,{applyDoc}) */
    const applied = await c.evalJs(`(async () => {
      try {
        if (window.Badge && Badge.dbClient && typeof Badge.dbClient.init === 'function') {
          await Badge.dbClient.init({ baseUrl: ${JSON.stringify(apiBase)} });
        }
        if (!(window.Badge && Badge.historyStore && Badge.restoreProjectDoc)) {
          return { ok: false, error: '生成器页面脚本未加载（historyStore / restoreProjectDoc 不可用）' };
        }
        const r = await Badge.historyStore.applySnapshot(${JSON.stringify(snapshotId)}, { applyDoc: Badge.restoreProjectDoc });
        return {
          ok: !!(r && r.ok !== false),
          warnings: (r && r.warnings) || [],
          patterns: (r && r.doc && Array.isArray(r.doc.patterns)) ? r.doc.patterns.length : -1,
        };
      } catch (e) {
        return { ok: false, error: (e && (e.code || e.message)) || String(e) };
      }
    })()`);

    if (!applied || applied.ok !== true) {
      const why = (applied && applied.error) || ((applied && applied.warnings && applied.warnings.join('；')) || '快照应用失败');
      throw renderError('BADGE_ASSET_MISSING', '快照应用失败：' + why + '（请确认快照 id 存在且属于当前工作区）', 'applySnapshot');
    }

    /* 快照还原里 rebuildSdf / sync 是重活，留出沉降时间 */
    await sleep(800);

    /* 5. 钉住导出分辨率与范围后触发导出（范围=crop：主体居中、四周透明裁紧） */
    await c.evalJs(`(() => {
      window.__renderBlobs = [];
      const rz = document.getElementById('sel-export-res');
      if (rz) rz.value = ${JSON.stringify(String(res))};
      const rg = document.getElementById('sel-export-range');
      if (rg) rg.value = 'crop';
      const bg = document.getElementById('sel-export-bg');
      if (bg) bg.value = 'transparent';
      Badge.handlers.onExport();
      return true;
    })()`);

    /* 等 blob 产出；exporting 变 false 且无 blob = 导出失败（如「无图案可导出」） */
    let produced = false;
    for (let i = 0; i < 600; i++) {
      const n = await c.evalJs('window.__renderBlobs.length').catch(() => 0);
      if (n > 0) { produced = true; break; }
      const busy = await c.evalJs('Badge.debug && Badge.debug.state ? !!Badge.debug.state.exporting : true').catch(() => true);
      if (!busy && i > 15) break;
      await sleep(200);
    }
    if (!produced) throw renderError('BADGE_RENDER_FAILED', '导出未产出图片（可能无图案可导出）', 'export');

    /* 6. blob → base64 → Buffer（分块转，避免大图一次 apply 爆栈） */
    const base64 = await c.evalJs(`(async () => {
      const b = window.__renderBlobs[window.__renderBlobs.length - 1];
      if (!b) return null;
      const buf = await b.arrayBuffer();
      const u8 = new Uint8Array(buf);
      let s = '';
      const CHUNK = 0x8000;
      for (let i = 0; i < u8.length; i += CHUNK) {
        s += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
      }
      return btoa(s);
    })()`);
    if (!base64) throw renderError('BADGE_RENDER_FAILED', '导出图片编码失败', 'export');

    const png = Buffer.from(base64, 'base64');
    if (!png.length) throw renderError('BADGE_RENDER_FAILED', '导出图片为空', 'export');

    const { width, height } = pngSize(png);
    const sha256 = createHash('sha256').update(png).digest('hex');

    return { png, sha256, width, height, elapsedMs: Date.now() - t0 };
  } catch (err) {
    if (err && err.code) throw err;   // 已分类
    throw renderError('BADGE_RENDER_FAILED', (err && err.message) || String(err), 'render');
  } finally {
    try { c && c.close(); } catch { /* ignore */ }
    try {
      if (child) {
        if (process.platform === 'win32') spawn('C:\\Windows\\System32\\taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        else child.kill('SIGKILL');
      }
    } catch { /* ignore */ }
    await sleep(300);
    /* taskkill 是异步的，Edge 可能尚未释放 profile 锁：重试删除，避免临时目录泄漏 */
    for (let i = 0; i < 8 && profile; i++) {
      try { await rm(profile, { recursive: true, force: true }); break; }
      catch { await sleep(500); }
    }
  }
}
