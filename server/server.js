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

/* ============================================================
 * 数据库（node:sqlite，规格 01 册 §3.1 / 总册 §4.1）
 * 开库失败 → 「无数据库模式」：/api/{projects,snapshots,assets,db} 一律 10003，
 * /api/ai/* 与静态资源照常服务（只降级，不崩溃）。
 * selfCheck() 不通过 → 「只读模式」：GET 照常，POST/PATCH/DELETE 返回 10003。
 * ============================================================ */
let db = null;
let repo = null;
let dbError = null;          // 无数据库模式的原因
let dbReadonly = null;       // 只读模式的原因（selfCheck 不通过）
let dbSelfCheckAt = 0;       // 最近一次自检时间戳
let dbCheckedOk = null;      // 最近一次自检结果：null = 还没检查过（**不等于通过**），true/false = 检查结论
let dbWarned = false;        // 无数据库模式的日志只打一次
const DB_MAX_BODY = 28 * 1024 * 1024;          // 素材上传体上限（路由层 413）
const DB_MAX_JSON_BODY = 17 * 1024 * 1024;     // 快照 doc_json ≤ 16MB，留 JSON 包装余量

try {
  db = require('./ai/db').open({});
  repo = require('./ai/db/repo').createRepo(db);
  console.log('[db] 数据库已打开：' + db.path + '（schema_version=' + db.version() + '）');
  /* 自检默认关（01 册 §7.2：冷启动 ≤80ms）。只有 WB_DB_SELFCHECK=1 时 open() 才跑了，
     这时才把结论搬进来：dbCheckedOk 保持 null = 「未检查」，绝不能当成「已通过」去进入只读判断。 */
  if (db.checkedOnOpen) {
    const sc = db.selfCheckResult || { ok: false, detail: '自检未给出结果' };
    dbSelfCheckAt = Date.now();
    dbCheckedOk = !!sc.ok;
    if (!sc.ok) {
      dbReadonly = sc.detail || 'integrity_check 未通过';
      console.error('[db] 自检未通过，进入只读模式：' + dbReadonly);
    }
  } else {
    dbSelfCheckAt = Date.now();
    console.log('[db] 启动自检未开启（WB_DB_SELFCHECK=1 可启用）；写入前仅有 1s 一次的机会式自检');
  }
} catch (e) {
  dbError = (e && e.message) || String(e);
  console.error('[db] 数据库不可用，进入无数据库模式：' + dbError);
  if (db) { try { db.close(); } catch (e2) { /* 忽略 */ } }
  db = null;
  repo = null;
}

/* 测试钩子：WB_DB_FORCE_READONLY=1 强制只读模式（线上不用；test-db-api.cjs 的 C 段验证写路由 10003）。
   真实只读（selfCheck 不通过）由下面 try 块里 open() 的自检、以及 refreshSelfCheck() 触发。 */
if (db && dbReadonly == null && process.env.WB_DB_FORCE_READONLY === '1') {
  dbReadonly = 'WB_DB_FORCE_READONLY（测试钩子）';
  console.warn('[db] 测试钩子生效：只读模式');
}

/** 现取只读状态。
 *  只在「显式检查过且失败」时进入只读：dbCheckedOk === false 才会触发，null（没检查）不算。
 *  写入路径会按 1s 节流做机会式自检；未开 WB_DB_SELFCHECK 时这就是唯一的真实自检入口。 */
function refreshSelfCheck() {
  if (!db || dbReadonly) return;
  const t = Date.now();
  if (t - dbSelfCheckAt < 1000) return;
  dbSelfCheckAt = t;
  try {
    const sc = db.selfCheck();
    dbCheckedOk = !!sc.ok;
    if (!sc.ok) {
      dbReadonly = sc.detail || 'integrity_check 未通过';
      console.error('[db] 自检未通过，进入只读模式：' + dbReadonly);
    }
  } catch (e) {
    dbCheckedOk = false;
    dbReadonly = 'selfCheck 抛错：' + ((e && e.message) || e);
    console.error('[db] 自检抛错，进入只读模式：' + dbReadonly);
  }
}

