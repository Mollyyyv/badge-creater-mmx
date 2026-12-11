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
const os = require('os');
const path = require('path');
const { assemblePrompt, assemblePromptV2, PROMPT_LIMITS, PROMPT_VERSION, DUPLICATE_TERMS } = require('./ai/prompt');
const { callProvider, pickProvider, isConfigured, DEFAULTS } = require('./ai/providers');
const { createStore } = require('./ai/store');
const { createAssetMemory } = require('./ai/asset-memory');
const {
  buildPromptMeta, duplicateTermsOf, compatImageId, assetIdFromCompat, toLegacyResult, toFeedItem,
} = require('./ai/history');
const { validate } = require('./ai/validate');
const { run: runVectorize } = require('./ai/vectorize');
const variants = require('./ai/variants');
const { createPrefs, AXIS_ORDER } = require('./ai/prefs');
const { saveGenerationWithAsset } = require('./ai/save-generation');
const { createHealthGate } = require('./ai/db/health');

const ROOT = path.resolve(__dirname, '..');
/* 数据根：一切运行时数据都落在这里（WB_DATA_DIR 可整体换盘），见 plan/2026-12-08_系统收尾_存储路径_测试文件清理方案 */
const DATA_DIR = process.env.WB_DATA_DIR
  ? path.resolve(process.env.WB_DATA_DIR)
  : path.join(__dirname, 'data');
