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
const { PNG } = require('pngjs');
const { convertBuffer } = require('@visioncortex/vtracer');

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

/* ---------- 固定提示词约束（系统内置，用户不可修改） ---------- */
const POSITIVE_CONSTRAINT = '生成一张黑白单线轮廓图，白底黑线，仅轮廓，无填充、无渐变、无阴影、无噪点、无透视、无背景装饰；线条连续闭合，适合矢量化转为SVG；构图居中，图案简洁，适合制作徽章；不要写实光影，不要上色，不要渐变，不要纹理。';
const NEGATIVE_PROMPT = '彩色，上色，渐变，阴影，光影，写实，3D渲染，纹理，噪点，背景，虚化，透视，填充，复杂笔触，水彩，油画';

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

/* ---------- 额度统计（每日计数 + 文件兜底持久化） ---------- */
const QUOTA_FILE = path.join(__dirname, '.quota.json');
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

/* ---------- 临时图片存储 ---------- */
const imageStore = new Map(); // id -> { buffer, mime }
let imageSeq = 0;

/* ---------- 灰度合规校验（识别彩色像素，拦截非黑白线稿） ---------- */
function validateGrayscale(buffer) {
  try {
    const png = PNG.sync.read(buffer);
    const d = png.data;
    let colored = 0, total = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 16) continue;
      total++;
      const mx = Math.max(d[i], d[i + 1], d[i + 2]);
      const mn = Math.min(d[i], d[i + 1], d[i + 2]);
      if (mx - mn > 30) colored++;
    }
    const ratio = total ? colored / total : 0;
    return { is_valid: ratio < 0.01, colorRatio: Math.round(ratio * 1000) / 1000 };
  } catch (e) {
    // 非 PNG（如 JPEG）暂不深度解码，跳过灰度校验
    return { is_valid: true, colorRatio: 0, note: '未解码（非 PNG），跳过灰度校验' };
  }
}

/* ---------- 矢量化（vtracer Rust WASM，Node 侧） ---------- */
function vectorize(buffer, threshold) {
  return convertBuffer(buffer, {
    clustering: 'bw',
    binaryThreshold: Math.round(Number(threshold) || 128),
    mode: 'spline',
    filterSpeckle: 4,
    cornerThreshold: 60,
    colorPrecision: 6,
    pathPrecision: 2,
    simplify: 1.5,
  });
}

