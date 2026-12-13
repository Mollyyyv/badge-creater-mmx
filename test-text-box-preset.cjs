/*!
 * test-text-box-preset.cjs — 五分布初始框 + 图层重排纯函数（无浏览器）
 * 覆盖：boxPresetForLayout 五种分布的精确几何/字号/布局、覆盖项、非法 kind 回退；
 *       moveIdTo 首/尾/相邻/幂等/未知 id/空数组六类边界。
 * 运行：node test-text-box-preset.cjs    （退出码 0 = 全绿）
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'text-layers.js'), 'utf8'));
const L = global.window.Badge.textLayers;

let pass = 0, fail = 0;
function ok(fn, name) {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { fail++; console.error('  FAIL ' + name + '\n       ' + e.message); }
}

if (!L || typeof L.boxPresetForLayout !== 'function') {
  console.error('FAIL: NS.textLayers.boxPresetForLayout 未导出');
  process.exit(1);
}
if (typeof L.moveIdTo !== 'function') {
  console.error('FAIL: NS.textLayers.moveIdTo 未导出');
  process.exit(1);
}

/* ---------- 1. 五分布精确值（与方案表 3-2 一致） ---------- */
const CASES = [
  ['straight', { x: 0.36, y: 0.44, w: 0.28, h: 0.12 }, 96, { flowAngle: 0, glyphSkew: 0 }],
  ['archUp', { x: 0.28, y: 0.28, w: 0.44, h: 0.20 }, 88, { curvature: 50, orientation: 'out' }],
  ['archDown', { x: 0.28, y: 0.50, w: 0.44, h: 0.20 }, 88, { curvature: 50, orientation: 'out' }],
  ['ring', { x: 0.25, y: 0.25, w: 0.50, h: 0.50 }, 72, {
    radius: 0.35, startAngle: 0, direction: 'cw', spread: 'full', orientation: 'out',
  }],
  ['diagonal', { x: 0.32, y: 0.40, w: 0.36, h: 0.16 }, 96, { flowAngle: 30, glyphSkew: 0 }],
];

for (const [kind, rect, fontSize, layoutPatch] of CASES) {
  ok(() => {
    const b = L.boxPresetForLayout(kind);
    assert.strictEqual(b.layout.kind, kind, 'kind');
    for (const k of ['x', 'y', 'w', 'h']) {
      assert.ok(Math.abs(b.rect[k] - rect[k]) < 1e-9, 'rect.' + k + ' = ' + b.rect[k]);
    }
    assert.strictEqual(b.fontSize, fontSize, 'fontSize');
    for (const [k, v] of Object.entries(layoutPatch)) {
      assert.strictEqual(b.layout[k], v, 'layout.' + k);
    }
    assert.strictEqual(b.fit, 'text', 'fit');
    assert.strictEqual(b.content, '', 'content 为空');
    assert.strictEqual(b.visible, true, 'visible');
    assert.strictEqual(b.fill.type, 'solid', 'fill.type');
    assert.strictEqual(b.fill.color, '#ffcc66', 'fill.color');
    assert.strictEqual(b.material, 0, 'material');
  }, 'boxPresetForLayout(' + kind + ') 精确匹配');
}

/* ---------- 2. 覆盖项 ---------- */
ok(() => {
  const b = L.boxPresetForLayout('ring', { fontSize: 120, rect: { w: 0.6, h: 0.6 } });
  assert.strictEqual(b.fontSize, 120);
  assert.strictEqual(b.rect.w, 0.6);
  assert.strictEqual(b.rect.h, 0.6);
  assert.strictEqual(b.rect.x, 0.25, '未覆盖的 x 保留预设值');
  assert.strictEqual(b.rect.y, 0.25, '未覆盖的 y 保留预设值');
}, 'opts 只覆盖传入字段');

ok(() => {
  const b = L.boxPresetForLayout('straight', { material: 3, fill: { type: 'solid', color: '#112233' } });
  assert.strictEqual(b.material, 3);
  assert.strictEqual(b.fill.color, '#112233');
}, 'opts.material / opts.fill 生效');

/* ---------- 3. 非法 kind 回退直排 ---------- */
ok(() => {
  const b = L.boxPresetForLayout('nope');
  assert.strictEqual(b.layout.kind, 'straight');
  assert.ok(Math.abs(b.rect.w - 0.28) < 1e-9);
}, '非法 kind 回退 straight');

/* ---------- 4. 返回值为新对象（互不影响） ---------- */
ok(() => {
  const a = L.boxPresetForLayout('archUp');
  const b = L.boxPresetForLayout('archUp');
  a.rect.w = 0.9;
  assert.notStrictEqual(a.rect, b.rect);
  assert.notStrictEqual(a.layout, b.layout);
  assert.ok(Math.abs(b.rect.w - 0.44) < 1e-9);
}, '每次返回独立对象');

/* ---------- 5. moveIdTo 六条边界 ---------- */
ok(() => {
  assert.deepStrictEqual(L.moveIdTo(['a', 'b', 'c'], 'a', 'c', true), ['b', 'c', 'a']);
}, 'moveIdTo 底部项移到最顶');
ok(() => {
  assert.deepStrictEqual(L.moveIdTo(['a', 'b', 'c'], 'c', 'a', false), ['c', 'a', 'b']);
}, 'moveIdTo 顶部项移到最底');
ok(() => {
  assert.deepStrictEqual(L.moveIdTo(['a', 'b', 'c'], 'b', 'a', true), ['a', 'b', 'c']);
}, 'moveIdTo 已在下一位时幂等');
ok(() => {
  assert.deepStrictEqual(L.moveIdTo(['a', 'b', 'c'], 'a', 'a', false), ['a', 'b', 'c']);
}, 'moveIdTo 拖到自己不变');
ok(() => {
  assert.deepStrictEqual(L.moveIdTo(['a', 'b', 'c'], 'x', 'a', false), ['a', 'b', 'c']);
}, 'moveIdTo 未知拖动项原样返回');
ok(() => {
  assert.deepStrictEqual(L.moveIdTo([], 'a', 'b', false), []);
}, 'moveIdTo 空数组');

ok(() => {
  const ids = ['a', 'b', 'c'];
  const snapshot = ids.slice();
  L.moveIdTo(ids, 'a', 'c', true);
  assert.deepStrictEqual(ids, snapshot, '入参不得被修改');
}, 'moveIdTo 不修改入参');

console.log('\n' + pass + '/' + (pass + fail) + ' 通过');
process.exit(fail ? 1 : 0);
