/*!
 * test-ai-validate.cjs — 灰度合规三态（P1-2）
 * 运行：node test-ai-validate.cjs
 * 覆盖：灰度/彩色 PNG、灰度/彩色 JPEG、未知格式、截断图片、尺寸返回。
 */
'use strict';

const path = require('path');
const { PNG } = require('./server/node_modules/pngjs');
const jpeg = require('./server/node_modules/jpeg-js');

let V;
try {
  V = require('./server/ai/validate.js');
} catch (e) {
  console.error('FAIL: server/ai/validate.js 未实现 — ' + e.code);
  process.exit(1);
}

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);

function pngWith(fn, w = 8, h = 8) {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const c = fn(x, y);
      png.data[i] = c[0]; png.data[i + 1] = c[1]; png.data[i + 2] = c[2]; png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}
function jpegWith(fn, w = 8, h = 8) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const c = fn(x, y);
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
    }
  }
  return jpeg.encode({ data, width: w, height: h }, 92).data;
}

/* 1. 灰度 PNG */
const grayPng = pngWith(() => [128, 128, 128]);
const r1 = V.validate(grayPng, 'image/png');
eq(r1.is_valid, true, '灰度 PNG is_valid=true');
eq(r1.color_ratio, 0, '灰度 PNG color_ratio=0');
eq(r1.width, 8, '灰度 PNG width=8');
eq(r1.height, 8, '灰度 PNG height=8');

/* 2. 彩色 PNG（全红） */
const redPng = pngWith(() => [255, 0, 0]);
const r2 = V.validate(redPng, 'image/png');
eq(r2.is_valid, false, '彩色 PNG is_valid=false');
eq(r2.color_ratio, 1, '彩色 PNG color_ratio=1');

/* 3. 半彩色 PNG：32/64 像素 */
const halfPng = pngWith((x) => (x < 4 ? [255, 0, 0] : [128, 128, 128]));
const r3 = V.validate(halfPng, 'image/png');
eq(r3.is_valid, false, '半彩色 PNG is_valid=false');
eq(r3.color_ratio, 0.5, '半彩色 PNG color_ratio=0.5');

/* 4. 灰度 JPEG */
const grayJpeg = jpegWith(() => [200, 200, 200]);
const r4 = V.validate(grayJpeg, 'image/jpeg');
eq(r4.is_valid, true, '灰度 JPEG is_valid=true');
ok(r4.color_ratio <= 0.01, '灰度 JPEG 彩色占比 ≤0.01');
eq(r4.width, 8, '灰度 JPEG width=8');

/* 5. 彩色 JPEG */
const redJpeg = jpegWith(() => [255, 0, 0]);
const r5 = V.validate(redJpeg, 'image/jpeg');
eq(r5.is_valid, false, '彩色 JPEG is_valid=false');
ok(r5.color_ratio > 0.9, '彩色 JPEG 彩色占比 >0.9');

/* 6. 未知格式 */
const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 2, 3, 4]);
const r6 = V.validate(gif, 'image/gif');
eq(r6.is_valid, null, 'GIF is_valid=null');
ok(String(r6.note).length > 0, 'GIF 带 note');
eq(r6.color_ratio, 0, 'GIF color_ratio=0');

/* 7. 截断 PNG */
const r7 = V.validate(grayPng.slice(0, 20), 'image/png');
eq(r7.is_valid, null, '截断 PNG is_valid=null');

/* 8. 空 buffer */
const r8 = V.validate(Buffer.alloc(0), 'image/png');
eq(r8.is_valid, null, '空 buffer is_valid=null');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
