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

  /* localStorage 中只允许存「引用」：当前项目与只读快照列表（spec-00 §3.2 / spec-04 步骤 5） */
  const CURRENT_PROJECT_KEY = 'badge.currentProject';
  const SNAPSHOT_CACHE_KEY = 'badge.snapshots.cache';

  /* 自动存稿：withHistory 提交后 3000ms 防抖（spec-02 §3.2） */
  const AUTOSAVE_DELAY_MS = 3000;
  const AUTOSAVE_BEACON_LIMIT = 60 * 1024;   // sendBeacon 常用上限 ~64KB

  /* 逐字文案唯一真源（spec-04 §4.5）：UI / main 都从这里取，测试逐条比对 */
  const MESSAGES = {
    offlineBadge: '离线·本地暂存',
    offlinePanel: '服务端不可用 · 只读缓存',
    saveFail: '服务端不可用，已暂存本地，恢复后自动补传',
    synced: n => '已同步 ' + n + ' 条',
    migrated: n => '已迁移 ' + n + ' 条旧快照',
    spaceWarn: '磁盘空间不足，本张图片仅保留 15 分钟',
    imageMissing: '原图缺失',
    deleteConfirm: name => '删除快照「' + name + '」？此操作不可撤销，建议先导出。',
    clearConfirm: '清空全部快照不可恢复。请输入「清空」确认',
    /* 导出单次最多 PAGE_MAX 条：count < total 时必须说清这是「部分备份」，
     * 否则用户以为拿到了整库，换机器恢复时少掉的那部分再也找不回（I2）。 */
    exported: (count, total) => (count >= total
      ? '已导出 ' + count + ' 条快照'
      : '已导出 ' + count + ' / ' + total + ' 条快照（超出单包上限，请分批）'),
  };

  /* 可注入依赖；不注入时回落到浏览器全局 */
  const deps = {
    dbClient: null,
    storage: null,
    snapshotDoc: null,
    sha256: null,
    download: null,
    now: null,
    /* P3：项目台账 / 自动存稿 / 还原编排（main.js 注入；纯数据层不碰渲染） */
    applyDoc: null,
    captureDoc: null,
    getState: null,
    toast: null,
    setTimer: null,
    clearTimer: null,
    search: null,
  };

  /* 运行期状态（init 时重置：测试可反复初始化，不串项目） */
  let currentProject = null;
  let projects = [];
  let legacyMigrated = false;
  let autosaveTimer = null;

  /* ================================================================
   * 可观测性：这个文件里不许再有「静默 catch」
   *
   * 为什么（本项目两次真实事故）：
   *   ① 静默 catch 让测试"绿"着停在 18 条断言 —— 后面的用例根本没跑；
   *   ② 另一个静默 catch 吞掉请求超时，init() 永久挂起，界面一片空白却无任何线索。
   * 持久化代码尤其致命：catch 吞掉 = 数据没落盘但用户以为存上了。
   *
   * 因此这里分两档处理，**没有"忽略"这一档**：
   *   · 预期内的降级（隐私模式 / 配额满 / 坏缓存 / URL 已失效）→ console.warn 说清降级了什么；
   *   · 用户以为成功、其实没写进去的（存稿 / 队列 / 缓存条目）→ 一律 warn，让"没存上"留痕。
   * 会随每次请求或每次提交反复触发的，只喊一次（warnedOnce），否则控制台被刷满 = 等于没有日志。
   * ================================================================ */
  const warnedOnce = Object.create(null);

  function errText(e) {
    if (!e) return '未知错误';
    return e.message || e.msg || String(e);
  }

  function warn(msg, e) {
    if (typeof console === 'undefined' || !console || typeof console.warn !== 'function') return;
    console.warn('[history-store] ' + msg + '：' + errText(e));
  }

  function warnOnce(key, msg, e) {
    if (warnedOnce[key]) return;
    warnedOnce[key] = true;
    warn(msg, e);
  }

  function init(opts) {
    const o = opts || {};
    if (o.dbClient) deps.dbClient = o.dbClient;
    if (o.storage) deps.storage = o.storage;
    if (o.snapshotDoc) deps.snapshotDoc = o.snapshotDoc;
    if (o.sha256) deps.sha256 = o.sha256;
    if (typeof o.download === 'function') deps.download = o.download;
    if (typeof o.now === 'function') deps.now = o.now;
    if (typeof o.applyDoc === 'function') deps.applyDoc = o.applyDoc;
    if (typeof o.captureDoc === 'function') deps.captureDoc = o.captureDoc;
    if (typeof o.getState === 'function') deps.getState = o.getState;
    if (typeof o.toast === 'function') deps.toast = o.toast;
    if (typeof o.setTimer === 'function') deps.setTimer = o.setTimer;
    if (typeof o.clearTimer === 'function') deps.clearTimer = o.clearTimer;
    if (typeof o.search === 'string') deps.search = o.search;
    /* 新会话：清项目/自动存稿状态，避免测试或二次 init 串数据 */
    currentProject = null;
    projects = [];
    legacyMigrated = false;
    if (autosaveTimer) {
      try { timerClear()(autosaveTimer); }
      catch (e) { warnOnce('clearTimer', '清理自动存稿计时器失败（旧防抖可能仍会触发一次）', e); }
      autosaveTimer = null;
    }
    return API;
  }

  function db() { return deps.dbClient || NS.dbClient || null; }
  function sdoc() { return deps.snapshotDoc || NS.snapshotDoc || null; }
  function nowMs() { return typeof deps.now === 'function' ? deps.now() : Date.now(); }
  function nowIso() { return new Date(nowMs()).toISOString(); }
  function timerSet() { return deps.setTimer || (typeof setTimeout === 'function' ? setTimeout : null); }
  function timerClear() { return deps.clearTimer || (typeof clearTimeout === 'function' ? clearTimeout : function () {}); }
  function toast(msg, kind) {
    /* 提示没弹出来不会丢数据，但它是用户判断"存没存上"的唯一凭据 —— 失败要留痕；
     * 一次操作至少一条 toast，逐次打日志会刷屏，故各只喊一次。 */
    if (typeof deps.toast === 'function') {
      try { deps.toast(msg, kind); } catch (e) { warnOnce('toastDep', 'toast 回调抛错（用户看不到提示）', e); }
      return;
    }
    try { if (NS.ui && typeof NS.ui.toast === 'function') NS.ui.toast(msg, kind); }
    catch (e) { warnOnce('toastUi', 'NS.ui.toast 不可用（用户看不到提示）', e); }
  }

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
    } catch (e) {
      /* 隐私模式 / 被策略禁用：访问 localStorage 本身就会抛。整条离线降级链
       * （最近项目引用、快照列表缓存、旧数据迁移）都靠它，必须让人知道它没了。 */
      warnOnce('storage', 'localStorage 不可用（隐私模式或被禁用）→ 离线缓存与旧快照迁移停用', e);
    }
    return null;
  }

  /** 是否处于「服务端不可用」状态（迁移/保存都需要这个判断） */
  function isOffline() {
    const c = db();
    return !c || c.available === false;
  }

  /* ================================================================
   * 项目台账（spec-04 §4.1 / spec-00 问题 7）
   *   首启建「默认项目」；?project=<id> 直达；切项目 = 先自动存稿当前 → 还原目标 current。
   * ================================================================ */

  function currentProjectId() {
    return currentProject && currentProject.id ? currentProject.id : null;
  }

  function getCurrentProject() { return currentProject; }
  function getProjects() { return projects.slice(); }

  /** URL 上的 ?project=<id>（deps.search 可注入，Node 测试不依赖 location） */
  function urlProjectId() {
    let search = typeof deps.search === 'string' ? deps.search : '';
    if (!search) {
      try { search = typeof location !== 'undefined' && location ? (location.search || '') : ''; } catch (e) { search = ''; }
    }
    const m = /[?&]project=([^&#]+)/.exec(search || '');
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
  }

  function cacheProject() {
    const store = storageRef();
    if (!store) return;
    try {
      if (!currentProject) store.removeItem(CURRENT_PROJECT_KEY);
      else store.setItem(CURRENT_PROJECT_KEY, JSON.stringify({ id: currentProject.id, title: currentProject.title }));
    } catch (e) {
      /* 配额满 / 隐私模式：这只是"最近项目"的引用缓存，坏了不丢数据，
       * 但会让下次冷启动退回「（离线项目）」—— 用户会以为项目丢了，所以要留痕。 */
      warnOnce('cacheProject', '当前项目引用未能写入本地缓存（配额满或隐私模式）→ 冷启动可能找不到最近项目', e);
    }
  }

  /** 离线冷启动：用最近一次项目引用撑住顶栏（只读） */
  function loadCachedProject() {
    const store = storageRef();
    if (!store) return null;
    try {
      const raw = store.getItem(CURRENT_PROJECT_KEY);
      if (!raw) return null;
      const p = JSON.parse(raw);
      if (p && p.id) currentProject = { id: p.id, title: p.title || '（离线项目）', status: 'active', offline: true };
    } catch (e) {
      /* 缓存条目被别的版本写坏 / JSON 截断：预期内，退回"没有最近项目"。
       * 仍然要留痕 —— 否则用户看到的是"项目莫名其妙没了"却查不到原因。 */
      warnOnce('cachedProject', '本地缓存的项目引用已损坏，已忽略（冷启动没有最近项目）', e);
    }
    return currentProject;
  }

  async function listProjects() {
    const c = db();
    if (!c) return { items: [], total: 0 };
    const page = await c.get('/api/projects?status=all&limit=100');
    projects = page && Array.isArray(page.items) ? page.items : [];
    return { items: projects.slice(), total: Number(page && page.total) || projects.length };
  }

  async function createProject(title) {
    const c = db();
    if (!c) return Promise.reject(Object.assign(new Error('数据库客户端未初始化'), { code: 'NO_DB' }));
    const p = await c.post('/api/projects', { title: title || '默认项目' });
    if (p && p.id) {
      projects = projects.filter(x => x && x.id !== p.id);
      projects.unshift(p);
    }
    return p;
  }

  /** 打开项目：GET /api/projects/:id?include=current（服务端同时推进 last_opened_at） */
  async function openProject(id) {
    const c = db();
    if (!c) return null;
    const opened = await c.get('/api/projects/' + encodeURIComponent(String(id)) + '?include=current');
    if (opened && opened.id) {
      currentProject = opened;
      projects = projects.filter(x => x && x.id !== opened.id);
      projects.unshift(opened);
      cacheProject();
    }
    return opened;
  }

  /**
   * 启动台账：有 ?project 用它 → 否则最近打开 → 一个都没有就建「默认项目」。
   * 离线时退回 localStorage 最近引用（只读，不抛错）。
   * @returns {Promise<{ok:boolean, project:object|null, current:object|null, created?:boolean, offline?:boolean}>}
   */
  async function ensureProject(opts) {
    const o = opts || {};
    if (isOffline()) {
      loadCachedProject();
      return { ok: false, offline: true, project: currentProject, current: null };
    }
    let target = null;
    if (o.projectId) {
      target = { id: o.projectId };
    } else {
      try { await listProjects(); } catch (e) {
        loadCachedProject();
        return { ok: false, offline: true, project: currentProject, current: null, error: e };
      }
      const wanted = urlProjectId();
      target = (wanted && projects.find(p => p && p.id === wanted))
        || projects.find(p => p && p.status === 'active')
        || projects[0] || null;
    }
    let created = false;
    if (!target) {
      if (o.createDefault === false) return { ok: false, reason: 'none', project: null, current: null };
      target = await createProject(o.defaultTitle || '默认项目');
      created = true;
    }
    const opened = await openProject(target.id);
    return {
      ok: true, project: currentProject, created,
      current: (opened && opened.current) || null,
    };
  }

  /** 项目列表刷新（last_opened_at 排序由服务端保证） */
  function refreshProjects() { return listProjects(); }

  /**
   * 切换项目（spec-04 §4.1）：① 当前项目先自动存稿 ② GET 目标 current ③ applyDoc 还原。
   * @returns {Promise<{ok:boolean, project:object|null, applied:object|null}>}
   */
  async function switchProject(id) {
    const targetId = id == null ? '' : String(id);
    if (!targetId) return { ok: false, project: currentProject, applied: null };
    if (currentProject && currentProject.id === targetId) {
      return { ok: true, project: currentProject, applied: null, same: true };
    }
    /* 先取消旧的防抖计时器：否则它会在切换完成后把「新项目状态」再存一次 */
    clearAutosaveTimer();
    if (currentProject) {
      /* 自动存稿失败（离线/无 doc）不阻断切换：数据已在本地 pending 或没有可存的东西。
       * 但"切换前那一份没存上"必须留痕 —— 用户切回来时发现改动没了，是数据丢失投诉的头号来源。 */
      try {
        const saved = await autosaveNow({ beacon: false });
        if (saved && saved.ok === false && saved.reason !== 'no-doc') {
          warnOnce('switchAutosave:' + saved.reason,
            '切换项目前自动存稿未成功（reason=' + saved.reason + '），该次改动未入队', saved.error || saved.reason);
        }
      } catch (e) {
        warnOnce('switchAutosave:throw', '切换项目前自动存稿抛错（继续切换，改动可能未存）', e);
      }
    }
    let opened = null;
    try { opened = await openProject(targetId); } catch (e) {
      toast('切换项目失败：' + ((e && (e.msg || e.message)) || '未知错误'), 'err');
      return { ok: false, project: currentProject, applied: null, error: e };
    }
    if (!opened) return { ok: false, project: currentProject, applied: null };
    let applied = null;
    const cur = opened.current;
    if (cur && cur.doc && typeof deps.applyDoc === 'function') {
      try {
        applied = deps.applyDoc(cur.doc, { source: 'project', patterns: cur.patterns || [] });
        applied = applied || { ok: true, warnings: [] };
      } catch (e) {
        applied = { ok: false, warnings: ['还原项目「' + (opened.title || opened.id) + '」失败：' + ((e && e.message) || e)] };
      }
    }
    try { await listProjects(); }
    catch (e) { warn('切换项目后刷新项目列表失败（不影响切换结果，侧栏顺序可能过期）', e); }
    return { ok: true, project: opened, applied };
  }

  /* ---------------- 自动存稿（3000ms 防抖 + beforeunload beacon） ---------------- */

  /**
   * 组装自动存稿请求体。
   * 返回 {body, reason}：body=null 时 reason 说明为什么跳过了这次存稿。
   * 为什么不静默返回 null（I5）：用户以为改动会自动保存，其实一次都没存 —— 这是数据
   * 丢失投诉的头号来源。每一种跳过都要 console.warn 留痕，并让调用方拿到 reason 去提示。
   * @returns {{body:object|null, reason:string}}
   */
  function autosaveBody() {
    const pid = currentProjectId();
    if (!pid) return { body: null, reason: 'no-project' };
    if (typeof deps.captureDoc !== 'function') return { body: null, reason: 'no-capture' };
    let doc = null;
    try { doc = deps.captureDoc(); }
    catch (e) {
      /* 抓不到文档 → 本次自动存稿跳过。这正是"存稿悄悄没发生"的现场，必须留痕。 */
      warnOnce('captureDoc', '自动存稿前抓取文档失败（本次自动存稿跳过）', e);
      return { body: null, reason: 'capture-failed' };
    }
    if (!doc || !Array.isArray(doc.patterns)) {
      warnOnce('autosave:doc', '自动存稿跳过：抓到的文档缺少 patterns 数组（本次改动未落盘）',
        doc ? 'doc.patterns 不是数组' : 'captureDoc 返回空');
      return { body: null, reason: 'bad-doc' };
    }
    const st = typeof deps.getState === 'function' ? deps.getState() : null;
    const items = st && Array.isArray(st.patternItems) ? st.patternItems : [];
    if (items.length !== doc.patterns.length) {
      warnOnce('autosave:pattern-count', '自动存稿跳过：图案数量与文档不一致（' + items.length + ' vs ' +
        doc.patterns.length + '，本次改动未落盘）', '');
      return { body: null, reason: 'pattern-count' };
    }
    const patterns = [];
    for (const p of items) {
      if (!p || typeof p.svgText !== 'string' || !p.svgText) {
        /* 缺原文宁可不存：存下去会得到一份「还原时少画一个图案」的快照，比没存更糟 */
        warnOnce('autosave:missing-svg', '自动存稿跳过：图案「' + ((p && (p.name || p.id)) || '?') +
          '」缺原文（本次改动未落盘）', '');
        return { body: null, reason: 'missing-svg' };
      }
      patterns.push({ id: p.id, name: p.name, source: p.source, svgText: p.svgText });
    }
    return { body: { projectId: pid, name: '自动存稿', kind: 'autosave', origin: 'web', doc, patterns }, reason: '' };
  }

  function clearAutosaveTimer() {
    if (!autosaveTimer) return;
    try { timerClear()(autosaveTimer); }
    catch (e) { warnOnce('clearTimer', '清理自动存稿计时器失败（旧防抖可能仍会触发一次）', e); }
    autosaveTimer = null;
  }

  /**
   * 立即自动存稿：beforeunload 用 sendBeacon（小包）；超 64KB / 无 beacon 时退化为
   * fetch(..., {keepalive:true})（走 dbClient，仍然只经唯一 HTTP 出口）。
   * @returns {Promise<{ok:boolean, transport?:string, reason?:string}>}
   */
  async function autosaveNow(opts) {
    const o = opts || {};
    const pre = autosaveBody();
    const body = pre ? pre.body : null;
    if (!body) return { ok: false, reason: (pre && pre.reason) || 'no-doc' };
    if (o.beacon !== false) {
      try {
        if (typeof navigator !== 'undefined' && navigator && typeof navigator.sendBeacon === 'function'
          && typeof Blob === 'function') {
          const blob = new Blob([JSON.stringify(body)], { type: 'application/json' });
          if (!blob || !(blob.size > 0) || blob.size <= AUTOSAVE_BEACON_LIMIT) {
            const sent = navigator.sendBeacon('/api/snapshots/autosave', blob);
            if (sent !== false) return { ok: true, transport: 'beacon' };
          }
        }
      } catch (e) {
        /* 不致命：下面还有 keepalive fetch 兜底。但"beacon 这条路断了"必须留痕，
         * 否则关页面时到底存没存上永远说不清。每次卸载只喊一次，不刷屏。 */
        warnOnce('beacon', 'sendBeacon 自动存稿失败，退回 keepalive 请求', e);
      }
    }
    const c = db();
    if (!c) return { ok: false, reason: 'no-db' };
    try {
      await c.post('/api/snapshots/autosave', body,
        { keepalive: true, idempotencyKey: genId('idem_'), noRetry: true });
      return { ok: true, transport: 'keepalive' };
    } catch (e) {
      return { ok: false, transport: 'keepalive', reason: 'request-failed', error: e };
    }
  }

  /** history 提交后调用：重置 3000ms 防抖（连改 5 次 → 只写 1 条） */
  function noteHistoryCommit() {
    const setT = timerSet();
    if (!setT) return null;
    clearAutosaveTimer();
    autosaveTimer = setT(function () {
      autosaveTimer = null;
      /* 后台失败不打扰用户（dbClient 已负责入队 + 文案），但绝不静默：
       * autosaveNow 自己会把请求失败转成 {ok:false, reason} —— 拿到 ok:false 就是
       * 「防抖到点了但什么都没存」，必须 warn（按 reason 只喊一次，避免离线时每 3 秒刷一行）。 */
      return Promise.resolve(autosaveNow({ beacon: false })).then(function (r) {
        if (r && r.ok === false) {
          warnOnce('autosaveBackground:' + r.reason,
            '后台自动存稿未成功（reason=' + r.reason + '）：本次改动只在内存里，下次提交再存',
            (r && r.error) || r.reason);
        }
      }).catch(function (e) {
        warnOnce('autosaveBackground', '后台自动存稿失败（本次改动只在内存里，等下次提交再存）', e);
      });
    }, AUTOSAVE_DELAY_MS);
    return autosaveTimer;
  }

  /** beforeunload：取消防抖并立刻写一次（sendBeacon / keepalive） */
  function beforeUnload() {
    clearAutosaveTimer();
    return autosaveNow({ beacon: true });
  }

  function hasPendingAutosave() { return !!autosaveTimer; }
  function cancelAutosave() { clearAutosaveTimer(); }

  /* ---------------- 连接状态 / 空间 ---------------- */

  function connectionState() {
    const c = db();
    return {
      available: !isOffline(),
      pending: c && typeof c.pendingCount === 'function' ? Number(c.pendingCount()) || 0 : 0,
    };
  }

  /** 磁盘空间是否紧张（来自 /api/history/summary → repo.diskStats；free=null 表示未知，不算紧张） */
  async function checkSpace() {
    if (isOffline()) return { low: false, free: null };
    try {
      const s = await db().get('/api/history/summary');
      const disk = s && s.disk;
      const free = disk && typeof disk.free === 'number' ? disk.free : null;
      return { low: free != null && free < 2 * 1024 * 1024 * 1024, free };
    } catch (e) {
      return { low: false, free: null };
    }
  }

  /* ---------------- 离线只读快照缓存 ---------------- */

  function cacheSnapshotList(items) {
    const store = storageRef();
    if (!store) return;
    try {
      const slim = (Array.isArray(items) ? items : []).slice(0, PAGE_MAX).map(s => ({
        id: s.id, projectId: s.projectId, name: s.name, kind: s.kind, createdAt: s.createdAt,
        thumbUri: s.thumbUri || null, note: s.note || '', tags: s.tags || [],
        pinned: !!s.pinned, summary: s.summary || {},
      }));
      store.setItem(SNAPSHOT_CACHE_KEY, JSON.stringify({ projectId: currentProjectId(), at: nowIso(), items: slim }));
    } catch (e) {
      /* 写缓存条目：这是"用户以为存在本地"的那份，配额满时写不进去。
       * 不改变调用方语义（仍返回 undefined），但要让人知道离线列表已经过期。 */
      warnOnce('snapshotCache', '快照列表未能写入本地缓存（配额满或隐私模式）→ 离线时看不到列表', e);
    }
  }

  function cachedSnapshots() {
    const store = storageRef();
    if (!store) return [];
    try {
      const raw = store.getItem(SNAPSHOT_CACHE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && Array.isArray(parsed.items) ? parsed.items : [];
    } catch (e) { return []; }
  }

  function listUrl(opts) {
    const o = opts || {};
    const parts = [];
    /* 默认只看当前项目：P1 遗留的「快照散落在多个未命名项目」正是由不带 projectId 造成的 */
    const projectId = o.projectId || (o.allProjects === true ? null : currentProjectId());
    if (projectId) parts.push('projectId=' + encodeURIComponent(projectId));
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
    if (!c) return { items: cachedSnapshots(), total: cachedSnapshots().length, source: 'cache', offline: true };
    const data = await c.get(listUrl(opts));
    if (!data) return { items: [], total: 0 };
    let out;
    if (Array.isArray(data)) out = { items: data, total: data.length };
    else out = { items: Array.isArray(data.items) ? data.items : [], total: num(data.total, 0) };
    out.source = 'db';
    out.offline = false;
    try { cacheSnapshotList(out.items); }
    catch (e) { warn('快照列表缓存失败（不影响本次列表，离线时读数可能过期）', e); }
    return out;
  }

  /** 详情：GET /api/snapshots/:id?include=doc（返回 meta + doc + patterns[]） */
  function getSnapshot(id) {
    const c = db();
    if (!c) return Promise.reject(Object.assign(new Error('数据库客户端未初始化'), { code: 'NO_DB' }));
    return c.get('/api/snapshots/' + encodeURIComponent(String(id)) + '?include=doc');
  }

  /** 保存快照：POST /api/snapshots（唯一写入口，spec-00 §3.2） */
  async function saveSnapshot(input) {
    const i = input || {};
    const c = db();
    if (!c) return Promise.reject(Object.assign(new Error('数据库客户端未初始化'), { code: 'NO_DB' }));
    if (!i.doc) return Promise.reject(Object.assign(new Error('缺少 doc，无法保存快照'), { code: 'BAD_DOC' }));
    /* ★ P1 遗留修复：永远带当前项目；否则服务端会为每次保存新建「未命名项目」 */
    const pid = i.projectId || currentProjectId() || undefined;
    const body = {
      projectId: pid,
      name: i.name,
      kind: i.kind || 'manual',
      origin: i.origin || 'web',
      doc: i.doc,
      patterns: Array.isArray(i.patterns) ? i.patterns : [],
      thumbDataUrl: i.thumbDataUrl || undefined,
    };
    const opts = { idempotencyKey: i.idempotencyKey || genId('idem_') };
    try {
      const meta = await c.post('/api/snapshots', body, opts);
      if (meta && meta.projectId && currentProject && meta.projectId === currentProject.id) {
        currentProject.currentSnapshotId = meta.id;
        cacheProject();
      }
      return meta;
    } catch (e) {
      /* 服务端不可用（已进 pending 队列）：返回本地占位，UI 上显示「待同步」而不是假成功 */
      if (e && (e.queued === true || e.code === 'NETWORK' || e.code === 'TIMEOUT')) {
        toast(MESSAGES.saveFail, 'warn');
        return {
          id: 'local_' + nowMs().toString(36) + '_' + Math.random().toString(36).slice(2, 8),
          projectId: pid || null,
          name: i.name || '未命名快照',
          kind: i.kind || 'manual',
          pending: true,
          warnings: [],
        };
      }
      throw e;
    }
  }

  /** 应用快照用：取完整文档 + 图案原文（spec-00 §4.3 步骤 1） */
  async function applySnapshot(id, ctx) {
    const full = await getSnapshot(id);
    /* 无 ctx 时保持 P1 行为（返回完整快照），有 applyDoc 时在数据层完成还原编排 */
    if (!ctx || typeof ctx.applyDoc !== 'function') return full;
    if (!full || !full.doc) return { ok: false, warnings: ['快照文档缺失'], meta: full };
    let r = null;
    try {
      r = ctx.applyDoc(full.doc, { source: 'snapshot', patterns: full.patterns || [] });
    } catch (e) {
      return { ok: false, warnings: ['还原失败：' + ((e && e.message) || e)], meta: full, doc: full.doc, patterns: full.patterns };
    }
    r = r || { ok: true, warnings: [] };
    return Object.assign({}, full, {
      ok: r.ok !== false,
      warnings: Array.isArray(r.warnings) ? r.warnings : [],
      meta: full,
    });
  }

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

  /* ---------------- P3：快照元信息 / 快照包 ---------------- */

  /** PATCH /api/snapshots/:id（改名 / 备注 / 标签 / 置顶） */
  async function updateSnapshot(id, patch) {
    const c = db();
    if (!c) return Promise.reject(Object.assign(new Error('数据库客户端未初始化'), { code: 'NO_DB' }));
    const meta = await c.patch('/api/snapshots/' + encodeURIComponent(String(id)), patch || {});
    try {
      const store = storageRef();
      if (store) {
        const raw = store.getItem(SNAPSHOT_CACHE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed && Array.isArray(parsed.items)) {
          const hit = parsed.items.find(x => x && x.id === id);
          if (hit) Object.assign(hit, patch || {});
          store.setItem(SNAPSHOT_CACHE_KEY, JSON.stringify(parsed));
        }
      }
    } catch (e) {
      /* 数据库已改成功，只是本地那份副本没跟上：面板会显示旧名字/旧标签，容易被当成"没保存" */
      warnOnce('updateCache', '更新本地快照缓存失败（元信息/标签可能仍显示旧值）', e);
    }
    return meta;
  }

  function safeFileName(s) {
    return String(s || '快照').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) || '快照';
  }

  /**
   * 导出单条快照包 v2（GET /api/snapshots/:id/export），触发下载。
   * @param {string} id
   * @param {{embed?:boolean}} [opts]
   */
  async function exportSnapshot(id, opts) {
    const c = db();
    if (!c) return Promise.reject(Object.assign(new Error('数据库客户端未初始化'), { code: 'NO_DB' }));
    const o = opts || {};
    const path = '/api/snapshots/' + encodeURIComponent(String(id)) + '/export' + (o.embed ? '?embed=1' : '');
    const pkg = await c.get(path);
    if (!pkg) return null;
    const name = safeFileName(pkg.snapshot && pkg.snapshot.name);
    downloadFile('徽章快照-' + name + '-' + stamp() + '.json', JSON.stringify(pkg, null, 2));
    return pkg;
  }

  /** 导出当前项目全部快照（badge.snapshotlib v2） */
  async function exportProjectPackage(projectId) {
    const c = db();
    if (!c) return Promise.reject(Object.assign(new Error('数据库客户端未初始化'), { code: 'NO_DB' }));
    const pid = projectId || currentProjectId();
    const lib = await c.get('/api/snapshots/export-all' + (pid ? '?projectId=' + encodeURIComponent(pid) : ''));
    if (!lib) return null;
    downloadFile('徽章快照库-' + stamp() + '.json', JSON.stringify(lib, null, 2));
    return lib;
  }

  /** 把 File / Blob / 字符串 / 对象统一读成「已解析的包」 */
  function readPackageInput(input) {
    if (!input) return Promise.resolve(null);
    if (typeof input === 'string') {
      try { return Promise.resolve(JSON.parse(input)); } catch (e) { return Promise.resolve(null); }
    }
    if (typeof input === 'object') {
      if (typeof input.format === 'string' || (Array.isArray(input.items) && input.items.length)) {
        return Promise.resolve(input);   // 已解析的对象
      }
      try {
        if (typeof input.text === 'function') return Promise.resolve(input.text()).then(t => JSON.parse(String(t)));
        if (typeof FileReader !== 'undefined' && typeof input.size === 'number') {
          return new Promise(function (resolve) {
            const fr = new FileReader();
            fr.onload = function () {
              try { resolve(JSON.parse(String(fr.result))); } catch (e) { resolve(null); }
            };
            fr.onerror = function () { resolve(null); };
            fr.readAsText(input);
          });
        }
      } catch (e) { return Promise.resolve(null); }
    }
    return Promise.resolve(null);
  }

  /**
   * 导入快照包：badge.snapshot.pkg v2（单条）或 badge.snapshotlib v2（多条）。
   * 走服务端事务导入（POST /api/snapshots/import），前端逐条提交并汇总失败。
   * @param {File|Blob|string|object} file
   * @returns {Promise<{ok:number, failed:Array<{index:number, reason:string}>}>}
   */
  async function importPackage(file) {
    const data = await readPackageInput(file);
    if (!data) return { ok: 0, failed: [{ index: 0, reason: '无法识别的快照包格式' }] };
    const items = (data.format === 'badge.snapshotlib' && Array.isArray(data.items))
      ? data.items
      : [data];
    const failed = [];
    let okCount = 0;
    const pid = currentProjectId();
    for (let i = 0; i < items.length; i++) {
      const pkg = items[i] || {};
      if (pkg.format !== 'badge.snapshot.pkg') {
        failed.push({ index: i, reason: '不是 badge.snapshot.pkg 快照包' });
        continue;
      }
      try {
        const c = db();
        if (!c) throw Object.assign(new Error('数据库客户端未初始化'), { code: 'NO_DB' });
        await c.post('/api/snapshots/import',
          Object.assign({}, pkg, pid ? { projectId: pid } : {}),
          { idempotencyKey: genId('idem_') });
        okCount++;
      } catch (e) {
        failed.push({ index: i, reason: (e && (e.msg || e.message)) || '导入失败' });
      }
    }
    return { ok: okCount, failed };
  }

  /** 旧 localStorage 快照迁移，每次启动最多跑一次（main.js 步骤 9） */
  async function migrateLegacyOnce() {
    if (legacyMigrated) return { skipped: true, reason: 'already-run', migrated: 0, total: 0, failed: [], backup: null };
    legacyMigrated = true;
    return migrateLegacy();
  }

  /* ---------------- 导出 / 导入（旧 v1 兼容） ---------------- */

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
      setTimeout(() => {
        try { URL.revokeObjectURL(a.href); }
        catch (e) { warnOnce('revoke', '释放下载链接失败（URL 可能已被回收）', e); }
      }, 3000);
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

  /** 导出全部：{format:'badge.snapshotlib', version:2, items:[pkg…]}（不内嵌图片）。
   *  @returns {{count:number, total:number, truncated:boolean, filename:string}} */
  async function exportSnapshots(projectId) {
    const list = await listSnapshots({ projectId, limit: PAGE_MAX });
    const items = [];
    for (const meta of list.items) {
      let full = meta;
      try { full = await getSnapshot(meta.id); } catch (e) { full = meta; }
      items.push(toPackage(full));
    }
    const total = num(list.total, items.length);
    const truncated = total > items.length;
    const data = {
      format: 'badge.snapshotlib', version: 2, exportedAt: nowIso(), total, truncated, items,
    };
    const filename = '徽章快照库-' + stamp() + '.json';
    downloadFile(filename, JSON.stringify(data, null, 2));
    return { count: items.length, total, truncated, filename };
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
      } catch (e) {
        /* 配额满：这次没搬成，下次启动会再进这里。用户数据还在原键里，没丢，
         * 但"迁移一直不开始"必须有痕迹，否则永远查不出为什么旧快照没进库。 */
        warn('损坏的旧快照未能移入 .broken（配额满？）→ 下次启动会再次尝试', e);
      }
      return { skipped: true, reason: 'broken', migrated: 0, total: 0, failed: [], backup: null };
    }
    if (!entries.length) {
      /* 空库：视为全部成功（没有可失败项），写标记避免每次启动都解析 */
      try { store.setItem(MIGRATED_KEY, nowIso()); store.removeItem(LEGACY_KEY); }
      catch (e) { warn('空快照库的迁移标记写入失败 → 下次启动会再解析一遍（无数据风险）', e); }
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
      /* localStorage 写失败（配额）：迁移结果仍以返回值报告，下次启动按幂等键重试。
       * 这条一定要喊出来 —— 它是"迁移到底收没收尾"的唯一线索：库里已有 N 条，
       * 但本地标记没写成功，用户会看到"每次启动都在迁移"。 */
      warn('迁移收尾写 localStorage 失败（已迁移 ' + migrated + '/' + entries.length +
        ' 条，下次启动按幂等键重试）', e);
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
    /* 项目台账 */
    currentProjectId,
    currentProject: getCurrentProject,
    projects: getProjects,
    listProjects,
    refreshProjects,
    createProject,
    openProject,
    ensureProject,
    switchProject,
    connectionState,
    checkSpace,
    /* 连接 / 离线缓存 */
    cachedSnapshots,
    cacheSnapshotList,
    loadCachedProject,
    /* 快照 */
    listSnapshots,
    getSnapshot,
    saveSnapshot,
    applySnapshot,
    deleteSnapshot,
    clearSnapshots,
    updateSnapshot,
    exportSnapshot,
    exportProjectPackage,
    importPackage,
    exportSnapshots,
    importSnapshots,
    /* 自动存稿 */
    autosaveNow,
    noteHistoryCommit,
    beforeUnload,
    hasPendingAutosave,
    cancelAutosave,
    /* 迁移 */
    migrateLegacy,
    migrateLegacyOnce,
    isLegacyMigrated: () => legacyMigrated,
    /* 文案唯一真源（spec-04 §4.5） */
    MESSAGES,
    AUTOSAVE_DELAY_MS,
    /* 内部纯函数显式导出：迁移测试 / 诊断复用 */
    buildLegacyItem,
    exportLegacyBackup,
    patternsFromParams,
    patternsFromPackage,
    LEGACY_KEY, MIGRATED_KEY, ARCHIVED_KEY, BROKEN_KEY, BACKUP_PREFIX,
    CURRENT_PROJECT_KEY, SNAPSHOT_CACHE_KEY,
  };

  NS.historyStore = API;
})();
