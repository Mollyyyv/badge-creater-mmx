/*!
 * test-fill-reedit.cjs — 自动配色后手工改色 + 吸管双入口
 *
 * 覆盖方案 plan/2026-12-02_自动配色后手工改色方案/：
 *   P1–P10  拾取与工具（02 册 §7）
 *   M1–M12  模型与历史（01 册 §7）
 *   S1/S2   总册 §1.3 的关键行为验收
 *
 * 手法：从 js/main.js 中**抽取真实函数源码**，在 vm 里配最小桩执行，
 * 对真实行为断言（不改源码形态、不匹配正则表达式的"长相"）。
 * 运行：node test-fill-reedit.cjs       退出码 0 = 全绿
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;
const main = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.log('  FAIL ' + m); } };
const section = t => console.log('\n--- ' + t + ' ---');

/* ------------------------------------------------------------------ *
 * 源码抽取：支持两种形态
 *   1) function name(...) { ... }          —— 模块内函数
 *   2) name(...) { ... }                   —— handlers 对象里的方法
 * 找 `function name(` 优先，否则找行首 `名称(`；随后做花括号配平。
 * 返回可直接 `vm.runInContext` 的独立函数声明。
 * ------------------------------------------------------------------ */
function extract(name) {
  let start = main.indexOf('function ' + name + '(');
  if (start >= 0) {
    /* 已被声明式匹配 */
  } else {
    const re = new RegExp('^\\s{4}' + name + '\\([^)]*\\)\\s*\\{', 'm');
    const m = re.exec(main);
    if (!m) return null;
    start = m.index + (m[0].length - m[0].trimStart().length);
  }
  let i = main.indexOf('{', start);
  if (i < 0) return null;
  let depth = 0;
  for (let j = i; j < main.length; j++) {
    const ch = main[j];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const body = main.slice(start, j + 1);
        /* 统一成 function 声明，便于 vm 内直接调用 */
        return /^\s*function\s/.test(body) ? body : ('function ' + body);
      }
    }
  }
  return null;
}

function makeVm(names, extra) {
  const src = names.map(n => extract(n)).filter(Boolean).join('\n\n');
  const sandbox = Object.assign({
    console, Math, Date, JSON, String, Number, Object, Array, Set, Map, Error, RegExp,
  }, extra || {});
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx, { filename: 'extracted-main.js' });
  return ctx;
}

/* colorizeSignature 的等价桩（与 js/colorize.js 的格式一致） */
const sigStub = {
  colorizeSignature: q => 'c3:' + (q.svgSig || '') + ':' + (q.count | 0) + ':' + (q.schemeId || '') + ':' + (Number(q.seed) >>> 0),
};

/* ------------------------------------------------------------------ *
 * 夹具
 * ------------------------------------------------------------------ */
function mkRegion(count) {
  const res = 4;
  const ids = new Uint16Array(res * res);
  for (let i = 0; i < ids.length; i++) ids[i] = (i % count) + 1;
  return { res, count, ids };
}

function mkItem(id, over) {
  return Object.assign({
    id,
    name: id,
    svgSig: 'sig-' + id,
    fill: {
      tool: 'off', color: '#C0392B', fills: {}, on: false, history: [], auto: null, _paintBuf: null,
    },
    region: mkRegion(4),
    selection: { ids: new Set(), hover: 0 },
  }, over || {});
}

function mkAuto(over) {
  return Object.assign({
    schemeId: 'dunhuang', seed: 12345, variant: 0, syncMat: true,
    sig: 'c3:sig-a:4:dunhuang:12345', baseEdit: null,
  }, over || {});
}

/* ================================================================== *
 * P8  fillToolActive（三态）
 * ================================================================== */
section('P8 fillToolActive 三态');
{
  const fn = extract('fillToolActive');
  ok(!!fn, 'main.js 定义 fillToolActive');
  if (fn) {
    const ctx = makeVm(['fillToolActive']);
    const call = v => vm.runInContext('fillToolActive(__it)', Object.assign(ctx, { __it: v }));
    ok(call(null) === false, 'P8a null -> false');
    ok(call(mkItem('a')) === false, "P8b tool='off' -> false");
    ok(call(mkItem('a', { fill: { tool: 'fill' } })) === true, "P8c tool='fill' -> true");
    ok(call(mkItem('a', { fill: { tool: 'eyedropper' } })) === true, "P8d tool='eyedropper' -> true");
    ok(call({ id: 'x' }) === false, 'P8e 无 fill 字段 -> false（不抛错）');
  }
}

/* ================================================================== *
 * M1–M12  baseEdit 模型
 * ================================================================== */
