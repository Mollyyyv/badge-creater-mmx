#!/usr/bin/env node
'use strict';
/*
 * test-db-client.cjs — js/db-client.js（前端唯一 HTTP 出口）的契约测试
 *
 * 为什么需要这个测试：db-client 是全部持久化写操作的唯一出口，它的失败模式集中在
 * "网络不动"上 —— 请求挂起、后端 500、数据库没开（code 10003）、用户离线。
 * 这些情况里任何一个漏了 try/catch，页面就会因为一次未经处理的 Promise rejection 卡死。
 * 所以这里的桩 `fetch` 会真实地"挂起 / 超时 / 报错"，并断言：
 *   · 没有任何 **未处理的 Promise rejection**（process 级监听，测试末尾统一结算）；
 *   · 每个方法都以带 code 的 Error 明确 reject，而不是 undefined/字符串；
 *   · 超时、重试 1 次、入队、FIFO 补传、队列上限 50、拒收二进制，逐条按 spec-04 §2.1。
 *
 * 不引 jsdom / nock：用 vm 注入假 window + 假 fetch（与 test-ai-frontend.cjs 同风格）。
 * 运行：node test-db-client.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/* 仓库根：先认 __dirname（正常 `node test-db-client.cjs`），找不到 js/ 时退回 cwd
 * （测试被放到别的目录 / 统一 runner 执行时仍能定位真实前端文件）。 */
const ROOT = fs.existsSync(path.join(__dirname, 'js', 'db-client.js'))
  ? __dirname
  : process.cwd();

let pass = 0;
let reported = false;   // 收尾小结是否已打印（兜底 process.on('exit') 据此判断是否漏跑）
const fails = [];
function ok(cond, name) {
  if (cond) { pass++; return; }
  fails.push(name);
  console.error('  \u2717 ' + name);
}

/* 未处理的 rejection = 页面级崩溃，测试必须在最后结算 */
const unhandled = [];
process.on('unhandledRejection', e => { unhandled.push(e); });

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ================================================================
 * 装载 db-client.js（真实文件，宿主全局 + 假 window / 假 fetch）
 *
 * 为什么不用 vm.createContext 造一个独立 realm：db-client 里 `new AbortController()`、
 * `setTimeout` 都是**它所在 realm** 的全局；若跑在独立 realm 里，测试里 `AbortSignal`
 * 判断会对不上，只能改用鸭子类型断言，测试就测不到"真的带了可中断的 signal"。
 * 这里把它跑在宿主 realm：全局（setTimeout / AbortController / AbortSignal / Blob）
 * 全是真的，只把 window / localStorage / document / fetch 换成桩，退出前还原。
 * ================================================================ */
function makeStorage(seed) {
  const map = new Map(Object.entries(seed || {}));
  return {
    _map: map,
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
    __raw: k => map.get(k),
  };
}

let currentFetch = null;      // 每个用例自己替换
const toasts = [];

/* 宿主全局 fetch 必须**持续**指到桩：db-client 的 getFetch() 优先取全局 fetch，
 * 而各个用例是在加载之后才调用 init()/get()。只在加载时临时替换的话，第一次请求就会
 * 打向真的 127.0.0.1，测试只会看到 NETWORK（这正是修 harness 前"全绿"假象的来源）。 */
const HOST_FETCH_SAVED = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
Object.defineProperty(globalThis, 'fetch', {
  configurable: true, writable: true,
  value: function () { return currentFetch.apply(null, arguments); },
});

/* 需要临时接管的宿主全局；loadClient 结束时按 saved 还原。
 * 注意：**绝不要**把 `globalThis` 放进这个列表 —— 它是宿主自己的全局对象，
 * 还原时走 `delete globalThis[key]` 会把这个"全局对象自身"删掉，之后的 async 续体
 * 在解析全局（Promise / console …）时就会抛 ReferenceError，而那个错误落在 microtask
 * 里没人接，进程于是"静默退出 exit 0"，看起来像全绿。真实踩过。 */
const HOST_KEYS = ['window', 'document', 'localStorage', 'navigator', 'location', 'Badge'];

