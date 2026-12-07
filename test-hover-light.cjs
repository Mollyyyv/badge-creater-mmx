#!/usr/bin/env node
'use strict';
/*
 * test-hover-light.cjs — 悬停必须走轻量路径（静态 + 动态）
 *
 * 背景（01-stall-diagnosis R-D）：onHover 原先在 hover 变化时调 sync()，
 * 而 sync 会连带触发缩略图生成、文本重烘、图层列表重建 —— 填色模式下"鼠标划过就卡"。
 *
 * 断言：
 *   H1 main.onHover 内不再出现裸 sync() 调用
 *   H2 onHover 调 applyHoverLight(id)
 *   H3 applyHoverLight 走 shader.setHoverId + mark(OVERLAY)
 *   H4 shader 导出 setHoverId，且它只写 uHoverId（不写其它 uniform）
 *   H5 动态：setHoverId 对 uHoverId 相同的 uniform 不重复写
 *   H6 动态：setHoverId 会调 renderer.invalidateRender()
 *
 * 用法：node test-hover-light.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass++; return; }
  fails.push(name);
  console.log('  X ' + name);
}

const mainSrc = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
const shaderSrc = fs.readFileSync(path.join(ROOT, 'js/shader.js'), 'utf8');

/* ---------- H1 onHover 内无裸 sync() ---------- */
const hoverRaw = (mainSrc.match(/onHover\(clientX, clientY\) \{[\s\S]*?\n    \},/) || [])[0] || '';
/* 去掉注释再判：本函数的历史注释里会提到 "sync()"（说明为什么不再用它） */
const hoverBody = hoverRaw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
ok(hoverRaw.length > 100, 'H0 找到 onHover 函数体');
ok(!/(^|[^.\w])sync\(\s*\)/.test(hoverBody), 'H1 onHover 内不再调用裸 sync()');
ok(/applyHoverLight\(/.test(hoverBody), 'H2 onHover 调用 applyHoverLight()');

/* ---------- H3 applyHoverLight 走轻量通道 ---------- */
const lightBody = (mainSrc.match(/function applyHoverLight\(id\) \{[\s\S]*?\n  \}/) || [])[0] || '';
ok(/setHoverId/.test(lightBody), 'H3a applyHoverLight 调 shader.setHoverId');
ok(/STAGE\.OVERLAY/.test(lightBody), 'H3b applyHoverLight 只标 OVERLAY 阶段');

/* ---------- H4 shader 导出 setHoverId ---------- */
ok(/setHoverId/.test(shaderSrc.split('NS.shader =')[1] || ''), 'H4 setHoverId 出现在 NS.shader 导出里');
const setBody = (shaderSrc.match(/function setHoverId\(id, renderer\) \{[\s\S]*?\n  \}/) || [])[0] || '';
ok(!/uSelectedId|uAlbedo|uRegionLut|uMatPriority/.test(setBody), 'H4b setHoverId 不写其它 uniform');

/* ---------- H5/H6 动态 ---------- */
{
  const sandbox = { window: null, document: { addEventListener() {} }, console: { log() {} } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(shaderSrc, sandbox, { filename: 'shader.js' });
  const NS = sandbox.Badge;

  let invalidated = 0;
  const u1 = { uHoverId: 0, other: 1 };
  const u2 = { uHoverId: 0, other: 2 };
  const renderer = {
    patternSlots: [{ filter: { uniforms: u1 } }, { filter: { uniforms: u2 } }],
    baseUniforms: { uHoverId: 0 },
    invalidateRender() { invalidated++; },
  };
  const wrote1 = NS.shader.setHoverId(7, renderer);
  ok(u1.uHoverId === 7 && u2.uHoverId === 7, 'H5a 所有图案 slot 的 uHoverId 都写成新值');
  ok(wrote1 === 3, 'H5b 首次写入 3 个 uniform（实际 ' + wrote1 + '）');
  ok(invalidated === 1, 'H6 写入后请求重绘 1 次');
  const wrote2 = NS.shader.setHoverId(7, renderer);
  ok(wrote2 === 0 && invalidated === 1, 'H5c 值未变时不重复写、不重复请求重绘');
  NS.shader.setHoverId(0, renderer);
  ok(u1.uHoverId === 0 && invalidated === 2, 'H5d 清空悬停（0）同样生效');
}

/* ---------- 输出 ---------- */
if (fails.length) {
  console.log('[hover-light] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[hover-light] PASS ' + pass + ' 项');
