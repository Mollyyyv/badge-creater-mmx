/*!
 * providers.js — 文生图 Provider 适配层（P0-2）
 *
 * 职责：
 *  1. mock / openai / doubao 三 provider 调用；
 *  2. 上游响应归一化：b64_json 或 url 下载，统一返回 Buffer + MIME；
 *  3. 120s 超时（AI_UPSTREAM_TIMEOUT_MS 可覆盖）；
 *  4. 未配置密钥直接报错，不再静默回退 mock。
 *
 * 依赖：pngjs（mock 本地出图）
 */
'use strict';

const { PNG } = require('pngjs');

const MODEL_TO_PROVIDER = Object.freeze({ 'doubao-image': 'doubao', openai: 'openai', mock: 'mock' });

const DEFAULTS = Object.freeze({
  doubao: {
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seedream-3-0-t2i-250415',
    keyEnv: 'DOUBAO_API_KEY',
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-image-1',
    keyEnv: 'OPENAI_API_KEY',
  },
});

function providerError(code, msg, http) {
  const e = new Error(msg);
  e.code = code;
  e.msg = msg;
  e.http = http;
  return e;
}

/** 组装文生图端点：baseUrl 可填基地址，也可直接填完整端点（自动去重）。 */
function imageGenUrl(baseUrl, defaultBase) {
  const base = (baseUrl || defaultBase).replace(/\/$/, '');
  return base.endsWith('/images/generations') ? base : base + '/images/generations';
}

/** 按魔数识别图片格式；未知返回 null。 */
function sniffMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  return null;
}

function isConfigured(provider, config) {
  if (provider === 'mock') return true;
  const c = config && config[provider];
  return !!(c && c.apiKey);
}

/**
 * 前端 model → provider 键。
 * 未知模型抛 10002；已配置但缺密钥抛 10003/400（不回退 mock）。
 */
function pickProvider(model, config) {
  const mapped = MODEL_TO_PROVIDER[model];
  if (!mapped) throw providerError(10002, '未知模型：' + String(model), 400);
  if (mapped !== 'mock' && !isConfigured(mapped, config)) {
    const keyEnv = DEFAULTS[mapped].keyEnv;
    throw providerError(10003, `${mapped} 未配置 ${keyEnv}，请在 server/.env 填写`, 400);
  }
  return {
    active: mapped,
    fallback: false,
    model: (config && config[mapped] && config[mapped].model) || (DEFAULTS[mapped] && DEFAULTS[mapped].model) || mapped,
  };
}

/* ---------- mock：内置黑白线稿（SDF 绘制，离线演示全链路） ---------- */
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

function mockImage(size, varySeed) {
  const [w, h] = String(size || '1024x1024').split('x').map(Number);
  const buf = renderLineArtPng(0, w, h);
  /* 测试钩子（AI_MOCK_VARY=1）：按提示词做极小像素扰动，让每张图内容不同。
     生产默认不启用，mock 仍完全确定的离线示例。 */
  if (!varySeed) return { buffer: buf, mime: 'image/png' };
  const png = PNG.sync.read(buf);
  const hash = require('crypto').createHash('sha256').update(String(varySeed)).digest();
  const bits = Math.min(32, hash.length * 8);
  for (let i = 0; i < bits; i++) {
    const bit = (hash[i >> 3] >> (i & 7)) & 1;
    const idx = ((h - 1) * w + i) * 4;
    const v = bit ? 0 : 255;
    png.data[idx] = png.data[idx + 1] = png.data[idx + 2] = v;
    png.data[idx + 3] = 255;
  }
  return { buffer: PNG.sync.write(png), mime: 'image/png' };
}

/* ---------- 上游错误分类（2026-12-08） ----------
 * 上游（火山方舟等）返回的是英文原文，用户看不懂；欠费/限流/密钥等问题也无法自己判断。
 * 这里按关键字归类成可操作的中文提示，原文另存 raw，便于排查时展开查看。
 * 未命中的错误仍然原样透传，避免把未知错误误报成已知问题。 */
const UPSTREAM_RULES = Object.freeze([
  {
    re: /overdue balance|insufficient balance|arrears|balance.*(not enough|insufficient)|欠费|余额不足/i,
    text: '上游账户欠费：请到火山方舟控制台充值后再试（当前请求未产生图像）',
    upstreamCode: 'AccountOverdueError',
  },
  {
    re: /authentication|unauthorized|invalid api[\s_-]?key|api key.*(invalid|expired)/i,
    text: '上游密钥无效或已过期：请检查 server/.env 中的密钥',
    upstreamCode: 'AuthenticationError',
  },
  {
    re: /rate limit|too many requests|quota exceeded.*per minute|rpm/i,
    text: '上游限流：请稍后重试，或降低「生成数量」',
    upstreamCode: 'RateLimitExceeded',
  },
  {
    re: /model.*(not found|not exist|no access|does not exist)|invalid model/i,
    text: '上游模型不可用：请检查 server/.env 中的模型名，或确认账号已开通该模型',
    upstreamCode: 'ModelNotFound',
  },
  {
    re: /sensitive|content policy|risk control|违规/i,
    text: '上游内容审核未通过：请调整图案描述后重试',
    upstreamCode: 'SensitiveContent',
  },
]);