section('M1-M12 baseEdit 模型');
{
  const MODEL = ['fillSigMatches', 'ensureBaseEdit', 'isAutoBase', 'fillAutoBase',
    'fillAutoEditedIds', 'autoBaseFromHistory', 'fillHistoryPush', 'fillHistoryPop'];
  const missing = MODEL.filter(n => !extract(n));
  ok(missing.length === 0, 'M0 模型函数齐全' + (missing.length ? '（缺 ' + missing.join(',') + '）' : ''));
  const ctx = makeVm(MODEL, { NS: { colorize: sigStub } });
  const run = (code, vars) => vm.runInContext(code, Object.assign(ctx, vars || {}));

  if (missing.length === 0) {
    /* M1 基准时序：在 fills 未改前调用 -> baseEdit 与当时 fills 深等 */
    const it = mkItem('a', { fill: { tool: 'off', color: '#C0392B', fills: { 1: '#111111', 2: '#222222' }, history: [], auto: mkAuto() } });
    run('ensureBaseEdit(__it)', { __it: it });
    ok(JSON.stringify(it.fill.auto.baseEdit) === JSON.stringify({ 1: '#111111', 2: '#222222' }),
      'M1 ensureBaseEdit 在未改时记录基准');

    /* M2 手改后 auto 的派生字段不变（sig 仍匹配） */
    it.fill.fills[1] = '#999999';
    ok(it.fill.auto !== null, 'M2a 手改后 auto 仍非 null');
    ok(it.fill.auto.schemeId === 'dunhuang' && it.fill.auto.seed === 12345 && it.fill.auto.variant === 0,
      'M2b 手改后 schemeId/seed/variant 不变');
    ok(it.fill.auto.sig === 'c3:sig-a:4:dunhuang:12345', 'M2c 手改不改 sig');

    /* M3 edited 集合 = 手改过的 id */
    const ed = run('fillAutoEditedIds(__it)', { __it: it });
    ok(Array.isArray(ed) && ed.length === 1 && ed[0] === 1, 'M3 fillAutoEditedIds 只含手改的 id=1');

    /* M4 从基准里删掉一个键 -> 该 id 也计入 */
    const it2 = mkItem('b', { fill: { tool: 'off', color: '#C0392B', fills: { 1: '#111111' }, history: [], auto: mkAuto({ baseEdit: { 1: '#111111', 2: '#222222' } }) } });
    const ed2 = run('fillAutoEditedIds(__it)', { __it: it2 });
    ok(ed2.length === 1 && ed2[0] === 2, 'M4 删除基准键的 id 也计入 edited');

    /* M5 旧档基准推断 */
    const it3 = mkItem('c', { fill: { tool: 'off', color: '#C0392B', fills: { 1: '#111111' }, history: [], auto: mkAuto() } });
    ok(run('autoBaseFromHistory(__it)', { __it: it3 }) === null, 'M5a 空历史 -> 无基准');
    it3.fill.history.push({ id: 1, prev: '#777777', next: '#111111', label: 'x', autoBefore: false });
    ok(run('autoBaseFromHistory(__it)', { __it: it3 }) === null, 'M5b 无 autoBefore 条目 -> 无基准');
    it3.fill.history.push({ id: 1, prev: '#333333', next: '#111111', label: 'y', autoBefore: true });
    const hb = run('autoBaseFromHistory(__it)', { __it: it3 });
    ok(hb && hb[1] === '#333333', 'M5c autoBefore 条目的 prev 作为基准（旧档推断）');

    /* M6 旧条目 {id, prev} 兼容 pop */
    const it4 = mkItem('d', { fill: { tool: 'off', color: '#C0392B', fills: {}, history: [{ id: 2, prev: null }], auto: null } });
    const popped = run('fillHistoryPop(__it)', { __it: it4 });
    ok(popped && popped.id === 2 && popped.prev === null, 'M6 旧条目 {id,prev} 可 pop');

    /* M7 历史 500 条截断 */
    const it5 = mkItem('e');
    for (let i = 0; i < 520; i++) run('fillHistoryPush(__it, __e)', {
      __it: it5, __e: { id: 1, prev: null, next: '#000000', label: 'l' + i, autoBefore: false },
    });
    ok(it5.fill.history.length === 500, 'M7 历史截断到 500 条（实际 ' + it5.fill.history.length + '）');
    ok(it5.fill.history[499].label === 'l519', 'M7b 保留最新的');

    /* M10 sig 不匹配 -> ensureBaseEdit 返回 null（无可信基准），但**保留 auto**
     *     （清掉 auto 会让「重新套用」失去依据，用户无从修复；见方案 R7） */
    const it6 = mkItem('f', { fill: { tool: 'off', color: '#C0392B', fills: { 1: '#111111' }, history: [], auto: mkAuto({ sig: 'c3:bogus' }) } });
    let threw = false, r6 = 'unset';
    try { r6 = run('ensureBaseEdit(__it)', { __it: it6 }); } catch (e) { threw = true; }
    ok(!threw, 'M10a sig 失配不抛错');
    ok(r6 === null, 'M10b sig 失配 -> 返回 null（无可信基准）');
    ok(it6.fill.auto !== null, 'M10c sig 失配时保留 auto（供「重新套用」修复）');
    ok(it6.fill.auto.baseEdit === null, 'M10d 且不写入 baseEdit');

    /* M11 无 auto 时 ensureBaseEdit 返回 null 且不写 */
    const it7 = mkItem('g');
    ok(run('ensureBaseEdit(__it)', { __it: it7 }) === null && it7.fill.auto === null, 'M11 无 auto -> 返回 null 不写字段');

    /* M12 isAutoBase：改过 = false，没改 = true */
    const it8 = mkItem('h', { fill: { tool: 'off', color: '#C0392B', fills: { 1: '#111111', 2: '#222222' }, history: [], auto: mkAuto({ baseEdit: { 1: '#111111', 2: '#222222' } }) } });
    ok(run('isAutoBase(__it, 1)', { __it: it8 }) === true, 'M12a 未改区域 isAutoBase=true');
    it8.fill.fills[2] = '#aaaaaa';
    ok(run('isAutoBase(__it, 2)', { __it: it8 }) === false, 'M12b 改过的区域 isAutoBase=false');
  }
}

