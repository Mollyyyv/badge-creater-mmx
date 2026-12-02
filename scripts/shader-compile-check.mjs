/*!
 * shader-compile-check.mjs — 用真实浏览器（Edge/Chrome headless）验证片元着色器能否编译链接
 *
 * 为什么需要：test-shader-syntax.cjs 只是正则静态检查，无法发现 GLSL 语法/类型错误。
 * 本脚本启动 headless 浏览器 + CDP，打开 .tmp/shader-check.html（由 verify-shader.cjs 生成），
 * 读取页面里的 COMPILE_OK / COMPILE_FAIL 结论。
 *
 * 用法：node scripts/shader-compile-check.mjs
 * 退出码 0 = 编译链接成功
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpSocket } from './cdp-client.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 9333 + Math.floor(Math.random() * 200);
const PAGE = 'file:///' + path.join(ROOT, '.tmp', 'shader-check.html').replace(/\\/g, '/');

const CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
];
const exe = CANDIDATES.find(p => fs.existsSync(p));
if (!exe) { console.error('未找到 Edge/Chrome'); process.exit(2); }
if (!fs.existsSync(path.join(ROOT, '.tmp', 'shader-check.html'))) {
  console.error('缺少 .tmp/shader-check.html，请先运行 node scripts/verify-shader.cjs');
  process.exit(2);
}

const uiDir = path.join(process.env.TEMP || '/tmp', 'badge-shader-prof-' + process.pid);
const child = spawn(exe, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${uiDir}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=800,600', 'about:blank',
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getWsUrl() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await r.json();
      const page = list.find(t => t.type === 'page');
      if (page && page.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch (e) { /* 还没起来 */ }
    await sleep(250);
  }
  return null;
}

let exitCode = 1;
try {
  const wsUrl = await getWsUrl();
  if (!wsUrl) throw new Error('CDP 端口未就绪');
  const sock = new CdpSocket();
  await sock.connect(wsUrl);
  let msgId = 0;
  const pending = new Map();
  sock.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params) => new Promise((res, rej) => {
    const id = ++msgId;
    pending.set(id, m => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)));
    sock.send(JSON.stringify({ id, method, params: params || {} }));
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: PAGE });
  await sleep(2500);

  const ev = await send('Runtime.evaluate', {
    expression: `(function(){var el=document.getElementById('r');return el?el.textContent:document.title;})()`,
    returnByValue: true,
  });
  const text = String(ev && ev.result && ev.result.value || '');
  console.log('页面结论：' + text);
  if (/^COMPILE_OK/.test(text)) {
    console.log('✓ 片元着色器编译 + 链接成功');
    exitCode = 0;
  } else {
    console.error('✗ 片元着色器编译失败');
    exitCode = 1;
  }
  try { sock.close && sock.close(); } catch (e) { /* 忽略 */ }
} catch (e) {
  console.error('✗ 检查失败：' + e.message);
} finally {
  try { child.kill(); } catch (e) { /* 忽略 */ }
  setTimeout(() => process.exit(exitCode), 300);
}
