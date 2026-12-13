/*!
 * test-layer-frame.cjs — 图层缩略图取景几何（js/layer-frame.js）无浏览器自测
 * 覆盖：boxAabb / circleAabb / unionExtent / boxVisible / boxSettled / frameRect
 * 核心目的：锁死「缩略图取景 == 画布取景」的等价性，任何一侧改了公式都必须同步改另一侧。
 * 运行：node test-layer-frame.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'text-extent.js'), 'utf8'));
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'layer-frame.js'), 'utf8'));
const NS = global.window.Badge;
const LF = NS && NS.layerFrame;
const E = NS && NS.textExtent;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const nearExt = (a, b, eps = 1e-9) => Array.isArray(a) && Array.isArray(b) && a.length === 4 &&
  a.every((v, i) => near(v, b[i], eps));

if (!LF) { console.error('FAIL: NS.layerFrame 未导出'); process.exit(1); }
if (!E) { console.error('FAIL: NS.textExtent 未导出'); process.exit(1); }

/* ============ 对照实现：与 js/renderer.js extentOf 逐式一致 ============ */
function extentOfRef(t, radiusUv) {
  const rad = (t.rotation || 0) * Math.PI / 180;
  const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
  const offX = t.x / 2048, offY = t.y / 2048;
  const r = (radiusUv != null ? radiusUv : 0.5) * t.scale;
  const hx = r * c + r * s;
  const hy = r * s + r * c;
  return [0.5 + offX - hx, 0.5 + offY - hy, 0.5 + offX + hx, 0.5 + offY + hy];
}

/* ============ T-1 boxAabb ↔ textExtent.boxRect ============ */
const box = over => Object.assign({ id: 'b1', z: 0, visible: true, rotation: 0, rect: { x: 0.4, y: 0.44, w: 0.2, h: 0.12 } }, over || {});
{
  const a = LF.boxAabb(box());
  ok(nearExt(a, [0.4, 0.44, 0.6, 0.56]), 'T-1 无旋转 → 等于 rect');
  const r = E.boxRect(box());
  ok(nearExt(a, [r.x0, r.y0, r.x1, r.y1]), 'T-1 与 textExtent.boxRect 一致');
  const sq = box({ rect: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 }, rotation: 45 });
  const a2 = LF.boxAabb(sq), r2 = E.boxRect(sq);
  ok(nearExt(a2, [r2.x0, r2.y0, r2.x1, r2.y1], 1e-12), 'T-1 旋转 45° 与对照一致');
  const r90 = box({ rotation: 90 });
  const a3 = LF.boxAabb(r90), r3 = E.boxRect(r90);
  ok(nearExt(a3, [r3.x0, r3.y0, r3.x1, r3.y1], 1e-12), 'T-1 旋转 90° 与对照一致');
  ok(near(LF.boxAabb(box({ rotation: 90 }))[2] - LF.boxAabb(box({ rotation: 90 }))[0], 0.12), 'T-1 旋转 90° 宽高互换');
  ok(LF.boxAabb(null) === null, 'T-1 null → null');
  ok(LF.boxAabb(box({ rect: { x: 0, y: 0, w: 0, h: 0.1 } })) === null, 'T-1 零宽 → null');
  ok(LF.boxAabb(box({ rotation: -90 })) !== null, 'T-1 负角度合法');
}

/* ============ T-2 circleAabb ↔ renderer.extentOf ============ */
{
  /* radiusUv = 0 是合法值，不能被 falsy 判空回落到 0.5 */
  const z = { x: 0, y: 0, scale: 1, rotation: 0 };
  ok(nearExt(LF.circleAabb(z, 0), [0.5, 0.5, 0.5, 0.5]), 'T-2 radiusUv=0 不被当作缺省');
  ok(nearExt(LF.circleAabb(z), [0, 0, 1, 1]), 'T-2 radiusUv 缺省 = 0.5');
  /* scale = 0 原样使用（不回落 1） */
  ok(near(LF.circleAabb({ x: 0, y: 0, scale: 0, rotation: 0 }, 0.5)[2], 0.5), 'T-2 scale=0 不回落到 1');
  /* 100 组随机参数与对照实现一致 */
  let worst = 0;
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let i = 0; i < 100; i++) {
    const t = {
      x: (rnd() - 0.5) * 4096, y: (rnd() - 0.5) * 4096,
      scale: 0.1 + rnd() * 3.9, rotation: (rnd() - 0.5) * 720,
    };
    const r = 0.05 + rnd() * 0.45;
    const a = LF.circleAabb(t, r), b = extentOfRef(t, r);
    for (let k = 0; k < 4; k++) worst = Math.max(worst, Math.abs(a[k] - b[k]));
  }
  ok(worst <= 1e-12, 'T-2 100 组随机参数与 extentOf 同式（最大误差 ' + worst + '）');
  const rot45 = LF.circleAabb({ x: 0, y: 0, scale: 1, rotation: 45 }, 0.5);
  ok(near(rot45[2] - rot45[0], Math.SQRT2, 1e-12), 'T-2 45° 时半边长 = √2·r（AABB 会胀，不能拿来当框尺寸）');
}