/* ================================================================== *
 * M8/M9  撤销粒度（真实装载 js/history.js）
 * ================================================================== */
section('M8/M9 撤销粒度');
{
  const sandbox = { window: {}, console, Date, JSON, Math, Object, Array };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/history.js'), 'utf8'), ctx, { filename: 'history.js' });

  function mkHist(initial) {
    ctx.__model = initial;
    return vm.runInContext('window.Badge.history.create({limit:30,capture:()=>JSON.parse(JSON.stringify(__model)),restore:s=>{ globalThis.__model=JSON.parse(JSON.stringify(s)); }})', ctx);
  }
  const cur = () => ctx.__model;

  /* M8：不同区域 -> 不同条（标签含区域 id） */
  const h8 = mkHist({ fills: {} });
  for (const id of [1, 2, 3]) {
    h8.begin('填色 · 区域 ' + id);
    cur().fills[id] = '#c' + id + id + 'a' + id;
    h8.commit({ merge: true });
  }
  ok(h8.size() === 3, 'M8 连点 3 个不同区域 -> 3 条历史（实际 ' + h8.size() + '）');

  /* M8b：撤销逐块回退（必须在 h9 重置 __model 之前做 —— capture/restore 共享同一 __model） */
  ok(cur().fills[3] != null, 'M8b1 撤销前 3 块都在');
  h8.undo();
  ok(cur().fills[3] == null && cur().fills[2] != null, 'M8b2 撤销一次只退回最后一块');
  h8.undo(); h8.undo();
  ok(Object.keys(cur().fills).length === 0, 'M8b3 撤销 3 次回到空（实际剩 ' + Object.keys(cur().fills).length + '）');

  /* M9：同区域 600ms 内连点 -> 合并为 1 条 */
  const h9 = mkHist({ fills: {} });
  h9.begin('填色 · 区域 2'); cur().fills[2] = '#aaaaaa'; h9.commit({ merge: true });
  h9.begin('填色 · 区域 2'); cur().fills[2] = '#bbbbbb'; h9.commit({ merge: true });
  ok(h9.size() === 1, 'M9 同区域 600ms 内连点 -> 合并 1 条（实际 ' + h9.size() + '）');
}

/* ================================================================== *
 * P1/P2  取点
 * ================================================================== */
section('P1/P2 取点');
{
  ok(!!extract('pickFillTarget'), 'main.js 定义 pickFillTarget');
  ok(!!extract('uvToRegionId'), 'main.js 定义 uvToRegionId（收敛仿射）');
  ok(!!extract('toastFillPickError'), 'main.js 定义 toastFillPickError');

  const goodItem = mkItem('a');
  goodItem.sdf = { res: 4 };
  const stubs = {
    __item: goodItem,
    editFillTarget: () => stubs.__item,
    badgeToLayerUv: (uv) => uv,
    patternWorldTransform: () => ({ x: 0, y: 0, scale: 1, rotation: 0 }),
    console: console,
    NS: {
      renderer: {
        screenToSdfUv: (x, y) => (x < 0 || y < 0 ? null : [x / 100, y / 100]),
      },
      regionFill: {
        uvTransform: () => ({ scale: [1, 1], offset: [0, 0] }),
        regionAt: (r, u, v) => (u < 0 ? 0 : (Math.floor(u * r.res) % r.count) + 1),
      },
    },
  };
  const ctx = makeVm(['pickFillTarget', 'uvToRegionId'], stubs);
  const call = (x, y) => vm.runInContext('pickFillTarget(__x, __y)', Object.assign(ctx, { __x: x, __y: y }));

  const r1 = call(10, 10);
  ok(r1 && !r1.error && r1.id === 1, 'P1a 正常命中返回 {item,id,uv}');
  ok(r1 && r1.item === goodItem, 'P1b item = editFillTarget()');

  stubs.__item = null;
  ok(call(10, 10).error === 'no-target', 'P1c 无目标 -> no-target');

  stubs.__item = mkItem('b', { region: null, sdf: { res: 4 } });
  ok(call(10, 10).error === 'no-region', 'P1d 无区域 -> no-region');

  stubs.__item = goodItem;
  ok(call(-5, 10).error === 'outside-pattern', 'P1e 屏幕外 -> outside-pattern');

  stubs.NS.regionFill.regionAt = () => 0;
  ok(call(10, 10).error === 'id0', 'P1f 落在墨线/碎屑 -> id0');

  stubs.NS.regionFill.regionAt = (r, u, v) => (u < 0 ? 0 : (Math.floor(u * r.res) % r.count) + 1);
  stubs.NS.regionFill.uvTransform = () => { throw new Error('boom'); };
  let threw2 = false;
  try { call(10, 10); } catch (e) { threw2 = true; }
  ok(!threw2, 'P1g 取点内部异常不抛错（降级为 error 码）');
}

