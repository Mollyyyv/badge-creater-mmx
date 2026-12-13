/*!
 * test-ui-shell.cjs — 界面布局与交互重构的静态契约（不依赖浏览器）
 * 覆盖：等宽页签、图层卡图标、浮窗单壳/portal、导出弹层、右键五分布、
 *       Ctrl+C、历史快照 base、主进程重复函数去重。
 * 运行：node test-ui-shell.cjs    （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const html = read('index.html');
const css = read('css/style.css');
const ui = read('js/ui.js');
const main = read('js/main.js');
const stack = read('js/layer-stack.js');
const overlay = read('js/selection-overlay.js');
const layers = read('js/text-layers.js');
const menu = read('js/context-menu.js');
const help = read('js/help-content.js');   /* 2026-12-07：文案唯一真源迁到 help-content.js */
const rendererSrc = read('js/renderer.js');
const exporterSrc = read('js/exporter.js');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { fail++; console.log('  FAIL ' + name); }
}

/* 1. 左栏等宽页签 */
ok(/\.side-tabbar\s*\{[^}]*display:\s*grid/s.test(css), 'CSS：side-tabbar 使用 grid');
ok(/\.side-tabbar\s*\{[^}]*grid-template-columns:\s*1fr\s+1fr\s+28px/s.test(css),
  'CSS：两页签 1fr 1fr + 折叠列 28px');
ok(/\.side-tab\s*\{[^}]*min-width:\s*0/s.test(css), 'CSS：side-tab 允许收缩');

/* 2. 工具栏复制/删除已移除，图标进入图层卡 */
ok(!/id="btn-layer-dup"/.test(html), 'index.html 无 #btn-layer-dup');
ok(!/id="btn-layer-del"/.test(html), 'index.html 无 #btn-layer-del');
ok(/layer-copy/.test(stack) && /layer-del/.test(stack), 'layer-stack.js 渲染复制/删除图标');
ok(/onDuplicateLayer/.test(stack), 'layer-stack.js 转发 onDuplicateLayer');
ok(/onClearLayer/.test(stack), 'layer-stack.js 转发 onClearLayer');
ok(/onRemoveTextLayer/.test(stack), 'layer-stack.js 删除文本层走 onRemoveTextLayer');
ok(!/btn-layer-dup|btn-layer-del/.test(stack), 'layer-stack.js 不再绑定工具栏复制/删除');

/* 3. 列表顺序与拖拽 */
ok(/\.slice\(\)\.reverse\(\)/.test(stack), 'layer-stack.js 文本层倒序渲染（上层在前）');
ok(/NS\.textLayers\.moveIdTo/.test(stack), 'layer-stack.js 拖拽使用 moveIdTo');
ok(/function moveIdTo/.test(layers) && /moveIdTo,/.test(layers), 'text-layers.js 导出 moveIdTo');
ok(/function boxPresetForLayout/.test(layers) && /boxPresetForLayout,/.test(layers),
  'text-layers.js 导出 boxPresetForLayout');

