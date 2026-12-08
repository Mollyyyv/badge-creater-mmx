/*
 * server.js — 徽章伪3D渲染工作台 · AI 文生图代理后端
 *
 * 职责：
 *  1. 托管前端静态资源（项目根目录），单命令 `node server.js` 即可运行整个工作台；
 *  2. 提供 /api/ai/text2image 文生图代理（provider 抽象：mock / doubao / openai 兼容）；
 *  3. 提供 /api/ai/vectorize  本地矢量化（visioncortex/vtracer Rust WASM，Node 侧运行）；
 *  4. 提供 /api/ai/image/:id   临时图片访问；
 *  5. 提供 /api/ai/status      当前 provider / 额度状态；
 *  6. 密钥仅存服务端，额度每日计数 + 图像灰度合规校验。
 *
 * 配置（环境变量，可写入 server/.env 自动加载，均含默认值）：
 *  AI_PROVIDER       默认 provider：mock | openai | doubao（默认 mock，离线演示）
 *  OPENAI_API_KEY    OpenAI 兼容平台密钥（通义千问 / SiliconFlow / 智谱 / Moonshot 等）
 *  OPENAI_BASE_URL   OpenAI 兼容接口基地址（默认 https://api.openai.com/v1）
 *  OPENAI_MODEL      模型名（默认 gpt-image-1）
 *  DOUBAO_API_KEY    火山方舟 Ark 密钥
 *  DOUBAO_BASE_URL   火山方舟基地址（默认 https://ark.cn-beijing.volces.com/api/v3）
 *  DOUBAO_MODEL      模型名（默认 doubao-seedream-3-0-t2i-250415）
 *  AI_DAILY_LIMIT    每日调用上限（默认 10）
 *  PORT              监听端口（默认 8080）
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { assemblePrompt, assemblePromptV2, PROMPT_LIMITS, PROMPT_VERSION, DUPLICATE_TERMS } = require('./ai/prompt');
const { callProvider, pickProvider, isConfigured, DEFAULTS } = require('./ai/providers');
const { createStore } = require('./ai/store');
const { validate } = require('./ai/validate');
const { run: runVectorize } = require('./ai/vectorize');
const variants = require('./ai/variants');
const { createPrefs, AXIS_ORDER } = require('./ai/prefs');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8080);

/* 从 server/.env 加载环境变量（不覆盖已存在的进程环境变量；无 dotenv 依赖） */
(function loadDotEnv() {
  const file = path.join(__dirname, '.env');
  if (!fs.existsSync(file)) return;
  try {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    for (let line of lines) {
      line = line.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] == null) process.env[key] = val;
    }
  } catch (e) { /* 忽略 .env 解析错误 */ }
})();

const HOST = process.env.HOST || '127.0.0.1';

const config = {
  provider: process.env.AI_PROVIDER || 'mock',
  dailyLimit: Number(process.env.AI_DAILY_LIMIT || 10),
  openai: {
    apiKey: process.env.OPENAI_API_KEY || '',
    baseUrl: process.env.OPENAI_BASE_URL || '',
    model: process.env.OPENAI_MODEL || '',
  },
  doubao: {
    apiKey: process.env.DOUBAO_API_KEY || '',
    baseUrl: process.env.DOUBAO_BASE_URL || '',
    model: process.env.DOUBAO_MODEL || '',
  },
};

/* ---------- 固定提示词约束：已迁移至 server/ai/prompt.js（主体前置） ---------- */

/* ---------- 简易工具 ---------- */
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => {
      data += c;
      if (data.length > 2 * 1024 * 1024) { reject(new Error('请求体过大')); req.destroy(); }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('JSON 解析失败')); }
    });
    req.on('error', reject);
  });
}

