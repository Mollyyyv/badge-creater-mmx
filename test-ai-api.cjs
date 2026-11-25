/*!
 * test-ai-api.cjs — 路由与参数契约（P0-2 / P0-5）
 * 运行：node test-ai-api.cjs
 * 启动独立后端（端口 8137，独立额度文件），不碰用户 .quota.json。
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PORT = 8137;
const BASE = `http://127.0.0.1:${PORT}`;
const QUOTA_REL = '.tmp/test-ai-quota.json';
const QUOTA_ABS = path.join(ROOT, QUOTA_REL);

fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
try { fs.unlinkSync(QUOTA_ABS); } catch (e) { /* ENOENT */ }

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const srv = spawn(process.execPath, ['server/server.js'], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    AI_PROVIDER: 'mock',
    AI_DAILY_LIMIT: '2',
    AI_QUOTA_FILE: QUOTA_REL,
    DOUBAO_API_KEY: '',
  },
  // 沙箱下 piped stdio 会 EPERM；测试不依赖子进程日志
  stdio: 'ignore',
});

async function post(body) {
  const r = await fetch(BASE + '/api/ai/text2image', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

async function waitUp() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(BASE + '/api/ai/status');
      if (r.ok) return await r.json();
    } catch (e) { /* 等待 */ }
    await sleep(250);
  }
  throw new Error('后端未就绪（端口 ' + PORT + '）');
}

(async () => {
  const status = await waitUp();

  /* 1. status 契约 */
  eq(status.code, 0, 'status code=0');
  eq(status.version, 2, 'status version=2');
  eq(status.configured.mock, true, 'mock 已配置');
  eq(status.configured.doubao, false, '清空密钥后 doubao 未配置');
  eq(status.limits.max_prompt, 120, 'limits.max_prompt=120');
  eq(status.limits.max_batch, 2, 'limits.max_batch=2');
  ok(JSON.stringify(status.limits.sizes) === JSON.stringify(['1024x1024', '2048x2048']), 'sizes 两档');

  /* 2. mock 生成 */
  const g1 = await post({ model: 'mock', prompt: '盾牌纹样，中央五角星', size: '1024x1024', detail: 'standard', batch: 1 });
  eq(g1.status, 200, 'mock 生成 HTTP 200');
  eq(g1.body.code, 0, 'mock 生成 code=0');
  eq(g1.body.provider, 'mock', 'provider=mock');
  eq(g1.body.fallback, false, 'fallback=false');
  ok(String(g1.body.prompt_used).startsWith('【主体】盾牌纹样，中央五角星'), 'prompt_used 主体前置');
  ok(String(g1.body.prompt_used).includes('【禁止】'), 'prompt_used 含禁止段');
  eq(g1.body.data.length, 1, '单张请求返回 1 张');
  ok(/^img_\d+$/.test(g1.body.data[0].id || ''), 'data[0].id 形如 img_N');
  eq(g1.body.data[0].mime, 'image/png', 'mock MIME=png');
  ok(g1.body.data[0].bytes > 1000, '图片字节数 >1000');
  eq(g1.body.batch_ignored, false, 'batch=1 不标记 ignored');
  ok(typeof g1.body.elapsed_ms === 'number' && g1.body.elapsed_ms >= 0, 'elapsed_ms 为数字');
  eq(g1.body.quota.today_used, 1, '额度用 1 张');

  /* 3. batch=2 仍只回 1 张，但标记 ignored */
  const g2 = await post({ model: 'mock', prompt: '麦穗五角星', size: '1024x1024', detail: 'simple', batch: 2 });
  eq(g2.status, 200, 'batch=2 HTTP 200');
  eq(g2.body.data.length, 1, 'batch=2 仍只回 1 张');
  eq(g2.body.batch_ignored, true, 'batch=2 标记 batch_ignored');
  eq(g2.body.quota.today_used, 2, '额度用 2 张');

  /* 4. 额度耗尽（limit=2） */
  const g3 = await post({ model: 'mock', prompt: '书本火炬', size: '1024x1024', detail: 'standard' });
  eq(g3.status, 429, '额度耗尽 HTTP 429');
  eq(g3.body.code, 10001, '额度耗尽 code=10001');
  eq(g3.body.quota.remain, 0, 'quota.remain=0');

  /* 5. 参数校验先于额度（即使额度为 0 也返回参数错） */
  const e1 = await post({ model: 'mock', prompt: '   ', size: '1024x1024' });
  eq(e1.status, 400, '空提示词 HTTP 400');
  eq(e1.body.code, 10002, '空提示词 code=10002');

  const e2 = await post({ model: 'mock', prompt: '徽'.repeat(121), size: '1024x1024' });
  eq(e2.status, 400, '121 字 HTTP 400');
  eq(e2.body.code, 10002, '121 字 code=10002');

  const e3 = await post({ model: 'mock', prompt: '五角星', size: '512x512' });
  eq(e3.status, 400, '非法尺寸 HTTP 400');
  eq(e3.body.code, 10005, '非法尺寸 code=10005');

  const e4 = await post({ model: 'mock', prompt: '五角星', size: '1024x1024', detail: 'ultra' });
  eq(e4.status, 400, '非法 detail HTTP 400');
  eq(e4.body.code, 10002, '非法 detail code=10002');

  const e5 = await post({ model: 'nope', prompt: '五角星', size: '1024x1024' });
  eq(e5.status, 400, '未知模型 HTTP 400');
  eq(e5.body.code, 10002, '未知模型 code=10002');

  const e6 = await post({ model: 'doubao-image', prompt: '五角星', size: '1024x1024' });
  eq(e6.status, 400, '未配置 doubao HTTP 400');
  eq(e6.body.code, 10003, '未配置 doubao code=10003');
  ok(String(e6.body.msg).includes('DOUBAO_API_KEY'), '未配置提示变量名');

  /* 6. 图片读取 */
  const img = await fetch(BASE + g1.body.data[0].img_url);
  eq(img.status, 200, '图片读取 200');
  eq(img.headers.get('content-type'), 'image/png', '图片 Content-Type=png');
  const buf = Buffer.from(await img.arrayBuffer());
  ok(buf.length > 1000 && buf.slice(0, 4).toString('hex') === '89504e47', '图片内容为 PNG');

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  srv.kill();
  try { fs.unlinkSync(QUOTA_ABS); } catch (e) { /* ENOENT */ }
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('FAIL: ' + (e && e.stack));
  srv.kill();
  try { fs.unlinkSync(QUOTA_ABS); } catch (e) { /* ENOENT */ }
  process.exit(1);
});
