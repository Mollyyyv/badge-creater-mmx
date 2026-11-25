/*!
 * prompt.js — 文生图提示词组装唯一真源（P0-1）
 *
 * 设计依据（2026-11-25 真实探针）：
 *  - 约束前置时主体丢失（云纹/山景）；
 *  - 主体前置 + 禁止外框/文字后一次命中盾牌+五角星+麦穗。
 *
 * 因此顺序固定为：主体 → 风格 → 构图 → 细节 → 禁止。
 * 前端只传用户原文与 detail，不拼任何系统约束。
 */
'use strict';

const PROMPT_LIMITS = Object.freeze({ max: 120, maxTotal: 360 });

const PROVIDERS = new Set(['mock', 'openai', 'doubao']);

const STYLE = '黑白单线线稿，白底黑线，仅轮廓，无填充、无渐变、无阴影、无光影、无透视、无线条纹理；线条连续闭合，适合矢量化为 SVG。';
const COMPOSITION = '单一主体居中，四周留白不少于 8%；不画外框、不画圆形边框、不写字、不画背景装饰。';
const FORBIDDEN = '彩色、上色、渐变、阴影、写实、3D 渲染、纹理、噪点、背景、虚化、透视、填充、复杂笔触、水彩、油画、文字、水印、外框。';

const DETAIL_TEXT = Object.freeze({
  simple: '图案尽量简洁，线条数量少而清晰，只保留主体轮廓与一条内部主结构线。',
  standard: '细节适中，主体结构完整，内部纹样不超过 3 层。',
  rich: '允许较多细节，但每条线须清晰分离，不粘连、不交叉成块。',
});

function fail(msg) {
  const err = new Error(msg);
  err.code = 10002;
  return err;
}

/** trim + 截断；返回 { text, truncated }，不抛错（供前端计数/服务端判超长）。 */
function clampPrompt(input, max = PROMPT_LIMITS.max) {
  const raw = String(input == null ? '' : input).trim();
  const text = raw.length > max ? raw.slice(0, max) : raw;
  return { text, truncated: raw.length > max, originalLength: raw.length };
}

/**
 * 组装发送给上游的完整提示词。
 * @param {'mock'|'openai'|'doubao'} provider
 * @param {{prompt:string, detail?:'simple'|'standard'|'rich'}} opts
 * @returns {string}
 */
function assemblePrompt(provider, opts) {
  if (!PROVIDERS.has(provider)) throw fail('未知模型');
  const o = opts || {};
  const c = clampPrompt(o.prompt);
  if (!c.text) throw fail('请先输入徽章图案描述');
  if (c.truncated) throw fail(`提示词不能超过 ${PROMPT_LIMITS.max} 字`);

  const detailKey = o.detail == null ? 'standard' : String(o.detail);
  const detailText = DETAIL_TEXT[detailKey];
  if (!detailText) throw fail('细节程度取值非法');

  return [
    '【主体】' + c.text,
    '【风格】' + STYLE,
    '【构图】' + COMPOSITION,
    '【细节】' + detailText,
    '【禁止】' + FORBIDDEN,
  ].join('\n');
}

module.exports = { assemblePrompt, clampPrompt, PROMPT_LIMITS, DETAIL_TEXT, PROVIDERS };
