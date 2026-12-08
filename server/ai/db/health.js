/*!
 * health.js — 数据库「只读闸门」：PRAGMA integrity_check 的节流与可恢复状态机
 *
 * 为什么单独成模块（I4，两个真实事故）：
 *  ① 旧实现每次写入都按 1s 节流跑一次完整 integrity_check —— 12MB 的库实测 21–23ms，
 *     等于每次保存都在给整个数据库做体检，保存操作被拖慢一个数量级；
 *  ② 一次失败就把 dbReadonly 永久置上，且 refreshSelfCheck() 开头 `if (dbReadonly) return`
 *     让后续检查再也不会发生 —— 只能重启服务。用户接着保存全部失败，还不会排队。
 *
 * 现在的口径：
 *  · 默认最多每 10 分钟检查一次（启动时记一次时间点；显式维护可传 intervalMs=0）；
 *  · 只有「显式检查过且失败」才进入只读：checkedOk === null（没检查）绝不算失败；
 *  · 后续自检成功会解除只读（磁盘临时错误 / 上次被占用导致的误报都能自愈）；
 *  · force() 给测试钩子用：只增不减，且不再跑自检。
 */
'use strict';

/* 12MB 库跑一次 integrity_check 约 21–23ms；10 分钟一次 ≈ 每小时 6 次，写路径几乎无感 */
const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;

/**
 * @param {object} opts
 * @param {Function} [opts.selfCheck]  () => {ok:boolean, detail?:string}
 * @param {Function} [opts.now]        时钟（测试注入）
 * @param {number}   [opts.intervalMs] 两次机会式自检的最小间隔
 * @param {object}   [opts.log]        console 兼容对象
 */
function createHealthGate(opts) {
  const o = opts || {};
  const selfCheck = typeof o.selfCheck === 'function' ? o.selfCheck : null;
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const rawInterval = Number(o.intervalMs);
  const intervalMs = Number.isFinite(rawInterval) && rawInterval >= 0
    ? Math.trunc(rawInterval)
    : DEFAULT_INTERVAL_MS;
  const logger = o.log && typeof o.log === 'object' ? o.log : console;

  let readonly = null;      // 只读原因；null = 正常
  let checkedOk = null;     // 最近一次自检结论：null = 没检查过（**不等于通过**）
  let lastAt = 0;           // 最近一次自检（或启动标记）的时间
  let forced = false;       // 测试钩子：只增不减

  function noteFailure(detail) {
    if (!readonly) {
      if (typeof logger.error === 'function') logger.error('[db] 自检未通过，进入只读模式：' + detail);
    }
    readonly = detail || 'integrity_check 未通过';
  }

  function applyResult(sc) {
    checkedOk = !!(sc && sc.ok);
    if (!checkedOk) {
      noteFailure((sc && sc.detail) || 'integrity_check 未通过');
      return;
    }
    if (readonly) {
      /* 明确成功才解除：磁盘临时错误 / 上次被占用都能自愈，不必重启 */
      readonly = null;
      if (typeof logger.warn === 'function') logger.warn('[db] 自检恢复通过，解除只读模式');
    }
  }

  /** 启动时搬入 open() 的自检结论；传 null = 本次启动没做自检（只记时间点，别立刻再查） */
  function startup(sc) {
    lastAt = now();
    if (!sc) return;
    applyResult(sc);
  }

  /** 机会式自检：按 intervalMs 节流；检查过且失败 → 只读；成功 → 解除只读 */
  function refresh() {
    if (!selfCheck) return checkedOk;
    if (forced) return checkedOk;
    const t = now();
    if (t - lastAt < intervalMs) return checkedOk;
    lastAt = t;
    try {
      applyResult(selfCheck());
    } catch (e) {
      checkedOk = false;
      noteFailure('selfCheck 抛错：' + ((e && e.message) || e));
    }
    return checkedOk;
  }

  /** 测试钩子 WB_DB_FORCE_READONLY：只读且不再自检（不会被成功检查清掉） */
  function force(reason) {
    forced = true;
    readonly = reason || '强制只读（测试钩子）';
  }

  return {
    refresh,
    force,
    startup,
    get readonly() { return readonly; },
    get checkedOk() { return checkedOk; },
    /* 只有显式失败才 blocked：null（没检查）为 false */
    get blocked() { return !!readonly || checkedOk === false; },
    get intervalMs() { return intervalMs; },
  };
}

module.exports = { createHealthGate, DEFAULT_INTERVAL_MS };
