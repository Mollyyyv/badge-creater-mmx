/*!
 * test-fill-migration.cjs — 填色板块迁移到图案项 + 页签合并的静态契约
 *
 * 覆盖方案 2026-12-01_单图案填色与自动配色方案 04 册 §3.3（F1–F14）：
 *   F1/F2  填色卡是独立实例、不在构图卡内部
 *   F3/F4  四张图案卡的归属清单
 *   F5     图案卡有「参数」按钮 → onOpenLayerParams(图案 id)
 *   F6–F10 子页签 id、填色控件 id 全保留、填色目标不取画布命中
 *   F11–F14 脚本加载顺序、模块注册、自动配色 DOM、片元 uniform
 *
 * 运行：node test-fill-migration.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { fail++; console.log('  FAIL ' + name); }
}

const html = read('index.html');
const ui = read('js/ui.js');
const main = read('js/main.js');
const stack = read('js/layer-stack.js');
const css = read('css/style.css');

/* ---------- F1/F2 填色卡独立且唯一 ---------- */
console.log('— F1/F2 填色卡归属 —');
const fillPanelCount = (html.match(/data-panel="fill"/g) || []).length;
ok(fillPanelCount === 1, 'index.html 中 data-panel="fill" 恰好出现 1 次（实际 ' + fillPanelCount + '）');
/* 取 shape 卡的 details 块（到同级 </details> 为止） */
const shapeStart = html.indexOf('<details class="sec" data-panel="shape"');
const shapeEnd = html.indexOf('</details>', shapeStart);
const shapeBlock = shapeStart >= 0 ? html.slice(shapeStart, shapeEnd) : '';
ok(shapeBlock.length > 0, '能切出 data-panel="shape" 的 details 块');
ok(shapeBlock.indexOf('id="fill"') < 0 && shapeBlock.indexOf('data-panel="fill"') < 0,
  '填色卡不在构图卡内部（F2）');
ok(/<details class="sec" data-panel="fill" id="fill-panel"/.test(html), '填色卡为独立的 details（id=fill-panel）');
ok(/data-tab-owner="shape"/.test(html), '填色卡标记 data-tab-owner="shape"（页签内容跨节点）');

/* ---------- F3/F4 四卡归属清单 ---------- */
console.log('— F3/F4 四卡归属 —');
const layerPanels = (ui.match(/const LAYER_PARAM_PANELS = \{[^}]*\}/) || [])[0] || '';
ok(/pattern: \['shape', 'mat', 'tex'\]/.test(layerPanels),
  "整体组清单 = ['shape','mat','tex']（不含 fill）");
ok(!/pattern: \['shape',[^\]]*'fill'/.test(layerPanels), '整体组清单不含 fill（F3）');
ok(/const PATTERN_ITEM_PANELS = \['shape', 'fill'\]/.test(ui),
  "图案项清单 = ['shape','fill']（F4）");
ok(/id = 'pattern-item-param-group'/.test(ui), '图案项浮窗容器 id=pattern-item-param-group');
ok(/function isPatternItemLayer\(layerId\) \{[\s\S]{0,120}indexOf\('pattern:'\) === 0/
  .test(ui), "图案项 layerId 形如 'pattern:<id>'");
ok(/else if \(isPatternItemLayer\(layerId\)\) node = ensurePatternItemGroup\(\)/.test(ui),
  'moveParamsToSlot 三分支（base / 图案项 / 整体或文本）');

/* ---------- F5 图案卡「参数」按钮 ---------- */
console.log('— F5 图案卡参数入口 —');
const cardFn = (stack.match(/function makePatternItemCard[\s\S]*?\n  \}/) || [])[0] || '';
ok(/layer-params-btn/.test(cardFn), '图案卡渲染 .layer-params-btn');
ok(/handlers\.onOpenLayerParams\(p\.id\)/.test(cardFn), '参数按钮回调 onOpenLayerParams(图案 id)');
ok(/e\.preventDefault\(\); e\.stopPropagation\(\);/.test(cardFn), '参数按钮阻止冒泡（不触发卡片选中）');
ok(/const p = patternById\(id\);[\s\S]{0,400}state\.patternEditTarget = 'item'/.test(main),
  'openLayerParams 有图案 id 分支并切单项编辑');

/* ---------- F6–F10 子页签与填色控件 ---------- */
console.log('— F6–F10 页签与控件 —');
ok(/id="shape-tab-compose"/.test(html) && /id="shape-tab-fill"/.test(html), '两个页签按钮有 id');
const IDS = ['btn-fill-tool', 'fill-color', 'fill-color-val', 'fill-schemes', 'fill-swatches',
  'btn-fill-none', 'btn-fill-undo', 'btn-fill-clear', 'fill-status'];
for (const id of IDS) ok(new RegExp('id="' + id + '"').test(html), 'id 保留：' + id);
/* F8/F9（2026-12-02 改写为行为断言）：
 * 一期用源码正则锁 onFillPick 的方法体形状；填色续写方案把取点抽成
 * pickFillTarget / onFillPickAt 后方法体必然变形，故改为断言**语义**：
 * 目标恒为 editFillTarget()、绝不按画布命中项（topPatternAt）决定目标。 */
