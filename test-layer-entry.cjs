/*!
 * test-layer-entry.cjs — P0 静态验收：图层入口与参数抽屉（不依赖浏览器）
 * 断言 index.html / main.js / ui.js / layer-stack.js 的关键契约存在或已删除。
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
const stack = read('js/layer-stack.js');
const main = read('js/main.js');

/* 1. 顶栏四模式按钮删除 */
ok(!/id="layer-mode-seg"/.test(html), 'index.html 无 #layer-mode-seg');
ok(!/layer-mode-seg/.test(ui), 'ui.js 不再引用 layer-mode-seg');

/* 2. 参数抽屉与暂存区 */
ok(/id="layer-params-drawer"/.test(html), 'index.html 有 #layer-params-drawer');
ok(/id="layer-param-slot"/.test(html), 'index.html 有 #layer-param-slot');
ok(/id="param-stash"/.test(html), 'index.html 有 #param-stash');
ok(/showLayerParams|onOpenLayerParams/.test(ui + main), '存在 showLayerParams/onOpenLayerParams 契约');
ok(/paramsLayerId/.test(main), 'main.js 状态含 paramsLayerId');

/* 3. 参数卡迁移：init 时把 6 张卡移入 stash */
for (const key of ['base', 'shape', 'region', 'mat', 'tex', 'text']) {
  ok(new RegExp(`data-panel="${key}"`).test(html), `index.html 仍保留 data-panel="${key}"（供迁移）`);
}
ok(/param-stash/.test(ui), 'ui.js 使用 param-stash 做迁移');

/* 4. 图层卡「参数调试」按钮 */
ok(/layer-params-btn/.test(stack), 'layer-stack.js 渲染参数调试按钮');
ok(/onOpenLayerParams/.test(stack), 'layer-stack.js 转发 onOpenLayerParams');
ok(/kind === 'group'|kind !== 'text'/.test(stack), 'layer-stack.js 支持整体卡');

/* 5. 整体卡入口 */
ok(/id: 'group'/.test(stack) || /id: "group"/.test(stack), 'layer-stack.js items 含 group');

/* 6. LUT 兜底：不再按 rg 判空传 null；S2 起必须带 liveMat（INHERIT 槽 s=7） */
ok(!/rg\s*\?\s*NS\.regionize\.regionLutPixels\(rg\)\s*:\s*null/.test(main),
  'main.js 预览 LUT 不再回落 null');
ok(/regionLutPixels\(ap \? ap\.regionGraph : null,\s*state\.mat\)/.test(main), 'main.js 预览 LUT 传 liveMat（INHERIT s=7）');
const exporter = read('js/exporter.js');
ok(/const lutOut = NS\.regionize\.regionLutPixels\(items\[0\] && items\[0\]\.regionGraph,\s*state\.mat\);/.test(exporter) &&
  !/if \(state\.regionGraph\) \{\s*\n\s*const lutOut/.test(exporter),
  'exporter.js 导出 LUT 无条件生成且带 liveMat');

/* 7. 文本属性卡不再被 prepend 回参数页 */
ok(!/paneParams\.prepend\(textSec\)/.test(ui), 'ui.js 不再把文本属性卡 prepend 到参数页');

/* 8. 文本交互：新建聚焦 / 实时预览 / 提交入历史 */
ok(/onBeginTextEdit/.test(main) && /onPreviewTextContent/.test(main) && /onCommitTextEdit/.test(main),
  'main.js 提供输入会话 API');
ok(/focusTextEditor/.test(ui) && /schedulePreview/.test(ui), 'ui.js 提供聚焦与实时预览');
ok(/addEventListener\('contextmenu'/.test(read('js/selection-overlay.js')), 'selection-overlay.js 有右键菜单');
ok(/syncMenu/.test(read('js/selection-overlay.js')), 'selection-overlay.js 有菜单回填');
ok(!/makeFloatBar/.test(read('js/selection-overlay.js')), '旧常驻浮动条已删除');

/* 9. 字体注册表接入 */
ok(/js\/fonts\.js/.test(html), 'index.html 引入 js/fonts.js');
ok(/NS\.fonts\.groups/.test(ui), 'ui.js 使用字体注册表');
ok(/onSetTextFont/.test(main), 'main.js 提供字体切换');
ok(!/<option value="sans-serif">无衬线/.test(html), '字体下拉不再硬编码');

/* 10. P0 手感：增量旋转 / PPT 缩放 / 去 ghost */
const overlay = read('js/selection-overlay.js');
ok(/rotationFromDrag/.test(overlay), '旋转使用增量手势（不跳角）');
ok(/resizeRect/.test(overlay), '缩放使用纯函数 resizeRect');
ok(/fit: 'text'/.test(overlay), '缩放后保持框随文字（不设裁剪边界）');
ok(!/ghost: state\.layerMode === 'text'/.test(main), '文本层不再 ghost 压暗');
ok(!/setLayerAlpha\(0\.35/.test(main), '进入文本层不压暗图案/底板');
ok(/text-gesture\.js/.test(html), 'index.html 引入 js/text-gesture.js');

/* 11. 五种布局 / 可视化手柄 */
ok(!/class="layerbar"/.test(html), '顶栏 layerbar 已删除');
ok(!/chk-pattern-visible|chk-base-visible|chk-text-visible|id="chk-unlit"/.test(html), '顶栏四个显隐/线稿勾选已删除');
ok(/chk-unlit-side/.test(html), '线稿预览已迁到侧栏');
const bake = read('js/text-bake.js');
ok(/value="ring"/.test(html) && /value="diagonal"/.test(html), '布局下拉含整圈/斜排');
ok(!/value="bezier"/.test(html) && !/value="arc"/.test(html), '旧弧排/贝塞尔从 UI 移除');
ok(/text-ring-radius/.test(html) && /text-flow-angle/.test(html) && /text-glyph-skew/.test(html), '侧栏含环字/走势/倾斜控件');
ok(/id="layout-chips"/.test(html) && (html.match(/class="layout-chip"/g) || []).length === 5, '布局区有 5 个快捷 chip');
ok(/id="text-orient-chips"/.test(html) && /data-orient="out"/.test(html) && /data-orient="in"/.test(html), '朝向正向/反向按钮');
ok(/data-kind="archUp"/.test(html) && /data-kind="archDown"/.test(html), '上弧/下弧按钮存在');
ok(/showSaveFilePicker/.test(exporter) && /showExportFallback/.test(exporter), '导出有 Picker/安全兜底');
ok(/layerId:\s*l\.id,\s*boxId:\s*b\.id/.test(main), '合成排除按 layerId+boxId');
ok(/NS\.textLayoutV4\.layoutText/.test(bake), '烘焙走 text-layout-v4');
ok(/addLayoutGuide/.test(overlay) && /data-lh|dataset\.lh/.test(overlay), '选中框含布局参考线/控制点');
ok(/archCurvatureFromDrag/.test(overlay) && /ringRadiusFromDrag/.test(overlay) && /skewFromDrag/.test(overlay), '布局控制点映射到参数');
ok(/borderWidth:\s*60/.test(main) && !/borderWidth:\s*28/.test(main), '底座边框宽度默认 60');
ok(/snap\.base\.borderWidth\s*:\s*60/.test(main), '快照载入缺省回落 60');

console.log(`\n${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
