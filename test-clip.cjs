/*!
 * test-clip.cjs — 图案裁切基准（底座内接形场）无浏览器自测
 * 覆盖：polySdf 语义（内接形 >0 ⟺ 在内接形之内）、base-sdf.generate 返回的 inner 场
 *       （量程 / 填充率 / 半径 / 圆心与边框环判定 / 与固体场的包含关系）。
 * 运行：node test-clip.cjs    （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');

// 极简 shim：base-sdf.js 依赖 window.Badge.sdf.pack
global.window = {
  Badge: {
    sdf: {
      pack(v) {
        const b = Math.max(0, Math.min(1, v)) * 65535;
        return [Math.floor(b / 256) & 255, b & 255];
      },
    },
  },
};

const src = fs.readFileSync(path.join(__dirname, 'js', 'base-sdf.js'), 'utf8');
(0, eval)(src);
const S = global.window.Badge.baseSdf;
if (!S) { console.error('FAIL: NS.baseSdf 未导出'); process.exit(1); }

let pass = 0, fail = 0;
function ok(c, m) { if (c) pass++; else { fail++; console.error('  X ', m); } }

/* 16bit 双通道解码（与 shader 的 baseSolidDist / innerDist 同式）：
 * 归一化字节 → [0,1] → [-1,1] → 距离（px@2048） */
function decodeField(arr, i, range) {
  const o = i * 4;
  const n = (arr[o] * 256 + arr[o + 1]) / 65535;
  return (n - 0.5) * 2 * range;
}

/* ---------- 1. polySdf 语义（内接形） ---------- */
const R = 100, bw = 20, Rin = 80;
ok(S.polySdf(0, 0, Rin, 0, 0) > 0, '内接形圆心 inner>0');
ok(Math.abs(S.polySdf(Rin, 0, Rin, 0, 0)) < 1e-6, '内接形边界 inner≈0');
ok(S.polySdf(R - bw / 2, 0, Rin, 0, 0) < 0, '边框环内、内接形外 inner<0');

/* ---------- 2. generate 的 inner 场 ---------- */
/* 距离单位：px@2048。取 N = 1024（scale = 0.5）：底座 R = 253 纹理像素（整环在纹理内），
 * 边框 bw = 79，内接形 Rin = 174；钳制带 maxH = 80·0.5 + 8 = 48 */
const N = 1024;
const shapeOut = { centerUv: [0.5, 0.5], badgeRadiusPx: 506, blank: false };
const cfg = { shape: 'circle', radiusScale: 1, borderWidth: 158 };

(async () => {
  const out = await S.generate(shapeOut, N, cfg, null);
  ok(out.inner && out.inner.range > 0, 'generate 返回 inner 场且 range>0');
  if (!out.inner) { console.log(`\n通过 ${pass} 项，失败 ${fail} 项`); process.exit(1); }
  ok(out.inner.fill > 0 && out.inner.fill < 1, `inner.fill 在 0..1 之间（${out.inner.fill.toFixed(3)}）`);
  ok(out.inner.pixels.length === N * N * 4, 'inner.pixels 尺寸 = N²×4');
  ok(out.inner.range === out.maskRange, 'inner.range = maskRange（与固体场同钳制带）');

  /* 内接形半径 = R − bw（px@2048）。Rpx 以纹理像素给出：506；bw=158×N/2048=79；
   * 内接半径纹理像素 427 → px@2048 854。扫正上方一列找符号翻转处 */
  const RinPx = shapeOut.badgeRadiusPx * 2 - cfg.borderWidth; // 854
  const col = N / 2;
  let edgeY = -1;
  for (let y = 0; y < N / 2; y++) {
    const d = decodeField(out.inner.pixels, y * N + col, out.inner.range);
    if (d > 0) { edgeY = y; break; }
  }
  const rinTex = (N / 2 - edgeY) / (N / 2048);
  ok(rinTex >= RinPx - 6 && rinTex <= RinPx + 6, `内接形边界半径 ≈ R−bw（测得 ${rinTex.toFixed(1)} vs ${RinPx}）`);

  /* 关键点语义：圆心在内接形内、边框环中线在内接形外 */
  ok(decodeField(out.inner.pixels, (N / 2) * N + N / 2, out.inner.range) > 0, '圆心处 inner > 0（在边框里侧之内）');
  const ringY = Math.round(N / 2 - (shapeOut.badgeRadiusPx - (cfg.borderWidth * N / 2048) / 2));
  ok(decodeField(out.inner.pixels, ringY * N + N / 2, out.inner.range) < 0, '边框环中线处 inner < 0（按里侧裁切）');

  /* 外侧 / 里侧基准的包含关系 */
  ok(out.inner.fill < out.maskFill, 'inner.fill < maskFill（内接形在固体区之内）');
  ok(out.outerFill <= out.maskFill + 1e-9, 'outerFill ≤ maskFill（边框环在固体区之内）');

  /* 无边框（borderWidth = 0）：内接形 = 固体形 */
  const out0 = await S.generate(shapeOut, N, { shape: 'circle', radiusScale: 1, borderWidth: 0 }, null);
  ok(Math.abs(out0.inner.fill - out0.maskFill) < 1e-9, '无边框时 inner.fill = maskFill');

  /* 多边形形状同样产出内接形场（正方形底座面积更大、内接形仍在固体区内） */
  const out4 = await S.generate(shapeOut, N, { shape: 'square', radiusScale: 1, borderWidth: 158 }, null);
  ok(out4.inner && out4.inner.fill > 0 && out4.inner.fill < out4.maskFill, '正方形底座 inner 场有效');

  /* 原始 pixels 契约不变：固体场仍是 4 通道 RGBA（内接形场另存，不覆盖） */
  ok(out.pixels.length === N * N * 4 && out.pixels !== out.inner.pixels, '固体场 pixels 未被改动（独立数组）');

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})();