const pickAt = (main.match(/onFillPickAt\(p, opts\) \{[\s\S]*?\n    \},/) || [])[0] || '';
ok(pickAt.length > 0, 'main 含 onFillPickAt（手工填色唯一入口）');
ok(pickAt.length > 0 && !/topPatternAt\(/.test(pickAt), 'onFillPickAt 不取画布命中项（F8）');
ok(/const pick = pickFillTarget\(/.test(pickAt), 'onFillPickAt 经 pickFillTarget 取点（F9）');
const picker = (main.match(/function pickFillTarget\([\s\S]*?\n  \}/) || [])[0] || '';
ok(picker.length > 0 && /const t = editFillTarget\(\)/.test(picker),
  'pickFillTarget 的目标 = editFillTarget()（F9b）');
ok(picker.length > 0 && !/topPatternAt\(/.test(picker), 'pickFillTarget 不取画布命中项（F9c）');
const wrapStart = main.indexOf('onFillPick(p) {');
ok(wrapStart > 0 && /onFillPickAt\(p/.test(main.slice(wrapStart, wrapStart + 200)),
  'onFillPick 是 onFillPickAt 的薄封装（旧调用点仍可用）');
/* 工具态三态：'off' | 'fill' | 'eyedropper'（2026-12-02 吸管双入口） */
ok(/function fillToolActive\(/.test(main) && /'eyedropper'/.test(main),
  '填色工具态为三态（含 eyedropper）');
ok(/onPatternPanelTab\(tab\) \{/.test(main), 'main 含 onPatternPanelTab');
ok(!/onParam\('regionPickMode'/.test(ui), "ui.js 不再直写 onParam('regionPickMode')（F10）");
ok(!/let currentSchemeId/.test(ui), 'UI 不再自持方案页签状态（真源在 state.patternPanel）');

/* ---------- F11–F14 脚本、模块、自动配色 DOM、uniform ---------- */
console.log('— F11–F14 接线 —');
const lineOf = (src, re) => { const m = src.match(re); return m ? src.slice(0, m.index).split('\n').length : -1; };
const colorizeLine = lineOf(html, /js\/colorize\.js/);
const uiLine = lineOf(html, /js\/ui\.js/);
ok(colorizeLine > 0 && uiLine > 0 && colorizeLine < uiLine,
  'js/colorize.js 在 js/ui.js 之前加载（F11：' + colorizeLine + ' < ' + uiLine + '）');
ok(/'colorize', \(\) => !!\(NS\.colorize && typeof NS\.colorize\.colorize === 'function'\)/.test(main),
  'moduleSpec 注册 colorize（F12）');
ok(/id="auto-color-schemes"/.test(html) && /id="auto-color-variants"/.test(html)
  && /id="chk-auto-color-sync-mat"/.test(html) && /id="btn-auto-color-cancel"/.test(html),
  '自动配色区 DOM 齐备（F13）');
const frag = (html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/) || [])[1] || '';
ok(/uniform\s+float\s+uColorizeOn\s*;/.test(frag), '片元声明 uColorizeOn（F14）');
ok(/uColorizeOn: 0/.test(read('js/shader.js')), 'createUniforms 预声明 uColorizeOn: 0');
ok(/u\.uColorizeOn = \(item && item\.fill && item\.fill\.auto && item\.fill\.auto\.syncMat\) \? 1 : 0/
  .test(read('js/shader.js')), 'syncUniforms 写 uColorizeOn');
ok(/Mat matColorize\(\)/.test(frag) && /uColorizeOn > 0\.5\) mt = matColorize\(\)/.test(frag),
  '槽 0 在 uColorizeOn 下改读 COLORIZE 槽 8');

/* ---------- 补充：作用域徽标与 CSS ---------- */
console.log('— 补充：徽标 / 样式 —');
ok(/id="mat-scope-badge"/.test(html) && /id="tex-scope-badge"/.test(html), '材质/纹路作用域徽标 DOM');
ok(/id="btn-mat-scope-reset"/.test(html) && /id="btn-tex-scope-reset"/.test(html), '作用域复位按钮');
ok(/\.scope-badge\.independent/.test(css), 'CSS 含独立态徽标样式');
ok(/#fill-panel\[data-tab-owner\] > summary \{ display: none; \}/.test(css),
  '填色卡在图案项浮窗里隐藏自身标题（视觉并入「构图与填色」）');
ok(/handlers\.onPatternPanelTab\(b\.dataset\.shapeTab\)/.test(ui), '子页签点击走唯一入口');
ok(/fillBtn\.hidden = !allowed/.test(ui) && /fillBtn\.disabled = !allowed/.test(ui),
  '整体态「填色」页签隐藏且禁用（G2）');
ok(/if \(fillPanel\) fillPanel\.hidden = !showFill/.test(ui), '整体态不显示填色卡');
ok(/updatePatternScopeBadges/.test(ui) && /updatePatternScopeBadges: 1|\n  NS\.ui = \{[\s\S]*?updatePatternScopeBadges/.test(ui),
  'NS.ui 导出 updatePatternScopeBadges');

console.log(`\n${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
