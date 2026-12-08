/*!
 * store.js — AI 结果图片磁盘缓存（P1-1）
 *
 * @deprecated 2026-12-08 起降级为**只读兼容层**，不再是 AI 图片的写路径：
 *  - 写：原图由 `repo.putAsset()` 写入永久素材库 `assets`（文件在 `server/data/images/`），
 *    读取走 `GET /api/assets/:id`；`save()` 已无生产调用方，仅 `test-ai-store.cjs` 用它守护兼容层。
 *  - 读：只保留给旧 `legacy-cache-archive/`（原 `.cache/ai`）里的 `img_*` 记录做兼容读取
 *    （`resolveAiImage` 的第三级回退）、`/api/ai/prefer` 的旧 id 分支与 `/api/ai/results` 旧数据源；
 *    `cleanup()` 不再有任何生产调用方（旧图归档后只读，不按 TTL 淘汰）。
 *  - 新代码请使用 `repo.putAsset` / `assets` + `/api/assets/:id`，不要调用本模块。导出签名保持不变。
 *
 * 设计（历史）：
 *  - 图片 + sidecar JSON 曾落在 server/.cache/ai/；**2026-12-08 收尾后**该目录已归档到
 *    `<数据根>/legacy-cache-archive/`，server.js 用 `createStore({ dir })` 显式指向，
 *    `DEFAULT_DIR`（server/.cache/ai）只剩脚本/测试会用到，正常启动不会再创建；
 *  - TTL 默认 24h（AI_CACHE_TTL_H），上限 200 张 / 256MB，按 created_at 从旧到新淘汰；
 *    `cleanup()` 已无生产调用方（旧图不再按 TTL 淘汰）；
 *  - id 为 img_<base36 时间>_<6 位随机>，重启不冲突；
 *  - 读路径只接受 id 白名单，防路径穿越。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ID_RE = /^img_[a-z0-9]+_[a-z0-9]{6}$/;
const DEFAULT_DIR = path.resolve(__dirname, '..', '.cache', 'ai');
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

function createStore(opts) {
  const o = opts || {};
  const dir = path.resolve(o.dir || process.env.AI_CACHE_DIR || DEFAULT_DIR);
  const ttlHours = Number(o.ttlHours != null ? o.ttlHours : (process.env.AI_CACHE_TTL_H || 24));
  const maxFiles = Number(o.maxFiles || 200);
  const maxBytes = Number(o.maxBytes || 256 * 1024 * 1024);
  fs.mkdirSync(dir, { recursive: true });

  const extFor = mime => (mime === 'image/jpeg' ? '.jpg' : '.png');
  const recordPath = id => path.join(dir, id + '.json');
  const imagePath = (id, ext) => path.join(dir, id + ext);
  const safeJoin = p => {
    const full = path.resolve(p);
    return full.startsWith(dir + path.sep) ? full : null;
  };

  function newId() {
    return 'img_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
  }

  function publicMeta(rec) {
    return {
      id: rec.id,
      img_url: '/api/ai/image/' + rec.id,
      mime: rec.mime,
      bytes: rec.bytes,
      width: rec.width,
      height: rec.height,
      is_valid: rec.is_valid,
      color_ratio: rec.color_ratio,
      note: rec.note,
      prompt: rec.prompt,
      prompt_used: rec.prompt_used || '',
      /* 变体与分组（2026-12-07 多图方案）；旧 sidecar 缺字段时回空，前端据此降级 */
      group_id: rec.group_id || '',
      variant_id: rec.variant_id || '',
      variant_label: rec.variant_label || '',
      axes: Array.isArray(rec.axes) ? rec.axes : [],
      preferred: !!rec.preferred,
      provider: rec.provider,
      model: rec.model,
      size: rec.size,
      detail: rec.detail,
      created_at: rec.created_at,
    };
  }

  function readRecord(id) {
    if (!ID_RE.test(String(id || ''))) return null;
    try {
      const txt = fs.readFileSync(recordPath(id), 'utf8');
      const rec = JSON.parse(txt);
      if (!rec || rec.id !== id) return null;
      return rec;
    } catch (e) {
      return null;
    }
  }

  function unlinkSafe(file) {
    try { fs.unlinkSync(file); } catch (e) { /* ENOENT 忽略 */ }
  }

  function removeRecord(rec) {
    unlinkSafe(imagePath(rec.id, path.extname(rec.file || ('x' + extFor(rec.mime)))));
    unlinkSafe(recordPath(rec.id));
  }

  function allRecords() {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return []; }
    const out = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const rec = readRecord(name.slice(0, -5));
      if (rec) out.push(rec);
    }
    return out;
  }

  function cleanup(now) {
    const nowMs = now == null ? Date.now() : Number(now);
    const ttlMs = ttlHours * 3600 * 1000;
    const recs = allRecords().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    let removed = 0;
    let bytes = recs.reduce((s, r) => s + (Number(r.bytes) || 0), 0);
    let count = recs.length;
    for (const rec of recs) {
      const age = nowMs - Date.parse(rec.created_at);
      const expired = !(age >= 0) ? false : age > ttlMs;
      const overLimit = count > maxFiles || bytes > maxBytes;
      if (!expired && !overLimit) continue;
      removeRecord(rec);
      count--;
      bytes -= Number(rec.bytes) || 0;
      removed++;
      if (!expired && !(count > maxFiles || bytes > maxBytes)) break;
    }
    return { removed, count, bytes };
  }

  /**
   * @deprecated 仅测试（test-ai-store.cjs）还在调用；生产写路径已改 `repo.putAsset`。
   * 保留是为了验证兼容层行为（TTL / LRU / 路径穿越），请勿在新代码里使用。
   */
  function save(input) {
    const i = input || {};
    const buffer = i.buffer;
    const mime = i.mime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('图片为空');
    if (buffer.length > MAX_IMAGE_BYTES) throw new Error('图片超过 20MB');
    const m = i.meta || {};

    const id = newId();
    const ext = extFor(mime);
    const target = safeJoin(imagePath(id, ext));
    if (!target) throw new Error('缓存路径非法');

    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, buffer);
    fs.renameSync(tmp, target);

    const rec = {
      id,
      file: id + ext,
      mime,
      bytes: buffer.length,
      width: Number(m.width) || 0,
      height: Number(m.height) || 0,
      created_at: new Date().toISOString(),
      provider: m.provider || '',
      model: m.model || '',
      prompt: m.prompt || '',
      prompt_used: m.prompt_used || '',
      size: m.size || '',
      detail: m.detail || 'standard',
      group_id: m.group_id || '',
      variant_id: m.variant_id || '',
      variant_label: m.variant_label || '',
      axes: Array.isArray(m.axes) ? m.axes : [],
      preferred: !!m.preferred,
      is_valid: m.is_valid == null ? null : !!m.is_valid,
      color_ratio: Number(m.color_ratio) || 0,
      note: m.note || '',
    };

    try {
      fs.writeFileSync(recordPath(id), JSON.stringify(rec));
    } catch (e) {
      unlinkSafe(target);
      throw e;
    }

    cleanup();
    return publicMeta(rec);
  }

  function get(id) {
    const rec = readRecord(id);
    if (!rec) return null;
    const ext = path.extname(rec.file || ('x' + extFor(rec.mime)));
    const file = safeJoin(imagePath(rec.id, ext));
    if (!file) return null;
    try {
      return { buffer: fs.readFileSync(file), mime: rec.mime, record: rec };
    } catch (e) {
      return null;
    }
  }

  function list(limit) {
    const n = Math.max(1, Math.min(50, Number(limit) || 20));
    return allRecords()
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, n)
      .map(publicMeta);
  }

  /* 只允许白名单字段更新（优先标记 / 备注），其余字段忽略；返回更新后的 publicMeta 或 null */
  const PATCHABLE = new Set(['preferred', 'note']);

  function patch(id, fields) {
    const rec = readRecord(id);
    if (!rec) return null;
    const f = fields || {};
    let changed = false;
    for (const k of Object.keys(f)) {
      if (!PATCHABLE.has(k)) continue;
      if (k === 'preferred') {
        const v = !!f[k];
        if (rec.preferred !== v) { rec.preferred = v; changed = true; }
      } else if (k === 'note') {
        const v = String(f[k] == null ? '' : f[k]);
        if (rec.note !== v) { rec.note = v; changed = true; }
      }
    }
    if (changed) {
      const target = recordPath(id);
      const tmp = target + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(rec));
      fs.renameSync(tmp, target);
    }
    return publicMeta(rec);
  }

  return { save, get, list, patch, cleanup, dir, ttlHours, maxFiles, maxBytes };
}

module.exports = { createStore, ID_RE, DEFAULT_DIR, MAX_IMAGE_BYTES };
