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

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