/* ================================================================== *
 * P3/P4  悬停门控
 * ================================================================== */
section('P3/P4 悬停');
{
  ok(!!extract('onHover'), 'main.js 定义 onHover');
  let syncCount = 0;
  const itemA = mkItem('a', { fill: { tool: 'fill', color: '#C0392B', fills: {}, history: [], auto: null } });
  const stubs = {
    __item: itemA,
    state: { regionPickMode: false },
    sync: () => { syncCount++; },
    activePattern: () => stubs.__item,
    editFillTarget: () => stubs.__item,
    pickRegion: () => 0,
    pickFillTarget: (x, y) => (y > 0 ? { item: stubs.__item, id: 2, uv: [0, 0] } : { error: 'id0' }),
    fillToolActive: (it) => !!(it && it.fill && (it.fill.tool === 'fill' || it.fill.tool === 'eyedropper')),
    /* onHover 后来新增了「同一位置 3px 内不重复处理」的去抖（main.js 模块级 const lastHoverXY），
     * 抽函数时不会带上模块级变量，这里补一个同形状的桩（2026-12-13）。 */
    lastHoverXY: { x: -1e9, y: -1e9 },
    /* hover 轻量化后，hover 变化只调 applyHoverLight（写 uHoverId + 标 OVERLAY 脏），不再全链路 sync。
     * 这里记账即可——本测试关心的是「重复悬停不重复处理」与 tool 分支，不关心渲染细节。 */
    applyHoverLight: (id) => { stubs.__hoverLight = id; },
    console: console,
  };
  const ctx = makeVm(['onHover'], stubs);

  /* 2026-12-07 「hover 轻量化」：悬停只写 uHoverId + 标 OVERLAY 脏（走 applyHoverLight），
   * 不再触发全链路 sync()。原断言 P3b/P3d/P3e 仍在要求 sync()，属于测试没跟上这次架构改动。
   * 这里改为断言新契约：hover 变化 → applyHoverLight 被调 1 次；sync() 一次都不该被调。 */
  syncCount = 0;
  stubs.__hoverLight = undefined;
  vm.runInContext('onHover(10, 10)', ctx);
  ok(itemA.selection.hover === 2, 'P3a 填色工具开启 -> 写入 selection.hover');
  ok(stubs.__hoverLight === 2, 'P3b hover 变化走 applyHoverLight（轻量化后不再全链路 sync）');
  ok(syncCount === 0, 'P3b2 且不触发 sync()（hover 轻量化契约）');

  syncCount = 0;
  stubs.__hoverLight = undefined;
  vm.runInContext('onHover(10, 10)', ctx);
  ok(syncCount === 0, 'P3c 同一区域重复悬停不重复处理');

  itemA.fill.tool = 'eyedropper';
  itemA.selection.hover = 0;
  stubs.__hoverLight = undefined;
  /* 换一个坐标：3px 去抖会拦住与上次相同的 (10,10) */
  vm.runInContext('onHover(20, 20)', ctx);
  ok(itemA.selection.hover === 2, 'P3d 吸管态也写 hover');

  itemA.fill.tool = 'off';
  itemA.selection.hover = 0;
  syncCount = 0;
  vm.runInContext('onHover(10, 10)', ctx);
  ok(itemA.selection.hover === 0 && syncCount === 0, 'P4 工具关闭 -> 不写 hover、不 sync()');

  itemA.fill.tool = 'fill';
  itemA.selection.hover = 3;
  syncCount = 0;
  stubs.__hoverLight = 'sentinel';
  /* 移出图案外：注意 3px 去抖会拦住与上次相同的坐标，所以换个位置 */
  vm.runInContext('onHover(10, -10)', ctx);
  ok(itemA.selection.hover === 0, 'P3e 移到图案外 -> 清 0');
  ok(stubs.__hoverLight === 0, 'P3e2 且通过 applyHoverLight(0) 落地（不再 sync）');
}

