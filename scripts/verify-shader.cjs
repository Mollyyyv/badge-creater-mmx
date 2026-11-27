#!/usr/bin/env node
/*!
 * verify-shader.cjs — 端到端着色器验证入口（适配沙箱与真机）
 *
 * 目的：把「改完片元必须证明能编译」变成一条可复核的命令，避免沙箱无浏览器时只能靠目视。
 *
 * 两种模式：
 *   ① 无浏览器（沙箱）：生成探针页 .tmp/shader-check.html —— 页面里编译 **index.html 的真实片元原文**
 *      与顶点着色器并链接，把结果写进 <title>/<pre>；配合 `--dump-dom` 即可取到结论。
 *      同时输出片元源码 SHA-256（前 16 位），用于和安全区记录比对，确保证明对象没被换掉。
 *   ② 有浏览器（真机）：`node scripts/verify-shader.cjs --run`
 *      自启 headless Edge/Chrome，打开探针页，轮询 title 直到 COMPILE_OK / COMPILE_FAIL，直接打印结论。
 *
 * 退出码：0 = COMPILE_OK；1 = COMPILE_FAIL；2 = 环境错误。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '.tmp');
const PROBE = path.join(OUT, 'shader-check.html');
const PORT = 9460;

function readFragment() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const m = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('找不到片元着色器块');
  return m[1];
}

function buildProbe(frag) {
  return `<!doctype html><meta charset="utf-8"><title>pending</title>
<pre id="r">pending</pre>
<script>
var FS = ${JSON.stringify(frag)};
var VS = 'attribute vec2 aVertexPosition;\\nuniform mat3 projectionMatrix;\\nuniform vec4 inputSize;\\nuniform vec4 outputFrame;\\nvarying vec2 vTextureCoord;\\nvoid main(void){ vec2 position = aVertexPosition * max(outputFrame.zw, vec2(0.0)) + outputFrame.xy; gl_Position = vec4((projectionMatrix * vec3(position, 1.0)).xy, 0.0, 1.0); vTextureCoord = aVertexPosition * (outputFrame.zw * inputSize.zw); }';
function report(ok, msg) {
  document.title = ok ? 'COMPILE_OK' : 'COMPILE_FAIL';
  document.getElementById('r').textContent = (ok ? 'COMPILE_OK' : 'COMPILE_FAIL') + ' ' + msg;
}
function compile(gl, type, src, label) {
  var s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    report(false, label + ' :: ' + gl.getShaderInfoLog(s));
    return null;
  }
  return s;
}
try {
  var c = document.createElement('canvas');
  var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
  if (!gl) { report(false, 'NO_GL'); }
  else {
    var fs = compile(gl, gl.FRAGMENT_SHADER, FS, 'fragment');
    var vs = compile(gl, gl.VERTEX_SHADER, VS, 'vertex');
    if (fs && vs) {
      var p = gl.createProgram();
      gl.attachShader(p, vs); gl.attachShader(p, fs); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) report(false, 'link :: ' + gl.getProgramInfoLog(p));
      else {
        var units = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS);
        var vecs = gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS);
        report(true, 'textureUnits=' + units + ' fragUniformVectors=' + vecs);
      }
    }
  }
} catch (e) { report(false, 'EXCEPTION ' + e.message); }
</script>`;
}

async function runInBrowser() {
  const BROWSERS = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ];
  const exe = BROWSERS.find(p => p && fs.existsSync(p));
  if (!exe) { console.error('未找到 Edge/Chrome'); return 2; }
  const profile = fs.mkdtempSync(path.join(require('os').tmpdir(), 'badge-shader-'));
  const child = spawn(exe, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--remote-allow-origins=*',
    '--window-size=800,600', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile,
    pathToFileURL(PROBE).href,
  ], { stdio: 'ignore' });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  try {
    let title = '';
    for (let i = 0; i < 120; i++) {
      await sleep(250);
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        const t = list.find(x => x.type === 'page' && /shader-check/.test(x.url));
        if (t && t.title && /COMPILE_/.test(t.title)) { title = t.title; break; }
      } catch (e) { /* not ready */ }
    }
    console.log(title || 'TIMEOUT: 页面未在 30s 内给出 COMPILE_*');
    return /COMPILE_OK/.test(title) ? 0 : 1;
  } finally {
    try { spawn('C:\\Windows\\System32\\taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (e) { /* ignore */ }
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}

(async () => {
  const frag = readFragment();
  const sha = crypto.createHash('sha256').update(frag).digest('hex');
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(PROBE, buildProbe(frag));
  console.log('fragment-sha256 ' + sha.slice(0, 16));
  console.log('probe          ' + path.relative(ROOT, PROBE));
  if (process.argv.includes('--run')) {
    process.exit(await runInBrowser());
  }
  console.log('未带 --run：探针已生成。真机可执行 `node scripts/verify-shader.cjs --run` 直接得到结论；');
  console.log('沙箱内可 `msedge --headless=new --dump-dom file:///.../.tmp/shader-check.html` 后 grep COMPILE_。');
})();