const PORT = Number(process.env.PORT || 8080);
/* 测试钩子：模拟时钟推进（spec-03 §7.1「注入 now=+720h」），生产不设即真实时间 */
const CLOCK_OFFSET_MS = (() => {
  const n = Number(process.env.WB_CLOCK_OFFSET_MS || 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
})();
/* 测试钩子：覆盖 diskStats().free；'null' / 'unknown' 表示未知（不得当作磁盘已满） */
function diskFreeOverride() {
  const raw = process.env.WB_DISK_FREE_BYTES;
  if (raw == null || raw === '') return undefined;
  if (raw === 'null' || raw === 'unknown') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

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

/* ---------- 额度统计（每日计数 + 文件兜底持久化） ----------
 * 2026-12-08 收尾：额度文件跟数据根走（<数据根>/runtime/quota.json），启动时把旧位置
 * server/.quota.json 一次性搬过来；搬迁失败退回旧位置，额度功能不能因迁移死亡。 */
const RUNTIME_DIR = path.join(DATA_DIR, 'runtime');
const LEGACY_RUNTIME_FILES = ['.quota.json', '.prefs.json', '.prefs.json.bak'];

/** 把旧位置的本机运行状态搬进数据根（目标已存在 / 源损坏 / 无权限都只跳过，不阻塞启动） */
function migrateRuntimeFiles() {
  try { fs.mkdirSync(RUNTIME_DIR, { recursive: true }); } catch (e) {
    console.warn('[数据] 无法创建运行状态目录（额度/画像退回 server/ 下旧位置）：' + (e && e.message));
    return false;
  }
  let ok = true;
  for (const name of LEGACY_RUNTIME_FILES) {
    const src = path.join(__dirname, name);
    const dst = path.join(RUNTIME_DIR, name.replace(/^\./, ''));
    if (!fs.existsSync(src) || fs.existsSync(dst)) continue;
    try {
      if (name.endsWith('.json')) JSON.parse(fs.readFileSync(src, 'utf8'));  /* 损坏的源直接放弃 */
      try { fs.renameSync(src, dst); } catch (e) {
        /* 跨盘 rename 会 EXDEV：退化为复制 + 删除 */
        fs.copyFileSync(src, dst);
        fs.unlinkSync(src);
      }
      console.log('[数据] 已迁移本机运行状态：' + name + ' → ' + dst);
    } catch (e) {
      if (e instanceof SyntaxError) { console.warn('[数据] 旧运行状态文件损坏，已忽略：' + src); continue; }
      ok = false;
      console.warn('[数据] 迁移 ' + name + ' 失败（沿用旧位置）：' + (e && e.message));
    }
  }
  return ok;
}
migrateRuntimeFiles();

const QUOTA_FILE = process.env.AI_QUOTA_FILE
  ? path.resolve(ROOT, process.env.AI_QUOTA_FILE)
  : path.join(RUNTIME_DIR, 'quota.json');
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

/* ---------- 旧图片缓存（只读兼容层；text2image 写路径早已改 <数据根>/images） ----------
 * 2026-12-08 收尾：
 *   - 目录从 server/.cache/ai 搬到 <数据根>/legacy-cache-archive/（见 startLegacyCache()），
 *     server/ 下不再生成 .cache；
 *   - **不再调用 aiStore.cleanup()**：旧图按 24h TTL 淘汰曾经删掉还没搬进 assets 的原图
 *     （历史事故，见旧版注释），归档目录现在只读、体积冻结；
 *   - 读能力保留：resolveAiImage 第三级回退与 /api/ai/results 兜底仍走这里。
 * startLegacyCache() 在开库之后调用（需要库目录决定归档位置），库不可用时退化为旧位置。 */
const LEGACY_CACHE_SRC = path.join(__dirname, '.cache');
/* 惰性占位：开库前不碰磁盘（createStore 会 mkdir，那正是要清掉的 server/.cache），
 * 真正可用的 store 由 startLegacyCache() 建好后替换。 */
let aiStore = {
  get: () => null, list: () => [], patch: () => null,
  cleanup: () => ({ removed: 0 }), dir: path.join(LEGACY_CACHE_SRC, 'ai'), maxBytes: 20 * 1024 * 1024,
};

/**
 * 归档旧图片缓存并建立只读 store。不依赖 repo，库不可用时也照做（只跳过 assets 迁移）。
 * @returns {{dir:string, records:number, moved:number, failed:string|null}}
 */
function startLegacyCache(dataDir) {
  const archiveDir = path.join(dataDir, 'legacy-cache-archive');
  const oldDir = path.join(LEGACY_CACHE_SRC, 'ai.old');
  const activeDir = path.join(LEGACY_CACHE_SRC, 'ai');
  let moved = 0;
  let failed = null;
  try {
    if (fs.existsSync(oldDir)) {
      fs.mkdirSync(archiveDir, { recursive: true });
      for (const name of fs.readdirSync(oldDir)) {
        const src = path.join(oldDir, name);
        if (!fs.statSync(src).isFile()) continue;
        let dst = path.join(archiveDir, name);
        for (let i = 1; fs.existsSync(dst); i++) {           /* 同名不同内容：改名不覆盖 */
          const ext = path.extname(name);
          dst = path.join(archiveDir, name.slice(0, name.length - ext.length) + '.' + i + ext);
        }
        try { fs.renameSync(src, dst); moved++; } catch (e) {
          fs.copyFileSync(src, dst); fs.unlinkSync(src); moved++;
        }
      }
      try { fs.rmdirSync(oldDir); } catch (e) { /* 非空/占用：留着，下次再收 */ }
    }
  } catch (e) {
    failed = (e && e.message) || String(e);
    console.warn('[缓存] 旧图片缓存归档失败（保留源，下次重试）：' + failed);
  }
  /* 空的 server/.cache 目录一并清掉（非空时 rmdir 会失败，静默保留） */
  try {
    const active = fs.existsSync(activeDir) ? fs.readdirSync(activeDir).length : 0;
    if (active) console.warn('[缓存] ' + activeDir + ' 仍有 ' + active + ' 个文件（迁移未完成），保留待下次启动处理');
    else { try { fs.rmdirSync(activeDir); } catch (e) { /* 已被删除或非空 */ } }
  } catch (e) { /* 读目录失败：忽略 */ }
  try { fs.rmdirSync(LEGACY_CACHE_SRC); } catch (e) { /* 非空：保留 */ }

  const dir = failed ? activeDir : archiveDir;
  try {
    aiStore = createStore({ dir });
  } catch (e) {
    console.warn('[缓存] 只读兼容层不可用（旧 id 将 404）：' + (e && e.message));
    aiStore = { get: () => null, list: () => [], patch: () => null, dir, cleanup: () => ({ removed: 0 }), maxBytes: 20 * 1024 * 1024 };
    return { dir, records: 0, moved, failed: (e && e.message) || String(e) };
  }
  const records = aiStore.list(50).length;
  console.log(records || moved
    ? '[缓存] 旧图片缓存：只读兼容层（' + records + ' 条记录，归档于 ' + aiStore.dir + '）'
    : '[缓存] 旧图片缓存：不存在（跳过）');
  return { dir: aiStore.dir, records, moved, failed };
}

/* ---------- 落盘失败时的 15 分钟内存兜底（spec-03 §3.1 步骤 8 / §5） ---------- */
const assetMemory = createAssetMemory();

/* ---------- 审美画像（选择 → 轴得分 → 【偏好】段；只影响提示词） ---------- */
const aiPrefs = createPrefs({
  onEvent(ev) {
    /* 旁路归档：prefs_events 失败只 warn，绝不影响画像计算与出图 */
    if (!repo) return;
    try { repo.appendPrefsEvent(ev); } catch (e) { console.warn('[prefs] 事件归档失败（忽略）：' + (e && e.message)); }
  },
});

/* 生成一个分组 id（前端未传或格式非法时使用） */
function makeGroupId() {
  return 'grp_' + Date.now().toString(36) + '_' + require('crypto').randomBytes(3).toString('hex');
}

const GROUP_ID_RE = /^grp_[a-z0-9]+_[a-z0-9]{6}$/;

/* ---------- 矢量化（Otsu / 反相 / 预设，见 ai/vectorize.js） ---------- */

/* ---------- 文生图主流程（P2 插桩：调用/生成双记账 + 原图永久落盘，spec-03 §3.1） ---------- */
function aiDiskInfo() {
  let ds = { free: null, imageBytes: 0, count: 0 };
  if (repo) {
    try { ds = repo.diskStats(); } catch (e) {
      console.warn('[history] diskStats 失败（按未知处理，绝不当作磁盘已满）：' + (e && e.message));
    }
  }
  const override = diskFreeOverride();
  const rawFree = override !== undefined
    ? override
    : (ds && Object.prototype.hasOwnProperty.call(ds, 'free') ? ds.free : null);
  /* free === null 只表示「未知」（statfs 失败），绝不能当成磁盘已满；0 是真实的「没有剩余空间」 */
  const free = (typeof rawFree === 'number' && Number.isFinite(rawFree) && rawFree >= 0) ? rawFree : null;
  return {
    free,
    imageBytes: Number(ds && ds.imageBytes) || 0,
    count: Number(ds && ds.count) || 0,
  };
}

function fmtGB(bytes) {
  return (Number(bytes) / (1024 * 1024 * 1024)).toFixed(1) + 'GB';
}

async function text2image(req, res) {
  const t0 = Date.now();
  const payload = await readJsonBody(req);
  const model = String(payload.model || '');
  const size = String(payload.size || '');
  const detail = payload.detail == null ? 'standard' : String(payload.detail);
  const rawPrompt = payload.prompt == null ? '' : String(payload.prompt);
  /* 批次/变体夹取（与旧行为一致） */
  let batch = Math.trunc(Number(payload.batch) || 1);
  let clamped = false;
  if (!Number.isFinite(batch) || batch < 1) { batch = 1; if (Number(payload.batch) !== 1) clamped = true; }
  if (batch > variants.MAX_VARIANTS) { batch = variants.MAX_VARIANTS; clamped = true; }
  let variantIndex = Math.trunc(Number(payload.variantIndex) || 0);
  if (!Number.isFinite(variantIndex) || variantIndex < 0) { variantIndex = 0; clamped = true; }
  if (variantIndex > batch - 1) { variantIndex = batch - 1; clamped = true; }
  const groupRaw = String(payload.groupId || '');
  const groupId = GROUP_ID_RE.test(groupRaw) ? groupRaw : makeGroupId();
  /* 工作台 / 项目归属：非法格式一律置空，不报错（spec-03 §3.1 步骤 1） */
  const workspaceId = typeof payload.workspaceId === 'string' ? payload.workspaceId.slice(0, 128) : '';
  const projectId = typeof payload.projectId === 'string' && ID_RE.test(payload.projectId) ? payload.projectId : null;

  if (size !== '1024x1024' && size !== '2048x2048') {
    return json(res, 400, { code: 10005, msg: '仅支持 1024x1024 / 2048x2048' });
  }

  let inv = null;
  const finishInv = patch => {
    if (!inv || !repo) return;
    try { repo.finishInvocation(inv.id, patch); } catch (e) { console.warn('[history] 收尾调用记录失败（忽略）：' + (e && e.message)); }
  };

  try {
    const { active, model: modelName } = pickProvider(model, config);

    /* 步骤 2：provider 已确定 → 立刻建调用行（建行失败只 warn，不拖垮主流程） */
    if (repo) {
      try {
        inv = repo.createInvocation({
          provider: active,
          model: modelName,
          ip: (req.socket && req.socket.remoteAddress) || '',
          ua: req.headers && req.headers['user-agent'] ? String(req.headers['user-agent']) : '',
        });
      } catch (e) {
        console.warn('[history] 创建调用记录失败（继续生成）：' + (e && e.message));
      }
    }

    /* 步骤 3：变体计划 + 提示词组装（纯函数，同一入参必得同一结果） */
    const prefsSummary = aiPrefs.summary();
    const planList = variants.plan({ count: batch, prefs: prefsSummary, detail });
    const variant = planList[Math.min(variantIndex, Math.max(0, planList.length - 1))] || null;
    const prefPhrases = variants.preferencePhrases(prefsSummary);

    let promptUsed;
    try {
      promptUsed = assemblePromptV2({
        prompt: payload.prompt,
        detail,
        variant,
        prefsApplied: prefsSummary.applied,
        prefPhrases,
      });
    } catch (e) {
      finishInv({
        status: 'failed', httpStatus: 400, errorCode: String((e && e.code) || 10002),
        errorMsg: (e && (e.msg || e.message)) || '提示词校验失败', elapsedMs: Date.now() - t0,
      });
      throw e;
    }

    /* 命中重复词（与前端 js/ai-repeat.js 同口径）+ 组装输入快照 */
    const duplicateTerms = duplicateTermsOf(rawPrompt);
    const promptMeta = buildPromptMeta({
      payload, prefsSummary, variant, duplicates: duplicateTerms, batch, variantIndex, detail, truncated: false,
    });

    const q = quotaInfo();
    if (q.remain <= 0) {
      finishInv({
        status: 'failed', httpStatus: 429, errorCode: '10001',
        errorMsg: '额度已耗尽，禁止继续调用', elapsedMs: Date.now() - t0,
      });
      return json(res, 429, { code: 10001, msg: '额度已耗尽，禁止继续调用', quota: q });
    }

    /* 步骤 5：调上游；失败也要把上游原文记进 invocations */
    let img;
    try {
      img = await callProvider({ provider: active, prompt: promptUsed, size, config });
    } catch (err) {
      const code = (err && err.code) || 10003;
      const http = (err && err.http) || (code === 10001 ? 429 : code === 10002 ? 400 : code === 10005 ? 400 : code === 10004 ? 422 : 502);
      finishInv({
        status: 'failed',
        httpStatus: (err && err.httpStatus) || http,
        errorCode: String(code),
        errorMsg: (err && (err.msg || err.message)) || '上游调用失败',
        upstreamRaw: err && err.raw ? String(err.raw) : null,
        elapsedMs: Date.now() - t0,
      });
      throw err;
    }
    consumeQuota(1);
    finishInv({ status: 'succeeded', httpStatus: 200, elapsedMs: Date.now() - t0 });

    /* 步骤 7：合规校验 + 原图永久落盘 + 生成记录（事务） */
    const valid = validate(img.buffer, img.mime);
    const saveMime = valid.mime === 'image/jpeg' ? 'image/jpeg'
      : (img.mime === 'image/jpeg' || img.mime === 'image/png' || img.mime === 'image/webp') ? img.mime
        : 'image/png';

    const disk = aiDiskInfo();
    const warnings = [];
    const tier = disk.free !== null && disk.free < 1024 * 1024 * 1024 ? 'full'
      : (disk.free !== null && disk.free < 2 * 1024 * 1024 * 1024 ? 'warn' : 'ok');
    if (disk.imageBytes > 10 * 1024 * 1024 * 1024) {
      warnings.push('图片已占 ' + fmtGB(disk.imageBytes) + '，建议清理隐藏记录（不会自动删除）');
    }

    let asset = null;
    let gen = null;
    let memId = '';
    const invocationInput = {
      provider: active, model: modelName,
      ip: (req.socket && req.socket.remoteAddress) || '',
      ua: req.headers && req.headers['user-agent'] ? String(req.headers['user-agent']) : '',
    };
    const generationInput = {
      workspaceId,
      projectId,
      groupId,
      variantId: variant ? variant.id : '',
      variantLabel: variant ? variant.label : '',
      axes: variant ? variant.axes : [],
      userPrompt: rawPrompt,
      promptUsed,
      promptMeta,
      provider: active,
      model: modelName,
      size,
      isValid: valid.is_valid,
      colorRatio: valid.color_ratio,
      note: valid.note,
      width: valid.width,
      height: valid.height,
    };
    let assetFallback = false;
    let fallbackExplained = false;   // 模块已给出更准确的告警（例如「已删除临时文件」）时不再叠一句笼统的
    try {
      if (tier === 'full') {
        const e = new Error('剩余磁盘 ' + fmtGB(disk.free) + ' < 1GB');
        e.code = 10003;
        throw e;
      }
      if (!repo) {
        const e = new Error('数据库不可用，无法永久落盘');
        e.code = 10003;
        throw e;
      }
      /* 事务：putAsset + createGeneration + linkInvocation 同进同退。
       * 回滚后的素材挽救（C2）在 save-generation 里：文件已落盘就不许谎报「未落盘」——
       * 补回 assets 行后重试一次记录写入；记录仍失败也保留素材并如实告警。 */
      const persist = saveGenerationWithAsset({
        db,
        repo,
        invocation: inv,
        invocationInput,
        asset: {
          buffer: img.buffer,
          mime: saveMime,
          source: 'generated',
          meta: { width: valid.width, height: valid.height },
        },
        generation: generationInput,
      });
      asset = persist.asset;
      gen = persist.generation;
      if (persist.warning) { warnings.push(persist.warning); fallbackExplained = true; }
      if (persist.outcome === 'recovered') {
        console.warn('[history] 首次入库事务回滚，已恢复素材与生成记录：' +
          ((persist.error && (persist.error.msg || persist.error.message)) || persist.error));
      }
      if (!asset) assetFallback = true;
    } catch (e) {
      /* 前置判断（磁盘 / 无库）或仓储层意外异常 → 按「没有素材」兜底 */
      console.warn('[history] 原图落盘/入库失败，走内存兜底：' + ((e && (e.msg || e.message)) || e));
      assetFallback = true;
    }

    if (assetFallback) {
      /* 步骤 8：内存兜底 15 分钟（不落盘、不删已有历史） */
      asset = null;
      gen = null;
      if (!fallbackExplained) {
        warnings.push(tier === 'full'
          ? '磁盘空间不足，本张图片仅保留 15 分钟'
          : '图片未落盘，仅保留 15 分钟');
      }
      try { memId = assetMemory.put(img.buffer, saveMime); } catch (e2) {
        console.warn('[history] 内存兜底失败：' + (e2 && e2.message));
      }
      /* 图片没落盘也要把这张生成记进历史（asset_id=''，15 分钟后原图不可取但记录仍在） */
      if (repo) {
        try {
          if (!inv) inv = repo.createInvocation(invocationInput);
          gen = repo.createGeneration(Object.assign({}, generationInput, {
            invocationId: inv && inv.id ? inv.id : '',
            assetId: '',
          }));
          try { repo.linkInvocation(inv.id, gen.id); } catch (e3) { /* 关联失败不影响历史记录 */ }
        } catch (e3) {
          console.warn('[history] 兜底生成记录写入失败（忽略）：' + (e3 && (e3.msg || e3.message)));
          gen = null;
        }
      }
    }

    if (tier === 'warn') {
      warnings.push('磁盘空间不足（剩余 ' + fmtGB(disk.free) + '），建议清理已隐藏记录');
      try { if (repo) repo.audit('disk-warn', 'asset', asset ? asset.id : '', { free: disk.free }); } catch (e) { /* 忽略 */ }
    }

    const imageId = asset ? compatImageId(asset.id) : (memId || '');
    const imgUrl = asset ? '/api/assets/' + asset.id : (memId ? '/api/ai/image/' + memId : '');
    const saved = {
      id: imageId,
      img_url: imgUrl,
      mime: saveMime,
      bytes: img.buffer.length,
      width: valid.width,
      height: valid.height,
      is_valid: valid.is_valid,
      color_ratio: valid.color_ratio,
      note: valid.note,
      prompt: rawPrompt.trim(),
      prompt_used: promptUsed,
      group_id: groupId,
      variant_id: variant ? variant.id : '',
      variant_label: variant ? variant.label : '',
      axes: variant ? variant.axes : [],
      preferred: false,
      provider: active,
      model: modelName,
      size,
      detail,
      created_at: gen ? gen.createdAt : new Date().toISOString(),
      /* P2 新增（只增不改） */
      generation_id: gen ? gen.id : '',
      asset_id: asset ? asset.id : '',
    };
    const body = {
      code: 0,
      msg: 'success',
      provider: active,
      model: modelName,
      fallback: false,
      elapsed_ms: Date.now() - t0,
      prompt_used: promptUsed,
      prompt_meta: promptMeta,
      variant,
      group_id: groupId,
      batch_clamped: clamped,
      batch_ignored: false, // 兼容字段：批量已真实生效，恒为 false（P3 删除）
      prefs_applied: prefsSummary.applied,
      data: [saved],
      quota: quotaInfo(),
    };
    if (warnings.length) body.warnings = warnings;
    json(res, 200, body);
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

/* ---------- 首选（选择最满意一张） → 画像（spec-03 §3.3） ---------- */
async function preferImage(req, res) {
  try {
    const payload = await readJsonBody(req);
    const imageId = String(payload.imageId || '');
    if (!imageId) return json(res, 400, { code: 10002, msg: '缺少 imageId' });

    /* 新路径：gen / ast / img 兼容 id 都能定位到 generation */
    if (repo) {
      const gen = repo.findGenerationByImageId(imageId);
      if (gen) {
        const groupId = String(payload.groupId || gen.groupId || '');
        const updated = repo.setPreferred(groupId, gen.id);
        const siblings = repo.listGenerations({ groupId, limit: 500, includeHidden: true }).items
          .filter(x => x.id !== gen.id)
          .map(x => ({
            id: compatImageId(x.assetId) || x.id,
            group_id: x.groupId,
            variant_id: x.variantId || '',
            axes: Array.isArray(x.axes) ? x.axes : [],
          }));
        const chosenAxes = Array.isArray(updated.axes) ? updated.axes : [];
        const result = aiPrefs.record({
          group_id: groupId,
          chosen: { id: imageId, group_id: groupId, variant_id: updated.variantId || '', axes: chosenAxes },
          siblings,
        });
        return json(res, 200, {
          code: 0,
          data: { image: toLegacyResult(updated, updated.asset), prefs: result.summary },
          applied: result.summary.applied,
        });
      }
    }

    /* 兼容：旧 .cache 里的 img id（数据库不可用 / 历史旧记录） */
    const img = aiStore.get(imageId);
    if (!img) return json(res, 404, { code: 10004, msg: '图片不存在或已过期' });
    const rec = img.record;
    const groupId = String(payload.groupId || rec.group_id || '');

    if (groupId) {
      for (const meta of aiStore.list(50)) {
        if (meta.group_id !== groupId || !meta.preferred || meta.id === imageId) continue;
        try { aiStore.patch(meta.id, { preferred: false }); } catch (e) { console.warn('[prefs] 取消旧首选失败：', e.message); }
      }
    }
    let updated = null;
    try { updated = aiStore.patch(imageId, { preferred: true }); } catch (e) { console.warn('[prefs] 写入首选失败：', e.message); }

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
    json(res, code === 10003 ? 500 : 400, { code, msg: (err && (err.msg || err.message)) || '偏好保存失败' });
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

/**
 * 统一解析 AI 图片（/api/ai/image/:id、/api/ai/vectorize）：
 *  1. assets（新库，ast_ 或旧前端 img_ 兼容 id）；
 *  2. assetMemory（落盘失败时的 15 分钟内存兜底）；
 *  3. 旧 .cache/ai（兼容历史 id）。
 * @returns {{buffer:Buffer, mime:string, source:string, asset?:object, record?:object}|null}
 */
function resolveAiImage(id) {
  const s = String(id == null ? '' : id);
  if (!s) return null;
  if (repo) {
    let asset = null;
    if (/^ast_/.test(s)) asset = repo.getAsset(s);
    else if (/^img_/.test(s)) {
      const aid = assetIdFromCompat(s);
      if (aid) asset = repo.getAsset(aid);
    }
    if (asset) {
      if (asset.fileState !== 'ok') return null;
      try {
        return { buffer: fs.readFileSync(asset.absPath), mime: asset.mime, source: 'asset', asset };
      } catch (e) { /* 文件丢失：继续尝试内存 / 旧缓存 */ }
    }
  }
  const mem = assetMemory.get(s);
  if (mem) return { buffer: mem.buffer, mime: mem.mime, source: 'memory' };
  const legacy = aiStore.get(s);
  if (legacy) return { buffer: legacy.buffer, mime: legacy.mime, source: 'cache', record: legacy.record };
  return null;
}

async function vectorizeImage(req, res) {
  const payload = await readJsonBody(req);
  const id = String(payload.imageId || '');
  const img = resolveAiImage(id);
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
let dbWarned = false;        // 无数据库模式的日志只打一次
/* 只读闸门（I4）：自检节流到 10 分钟一次、失败后可被后续成功自检解除。
 * WB_DB_SELFCHECK_INTERVAL_MS 是测试钩子（0 = 每次写都查），生产不设即模块默认 10 分钟。 */
const DB_SELF_CHECK_INTERVAL_MS = (() => {
  const n = Number(process.env.WB_DB_SELFCHECK_INTERVAL_MS);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : undefined;
})();
const health = createHealthGate({
  selfCheck: () => (db ? db.selfCheck() : { ok: false, detail: '数据库已关闭' }),
  intervalMs: DB_SELF_CHECK_INTERVAL_MS,
});
const DB_MAX_BODY = 28 * 1024 * 1024;          // 素材上传体上限（路由层 413）
const DB_MAX_JSON_BODY = 17 * 1024 * 1024;     // 快照 doc_json ≤ 16MB，留 JSON 包装余量
/* 快照包单文件上限（spec-02 §3.6：50MB）。WB_PKG_MAX_BYTES 是测试钩子（默认 50MB），
 * 用于在真实服务上低成本复现 413，不影响生产默认值。 */
const DB_PKG_MAX_BYTES = (() => {
  const n = Number(process.env.WB_PKG_MAX_BYTES);
  return Number.isFinite(n) && n >= 1024 ? Math.trunc(n) : 50 * 1024 * 1024;
})();

try {
  db = require('./ai/db').open({ now: () => Date.now() + CLOCK_OFFSET_MS });
  repo = require('./ai/db/repo').createRepo(db);
  console.log('[db] 数据库已打开：' + db.path + '（schema_version=' + db.version() + '）');
  /* 自检默认关（01 册 §7.2：冷启动 ≤80ms）。只有 WB_DB_SELFCHECK=1 时 open() 才跑了，
     这时把结论搬进闸门；没跑就只记一下时间点（checkedOk 保持 null = 「未检查」，
     绝不能当成「已通过」，也绝不能当成「失败」）。 */
  if (db.checkedOnOpen) {
    health.startup(db.selfCheckResult || { ok: false, detail: '自检未给出结果' });
  } else {
    health.startup(null);
    console.log('[db] 启动自检未开启（WB_DB_SELFCHECK=1 可启用）；机会式自检最多 10 分钟一次');
  }
} catch (e) {
  dbError = (e && e.message) || String(e);
  console.error('[db] 数据库不可用，进入无数据库模式：' + dbError);
  if (db) { try { db.close(); } catch (e2) { /* 忽略 */ } }
  db = null;
  repo = null;
}

/* 旧图片缓存收尾（2026-12-08）：不分库是否可用都要做——先归档到数据根，再删空的 server/.cache。
 * ① 活动目录 .cache/ai 里还有文件时，先迁进永久素材库 assets（复用 migrate-cache.js），
 *    迁移没完成就**不删**，留给下次启动（历史上 cleanup 正是在这一步连图一起删的）；
 * ② .cache/ai.old（早已迁完的旧目录）整体归档到 <数据根>/legacy-cache-archive/；
 * ③ 全程不再调用 aiStore.cleanup()，旧图不再有 TTL 淘汰。 */
(function finishLegacyCache() {
  const activeDir = path.join(LEGACY_CACHE_SRC, 'ai');
  let activeLeft = 0;
  try { activeLeft = fs.existsSync(activeDir) ? fs.readdirSync(activeDir).length : 0; } catch (e) { activeLeft = 0; }
  if (activeLeft && repo) {
    try {
      const migMod = require('./ai/migrate-cache');
      const mig = migMod.migrateCache({ repo, cacheDir: activeDir });
      const safe = migMod.cleanupSafe(mig);
      console.log('[数据库] 旧图片缓存迁移：新增 ' + mig.migrated + ' 张，去重命中 ' + mig.duplicated +
        ' 张，原图已丢失 ' + mig.expired + ' 张，坏 sidecar ' + mig.skipped + ' 张，失败 ' + mig.failed.length +
        ' 张' + (mig.renamed ? '（已改名 .cache/ai.old，待归档）' : ''));
      if (!safe) console.warn('[缓存] 旧图片缓存迁移未完成（失败 ' + mig.failed.length + ' 张），原目录保留，下次启动重试');
    } catch (e) {
      console.warn('[数据库] 旧图片缓存迁移失败（不阻塞启动，原目录保留）：' + (e && e.message));
    }
  } else if (activeLeft) {
    console.warn('[缓存] 数据库不可用，暂不迁移 ' + activeDir + '（' + activeLeft + ' 个文件），原样保留');
  }
  const dataRoot = db && db.path ? path.dirname(db.path) : DATA_DIR;
  startLegacyCache(dataRoot);
})();

/* 测试钩子：WB_DB_FORCE_READONLY=1 强制只读模式（线上不用；test-db-api.cjs 的 C 段验证写路由 10003）。
   真实只读（selfCheck 不通过）由 health 闸门负责（启动自检 + 机会式自检）。 */
if (db && health.readonly == null && process.env.WB_DB_FORCE_READONLY === '1') {
  health.force('WB_DB_FORCE_READONLY（测试钩子）');
  console.warn('[db] 测试钩子生效：只读模式');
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

/**
 * 快照类写路由的幂等选项（I1）：响应里带 doc + 每张 svgText，16MB 的快照若整包再存进
 * idempotency_keys 等于同一份数据在库里放两遍、放 24 小时。这里只记「实体坐标 + warnings」，
 * 重放时按快照 id 现读；快照已被删 → 重放层返回 409，绝不回一份陈旧 body。
 * @param {boolean} withTopWarnings 响应顶层是否也带 warnings（POST /api/snapshots 带）
 */
function idemSnapshotOpts(withTopWarnings) {
  return {
    compact: true,
    record: body => {
      const data = body && body.data ? body.data : {};
      return {
        marker: 'snapshot',
        entityId: typeof data.id === 'string' ? data.id : '',
        warnings: Array.isArray(data.warnings) ? data.warnings : [],
      };
    },
    replay: rec => {
      const id = typeof rec.entityId === 'string' ? rec.entityId : '';
      const snap = id ? repo.getSnapshot(id, { includeDoc: true }) : null;
      if (!snap) return null;
      const warnings = Array.isArray(rec.warnings) ? rec.warnings : [];
      const data = Object.assign({}, snap, { warnings });
      const body = { code: 0, msg: 'success', data };
      if (withTopWarnings) body.warnings = warnings;
      return { status: Number(rec.status) || 200, body };
    },
  };
}

/** 无数据库模式：全部新路由都从这里返回（HTTP 200，便于前端探测并显示原因） */
function dbUnavailable(res) {
  if (!dbWarned) {
    dbWarned = true;
    console.warn('[db] 无数据库模式：/api/db|projects|snapshots|assets 一律返回 10003（/api/ai/* 不受影响）');
  }
  return json(res, 200, { code: 10003, msg: '数据库不可用：' + dbError });
}

function dbWriteBlocked(res) {
  return json(res, 200, { code: 10003, msg: '数据库只读：' + health.readonly });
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
        /* 走通用入口写自动存稿时同样执行 30 条上限（与 /autosave 行为一致） */
        if (data && data.kind === 'autosave') {
          try { repo.pruneAutosaves(data.projectId, 30); } catch (e) { console.warn('[db] 清理自动存稿失败（忽略）：' + e.message); }
        }
        return {
          status: 200,
          /* warnings 透传（总册 §3.3：超限标签 / 超长标签 / title 截断 …），前端据此提示用户 */
          body: { code: 0, msg: 'success', data, warnings: data.warnings || [] },
        };
      }, idemSnapshotOpts(true));
      return json(res, r.status, r.body);
    }
    throw httpErr(10002, '不支持的方法：' + m, 405);
  }

  /* ============================================================
   * 快照包 v2 路由（spec-02 §3.6）
   * ★ 路由顺序：/api/snapshots/export-all 与 /api/snapshots/:id/export 必须排在
   *   `/api/snapshots/:id` 的 ID 校验之前，否则 "export-all" 会被当成非法 id 直接 404。
   * ============================================================ */

  /* GET /api/snapshots/export-all?projectId= → {format:'badge.snapshotlib', version:2, items:[pkg…]} */
  if (seg.length === 1 && seg[0] === 'export-all') {
    if (m !== 'GET') throw httpErr(10002, '不支持的方法：' + m, 405);
    const projectId = u.searchParams.get('projectId') || undefined;
    /* 导出全部不内嵌图片，按默认 50MB 上限判断（测试钩子只压单条包，避免把整库导出误伤） */
    return dbOk(res, repo.exportSnapshotLibrary(projectId, {}));
  }

  /* POST /api/snapshots/import → 导入一个 v2 包（或直接传 {projectId, package}） */
  if (seg.length === 1 && seg[0] === 'import') {
    if (m !== 'POST') throw httpErr(10002, '不支持的方法：' + m, 405);
    /* 包可内嵌图片，body 上限跟单包上限走（+1MB 给 JSON 包装/转义留余量） */
    const body = await dbReadJson(req, DB_PKG_MAX_BYTES + 1024 * 1024);
    const pkg = body.pkg || body.package || body;
    const projectId = typeof body.projectId === 'string' && body.projectId ? body.projectId : undefined;
    const key = req.headers['idempotency-key'];
    const r = repo.withIdempotency(key, 'POST', u.pathname, () => ({
      status: 200,
      body: { code: 0, msg: 'success', data: repo.importSnapshotPackage(pkg, { projectId }) },
    }), idemSnapshotOpts(false));
    return json(res, r.status, r.body);
  }

  /* GET /api/snapshots/:id/export?embed=1 → 单个 badge.snapshot.pkg v2（超出单包上限 413） */
  if (seg.length === 2 && seg[1] === 'export') {
    if (m !== 'GET') throw httpErr(10002, '不支持的方法：' + m, 405);
    const snapId = seg[0];
    if (!ID_RE.test(snapId) || !/^snp_/.test(snapId)) throw httpErr(10004, '快照不存在', 404);
    const embed = u.searchParams.get('embed') === '1';
    return dbOk(res, repo.exportSnapshotPackage(snapId, { embed, maxBytes: DB_PKG_MAX_BYTES }));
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
    const r = repo.withIdempotency(key, 'POST', u.pathname, () => {
      const data = repo.createSnapshot(input);
      /* 自动存稿只保留最近 30 条（spec-00 §4.2 步骤 5）；清理失败不阻断写入 */
      try { repo.pruneAutosaves(data.projectId, 30); } catch (e) { console.warn('[db] 清理自动存稿失败（忽略）：' + e.message); }
      return { status: 200, body: { code: 0, msg: 'success', data } };
    }, idemSnapshotOpts(false));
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
    /* 下载名带旧前端兼容 id（img_），旧测试/旧前端缓存都能对上；普通上传素材同样可用 */
    const download = u.searchParams.get('download') === '1'
      ? path.basename('ai-' + (compatImageId(id) || id) + '.' + ext) : null;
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

/* ---------- 生成历史（spec-03 §3.4 / §3.5） ---------- */
async function dbHistory(req, res, u, seg) {
  const m = req.method;
  if (seg.length === 1 && seg[0] === 'generations' && m === 'GET') {
    const limitRaw = qNum(u, 'limit');
    /* 与 repo.page() 完全一致的归一：limit ∈ [1,500]（默认 120），offset ≥ 0 */
    const limit = Number.isFinite(Number(limitRaw)) ? Math.min(500, Math.max(1, Math.trunc(Number(limitRaw)) || 1)) : 120;
    const offsetRaw = qNum(u, 'offset');
    const offset = Number.isFinite(Number(offsetRaw)) ? Math.max(0, Math.trunc(Number(offsetRaw))) : 0;
    const out = repo.listGenerations({
      limit,
      offset,
      projectId: u.searchParams.get('projectId') || undefined,
      groupId: u.searchParams.get('groupId') || undefined,
      workspaceId: u.searchParams.get('workspaceId') || undefined,
      q: u.searchParams.get('q') || undefined,
      from: u.searchParams.get('from') || undefined,
      to: u.searchParams.get('to') || undefined,
      includeHidden: u.searchParams.get('includeHidden') === '1',
    });
    return dbOk(res, {
      items: out.items.map(g => toFeedItem(g, g.asset)),
      total: out.total,
      page: { limit, offset, hasMore: offset + out.items.length < out.total },
    });
  }
  if (seg.length === 2 && seg[0] === 'generations' && m === 'PATCH') {
    const id = seg[1];
    if (!ID_RE.test(id) || !/^gen_/.test(id)) throw httpErr(10004, '生成记录不存在', 404);
    const body = await dbReadJson(req);
    if (body.hidden === undefined) throw httpErr(10002, '缺少 hidden', 400);
    return dbOk(res, repo.setGenerationHidden(id, !!body.hidden));
  }
  if (seg.length === 1 && seg[0] === 'summary' && m === 'GET') {
    return dbOk(res, repo.historySummary({
      projectId: u.searchParams.get('projectId') || undefined,
      workspaceId: u.searchParams.get('workspaceId') || undefined,
    }));
  }
  throw httpErr(10004, '接口不存在：' + u.pathname, 404);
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
  health.refresh();
  let version = 0;
  try { version = db.version(); } catch (e) { version = 0; }
  const readonly = health.blocked;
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
      p !== '/api/assets' && !p.startsWith('/api/assets/') &&
      p !== '/api/history' && !p.startsWith('/api/history/')) {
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
      health.refresh();
      if (health.blocked) { dbWriteBlocked(res); return true; }
    }
    if (resName === 'projects') await dbProjects(req, res, u, seg);
    else if (resName === 'snapshots') await dbSnapshots(req, res, u, seg);
    else if (resName === 'history') await dbHistory(req, res, u, seg);
    else await dbAssets(req, res, u, seg);
  } catch (e) {
    dbFail(res, e);
  }
  return true;
}

/* ---------- 徽章渲染服务（POST /api/render/badge · GET /api/render/health） ----------
 * render-badge.js 是 ESM（server/render/package.json 标记 type:module），
 * 本文件是 CommonJS，用动态 import() 加载并缓存。 */
const RENDER_EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

let renderModule = null;
async function getRenderModule() {
  if (!renderModule) renderModule = await import('./render/render-badge.js');
  return renderModule;
}

function renderEdgeInfo() {
  const p = RENDER_EDGE_CANDIDATES.find(x => fs.existsSync(x));
  return { exists: !!p, path: p || null };
}

/* 错误码 → HTTP 状态（其余一律 500） */
const RENDER_CODE_TO_HTTP = {
  BADGE_SPEC_INVALID: 400,
  BADGE_ASSET_MISSING: 422,
  BADGE_RESOURCE_EXHAUSTED: 503,
};

/* 渲染接口 Bearer 鉴权（题库侧 Task 4 发 Authorization: Bearer <BADGE_RENDER_TOKEN>）。
 * 留空 = 未配置，放行并打一条开放模式告警；配置后强制校验。 */
const RENDER_TOKEN = process.env.BADGE_RENDER_TOKEN || '';
if (!RENDER_TOKEN) {
  console.warn('[render] 渲染接口未配置 BADGE_RENDER_TOKEN，处于开放模式');
}

/* 渲染失败 stage → 排障动作（与 render-badge.js 的 stage 一一对应；文案面向运维）。
 * 独立版没有题库的日志面板，调用方只能靠响应里的 hint 判断该查哪里。 */
const RENDER_STAGE_HINT = {
  validate: '从设计工作台快照卡点「复制」重新取得快照 id，再试一次',
  spawn: '确认本机已装 Microsoft Edge，且生成器进程有权启动 msedge.exe（安全软件可能拦截）',
  boot: '确认生成器进程对工作区目录有读取权限，并查看生成器进程 stderr 里的 boot 失败原因',
  export: '查看生成器进程 stderr；必要时把 size 降到 1024 重试',
  applySnapshot: '确认该快照 id 存在于当前工作区（GET /api/snapshots 内能查到）',
  render: '查看生成器进程 stderr 里的完整错误',
  unknown: '先看 GET /api/render/health 的 edge 字段，再看生成器进程 stderr',
};
function renderHint(stage) { return RENDER_STAGE_HINT[stage] || RENDER_STAGE_HINT.unknown; }

/* 最近一次渲染失败（仅内存，进程重启即清）：给 /api/render/health 做独立排障用 */
let lastRenderError = null;

async function renderBadgeRoute(req, res) {
  const t0 = Date.now();
  /* 鉴权收口：读 body 之前校验 Authorization 头（不打印 token，只记来源地址） */
  if (RENDER_TOKEN && req.headers.authorization !== 'Bearer ' + RENDER_TOKEN) {
    console.warn('[render] 渲染接口未授权：' + ((req.socket && req.socket.remoteAddress) || 'unknown'));
    return json(res, 401, { code: 'UNAUTHORIZED', msg: '渲染接口未授权' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (e) {
    return json(res, 400, { code: 'BADGE_SPEC_INVALID', msg: '请求体不是合法 JSON', detail: {} });
  }
  const snapshotId = String(payload.snapshotId || '');
  const size = payload.size;
  const traceId = payload.traceId == null ? '' : String(payload.traceId);
  const detail = { traceId };
  try {
    const mod = await getRenderModule();
    const result = await mod.renderBadge({
      snapshotId,
      size,
      traceId,
      apiBase: 'http://127.0.0.1:' + PORT,
    });
    return json(res, 200, {
      code: 0,
      msg: 'success',
      data: {
        pngBase64: result.png.toString('base64'),
        sha256: result.sha256,
        width: result.width,
        height: result.height,
        elapsedMs: result.elapsedMs,
      },
      detail,
    });
  } catch (err) {
    const code = (err && err.code) || 'BADGE_RENDER_FAILED';
    const http = RENDER_CODE_TO_HTTP[code] || 500;
    const stage = (err && err.stage) || 'unknown';
    const hint = renderHint(stage);
    /* 记住最近一次失败（只在这里写；成功分支不覆盖），供 /api/render/health 排查 */
    lastRenderError = { code, stage, at: new Date().toISOString() };
    /* 失败日志：全上下文，一行结构化 JSON，不含任何密钥 */
    console.error(JSON.stringify({
      traceId, snapshotId, stage, errorCode: code, hint,
      elapsedMs: Date.now() - t0, message: (err && err.message) || String(err),
    }));
    /* detail 只加不减：traceId 必须保留（既有契约），再追加 stage + hint。
     * 不回 snapshotId（与上游一致，不多暴露）。 */
    return json(res, http, {
      code,
      msg: (err && err.message) || '渲染失败',
      detail: Object.assign({}, detail, { stage, hint }),
    });
  }
}

function renderHealthRoute(_req, res) {
  let freeDiskBytes = null;
  try {
    if (typeof fs.statfsSync === 'function') {
      const s = fs.statfsSync(ROOT);
      if (s && typeof s.bavail === 'number' && typeof s.bsize === 'number') {
        freeDiskBytes = s.bavail * s.bsize;
      }
    }
  } catch (e) { freeDiskBytes = null; }
  const edge = renderEdgeInfo();
  return json(res, 200, {
    ok: true,
    node: process.version,
    edge: edge.exists,
    edgePath: edge.path,
    freeDiskBytes,
    freeMemBytes: os.freemem(),
    /* 独立版排障：没配 token 是开放模式；以及最近一次渲染失败是什么 */
    renderToken: RENDER_TOKEN ? 'required' : 'open',
    lastErrorCode: lastRenderError ? lastRenderError.code : null,
    lastErrorAt: lastRenderError ? lastRenderError.at : null,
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

  if (p === '/api/render/health' && req.method === 'GET') {
    return renderHealthRoute(req, res);
  }
  if (p === '/api/render/badge' && req.method === 'POST') {
    return renderBadgeRoute(req, res);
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
        ok: !!(db && !health.blocked),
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
    const limit = Math.max(1, Math.min(500, Number(u.searchParams.get('limit')) || 20));
    const offset = Math.max(0, Math.trunc(Number(u.searchParams.get('offset')) || 0));
    /* 新数据源：generations + assets（响应结构保持 {code, data:[meta…]}，上限 50 → 500） */
    if (repo) {
      try {
        const out = repo.listGenerations({ limit, offset });
        return json(res, 200, {
          code: 0,
          data: out.items.map(g => toLegacyResult(g, g.asset)),
          total: out.total,
          page: { limit, offset, hasMore: offset + out.items.length < out.total },
        });
      } catch (e) {
        console.warn('[history] /api/ai/results 读取数据库失败，回退旧缓存：' + (e && e.message));
      }
    }
    return json(res, 200, { code: 0, data: aiStore.list(limit) });
  }
  if (p.startsWith('/api/ai/image/') && req.method === 'GET') {
    const id = p.slice('/api/ai/image/'.length);
    /* 先 assets（含旧 img_ 兼容 id），再内存兜底，最后旧 .cache */
    const img = resolveAiImage(id);
    if (!img) { res.writeHead(404); return res.end('Not Found'); }
    const headers = { 'Content-Type': img.mime, 'Cache-Control': 'public, max-age=3600' };
    if (u.searchParams.get('download') === '1') {
      const ext = img.mime === 'image/jpeg' ? '.jpg' : (img.mime === 'image/webp' ? '.webp' : '.png');
      const name = compatImageId(id) || id;
      headers['Content-Disposition'] = `attachment; filename="ai-${name}${ext}"`;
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
    console.log(`[徽章工作台] 数据库：${db.path}（schema_version=${db.version()}${health.readonly ? '；只读模式：' + health.readonly : ''}）`);
  } else {
    console.log(`[徽章工作台] 数据库不可用（无数据库模式）：${dbError}`);
  }
});