/* ---------- 数据库路由的通用工具 ---------- */
const ID_RE = /^(prj|snp|ast|pat|gen|inv|grp)_[a-z0-9]+_[a-z0-9]{6}$/;
const ASSET_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const MIME_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** 契约错误 → HTTP 状态（总册 §3.1） */
function dbStatusOf(err) {
  if (err && typeof err.http === 'number') return err.http;
  const c = err && err.code;
  if (c === 10002) return 400;
  if (c === 10004) return 404;
  if (c === 10006 || c === 10007) return 409;
  if (c === 10008) return 422;
  return 500;
}

/** 错误信封（成功走 json(res,200,{code:0,msg:'success',data:T})） */
function dbFail(res, err) {
  const status = dbStatusOf(err);
  const code = typeof (err && err.code) === 'number' ? err.code : 10003;
  const msg = (err && (err.msg || err.message)) || '数据库操作失败';
  const out = { code, msg };
  if (err && err.detail != null) out.detail = String(err.detail);
  return json(res, status, out);
}

const dbOk = (res, data) => json(res, 200, { code: 0, msg: 'success', data });
const httpErr = (code, msg, http, detail) =>
  Object.assign(new Error(msg), { code, msg, http, detail });

/** 无数据库模式：全部新路由都从这里返回（HTTP 200，便于前端探测并显示原因） */
function dbUnavailable(res) {
  if (!dbWarned) {
    dbWarned = true;
    console.warn('[db] 无数据库模式：/api/db|projects|snapshots|assets 一律返回 10003（/api/ai/* 不受影响）');
  }
  return json(res, 200, { code: 10003, msg: '数据库不可用：' + dbError });
}

function dbWriteBlocked(res) {
  return json(res, 200, { code: 10003, msg: '数据库只读：' + dbReadonly });
}

/** query 参数转正整数；非法 → 忽略（由 repo 的 clamp 兜底） */
function qNum(u, name) {
  const raw = u.searchParams.get(name);
  if (raw == null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

/** 读 JSON 体（超限 → 413/10004）。
 *  不用 readRawBody：它超限即 req.destroy()，连接被硬断，客户端只看到 ECONNRESET 而不是 413。
 *  这里改为停止收数据、把剩余字节读完再回 413，保证状态码送达。 */
function dbReadJson(req, maxBytes) {
  const limit = Number(maxBytes) || 2 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { over = true; chunks.length = 0; return; }   // 超限后不再缓存，继续读完
      chunks.push(c);
    });
    req.on('end', () => {
      if (over) return reject(httpErr(10004, '请求体过大（>' + Math.round(limit / 1024 / 1024) + 'MB）', 413));
      const buf = Buffer.concat(chunks);
      if (!buf.length) return resolve({});
      let out;
      try {
        out = JSON.parse(buf.toString('utf8'));
      } catch (e) {
        return reject(httpErr(10002, 'JSON 解析失败', 400));
      }
      if (!out || typeof out !== 'object' || Array.isArray(out)) {
        return reject(httpErr(10002, '请求体必须是 JSON 对象', 400));
      }
      resolve(out);
    });
    req.on('error', reject);
  });
}

function safeRelName(name) {
  if (typeof name !== 'string' || !name) return null;
  if (path.basename(name) !== name) return null;
  if (name === '.' || name === '..') return null;
  return name;
}

/** 素材/缩略图文件根目录（随库文件走：open() 已建 images/ thumbs/） */
function dbDataDir() {
  return db && db.path ? path.dirname(db.path) : path.join(__dirname, 'data');
}

