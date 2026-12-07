/*!
 * frame-scheduler.js — 帧级分级调度器（2026-12-07 性能改造核心）
 *
 * 解决的问题（见 plan/2026-12-07_.../01-stall-diagnosis.md R-A）：
 *   main.sync() 是唯一的高频写入口（全仓 69 处调用点），原实现每次调用都**同步**执行
 *   缩略图离屏渲染、覆盖层同步、图层列表重建、文本重烘等重活。一次指针拖拽 60fps →
 *   每秒 60 次全链路。本模块把「写」与「渲染副作用」拆开：调用方只 mark(阶段)，
 *   真正的副作用在**下一个 rAF**里按固定顺序、带预算地执行一次。
 *
 * 契约（roles.md §2.1）：
 *   STAGE.UNIFORM 1  OVERLAY 2  PANEL 4  THUMB 8  REBAKE 16  FULL 31
 *   mark(bits)      位或累积脏标；首次标脏时排一个 rAF
 *   sync(bits)      mark 的别名（main.sync() 用）
 *   flushNow(bits)  同步立即执行（导出、测试、逃生口）
 *   register(stage, fn)   各域注册自己的阶段函数（同阶段可注册多个，按注册顺序执行）
 *   beginBusy()/endBusy() 指针拖拽、滑块输入包围：busy 期跳过 THUMB
 *   get busy()      当前是否在 busy 窗口
 *   stats()         计数器只读视图
 *
 * 硬规则：
 *   1. 顺序固定 UNIFORM → OVERLAY → PANEL → THUMB → REBAKE，不可调（uniform 必须先于 overlay）。
 *   2. 任一阶段抛错被隔离，其余阶段照常执行（不白屏、不中断）。
 *   3. 帧预算 12ms：超预算时 THUMB/REBAKE 重新标脏、顺延到下一帧。
 *   4. busy 看门狗 2s：指针不释放也不会永久冻结缩略图。
 *   5. 页面隐藏（document.hidden）时暂停 THUMB/REBAKE，恢复可见时补一次。
 *   6. 无 requestAnimationFrame 时同步 flush（老环境兜底）。
 *   7. flushNow 重入保护：执行中再次调用直接返回。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const STAGE = {
    UNIFORM: 1 << 0,
    OVERLAY: 1 << 1,
    PANEL: 1 << 2,
    THUMB: 1 << 3,
    REBAKE: 1 << 4,
    FULL: (1 << 5) - 1,
  };

  const ORDER = [STAGE.UNIFORM, STAGE.OVERLAY, STAGE.PANEL, STAGE.THUMB, STAGE.REBAKE];
  const NAME = {
    [STAGE.UNIFORM]: 'uniform', [STAGE.OVERLAY]: 'overlay', [STAGE.PANEL]: 'panel',
    [STAGE.THUMB]: 'thumb', [STAGE.REBAKE]: 'rebake',
  };
  /* 可以顺延的阶段（重活）；UNIFORM/OVERLAY/PANEL 必须本帧完成，否则画面与选框会错位 */
  const DEFERRABLE = STAGE.THUMB | STAGE.REBAKE;

  const FRAME_BUDGET_MS = 12;
  const BUSY_WATCHDOG_MS = 2000;
  /* 连续超预算时放宽 REBAKE 窗口（33 → 66ms），避免每帧都在临界点上反复 */
  const REBAKE_OVERRUN_THRESHOLD = 3;

  const handlers = new Map();     // stage → fn[]
  for (const s of ORDER) handlers.set(s, []);

  let dirty = 0;
  let rafId = 0;
  let flushing = false;
  let busyDepth = 0;
  let busyTimer = 0;
  let overrun = 0;
  let disabled = false;

  const stats = {
    flushes: 0, idleSkips: 0, flushMs: 0, maxFlushMs: 0,
    stageMs: { uniform: 0, overlay: 0, panel: 0, thumb: 0, rebake: 0 },
    stageRuns: { uniform: 0, overlay: 0, panel: 0, thumb: 0, rebake: 0 },
    stageErrors: { uniform: 0, overlay: 0, panel: 0, thumb: 0, rebake: 0 },
    overBudget: 0, watchdog: 0, deferred: 0, hiddenSkips: 0,
  };

  const now = () => (typeof performance !== 'undefined' && performance.now
    ? performance.now() : Date.now());

  function hasRaf() { return typeof requestAnimationFrame === 'function'; }

  function schedule() {
    if (rafId) return;
    if (!hasRaf()) { flush(); return; }
    rafId = requestAnimationFrame(flush);
  }

  function mark(bits) {
    const b = Number(bits) | 0;
    if (!b) return;
    dirty |= (b & STAGE.FULL);
    if (disabled) { flushNow(dirty); return; }
    schedule();
  }

  function pageHidden() {
    return !!(typeof document !== 'undefined' && document.hidden);
  }

  function reportStageError(stage, err) {
    const nm = NAME[stage] || String(stage);
    stats.stageErrors[nm] = (stats.stageErrors[nm] || 0) + 1;
    const msg = '[scheduler] 阶段 ' + nm + ' 失败：' + (err && err.message ? err.message : err);
    try {
      if (typeof console !== 'undefined' && console.error) console.error(msg, err);
      if (NS.ui && NS.ui.appendLog) NS.ui.appendLog(msg);
    } catch (e) {
      /* 上报本身失败（ui 未就绪 / appendLog 未挂）不能反过来打断调度 */
      stats.stageErrors[nm] = (stats.stageErrors[nm] || 0) + 1;
    }
  }

  function runStage(stage) {
    const list = handlers.get(stage);
    if (!list || !list.length) return;
    const nm = NAME[stage];
    const t0 = now();
    for (const fn of list) {
      try { fn(); }
      catch (err) { reportStageError(stage, err); }
    }
    stats.stageMs[nm] = (stats.stageMs[nm] || 0) + (now() - t0);
    stats.stageRuns[nm] = (stats.stageRuns[nm] || 0) + 1;
  }

  function flush() {
    rafId = 0;
    if (flushing) return;
    const bits = dirty;
    dirty = 0;
    if (!bits) { stats.idleSkips++; return; }

    flushing = true;
    const t0 = now();
    let acc = 0;
    const hidden = pageHidden();
    try {
      for (const stage of ORDER) {
        if (!(bits & stage)) continue;
        /* 页面隐藏时暂停可顺延的重活，保留脏标待恢复后补算 */
        if (hidden && (stage & DEFERRABLE)) { dirty |= stage; stats.hiddenSkips++; continue; }
        /* busy 期跳过缩略图（拖拽中生成缩略图正是卡顿主因之一） */
        if (stage === STAGE.THUMB && busyDepth > 0) { dirty |= stage; stats.deferred++; continue; }

        /* 预算判断必须在**执行前**：否则超预算的那一帧仍会把 THUMB/REBAKE 跑完，
         * 预算形同虚设（这一条是 test-frame-scheduler S4 抓出来的）。 */
        if (acc > FRAME_BUDGET_MS && (stage & DEFERRABLE)) {
          dirty |= stage;
          stats.deferred++;
          continue;
        }

        const s0 = now();
        runStage(stage);
        acc += (now() - s0);
      }
    } finally {
      flushing = false;
      const total = now() - t0;
      stats.flushes++;
      stats.flushMs += total;
      if (total > stats.maxFlushMs) stats.maxFlushMs = total;
      if (total > FRAME_BUDGET_MS) {
        overrun++;
        stats.overBudget++;
        if (overrun >= REBAKE_OVERRUN_THRESHOLD && NS.rebake && NS.rebake.setMinGap) {
          NS.rebake.setMinGap(66);
        }
      } else if (overrun > 0) {
        overrun = 0;
      }
    }
    /* 还有被顺延的活 → 下一帧继续 */
    if (dirty) schedule();
  }

  function flushNow(bits) {
    if (flushing) return;              /* 重入保护：回调里再 flushNow 不再嵌套执行 */
    const b = (bits == null ? dirty : bits) | 0;
    dirty &= ~b;
    flushing = true;
    try {
      for (const stage of ORDER) {
        if (b & stage) runStage(stage);
      }
    } finally {
      flushing = false;
      stats.flushes++;
    }
  }

  function beginBusy() {
    busyDepth++;
    if (busyDepth === 1) {
      clearTimeout(busyTimer);
      busyTimer = setTimeout(() => {
        /* 看门狗：指针始终不释放（例如在画布外松开）时强制解除，避免缩略图永久冻结 */
        if (busyDepth > 0) {
          busyDepth = 0;
          stats.watchdog++;
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[scheduler] busy 看门狗触发（2s 未释放），已强制退出拖拽态');
          }
          mark(STAGE.THUMB);
        }
      }, BUSY_WATCHDOG_MS);
    }
  }

  function endBusy() {
    if (busyDepth > 0) busyDepth--;
    if (busyDepth === 0) {
      clearTimeout(busyTimer);
      busyTimer = 0;
      /* 拖拽结束：把拖拽期间跳过的缩略图补上 */
      mark(STAGE.THUMB);
    }
  }

  function register(stage, fn) {
    if (typeof fn !== 'function') return;
    const list = handlers.get(stage);
    if (list) list.push(fn);
  }

  /* 页面可见性恢复：补一次所有被暂停的重活 */
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) mark(STAGE.THUMB | STAGE.REBAKE);
    });
  }

  NS.scheduler = {
    STAGE,
    FRAME_BUDGET_MS,
    BUSY_WATCHDOG_MS,
    mark,
    sync: mark,
    flushNow,
    flush,
    register,
    beginBusy,
    endBusy,
    get busy() { return busyDepth > 0; },
    get dirty() { return dirty; },
    get disabled() { return disabled; },
    set disabled(v) { disabled = !!v; },
    setBudget() { /* 预留：预算目前是常量，接口保持稳定 */ },
    stats() {
      return {
        flushes: stats.flushes, idleSkips: stats.idleSkips,
        flushMs: stats.flushMs, maxFlushMs: stats.maxFlushMs,
        overBudget: stats.overBudget, watchdog: stats.watchdog,
        deferred: stats.deferred, hiddenSkips: stats.hiddenSkips,
        stageMs: Object.assign({}, stats.stageMs),
        stageRuns: Object.assign({}, stats.stageRuns),
        stageErrors: Object.assign({}, stats.stageErrors),
      };
    },
    resetStats() {
      stats.flushes = 0; stats.idleSkips = 0; stats.flushMs = 0; stats.maxFlushMs = 0;
      stats.overBudget = 0; stats.watchdog = 0; stats.deferred = 0; stats.hiddenSkips = 0;
      for (const k of Object.keys(stats.stageMs)) {
        stats.stageMs[k] = 0; stats.stageRuns[k] = 0; stats.stageErrors[k] = 0;
      }
    },
    /* 测试出口（只读）：当前注册数 */
    _handlers(stage) { const l = handlers.get(stage); return l ? l.length : 0; },
  };
})();
