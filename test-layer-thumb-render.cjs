/*!
 * test-layer-thumb-render.cjs — 缩略图截取的坐标与管线契约（无浏览器）
 *
 * 背景（两次实机故障的教训，都写成了断言）：
 *   ① 离屏用固定 1024²，而精灵尺寸是画布容器尺寸 → 内容画到离屏外，全透明 → 全变占位。
 *   ② 换 RenderTexture 渲染目标时，badgeUv 仍由**画布相机** uniform 反算
 *      （badgeUv = (vTextureCoord - uViewOffset)/uViewScale，tick() 每帧按主画布写死）
 *      → 内容被推到离屏之外，同样全透明。
 *   结论：缩略图不得自建渲染目标；必须「照常渲染整块画布 → 按取景盒裁剪」。
 *
 * 运行：node test-layer-thumb-render.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = __dirname;
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const renderer = read('js/renderer.js');
const thumb = read('js/layer-thumb.js');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
const body = (renderer.split('function renderLayerToCanvas')[1] || '').split('function extractToCanvas')[0];

/* ---------- R-1：不得自建渲染目标 / 不得动相机 uniform ---------- */
ok(!/THUMB_RT_SIZE|ensureThumbTargets|thumbRT|thumbStage/.test(renderer),
  'R-1 已移除自建离屏纹理与临时 Stage（不再换渲染目标）');
ok(!/renderTexture:\s*/.test(body), 'R-1 renderLayerToCanvas 不传 renderTexture');
ok(!/uViewScale/.test(body) && !/uViewOffset/.test(body), 'R-1 不改相机 uniform（badgeUv 由画布相机反算）');
ok(!/addChild\(layerRoot\)|removeChildren\(\)/.test(body), 'R-1 不再把 layerRoot 摘下/挂到别的容器');
ok(/extractToCanvas\(\)/.test(body), 'R-1 改为「整块画布提取 → 裁剪」');
ok(/app\.renderer\.extract\.canvas\(layerRoot\)/.test(renderer), 'R-1 提取复用已验证的 extract 路径');

/* ---------- R-2：取景换算走 getViewMetrics（与选框覆盖层同一口径） ---------- */
ok(/const m = getViewMetrics\(\);/.test(body), 'R-2 取景换算用 getViewMetrics()');
ok(/const sx = px \+ e\[0\] \* D;/.test(body), 'R-2 X = 画布原点 + 取景盒 x0 × 画布边长');
ok(/const sy = py \+ e\[1\] \* D;/.test(body), 'R-2 Y = 画布原点 + 取景盒 y0 × 画布边长');
ok(/const sw = bw \* D;/.test(body) && /const sh = bh \* D;/.test(body), 'R-2 宽高 = 取景盒尺寸 × 画布边长');
ok(/const dpr = src\.width \/ Math\.max\(1, \(wrapEl \? wrapEl\.clientWidth : src\.width\)\);/.test(body),
  'R-2 DPR 折算（提取结果是物理像素，metrics 是 CSS 像素）');

/* ---------- R-2b：输出必须等比 + 居中（非正方形画布不能拉成椭圆） ---------- */
ok(/const k = out \/ Math\.max\(bw, bh\);/.test(body), 'R-2b 输出缩放按较长边取（等比）');
ok(/const padX = \(out - bw \* k\) \/ 2;/.test(body) && /const padY = \(out - bh \* k\) \/ 2;/.test(body),
  'R-2b 非正方形取景盒两侧留白并居中');
ok(/const dx = padX \+ \(cx0 - sx\) \/ D \* k;/.test(body), 'R-2b 目标 X 用同一换算比 k（不与 sw 各自归一）');
ok(/const dy = padY \+ \(cy0 - sy\) \/ D \* k;/.test(body), 'R-2b 目标 Y 用同一换算比 k');

/* ---------- R-3：越界部分不拉伸不重复 ---------- */
ok(/const cx0 = Math\.max\(0, sx\)[\s\S]{0,40}cy0 = Math\.max\(0, sy\)/.test(body),
  'R-3 裁剪区左上钳到源图内');
ok(/const cx1 = Math\.min\(src\.width, sx \+ sw\)[\s\S]{0,50}cy1 = Math\.min\(src\.height, sy \+ sh\)/.test(body),
  'R-3 裁剪区右下钳到源图内');
ok(/if \(cx1 > cx0 && cy1 > cy0\)/.test(body), 'R-3 无交集时留白（不画）');

