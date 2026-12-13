/*!
 * test-ai-provider.cjs — Provider 适配层（P0-2）
 * 运行：node test-ai-provider.cjs
 * 覆盖：b64 / url 归一化、120s 超时、上游 5xx、空 data、未配置、模型映射。
 * 不发起真实网络请求。
 */
'use strict';

const PR = require('./server/ai/providers.js');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${b}，实际 ${a}）`);

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);

// AbortSignal.timeout 的计时器是 unref 的；测试必须自己保活，否则 Node 会提前退出。
const keepAlive = setInterval(() => {}, 1000);

const CFG = {
  provider: 'mock',
  openai: { apiKey: '', baseUrl: 'https://api.openai.com/v1', model: 'gpt-image-1' },
  doubao: { apiKey: 'k', baseUrl: 'https://ark.example/api/v3', model: 'doubao-seedream-5-0-flash' },
};

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    return handler(url, opts, calls.length);
  };
  fn.calls = calls;
  return fn;
}

(async () => {
  /* 1. b64 成功 + 请求体 */
  {
    const fetchImpl = fakeFetch(async () => ({
      ok: true, status: 200,
      json: async () => ({ data: [{ b64_json: PNG.toString('base64') }] }),
    }));
    const r = await PR.callProvider({
      provider: 'doubao', prompt: '【主体】五角星', size: '1024x1024',
      config: CFG, fetchImpl,
    });
    const body = JSON.parse(fetchImpl.calls[0].opts.body);
    eq(fetchImpl.calls[0].url, 'https://ark.example/api/v3/images/generations', '端点拼接');
    eq(body.n, 1, '强制 n=1（上游忽略 n）');
    eq(body.prompt, '【主体】五角星', 'prompt 原样传递');
    eq(body.response_format, 'b64_json', '请求 b64_json');
    eq(body.model, 'doubao-seedream-5-0-flash', '模型取 config');
    eq(r.mime, 'image/png', 'b64 返回 PNG MIME');
    ok(Buffer.compare(r.buffer, PNG) === 0, 'b64 解码正确');
  }

  /* 2. url 成功：二次下载 */
  {
    const fetchImpl = fakeFetch(async (url, opts, n) => {
      if (n === 1) return { ok: true, status: 200, json: async () => ({ data: [{ url: 'https://cdn.example/i.jpg' }] }) };
      return { ok: true, status: 200, arrayBuffer: async () => JPG };
    });
    const r = await PR.callProvider({
      provider: 'doubao', prompt: 'x', size: '1024x1024', config: CFG, fetchImpl,
    });
    eq(fetchImpl.calls.length, 2, 'url 形式触发二次下载');
    eq(fetchImpl.calls[1].url, 'https://cdn.example/i.jpg', '下载地址取 url 字段');
    eq(r.mime, 'image/jpeg', '按魔数识别 JPEG');
    ok(Buffer.compare(r.buffer, JPG) === 0, '下载内容正确');
  }

  /* 3. 超时 */
  {
    const fetchImpl = (url, opts) => new Promise((_, rej) => {
      const abort = () => { const e = new Error('aborted'); e.name = 'TimeoutError'; rej(e); };
      if (opts.signal.aborted) return abort();
      opts.signal.addEventListener('abort', abort, { once: true });
    });
    const t0 = Date.now();
    let err = null;
    try {
      await PR.callProvider({
        provider: 'doubao', prompt: 'x', size: '1024x1024', config: CFG,
        fetchImpl, timeoutMs: 120,
      });
    } catch (e) { err = e; }
    ok(!!err, '超时必须抛错');
    eq(err && err.code, 10003, '超时 code=10003');
    eq(err && err.http, 504, '超时 http=504');
    ok(Date.now() - t0 < 1500, '超时在 1.5s 内返回');
  }

  /* 4. 上游 5xx */
  {
    const fetchImpl = fakeFetch(async () => ({
      ok: false, status: 500, statusText: 'Server Error',
      json: async () => ({ error: { message: 'boom' } }),
    }));
    let err = null;
    try {
      await PR.callProvider({ provider: 'doubao', prompt: 'x', size: '1024x1024', config: CFG, fetchImpl });
    } catch (e) { err = e; }
    eq(err && err.code, 10003, '5xx code=10003');
    eq(err && err.http, 502, '5xx http=502');
    ok(String(err && err.msg).includes('boom'), '错误信息透传上游 message');
  }

  /* 5. 空 data */
  {
    const fetchImpl = fakeFetch(async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) }));
    let err = null;
    try {
      await PR.callProvider({ provider: 'doubao', prompt: 'x', size: '1024x1024', config: CFG, fetchImpl });
    } catch (e) { err = e; }
    eq(err && err.code, 10004, '空 data code=10004');
    eq(err && err.http, 422, '空 data http=422');
  }

  /* 6. 未配置 */
  {
    const cfg = { ...CFG, doubao: { ...CFG.doubao, apiKey: '' } };
    let err = null;
    try {
      await PR.callProvider({ provider: 'doubao', prompt: 'x', size: '1024x1024', config: cfg, fetchImpl: fakeFetch(async () => {}) });
    } catch (e) { err = e; }
    eq(err && err.code, 10003, '未配置 code=10003');
    eq(err && err.http, 400, '未配置 http=400');
    ok(String(err && err.msg).includes('DOUBAO_API_KEY'), '未配置提示变量名');
  }

  /* 7. 端点拼接 */
  eq(PR.imageGenUrl('https://a/v1', 'https://d'), 'https://a/v1/images/generations', '基地址补后缀');
  eq(PR.imageGenUrl('https://a/v1/images/generations', 'https://d'), 'https://a/v1/images/generations', '已是完整端点不重复');
  eq(PR.imageGenUrl('', 'https://d/v1'), 'https://d/v1/images/generations', '空值用默认基地址');

  /* 8. 模型映射与未配置 */
  eq(PR.MODEL_TO_PROVIDER['doubao-image'], 'doubao', 'doubao-image → doubao');
  eq(PR.pickProvider('mock', CFG).active, 'mock', 'mock 永远可用');
  let perr = null;
  try { PR.pickProvider('nope', CFG); } catch (e) { perr = e; }
  eq(perr && perr.code, 10002, '未知模型 code=10002');
  const cfg2 = { ...CFG, doubao: { ...CFG.doubao, apiKey: '' } };
  perr = null;
  try { PR.pickProvider('doubao-image', cfg2); } catch (e) { perr = e; }
  eq(perr && perr.code, 10003, '未配置 doubao 直接报错，不回退 mock');
  eq(perr && perr.http, 400, '未配置 http=400');

  /* 9. mock 本地出图 */
  {
    const r = await PR.callProvider({ provider: 'mock', prompt: 'x', size: '1024x1024', config: CFG });
    eq(r.mime, 'image/png', 'mock 返回 PNG');
    ok(r.buffer.length > 1000, 'mock PNG 非空');
    ok(r.buffer.slice(0, 4).toString('hex') === '89504e47', 'mock PNG 魔数');
  }

  /* 10. 上游错误归类（2026-12-08：欠费等英文报错转成可操作中文） */
  {
    const cases = [
      ['The request failed because your account has an overdue balance. Request id: 021796', 'AccountOverdueError', '欠费'],
      ['insufficient balance for this request', 'AccountOverdueError', '欠费'],
      ['Authentication error: invalid api key', 'AuthenticationError', '密钥'],
      ['Rate limit exceeded, please retry later', 'RateLimitExceeded', '限流'],
      ['The model doubao-x does not exist', 'ModelNotFound', '模型'],
      ['The request was rejected: sensitive content detected', 'SensitiveContent', '审核'],
    ];
    for (const [raw, code, kw] of cases) {
      const c = PR.classifyUpstreamError(raw);
      eq(c && c.upstreamCode, code, `归类 ${code}`);
      ok(c && c.text.includes(kw), `中文提示含「${kw}」`);
      eq(c && c.raw, raw, '保留上游原文');
    }
    eq(PR.classifyUpstreamError('boom'), null, '未知错误不归类（原样透传）');
    eq(PR.classifyUpstreamError(''), null, '空错误不归类');

    /* 归类后：code 10003 / http 502 / 带 raw 与 upstreamCode */
    const fetchImpl = fakeFetch(async () => ({
      ok: false, status: 403,
      json: async () => ({ error: { message: 'The request failed because your account has an overdue balance. Request id: 021796688656755bbb68783347916baa00f537e1a049cc79a28fc' } }),
    }));
    let err = null;
    try {
      await PR.callProvider({ provider: 'doubao', prompt: 'x', size: '1024x1024', config: CFG, fetchImpl });
    } catch (e) { err = e; }
    eq(err && err.code, 10003, '欠费 code=10003');
    eq(err && err.http, 502, '欠费 http=502');
    eq(err && err.upstreamCode, 'AccountOverdueError', '欠费 upstreamCode');
    ok(String(err && err.msg).startsWith('上游账户欠费'), '欠费中文提示在前');
    ok(!String(err && err.msg).includes('overdue balance'), '英文原文不再直接当提示');
    ok(String(err && err.raw).includes('overdue balance'), '原文存进 raw');
  }

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  clearInterval(keepAlive);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAIL: 测试异常 — ' + (e && e.stack)); clearInterval(keepAlive); process.exit(1); });
