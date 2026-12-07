/*!
 * test-mat-priority.cjs — 「材质优先」开关的接线契约（静态检查，不需要浏览器）
 *
 * 这个开关要同时改 6 个地方（markup / 片元 / shader.js / main.js / ui.js / help.js），
 * 漏一处不会报错，只会「点了没反应」或「导出与预览不一致」。本测试逐处守护。
 *
 * 运行：node test-mat-priority.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) { pass++; console.log('  PASS', msg); } else { fail++; console.error('  FAIL', msg); } };

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const shaderJs = fs.readFileSync(path.join(__dirname, 'js', 'shader.js'), 'utf8');
const mainJs = fs.readFileSync(path.join(__dirname, 'js', 'main.js'), 'utf8');
const uiJs = fs.readFileSync(path.join(__dirname, 'js', 'ui.js'), 'utf8');
const helpJs = fs.readFileSync(path.join(__dirname, 'js', 'help-content.js'), 'utf8');
const frag = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/)[1];
const fragBody = frag.replace(/\/\*[\s\S]*?\*\//g, ' ');

const TIP = '开启后材质基色优先，图案填充色不再覆盖材质';

console.log('— 1. 标记与文案 —');
ok(/<input[^>]*id="chk-mat-priority"[^>]*>/.test(html), 'index.html 存在 #chk-mat-priority');
ok(new RegExp(`title="${TIP}"`).test(html), 'tooltip 逐字等于用户给定文案');
ok(/id="chk-mat-priority"[^>]*>\s*材质优先/.test(html), '复选框标签为「材质优先」');
/* 必须位于「源文件」卡内（data-panel="source" 的 details 块中） */
/* 2026-12-07：data-panel 由 "src" 改名为 "source"，与 help 模块 id 对齐（test-help-coverage A1 要求） */
const srcBlock = html.match(/<details class="sec" data-panel="source"[\s\S]*?<\/details>/);
ok(!!srcBlock && /chk-mat-priority/.test(srcBlock[0]), '开关位于「源文件」卡内');

console.log('— 2. 片元 —');
ok(/uniform\s+float\s+uMatPriority\s*;/.test(frag), '片元声明 uniform float uMatPriority');
ok(/\(1\.0\s*-\s*uMatPriority\)/.test(fragBody), 'albedo 覆盖权重乘 (1.0 - uMatPriority)');
ok(/step\(0\.05,\s*chroma\)\s*\*\s*albedo\.a\s*\*\s*\(1\.0\s*-\s*uMatPriority\)/.test(fragBody),
  '权重表达式只在 albedo 覆盖分支（step(0.05,chroma) * albedo.a）上生效');

console.log('— 3. shader.js —');
ok(/uMatPriority\s*:\s*0/.test(shaderJs), 'createUniforms 预声明 uMatPriority: 0（默认关闭）');
ok(/u\.uMatPriority\s*=\s*opts\.matPriority != null \? \(opts\.matPriority \? 1 : 0\) : \(st\.matPriority \? 1 : 0\)/.test(shaderJs),
  'syncUniforms 写入 uMatPriority（逐图案覆盖优先，缺省回落全局）');

console.log('— 4. main.js —');
ok(/matPriority\s*:\s*false/.test(mainJs), '初始 state.matPriority = false（默认关闭）');
ok(/case\s*'matPriority'\s*:/.test(mainJs), 'applyParam 有 matPriority 分支');
ok(/state\.matPriority\s*=\s*!!value/.test(mainJs), '分支写入 state.matPriority = !!value');
ok(!/BASE_GEOM_KEYMAP[\s\S]{0,200}matPriority/.test(mainJs), 'matPriority 不在 BASE_GEOM_KEYMAP（不触发底座重建）');

console.log('— 5. ui.js —');
ok(/chk-mat-priority'\)\.addEventListener\('change'/.test(uiJs), 'bind 阶段挂了 change 监听');
ok(/onParam\('matPriority'/.test(uiJs), 'change 回传 handlers.onParam(\'matPriority\', …)');
ok(/\$\('chk-mat-priority'\)\.checked\s*=\s*!!state\.matPriority/.test(uiJs), 'resetAll 回写 checked（快照/重置后同步）');

console.log('— 6. help-content.js（帮助文案唯一真源） —');
ok(/材质优先/.test(helpJs), '帮助文案提到「材质优先」');
ok(/不影响区域填色|区域填色/.test(helpJs), '帮助文案写明不影响区域填色边界');

console.log('— 7. 默认关闭可达性（EXPORT 一致性） —');
ok(/uMatPriority/.test(shaderJs) && /uMatPriority/.test(frag), 'uniform 两端同名（导出与预览共用 syncUniforms）');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
