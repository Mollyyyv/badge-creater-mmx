/*!
 * history.js — 生成历史投影 / 提示词溯源（P2，纯函数）
 *
 * 设计（spec-03 §2.2 / §3.1）：
 *  - buildPromptMeta：把「为什么发的是这段提示词」的组装输入做成可追溯快照；
 *  - duplicateTermsOf：用户原文实际命中的 DUPLICATE_TERMS（与前端 js/ai-repeat.js 同口径）；
 *  - toFeedItem / toLegacyResult：数据库行 → 历史列表 / 旧 /api/ai/results 投影；
 *  - compatImageId / assetIdFromCompat：新 assets id（ast_）与旧前端 img_ id 的确定性映射。
 *
 * 本文件不读写数据库、不读时钟，便于单测与在 server.js 里复用。
 */
'use strict';

const { DUPLICATE_TERMS, PROMPT_VERSION } = require('./prompt');

const MAX_USER_PROMPT = 200;

function clone(v) {
  try { return JSON.parse(JSON.stringify(v == null ? null : v)); } catch (e) { return null; }
}

function str(v) {
  return v == null ? '' : String(v);
}

/** 用户原文实际命中的重复词（按 DUPLICATE_TERMS 顺序，与前端 detect().words 一致） */
function duplicateTermsOf(prompt) {
  const text = str(prompt);
  if (!text) return [];
  return DUPLICATE_TERMS.filter(t => t && t.term && text.includes(t.term)).map(t => t.term);
}

/**
 * 组装 prompt_meta_json（spec-03 §2.2）。
 * @param {{payload?:object, prefsSummary?:object, variant?:object|null,
 *          duplicates?:string[], batch?:number, variantIndex?:number,
 *          detail?:string, truncated?:boolean, promptVersion?:string}} input
 */
function buildPromptMeta(input) {
  const o = input || {};
  const payload = o.payload && typeof o.payload === 'object' ? o.payload : {};
  const prefs = o.prefsSummary && typeof o.prefsSummary === 'object' ? o.prefsSummary : {};
  const variant = o.variant && typeof o.variant === 'object' ? o.variant : null;
  const batch = Number.isFinite(Number(o.batch)) ? Math.trunc(Number(o.batch)) : 1;
  const variantIndex = Number.isFinite(Number(o.variantIndex)) ? Math.trunc(Number(o.variantIndex)) : 0;
  const dup = Array.isArray(o.duplicates)
    ? o.duplicates.filter(d => typeof d === 'string' && d)
    : duplicateTermsOf(payload.prompt);
  return {
    promptVersion: str(o.promptVersion) || PROMPT_VERSION,
    detail: str(o.detail != null ? o.detail : payload.detail) || 'standard',
    prefsApplied: clone(Array.isArray(prefs.applied) ? prefs.applied : []) || [],
    prefsSnapshot: clone(prefs) || {},
    variantPatch: variant ? str(variant.promptPatch) : '',
    duplicateTerms: dup.slice(),
    batch,
    variantIndex,
    truncated: !!o.truncated,
  };
}

/** 新 assets id（ast_xxx_hex）→ 旧前端兼容 id（img_xxx_hex）；非 ast_ 原样返回 */
function compatImageId(assetId) {
  const s = str(assetId);
  if (/^ast_[a-z0-9]+_[a-z0-9]{6}$/.test(s)) return 'img_' + s.slice(4);
  if (/^img_[a-z0-9]+_[a-z0-9]{6}$/.test(s)) return s;
  return '';
}

/** 旧兼容 id（img_xxx_hex）→ assets id（ast_xxx_hex）；ast_ 原样返回；其它返回 '' */
function assetIdFromCompat(imageId) {
  const s = str(imageId);
  if (/^ast_[a-z0-9]+_[a-z0-9]{6}$/.test(s)) return s;
  if (/^img_[a-z0-9]+_[a-z0-9]{6}$/.test(s)) return 'ast_' + s.slice(4);
  return '';
}

/**
 * 数据库 GenerationRecord → 历史列表 item（含前后端都需要的兼容别名）。
 * @param {object} gen repo.getGeneration / listGenerations 的行投影
 * @param {object|null} [asset]
 */
function toFeedItem(gen, asset) {
  const g = gen || {};
  const a = asset || g.asset || null;
  const assetId = str(g.assetId);
  const imageId = compatImageId(assetId);
  const meta = g.promptMeta && typeof g.promptMeta === 'object' ? g.promptMeta : {};
  return {
    /* 新契约 */
    id: g.id,
    generation_id: g.id,
    invocation_id: str(g.invocationId),
    asset_id: assetId,
    image_id: imageId,
    workspace_id: str(g.workspaceId),
    project_id: g.projectId == null ? null : g.projectId,
    group_id: str(g.groupId),
    user_prompt: str(g.userPrompt),
    prompt_used: str(g.promptUsed),
    prompt_meta: meta,
    variant_id: str(g.variantId),
    variant_label: str(g.variantLabel),
    axes: Array.isArray(g.axes) ? g.axes : [],
    provider: str(g.provider),
    model: str(g.model),
    size: str(g.size),
    detail: str(meta.detail) || 'standard',
    is_preferred: !!g.isPreferred,
    is_valid: g.isValid == null ? null : !!g.isValid,
    color_ratio: Number(g.colorRatio) || 0,
    note: str(g.note),
    width: Number(g.width) || 0,
    height: Number(g.height) || 0,
    mime: a && a.mime ? a.mime : '',
    bytes: a ? Number(a.bytes) || 0 : 0,
    file_state: a && a.fileState ? a.fileState : '',
    img_url: assetId ? '/api/assets/' + assetId : '',
    thumb_url: a && a.thumbUri ? a.thumbUri : null,
    hidden: !!g.hidden,
    created_at: str(g.createdAt),
    /* 前端旧卡片直接读的别名（保持 ai.results 结构不变） */
    prompt: str(g.userPrompt),
    preferred: !!g.isPreferred,
  };
}

/** 数据库行 → 旧 /api/ai/results 的 meta 形状（字段只增不改） */
function toLegacyResult(gen, asset) {
  const f = toFeedItem(gen, asset);
  return {
    id: f.image_id || f.generation_id,
    img_url: f.asset_id ? '/api/assets/' + f.asset_id : '',
    mime: f.mime,
    bytes: f.bytes,
    width: f.width,
    height: f.height,
    is_valid: f.is_valid,
    color_ratio: f.color_ratio,
    note: f.note,
    prompt: f.user_prompt,
    prompt_used: f.prompt_used,
    group_id: f.group_id,
    variant_id: f.variant_id,
    variant_label: f.variant_label,
    axes: f.axes,
    preferred: f.preferred,
    provider: f.provider,
    model: f.model,
    size: f.size,
    detail: f.detail,
    created_at: f.created_at,
    /* P2 新增（只增不改） */
    generation_id: f.generation_id,
    asset_id: f.asset_id,
    thumb_url: f.thumb_url,
    hidden: f.hidden,
    prompt_meta: f.prompt_meta,
  };
}

module.exports = {
  MAX_USER_PROMPT,
  duplicateTermsOf,
  buildPromptMeta,
  compatImageId,
  assetIdFromCompat,
  toFeedItem,
  toLegacyResult,
};
