/*!
 * fill-scope-e2e.mjs — 单图案填色 / 作用域 / 自动配色 的浏览器端到端验收
 *
 * 用真实 Edge（headless）加载 index.html，通过 CDP 依次驱动程序 API 与真实 DOM 点击：
 *   面板归属 → 构图作用域 → 材质/纹路作用域 → 填色不串图案 → 自动配色 → 撤销粒度
 *
 * 用法：
 *   node scripts/fill-scope-e2e.mjs                       自建 headless Edge + 内置静态服务器
 *   $env:CDP_PORT=9444; node scripts/fill-scope-e2e.mjs   复用已启动的浏览器（ui-smoke.ps1 同款）
 *
 * ⚠ Windows 沙箱（DSH / 受限环境）：由 node 直接 spawn 的浏览器会在启动阶段
 *   以 0xC0000142 / mojo Check failed 退出（无法创建平台通道）。此时请先用外部 shell 起浏览器：
 *     $p = Start-Process msedge -ArgumentList '--headless=new','--remote-debugging-port=9444',
 *          "--user-data-dir=$env:TEMP\badge-e2e",'about:blank' -PassThru
 *     $env:CDP_PORT=9444; node scripts/fill-scope-e2e.mjs
 *     & "$env:WINDIR\System32\taskkill.exe" /PID $p.Id /T /F
 *   脚本在 EXTERNAL 模式下会自己起静态服务器并导航到应用页，结束时只关服务器不关浏览器。
 *
 * 说明：走本地 HTTP 而不是 file:// —— 素材 SVG 需要 fetch，HTTP 也更接近真实使用环境。
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { existsSync, createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cdp } from './cdp-client.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EDGE = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find(p => existsSync(p));
if (!EDGE) { console.error('找不到 Edge'); process.exit(2); }

const HTTP_PORT = Number(process.env.E2E_HTTP_PORT || 8137);
const PORT = Number(process.env.CDP_PORT || 9455);
/* EXTERNAL：浏览器由外部 shell 启动（沙箱必需），脚本只接管 CDP + 静态服务器 */
const EXTERNAL = !!process.env.CDP_PORT;
const PAGE = `http://127.0.0.1:${HTTP_PORT}/index.html`;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