function sendFile(req, res, abs, opts) {
  const o = opts || {};
  fs.readFile(abs, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not Found'); }
    const headers = {
      'Content-Type': o.mime || MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
      'Content-Length': buf.length,
      'Cache-Control': o.cacheControl || 'public, max-age=86400',
      'Access-Control-Allow-Origin': '*',
    };
    if (o.download) headers['Content-Disposition'] = 'attachment; filename="' + o.download + '"';
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    res.end(buf);
  });
}

/* ---------- 项目 ---------- */
async function dbProjects(req, res, u, seg) {
  const m = req.method;
  if (seg.length === 0) {
    if (m === 'GET') {
      const out = repo.listProjects({
        status: u.searchParams.get('status') || 'all',
        limit: Math.min(100, qNum(u, 'limit') || 50),
        offset: qNum(u, 'offset'),
      });
      return dbOk(res, out);
    }
    if (m === 'POST') {
      const body = await dbReadJson(req);
      const key = req.headers['idempotency-key'];
      const r = repo.withIdempotency(key, 'POST', u.pathname, () => ({
        status: 200,
        body: { code: 0, msg: 'success', data: repo.createProject({ title: body.title }) },
      }));
      return json(res, r.status, r.body);
    }
    throw httpErr(10002, '不支持的方法：' + m, 405);
  }
  const id = seg[seg.length - 1];
  if (seg.length !== 1 || !ID_RE.test(id)) throw httpErr(10004, '项目不存在', 404);
  if (m === 'GET') {
    const proj = repo.getProject(id);
    if (!proj) throw httpErr(10004, '项目不存在', 404);
    /* 打开项目 = 使用一次：推进 last_opened_at（「最近打开」列表据此排序） */
    repo.touchProject(id);
    const opened = repo.getProject(id) || proj;
    let current = null;
    if (u.searchParams.get('include') === 'current' && opened.currentSnapshotId) {
      current = repo.getSnapshot(opened.currentSnapshotId, { includeDoc: true });
    }
    return dbOk(res, Object.assign({}, opened, { current }));
  }
  if (m === 'PATCH') {
    const body = await dbReadJson(req);
    return dbOk(res, repo.updateProject(id, {
      title: body.title,
      status: body.status,
      currentSnapshotId: body.currentSnapshotId,
      expectedRev: body.expectedRev,
    }));
  }
  throw httpErr(10002, '不支持的方法：' + m, 405);
}

/* ---------- 快照 ---------- */
function snapshotInput(body) {
  const b = body || {};
  return {
    projectId: b.projectId,
    name: b.name,
    kind: b.kind,
    origin: b.origin,
    doc: b.doc,
    patterns: b.patterns,
    thumbDataUrl: b.thumbDataUrl,
    legacyThumb: b.legacyThumb,
    note: b.note,
    tags: b.tags,
    legacySnapshotId: b.legacyId != null ? b.legacyId : b.legacySnapshotId,
    createdAt: b.time || b.createdAt,
  };
}

