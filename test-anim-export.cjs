/*!
 * test-anim-export.cjs — 光照动画帧参数（F5）+ 缩略图按材质着色（F6）的纯函数契约
 * 运行：node test-anim-export.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

global.window = { Badge: {} };
for (const f of ['lighting', 'materials', 'text-shadow', 'anim-export', 'layer-thumb']) {
  (0, eval)(fs.readFileSync(path.join(ROOT, 'js', f + '.js'), 'utf8'));
}
const NS = global.window.Badge;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
const near = (a, b, eps) => Math.abs(a - b) <= (eps == null ? 1e-6 : eps);

/* ---------- 1. anim-export 帧参数 ---------- */
const A = NS.animExport;
ok(!!A && typeof A.frameParams === 'function', 'anim-export.js 导出 frameParams');
const p0 = A.frameParams(0, 24, 3, 36);
ok(near(p0.time, 0), '第 0 帧 uTime = 0');
ok(near(p0.azimuth, 0), '第 0 帧光方位 = 0°（从正上方开始）');
const p6 = A.frameParams(6, 24, 3, 36);
ok(near(p6.time, 6 / 24), '第 k 帧 uTime = k/fps');
ok(near(p6.azimuth, 9), '第 6 帧光方位 = 6/24×36×…（方位 = k/fps×speed）');
const pLast = A.frameParams(71, 24, 3, 36);
ok(pLast.time < 3, '末帧时间 < 时长（3s 共 72 帧）');
ok(A.frameCount(24, 3) === 72, 'frameCount(24,3) = 72');
ok(A.frameCount(24, 3.5) === 84, 'frameCount 对非整数时长取整向上（24×3.5=84）');
ok(A.frameCount(30, 10) === 300, 'frameCount 上限 300（30fps×10s）');

/* 方位 → 指针（半径 = 1 - 仰角/90） */
const pt = A.azimuthToPointer(90, 0);
ok(near(pt.px, 1, 1e-9) && near(pt.py, 0, 1e-9), '方位 90°/仰角 0° → 指针 (1,0)');
const pt2 = A.azimuthToPointer(0, 60);
ok(near(pt2.px, 0, 1e-9) && near(pt2.py, -(1 - 60 / 90), 1e-9), '方位 0°/仰角 60° → 指针 (0,-1/3)');
const pt3 = A.azimuthToPointer(180, 0);
ok(near(pt3.py, 1, 1e-9), '方位 180° → 指针朝下');

/* ---------- 2. 缩略图颜色（F6） ---------- */
const TH = NS.layerThumb;
ok(!!TH && typeof TH.materialColor === 'function', 'layer-thumb.js 导出 materialColor');
const M = NS.materials;
const c0 = TH.materialColor({ material: 0 }, { matKey: 'copper' });
ok(c0 === '#' + M.PRESETS.copper.baseColor.map(v => v.toString(16).padStart(2, '0')).join(''), '材质 0 → 跟随全局（copper 基色）');
const c3 = TH.materialColor({ material: 3 }, { matKey: 'copper' });
ok(c3 === '#' + M.PRESETS.gold.baseColor.map(v => v.toString(16).padStart(2, '0')).join(''), '材质 3 → 金基色');
const c7 = TH.materialColor({ material: 7, fill: { type: 'solid', color: '#123456' } }, {});
ok(c7 === '#123456', '平涂 7 → 填充色');
const cBad = TH.materialColor({ material: 99 }, { matKey: 'silver' });
ok(cBad === '#' + M.PRESETS.silver.baseColor.map(v => v.toString(16).padStart(2, '0')).join(''), '越界槽 → 跟随全局');

/* ---------- 3. exportAnimation：无 MediaRecorder 时必须优雅失败（不抛、不改 state） ---------- */
(async () => {
  ok(Array.isArray(A.MEDIA.candidates) && A.MEDIA.candidates[0] === 'video/webm;codecs=vp9', 'MEDIA 候选编码 vp9 优先');
  const r = await A.exportAnimation({ seconds: 1, fps: 12, speed: 36, grabFrame: () => {}, createCanvas: () => ({}) });
  ok(r && r.ok === false && r.reason === 'no-mediarecorder', '无 MediaRecorder 时返回 {ok:false, reason:no-mediarecorder}');
  ok(r.frames === 12, '即使失败也给出帧数（12）');
  /* 有 MediaRecorder 但无 canvas → no-canvas（需要 window.document 存在才走 MediaRecorder 分支） */
  global.window.document = {};
  global.window.MediaRecorder = function () {};
  global.window.HTMLCanvasElement = function () {};
  global.window.HTMLCanvasElement.prototype.captureStream = function () { return { getTracks: () => [] }; };
  const r2 = await A.exportAnimation({ seconds: 1, fps: 12 });
  ok(r2 && r2.ok === false && r2.reason === 'no-canvas', '有 MediaRecorder 但未提供 canvas → {ok:false, reason:no-canvas}');
  delete global.window.document;
  delete global.window.MediaRecorder;
  delete global.window.HTMLCanvasElement;

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})();

