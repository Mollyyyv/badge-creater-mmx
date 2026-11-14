/*!
 * ai.js — AI 文生图模块（砺安工作台左侧面板）
 * 链路：提示词输入 → 后端代理生成（mock/doubao/openai）→ 预览校验
 *       → 后端 vtracer 矢量化（可调阈值）→ 自动载入源文件并触发 SDF 渲染
 * 依赖：NS.ui（toast）、handlers.onFile（复用 loadSvg 装载 SVG）
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  let state = null;
  let handlers = null;
  let batchSlider = null;
  let strengthSlider = null;
  let vectorizeCtx = null; // { result, svg, threshold, overlay }

  const $ = id => document.getElementById(id);
  const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };

  const PROMPT_KEY = 'badge.aiPrompt';
  const API = '/api/ai';

  const ai = {
    batch: 2,
    strength: 0.5,
    results: [],
    generating: false,
    quota: null,
    provider: '',
  };

  function fmtVal(v, step) {
    if (step >= 1) return String(Math.round(v));
    if (step >= 0.1) return v.toFixed(1);
    return v.toFixed(2);
  }
  function clampRange(v, min, max) { return Math.min(max, Math.max(min, v)); }

  /* 本地滑块（batch / strength，不进全局参数 Store） */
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

  function styleHint(strength) {
    if (strength < 0.4) return '，图案尽量简洁';
    if (strength > 0.6) return '，图案可包含较多细节';
    return '';
  }

  /* ---------- 状态栏 ---------- */
  function updateStatus() {
    const s = $('ai-status');
    if (!s) return;
    const q = ai.quota;
    if (q) {
      s.textContent = `模型：${ai.provider || '—'} · 今日 ${q.today_used} 次 · 剩余 ${q.remain} · 额度 ${q.today_limit}/日`;
      s.classList.toggle('warn', q.remain <= 2);
    } else {
      s.textContent = '模型：— · 今日 0 次 · 剩余 — · 合规 —';
      s.classList.remove('warn');
    }
  }

  async function refreshStatus() {
    try {
      const r = await fetch(API + '/status');
      const d = await r.json();
      if (d && d.code === 0) {
        ai.provider = d.provider || '';
        ai.quota = d.quota;
        updateStatus();
      }
    } catch (e) { /* 忽略 */ }
  }

  /* ---------- 生成 ---------- */
  async function generate(batch) {
    if (ai.generating) return;
    const prompt = $('ai-prompt').value.trim();
    if (!prompt) { NS.ui.toast('请先输入徽章图案描述', 'warn'); return; }

    const model = $('ai-model').value;
    const size = $('ai-size').value;
    const fullPrompt = prompt + styleHint(ai.strength);

    ai.generating = true;
    setGenerateButton(true);
    showLoading(true);
    try {
      const resp = await fetch(API + '/text2image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, prompt: fullPrompt, size, batch }),
      });
      const d = await resp.json().catch(() => ({}));
      if (d.code !== 0) {
        NS.ui.toast(d.msg || '生成失败', 'err');
        if (d.quota) { ai.quota = d.quota; updateStatus(); }
        return;
      }
      ai.quota = d.quota;
      ai.provider = d.provider;
      ai.results = (d.data || []).map(it => ({ id: it.img_url.split('/').pop(), img_url: it.img_url, is_valid: it.is_valid !== false }));
      if (d.fallback) NS.ui.toast('当前模型未配置，已回退内置示例', 'warn');
      else NS.ui.toast('已生成 ' + ai.results.length + ' 张线稿', 'ok');
      renderResults();
    } catch (e) {
      NS.ui.toast('请求失败：请确认已通过 node server/server.js 启动后端', 'err');
    } finally {
      ai.generating = false;
      setGenerateButton(false);
      showLoading(false);
      updateStatus();
    }
  }

  function setGenerateButton(on) {
    const b = $('ai-generate');
    if (!b) return;
    b.disabled = on;
    b.textContent = on ? '生成中…' : '开始生成';
  }

  function showLoading(on) {
    const wrap = $('ai-results');
    if (!wrap) return;
    wrap.querySelectorAll('.ai-loading').forEach(n => n.remove());
    if (on) {
      const l = el('div', 'ai-loading');
      const sp = el('div', 'ai-spinner');
      const t = el('span');
      t.textContent = '正在生成，请稍候（排队 / 额度状态见上方）…';
      l.append(sp, t);
      wrap.appendChild(l);
    }
  }

  /* ---------- 结果渲染 ---------- */
  function renderResults() {
    const wrap = $('ai-results');
    wrap.innerHTML = '';
    if (!ai.results.length) return;
    for (const r of ai.results) {
      const card = el('div', 'ai-card');
      const img = el('img', 'ai-thumb');
      img.src = r.img_url;
      img.alt = 'AI 生成线稿';
      const meta = el('div', 'ai-card-meta');
      const badge = el('span', 'ai-badge ' + (r.is_valid ? 'ok' : 'warn'));
      badge.textContent = r.is_valid ? '合规 · 黑白线稿' : '校验异常';
      const idx = el('span', 'ai-badge ' + (r.is_valid ? 'ok' : 'warn'));
      idx.textContent = '#' + (ai.results.indexOf(r) + 1);
      meta.append(badge);
      const ops = el('div', 'btn-row');
      const vBtn = el('button', 'btn primary'); vBtn.textContent = '矢量化转 SVG'; vBtn.style.flex = '1';
      vBtn.addEventListener('click', () => openVectorize(r));
      const reBtn = el('button', 'btn'); reBtn.textContent = '重生成';
      reBtn.addEventListener('click', () => generate(1));
      ops.append(vBtn, reBtn);
      card.append(img, meta, ops);
      wrap.appendChild(card);
    }
  }

  /* ---------- 矢量化弹窗 ---------- */
  function openVectorize(result) {
    const overlay = el('div', 'ai-vmask');
    overlay.classList.add('show');
    const modal = el('div', 'ai-vmodal');
    const title = el('div', 'modal-title'); title.textContent = '矢量化转 SVG';
    const note = el('div', 'ai-vnote'); note.textContent = '调节黑白阈值可修复断线、杂点；确认后自动载入「源文件」并触发渲染。';
    const ctrl = el('div', 'slider-ctrl');
    const lbl = el('span', 'lbl'); lbl.textContent = '黑白阈值';
    const slider = el('input'); slider.type = 'range'; slider.min = 1; slider.max = 254; slider.step = 1; slider.value = 128;
    const num = el('input', 'num'); num.type = 'number'; num.min = 1; num.max = 254; num.step = 1; num.value = 128;
    ctrl.append(lbl, slider, num);
    const preview = el('div', 'ai-vpreview');
    const pimg = el('img'); pimg.alt = '矢量化预览';
    preview.appendChild(pimg);
    const ops = el('div', 'modal-ops');
    const cancel = el('button', 'btn'); cancel.textContent = '取消';
    const confirm = el('button', 'btn primary'); confirm.textContent = '确认加载到画布';
    ops.append(cancel, confirm);

    modal.append(title, note, ctrl, preview, ops);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    let currentSvg = '';
    let lastThreshold = 128;
    let timer = 0;

    async function runVectorize() {
      const t = Number(slider.value);
      num.value = t;
      pimg.removeAttribute('src');
      try {
        const resp = await fetch(API + '/vectorize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageId: result.id, threshold: t }),
        });
        const d = await resp.json();
        if (d.code !== 0) { NS.ui.toast(d.msg || '矢量化失败', 'err'); return; }
        currentSvg = d.data.svg;
        pimg.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(currentSvg)));
        lastThreshold = t;
      } catch (e) {
        NS.ui.toast('矢量化请求失败', 'err');
      }
    }

    slider.addEventListener('input', () => {
      num.value = slider.value;
      clearTimeout(timer);
      timer = setTimeout(runVectorize, 260);
    });
    num.addEventListener('change', () => {
      let v = Number(num.value);
      if (!Number.isFinite(v)) { num.value = lastThreshold; return; }
      v = Math.round(clampRange(v, 1, 254));
      num.value = v; slider.value = v;
      runVectorize();
    });
    cancel.addEventListener('click', () => closeVectorize());
    confirm.addEventListener('click', () => {
      if (!currentSvg) { NS.ui.toast('请先完成矢量化', 'warn'); return; }
      closeVectorize();
      handlers.onFile(currentSvg, 'AI生成线稿.svg', 'ai-generate');
      NS.ui.toast('已载入 AI 线稿 SVG，开始渲染', 'ok');
    });
    overlay.addEventListener('click', e => { if (e.target === overlay) closeVectorize(); });

    function closeVectorize() {
      overlay.classList.remove('show');
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    runVectorize();
  }

  /* ---------- 初始化 ---------- */
  function init(st, h) {
    state = st;
    handlers = h;

    // 提示词持久化
    try {
      const saved = localStorage.getItem(PROMPT_KEY);
      if (saved) $('ai-prompt').value = saved;
    } catch (e) { /* 忽略 */ }
    let promptTimer = 0;
    $('ai-prompt').addEventListener('input', () => {
      clearTimeout(promptTimer);
      promptTimer = setTimeout(() => {
        try { localStorage.setItem(PROMPT_KEY, $('ai-prompt').value); } catch (e) { /* 忽略 */ }
      }, 300);
    });

    // 高级参数滑块
    batchSlider = makeLocalSlider($('ai-batch-slider'), { label: '生成数量', min: 1, max: 4, step: 1, value: ai.batch }, v => { ai.batch = Math.round(v); });
    strengthSlider = makeLocalSlider($('ai-strength-slider'), { label: '风格强度', min: 0, max: 1, step: 0.05, value: ai.strength }, v => { ai.strength = v; });

    // 快捷模板
    $('ai-template').addEventListener('change', () => {
      const v = $('ai-template').value;
      if (!v) return;
      $('ai-prompt').value = v;
      $('ai-template').value = '';
      try { localStorage.setItem(PROMPT_KEY, v); } catch (e) { /* 忽略 */ }
    });

    // 按钮
    $('ai-generate').addEventListener('click', () => generate(ai.batch));
    $('ai-clear').addEventListener('click', () => {
      $('ai-prompt').value = '';
      try { localStorage.removeItem(PROMPT_KEY); } catch (e) { /* 忽略 */ }
    });

    refreshStatus();
  }

  NS.ai = { init };
})();
