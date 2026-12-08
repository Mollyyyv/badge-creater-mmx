/*!
 * ids.js — 数据库实体 id 生成与校验（P0-1）
 *
 * 格式：<prefix>_<base36 时间>_<6 位 [a-z0-9]>
 * 与 server/ai/store.js:36、server/ai/prefs.js:68 同风格；前缀白名单见 ID_RE。
 */
'use strict';

const crypto = require('crypto');

/** 规格 §3.6 的唯一 id 白名单：不匹配直接 404，不拼路径 */
const ID_RE = /^(prj|snp|ast|pat|gen|inv|grp)_[a-z0-9]+_[a-z0-9]{6}$/;

const PREFIXES = ['prj', 'snp', 'ast', 'pat', 'gen', 'inv', 'grp'];

/**
 * 生成实体 id。
 * @param {string} prefix 前缀（prj/snp/ast/pat/gen/inv/grp）
 * @returns {string}
 */
function newId(prefix) {
  const p = String(prefix || '');
  if (PREFIXES.indexOf(p) < 0) throw new Error('非法 id 前缀：' + JSON.stringify(prefix));
  return p + '_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
}

module.exports = { newId, ID_RE, PREFIXES };