function loadClient() {
  const storage = makeStorage();
  const saved = {};
  for (const k of HOST_KEYS) saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);

  const fakeWindow = {};
  const fakeBadge = { ui: { toast: (m, t) => toasts.push([m, t]) } };
  const stubs = {
    window: fakeWindow,
    document: { addEventListener() {}, removeEventListener() {}, readyState: 'complete' },
    localStorage: storage,
    navigator: { sendBeacon: () => true, userAgent: 'node-test' },
    location: { href: 'http://127.0.0.1/index.html' },
    Badge: fakeBadge,
    fetch: function () { return currentFetch.apply(null, arguments); },
  };
  /* 注意：fakeWindow **不能**自带 globalThis 属性。模块里写 `globalThis.Badge = …`，
   * 若 fakeWindow.globalThis 指向自己，赋值会落到 fakeWindow 上；而 `NS` 是哪个对象取决于
   * `window.Badge || {}` 的求值顺序 —— 两处一旦不是同一个对象，模块导出就"消失"。
   * 宿主里 globalThis 是真全局，Badge 用同一个对象兜住（见下方 globalThis.Badge 定义）。 */
  fakeWindow.window = fakeWindow;
  fakeWindow.self = fakeWindow;
  fakeWindow.Badge = stubs.Badge;
  fakeWindow.localStorage = storage;
  fakeWindow.navigator = stubs.navigator;
  fakeWindow.location = stubs.location;
  fakeWindow.document = stubs.document;
  fakeWindow.fetch = stubs.fetch;
  fakeWindow.console = console;

  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });
  for (const k of Object.keys(stubs)) {
    if (k === 'window') continue;
    Object.defineProperty(globalThis, k, { value: stubs[k], configurable: true, writable: true });
  }

  const file = path.join(ROOT, 'js/db-client.js');
  const code = fs.readFileSync(file, 'utf8');
  try {
    /* 让文件里的 `(function(){ const NS = window.Badge = window.Badge || {}; ... })()` 在宿主全局下执行，
     * 但 window 是假的 —— 等价于浏览器里加载了该脚本。注意：
     *  · 模块里引用的是**自由变量** `window`，所以必须用参数遮蔽（new Function('window', …) 正是如此）；
     *  · 全局（setTimeout / AbortController / AbortSignal / Blob）是宿主真货，超时与中断断言才测得到真东西。
     *  · fetch 由文件顶部的全局桩接管（见 HOST_FETCH_SAVED）。 */
    new Function('window', code)(fakeWindow);
  } finally {
    for (const k of HOST_KEYS) {
      const d = saved[k];
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  }
  return { client: fakeWindow.Badge.dbClient, storage, sandbox: fakeWindow };
}

/* ---------- 响应桩（形状与 server/server.js 的 Envelope 一致） ---------- */
function resp(status, obj) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => obj,
    text: async () => JSON.stringify(obj),
  });
}
const envOk = data => ({ code: 0, msg: 'success', data });
const envFail = (code, msg) => ({ code, msg });

/* 记录每次请求：{ method, url, body, headers, signal } */
function recorder(handler) {
  const calls = [];
  const fn = function (url, opts) {
    const o = opts || {};
    calls.push({ url, method: o.method || 'GET', body: o.body, headers: o.headers || {}, opts: o });
    return handler(url, o, calls.length - 1);
  };
  fn.calls = calls;
  return fn;
}

/* ================================================================
 * 装载期：模块自身必须有完整导出
 * ================================================================ */
let mod = null;
let loadErr = null;
currentFetch = recorder(() => resp(200, envOk({ ok: true, version: 1, readonly: false })));
try { mod = loadClient(); } catch (e) { loadErr = e; }
ok(!loadErr, 'js/db-client.js 可在浏览器桩下执行（' + (loadErr && loadErr.message) + '）');
const C = mod && mod.client;
ok(!!C, 'window.Badge.dbClient 存在');
[['init', 'function'], ['get', 'function'], ['post', 'function'], ['patch', 'function'], ['del', 'function'],
  ['uploadAsset', 'function'], ['flushPending', 'function'], ['pendingCount', 'function'], ['onChange', 'function']]
  .forEach(([k, t]) => ok(!!C && typeof C[k] === t, 'dbClient.' + k + '() 存在（' + t + '）'));
ok(!!C && C.available === false, 'init 之前 available === false（未探测 = 不可用）');

const PENDING_KEY = 'badge.db.pending';
ok(!!mod && typeof mod.storage.__raw(PENDING_KEY) === 'undefined', 'init 前不无端写 pending 队列');

/* ================================================================
 * 1. init / 健康检查
 * ================================================================ */
