/*!
 * test-g1-canvas.cjs — G1「文本在整个画布内完整渲染、不被任何裁切」的回归护栏
 *
 * 背景：沙箱内浏览器被终止、无法做像素截图，本测试用**代码不变量**替代：
 *   ① compositeAtlas 不得再按 badge 0..1 截断内容（只允许数组越界裁剪）
 *   ② 文本 Pass 的 0..1 判定必须是「画布/纹理域」，且与图案/底板共用 sharedClipDist
 *   ③ 取景（预览 fit / 导出）必须并入文本包围盒
 *   ④ 预览与导出必须都走 textExtent.contentExtent（同一份包围盒定义）
 *   ⑤ 无文本层时取景与改动前一致（不改变既有行为）
 *
 * 运行：node test-g1-canvas.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

const bake = read('js/text-bake.js');
const html = read('index.html');
const main = read('js/main.js');
const exporter = read('js/exporter.js');
const frag = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/)[1];
const body = frag.replace(/\/\*[\s\S]*?\*\//g, ' ');

/* ---------- ① atlas = 画布 ---------- */
ok(!/bx < 0 \|\| by < 0 \|\| bx >= 1 \|\| by >= 1/.test(bake), 'compositeAtlas 不再按 badge 0..1 截断内容');
/* 2026-12-13：原断言要求两个赋值写在同一行（`const px = …\t, py = …;`），
 * 属于对代码排版过敏——实现拆成两行时语义完全相同却报红。改为分别匹配。 */
ok(/const px = \(bx \* res\) \| 0;/.test(bake) && /const py = \(by \* res\) \| 0;/.test(bake),
  'compositeAtlas 改为像素越界裁剪');
ok(/bigSkipped/.test(bake), 'compositeAtlas 报告被跳过的超大框（Q7）');
ok(/r:.*res/.test(bake) || /'r:' \+ res/.test(bake), '合成签名包含分辨率');

/* ---------- ② 片元边界 ---------- */
ok(/float sharedClipDist\(vec2 badgeUv\)/.test(body), 'sharedClipDist 单一实现');
/* 2026-12-03 v2：文本 Pass 拆成独立片元（#text-fragment-shader）。
 * 裁切**只**作用于图案/底板层；文本层刻意不裁（用户决定：保持独立、不依赖底座 SDF），
 * 但「画布 0..1 之外丢弃」这条必须保留，否则 CLAMP 会把图集拉成竖条。 */
const tfrag = html.match(/<script type="x-shader\/x-fragment" id="text-fragment-shader">([\s\S]*?)<\/script>/)[1];
const tbody = tfrag.replace(/\/\*[\s\S]*?\*\//g, ' ');
ok(!/txClipDist|sharedClipDist/.test(tbody), '文本层不做底板裁切（独立管线）');
ok(/badgeUv\.x < 0\.0 \|\| badgeUv\.x > 1\.0 \|\| badgeUv\.y < 0\.0 \|\| badgeUv\.y > 1\.0/.test(tbody),
  '文本 Pass 仍在画布外丢弃（防 CLAMP 拉成竖条）');

/* ---------- ③ 取景并入文本 ---------- */
ok(/function textExtentRect\(\)/.test(main) && /NS\.textExtent\.contentExtent/.test(main), 'main 提供 textExtentRect');
/* layerExtent 拆成可组合的 layerExtentFrom(sel)：默认集合同时包含图案/底板/文本 */
ok(/function layerExtent\(\)[\s\S]{0,200}layerExtentFrom\(EXTENT_ALL\)/.test(main), '预览 fit 取景并入文本盒');
ok(/const EXTENT_ALL = \{ patterns: true, base: true, text: true \}/.test(main), 'layerExtent 默认集合含图案/底板/文本');
ok(/if \(s\.text\) \{[\s\S]{0,200}textExtentRect\(\)/.test(main), 'layerExtentFrom 真的用文本盒做并集');
ok(/if \(s\.base && state\.base\.enabled && state\.baseSdf\)/.test(main), 'layerExtentFrom 底板按开关并入');
/* 取景函数已统一：exportExtent 现在只提供「内容包围盒」，
 * 相机本身由 NS.viewModel.forExport 计算（main.exportJob 装配，见 test-view-model.cjs）。 */
ok(/function exportExtent\(baseOut\)/.test(main) && /contentExtent/.test(main), '导出取景 exportExtent 并入文本盒');
ok(/const job = exportJob\(/.test(main) && /NS\.exporter\.exportPng\(state, \{/.test(main), '导出调用时抓取 exportJob 配方');
ok(/NS\.viewModel\.forExport/.test(exporter), 'exporter 用 NS.viewModel.forExport 取景（与预览同式）');

/* ---------- ④ 同一份包围盒定义 ---------- */
const ext = read('js/text-extent.js');
ok(/function contentExtent\(/.test(ext) && /function viewRect\(/.test(ext), 'text-extent 提供 contentExtent/viewRect');
ok(/rotation/.test(ext) && /Math\.abs\(Math\.cos/.test(ext), 'contentExtent 处理旋转框 AABB');
ok(/textNeedsLocate/.test(main) && /setTextLocateHint/.test(main), '文字出视口时提示（定位到文字）');

/* ---------- ⑤ 无文本层不改变行为 ---------- */
ok(/if \(!state\.textLayers \|\| !state\.textLayers\.length\) return null;/.test(main),
  '无文本层 → textExtentRect 返回 null（取景与改动前一致）');
ok(/if \(state\.textFitExtent === false\) return null;/.test(main), 'textFitExtent 开关可关闭文本取景');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