/**
 * 把上游错误归类成中文可操作提示。
 * @param {string} raw 上游原文（error.message）
 * @returns {{text: string, upstreamCode: string, raw: string} | null} 未命中返回 null
 */
function classifyUpstreamError(raw) {
  const msg = String(raw || '');
  if (!msg) return null;
  for (const rule of UPSTREAM_RULES) {
    if (rule.re.test(msg)) return { text: rule.text, upstreamCode: rule.upstreamCode, raw: msg };
  }
  return null;
}

/* ---------- 通用调用 ---------- */
async function fetchBuffer(url, timeoutMs, fetchImpl) {
  const resp = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!resp.ok) throw providerError(10004, '图片下载失败：HTTP ' + resp.status, 422);
  const ab = await resp.arrayBuffer();
  return Buffer.from(ab);
}

/**
 * @param {object} opts
 * @param {'mock'|'openai'|'doubao'} opts.provider
 * @param {string} opts.prompt      已组装的完整提示词
 * @param {string} opts.size        1024x1024 | 2048x2048
 * @param {object} opts.config      服务端 config
 * @param {Function} [opts.fetchImpl]
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{buffer:Buffer, mime:string}>}
 */
async function callProvider(opts) {
  const o = opts || {};
  const provider = o.provider;
  const fetchImpl = o.fetchImpl || globalThis.fetch;
  const timeoutMs = Number(o.timeoutMs || process.env.AI_UPSTREAM_TIMEOUT_MS || 120000);

  if (provider === 'mock') {
    /* 测试钩子：用哨兵提示词模拟上游失败，验证 invocations.status='failed' + upstream_raw
       （生产提示词里几乎不可能出现这个标记，且只影响 mock provider）。 */
    if (String(o.prompt || '').includes('__mock_upstream_fail__')) {
      const e = providerError(10003, '上游账户欠费：请到火山方舟控制台充值后再试（当前请求未产生图像）', 502);
      e.raw = 'The request failed because your account has an overdue balance. Request id: MOCK-021796';
      e.upstreamCode = 'AccountOverdueError';
      e.httpStatus = 502;
      throw e;
    }
    /* mock 也要「每张内容不同」：否则内容寻址会把同一批的 N 张去重成 1 张，
       历史记录/首选/矢量化都会指向同一张图（真实上游不会这样）。 */
    return mockImage(o.size, String(o.prompt || ''));
  }

  const cfg = (o.config && o.config[provider]) || {};
  const def = DEFAULTS[provider];
  if (!cfg.apiKey) {
    throw providerError(10003, `${provider} 未配置 ${def.keyEnv}，请在 server/.env 填写`, 400);
  }

  const url = imageGenUrl(cfg.baseUrl, def.baseUrl);
  const body = {
    model: cfg.model || def.model,
    prompt: String(o.prompt || ''),
    n: 1, // 实测 n 被上游忽略；批量由前端逐张发起
    size: o.size || '1024x1024',
    response_format: 'b64_json',
  };

  let resp;
  try {
    resp = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw providerError(10003, `上游超时（${Math.round(timeoutMs / 1000)}s）`, 504);
    }
    throw providerError(10003, '上游请求失败：' + ((e && e.message) || '网络错误'), 502);
  }

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const raw = (data && data.error && data.error.message) || resp.statusText || ('HTTP ' + resp.status);
    const known = classifyUpstreamError(raw);
    if (known) {
      const e = providerError(10003, known.text, 502);
      e.raw = known.raw;
      e.upstreamCode = known.upstreamCode;
      e.httpStatus = resp.status;
      throw e;
    }
    throw providerError(10003, '上游错误：' + raw, 502);
  }

  const items = Array.isArray(data && data.data) ? data.data : [];
  const images = [];
  for (const it of items) {
    if (!it) continue;
    if (it.b64_json) {
      const buf = Buffer.from(it.b64_json, 'base64');
      images.push({ buffer: buf, mime: sniffMime(buf) });
    } else if (it.url) {
      const buf = await fetchBuffer(it.url, 30000, fetchImpl);
      images.push({ buffer: buf, mime: sniffMime(buf) });
    }
  }
  if (!images.length) {
    throw providerError(10004, '上游未返回有效图片数据', 422);
  }
  for (const img of images) {
    if (!img.mime) throw providerError(10004, '上游返回了不支持的图片格式', 422);
  }
  return images[0];
}

module.exports = {
  callProvider,
  imageGenUrl,
  sniffMime,
  isConfigured,
  pickProvider,
  mockImage,
  MODEL_TO_PROVIDER,
  DEFAULTS,
  UPSTREAM_RULES,
  classifyUpstreamError,
};
