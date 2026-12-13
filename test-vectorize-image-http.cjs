/* 端到端冒烟：向已启动的 server（默认 8080）POST /api/ai/vectorize-image */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const zlib = require('zlib');

const PORT = Number(process.env.PORT || 8080);
const HOST = '127.0.0.1';
const ROOT = __dirname;

/**
 * 现造一张合法的 8-bit RGB PNG（黑白相间方块），给矢量化一个确定的输入。
 * 不依赖任何历史截图 / 素材文件，别人 clone 后也能跑。
 */
function makeCounterPng(w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);      // 每行 1 字节 filter + w*3 像素
  let o = 0;
  for (let y = 0; y < h; y++) {
    raw[o++] = 0;                                  // filter: None
    for (let x = 0; x < w; x++) {
      const on = ((x >> 4) + (y >> 4)) % 2 === 0;  // 16px 的黑白棋盘
      const v = on ? 255 : 0;
      raw[o++] = v; raw[o++] = v; raw[o++] = v;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0, 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;  // 8bit / RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* 2026-12-13：本测试要打真实的 /api/ai/vectorize-image。
 * 原做法要求「你先把 server 起在 8080」——别人 clone 后跑 npm test 会直接红。
 * 现在：先探一下端口；没人监听就自己起一个（临时数据目录，不碰 server/data），跑完关掉。 */
let child = null;
async function ensureServer() {
  const probe = () => new Promise(resolve => {
    const r = http.request({ host: HOST, port: PORT, path: '/api/ai/status', method: 'GET', timeout: 800 }, res => {
      res.resume(); resolve(true);
    });
    r.on('error', () => resolve(false));
    r.on('timeout', () => { r.destroy(); resolve(false); });
    r.end();
  });
  if (await probe()) return false;

  const os = require('os');
  const { spawn } = require('child_process');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'badge-vec-'));
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: path.join(ROOT, 'server'),
    env: Object.assign({}, process.env, {
      PORT: String(PORT), HOST, AI_PROVIDER: 'mock', WB_DATA_DIR: dataDir,
    }),
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 250));
    if (await probe()) return true;
  }
  throw new Error('自启的 server 在 15s 内没就绪（端口 ' + PORT + '）');
}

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
  const spawned = await ensureServer();
  if (spawned) console.log('  （端口 ' + PORT + ' 无人监听，本测试已自启临时 server）');

  /* 2026-12-13：原测试依赖 .screenshots/ui-refactor/ui-default.png 与 plan/.../1-school-badge.jpg
   * 两个历史素材——它们不在版本库里（.screenshots 是产物、plan 下的基线图也可能被清理），
   * 导致别人 clone 后跑不了。改为**测试自带素材**：现生成一张简单 PNG。
   * 这正是该测试要覆盖的链路（PNG 直传 → 矢量化 → svg），与图片来源无关。 */
  const pngBuf = makeCounterPng(64, 64);
  const r1 = await post('/api/ai/vectorize-image', { mime: 'image/png', data: pngBuf.toString('base64'), autoThreshold: true });
  const d1 = JSON.parse(r1.body);
  check(r1.status === 200 && d1.code === 0 && d1.data && d1.data.svg.includes('<svg'), 'PNG 直传返回 code:0 且 svg 非空');
  check(d1.data && d1.data.paths > 0, 'PNG paths > 0');

  const r2 = await post('/api/ai/vectorize-image', { data: pngBuf.toString('base64'), autoThreshold: true, preset: 'clean' });
  const d2 = JSON.parse(r2.body);
  check(r2.status === 200 && d2.code === 0 && d2.data.svg.includes('<svg'), 'PNG（无 mime）sniff 识别成功');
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
  if (child) { try { child.kill('SIGKILL'); } catch (e) { /* 已退出 */ } }
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('测试失败：', e && e.message);
  if (child) { try { child.kill('SIGKILL'); } catch (err) { /* 已退出 */ } }
  process.exit(1);
});