async function dbSnapshots(req, res, u, seg) {
  const m = req.method;
  if (seg.length === 0) {
    if (m === 'GET') {
      const out = repo.listSnapshots({
        projectId: u.searchParams.get('projectId') || undefined,
        kind: u.searchParams.get('kind') || undefined,
        limit: Math.min(200, qNum(u, 'limit') || 50),
        offset: qNum(u, 'offset'),
        q: u.searchParams.get('q') || undefined,
      });
      return dbOk(res, out);
    }
    if (m === 'POST') {
      const body = await dbReadJson(req, DB_MAX_JSON_BODY);
      const key = req.headers['idempotency-key'];
      const r = repo.withIdempotency(key, 'POST', u.pathname, () => {
        const data = repo.createSnapshot(snapshotInput(body));
        return {
          status: 200,
          /* warnings 透传（总册 §3.3：超限标签 / 超长标签 / title 截断 …），前端据此提示用户 */
          body: { code: 0, msg: 'success', data, warnings: data.warnings || [] },
        };
      });
      return json(res, r.status, r.body);
    }
    throw httpErr(10002, '不支持的方法：' + m, 405);
  }

  /* POST /api/snapshots/autosave：同 POST /api/snapshots，kind 强制 autosave */
  if (seg.length === 1 && seg[0] === 'autosave') {
    if (m !== 'POST') throw httpErr(10002, '不支持的方法：' + m, 405);
    const body = await dbReadJson(req, DB_MAX_JSON_BODY);
    const input = snapshotInput(body);
    input.kind = 'autosave';
    if (!input.name) input.name = '自动存稿';
    if (!input.origin) input.origin = 'web';
    const key = req.headers['idempotency-key'];
    const r = repo.withIdempotency(key, 'POST', u.pathname, () => ({
      status: 200,
      body: { code: 0, msg: 'success', data: repo.createSnapshot(input) },
    }));
    return json(res, r.status, r.body);
  }

  /* POST /api/snapshots/bulk-import：旧 localStorage 快照迁移，逐条 legacySnapshotId 幂等 */
  if (seg.length === 1 && seg[0] === 'bulk-import') {
    if (m !== 'POST') throw httpErr(10002, '不支持的方法：' + m, 405);
    const body = await dbReadJson(req, DB_MAX_JSON_BODY);
    const items = body.items;
    if (!Array.isArray(items)) throw httpErr(10002, 'items 必须是数组', 400);
    /* origin=import + kind 缺省 checkpoint；item.id 同时接受旧 localStorage 的 id 字段 */
    let projectId = typeof body.projectId === 'string' && body.projectId ? body.projectId : undefined;
    let okCount = 0;
    const failed = [];
    const seen = new Set();      // 本批出现过的 legacyId
    const created = new Set();   // 本批（或先前轮次）已成功入库的 legacyId
    for (const raw of items) {
      const it = raw || {};
      const legacyId = it.legacyId != null ? String(it.legacyId) : (it.id != null ? String(it.id) : '');
      try {
        if (!legacyId) throw httpErr(10002, '缺少 id/legacyId', 400);
        /* temp_* 是 localStorage 里的临时草稿（自动存稿），不迁进快照库 */
        if (/^temp_/.test(legacyId) || it.temporary === true) {
          throw httpErr(10008, '临时条目跳过（temp_ 前缀）', 422);
        }
        if (created.has(legacyId)) { okCount++; continue; }  // 同批重复 id
        seen.add(legacyId);
        const snap = repo.createSnapshot({
          projectId,
          name: it.name,
          kind: it.kind || 'checkpoint',
          origin: 'import',
          doc: it.doc,
          patterns: Array.isArray(it.patterns) ? it.patterns : undefined,
          thumbDataUrl: it.thumbDataUrl,
          legacyThumb: it.thumb,
          legacySnapshotId: legacyId,
          createdAt: it.time || it.createdAt,
          note: it.note,
          tags: it.tags,
        });
        /* 未指定项目：整批落到第一条创建出来的「未命名项目」里 */
        if (projectId == null) projectId = snap.projectId;
        created.add(legacyId);
        okCount++;
      } catch (e) {
        /* 10007 = legacy_snapshot_id 唯一索引冲突（本轮或其它路径已迁过）：幂等命中，算成功 */
        if (e && e.code === 10007) { created.add(legacyId); okCount++; continue; }
        failed.push({ legacyId, reason: (e && (e.msg || e.message)) || '导入失败' });
      }
    }
    return dbOk(res, { ok: okCount, failed });
  }

  const id = seg[seg.length - 1];
  if (seg.length !== 1 || !ID_RE.test(id)) throw httpErr(10004, '快照不存在', 404);
  if (m === 'GET') {
    const withDoc = u.searchParams.get('include') === 'doc';
    const snap = repo.getSnapshot(id, { includeDoc: withDoc });
    if (!snap) throw httpErr(10004, '快照不存在', 404);
    return dbOk(res, snap);
  }
  if (m === 'PATCH') {
    const body = await dbReadJson(req);
    const data = repo.patchSnapshot(id, {
      name: body.name, note: body.note, tags: body.tags, pinned: body.pinned,
    });
    return json(res, 200, { code: 0, msg: 'success', data, warnings: data.warnings || [] });
  }
  if (m === 'DELETE') {
    const done = repo.deleteSnapshot(id);
    if (!done) throw httpErr(10004, '快照不存在', 404);
    return dbOk(res, { deleted: true });
  }
  throw httpErr(10002, '不支持的方法：' + m, 405);
}

