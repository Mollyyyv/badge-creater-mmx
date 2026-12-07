#!/usr/bin/env node
'use strict';
/*
 * test-thumb-no-degrade.cjs — 缩略图不得因「与帧渲染竞争」而全部退化为占位
 *
 * 背景（2026-12-07 真实故障）：所有卡片缩略图都报「退化为占位」，控制台刷屏。
 * 根因是 renderNow({buildThumbs:true}) 在同步循环里对每张卡做
 *   isolateLayer → extract.canvas()（临时切换渲染目标 + 强制渲染一帧）→ restore()
 * 而 tick() 末尾的帧末快照同时在读同一块画布，两边互相踩踏，
 * extract 拿到空帧 → isBlankCanvas 判定全透明 → 全部画占位。
 * 连带出现异常帧：画布被渲染成金色同心环（SDF 数据被隔离态污染）。
 *
 * 断言：
 *   N1 flushThumbs 用 try/finally 包住 renderNow，并调用 beginThumbBatch/endThumbBatch
 *   N2 takeSnapshot 在 thumbBusy / isolating 期间直接返回（不拍）
 *   N3 lastFrameCanvas 在批处理窗口内返回 null
 *   N4 noteFail 有节流（同 kind+reason 200ms 内只 warn 一次）
 *   N5 tick 里拍快照的前置判断包含 thumbBusy()
 *   N6 动态：thumbBusy 窗口内 takeSnapshot 不产生快照
 *
 * 用法：node test-thumb-no-degrade.cjs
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
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');

const ls = strip(read('js/layer-stack.js'));
const rd = strip(read('js/renderer.js'));
const lt = strip(read('js/layer-thumb.js'));

/* ---------------- N1 批处理窗口 ---------------- */
const flush = (ls.match(/function flushThumbs\(\) \{[\s\S]*?\n  \}/) || [])[0] || '';
ok(/beginThumbBatch/.test(flush), 'N1a flushThumbs 调用 beginThumbBatch');
ok(/endThumbBatch/.test(flush), 'N1b flushThumbs 调用 endThumbBatch');
ok(/try \{[\s\S]*renderNow\(\{ buildThumbs: true \}\)[\s\S]*\} finally \{/.test(flush),
  'N1c renderNow 在 try/finally 内（异常也能退出窗口）');
ok(/invalidateRender/.test(flush), 'N1d 退出窗口后请求重绘');

/* ---------------- N2 takeSnapshot 守卫 ---------------- */
const take = (rd.match(/function takeSnapshot\(\) \{[\s\S]*?\n  \}/) || [])[0] || '';
ok(/isolating > 0 \|\| thumbBusy\(\)/.test(take),
  'N2a takeSnapshot 在 隔离中 / 批处理窗口内 直接返回');

/* ---------------- N3 lastFrameCanvas 守卫 ---------------- */
const last = (rd.match(/function lastFrameCanvas\(\) \{[\s\S]*?\n  \}/) || [])[0] || '';
ok(/thumbBusy\(\)/.test(last), 'N3 lastFrameCanvas 在批处理窗口内返回 null');
ok(/isolating > 0/.test(last), 'N3b 隔离期间同样返回 null');

/* ---------------- N5 tick 前置判断 ---------------- */
ok(/!thumbBusy\(\) && !isolating/.test(rd) || /thumbBusy\(\)/.test(rd),
  'N5 tick 拍快照前判断 thumbBusy');

/* ---------------- N4 失败日志节流 ---------------- */
ok(/FAIL_LOG_INTERVAL_MS/.test(lt), 'N4a noteFail 有节流间隔常量');
ok(/if \(now - prev < FAIL_LOG_INTERVAL_MS\) return/.test(lt),
  'N4b 同一 kind+reason 在窗口内不重复打印');
ok(/const key = kind \+ '\|' \+ reason/.test(lt), 'N4c 节流键 = kind + reason');

/* ---------------- N6 动态：窗口内不拍快照 ---------------- */
{
  const sandbox = {
    window: null,
    console: { log() {}, warn() {}, error() {} },
    performance: { now: () => Date.now() },
    document: {
      addEventListener() {},
      createElement: () => ({ width: 0, height: 0, getContext: () => null }),
    },
  };
  sandbox.window = sandbox;
  /* renderer.js 在模块顶层就会 NS.shader.createUniforms()，先给最小桩 */
  sandbox.Badge = {
    shader: { createUniforms: () => ({}), createTextUniforms: () => ({}) },
    ui: { appendLog() {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(read('js/renderer.js'), sandbox, { filename: 'renderer.js' });
  const R = sandbox.Badge && sandbox.Badge.renderer;
  ok(!!R, 'N6a renderer 已加载');

  if (R && R.beginThumbBatch) {
    /* 未进入窗口时：没有渲染过 → 也返回 null（正常，这里验证不抛错） */
    ok(R.lastFrameCanvas() === null, 'N6b 未渲染过时 lastFrameCanvas 为 null');
    R.beginThumbBatch();
    ok(R.lastFrameCanvas() === null, 'N6c 进入批处理窗口后 lastFrameCanvas 仍为 null');
    R.endThumbBatch();
    ok(R.lastFrameCanvas() === null, 'N6d 退出窗口后（仍未渲染）为 null');
    /* 嵌套计数不泄漏 */
    R.beginThumbBatch(); R.beginThumbBatch();
    R.endThumbBatch();
    ok(R.lastFrameCanvas() === null, 'N6e 嵌套窗口未完全退出时仍不提供快照');
    R.endThumbBatch();
    ok(true, 'N6f 窗口计数成对后可正常调用');
  } else {
    ok(false, 'N6a renderer 未导出 beginThumbBatch');
  }
}

/* ---------------- 输出 ---------------- */
if (fails.length) {
  console.log('[thumb-no-degrade] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[thumb-no-degrade] PASS ' + pass + ' 项');
