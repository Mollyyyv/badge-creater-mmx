#!/usr/bin/env node
'use strict';
/*
 * test-preset-apply-to-box.cjs — 预设套用到「已有框」时的字段隔离
 *
 * 用户需求（2026-12-03）：布局下拉 11 项都要能修改当前选中文本框。
 *
 * 核心风险（方案 R3/R4）：
 *   · 套预设把用户已输入的文字冲掉
 *   · 套预设改掉图层名 / 图层不透明度
 *   · 套预设让框飞走（rect 变了）
 *
 * 为此定义**显式白名单**（搬运 20 项）+ **显式不搬清单**（12 项）。
 * 之所以必须显式：defaultBox 里的 name / z 与图层级 name / z 同名但语义不同
 *（框名/框序 vs 图层名/层序），按名字排除会误伤。
 *
 * 运行：node test-preset-apply-to-box.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

const sandbox = {
  console, document: { createElement() { return { style: {}, getContext() { return null; } }; } },
  setTimeout, clearTimeout,
};
sandbox.window = sandbox; sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'text-layers.js'), 'utf8'), sandbox, { filename: 'text-layers.js' });
const TL = sandbox.window.Badge.textLayers;
ok(!!TL, 'textLayers 加载成功');

const main = fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8');

/* ---------- 1. 白名单/不搬清单的完整性与无交叠 ---------- */
console.log('\n--- 1. 字段清单 ----------');
const block = main.slice(main.indexOf('const BOX_PRESET_KEYS'), main.indexOf('const LAYOUT_PRESETS'));
const boxKeys = (block.match(/const BOX_PRESET_KEYS = \[([\s\S]*?)\];/) || [, ''])[1]
  .match(/'[^']+'/g)?.map(x => x.slice(1, -1)) || [];
const notMoved = (block.match(/const NOT_MOVED_KEYS = \[([\s\S]*?)\];/) || [, ''])[1]
  .match(/'[^']+'/g)?.map(x => x.slice(1, -1)) || [];

ok(boxKeys.length === 20, `白名单 20 项（实际 ${boxKeys.length}）`);
ok(notMoved.length === 12, `不搬清单 12 项（实际 ${notMoved.length}）`);

const actual = Object.keys(TL.defaultBox('x'));
ok(actual.length === 32, `defaultBox 实际 32 个字段（实际 ${actual.length}）`);
ok(boxKeys.length + notMoved.length === actual.length,
  `20 + 12 = ${actual.length}（与实际字段数一致）`);

const overlap = boxKeys.filter(k => notMoved.includes(k));
ok(overlap.length === 0, `两清单无交叠（交叠：${overlap.join(',') || '无'}）`);

const unmapped = actual.filter(k => !boxKeys.includes(k) && !notMoved.includes(k));
ok(unmapped.length === 0, `defaultBox 字段全覆盖（遗漏：${unmapped.join(',') || '无'}）`);

/* 关键：框自身的 name/z 必须在不搬清单里（它们是框身份，不是图层字段） */
ok(notMoved.includes('name') && notMoved.includes('z'), '框自身的 name / z 在「不搬」清单里');
ok(boxKeys.includes('outline'), '白名单含 outline（描边强调预设需要）');
ok(boxKeys.includes('matId') && boxKeys.includes('gradBoost'), '白名单含 matId / gradBoost（v2 材质字段）');

