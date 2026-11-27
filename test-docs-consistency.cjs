/*!
 * test-docs-consistency.cjs — 方案文档与实现的「口径一致性」护栏
 *
 * 背景：方案文档是团队/后来者的唯一真源；实现修正后文档若没跟上，
 *       下一个人会照着错的公式改代码（阴影公式就发生过一次）。
 * 本测试把「文档里写的关键常数/字段名」与「代码里真实存在的值」对拍。
 *
 * 运行：node test-docs-consistency.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

const PLAN = path.join(ROOT, 'plan', '2026-11-27_文本图层材质与画布裁切优化方案');
const files = ['00-master.md', '01-text-frame.md', '02-text-material.md', '03-flat-shadow.md', '04-design-features.md', 'roles.md', 'p0-task-cards.md', '实施状态.md'];
const docs = {};
for (const f of files) {
  ok(fs.existsSync(path.join(PLAN, f)), `方案文档存在：${f}`);
  docs[f] = fs.existsSync(path.join(PLAN, f)) ? read(path.join(PLAN, f).replace(ROOT + path.sep, '')) : '';
}

/* ---------- 1. 阴影公式口径（v1.1 校正后） ---------- */
ok(/lenPx = clamp\(L \/ tanθ|lenPx = L \/ tanθ|L \/ tanθ/.test(docs['03-flat-shadow.md']), '阴影分册记录「L / tanθ」口径');
ok(/实施校正/.test(docs['03-flat-shadow.md']), '阴影分册记录了实施校正章节');
ok(!/lenPx = clamp\(SHADOW_MAX_PX \* Lz \/ sinT/.test(docs['03-flat-shadow.md']), '阴影分册不再保留旧 tanθ 公式为主口径');
/* 代码侧常量与文档数值一致 */
const tsCode = read('js/text-shadow.js');
ok(/lenMaxPx: 48/.test(tsCode), '代码 lenMaxPx=48（与文档一致）');
ok(/maxPx: 120/.test(tsCode), '代码 maxPx=120（与文档一致）');
ok(/sinTMin: 0\.06/.test(tsCode), '代码 sinTMin=0.06（与文档一致）');
ok(/lightScaleRatio: 0\.35/.test(tsCode) && /lightAlphaRatio: 0\.5/.test(tsCode), '代码轻投影系数 0.35/0.5（与 04 册一致）');
ok(/0\.35/.test(docs['04-design-features.md']), '04 册记录轻投影长度系数 0.35');

/* ---------- 2. 材质槽语义 ---------- */
const sl = docs['02-text-material.md'];
ok(/0 = 跟随全局|0 = 跟随图案层/.test(sl), '02 册定义槽 0 = 跟随图案层/全局');
ok(/s = 7|INHERIT/.test(sl), '02 册记录 LUT s=7 INHERIT 槽');
ok(/texelToMat/.test(sl) && /texelToMat/.test(read('index.html')), 'texelToMat 在文档与片元中同名存在');
ok(/uTextMatOn/.test(sl) && /uTextMatOn/.test(read('js/shader.js')), 'uTextMatOn 在文档与 shader.js 中同名存在');
ok(/uTextNormalKernel/.test(sl) && /uTextNormalKernel/.test(read('js/shader.js')), 'uTextNormalKernel 同名存在');

/* ---------- 3. 画布全域语义（Q2 选 A） ---------- */
const fr = docs['01-text-frame.md'];
ok(/atlas = 画布|atlas 覆盖画布/.test(fr), '01 册记录「atlas = 画布」');
ok(/sharedClipDist/.test(fr) && /sharedClipDist/.test(read('index.html')), 'sharedClipDist 同名存在');
ok(/text-extent|contentExtent/.test(fr) && fs.existsSync(path.join(ROOT, 'js', 'text-extent.js')), '01 册与 js/text-extent.js 对应');
ok(/textFitExtent/.test(docs['00-master.md']) && /textFitExtent/.test(read('js/main.js')), 'textFitExtent 在总册与 main.js 同名存在');

/* ---------- 4. 数据契约字段 ---------- */
const master = docs['00-master.md'];
for (const field of ['materialFx', 'heightOffset', 'textShadow', 'textFitExtent', 'textMatOn']) {
  ok(master.includes(field), `总册数据契约包含 ${field}`);
}
ok(/outline/.test(docs['04-design-features.md']) && /outline/.test(read('js/text-layers.js')), '轮廓字段 outline 文档/模型一致');
ok(/materialFx/.test(read('js/text-layers.js')), 'materialFx 已在模型层实现');

/* ---------- 5. 测试清单与实现文件一一对应 ---------- */
const testFiles = fs.readdirSync(ROOT).filter(f => /^test-.*\.cjs$/.test(f));
for (const t of ['test-text-extent.cjs', 'test-text-material.cjs', 'test-frame-uniforms.cjs',
  'test-text-preset-v2.cjs', 'test-text-outline.cjs', 'test-text-shadow.cjs', 'test-anim-export.cjs',
  'test-glsl-semantics.cjs', 'test-regression-scripts.cjs', 'test-g1-canvas.cjs', 'test-g2-material.cjs',
  'test-g3-shadow.cjs', 'test-docs-consistency.cjs']) {
  ok(testFiles.includes(t), `测试存在：${t}`);
}
ok(testFiles.length >= 47, `测试套件数 ≥47（实际 ${testFiles.length}）`);
ok(/46 套全绿|47 套全绿|43 套全绿/.test(docs['实施状态.md']), '实施状态记录了测试套件数');

/* ---------- 6. 实施状态的自描述与实际文件一致 ---------- */
ok(/fragment-sha256/.test(docs['实施状态.md']) && /当前 `[0-9a-f]{16}`/.test(docs['实施状态.md']), '实施状态记录片元哈希');
ok(/text-light-regression/.test(docs['实施状态.md']) && fs.existsSync(path.join(ROOT, 'scripts', 'text-light-regression.mjs')),
  '实施状态与回归脚本一致');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
