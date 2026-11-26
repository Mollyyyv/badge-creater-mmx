/* 端到端冒烟：向已启动的 server（默认 8080）POST /api/ai/vectorize-image */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const PORT = Number(process.env.PORT || 8080);
const HOST = '127.0.0.1';
const ROOT = __dirname;

function post(p, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: HOST, port: PORT, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, res => {
      let buf = '';
      res.on('data', c => buf += c);
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

(async () => {
  let pass = 0, fail = 0;
  const check = (c, m) => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } };

  const pngPath = path.join(ROOT, '.screenshots', 'ui-refactor', 'ui-default.png');
  const pngBuf = fs.readFileSync(pngPath);
  const r1 = await post('/api/ai/vectorize-image', { mime: 'image/png', data: pngBuf.toString('base64'), autoThreshold: true });
  const d1 = JSON.parse(r1.body);
  check(r1.status === 200 && d1.code === 0 && d1.data && d1.data.svg.includes('<svg'), 'PNG 直传返回 code:0 且 svg 非空');
  check(d1.data && d1.data.paths > 0, 'PNG paths > 0');

  const jpgPath = path.join(ROOT, 'plan', '2026-11-25_AI文生图第一轮优化方案', 'baseline', 'acceptance', '1-school-badge.jpg');
  const jpgBuf = fs.readFileSync(jpgPath);
  const r2 = await post('/api/ai/vectorize-image', { data: jpgBuf.toString('base64'), autoThreshold: true, preset: 'clean' });
  const d2 = JSON.parse(r2.body);
  check(r2.status === 200 && d2.code === 0 && d2.data.svg.includes('<svg'), 'JPEG（无 mime）sniff 识别成功');
  check(d2.data.preset === 'clean', 'clean 预设回显');

  const r3 = await post('/api/ai/vectorize-image', { mime: 'image/png', data: pngBuf.toString('base64'), autoThreshold: true, invert: true });
  const d3 = JSON.parse(r3.body);
  check(d3.code === 0 && d3.data.invert === true, 'invert=true 回显');

  const r4 = await post('/api/ai/vectorize-image', { data: '!!!not-base64!!!' });
  const d4 = JSON.parse(r4.body);
  // Buffer.from 会静默跳过非法 base64 字符，剩下极短字节命中「不支持格式」→ 422/10004
  check(d4.code === 10004 && (r4.status === 400 || r4.status === 422), '垃圾 base64 → 400/422 code:10004');

  const gifPad = Buffer.concat([Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), Buffer.alloc(32)]);
  const r5 = await post('/api/ai/vectorize-image', { data: gifPad.toString('base64') });
  const d5 = JSON.parse(r5.body);
  check(r5.status === 422 && d5.code === 10004, '非图片魔数 → 422/10004');

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('连接失败（server 未运行？）', e.message); process.exit(1); });