/* ================================================================== *
 * P5/P6  右键吸管
 * ================================================================== */
section('P5/P6 右键吸管');
{
  ok(!!extract('onCanvasContextMenu'), 'main.js 定义 onCanvasContextMenu');
  ok(!!extract('sampleFillColor'), 'main.js 定义 sampleFillColor（双入口共用）');

  const item = mkItem('a', {
    fill: { tool: 'fill', color: '#C0392B', fills: { 2: '#abcdef' }, history: [], auto: mkAuto({ baseEdit: { 1: '#123456' } }) },
  });
  let lastErr = '';
  const stubs = {
    __item: item,
    __pick: { item: item, id: 2, uv: [0, 0] },
    editFillTarget: () => stubs.__item,
    fillToolActive: (it) => !!(it && it.fill && (it.fill.tool === 'fill' || it.fill.tool === 'eyedropper')),
    pickFillTarget: () => stubs.__pick,
    toastFillPickError: (code) => { lastErr = code; },
    handlers: {},
    NS: { ui: { toast: () => { } } },
    console: console,
  };
  stubs.handlers.onFillColor = (hex) => { item.fill.color = hex; };
  const ctx = makeVm(['onCanvasContextMenu', 'sampleFillColor', 'fillAutoBase', 'autoBaseFromHistory'], stubs);
  /* 真实 main.js 里这些方法都挂在 handlers 上，互相通过 handlers.x 调用；vm 里需要同样挂上 */
  stubs.handlers.sampleFillColor = vm.runInContext('sampleFillColor', ctx);
  const fire = () => vm.runInContext('onCanvasContextMenu({clientX:10,clientY:10,preventDefault(){globalThis.__p++}})', ctx);

  /* P5a/b 工具关闭 */
  item.fill.tool = 'off';
  item.fill.color = '#C0392B';
  ctx.__p = 0;
  fire();
  ok(ctx.__p === 0, 'P5a 工具关闭 -> 不 preventDefault');
  ok(item.fill.color === '#C0392B', 'P5b 工具关闭 -> 不写 fill.color');

  /* P5c 工具开启但取点失败 -> 也不 preventDefault */
  item.fill.tool = 'fill';
  stubs.__pick = { error: 'outside-pattern' };
  ctx.__p = 0;
  lastErr = '';
  fire();
  ok(ctx.__p === 0, 'P5c 取点失败 -> 不 preventDefault（不吞浏览器菜单）');
  ok(lastErr === 'outside-pattern', 'P5d 取点失败 -> 走吸管文案分支');

  /* P6 取色成功 */
  stubs.__pick = { item: item, id: 2, uv: [0, 0] };
  const fillsBefore = JSON.stringify(item.fill.fills);
  const histBefore = item.fill.history.length;
  item.fill.color = '#C0392B';
  ctx.__p = 0;
  fire();
  ok(ctx.__p === 1, 'P6a 取色成功 -> preventDefault');
  ok(item.fill.color === '#abcdef', 'P6b 取到该区已填色');
  ok(JSON.stringify(item.fill.fills) === fillsBefore, 'P6c fills 逐键不变');
  ok(item.fill.history.length === histBefore, 'P6d fill.history 不变');
  ok(item.fill.tool === 'fill', 'P6e 右键不改变工具态（临时吸管）');

  /* P6f 未填区域取 auto.baseEdit 基准色 */
  stubs.__pick = { item: item, id: 1, uv: [0, 0] };
  fire();
  ok(item.fill.color === '#123456', 'P6f 未填区域取自动配色基准色');
}

/* ================================================================== *
 * P9  左键吸管分支（必须在填色分支之前）
 * ================================================================== */
