/*!
 * repo.js — 仓储层（DAO）（P0-2，规格 01 册 §3.3 / §3.5 / §3.6，02 册 §2.4，总册 §3.1）
 *
 * 用法：
 *   const repo = require('./repo.js').createRepo(db);   // db = db/index.js:open() 的返回值
 *
 * 约定（冻结）：
 *  - 全部同步函数；失败抛 { code, msg, http }（不写 HTTP 响应，交给路由层映射）：
 *      10002 → 400 参数缺失/非法
 *      10003 → 500 服务端/存储错误
 *      10004 → 404 资源不存在 / 文件已失效
 *      10006 → 409 幂等键冲突但响应体不一致（仅防御）
 *      10007 → 409 乐观锁版本冲突 / 唯一约束冲突
 *      10008 → 422 契约校验失败
 *  - handle 一律通过 db.handle 现取（P0-1 用 getter 暴露，restore 后会换对象，禁止缓存）。
 *  - STRICT 表不接受 undefined：所有 run() 参数先过显式归一（null / 0 / ''）。
 *  - 所有 :id 先过 ID_RE；file_name 读回必须 path.basename(file_name) === file_name。
 *
 * 本卡实现：项目 / 快照 / 图案 / 素材 / 幂等 / 审计 / 生成历史（P2）。
 * P2 新增：createInvocation / finishInvocation / createGeneration / listGenerations /
 * getGeneration / setGenerationHidden / setPreferred / historySummary / appendPrefsEvent / linkInvocation。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { newId, ID_RE } = require('./ids.js');
const { summarize, docHash } = require('./doc.js');
const { assetIdFromCompat } = require('../history.js');

/* ---------- 常量（规格硬阈值） ---------- */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;        // 总册 §3.3：assets 单文件 ≤ 20 MB
const MAX_THUMB_BYTES = 512 * 1024;              // 总册 §3.3：thumbDataUrl 解码 ≤ 512 KB
const MAX_DOC_BYTES = 16 * 1024 * 1024;          // 总册 §3.3：doc_json ≤ 16 MB
const MAX_SVG_BYTES = 8 * 1024 * 1024;           // 总册 §3.3：pattern.svg_text ≤ 8 MB
const MAX_DOC_PATTERNS = 20;                     // 总册 §3.3 / main.js MAX_PATTERNS
const MAX_TEXT_LAYERS = 50;                      // 总册 §3.3
const MAX_TEXT_LAYERS_BYTES = 2 * 1024 * 1024;   // 总册 §3.3：textLayers 序列化字符串 ≤ 2 MB
const MAX_TITLE = 80;                            // projects.title CHECK 1..80
const MAX_NAME = 80;                             // snapshots.name CHECK 1..80
const MAX_NOTE = 500;
const MAX_TAGS = 8;
const MAX_TAG_LEN = 24;
const IDEM_TTL_MS = 24 * 3600 * 1000;            // 幂等行 24h 过期
/* 幂等行只在 ≤ 64KB 时存完整响应（逐字节重放最便宜）；更大的响应（16MB 快照）改存
 * 压缩记录（实体坐标 + 状态），重放时按 id 现读 —— 否则一张快照会在库里存两份。 */
const IDEM_COMPACT_BYTES = 64 * 1024;
const LIST_MAX = 500;                            // limit clamp 上限
const DEFAULT_PROJECT_TITLE = '未命名项目';
/* 默认项目名末尾序号：匹配「未命名项目 12」这类标题（允许中间有空格/全角数字之外的情况） */
const DEFAULT_TITLE_RE = /^未命名项目\s+(\d+)$/;

const KINDS = ['manual', 'autosave', 'checkpoint'];
const ORIGINS = ['web', 'import', 'legacy-migrate'];
const STATUSES = ['active', 'archived'];
const ASSET_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const ASSET_SOURCES = ['generated', 'uploaded', 'builtin', 'migrated-cache', 'text-image'];
const PATTERN_SOURCES = ['ai-generate', 'local-upload', 'raster-import', 'builtin-material', 'region-edit'];
const MIME_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
/* 快照包 v2（spec-02 §3.6）：单文件上限 50MB；导出全部用不同的 format 区分 */
const PKG_FORMAT = 'badge.snapshot.pkg';
const LIB_FORMAT = 'badge.snapshotlib';
const PKG_VERSION = 2;
const PKG_MAX_BYTES = 50 * 1024 * 1024;

/* ============================================================
 * 错误与工具
 * ============================================================ */

/** 构造 { code, msg, http } 错误对象（唯一的抛出形状） */
function fail(code, msg, http) {
  const e = new Error(msg);
  e.code = code;
  e.msg = msg;
  e.http = http;
  return e;
}
const err400 = msg => fail(10002, msg, 400);
const err404 = msg => fail(10004, msg, 404);
const err409 = msg => fail(10007, msg, 409);
const err422 = msg => fail(10008, msg, 422);
/* 快照包超过单文件上限：spec-02 §3.6 要求 HTTP 413（业务码沿用 10004，详情在 msg） */
const err413 = msg => fail(10004, msg, 413);

/** 数据库/磁盘层的原生错误 → 10003 */
function asStoreError(e, what) {
  if (e && typeof e.code === 'number' && typeof e.msg === 'string') return e; // 已是契约错误
  const msg = (what ? what + '：' : '') + (e && e.message ? e.message : String(e));
  return fail(10003, msg, 500);
}

const isStr = v => typeof v === 'string';
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** 分页归一：limit ∈ [1,500]、offset ≥ 0 */
function page(opts) {
  const o = opts || {};
  const rawLimit = o.limit == null ? 50 : Number(o.limit);
  const rawOffset = o.offset == null ? 0 : Number(o.offset);
  const limit = Number.isFinite(rawLimit) ? clamp(Math.trunc(rawLimit) || 1, 1, LIST_MAX) : 50;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.trunc(rawOffset)) : 0;
  return { limit, offset };
}

