/*!
 * history-store.js — 快照库前端数据层（唯一 HTTP 出口 = NS.dbClient）
 *
 * 为什么要有这一层（spec-02 §3.5 / §4 新增文件）：
 *   ① 现状快照库整库塞 localStorage（含 base64 缩略图），5MB 配额 3–5 条就可能写失败且被吞；
 *   ② 旧数据必须能无损迁移进数据库，且迁移**可重放**（legacy_snapshot_id 幂等）；
 *   ③ 主流程需要一份可测、无 DOM 依赖的「列表 / 保存 / 应用 / 删除 / 导出 / 导入 / 迁移」API。
 *
 * 约定：
 *   · 所有网络请求走注入的 dbClient（默认 NS.dbClient），本文件自己不 fetch；
 *   · localStorage 只在 `init({storage})` 注入或浏览器默认时访问，Node 测试可完全替换；
 *   · 迁移**先下载备份再提交**，全部成功才写 `badge.snapshots.migrated`；失败条目留在原位。
 *
 * 规格：spec-00 §3.4 / §4.1；spec-02 §3.5 / §3.6 / §6
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const LEGACY_KEY = 'badge.snapshots';
  const MIGRATED_KEY = 'badge.snapshots.migrated';
  const ARCHIVED_KEY = 'badge.snapshots.archived';
  const BROKEN_KEY = 'badge.snapshots.broken';
  const BACKUP_PREFIX = '徽章快照库-迁移前-';
  const PAGE_MAX = 200;      // 单次清空/导出最多 200 条（spec-02 §3.4）

  /* 可注入依赖；不注入时回落到浏览器全局 */
  const deps = {
    dbClient: null,
    storage: null,
    snapshotDoc: null,
    sha256: null,
    download: null,
    now: null,
  };

  function init(opts) {
    const o = opts || {};
    if (o.dbClient) deps.dbClient = o.dbClient;
    if (o.storage) deps.storage = o.storage;
    if (o.snapshotDoc) deps.snapshotDoc = o.snapshotDoc;
    if (o.sha256) deps.sha256 = o.sha256;
    if (typeof o.download === 'function') deps.download = o.download;
    if (typeof o.now === 'function') deps.now = o.now;
    return API;
  }

  function db() { return deps.dbClient || NS.dbClient || null; }
  function sdoc() { return deps.snapshotDoc || NS.snapshotDoc || null; }
  function nowMs() { return typeof deps.now === 'function' ? deps.now() : Date.now(); }
  function nowIso() { return new Date(nowMs()).toISOString(); }

  function sha256Hex(s) {
    const own = deps.sha256 || NS.sha256;
    if (own && typeof own.hex === 'function') return own.hex(s);
    throw Object.assign(new Error('缺少 SHA-256 实现（js/sha256.js 未加载）'), { code: 'NO_HASHER' });
  }

  function genId(prefix) {
    return prefix + nowMs().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function num(v, dflt) { return typeof v === 'number' && isFinite(v) ? v : dflt; }

  function storageRef() {
    if (deps.storage) return deps.storage;
    try {
      if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
    } catch (e) { /* 隐私模式 */ }
    return null;
  }

  /** 是否处于「服务端不可用」状态（迁移/保存都需要这个判断） */
  function isOffline() {
    const c = db();
    return !c || c.available === false;
  }

  function listUrl(opts) {
    const o = opts || {};
    const parts = [];
    if (o.projectId) parts.push('projectId=' + encodeURIComponent(o.projectId));
    if (o.kind) parts.push('kind=' + encodeURIComponent(o.kind));
    if (o.q) parts.push('q=' + encodeURIComponent(o.q));
    parts.push('limit=' + Math.max(1, Math.min(PAGE_MAX, num(o.limit, 50))));
    parts.push('offset=' + Math.max(0, num(o.offset, 0)));
    return '/api/snapshots?' + parts.join('&');
  }

  /**
   * 列表（SnapshotMeta，不含 doc）。离线 / 未初始化时返回空列表而不抛错 ——
   * 快照面板必须在后端没起时也能打开（显示「离线·本地暂存」）。
   */
  async function listSnapshots(opts) {
    const c = db();
    if (!c) return { items: [], total: 0 };
    const data = await c.get(listUrl(opts));
    if (!data) return { items: [], total: 0 };
    if (Array.isArray(data)) return { items: data, total: data.length };
    return { items: Array.isArray(data.items) ? data.items : [], total: num(data.total, 0) };
  }

  /** 详情：GET /api/snapshots/:id?include=doc（返回 meta + doc + patterns[]） */
  function getSnapshot(id) {
    const c = db();
    if (!c) return Promise.reject(Object.assign(new Error('数据库客户端未初始化'), { code: 'NO_DB' }));
    return c.get('/api/snapshots/' + encodeURIComponent(String(id)) + '?include=doc');
  }

  /** 保存快照：POST /api/snapshots（唯一写入口，spec-00 §3.2） */
  function saveSnapshot(input) {
    const i = input || {};
    const c = db();
    if (!c) return Promise.reject(Object.assign(new Error('数据库客户端未初始化'), { code: 'NO_DB' }));
    if (!i.doc) return Promise.reject(Object.assign(new Error('缺少 doc，无法保存快照'), { code: 'BAD_DOC' }));
    const body = {
      projectId: i.projectId || undefined,
      name: i.name,
      kind: i.kind || 'manual',
      origin: i.origin || 'web',
      doc: i.doc,
      patterns: Array.isArray(i.patterns) ? i.patterns : [],
      thumbDataUrl: i.thumbDataUrl || undefined,
    };
    const opts = { idempotencyKey: i.idempotencyKey || genId('idem_') };
    return c.post('/api/snapshots', body, opts);
  }

  /** 应用快照用：取完整文档 + 图案原文（spec-00 §4.3 步骤 1） */
  function applySnapshot(id) { return getSnapshot(id); }

  function deleteSnapshot(id) {
    const c = db();
    if (!c) return Promise.reject(Object.assign(new Error('数据库客户端未初始化'), { code: 'NO_DB' }));
    return c.del('/api/snapshots/' + encodeURIComponent(String(id)));
  }

  /** 清空：逐条删除（前端循环，最多 200 条/次；失败中断并报告已完成条数） */
  async function clearSnapshots(opts) {
    const list = await listSnapshots(Object.assign({ limit: PAGE_MAX }, opts || {}));
    let deleted = 0;
    const failed = [];
    for (const item of list.items) {
      try {
        await deleteSnapshot(item.id);
        deleted++;
      } catch (e) {
        failed.push({ id: item.id, reason: (e && (e.msg || e.message)) || '删除失败' });
        break;   // 失败中断，避免把后端彻底打挂
      }
    }
    return { deleted, failed, total: list.total };
  }

  /* ---------------- 导出 / 导入（快照包 v2 + 旧 v1 兼容） ---------------- */

  function toPackage(meta) {
    const m = meta || {};
    return {
      snapshot: {
        id: m.id, name: m.name, kind: m.kind, note: m.note, tags: Array.isArray(m.tags) ? m.tags : [],
        createdAt: m.createdAt, summary: m.summary || {},
      },
      doc: m.doc || null,
      patterns: (Array.isArray(m.patterns) ? m.patterns : []).map(p => ({
        sha256: p.sha256, name: p.name, source: p.source, svgText: p.svgText,
      })),
      embeds: [],
    };
  }

  function stamp() {
    const d = new Date(nowMs());
    const pad = n => String(n).padStart(2, '0');
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());
  }

  function downloadFile(filename, text) {
    if (typeof deps.download === 'function') {
      const ok = deps.download(filename, text);
      return ok !== false;
    }
    /* 浏览器兜底：Blob + <a download>；被拦截时返回 false（调用方提示用户手动导出） */
    try {
      if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') return false;
      const blob = new Blob([text], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => { try { URL.revokeObjectURL(a.href); } catch (e) { /* 忽略 */ } }, 3000);
      return true;
    } catch (e) {
      return false;
    }
  }

  /** 迁移前备份：旧 {version:1, snapshots} 原样导出（兼容红线和用户自己回滚） */
  function exportLegacyBackup(entries) {
    const filename = BACKUP_PREFIX + stamp() + '.json';
    const text = JSON.stringify({ version: 1, snapshots: Array.isArray(entries) ? entries : [] }, null, 2);
    let ok = false;
    try { ok = downloadFile(filename, text); } catch (e) { ok = false; }
    return { filename, count: Array.isArray(entries) ? entries.length : 0, ok: !!ok };
  }

  /** 导出全部：{format:'badge.snapshotlib', version:2, items:[pkg…]}（不内嵌图片） */
  async function exportSnapshots(projectId) {
    const list = await listSnapshots({ projectId, limit: PAGE_MAX });
    const items = [];
    for (const meta of list.items) {
      let full = meta;
      try { full = await getSnapshot(meta.id); } catch (e) { full = meta; }
      items.push(toPackage(full));
    }
    const data = {
      format: 'badge.snapshotlib', version: 2, exportedAt: nowIso(), items,
    };
    const filename = '徽章快照库-' + stamp() + '.json';
    downloadFile(filename, JSON.stringify(data, null, 2));
    return { count: items.length, filename };
  }

  /** 旧 params 里的图案原文 → 与 doc.patterns 一一对应的 patterns[]（失败返回 null） */
  function patternsFromParams(doc, params) {
    const src = params || {};
    const raw = Array.isArray(src.patternItems) ? src.patternItems
      : (Array.isArray(src.patterns) ? src.patterns : []);
    const byId = new Map();
    const bySha = new Map();
    for (const p of raw) {
      if (!p || typeof p.svgText !== 'string' || !p.svgText) continue;
      const h = sha256Hex(p.svgText);
      const rec = { svgText: p.svgText, sha256: h, name: p.name, source: p.source };
      if (p.id != null) byId.set(String(p.id), rec);
      if (!bySha.has(h)) bySha.set(h, rec);
    }
    const out = [];
    for (const sp of (doc && doc.patterns) || []) {
      const hit = byId.get(String(sp.id)) || bySha.get(sp.svgSha256);
      if (!hit) return null;
      out.push({
        id: sp.id, name: sp.name || hit.name || '', source: sp.source || hit.source || 'local-upload',
        svgText: hit.svgText, sha256: hit.sha256,
      });
    }
    return out;
  }

  /** v2 包 / 已升级 doc 的 patterns[] → 与 doc.patterns 对齐 */
  function patternsFromPackage(doc, patterns) {
    const arr = Array.isArray(patterns) ? patterns : [];
    const bySha = new Map();
    for (const p of arr) {
      if (!p || typeof p.svgText !== 'string' || !p.svgText) continue;
      const h = p.sha256 || sha256Hex(p.svgText);
      bySha.set(String(h).toLowerCase(), p);
    }
    const out = [];
    for (const sp of (doc && doc.patterns) || []) {
      const hit = bySha.get(String(sp.svgSha256).toLowerCase());
      if (!hit) return null;
      out.push({
        id: sp.id, name: sp.name || hit.name || '', source: sp.source || hit.source || 'local-upload',
        svgText: hit.svgText, sha256: sha256Hex(hit.svgText),
      });
    }
    return out;
  }

  function isDataUrl(s) {
    return typeof s === 'string' && /^data:image\/(png|jpe?g|webp);base64,/i.test(s);
  }

  function legacyIdOf(entry, index) {
    if (entry && entry.id != null && String(entry.id)) return String(entry.id);
    let sig = '';
    try { sig = sha256Hex(JSON.stringify(entry || null)).slice(0, 12); } catch (e) { sig = String(index); }
    return 'legacy-' + index + '-' + sig;
  }

  /** 单条旧快照 → bulk-import item；无法升级时抛错（调用方记 failed 并保留原条目） */
  function buildLegacyItem(entry, index) {
    const idx = typeof index === 'number' ? index : 0;
    const e = entry || {};
    const params = e.params;
    if (!params || typeof params !== 'object') {
      throw Object.assign(new Error('缺少 params，无法升级为 SnapshotDocV2'), { legacyId: legacyIdOf(e, idx) });
    }
    const docApi = sdoc();
    if (!docApi || typeof docApi.upgradeDoc !== 'function') {
      throw Object.assign(new Error('snapshot-doc 未加载'), { legacyId: legacyIdOf(e, idx) });
    }
    const up = docApi.upgradeDoc(params, { hasher: sha256Hex });
    const patterns = patternsFromParams(up.doc, params);
    if (!patterns || patterns.length !== up.doc.patterns.length) {
      throw Object.assign(new Error('图案原文缺失，无法迁移'), { legacyId: legacyIdOf(e, idx) });
    }
    const item = {
      legacyId: legacyIdOf(e, idx),
      name: e.name,
      time: e.time,
      /* 旧 thumb 原样进 legacy_thumb（spec-02 §3.5 / 00 册 §3.4）；
       * 只有合法 dataURL 才额外交 thumbDataUrl 让服务端落 thumbs/ 文件。 */
      thumb: typeof e.thumb === 'string' && e.thumb ? e.thumb : undefined,
      thumbDataUrl: isDataUrl(e.thumb) ? e.thumb : undefined,
      doc: up.doc,
      patterns,
    };
    return item;
  }

  /**
   * 旧 localStorage 快照迁移（spec-02 §3.5）：
   *   ① 无标记才执行；损坏数据移进 .broken 后跳过；
   *   ② **先**自动导出备份；
   *   ③ 逐条 POST /api/snapshots/bulk-import（legacyId 幂等）；
   *   ④ 全部成功才写标记并把原键移到 .archived；有失败则只把失败条目写回原键。
   * @returns {Promise<{skipped:boolean, reason?:string, migrated:number, total:number,
   *   failed:Array<{legacyId:string, reason:string}>, backup:object|null}>}
   */
  async function migrateLegacy() {
    const store = storageRef();
    if (!store) return { skipped: true, reason: 'no-storage', migrated: 0, total: 0, failed: [], backup: null };
    if (store.getItem(MIGRATED_KEY)) {
      return { skipped: true, reason: 'migrated', migrated: 0, total: 0, failed: [], backup: null };
    }
    const raw = store.getItem(LEGACY_KEY);
    if (raw == null) {
      return { skipped: true, reason: 'no-legacy', migrated: 0, total: 0, failed: [], backup: null };
    }
    let parsed;
    let entries;
    try {
      parsed = JSON.parse(raw);
      entries = Array.isArray(parsed) ? parsed : (Array.isArray(parsed && parsed.snapshots) ? parsed.snapshots : null);
    } catch (e) {
      parsed = null;
      entries = null;
    }
    if (!Array.isArray(entries)) {
      /* 解析失败 / 结构不认识：原串留进 .broken（不删数据），移走主键避免每次启动重试 */
      try {
        store.setItem(BROKEN_KEY, raw);
        store.removeItem(LEGACY_KEY);
      } catch (e) { /* 配额满：保持原样，下次会再进这里 */ }
      return { skipped: true, reason: 'broken', migrated: 0, total: 0, failed: [], backup: null };
    }
    if (!entries.length) {
      /* 空库：视为全部成功（没有可失败项），写标记避免每次启动都解析 */
      try { store.setItem(MIGRATED_KEY, nowIso()); store.removeItem(LEGACY_KEY); } catch (e) { /* 忽略 */ }
      return { skipped: false, migrated: 0, total: 0, failed: [], backup: null };
    }
    if (isOffline()) {
      return { skipped: true, reason: 'offline', migrated: 0, total: entries.length, failed: [], backup: null };
    }

    /* ② 先备份（备份被拦截也继续：宁可让用户手动导出，也不阻塞迁移） */
    const backup = exportLegacyBackup(entries);

    /* ③ 逐条提交 */
    const prepared = entries.map((entry, index) => {
      try { return { entry, index, item: buildLegacyItem(entry, index), error: null }; }
      catch (err) { return { entry, index, item: null, error: (err && err.message) || '无法升级' }; }
    });
    const failed = [];
    let migrated = 0;
    for (const p of prepared) {
      const legacyId = legacyIdOf(p.entry, p.index);
      if (!p.item) { failed.push({ legacyId, reason: p.error }); continue; }
      try {
        const data = await db().post('/api/snapshots/bulk-import', { items: [p.item] },
          { idempotencyKey: 'idem_' + legacyId });
        const bad = data && Array.isArray(data.failed) ? data.failed : [];
        if (bad.length) failed.push({ legacyId, reason: (bad[0] && bad[0].reason) || '导入失败' });
        else migrated++;
      } catch (e) {
        failed.push({ legacyId, reason: (e && (e.msg || e.message)) || '导入失败' });
      }
    }

    /* ④ 收尾：全部成功 → 标记 + 归档；有失败 → 只把失败条目写回原键 */
    try {
      if (!failed.length) {
        store.setItem(MIGRATED_KEY, nowIso());
        store.setItem(ARCHIVED_KEY, raw);
        store.removeItem(LEGACY_KEY);
      } else {
        const failedIds = new Set(failed.map(f => f.legacyId));
        const rest = entries.filter((entry, index) => failedIds.has(legacyIdOf(entry, index)));
        store.setItem(LEGACY_KEY, JSON.stringify(rest));
      }
    } catch (e) {
      /* localStorage 写失败（配额）：迁移结果仍以返回值报告，下次启动按幂等键重试 */
    }
    return { skipped: false, migrated, total: entries.length, failed, backup };
  }

  /* ---------------- 导入 ---------------- */

  function importEntries(data) {
    if (Array.isArray(data)) return data.map(e => ({ entry: e }));
    if (!data || typeof data !== 'object') return null;
    if (Array.isArray(data.items)) return data.items.map(e => ({ entry: e, pkg: true }));
    if (Array.isArray(data.snapshots)) return data.snapshots.map(e => ({ entry: e }));
    if (data.doc || data.params) return [{ entry: data }];
    return null;
  }

  /**
   * 导入快照：兼容旧 `{version:1, snapshots:[{params}]}` 与 `badge.snapshotlib` v2。
   * 没有服务端事务导入路由（P1 范围外），这里逐条 POST /api/snapshots；失败条目进 failed。
   */
  async function importSnapshots(data) {
    const list = importEntries(data);
    if (!list) return { imported: 0, total: 0, failed: [{ reason: '无法识别的快照包格式' }] };
    const docApi = sdoc();
    const failed = [];
    let imported = 0;
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      const entry = it.entry || {};
      try {
        let doc;
        let patterns;
        let name;
        let kind;
        let thumbDataUrl;
        if (it.pkg) {
          if (!entry.doc) throw new Error('快照包缺少 doc');
          doc = docApi.upgradeDoc(entry.doc).doc;
          patterns = patternsFromPackage(doc, entry.patterns);
          name = (entry.snapshot && entry.snapshot.name) || ('导入快照 ' + (i + 1));
          kind = (entry.snapshot && entry.snapshot.kind) || 'manual';
        } else {
          const params = entry.params || entry;
          const up = docApi.upgradeDoc(params);
          doc = up.doc;
          patterns = patternsFromParams(doc, params);
          name = entry.name || ('导入快照 ' + (i + 1));
          kind = entry.kind || 'checkpoint';
          thumbDataUrl = isDataUrl(entry.thumb) ? entry.thumb : undefined;
        }
        if (!patterns || patterns.length !== doc.patterns.length) {
          throw new Error('图案原文缺失，拒绝导入以免丢图');
        }
        await saveSnapshot({ name, kind, origin: 'import', doc, patterns, thumbDataUrl });
        imported++;
      } catch (e) {
        failed.push({ name: (entry && entry.name) || ('第 ' + (i + 1) + ' 条'), reason: (e && (e.msg || e.message)) || '导入失败' });
      }
    }
    return { imported, total: list.length, failed };
  }

  const API = {
    init,
    isOffline,
    listSnapshots,
    getSnapshot,
    saveSnapshot,
    applySnapshot,
    deleteSnapshot,
    clearSnapshots,
    exportSnapshots,
    importSnapshots,
    migrateLegacy,
    /* 内部纯函数显式导出：迁移测试 / 诊断复用 */
    buildLegacyItem,
    exportLegacyBackup,
    patternsFromParams,
    patternsFromPackage,
    LEGACY_KEY, MIGRATED_KEY, ARCHIVED_KEY, BROKEN_KEY, BACKUP_PREFIX,
  };

  NS.historyStore = API;
})();
