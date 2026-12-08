/*!
 * server/ai/db/doc.js — 快照文档 SnapshotDocV2 的 Node 侧入口
 *
 * ★ 本文件只是薄壳：实现全部在 js/snapshot-doc.js（双端共享文件，不得移动）★
 *
 * 为什么共享同一份源文件而不是复制一份：
 *   浏览器存快照、服务端复算 doc_hash / summary / 升级旧快照，两个运行时只要有一条规则
 *   不一致（默认值、白名单、fill.color 归一、sha256 口径），就会出现「前端存得快照、后端
 *   判成另一份文档」。同源 = 规则只有一个地方可以改，测试（test-doc-umd.cjs）也在同一进程
 *   里跑两端比对输出。
 *
 * 装载顺序有讲究：
 *   ① 先执行 js/sha256.js，把 NS.sha256.hex 挂到 globalThis.Badge —— 共享文件的摘要默认器
 *      优先用它（与浏览器同一实现），保证「由 svgText 现算 svgSha256」这条路径两端逐字节一致；
 *   ② 再 require 共享文件：它把 API 挂到 globalThis.Badge.snapshotDoc（浏览器同款 UMD 形态，
 *      不直接读 CommonJS 的 module）；
 *   ③ 最后把那份 API 原样转出给仓储层（repo.js 依赖 summarize / docHash）。
 */
'use strict';

const path = require('path');
const fs = require('fs');
const vm = require('vm');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const SHARED = path.join(REPO_ROOT, 'js', 'snapshot-doc.js');
const SHA_FILE = path.join(REPO_ROOT, 'js', 'sha256.js');

/* ① 注入 NS.sha256。js/sha256.js 是 `(function(){ const NS = window.Badge = ... })()`，
 * 需要一个 window；用 vm 造一个沙箱执行它，再把结果挂到 Node 的 globalThis.Badge。
 * 注意不能整个拷进 globalThis：那会让 window 泄漏成一个自指的全局，别的 Node 模块会误判环境。 */
(function injectSha() {
  const badge = globalThis.Badge = globalThis.Badge || {};
  if (badge.sha256 && typeof badge.sha256.hex === 'function') return;
  const src = fs.readFileSync(SHA_FILE, 'utf8');
  const sock = { Badge: {} };
  sock.window = sock;
  sock.self = sock;
  sock.globalThis = sock;
  vm.runInNewContext(src, sock, { filename: 'js/sha256.js' });
  badge.sha256 = sock.Badge.sha256;
})();

/* ② 装载共享文件。它按 UMD 形态挂到 globalThis.Badge.snapshotDoc；若已在别处装载过
 * （同一进程重复 require），直接用缓存的那份，避免两套常量。 */
const badge = globalThis.Badge = globalThis.Badge || {};
if (!badge.snapshotDoc) {
  require(SHARED);
}
if (!badge.snapshotDoc) {
  throw new Error('js/snapshot-doc.js 未导出 snapshotDoc（双端共享文件被改动？）');
}

/* ③ 原样转出 */
module.exports = badge.snapshotDoc;
