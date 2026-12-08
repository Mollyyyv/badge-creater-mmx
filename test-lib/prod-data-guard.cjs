/*!
 * test-lib/prod-data-guard.cjs — 生产数据目录守卫（测试专用）
 *
 * 为什么需要它：所有涉及数据库/图片的测试都要求「测试绝不写 server/data」。
 * 早期实现把这个要求写成「server/data 不存在」——这在 CI 里成立，但在**用户本机**不成立：
 * 用户自己 `node server/server.js` 正常使用后，目录本来就在，里面还有他的库和图片。
 * 那种判据会把「用户在正常使用」误报成「测试违规」，还会诱导人删掉真实数据。
 *
 * 正确判据：**测试前后 server/data 完全没变**（文件名 / 大小 / mtime 三元组集合相等）。
 *
 * 用法：
 *   const guard = require('./test-lib/prod-data-guard.cjs');
 *   const snap = guard.snapshot();          // 测试开始时
 *   ...
 *   guard.assertUnchanged(snap, ok, '未写入 server/data');
 */
'use strict';

const fs = require('fs');
const path = require('path');

const PROD_DATA = path.join(__dirname, '..', 'server', 'data');

/** 递归列出 server/data 下所有文件 → ['rel:size:mtimeMs', …]（已排序） */
function snapshot(dir) {
  const root = dir || PROD_DATA;
  const out = [];
  const walk = (d, rel) => {
    let names = [];
    try { names = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of names) {
      const r = rel ? rel + '/' + ent.name : ent.name;
      const abs = path.join(d, ent.name);
      if (ent.isDirectory()) { walk(abs, r); continue; }
      try {
        const st = fs.statSync(abs);
        out.push(r + ':' + st.size + ':' + st.mtimeMs);
      } catch (e) {
        out.push(r + ':?');
      }
    }
  };
  walk(root, '');
  return out.sort();
}

/** 与之前快照相比变化的文件列表（新增/删除/改动都算），空数组 = 未改动 */
function diff(before, after) {
  const b = new Set(before || []);
  const a = new Set(after || snapshot());
  return [...a].filter(x => !b.has(x)).concat([...b].filter(x => !a.has(x)));
}

/**
 * 断言 server/data 与开始时一致。
 * @param {string[]} before  snapshot() 的返回值
 * @param {(cond:boolean, msg:string)=>void} ok  测试自己的断言函数
 * @param {string} msg 断言文案
 */
function assertUnchanged(before, ok, msg) {
  const changed = diff(before);
  ok(changed.length === 0, msg + (changed.length ? '（变了的文件：' + changed.slice(0, 5).join(', ') + '）' : ''));
  return changed;
}

/**
 * 某些测试为了证明「默认路径可用」会临时创建 server/data；
 * 若开始时该目录不存在，结束时可以安全删掉空目录（只删自己造的、且为空的）。
 */
function removeIfCreated(before) {
  if (before && before.length) return false;      // 原本就有内容：绝不动
  try {
    if (!fs.existsSync(PROD_DATA)) return false;
    if (fs.readdirSync(PROD_DATA).length) return false;   // 非空：不删
    fs.rmdirSync(PROD_DATA);
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = { snapshot, diff, assertUnchanged, removeIfCreated, PROD_DATA };
