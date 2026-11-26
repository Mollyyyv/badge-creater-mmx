/*!
 * ai.js — AI 文生图模块（砺安工作台左侧面板）
 * 链路：提示词输入 → 后端代理逐张生成（mock/doubao/openai）→ 预览校验
 *       → 后端 vtracer 矢量化（可调阈值）→ 自动载入源文件并触发 SDF 渲染
 *
 * P0 变更：主体前置提示词（后端组装）、逐张批量、取消/计时、模型与额度诚实。
 * 依赖：NS.ui（toast）、handlers.onFile（复用 loadSvg 装载 SVG）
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
  const API = '/api/ai';
  const DEFAULT_LIMITS = { max_prompt: 120, max_batch: 2, sizes: ['1024x1024', '2048x2048'] };

  const ai = {
    batch: 1,
    detail: 'standard',
    results: [],
    generating: false,
    quota: null,
    provider: '',
    configured: null,
    limits: { ...DEFAULT_LIMITS },
    controller: null,
    cancelled: false,
    startedAt: 0,
    timer: 0,
    lastElapsed: 0,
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
    return { row, slider, num, set(v) { const c = snap(v); slider.value = c; num.value = fmtVal(c, cfg.step); last = c; } };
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
  }

  function updateStatus() {
    const s = $('ai-status');
    if (!s) return;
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
    s.textContent = `模型：${modelLabel()} · 今日 ${used}/${limit} · 剩余 ${remain} · 上次 ${last}`;
    s.classList.toggle('warn', !!q && q.remain <= 2);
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
        applyConfigured();
        updateStatus();
        syncButtons();
        syncPromptCount();
      }
    } catch (e) {
      const s = $('ai-status');
      if (s) {
        s.textContent = '后端未启动：请运行 node server/server.js';
        s.classList.add('warn');
      }
    }
  }

  /* ---------- 提示词 ---------- */
  function syncPromptCount() {
    const t = $('ai-prompt');
    const c = $('ai-prompt-count');
    if (!t || !c) return;
    const max = (ai.limits && ai.limits.max_prompt) || 120;
    c.textContent = t.value.length + '/' + max;
    c.classList.toggle('over', t.value.length > max);
  }

  function setDetail(v, persist) {
    if (!['simple', 'standard', 'rich'].includes(v)) return;
    ai.detail = v;
    document.querySelectorAll('#ai-detail-seg button').forEach(b => {
      b.classList.toggle('active', b.dataset.detail === v);
    });
    if (persist) { try { localStorage.setItem(DETAIL_KEY, v); } catch (e) { /* 忽略 */ } }
  }

  /* ---------- 生成 ---------- */
  async function generateBatch(n) {
    if (ai.generating) return;
    const promptEl = $('ai-prompt');
    const prompt = (promptEl.value || '').trim();
    if (!prompt) { NS.ui.toast('请先输入徽章图案描述', 'warn'); promptEl.focus(); return; }
    const maxPrompt = (ai.limits && ai.limits.max_prompt) || 120;
    if (prompt.length > maxPrompt) { NS.ui.toast(`提示词最多 ${maxPrompt} 字`, 'warn'); return; }
    if (!selectedConfigured()) { NS.ui.toast('当前模型未配置，请先在 server/.env 填写或切换内置示例', 'err'); return; }

    const model = $('ai-model').value;
    const size = $('ai-size').value;
    const detail = ai.detail;
    const maxBatch = (ai.limits && ai.limits.max_batch) || 2;
    const count = Math.max(1, Math.min(maxBatch, Number(n) || 1));

    ai.generating = true;
    ai.cancelled = false;
    ai.startedAt = Date.now();
    const banner = $('ai-banner');
    if (banner) banner.hidden = true;
    startTimer();
    syncButtons();

    try {
      for (let i = 0; i < count; i++) {
        if (ai.cancelled) break;
        if (ai.quota && ai.quota.remain <= 0) { NS.ui.toast('今日额度已用完', 'warn'); break; }

        const ctrl = new AbortController();
        ai.controller = ctrl;
        const timeout = setTimeout(() => { try { ctrl.abort('timeout'); } catch (e) { /* 忽略 */ } }, 130000);
        try {
          const resp = await fetch(API + '/text2image', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, prompt, size, detail }),
            signal: ctrl.signal,
          });
          const d = await resp.json().catch(() => ({}));
          if (d.code !== 0) {
            NS.ui.toast(d.msg || '生成失败', 'err');
            if (d.quota) { ai.quota = d.quota; updateStatus(); }
            if (d.code === 10001) break;
            continue;
          }
          ai.quota = d.quota || ai.quota;
          ai.provider = d.provider || ai.provider;
          if (d.elapsed_ms) ai.lastElapsed = d.elapsed_ms / 1000;

          const item = (d.data && d.data[0]) || null;
          if (item) {
            addResult({
              id: item.id || String(item.img_url || '').split('/').pop(),
              img_url: item.img_url,
              is_valid: item.is_valid,
              color_ratio: item.color_ratio,
              note: item.note,
              provider: d.provider,
              model: d.model,
              prompt,
              size,
              detail,
              created_at: new Date().toISOString(),
            });
          }
          if (banner) banner.hidden = d.provider !== 'mock';
        } catch (err) {
          if (ai.cancelled) break;
          if (ctrl.signal.reason === 'timeout') NS.ui.toast('请求超时（130s），请重试', 'err');
          else NS.ui.toast('请求失败：请确认后端已启动（node server/server.js）', 'err');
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
    }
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

  function createCard(r) {
    const card = el('div', 'ai-card');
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
    const idx = el('span', 'ai-badge muted');
    idx.textContent = '#' + (ai.results.indexOf(r) + 1);
    right.append(provider, idx);
    meta.append(badge, right);

    const ops = el('div', 'btn-row');
    const vBtn = el('button', 'btn primary'); vBtn.type = 'button'; vBtn.textContent = '矢量化转 SVG'; vBtn.style.flex = '1';
    vBtn.addEventListener('click', () => openVectorize(r));
    const reBtn = el('button', 'btn'); reBtn.type = 'button'; reBtn.textContent = '重生成';
    reBtn.addEventListener('click', () => regenerate(r));
    ops.append(vBtn, reBtn);

    const ops2 = el('div', 'btn-row ai-card-ops2');
    const dl = el('a', 'btn'); dl.textContent = '下载'; dl.style.flex = '1';
    dl.href = r.img_url + '?download=1';
    dl.setAttribute('download', '');
    const del = el('button', 'btn'); del.type = 'button'; del.textContent = '删除';
    del.addEventListener('click', () => removeResult(r, card));
    ops2.append(dl, del);

    card.append(img, meta, ops, ops2);
    return card;
  }

  function persistResults() {
    try {
      const refs = ai.results.slice(0, 20).map(r => ({
        id: r.id, img_url: r.img_url, provider: r.provider, model: r.model,
        prompt: r.prompt, size: r.size, detail: r.detail,
        is_valid: r.is_valid, created_at: r.created_at,
      }));
      localStorage.setItem(RESULTS_KEY, JSON.stringify(refs));
    } catch (e) { /* 忽略 */ }
  }

  function addResult(r) {
    ai.results.unshift(r);
    persistResults();
    const wrap = $('ai-results');
    if (wrap) wrap.prepend(createCard(r));
  }

  function removeResult(r, card) {
    const i = ai.results.indexOf(r);
    if (i >= 0) ai.results.splice(i, 1);
    if (card && card.parentNode) card.parentNode.removeChild(card);
    persistResults();
  }

  async function restoreResults() {
    let local = [];
    try { local = JSON.parse(localStorage.getItem(RESULTS_KEY)) || []; } catch (e) { local = []; }
    if (!Array.isArray(local) || !local.length) return;
    try {
      const resp = await fetch(API + '/results?limit=20');
      const d = await resp.json();
      if (d && d.code === 0 && Array.isArray(d.data)) {
        ai.results = d.data;
        renderResults();
        persistResults();
        return;
      }
    } catch (e) { /* 后端不可用 */ }
    // 离线：只展示本地引用，图片可能 404
    ai.results = local;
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

  function renderResults() {
    const wrap = $('ai-results');
    if (!wrap) return;
    wrap.innerHTML = '';
    for (const r of ai.results) wrap.appendChild(createCard(r));
  }

  function regenerate(r) {
    if (ai.generating) return;
    const t = $('ai-prompt');
    if (t) { t.value = r.prompt || ''; syncPromptCount(); }
    if (r.size) $('ai-size').value = r.size;
    setDetail(r.detail || 'standard', true);
    generateBatch(1);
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
        const body = { imageId: result.id, autoThreshold: auto, invert, preset };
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
          prompt: result.prompt || '',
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

    // 提示词与细节度持久化
    try {
      const saved = localStorage.getItem(PROMPT_KEY);
      if (saved) { $('ai-prompt').value = saved.slice(0, DEFAULT_LIMITS.max_prompt); }
      const savedDetail = localStorage.getItem(DETAIL_KEY);
      if (savedDetail) setDetail(savedDetail, false);
    } catch (e) { /* 忽略 */ }
    syncPromptCount();
    setDetail(ai.detail, false);

    let promptTimer = 0;
    $('ai-prompt').addEventListener('input', () => {
      syncPromptCount();
      clearTimeout(promptTimer);
      promptTimer = setTimeout(() => {
        try { localStorage.setItem(PROMPT_KEY, $('ai-prompt').value); } catch (e) { /* 忽略 */ }
      }, 300);
    });

    // 高级参数：生成数量 1–2（上游 n 不可用，逐张请求）
    batchSlider = makeLocalSlider($('ai-batch-slider'), { label: '生成数量', min: 1, max: 2, step: 1, value: ai.batch }, v => { ai.batch = Math.round(v); });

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
      try { localStorage.setItem(PROMPT_KEY, v); } catch (e) { /* 忽略 */ }
    });

    // 按钮
    $('ai-generate').addEventListener('click', () => generateBatch(ai.batch));
    $('ai-cancel').addEventListener('click', cancelGenerate);
    $('ai-clear').addEventListener('click', () => {
      $('ai-prompt').value = '';
      syncPromptCount();
      try { localStorage.removeItem(PROMPT_KEY); } catch (e) { /* 忽略 */ }
    });
    $('ai-model').addEventListener('change', () => { applyConfigured(); updateStatus(); });

    refreshStatus();
    restoreResults();
  }

  NS.ai = { init, importRasterImage };
})();