section('P9 左键吸管');
{
  ok(!!extract('onCanvasPick'), 'main.js 定义 onCanvasPick');
  const item = mkItem('a', { fill: { tool: 'eyedropper', color: '#C0392B', fills: { 3: '#0f0f0f' }, history: [], auto: null } });
  let fillPickCalls = 0, topCalls = 0;
  const stubs = {
    __item: item,
    state: { regionPickMode: false },
    editFillTarget: () => stubs.__item,
    pickFillTarget: () => ({ item, id: 3, uv: [0, 0] }),
    toastFillPickError: () => { },
    handlers: {
      onFillPick: () => { fillPickCalls++; },
      sampleFillColor: (t, id) => { item.fill.color = item.fill.fills[id]; },
      onFillColor: (hex) => { item.fill.color = hex; },
    },
    topPatternAt: () => { topCalls++; return null; },
    pickRegion: () => 0, selectRegion: () => { },
    NS: {
      ui: {
        toast: () => { }, updateLayerStack: () => { }, updateTransforms: () => { }, updateFill: () => { },
        showLayerParams: () => { },
      },
    },
    patternById: () => null,
    sync: () => { },
    console: console,
  };
  const ctx = makeVm(['onCanvasPick'], stubs);
  item.fill.color = '#C0392B';
  vm.runInContext('onCanvasPick({clientX:10,clientY:10})', ctx);
  ok(fillPickCalls === 0, 'P9a 吸管态左键不调用 onFillPick（没被当成填色）');
  ok(item.fill.color === '#0f0f0f', 'P9b 吸管态左键取到该区颜色');
  ok(item.fill.tool === 'eyedropper', 'P9c 取完保持在吸管态（可连续取色）');
  ok(topCalls === 0, 'P9d 吸管态左键不落到"选中图案"分支');
}

/* ================================================================== *
 * P10  onFillTool 三态切换
 * ================================================================== */
section('P10 onFillTool 三态');
{
  ok(!!extract('onFillTool'), 'main.js 定义 onFillTool');
  const item = mkItem('a');
  let setFillModeArg = 'unset';
  const stubs = {
    __item: item,
    editFillTarget: () => stubs.__item,
    applyPaint: () => { },
    NS: {
      renderer: { setFillMode: (v) => { setFillModeArg = v; } },
      ui: { toast: () => { }, updateFill: () => { } },
    },
    console: console,
  };
  const ctx = makeVm(['onFillTool'], stubs);
  const call = t => vm.runInContext('onFillTool(__t)', Object.assign(ctx, { __t: t }));

  call('eyedropper');
  ok(item.fill.tool === 'eyedropper', 'P10a off -> eyedropper');
  ok(setFillModeArg === false, 'P10b 吸管态不开启填色拾取门控');

  call('eyedropper');
  ok(item.fill.tool === 'off', 'P10c 再点吸管 -> off');

  call('fill');
  ok(item.fill.tool === 'fill' && setFillModeArg === true, 'P10d off -> fill（并开启拾取门控）');

  call('eyedropper');
  ok(item.fill.tool === 'eyedropper', 'P10e fill -> eyedropper（切换而非关闭）');
  ok(setFillModeArg === false, 'P10f 切到吸管后拾取门控关闭');

  call('fill');
  ok(item.fill.tool === 'fill' && setFillModeArg === true, 'P10g eyedropper -> fill');
}

/* ================================================================== *
 * P7  光标与接线（renderer.js）
 * ================================================================== */
