/*!
 * db-client.js — 前端唯一 HTTP 出口（规格 04 册 §2.1）
 *
 * 为什么要有这一层：现状所有持久化直写 localStorage 且失败被吞（main.js:525、ai.js:618），
 * 于是"保存看起来成功、其实没存"成了默认体验。这里把网络访问收拢到一处，集中处理四件事：
 *   ① 超时（默认 4s；健康检查 1s）—— 后端没起时 fetch 会挂很久，不能让人干等；
 *   ② 重试（写请求 1 次，间隔 200ms）—— 本机服务偶发 ECONNRESET 很常见；
 *   ③ 补传队列（localStorage['badge.db.pending']）—— 离线时用户的操作不能丢；
 *   ④ 状态广播（onChange）—— 顶栏要靠它显示「已连接 / 离线·本地暂存 N」。
 *
 * 硬约束（brief 控制器补充，逐条对应下面的实现）：
 *   · 默认 baseUrl=''（同源）；get 超时 4000ms；健康检查 1000ms；
 *   · 写失败重试 1 次（200ms），仍失败入队；队列上限 50，超限丢最旧；
 *   · 队列项只含 {id, method, path, body, ts, idempotencyKey}，**遇到二进制直接抛错**；
 *   · 收到 code:10003 → available=false（数据库不可用，不是"网络断了"，但前端待遇一样）。
 *
 * 错误模型：所有方法要么 resolve，要么 reject 一个**带 code 的 Error**。
 * code 取值见下方 codeOf()：服务端业务码是数字（10003/10008…），本地失败是字符串常量
 * （NETWORK / TIMEOUT / HTTP_500 / BINARY_IN_QUEUE / TOO_LARGE / NO_FETCH）。
 * 绝不让 undefined/字符串 rejection 漏给调用方 —— 那会让 `e.code` 判断全线失效。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /* 待同步队列键（总册 §3.2：localStorage 只允许存 badge.workspaceId / badge.db.pending / badge.aiResults.ref） */
  const PENDING_KEY = 'badge.db.pending';
  const QUEUE_MAX = 50;
  const DEFAULT_TIMEOUT = 4000;      // get / 写入默认超时
  const HEALTH_TIMEOUT = 1000;       // 启动健康检查（04 册 §3 步骤 4）
  const RETRY_DELAY = 200;           // 写请求重试间隔
  const MAX_UPLOAD = 20 * 1024 * 1024;   // assets 单文件 ≤ 20MB（总册 §3.3）

  /* ---------- 状态 ---------- */
  let baseUrl = '';
  let storage = null;                // 可注入（测试/隐私模式）；默认 localStorage
  let available = false;
  let listeners = [];
  let queue = null;                  // 懒加载：第一次用到才读 localStorage
  let queueCorruptWarned = false;    // 队列损坏只喊一次，避免每次读队列都刷 console
  let seq = 0;                       // 队列项 id 序号（同一毫秒内多次入队也要唯一）

  /* ---------- 小工具 ---------- */

  /* 空 catch 是"看不见的降级"：本项目踩过两次（静默 catch 让测试停在 18 条断言；
   * 吞掉请求超时让 init() 永久挂起）。这里的 catch 只允许两种结局：
   *   ① 预期内的失败 → 留一行可检索的 warn 说明降级了什么；
   *   ② 一律不做"注释即忽略"。
   * emit / toast / abort 都在每次请求的必经路径上，逐次打日志等于没有日志，
   * 所以统一按「每进程一次」限流。 */
  const warnedOnce = Object.create(null);
  function warnOnce(key, msg, e) {
    if (warnedOnce[key]) return;
    warnedOnce[key] = true;
    if (typeof console === 'undefined' || !console || typeof console.warn !== 'function') return;
    console.warn('[db] ' + msg + '：' + ((e && (e.message || e.msg)) || String(e)));
  }

  /** 造一个带 code 的 Error —— 调用方靠 code 分支，不靠 message 文本 */
  function err(code, msg, extra) {
    const e = new Error(msg || String(code));
    e.code = code;
    if (extra) Object.assign(e, extra);
    return e;
  }

  function getFetch() {
    if (typeof fetch === 'function') return fetch;
    if (typeof window !== 'undefined' && window && typeof window.fetch === 'function') return window.fetch;
    return null;
  }

  function store() {
    if (storage) return storage;
    try {
      if (typeof localStorage !== 'undefined' && localStorage) storage = localStorage;
    } catch (e) { storage = null; }   // 隐私模式下访问 localStorage 本身就会抛
    return storage;
  }

  function readQueue() {
    if (queue) return queue;
    queue = [];
    const s = store();
    if (!s) return queue;
    try {
      const raw = s.getItem(PENDING_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      queue = Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      /* 队列本身坏掉（手工改坏 / localStorage 被别的版本写过）：不能让启动崩，当空处理。
       * 但仍要说出来 —— 队列为空意味着"离线期间的写入已丢失"，静默清空会让用户以为数据还在。 */
      queue = [];
      if (!queueCorruptWarned) {
        queueCorruptWarned = true;
        console.warn('[db-client] 待同步队列损坏，已重置为空（离线期间的写入可能已丢失）：' + ((e && e.message) || e));
      }
    }
    return queue;
  }

  function writeQueue() {
    const s = store();
    if (!s) return;
    try {
      if (!queue || !queue.length) {
        s.removeItem(PENDING_KEY);   // 空队列不占键：不给 localStorage 留 '[]' 垃圾
        return;
      }
      s.setItem(PENDING_KEY, JSON.stringify(queue));
    } catch (e) {
      /* 配额满：队列写不进去。这时再抛错只会让"保存失败"雪上加霜，改为可观测的告警。 */
      if (typeof console !== 'undefined' && console.warn) console.warn('[db] 待同步队列写入失败（storage 满？）', e && e.message);
    }
  }

  function emit() {
    const state = { available, pending: readQueue().length };
    for (const fn of listeners.slice()) {
      try { fn(state); }
      catch (e) { warnOnce('emit', '状态订阅回调抛错（已跳过该订阅者，其余照常通知）', e); }
    }
  }

  function toast(msg, kind) {
    try {
      if (NS.ui && typeof NS.ui.toast === 'function') NS.ui.toast(msg, kind || 'warn');
    } catch (e) {
      /* UI 未就绪（脚本顺序/首屏）：提示没弹出来，但"离线暂存"这类关键文案
       * 就靠它告知用户 —— 不能全静默，否则用户以为请求成功了。 */
      warnOnce('toast', 'NS.ui.toast 不可用（离线/队列提示没有显示）', e);
    }
  }

  /**
   * 二进制守卫：队列项必须是 **JSON 可无损往返** 的纯数据。
   * 为什么要在这里拦：Blob/ArrayBuffer 一旦 JSON.stringify 就变成 {}，补传时服务端收到空对象，
   * 用户看到的是"素材传上去了但打不开"。宁可当场报错，让调用方先把图片转成 assetId。
   */
  function assertNoBinary(v, path, depth) {
    const d = depth || 0;
    if (d > 32) return;   // 防御自引用
    if (v == null || typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') return;
    if (typeof v === 'function' || typeof v === 'symbol') {
      throw err('BINARY_IN_QUEUE', '待同步内容含非 JSON 值（' + path + '），无法离线排队');
    }
    /* 二进制与类二进制对象：一律拦 */
    const tag = Object.prototype.toString.call(v);
    if (tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]' ||
      tag === '[object Blob]' || tag === '[object File]' || tag === '[object FormData]' ||
      ArrayBuffer.isView(v) || (typeof Blob !== 'undefined' && v instanceof Blob)) {
      throw err('BINARY_IN_QUEUE', '待同步内容含二进制（' + path + '）：请先转成 assetId 再写请求');
    }
    if (typeof v.toJSON === 'function') return;   // 交给 toJSON（Date 之类）
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) assertNoBinary(v[i], path + '[' + i + ']', d + 1);
      return;
    }
    if (typeof v === 'object') {
      for (const k of Object.keys(v)) assertNoBinary(v[k], path + '.' + k, d + 1);
    }
  }

  /* ---------- 队列 ---------- */
  function pushPending(method, path, body, idempotencyKey) {
    /* 二进制在 write() 入口已拦过一次；这里再守一道，防止绕过 write 直接调用 */
    if (body !== undefined && body !== null) assertNoBinary(body, 'body', 0);
    const q = readQueue();
    const item = { id: 'pq_' + Date.now().toString(36) + '_' + (++seq).toString(36), method, path, body: body === undefined ? null : body, ts: Date.now() };
    if (idempotencyKey) item.idempotencyKey = idempotencyKey;
    q.push(item);
    /* 上限：丢最旧。为什么不拒绝新的？新的是用户刚做的操作，旧的可能已经过期。 */
    while (q.length > QUEUE_MAX) {
      q.shift();
      toast('待同步队列已满（上限 ' + QUEUE_MAX + '），已丢弃最旧的一条', 'warn');
    }
    writeQueue();
    emit();
    return item;
  }

  function finishPending(id) {
    const q = readQueue();
    const i = q.findIndex(x => x && x.id === id);
    if (i < 0) return;
    q.splice(i, 1);
    writeQueue();
    emit();
  }

  /* ---------- 单次请求 ---------- */

  /**
   * 发一次请求并解 Envelope。失败抛带 code 的 Error（不重试、不入队 —— 那是上层的事）。
   * @returns {Promise<any>} Envelope.data
   */
  async function requestOnce(method, path, body, opts) {
    const o = opts || {};
    const f = getFetch();
    if (!f) throw err('NO_FETCH', '当前环境没有 fetch，无法访问服务端');
    const timeoutMs = typeof o.timeoutMs === 'number' && o.timeoutMs > 0 ? o.timeoutMs : DEFAULT_TIMEOUT;

    const url = (baseUrl || '') + path;
    const init = { method, headers: {} };
    if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') {
      init.headers['Content-Type'] = 'application/json';
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    if (o.idempotencyKey) init.headers['Idempotency-Key'] = o.idempotencyKey;
    if (o.keepalive) init.keepalive = true;

    /* 超时用 AbortController：fetch 本身没有 timeout 参数，不中断的话挂起的请求会一直占着
     * 连接，后端恢复后也分不清哪个响应属于哪次操作。 */
    let ctrl = null;
    let timer = null;
    if (typeof AbortController === 'function') {
      ctrl = new AbortController();
      init.signal = ctrl.signal;
    }
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        try { if (ctrl) ctrl.abort(); }
        catch (e) { warnOnce('abort', '中断超时请求失败（该请求可能仍占着连接，直到对端关闭）', e); }
        reject(err('TIMEOUT', '请求超时（' + timeoutMs + 'ms）：' + method + ' ' + path));
      }, timeoutMs);
    });
    /* 注意：Node 里 setTimeout 返回对象也能被 clearTimeout 接住；浏览器里是数字。
     * 这里**不能** unref 这个计时器：它正是"让挂起请求在 N 毫秒后失败"的唯一机制，
     * unref 掉之后一旦 fetch 永不返回、事件循环也没有别的活干，进程会直接退出
     * （请求既不成功也不超时）；在 Electron / 测试进程里表现为"静默卡死"。
     * 计时器在 finally 里一定被 clearTimeout 清掉，不会拖住进程。 */

    let res;
    try {
      res = await Promise.race([f(url, init), timeoutPromise]);
    } catch (e) {
      if (e && e.code) throw e;   // 已经是 TIMEOUT
      if (e && e.name === 'AbortError') throw err('TIMEOUT', '请求超时（' + timeoutMs + 'ms）：' + method + ' ' + path);
      /* fetch 自己 reject：断网、后端没起、DNS 失败 —— 统一 NETWORK，原始信息挂在 cause 上便于排查 */
      throw err('NETWORK', '连不上服务端：' + method + ' ' + path, { cause: e });
    } finally {
      if (timer) clearTimeout(timer);
    }

    /* 解析信封：非 JSON（后端 500 返回 HTML / 代理拦截）也要给出可判别的原因 */
    let payload = null;
    try {
      payload = await res.json();
    } catch (e) {
      payload = null;
    }

    if (!payload || typeof payload !== 'object') {
      const code = res && res.status ? 'HTTP_' + res.status : 'BAD_RESPONSE';
      throw err(code, '服务端返回非法响应（HTTP ' + (res && res.status) + '）：' + method + ' ' + path);
    }

    /* 信封业务码优先于 HTTP 状态：本服务约定 code=0 才算成功（总册 §3.2） */
    if (payload.code !== 0) {
      const code = payload.code == null ? ('HTTP_' + (res && res.status)) : payload.code;
      if (code === 10003) {
        /* 数据库不可用：服务端还活着（AI 与静态资源照用），但持久化全不可用。
         * 标记 available=false，让 UI 显示「离线·本地暂存」，后续写操作直接走队列。 */
        if (available) { available = false; emit(); }
      }
      const e = err(code, payload.msg || ('请求失败（code ' + code + '）'));
      e.detail = payload.detail;
      e.http = res && res.status;
      throw e;
    }
    if (res && res.status >= 400) {
      /* code=0 但 HTTP 4xx/5xx：不该发生，但当异常处理，别把脏数据当成功 */
      throw err('HTTP_' + res.status, '服务端响应状态异常（HTTP ' + res.status + '）');
    }
    return payload.data;
  }

  function delay(ms) {
    return new Promise(r => setTimeout(r, ms));
  }

  /* 可重试的失败：网络断、超时、5xx。业务码（10002/10004/10008…）重试也一样失败，不浪费 200ms。 */
  function retryable(e) {
    if (!e) return false;
    if (e.code === 'NETWORK' || e.code === 'TIMEOUT' || e.code === 'NO_FETCH') return true;
    if (typeof e.code === 'string' && /^HTTP_5\d\d$/.test(e.code)) return true;
    return false;
  }

  /**
   * 写请求：首发 + 1 次重试；仍失败则入队（除 noRetry）。
   * 为什么入队还要 reject：调用方需要知道"这次没有真正落库"（例如要 toast、或返回 pending 占位 id）；
   * 队列保证的是"数据没丢"，不是"看起来成功了"。
   */
  async function write(method, path, body, opts) {
    const o = opts || {};
    /* 二进制守卫放在最前面：即使一次就成功，也说明调用方传了不该传的东西 */
    if (body !== undefined) assertNoBinary(body, 'body', 0);
    let lastErr = null;
    try {
      return await requestOnce(method, path, body, o);
    } catch (e) {
      lastErr = e;
      if (o.noRetry === true || !retryable(e)) throw e;
    }
    await delay(RETRY_DELAY);
    try {
      const data = await requestOnce(method, path, body, o);
      /* 重试成功 = 服务端回来了。注意 available 是对外的只读 getter（见 NS.dbClient 定义），
       * 这里必须改内部变量再 emit，**不能**写 client.available（会静默抛 TypeError）。 */
      if (!available) { available = true; emit(); }
      return data;
    } catch (e) {
      lastErr = e;
      if (o.noRetry === true) throw e;
      if (!retryable(e)) throw e;   // 业务错误：不入队（重放也是同样结果）
    }
    /* 两次都失败：入队，等下次启动/恢复后补传 */
    const item = pushPending(method, path, body, o.idempotencyKey);
    const e2 = err(lastErr && lastErr.code ? lastErr.code : 'NETWORK',
      (lastErr && lastErr.message) || '服务端不可用', { queued: true, pendingId: item.id });
    toast('服务端不可用，已暂存本地，恢复后自动补传');
    throw e2;
  }

  /* ================================================================
   * 对外 API
   * ================================================================ */

  /**
   * 探测后端 + 绑定配置。永不 reject（启动流程不能因为后端没起就中断）。
   * @param {{baseUrl?:string, storage?:Storage, timeoutMs?:number}} [opts]
   * @returns {Promise<{available:boolean}>}
   */
  async function init(opts) {
    const o = opts || {};
    baseUrl = typeof o.baseUrl === 'string' ? o.baseUrl.replace(/\/+$/, '') : '';
    if (o.storage) storage = o.storage;
    queue = null;   // 可能换了 storage，重读
    try {
      const data = await requestOnce('GET', '/api/db/health', null,
        { timeoutMs: typeof o.timeoutMs === 'number' ? o.timeoutMs : HEALTH_TIMEOUT });
      /* health 成功但 data.ok=false（只读/自检失败）也算不可用：写请求会被 10003 挡 */
      available = !!(data && data.ok !== false);
    } catch (e) {
      available = false;
    }
    emit();
    return { available };
  }

  /**
   * GET，解 Envelope.data。
   * @param {string} path 必须以 /api 开头（同源）
   * @param {{timeoutMs?:number}} [opts]
   */
  function get(path, opts) {
    return requestOnce('GET', path, null, opts || {});
  }

  /** POST；失败 1 次重试后入队并 reject（带 code） */
  function post(path, body, opts) {
    return write('POST', path, body, opts || {});
  }

  function patch(path, body, opts) {
    return write('PATCH', path, body, opts || {});
  }

  function del(path, opts) {
    return write('DELETE', path, undefined, opts || {});
  }

  /** ArrayBuffer/TypedArray/Uint8Array/Blob → **同步** base64（不能用 FileReader：它是异步的，
   *  而素材上传要先做体积校验，校验与编码应在一个函数里完成） */
  function toBase64(bytes) {
    if (typeof bytes === 'string') return bytes;   // 已经是 base64
    let view = null;
    if (Object.prototype.toString.call(bytes) === '[object ArrayBuffer]') view = new Uint8Array(bytes);
    else if (ArrayBuffer.isView(bytes)) view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (!view) return null;
    if (typeof btoa === 'function') {
      /* 分块转：一次 apply 几十万个参数会爆栈（大图 20MB → 2000 万参数） */
      let bin = '';
      const CHUNK = 0x8000;
      for (let i = 0; i < view.length; i += CHUNK) {
        bin += String.fromCharCode.apply(null, view.subarray(i, i + CHUNK));
      }
      return btoa(bin);
    }
    return null;
  }

  /**
   * 上传素材（总册 §3.2：POST /api/assets，base64 JSON）。
   * > 20MB 直接拒绝；失败**不入队**（队列不得含二进制，调用方应先拿到 assetId 再写业务请求）。
   * @param {ArrayBuffer|Blob|Uint8Array|string} bytes
   * @param {string} mime
   * @returns {Promise<object>} AssetMeta
   */
  async function uploadAsset(bytes, mime) {
    let size = 0;
    let b64 = null;
    const tag = Object.prototype.toString.call(bytes);
    if (tag === '[object Blob]' || tag === '[object File]') {
      size = bytes.size;
      if (size > MAX_UPLOAD) throw err('TOO_LARGE', '素材超过 20MB 上限（' + size + ' 字节）');
      /* Blob → ArrayBuffer 是异步的（arrayBuffer()），这里才需要 await */
      const buf = await bytes.arrayBuffer();
      b64 = toBase64(buf);
    } else if (typeof bytes === 'string') {
      size = Math.floor(bytes.length * 3 / 4);
      if (size > MAX_UPLOAD) throw err('TOO_LARGE', '素材超过 20MB 上限（约 ' + size + ' 字节）');
      b64 = bytes;
    } else {
      size = tag === '[object ArrayBuffer]' ? bytes.byteLength : (ArrayBuffer.isView(bytes) ? bytes.byteLength : 0);
      if (!size) throw err('BAD_BODY', 'uploadAsset 需要 ArrayBuffer / TypedArray / Blob / base64 字符串');
      if (size > MAX_UPLOAD) throw err('TOO_LARGE', '素材超过 20MB 上限（' + size + ' 字节）');
      b64 = toBase64(bytes);
    }
    if (!b64) throw err('BAD_BODY', '无法把素材编码为 base64（当前环境缺 btoa）');

    /* 上传不重试也不入队：一次 20MB 的 base64 请求重发代价高，且离线时留着二进制没有意义。
     * 调用方（history-store / ai）拿到 NETWORK 错误后自行决定"下次再传"。 */
    const data = await requestOnce('POST', '/api/assets', { mime, data: b64 },
      { timeoutMs: 30000, noRetry: true });
    return data;
  }

  /**
   * 补传队列：严格 FIFO。
   * @returns {Promise<{sent:number, failed:number}>}
   */
  async function flushPending() {
    const q = readQueue();
    if (!q.length) return { sent: 0, failed: 0 };
    let sent = 0;
    let failed = 0;
    /* 快照一份 id 列表：队列在循环里会被修改，直接遍历原数组会漏项 */
    const ids = q.map(x => x && x.id);
    for (const id of ids) {
      const item = readQueue().find(x => x && x.id === id);
      if (!item) continue;
      try {
        /* 补传同样是写请求，但**不再入队**（它已经在队列里了）也不再重试 —— 逐项 4s 超时，
         * 离线时 50 项各重试一次要等 10 秒，启动后台任务不该拖这么久。 */
        await requestOnce(item.method || 'POST', item.path, item.body === null ? undefined : item.body,
          { idempotencyKey: item.idempotencyKey, noRetry: true });
        finishPending(id);   // 成功即出队（spec-04 §2.1）
        sent++;
      } catch (e) {
        failed++;
        /* 业务错误（10002/10004/10008）重放多少次都同样失败，且重试已证明失败 —— 丢弃，
         * 否则它会永远堵在队首，把后面所有新快照都挡住（FIFO 的代价必须由"丢弃永久失败"来平衡）。 */
        if (e && typeof e.code === 'number') finishPending(id);
        /* 网络/超时错误：保留，下次再试 */
      }
    }
    if (sent) {
      available = true;
      toast('已同步 ' + sent + ' 条本地暂存', 'ok');
    }
    emit();
    return { sent, failed };
  }

  function pendingCount() { return readQueue().length; }

  /** 订阅状态变化；返回取消订阅函数（面板关闭时用它，避免回调泄漏） */
  function onChange(fn) {
    if (typeof fn !== 'function') return function () {};
    listeners.push(fn);
    return function () {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  }

  NS.dbClient = {
    init,
    get,
    post,
    patch,
    del,
    uploadAsset,
    flushPending,
    pendingCount,
    onChange,
    /* available 要能读：用 getter，外部无法直接改状态（只能通过 init / 请求结果） */
    get available() { return available; },
    /* 供测试/诊断：读取当前配置 */
    _debug() { return { baseUrl, pending: readQueue().length, available, storage: !!store() }; },
  };
})();