/* ---------- R-4：坐标等价性（纯计算复算屏幕映射） ---------- */
{
  const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;
  /* 模拟 getViewMetrics：D = 1 UV 的 CSS 边长，left/top = 画布 UV(0,0) 的容器内坐标 */
  const map = (ext, D, left, top, dpr) => {
    const px = left * dpr, py = top * dpr;
    const d = D * dpr;
    return { sx: px + ext[0] * d, sy: py + ext[1] * d, sw: (ext[2] - ext[0]) * d, sh: (ext[3] - ext[1]) * d };
  };
  /* 满画布：裁剪区 = 整块画布 */
  {
    const r = map([0, 0, 1, 1], 600, 100, 50, 1);
    ok(near(r.sx, 100) && near(r.sy, 50) && near(r.sw, 600) && near(r.sh, 600),
      'R-4 满画布 → 裁剪区等于整块画布区域');
  }
  /* 半画布：裁剪区减半，起点在中心 */
  {
    const r = map([0.25, 0.25, 0.75, 0.75], 600, 100, 50, 1);
    ok(near(r.sx, 250) && near(r.sy, 200) && near(r.sw, 300) && near(r.sh, 300),
      'R-4 取景盒减半 → 起点移到中心、宽高减半');
  }
  /* DPR=2：所有量翻倍 */
  {
    const r = map([0, 0, 1, 1], 600, 100, 50, 2);
    ok(near(r.sx, 200) && near(r.sw, 1200), 'R-4 DPR=2 → 物理像素翻倍');
  }
  /* 取景盒左上角补偿：ext.x0 映射到 sx */
  {
    const ext = [0.2, 0.3, 0.9, 0.8];
    const r = map(ext, 500, 30, 40, 1);
    ok(near((r.sx - 30) / 500, ext[0]) && near((r.sy - 40) / 500, ext[1]),
      'R-4 屏幕坐标反算回画布 UV 与取景盒一致');
  }

  /* 输出等比：非正方形取景盒不得被拉伸成椭圆 */
  const place = (bw, bh, out) => {
    const k = out / Math.max(bw, bh);
    return { k, padX: (out - bw * k) / 2, padY: (out - bh * k) / 2, w: bw * k, h: bh * k };
  };
  {
    const p = place(1, 1, 128);
    ok(near(p.w, 128) && near(p.h, 128) && near(p.padX, 0) && near(p.padY, 0), 'R-4 正方形取景盒 → 铺满无留白');
  }
  {
    /* 主画布 900×800 上的 0..1 取景：实际 UV 盒接近 1×1，但若取景盒是 0.5×1 则应上下留白 */
    const p = place(0.5, 1, 128);
    ok(near(p.w, 64) && near(p.h, 128), 'R-4 窄高取景盒 → 宽度减半、高度铺满（等比不拉伸）');
    ok(near(p.padX, 32) && near(p.padY, 0), 'R-4 窄高取景盒 → 左右各留白 32');
  }
  {
    const p = place(1, 0.5, 128);
    ok(near(p.w, 128) && near(p.h, 64) && near(p.padX, 0) && near(p.padY, 32), 'R-4 扁宽取景盒 → 上下留白');
  }
}

/* ---------- R-5：失败必须可诊断（不得静默退占位） ---------- */
ok(/lastFail/.test(thumb) && /noteFail/.test(thumb), 'R-5 失败原因可查（layerThumb.lastFail）');
ok(/离屏渲染返回空/.test(thumb), 'R-5 渲染返回空有明确原因');
ok(/渲染结果全透明/.test(thumb), 'R-5 全透明有明确原因');
ok(/该层没有可画的可见框/.test(thumb), 'R-5 空层有明确原因');

/* ---------- R-6：可见性恢复必须走 applyVisibility ---------- */
ok(/return function restore\(\) \{[\s\S]{0,140}applyVisibility\(\)/.test(renderer),
  'R-6 isolateLayer 的 restore 调 applyVisibility（不写回旧值）');

/* ---------- R-7：isolateLayer 的可见性矩阵 ---------- */
{
  const iso = (renderer.split('function isolateLayer')[1] || '').split('function renderLayerToCanvas')[0];
  ok(/s\.sprite\.visible = s\.visible && !!s\.sdfTexture/.test(iso), 'R-7 图案：仅可见且有纹理的槽参与');
  ok(/baseSprite\.visible = !!baseSdfInfo/.test(iso), 'R-7 底板：有 SDF 才可见');
  ok(/if \(s\) s\.sprite\.visible = !!s\.sdfTexture;/.test(iso), 'R-7 图案单项：只亮该槽');
  ok(/\/\* 'text' 走 CPU 合成，这里保持全部隐藏 \*\//.test(iso), 'R-7 文本层走 CPU 合成，图像层全隐藏');
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
