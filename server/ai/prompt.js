/*!
 * prompt.js — 文生图提示词组装唯一真源（v2）
 *
 * 设计依据：
 *  - 2026-11-25 探针：约束前置时主体丢失（云纹/山景）；主体前置一次命中。故顺序固定为
 *    主体 → 风格 → 构图 → 线条 → 用色 → 细节 → 禁止 →（可选）偏好。
 *  - 2026-12-07 提示词体系方案（plan/2026-12-07_文生图提示词体系与多图审美学习方案/01-prompt-system.md）：
 *    按《画面约束提示词.md》把可量化约束全部写进文本（占画比 / 四边留白 / 三级线宽 / 黑块 ≤15% 等），
 *    文案逐字锁定在该文档 §2.2，改文案必须同步文档。
 *
 * 前端只传用户原文、detail、variant、groupId，不拼任何系统约束。
 * 环境变量 AI_PROMPT_VERSION=v1 可回退旧版五段式（事故兜底，见方案 R1）。
 */
'use strict';

/** 用户原文上限 200（2026-12-08 主控拍板）；组装后总长上限 1000。 */
const PROMPT_LIMITS = Object.freeze({ max: 200, maxTotal: 1000 });

const PROMPT_VERSION = 'v2';

const DETAIL_KEYS = Object.freeze(['simple', 'standard', 'rich']);

const SEGMENTS = Object.freeze({
  SUBJECT: '主体',
  STYLE: '风格',
  COMPOSITION: '构图',
  LINE: '线条',
  COLOR: '用色',
  DETAIL: '细节',
  FORBIDDEN: '禁止',
  PREFERENCE: '偏好',
});

/* ---------- v2 逐字文案（01-prompt-system.md §2.2） ---------- */
const STYLE_V2 = '黑白硬边线稿，徽章图案设计稿而非艺术插画：全图只有纯黑 #000000 与纯白 #FFFFFF 两色，硬边，无任何灰阶过渡；输出可描边、可矢量化、可后期叠材质的平面画稿。';

const COMPOSITION_V2 = '1:1 方形画布，单一主体，主体几何中心与画布中心重合，误差不超过画布边长 2%；主体占画面 60%–70%（七成左右），四边留白均匀且每边不少于画面边长 4%；不画背景、不画场景、不画外框、不画圆框、不画装饰花边、不画底板；装饰件（星形、叶片、枝穗、光点）只环绕主体，不压盖主体关键轮廓、不穿插穿过主体，前后遮挡关系一眼可辨；主体平稳居中，倾斜只作微调。';

const LINE_V2 = '线条边缘锐利干净，无毛边、无断口、无手绘抖动、无噪点，全部为可一笔描出的闭合或连续路径；外轮廓线略粗（约画面边长 1.8%–2.2%），内部结构线较细（约 0.9%–1.3%），最细处不低于画面边长 0.4%；同一层级线条粗细统一；区分状态的关键结构线（翻页弧、开合口、斩击弧、断口）明显加粗，一眼可辨。';

const COLOR_V2 = '主体内部保持大面积纯白，只用黑线勾形；纯黑色块仅用于背面、凹面、遮挡阴影和实心小圆点，黑色块总面积不超过主体的 15%；不使用灰色、灰阶、渐变、半透明、网点或排线来表现体积，体积与阴影只用黑色单线表达；状态差异靠结构（开合、比例、完整度、动作线）表达，不靠明暗。';

/* 文字/字母/数字/符号 为硬禁止（2026-12-08 主控拍板：禁止生成文字，不提供开关）。 */
const FORBIDDEN_V2 = '禁止：灰色、灰阶过渡、渐变、半透明、柔和阴影、投影、浮雕、内发光、外发光、半调网点、纸张纹理、写实光影、材质质感（金属/珐琅/玻璃）、彩色、文字、字母、数字、符号、水印、签名、背景、场景道具、外框、圆框、装饰花边、封闭轮廓、手绘抖动、噪点、厚涂笔触、剪影版画、填充排线、斜线阴影、细节过密。';

/* 英文对照：导出备用（未来接 SD / MJ 类 API 或用户复制），当前不随请求发送。 */
const NEGATIVE_EN = 'grayscale, gray tone, gradient, semi-transparent, soft shadow, drop shadow, emboss, inner glow, outer glow, halftone dots, paper texture, realistic lighting, material texture, color, text, letters, numbers, symbols, watermark, signature, background, scene props, border, circular frame, closed outline, hand-drawn wobble, noise, painterly strokes, solid silhouette, hatching fill, diagonal shading, over-detailed';