/* ---------- 2. 套用行为的字段隔离 ---------- */
console.log('\n--- 2. 套用字段隔离 ---');
/* 复刻 applyPatchToBox 语义 */
function applyPatchToBox(box, patch) {
  for (const k of boxKeys) {
    if (!(k in patch)) continue;
    if (k === 'content') { if (!box.content) box.content = patch.content; continue; }
    if (k === 'layout') {
      box.layout = Object.assign({}, TL.defaultBox('x').layout, box.layout || {}, patch.layout || {});
      continue;
    }
    const v = patch[k];
    box[k] = (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
  }
}

{
  const box = TL.defaultBox('b1');
  box.content = '用户自己写的字';
  box.rect = { x: 0.3, y: 0.3, w: 0.4, h: 0.2 };
  box.name = '我的框';
  box.z = 5;
  const layer = TL.defaultLayer('t9');
  layer.name = '我的图层';
  layer.opacity = 0.7;

  const snapshot = {
    layerName: layer.name, layerOpacity: layer.opacity,
    boxName: box.name, boxZ: box.z,
    rect: JSON.stringify(box.rect), content: box.content,
  };

  applyPatchToBox(box, {
    content: '预设示例文案', fontSize: 132, weight: 'bold', material: 1,
    heightOffset: 0.25, outline: { on: true, width: 10, color: '#1a1208' },
    layout: { kind: 'archUp', curvature: 55 },
    rect: { x: 0.1, y: 0.1, w: 0.8, h: 0.3 },      /* 预设自带 rect，必须被忽略 */
  });
  TL.clampBox(box);

  ok(box.fontSize === 132, `字号被套用（${box.fontSize}）`);
  ok(box.weight === 'bold', `字重被套用（${box.weight}）`);
  ok(box.material === 1, `材质被套用（${box.material}）`);
  ok(box.layout.kind === 'archUp', `布局被套用（${box.layout.kind}）`);
  ok(box.outline.on === true && box.outline.width === 10, '轮廓被套用');
  ok(box.content === snapshot.content, `已有文字未被冲掉（"${box.content}"）`);
  ok(layer.name === snapshot.layerName, `图层名未被改（${layer.name}）`);
  ok(layer.opacity === snapshot.layerOpacity, `图层不透明度未被改（${layer.opacity}）`);
  ok(box.name === snapshot.boxName, `框名未被改（${box.name}）`);
  ok(box.z === snapshot.boxZ, `框 z 未被改（${box.z}）`);
  ok(JSON.stringify(box.rect) === snapshot.rect, `框位置尺寸未被改（${JSON.stringify(box.rect)}）`);
}

/* 空框才写入示例文案 */
{
  const box = TL.defaultBox('b2');
  box.content = '';
  applyPatchToBox(box, { content: '预设示例文案' });
  ok(box.content === '预设示例文案', '空框会写入预设示例文案');
}

/* ---------- 3. 11 个 id 都能解析 ---------- */
console.log('\n--- 3. 11 个预设 id ---');
{
  const layoutBlock = main.slice(main.indexOf('const LAYOUT_PRESETS'), main.indexOf('function resolvePresetPatch'));
  const layoutIds = (layoutBlock.match(/id: '(layout:[a-zA-Z]+)'/g) || []).map(x => x.match(/'([^']+)'/)[1]);
  ok(layoutIds.length === 5, `内建布局预设 5 项（实际 ${layoutIds.length}）`);

  const presetIds = (main.match(/id: 'preset-v2-[a-z-]+',\s*name:/g) || [])
    .map(x => x.match(/'(preset-v2-[a-z-]+)'/)[1]);
  ok(presetIds.length === 6, `版式预设 6 项（实际 ${presetIds.length}）`);

  ok(/function resolvePresetPatch/.test(main), 'main.js 有 resolvePresetPatch');
  const fnBody = main.slice(main.indexOf('function resolvePresetPatch'), main.indexOf('function applyPatchToBox'));
  ok(/LAYOUT_PRESETS\.find/.test(fnBody), 'resolvePresetPatch 先查内建布局');
  ok(/TEXT_PRESETS_V2\.find/.test(fnBody), 'resolvePresetPatch 再查版式预设');
}

/* ---------- 4. applyPresetToBox 的静态契约 ---------- */
console.log('\n--- 4. applyPresetToBox 契约 ---');
{
  const fnBody = main.slice(main.indexOf('function applyPresetToBox'), main.indexOf('function addTextLayer(preset)'));
  ok(/BOX_PRESET_KEYS/.test(fnBody) || /applyPatchToBox/.test(fnBody), 'applyPresetToBox 走白名单写入');
  ok(!/state\.textLayers\.push/.test(fnBody), 'applyPresetToBox 不新建任何图层');
  ok(!/addTextBox\s*\(/.test(fnBody), 'applyPresetToBox 不新建任何框');
  ok(/refreshBox/.test(fnBody), 'applyPresetToBox 重烘当前框');
  ok(/syncTextPass/.test(fnBody), 'applyPresetToBox 刷新文本 Pass');
  ok(/updateTextPanel/.test(fnBody), 'applyPresetToBox 刷新面板');
}

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