/* 4. 参数浮窗 */
ok(/id="layer-params-drawer"/.test(html), 'index.html 保留 #layer-params-drawer');
ok(!/lpd-head|lpd-kind|lpd-name/.test(html), 'index.html 去掉图层名壳（lpd-head/kind/name）');
ok(/id="lpf-grip"/.test(html), 'index.html 有拖拽握把 #lpf-grip');
ok(/id="lpd-close"/.test(html), 'index.html 保留 #lpd-close');
ok(/\.layer-params-drawer\s*\{[^}]*position:\s*fixed/s.test(css), 'CSS：浮窗 position fixed');
ok(/\.layer-params-drawer \.sec\s*\{[^}]*border:\s*0/s.test(css), 'CSS：浮窗内层卡边框归零（单壳）');
ok(/\.lpf-grip\s*\{/.test(css) && /\.lpd-close\s*\{/.test(css), 'CSS：握把/关闭按钮样式存在');
ok(/document\.body\.appendChild\(draw\)/.test(ui), 'ui.js 把浮窗 portal 到 body');
ok(/function initParamFloat/.test(ui) && /function startFloatDrag/.test(ui), 'ui.js 浮窗拖拽实现存在');
ok(/function placeFloat/.test(ui) && /function clampFloatPos/.test(ui), 'ui.js 定位/夹紧实现存在');
ok(!/drawer\.scrollIntoView/.test(ui), 'ui.js 不再 scrollIntoView 浮窗');
ok(!/lpd-kind|lpd-name/.test(ui), 'ui.js 不再写图层名壳节点');

/* 5. 固定层清空与历史 */
ok(/onClearLayer/.test(main) && /clearPattern/.test(main) && /clearBase/.test(main),
  'main.js 有清空图案/底板实现');
ok(/NS\.ui\.confirm/.test(main), 'main.js 图案清空走确认框');
ok(/base:\s*\{[\s\S]{0,200}enabled:\s*state\.base\.enabled/.test(main), '历史快照包含 base 配置');
ok(/nextBase !== prevBase/.test(main), '历史恢复按 base 是否变化触发重建');
ok(/function confirmDialog/.test(ui) && /confirm:\s*confirmDialog/.test(ui), 'ui.js 导出 confirm()');

/* 6. Ctrl+C 与去重 */
ok(/onCopySelectedLayer/.test(main), 'main.js 有 onCopySelectedLayer');
ok(/k === 'c'[\s\S]{0,120}onCopySelectedLayer/.test(main), '快捷键 Ctrl+C 接入复制层');
ok((main.match(/function openLayerParams/g) || []).length === 1, 'openLayerParams 只定义 1 次');
ok((main.match(/function closeLayerParams/g) || []).length === 1, 'closeLayerParams 只定义 1 次');
ok((main.match(/function ensureLayerParams/g) || []).length === 1, 'ensureLayerParams 只定义 1 次');
ok((main.match(/onOpenLayerParams\(id\)/g) || []).length === 1, 'handlers 中 onOpenLayerParams 只 1 处');

/* 7. 右键菜单 + 五分布 */
ok(/js\/context-menu\.js/.test(html), 'index.html 引入 context-menu.js');
ok(/NS\.contextMenu\s*=\s*\{\s*open,\s*close,\s*isOpen/.test(menu), 'context-menu.js 导出 open/close/isOpen');
ok(/ctx-menu/.test(menu) && /submenu/.test(menu), 'context-menu.js 支持二级菜单');
ok(/contextmenu/.test(stack), 'layer-stack.js 有卡片右键');
ok(/data-newbox="straight"/.test(overlay) && /data-newbox="archUp"/.test(overlay) &&
  /data-newbox="archDown"/.test(overlay) && /data-newbox="ring"/.test(overlay) &&
  /data-newbox="diagonal"/.test(overlay), '框菜单含五种分布 chip');
ok(/initCanvasMenu/.test(overlay) && /createBoxWithLayout/.test(overlay),
  'selection-overlay.js 有画布右键与五分布创建');
ok(/boxPresetForLayout/.test(overlay) || /boxPresetForLayout/.test(stack),
  '新建框走 boxPresetForLayout');

/* 8. 顶栏与导出弹层 */
const header = (html.match(/<header class="topbar">[\s\S]*?<\/header>/) || [''])[0];
ok(header && !/sel-export-format/.test(header), '顶栏直接子元素无导出格式控件');
ok(header && !/sel-export-res/.test(header), '顶栏无导出分辨率控件');
ok(/id="export-pop"/.test(html), 'index.html 有 #export-pop');
ok(/id="sel-export-format"/.test(html) && /id="sel-export-bg"/.test(html) &&
  /id="sel-export-quality"/.test(html) && /id="sel-export-res"/.test(html),
  '导出弹层保留四个控件 id');
ok(/id="btn-export-confirm"/.test(html), '导出弹层有确认按钮');
ok(/\.export-pop\s*\{[^}]*position:\s*fixed/s.test(css), 'CSS：导出弹层 fixed');
ok(/\.topbar \.btn\s*\{[^}]*font-size:\s*13\.5px/s.test(css), 'CSS：顶栏按钮 13.5px');
ok(/\.topbar \.btn\s*\{[^}]*color:\s*#fff/s.test(css), 'CSS：顶栏按钮白字');
ok(/function initExportPopover/.test(ui) && /function openExportPop/.test(ui), 'ui.js 导出弹层实现');
ok(/btn-export'\)\.addEventListener\('click', \(\) => handlers\.onExport\(\)\)/.test(ui) === false,
  'ui.js 不再让导出按钮直接触发导出');
ok(/导出图片/.test(ui) && !/导出透明 PNG/.test(ui), 'ui.js 导出按钮文案统一为「导出图片」');

/* 9. 帮助文案 */
ok(/Ctrl\+C/.test(help), 'help.js 说明 Ctrl+C');
ok(/右键文本图层卡|右键.*画布/.test(help), 'help.js 说明右键新建文本框');
ok(!/悬停.*参数调试/.test(help), 'help.js 不再写「悬停卡片点参数调试」');

/* 10. 画布全域方案（S1-4 / S1-6）：定位胶囊 + 框出界虚线 + 取景纳入文本 */
ok(/id="text-locate"/.test(html), 'index.html 有「定位到文字」胶囊 #text-locate');
ok(/text-locate/.test(css), 'CSS 有 .text-locate 样式');
ok(/setTextLocateHint/.test(ui) && /setTextLocateHint:\s*setTextLocateHint|setTextLocateHint,/.test(ui), 'ui.js 导出 setTextLocateHint');
ok(/textNeedsLocate/.test(main) && /NS\.ui\.setTextLocateHint/.test(main), 'main.js 在 sync 中刷新定位提示');
ok(/textExtentRect/.test(main) && /NS\.textExtent\.contentExtent/.test(main), 'main.js 取景并入文本包围盒');
ok(/box-off/.test(css), 'CSS 有 .box-off（框部分在画布外）');
ok(/getViewUniforms/.test(rendererSrc), 'renderer.js 导出 getViewUniforms');
ok(/exportExtent/.test(main) && /viewModel/.test(exporterSrc), '导出使用并入文本的取景（exportExtent → viewModel.forExport）');
ok(/js\/text-extent\.js/.test(html), 'index.html 引入 text-extent.js');

/* 11. S2/S4 新增控件（材质光照开关 / 轮廓）
 * 2026-12-03 二期：材质同步按钮（同层/全部）已按用户要求删除，
 * 断言反转为「必须不存在」，防止被误加回来。 */
ok(!/id="btn-text-mat-layer"/.test(html) && !/id="btn-text-mat-all"/.test(html),
  '材质同步按钮（同层/全部）已移除');
ok(/id="chk-text-mat-on"/.test(html) && /textMatOn/.test(main), '文本材质总开关接线（chk-text-mat-on → textMatOn）');
ok(/id="chk-text-outline"/.test(html) && /id="text-outline-w"/.test(html) && /id="text-outline-color"/.test(html),
  '轮廓控件（开关/宽度/颜色）存在');
ok(/setP\('outline'/.test(ui), 'ui.js 轮廓控件写回 outline 字段');
/* 2026-12-03 三期：6 个版式预设与 5 种布局统一进「布局」下拉，
 * 且**全部套用到当前框**（不再新建），故断言改为校验 onApplyPresetToBox 链路。 */
ok(/onApplyPresetToBox/.test(ui) && /onApplyPresetToBox/.test(main),
  'ui.js → main.js 的 onApplyPresetToBox 链路存在');
ok(/id="sel-text-layout"[\s\S]*?value="preset-v2-/.test(html),
  '布局下拉含版式预设项（裸 id）');
ok(/id="sel-text-layout"[\s\S]*?value="layout:/.test(html),
  '布局下拉含 5 种布局项（layout: 前缀）');
ok(!/startsWith\('preset:'\)/.test(ui), '布局下拉不再用 preset: 新建分支');
ok(!/data-presetId/.test(ui), '预设按钮渲染已移除（data-presetId 不再出现）');

/* 12. 文本阴影参数：新控件 id 与 applyParam 分支（单层偏移） */
ok(/id="text-shadow-len"/.test(html) && /id="text-shadow-off-x"/.test(html),
  '阴影新控件（最大偏移/偏移）存在');
ok(/case 'textShadowLen'/.test(main) && /case 'textShadowOffset'/.test(main),
  'applyParam 支持 textShadowLen/Offset');
ok(/maxDist/.test(main) && /maxDist/.test(ui), '状态字段 maxDist 在 main/ui 双侧使用');
ok(/id="text-shadow-readout"/.test(html) && /id="light-readout"/.test(html), '阴影/光照读数元素存在');
ok(/azElFromPointer/.test(read('js/lighting.js')), 'lighting.js 提供 azElFromPointer 读数');

/* 13. F4 材质轻投影已随单层阴影一起移除（D5） */
ok(!/textShadowLightOn/.test(ui) && !/textShadowLightOn/.test(main), '轻投影开关已移除');

/* 14. F5 光照动画接线（预览开关 / 时长 / 导出） */
ok(/id="chk-light-anim"/.test(html) && /id="light-anim-seconds"/.test(html) && /id="btn-light-anim-export"/.test(html),
  '光照动画控件（预览/时长/导出）存在');
ok(/onLightAnim/.test(ui) && /onExportLightAnim/.test(ui), 'ui.js 转发 onLightAnim/onExportLightAnim');
ok(/function startLightAnim/.test(main) && /function exportLightAnim/.test(main), 'main.js 提供光照动画预览与导出');
ok(/captureFrame/.test(rendererSrc), 'renderer.js 提供 captureFrame（逐帧抓图）');
ok(/animLight/.test(main) && /lightProviderCtx/.test(main) && /animLight \|\| state\.light/.test(main),
  '预览光向走 animLight（不改 state.light）');
ok(/js\/anim-export\.js/.test(html), 'index.html 引入 anim-export.js');

console.log('\n' + pass + '/' + (pass + fail) + ' 通过');
process.exit(fail ? 1 : 0);