const PREFERENCE_HEADER = '用户历史选择倾向（只调上述细节风格，不覆盖前面的硬约束）：';

const DETAIL_TEXT = Object.freeze({
  simple: '图案尽量简洁：只保留主体外轮廓与至多 3 条内部主结构线，不画次要装饰，细节层级不超过 2 层，缩到 96px 仍能一眼认出主体。',
  standard: '细节适中：主体结构完整可读，内部纹样不超过 3 层，相邻线条之间留白不小于线宽，不粘连、不交叉成块。',
  rich: '允许较多细节：每条线必须清晰分离、独立可描摹，细节不得交织成实心色块，缩到 96px 时主体轮廓仍完整可辨。',
});

/* ---------- 兼容 v1（AI_PROMPT_VERSION=v1 时使用，2026-11-25 五段式） ---------- */
const STYLE_V1 = '黑白单线线稿，白底黑线，仅轮廓，无填充、无渐变、无阴影、无光影、无透视、无线条纹理；线条连续闭合，适合矢量化为 SVG。';
const COMPOSITION_V1 = '单一主体居中，四周留白不少于 8%；不画外框、不画圆形边框、不写字、不画背景装饰。';
const FORBIDDEN_V1 = '彩色、上色、渐变、阴影、写实、3D 渲染、纹理、噪点、背景、虚化、透视、填充、复杂笔触、水彩、油画、文字、水印、外框。';

/* ---------- 变体补丁注入段映射（roles.md §2.1 冻结） ---------- */
const VARIANT_SEGMENT = Object.freeze({
  composition: SEGMENTS.COMPOSITION,
  line: SEGMENTS.LINE,
  scale: SEGMENTS.COMPOSITION,
  ornament: SEGMENTS.DETAIL,
  view: SEGMENTS.COMPOSITION,
  margin: SEGMENTS.COMPOSITION,
});

/* ---------- 重复检测词典（01-prompt-system.md §2.4） ---------- */
const DUPLICATE_GROUPS = Object.freeze([
  { group: 'style', label: '风格', terms: ['黑白', '线稿', '白底', '单线', '硬边', '纯黑白', '无灰阶', '插画风格'] },
  { group: 'comp', label: '构图与留白', terms: ['居中', '居中构图', '留白', '占画比', '构图居中'] },
  { group: 'line', label: '线宽', terms: ['线宽', '粗线', '细线', '线条粗细', '外轮廓加粗'] },
  { group: 'color', label: '用色', terms: ['上色', '彩色', '黑白两色', '黑块', '填充色'] },
  { group: 'neg', label: '禁止项', terms: ['外框', '圆框', '边框', '文字', '字母', '数字', '水印', '背景', '场景', '底板', '花边'] },
  { group: 'canvas', label: '画布', terms: ['方形', '1:1', '正方形', '画布尺寸', '1024', '2048'] },
]);

/** 扁平词典：[{ term, group }]，供前端 / status 使用。 */
const DUPLICATE_TERMS = Object.freeze(
  DUPLICATE_GROUPS.reduce((acc, g) => {
    for (const t of g.terms) acc.push(Object.freeze({ term: t, group: g.group }));
    return acc;
  }, [])
);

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

function currentVersion() {
  return String(process.env.AI_PROMPT_VERSION || '').toLowerCase() === 'v1' ? 'v1' : PROMPT_VERSION;
}

/**
 * 拼一段：`【段名】正文`。
 * @param {string} name
 * @param {string} body
 */
function seg(name, body) {
  return '【' + name + '】' + body;
}

/**
 * 把变体补丁追加到目标段。
 * @param {string[]} parts 已拼好的段落数组
 * @param {string} target 段名（如 '构图'）
 * @param {string} patch 补丁文本
 */
function appendPatch(parts, target, patch) {
  const p = String(patch || '').trim();
  if (!p) return;
  const head = '【' + target + '】';
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].startsWith(head)) {
      const body = parts[i].slice(head.length);
      const glue = /[；。]$/.test(body) ? '' : '；';
      parts[i] = head + body + glue + p;
      return;
    }
  }
  /* 目标段不存在（理论上不会发生）：忽略补丁而不是抛出，保证出图 */
}

/**
 * 解析 variant → [{targetSegment, patch}]。
 * 兼容 variant 为空 / axes 为空 / 未知轴。
 * @param {{axes?:Array<{axis:string,bias:string}>, promptPatch?:string}} variant
 */