/* ---------- 素材 ---------- */
async function dbAssets(req, res, u, seg) {
  const m = req.method;

  /* GET /api/assets/thumb/:name */
  if (seg.length === 2 && seg[0] === 'thumb') {
    if (m !== 'GET' && m !== 'HEAD') throw httpErr(10002, '不支持的方法：' + m, 405);
    const name = safeRelName(seg[1]);
    if (!name) throw httpErr(10004, '缩略图不存在', 404);
    const abs = path.join(dbDataDir(), 'thumbs', name);
    return sendFile(req, res, abs, { mime: 'image/jpeg', cacheControl: 'public, max-age=86400' });
  }

  if (seg.length === 0) {
    if (m === 'POST') {
      const body = await dbReadJson(req, DB_MAX_BODY);
      if (ASSET_MIMES.indexOf(body.mime) < 0) throw httpErr(10002, 'mime 非法：' + JSON.stringify(body.mime), 400);
      if (typeof body.data !== 'string' || !body.data) throw httpErr(10002, '缺少 data（base64）', 400);
      let buf;
      try { buf = Buffer.from(body.data.replace(/\s+/g, ''), 'base64'); } catch (e) { buf = Buffer.alloc(0); }
      if (!buf.length) throw httpErr(10002, 'data 解码为空', 400);
      if (buf.length > 20 * 1024 * 1024) throw httpErr(10004, '文件超过 20MB 上限', 404);
      let source = body.role;
      if (!source) source = 'uploaded';
      if (source === 'upload') source = 'uploaded';
      if (source === 'generated') source = 'generated';
      const meta = { name: body.name };
      if (body.width != null) meta.width = body.width;
      if (body.height != null) meta.height = body.height;
      const key = req.headers['idempotency-key'];
      const r = repo.withIdempotency(key, 'POST', u.pathname, () => ({
        status: 200,
        body: { code: 0, msg: 'success', data: repo.putAsset({ buffer: buf, mime: body.mime, source, meta }) },
      }));
      return json(res, r.status, r.body);
    }
    throw httpErr(10002, '不支持的方法：' + m, 405);
  }

  const id = seg[seg.length - 1];
  if (!ID_RE.test(id)) throw httpErr(10004, '素材不存在', 404);

  if (m === 'GET' || m === 'HEAD') {
    const asset = repo.getAsset(id);
    if (!asset) throw httpErr(10004, '素材不存在', 404);
    if (asset.fileState !== 'ok') throw httpErr(10004, '素材文件已失效（' + asset.fileState + '）', 410);
    const ext = MIME_EXT[asset.mime] || 'bin';
    const download = u.searchParams.get('download') === '1'
      ? path.basename(asset.fileName || (id + '.' + ext)) : null;
    return sendFile(req, res, asset.absPath, {
      mime: asset.mime,
      cacheControl: 'public, max-age=86400',
      download,
    });
  }
  if (m === 'PATCH') {
    const body = await dbReadJson(req);
    if (body.thumbBase64 !== undefined && body.thumbBase64 !== null) {
      const s = String(body.thumbBase64);
      const raw = s.replace(/^data:image\/[a-z]+;base64,/, '');
      const bytes = Buffer.from(raw, 'base64').length;
      if (!bytes) throw httpErr(10008, 'thumbBase64 解码为空', 422);
      if (bytes > 512 * 1024) throw httpErr(10008, '缩略图超过 512KB', 422);
    }
    return dbOk(res, repo.setAsset(id, { hidden: body.hidden, thumbBase64: body.thumbBase64 }));
  }
  throw httpErr(10002, '不支持的方法：' + m, 405);
}