/* 按字节读体（支持超过 2MB 的 base64 大图上传；超限即 destroy 并 reject） */
function readRawBody(req, maxBytes) {
  const limit = Number(maxBytes) || 28 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* ---------- 额度统计（每日计数 + 文件兜底持久化） ---------- */
const QUOTA_FILE = process.env.AI_QUOTA_FILE
  ? path.resolve(ROOT, process.env.AI_QUOTA_FILE)
  : path.join(__dirname, '.quota.json');
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
let quota = { date: todayStr(), used: 0 };
try {
  if (fs.existsSync(QUOTA_FILE)) {
    const saved = JSON.parse(fs.readFileSync(QUOTA_FILE, 'utf8'));
    if (saved && saved.date === quota.date) quota = saved;
  }
} catch (e) { /* 忽略 */ }
function persistQuota() {
  try { fs.writeFileSync(QUOTA_FILE, JSON.stringify(quota)); } catch (e) { /* 忽略 */ }
}
function quotaInfo() {
  if (quota.date !== todayStr()) { quota = { date: todayStr(), used: 0 }; }
  return {
    today_used: quota.used,
    today_limit: config.dailyLimit,
    remain: Math.max(0, config.dailyLimit - quota.used),
  };
}
function consumeQuota(n) {
  if (quota.date !== todayStr()) quota = { date: todayStr(), used: 0 };
  quota.used += n;
  persistQuota();
}

/* ---------- 图片磁盘缓存（TTL + LRU，重启不丢） ---------- */
const aiStore = createStore();
aiStore.cleanup();

/* ---------- 审美画像（选择 → 轴得分 → 【偏好】段；只影响提示词） ---------- */
const aiPrefs = createPrefs();

/* 生成一个分组 id（前端未传或格式非法时使用） */
function makeGroupId() {
  return 'grp_' + Date.now().toString(36) + '_' + require('crypto').randomBytes(3).toString('hex');
}

const GROUP_ID_RE = /^grp_[a-z0-9]+_[a-z0-9]{6}$/;

/* ---------- 矢量化（Otsu / 反相 / 预设，见 ai/vectorize.js） ---------- */

/* ---------- 文生图主流程 ---------- */
async function text2image(req, res) {
  const t0 = Date.now();
  const payload = await readJsonBody(req);
  const model = String(payload.model || '');
  const size = String(payload.size || '');
  const detail = payload.detail == null ? 'standard' : String(payload.detail);

  /* 批量语义：batch 1–4，variantIndex 0..batch-1；越界 clamp 并标记 batch_clamped */
  let batch = Math.trunc(Number(payload.batch) || 1);
  let clamped = false;
  if (!Number.isFinite(batch) || batch < 1) { batch = 1; if (Number(payload.batch) !== 1) clamped = true; }
  if (batch > variants.MAX_VARIANTS) { batch = variants.MAX_VARIANTS; clamped = true; }
  let variantIndex = Math.trunc(Number(payload.variantIndex) || 0);
  if (!Number.isFinite(variantIndex) || variantIndex < 0) { variantIndex = 0; clamped = true; }
  if (variantIndex > batch - 1) { variantIndex = batch - 1; clamped = true; }
  const groupRaw = String(payload.groupId || '');
  const groupId = GROUP_ID_RE.test(groupRaw) ? groupRaw : makeGroupId();

  if (size !== '1024x1024' && size !== '2048x2048') {
    return json(res, 400, { code: 10005, msg: '仅支持 1024x1024 / 2048x2048' });
  }

  try {
    const { active, model: modelName } = pickProvider(model, config);

    /* 变体计划：纯函数，同一 (batch, prefs, detail) 必得同一计划，保证 variantIndex 可复现 */
    const prefsSummary = aiPrefs.summary();
    const planList = variants.plan({ count: batch, prefs: prefsSummary, detail });
    const variant = planList[Math.min(variantIndex, Math.max(0, planList.length - 1))] || null;
    const prefPhrases = variants.preferencePhrases(prefsSummary);

    const promptUsed = assemblePromptV2({
      prompt: payload.prompt,
      detail,
      variant,
      prefsApplied: prefsSummary.applied,
      prefPhrases,
    });

    const q = quotaInfo();
    if (q.remain <= 0) {
      return json(res, 429, { code: 10001, msg: '额度已耗尽，禁止继续调用', quota: q });
    }

    const img = await callProvider({ provider: active, prompt: promptUsed, size, config });
    consumeQuota(1);

    const valid = validate(img.buffer, img.mime);
    const saved = aiStore.save({
      buffer: img.buffer,
      mime: valid.mime === 'image/jpeg' ? 'image/jpeg' : img.mime,
      meta: {
        provider: active,
        model: modelName,
        prompt: String(payload.prompt || '').trim(),
        prompt_used: promptUsed,
        size,
        detail,
        group_id: groupId,
        variant_id: variant ? variant.id : '',
        variant_label: variant ? variant.label : '',
        axes: variant ? variant.axes : [],
        is_valid: valid.is_valid,
        color_ratio: valid.color_ratio,
        note: valid.note,
        width: valid.width,
        height: valid.height,
      },
    });

    json(res, 200, {
      code: 0,
      msg: 'success',
      provider: active,
      model: modelName,
      fallback: false,
      elapsed_ms: Date.now() - t0,
      prompt_used: promptUsed,
      variant,
      group_id: groupId,
      batch_clamped: clamped,
      batch_ignored: false, // 兼容字段：批量已真实生效，恒为 false（P3 删除）
      prefs_applied: prefsSummary.applied,
      data: [saved],
      quota: quotaInfo(),
    });
  } catch (err) {
    const code = (err && err.code) || 10003;
    const msg = (err && err.msg) || (err && err.message) || '上游调用失败';
    const http = (err && err.http) || (code === 10001 ? 429 : code === 10002 ? 400 : code === 10005 ? 400 : code === 10004 ? 422 : 502);
    const body = { code, msg, quota: quotaInfo() };
    /* 已归类的上游错误：附带上游原文与归类码，前端可「查看上游原文」 */
    if (err && err.raw) { body.raw = String(err.raw); body.upstream_code = String(err.upstreamCode || ''); }
    json(res, http, body);
  }
}

/* ---------- 首选（选择最满意一张） → 画像 ---------- */
async function preferImage(req, res) {
  try {
    const payload = await readJsonBody(req);
    const imageId = String(payload.imageId || '');
    if (!imageId) return json(res, 400, { code: 10002, msg: '缺少 imageId' });
    const img = aiStore.get(imageId);
    if (!img) return json(res, 404, { code: 10004, msg: '图片不存在或已过期' });
    const rec = img.record;
    const groupId = String(payload.groupId || rec.group_id || '');

    /* 同组旧首选取消 */
    if (groupId) {
      for (const meta of aiStore.list(50)) {
        if (meta.group_id !== groupId || !meta.preferred || meta.id === imageId) continue;
        try { aiStore.patch(meta.id, { preferred: false }); } catch (e) { console.warn('[prefs] 取消旧首选失败：', e.message); }
      }
    }
    /* 新首选落盘（失败不阻断画像） */
    let updated = null;
    try { updated = aiStore.patch(imageId, { preferred: true }); } catch (e) { console.warn('[prefs] 写入首选失败：', e.message); }

    /* 同组其他图作为弱负样本 */
    const chosenAxes = Array.isArray(rec.axes) ? rec.axes : [];
    const siblings = groupId
      ? aiStore.list(50).filter(m => m.group_id === groupId && m.id !== imageId)
      : [];
    const result = aiPrefs.record({
      group_id: groupId,
      chosen: { id: imageId, group_id: groupId, variant_id: rec.variant_id || '', axes: chosenAxes },
      siblings,
    });

    json(res, 200, {
      code: 0,
      data: { image: updated || aiStore.list(1).find(m => m.id === imageId) || null, prefs: result.summary },
      applied: result.summary.applied,
    });
  } catch (err) {
    const code = (err && err.code) || 10003;
    json(res, code === 10003 ? 500 : 400, { code, msg: (err && err.message) || '偏好保存失败' });
  }
}

async function getPrefs(_req, res) {
  const loaded = aiPrefs.load();
  json(res, 200, { code: 0, data: aiPrefs.summary(), recovered: !!loaded.recovered });
}

async function resetPrefs(req, res) {
  try {
    const payload = await readJsonBody(req);
    if (payload.confirm !== true) return json(res, 400, { code: 10002, msg: '需要 confirm:true' });
    const axis = payload.axis == null ? '' : String(payload.axis);
    if (axis && !AXIS_ORDER.includes(axis)) return json(res, 400, { code: 10002, msg: '未知审美维度：' + axis });
    const data = aiPrefs.reset(axis ? { axis } : {});
    json(res, 200, { code: 0, data });
  } catch (err) {
    json(res, 500, { code: (err && err.code) || 10003, msg: (err && err.message) || '画像保存失败' });
  }
}

async function vectorizeImage(req, res) {
  const payload = await readJsonBody(req);
  const id = String(payload.imageId || '');
  const img = aiStore.get(id);
  if (!img) return json(res, 404, { code: 10004, msg: '图片不存在或已过期' });
  try {
    const result = runVectorize(img.buffer, {
      mime: img.mime,
      threshold: payload.threshold,
      autoThreshold: payload.autoThreshold,
      invert: payload.invert,
      preset: payload.preset,
    });
    json(res, 200, { code: 0, msg: 'success', data: result });
  } catch (err) {
    const code = (err && err.code) || 10004;
    json(res, code === 10004 ? 422 : 500, { code, msg: err.msg || err.message || '矢量化失败' });
  }
}

/* 图片直传矢量化（本地位图 PNG/JPG → SVG，复用 runVectorize 纯函数；不加 AI 额度、不落盘） */
async function vectorizeImageRaw(req, res) {
  let raw;
  try {
    raw = await readRawBody(req, 28 * 1024 * 1024);
  } catch (e) {
    return json(res, 413, { code: 10004, msg: '请求体过大' });
  }
  let payload;
  try {
    payload = raw.length ? JSON.parse(raw.toString('utf8')) : {};
  } catch (e) {
    return json(res, 400, { code: 10004, msg: 'JSON 解析失败' });
  }
  const data = String(payload.data || '');
  if (!data) return json(res, 400, { code: 10004, msg: '图片数据为空' });
  let buffer;
  try {
    buffer = Buffer.from(data, 'base64');
  } catch (e) {
    return json(res, 400, { code: 10004, msg: '图片数据非 base64' });
  }
  if (!buffer.length) return json(res, 400, { code: 10004, msg: '图片数据非 base64' });
  if (buffer.length > aiStore.maxBytes) {
    return json(res, 422, { code: 10004, msg: '图片超过 20MB' });
  }
  try {
    const result = runVectorize(buffer, {
      mime: payload.mime,
      threshold: payload.threshold,
      autoThreshold: payload.autoThreshold,
      invert: payload.invert,
      preset: payload.preset,
    });
    json(res, 200, { code: 0, msg: 'success', data: result });
  } catch (err) {
    const code = (err && err.code) || 10004;
    json(res, code === 10004 ? 422 : 500, { code, msg: (err && err.msg) || (err && err.message) || '矢量化失败' });
  }
}

/* ---------- 静态文件服务 ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname.replace(/^\//, ''));
  if (!rel || rel === '/') rel = 'index.html';
  const first = rel.split('/')[0];
  if (first === 'server' || first.startsWith('.')) { res.writeHead(404); return res.end('Not Found'); }
  const filePath = path.normalize(path.join(ROOT, rel));
  if (!filePath.startsWith(ROOT)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(filePath, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not Found'); }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(buf);
  });
}

/* ---------- 路由 ---------- */
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    return res.end();
  }

  if (p === '/api/ai/status' && req.method === 'GET') {
    return json(res, 200, {
      code: 0,
      provider: config.provider,
      quota: quotaInfo(),
      configured: {
        mock: true,
        openai: isConfigured('openai', config),
        doubao: isConfigured('doubao', config),
      },
      models: {
        mock: '内置示例',
        openai: config.openai.model || DEFAULTS.openai.model,
        doubao: config.doubao.model || DEFAULTS.doubao.model,
      },
      limits: {
        max_prompt: PROMPT_LIMITS.max,
        max_total: PROMPT_LIMITS.maxTotal,
        max_batch: variants.MAX_VARIANTS,
        sizes: ['1024x1024', '2048x2048'],
      },
      prompts: {
        version: PROMPT_VERSION,
        duplicate_terms: DUPLICATE_TERMS.map(t => t.term),
        duplicate_groups: DUPLICATE_TERMS,
        axes: Object.keys(variants.VARIANT_AXES),
      },
      prefs: { total_choices: aiPrefs.summary().total_choices },
      version: 3,
    });
  }
  if (p === '/api/ai/text2image' && req.method === 'POST') {
    try { return await text2image(req, res); } catch (e) { return json(res, 400, { code: 10003, msg: e.message }); }
  }
  if (p === '/api/ai/prefer' && req.method === 'POST') {
    return preferImage(req, res);
  }
  if (p === '/api/ai/prefs' && req.method === 'GET') {
    return getPrefs(req, res);
  }
  if (p === '/api/ai/prefs/reset' && req.method === 'POST') {
    return resetPrefs(req, res);
  }
  if (p === '/api/ai/vectorize' && req.method === 'POST') {
    try { return await vectorizeImage(req, res); } catch (e) { return json(res, 400, { code: 10004, msg: e.message }); }
  }
  if (p === '/api/ai/vectorize-image' && req.method === 'POST') {
    try { return await vectorizeImageRaw(req, res); } catch (e) { return json(res, 400, { code: 10004, msg: e.message }); }
  }
  if (p === '/api/ai/results' && req.method === 'GET') {
    const limit = Number(u.searchParams.get('limit')) || 20;
    return json(res, 200, { code: 0, data: aiStore.list(limit) });
  }
  if (p.startsWith('/api/ai/image/') && req.method === 'GET') {
    const id = p.slice('/api/ai/image/'.length);
    const img = aiStore.get(id);
    if (!img) { res.writeHead(404); return res.end('Not Found'); }
    const headers = { 'Content-Type': img.mime, 'Cache-Control': 'public, max-age=3600' };
    if (u.searchParams.get('download') === '1') {
      const ext = img.mime === 'image/jpeg' ? '.jpg' : '.png';
      headers['Content-Disposition'] = `attachment; filename="ai-${id}${ext}"`;
    }
    res.writeHead(200, headers);
    return res.end(img.buffer);
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    return serveStatic(req, res, p);
  }

  res.writeHead(405);
  res.end('Method Not Allowed');
});

server.listen(PORT, HOST, () => {
  console.log(`[徽章工作台] 服务已启动：http://${HOST}:${PORT}`);
  const configured = ['openai', 'doubao'].filter(k => isConfigured(k, config)).join(',') || '无';
  console.log(`[徽章工作台] AI 默认 provider：${config.provider}（每日额度 ${config.dailyLimit} 次；已配置：${configured}；未配置的模型会直接报错，不回退 mock）`);
});
