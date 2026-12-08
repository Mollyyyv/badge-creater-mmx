/*!
 * ai-repeat.js — 提示词重复检测（只提示，不删改用户输入、不拦截生成）
 *
 * 背景：系统提示词 v2 已内置风格 / 构图 / 留白 / 线宽 / 黑白色块 / 禁止项 / 画布七类约束，
 * 用户若在 200 字里再写一遍，既浪费字数又会让模型对主体注意力下降。
 *
 * 词典：优先用 /api/ai/status 返回的 prompts.duplicate_groups（真源在 server/ai/prompt.js），
 * 拉取失败时用本文件内置副本兜底（与 01-prompt-system.md §2.4 一致）。
 *
 * 依赖：无
 */
(function () {
  'use strict';
  /* 与仓库其它模块一致的 IIFE + `NS.<name> =` 导出形态：
   * test-code-health 的 C4 要求「每个 js 文件 use strict + 空参 IIFE」，
   * test-boot-diagnostics / checkModules 要求「以 NS.<name> = ... 导出」。
   * 浏览器里 root 是 window；Node 里（部分测试直接 require 本文件）退回 globalThis，
   * 否则会因为 `window is not defined` 让那些测试整体崩掉。 */
  const root = typeof window !== 'undefined' ? window
    : (typeof globalThis !== 'undefined' ? globalThis : {});
  const NS = root.Badge = root.Badge || {};

  /* 与 01 册 §2.4 一致的兜底词典 */
  const FALLBACK_GROUPS = [
    { group: 'style', label: '风格', terms: ['黑白', '线稿', '白底', '单线', '硬边', '纯黑白', '无灰阶', '插画风格'] },
    { group: 'comp', label: '构图与留白', terms: ['居中', '居中构图', '留白', '占画比', '构图居中'] },
    { group: 'line', label: '线宽', terms: ['线宽', '粗线', '细线', '线条粗细', '外轮廓加粗'] },
    { group: 'color', label: '用色', terms: ['上色', '彩色', '黑白两色', '黑块', '填充色'] },
    { group: 'neg', label: '禁止项', terms: ['外框', '圆框', '边框', '文字', '字母', '数字', '水印', '背景', '场景', '底板', '花边'] },
    { group: 'canvas', label: '画布', terms: ['方形', '1:1', '正方形', '画布尺寸', '1024', '2048'] },
  ];

  const GROUP_LABEL = {
    style: '风格', comp: '构图与留白', line: '线宽', color: '用色', neg: '禁止项', canvas: '画布',
  };

  /**
   * 把 status.duplicate_groups 转成内部结构；非法输入回退内置副本。
   * @param {Array<{group:string,label?:string,terms:string[]}>} groups
   */
  function normalizeGroups(groups) {
    if (!Array.isArray(groups) || !groups.length) return FALLBACK_GROUPS;
    const out = [];
    for (const g of groups) {
      if (!g || typeof g.group !== 'string' || !Array.isArray(g.terms)) continue;
      const terms = g.terms.filter(t => typeof t === 'string' && t);
      if (terms.length) out.push({ group: g.group, label: g.label || GROUP_LABEL[g.group] || g.group, terms });
    }
    return out.length ? out : FALLBACK_GROUPS;
  }

  /**
   * 检测输入里重复了哪些「系统已内置」的内容。
   * @param {string} input 用户原文
   * @param {Array} [groups] 词典（status 返回的 duplicate_groups 或 FALLBACK_GROUPS）
   * @returns {{count:number, hits:Array<{group:string,label:string,words:string[]}>, words:string[]}}
   */
  function detect(input, groups) {
    const text = String(input == null ? '' : input);
    const dict = normalizeGroups(groups);
    const hits = [];
    const allWords = [];
    if (!text.trim()) return { count: 0, hits, words: allWords };

    for (const g of dict) {
      const words = [];
      for (const term of g.terms) {
        /* 英文/数字按原样匹配；中文子串匹配即可 */
        if (text.includes(term) && !words.includes(term)) words.push(term);
      }
      if (words.length) {
        hits.push({ group: g.group, label: g.label || GROUP_LABEL[g.group] || g.group, words });
        for (const w of words) if (!allWords.includes(w)) allWords.push(w);
      }
    }
    return { count: allWords.length, hits, words: allWords };
  }

  /**
   * 生成提示条文案（04-frontend-ux.md §4）。
   * 列出命中的词与所在类别，例如：
   * 「外框」「文字」这类内容系统已自动补全（禁止项 2 处），写了也不会被采用，删掉可省字数。
   * @param {{hits:Array, words:string[]}} result detect() 的返回
   * @returns {string} 无需提示时返回 ''
   */
  function hintText(result) {
    if (!result || !result.count) return '';
    const words = result.words.slice(0, 4).map(w => '「' + w + '」').join('');
    const rest = result.words.length > 4 ? '等 ' + result.words.length + ' 处' : '';
    const groups = (result.hits || []).map(h => h.label).join(' / ');
    const where = groups ? '（' + groups + '）' : '';
    return words + rest + ' 这类内容系统已自动补全' + where + '，写了也不会被采用，删掉可省字数。';
  }

  NS.aiRepeat = { detect, hintText, normalizeGroups, FALLBACK_GROUPS };
})();
