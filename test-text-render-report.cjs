#!/usr/bin/env node
'use strict';
/*
 * test-text-render-report.cjs — 文本「看得见/看不见」的诊断出口契约
 *
 * 背景（2026-12-07 v2）：用户报「画布上看不见字，但导出图里有字」。
 * 这类"只在画布路径失效"的问题，静态读代码很难定位（导出与画布走不同装配），
 * 必须有运行时出口把"像素会不会被画出来"的每个环节暴露出来。
 *
 * 本测试锁死：
 *   R1 Badge.debug.textRenderReport 存在且可调用，返回必需字段
 *   R2 无文本层时 verdict 明确指出「没有可见文本层」
 *   R3 uTextOn=0 时 verdict 指出 Pass 被关闭
 *   R4 atlas 为空时 verdict 指出 atlas 无像素
 *   R5 sprite 不存在/不可见时 verdict 指出
 *   R6 uTextUvScale 非单位时 verdict 指出（atlas 域被扩张的回归）
 *   R7 全部正常时 verdict 为 OK
 *   R8 renderer 提供 textSpriteInfo
 *
 * 用法：node test-text-render-report.cjs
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
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

const mn = read('js/main.js');
const mnLF = mn.replace(/\r\n/g, '\n');
const rd = read('js/renderer.js');

/* ---------- R8 / 静态结构 ---------- */
ok(/textRenderReport\(\)/.test(mn), 'R8a main.js 定义 textRenderReport');
ok(/textSpriteInfo\(\)/.test(rd), 'R8b renderer 定义 textSpriteInfo');
ok(/textSpriteInfo/.test(mn), 'R8c main.js 调用 textSpriteInfo');

/* ---------- 动态：抽取 textRenderReport 的核心判定 ---------- */
/* main.js 整体依赖大量宿主对象，这里只把"判定链"抽出来执行。
 * 做法：用正则取出 textRenderReport 函数体，在外层提供它读取的桩。 */
{
  const body = (mnLF.match(/textRenderReport\(\) \{[\s\S]*?\n    \},\n/) || [])[0] || '';
  ok(body.length > 400, 'R0 成功抽取 textRenderReport（' + body.length + ' 字符）');

  if (body.length > 400) {
    const src = body.replace(/^textRenderReport\(\) \{/, '').replace(/\},\s*$/, '');

    function runWith({ layers = [], uTextOn = 1, atlas = { res: 1024, count: 1, alphaCount: 500 },
      sprite = { exists: true, visible: true, w: 800, h: 600 }, uTextUvScale = [1, 1], clippedPct = 0 }) {
      const sandbox = {
        window: null,
        console: { log() {}, warn() {}, error() {} },
        Math, Number, Array, Object, JSON, isFinite, String,
      };
      sandbox.window = sandbox;
      /* 被函数体引用的外部量 */
      sandbox.NS = { renderer: {
        textUniforms: { uTextOn, uTextUvScale, uTextUvOffset: [0, 0], uTextTexSize: atlas ? atlas.res : 1024 },
        textSpriteInfo: () => sprite,
      } };
      sandbox.state = { textLayers: layers, textAtlas: atlas };
      sandbox.that = { textClipReport: () => ({ clippedPct, viewRect: [0, 0, 1, 1], boxExtent: [0, 0, 1, 1] }) };
      vm.createContext(sandbox);
      const fn = vm.runInContext(
        `(function(){ const NS = window.NS, state = window.state, that = window.that;
          return function(){ ${src} }; })()`, sandbox, { filename: 'textRenderReport' });
      /* 函数体用 this.textClipReport()，必须绑定到带该方法的对象上 */
      return fn.call(sandbox.that);
    }

    /* R2 无文本层 */
    const r2 = runWith({ layers: [] });
    ok(r2.verdict.some(v => v.includes('没有可见文本层')), 'R2 无文本层时点明原因');

    /* R3 uTextOn = 0 */
    const r3 = runWith({ layers: [{ id: 'a' }], uTextOn: 0 });
    ok(r3.verdict.some(v => v.includes('uTextOn')), 'R3 Pass 关闭时点明 uTextOn');

    /* R4 atlas 为空 */
    const r4 = runWith({ layers: [{ id: 'a' }], atlas: { res: 1024, count: 0, alphaCount: 0 } });
    ok(r4.verdict.some(v => v.includes('atlas')), 'R4 atlas 无像素时点明原因');

    /* R5 sprite 不可见 */
    const r5 = runWith({ layers: [{ id: 'a' }], sprite: { exists: true, visible: false, w: 800, h: 600 } });
    ok(r5.verdict.some(v => v.includes('visible=false')), 'R5 sprite 被隐藏时点明原因');
    const r5b = runWith({ layers: [{ id: 'a' }], sprite: { exists: false, visible: false, w: 0, h: 0 } });
    ok(r5b.verdict.some(v => v.includes('不存在')), 'R5b sprite 不存在时点明原因');

    /* R6 atlas 域被扩张（回归哨兵） */
    const r6 = runWith({ layers: [{ id: 'a' }], uTextUvScale: [1 / 1.4, 1] });
    ok(r6.verdict.some(v => v.includes('uTextUvScale')), 'R6 atlas 域被扩张时点明原因');

    /* R6b 文本包围盒越界 */
    const r6b = runWith({ layers: [{ id: 'a' }], clippedPct: 30 });
    ok(r6b.verdict.some(v => v.includes('0..1 之外')), 'R6b 文本越出画布时点明原因');

    /* R7 全部正常 */
    const r7 = runWith({ layers: [{ id: 'a' }] });
    ok(r7.verdict.length === 1 && r7.verdict[0].startsWith('OK'), 'R7 全部正常时给出 OK');
  }
}

/* ---------- 输出 ---------- */
if (fails.length) {
  console.log('[text-render-report] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[text-render-report] PASS ' + pass + ' 项');
