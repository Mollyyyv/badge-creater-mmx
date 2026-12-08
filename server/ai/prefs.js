/*!
 * prefs.js — 审美画像（选择 → 轴得分 → 摘要）
 *
 * 设计（plan/2026-12-07_文生图提示词体系与多图审美学习方案/03-preference-learning.md）：
 *  - 用户点一次「设为最满意」= 一个选择事件：选中图各轴 +1，同组未选中图各轴 −0.5（仅同轴不同档才扣）；
 *  - 置信度 = max(0, counts[bias]) / n；n ≥ 2 且置信度 ≥ 0.6 才「可应用」（applied）；
 *  - 落盘 <数据根>/runtime/prefs.json（数据根 = WB_DATA_DIR，默认 server/data；AI_PREFS_FILE 可覆盖），
 *    tmp + rename 原子写；损坏则备份 .bak 并重置空白像；
 *  - 只影响提示词文本（【偏好】段与变体排序），不影响任何渲染 / 材质参数。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const POS = 1.0;        // 正样本权重
const NEG = 0.5;        // 弱负样本权重
const MIN_N = 2;        // 最少正样本次数
const MIN_CONF = 0.6;   // 最低置信度
const MAX_EVENTS = 50;  // 事件 FIFO 上限
const VERSION = 1;

/* 数据根内运行状态（2026-12-08 收尾）：画像跟着 WB_DATA_DIR 走，不再写 server/.prefs.json */
const DATA_DIR = process.env.WB_DATA_DIR
  ? path.resolve(process.env.WB_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const DEFAULT_FILE = path.join(DATA_DIR, 'runtime', 'prefs.json');

const AXIS_ORDER = ['composition', 'line', 'scale', 'ornament', 'view', 'margin'];
const AXIS_LABEL = {
  composition: '构图',
  line: '线条',
  scale: '主体比例',
  ornament: '装饰密度',
  view: '视角',
  margin: '留白侧重',
};
const LEVEL_LABEL = {
  'composition-centered': '均衡居中',
  'composition-symmetric': '对称正面',
  'composition-dynamic': '稳中带动感',
  'line-uniform': '全线统一粗细',
  'line-bold': '外轮廓更粗',
  'line-fine': '线条更细更轻盈',
  'scale-medium': '主体适中',
  'scale-large': '主体更大',
  'scale-small': '主体偏小',
  'ornament-echo': '少量同主题装饰',
  'ornament-none': '不加任何装饰',
  'ornament-rich': '对称装饰环绕',
  'view-front': '正视角',
  'view-slight': '轻微侧视',
  'view-diagonal': '对角构图',
  'margin-even': '留白均匀',
  'margin-more': '留白更多',
};
/* 中性档与 variants.js 一致：选中它们不产生画像信号 */
const NEUTRAL = new Set(['composition-centered', 'line-uniform', 'scale-medium', 'ornament-echo', 'view-front', 'margin-even']);

function round2(v) {
  return Math.round((Number(v) || 0) * 100) / 100;
}

function emptyFile() {
  return { version: VERSION, updated_at: new Date(0).toISOString(), axes: {}, events: [] };
}

function isNeutral(axis, bias) {
  return NEUTRAL.has(axis + '-' + bias);
}

function newId(prefix) {
  return prefix + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
}

/**
 * @param {{file?:string, now?:()=>number}} [opts]
 */
function createPrefs(opts) {
  const o = opts || {};
  const file = path.resolve(o.file || process.env.AI_PREFS_FILE || DEFAULT_FILE);
  const now = o.now || (() => Date.now());
  /* 旁路归档回调（spec-01 §4：prefs_events 只追加，不参与画像计算；失败不影响主流程） */
  const onEvent = typeof o.onEvent === 'function' ? o.onEvent : null;

  function emit(ev) {
    if (!onEvent) return;
    try { onEvent(ev); } catch (e) { console.warn('[prefs] 事件归档失败（忽略）：' + (e && e.message)); }
  }

  let state = emptyFile();
  let recovered = false;

  /* ---------- 读写 ---------- */
  function sanitizeAxes(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const axis of AXIS_ORDER) {
      const st = raw[axis];
      if (!st || typeof st !== 'object') continue;
      const counts = {};
      const src = st.counts && typeof st.counts === 'object' ? st.counts : {};
      for (const k of Object.keys(src)) {
        const v = Number(src[k]);
        if (Number.isFinite(v) && v !== 0) counts[k] = round2(v);   // 仅负分的档位也要保留
      }
      const n = Math.max(0, Math.trunc(Number(st.n) || 0));
      if (!n && !Object.keys(counts).length) continue;
      out[axis] = { bias: typeof st.bias === 'string' && st.bias ? st.bias : null, counts, n };
    }
    return out;
  }

  function sanitizeEvents(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(e => e && typeof e === 'object' && e.id && e.image_id)
      .slice(-MAX_EVENTS)
      .map(e => ({
        id: String(e.id),
        group_id: String(e.group_id || ''),
        image_id: String(e.image_id),
        chosen_variant: String(e.chosen_variant || ''),
        rejected_variants: Array.isArray(e.rejected_variants) ? e.rejected_variants.map(String) : [],
        axes: Array.isArray(e.axes)
          ? e.axes.filter(a => a && a.axis && a.bias).map(a => ({ axis: String(a.axis), bias: String(a.bias) }))
          : [],
        at: String(e.at || ''),
      }));
  }

  function load() {
    recovered = false;
    let txt;
    try {
      txt = fs.readFileSync(file, 'utf8');
    } catch (e) {
      state = emptyFile();
      return { file: state, recovered: false };
    }
    try {
      const parsed = JSON.parse(txt);
      if (!parsed || parsed.version !== VERSION) throw new Error('版本不匹配');
      state = {
        version: VERSION,
        updated_at: String(parsed.updated_at || ''),
        axes: sanitizeAxes(parsed.axes),
        events: sanitizeEvents(parsed.events),
      };
      return { file: state, recovered: false };
    } catch (e) {
      /* 损坏：备份后重置 */
      recovered = true;
      try { fs.writeFileSync(file + '.bak', txt); } catch (e2) { /* 忽略备份失败 */ }
      state = emptyFile();
      return { file: state, recovered: true };
    }
  }

  function serialize() {
    return JSON.stringify(state);
  }

  /** 原子写；失败时把内存回滚到 snapshot 并抛错。 */
  function saveWithRollback(snapshot) {
    const target = file;
    const tmp = target + '.' + process.pid + '.tmp';
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(tmp, serialize());
      fs.renameSync(tmp, target);
    } catch (e) {
      state = snapshot;
      try { fs.unlinkSync(tmp); } catch (e2) { /* 忽略 */ }
      const err = new Error('偏好保存失败：' + (e && e.message));
      err.code = 10003;
      throw err;
    }
  }

  function cloneState() {
    return JSON.parse(JSON.stringify(state));
  }

  /* ---------- 计算 ---------- */
  function recomputeBias(axis) {
    const st = state.axes[axis];
    if (!st) return;
    let best = null;
    let bestScore = 0;
    for (const k of Object.keys(st.counts)) {
      const v = Number(st.counts[k]) || 0;
      /* 只有正分档才能成为倾向；纯负分档只作为「不偏好」的弱证据保留 */
      if (v <= 0) continue;
      if (v > bestScore) { best = k; bestScore = v; }
      else if (v === bestScore && best && st.bias === k) { best = k; }
    }
    st.bias = best;
  }

  function ensureAxis(axis) {
    if (!state.axes[axis]) state.axes[axis] = { bias: null, counts: {}, n: 0 };
    return state.axes[axis];
  }

  function summary() {
    const axes = [];
    const applied = [];
    for (const axis of AXIS_ORDER) {
      const st = state.axes[axis];
      let bias = st ? st.bias : null;
      let counts = st ? st.counts : {};
      let n = st ? st.n : 0;
      let maxCount = 0;
      for (const k of Object.keys(counts)) maxCount = Math.max(maxCount, Number(counts[k]) || 0);
      /* 置信度 = 该轴被选中的次数 n 中，「倾向档位」占的比例（弱负样本不改 n，只压低比例）
       * 令 s = 倾向档得分、m = 其它档负分之和，则 n = s + m → confidence = s / (s + m) = s / n */
      const confidence = n > 0 ? round2(Math.max(0, maxCount) / n) : 0;
      if (bias && maxCount <= 0) bias = null;
      const levels = Object.keys(counts).length
        ? Object.keys(counts).map(k => ({ level: k, level_label: LEVEL_LABEL[axis + '-' + k] || k, score: round2(counts[k]) }))
        : [];
      levels.sort((a, b) => b.score - a.score);
      axes.push({
        axis,
        label: AXIS_LABEL[axis],
        bias,
        bias_label: bias ? (LEVEL_LABEL[axis + '-' + bias] || bias) : null,
        confidence,
        counts: levels,
      });
      if (bias && n >= MIN_N && confidence >= MIN_CONF) applied.push({ axis, bias });
    }
    return {
      updated_at: state.updated_at,
      total_choices: state.events.length,
      axes,
      applied,
    };
  }

  /**
   * 记录一次选择。
   * @param {{group_id?:string, chosen:{axes?:Array}, siblings?:Array}} input
   */
  function record(input) {
    const i = input || {};
    const chosen = i.chosen || {};
    const inferredGroup = i.group_id || chosen.group_id || '';
    const chosenAxes = Array.isArray(chosen.axes) ? chosen.axes.filter(a => a && a.axis && a.bias) : [];
    const siblings = Array.isArray(i.siblings) ? i.siblings : [];
    const snapshot = cloneState();

    try {
      for (const ax of chosenAxes) {
        if (isNeutral(ax.axis, ax.bias)) continue;
        if (!AXIS_ORDER.includes(ax.axis)) continue;
        const st = ensureAxis(ax.axis);
        st.counts[ax.bias] = round2((Number(st.counts[ax.bias]) || 0) + POS);
        st.n += 1;
      }

      const chosenMap = new Map(chosenAxes.map(a => [a.axis, a.bias]));
      for (const sib of siblings) {
        const axes = sib && Array.isArray(sib.axes) ? sib.axes : [];
        for (const ax of axes) {
          if (!ax || !ax.axis || !ax.bias) continue;
          if (isNeutral(ax.axis, ax.bias)) continue;
          if (!AXIS_ORDER.includes(ax.axis)) continue;
          if (chosenMap.get(ax.axis) === ax.bias) continue;  // 同档不扣
          const st = ensureAxis(ax.axis);
          st.counts[ax.bias] = round2((Number(st.counts[ax.bias]) || 0) - NEG);
        }
      }

      for (const axis of AXIS_ORDER) recomputeBias(axis);
      /* 不删除「只有负分」的轴：它们表示「用户没选过这类方向」，
       * 作为弱证据保留，供画像面板展示与后续比较。 */

      const rejected = siblings
        .map(s => (s && (s.variant_id || (s.variant && s.variant.id))) || '')
        .filter(Boolean);
      const ev = {
        id: newId('evt_'),
        group_id: inferredGroup,
        image_id: String(chosen.id || ''),
        chosen_variant: String(chosen.variant_id || (chosen.variant && chosen.variant.id) || ''),
        rejected_variants: rejected,
        axes: chosenAxes.map(a => ({ axis: a.axis, bias: a.bias })),
        at: new Date(now()).toISOString(),
      };
      state.events.push(ev);
      if (state.events.length > MAX_EVENTS) state.events = state.events.slice(-MAX_EVENTS);
      state.updated_at = ev.at;

      saveWithRollback(snapshot);
      emit(ev);
      return { event: ev, summary: summary() };
    } catch (e) {
      state = snapshot;
      throw e;
    }
  }

  /**
   * 清空画像；给定 axis 时只清该轴。
   * 未知 axis（非 6 个轴之一）视为「全部清空」——与 API 层（校验后拒绝未知轴）不同，
   * 这里的容错语义是「宁可清空也不留下不一致状态」。
   * @param {{axis?:string}} [opts]
   */
  function reset(opts) {
    const axis = opts && opts.axis;
    const scope = axis && AXIS_ORDER.includes(axis) ? axis : null;
    const snapshot = cloneState();
    try {
      if (scope) {
        delete state.axes[scope];
        state.events = state.events.map(ev => ({
          ...ev,
          axes: ev.axes.filter(a => a.axis !== scope),
        }));
      } else {
        state.axes = {};
        state.events = [];
      }
      state.updated_at = new Date(now()).toISOString();
      saveWithRollback(snapshot);
      emit({
        id: newId('evt_'),
        type: 'reset',
        axis: scope || '',
        group_id: '',
        image_id: '',
        chosen_variant: '',
        rejected_variants: [],
        axes: [],
        at: state.updated_at,
      });
      return summary();
    } catch (e) {
      state = snapshot;
      throw e;
    }
  }

  /* 启动即加载（损坏则恢复为空白像并标记 recovered） */
  const initial = load();

  return {
    summary,
    record,
    reset,
    load,
    file,
    get recovered() { return recovered || initial.recovered; },
  };
}

module.exports = {
  createPrefs,
  DEFAULT_FILE,
  AXIS_ORDER,
  AXIS_LABEL,
  LEVEL_LABEL,
  NEUTRAL,
  POS,
  NEG,
  MIN_N,
  MIN_CONF,
  MAX_EVENTS,
};
