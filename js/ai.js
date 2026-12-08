/*!
 * ai.js — AI 文生图模块（砺安工作台左侧面板）
 * 链路：提示词输入 → 后端代理逐张生成（mock/doubao/openai）→ 变体网格 → 选择最满意（画像）
 *       → 后端 vtracer 矢量化（可调阈值）→ 自动载入源文件并触发 SDF 渲染
 *
 * 2026-12-08（提示词体系与多图审美学习）：
 *  - 提示词只写主体与状态；风格/构图/线宽/用色/禁止/画布由后端 v2 提示词补全（server/ai/prompt.js）；
 *  - 输入框下方「不用再写」清单 + 实时重复检测（js/ai-repeat.js），只提示不拦截；
 *  - 生成数量 1–4（默认 2），同一描述每张在构图/线条/比例/装饰/视角/留白上各有侧重（server/ai/variants.js）；
 *  - 结果按 group_id 分组网格；「设为最满意」→ POST /api/ai/prefer → 审美画像 → 后续提示词【偏好】段。
 * 依赖：NS.ui（toast）、NS.aiRepeat（detect）、handlers.onFile（复用 loadSvg 装载 SVG）
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  let handlers = null;
  let batchSlider = null;

  const $ = id => document.getElementById(id);
  const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };

  const PROMPT_KEY = 'badge.aiPrompt';
  const DETAIL_KEY = 'badge.aiDetail';
  const RESULTS_KEY = 'badge.aiResults';
  const VARIANT_N_KEY = 'badge.aiVariantN';
  const API = '/api/ai';
  const HISTORY_API = '/api/history';
  const DEFAULT_LIMITS = { max_prompt: 200, max_total: 1000, max_batch: 4, sizes: ['1024x1024', '2048x2048'] };
  const DEFAULT_VARIANTS = 2;
  const HISTORY_PAGE = 120;

  const ai = {
    batch: DEFAULT_VARIANTS,
    detail: 'standard',
    results: [],
    resultsOffset: 0,
    resultsTotal: 0,
    generating: false,
    quota: null,
    provider: '',
    configured: null,
    limits: { ...DEFAULT_LIMITS },
    promptMeta: null,       // status.prompts：{version, duplicate_terms, duplicate_groups, axes}
    prefs: null,            // PrefsSummary
    controller: null,
    cancelled: false,
    startedAt: 0,
    timer: 0,
    lastElapsed: 0,
    lastUpstreamError: null,   // {msg, raw}：上一次生成被上游拒绝时保留，直到下次生成开始
    groupId: '',
    /* 生成历史面板（P2） */
    history: {
      items: [],
      total: 0,
      offset: 0,
      limit: HISTORY_PAGE,
      hasMore: false,
      loading: false,
      loadedOnce: false,
      qTimer: 0,
    },
  };

  function fmtVal(v, step) {
    if (step >= 1) return String(Math.round(v));
    if (step >= 0.1) return v.toFixed(1);
    return v.toFixed(2);
  }
  function clampRange(v, min, max) { return Math.min(max, Math.max(min, v)); }

  /* 本地滑块（batch，不进全局参数 Store） */
  function makeLocalSlider(parent, cfg, onChange) {
    const row = el('div', 'slider-ctrl');
    const lbl = el('span', 'lbl'); lbl.textContent = cfg.label;
    const slider = el('input'); slider.type = 'range';
    slider.min = cfg.min; slider.max = cfg.max; slider.step = cfg.step; slider.value = cfg.value;
    const num = el('input', 'num'); num.type = 'number';
    num.min = cfg.min; num.max = cfg.max; num.step = cfg.step; num.value = fmtVal(cfg.value, cfg.step);
    const snap = v => { const c = clampRange(v, cfg.min, cfg.max); const inv = 1 / cfg.step; return Math.round(c * inv) / inv; };
    let last = snap(cfg.value);
    slider.addEventListener('input', () => {
      const v = snap(+slider.value);
      num.value = fmtVal(v, cfg.step);
      last = v;
      onChange(v);
    });
    const commit = () => {
      const v = Number(num.value.trim());
      if (num.value.trim() === '' || !Number.isFinite(v)) { num.value = fmtVal(last, cfg.step); return; }
      const c = snap(v);
      num.value = fmtVal(c, cfg.step); slider.value = c; last = c;
      onChange(c);
    };
    num.addEventListener('change', commit);
    num.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
    row.append(lbl, slider, num);
    parent.appendChild(row);
    return {
      row, slider, num,
      set(v) { const c = snap(v); slider.value = c; num.value = fmtVal(c, cfg.step); last = c; },
      setDisabled(on) { slider.disabled = on; num.disabled = on; },
    };
  }

  /* ---------- 状态与按钮 ---------- */
  function modelLabel() {
    const sel = $('ai-model');
    if (!sel) return '—';
    const opt = sel.options[sel.selectedIndex];
    if (!opt) return '—';
    return opt.dataset.base || opt.textContent;
  }

  function selectedConfigured() {
    const sel = $('ai-model');
    if (!sel) return true;
    return !ai.configured || ai.configured[sel.value] !== false;
  }

  function maxBatch() { return (ai.limits && ai.limits.max_batch) || DEFAULT_LIMITS.max_batch; }
  function maxPrompt() { return (ai.limits && ai.limits.max_prompt) || DEFAULT_LIMITS.max_prompt; }

  /* 本次实际要生成几张：受上限与剩余额度约束 */
  function plannedCount() {
    let n = Math.max(1, Math.min(maxBatch(), Math.round(ai.batch) || 1));
    if (ai.quota && typeof ai.quota.remain === 'number') n = Math.min(n, Math.max(0, ai.quota.remain));
    return n;
  }

  function canGenerate() {
    if (ai.generating) return false;
    if (!selectedConfigured()) return false;
    if (ai.quota && ai.quota.remain <= 0) return false;
    return true;
  }

  function syncButtons() {
    const b = $('ai-generate');
    if (b) {
      b.disabled = !canGenerate();
      b.textContent = ai.generating ? '生成中…' : '开始生成';
    }
    const c = $('ai-cancel');
    if (c) c.hidden = !ai.generating;
    if (batchSlider) batchSlider.setDisabled(ai.generating);
    syncBatchNote();
  }

  function updateStatus() {
    const s = $('ai-status');
    if (!s) return;
    /* 清除上一轮的上游错误「详情」入口，避免旧报错残留 */
    for (const child of Array.from(s.childNodes || [])) {
      if (child && child.className && String(child.className).includes('ai-status-detail')) s.removeChild(child);
    }
    if (ai.generating) {
      const sec = ((Date.now() - ai.startedAt) / 1000).toFixed(1);
      const remain = ai.quota ? ai.quota.remain : '—';
      s.textContent = `模型：${modelLabel()} · 生成中 · 已用 ${sec}s · 剩余 ${remain}`;
      s.classList.remove('warn');
      return;
    }
    const q = ai.quota;
    const used = q ? q.today_used : 0;
    const limit = q ? q.today_limit : '—';
    const remain = q ? q.remain : '—';
    const last = ai.lastElapsed ? ai.lastElapsed.toFixed(1) + 's' : '—';
    /* 上一次是被上游拒绝的：保留错误提示与「详情」，直到下一次生成开始 */
    if (ai.lastUpstreamError) {
      s.classList.add('warn');
      s.textContent = '上游报错：' + ai.lastUpstreamError.msg;
      const det = el('button', 'ai-status-detail');
      det.type = 'button';
      det.textContent = '详情';
      det.addEventListener('click', () => openUpstreamDetail(ai.lastUpstreamError.msg, ai.lastUpstreamError.raw));
      s.appendChild(det);
      return;
    }
    s.textContent = `模型：${modelLabel()} · 今日 ${used}/${limit} · 剩余 ${remain} · 上次 ${last}`;
    s.classList.toggle('warn', !!q && q.remain <= 2);
  }

  /* 上游错误（已归类）：状态行显示中文提示，并给一个「详情」入口查看上游原文。
   * 归类逻辑在 server/ai/providers.js:classifyUpstreamError，前端只负责呈现。 */
  function showUpstreamError(msg, raw) {
    const s = $('ai-status');
    if (!s || !msg) return;
    ai.lastUpstreamError = { msg: String(msg), raw: String(raw || '') };
    s.classList.add('warn');
    s.textContent = '上游报错：' + msg;
    const det = el('button', 'ai-status-detail');
    det.type = 'button';
    det.textContent = '详情';
    det.addEventListener('click', () => openUpstreamDetail(ai.lastUpstreamError.msg, ai.lastUpstreamError.raw));
    s.appendChild(det);
  }

  function openUpstreamDetail(msg, raw) {
    const overlay = el('div', 'ai-vmask');
    overlay.classList.add('show');
    const modal = el('div', 'ai-vmodal');
    const title = el('div', 'modal-title');
    title.textContent = '上游错误详情';
    const note = el('div', 'ai-vnote');
    note.textContent = msg || '';
    const pre = el('pre', 'ai-prompt-pre');
    pre.textContent = raw || '（上游未返回原文）';
    const ops = el('div', 'modal-ops');
    const copy = el('button', 'btn primary');
    copy.type = 'button';
    copy.textContent = '复制原文';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(String(raw || ''));
        NS.ui.toast('已复制上游原文', 'ok');
      } catch (e) {
        NS.ui.toast('复制失败：请手动选择文本复制', 'warn');
      }
    });
    const closeBtn = el('button', 'btn');
    closeBtn.type = 'button';
    closeBtn.textContent = '关闭';
    ops.append(copy, closeBtn);
    modal.append(title, note, pre, ops);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const onKey = e => { if (e.key === 'Escape') close(); };
    function close() {
      document.removeEventListener('keydown', onKey);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    closeBtn.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
  }

  /* 生成数量说明（04-frontend-ux.md §4 文案） */
  function syncBatchNote() {    const note = $('ai-batch-note');
    if (!note) return;
    if (ai.generating) {
      note.hidden = false;
      note.classList.remove('warn');
      note.textContent = '生成中，张数暂不可改。';
      return;
    }
    const n = Math.max(1, Math.min(maxBatch(), Math.round(ai.batch) || 1));
    const remain = ai.quota && typeof ai.quota.remain === 'number' ? ai.quota.remain : null;
    if (remain !== null && remain < n) {
      note.hidden = false;
      note.classList.add('warn');
      note.textContent = `今日剩余 ${remain} 次，本次将只生成 ${Math.max(0, remain)} 张。`;
      return;
    }
    note.hidden = false;
    note.classList.remove('warn');
    note.textContent = `一次出 ${n} 张，每张在构图 / 线条 / 比例 / 装饰 / 视角 / 留白上各有侧重；约消耗 ${n} 次今日额度。`;
  }

  function startTimer() { stopTimer(); ai.timer = setInterval(updateStatus, 200); }
  function stopTimer() { if (ai.timer) { clearInterval(ai.timer); ai.timer = 0; } }

  function applyConfigured() {
    const sel = $('ai-model');
    if (!sel) return;
    for (const opt of sel.options) {
      if (!opt.dataset.base) opt.dataset.base = opt.textContent;
      const ok = !ai.configured || ai.configured[opt.value] !== false;
      opt.disabled = !ok;
      opt.textContent = opt.dataset.base + (ok ? '' : '（未配置）');
    }
    const hint = $('ai-config-hint');
    const ok = selectedConfigured();
    if (hint) {
      hint.hidden = ok;
      if (!ok) hint.textContent = '当前模型未配置密钥：请在 server/.env 填写，或选择「内置示例（离线）」。';
    }
    syncButtons();
  }

  async function refreshStatus() {
    try {
      const r = await fetch(API + '/status');
      const d = await r.json();
      if (d && d.code === 0) {
        ai.provider = d.provider || '';
        ai.quota = d.quota || null;
        ai.configured = d.configured || null;
        ai.limits = d.limits || ai.limits;
        ai.promptMeta = d.prompts || null;
        if (d.prefs && typeof d.prefs.total_choices === 'number') updatePrefsBadge(d.prefs.total_choices);
        applyConfigured();
        updateStatus();
        syncButtons();
        syncPromptCount();
        syncRepeatHint();
      }
    } catch (e) {
      const s = $('ai-status');
      if (s) {
        s.textContent = '后端未启动：请运行 node server/server.js';
        s.classList.add('warn');
      }
    }
  }

  /* ---------- 提示词 + 重复检测 ---------- */
  function syncPromptCount() {
    const t = $('ai-prompt');
    const c = $('ai-prompt-count');
    if (!t || !c) return;
    const max = maxPrompt();
    t.maxLength = max;
    c.textContent = t.value.length + '/' + max;
    c.classList.toggle('over', t.value.length > max);
  }

  function syncRepeatHint() {
    const box = $('ai-repeat-hint');
    const t = $('ai-prompt');
    if (!box || !t) return;
    const api = NS.aiRepeat;
    if (!api || typeof api.detect !== 'function') return;
    const groups = ai.promptMeta && Array.isArray(ai.promptMeta.duplicate_groups) ? ai.promptMeta.duplicate_groups : null;
    const result = api.detect(t.value, groups);
    if (!result.count) { box.hidden = true; box.textContent = ''; return; }
    box.hidden = false;
    box.textContent = api.hintText(result);
  }

  function setDetail(v, persist) {
    if (!['simple', 'standard', 'rich'].includes(v)) return;
    ai.detail = v;
    document.querySelectorAll('#ai-detail-seg button').forEach(b => {
      b.classList.toggle('active', b.dataset.detail === v);
    });
    if (persist) { try { localStorage.setItem(DETAIL_KEY, v); } catch (e) { /* 忽略 */ } }
  }

  function setBatch(v, persist) {
    ai.batch = Math.max(1, Math.min(maxBatch(), Math.round(Number(v) || DEFAULT_VARIANTS)));
    if (batchSlider) batchSlider.set(ai.batch);
    if (persist) { try { localStorage.setItem(VARIANT_N_KEY, String(ai.batch)); } catch (e) { /* 忽略 */ } }
    syncBatchNote();
  }

  /* ---------- 生成 ---------- */
  function newGroupId() {
    const rnd = () => Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0').slice(0, 6);
    return 'grp_' + Date.now().toString(36) + '_' + rnd();
  }

  async function generateBatch(n) {
    if (ai.generating) return;
    const promptEl = $('ai-prompt');
    const prompt = (promptEl.value || '').trim();
    if (!prompt) { NS.ui.toast('请先输入徽章图案描述', 'warn'); promptEl.focus(); return; }
    const max = maxPrompt();
    if (prompt.length > max) { NS.ui.toast(`提示词最多 ${max} 字`, 'warn'); return; }
    if (!selectedConfigured()) { NS.ui.toast('当前模型未配置，请先在 server/.env 填写或切换内置示例', 'err'); return; }
    if (ai.quota && ai.quota.remain <= 0) { NS.ui.toast('今日额度已用完', 'warn'); return; }

    const model = $('ai-model').value;
    const size = $('ai-size').value;
    const detail = ai.detail;
    /* 张数 = min(用户选择, 上限, 今日剩余)；额度不足时降级而不是等第一张失败 */
    let count = Math.max(1, Math.min(maxBatch(), Math.round(Number(n)) || 1));
    if (ai.quota && typeof ai.quota.remain === 'number') count = Math.max(0, Math.min(count, ai.quota.remain));
    if (count <= 0) { NS.ui.toast('今日额度已用完', 'warn'); return; }
    const groupId = newGroupId();

    ai.generating = true;
    ai.cancelled = false;
    ai.startedAt = Date.now();
    ai.groupId = groupId;
    ai.lastUpstreamError = null;
    const banner = $('ai-banner');
    if (banner) banner.hidden = true;
    startTimer();
    syncButtons();

    /* 先占位：N 张全部以骨架卡呈现，每张到达即替换 */
    const groupNode = createGroupNode(groupId, prompt, count);
    const wrap = $('ai-results');
    if (wrap) wrap.prepend(groupNode.node);
    const placeholders = [];
    for (let i = 0; i < count; i++) {
      const ph = createPlaceholder(i + 1, count);
      groupNode.grid.appendChild(ph.node);
      placeholders.push(ph);
    }

    let done = 0;
    try {
      for (let i = 0; i < count; i++) {
        if (ai.cancelled) { markRestCancelled(placeholders, i, count); break; }
        if (ai.quota && ai.quota.remain <= 0) { NS.ui.toast('今日额度已用完', 'warn'); markRestCancelled(placeholders, i, count); break; }

        const ctrl = new AbortController();
        ai.controller = ctrl;
        const timeout = setTimeout(() => { try { ctrl.abort('timeout'); } catch (e) { /* 忽略 */ } }, 130000);
        try {
          const resp = await fetch(API + '/text2image', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, prompt, size, detail, variantIndex: i, batch: count, groupId }),
            signal: ctrl.signal,
          });
          const d = await resp.json().catch(() => ({}));
          if (d.code !== 0) {
            const errMsg = d.msg || '生成失败';
            NS.ui.toast(errMsg, 'err');
            if (d.raw) showUpstreamError(errMsg, d.raw);
            if (d.quota) { ai.quota = d.quota; updateStatus(); }
            placeholders[i].fail(errMsg, i);
            if (d.code === 10001) { markRestCancelled(placeholders, i + 1, count); break; }
            /* 账户欠费、密钥失效、模型不可用：后续张次同样会失败，直接停掉本批 */
            if (d.upstream_code === 'AccountOverdueError' || d.upstream_code === 'AuthenticationError' || d.upstream_code === 'ModelNotFound') {
              markRestCancelled(placeholders, i + 1, count);
              break;
            }
            continue;
          }
          ai.quota = d.quota || ai.quota;
          ai.provider = d.provider || ai.provider;
          if (d.elapsed_ms) ai.lastElapsed = d.elapsed_ms / 1000;

          const item = (d.data && d.data[0]) || null;
          if (item) {
            const result = {
              id: item.id || String(item.img_url || '').split('/').pop(),
              img_url: item.img_url,
              is_valid: item.is_valid,
              color_ratio: item.color_ratio,
              note: item.note,
              provider: d.provider,
              model: d.model,
              prompt,
              prompt_used: d.prompt_used || item.prompt_used || '',
              size,
              detail,
              group_id: d.group_id || groupId,
              variant_id: (d.variant && d.variant.id) || item.variant_id || '',
              variant_label: (d.variant && d.variant.label) || item.variant_label || '',
              axes: (d.variant && d.variant.axes) || item.axes || [],
              preferred: false,
              created_at: new Date().toISOString(),
              /* P2：历史回溯 / 隐藏 / 缩略图 */
              generation_id: item.generation_id || d.generation_id || '',
              asset_id: item.asset_id || '',
              prompt_meta: item.prompt_meta || d.prompt_meta || null,
              thumb_url: item.thumb_url || '',
              hidden: false,
            };
            addResult(result, groupNode, placeholders[i]);
            done++;
          } else {
            placeholders[i].fail('未返回图片', i);
          }
          if (banner) banner.hidden = d.provider !== 'mock';
        } catch (err) {
          if (ai.cancelled) { markRestCancelled(placeholders, i, count); break; }
          if (ctrl.signal.reason === 'timeout') {
            NS.ui.toast('请求超时（130s），请重试', 'err');
            placeholders[i].fail('请求超时', i);
          } else {
            NS.ui.toast('请求失败：请确认后端已启动（node server/server.js）', 'err');
            placeholders[i].fail('网络失败', i);
          }
          break;
        } finally {
          clearTimeout(timeout);
        }
      }
    } finally {
      ai.generating = false;
      ai.controller = null;
      stopTimer();
      syncButtons();
      updateStatus();
      refreshStatus();
      if ($('ai-history-list')) loadHistory(true);
      if (done === 0 && groupNode.node.parentNode) groupNode.node.parentNode.removeChild(groupNode.node);
      /* 组头数量按实际张数更新 */
      groupNode.countEl.textContent = done ? done + ' 张' : '';
    }
  }

  function markRestCancelled(placeholders, from, total) {
    for (let i = from; i < total; i++) placeholders[i].fail('已取消', i);
  }

  function cancelGenerate() {
    if (!ai.generating) return;
    ai.cancelled = true;
    if (ai.controller) { try { ai.controller.abort('user'); } catch (e) { /* 忽略 */ } }
    NS.ui.toast('已取消', 'warn');
  }

  /* ---------- 结果渲染 ---------- */
  function compliance(v, note) {
    if (v === null || v === undefined) return { cls: 'muted', text: '未校验', title: note || '无法解码，未做灰度校验' };
    if (v) return { cls: 'ok', text: '合规 · 黑白线稿', title: '' };
    return { cls: 'warn', text: '校验异常', title: note || '检测到彩色像素' };
  }

  function groupIndexOf(groupId) {
    return ai.results.findIndex(r => r.group_id === groupId);
  }

  function createGroupNode(groupId, prompt, count) {
    const node = el('div', 'ai-group');
    node.dataset.group = groupId;
    const head = el('div', 'ai-group-head');
    const p = el('span', 'ai-group-prompt');
    p.textContent = prompt || '—';
    p.title = prompt || '';
    const c = el('span', 'ai-group-count');
    c.textContent = count ? count + ' 张' : '';
    head.append(p, c);
    const grid = el('div', 'ai-group-grid');
    node.append(head, grid);
    return { node, grid, countEl: c };
  }

  function createPlaceholder(idx, total) {
    const node = el('div', 'ai-placeholder');
    const spinner = el('span', 'ai-spinner');
    const label = el('span');
    label.textContent = `第 ${idx}/${total} 张生成中…`;
    node.append(spinner, label);
    return {
      node,
      fail(msg, i) {
        node.classList.add('failed');
        node.innerHTML = '';
        const t = el('span');
        t.textContent = `第 ${i + 1} 张：${msg}`;
        const btn = el('button', 'btn');
        btn.type = 'button';
        btn.textContent = '重试';
        btn.addEventListener('click', () => regenerateAt(i));
        node.append(t, btn);
      },
    };
  }

  function regenerateAt() {
    if (ai.generating) return;
    generateBatch(Math.max(1, ai.batch));
  }

  function createCard(r, groupNode, placeholder) {
    const card = el('div', 'ai-card pickable');
    card.dataset.id = r.id;
    if (r.hidden) card.classList.add('is-hidden');

    const tag = el('span', 'ai-variant-tag');
    const isMock = r.provider === 'mock';
    tag.textContent = (r.variant_label || '基准版') + (isMock ? '（示例不体现）' : '');
    const mark = el('span', 'ai-pick-mark');
    mark.textContent = '✓';
    mark.hidden = true;
    const hiddenTag = el('span', 'ai-hidden-tag');
    hiddenTag.textContent = '已隐藏';
    hiddenTag.hidden = !r.hidden;

    const img = el('img', 'ai-thumb');
    img.src = r.img_url;
    img.alt = 'AI 生成线稿';
    img.title = '点击放大';
    img.addEventListener('click', () => openLightbox(r));

    const meta = el('div', 'ai-card-meta');
    const badgeInfo = compliance(r.is_valid, r.note);
    const badge = el('span', 'ai-badge ' + badgeInfo.cls);
    badge.textContent = badgeInfo.text;
    if (badgeInfo.title) badge.title = badgeInfo.title;
    const right = el('span', 'ai-card-right');
    const provider = el('span', 'ai-card-provider');
    provider.textContent = r.provider || '—';
    right.appendChild(provider);
    meta.append(badge, right);

    const ops = el('div', 'btn-row');
    const vBtn = el('button', 'btn primary'); vBtn.type = 'button'; vBtn.textContent = '矢量化';
    vBtn.style.flex = '1';
    vBtn.addEventListener('click', () => openVectorize(r));
    const pickBtn = el('button', 'btn'); pickBtn.type = 'button';
    pickBtn.textContent = '设为最满意';
    pickBtn.style.flex = '1';
    pickBtn.addEventListener('click', () => prefer(r, groupNode, card, pickBtn, mark));
    ops.append(vBtn, pickBtn);

    const ops2 = el('div', 'btn-row ai-card-ops2');
    const viewBtn = el('button', 'btn'); viewBtn.type = 'button'; viewBtn.textContent = '提示词';
    viewBtn.addEventListener('click', () => openPromptViewer(r));
    const reBtn = el('button', 'btn'); reBtn.type = 'button'; reBtn.textContent = '重生成';
    reBtn.addEventListener('click', () => regenerate(r));
    ops2.append(viewBtn, reBtn);

    const ops3 = el('div', 'btn-row ai-card-ops2');
    const dl = el('a', 'btn'); dl.textContent = '下载'; dl.style.flex = '1';
    dl.href = r.img_url + '?download=1';
    dl.setAttribute('download', '');
    const del = el('button', 'btn'); del.type = 'button';
    del.textContent = r.hidden ? '恢复' : '删除';
    del.addEventListener('click', () => removeResult(r, card, groupNode));
    ops3.append(dl, del);

    card.append(tag, hiddenTag, mark, img, meta, ops, ops2, ops3);
    card.__pickBtn = pickBtn;
    card.__mark = mark;
    applyChosen(card, !!r.preferred);
    if (placeholder && placeholder.node.parentNode) placeholder.node.parentNode.replaceChild(card, placeholder.node);
    return card;
  }

  function applyChosen(card, on) {
    card.classList.toggle('chosen', !!on);
    if (card.__mark) card.__mark.hidden = !on;
    if (card.__pickBtn) {
      card.__pickBtn.textContent = on ? '已选为最满意' : '设为最满意';
      card.__pickBtn.disabled = !!on;
    }
  }

  function clearGroupChosen(groupNode) {
    if (!groupNode || !groupNode.grid) return;
    groupNode.grid.querySelectorAll('.ai-card').forEach(c => applyChosen(c, false));
  }

  function persistResults() {
    try {
      const refs = ai.results.slice(0, 20).map(r => ({
        id: r.id, img_url: r.img_url, provider: r.provider, model: r.model,
        prompt: r.prompt, prompt_used: r.prompt_used || '',
        size: r.size, detail: r.detail,
        group_id: r.group_id || '', variant_id: r.variant_id || '', variant_label: r.variant_label || '',
        axes: r.axes || [], preferred: !!r.preferred,
        is_valid: r.is_valid, created_at: r.created_at,
        generation_id: r.generation_id || '', asset_id: r.asset_id || '',
        hidden: !!r.hidden,
      }));
      localStorage.setItem(RESULTS_KEY, JSON.stringify(refs));
    } catch (e) { /* 忽略 */ }
  }

  function addResult(r, groupNode, placeholder) {
    ai.results.unshift(r);
    persistResults();
    if (groupNode && groupNode.grid) {
      /* 占位卡原位替换成结果卡；createCard 内部负责 replaceChild */
      createCard(r, groupNode, placeholder);
    } else {
      const wrap = $('ai-results');
      if (wrap) wrap.prepend(createCard(r, null, null));
    }
  }

  /* 「删除」= 隐藏（hidden=1，可恢复），不物理删除；历史命令与卡片状态同步 */
  async function removeResult(r, card, groupNode) {
    const genId = r.generation_id || (/^gen_/.test(String(r.id || '')) ? r.id : '');
    const nextHidden = !r.hidden;
    if (genId) {
      try {
        const resp = await fetch(HISTORY_API + '/generations/' + encodeURIComponent(genId), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hidden: nextHidden }),
        });
        const d = await resp.json().catch(() => ({}));
        if (!d || d.code !== 0) {
          NS.ui.toast((d && d.msg) || '操作失败：历史记录不存在', 'err');
          return;
        }
      } catch (e) {
        NS.ui.toast('操作失败：请确认后端已启动（node server/server.js）', 'err');
        return;
      }
    }
    r.hidden = nextHidden;
    if (nextHidden) {
      const i = ai.results.indexOf(r);
      if (i >= 0) ai.results.splice(i, 1);
      if (card && card.parentNode) card.parentNode.removeChild(card);
      if (groupNode && groupNode.node && groupNode.grid &&
        !groupNode.grid.querySelector('.ai-card, .ai-placeholder') && groupNode.node.parentNode) {
        groupNode.node.parentNode.removeChild(groupNode.node);
      }
    } else if (card && card.parentNode) {
      const fresh = createCard(r, groupNode, null);
      card.parentNode.replaceChild(fresh, card);
    }
    persistResults();
    /* 历史面板同步：删除/恢复后重新拉当前页 */
    if ($('ai-history-list')) loadHistory(true);
  }

  /* 恢复最近结果：不再依赖 localStorage 引用；首次拉 120 条（库内无上限，更早的在历史面板翻页） */
  async function restoreResults(offset) {
    let local = [];
    try { local = JSON.parse(localStorage.getItem(RESULTS_KEY)) || []; } catch (e) { local = []; }
    const off = Math.max(0, Math.trunc(Number(offset)) || 0);
    try {
      const resp = await fetch(API + '/results?limit=' + HISTORY_PAGE + '&offset=' + off);
      const d = await resp.json();
      if (d && d.code === 0 && Array.isArray(d.data)) {
        ai.results = off > 0 ? ai.results.concat(d.data) : d.data;
        ai.resultsOffset = off + d.data.length;
        ai.resultsTotal = typeof d.total === 'number' ? d.total : ai.results.length;
        renderResults();
        persistResults();
        refreshPrefs();
        return;
      }
    } catch (e) { /* 后端不可用 */ }
    /* 离线：只展示本地引用，图片可能 404 */
    if (off === 0) { ai.results = Array.isArray(local) ? local : []; }
    renderResults();
  }

  function openLightbox(r) {
    const mask = el('div', 'ai-lb');
    const img = el('img');
    img.src = r.img_url;
    img.alt = 'AI 生成线稿大图';
    mask.appendChild(img);
    const close = () => {
      if (mask.parentNode) mask.parentNode.removeChild(mask);
      document.removeEventListener('keydown', onKey);
    };
    const onKey = e => { if (e.key === 'Escape') close(); };
    mask.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(mask);
  }

  /* 分组渲染：有 group_id 的成组网格（新→旧），其余进「更早结果」 */
  function renderResults() {
    const wrap = $('ai-results');
    if (!wrap) return;
    wrap.innerHTML = '';

    const groups = [];
    const byId = new Map();
    const legacy = [];
    for (const r of ai.results) {
      const gid = r.group_id || '';
      if (!gid) { legacy.push(r); continue; }
      let g = byId.get(gid);
      if (!g) {
        g = { id: gid, prompt: r.prompt || '', items: [] };
        byId.set(gid, g);
        groups.push(g);
      }
      g.items.push(r);
    }

    for (const g of groups) {
      const groupNode = createGroupNode(g.id, g.prompt, g.items.length);
      groupNode.countEl.textContent = g.items.length + ' 张';
      for (const r of g.items) {
        const card = createCard(r, groupNode, null);
        if (card) groupNode.grid.appendChild(card);
      }
      wrap.appendChild(groupNode.node);
    }

    if (legacy.length) {
      const box = el('div', 'ai-legacy');
      const head = el('div', 'ai-legacy-head');
      head.textContent = '更早结果';
      const grid = el('div', 'ai-group-grid');
      for (const r of legacy) {
        const card = createCard(r, null, null);
        card.classList.remove('pickable');
        if (card.__pickBtn && card.__pickBtn.parentNode) card.__pickBtn.parentNode.removeChild(card.__pickBtn);
        grid.appendChild(card);
      }
      box.append(head, grid);
      wrap.appendChild(box);
    }
  }

  /* ---------- 生成历史面板（P2，spec-04 §4.3） ---------- */
  function historyDateText(iso) {
    const d = new Date(iso);
    if (!iso || Number.isNaN(d.getTime())) return '';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function setHistoryCount(n) {
    const c = $('ai-history-count');
    if (!c) return;
    c.textContent = n > 0 ? '共 ' + n + ' 张' : '—';
  }

  function updateHistoryMore() {
    const b = $('ai-history-more');
    if (!b) return;
    b.hidden = !ai.history.hasMore;
    b.textContent = '加载更早的 ' + ai.history.limit + ' 张';
    b.disabled = !!ai.history.loading;
  }

  function readHistoryFilters() {
    const proj = $('ai-history-project');
    const date = $('ai-history-date');
    const q = $('ai-history-q');
    const hidden = $('ai-history-hidden');
    return {
      projectId: proj ? String(proj.value || '') : '',
      days: date ? String(date.value || '') : '',
      q: q ? String(q.value || '').trim().slice(0, 100) : '',
      includeHidden: !!(hidden && hidden.checked),
    };
  }

  function renderHistoryList() {
    const list = $('ai-history-list');
    if (!list) return;
    list.innerHTML = '';
    setHistoryCount(ai.history.total);
    updateHistoryMore();
    const items = ai.history.items;
    if (!items.length) {
      const empty = el('div', 'ai-history-empty');
      empty.textContent = '暂无生成历史（生成一张后会自动出现在这里）';
      list.appendChild(empty);
      return;
    }
    const groups = [];
    const byId = new Map();
    for (const r of items) {
      const gid = r.group_id || ('single:' + (r.generation_id || r.id));
      let g = byId.get(gid);
      if (!g) {
        g = { id: gid, prompt: r.prompt || r.user_prompt || '', items: [] };
        byId.set(gid, g);
        groups.push(g);
      }
      g.items.push(r);
    }
    for (const g of groups) {
      const when = historyDateText(g.items[0] && g.items[0].created_at);
      const title = (when ? when + ' · ' : '') + (g.prompt || '—');
      const groupNode = createGroupNode(g.id, title, g.items.length);
      groupNode.countEl.textContent = g.items.length + ' 张';
      for (const r of g.items) {
        const card = createCard(r, groupNode, null);
        if (card) groupNode.grid.appendChild(card);
      }
      const node = groupNode.node;
      node.classList.add('ai-history-group');
      list.appendChild(node);
    }
  }

  /**
   * 拉取生成历史（分页；reset=true 回到第一页）。
   * 后端不可用时退化为本地最近结果引用，保证面板不空白。
   */
  async function loadHistory(reset) {
    const list = $('ai-history-list');
    if (!list) return;
    if (ai.history.loading) return;
    ai.history.loading = true;
    updateHistoryMore();
    const offset = reset ? 0 : ai.history.offset;
    const f = readHistoryFilters();
    const qs = new URLSearchParams();
    qs.set('limit', String(ai.history.limit));
    qs.set('offset', String(offset));
    if (f.projectId) qs.set('projectId', f.projectId);
    if (f.q) qs.set('q', f.q);
    if (f.includeHidden) qs.set('includeHidden', '1');
    if (f.days) {
      const days = Number(f.days);
      if (Number.isFinite(days) && days > 0) {
        qs.set('from', new Date(Date.now() - days * 24 * 3600 * 1000).toISOString());
      }
    }
    try {
      const resp = await fetch(HISTORY_API + '/generations?' + qs.toString());
      const d = await resp.json().catch(() => ({}));
      if (!d || d.code !== 0 || !d.data || !Array.isArray(d.data.items)) {
        throw new Error((d && d.msg) || '历史接口不可用');
      }
      ai.history.items = reset ? d.data.items : ai.history.items.concat(d.data.items);
      ai.history.total = typeof d.data.total === 'number' ? d.data.total : ai.history.items.length;
      ai.history.offset = offset + d.data.items.length;
      ai.history.hasMore = !!(d.data.page && d.data.page.hasMore);
      ai.history.loadedOnce = true;
    } catch (e) {
      if (reset) {
        ai.history.items = ai.results.slice();
        ai.history.total = ai.resultsTotal || ai.history.items.length;
        ai.history.hasMore = false;
      }
    } finally {
      ai.history.loading = false;
      renderHistoryList();
    }
  }

  async function loadHistoryProjects() {
    const sel = $('ai-history-project');
    if (!sel) return;
    try {
      const resp = await fetch('/api/projects?limit=100');
      const d = await resp.json().catch(() => ({}));
      if (!d || d.code !== 0 || !d.data || !Array.isArray(d.data.items)) return;
      const keep = String(sel.value || '');
      while (sel.children && sel.children.length > 1) sel.removeChild(sel.children[sel.children.length - 1]);
      for (const p of d.data.items) {
        const opt = el('option');
        opt.value = p.id;
        opt.textContent = p.title || p.id;
        sel.appendChild(opt);
      }
      sel.value = keep;
    } catch (e) { /* 后端不可用：只保留「全部项目」 */ }
  }

  function initHistory() {
    if (!$('ai-history-list')) return;
    const more = $('ai-history-more');
    if (more) more.addEventListener('click', () => loadHistory(false));
    const proj = $('ai-history-project');
    if (proj) proj.addEventListener('change', () => loadHistory(true));
    const date = $('ai-history-date');
    if (date) date.addEventListener('change', () => loadHistory(true));
    const hidden = $('ai-history-hidden');
    if (hidden) hidden.addEventListener('change', () => loadHistory(true));
    const q = $('ai-history-q');
    if (q) {
      q.addEventListener('input', () => {
        clearTimeout(ai.history.qTimer);
        ai.history.qTimer = setTimeout(() => loadHistory(true), 300);
      });
    }
    const box = $('ai-history');
    if (box) {
      box.addEventListener('toggle', () => {
        if (box.open && !ai.history.loadedOnce) loadHistory(true);
      });
    }
    loadHistoryProjects();
    loadHistory(true);
  }

  function regenerate(r) {
    if (ai.generating) return;
    const t = $('ai-prompt');
    if (t) { t.value = r.prompt || ''; syncPromptCount(); syncRepeatHint(); }
    if (r.size) $('ai-size').value = r.size;
    setDetail(r.detail || 'standard', true);
    /* 重生成沿用该张的变体：按 id 找到序号（当前批次计划顺序中 variant 序号由后端 plan 决定） */
    generateBatch(1);
  }

  /* ---------- 首选 / 画像 ---------- */
  async function prefer(r, groupNode, card, btn, mark) {
    if (r.preferred) return;
    btn.disabled = true;
    try {
      const resp = await fetch(API + '/prefer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageId: r.id, groupId: r.group_id || '' }),
      });
      const d = await resp.json().catch(() => ({}));
      if (!d || d.code !== 0) {
        btn.disabled = false;
        NS.ui.toast((d && d.msg) || '偏好记录失败，请稍后重试', 'err');
        return;
      }
      const gid = r.group_id || '';
      for (const x of ai.results) if (x !== r && gid && x.group_id === gid) x.preferred = false;
      for (const x of ai.history.items) if (x !== r && gid && x.group_id === gid) x.preferred = false;
      r.preferred = true;
      clearGroupChosen(groupNode);
      applyChosen(card, true);
      persistResults();
      if ($('ai-history-list')) renderHistoryList();
      if (d.data && d.data.prefs) { ai.prefs = d.data.prefs; renderPrefs(); }
      const applied = Array.isArray(d.applied) ? d.applied : [];
      const phrases = applied.map(a => axisBiasPhrase(a.axis, a.bias)).filter(Boolean);
      NS.ui.toast(phrases.length ? '已记住你的偏好：' + phrases.join('、') : '已记录你的选择', 'ok');
    } catch (e) {
      btn.disabled = false;
      NS.ui.toast('偏好记录失败，请稍后重试', 'err');
    }
  }

  function axisBiasPhrase(axis, bias) {
    const PREF = {
      'composition-symmetric': '对称正面构图', 'composition-dynamic': '轻量动感构图',
      'line-bold': '线条更粗', 'line-fine': '线条更细更轻盈',
      'scale-large': '主体更大', 'scale-small': '主体偏小留白多',
      'ornament-none': '不加装饰', 'ornament-rich': '对称装饰环绕',
      'view-slight': '轻微侧视', 'view-diagonal': '对角构图',
      'margin-more': '留白更多',
    };
    return PREF[axis + '-' + bias] || '';
  }

  function updatePrefsBadge(n) {
    const b = $('ai-prefs-badge');
    if (!b) return;
    b.textContent = n > 0 ? `已记录 ${n} 次选择` : '暂无记录';
    const resetBtn = $('ai-prefs-reset');
    if (resetBtn) resetBtn.hidden = !(n > 0);
  }

  async function refreshPrefs() {
    try {
      const r = await fetch(API + '/prefs');
      const d = await r.json();
      if (d && d.code === 0) {
        ai.prefs = d.data;
        renderPrefs();
        updatePrefsBadge(d.data.total_choices || 0);
        if (d.recovered) NS.ui.toast('审美画像文件损坏，已重置为空', 'warn');
      }
    } catch (e) { /* 后端不可用：画像面板留空 */ }
  }

  function renderPrefs() {
    const list = $('ai-prefs-list');
    if (!list) return;
    const s = ai.prefs;
    list.innerHTML = '';
    if (!s || !Array.isArray(s.axes)) return;
    const appliedSet = new Set((s.applied || []).map(a => a.axis));
    for (const ax of s.axes) {
      const row = el('div', 'ai-pref-row');
      const name = el('span', 'ai-pref-axis');
      name.textContent = ax.label;
      const valWrap = el('div');
      const val = el('span', 'ai-pref-val ' + (ax.bias ? '' : 'none'));
      if (ax.bias) {
        val.textContent = `${ax.bias_label}（置信度 ${Math.round((ax.confidence || 0) * 100)}%）`;
        if (appliedSet.has(ax.axis)) {
          const on = el('span', 'ai-pref-on');
          on.textContent = ' · 已生效';
          val.appendChild(on);
        }
      } else {
        val.textContent = '暂无倾向';
      }
      const bar = el('div', 'ai-pref-bar');
      const fill = el('i');
      fill.style.width = Math.round((ax.confidence || 0) * 100) + '%';
      bar.appendChild(fill);
      valWrap.append(val, bar);
      row.append(name, valWrap);
      if (ax.bias) {
        const btn = el('button', 'ai-pref-reset');
        btn.type = 'button';
        btn.textContent = '拉回均衡';
        btn.addEventListener('click', () => resetPrefs(ax.axis));
        row.appendChild(btn);
      } else {
        row.appendChild(el('span'));
      }
      list.appendChild(row);
    }
    updatePrefsBadge(s.total_choices || 0);
  }

  async function resetPrefs(axis) {
    if (!axis && !window.confirm('清空后，后续出图不再参考历史选择。确定清空？')) return;
    try {
      const resp = await fetch(API + '/prefs/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(axis ? { confirm: true, axis } : { confirm: true }),
      });
      const d = await resp.json().catch(() => ({}));
      if (!d || d.code !== 0) { NS.ui.toast((d && d.msg) || '画像保存失败', 'err'); return; }
      ai.prefs = d.data;
      renderPrefs();
      NS.ui.toast(axis ? '已拉回均衡' : '画像已清空', 'ok');
    } catch (e) {
      NS.ui.toast('画像保存失败', 'err');
    }
  }

  /* ---------- 提示词查看（用户原文 / 实际发送 / 组装输入，spec-03 §3.1、04 册 §4.3） ---------- */
  function assemblyInputText(r) {
    const m = r && r.prompt_meta && typeof r.prompt_meta === 'object' ? r.prompt_meta : null;
    if (!m) return '（该结果未保存组装输入，可能由旧版本生成）';
    const applied = Array.isArray(m.prefsApplied) && m.prefsApplied.length
      ? m.prefsApplied.map(a => axisBiasPhrase(a.axis, a.bias) || (a.axis + '-' + a.bias)).join('、')
      : '无';
    const snapApplied = m.prefsSnapshot && Array.isArray(m.prefsSnapshot.applied)
      ? m.prefsSnapshot.applied : [];
    const lines = [
      '提示词版本：' + (m.promptVersion || '—'),
      '细节档：' + (m.detail || r.detail || '—'),
      '偏好档位：' + (applied !== '无' ? applied : (snapApplied.length
        ? snapApplied.map(a => a.axis + '-' + a.bias).join('、') : '无')),
      '变体侧重：' + (r.variant_label || '基准版'),
      '变体补丁：' + (m.variantPatch || '（无）'),
      '命中重复词：' + (Array.isArray(m.duplicateTerms) && m.duplicateTerms.length
        ? m.duplicateTerms.join('、') : '无'),
      '批次：' + (Number(m.batch) || 1) + ' 张 · 第 ' + ((Number(m.variantIndex) || 0) + 1) + ' 张',
    ];
    if (m.truncated) lines.push('提示词已截断到 200 字');
    return lines.join('\n');
  }

  function openPromptViewer(r) {
    const overlay = el('div', 'ai-vmask');
    overlay.classList.add('show');
    const modal = el('div', 'ai-vmodal');
    const title = el('div', 'modal-title');
    title.textContent = '本次发送的完整提示词';
    const note = el('div', 'ai-vnote');
    note.textContent = r.variant_label ? '变体：' + r.variant_label : '变体：基准版';
    const user = el('div', 'ai-vnote');
    user.textContent = '用户原文：' + (r.prompt || r.user_prompt || '（未记录）');
    const pre = el('pre', 'ai-prompt-pre');
    pre.textContent = r.prompt_used || '（该结果未保存提示词，可能由旧版本生成）';
    const metaTitle = el('div', 'ai-vnote');
    metaTitle.textContent = '组装输入（为什么发的是这段提示词）';
    const meta = el('div', 'ai-prompt-meta');
    meta.textContent = assemblyInputText(r);
    const ops = el('div', 'modal-ops');
    const copy = el('button', 'btn primary');
    copy.type = 'button';
    copy.textContent = '复制到剪贴板';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(r.prompt_used || '');
        NS.ui.toast('已复制，可粘贴到其他生图工具复现', 'ok');
      } catch (e) {
        NS.ui.toast('复制失败：请手动选择文本复制', 'warn');
      }
    });
    const closeBtn = el('button', 'btn');
    closeBtn.type = 'button';
    closeBtn.textContent = '关闭';
    ops.append(copy, closeBtn);
    modal.append(title, note, user, pre, metaTitle, meta, ops);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const onKey = e => { if (e.key === 'Escape') close(); };
    function close() {
      document.removeEventListener('keydown', onKey);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    closeBtn.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
  }

  /* ---------- 矢量化弹窗 ---------- */
  /* 通用弹窗壳：文生图与对位图直传共用。cfg.request(endpoint, body) 返回 fetch Promise；
   * cfg.onConfirm(svg, { threshold, auto, invert, preset }) 在确认时回调。 */
  function openVectorizeCore(cfg) {
    const overlay = el('div', 'ai-vmask');
    overlay.classList.add('show');
    const modal = el('div', 'ai-vmodal');
    const title = el('div', 'modal-title'); title.textContent = '矢量化转 SVG';
    const note = el('div', 'ai-vnote'); note.textContent = cfg.note || '默认自动阈值；可切手动、反相或换预设。确认后载入「源文件」并触发渲染。';

    const ctl1 = el('div', 'slider-ctrl');
    const autoBtn = el('button', 'btn'); autoBtn.type = 'button'; autoBtn.textContent = '自动';
    const lbl = el('span', 'lbl'); lbl.textContent = '黑白阈值';
    const slider = el('input'); slider.type = 'range'; slider.min = 1; slider.max = 254; slider.step = 1; slider.value = 128; slider.disabled = true;
    const num = el('input', 'num'); num.type = 'number'; num.min = 1; num.max = 254; num.step = 1; num.value = 128; num.disabled = true;
    ctl1.append(autoBtn, lbl, slider, num);

    const ctl2 = el('div', 'ai-vrow');
    const invLabel = el('label', 'check-row');
    const inv = el('input'); inv.type = 'checkbox';
    invLabel.append(inv, document.createTextNode(' 反相（黑底白线）'));
    const seg = el('div', 'seg sub-seg ai-vpreset');
    const lineBtn = el('button'); lineBtn.type = 'button'; lineBtn.textContent = '线稿'; lineBtn.dataset.preset = 'line'; lineBtn.classList.add('active');
    const cleanBtn = el('button'); cleanBtn.type = 'button'; cleanBtn.textContent = '去碎屑'; cleanBtn.dataset.preset = 'clean';
    seg.append(lineBtn, cleanBtn);
    ctl2.append(invLabel, seg);

    const stats = el('div', 'ai-vstats'); stats.textContent = '准备中…';
    const preview = el('div', 'ai-vpreview');
    const pimg = el('img'); pimg.alt = '矢量化预览';
    const busy = el('div', 'ai-vloading'); busy.textContent = '矢量化中…';
    preview.append(pimg, busy);

    const ops = el('div', 'modal-ops');
    const cancel = el('button', 'btn'); cancel.type = 'button'; cancel.textContent = '取消';
    const confirm = el('button', 'btn primary'); confirm.type = 'button'; confirm.textContent = '确认加载到画布'; confirm.disabled = true;
    ops.append(cancel, confirm);

    modal.append(title, note, ctl1, ctl2, stats, preview, ops);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    let currentSvg = '';
    let seq = 0;
    let abortCtrl = null;
    let timer = 0;
    let loading = true;
    let auto = true;
    let invert = false;
    let preset = 'line';
    let lastThreshold = 128;

    function setControls() {
      autoBtn.classList.toggle('primary', auto);
      autoBtn.textContent = auto ? '自动' : '手动';
      slider.disabled = auto;
      num.disabled = auto;
      inv.checked = invert;
      lineBtn.classList.toggle('active', preset === 'line');
      cleanBtn.classList.toggle('active', preset === 'clean');
    }

    function setLoading(on) {
      loading = on;
      busy.hidden = !on;
      confirm.disabled = on || !currentSvg;
    }

    function dataUrl(svg) {
      return 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)));
    }

    async function request() {
      const my = ++seq;
      if (abortCtrl) { try { abortCtrl.abort(); } catch (e) { /* 忽略 */ } }
      abortCtrl = new AbortController();
      setLoading(true);
      try {
        const resp = await cfg.request({ auto, invert, preset, sliderValue: Number(slider.value), signal: abortCtrl.signal });
        if (my !== seq) return;
        /* 非 JSON 响应（404/405/非 API 路径）：多为后端未重启或版本过旧，给出可操作的提示 */
        const text = await resp.text();
        let d = null;
        try { d = JSON.parse(text); } catch (e) { /* 非 JSON，走下方分支 */ }
        if (!d || typeof d !== 'object') {
          currentSvg = '';
          pimg.removeAttribute('src');
          const hint = resp.status === 404 || resp.status === 405
            ? `接口不可用（HTTP ${resp.status}）：请重启后端 node server/server.js 后重试`
            : `后端返回非 JSON（HTTP ${resp.status}）`;
          stats.textContent = '失败：' + hint;
          NS.ui.toast(hint, 'err');
          setLoading(false);
          return;
        }
        if (d.code !== 0) {
          currentSvg = '';
          pimg.removeAttribute('src');
          stats.textContent = '失败：' + (d.msg || '未知错误');
          NS.ui.toast(d.msg || '矢量化失败', 'err');
          setLoading(false);
          return;
        }
        currentSvg = d.data.svg;
        lastThreshold = d.data.threshold_used;
        if (auto) { slider.value = lastThreshold; num.value = lastThreshold; }
        pimg.src = dataUrl(currentSvg);
        stats.textContent = `${d.data.auto ? '自动' : '手动'} · 阈值 ${d.data.threshold_used} · ${d.data.paths} 条路径 · ${d.data.ms}ms · ${d.data.preset}`;
        setLoading(false);
      } catch (e) {
        if (my !== seq || (e && e.name === 'AbortError')) return;
        const offline = e && e.name === 'TypeError';
        stats.textContent = '失败：' + (offline ? '后端未启动' : '请求异常');
        NS.ui.toast(offline ? '连不上后端：请运行 node server/server.js' : '矢量化请求失败', 'err');
        setLoading(false);
      }
    }

    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(request, 200);
    }

    autoBtn.addEventListener('click', () => { auto = !auto; setControls(); if (auto) request(); });
    slider.addEventListener('input', () => { auto = false; num.value = slider.value; setControls(); schedule(); });
    num.addEventListener('change', () => {
      let v = Number(num.value);
      if (!Number.isFinite(v)) { num.value = lastThreshold; return; }
      v = Math.round(clampRange(v, 1, 254));
      num.value = v; slider.value = v;
      auto = false; setControls(); request();
    });
    inv.addEventListener('change', () => { invert = inv.checked; request(); });
    lineBtn.addEventListener('click', () => { if (preset === 'line') return; preset = 'line'; setControls(); request(); });
    cleanBtn.addEventListener('click', () => { if (preset === 'clean') return; preset = 'clean'; setControls(); request(); });

    cancel.addEventListener('click', () => closeVectorize());
    confirm.addEventListener('click', () => {
      if (loading || !currentSvg) { NS.ui.toast('请等待当前预览完成', 'warn'); return; }
      closeVectorize();
      cfg.onConfirm(currentSvg, { threshold: lastThreshold, auto: auto, invert: invert, preset: preset });
    });
    overlay.addEventListener('click', e => { if (e.target === overlay) closeVectorize(); });
    const onKey = e => { if (e.key === 'Escape') closeVectorize(); };
    document.addEventListener('keydown', onKey);

    function closeVectorize() {
      clearTimeout(timer);
      if (abortCtrl) { try { abortCtrl.abort(); } catch (e) { /* 忽略 */ } }
      document.removeEventListener('keydown', onKey);
      overlay.classList.remove('show');
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    setControls();
    setLoading(true);
    request();
  }

  function openVectorize(result) {
    openVectorizeCore({
      note: '默认自动阈值；可切手动、反相或换预设。确认后载入「源文件」并触发渲染。',
      request({ auto, invert, preset, sliderValue, signal }) {
        const body = { imageId: result.asset_id || result.id, autoThreshold: auto, invert, preset };
        if (!auto) body.threshold = sliderValue;
        return fetch(API + '/vectorize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        });
      },
      onConfirm(svg, v) {
        const aiMeta = {
          assetId: result.asset_id || result.id || '',
          generationId: result.generation_id || '',
          prompt: result.prompt || '',
          prompt_used: result.prompt_used || '',
          promptUsed: result.prompt_used || '',
          variant: result.variant_label || '',
          provider: result.provider || '',
          model: result.model || '',
          size: result.size || '',
          detail: result.detail || 'standard',
          vectorize: { threshold: v.threshold, auto: v.auto, invert: v.invert, preset: v.preset },
          generatedAt: result.created_at || new Date().toISOString(),
        };
        handlers.onFile(svg, 'AI生成线稿.svg', 'ai-generate', aiMeta);
        NS.ui.toast('已载入 AI 线稿 SVG，开始渲染', 'ok');
      },
    });
  }

  /* ---------- 位图直传矢量化（源文件卡 PNG/JPG 导入） ---------- */
  function bytesToBase64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function importRasterImage(bytes, mime, name) {
    if (!bytes || !bytes.length) { NS.ui.toast('图片为空', 'warn'); return; }
    const svgName = String(name || '图片.svg').replace(/\.(png|jpe?g)$/i, '') + '.svg';
    openVectorizeCore({
      note: '本地图片将灰度化并矢量化成黑白线稿（彩色图会转黑白）。可切手动、反相或换预设。确认后载入「源文件」并触发渲染。',
      request({ auto, invert, preset, sliderValue, signal }) {
        const body = { mime, data: bytesToBase64(bytes), autoThreshold: auto, invert, preset };
        if (!auto) body.threshold = sliderValue;
        return fetch(API + '/vectorize-image', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        });
      },
      onConfirm(svg) {
        handlers.onFile(svg, svgName, 'raster-import', null);
        NS.ui.toast('已矢量化位图并载入画布，开始渲染', 'ok');
      },
    });
  }

  /* ---------- 初始化 ---------- */
  function init(_state, h) {
    handlers = h;

    // 提示词、细节度、生成数量持久化
    try {
      const saved = localStorage.getItem(PROMPT_KEY);
      if (saved) { $('ai-prompt').value = saved.slice(0, maxPrompt()); }
      const savedDetail = localStorage.getItem(DETAIL_KEY);
      if (savedDetail) setDetail(savedDetail, false);
      const savedN = Number(localStorage.getItem(VARIANT_N_KEY));
      if (Number.isFinite(savedN) && savedN >= 1) ai.batch = Math.round(savedN);
    } catch (e) { /* 忽略 */ }
    syncPromptCount();
    syncRepeatHint();
    setDetail(ai.detail, false);

    let promptTimer = 0;
    $('ai-prompt').addEventListener('input', () => {
      syncPromptCount();
      syncRepeatHint();
      clearTimeout(promptTimer);
      promptTimer = setTimeout(() => {
        try { localStorage.setItem(PROMPT_KEY, $('ai-prompt').value); } catch (e) { /* 忽略 */ }
      }, 300);
    });

    // 高级参数：生成数量 1–4（上游 n 不可用，逐张请求；每张带不同变体）
    batchSlider = makeLocalSlider($('ai-batch-slider'), {
      label: '生成数量（张）', min: 1, max: DEFAULT_LIMITS.max_batch, step: 1, value: ai.batch,
    }, v => setBatch(v, true));
    setBatch(ai.batch, false);

    // 细节程度三档
    document.querySelectorAll('#ai-detail-seg button').forEach(b => {
      b.addEventListener('click', () => setDetail(b.dataset.detail, true));
    });

    // 快捷模板
    $('ai-template').addEventListener('change', () => {
      const v = $('ai-template').value;
      if (!v) return;
      $('ai-prompt').value = v;
      $('ai-template').value = '';
      syncPromptCount();
      syncRepeatHint();
      try { localStorage.setItem(PROMPT_KEY, v); } catch (e) { /* 忽略 */ }
    });

    // 按钮
    $('ai-generate').addEventListener('click', () => generateBatch(plannedCount() || ai.batch));
    $('ai-cancel').addEventListener('click', cancelGenerate);
    $('ai-clear').addEventListener('click', () => {
      $('ai-prompt').value = '';
      syncPromptCount();
      syncRepeatHint();
      try { localStorage.removeItem(PROMPT_KEY); } catch (e) { /* 忽略 */ }
    });
    $('ai-model').addEventListener('change', () => { applyConfigured(); updateStatus(); });

    const resetAll = $('ai-prefs-reset');
    if (resetAll) resetAll.addEventListener('click', () => resetPrefs(''));

    refreshStatus();
    restoreResults();
    refreshPrefs();
    initHistory();
  }

  NS.ai = { init, importRasterImage };
})();
