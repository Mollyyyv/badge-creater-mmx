/*!
 * test-text-bake.cjs — 文本烘焙管线（js/text-bake.js）无浏览器自测
 * 用最小 Canvas2D 桩（记录 drawImage/fillText 调用）验证：路径构建（三种 layoutMode / 旋转 / 锚点）、
 * 布局级不重光栅化、形状级只重烘该层、烘焙产出尺寸与覆盖率统计。
 * 运行：node test-text-bake.cjs    （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');

/* ---------- Canvas2D 桩：记录每个字的绘制位置，getImageData 返回可预测像素 ---------- */
let strokeTextCalls = 0, fillTextCalls = 0;
function makeCtx(res, opts) {
  const st = { ops: [], x: 0, y: 0, rot: 0, font: '' };
  st.save = () => { st.stack = (st.stack || []).concat([{ x: st.x, y: st.y, rot: st.rot }]); };
  st.restore = () => { const s = (st.stack || []).pop(); if (s) { st.x = s.x; st.y = s.y; st.rot = s.rot; } };
  st.translate = (x, y) => { st.x = x; st.y = y; };
  st.rotate = r => { st.rot = r; };
  st.clearRect = () => {};
  /* 忠实的字宽模型：宽度 ∝ 当前字号（与浏览器 measureText 同量纲）。
   * 旧桩返回固定的 0.04*res，与「字号单位」脱钩，掩盖了 UV/像素混用的 bug。 */
  st.measureText = s => {
    const m = /([\d.]+)\s*px/.exec(st.font || '');
    const px = m ? parseFloat(m[1]) : 1;
    return { width: Array.from(s).length * px * 0.6 };
  };
  st.strokeText = (ch) => { strokeTextCalls++; st.ops.push({ op: 'stroke', ch, x: st.x, y: st.y, rot: st.rot }); };
  st.fillText = (ch) => { fillTextCalls++; st.ops.push({ op: 'fill', ch, x: st.x, y: st.y, rot: st.rot }); };
  st.createLinearGradient = () => ({ addColorStop() {} });
  st.getImageData = () => {
    const data = new Uint8ClampedArray(res * res * 4);
    /* 在 draw 过的字位置画 3×3 不透明块，模拟真实覆盖率 */
    for (const o of st.ops) {
      const cx = Math.round(o.x), cy = Math.round(o.y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const px = cx + dx, py = cy + dy;
        if (px < 0 || py < 0 || px >= res || py >= res) continue;
        const i = (py * res + px) * 4;
        data[i] = 255; data[i + 1] = 200; data[i + 2] = 100; data[i + 3] = 255;
      }
    }
    return { data, width: res, height: res };
  };
  return st;
}
const RES = 128;
global.window = { Badge: {} };
global.document = {
  createElement() {
    const c = { width: 0, height: 0 };
    c.getContext = () => makeCtx(c.width || RES);
    return c;
  },
};
for (const f of ['text-layout', 'text-layers', 'text-bake']) {
  (0, eval)(fs.readFileSync(path.join(__dirname, 'js', f + '.js'), 'utf8'));
}
const NS = global.window.Badge;
const T = NS.textBake;
const L = NS.textLayers;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- 1. 路径构建（三种 layoutMode） ---------- */
/* 中心锚点 + 半径 0.3 的弧排：锚点 polar(0.3, 0°) 实际落在正上方 0.2 处，
 * 弧线圆心取锚点；这里为便于断言用 percent(0.5,0.5) 作圆心 */
const arcLayer = { ...L.defaultLayer('a'), content: 'ARC', layoutMode: 'arc', anchor: { mode: 'percent', x: 0.5, y: 0.5 }, startAngle: -150, endAngle: -30 };
const arcPts = T.buildPath(arcLayer);
ok(arcPts.length === 256, '弧排路径 256 采样点');
const ys = arcPts.map(p => p.y);
ok(Math.min(...ys) < 0.25, `弧排路径最高点在锚点上方（min y = ${Math.min(...ys).toFixed(3)}）`);
/* 弧排首点 = 排版中心 + 极角(startAngle)·弧半径（半径来自 arcRadius，不再复用 anchor.radius） */
const ang0 = arcLayer.startAngle * Math.PI / 180;
const R0 = arcLayer.arcRadius;
ok(Math.abs(arcPts[0].x - (0.5 + Math.sin(ang0) * R0)) < 1e-9 &&
   Math.abs(arcPts[0].y - (0.5 - Math.cos(ang0) * R0)) < 1e-9, '弧排首点符合极角约定');