const results = [];
function ok(name, cond, detail) {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && detail !== undefined ? '   -> ' + JSON.stringify(detail) : ''}`);
}

/* 最小静态服务器（只读 ROOT，防目录穿越） */
function startStatic() {
  const srv = http.createServer((req, res) => {
    try {
      const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
      const abs = path.resolve(ROOT, rel || 'index.html');
      if (!abs.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
      if (!existsSync(abs)) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream' });
      createReadStream(abs).pipe(res);
    } catch { res.writeHead(500); res.end(); }
  });
  return new Promise(resolve => srv.listen(HTTP_PORT, '127.0.0.1', () => resolve(srv)));
}

/* 三个内置素材：每个分类取第一个 */
async function pickMaterials(n = 3) {
  const manifest = JSON.parse(await readFile(path.join(ROOT, 'materials', 'manifest.json'), 'utf8'));
  const cats = manifest.categories || [];
  const out = [];
  for (const c of cats) {
    const items = (c.items || c.materials || []).filter(x => x && (x.svg || x.file));
    if (!items.length) continue;
    out.push(items[0]);
    if (out.length >= n) break;
  }
  return out;
}

/* 静态服务器：两种模式都需要（EXTERNAL 模式下浏览器也是用 http 打开应用页） */
const server = await startStatic();
const profile = EXTERNAL ? null : await mkdtemp(path.join(tmpdir(), 'badge-fill-'));
/* 先开 about:blank 拿到 CDP 端口，再导航到应用页。
 * 沙箱下自建浏览器会失败 → 见文件头「⚠ Windows 沙箱」说明。 */
const child = EXTERNAL ? null : spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions',
  '--allow-file-access-from-files',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  'about:blank',
], { stdio: 'ignore' });
if (child) {
  child.on('exit', code => {
    if (!process.env.E2E_ALLOW_SANDBOX_FAIL) {
      console.error('注意：自建 Edge 提前退出（code=' + code + '）。沙箱环境请改用文件头说明的 CDP_PORT 模式。');
    }
  });
}

/* CDP 发现：用 node:http（不用 fetch —— 沙箱下 fetch 对 localhost 会串行挂起） */
function httpJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(4000, () => { req.destroy(new Error('http timeout')); });
  });
}

let client = null;
async function finish(code) {
  try { if (client && client.ws) client.ws.close(); } catch { /* 忽略 */ }
  if (child) { try { child.kill(); } catch { /* 忽略 */ } }
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {});
  if (server) await new Promise(r => server.close(r)).catch(() => {});
  process.exit(code);
}

try {
  let target = null;
  let lastList = [];
  for (let i = 0; i < 80 && !target; i++) {
    try {
      lastList = await httpJson(`http://127.0.0.1:${PORT}/json/list`);
      target = lastList.find(t => t.type === 'page' && /index\.html/.test(t.url))
        || lastList.find(t => t.type === 'page');
    } catch (e) { /* 端口未就绪 */ }
    if (!target) await sleep(300);
  }
  if (!target) {
    console.error('CDP 目标未就绪；最后的列表：', JSON.stringify(lastList.map(t => ({ type: t.type, url: t.url }))));
    throw new Error('CDP 目标未就绪');
  }

  client = await cdp(target.webSocketDebuggerUrl);
  await client.ready;
  /* 沙箱下首个 WebSocket 帧偶发丢失（WS closed 1006 / Runtime.enable 超时）：
   * 重新取一个 target 并重连，最多 3 次。 */
  async function connectStable() {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        try { if (client && client.ws) client.ws.close(); } catch { /* 忽略 */ }
        if (attempt > 0) {
          const list = await httpJson(`http://127.0.0.1:${PORT}/json/list`);
          const t = list.find(x => x.type === 'page');
          if (t) target = t;
          client = await cdp(target.webSocketDebuggerUrl);
          await client.ready;
        }
        await client.send('Runtime.enable');
        await client.send('Page.enable');
        return true;
      } catch (e) {
        console.error('CDP 重连 ' + (attempt + 1) + '/3：' + (e && e.message));
        await sleep(1500);
      }
    }
    return false;
  }
  if (!(await connectStable())) throw new Error('CDP 连接不稳定（WebSocket 握手失败）');
  if (!/index\.html/.test(target.url)) {
    await client.send('Page.navigate', { url: PAGE });
    await sleep(1500);
  }

  const evalJs = expr => client.evalJs(expr);

  /* 记录运行期 error */
  await evalJs("(window.__e2eErrors = [], window.addEventListener('error', e => window.__e2eErrors.push(String(e.message))), true)");

  /* 等应用启动完 */
  for (let i = 0; i < 160; i++) {
    const ready = await evalJs('!!(window.Badge && Badge.debug && Badge.debug.state && Badge.debug.state() && Badge.debug.state().patternItems)');
    if (ready) break;
    await sleep(250);
  }
  const boot = await evalJs('Badge.boot.checkModules()');
  ok('启动：模块自检 ok（含 colorize）', boot && boot.ok === true, boot);

  /* ---------- 载入三个素材 ---------- */
  const mats = await pickMaterials(3);
  await evalJs(`(async () => {
    for (const m of ${JSON.stringify(mats)}) {
      const txt = await (await fetch(m.svg || ('materials/' + m.file))).text();
      Badge.handlers.onFile(txt, m.name || m.file, 'builtin-material', { name: m.name });
      await new Promise(r => setTimeout(r, 150));
    }
    return true;
  })()`);
  for (let i = 0; i < 80; i++) {
    const ready = await evalJs('Badge.debug.state().patternItems.length >= 3 && Badge.debug.state().patternItems.every(p => !!p.sdf && !!p.region)');
    if (ready) break;
    await sleep(250);
  }
  const ids = await evalJs('Badge.debug.state().patternItems.map(p => p.id)');
  ok('载入 3 个素材图案且 SDF/区域图就绪', Array.isArray(ids) && ids.length >= 3, ids);
  const A = ids[0], B = ids[1], C = ids[2];
  const regions = await evalJs(`Badge.debug.state().patternItems.map(p => p.region ? p.region.count : 0)`);
  ok('每个图案都有可填区域', Array.isArray(regions) && regions.every(n => n > 0), regions);

  /* ---------- S1/S2 面板归属 ---------- */
  await evalJs(`Badge.handlers.onOpenLayerParams(${JSON.stringify(B)})`);
  await sleep(200);
  const itemPanels = await evalJs("[...document.querySelectorAll('#layer-param-slot [data-panel]')].map(n => n.dataset.panel)");
  ok('S1 图案项浮窗 = [shape, fill]', JSON.stringify(itemPanels) === '["shape","fill"]', itemPanels);
  const s1b = await evalJs(`({ target: Badge.debug.state().patternEditTarget, editId: Badge.debug.state().editPatternId })`);
  ok('S1b 打开图案浮窗 → 单项编辑 + editPatternId=B', s1b.target === 'item' && s1b.editId === B, s1b);

  await evalJs("Badge.handlers.onOpenLayerParams('pattern')");
  await sleep(200);
  const groupPanels = await evalJs("[...document.querySelectorAll('#pattern-param-group [data-panel]')].map(n => n.dataset.panel)");
  ok('S2 整体浮窗 = [shape, mat, tex]', JSON.stringify(groupPanels) === '["shape","mat","tex"]', groupPanels);
  const s2b = await evalJs("document.getElementById('shape-tab-fill').hidden === true && document.getElementById('fill-panel').hidden === true");
  ok('S2b 整体态无填色页签与填色卡', s2b === true, s2b);
  const s2c = await evalJs('Badge.debug.state().editPatternId === null');
  ok('S2c 整体态 editPatternId = null（整体没有填色）', s2c === true, s2c);
  const s2d = await evalJs('Badge.handlers.getEditFillTarget() === null');
  ok('S2d 整体态 editFillTarget = null', s2d === true, s2d);

  /* ---------- S3/S4 构图作用域 ---------- */
  const before = await evalJs('JSON.stringify(Badge.debug.state().patternItems.map(p => ({ ...p.transform })))');
  await evalJs("Badge.handlers.onParam('patternScale', 1.5)");
  const afterGroup = await evalJs(`({
    group: Badge.debug.state().patternGroupTransform.scale,
    items: JSON.stringify(Badge.debug.state().patternItems.map(p => ({ ...p.transform })))
  })`);
  ok('S3 整体缩放 → patternGroupTransform.scale=1.5', Math.abs(afterGroup.group - 1.5) < 1e-9, afterGroup.group);
  ok('S3b 整体缩放不改任何 item.transform', afterGroup.items === before, { before, after: afterGroup.items });

  await evalJs(`Badge.handlers.onOpenLayerParams(${JSON.stringify(B)})`);
  await sleep(150);
  const bBefore = await evalJs(`JSON.stringify(Badge.debug.state().patternItems.find(p => p.id === ${JSON.stringify(B)}).transform)`);
  const othersBefore = await evalJs(`JSON.stringify(Badge.debug.state().patternItems.filter(p => p.id !== ${JSON.stringify(B)}).map(p => ({ id: p.id, t: { ...p.transform } })))`);
  const groupBefore = await evalJs('JSON.stringify(Badge.debug.state().patternGroupTransform)');
  await evalJs("Badge.handlers.onParam('patternOffsetX', 120)");
  const bAfter = await evalJs(`JSON.stringify(Badge.debug.state().patternItems.find(p => p.id === ${JSON.stringify(B)}).transform)`);
  const othersAfter = await evalJs(`JSON.stringify(Badge.debug.state().patternItems.filter(p => p.id !== ${JSON.stringify(B)}).map(p => ({ id: p.id, t: { ...p.transform } })))`);
  const groupAfter = await evalJs('JSON.stringify(Badge.debug.state().patternGroupTransform)');
  const bObj = JSON.parse(bAfter), bObjBefore = JSON.parse(bBefore);
  ok('S4 图案态 offsetX → 仅 B 改变（x=120）', bObj.x === 120 && bObjBefore.x !== 120, { bBefore, bAfter });
  ok('S4b 其他图案 transform 逐字段不变', othersAfter === othersBefore);
  ok('S4c 图案态不动 patternGroupTransform', groupAfter === groupBefore);

  /* ---------- S5–S9 材质 / 纹路作用域 ---------- */
  await evalJs(`Badge.handlers.onPatternMat(${JSON.stringify(B)}, 'diamond')`);
  const matState = await evalJs(`({
    global: Badge.debug.state().mat.key,
    A: Badge.debug.state().patternItems.find(p => p.id === ${JSON.stringify(A)}).material,
    B: Badge.debug.state().patternItems.find(p => p.id === ${JSON.stringify(B)}).material,
    C: Badge.debug.state().patternItems.find(p => p.id === ${JSON.stringify(C)}).material
  })`);
  ok('S5 图案态切钻石 → 仅 B 独立，其余仍跟随', matState.B === 'diamond' && matState.A === null && matState.C === null, matState);
  ok('S5b 图案态切材质不改整体 state.mat', matState.global === 'gold', matState.global);
  const badgeB = await evalJs("document.getElementById('mat-scope-badge').textContent");
  ok('S6b 图案态材质徽标显示独立', /独立/.test(String(badgeB)), badgeB);

  await evalJs("Badge.handlers.onOpenLayerParams('pattern')");
  await sleep(150);
  await evalJs("Badge.handlers.onParam('mat', 'copper')");
  const matState2 = await evalJs(`({
    global: Badge.debug.state().mat.key,
    items: Badge.debug.state().patternItems.map(p => p.material)
  })`);
  ok('S6 整体换铜 → 独立项不被刷成跟随', matState2.global === 'copper'
    && matState2.items.filter(m => m !== null).length === 1, matState2);

  await evalJs(`Badge.handlers.onResetPatternMaterialScope(${JSON.stringify(B)})`);
  const matState3 = await evalJs(`Badge.debug.state().patternItems.find(p => p.id === ${JSON.stringify(B)}).material`);
  ok('S7 复位后 B.material = null（跟随整体）', matState3 === null, matState3);

  await evalJs(`Badge.handlers.onOpenLayerParams(${JSON.stringify(C)})`);
  await sleep(150);
  await evalJs("Badge.handlers.onParam('texType', 2)");
  const texState = await evalJs(`({
    C: (Badge.debug.state().patternItems.find(p => p.id === ${JSON.stringify(C)}).tex || {}).type,
    global: Badge.debug.state().tex.type
  })`);
  ok('S9 图案态纹路 → item.tex.type=2 且 state.tex.type=1', texState.C === 2 && texState.global === 1, texState);

  /* ---------- S10/S11 填色目标钉住 ---------- */
  await evalJs(`Badge.handlers.onOpenLayerParams(${JSON.stringify(B)})`);
  await sleep(150);
  const toolState = await evalJs(`(() => {
    const btn = document.getElementById('btn-fill-tool');
    if (!btn || btn.disabled) return 'disabled';
    btn.click();
    return { tool: Badge.debug.state().patternItems.find(x => x.id === ${JSON.stringify(B)}).fill.tool,
             target: (Badge.handlers.getEditFillTarget() || {}).id };
  })()`);
  ok('S11a 点「填色」进入取色模式（目标 = 面板图案）', toolState && toolState.tool === 'fill' && toolState.target === B, toolState);

  /* 真实填色：区域图取样 → 反算屏幕坐标 → handlers.onFillPick */
  const pickFill = await evalJs(`(() => {
    const p = Badge.debug.state().patternItems.find(x => x.id === ${JSON.stringify(B)});
    const m = Badge.renderer.getViewMetrics && Badge.renderer.getViewMetrics();
    const sdf = p.sdf;
    if (!m) return { err: 'no-view-metrics' };
    if (!sdf || !sdf.fit) return { err: 'no-sdf-fit' };
    const rg = p.region;
    const tr = Badge.regionFill.uvTransform(sdf, rg);
    const want = [];
    for (let i = 0; i < rg.ids.length && want.length < 3; i++) {
      const id = rg.ids[i];
      if (id && want.indexOf(id) < 0) want.push(id);
    }
    let filled = 0;
    for (const id of want) {
      let idx = -1;
      for (let i = 0; i < rg.ids.length; i++) if (rg.ids[i] === id) { idx = i; break; }
      if (idx < 0) continue;
      const u = ((idx % rg.res) + 0.5) / rg.res, v = (Math.floor(idx / rg.res) + 0.5) / rg.res;
      const suv = [(u - tr.offset[0]) / tr.scale[0], (v - tr.offset[1]) / tr.scale[1]];
      const lx = (suv[0] * sdf.res - sdf.fit.tx) / sdf.fit.scale;
      const ly = (suv[1] * sdf.res - sdf.fit.ty) / sdf.fit.scale;
      const g = Badge.debug.state().patternGroupTransform;
      const t = p.transform;
      const sc = (t.scale || 1) * (g.scale || 1);
      const rot = ((t.rotation || 0) + (g.rotation || 0)) * Math.PI / 180;
      const ox = (g.x || 0) + (t.x || 0) * (g.scale || 1);
      const oy = (g.y || 0) + (t.y || 0) * (g.scale || 1);
      const qx = (lx - 0.5) * sc, qy = (ly - 0.5) * sc;
      const bx = 0.5 + ox / 2048 + (qx * Math.cos(rot) - qy * Math.sin(rot));
      const by = 0.5 + oy / 2048 + (qx * Math.sin(rot) + qy * Math.cos(rot));
      Badge.handlers.onFillPick({ clientX: m.left + bx * m.D, clientY: m.top + by * m.D, shiftKey: false });
      filled++;
    }
    const q = Badge.debug.state().patternItems.find(x => x.id === ${JSON.stringify(B)});
    return {
      filled,
      fills: Object.keys(q.fill.fills).length,
      others: Badge.debug.state().patternItems.filter(x => x.id !== ${JSON.stringify(B)}).map(x => Object.keys(x.fill.fills).length),
      on: q.fill.on,
    };
  })()`);
  if (pickFill && pickFill.err) ok('S11b onFillPick 坐标反算可用', false, pickFill);
  else {
    ok('S11b 点击画布填入 B 的区域', pickFill.filled > 0 && pickFill.fills > 0, pickFill);
    ok('S10 其他图案 fill.fills 仍为空（不串色）', (pickFill.others || []).every(n => n === 0), pickFill);
    ok('S10b B.fill.on = true（贴图已上传）', pickFill.on === true, pickFill);
  }

  /* 切选到 A：B 的填色仍在 */
  const keepCheck = await evalJs(`(() => {
    Badge.handlers.onSelectPattern(${JSON.stringify(A)});
    const all = Badge.debug.state().patternItems;
    return { b: Object.keys(all.find(x => x.id === ${JSON.stringify(B)}).fill.fills).length,
             a: Object.keys(all.find(x => x.id === ${JSON.stringify(A)}).fill.fills).length };
  })()`);
  ok('S10c 切选 A 后 B 的填色仍在', keepCheck.b > 0 && keepCheck.a === 0, keepCheck);

  /* ---------- S12–S16 自动配色 ---------- */
  await evalJs(`Badge.handlers.onOpenLayerParams(${JSON.stringify(B)})`);
  await sleep(150);
  await evalJs("Badge.handlers.onPatternPanelTab('fill')");
  await sleep(150);
  const tabState = await evalJs(`({
    tab: Badge.debug.state().patternPanel.tab,
    pick: Badge.debug.state().regionPickMode,
    fillShown: !document.getElementById('fill').hidden,
    composeHidden: document.getElementById('shape-compose-body').hidden
  })`);
  ok('S12a 切「填色」页签 → tab=fill、拾取模式开、填色区显示',
    tabState.tab === 'fill' && tabState.pick === true && tabState.fillShown === true && tabState.composeHidden === true, tabState);

  const schemeClick = await evalJs(`(() => {
    const p = Badge.debug.state().patternItems.find(x => x.id === ${JSON.stringify(B)});
    const before = Object.keys(p.fill.fills).length;
    const card = document.querySelector('#auto-color-schemes .auto-color-card[data-scheme="china"]');
    if (!card) return 'no-card';
    card.click();
    const q = Badge.debug.state().patternItems.find(x => x.id === ${JSON.stringify(B)});
    return {
      before, fills: Object.keys(q.fill.fills).length, count: q.region.count,
      auto: q.fill.auto ? { schemeId: q.fill.auto.schemeId, variant: q.fill.auto.variant, syncMat: q.fill.auto.syncMat } : null,
      active: !!document.querySelector('#auto-color-schemes .auto-color-card[data-scheme="china"].active'),
    };
  })()`);
  ok('S12 点「中国风」→ 全部可填区域被填满', schemeClick && schemeClick.fills === schemeClick.count && schemeClick.count > 0, schemeClick);
  ok('S12b 记录自动配色且方案卡高亮', !!(schemeClick && schemeClick.auto && schemeClick.active), schemeClick);

  const sigOk = await evalJs(`(() => {
    const p = Badge.debug.state().patternItems.find(x => x.id === ${JSON.stringify(B)});
    return Badge.colorize.colorizeSignature({ svgSig: p.svgSig || '', count: p.region.count, schemeId: p.fill.auto.schemeId, seed: p.fill.auto.seed }) === p.fill.auto.sig;
  })()`);
  ok('S13 签名与派生参数一致', sigOk === true, sigOk);

  const variantClick = await evalJs(`(() => {
    const btn = document.querySelector('#auto-color-variants button[data-variant="2"]');
    if (!btn) return 'no-btn';
    btn.click();
    const p = Badge.debug.state().patternItems.find(x => x.id === ${JSON.stringify(B)});
    return { variant: p.fill.auto.variant, fills: Object.keys(p.fill.fills).length };
  })()`);
  ok('S14 点「更深」→ variant=2 且仍填满', variantClick && variantClick.variant === 2 && variantClick.fills === schemeClick.count, variantClick);

  const undoN = await evalJs(`(() => {
    const n0 = Badge.handlers && Badge.debug.state().patternItems.find(x => x.id === ${JSON.stringify(B)}).fill.auto;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    return true;
  })()`);
  await sleep(300);
  const afterUndo = await evalJs(`(() => {
    const p = Badge.debug.state().patternItems.find(x => x.id === ${JSON.stringify(B)});
    return { variant: p.fill.auto ? p.fill.auto.variant : null, fills: Object.keys(p.fill.fills).length };
  })()`);
  ok('S16 Ctrl+Z 一次回到「更深」之前（变回均衡）', undoN === true && afterUndo.variant === 0 && afterUndo.fills === schemeClick.count, afterUndo);

  const syncOff = await evalJs(`(() => {
    const chk = document.getElementById('chk-auto-color-sync-mat');
    if (!chk) return 'no-chk';
    chk.checked = false;
    chk.dispatchEvent(new Event('change', { bubbles: true }));
    const p = Badge.debug.state().patternItems.find(x => x.id === ${JSON.stringify(B)});
    return p.fill.auto ? p.fill.auto.syncMat : 'no-auto';
  })()`);
  ok('S15 取消「同步全局材质」→ auto.syncMat=false', syncOff === false, syncOff);

  const manual = await evalJs(`(() => {
    Badge.handlers.onFillAllWithColor('#ff0000');
    const q = Badge.debug.state().patternItems.find(x => x.id === ${JSON.stringify(B)});
    return { auto: q.fill.auto, fills: Object.keys(q.fill.fills).length, count: q.region.count };
  })()`);
  ok('S14b 手工铺满 → auto=null 且 fills 保留', manual && manual.auto === null && manual.fills === manual.count, manual);

  /* ---------- 控制台 0 error ---------- */
  const errors = await evalJs('(window.__e2eErrors || []).length');
  ok('控制台 0 error', !errors, errors);

} catch (err) {
  console.error('E2E 失败：', (err && err.stack) || err);
  results.push({ name: 'E2E 运行', pass: false });
}

const bad = results.filter(r => !r.pass);
console.log(`\n${results.length - bad.length}/${results.length} 通过`);
await finish(bad.length ? 1 : 0);