/* ---------- Mock provider：内置黑白线稿（SDF 绘制，供离线演示全链路） ---------- */
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 1e-9 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function distToPolyline(px, py, pts) {
  let d = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    d = Math.min(d, segDist(px, py, a[0], a[1], b[0], b[1]));
  }
  return d;
}
function starPts(cx, cy, R, r, n) {
  const pts = [];
  for (let i = 0; i < n * 2; i++) {
    const ang = -Math.PI / 2 + (i * Math.PI) / n;
    const rad = i % 2 === 0 ? R : r;
    pts.push([cx + rad * Math.cos(ang), cy + rad * Math.sin(ang)]);
  }
  return pts;
}
function renderLineArtPng(shapeIdx, w, h) {
  const png = new PNG({ width: w, height: h });
  const d = png.data;
  const cx = w / 2, cy = h / 2;
  const scale = Math.min(w, h) * 0.42;
  const halfW = Math.max(1.5, scale * 0.035);

  const star = starPts(cx, cy, scale, scale * 0.5, 5);
  const ring = (px, py) => Math.abs(Math.hypot(px - cx, py - cy) - scale * 0.8);
  const shield = [
    [cx - scale * 0.72, cy - scale * 0.9],
    [cx + scale * 0.72, cy - scale * 0.9],
    [cx + scale * 0.72, cy - scale * 0.2],
    [cx, cy + scale * 0.95],
    [cx - scale * 0.72, cy - scale * 0.2],
  ];

  function dist(px, py) {
    switch (shapeIdx) {
      case 0: return distToPolyline(px, py, star);
      case 1: return ring(px, py);
      case 2: return distToPolyline(px, py, shield);
      default: return Math.min(distToPolyline(px, py, star), ring(px, py));
    }
  }

  const r2 = scale * scale * 2.4;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5, py = y + 0.5;
      const dx = px - cx, dy = py - cy;
      let black = false;
      if (dx * dx + dy * dy < r2) black = dist(px, py) < halfW;
      const idx = (y * w + x) * 4;
      const v = black ? 0 : 255;
      d[idx] = d[idx + 1] = d[idx + 2] = v;
      d[idx + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

/* ---------- Providers ---------- */
/* 组装文生图端点：baseUrl 既可填基地址，也可直接填完整 /images/generations 端点（自动去重） */
function imageGenUrl(baseUrl, defaultBase) {
  const base = (baseUrl || defaultBase).replace(/\/$/, '');
  return base.endsWith('/images/generations') ? base : base + '/images/generations';
}

async function providerMock(prompt, size, batch) {
  const [w, h] = size.split('x').map(Number);
  const out = [];
  for (let i = 0; i < batch; i++) {
    out.push({ buffer: renderLineArtPng(i % 4, w, h), mime: 'image/png' });
  }
  return out;
}

async function providerOpenAI(prompt, size, batch) {
  const c = config.openai;
  if (!c.apiKey) throw { code: 10003, msg: 'OpenAI 兼容 provider 未配置 OPENAI_API_KEY（请在 server/.env 填写，或切换为 mock）' };
  const url = imageGenUrl(c.baseUrl, 'https://api.openai.com/v1');
  const body = {
    model: c.model || 'gpt-image-1',
    prompt: POSITIVE_CONSTRAINT + '\n用户需求：' + prompt,
    n: batch,
    size: size,
    response_format: 'b64_json',
  };
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.apiKey },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw { code: 10003, msg: '上游错误：' + ((data.error && data.error.message) || resp.statusText) };
  const items = (data.data || []).filter(it => it.b64_json);
  if (!items.length) throw { code: 10004, msg: '上游未返回有效图片数据' };
  return items.map(it => ({ buffer: Buffer.from(it.b64_json, 'base64'), mime: 'image/png' }));
}

async function providerDoubao(prompt, size, batch) {
  const c = config.doubao;
  if (!c.apiKey) throw { code: 10003, msg: 'Doubao 文生图 provider 未配置 DOUBAO_API_KEY（请在 server/.env 填写，或切换为 mock）' };
  const url = imageGenUrl(c.baseUrl, 'https://ark.cn-beijing.volces.com/api/v3');
  const body = {
    model: c.model || 'doubao-seedream-3-0-t2i-250415',
    prompt: POSITIVE_CONSTRAINT + '\n用户需求：' + prompt,
    n: batch,
    size: size,
    response_format: 'b64_json',
  };
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.apiKey },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw { code: 10003, msg: '上游错误：' + ((data.error && data.error.message) || resp.statusText) };
  const items = (data.data || []).map(it => {
    if (it.b64_json) return { buffer: Buffer.from(it.b64_json, 'base64'), mime: 'image/png' };
    return null;
  }).filter(Boolean);
  if (!items.length) throw { code: 10004, msg: '上游未返回有效图片数据（可能返回了 url 形式，请改用返回 base64 的配置）' };
  return items;
}

const PROVIDERS = {
  mock: providerMock,
  openai: providerOpenAI,
  doubao: providerDoubao,
};

/* 前端「模型」下拉值 → 后端 provider 键的映射 */
const MODEL_TO_PROVIDER = { 'doubao-image': 'doubao', 'openai': 'openai', 'mock': 'mock' };

function isConfigured(provider) {
  if (provider === 'mock') return true;
  if (provider === 'openai') return !!config.openai.apiKey;
  if (provider === 'doubao') return !!config.doubao.apiKey;
  return false;
}