section('P7 光标与接线');
{
  const renderer = fs.readFileSync(path.join(ROOT, 'js/renderer.js'), 'utf8');
  ok(/fillCursorMode/.test(renderer), 'renderer.js 有 fillCursorMode 状态');
  ok(/'copy'/.test(renderer), 'renderer.js 使用 copy 光标表示吸管');
  ok(/function setFillCursor\(/.test(renderer), 'renderer.js 定义 setFillCursor');
  ok(/setFillCursor,/.test(renderer), 'renderer.js 导出 setFillCursor');
  ok(/contextmenu/.test(renderer), 'renderer.js 监听 contextmenu');
  ok(/set onContextMenu\(/.test(renderer), 'renderer.js 导出 onContextMenu setter');
  ok(/NS\.renderer\.onContextMenu = handlers\.onCanvasContextMenu/.test(main), 'main.js 接线 onContextMenu');
  const upload = extract('uploadPatternTextures') || '';
  ok(/setFillCursor/.test(upload), 'main.js 在纹理上传处收口光标（uploadPatternTextures 内调 setFillCursor）');
}

/* ================================================================== *
 * S1/S2  手工改写主链路
 * ================================================================== */
section('S1/S2 手工改写主链路');
{
  ok(!!extract('onFillPickAt'), 'main.js 定义 onFillPickAt');
  const wrap = extract('onFillPick') || '';
  ok(/onFillPickAt\(p/.test(wrap) && wrap.length < 200, 'onFillPick 是 onFillPickAt 的薄封装');
  const fn = extract('onFillPickAt') || '';
  ok(!/t\.fill\.auto = null/.test(fn), 'S2a onFillPickAt 函数体内不再有 auto = null 赋值');

  const baseFills = { 1: '#111111', 2: '#222222', 3: '#333333', 4: '#444444' };
  const item = mkItem('a', {
    fill: { tool: 'fill', color: '#abcdef', fills: Object.assign({}, baseFills), history: [], auto: mkAuto() },
  });
  item.sdf = { res: 4 };
  let paintCalls = 0;
  let lastLabel = '';
  const stubs = {
    __item: item,
    editFillTarget: () => stubs.__item,
    pickFillTarget: () => ({ item: item, id: 2, uv: [0, 0] }),
    toastFillPickError: () => { },
    applyPaint: () => { paintCalls++; },
    withHistory: (label, f) => { lastLabel = label; f(); return true; },
    NS: { ui: { toast: () => { }, updateFill: () => { } }, colorize: sigStub },
    console: console,
  };
  const ctx = makeVm(['onFillPickAt', 'ensureBaseEdit', 'isAutoBase', 'fillAutoBase',
    'fillAutoEditedIds', 'autoBaseFromHistory', 'fillHistoryPush', 'fillHistoryPop',
    'fillSigMatches', 'regionKindLabel'], stubs);

  vm.runInContext('onFillPickAt({clientX:10,clientY:10}, {})', ctx);
  const f = item.fill.fills;
  ok(f[2] === '#abcdef', 'S1a 目标区域写入新色');
  ok(f[1] === baseFills[1] && f[3] === baseFills[3] && f[4] === baseFills[4], 'S1b 邻块逐键不变');
  ok(Object.keys(f).length === 4, 'S1c 键数不变');
  ok(item.fill.auto !== null, 'S2b 手改后 auto 保留');
  ok(item.fill.auto.baseEdit && item.fill.auto.baseEdit[2] === '#222222', 'S2c baseEdit 记录的是配色原样');
  ok(item.fill.history.length === 1 && item.fill.history[0].autoBefore === true, 'S2d history 记一条且 autoBefore=true');
  ok(paintCalls === 1, 'S1d 触发一次重绘上传');
  ok(lastLabel === '填色 · 区域 2', 'S1e 历史标签逐区域唯一（含区域 id）');

  /* S2e 幂等：同色再点不写、不记历史 */
  const hBefore = item.fill.history.length;
  vm.runInContext('onFillPickAt({clientX:10,clientY:10}, {})', ctx);
  ok(item.fill.history.length === hBefore, 'S2e 同色重复点击不产生新历史');
}

/* ================================================================== *
 * M13 同一会话反复配色：基准必须取"当前 fills"，不能被上一轮历史推断污染
 * ================================================================== */
section('M13 反复配色后的基准');
{
  const ctx = makeVm(['ensureBaseEdit', 'autoBaseFromHistory', 'fillSigMatches', 'fillAutoBase'],
    { NS: { colorize: sigStub } });
  /* 第二轮配色刚铺完：fills 是新的颜色，但历史里仍留有第一轮的 autoBefore 条目 */
  const it = mkItem('a', {
    fill: {
      tool: 'off', color: '#C0392B',
      fills: { 1: '#111111', 2: '#222222' },
      history: [
        { id: 1, prev: '#aaaaaa', next: '#111111', label: '第一轮', autoBefore: true },
        { id: 2, prev: '#bbbbbb', next: '#222222', label: '第一轮', autoBefore: true },
      ],
      auto: mkAuto(),
    },
  });
  const base = vm.runInContext('ensureBaseEdit(__it)', Object.assign(ctx, { __it: it }));
  ok(base && base[1] === '#111111' && base[2] === '#222222',
    'M13 基准 = 当前 fills（而不是历史推断的上一轮颜色）');
  ok(base && base[1] !== '#aaaaaa', 'M13b 未被上一轮 autoBefore 的 prev 污染');
  /* 旧档迁移：fills 与历史推断一致时采用历史推断（等价，不改变行为）。
   * 注意 mkItem 的 svgSig = 'sig-' + id，sig 必须与之一致，否则 ensureBaseEdit 会按"sig 失配"处置 */
  const it2 = mkItem('a', {
    fill: {
      tool: 'off', color: '#C0392B',
      fills: { 1: '#111111' },
      history: [{ id: 1, prev: '#111111', next: '#111111', label: '旧档', autoBefore: true }],
      auto: mkAuto(),
    },
  });
  const b2 = vm.runInContext('ensureBaseEdit(__it)', Object.assign(ctx, { __it: it2 }));
  ok(b2 && b2[1] === '#111111', 'M13c 旧档（一致时）仍可迁移');
}

/* ================================================================== *
 * S4 全部还原后不应再有"手工改"（回归：还原时基准必须重置为已还原的 fills）
 * ================================================================== */
section('S4 全部还原');
{
  const item = mkItem('a', {
    fill: {
      tool: 'off', color: '#C0392B',
      fills: { 1: '#aaaaaa', 2: '#bbbbbb', 3: '#cccccc' },
      history: [{ id: 1, prev: '#111111', next: '#aaaaaa', label: 'x', autoBefore: true }],
      auto: mkAuto({ baseEdit: { 1: '#111111', 2: '#bbbbbb', 3: '#cccccc' } }),
    },
  });
  const stubs = {
    __item: item,
    editFillTarget: () => stubs.__item,
    withHistory: (label, f) => { f(); return true; },
    applyPaint: () => { },
    NS: { ui: { toast: () => { } }, colorize: sigStub },
    console: console,
  };
  const ctx = makeVm(['onFillRevertToAuto', 'fillAutoEditedIds', 'fillAutoBase',
    'autoBaseFromHistory', 'fillSigMatches'], stubs);
  ctx.item = item;

  const before = vm.runInContext('fillAutoEditedIds(item).length', ctx);
  ok(before === 1, 'S4a 还原前有 1 处手工改动（实际 ' + before + '）');

  vm.runInContext('onFillRevertToAuto(null)', ctx);
  ok(item.fill.fills[1] === '#111111', 'S4b fills 退回基准色');
  const after = vm.runInContext('fillAutoEditedIds(item).length', ctx);
  ok(after === 0, 'S4c 还原后手工改动数归零（实际 ' + after + '）—— 基准被重置为已还原的 fills');
  ok(item.fill.auto !== null, 'S4d 还原后 auto 保留');
}
/* ================================================================== *
 * P11 真实点击路径：切到「填色」页签后，左键必须能填色
 *     回归：regionPickMode 在填色页签下恒为 true（main.js onPatternPanelTab），
 *     曾把工具分支整个遮蔽 → 点任何区域都走「区域拾取」→ toast「已清空选择」。
 * ================================================================== */
section('P11 填色页签下的真实点击');
{
  ok(!!extract('onCanvasPick'), 'main.js 定义 onCanvasPick');

  function mkFace(id, tool) {
    return mkItem(id, {
      fill: { tool: tool || 'off', color: '#00a86b', fills: {}, history: [], auto: null },
      sdf: { res: 4 },
    });
  }

  /* 场景：图案项浮窗 + 填色页签（regionPickMode=true）+ 指定工具态 */
  function runPick(tool) {
    const item = mkFace('a', tool);
    const toasts = [];
    const fillsBefore = JSON.stringify(item.fill.fills);
    let picked = 0;
    const stubs = {
      __item: item,
      state: {
        regionPickMode: true, paramsLayerId: 'a', patternPanel: { tab: 'fill' },
        activePatternId: 'a', patternEditTarget: 'item', editPatternId: 'a', layerMode: 'pattern',
      },
      editFillTarget: () => stubs.__item,
      pickFillTarget: () => ({ item: item, id: 1, uv: [0, 0] }),
      pickRegion: () => 0,
      selectRegion: () => { },
      toastFillPickError: () => { },
      activePattern: () => item,
      topPatternAt: () => null,
      sync: () => { },
      patternById: () => item,
      handlers: {
        onFillPick: () => { picked++; item.fill.fills[1] = item.fill.color; },
        onFillPickAt: () => { picked++; item.fill.fills[1] = item.fill.color; },
        sampleFillColor: () => { toasts.push('sampled'); },
      },
      NS: {
        ui: {
          toast: (m) => toasts.push(m), updateLayerStack: () => { }, updateTransforms: () => { },
          updateFill: () => { }, showLayerParams: () => { },
        },
      },
      console: console,
    };
    const ctx = makeVm(['onCanvasPick'], stubs);
    vm.runInContext('onCanvasPick({clientX:10,clientY:10})', ctx);
    return { picked, toasts, fillsChanged: JSON.stringify(item.fill.fills) !== fillsBefore };
  }

  /* P11a–c 核心回归：填色页签 + 填色工具 → 必须填色，绝不能变成"已清空选择" */
  const a = runPick('fill');
  ok(a.picked === 1, 'P11a 填色页签下左键走填色分支（onFillPick 调用 ' + a.picked + ' 次）');
  ok(a.fillsChanged === true, 'P11b 填色页签下左键确实写入 fills');
  ok(!a.toasts.some(t => String(t).indexOf('已清空选择') >= 0),
    'P11c 不再弹出「已清空选择」（toast: ' + JSON.stringify(a.toasts) + '）');

  /* P11d 吸管在填色页签下同样优先于区域拾取 */
  const b = runPick('eyedropper');
  ok(b.toasts.indexOf('sampled') >= 0 && b.fillsChanged === false,
    'P11d 吸管态在填色页签下优先生效且不写 fills');

  /* P11e–f 工具关闭时仍保持区域拾取（不破坏既有功能） */
  const c2 = runPick('off');
  ok(c2.picked === 0, 'P11e 工具关闭时区域拾取仍生效（不误填色）');
  ok(c2.toasts.some(t => String(t).indexOf('已清空选择') >= 0),
    'P11f 工具关闭时点空白仍是「已清空选择」（既有行为保留）');
}

console.log('\n' + (fail === 0 ? 'PASS' : 'FAIL') + '  ' + pass + '/' + (pass + fail) + ' passed');
process.exit(fail ? 1 : 0);