function variantPatches(variant) {
  if (!variant) return [];
  const patch = String(variant.promptPatch || '').trim();
  if (!patch) return [];
  const axes = Array.isArray(variant.axes) ? variant.axes : [];
  const targets = [];
  for (const a of axes) {
    const t = a && VARIANT_SEGMENT[a.axis];
    if (t && !targets.includes(t)) targets.push(t);
  }
  if (!targets.length) return [];
  return targets.map(t => ({ target: t, patch }));
}

/**
 * v2 组装。
 * @param {{prompt:string, detail?:'simple'|'standard'|'rich', variant?:object, prefsApplied?:Array<{axis:string,bias:string}>, prefPhrases?:string[]}} opts
 * @returns {string}
 */
function assemblePromptV2(opts) {
  const o = opts || {};
  const c = clampPrompt(o.prompt, PROMPT_LIMITS.max);
  if (!c.text) throw fail('请先输入徽章图案描述');
  if (c.truncated) throw fail(`提示词不能超过 ${PROMPT_LIMITS.max} 字`);

  const detailKey = o.detail == null ? 'standard' : String(o.detail);
  const detailText = DETAIL_TEXT[detailKey];
  if (!detailText) throw fail('细节程度取值非法');

  const parts = [
    seg(SEGMENTS.SUBJECT, c.text),
    seg(SEGMENTS.STYLE, STYLE_V2),
    seg(SEGMENTS.COMPOSITION, COMPOSITION_V2),
    seg(SEGMENTS.LINE, LINE_V2),
    seg(SEGMENTS.COLOR, COLOR_V2),
    seg(SEGMENTS.DETAIL, detailText),
    seg(SEGMENTS.FORBIDDEN, FORBIDDEN_V2),
  ];

  for (const p of variantPatches(o.variant)) appendPatch(parts, p.target, p.patch);

  const phrases = Array.isArray(o.prefPhrases) ? o.prefPhrases.filter(Boolean).slice(0, 2) : [];
  if (phrases.length) parts.push(seg(SEGMENTS.PREFERENCE, PREFERENCE_HEADER + phrases.join('、') + '。'));

  const out = parts.join('\n');
  if (out.length > PROMPT_LIMITS.maxTotal) throw fail('描述过长，请精简后再试');
  return out;
}

/**
 * v1（2026-11-25 五段式）——仅作事故回退，新功能不依赖。
 * @param {string} subject
 * @param {string} detailText
 */
function assemblePromptV1(subject, detailText) {
  return [
    seg(SEGMENTS.SUBJECT, subject),
    seg(SEGMENTS.STYLE, STYLE_V1),
    seg(SEGMENTS.COMPOSITION, COMPOSITION_V1),
    seg(SEGMENTS.DETAIL, detailText),
    seg(SEGMENTS.FORBIDDEN, FORBIDDEN_V1),
  ].join('\n');
}

/**
 * 兼容旧签名：assemblePrompt(provider, {prompt, detail, variant, prefsApplied, prefPhrases})。
 * @param {'mock'|'openai'|'doubao'} provider
 * @param {object} opts
 * @returns {string}
 */
function assemblePrompt(provider, opts) {
  const o = opts || {};
  if (currentVersion() === 'v1') {
    const c = clampPrompt(o.prompt, PROMPT_LIMITS.max);
    if (!c.text) throw fail('请先输入徽章图案描述');
    if (c.truncated) throw fail(`提示词不能超过 ${PROMPT_LIMITS.max} 字`);
    const detailText = DETAIL_TEXT[o.detail == null ? 'standard' : String(o.detail)];
    if (!detailText) throw fail('细节程度取值非法');
    return assemblePromptV1(c.text, detailText);
  }
  return assemblePromptV2(o);
}

module.exports = {
  /* 组装 */
  assemblePrompt,
  assemblePromptV2,
  clampPrompt,
  currentVersion,
  /* 常量 */
  PROMPT_LIMITS,
  PROMPT_VERSION,
  DETAIL_KEYS,
  DETAIL_TEXT,
  SEGMENTS,
  VARIANT_SEGMENT,
  DUPLICATE_GROUPS,
  DUPLICATE_TERMS,
  NEGATIVE_EN,
  PREFERENCE_HEADER,
  /* 文案（测试用） */
  STYLE_V2,
  COMPOSITION_V2,
  LINE_V2,
  COLOR_V2,
  FORBIDDEN_V2,
};