function pickProvider(requestedModel) {
  // 前端传入的 model 可覆盖服务端默认；该 provider 未配置密钥时回退 mock（离线演示）
  const mapped = MODEL_TO_PROVIDER[requestedModel] || config.provider;
  let active = PROVIDERS[mapped] ? mapped : 'mock';
  if (!isConfigured(active)) active = 'mock';
  const fallback = active !== mapped;
  return { active, fallback };
}

/* ---------- 文生图主流程 ---------- */
async function text2image(req, res) {
  const payload = await readJsonBody(req);
  const model = String(payload.model || '');
  const prompt = String(payload.prompt || '').trim();
  const size = /^\d{3,4}x\d{3,4}$/.test(String(payload.size || '')) ? String(payload.size) : '1024x1024';
  const batch = Math.min(4, Math.max(1, Number(payload.batch) || 1));

  if (!prompt) return json(res, 400, { code: 10002, msg: '提示词不能为空' });

  const q = quotaInfo();
  if (q.remain <= 0) {
    return json(res, 429, { code: 10001, msg: '额度已耗尽，禁止继续调用', quota: q });
  }

  const { active, fallback } = pickProvider(model);
  try {
    const images = await PROVIDERS[active](prompt, size, batch);
    consumeQuota(images.length);
    const data = images.map(img => {
      const id = 'img_' + (++imageSeq);
      imageStore.set(id, img);
      const valid = validateGrayscale(img.buffer);
      return { img_url: '/api/ai/image/' + id, is_valid: valid.is_valid, color_ratio: valid.colorRatio, note: valid.note };
    });
    json(res, 200, {
      code: 0,
      msg: 'success',
      provider: active,
      fallback,
      data,
      quota: quotaInfo(),
    });
  } catch (err) {
    const code = (err && err.code) || 10003;
    const msg = (err && err.msg) || (err && err.message) || '上游调用失败';
    json(res, code === 10004 ? 422 : 502, { code, msg, quota: quotaInfo() });
  }
}

async function vectorizeImage(req, res) {
  const payload = await readJsonBody(req);
  const id = String(payload.imageId || '');
  const threshold = Number(payload.threshold);
  const img = imageStore.get(id);
  if (!img) return json(res, 404, { code: 10004, msg: '图片不存在或已过期' });
  try {
    const svg = vectorize(img.buffer, Number.isFinite(threshold) ? threshold : 128);
    json(res, 200, { code: 0, msg: 'success', data: { svg } });
  } catch (err) {
    json(res, 500, { code: 10004, msg: '矢量化失败：' + (err && err.message) });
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
      configured: { mock: true, openai: isConfigured('openai'), doubao: isConfigured('doubao') },
    });
  }
  if (p === '/api/ai/text2image' && req.method === 'POST') {
    try { return await text2image(req, res); } catch (e) { return json(res, 400, { code: 10003, msg: e.message }); }
  }
  if (p === '/api/ai/vectorize' && req.method === 'POST') {
    try { return await vectorizeImage(req, res); } catch (e) { return json(res, 400, { code: 10004, msg: e.message }); }
  }
  if (p.startsWith('/api/ai/image/') && req.method === 'GET') {
    const img = imageStore.get(p.slice('/api/ai/image/'.length));
    if (!img) { res.writeHead(404); return res.end('Not Found'); }
    res.writeHead(200, { 'Content-Type': img.mime, 'Cache-Control': 'public, max-age=3600' });
    return res.end(img.buffer);
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    return serveStatic(req, res, p);
  }

  res.writeHead(405);
  res.end('Method Not Allowed');
});

server.listen(PORT, () => {
  console.log(`[徽章工作台] 服务已启动：http://localhost:${PORT}`);
  console.log(`[徽章工作台] AI provider：${config.provider}（每日额度 ${config.dailyLimit} 次）${config.apiKey ? '' : '，未配置密钥时 mock 离线演示'}`);
});
