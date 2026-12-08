/*!
 * image-cache.js — 素材 Blob 缓存（spec-04 §2.3 / spec-02 §5.2：上限 64MB，LRU）
 *
 * 为什么需要这一层：快照还原时要按 doc.assets 的 assetId 取原图，同一批生成图会被
 * 多个快照引用；每应用一次快照就 fetch + createObjectURL 一次，既慢又会泄漏 blob URL
 * （浏览器不会自动回收）。这里只做三件事：
 *   ① get(assetId, uri)：命中直接给 blob: URL，未命中 fetch 一次并缓存；
 *   ② put(assetId, blob)：外部已有 Blob（例如文生图刚生成）时直接入缓存；
 *   ③ evictTo(maxBytes)：按 LRU 淘汰到上限内，淘汰时**一定** revokeObjectURL。
 *
 * 410（file_state='expired'）→ 返回 null，调用方画「原图缺失」角标。
 * 本模块不碰 DOM / 业务状态，Node 测试可注入 fetch / URL。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const MAX_BYTES = 64 * 1024 * 1024;   // spec-04 §2.3 / spec-02 §5.2

  /* assetId -> { blob, blobUrl, bytes, at }；Map 插入顺序 = LRU 顺序（访问会重插到末尾） */
  let cache = new Map();
  let totalBytes = 0;
  let maxBytes = MAX_BYTES;
  let fetchImpl = null;
  let urlApi = null;
  let seq = 0;
  /* 「revokeObjectURL 失败」是预期内的降级（URL 可能已失效），但淘汰路径每条都会走到，
   * 逐次 warn 会刷满控制台 —— 每进程只喊一次，既有痕迹又不吵。 */
  let warnedRevoke = false;

  function getFetch() {
    if (typeof fetchImpl === 'function') return fetchImpl;
    if (typeof fetch === 'function') return fetch;
    if (typeof window !== 'undefined' && window && typeof window.fetch === 'function') return window.fetch;
    return null;
  }

  function getUrl() {
    if (urlApi && typeof urlApi.createObjectURL === 'function') return urlApi;
    if (typeof URL !== 'undefined' && URL && typeof URL.createObjectURL === 'function') return URL;
    return null;
  }

  function bytesOf(blob) {
    if (!blob) return 0;
    if (typeof blob.size === 'number' && isFinite(blob.size)) return blob.size;
    if (typeof blob.byteLength === 'number') return blob.byteLength;
    return 0;
  }

  function revoke(entry) {
    if (!entry || !entry.blobUrl) return;
    const u = getUrl();
    try {
      if (u && typeof u.revokeObjectURL === 'function') u.revokeObjectURL(entry.blobUrl);
    } catch (e) {
      /* 预期内的降级：URL 可能已被 clear()/上一次淘汰回收，重新 revoke 会抛。
       * 不能因此中断淘汰循环（会漏掉后面的 entry），但也不能全无痕迹 ——
       * 淘汰每条都能走到这里，逐次打日志会刷满控制台，所以每进程只喊一次。 */
      if (warnedRevoke) return;
      warnedRevoke = true;
      if (typeof console !== 'undefined' && console && typeof console.warn === 'function') {
        console.warn('[image-cache] revokeObjectURL 失败（URL 可能已被回收）：' + ((e && (e.message || e.msg)) || String(e)));
      }
    }
  }

  function touch(assetId) {
    const e = cache.get(assetId);
    if (!e) return e;
    cache.delete(assetId);
    cache.set(assetId, e);   // 重插到末尾 = 最近使用
    return e;
  }

  function add(assetId, blob) {
    const key = String(assetId);
    if (!blob) return null;
    const old = cache.get(key);
    if (old) {
      cache.delete(key);
      totalBytes -= old.bytes;
      revoke(old);
    }
    const u = getUrl();
    if (!u || typeof u.createObjectURL !== 'function') return null;
    let blobUrl = null;
    try { blobUrl = u.createObjectURL(blob); } catch (e) { return null; }
    const entry = { blob, blobUrl, bytes: bytesOf(blob), at: Date.now(), seq: ++seq };
    cache.set(key, entry);
    totalBytes += entry.bytes;
    return entry;
  }

  function evictTo(limit) {
    const max = typeof limit === 'number' && isFinite(limit) && limit >= 0 ? limit : maxBytes;
    /* 从最旧开始淘汰；保留最后一条（即使它自己就超过上限，也至少能用一次） */
    while (totalBytes > max && cache.size > 1) {
      const firstKey = cache.keys().next().value;
      const e = cache.get(firstKey);
      cache.delete(firstKey);
      totalBytes -= e ? e.bytes : 0;
      revoke(e);
    }
    return { size: cache.size, bytes: totalBytes };
  }

  /**
   * 配置。永不 reject；测试可注入 fetch / URL。
   * @param {{fetch?:Function, url?:object, maxBytes?:number}} [opts]
   */
  function init(opts) {
    const o = opts || {};
    if (typeof o.fetch === 'function') fetchImpl = o.fetch;
    if (o.url && typeof o.url.createObjectURL === 'function') urlApi = o.url;
    if (typeof o.maxBytes === 'number' && isFinite(o.maxBytes) && o.maxBytes >= 0) maxBytes = o.maxBytes;
    return API;
  }

  /**
   * 取素材：命中缓存 → {blobUrl, fromCache:true}；否则 fetch 一次再缓存。
   * 410 / 404 → null（调用方显示「原图缺失」）。
   * @param {string} assetId
   * @param {string} uri 例如 '/api/assets/ast_…'
   * @param {{timeoutMs?:number}} [opts]
   * @returns {Promise<{blobUrl:string, fromCache:boolean}|null>}
   */
  async function get(assetId, uri, opts) {
    const key = String(assetId);
    const hit = touch(key);
    if (hit) return { blobUrl: hit.blobUrl, fromCache: true };
    const f = getFetch();
    if (!f || !uri) return null;
    const o = opts || {};
    const timeoutMs = typeof o.timeoutMs === 'number' && o.timeoutMs > 0 ? o.timeoutMs : 4000;

    let res = null;
    let timer = null;
    try {
      const timeout = new Promise(function (_, reject) {
        timer = setTimeout(function () {
          reject(Object.assign(new Error('素材请求超时（' + timeoutMs + 'ms）'), { code: 'TIMEOUT' }));
        }, timeoutMs);
      });
      res = await Promise.race([f(uri, { method: 'GET' }), timeout]);
    } catch (e) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!res) return null;
    if (res.status === 410 || res.status === 404) return null;
    if (res.status && res.status >= 400) return null;
    let blob = null;
    try { blob = await res.blob(); } catch (e) { return null; }
    const entry = add(key, blob);
    if (!entry) return null;
    evictTo(maxBytes);
    return { blobUrl: entry.blobUrl, fromCache: false };
  }

  /** 直接放一个已有 Blob（文生图刚生成时省一次 fetch） */
  function put(assetId, blob) {
    const entry = add(assetId, blob);
    if (entry) evictTo(maxBytes);
    return entry ? { blobUrl: entry.blobUrl, fromCache: false } : null;
  }

  function stats() { return { size: cache.size, bytes: totalBytes, maxBytes }; }

  function clear() {
    for (const e of cache.values()) revoke(e);
    cache = new Map();
    totalBytes = 0;
  }

  const API = {
    init,
    get,
    put,
    evictTo,
    stats,
    clear,
    MAX_BYTES,
    get maxBytes() { return maxBytes; },
  };

  NS.imageCache = API;
})();