/* ---------- GET /api/db/health（永远 200） ----------
 * 成功信封约定 data 只在 code=0 时出现；数据库不可用也必须让前端能探测到原因，
 * 所以这里把原因放在 msg/detail，data 只在正常路径返回（不变量：code!==0 ⇒ 无 data）。 */
function dbHealth(req, res) {
  const t0 = Date.now();
  if (!db) {
    return json(res, 200, {
      code: 10003,
      msg: '数据库不可用：' + dbError,
      detail: dbError,
      health: { ok: false, version: 0, readonly: true },
    });
  }
  refreshSelfCheck();
  let version = 0;
  try { version = db.version(); } catch (e) { version = 0; }
  const readonly = !!dbReadonly || dbCheckedOk === false;
  return json(res, 200, {
    code: 0,
    msg: 'success',
    data: { ok: !readonly, version, readonly, latencyMs: Date.now() - t0 },
  });
}

/**
 * 数据库路由分发（规格 01 册 §3.4，14 条）。命中返回 true，未命中返回 false。
 * 必须在静态文件分支之前调用。
 */
async function dbApi(req, res, u) {
  const p = u.pathname;
  if (p !== '/api/db' && !p.startsWith('/api/db/') &&
      p !== '/api/projects' && !p.startsWith('/api/projects/') &&
      p !== '/api/snapshots' && !p.startsWith('/api/snapshots/') &&
      p !== '/api/assets' && !p.startsWith('/api/assets/')) {
    return false;
  }
  const parts = p.split('/').filter(Boolean);   // ['api', <res>, ...segments]
  const resName = parts[1];
  const seg = parts.slice(2);
  const m = req.method || 'GET';
  const isWrite = m === 'POST' || m === 'PATCH' || m === 'DELETE' || m === 'PUT';

  try {
    /* /api/db/health：永远 200，无库/只读也照答 */
    if (resName === 'db') {
      if (seg.length === 1 && seg[0] === 'health' && (m === 'GET' || m === 'HEAD')) { dbHealth(req, res); return true; }
      throw httpErr(10004, '接口不存在：' + p, 404);
    }
    if (!db || !repo) { dbUnavailable(res); return true; }
    if (isWrite) {
      refreshSelfCheck();
      if (dbReadonly || dbCheckedOk === false) { dbWriteBlocked(res); return true; }
    }
    if (resName === 'projects') await dbProjects(req, res, u, seg);
    else if (resName === 'snapshots') await dbSnapshots(req, res, u, seg);
    else await dbAssets(req, res, u, seg);
  } catch (e) {
    dbFail(res, e);
  }
  return true;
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
      /* 数据库段（契约升级 version 3 → 4）：无库/只读时 ok=false，version=0 */
      db: {
        ok: !!(db && !dbReadonly && dbCheckedOk !== false),
        version: db ? Number(db.version()) || 0 : 0,
      },
      version: 4,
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

  /* 数据库路由（/api/db/*、/api/projects*、/api/snapshots*、/api/assets*）
     必须放在下面的静态分支之前，否则 GET 会被静态服务兜底成 404 */
  if (await dbApi(req, res, u)) return;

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
  if (db) {
    console.log(`[徽章工作台] 数据库：${db.path}（schema_version=${db.version()}${dbReadonly ? '；只读模式：' + dbReadonly : ''}）`);
  } else {
    console.log(`[徽章工作台] 数据库不可用（无数据库模式）：${dbError}`);
  }
});