(async function run() {
  /* 用例级兜底：任何一段意外抛错都要落成一条失败断言并继续跑完后面的用例，
   * 而不是让整个文件静默结束（真实发生过：第 1d 段断在 baseUrl 上，后面 100 条断言一条没跑，
   * 进程还以 0 退出）。段名由当前已执行断言数反推，报告里能看出断在哪。 */
  const inside = async (name, fn) => {
    try { await fn(); } catch (e) {
      ok(false, name + ' 段异常：' + ((e && e.message) || e));
    }
  };
  /* 1a. 健康检查：正常返回 + 永挂起时按 1000ms 超时返回 */
  await inside("1a 健康检查", async () => {
      const calls = recorder(() => resp(200, envOk({ ok: true, version: 1, readonly: false })));
      currentFetch = calls;
      const t0 = Date.now();
      const r = await C.init();
      const ms = Date.now() - t0;
      ok(calls.calls.length === 1, 'init 发 1 次请求');
      ok(calls.calls[0].url === '/api/db/health', 'init 探测 GET /api/db/health（实际 ' + calls.calls[0].url + '）');
      ok(r && r.available === true, 'init 成功 → {available:true}');
      ok(C.available === true, 'init 成功后 dbClient.available === true');
      ok(ms < 900, '健康检查没有额外慢路径（' + ms + 'ms）');
      /* 健康检查超时必须 ≤ 1000ms：fetch 永挂起 */
      const hang = recorder(() => new Promise(() => {}));
      currentFetch = hang;
      const t1 = Date.now();
      const r2 = await C.init();
      const ms2 = Date.now() - t1;
      ok(r2 && r2.available === false, 'init 在 fetch 永挂起时返回 {available:false}');
      ok(ms2 >= 900 && ms2 < 1800, '健康检查按 1000ms 超时返回（实际 ' + ms2 + 'ms）');
      ok(C.available === false, '健康检查失败后 available === false');
  });

  /* 1a2. 回归：超时计时器**不得 unref**
   *
   * 历史缺陷：requestOnce 曾对超时 setTimeout 调 timer.unref()。Node 里 unref 过的计时器
   * 不阻止进程退出，于是"fetch 永不返回 + 没有其它句柄"时进程直接退出，请求既不成功也
   * 不超时；测试进程表现为「静默结束且 exit 0」，看起来全绿。这条断言把计时器包一层，
   * 记录是否被 unref 过 —— 只要有人把 unref 加回去，这里立刻红。 */
  await inside("1a2 超时计时器不得 unref", async () => {
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    const created = [];
    globalThis.setTimeout = function (fn, ms) {
      const h = realSetTimeout(fn, ms);
      const rec = { unrefed: false };
      if (h && typeof h === 'object') {
        const realUnref = h.unref;
        h.unref = function () { rec.unrefed = true; return realUnref ? realUnref.call(h) : h; };
      }
      created.push(rec);
      return h;
    };
    try {
      currentFetch = recorder(() => new Promise(() => {}));
      let code = null;
      try { await C.get('/api/projects', { timeoutMs: 120 }); } catch (e) { code = e && e.code; }
      ok(code === 'TIMEOUT', 'fetch 永挂起时 get 以 TIMEOUT 结束（实际 ' + code + '）');
    } finally {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    }
    ok(created.length > 0, '期间至少创建过一个超时计时器');
    ok(created.every(r => r.unrefed === false), '超时计时器未被 unref（否则挂起请求会让进程直接退出）');
  });

  /* 1b. 健康检查返回数据库不可用（code 10003）→ available=false，不抛 */
  await inside("用例块", async () => {
      const calls = recorder(() => resp(200, { code: 10003, msg: '数据库不可用：SQLITE_CANTOPEN' }));
      currentFetch = calls;
      let threw = null, r = null;
      try { r = await C.init(); } catch (e) { threw = e; }
      ok(!threw, 'init 在服务端 code=10003 时不抛');
      ok(r && r.available === false, 'init 收到 10003 → {available:false}');
  });

  /* 1c. init 可重复调用（探测失败后再次探测能恢复） */
  await inside("用例块", async () => {
      currentFetch = recorder(() => resp(200, envOk({ ok: true, version: 1, readonly: false })));
      const r = await C.init();
      ok(r.available === true && C.available === true, '再次 init 能恢复 available=true');
  });

  /* 1d. init(opts)：baseUrl 前缀 + 自定义 storage */
  await inside("用例块", async () => {
      const calls = recorder(() => resp(200, envOk({ ok: true, version: 1, readonly: false })));
      currentFetch = calls;
      await C.init({ baseUrl: 'http://127.0.0.1:8080' });
      ok(calls.calls[0].url === 'http://127.0.0.1:8080/api/db/health',
        'init({baseUrl}) 拼到健康检查地址（实际 ' + calls.calls[0].url + '）');
      await C.init({ baseUrl: '' });
  });

  /* ================================================================
   * 2. get：4s 超时、Envelope 解包、错误码
   * ================================================================ */
  await inside("用例块", async () => {
      currentFetch = recorder(() => resp(200, envOk([{ id: 'prj_1' }])));
      const list = await C.get('/api/projects');
      ok(Array.isArray(list) && list[0].id === 'prj_1', 'get 解开 Envelope 直接返回 data');
  });
  await inside("用例块", async () => {
      const calls = recorder(() => resp(200, envOk({ items: [] })));
      currentFetch = calls;
      await C.get('/api/snapshots?projectId=prj_1');
      ok(calls.calls[0].method === 'GET', 'get 用 GET');
      ok(calls.calls[0].url === '/api/snapshots?projectId=prj_1', 'get 保留 query 串');
      ok(calls.calls[0].opts.signal instanceof AbortSignal, 'get 带 AbortSignal（超时可中断）');
  });
  await inside("业务错误：resolve 出来的是 Envelope，code!==0 → reject 带 code 的 Error", async () => {
      /* 业务错误：resolve 出来的是 Envelope，code!==0 → reject 带 code 的 Error */
      currentFetch = recorder(() => resp(200, envFail(10004, '快照不存在')));
      let err = null;
      try { await C.get('/api/snapshots/snp_x'); } catch (e) { err = e; }
      ok(err instanceof Error, 'get 遇 code!=0 → reject 一个 Error');
      ok(!!err && err.code === 10004, 'Error.code = 服务端 code（实际 ' + (err && err.code) + '）');
      ok(!!err && /快照不存在/.test(err.message), 'Error.message 带服务端 msg');
  });
  await inside("网络错：fetch reject", async () => {
      /* 网络错：fetch reject */
      currentFetch = recorder(() => Promise.reject(new TypeError('Failed to fetch')));
      let err = null;
      try { await C.get('/api/projects'); } catch (e) { err = e; }
      ok(err instanceof Error && typeof err.code !== 'undefined' && err.code !== null,
        'get 网络失败 → Error 带 code（实际 ' + (err && err.code) + '）');
      ok(!!err && err.code === 'NETWORK', '网络失败的 code === "NETWORK"');
  });
  await inside("挂起：GET 也要在 4s 内超时", async () => {
      /* 挂起：GET 也要在 4s 内超时（不能永远 pending） */
      currentFetch = recorder(() => new Promise(() => {}));
      const t0 = Date.now();
      let err = null;
      try { await C.get('/api/projects'); } catch (e) { err = e; }
      const ms = Date.now() - t0;
      ok(!!err && err.code === 'TIMEOUT', 'get 挂起 → code=TIMEOUT');
      ok(ms >= 3900 && ms < 4800, 'get 默认 4s 超时（实际 ' + ms + 'ms）');
  });
  await inside("自定义超时", async () => {
      /* 自定义超时 */
      currentFetch = recorder(() => new Promise(() => {}));
      const t0 = Date.now();
      try { await C.get('/api/projects', { timeoutMs: 300 }); } catch (e) { /* 预期 */ }
      const ms = Date.now() - t0;
      ok(ms >= 250 && ms < 1200, 'get({timeoutMs}) 生效（实际 ' + ms + 'ms）');
  });
  await inside("HTTP 500 + 非 JSON：仍要给出带 code 的 Error", async () => {
      /* HTTP 500 + 非 JSON：仍要给出带 code 的 Error */
      currentFetch = recorder(() => Promise.resolve({
        ok: false, status: 500,
        json: async () => { throw new SyntaxError('Unexpected token <'); },
        text: async () => '<html>500</html>',
      }));
      let err = null;
      try { await C.get('/api/projects'); } catch (e) { err = e; }
      ok(err instanceof Error, 'get HTTP 500 非 JSON → Error');
      ok(!!err && err.code === 'HTTP_500', 'HTTP 非 JSON 错误的 code = "HTTP_500"（实际 ' + (err && err.code) + '）');
  });

  /* ================================================================
   * 3. 写请求：重试 1 次（间隔 200ms）
   * ================================================================ */
  await inside("用例块", async () => {
      const calls = recorder((url, o, i) => (i === 0 ? Promise.reject(new TypeError('down')) : resp(200, envOk({ id: 'snp_1' }))));
      currentFetch = calls;
      const t0 = Date.now();
      const d = await C.post('/api/snapshots', { name: 'A' });
      const ms = Date.now() - t0;
      ok(d && d.id === 'snp_1', 'post 首次失败后重试成功，返回 data');
      ok(calls.calls.length === 2, 'post 恰好重试 1 次（共 2 次请求）');
      ok(ms >= 180, '重试间隔 ≈200ms（实际 ' + ms + 'ms）');
      ok(calls.calls[0].headers['Content-Type'] === 'application/json', 'post 带 Content-Type: application/json');
      ok(calls.calls[0].method === 'POST', 'post 用 POST');
      ok(calls.calls.every(c => c.opts.signal instanceof AbortSignal), 'post 也带 AbortSignal');
  });
  await inside("业务错误", async () => {
      /* 业务错误（code!=0）不重试：重试也只会得到同样结果，白等 200ms */
      const calls = recorder(() => resp(200, envFail(10008, '图案原文缺失，拒绝保存以免丢图')));
      currentFetch = calls;
      let err = null;
      try { await C.post('/api/snapshots', { name: 'A' }); } catch (e) { err = e; }
      ok(!!err && err.code === 10008, 'post 业务错误 → reject code=10008');
      ok(calls.calls.length === 1, '业务错误不重试（共 1 次请求）');
  });
  await inside("opts.noRetry：不重试也不入队", async () => {
      /* opts.noRetry：不重试也不入队（自动存稿/遥测类用不到队列） */
      const calls = recorder(() => Promise.reject(new TypeError('down')));
      currentFetch = calls;
      let err = null;
      try { await C.post('/api/snapshots/autosave', { doc: 1 }, { noRetry: true }); } catch (e) { err = e; }
      ok(!!err && err.code === 'NETWORK', 'noRetry 失败 → 立即 reject');
      ok(calls.calls.length === 1, 'noRetry 不重试');
      ok(C.pendingCount() === 0, 'noRetry 失败不入队');
  });
  await inside("写了 Idempotency-Key 就带到头上", async () => {
      /* 写了 Idempotency-Key 就带到头上（重试时同一 key，服务端据此去重） */
      const calls = recorder(() => resp(200, envOk({ id: 'snp_2' })));
      currentFetch = calls;
      await C.post('/api/snapshots', { name: 'B' }, { idempotencyKey: 'uuid-1234' });
      ok(calls.calls[0].headers['Idempotency-Key'] === 'uuid-1234', 'post 透传 Idempotency-Key 头');
  });
  await inside("keepalive：beforeunload 兜底路径", async () => {
      /* keepalive：beforeunload 兜底路径 */
      const calls = recorder(() => resp(200, envOk({})));
      currentFetch = calls;
      await C.post('/api/snapshots/autosave', { doc: 1 }, { keepalive: true });
      ok(calls.calls[0].opts.keepalive === true, 'post({keepalive:true}) 透传给 fetch');
  });
  await inside("用例块", async () => {
      currentFetch = recorder(() => resp(200, envOk({ ok: true })));
      await C.patch('/api/snapshots/snp_1', { name: 'C' });
      ok(currentFetch.calls[0].method === 'PATCH', 'patch 用 PATCH');
      currentFetch = recorder(() => resp(200, envOk({ ok: true })));
      await C.del('/api/snapshots/snp_1');
      ok(currentFetch.calls[0].method === 'DELETE', 'del 用 DELETE');
  });

  /* ================================================================
   * 4. 写请求彻底失败 → 入 pending 队列（只存 JSON 可序列化字段）
   * ================================================================ */
  await inside("用例块", async () => {
      const client = loadClient().client;
      /* available 是只读 getter（外部改不了状态，只能由 init / 请求结果驱动）——
       * 这里顺便断言这一点，别让测试自己写一个非法赋值把整条 promise 链炸掉。 */
      ok(!(Object.getOwnPropertyDescriptor(client, 'available') || {}).set,
        'dbClient.available 是只读 getter（外部不可直接赋值）');
      const calls = recorder(() => Promise.reject(new TypeError('down')));
      currentFetch = calls;
      let err = null;
      try { await client.post('/api/snapshots', { name: '离线快照', doc: { a: 1 } }); } catch (e) { err = e; }
      ok(!!err && err.code === 'NETWORK', '写请求 2 次都失败 → reject 带 code');
      ok(calls.calls.length === 2, '写请求失败共 2 次（首发 + 重试 1 次）');
      ok(client.pendingCount() === 1, '失败写请求入队，pendingCount === 1');
  });
  await inside("用能拿到 storage 的装载方式重做：队列项结构与上限", async () => {
      /* 用能拿到 storage 的装载方式重做：队列项结构与上限 */
      const st = makeStorage();
      const sandbox = {
        console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
        setTimeout, clearTimeout, Promise, Math, JSON, Date, Object, Array, String, Number, Boolean, Error, TypeError,
        Map, Set, Uint8Array, ArrayBuffer, DataView, btoa, atob, AbortController, AbortSignal,
        localStorage: st, navigator: {}, location: { href: 'http://127.0.0.1/' },
        fetch: function () { return currentFetch.apply(null, arguments); },
      };
      sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
      sandbox.Badge = { ui: { toast: (m, t) => toasts.push([m, t]) } };
      vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/db-client.js'), 'utf8'), vm.createContext(sandbox),
        { filename: 'js/db-client.js' });
      const c = sandbox.Badge.dbClient;
      currentFetch = recorder(() => Promise.reject(new TypeError('down')));
      try { await c.post('/api/snapshots', { name: 'X', doc: { v: 1 } }); } catch (e) { /* 预期 */ }
      const q = JSON.parse(st.getItem(PENDING_KEY) || '[]');
      ok(Array.isArray(q) && q.length === 1, 'pending 队列可被 JSON.parse 读出（1 项）');
      if (q.length) {
        const item = q[0];
        const keys = Object.keys(item).sort();
        ok(keys.includes('id') && keys.includes('method') && keys.includes('path') && keys.includes('body') && keys.includes('ts'),
          '队列项含 {id, method, path, body, ts}（实际：' + keys.join(',') + '）');
        ok(item.method === 'POST' && item.path === '/api/snapshots', '队列项保留 method/path');
        ok(JSON.stringify(item.body) === JSON.stringify({ name: 'X', doc: { v: 1 } }), '队列项保留 body');
        ok(keys.every(k => ['id', 'method', 'path', 'body', 'ts', 'idempotencyKey'].includes(k)),
          '队列项只有白名单字段（不得塞二进制/headers/AbortSignal）');
        ok(typeof item.ts === 'number', '队列项 ts 是数字时间戳（FIFO 排序依据）');
      }
      /* 补一个 idempotencyKey，验证能带进队列 */
      try {
        await c.post('/api/snapshots', { name: 'Y' }, { idempotencyKey: 'idem-1' });
      } catch (e) { /* 预期 */ }
      const q2 = JSON.parse(st.getItem(PENDING_KEY) || '[]');
      ok(q2.length === 2 && q2[1].idempotencyKey === 'idem-1', '队列项保留 idempotencyKey（补传时服务端可去重）');
  });

  /* 4b. 队列里出现二进制 → 直接抛错，绝不入队（Blob / ArrayBuffer / TypedArray / ArrayBufferView） */
  await inside("只有第一层是二进制的也要拦", async () => {
      const st = makeStorage();
      const sandbox = {
        console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
        setTimeout, clearTimeout, Promise, Math, JSON, Date, Object, Array, String, Number, Boolean, Error, TypeError,
        Map, Set, Uint8Array, ArrayBuffer, DataView, btoa, atob, AbortController, AbortSignal,
        localStorage: st, navigator: {}, location: { href: 'http://127.0.0.1/' },
        Blob: function Blob() {},
        fetch: function () { return currentFetch.apply(null, arguments); },
      };
      sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
      sandbox.Badge = { ui: { toast() {} } };
      vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/db-client.js'), 'utf8'), vm.createContext(sandbox),
        { filename: 'js/db-client.js' });
      const c = sandbox.Badge.dbClient;
      currentFetch = recorder(() => Promise.reject(new TypeError('down')));
      const cases = [
        ['ArrayBuffer', new ArrayBuffer(8)],
        ['Uint8Array', new Uint8Array(4)],
        ['Blob', new sandbox.Blob()],
        ['嵌套对象里的 ArrayBuffer', { doc: { thumb: new ArrayBuffer(4) } }],
      ];
      for (const [label, payload] of cases) {
        let err = null;
        try { await c.post('/api/assets', { data: payload }); } catch (e) { err = e; }
        ok(err instanceof Error && err.code === 'BINARY_IN_QUEUE',
          label + ' 出现在待入队 body 里 → 抛 code=BINARY_IN_QUEUE（实际 ' + (err && err.code) + '）');
      }
      ok(c.pendingCount() === 0, '含二进制的写请求一个都没进队列');
      /* 只有第一层是二进制的也要拦（body 就是 Blob） */
      let err2 = null;
      try { await c.post('/api/assets', new sandbox.Blob()); } catch (e) { err2 = e; }
      ok(!!err2 && err2.code === 'BINARY_IN_QUEUE', 'body 本身是 Blob → 同样拒绝入队');
  });

  /* 4c. 队列上限 50，超限丢最旧并 toast（spec-04 §2.1） */
  await inside("一次失败的请求会消耗 2 次 fetch", async () => {
      const st = makeStorage();
      const sandbox = {
        console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
        setTimeout, clearTimeout, Promise, Math, JSON, Date, Object, Array, String, Number, Boolean, Error, TypeError,
        Map, Set, Uint8Array, ArrayBuffer, DataView, btoa, atob, AbortController, AbortSignal,
        localStorage: st, navigator: {}, location: { href: 'http://127.0.0.1/' },
        fetch: function () { return currentFetch.apply(null, arguments); },
      };
      sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
      const localToasts = [];
      sandbox.Badge = { ui: { toast: (m, t) => localToasts.push([m, t]) } };
      vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/db-client.js'), 'utf8'), vm.createContext(sandbox),
        { filename: 'js/db-client.js' });
      const c = sandbox.Badge.dbClient;
      currentFetch = recorder(() => Promise.reject(new TypeError('down')));
      /* 一次失败的请求会消耗 2 次 fetch（首发+重试）；这里直接压 52 条 */
      for (let i = 0; i < 52; i++) {
        try { await c.post('/api/snapshots', { seq: i }, { noRetry: false }); } catch (e) { /* 预期 */ }
      }
      ok(c.pendingCount() === 50, '队列上限 50（实际 ' + c.pendingCount() + '）');
      const q = JSON.parse(st.getItem(PENDING_KEY) || '[]');
      ok(q.length === 50 && q[0].body.seq === 2 && q[49].body.seq === 51, '超限丢最旧：保留 seq 2..51');
      ok(localToasts.some(([m]) => /队列|上限|丢/.test(String(m))), '超限时 toast 提示（实际：' + JSON.stringify(localToasts.slice(-3)) + '）');
  });

  /* ================================================================
   * 5. flushPending：FIFO 补传，成功即出队，失败保留
   * ================================================================ */
  await inside("成功后队列清空且键被删掉，不给 localStorage 留垃圾", async () => {
      const st = makeStorage({
        [PENDING_KEY]: JSON.stringify([
          { id: 'q1', method: 'POST', path: '/api/snapshots', body: { seq: 1 }, ts: 1000 },
          { id: 'q2', method: 'POST', path: '/api/snapshots', body: { seq: 2 }, ts: 1001, idempotencyKey: 'k2' },
          { id: 'q3', method: 'POST', path: '/api/snapshots', body: { seq: 3 }, ts: 1002 },
        ]),
      });
      const order = [];
      currentFetch = function (url, o) {
        const body = JSON.parse(o.body);
        order.push(body.seq);
        if (body.seq === 2) return Promise.reject(new TypeError('still down'));
        return resp(200, envOk({ id: 'snap_' + body.seq }));
      };
      const sandbox = {
        console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
        setTimeout, clearTimeout, Promise, Math, JSON, Date, Object, Array, String, Number, Boolean, Error, TypeError,
        Map, Set, Uint8Array, ArrayBuffer, DataView, btoa, atob, AbortController, AbortSignal,
        localStorage: st, navigator: {}, location: { href: 'http://127.0.0.1/' },
        fetch: function () { return currentFetch.apply(null, arguments); },
      };
      sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
      sandbox.Badge = { ui: { toast() {} } };
      vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/db-client.js'), 'utf8'), vm.createContext(sandbox),
        { filename: 'js/db-client.js' });
      const c = sandbox.Badge.dbClient;
      ok(c.pendingCount() === 3, '启动时读到 3 条待补传');
      const r = await c.flushPending();
      ok(r && r.sent === 2, 'flushPending 成功补传 2 条（实际 ' + (r && r.sent) + '）');
      ok(r && r.failed === 1, 'flushPending 记失败 1 条（实际 ' + (r && r.failed) + '）');
      ok(JSON.stringify(order.slice(0, 3)) === JSON.stringify([1, 2, 3]), '补传按 FIFO 顺序（实际 ' + order.join(',') + '）');
      ok(order.length === 3, '失败的项不阻塞后续项（3 项都发过）');
      const left = JSON.parse(st.getItem(PENDING_KEY) || '[]');
      ok(left.length === 1 && left[0].id === 'q2', '成功项出队，失败项保留在原位（剩 ' + left.map(x => x.id).join(',') + '）');
      /* 成功后队列清空且键被删掉，不给 localStorage 留垃圾 */
      currentFetch = () => resp(200, envOk({}));
      const r2 = await c.flushPending();
      ok(r2.sent === 1 && r2.failed === 0, '全部补传成功后 sent=1');
      ok(st.getItem(PENDING_KEY) === null || JSON.parse(st.getItem(PENDING_KEY)).length === 0,
        '队列清空后移除 pending 键（或留空数组）');
  });
  await inside("用例块", async () => {
      /* 补传时服务端回业务错误（如 10008 图案原文缺失）：这条必须出队 —— 重放多少次都同样失败，
       * 留着只会永远堵在前面挡住后面的新快照。 */
      const st = makeStorage({
        [PENDING_KEY]: JSON.stringify([
          { id: 'bad', method: 'POST', path: '/api/snapshots', body: { seq: 1 }, ts: 1 },
          { id: 'good', method: 'POST', path: '/api/snapshots', body: { seq: 2 }, ts: 2 },
        ]),
      });
      currentFetch = (url, o) => {
        const body = JSON.parse(o.body);
        if (body.seq === 1) return resp(200, envFail(10008, '图案原文缺失，拒绝保存以免丢图'));
        return resp(200, envOk({ id: 'ok' }));
      };
      const sandbox = {
        console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
        setTimeout, clearTimeout, Promise, Math, JSON, Date, Object, Array, String, Number, Boolean, Error, TypeError,
        Map, Set, Uint8Array, ArrayBuffer, DataView, btoa, atob, AbortController, AbortSignal,
        localStorage: st, navigator: {}, location: { href: 'http://127.0.0.1/' },
        fetch: function () { return currentFetch.apply(null, arguments); },
      };
      sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
      sandbox.Badge = { ui: { toast() {} } };
      vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/db-client.js'), 'utf8'), vm.createContext(sandbox),
        { filename: 'js/db-client.js' });
      const c = sandbox.Badge.dbClient;
      const r = await c.flushPending();
      ok(r.sent === 1 && r.failed === 1, '业务错误计为 failed，成功的照常 sent');
      const left = JSON.parse(st.getItem(PENDING_KEY) || '[]');
      ok(left.length === 0, '永久性业务错误的队列项被丢弃（不永久堵队列）');
  });

  /* ================================================================
   * 6. code 10003 → available=false
   * ================================================================ */
  await inside("用例块", async () => {
      const sandbox = {
        console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
        setTimeout, clearTimeout, Promise, Math, JSON, Date, Object, Array, String, Number, Boolean, Error, TypeError,
        Map, Set, Uint8Array, ArrayBuffer, DataView, btoa, atob, AbortController, AbortSignal,
        localStorage: makeStorage(), navigator: {}, location: { href: 'http://127.0.0.1/' },
        fetch: function () { return currentFetch.apply(null, arguments); },
      };
      sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
      const states = [];
      sandbox.Badge = { ui: { toast() {} } };
      vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/db-client.js'), 'utf8'), vm.createContext(sandbox),
        { filename: 'js/db-client.js' });
      const c = sandbox.Badge.dbClient;
      c.onChange(s => states.push(Object.assign({}, s)));
      currentFetch = () => resp(200, envOk({ ok: true }));
      await c.init();
      ok(c.available === true, '先正常 init → available=true');
      currentFetch = () => resp(200, { code: 10003, msg: '数据库不可用' });
      let err = null;
      try { await c.get('/api/projects'); } catch (e) { err = e; }
      ok(!!err && err.code === 10003, 'get 收到 10003 → reject code=10003');
      ok(c.available === false, 'get 收到 10003 → available 变 false（spec-04 §2.1 硬约束）');
      ok(states.some(s => s.available === false), 'onChange 收到 available=false 通知（实际 ' + JSON.stringify(states) + '）');
  });

  /* ================================================================
   * 7. onChange：pending 数变化要通知
   * ================================================================ */
  await inside("用例块", async () => {
      const sandbox = {
        console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
        setTimeout, clearTimeout, Promise, Math, JSON, Date, Object, Array, String, Number, Boolean, Error, TypeError,
        Map, Set, Uint8Array, ArrayBuffer, DataView, btoa, atob, AbortController, AbortSignal,
        localStorage: makeStorage(), navigator: {}, location: { href: 'http://127.0.0.1/' },
        fetch: function () { return currentFetch.apply(null, arguments); },
      };
      sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
      sandbox.Badge = { ui: { toast() {} } };
      vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/db-client.js'), 'utf8'), vm.createContext(sandbox),
        { filename: 'js/db-client.js' });
      const c = sandbox.Badge.dbClient;
      const seen = [];
      c.onChange(s => seen.push(s.pending));
      currentFetch = () => Promise.reject(new TypeError('down'));
      try { await c.post('/api/projects', { title: 'P' }); } catch (e) { /* 预期 */ }
      ok(seen.includes(1), '入队后 onChange 收到 pending=1（实际 ' + JSON.stringify(seen) + '）');
      ok(seen.every(n => typeof n === 'number'), 'onChange 回调参数含数字 pending');
  });

  /* ================================================================
   * 8. uploadAsset：base64 JSON、二进制拒收入队、>20MB 直接拒
   * ================================================================ */
  await inside("用例块", async () => {
      const calls = recorder(() => resp(200, envOk({ id: 'ast_1', mime: 'image/png' })));
      currentFetch = calls;
      const meta = await C.uploadAsset(new Uint8Array([137, 80, 78, 71]), 'image/png');
      ok(meta && meta.id === 'ast_1', 'uploadAsset 返回 AssetMeta');
      const body = JSON.parse(calls.calls[0].body);
      ok(calls.calls[0].url === '/api/assets' && calls.calls[0].method === 'POST', 'uploadAsset POST /api/assets');
      ok(typeof body.data === 'string' && btoa('\x89PNG') === body.data, 'uploadAsset body.data 是 base64（服务端 server.js:794 直接解码）');
      ok(body.mime === 'image/png', 'uploadAsset 带 mime');
      ok(!/@/.test(calls.calls[0].headers['Content-Type'] || ''), 'uploadAsset 不用 multipart（Content-Type 仍是 JSON）');
  });
  await inside("用例块", async () => {
      let err = null;
      let called = false;
      currentFetch = () => { called = true; return resp(200, envOk({})); };
      try { await C.uploadAsset(new ArrayBuffer(20 * 1024 * 1024 + 1), 'image/png'); } catch (e) { err = e; }
      ok(!called, 'uploadAsset 超过 20MB 不发请求');
      ok(err instanceof Error && err.code === 'TOO_LARGE', '>20MB 直接拒绝，code=TOO_LARGE（实际 ' + (err && err.code) + '）');
  });
  await inside("上传失败也不进队列", async () => {
      /* 上传失败也不进队列（二进制不得进队列） */
      const st = makeStorage();
      const sandbox = {
        console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
        setTimeout, clearTimeout, Promise, Math, JSON, Date, Object, Array, String, Number, Boolean, Error, TypeError,
        Map, Set, Uint8Array, ArrayBuffer, DataView, btoa, atob, AbortController, AbortSignal,
        localStorage: st, navigator: {}, location: { href: 'http://127.0.0.1/' },
        fetch: function () { return currentFetch.apply(null, arguments); },
      };
      sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
      sandbox.Badge = { ui: { toast() {} } };
      vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/db-client.js'), 'utf8'), vm.createContext(sandbox),
        { filename: 'js/db-client.js' });
      const c = sandbox.Badge.dbClient;
      currentFetch = () => Promise.reject(new TypeError('down'));
      let err = null;
      try { await c.uploadAsset(new Uint8Array([1, 2, 3]), 'image/png'); } catch (e) { err = e; }
      ok(!!err && err.code === 'NETWORK', 'uploadAsset 网络失败 → Error code=NETWORK');
      ok(c.pendingCount() === 0, 'uploadAsset 失败不入 pending 队列（调用方先转 assetId）');
  });

  /* ================================================================
   * 9. 收尾：没有任何未处理的 rejection
   * ================================================================ */
  await sleep(60);
  ok(unhandled.length === 0, '全程无未处理的 Promise rejection（实际 ' + unhandled.length + ' 个：'
    + unhandled.map(e => (e && e.message) || String(e)).join(' | ') + '）');

  const summary = pass + ' 项通过，' + fails.length + ' 项失败';
  console.log('\n' + summary);
  /* 额外往 stderr 打一行终态小结：某些运行环境（CI 包一层 stdout 过滤 / 在本仓 task 运行时
   * stdout 被吞）下看不到 console.log，测试"看起来绿"其实可能是根本没跑完。stderr 一般不会被吞，
   * 且本测试全程只在自己的断言失败时写 stderr，不会有噪音。 */
  reported = true;
  console.error('[db-client] ' + summary);
  if (pass < 100) {
    console.error('  - 断言数 ' + pass + ' < 100：测试似乎没有跑完完整套用例');
    process.exit(1);
  }
  if (fails.length) {
    fails.forEach(f => console.error('  - ' + f));
    process.exit(1);
  }
})().catch(e => {
  console.error('测试自身异常：', e);
  process.exit(1);
});

/* 兜底：若用例体内出现逃逸的异常（例如 loadClient 在第一个用例里抛）、或被别处
 * process.exit(0) 提前结束，这里至少要留下一行可判定的小结，绝不允许「0 输出 + exit 0」。
 * 判据与 test-code-health / test-ui-shell 一致：没有达到断言下限就算失败。 */
process.on('exit', code => {
  if (reported) return;
  console.error('[db-client] 用例未跑完（exit=' + code + '，已执行断言 ' + pass + ' 项）');
  if (code === 0) process.exitCode = 1;
});