/* ============ T-3 unionExtent ============ */
{
  ok(LF.unionExtent([]) === null, 'T-3 空 → null');
  ok(LF.unionExtent([null, undefined]) === null, 'T-3 全 null → null');
  ok(nearExt(LF.unionExtent([[0.1, 0.1, 0.2, 0.2], null, [0.3, 0, 0.4, 0.1]]), [0.1, 0, 0.4, 0.2]), 'T-3 并集');
  ok(nearExt(LF.unionExtent([[0.4, 0.4, 0.4, 0.5]]), [0.4, 0.4, 0.4, 0.5]), 'T-3 退化项仍参与');
  ok(LF.unionExtent([[0, 0, NaN, 1]]) === null, 'T-3 非法项丢弃');
  ok(LF.unionExtent('x') === null, 'T-3 非数组入参安全');
}

/* ============ T-4 boxVisible ============ */
{
  ok(LF.boxVisible(box()) === true, 'T-4 普通框可见');
  ok(LF.boxVisible(box({ visible: false })) === false, 'T-4 visible:false 不可见');
  ok(LF.boxVisible(box({ locked: true })) === true, 'T-4 锁定框仍然可见（画布上可点选）');
  ok(LF.boxVisible(box({ visible: undefined })) === true, 'T-4 visible:undefined 视为可见');
  ok(LF.boxVisible(null) === false, 'T-4 null → false');
}

/* ============ T-5 boxSettled ============ */
{
  const bm = { pixels: new Uint8ClampedArray(4), w: 10, h: 10 };
  ok(LF.boxSettled(box(), null, { res: 1024 }) === false, 'T-5 无位图 → 未 settled');
  ok(LF.boxSettled(box(), bm, { res: 1024 }) === false, 'T-5 默认 box（rect 比内容大）→ 未 settled');
  ok(LF.boxSettled(box({ fit: 'fixed' }), bm, { res: 1024 }) === true, 'T-5 fit:fixed → 直接 settled');

  /* 单字：rect 与内容包围盒相符 → settled */
  const one = box({
    content: '徽', fontSize: 96, lineHeight: 1.2, letterSpacing: 0,
    rect: { x: 0.4, y: 0.44, w: 96 * 0.62 / 2048, h: 1.2 * 96 / 2048 },
  });
  ok(LF.boxSettled(one, bm, { res: 1024 }) === true, 'T-5 内容与 rect 相符 → settled');

  /* 长句 → 单字：rect 已经是新的小的，但位图是旧的大图 —— 这里判定的是 rect 与内容是否相符，
   * 由于内容变短、rect 尚未被 layoutBox 改写（还是大的）→ 必须判未 settled */
  const stale = box({ content: '徽', fontSize: 96, rect: { x: 0.2, y: 0.4, w: 0.6, h: 0.12 } });
  ok(LF.boxSettled(stale, bm, { res: 1024 }) === false, 'T-5 长→短（rect 仍是旧大框）→ 未 settled');

  /* 多行 */
  const multi = box({
    content: '甲\n乙', fontSize: 60, lineHeight: 1.2,
    rect: { x: 0.4, y: 0.3, w: 60 * 0.62 / 2048, h: 2 * 1.2 * 60 / 2048 },
  });
  ok(LF.boxSettled(multi, bm, { res: 1024 }) === true, 'T-5 两行内容与 rect 相符 → settled');

  /* 描边外扩超过 rect → 未 settled */
  const strokeBig = box({
    content: '徽', fontSize: 96, stroke: { width: 24 },
    rect: { x: 0.4, y: 0.44, w: 96 * 0.62 / 2048, h: 1.2 * 96 / 2048 },
  });
  ok(LF.boxSettled(strokeBig, bm, { res: 1024 }) === false, 'T-5 描边外扩超出 rect → 未 settled');

  /* 容差随 res 变化：res 越小容差越大 */
  ok(LF.DEFAULTS.settleTolerancePx === 2, 'T-5 容差常量 = 2px');
}