/** LIKE 子串匹配：转义 % _ \，配合 ESCAPE '\' 使用（q 按字面处理） */
function likePattern(q) {
  return '%' + String(q).replace(/[\\%_]/g, m => '\\' + m) + '%';
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function iso(ms) {
  return new Date(ms).toISOString();
}

/** 文件名的目录守卫：读回时 basename === 自身，否则视为不可用 */
function safeRelName(name) {
  if (!isStr(name) || name === '') return null;
  if (path.basename(name) !== name) return null;
  if (name === '.' || name === '..') return null;
  return name;
}

function safeJsonParse(s, fallback) {
  try { return JSON.parse(s); } catch (e) { return fallback; }
}

/** yyyy.mm.dd HH:MM:SS（本地时间；用作文件名的一部分与创建时间戳区分） */
function timeText(ms) {
  const d = new Date(ms);
  const p = (n, w) => String(n).padStart(w || 2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '_' +
    p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.' + p(d.getMilliseconds(), 3);
}

/** 一个字符串里是否含有路径分隔符（Windows 的 \ 与 / 都算） */
function hasPathSep(s) {
  return isStr(s) && (s.indexOf('/') >= 0 || s.indexOf('\\') >= 0);
}

/* ============================================================
 * 工厂
 * ============================================================ */

/**
 * 创建仓储实例。
 * @param {{handle:any, tx:Function, path:string}} db db/index.js:open() 的返回值
 * @param {{now?:()=>number}} [opts]
 */
function createRepo(db, opts) {
  if (!db || !db.handle) throw fail(10003, '数据库不可用（createRepo 需要 open() 的返回值）', 500);
  /* 数据目录完全依赖库文件路径：拿不到 db.path 就拒建（以前会回落到 '.', 把图片写到 cwd 下） */
  if (!isStr(db.path) || !db.path) throw fail(10003, '数据库不可用（db.path 缺失，无法定位数据目录）', 500);
  const o = opts || {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();

  /* handle 每次现取（禁止缓存：P0-1 的 restore() 会替换连接对象） */
  const h = () => db.handle;
  const get1 = (sql, ...args) => h().prepare(sql).get(...args);
  const getAll = (sql, ...args) => h().prepare(sql).all(...args);
  const runSql = (sql, ...args) => h().prepare(sql).run(...args);
  const tx = fn => (typeof db.tx === 'function' ? db.tx(fn) : fn());

  /* 数据目录随库文件（open() 已建 images/thumbs/backups） */
  function dataDir() {
    return path.dirname(db.path);
  }
  const imagesDir = () => path.join(dataDir(), 'images');
  const thumbsDir = () => path.join(dataDir(), 'thumbs');

  /** 目录内条目名列表；目录不存在 → [] */
  function listDirNames(dir) {
    try { return fs.readdirSync(dir); } catch (e) { return []; }
  }
  function dirBytes(dir, filter) {
    let total = 0;
    let n = 0;
    for (const name of listDirNames(dir)) {
      if (filter && !filter(name)) continue;
      let st;
      try { st = fs.statSync(path.join(dir, name)); } catch (e) { continue; }
      if (!st.isFile()) continue;
      total += st.size;
      n++;
    }
    return { bytes: total, count: n };
  }

  /** 原子写：先写 <name>.tmp 再 rename（§3.5 步骤 4） */
  function writeAtomic(dir, name, buf) {
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, name);
    const tmp = target + '.tmp';
    try {
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, target);
    } catch (e) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e2) { /* 忽略 */ }
      throw asStoreError(e, '写入文件失败（' + name + '）');
    }
    return target;
  }
  function removeQuietly(abs) {
    try { if (abs && fs.existsSync(abs)) fs.unlinkSync(abs); } catch (e) { /* 忽略 */ }
  }

  /**
   * 解码 data URL：data:image/(png|jpeg|webp);base64,<b64>，解码后 ≤ 512KB。
   * 返回 { buffer, mime } 或 { invalid:true }（按总册 §3.3：非法 → 丢弃缩略图，快照照存）。
   * 非法时把原串留给 legacy_thumb 原样存列（§2.1 snapshots.legacy_thumb）。
   */
  function decodeDataUrl(dataUrl) {
    if (!isStr(dataUrl) || !dataUrl) return { invalid: true };
    const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
    if (!m) return { invalid: true };
    let buf;
    try { buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64'); } catch (e) { return { invalid: true }; }
    if (!buf.length || buf.length > MAX_THUMB_BYTES) return { invalid: true };
    return { buffer: buf, mime: m[1].toLowerCase() };
  }

  /** 解码裸 base64（PATCH /api/assets/:id 的 thumbBase64），上限同 dataURL */
  function decodeBase64(b64) {
    if (!isStr(b64) || !b64) return null;
    let buf;
    try { buf = Buffer.from(b64.replace(/\s+/g, ''), 'base64'); } catch (e) { return null; }
    if (!buf.length || buf.length > MAX_THUMB_BYTES) return null;
    return { buffer: buf, mime: 'image/jpeg' };
  }

  /* ============================================================
   * 行 → 契约对象投影
   * ============================================================ */

  function thumbUriOf(file) {
    const name = safeRelName(file);
    return name ? '/api/assets/thumb/' + name : null;
  }

  function projectCounts(id) {
    const row = get1(
      'SELECT (SELECT count(*) FROM snapshots s WHERE s.project_id = ?) AS snapshots,' +
      ' (SELECT count(DISTINCT p.id) FROM patterns p JOIN snapshot_patterns sp ON sp.pattern_id = p.id' +
      '   JOIN snapshots s2 ON s2.id = sp.snapshot_id WHERE s2.project_id = ?) AS patterns,' +
      ' (SELECT count(*) FROM generations g WHERE g.project_id = ? AND g.hidden = 0) AS generations,' +
      ' (SELECT count(*) FROM assets a WHERE a.generation_id IN (SELECT id FROM generations g2 WHERE g2.project_id = ?)) AS assets',
      id, id, id, id) || {};
    return {
      snapshots: Number(row.snapshots || 0),
      patterns: Number(row.patterns || 0),
      generations: Number(row.generations || 0),
      assets: Number(row.assets || 0),
    };
  }

  /** projects 行 → Project（总册 §3.1）；rev 不进投影（乐观锁字段只在 updateProject 内部用） */
  function toProject(row) {
    if (!row) return null;
    const cur = row.current_snapshot_id == null ? null : String(row.current_snapshot_id);
    let thumbFile = row.thumb_file;
    if (!thumbFile && cur) {
      const s = get1('SELECT thumb_file, legacy_thumb FROM snapshots WHERE id = ?', cur);
      if (s) thumbFile = s.thumb_file || s.legacy_thumb;
    }
    return {
      id: row.id,
      title: row.title,
      status: row.status,
      thumbUri: thumbUriOf(thumbFile),
      docVersion: Number(row.doc_version),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastOpenedAt: row.last_opened_at,
      counts: projectCounts(row.id),
      currentSnapshotId: cur,
    };
  }

  /** snapshots 行 → SnapshotMeta（总册 §3.1） */
  function toSnapshot(row, withDoc) {
    if (!row) return null;
    const tags = safeJsonParse(row.tags_json, []);
    const summary = safeJsonParse(row.summary_json, {});
    const meta = {
      id: row.id,
      projectId: row.project_id,
      name: row.name,
      kind: row.kind,
      origin: row.origin,
      docVersion: Number(row.doc_version),
      thumbUri: thumbUriOf(row.thumb_file) || (row.legacy_thumb == null ? null : row.legacy_thumb),
      note: row.note,
      tags: Array.isArray(tags) ? tags : [],
      createdAt: row.created_at,
      summary: summary && typeof summary === 'object' ? summary : {},
      pinned: Number(row.pinned) === 1,
    };
    if (withDoc) {
      meta.docBytes = Number(row.doc_bytes);
      meta.docHash = row.doc_hash;
      meta.doc = safeJsonParse(row.doc_json, null);
      meta.patterns = patternsOf(row.id);
    }
    return meta;
  }

  /** 按 snapshot_patterns.z 顺序取图案原文 */
  function patternsOf(snapshotId) {
    const rows = getAll(
      'SELECT p.id, p.sha256, p.svg_text, p.source, p.name, p.asset_id, p.bytes, p.created_at' +
      ' FROM snapshot_patterns sp JOIN patterns p ON p.id = sp.pattern_id' +
      ' WHERE sp.snapshot_id = ? ORDER BY sp.z ASC', snapshotId);
    return rows.map(toPattern);
  }

  function toPattern(row) {
    return {
      id: row.id,
      sha256: row.sha256,
      svgText: row.svg_text,
      source: row.source,
      name: row.name,
      assetId: row.asset_id == null ? null : row.asset_id,
      bytes: Number(row.bytes),
      createdAt: row.created_at,
    };
  }

  function toAsset(row) {
    const fileOk = safeRelName(row.file_name);
    return {
      id: row.id,
      sha256: row.sha256,
      mime: row.mime,
      bytes: Number(row.bytes),
      width: Number(row.width),
      height: Number(row.height),
      source: row.source,
      fileState: row.file_state,
      uri: '/api/assets/' + row.id,
      thumbUri: thumbUriOf(row.thumb_file),
      createdAt: row.created_at,
      hidden: Number(row.hidden) === 1,
      generationId: row.generation_id == null ? null : row.generation_id,
      fileName: fileOk,
    };
  }

  /* ---------- 生成历史（P2）投影 ---------- */

  function toInvocation(row) {
    if (!row) return null;
    return {
      id: row.id,
      provider: row.provider,
      model: row.model,
      status: row.status,
      httpStatus: Number(row.http_status),
      elapsedMs: Number(row.elapsed_ms),
      errorCode: row.error_code == null ? null : row.error_code,
      errorMsg: row.error_msg == null ? null : row.error_msg,
      upstreamRaw: row.upstream_raw == null ? null : row.upstream_raw,
      requestIp: row.request_ip,
      userAgent: row.user_agent,
      createdAt: row.created_at,
      finishedAt: row.finished_at == null ? null : row.finished_at,
    };
  }

  /** generations 行（可带 LEFT JOIN assets 的 asset_* 列）→ GenerationRecord */
  function toGeneration(row) {
    if (!row) return null;
    const axes = safeJsonParse(row.axes_json, []);
    const meta = safeJsonParse(row.prompt_meta_json, {});
    const assetId = String(row.asset_id || '');
    let asset = null;
    if (row.asset_file_state != null && assetId) {
      asset = {
        id: assetId,
        fileState: row.asset_file_state,
        mime: row.asset_mime == null ? '' : row.asset_mime,
        bytes: Number(row.asset_bytes) || 0,
        width: Number(row.asset_width) || 0,
        height: Number(row.asset_height) || 0,
        thumbUri: thumbUriOf(row.asset_thumb_file),
      };
    }
    return {
      id: row.id,
      invocationId: row.invocation_id,
      workspaceId: row.workspace_id,
      projectId: row.project_id == null ? null : row.project_id,
      groupId: row.group_id,
      variantId: row.variant_id,
      variantLabel: row.variant_label,
      axes: Array.isArray(axes) ? axes : [],
      userPrompt: row.user_prompt,
      promptUsed: row.prompt_used,
      promptMeta: meta && typeof meta === 'object' ? meta : {},
      provider: row.provider,
      model: row.model,
      size: row.size,
      isPreferred: Number(row.is_preferred) === 1,
      assetId,
      asset,
      isValid: row.is_valid == null ? null : Number(row.is_valid) === 1,
      colorRatio: Number(row.color_ratio) || 0,
      note: row.note || '',
      width: Number(row.width) || 0,
      height: Number(row.height) || 0,
      hidden: Number(row.hidden) === 1,
      createdAt: row.created_at,
    };
  }

  const GEN_SELECT =
    'SELECT g.*, a.file_state AS asset_file_state, a.mime AS asset_mime,' +
    ' a.bytes AS asset_bytes, a.width AS asset_width, a.height AS asset_height,' +
    ' a.thumb_file AS asset_thumb_file' +
    ' FROM generations g LEFT JOIN assets a ON a.id = g.asset_id';

  /* ============================================================
   * 项目
   * ============================================================ */

  /**
   * 下一个默认项目名：「未命名项目 <n>」，n = 现有标题里的最大序号 + 1。
   * 不用「项目数 + 1」：删（或改名）过之后会撞上已有的名字，列表里出现两个「未命名项目 2」。
   */
  function nextDefaultTitle() {
    let max = 0;
    for (const row of getAll('SELECT title FROM projects')) {
      const m = DEFAULT_TITLE_RE.exec(String(row.title || ''));
      if (m) max = Math.max(max, Number(m[1]) || 0);
    }
    return DEFAULT_PROJECT_TITLE + ' ' + (max + 1);
  }

  function createProject(input) {
    const i = input || {};
    let title = isStr(i.title) ? i.title.trim() : '';
    if (!title) title = nextDefaultTitle();
    if (title.length > MAX_TITLE) title = title.slice(0, MAX_TITLE);
    const ts = isStr(i.now) && i.now ? i.now : iso(now());
    const id = newId('prj');
    try {
      runSql(
        'INSERT INTO projects(id, title, status, thumb_file, doc_version, current_snapshot_id,' +
        ' current_group_id, rev, created_at, updated_at, last_opened_at)' +
        ' VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        id, title, 'active', null, 2, null, null, 1, ts, ts, ts);
    } catch (e) {
      throw asStoreError(e, '创建项目失败');
    }
    return getProject(id);
  }

  function projectRow(id) {
    if (!ID_RE.test(String(id == null ? '' : id))) return null;
    return get1('SELECT * FROM projects WHERE id = ?', String(id));
  }

  function getProject(id) {
    return toProject(projectRow(id));
  }

  function listProjects(opts) {
    const p = page(opts);
    const status = isStr(opts && opts.status) ? opts.status : 'all';
    if (status !== 'all' && STATUSES.indexOf(status) < 0) throw err400('status 非法：' + JSON.stringify(status));
    const where = status === 'all' ? '' : ' WHERE status = ?';
    const args = status === 'all' ? [] : [status];
    const totalRow = get1('SELECT count(*) AS n FROM projects' + where, ...args);
    /* last_opened_at DESC；同毫秒时以 rowid DESC 兜底，保证新建的在前 */
    const rows = getAll('SELECT * FROM projects' + where +
      ' ORDER BY last_opened_at DESC, rowid DESC LIMIT ? OFFSET ?', ...args, p.limit, p.offset);
    return { items: rows.map(toProject), total: Number((totalRow && totalRow.n) || 0) };
  }

  function updateProject(id, patch) {
    const row = projectRow(id);
    if (!row) throw err404('项目不存在');
    const pt = patch || {};
    if (pt.expectedRev != null) {
      const want = Number(pt.expectedRev);
      if (!Number.isFinite(want)) throw err400('expectedRev 必须是数字');
      if (want !== Number(row.rev)) {
        throw err409('版本冲突：期望 rev=' + want + '，当前 rev=' + row.rev);
      }
    }
    const sets = [];
    const args = [];
    if (pt.title !== undefined) {
      const title = isStr(pt.title) ? pt.title.trim().slice(0, MAX_TITLE) : '';
      if (!title) throw err400('title 不能为空');
      sets.push('title = ?'); args.push(title);
    }
    if (pt.status !== undefined) {
      if (STATUSES.indexOf(pt.status) < 0) throw err400('status 非法：' + JSON.stringify(pt.status));
      sets.push('status = ?'); args.push(pt.status);
    }
    if (pt.currentSnapshotId !== undefined) {
      const cid = pt.currentSnapshotId;
      if (cid != null) {
        const s = ID_RE.test(String(cid)) ? get1('SELECT id, project_id FROM snapshots WHERE id = ?', String(cid)) : null;
        if (!s) throw err404('快照不存在');
        if (s.project_id !== row.id) throw err400('currentSnapshotId 不属于该项目');
      }
      sets.push('current_snapshot_id = ?'); args.push(cid == null ? null : String(cid));
    }
    if (pt.docVersion !== undefined) {
      const dv = Number(pt.docVersion);
      if (!Number.isFinite(dv)) throw err400('docVersion 必须是数字');
      sets.push('doc_version = ?'); args.push(Math.trunc(dv));
    }
    const ts = iso(now());
    sets.push('rev = rev + 1', 'updated_at = ?'); args.push(ts);
    try {
      runSql('UPDATE projects SET ' + sets.join(', ') + ' WHERE id = ?', ...args, row.id);
    } catch (e) {
      throw asStoreError(e, '更新项目失败');
    }
    return getProject(row.id);
  }

  function touchProject(id) {
    const row = projectRow(id);
    if (!row) return;
    try {
      runSql('UPDATE projects SET last_opened_at = ? WHERE id = ?', iso(now()), row.id);
    } catch (e) {
      throw asStoreError(e, '更新 last_opened_at 失败');
    }
  }

  /* ============================================================
   * 图案
   * ============================================================ */

  function upsertPattern(input) {
    const i = input || {};
    if (!isStr(i.svgText) || !i.svgText) throw err400('svgText 不能为空');
    const bytes = Buffer.byteLength(i.svgText, 'utf8');
    if (bytes > MAX_SVG_BYTES) throw err422('图案原文过大（> 8MB）');
    const source = isStr(i.source) && i.source ? i.source : 'local-upload';
    if (PATTERN_SOURCES.indexOf(source) < 0) throw err400('图案 source 非法：' + JSON.stringify(source));
    const name = (isStr(i.name) ? i.name : '').slice(0, 120);
    const assetId = i.assetId == null || i.assetId === '' ? null : String(i.assetId);
    const sha = sha256Hex(Buffer.from(i.svgText, 'utf8'));
    const hit = get1('SELECT * FROM patterns WHERE sha256 = ?', sha);
    if (hit) return toPattern(hit);
    const id = newId('pat');
    try {
      runSql('INSERT INTO patterns(id, sha256, svg_text, source, name, asset_id, bytes, created_at)' +
        ' VALUES(?,?,?,?,?,?,?,?)', id, sha, i.svgText, source, name, assetId, bytes, iso(now()));
    } catch (e) {
      /* 并发/重入撞唯一索引：回读既有行 */
      const again = get1('SELECT * FROM patterns WHERE sha256 = ?', sha);
      if (again) return toPattern(again);
      throw asStoreError(e, '写入图案失败');
    }
    return toPattern(get1('SELECT * FROM patterns WHERE id = ?', id));
  }

  /* ============================================================
   * 快照
   * ============================================================ */

  /** 校验 doc（总册 §3.3）：patterns ≤ 20、每项 svgSha256 64 hex、textLayers ≤ 2MB
   *  **会就地截断** doc.textLayers（> 50 层 → 保留前 50 + warnings，见 §3.3）。
   *  因此调用方必须在它之后才 `JSON.stringify(doc)`，否则 doc_json 与 doc 不一致。
   *  @returns {{warnings:string[]}} */
  function validateDoc(doc) {
    const warnings = [];
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw err422('doc 必须是对象');
    if (!Array.isArray(doc.patterns)) throw err422('doc.patterns 必须是数组');
    if (doc.patterns.length > MAX_DOC_PATTERNS) throw err422('图案数量超限（> ' + MAX_DOC_PATTERNS + '）');
    for (let k = 0; k < doc.patterns.length; k++) {
      const sp = doc.patterns[k];
      const shaVal = sp && sp.svgSha256;
      if (!isStr(shaVal) || !/^[0-9a-f]{64}$/.test(shaVal)) {
        throw err422('图案原文缺失，拒绝保存以免丢图（doc.patterns[' + k + '].svgSha256）');
      }
    }
    /* 总册 §3.3：> 50 层 = 截断并记 warnings（保留前 50 层，顺序不变） */
    if (Array.isArray(doc.textLayers) && doc.textLayers.length > MAX_TEXT_LAYERS) {
      const dropped = doc.textLayers.length - MAX_TEXT_LAYERS;
      doc.textLayers = doc.textLayers.slice(0, MAX_TEXT_LAYERS);
      warnings.push('文本层超过 ' + MAX_TEXT_LAYERS + ' 层，已保留前 ' + MAX_TEXT_LAYERS + ' 层（丢弃 ' + dropped + ' 层）');
    }
    /* textLayers 的体积单独设上限（不改写 doc：超 2MB 直接拒绝，前端据此提示精简文字） */
    if (Array.isArray(doc.textLayers)) {
      const layerBytes = Buffer.byteLength(JSON.stringify(doc.textLayers), 'utf8');
      if (layerBytes > MAX_TEXT_LAYERS_BYTES) {
        throw err422('文本层内容过大（序列化 ' + layerBytes + ' 字节 > 2MB），请精简文字或减少文本层');
      }
    }
    return { warnings };
  }

  function normalizeName(name) {
    if (!isStr(name)) return '';
    return name.trim().slice(0, MAX_NAME);
  }

  /**
   * 标签归一（总册 §3.3：≤ 8 个、每个 ≤ 24 字）。
   * 不再静默丢弃：被截断 / 被丢掉的都写进 warnings，随响应体返回给前端提示。
   * @param {unknown} tags
   * @param {string[]} warnings
   * @returns {string[]}
   */
  function normalizeTags(tags, warnings) {
    const out = [];
    if (!Array.isArray(tags)) return out;
    const warn = Array.isArray(warnings) ? warnings : [];
    let over = 0;
    let truncated = 0;
    let droppedNonStr = 0;
    for (const t of tags) {
      if (!isStr(t)) { droppedNonStr++; continue; }
      const v = t.trim();
      if (!v) continue;
      if (out.length >= MAX_TAGS) { over++; continue; }
      if (v.length > MAX_TAG_LEN) {
        truncated++;
        out.push(v.slice(0, MAX_TAG_LEN));
      } else {
        out.push(v);
      }
    }
    if (truncated) warn.push('标签有 ' + truncated + ' 个超过 ' + MAX_TAG_LEN + ' 字，已截断');
    if (over) warn.push('标签超过 ' + MAX_TAGS + ' 个，已丢弃 ' + over + ' 个');
    if (droppedNonStr) warn.push('标签有 ' + droppedNonStr + ' 个不是字符串，已忽略');
    return out;
  }

  /**
   * 新建快照（规格 §2.3(a) 第 4 步 / brief 步骤 2）：
   *  ① upsert 项目（缺省创建「未命名项目 N」）
   *  ② insert snapshots（doc_hash / doc_bytes / summary）
   *  ③ 逐个 upsertPattern（sha256 去重）
   *  ④ insert snapshot_patterns（z = 数组下标）
   *  ⑤ projects.current_snapshot_id = id
   *  ⑥ thumbDataUrl 解码写 thumbs/snap_<id>.jpg；legacy_thumb 原样存列
   */
  function createSnapshot(input) {
    const i = input || {};
    const kind = isStr(i.kind) && i.kind ? i.kind : 'manual';
    if (KINDS.indexOf(kind) < 0) throw err400('kind 非法：' + JSON.stringify(kind));
    const origin = isStr(i.origin) && i.origin ? i.origin : 'web';
    if (ORIGINS.indexOf(origin) < 0) throw err400('origin 非法：' + JSON.stringify(origin));
    if (!i.doc || typeof i.doc !== 'object') throw err422('doc 缺失');

    /* 先校验（可能就地截断 textLayers），再序列化：否则 doc_json 会与 doc 不一致 */
    const validated = validateDoc(i.doc);
    let docJson;
    try { docJson = JSON.stringify(i.doc); } catch (e) { throw err422('doc 无法序列化'); }
    const docBytes = Buffer.byteLength(docJson, 'utf8');
    if (docBytes > MAX_DOC_BYTES) throw err422('快照过大，请减少图案数量（doc_json > 16MB）');
    const dHash = docHash(docJson);

    /* 图案入参：{id?, name, source, svgText}[]；缺省从 doc.patterns 取同名/同序号项 */
    let patterns = Array.isArray(i.patterns) ? i.patterns : null;
    if (!patterns) {
      if (i.doc.patterns.length) throw err422('缺少 patterns（图案原文），拒绝保存以免丢图');
      patterns = [];
    }
    if (patterns.length !== i.doc.patterns.length) {
      throw err422('patterns 数量（' + patterns.length + '）与 doc.patterns（' + i.doc.patterns.length + '）不一致');
    }
    const prepared = patterns.map((p, k) => {
      const row = p || {};
      const docPat = i.doc.patterns[k] || {};
      if (!isStr(row.svgText) || !row.svgText) throw err422('图案原文缺失，拒绝保存以免丢图（patterns[' + k + ']）');
      /* 内容寻址以原文为准；同时**复算比对** doc.patterns[k].svgSha256：
         doc 与 patterns 必须按同一顺序一一对应，对不上说明其中一边是旧数据/顺序错位，
         存下去会让「按 hash 还原图案」还原出别的图（总册 §3.3：拒绝保存 10008）。 */
      const sha = sha256Hex(Buffer.from(row.svgText, 'utf8'));
      const docSha = isStr(docPat.svgSha256) ? docPat.svgSha256.toLowerCase() : '';
      if (docSha !== sha) {
        throw err422('图案原文与 doc.patterns[' + k + '].svgSha256 不一致（doc=' + (docSha.slice(0, 12) || '空') +
          '…，原文=' + sha.slice(0, 12) + '…），拒绝保存以免还原出错的图');
      }
      const source = isStr(row.source) && row.source ? row.source
        : (isStr(docPat.source) && PATTERN_SOURCES.indexOf(docPat.source) >= 0 ? docPat.source : 'local-upload');
      if (PATTERN_SOURCES.indexOf(source) < 0) throw err400('图案 source 非法：' + JSON.stringify(source));
      const name = (isStr(row.name) && row.name ? row.name : (isStr(docPat.name) ? docPat.name : '')).slice(0, 120);
      const assetId = (isStr(row.assetId) && row.assetId) ? row.assetId
        : (docPat.aiMeta && isStr(docPat.aiMeta.assetId) && docPat.aiMeta.assetId ? docPat.aiMeta.assetId : null);
      return { svgText: row.svgText, sha, source, name, assetId };
    });

    /* ① 项目 */
    let projectId = isStr(i.projectId) && i.projectId ? i.projectId : null;
    if (projectId == null) {
      const created = createProject({});
      projectId = created.id;
    } else if (!projectRow(projectId)) {
      throw err404('项目不存在');
    }

    /* 自动存稿：同 (project_id, doc_hash) 直接返回既有（uq_snapshots_autosave）。
       唯一索引按 (project_id, doc_hash) 建，但历史脏数据/并发改写可能让某行挂着别的
       project_id。命中判断因此分两步：先按 (doc_hash, kind) 取候选，再确认候选确实属于
       本次请求的项目；不属于则记一条 warn 并当作未命中新建（否则会把别人的快照返回给本
       项目，历史列表里出现"别人的快照"）。 */
    const autosaveCandidates = kind === 'autosave'
      ? getAll("SELECT * FROM snapshots WHERE doc_hash = ? AND kind = 'autosave'", dHash)
      : [];
    const existingAutosave = autosaveCandidates.find(r => r.project_id === projectId) || null;
    if (existingAutosave) {
      return toSnapshot(existingAutosave, true);
    }
    if (autosaveCandidates.length) {
      console.warn('[repo] autosave 命中行的 project_id（' + autosaveCandidates.map(r => r.project_id).join(',') +
        '）与请求（' + projectId + '）不一致，按未命中处理，新建一条');
    }

    /* 旧快照迁移：legacy_snapshot_id 幂等（uq_snapshots_legacy） */
    const legacyId = i.legacySnapshotId == null || i.legacySnapshotId === '' ? null : String(i.legacySnapshotId);
    if (legacyId != null) {
      const dup = get1('SELECT * FROM snapshots WHERE legacy_snapshot_id = ?', legacyId);
      if (dup) {
        if (i.idempotencyKey) return toSnapshot(dup, true);
        throw err409('旧快照已迁移过：' + legacyId);
      }
    }

    /* 名称：缺省「快照 N」（N = 项目快照数 + 1） */
    const warnings = validated.warnings.slice();   // 校验阶段的截断提示（textLayers > 50 层）也要返回
    const rawName = isStr(i.name) ? i.name.trim() : '';
    let name = normalizeName(i.name);
    if (!name) {
      const n = get1('SELECT count(*) AS n FROM snapshots WHERE project_id = ?', projectId);
      name = ('快照 ' + (Number((n && n.n) || 0) + 1)).slice(0, MAX_NAME);
    } else if (rawName.length > MAX_NAME) {
      warnings.push('快照名超过 ' + MAX_NAME + ' 字，已截断');
    }
    const note = (isStr(i.note) ? i.note : '').slice(0, MAX_NOTE);
    if (isStr(i.note) && i.note.length > MAX_NOTE) warnings.push('备注超过 ' + MAX_NOTE + ' 字，已截断');
    const tags = normalizeTags(i.tags, warnings);
    const id = newId('snp');
    const ts = isStr(i.createdAt) && i.createdAt ? i.createdAt : iso(now());

    /* legacy_thumb 先定稿：旧 localStorage 的 dataURL 原样存列；非法/超大的 thumbDataUrl 也回落到这里 */
    let legacyThumb = isStr(i.legacyThumb) && i.legacyThumb ? i.legacyThumb : null;
    let thumbWrite = null;
    if (i.thumbDataUrl != null && i.thumbDataUrl !== '') {
      thumbWrite = decodeDataUrl(i.thumbDataUrl);
      if (thumbWrite.invalid) {
        /* 非法/超大 dataURL：丢弃缩略图，原串留给 legacy_thumb 原样存列（快照照存） */
        console.warn('[repo] thumbDataUrl 非法或超 512KB，已丢弃缩略图（快照照存）');
        warnings.push('缩略图数据非法或超过 512KB，已丢弃（快照照存）');
        if (!legacyThumb) legacyThumb = String(i.thumbDataUrl);
        thumbWrite = null;
      }
    }

    let snapshotRow = null;
    try {
      tx(() => {
        /* ② 快照行（thumb_file 先空，⑥ 落盘后回填；legacy_thumb 直接进主 INSERT，不再事务后 UPDATE） */
        runSql('INSERT INTO snapshots(id, project_id, name, kind, origin, doc_version, doc_json, doc_hash,' +
          ' doc_bytes, thumb_file, legacy_thumb, legacy_snapshot_id, note, tags_json, pinned, summary_json, created_at)' +
          ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          id, projectId, name, kind, origin, Number(i.doc.docVersion) || 2, docJson, dHash,
          docBytes, null, legacyThumb, legacyId, note, JSON.stringify(tags), 0, JSON.stringify(summarize(i.doc)), ts);

        /* ③ 图案 upsert + ④ snapshot_patterns（z = 数组下标） */
        for (let z = 0; z < prepared.length; z++) {
          const pat = upsertPattern(prepared[z]);
          runSql('INSERT INTO snapshot_patterns(snapshot_id, z, pattern_id) VALUES(?,?,?)', id, z, pat.id);
        }

        /* ⑤ 项目指向新快照 */
        runSql('UPDATE projects SET current_snapshot_id = ?, updated_at = ?, rev = rev + 1 WHERE id = ?',
          id, ts, projectId);
      });
    } catch (e) {
      throw asStoreError(e, '创建快照失败');
    }

    /* ⑥ 缩略图文件：事务提交后写盘（写失败 → thumb_file=null + warn，不阻断） */
    if (thumbWrite) {
      const thumbName = 'snap_' + id + '.' + MIME_EXT[thumbWrite.mime];
      try {
        writeAtomic(thumbsDir(), thumbName, thumbWrite.buffer);
        runSql('UPDATE snapshots SET thumb_file = ? WHERE id = ?', thumbName, id);
        runSql('UPDATE projects SET thumb_file = ? WHERE id = ?', thumbName, projectId);
      } catch (e) {
        console.warn('[repo] 快照缩略图写入失败（快照已保存，thumb_file=null）：' + (e && e.message));
        warnings.push('缩略图写入失败，已丢弃（快照照存）');
        removeQuietly(path.join(thumbsDir(), thumbName));
        thumbWrite = null;
      }
    }

    snapshotRow = get1('SELECT * FROM snapshots WHERE id = ?', id);
    const out = toSnapshot(snapshotRow, true);
    out.warnings = warnings;
    return out;
  }

  function snapshotRow(id) {
    if (!ID_RE.test(String(id == null ? '' : id))) return null;
    return get1('SELECT * FROM snapshots WHERE id = ?', String(id));
  }

  function getSnapshot(id, optsIn) {
    const row = snapshotRow(id);
    if (!row) return null;
    return toSnapshot(row, !!(optsIn && optsIn.includeDoc));
  }

  function listSnapshots(opts) {
    const o = opts || {};
    const p = page(o);
    const where = [];
    const args = [];
    if (o.projectId != null && o.projectId !== '') {
      where.push('project_id = ?'); args.push(String(o.projectId));
    }
    if (o.kind != null && o.kind !== '') {
      if (o.kind === 'visible') {
        where.push("kind IN ('manual','checkpoint')");
      } else if (KINDS.indexOf(o.kind) >= 0) {
        where.push('kind = ?'); args.push(o.kind);
      } else {
        throw err400('kind 非法：' + JSON.stringify(o.kind));
      }
    }
    if (isStr(o.q) && o.q.trim()) {
      where.push("name LIKE ? ESCAPE '\\'"); args.push(likePattern(o.q.trim()));
    }
    const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const totalRow = get1('SELECT count(*) AS n FROM snapshots' + clause, ...args);
    /* 置顶优先、再按 created_at DESC；同毫秒以 rowid DESC 兜底 */
    const rows = getAll('SELECT * FROM snapshots' + clause +
      ' ORDER BY pinned DESC, created_at DESC, rowid DESC LIMIT ? OFFSET ?', ...args, p.limit, p.offset);
    return { items: rows.map(r => toSnapshot(r, false)), total: Number((totalRow && totalRow.n) || 0) };
  }

  function patchSnapshot(id, patch) {
    const row = snapshotRow(id);
    if (!row) throw err404('快照不存在');
    const pt = patch || {};
    const sets = [];
    const args = [];
    const warnings = [];
    if (pt.name !== undefined) {
      const name = normalizeName(pt.name);
      if (!name) throw err400('name 不能为空');
      if (isStr(pt.name) && pt.name.trim().length > MAX_NAME) warnings.push('快照名超过 ' + MAX_NAME + ' 字，已截断');
      sets.push('name = ?'); args.push(name);
    }
    if (pt.note !== undefined) {
      if (isStr(pt.note) && pt.note.length > MAX_NOTE) warnings.push('备注超过 ' + MAX_NOTE + ' 字，已截断');
      sets.push('note = ?'); args.push((isStr(pt.note) ? pt.note : '').slice(0, MAX_NOTE));
    }
    if (pt.tags !== undefined) {
      if (!Array.isArray(pt.tags)) throw err400('tags 必须是数组');
      sets.push('tags_json = ?'); args.push(JSON.stringify(normalizeTags(pt.tags, warnings)));
    }
    if (pt.pinned !== undefined) {
      sets.push('pinned = ?'); args.push(pt.pinned ? 1 : 0);
    }
    if (sets.length) {
      try {
        runSql('UPDATE snapshots SET ' + sets.join(', ') + ' WHERE id = ?', ...args, row.id);
      } catch (e) {
        throw asStoreError(e, '更新快照失败');
      }
    }
    const out = toSnapshot(get1('SELECT * FROM snapshots WHERE id = ?', row.id), false);
    out.warnings = warnings;
    return out;
  }

  function deleteSnapshot(id) {
    if (!ID_RE.test(String(id == null ? '' : id))) throw err404('快照不存在');
    const row = get1('SELECT id, thumb_file FROM snapshots WHERE id = ?', String(id));
    if (!row) return false;
    try {
      tx(() => {
        runSql('DELETE FROM snapshots WHERE id = ?', row.id);
        /* 指向已删快照的项目：清空 current_snapshot_id（快照按引用计数不删） */
        runSql('UPDATE projects SET current_snapshot_id = NULL, thumb_file = NULL, updated_at = ?, rev = rev + 1' +
          ' WHERE current_snapshot_id = ?', iso(now()), row.id);
      });
    } catch (e) {
      throw asStoreError(e, '删除快照失败');
    }
    const thumb = safeRelName(row.thumb_file);
    if (thumb) removeQuietly(path.join(thumbsDir(), thumb));
    return true;
  }

  /** 只保留最近 keep 条 autosave（manual/checkpoint 永不删） */
  function pruneAutosaves(projectId, keep) {
    const k = Number(keep);
    if (!Number.isFinite(k) || k < 0) throw err400('keep 必须是非负整数');
    if (!ID_RE.test(String(projectId == null ? '' : projectId))) return 0;
    const keepN = Math.trunc(k);
    let removed = 0;
    try {
      tx(() => {
        const rows = getAll("SELECT id, thumb_file FROM snapshots WHERE project_id = ? AND kind = 'autosave'" +
          ' ORDER BY created_at DESC, rowid DESC', String(projectId));
        const doomed = rows.slice(keepN);
        for (const r of doomed) {
          runSql('DELETE FROM snapshots WHERE id = ?', r.id);
          /* 与 deleteSnapshot 同口径：项目当前指针正指着这条 → 置空，不留悬空引用
           * （否则项目 current_snapshot_id 指向已删快照，打开项目时还原不出任何东西） */
          runSql('UPDATE projects SET current_snapshot_id = NULL, thumb_file = NULL, updated_at = ?, rev = rev + 1' +
            ' WHERE current_snapshot_id = ?', iso(now()), r.id);
          const thumb = safeRelName(r.thumb_file);
          if (thumb) removeQuietly(path.join(thumbsDir(), thumb));
        }
        removed = doomed.length;
      });
    } catch (e) {
      throw asStoreError(e, '清理自动存稿失败');
    }
    return removed;
  }

  /* ============================================================
   * 快照包 v2：导出 / 导入（spec-02 §3.6）
   *
   * 为什么放在仓储层而不是路由层：包体要与 doc / patterns / assets 三张表保持一致，
   * 且导入必须在一个事务里完成（任一失败整体回滚），路由层不该碰 SQL 与文件。
   * ============================================================ */

  /** doc.assets 引用 → 去重后的 assetId 列表（含 patterns[].aiMeta.assetId） */
  function assetIdsOf(doc) {
    const seen = new Set();
    const out = [];
    const push = id => {
      const s = id == null ? '' : String(id);
      if (!s || seen.has(s)) return;
      seen.add(s);
      out.push(s);
    };
    for (const a of (doc && Array.isArray(doc.assets) ? doc.assets : [])) {
      if (a && (a.assetId || a.id)) push(a.assetId || a.id);
    }
    for (const sp of (doc && Array.isArray(doc.patterns) ? doc.patterns : [])) {
      if (sp && sp.aiMeta && sp.aiMeta.assetId) push(sp.aiMeta.assetId);
    }
    return out;
  }

  /** SnapshotMeta(+doc/patterns) → badge.snapshot.pkg v2 对象；embed=true 时内嵌 assets 文件 */
  function toSnapshotPackage(snap, opts) {
    const o = opts || {};
    if (!snap) throw err404('快照不存在');
    const pkg = {
      format: PKG_FORMAT,
      version: PKG_VERSION,
      exportedAt: iso(now()),
      snapshot: {
        id: snap.id,
        projectId: snap.projectId,
        name: snap.name,
        kind: snap.kind,
        origin: snap.origin,
        note: snap.note,
        tags: Array.isArray(snap.tags) ? snap.tags : [],
        createdAt: snap.createdAt,
        summary: snap.summary || {},
      },
      doc: snap.doc || null,
      patterns: (Array.isArray(snap.patterns) ? snap.patterns : []).map(p => ({
        sha256: p.sha256, name: p.name, source: p.source, svgText: p.svgText,
      })),
      embeds: [],
    };
    if (o.embed) {
      for (const assetId of assetIdsOf(pkg.doc)) {
        let meta = null;
        try { meta = getAsset(assetId); } catch (e) { meta = null; }
        /* 文件已失效（410/missing）：exported package 跳过，doc 里仍保留 assetId 引用 */
        if (!meta || meta.fileState !== 'ok' || !meta.absPath) continue;
        let buf = null;
        try { buf = fs.readFileSync(meta.absPath); } catch (e) { buf = null; }
        if (!buf || !buf.length) continue;
        pkg.embeds.push({
          assetId: meta.id,
          mime: meta.mime,
          sha256: meta.sha256,
          bytes: buf.length,
          base64: buf.toString('base64'),
        });
      }
    }
    const max = Number(o.maxBytes) > 0 ? Number(o.maxBytes) : PKG_MAX_BYTES;
    const bytes = Buffer.byteLength(JSON.stringify(pkg), 'utf8');
    if (bytes > max) {
      throw err413('快照包超过单文件上限（' + Math.round(max / 1024 / 1024) + 'MB，实际 '
        + Math.round(bytes / 1024 / 1024) + 'MB）：请改用不内嵌图片（去掉 ?embed=1），'
        + '或手动拷贝 server/data/images 目录');
    }
    return pkg;
  }

  function exportSnapshotPackage(id, opts) {
    const snap = getSnapshot(id, { includeDoc: true });
    if (!snap) throw err404('快照不存在');
    return toSnapshotPackage(snap, opts);
  }

  /** 导出全部：{format:'badge.snapshotlib', version:2, items:[pkg…], total, truncated}（不内嵌图片）
   *  单包最多导出 200 条：调用方必须能从 total/truncated 看出「这是部分备份」，
   *  绝不把截断后的 200 条当成完整快照库。 */
  function exportSnapshotLibrary(projectId, opts) {
    const o = opts || {};
    const list = listSnapshots({ projectId, limit: o.limit || 200, offset: 0 });
    const items = [];
    for (const meta of list.items) {
      const snap = getSnapshot(meta.id, { includeDoc: true });
      if (!snap) continue;
      items.push(toSnapshotPackage(snap, { embed: false }));
    }
    const total = Number(list.total) || items.length;
    const lib = {
      format: LIB_FORMAT,
      version: PKG_VERSION,
      exportedAt: iso(now()),
      projectId: isStr(projectId) && projectId ? projectId : null,
      total,
      truncated: total > items.length,
      items,
    };
    const max = Number(o.maxBytes) > 0 ? Number(o.maxBytes) : PKG_MAX_BYTES;
    if (Buffer.byteLength(JSON.stringify(lib), 'utf8') > max) {
      throw err413('快照库导出包超过单文件上限（' + Math.round(max / 1024 / 1024) + 'MB）');
    }
    return lib;
  }

  /** doc 里的 assetId 全量改写（导入到本机后 id 变了：URL 失效自愈） */
  function rewriteAssetIds(doc, map) {
    const olds = Object.keys(map);
    if (!olds.length) return doc;
    if (Array.isArray(doc.assets)) {
      doc.assets = doc.assets.map(a => {
        if (!a) return a;
        const id = a.assetId || a.id;
        return map[id] ? Object.assign({}, a, { assetId: map[id] }) : a;
      });
    }
    for (const sp of (Array.isArray(doc.patterns) ? doc.patterns : [])) {
      if (sp && sp.aiMeta && map[sp.aiMeta.assetId]) sp.aiMeta.assetId = map[sp.aiMeta.assetId];
    }
    /* 文本层内容里的 <img data-asset="ast_…">：按字符串整体替换（id 是全局唯一 token） */
    let json = JSON.stringify(doc);
    for (const oldId of olds) json = json.split(oldId).join(map[oldId]);
    return JSON.parse(json);
  }

  /**
   * 导入 badge.snapshot.pkg v2（spec-02 §3.6）：
   *  ① 校验 format/version/doc/patterns 一一对应；
   *  ② embeds 逐条 putAsset（内容寻址，已存在则复用），建立 旧 assetId → 本机 assetId 映射；
   *  ③ 改写 doc 内 assetId；
   *  ④ 同一事务内 createSnapshot（失败整体回滚，不会留下半条快照）。
   * @returns {object} 新 SnapshotMeta（含 warnings）
   */
  function importSnapshotPackage(pkg, opts) {
    const o = opts || {};
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw err400('快照包必须是 JSON 对象');
    if (pkg.format !== PKG_FORMAT) throw err422('不是 badge.snapshot.pkg 快照包（format=' + JSON.stringify(pkg.format) + '）');
    if (Number(pkg.version) !== PKG_VERSION) {
      throw err422('不支持的快照包版本：' + JSON.stringify(pkg.version) + '（当前支持 ' + PKG_VERSION + '）');
    }
    if (!pkg.doc || typeof pkg.doc !== 'object' || Array.isArray(pkg.doc)) throw err422('快照包缺少 doc');
    if (!Array.isArray(pkg.patterns)) throw err422('快照包缺少 patterns（图案原文）');
    const docPatterns = Array.isArray(pkg.doc.patterns) ? pkg.doc.patterns : [];
    if (pkg.patterns.length !== docPatterns.length) {
      throw err422('patterns 数量（' + pkg.patterns.length + '）与 doc.patterns（' + docPatterns.length + '）不一致');
    }
    const patterns = pkg.patterns.map((p, k) => {
      if (!p || !isStr(p.svgText) || !p.svgText) throw err422('patterns[' + k + '] 缺 svgText 原文，拒绝导入以免丢图');
      const sha = sha256Hex(Buffer.from(p.svgText, 'utf8'));
      const docSha = isStr(docPatterns[k].svgSha256) ? docPatterns[k].svgSha256.toLowerCase() : '';
      if (docSha !== sha) {
        throw err422('patterns[' + k + '] 原文与 doc.patterns[' + k + '].svgSha256 不一致，拒绝导入');
      }
      const source = isStr(p.source) && PATTERN_SOURCES.indexOf(p.source) >= 0 ? p.source
        : (isStr(docPatterns[k].source) && PATTERN_SOURCES.indexOf(docPatterns[k].source) >= 0
          ? docPatterns[k].source : 'local-upload');
      return {
        id: docPatterns[k].id,
        name: (isStr(p.name) && p.name) ? p.name : (isStr(docPatterns[k].name) ? docPatterns[k].name : ''),
        source,
        svgText: p.svgText,
      };
    });

    /* 目标项目：显式 projectId > 包内 projectId（本机存在时）> 新建 */
    let projectId = null;
    if (isStr(o.projectId) && o.projectId) {
      if (!projectRow(o.projectId)) throw err404('目标项目不存在');
      projectId = o.projectId;
    } else if (pkg.snapshot && isStr(pkg.snapshot.projectId) && projectRow(pkg.snapshot.projectId)) {
      projectId = pkg.snapshot.projectId;
    }

    const embeds = Array.isArray(pkg.embeds) ? pkg.embeds : [];
    const idMap = {};
    let created = null;
    try {
      created = tx(() => {
        for (const e of embeds) {
          if (!e || !isStr(e.base64) || !e.base64) continue;
          if (ASSET_MIMES.indexOf(e.mime) < 0) throw err400('embeds.mime 非法：' + JSON.stringify(e.mime));
          let buf;
          try { buf = Buffer.from(String(e.base64).replace(/\s+/g, ''), 'base64'); } catch (err) { buf = null; }
          if (!buf || !buf.length) throw err422('embeds 解码为空（assetId=' + (e.assetId || '?') + '）');
          const meta = putAsset({ buffer: buf, mime: e.mime, source: 'uploaded', meta: { name: 'import-' + (e.assetId || 'asset') } });
          if (isStr(e.assetId) && e.assetId && meta.id !== e.assetId) idMap[e.assetId] = meta.id;
        }
        const doc = rewriteAssetIds(pkg.doc, idMap);
        const snapMeta = pkg.snapshot && typeof pkg.snapshot === 'object' ? pkg.snapshot : {};
        return createSnapshot({
          projectId: projectId || undefined,
          name: isStr(snapMeta.name) && snapMeta.name ? snapMeta.name : '导入快照',
          kind: KINDS.indexOf(snapMeta.kind) >= 0 ? snapMeta.kind : 'checkpoint',
          origin: 'import',
          note: snapMeta.note,
          tags: snapMeta.tags,
          doc,
          patterns,
          createdAt: isStr(snapMeta.createdAt) && snapMeta.createdAt ? snapMeta.createdAt : undefined,
        });
      });
    } catch (e) {
      throw asStoreError(e, '导入快照包失败');
    }
    return created;
  }

  /* ============================================================
   * 素材（§3.5 六步）
   * ============================================================ */

  /**
   * 内容是否已在素材库（不返回行，只回答有没有）。
   * 为什么要它：旧缓存迁移时 putAsset 会静默命中去重，日志若把命中当新增，
   * 「搬入 N 张」会平白多报；迁移计数必须能分开「新增 / 去重命中」。
   */
  function assetExistsBySha(sha, bytes) {
    const s = isStr(sha) ? sha.toLowerCase() : '';
    if (!/^[0-9a-f]{64}$/.test(s)) return false;
    const n = Number(bytes);
    const rows = getAll("SELECT bytes FROM assets WHERE sha256 = ? AND source <> 'text-image'", s);
    return rows.some(r => Number(r.bytes) === n);
  }

  /**
   * 复活的收尾（I3）：文件已按这一行的 file_name 写回 → 把状态翻回 ok。
   * 顺手把漂移过的 bytes / mime 对齐（内容以本次落盘的 buffer 为准），否则下次去重
   * 按 bytes 比对会找不到它，又多出一行/一个文件。sha 未变才刷新（防并发改行）。
   */
  function refreshAssetRow(id, sha, mime, buffer) {
    runSql("UPDATE assets SET file_state = 'ok' WHERE id = ?", id);
    runSql('UPDATE assets SET bytes = ?, mime = ? WHERE id = ? AND sha256 = ?',
      buffer.length, mime, id, sha);
  }

  function putAsset(input) {
    const i = input || {};
    /* 步骤 1：sha256 */
    const buffer = Buffer.isBuffer(i.buffer) ? i.buffer : (i.buffer instanceof Uint8Array ? Buffer.from(i.buffer) : null);
    if (!buffer) throw err400('buffer 必须是 Buffer');
    if (buffer.length === 0) throw err404('空文件（0 字节）');
    if (buffer.length > MAX_IMAGE_BYTES) throw err404('文件超过 20MB 上限');
    if (ASSET_MIMES.indexOf(i.mime) < 0) throw err400('mime 非法：' + JSON.stringify(i.mime));
    const source = isStr(i.source) && i.source ? i.source : 'generated';
    if (ASSET_SOURCES.indexOf(source) < 0) throw err400('source 非法：' + JSON.stringify(source));
    const meta = i.meta && typeof i.meta === 'object' ? i.meta : {};
    const sha = sha256Hex(buffer);

    /* 步骤 2：内容寻址去重（比对 bytes；text-image 不参与唯一索引，每次都新行） */
    if (source !== 'text-image') {
      const same = getAll("SELECT * FROM assets WHERE sha256 = ? AND source <> 'text-image'", sha);
      /* file_state='missing' 的行也要参与：跳过它就会去 INSERT、撞 uq_assets_sha，
       * 再把刚写的文件删掉并返回那个死行 —— 调用方拿到的 id 永远 410，等于丢图（I3）。 */
      const hit = same.find(r => Number(r.bytes) === buffer.length);
      if (hit) {
        const name = safeRelName(hit.file_name);
        const abs = name ? path.join(imagesDir(), name) : null;
        let exists = false;
        if (abs) { try { exists = fs.statSync(abs).isFile(); } catch (e) { exists = false; } }
        if (exists && hit.file_state !== 'missing') return toAsset(hit);
        if (exists) {
          /* 盘上文件其实在（只是行被标过 missing）：只把状态翻回来，不重写文件 */
          runSql("UPDATE assets SET file_state = 'ok' WHERE id = ?", hit.id);
          return Object.assign(toAsset(get1('SELECT * FROM assets WHERE id = ?', hit.id)), { revived: true });
        }
        /* 行在、文件没（被手工删除 / 迁移中断）：用**同一行同一 id** 把文件重写回去。
         * 绝不能返回「去重命中」的死素材 —— 前端拿到 id 打开就是 410，等于丢图（I3）。 */
        if (name) {
          try {
            writeAtomic(imagesDir(), name, buffer);
            refreshAssetRow(hit.id, sha, i.mime, buffer);
            console.warn('[repo] 素材文件缺失，已按原 id 复活（不丢图）：' + hit.id);
            return Object.assign(toAsset(get1('SELECT * FROM assets WHERE id = ?', hit.id)), { revived: true });
          } catch (e) {
            console.warn('[repo] 去重命中但原文件缺失且重写失败，改走新素材：' + (e && e.message));
          }
        }
      }
    }

    /* 步骤 3：id 与扩展名 */
    const id = newId('ast');
    const fileName = id + '.' + MIME_EXT[i.mime];
    const width = Number.isFinite(Number(meta.width)) ? Math.trunc(Number(meta.width)) : 0;
    const height = Number.isFinite(Number(meta.height)) ? Math.trunc(Number(meta.height)) : 0;
    const generationId = isStr(meta.generationId) && meta.generationId ? meta.generationId : null;

    /* 步骤 4：写 images/<id>.<ext>.tmp → rename（失败抛 10003） */
    const abs = writeAtomic(imagesDir(), fileName, buffer);

    /* 步骤 6：INSERT；失败 → 删已写文件 → 抛 10003 */
    try {
      runSql('INSERT INTO assets(id, sha256, mime, bytes, width, height, source, file_name, thumb_file,' +
        ' file_state, hidden, generation_id, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
        id, sha, i.mime, buffer.length, width, height, source, fileName, null, 'ok', 0, generationId, iso(now()));
    } catch (e) {
      /* 撞 uq_assets_sha：并发写入同图（或那一行刚好是 missing 没走到复活分支）。
       * 删的只能是**我们自己**刚写的这份；规范文件（那一行的 file_name）不在时，
       * 按同一行同一 id 写回并翻 ok —— 绝不删掉新字节再返回一个文件不存在的死行（I3）。 */
      removeQuietly(abs);
      const again = getAll("SELECT * FROM assets WHERE sha256 = ? AND source <> 'text-image'", sha)
        .find(r => Number(r.bytes) === buffer.length);
      if (again) {
        const canonName = safeRelName(again.file_name);
        const canonAbs = canonName ? path.join(imagesDir(), canonName) : null;
        let canonOk = false;
        if (canonAbs) { try { canonOk = fs.statSync(canonAbs).isFile(); } catch (e2) { canonOk = false; } }
        if (canonOk && again.file_state !== 'missing') return toAsset(again);
        if (canonName) {
          try {
            writeAtomic(imagesDir(), canonName, buffer);
            refreshAssetRow(again.id, sha, i.mime, buffer);
            console.warn('[repo] 唯一索引冲突但素材文件缺失，已按原 id 复活（不丢图）：' + again.id);
            return Object.assign(toAsset(get1('SELECT * FROM assets WHERE id = ?', again.id)), { revived: true });
          } catch (e3) {
            console.warn('[repo] 唯一索引冲突且复活失败（' + again.id + '）：' + (e3 && (e3.msg || e3.message)));
          }
        }
        return toAsset(again);
      }
      throw asStoreError(e, '写入素材记录失败');
    }

    const row = get1('SELECT * FROM assets WHERE id = ?', id);
    return toAsset(row);
  }

  /**
   * 事务回滚后的素材挽救（C2）：putAsset 的文件已落盘，但 assets 行随事务一起回滚了。
   * 按原 id / 原文件名把行补回来（**绝不重写文件**：再 putAsset 一次会生成第二个文件，
   * 旧的就成了永远没人引用的孤儿）。补不回来就把文件删掉 —— 宁可这次没有素材，
   * 也绝不留「有文件、没行」的孤儿；调用方据此如实告诉用户。
   * 本函数永不抛错：它跑在错误路径上，抛错会把「图还活着」变成 500 并把文件变成孤儿。
   * @param {object} asset putAsset() 的返回值（含 id / sha256 / mime / bytes / fileName …）
   * @returns {{kept:boolean, asset:object|null, deleted:boolean, reason:string}}
   */
  function recoverAsset(asset) {
    const m = asset && typeof asset === 'object' ? asset : {};
    const id = isStr(m.id) ? m.id : '';
    const fileName = safeRelName(m.fileName);
    if (!ID_RE.test(id) || !fileName) return { kept: false, asset: null, deleted: false, reason: 'invalid-meta' };
    const abs = path.join(imagesDir(), fileName);
    try {
      const row = get1('SELECT * FROM assets WHERE id = ?', id);
      if (row) return { kept: true, asset: toAsset(row), deleted: false, reason: 'row-exists' };
      let st = null;
      try { st = fs.statSync(abs); } catch (e) { st = null; }
      if (!st || !st.isFile()) return { kept: false, asset: null, deleted: false, reason: 'file-missing' };
      /* 同 sha 同字节的行可能已被并发写入占住（唯一索引），直接复用那一行 */
      const sha = isStr(m.sha256) ? m.sha256 : '';
      const same = sha
        ? getAll("SELECT * FROM assets WHERE sha256 = ? AND source <> 'text-image'", sha)
          .find(r => Number(r.bytes) === Number(m.bytes))
        : null;
      if (same) return { kept: true, asset: toAsset(same), deleted: false, reason: 'row-conflict' };
      runSql('INSERT INTO assets(id, sha256, mime, bytes, width, height, source, file_name, thumb_file,' +
        ' file_state, hidden, generation_id, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
        id, sha, isStr(m.mime) ? m.mime : 'image/png', Number(m.bytes) || 0,
        Number(m.width) || 0, Number(m.height) || 0, isStr(m.source) ? m.source : 'generated',
        fileName, null, 'ok', 0, null, isStr(m.createdAt) ? m.createdAt : iso(now()));
      return { kept: true, asset: toAsset(get1('SELECT * FROM assets WHERE id = ?', id)), deleted: false, reason: 'restored' };
    } catch (e) {
      /* 写不进库：可能是并发行已存在（读回再判断），否则删文件并如实报告 */
      try {
        const again = get1('SELECT * FROM assets WHERE id = ?', id);
        if (again) return { kept: true, asset: toAsset(again), deleted: false, reason: 'row-conflict' };
      } catch (e2) { /* 连读都失败：继续走删除，至少不留孤儿 */ }
      removeQuietly(abs);
      let gone = false;
      try { gone = !fs.existsSync(abs); } catch (e3) { gone = false; }
      return { kept: false, asset: null, deleted: gone, reason: gone ? 'discarded' : 'discard-failed' };
    }
  }

  function getAsset(id) {
    if (!ID_RE.test(String(id == null ? '' : id))) return null;
    const row = get1('SELECT * FROM assets WHERE id = ?', String(id));
    if (!row) return null;
    let fileState = row.file_state;
    if (fileState === 'ok') {
      /* 惰性修正：文件不存在 → file_state='missing'（不阻塞读） */
      const name = safeRelName(row.file_name);
      if (!name) {
        runSql("UPDATE assets SET file_state = 'missing' WHERE id = ?", row.id);
        fileState = 'missing';
      } else {
        const abs = path.join(imagesDir(), name);
        let exists = false;
        try { exists = fs.statSync(abs).isFile(); } catch (e) { exists = false; }
        if (!exists) {
          runSql("UPDATE assets SET file_state = 'missing' WHERE id = ?", row.id);
          fileState = 'missing';
        }
      }
    }
    const meta = toAsset(Object.assign({}, row, { file_state: fileState }));
    if (!meta.fileName) {
      /* 目录守卫：file_name 含路径分隔符 → 视为文件已失效，绝不拼路径 */
      throw err404('素材文件不可用（file_name 非法）');
    }
    return Object.assign(meta, {
      absPath: path.join(imagesDir(), meta.fileName),
    });
  }

  function setAssetHidden(id, hidden) {
    const row = ID_RE.test(String(id == null ? '' : id)) ? get1('SELECT id FROM assets WHERE id = ?', String(id)) : null;
    if (!row) throw err404('素材不存在');
    try {
      runSql('UPDATE assets SET hidden = ? WHERE id = ?', hidden ? 1 : 0, row.id);
    } catch (e) {
      throw asStoreError(e, '更新素材失败');
    }
    return toAsset(get1('SELECT * FROM assets WHERE id = ?', row.id));
  }

  /** PATCH /api/assets/:id：{hidden?, thumbBase64?}（缩略图解码 ≤ 512KB，失败仅 warn） */
  function setAsset(id, patch) {
    const row = ID_RE.test(String(id == null ? '' : id)) ? get1('SELECT * FROM assets WHERE id = ?', String(id)) : null;
    if (!row) throw err404('素材不存在');
    const pt = patch || {};
    if (pt.hidden !== undefined) {
      runSql('UPDATE assets SET hidden = ? WHERE id = ?', pt.hidden ? 1 : 0, row.id);
    }
    if (pt.thumbBase64 !== undefined && pt.thumbBase64 !== null) {
      const dec = decodeBase64(pt.thumbBase64);
      if (!dec) {
        console.warn('[repo] thumbBase64 非法或超 512KB，已忽略');
      } else {
        const thumbName = row.id + '.jpg';
        try {
          writeAtomic(thumbsDir(), thumbName, dec.buffer);
          runSql('UPDATE assets SET thumb_file = ? WHERE id = ?', thumbName, row.id);
        } catch (e) {
          console.warn('[repo] 素材缩略图写入失败（thumb_file=null）：' + (e && e.message));
          removeQuietly(path.join(thumbsDir(), thumbName));
        }
      }
    }
    return toAsset(get1('SELECT * FROM assets WHERE id = ?', row.id));
  }

  function listAssets(opts) {
    const o = opts || {};
    const p = page(o);
    const where = [];
    const args = [];
    if (isStr(o.source) && o.source) { where.push('source = ?'); args.push(o.source); }
    if (isStr(o.projectId) && o.projectId) {
      where.push('generation_id IN (SELECT id FROM generations WHERE project_id = ?)'); args.push(o.projectId);
    }
    if (o.includeHidden === false) where.push('hidden = 0');
    const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const totalRow = get1('SELECT count(*) AS n FROM assets' + clause, ...args);
    const rows = getAll('SELECT * FROM assets' + clause +
      ' ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?', ...args, p.limit, p.offset);
    return { items: rows.map(toAsset), total: Number((totalRow && totalRow.n) || 0) };
  }

  function diskStats() {
    const dir = dataDir();
    const dbBase = db.path ? path.basename(db.path) : 'badge.db';
    const dbFiles = listDirNames(dir).filter(n => n === dbBase || n.indexOf(dbBase + '-') === 0);
    const dbBytes = dirBytes(dir, n => dbFiles.indexOf(n) >= 0).bytes;
    const img = dirBytes(imagesDir(), n => /\.tmp$/.test(n) === false);
    const thm = dirBytes(thumbsDir(), n => /\.tmp$/.test(n) === false);
    /* free = 0 会被调用方误判成「磁盘已满」；statfs 失败时用 null 表示「未知」，
     * 调用方（P0-3 空间保护）必须判类型再比较，不得把未知当 0。 */
    let free = null;
    try {
      const st = fs.statfsSync(dir);
      free = Number(st.bavail) * Number(st.bsize);
      if (!Number.isFinite(free) || free < 0) free = null;
    } catch (e) {
      free = null;
    }
    return {
      dbBytes,
      imageBytes: img.bytes,
      thumbBytes: thm.bytes,
      count: img.count,
      free,
    };
  }

  /* ============================================================
   * 幂等
   * ============================================================ */

  /** 清掉 > 24h 的幂等行（机会式，在 withIdempotency 内顺带执行） */
  function sweepIdempotency() {
    const cutoff = iso(now() - IDEM_TTL_MS);
    try {
      runSql('DELETE FROM idempotency_keys WHERE created_at < ?', cutoff);
    } catch (e) {
      console.warn('[repo] 清理过期幂等键失败（忽略）：' + (e && e.message));
    }
  }

  /**
   * 重放一条幂等命中：body_json 是完整响应（旧行 / 小响应）→ 原样返回；
   * 是压缩记录（{__compact:2, …}）→ 用 opts.replay 按实体坐标现读重建，读不到就 409。
   */
  function replayIdempotent(row, opts) {
    const parsed = safeJsonParse(row.body_json, null);
    if (parsed && parsed.__compact === 2) {
      const rebuilt = opts && typeof opts.replay === 'function' ? opts.replay(parsed) : null;
      if (!rebuilt) {
        throw err409('幂等键命中的记录已不存在，无法重放（' +
          (parsed.marker || parsed.entityId || 'unknown') + '）');
      }
      return { status: Number(rebuilt.status || parsed.status || row.status), body: rebuilt.body, replayed: true };
    }
    return { status: Number(row.status), body: parsed, replayed: true };
  }

  /**
   * 幂等执行：key 为空 → 直接执行 fn；命中 → 返回存储的 status/body 且 replayed=true；
   * 未命中 → 执行 fn 后存 status/body_json。fn 抛错不落行（重试仍会执行）。
   *
   * opts.compact（I1）：大响应不存第二份完整 body。16MB 快照若整包写进
   * idempotency_keys，等于同一份 doc + 每张 svgText 在库里存两遍（两份 24h）。
   * 此时改存 {__compact:2, status, marker, entityId, warnings}，命中时用 opts.replay
   * 现读实体；≤64KB 的小响应仍存完整 body，保持逐字节重放。
   */
  function withIdempotency(key, method, reqPath, fn, opts) {
    const o = opts || {};
    if (typeof fn !== 'function') throw err400('withIdempotency 需要 fn');
    if (key == null || key === '') return Object.assign({ replayed: false }, fn());
    const k = String(key);
    sweepIdempotency();
    const hit = get1('SELECT * FROM idempotency_keys WHERE key = ?', k);
    if (hit) return replayIdempotent(hit, o);
    const out = fn();
    const status = Number(out && out.status);
    if (!Number.isFinite(status)) throw err400('fn 必须返回 {status:number, body}');
    const body = out.body === undefined ? null : out.body;
    let bodyJson;
    try { bodyJson = JSON.stringify(body); } catch (e) { throw err400('body 无法序列化'); }
    let stored = bodyJson;
    if (o.compact === true && Buffer.byteLength(bodyJson, 'utf8') > IDEM_COMPACT_BYTES) {
      let rec = { __compact: 2, status };
      if (typeof o.record === 'function') {
        try { rec = Object.assign(rec, o.record(body) || {}); } catch (e) {
          /* record 失败不能阻断主流程：退化为不放实体坐标（重放会明确 409，而不是脏 body） */
          console.warn('[repo] 幂等压缩记录生成失败（该键重放将返回 409）：' + (e && e.message));
        }
      }
      stored = JSON.stringify(rec);
    }
    try {
      runSql('INSERT INTO idempotency_keys(key, method, path, status, body_json, created_at) VALUES(?,?,?,?,?,?)',
        k, isStr(method) && method ? method : 'POST', isStr(reqPath) ? reqPath : '', status, stored, iso(now()));
    } catch (e) {
      /* 并发下另一个调用已写入：读回重放（不一致且不是压缩记录 → 10006 仅防御） */
      const again = get1('SELECT * FROM idempotency_keys WHERE key = ?', k);
      if (again) {
        if (again.body_json === stored) return replayIdempotent(again, o);
        const prev = safeJsonParse(again.body_json, null);
        if (prev && prev.__compact === 2) return replayIdempotent(again, o);
        throw fail(10006, '幂等键冲突但响应体不一致', 409);
      }
      throw asStoreError(e, '写入幂等键失败');
    }
    return { status, body, replayed: false };
  }

  /* ============================================================
   * 审计
   * ============================================================ */

  function audit(action, entity, entityId, detail) {
    if (!isStr(action) || !action) throw err400('audit 需要 action');
    try {
      runSql('INSERT INTO audit_log(action, entity, entity_id, detail, at) VALUES(?,?,?,?,?)',
        action, isStr(entity) ? entity : '', entityId == null ? '' : String(entityId),
        detail == null ? '' : (isStr(detail) ? detail : JSON.stringify(detail)), iso(now()));
    } catch (e) {
      console.warn('[repo] audit 写入失败（忽略）：' + (e && e.message));
    }
  }

  /* ============================================================
   * 生成历史（P2，spec-03 §2.1 / §3.4 / §3.5）
   * ============================================================ */

  function createInvocation(input) {
    const i = input || {};
    const id = newId('inv');
    const ts = iso(now());
    try {
      runSql('INSERT INTO invocations(id, provider, model, status, http_status, elapsed_ms,' +
        ' error_code, error_msg, upstream_raw, request_ip, user_agent, created_at, finished_at)' +
        ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
        id, isStr(i.provider) ? i.provider : '', isStr(i.model) ? i.model : '', 'running',
        0, 0, null, null, null,
        isStr(i.ip) ? i.ip.slice(0, 120) : '',
        (isStr(i.ua) ? i.ua : '').slice(0, 300), ts, null);
    } catch (e) {
      throw asStoreError(e, '创建调用记录失败');
    }
    return toInvocation(get1('SELECT * FROM invocations WHERE id = ?', id));
  }

  /** 收尾调用行（成功 / 失败）；行不存在返回 false（日志失败不拖垮主流程） */
  function finishInvocation(id, patch) {
    if (!ID_RE.test(String(id == null ? '' : id))) return false;
    const row = get1('SELECT id FROM invocations WHERE id = ?', String(id));
    if (!row) return false;
    const p = patch || {};
    const status = p.status === 'succeeded' ? 'succeeded' : (p.status === 'failed' ? 'failed' : 'failed');
    const httpStatus = Number.isFinite(Number(p.httpStatus)) ? Math.trunc(Number(p.httpStatus)) : 0;
    const elapsed = Number.isFinite(Number(p.elapsedMs)) ? Math.max(0, Math.trunc(Number(p.elapsedMs))) : 0;
    try {
      runSql('UPDATE invocations SET status = ?, http_status = ?, elapsed_ms = ?, error_code = ?,' +
        ' error_msg = ?, upstream_raw = ?, finished_at = ? WHERE id = ?',
        status, httpStatus, elapsed,
        p.errorCode == null || p.errorCode === '' ? null : String(p.errorCode).slice(0, 80),
        p.errorMsg == null ? null : String(p.errorMsg).slice(0, 2000),
        p.upstreamRaw == null ? null : String(p.upstreamRaw).slice(0, 8000),
        iso(now()), row.id);
    } catch (e) {
      throw asStoreError(e, '更新调用记录失败');
    }
    return true;
  }

  /**
   * 写一条生成记录（spec-03 §3.1 步骤 7；调用方负责放在 db.tx 内）。
   * @param {{invocationId:string, workspaceId?:string, projectId?:string|null, groupId:string,
   *   variantId?:string, variantLabel?:string, axes?:Array, userPrompt:string, promptUsed:string,
   *   promptMeta?:object, provider:string, model:string, size:string, assetId?:string,
   *   isValid?:boolean|null, colorRatio?:number, note?:string, width?:number, height?:number}} input
   */
  function createGeneration(input) {
    const i = input || {};
    const invId = isStr(i.invocationId) ? i.invocationId : '';
    if (!ID_RE.test(invId) || !get1('SELECT id FROM invocations WHERE id = ?', invId)) {
      throw err404('调用记录不存在（createGeneration 需要有效 invocationId）');
    }
    const groupId = isStr(i.groupId) && i.groupId ? i.groupId : '';
    if (!ID_RE.test(groupId)) throw err400('groupId 非法：' + JSON.stringify(i.groupId));
    /* projectId 非法格式 / 不存在 → 置空，不报错（spec-03 §3.1 步骤 1） */
    let projectId = isStr(i.projectId) && i.projectId ? i.projectId : null;
    if (projectId != null && !projectRow(projectId)) projectId = null;

    const rawUser = isStr(i.userPrompt) ? i.userPrompt : '';
    /* user_prompt 列是 TEXT；200 字只是 UI 输入框的显示上限，不是存储上限。
     * 截到 200 会把用户真打的字丢掉（I7）—— 上限放到 4000，真超了才记 meta.truncated。 */
    const USER_PROMPT_MAX = 4000;
    const userPrompt = rawUser.slice(0, USER_PROMPT_MAX);
    const truncated = userPrompt.length < rawUser.length;
    const promptUsed = isStr(i.promptUsed) ? i.promptUsed.slice(0, 4000) : '';
    let meta = i.promptMeta && typeof i.promptMeta === 'object' ? i.promptMeta : {};
    try { meta = JSON.parse(JSON.stringify(meta)); } catch (e) { meta = {}; }
    if (truncated && meta.truncated !== true) meta.truncated = true;
    const size = i.size === '2048x2048' ? '2048x2048' : '1024x1024';
    const axes = Array.isArray(i.axes) ? i.axes : [];
    const id = newId('gen');
    const ts = iso(now());
    const detail = (meta && isStr(meta.detail) && meta.detail) || 'standard';
    try {
      runSql('INSERT INTO generations(id, invocation_id, workspace_id, project_id, group_id,' +
        ' variant_id, variant_label, axes_json, user_prompt, prompt_used, prompt_meta_json,' +
        ' provider, model, size, is_preferred, asset_id, is_valid, color_ratio, note, width, height,' +
        ' hidden, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        id, invId, isStr(i.workspaceId) ? i.workspaceId.slice(0, 128) : '', projectId, groupId,
        isStr(i.variantId) ? i.variantId.slice(0, 80) : '',
        isStr(i.variantLabel) ? i.variantLabel.slice(0, 80) : '',
        JSON.stringify(axes), userPrompt, promptUsed, JSON.stringify(meta),
        isStr(i.provider) ? i.provider : '', isStr(i.model) ? i.model : '', size, 0,
        isStr(i.assetId) ? i.assetId : '',
        i.isValid == null ? null : (i.isValid ? 1 : 0),
        Number.isFinite(Number(i.colorRatio)) ? Number(i.colorRatio) : 0,
        (isStr(i.note) ? i.note : '').slice(0, 500),
        Number.isFinite(Number(i.width)) ? Math.trunc(Number(i.width)) : 0,
        Number.isFinite(Number(i.height)) ? Math.trunc(Number(i.height)) : 0,
        0, ts);

      /* assets.generation_id 回填（putAsset 时还不知道 generation id；已有引用则不覆盖） */
      if (isStr(i.assetId) && i.assetId) {
        runSql("UPDATE assets SET generation_id = ? WHERE id = ? AND (generation_id IS NULL OR generation_id = '')",
          id, i.assetId);
      }

      /* image_groups：INSERT OR IGNORE + count = 本组 generation 数（spec-03 §3.1） */
      runSql('INSERT OR IGNORE INTO image_groups(id, project_id, user_prompt, detail, count, created_at)' +
        ' VALUES(?,?,?,?,?,?)', groupId, projectId, userPrompt, detail, 0, ts);
      runSql('UPDATE image_groups SET project_id = COALESCE(?, project_id), user_prompt = ?,' +
        ' detail = ?, count = (SELECT count(*) FROM generations WHERE group_id = ?) WHERE id = ?',
        projectId, userPrompt, detail, groupId, groupId);
      if (projectId != null) {
        runSql('UPDATE projects SET current_group_id = ?, updated_at = ?, rev = rev + 1 WHERE id = ?',
          groupId, ts, projectId);
      }
    } catch (e) {
      throw asStoreError(e, '写入生成记录失败');
    }
    return getGeneration(id);
  }

  function getGeneration(id) {
    if (!ID_RE.test(String(id == null ? '' : id))) return null;
    return toGeneration(get1(GEN_SELECT + ' WHERE g.id = ?', String(id)));
  }

  function findGenerationByAssetId(assetId) {
    const s = String(assetId == null ? '' : assetId);
    if (!ID_RE.test(s)) return null;
    const row = get1(GEN_SELECT + ' WHERE g.asset_id = ? ORDER BY g.rowid DESC LIMIT 1', s);
    return toGeneration(row);
  }

  /** 兼容入口：接受 gen id / ast id / 旧 img id，返回最新对应的 generation */
  function findGenerationByImageId(imageId) {
    const s = String(imageId == null ? '' : imageId);
    if (/^gen_[a-z0-9]+_[a-z0-9]{6}$/.test(s)) return getGeneration(s);
    const assetId = assetIdFromCompat(s);
    if (assetId) return findGenerationByAssetId(assetId);
    return null;
  }

  /**
   * 历史列表（spec-03 §3.4）。限流/过滤/LIKE 转义与旧 list 一致，按 created_at DESC、rowid DESC。
   * @param {{limit?:number, offset?:number, projectId?:string, groupId?:string,
   *   workspaceId?:string, q?:string, from?:string, to?:string, includeHidden?:boolean}} opts
   */
  function listGenerations(opts) {
    const o = opts || {};
    const p = page(o);
    const where = [];
    const args = [];
    if (!o.includeHidden) where.push('g.hidden = 0');
    if (isStr(o.projectId) && o.projectId) { where.push('g.project_id = ?'); args.push(o.projectId); }
    if (isStr(o.groupId) && o.groupId) { where.push('g.group_id = ?'); args.push(o.groupId); }
    if (isStr(o.workspaceId) && o.workspaceId) { where.push('g.workspace_id = ?'); args.push(o.workspaceId); }
    if (isStr(o.q) && o.q.trim()) {
      const q = o.q.trim().slice(0, 100);
      const pat = likePattern(q);
      where.push("(g.user_prompt LIKE ? ESCAPE '\\' OR g.prompt_used LIKE ? ESCAPE '\\')");
      args.push(pat, pat);
    }
    if (isStr(o.from) && o.from) {
      const t = Date.parse(o.from);
      if (Number.isFinite(t)) { where.push('g.created_at >= ?'); args.push(new Date(t).toISOString()); }
    }
    if (isStr(o.to) && o.to) {
      const t = Date.parse(o.to);
      if (Number.isFinite(t)) { where.push('g.created_at <= ?'); args.push(new Date(t).toISOString()); }
    }
    const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const totalRow = get1('SELECT count(*) AS n FROM generations g' + clause, ...args);
    const rows = getAll(GEN_SELECT + clause +
      ' ORDER BY g.created_at DESC, g.rowid DESC LIMIT ? OFFSET ?', ...args, p.limit, p.offset);
    return { items: rows.map(toGeneration), total: Number((totalRow && totalRow.n) || 0) };
  }

  /** 隐藏 / 恢复（非物理删除；hidden=1 时同步把无其它可见 generation 引用的素材隐藏） */
  function setGenerationHidden(id, hidden) {
    const row = ID_RE.test(String(id == null ? '' : id))
      ? get1('SELECT id, asset_id FROM generations WHERE id = ?', String(id)) : null;
    if (!row) throw err404('生成记录不存在');
    const h = hidden ? 1 : 0;
    const assetId = String(row.asset_id || '');
    try {
      tx(() => {
        runSql('UPDATE generations SET hidden = ? WHERE id = ?', h, row.id);
        if (assetId) {
          if (h) {
            runSql('UPDATE assets SET hidden = 1 WHERE id = ?' +
              ' AND NOT EXISTS (SELECT 1 FROM generations g2 WHERE g2.asset_id = ? AND g2.hidden = 0)', assetId, assetId);
          } else {
            runSql('UPDATE assets SET hidden = 0 WHERE id = ?', assetId);
          }
        }
      });
    } catch (e) {
      throw asStoreError(e, '更新生成记录失败');
    }
    return getGeneration(row.id);
  }

  /** 同组首选唯一（spec-03 §3.3）：先清零再置位，整体在一个事务里 */
  function setPreferred(groupId, generationId) {
    const row = ID_RE.test(String(generationId == null ? '' : generationId))
      ? get1('SELECT id, group_id FROM generations WHERE id = ?', String(generationId)) : null;
    if (!row) throw err404('生成记录不存在');
    const gid = isStr(groupId) && groupId ? groupId : String(row.group_id || '');
    try {
      tx(() => {
        if (gid) runSql('UPDATE generations SET is_preferred = 0 WHERE group_id = ?', gid);
        runSql('UPDATE generations SET is_preferred = 1 WHERE id = ?', row.id);
      });
    } catch (e) {
      throw asStoreError(e, '更新首选失败');
    }
    return getGeneration(row.id);
  }

  /**
   * 历史汇总（spec-01 §3.3 historySummary）：
   *  images.total/visible + byProject + byDay + disk。free 未知（null）原样透传，绝不当作 0。
   */
  function historySummary(opts) {
    const o = opts || {};
    const where = [];
    const args = [];
    if (isStr(o.projectId) && o.projectId) { where.push('project_id = ?'); args.push(o.projectId); }
    if (isStr(o.workspaceId) && o.workspaceId) { where.push('workspace_id = ?'); args.push(o.workspaceId); }
    const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const total = Number((get1('SELECT count(*) AS n FROM generations' + clause, ...args) || {}).n || 0);
    const visible = Number((get1('SELECT count(*) AS n FROM generations' + clause +
      (clause ? ' AND' : ' WHERE') + ' hidden = 0', ...args) || {}).n || 0);
    const byProject = getAll('SELECT project_id AS projectId, count(*) AS count FROM generations' + clause +
      ' GROUP BY project_id ORDER BY count DESC', ...args)
      .map(r => ({ projectId: r.projectId == null ? null : r.projectId, count: Number(r.count) }));
    const byDay = getAll('SELECT substr(created_at, 1, 10) AS day, count(*) AS count FROM generations' + clause +
      ' GROUP BY day ORDER BY day DESC LIMIT 90', ...args)
      .map(r => ({ day: r.day, count: Number(r.count) }));
    return {
      images: { total, visible, hidden: Math.max(0, total - visible) },
      byProject,
      byDay,
      disk: diskStats(),
    };
  }

  function resolveGenerationIdByImage(imageId) {
    const s = isStr(imageId) ? imageId : '';
    if (/^gen_[a-z0-9]+_[a-z0-9]{6}$/.test(s)) return s;
    const assetId = assetIdFromCompat(s);
    if (!assetId) return null;
    const row = get1('SELECT id FROM generations WHERE asset_id = ? ORDER BY rowid DESC LIMIT 1', assetId);
    return row ? row.id : null;
  }

  /** 画像事件归档（失败只抛给调用方，由 server 的 onEvent 吞掉，不阻断画像计算） */
  function appendPrefsEvent(ev) {
    const e = ev || {};
    const id = isStr(e.id) && e.id
      ? e.id
      : 'evt_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
    const at = isStr(e.at) && e.at ? e.at : iso(now());
    const imageId = isStr(e.image_id) ? e.image_id : '';
    const generationId = resolveGenerationIdByImage(imageId);
    const rejected = Array.isArray(e.rejected_variants) ? e.rejected_variants : [];
    const axes = Array.isArray(e.axes) ? e.axes : [];
    const isReset = e.type === 'reset';
    try {
      runSql('INSERT OR REPLACE INTO prefs_events(id, group_id, image_id, generation_id, chosen_variant,' +
        ' rejected_json, axes_json, reset_at, at) VALUES(?,?,?,?,?,?,?,?,?)',
        id, isStr(e.group_id) ? e.group_id : '', imageId, generationId,
        isStr(e.chosen_variant) ? e.chosen_variant : '',
        JSON.stringify(rejected), JSON.stringify(axes), isReset ? at : null, at);
    } catch (err) {
      throw asStoreError(err, '归档画像事件失败');
    }
    return true;
  }

  /** invocation_assets：asset ↔ invocation ↔ generation（步骤 7） */
  function linkInvocation(invocationId, generationId) {
    const inv = String(invocationId == null ? '' : invocationId);
    const gen = String(generationId == null ? '' : generationId);
    if (!ID_RE.test(inv) || !ID_RE.test(gen)) throw err400('linkInvocation 参数非法');
    const g = get1('SELECT asset_id FROM generations WHERE id = ?', gen);
    if (!g) throw err404('生成记录不存在');
    try {
      runSql('INSERT OR REPLACE INTO invocation_assets(invocation_id, generation_id, asset_id) VALUES(?,?,?)',
        inv, gen, String(g.asset_id || ''));
    } catch (e) {
      throw asStoreError(e, '写入调用-素材关联失败');
    }
    return true;
  }

  return {
    /* 项目 */
    createProject, getProject, listProjects, updateProject, touchProject,
    /* 快照 */
    createSnapshot, getSnapshot, listSnapshots, patchSnapshot, deleteSnapshot, pruneAutosaves,
    /* 快照包 v2 */
    exportSnapshotPackage, exportSnapshotLibrary, importSnapshotPackage,
    /* 图案 */
    upsertPattern,
    /* 素材 */
    putAsset, getAsset, setAsset, setAssetHidden, listAssets, diskStats, assetExistsBySha, recoverAsset,
    /* 生成历史 */
    createInvocation, finishInvocation, createGeneration, getGeneration, listGenerations,
    findGenerationByAssetId, findGenerationByImageId, setGenerationHidden, setPreferred,
    historySummary, appendPrefsEvent, linkInvocation,
    /* 通用 */
    withIdempotency, audit,
  };
}

module.exports = { createRepo };
