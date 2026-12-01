/*!
 * test-export-config.cjs — 导出配置纯函数
 * 运行：node test-export-config.cjs
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'export-config.js'), 'utf8'));
const C = global.window.Badge.exportConfig;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

ok(!!C, '导出 exportConfig');
let c = C.normalizeExportConfig({});
ok(c.format === 'png' && c.size === 2048 && c.background === 'transparent' && c.quality === 0.92, '默认 PNG/2048/透明/0.92');
ok(C.normalizeExportConfig({ format: 'jpeg' }).background === 'white', 'JPEG 强制白底');
ok(C.normalizeExportConfig({ format: 'webp' }).background === 'transparent', 'WebP 允许透明');
ok(C.normalizeExportConfig({ size: 9999 }).size === 4096, '尺寸超限回 4096');
ok(C.normalizeExportConfig({ size: 1 }).size === 2048, '非法尺寸回 2048');
ok(C.normalizeExportConfig({ format: 'bmp' }).format === 'png', '非法格式回 PNG');
ok(Math.abs(C.normalizeExportConfig({ quality: 2 }).quality - 1) < 1e-9, '质量上限 1');
ok(Math.abs(C.normalizeExportConfig({ quality: 0 }).quality - 0.6) < 1e-9, '质量下限 0.6');
ok(C.normalizeExportConfig({ filename: 'a/b:c*.png' }).filename === 'a_b_c_.png', '文件名过滤非法字符');
ok(C.normalizeExportConfig({ format: 'jpeg' }).filename.endsWith('.jpg'), 'JPEG 扩展名 jpg');
ok(C.extForFormat('jpeg') === 'jpg' && C.extForFormat('png') === 'png', 'extForFormat');

/* ---- 回归：exporter.js 不得调用未定义的裸标识符 ---- */
/* 背景：exporter.js:306 曾调用从未定义的 ap()，点「导出图片」必抛 ReferenceError，
 * 而 node --check 只查语法、源码文本断言也查不出，故在此加静态守卫。 */
const expSrc = fs.readFileSync(path.join(__dirname, 'js', 'exporter.js'), 'utf8');

/* 收集 exporter.js 内的顶层声明（函数/变量/类） */
const declared = new Set();
for (const m of expSrc.matchAll(/(?:^|\n)\s*function\s+([A-Za-z_$][\w$]*)\s*\(/g)) declared.add(m[1]);
for (const m of expSrc.matchAll(/(?:^|\n)\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g)) declared.add(m[1]);
for (const m of expSrc.matchAll(/\(([A-Za-z_$][\w$]*)\)\s*=>/g)) declared.add(m[1]);
for (const m of expSrc.matchAll(/catch\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) declared.add(m[1]);
for (const m of expSrc.matchAll(/for\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);
/* 函数参数（简化：取每对括号里的首个标识符） */
for (const m of expSrc.matchAll(/function\s*[A-Za-z_$\w]*\s*\(([^)]*)\)/g)) {
  for (const p of m[1].split(',')) {
    const n = p.trim().split(/[=\s:]/)[0];
    if (/^[A-Za-z_$][\w$]*$/.test(n)) declared.add(n);
  }
}

/* 已知的全局/外部依赖 */
const externals = new Set(['Number', 'String', 'Boolean', 'Math', 'Date', 'Object', 'Array', 'JSON',
  'Set', 'Map', 'Promise', 'Error', 'TypeError', 'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'console', 'document', 'window',
  'performance', 'PIXI', 'Uint8Array', 'Uint8ClampedArray', 'Float32Array', 'Int32Array',
  'undefined', 'NaN', 'Infinity', 'if', 'for', 'while', 'switch', 'catch', 'typeof', 'return',
  'new', 'delete', 'void', 'do', 'else', 'try']);

/* 只检查高危名字（避免噪音）：曾出过问题的 ap，以及常见的「以为有其实没有」的别名 */
const hot = ['ap', 'activePattern', 'loadSvg', 'state', 'renderer', 'shader'];
const undefinedCalls = hot.filter(name =>
  !declared.has(name) && !externals.has(name) &&
  new RegExp('(?<![.\\w$])' + name + '\\s*\\(').test(expSrc));

ok(undefinedCalls.length === 0,
  'exporter.js 不调用未定义标识符' + (undefinedCalls.length ? '（发现：' + undefinedCalls.join(',') + '）' : ''));

/* 无图案判定必须基于 patternItems，而不是已废弃的单值字段 */
ok(/hasVisiblePattern/.test(expSrc) && /state\.patternItems/.test(expSrc),
  '导出无图案判定使用 patternItems');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
