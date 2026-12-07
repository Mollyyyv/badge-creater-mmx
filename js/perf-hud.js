/*!
 * perf-hud.js — 性能观测 HUD 与计数器（2026-12-07）
 *
 * 为什么需要：没有基线的优化无法判定"变快/变慢"。本模块把关键计数与帧时间
 * 暴露到 window.Badge.perf，并支持 index.html?perf=1 在右上角显示只读 HUD。
 *
 * 契约（04-perf-budget.md §3 / roles.md §2.5）：
 *   start()/stop()            一次测量窗口
 *   snapshot()                { p50, p95, p99, max, frames, counters }
 *   runScenario(name)         供 scripts/perf-baseline.mjs 通过 CDP 调用
 *   counters                  { thumbBuilt, thumbHit, glExtract, bakeFull, atlasBuild, domListRebuild }
 *
 * 成本：环形缓冲 600 项、只存数字，不分配对象（避免自身成为 GC 抖动源）。
 * 未加 ?perf=1 时仍采样（<0.05ms/帧），但不渲染 HUD。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const CAP = 600;                 // ≈10 秒 @60fps
  const buf = new Float32Array(CAP);
  let head = 0, count = 0;

  const counters = {
    thumbBuilt: 0, thumbHit: 0, glExtract: 0, bakeFull: 0,
    atlasBuild: 0, domListRebuild: 0, hoverPick: 0, syncCalls: 0,
  };
  const base = Object.assign({}, counters);

  let enabled = false;
  let hud = null;
  let lastFrameAt = 0;
  let timer = 0;

  const now = () => (typeof performance !== 'undefined' && performance.now
    ? performance.now() : Date.now());

  /* ---------------- 采样 ---------------- */
  function frameTick() {
    if (!enabled) return;
    const t = now();
    if (lastFrameAt) {
      const dt = t - lastFrameAt;
      /* 合理性过滤：0 或 >1s 视为暂停/切后台，不纳入统计 */
      if (dt > 0 && dt < 1000) {
        buf[head] = dt;
        head = (head + 1) % CAP;
        if (count < CAP) count++;
      }
    }
    lastFrameAt = t;
  }

  function percentiles() {
    if (!count) return { p50: 0, p95: 0, p99: 0, max: 0, frames: 0 };
    const arr = Array.prototype.slice.call(buf, 0, count).sort((a, b) => a - b);
    const at = q => arr[Math.min(arr.length - 1, Math.floor(arr.length * q))];
    return {
      p50: +at(0.5).toFixed(2), p95: +at(0.95).toFixed(2),
      p99: +at(0.99).toFixed(2), max: +arr[arr.length - 1].toFixed(2),
      frames: count,
    };
  }

  /* ---------------- 计数器 ---------------- */
  function bump(name, n) {
    if (!Object.prototype.hasOwnProperty.call(counters, name)) return;
    counters[name] += (n == null ? 1 : n);
  }

  function snapshot() {
    const p = percentiles();
    const delta = {};
    for (const k of Object.keys(counters)) delta[k] = counters[k] - (base[k] || 0);
    return Object.assign(p, {
      counters: delta,
      total: Object.assign({}, counters),
      scheduler: NS.scheduler ? NS.scheduler.stats() : null,
    });
  }

  function reset() {
    head = 0; count = 0; lastFrameAt = 0;
    for (const k of Object.keys(counters)) base[k] = counters[k];
  }

  /* ---------------- 测量窗口 ---------------- */
  function start() {
    if (!enabled) {
      enabled = true;
      lastFrameAt = 0;
      const loop = () => { frameTick(); if (enabled) requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    }
    reset();
    if (NS.scheduler && NS.scheduler.resetStats) NS.scheduler.resetStats();
    return true;
  }

  function stop() {
    enabled = false;
    const out = snapshot();
    return out;
  }

  /**
   * 跑一个基准场景（由 CDP 脚本调用）。
   * 场景只负责"造画面 + 产生输入"，测量本身由 start/stop 负责。
   * @param name 'idle' | 'pattern-only' | 'text-pattern' | 'hover-fill'
   */
  function runScenario(name) {
    return new Promise(resolve => {
      start();
      const mode = String(name || 'idle');
      const wait = ms => new Promise(r => setTimeout(r, ms));
      const fireMove = (dx) => {
        const el = document.getElementById('canvas-wrap');
        if (!el) return;
        const r = el.getBoundingClientRect();
        const ev = new PointerEvent('pointermove', {
          clientX: r.left + r.width / 2 + dx, clientY: r.top + r.height / 2, bubbles: true,
        });
        el.dispatchEvent(ev);
      };
      const iv = setInterval(() => {
        const t = performance.now();
        fireMove(Math.sin(t / 120) * 80);
      }, 16);
      const ms = mode === 'idle' ? 2000 : 3000;
      wait(ms).then(() => {
        clearInterval(iv);
        resolve(stop());
      });
    });
  }

  /* ---------------- HUD ---------------- */
  function ensureHud() {
    if (hud) return hud;
    hud = document.createElement('div');
    hud.id = 'perf-hud';
    hud.style.cssText = [
      'position:fixed', 'top:8px', 'right:8px', 'z-index:9999',
      'background:rgba(16,20,28,.86)', 'color:#cfe3ff', 'font:11px/1.5 ui-monospace,monospace',
      'padding:8px 10px', 'border-radius:8px', 'pointer-events:none',
      'white-space:pre', 'box-shadow:0 4px 16px rgba(0,0,0,.3)',
    ].join(';');
    document.body.appendChild(hud);
    return hud;
  }

  function paintHud() {
    if (!hud) return;
    const s = snapshot();
    const c = s.counters, sc = s.scheduler;
    const occ = sc ? (sc.maxFlushMs || 0) : 0;
    const flag = occ > 12 ? ' [超预算]' : '';
    hud.textContent =
      'FPS ' + (s.p50 > 0 ? Math.round(1000 / s.p50) : '—') +
      '  frame P50 ' + s.p50 + ' / P95 ' + s.p95 + ' ms\n' +
      'flush max ' + occ.toFixed(1) + 'ms  flushes ' + (sc ? sc.flushes : 0) +
      '  idleSkip ' + (sc ? sc.idleSkips : 0) + flag + '\n' +
      'thumb ' + c.thumbBuilt + ' built  extract ' + c.glExtract +
      '  bake ' + c.bakeFull + '  atlas ' + c.atlasBuild + '\n' +
      'domRebuild ' + c.domListRebuild + '  hover ' + c.hoverPick + '  sync ' + c.syncCalls +
      (sc ? '\nerrors ' + JSON.stringify(sc.stageErrors) : '');
  }

  function boot() {
    const on = typeof location !== 'undefined' && /[?&]perf=1\b/.test(location.search || '');
    if (!on) return;
    ensureHud();
    /* 要先采样才能显示数字；start() 会清零，这里只开采样不清零 */
    enabled = true;
    lastFrameAt = 0;
    const loop = () => { frameTick(); paintHud(); if (enabled) requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
    timer = setInterval(paintHud, 250);
  }

  /* ================= ?diag=1：文本渲染诊断面板 =================
   *
   * 用途：不开控制台也能看到「文字为什么看不见」。很多排查失败是因为
   * 用户不知道要按 F12 去控制台粘命令，或者现场不方便。
   * 用法：在地址栏的 URL 末尾加 &diag=1 后回车（例如
   *       http://127.0.0.1:8080/index.html?diag=1），右上角会出现诊断面板。
   * 面板每 500ms 刷新一次，直接显示 verdict 与关键字段。 */
  function bootDiag() {
    const on = typeof location !== 'undefined' && /[?&]diag=1\b/.test(location.search || '');
    if (!on) return;
    const box = document.createElement('div');
    box.id = 'diag-panel';
    box.style.cssText = [
      'position:fixed', 'top:8px', 'left:8px', 'z-index:10000', 'max-width:520px',
      'background:rgba(16,20,28,.92)', 'color:#cfe3ff', 'font:12px/1.55 ui-monospace,monospace',
      'padding:10px 12px', 'border-radius:8px', 'white-space:pre-wrap', 'word-break:break-all',
      'box-shadow:0 6px 20px rgba(0,0,0,.35)', 'pointer-events:none',
    ].join(';');
    document.body.appendChild(box);
    let probeCache = null, probeAt = 0;
    /* 页面稳定后再跑探针（首帧纹理可能未就绪）；之后每 3s 刷新一次 */
    setInterval(() => { probeCache = null; }, 3000);
    const paint = () => {
      try {
        const NSb = window.Badge || {};
        if (!NSb.debug || !NSb.debug.textRenderReport) { box.textContent = '等待 Badge.debug 就绪…'; return; }
        const r = NSb.debug.textRenderReport();
        const lines = [];
        lines.push('【文本渲染诊断】');
        lines.push('verdict: ' + (Array.isArray(r.verdict) ? r.verdict.join('\n           ') : String(r.verdict)));
        lines.push('layers=' + r.layers + '  uTextOn=' + r.uTextOn);
        lines.push('atlas=' + JSON.stringify(r.atlas));
        lines.push('sprite=' + JSON.stringify(r.sprite));
        lines.push('uvScale=' + JSON.stringify(r.uniform && r.uniform.uTextUvScale));
        lines.push('box=' + JSON.stringify(r.boxExtent));
        if (Array.isArray(r.baked)) {
          lines.push('框位图（' + r.baked.length + ' 个）：');
          for (const b of r.baked.slice(0, 6)) {
            lines.push('  ' + b.box + ' 层显=' + b.layerVisible + ' 框显=' + b.boxVisible +
              ' 有位图=' + b.hasBitmap + ' 尺寸=' + b.bmSize + ' 覆盖=' + b.coverage +
              ' rect=' + JSON.stringify(b.rect) + ' 内容="' + b.content + '"');
          }
        }
        if (NSb.layerThumb) {
          const lf = NSb.layerThumb.lastFail;
          lines.push('thumb lastPath=' + NSb.layerThumb.lastPath +
            '  lastFail=' + (lf && lf.reason ? lf.kind + ':' + lf.reason : '—'));
        }
        /* 决定性探针：单独渲染文本 Pass 能否出像素。
         * readPixels 是全画布读回，太重，只在页面稳定后跑一次（之后复用结果）。 */
        if (NSb.renderer && NSb.renderer.probeTextPass) {
          if (!probeCache) {
            probeCache = NSb.renderer.probeTextPass();
            probeAt = Date.now();
          }
          const p = probeCache;
          if (p && !p.error) {
            lines.push('');
            lines.push('【隔离探针】textOnly=' + p.textOnly + '  all=' + p.all +
              '  textVisible=' + p.textVisible + '（' + Math.round((Date.now() - probeAt) / 1000) + 's 前）');
            lines.push('渲染顺序=' + (p.order || []).join(' → '));
            if (p.textOnly > 0) lines.push('→ 文本 Pass 能出像素：问题在合成/遮挡');
            else lines.push('→ 文本 Pass 出不了像素：问题在采样（atlas 内容/UV/丢弃条件）');
          } else if (p) {
            lines.push('probe 出错：' + p.error);
          }
        }
        box.textContent = lines.join('\n');
      } catch (e) {
        box.textContent = '诊断出错：' + (e && e.message ? e.message : e);
      }
    };
    paint();
    setInterval(paint, 500);
  }

  NS.perf = {
    start, stop, snapshot, reset, runScenario, bump, counters,
    get enabled() { return enabled; },
    get hud() { return hud; },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { boot(); bootDiag(); });
  } else {
    boot();
    bootDiag();
  }
})();
