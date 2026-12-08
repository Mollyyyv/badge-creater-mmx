/*!
 * asset-memory.js — 落盘失败时的 15 分钟内存兜底（P2，spec-03 §3.1 步骤 8 / §5）
 *
 * 场景：剩余磁盘 < 1GB 或 putAsset 抛错时，图片不能永久落盘，但仍要让用户完成矢量化的
 * 当前流程；所以在进程内存里保留 15 分钟，通过 /api/ai/image/<id> 取。
 *
 * 约束：
 *  - id 形如 img_<base36 时间>_<6hex>（与旧缓存 id 同构，前端无需区分）；
 *  - 只在内存，进程退出即丢；总量有上限，超限从最旧开始丢（这里丢的是兜底副本，不是历史原图）。
 */
'use strict';

const crypto = require('crypto');

const DEFAULT_TTL_MS = 15 * 60 * 1000;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_ITEMS = 32;

function newId() {
  return 'img_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
}

/**
 * @param {{ttlMs?:number, maxBytes?:number, maxItems?:number, now?:()=>number}} [opts]
 */
function createAssetMemory(opts) {
  const o = opts || {};
  const ttlMs = Number(o.ttlMs) > 0 ? Number(o.ttlMs) : DEFAULT_TTL_MS;
  const maxBytes = Number(o.maxBytes) > 0 ? Number(o.maxBytes) : DEFAULT_MAX_BYTES;
  const maxItems = Number(o.maxItems) > 0 ? Number(o.maxItems) : DEFAULT_MAX_ITEMS;
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const map = new Map();   // id -> {id, buffer, mime, bytes, expiresAt}

  function totalBytes() {
    let n = 0;
    for (const v of map.values()) n += v.bytes;
    return n;
  }

  function sweep() {
    const t = now();
    for (const [id, v] of map) {
      if (v.expiresAt <= t) map.delete(id);
    }
  }

  function evict() {
    /* 先按过期清，再按最旧丢，直到满足上限 */
    sweep();
    while (map.size > maxItems || totalBytes() > maxBytes) {
      const first = map.keys().next();
      if (first.done) break;
      map.delete(first.value);
    }
  }

  /**
   * 暂存一张图。
   * @param {Buffer} buffer
   * @param {string} mime
   * @param {number} [ttl]
   * @returns {string} 可用于 /api/ai/image/:id 的 id
   */
  function put(buffer, mime, ttl) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('图片为空');
    const t = Number(ttl) > 0 ? Number(ttl) : ttlMs;
    const id = newId();
    map.set(id, {
      id,
      buffer,
      mime: mime === 'image/jpeg' ? 'image/jpeg' : (mime === 'image/webp' ? 'image/webp' : 'image/png'),
      bytes: buffer.length,
      expiresAt: now() + t,
    });
    evict();
    return id;
  }

  /** @returns {{id:string, buffer:Buffer, mime:string}|null} */
  function get(id) {
    const key = String(id == null ? '' : id);
    const v = map.get(key);
    if (!v) return null;
    if (v.expiresAt <= now()) { map.delete(key); return null; }
    return { id: v.id, buffer: v.buffer, mime: v.mime };
  }

  return {
    put,
    get,
    sweep,
    get ttlMs() { return ttlMs; },
    get size() { return map.size; },
    get bytes() { return totalBytes(); },
  };
}

module.exports = { createAssetMemory, DEFAULT_TTL_MS, DEFAULT_MAX_BYTES, DEFAULT_MAX_ITEMS };
