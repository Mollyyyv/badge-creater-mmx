/*!
 * rebake.js — 文本框重烘节流 + 合并（2026-12-07）
 *
 * 解决的问题（plan/2026-12-07_.../01-stall-diagnosis.md R-C）：
 *   缩略图链路里的 onSyncBoxBake 每次都会 refreshBox(force=true) + rebuildAtlas()。
 *   refreshBox 的 bakeBox 是「2048 超采样 → 4× 盒式降采样」量级 8–25ms，
 *   rebuildAtlas 在 1024²/2048² 上逐像素合成三张 RGBA —— 每帧一次必然掉帧。
 *
 * 本模块把重烘变成「排队 + 合并 + 节流」：
 *   · 同一框一次 flush 只烘一次；多个框一次 flush 只做一次 rebuildAtlas。
 *   · 距上次烘焙不足 MIN_GAP_MS（33ms ≈ 2 帧）则顺延；但距首次排队超过
 *     MAX_DELAY_MS（100ms）则强制执行，避免"永远等不到空档"。
 *   · busy（指针拖拽/滑块输入）期间用粗档 res（COARSE_RES=512），松手后立刻补终档，
 *     用户看到的是"拖动中略糊、松手即清晰"，换来帧时间可控。
 *
 * 契约：main.bindScheduler 把 flush 注册到 scheduler 的 REBAKE 阶段。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  let MIN_GAP_MS = 33;
  const MAX_DELAY_MS = 100;
  const COARSE_RES = 512;

  const pending = new Map();   // 'layerId:boxId' → opts
  let lastBakeAt = 0;
  let firstPendingAt = 0;
  let flushImpl = null;        // main 注入：真正做烘焙与合成的函数

  const now = () => (typeof performance !== 'undefined' && performance.now
    ? performance.now() : Date.now());

  function schedule(layerId, boxId, opts) {
    const key = layerId + ':' + boxId;
    const prev = pending.get(key);
    /* 已排队时保留 force 的最强态 */
    const next = Object.assign({}, prev || {}, opts || {});
    if (prev && prev.force) next.force = true;
    pending.set(key, next);
    if (!firstPendingAt) firstPendingAt = now();
    if (NS.scheduler) NS.scheduler.mark(NS.scheduler.STAGE.REBAKE);
  }

  function scheduleLayer(layerId, opts) {
    schedule(layerId, '*', opts);
  }

  /** 由 scheduler 的 REBAKE 阶段调用 */
  function flush() {
    if (!pending.size || !flushImpl) return null;
    const t = now();
    const due = (t - lastBakeAt >= MIN_GAP_MS) || (t - firstPendingAt >= MAX_DELAY_MS);
    if (!due) {
      if (NS.scheduler) NS.scheduler.mark(NS.scheduler.STAGE.REBAKE);
      return null;
    }
    const batch = [...pending.entries()];
    pending.clear();
    firstPendingAt = 0;
    lastBakeAt = t;
    const busy = !!(NS.scheduler && NS.scheduler.busy);
    try {
      return flushImpl(batch, { coarse: busy, coarseRes: COARSE_RES });
    } catch (err) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[重烘] 失败：', err);
      return null;
    }
  }

  NS.rebake = {
    schedule,
    scheduleLayer,
    flush,
    /** main 注册真正的烘焙实现；测试可注入桩 */
    setImpl(fn) { flushImpl = typeof fn === 'function' ? fn : null; },
    setMinGap(ms) { MIN_GAP_MS = Math.max(16, Number(ms) || 33); },
    get minGap() { return MIN_GAP_MS; },
    get maxDelay() { return MAX_DELAY_MS; },
    get coarseRes() { return COARSE_RES; },
    get pendingCount() { return pending.size; },
    /** 松手后立即补终档：清空节流窗口 */
    forceNow() { lastBakeAt = 0; if (NS.scheduler) NS.scheduler.mark(NS.scheduler.STAGE.REBAKE); },
    clear() { pending.clear(); firstPendingAt = 0; },
  };
})();
