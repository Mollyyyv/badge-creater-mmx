/*!
 * test-ai-api.cjs — 路由与参数契约（v3：提示词 v2 · 批量 1–4 · 变体 · 审美画像）
 * 运行：node test-ai-api.cjs
 * 启动独立后端（端口 8137，独立额度 / 缓存 / 画像文件），不碰用户 .quota.json 与 .prefs.json。
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PORT = 8137;
const BASE = `http://127.0.0.1:${PORT}`;
const QUOTA_REL = '.tmp/test-ai-quota.json';
const CACHE_REL = '.tmp/test-ai-cache-' + Date.now().toString(36);
const PREFS_REL = '.tmp/test-ai-prefs-' + Date.now().toString(36) + '.json';
/* P0-3 起 server.js 启动即开库；必须给独立 WB_DB_FILE，否则会写进生产目录 server/data */
const DB_REL = '.tmp/ai-api-db-' + Date.now().toString(36) + '/badge.db';
const QUOTA_ABS = path.join(ROOT, QUOTA_REL);
const PREFS_ABS = path.join(ROOT, PREFS_REL);

fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
try { fs.unlinkSync(QUOTA_ABS); } catch (e) { /* ENOENT */ }
try { fs.unlinkSync(PREFS_ABS); } catch (e) { /* ENOENT */ }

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
    AI_DAILY_LIMIT: '5',
    AI_QUOTA_FILE: QUOTA_REL,
    AI_CACHE_DIR: CACHE_REL,
    AI_PREFS_FILE: PREFS_REL,
    WB_DB_FILE: DB_REL,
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
async function postJson(pathname, body) {
  const r = await fetch(BASE + pathname, {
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

  /* 1. status 契约（v4：P0-3 引入数据库，version 3 → 4 为计划声明的契约升级） */
  eq(status.code, 0, 'status code=0');
  eq(status.version, 4, 'status version=4');
  /* P0-3 新增 db 段：测试库在 .tmp 下、开库正常 → ok=true；其余字段未动 */
  ok(status.db && status.db.ok === true, 'status.db.ok=true（数据库段新增）');
  eq(status.configured.mock, true, 'mock 已配置');
  eq(status.configured.doubao, false, '清空密钥后 doubao 未配置');
  eq(status.limits.max_prompt, 200, 'limits.max_prompt=200');
  eq(status.limits.max_total, 1000, 'limits.max_total=1000');
  eq(status.limits.max_batch, 4, 'limits.max_batch=4');
  ok(JSON.stringify(status.limits.sizes) === JSON.stringify(['1024x1024', '2048x2048']), 'sizes 两档');
  eq(status.prompts.version, 'v2', 'prompts.version=v2');
  ok(Array.isArray(status.prompts.duplicate_terms) && status.prompts.duplicate_terms.includes('外框'), 'prompts.duplicate_terms 含「外框」');
  ok(Array.isArray(status.prompts.axes) && status.prompts.axes.length === 6, 'prompts.axes 六轴');
  eq(status.prefs.total_choices, 0, '初始画像 0 次选择');

  /* 2. mock 生成（v2 七段 + 变体 + 分组） */
  const g1 = await post({ model: 'mock', prompt: '盾牌纹样，中央五角星', size: '1024x1024', detail: 'standard', batch: 1, variantIndex: 0 });
  eq(g1.status, 200, 'mock 生成 HTTP 200');
  eq(g1.body.code, 0, 'mock 生成 code=0');
  eq(g1.body.provider, 'mock', 'provider=mock');
  eq(g1.body.fallback, false, 'fallback=false');
  ok(String(g1.body.prompt_used).startsWith('【主体】盾牌纹样，中央五角星'), 'prompt_used 主体前置');
  ok(String(g1.body.prompt_used).includes('【禁止】'), 'prompt_used 含禁止段');
  ok(String(g1.body.prompt_used).includes('【线条】') && String(g1.body.prompt_used).includes('【用色】'), 'prompt_used 含 v2 线条/用色段');
  ok(String(g1.body.prompt_used).includes('60%–70%'), 'prompt_used 含占画比');
  eq(g1.body.data.length, 1, '单张请求返回 1 张');
  ok(/^img_[a-z0-9]+_[a-z0-9]{6}$/.test(g1.body.data[0].id || ''), 'data[0].id 形如 img_<base36>_<6hex>');
  eq(g1.body.data[0].mime, 'image/png', 'mock MIME=png');
  ok(g1.body.data[0].bytes > 1000, '图片字节数 >1000');
  ok(typeof g1.body.data[0].prompt_used === 'string' && g1.body.data[0].prompt_used.includes('【主体】'), 'data[0].prompt_used 已回传');
  ok(/^grp_[a-z0-9]+_[a-z0-9]{6}$/.test(g1.body.group_id || ''), 'group_id 形如 grp_<base36>_<6hex>');
  ok(g1.body.variant && typeof g1.body.variant.id === 'string', '响应回显 variant');
  eq(g1.body.batch_clamped, false, 'batch=1 不标记 clamped');
  eq(g1.body.batch_ignored, false, '兼容字段 batch_ignored=false');
  ok(typeof g1.body.elapsed_ms === 'number' && g1.body.elapsed_ms >= 0, 'elapsed_ms 为数字');
  eq(g1.body.quota.today_used, 1, '额度用 1 张');
  eq(g1.body.data[0].group_id, g1.body.group_id, 'sidecar 带同一 group_id');

  /* 3. 同一描述 N=3：两张 prompt_used 不同（变体各偏一个轴），且都保留完整约束 */
  const g2a = await post({ model: 'mock', prompt: '书本与火炬', size: '1024x1024', detail: 'standard', batch: 3, variantIndex: 0, groupId: 'grp_test_abc123' });
  const g2b = await post({ model: 'mock', prompt: '书本与火炬', size: '1024x1024', detail: 'standard', batch: 3, variantIndex: 1, groupId: 'grp_test_abc123' });
  eq(g2a.status, 200, 'batch=3 第 1 张 HTTP 200');
  eq(g2b.status, 200, 'batch=3 第 2 张 HTTP 200');
  eq(g2a.body.group_id, 'grp_test_abc123', '前端 groupId 被采用');
  ok(g2a.body.variant.id !== g2b.body.variant.id, 'variantIndex 1 与 0 的变体不同');
  ok(g2a.body.prompt_used !== g2b.body.prompt_used, '两张 prompt_used 不同');
  ok(g2a.body.prompt_used.includes('【构图】') && g2b.body.prompt_used.includes('【禁止】'), '变体仍保留完整七段');
  eq(g2a.body.quota.today_used, 2, '额度用 2 张');
  eq(g2b.body.quota.today_used, 3, '额度用 3 张');

  /* 4. 额度耗尽（limit=5：已用 3 张，再生成 2 张用满，第 6 张被限流） */
  const g4 = await post({ model: 'mock', prompt: '额度测试一', size: '1024x1024', detail: 'standard' });
  eq(g4.body.code, 0, '第 4 张仍可生成');
  const g5 = await post({ model: 'mock', prompt: '额度测试二', size: '1024x1024', detail: 'standard' });
  eq(g5.body.code, 0, '第 5 张仍可生成');
  eq(g5.body.quota.remain, 0, '用满后 remain=0');
  const g3 = await post({ model: 'mock', prompt: '书本火炬', size: '1024x1024', detail: 'standard' });
  eq(g3.status, 429, '额度耗尽 HTTP 429');
  eq(g3.body.code, 10001, '额度耗尽 code=10001');
  eq(g3.body.quota.remain, 0, 'quota.remain=0');

  /* 5. 参数校验先于额度（即使额度为 0 也返回参数错） */
  const e1 = await post({ model: 'mock', prompt: '   ', size: '1024x1024' });
  eq(e1.status, 400, '空提示词 HTTP 400');
  eq(e1.body.code, 10002, '空提示词 code=10002');

  const e2 = await post({ model: 'mock', prompt: '徽'.repeat(201), size: '1024x1024' });
  eq(e2.status, 400, '201 字 HTTP 400');
  eq(e2.body.code, 10002, '201 字 code=10002');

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

  /* 5.5 上游错误归类是纯函数层的事；这里校验归一化契约：raw 只在有值时出现 */
  const { classifyUpstreamError } = require('./server/ai/providers.js');
  const overdue = classifyUpstreamError('The request failed because your account has an overdue balance.');
  ok(overdue && overdue.upstreamCode === 'AccountOverdueError', '欠费错误被归类');
  ok(overdue && overdue.text.includes('欠费') && !overdue.text.includes('overdue'), '归类文案为中文且不含英文原文');

  /* 6. 结果列表（1 + 2 + 2 = 5 条） */
  const results = await (await fetch(BASE + '/api/ai/results?limit=10')).json();
  eq(results.code, 0, 'results code=0');
  eq(results.data.length, 5, 'results 返回 5 条');
  eq(results.data[0].id, g5.body.data[0].id, 'results 倒序（最新在前）');
  eq(results.data[0].prompt, '额度测试二', 'results 带原始 prompt');
  eq(results.data[0].provider, 'mock', 'results 带 provider');
  ok(results.data.every(m => typeof m.prompt_used === 'string'), 'results 每条带 prompt_used');
  ok(results.data.some(m => m.group_id === 'grp_test_abc123'), 'results 带 group_id');
  ok(results.data.every(m => typeof m.preferred === 'boolean'), 'results 每条带 preferred');

  /* 7. 首选 + 画像 */
  const pref = await postJson('/api/ai/prefer', { imageId: g2a.body.data[0].id, groupId: 'grp_test_abc123' });
  eq(pref.status, 200, 'prefer HTTP 200');
  eq(pref.body.code, 0, 'prefer code=0');
  eq(pref.body.data.image.preferred, true, '首选图 preferred=true');
  eq(pref.body.data.prefs.total_choices, 1, '画像记录 1 次选择');
  ok(Array.isArray(pref.body.applied), 'prefer 返回 applied 数组');
  ok(fs.existsSync(PREFS_ABS), '画像文件已落盘');

  const pref2 = await postJson('/api/ai/prefer', { imageId: g2b.body.data[0].id, groupId: 'grp_test_abc123' });
  eq(pref2.body.data.prefs.total_choices, 2, '第二次选择累计到 2');
  const listAfter = await (await fetch(BASE + '/api/ai/results?limit=10')).json();
  const chosenCount = listAfter.data.filter(m => m.group_id === 'grp_test_abc123' && m.preferred).length;
  eq(chosenCount, 1, '同组只有 1 张 preferred（旧首选被取消）');
  ok(listAfter.data.find(m => m.id === g2b.body.data[0].id).preferred === true, '最新首选为第 2 张');

  const prefsGet = await (await fetch(BASE + '/api/ai/prefs')).json();
  eq(prefsGet.code, 0, 'GET /prefs code=0');
  eq(prefsGet.data.total_choices, 2, 'GET /prefs 次数 2');
  eq(prefsGet.recovered, false, 'GET /prefs recovered=false');
  ok(Array.isArray(prefsGet.data.axes) && prefsGet.data.axes.length === 6, 'GET /prefs 六个轴');

  const resetBad = await postJson('/api/ai/prefs/reset', {});
  eq(resetBad.status, 400, 'reset 缺 confirm → 400');
  eq(resetBad.body.code, 10002, 'reset 缺 confirm → 10002');
  const resetAxis = await postJson('/api/ai/prefs/reset', { confirm: true, axis: 'nope' });
  eq(resetAxis.status, 400, 'reset 未知轴 → 400');
  const reset = await postJson('/api/ai/prefs/reset', { confirm: true });
  eq(reset.body.code, 0, 'reset code=0');
  eq(reset.body.data.total_choices, 0, 'reset 后次数归零');
  const pref404 = await postJson('/api/ai/prefer', { imageId: 'img_nope_000000' });
  eq(pref404.status, 404, 'prefer 不存在的图 → 404');
  const pref400 = await postJson('/api/ai/prefer', {});
  eq(pref400.status, 400, 'prefer 缺 imageId → 400');

  /* 8. 图片读取与下载头 */
  const img = await fetch(BASE + g1.body.data[0].img_url);
  eq(img.status, 200, '图片读取 200');
  eq(img.headers.get('content-type'), 'image/png', '图片 Content-Type=png');
  const buf = Buffer.from(await img.arrayBuffer());
  ok(buf.length > 1000 && buf.slice(0, 4).toString('hex') === '89504e47', '图片内容为 PNG');

  const dl = await fetch(BASE + g1.body.data[0].img_url + '?download=1');
  ok(String(dl.headers.get('content-disposition') || '').includes('attachment'), 'download=1 返回附件头');
  ok(String(dl.headers.get('content-disposition') || '').includes(g1.body.data[0].id), '下载文件名含 id');

  /* 9. 矢量化契约 */
  const v1 = await (await fetch(BASE + '/api/ai/vectorize', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ imageId: g1.body.data[0].id, autoThreshold: true }),
  })).json();
  eq(v1.code, 0, '矢量化 code=0');
  ok(String(v1.data.svg).includes('<svg'), '矢量化返回 SVG');
  ok(v1.data.threshold_used >= 32 && v1.data.threshold_used <= 224, '自动阈值在 clamp 区间');
  eq(v1.data.auto, true, '自动阈值 auto=true');
  ok(v1.data.paths > 0, 'paths > 0');
  ok(typeof v1.data.ms === 'number', 'ms 为数字');

  const v2 = await (await fetch(BASE + '/api/ai/vectorize', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ imageId: g1.body.data[0].id, threshold: 128, autoThreshold: false, invert: true, preset: 'clean' }),
  })).json();
  eq(v2.code, 0, '手动矢量化 code=0');
  eq(v2.data.threshold_used, 128, '手动阈值 128');
  eq(v2.data.auto, false, '手动 auto=false');
  eq(v2.data.invert, true, 'invert 回显');
  eq(v2.data.preset, 'clean', 'preset 回显');

  const v3 = await (await fetch(BASE + '/api/ai/vectorize', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ imageId: 'img_nope_000000' }),
  })).json();
  eq(v3.code, 10004, '缺图矢量化 code=10004');

  /* 10. 静态文件不得泄露 server/ 与点文件 */
  const envResp = await fetch(BASE + '/server/.env');
  eq(envResp.status, 404, '/server/.env 返回 404');
  const quotaResp = await fetch(BASE + '/server/.quota.json');
  eq(quotaResp.status, 404, '/server/.quota.json 返回 404');
  const prefsStatic = await fetch(BASE + '/server/.prefs.json');
  eq(prefsStatic.status, 404, '/server/.prefs.json 返回 404');
  const indexResp = await fetch(BASE + '/index.html');
  eq(indexResp.status, 200, 'index.html 仍可访问');

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  srv.kill();
  try { fs.unlinkSync(QUOTA_ABS); } catch (e) { /* ENOENT */ }
  try { fs.unlinkSync(PREFS_ABS); } catch (e) { /* ENOENT */ }
  try { fs.unlinkSync(PREFS_ABS + '.bak'); } catch (e) { /* ENOENT */ }
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('FAIL: ' + (e && e.stack));
  srv.kill();
  try { fs.unlinkSync(QUOTA_ABS); } catch (e) { /* ENOENT */ }
  try { fs.unlinkSync(PREFS_ABS); } catch (e) { /* ENOENT */ }
  process.exit(1);
});
