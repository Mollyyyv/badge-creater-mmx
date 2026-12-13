/*!
 * test-region.cjs — 彩色区域图（js/regionize.js）无浏览器自测
 * 覆盖：量化≤12 色（中位切分精确/上限钳制/透明 index=0）、
 *       连通域（同色不相邻不并、异色相邻不并、同色相邻连通、bbox、碎屑并入最近同色大分量/丢弃）、
 *       kindOf（文字/描边/外框/填充）、parentOf（包含层级/相同 bbox 不互父）、
 *       regionAt 边界越界、idPixels 的 id/材质槽/alpha 编码、
 *       colorOverridePixels 只在 colorOverride 处 A=255。
 * build() 依赖 albedo.rasterize 的 canvas，Node 无 document，不在此测（test.html 验证）。
 * 运行：node test-region.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
require('./test-shims.cjs');   // window / Path2D / DOMParser 垫片

for (const f of ['matrix', 'parse-svg-path', 'svg-path-contours', 'svg-parser', 'sdf', 'region-fill', 'regionize']) {
  const code = fs.readFileSync(path.join(__dirname, 'js', f + '.js'), 'utf8');
  require('vm').runInThisContext(code, { filename: f + '.js' });
}
const B = globalThis.Badge;
const T = B.regionize._test;

/* ---------- 断言 ---------- */
let passed = 0, failed = 0;
const failures = [];
function assert(cond, msg) {
  if (cond) { passed++; } else { failed++; failures.push(msg); console.log('    ✘ ' + msg); }
}
function assertNear(a, b, tol, msg) {
  assert(Math.abs(a - b) <= tol, `${msg}（期望 ${b}±${tol}，实际 ${a}）`);
}
async function test(name, fn) {
  process.stdout.write('  · ' + name + ' ... ');
  const before = failures.length;
  try { await fn(); }
  catch (e) { failed++; failures.push(name + ' 抛异常: ' + e.message); console.log('\n    ✘ 抛异常: ' + e.message); return; }
  if (failures.length === before) console.log('✔');
}

/* 工具：在小 grid 上铺一个矩形块（含边框） */
function fillBlock(index, coverage, w, x0, y0, x1, y1, c) {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * w + x;
      index[i] = c; coverage[i] = 1;
    }
  }
}

