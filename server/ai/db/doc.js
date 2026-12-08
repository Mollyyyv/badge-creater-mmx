/*!
 * doc.js — 快照文档的 Node 侧最小版（P0-2，规格 02 册 §2.4）
 *
 * 本卡只提供仓储层需要的两个纯函数：
 *   summarize(doc)        → SnapshotSummary（列表展示用摘要，写入 snapshots.summary_json）
 *   docHash(json)         → sha256 hex（写入 snapshots.doc_hash）
 *
 * upgradeDoc / createEmptyDoc / collectAssets / normalizeFillColor 由 P0-4 在
 * js/snapshot-doc.js（UMD 双端）落地后，把本文件改成 require 那份同源文件；本卡不实现。
 */
'use strict';

const crypto = require('crypto');

/** 摘要里数值字段的类型兜底：非有限数一律 0 */
function num(v) {
  return typeof v === 'number' && isFinite(v) ? v : 0;
}

/** 安全取对象子字段 */
function obj(v) {
  return v && typeof v === 'object' ? v : null;
}

/**
 * 快照摘要（一次 O(n) 扫描，n = 图案数 ≤ 20）。
 * @param {object|null|undefined} doc SnapshotDocV2（宽容：缺字段按空值处理）
 * @returns {{materialKey:string, baseShape:string, clipMode:string,
 *            patternCount:number, textCount:number, boxCount:number, sizeBytes:number}}
 */
function summarize(doc) {
  const d = obj(doc) || {};
  const mat = obj(d.mat) || {};
  const base = obj(d.base) || {};
  const patterns = Array.isArray(d.patterns) ? d.patterns : [];
  const textLayers = Array.isArray(d.textLayers) ? d.textLayers : [];
  let boxCount = 0;
  for (const layer of textLayers) {
    const l = obj(layer);
    const boxes = l && Array.isArray(l.boxes) ? l.boxes : [];
    boxCount += boxes.length;
  }
  let sizeBytes = 0;
  try {
    sizeBytes = Buffer.byteLength(JSON.stringify(d), 'utf8');
  } catch (e) {
    sizeBytes = 0;
  }
  return {
    materialKey: typeof mat.key === 'string' ? mat.key : '',
    baseShape: base.enabled ? (typeof base.shape === 'string' ? base.shape : '') : 'off',
    clipMode: typeof d.clipMode === 'string' ? d.clipMode : 'none',
    patternCount: num(patterns.length),
    textCount: num(textLayers.length),
    boxCount: num(boxCount),
    sizeBytes,
  };
}

/**
 * sha256(doc_json)。入参应为写入 snapshots.doc_json 的同一串（JSON.stringify 的结果），
 * 调两次得到同一 hash 是本仓储层「同 doc_hash 幂等」的基础。
 * @param {string} docJson
 * @returns {string} 64 位小写 hex
 */
function docHash(docJson) {
  if (typeof docJson !== 'string') {
    throw Object.assign(new Error('doc_json 必须是字符串'), { code: 10002, msg: 'doc_json 必须是字符串', http: 400 });
  }
  return crypto.createHash('sha256').update(docJson, 'utf8').digest('hex');
}

module.exports = { summarize, docHash };