/* ============ T-6 frameRect 六条规则 ============ */
{
  const sdf = { res: 1024, badgeRadiusPx: 420 };
  const T0 = { x: 0, y: 0, scale: 1, rotation: 0 };
  const ctx = { worldTransform: item => item.transform };
  const mkState = over => Object.assign({
    layerMode: 'group',
    patternEditTarget: 'group',
    activePatternId: 'p1',
    patternItems: [{ id: 'p1', visible: true, transform: { x: 0, y: 0, scale: 1, rotation: 0 }, sdf }],
    textLayers: [],
    baseTransform: T0,
  }, over || {});
  const rs = over => Object.assign({
    patternSlots: [{ sdf, visible: true }],
    baseSdf: null, baseEnabled: false, baseVisible: false, patternVisible: true, textVisible: true,
  }, over || {});

  ok(nearExt(LF.frameRect(mkState({ layerMode: 'text' }), rs(), ctx), [0, 0, 1, 1]), 'T-6 文本层恒定 [0,0,1,1]');
  ok(nearExt(LF.frameRect(null, rs(), ctx), [0, 0, 1, 1]), 'T-6 无 state → [0,0,1,1]');
  ok(nearExt(LF.frameRect(mkState({ layerMode: 'base' }), rs(), ctx), [0, 0, 1, 1]), 'T-6 底板层无 SDF → [0,0,1,1]');

  const baseState = mkState({ layerMode: 'base' });
  const baseRs = rs({ baseSdf: sdf, baseEnabled: true, baseVisible: true });
  ok(nearExt(LF.frameRect(baseState, baseRs, ctx), extentOfRef(T0, 420 / 1024)),
    'T-6 底板层 = extentOf(baseTransform, badgeRadiusPx/res)');

  const patState = mkState({ layerMode: 'pattern', patternEditTarget: 'group' });
  ok(nearExt(LF.frameRect(patState, rs(), ctx), [0, 0, 1, 1]), 'T-6 图案整体态 radius 0.5 → 满画布');
  const zoomed = mkState({
    layerMode: 'pattern', patternEditTarget: 'group',
    patternItems: [{ id: 'p1', visible: true, transform: { x: 0, y: 0, scale: 0.5, rotation: 0 }, sdf }],
  });
  ok(nearExt(LF.frameRect(zoomed, rs(), ctx), [0.25, 0.25, 0.75, 0.75]), 'T-6 图案整体态随整体缩放收缩');
  ok(nearExt(LF.frameRect(patState, rs({ baseSdf: sdf, baseEnabled: true, baseVisible: true }), ctx), [0, 0, 1, 1]),
    'T-6 图案整体态**不含**底板');

  /* 隐藏的图案项不参与取景 */
  const withHidden = mkState({
    layerMode: 'pattern', patternEditTarget: 'group',
    patternItems: [
      { id: 'p1', visible: false, transform: { x: 0, y: 0, scale: 1, rotation: 0 }, sdf },
    ],
    activePatternId: 'p1',
  });
  ok(nearExt(LF.frameRect(withHidden, rs({ patternSlots: [{ sdf, visible: false }] }), ctx), [0, 0, 1, 1]),
    'T-6 隐藏图案项不计入取景');

  /* 未生成 SDF 的图案项不参与取景 */
  const noSdf = mkState({
    patternItems: [{ id: 'p1', visible: true, transform: { x: 0, y: 0, scale: 1, rotation: 0 }, sdf: null }],
  });
  ok(nearExt(LF.frameRect(noSdf, rs({ patternSlots: [{ sdf: null, visible: true }] }), ctx), [0, 0, 1, 1]),
    'T-6 无 SDF 图案项不计入取景');

  /* 图案单项：只取当前项（半径 = badgeRadiusPx/res，与虚线框/缩放同一口径） */
  const itemState = mkState({
    layerMode: 'pattern', patternEditTarget: 'item', activePatternId: 'p1',
    patternItems: [
      { id: 'p1', visible: true, transform: { x: 0, y: 0, scale: 0.5, rotation: 0 }, sdf },
      { id: 'p2', visible: true, transform: { x: 512, y: 0, scale: 1, rotation: 0 }, sdf },
    ],
  });
  const rr = 420 / 1024;
  ok(nearExt(LF.frameRect(itemState, rs(), ctx), extentOfRef({ x: 0, y: 0, scale: 0.5, rotation: 0 }, rr)),
    'T-6 图案单项只取当前项');
  ok(nearExt(LF.frameRect(itemState, rs(), ctx), LF.circleAabb({ x: 0, y: 0, scale: 0.5, rotation: 0 }, rr), 1e-12),
    'T-6 图案单项与 circleAabb 同式');
  const dangling = mkState({ layerMode: 'pattern', patternEditTarget: 'item', activePatternId: 'nope' });
  ok(nearExt(LF.frameRect(dangling, rs(), ctx), extentOfRef(T0, rr)),
    'T-6 单项态选中悬空 → 回落到数组末项（与 main.activePattern 同式）');
  ok(nearExt(LF.frameRect(mkState({ patternItems: [], activePatternId: 'x' }), rs({ patternSlots: [] }), ctx), [0, 0, 1, 1]),
    'T-6 无图案 → [0,0,1,1]');

  /* 整体层：图案 ∪ 底板 ∪ 文本 */
  const grpState = mkState({
    layerMode: 'group',
    textLayers: [{ id: 't1', visible: true, boxes: [box({ rect: { x: -0.2, y: 0.4, w: 0.1, h: 0.1 } })] }],
  });
  ok(nearExt(LF.frameRect(grpState, rs(), ctx), [-0.2, 0, 1, 1]), 'T-6 整体层并入画布外文本');
  ok(nearExt(LF.frameRect(grpState, rs({ baseSdf: sdf, baseEnabled: true, baseVisible: true }), ctx),
    LF.unionExtent([extentOfRef(T0, 420 / 1024), [0, 0, 1, 1], [-0.2, 0.4, -0.1, 0.5]])), 'T-6 整体层 = 图案 ∪ 底板 ∪ 文本');

  /* 隐藏文本层不并入 */
  const hidText = mkState({
    layerMode: 'group',
    textLayers: [{ id: 't1', visible: false, boxes: [box({ rect: { x: -0.4, y: 0.4, w: 0.1, h: 0.1 } })] }],
  });
  ok(nearExt(LF.frameRect(hidText, rs(), ctx), [0, 0, 1, 1]), 'T-6 隐藏文本层不并入取景');

  ok(typeof LF.isFullCanvas([0, 0, 1, 1]) === 'boolean' && LF.isFullCanvas([0, 0, 1, 1]) === true, 'T-6 isFullCanvas 判定满画布');
  ok(LF.isFullCanvas([0.1, 0, 1, 1]) === false, 'T-6 isFullCanvas 判定非满画布');
}