(async () => {
  /* ---------- 导出契约 ---------- */

  await test('导出契约：regionize 命名空间 + _test 七函数', () => {
    assert(typeof B.regionize.build === 'function', 'build');
    assert(typeof B.regionize.regionAt === 'function', 'regionAt');
    assert(typeof B.regionize.idPixels === 'function', 'idPixels');
    assert(typeof B.regionize.colorOverridePixels === 'function', 'colorOverridePixels');
    for (const k of ['quantize', 'components', 'kindOf', 'parentOf', 'regionAt', 'idPixels', 'colorOverridePixels']) {
      assert(typeof T[k] === 'function', `_test.${k}`);
    }
  });

  /* ---------- 颜色量化 ---------- */

  await test('quantize 红蓝两色（等量）+ 透明背景 → 2 代表色、透明 index=0', () => {
    const w = 4, h = 4;
    const albedo = new Uint8Array(w * h * 4);
    const put = (x, y, r, g, b, a) => { const o = (y * w + x) * 4; albedo[o] = r; albedo[o + 1] = g; albedo[o + 2] = b; albedo[o + 3] = a; };
    for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) put(x, y, 255, 0, 0, 255);  // 红（左上 2×2）
    for (let y = 0; y < 2; y++) for (let x = 2; x < 4; x++) put(x, y, 0, 0, 255, 255);  // 蓝（右上 2×2）
    const q = T.quantize(albedo, 12);
    assert(q.palette.length === 2, `两纯色应聚为 2 桶（实际 ${q.palette.length}）`);
    assert(q.palette.length <= 12, 'palette ≤ 12');
    assert(q.index.length === w * h, 'index 长度 = 像素数');
    assert(q.index[3 * 4 + 2] === 0, '透明像素 index=0');
    let ok = true;
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      if (albedo[o + 3] > 20) {
        const c = q.palette[q.index[i] - 1];
        if (!c || c[0] !== albedo[o] || c[1] !== albedo[o + 1] || c[2] !== albedo[o + 2]) ok = false;
      } else if (q.index[i] !== 0) ok = false;
    }
    assert(ok, '每像素代表色 == 原色（纯色精确聚类），透明 == 0');
  });

  await test('quantize 上限钳制：20 色限 12 桶 → palette 恰为 12', () => {
    const n = 20;
    const albedo = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      const v = i * 13;   // 0..247，20 个不同灰度
      const o = i * 4;
      albedo[o] = v; albedo[o + 1] = v; albedo[o + 2] = v; albedo[o + 3] = 255;
    }
    const q = T.quantize(albedo, 12);
    assert(q.palette.length === 12, `20 色上限 12 → 12 桶（实际 ${q.palette.length}）`);
  });

  /* ---------- 连通域 ---------- */

  await test('components 同色不相邻 → 不并（2 分量）', () => {
    const w = 8, h = 8;
    const index = new Int8Array(w * h);
    const coverage = new Uint8Array(w * h);
    fillBlock(index, coverage, w, 0, 0, 1, 1, 1);   // 左上
    fillBlock(index, coverage, w, 6, 6, 7, 7, 1);   // 右下，同色但不相邻
    const cc = T.components(index, coverage, w, h, 1);
    assert(cc.comps.length === 2, `同色不相邻 → 2 分量（实际 ${cc.comps.length}）`);
    assert(cc.comps[0].cidx === 1 && cc.comps[1].cidx === 1, '两分量同代表色');
    const idA = cc.ids[0], idB = cc.ids[6 * 8 + 6];
    assert(idA !== idB && idA > 0 && idB > 0, '两分量 id 不同且非零');
  });

  await test('components 异色相邻 → 不并（2 分量）', () => {
    const w = 4, h = 4;
    const index = new Int8Array(w * h);
    const coverage = new Uint8Array(w * h);
    fillBlock(index, coverage, w, 0, 0, 1, 3, 1);   // 左两列色 1
    fillBlock(index, coverage, w, 2, 0, 3, 3, 2);   // 右两列色 2（相邻）
    const cc = T.components(index, coverage, w, h, 1);
    assert(cc.comps.length === 2, `异色相邻 → 不并（实际 ${cc.comps.length}）`);
  });

  await test('components 同色相邻 → 连通（1 分量）', () => {
    const w = 4, h = 2;
    const index = new Int8Array(w * h);
    const coverage = new Uint8Array(w * h);
    fillBlock(index, coverage, w, 0, 0, 3, 1, 1);
    const cc = T.components(index, coverage, w, h, 1);
    assert(cc.comps.length === 1, `同色相邻 → 1 分量（实际 ${cc.comps.length}）`);
    assert(cc.comps[0].area === 8, '面积 8');
  });

  await test('components bbox 正确', () => {
    const w = 8, h = 8;
    const index = new Int8Array(w * h);
    const coverage = new Uint8Array(w * h);
    fillBlock(index, coverage, w, 2, 3, 5, 4, 1);
    const cc = T.components(index, coverage, w, h, 1);
    assert(cc.comps.length === 1, '单分量');
    const b = cc.comps[0].bbox;
    assert(b[0] === 2 && b[1] === 3 && b[2] === 5 && b[3] === 4, `bbox=[2,3,5,4]（实际 [${b}]）`);
    assert(cc.comps[0].area === 8, '面积 = 4×2 = 8');
  });

  await test('components 碎屑并入【最近】同色大分量', () => {
    const w = 20, h = 20;
    const index = new Int8Array(w * h);
    const coverage = new Uint8Array(w * h);
    fillBlock(index, coverage, w, 0, 0, 3, 3, 1);   // 大分量 A（16px）
    fillBlock(index, coverage, w, 0, 15, 3, 18, 1); // 大分量 B（16px）
    index[4] = 1; coverage[4] = 1;                  // 碎屑 1px 靠近 A（(4,0)）
    const cc = T.components(index, coverage, w, h, 4);
    assert(cc.comps.length === 2, `碎屑并入最近大分量 → 2 分量（实际 ${cc.comps.length}）`);
    const idA = cc.ids[0], idDebris = cc.ids[4], idB = cc.ids[15 * 20];
    assert(idA === idDebris && idA !== idB, '碎屑并入 A 而非 B');
    assert(cc.comps[0].area === 17 && cc.comps[1].area === 16, `A 面积 17、B 面积 16（实际 ${cc.comps[0].area},${cc.comps[1].area}）`);
    const b = cc.comps[0].bbox;
    assert(b[0] === 0 && b[1] === 0 && b[2] === 4 && b[3] === 3, `bbox 并集 [0,0,4,3]（实际 [${b}]）`);
  });

  await test('components 碎屑无同色大分量 → 丢弃', () => {
    const w = 4, h = 4;
    const index = new Int8Array(w * h);
    const coverage = new Uint8Array(w * h);
    index[0] = 1; coverage[0] = 1;   // 孤立 1px，area < minArea 且无同色大分量
    const cc = T.components(index, coverage, w, h, 4);
    assert(cc.comps.length === 0, `碎屑丢弃 → 0 分量（实际 ${cc.comps.length}）`);
    assert(cc.ids[0] === 0, '丢弃像素 id=0');
  });

  /* ---------- kind / 层级 ---------- */

  await test('kindOf 文字 / 描边 / 外框 / 填充', () => {
    assert(T.kindOf({ area: 100, bbox: [0, 0, 10, 10] }, { textArea: 5, maxArea: 1000, center: [500, 500] }) === 'text', '含文字覆盖 → text');
    assert(T.kindOf({ area: 100, bbox: [0, 0, 100, 1] }, { maxArea: 10000, center: [500, 500] }) === 'stroke', '极扁 + 面积较小 → stroke');
    assert(T.kindOf({ area: 10000, bbox: [0, 0, 1000, 1000] }, { maxArea: 10000, center: [500, 500] }) === 'frame', '面积最大 + 含中心 → frame');
    assert(T.kindOf({ area: 300, bbox: [100, 100, 200, 200] }, { maxArea: 10000, center: [500, 500] }) === 'fill', '中等色块 → fill');
    assert(T.kindOf({ area: 10000, bbox: [0, 0, 100, 100] }, { maxArea: 10000, center: [500, 500] }) === 'fill', '面积最大但不含中心 → fill（非 frame）');
    assert(T.kindOf({ area: 100, bbox: [0, 0, 100, 1] }, { maxArea: 100, center: [500, 500] }) === 'fill', '极扁但面积非较小（=最大）→ fill');
  });

  await test('parentOf 完全包含 → 最近父区 id；相同 bbox 不互父', () => {
    const comps = [
      { cidx: 1, area: 10000, bbox: [0, 0, 100, 100] },   // 外框 id1
      { cidx: 2, area: 100, bbox: [10, 10, 90, 90] },     // 内区 id2
      { cidx: 3, area: 50, bbox: [20, 20, 40, 40] },      // 最内 id3
      { cidx: 4, area: 10, bbox: [200, 200, 210, 210] },  // 独立 id4
    ];
    assert(T.parentOf(0, comps) === null, '外框无父');
    assert(T.parentOf(1, comps) === 1, '内区父 = 外框(id1)');
    assert(T.parentOf(2, comps) === 2, '最内区父 = 内区(id2，最近)');
    assert(T.parentOf(3, comps) === null, '独立区无父');
    const same = [{ bbox: [0, 0, 10, 10] }, { bbox: [0, 0, 10, 10] }];
    assert(T.parentOf(0, same) === null && T.parentOf(1, same) === null, '相同 bbox 不互为父');
  });

  /* ---------- 拾取 / 贴图 ---------- */

  await test('regionAt 边界与越界', () => {
    const rg = { res: 4, ids: new Int32Array(16) };
    rg.ids[0] = 5;   // (0,0)
    rg.ids[3] = 7;   // (3,0)
    assert(T.regionAt(rg, 0.1, 0.1) === 5, '左上角像素 id=5');
    assert(T.regionAt(rg, 0.9, 0.1) === 7, '右上角像素 id=7');
    assert(T.regionAt(rg, 0.5, 0.5) === 0, '空像素 id=0');
    assert(T.regionAt(rg, -0.1, 0.5) === 0, 'u<0 越界 → 0');
    assert(T.regionAt(rg, 1.0, 0.5) === 0, 'u≥1 越界 → 0');
    assert(T.regionAt(rg, 0.5, 1.0) === 0, 'v≥1 越界 → 0');
    assert(T.regionAt(null, 0.5, 0.5) === 0, '空 rg → 0');
  });

  await test('idPixels：R+G 16bit id、B 材质槽、A 掩膜', () => {
    const rg = {
      res: 2,
      ids: new Int32Array([1, 0, 300, 2]),
      regions: [
        { id: 1, material: 0, visible: true },
        { id: 2, material: 5, visible: true },
      ],
    };
    const out = T.idPixels(rg);
    assert(out.res === 2 && out.pixels.length === 16, '输出契约（res=2，16 字节）');
    // (0,0) id=1, material=0
    assert(out.pixels[0] === 1 && out.pixels[1] === 0, 'id=1 → R=1,G=0');
    assert(out.pixels[2] === 0 && out.pixels[3] === 255, '材质槽 0 + A=255');
    // (1,0) 透明
    assert(out.pixels[4] === 0 && out.pixels[5] === 0 && out.pixels[6] === 0 && out.pixels[7] === 0, '透明像素全 0');
    // (0,1) id=300（16bit 拆分）
    assert(out.pixels[8] === (300 & 255) && out.pixels[9] === (300 >> 8), 'id=300 → R=低字节,G=高字节');
    assert(out.pixels[8] === 44 && out.pixels[9] === 1, '300 = 44 + 1×256');
    assert(out.pixels[10] === 0 && out.pixels[11] === 0, '无对应 region → 材质 0 + A=0（无区域视为不可见）');
    // (1,1) id=2, material=5
    assert(out.pixels[12] === 2 && out.pixels[14] === 5 && out.pixels[15] === 255, 'id=2, material=5, A=255');
  });

  await test('idPixels 可见性：visible=false → A=0，材质槽仍保留', () => {
    const rg = {
      res: 2,
      ids: new Int32Array([1, 2, 0, 0]),
      regions: [
        { id: 1, material: 3, visible: false },
        { id: 2, material: 5, visible: true },
      ],
    };
    const out = T.idPixels(rg);
    assert(out.pixels[2] === 3 && out.pixels[3] === 0, 'id1 visible=false → 材质 3 + A=0');
    assert(out.pixels[6] === 5 && out.pixels[7] === 255, 'id2 visible=true → 材质 5 + A=255');
  });

  await test('colorOverridePixels：仅 colorOverride 处 A=255 且颜色正确', () => {
    const rg = {
      res: 2,
      ids: new Int32Array([1, 0, 1, 2]),
      regions: [
        { id: 1, colorOverride: '#ff0000' },
        { id: 2, colorOverride: null },
      ],
    };
    const out = T.colorOverridePixels(rg);
    assert(out.res === 2 && out.pixels.length === 16, '输出契约');
    // (0,0) id=1 override 红
    assert(out.pixels[0] === 255 && out.pixels[1] === 0 && out.pixels[2] === 0 && out.pixels[3] === 255, 'id1 override 红 + A=255');
    // (1,0) 透明
    assert(out.pixels[4] === 0 && out.pixels[5] === 0 && out.pixels[6] === 0 && out.pixels[7] === 0, '透明像素全 0');
    // (0,1) id=1 再次 override
    assert(out.pixels[8] === 255 && out.pixels[9] === 0 && out.pixels[10] === 0 && out.pixels[11] === 255, 'id1 再采样 override 红');
    // (1,1) id=2 无 override
    assert(out.pixels[12] === 0 && out.pixels[13] === 0 && out.pixels[14] === 0 && out.pixels[15] === 0, 'id2 无 override → 全 0');
  });

  /* ---------- 汇总 ---------- */
  console.log('');
  if (failed) {
    console.log(`✘ ${passed} 通过，${failed} 失败`);
    process.exitCode = 1;
  } else {
    console.log(`✔ 全部 ${passed} 项通过`);
  }
})();
