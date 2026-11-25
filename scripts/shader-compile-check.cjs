/*!
 * shader-compile-check.cjs — 真机 GLSL 编译探针（无 CDP）
 *
 * 背景：test-shader-syntax.cjs 只是静态启发式，管不了「GLSL 语义错误」。
 * 本脚本把 index.html 里的**真实片元源码**塞进一个探针页，用 WebGL 真正编译 + 链接，
 * 再把结果写进 DOM；配合 Edge 的 `--dump-dom` 就能在不起 CDP 的环境里拿到编译结论。
 *
 * 用法（Windows，Edge 无法由 Node 直接拉起时）：
 *   node scripts/shader-compile-check.cjs                 # 生成 .tmp/shader-check.html
 *   msedge --headless=new --disable-gpu --virtual-time-budget=3000 \
 *          --dump-dom file:///<repo>/.tmp/shader-check.html > .tmp/dom.html
 *   Select-String -Path .tmp/dom.html -Pattern 'COMPILE_(OK|FAIL)'
 *
 * 退出码：0 = 探针页已生成（编译结论看 dump 出来的 DOM）
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const m = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/);
if (!m) { console.error('找不到片元着色器块'); process.exit(2); }
const frag = m[1];

/* 探针页：用完全相同的一份片元源码编译 + 链接；结果写进 title 和 <pre> */
const page = `<!doctype html><meta charset="utf-8"><title>pending</title>
<pre id="r">pending</pre>
<script>
var FS = ${JSON.stringify(frag)};
var VS = 'attribute vec2 aVertexPosition;\\nuniform mat3 projectionMatrix;\\nvoid main(){gl_Position=vec4((projectionMatrix*vec3(aVertexPosition,1.0)).xy,0.0,1.0);}';
function report(ok, msg) {
  document.title = ok ? 'COMPILE_OK' : 'COMPILE_FAIL';
  document.getElementById('r').textContent = (ok ? 'COMPILE_OK' : 'COMPILE_FAIL') + ' ' + msg;
}
try {
  var c = document.createElement('canvas');
  var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
  if (!gl) { report(false, 'NO_GL'); }
  else {
    function sh(type, src, label) {
      var s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        report(false, label + ' :: ' + gl.getShaderInfoLog(s));
        return null;
      }
      var log = (gl.getShaderInfoLog(s) || '').trim();
      if (log) console.log(label + ' 警告: ' + log);
      return s;
    }
    var vs = sh(gl.VERTEX_SHADER, VS, 'VERTEX');
    var fs = vs && sh(gl.FRAGMENT_SHADER, FS, 'FRAGMENT');
    if (vs && fs) {
      var p = gl.createProgram();
      gl.attachShader(p, vs); gl.attachShader(p, fs); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        report(false, 'LINK :: ' + gl.getProgramInfoLog(p));
      } else {
        var n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
        var tex = 0;
        for (var i = 0; i < n; i++) {
          var info = gl.getActiveUniform(p, i);
          if (info && info.type === gl.SAMPLER_2D) tex++;
        }
        report(true, 'uniforms=' + n + ' samplers=' + tex
          + ' maxVec=' + gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS)
          + ' maxTex=' + gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS));
      }
    }
  }
} catch (e) { report(false, 'EXCEPTION ' + (e && e.message)); }
</script>`;

const outDir = path.join(ROOT, '.tmp');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, 'shader-check.html');
fs.writeFileSync(out, page, 'utf8');
console.log('探针页已生成：' + out);