/* ============ T-7 与 main.layerExtent 同式（用与 main 相同的骨架复算） ============ */
{
  /* main.layerExtent 的骨架：patternStackExtent ∪ base ∪ text，各段公式即上面已对照过的 extentOf/boxAabb。
   * 这里再算一次"骨架级"的组合，防止取景盒的并集顺序或边界处理与 main 漂移。 */
  const sdf = { res: 1024, badgeRadiusPx: 420 };
  const ctx = { worldTransform: it => it.transform };
  const st = {
    layerMode: 'group', patternEditTarget: 'group', activePatternId: 'p1',
    patternItems: [{ id: 'p1', visible: true, transform: { x: 128, y: -64, scale: 1.3, rotation: 17 }, sdf }],
    textLayers: [{ id: 't1', visible: true, boxes: [box({ rect: { x: 0.7, y: 0.7, w: 0.2, h: 0.1 }, rotation: 12 })] }],
    baseTransform: { x: -32, y: 48, scale: 0.9, rotation: -8 },
  };
  const r = { patternSlots: [{ sdf, visible: true }], baseSdf: sdf, baseEnabled: true, baseVisible: true };
  const ps = extentOfRef(st.patternItems[0].transform, 0.5);
  const bs = extentOfRef(st.baseTransform, 420 / 1024);
  const ts = E.boxRect(st.textLayers[0].boxes[0]);
  const expect = LF.unionExtent([ps, bs, [ts.x0, ts.y0, ts.x1, ts.y1]]);
  ok(nearExt(LF.frameRect(st, r, ctx), expect, 1e-12), 'T-7 整体层与 main.layerExtent 骨架同式');
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
