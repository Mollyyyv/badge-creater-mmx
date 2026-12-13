#!/usr/bin/env node
'use strict';
/*
 * test-thumb-expect-empty.cjs — 「本就没有内容」不得被当成「渲染失败」
 *
 * 背景（2026-12-07 用户反馈）：控制台持续刷
 *   [缩略图] base 退化为占位：渲染结果全透明（该层无内容或槽位越界）
 * 但底板层**本来就没有启用** —— 没有内容不等于渲染失败。
 * 这类告警把真正的错误淹没（用户已多次反馈控制台被刷屏）。
 *
 * 断言：
 *   E1 expectEmpty 对 base 的判定：未启用 / 被开关关掉 → true
 *   E2 图案层：所有图案都被隐藏或无 SDF → true
 *   E3 图案项：自身隐藏或无 SDF → true
 *   E4 正常的底板（启用+可见）→ false（不该被当成空）
 *   E5 正常的图案（可见+SDF）→ false
 *   E6 flushThumbs 里 isBlankCanvas 分支先查 expectEmpty，命中则不 noteFail
 *   E7 isolateLayer 不再用局部 showBase 遮蔽模块级变量
 *
 * 用法：node test-thumb-expect-empty.cjs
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

/* ---------- E6/E7 静态 ---------- */
const lt = read('js/layer-thumb.js');
const rd = read('js/renderer.js');
ok(/function expectEmpty\(item, st\)/.test(lt), 'E6a 定义了 expectEmpty');
ok(/if \(expectEmpty\(item, st\)\) return null;/.test(lt),
  'E6b isBlankCanvas 分支先查 expectEmpty，命中则不告警');
ok(/noteFail\(item\.kind, '渲染结果全透明/.test(lt), 'E6c 真正的空白仍保留告警');
ok(!/const showBase = \(\) =>/.test(rd), 'E7a 不再用局部 showBase 遮蔽模块级变量');
ok(/const showBaseSprite = \(\) =>/.test(rd), 'E7b 改用 showBaseSprite');

/* ---------- 动态：抽取 expectEmpty 执行 ---------- */
{
  const body = (lt.replace(/\r\n/g, '\n').match(/function expectEmpty\(item, st\) \{[\s\S]*?\n  \}/) || [])[0] || '';
  ok(body.length > 200, 'E0 成功抽取 expectEmpty（' + body.length + ' 字符）');
  if (body.length > 200) {
    const sandbox = { window: null, console: { log() {}, warn() {}, error() {} }, Math, Number, Array, Boolean, String };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const fn = vm.runInContext('(function(){ ' + body + '\n return expectEmpty; })()', sandbox, { filename: 'expectEmpty' });

    /* E1 底板 */
    ok(fn({ kind: 'base' }, { base: { enabled: false } }) === true, 'E1a 底板未启用 → 期望为空');
    ok(fn({ kind: 'base' }, { base: { enabled: true }, baseVisible: false }) === true, 'E1b 底板被关掉 → 期望为空');
    ok(fn({ kind: 'base' }, null) === true, 'E1c 无 state → 期望为空（保守）');

    /* E4 正常底板 */
    ok(fn({ kind: 'base' }, { base: { enabled: true }, baseVisible: true }) === false,
      'E4 底板已启用且可见 → 不该被当成空');

    /* E2 图案层 */
    ok(fn({ kind: 'pattern' }, { patternItems: [] }) === true, 'E2a 无图案 → 期望为空');
    ok(fn({ kind: 'pattern' }, { patternItems: [{ visible: false, sdf: {} }] }) === true,
      'E2b 图案全隐藏 → 期望为空');
    ok(fn({ kind: 'pattern' }, { patternItems: [{ visible: true, sdf: null }] }) === true,
      'E2c 图案无 SDF → 期望为空');
    ok(fn({ kind: 'pattern' }, { patternItems: [{ visible: true, sdf: { res: 1024 } }] }) === false,
      'E5 图案可见且有 SDF → 不该被当成空');

    /* E3 图案项 */
    ok(fn({ kind: 'pattern-item', item: { visible: false, sdf: {} } }, {}) === true,
      'E3a 图案项隐藏 → 期望为空');
    ok(fn({ kind: 'pattern-item', item: { visible: true, sdf: null } }, {}) === true,
      'E3b 图案项无 SDF → 期望为空');
    ok(fn({ kind: 'pattern-item', item: { visible: true, sdf: { res: 1024 } } }, {}) === false,
      'E3c 图案项正常 → 不该被当成空');

    /* 文本层不由这里判定 */
    ok(fn({ kind: 'text' }, {}) === false, 'E8 文本层不走 expectEmpty（由 composeTextLayer 单独判定）');
  }
}

/* ---------- 输出 ---------- */
if (fails.length) {
  console.log('[thumb-expect-empty] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[thumb-expect-empty] PASS ' + pass + ' 项');