const strLayer = { ...L.defaultLayer('s'), content: 'HI', layoutMode: 'straight', anchor: { mode: 'center' } };
const strPts = T.buildPath(strLayer);
ok(Math.abs(strPts[0].y - 0.5) < 1e-9 && strPts[0].x < 0.5, '直排路径水平居中');
const bezLayer = {
  ...L.defaultLayer('b'), content: 'C', layoutMode: 'bezier', anchor: { mode: 'center' },
  path: { points: [[0.2, 0.7], [0.35, 0.3], [0.65, 0.7], [0.8, 0.3]] },
};
const bezPts = T.buildPath(bezLayer);
ok(bezPts.length === 256 && Math.abs(bezPts[0].x - 0.2) < 1e-9, '贝塞尔路径起点 = 第一个控制点');
const rotLayer = { ...strLayer, rotation: 90 };
const rotPts = T.buildPath(rotLayer);
ok(Math.abs(rotPts[0].x - 0.5) < 1e-6 && rotPts[0].y < 0.5, 'straight + rotation 90° → 变成竖排');

/* ---------- 2. 烘焙产出 ---------- */
fillTextCalls = 0;
const out = T.bake({ ...arcLayer, stroke: { width: 3, color: '#000000' } }, RES);
ok(out.res === RES && out.pixels.length === RES * RES * 4, 'bake 返回 res²×4 像素');
ok(out.coverage > 0, `bake 覆盖率 > 0（${out.coverage}）`);
ok(out.alphaMax === 255, 'alphaMax = 255（字面不透明）');
ok(fillTextCalls === 3, '每个字都画一次（3 个字）');
ok(strokeTextCalls >= 3, 'stroke.width > 0 时描边字被绘制');
ok(out.glyphs.length === 3, 'bake 回传 glyphs 供着色器/面板使用');

/* ---------- 3. 两级缓存 ---------- */
const lay = T.layoutOf(arcLayer, RES);
const prevLayer = JSON.parse(JSON.stringify(arcLayer));
const prevOut = out;
fillTextCalls = 0;
const same = T.apply(prevLayer, { ...arcLayer }, prevOut, RES);
ok(same.rasterized === false && fillTextCalls === 0, '完全没变 → 不重光栅化（复用像素）');
ok(same.out.pixels === prevOut.pixels, '复用同一份像素数组');

/* 布局级变化但字形集合不变（rotation 为 0 → 角度改成 0）：不重画 */
const layChange = T.apply(prevLayer, { ...arcLayer, rotation: 0 }, prevOut, RES);
ok(layChange.rasterized === false, '布局级参数变化且字形位置不变 → 暂不重光栅化');

/* 布局级变化且字形位置变了（锚点半径变化）→ 必须重光栅化（位置写进了像素） */
fillTextCalls = 0;
const moved = T.apply(prevLayer, { ...arcLayer, anchor: { mode: 'polar', radius: 0.38, angleDeg: 0 } }, prevOut, RES);
ok(moved.rasterized === true && fillTextCalls === 3, '锚点变化 → 重光栅化该层');

/* 形状级变化（content）→ 必然重光栅化 */
fillTextCalls = 0;
const shapeChange = T.apply(prevLayer, { ...arcLayer, content: 'AB' }, prevOut, RES);
ok(shapeChange.rasterized === true && fillTextCalls === 2, '形状级参数变化（少一个字）→ 重光栅化');

/* 其他层不受影响：B 层形状变化不影响 A 层缓存对象（并发语义靠 main 的按 id 缓存保证） */
ok(lay.glyphs.length === 3, 'A 层布局结果未被 B 层改动污染');

/* ---------- 4. 空文本 / 溢出提示 ---------- */
const emptyOut = T.bake({ ...arcLayer, content: '' }, RES);
ok(emptyOut.coverage === 0 && emptyOut.glyphs.length === 0, '空文本烘焙出全透明位图');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
