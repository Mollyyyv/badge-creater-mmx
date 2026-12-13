#!/usr/bin/env node
'use strict';
/*
 * test-readme-consistency.cjs — README 与代码口径一致性
 *
 * 目的：README 是用户唯一会看的文档。历史上它写「按字号/框大小选 1024/2048/4096」「文本边界受 uBaseClip 裁切」，
 * 与 G1/G2/G3 实施后的真实行为不一致。本测试把 README 承诺的每个关键数值/公式与代码对拍。
 *
 * 只做静态比对，不需要浏览器。
 */
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass++; return; }
  fails.push(name);
  console.error('  \u2717 ' + name);
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

const readme = read('README.md');
const shadowCode = read('js/text-shadow.js');
const atlasCode = read('js/text-atlas.js');
const bakeCode = read('js/text-bake.js');
const animCode = read('js/anim-export.js');
const mainCode = read('js/main.js');

/* ---------- 1. 文本边界（G1）：README 不得再承诺「受 uBaseClip 裁切」 ---------- */
ok(!/文本边界\*\*：与图案\/底板同一套规则/.test(readme), 'README 不再用旧「与图案/底板同一套规则」描述文本边界');
ok(/atlas 覆盖\*\*整个画布 0\.\.1\*\*/.test(readme), 'README 说明文本 atlas 覆盖整个画布 0..1');
ok(/不做内容裁剪/.test(readme), 'README 说明 compositeAtlas 不做内容裁剪');
/* 代码侧：compositeAtlas 里不应再把 uv 夹到 0..1 */
ok(!/Math\.min\(1,\s*Math\.max\(0/.test(bakeCode.slice(bakeCode.indexOf('function compositeAtlas'))),
  'compositeAtlas 内部没有 0..1 的 uv 夹取');

/* ---------- 2. 文本材质：v2 语义与代码一致（2026-12-03 改为特征色径向渐变） ---------- */
ok(/特征色径向渐变/.test(readme), 'README 记录 v2 = 特征色径向渐变');
ok(/越靠边沿越深/.test(readme) && /越靠中轴越亮/.test(readme), 'README 记录「边沿深、中轴亮」的立体原理');
ok(/TEXT_MATERIALS/.test(readme), 'README 记录材质表来源 TEXT_MATERIALS');
ok(/ramp9|径向渐变/.test(readme), 'README 记录渐变实现');
ok(/uStrokeHalfPx/.test(readme), 'README 记录笔画半宽 uStrokeHalfPx');
ok(/setTextMaterialId/.test(readme), 'README 记录写入材质的唯一入口 setTextMaterialId');
ok(/材质列表与图案层 \/ 底板分离/.test(readme) || /不共用图案层/.test(readme), 'README 说明文字材质与图案槽位分离');
const html = read('index.html');
/* 图案层材质解包仍按 5 texel + metalFill 签名 */
ok(/Mat texelToMat\(vec4 a, vec4 b, vec4 c, vec4 d, vec4 e, float metalFill\)/.test(html),
  'index.html 内确有 texelToMat 实现（5 texel + metalFill 签名）');
/* v2：flatShade 已整体删除，文本改用 ramp9 */
ok(!/vec3 flatShade\(/.test(html), 'index.html 内 flatShade 已移除（v2 解耦）');
ok(/vec3 ramp9\(/.test(html), 'index.html 内确有 ramp9 实现（文本片元）');
ok(/INHERIT/.test(read('js/regionize.js')), 'regionize 内有 INHERIT 槽（图案层仍用 s=7）');
ok(/LUT_FLAT_STRIDE/.test(read('js/regionize.js')) && /LUT_ROWS/.test(read('js/regionize.js')),
  'regionize 内 LUT 已扩展（图案层 256×4 + 平面配色 stride）');
/* v2：文本材质开关从 uTextMatOn 改为 uMatOn。
 * uMatOn 由 js/shader.js#syncTextGradientUniforms 写入（main 只传 matOn 语义值），故查 shader。 */
ok(/uMatOn/.test(read('js/shader.js')) && /uMatOn/.test(readme), 'README 的材质渐变开关对应 uMatOn');
ok(!/uTextMatOn/.test(html), 'index.html 不再有 uTextMatOn（已改名 uMatOn）');

/* ---------- 3. 平涂阴影（G3）：README 公式 = 代码公式 ---------- */
ok(/maxDist × cos\(仰角\)/.test(readme), 'README 记录阴影距离口径 maxDist × cos(仰角)');

/* 2026-12-03 修复：阴影距离不再随仰角变化（旧行为是"顶光时收拢为 0"，正是 bug） */
ok(/与光照仰角无关/.test(readme), 'README 说明阴影距离与仰角无关');
ok(/顶光/.test(readme) && /阴影完全消失/.test(readme), 'README 记录了旧 bug（顶光下阴影消失）作为修复依据');
ok(!/顶光时收拢为 0/.test(readme), 'README 不再描述旧行为「顶光时收拢为 0」');
ok(/−normalize\(uLightDir2\)/.test(readme), 'README 记录阴影方向 = −normalize(uLightDir2)');
ok(/maxDistCap: 120/.test(shadowCode), '代码 maxDistCap = 120');
ok(/maxDistPx: 48/.test(shadowCode), '代码 maxDistPx = 48');
ok(/grayDefault: \[0\.45, 0\.45, 0\.45\]/.test(shadowCode), '代码灰色默认 [0.45,0.45,0.45]');

/* ---------- 4. 自适应文本纹理：README 不再写 1024 起点 ---------- */
ok(!/按字号\/框大小选 1024\/2048\/4096/.test(readme), 'README 不再写「按字号/框大小选 1024/2048/4096」');
ok(/下限 2048/.test(readme), 'README 记录 atlas 下限 2048');
ok(/2048/.test(atlasCode), '代码 atlas 基准 2048');
ok(/按\*\*字号 \+ 描边宽度\*\*/.test(readme), 'README 记录分辨率由字号+描边驱动');
ok(/stroke/i.test(atlasCode), 'js/text-atlas.js 参与描边宽度计算');

/* ---------- 5. 动画导出：README 与 anim-export 常量一致 ---------- */
ok(/24fps \/ 1–10s/.test(readme), 'README 记录 24fps / 1–10s');
const lim = animCode.match(/fps:\s*\[([^\]]+)\]/);
ok(!!lim && lim[1].includes('24'), '代码 fps 候选含 24（与 README 一致）');
const sec = animCode.match(/seconds:\s*\[([^\]]+)\]/);
ok(!!sec && sec[1].replace(/\s/g, '') === '1,10', '代码 seconds 区间为 1..10（与 README 一致）');
ok(/vp9→vp8→webm/.test(readme), 'README 记录编码回退链');
ok(/'video\/webm;codecs=vp9'/.test(animCode) && /'video\/webm;codecs=vp8'/.test(animCode),
  '代码编码候选 vp9/vp8 与 README 一致');

/* ---------- 6. 预设数量 ---------- */
const presetCount = (mainCode.match(/id:\s*'[a-z0-9-]+'[^}]*?(?=id:|\]\s*;)/g) || []);
ok(/6 套文字预设/.test(readme), 'README 记录 6 套文字预设');
const v2 = mainCode.slice(mainCode.indexOf('TEXT_PRESETS_V2'));
const v2Block = v2.slice(0, v2.indexOf('\n  ];') >= 0 ? v2.indexOf('\n  ];') : 4000);
const ids = v2Block.match(/id:\s*'[^']+'/g) || [];
ok(ids.length === 6, 'TEXT_PRESETS_V2 恰为 6 套（README 声明 6 套），实际 ' + ids.length);
void presetCount;

/* ---------- 7. 自测入口可执行 ----------
 * 2026-12-13 开源改造：README 不再可能列出每个测试名（139 个，且随开发增删），
 * 旧断言「README 必须列出这 9 个特定文件」既非 README 的义务，也会长期漂红。
 * 改为守真正有意义的三件事：
 *   7a README 提到的测试文件确实存在（不许引用废墟）
 *   7b README 给出了跑测试的方式（npm test 或 node --no-warnings test-*.cjs）
 *   7c README 说明测试随仓库分发（与 .gitignore / 包结构一致，防止文档与策略脱节）
 */
const listed = (readme.match(/node (test-[a-z0-9-]+\.cjs)/g) || []).map(s => s.replace('node ', ''));
const missing = listed.filter(f => !fs.existsSync(path.join(ROOT, f)));
ok(missing.length === 0, 'README 提到的测试文件都存在（缺失：' + missing.join(',') + '）');

ok(/npm test/.test(readme) || /node --no-warnings test-\*?\w*\.cjs/.test(readme),
  'README 给出跑测试的方式（npm test 或 node --no-warnings test-*.cjs）');
ok(/测试随仓库分发|139 个 `test-\*\.cjs`/.test(readme),
  'README 说明测试随仓库分发');

/* 7d 包结构一致：根 package.json 要有 test 脚本，且 tests 目录里确有文件 */
const pkg = JSON.parse(read('package.json'));
ok(pkg.scripts && typeof pkg.scripts.test === 'string' && pkg.scripts.test.length > 0,
  'package.json 声明了 npm test 脚本');
const onDiskTests = fs.readdirSync(ROOT).filter(n => /^test-.*\.cjs$/.test(n));
ok(onDiskTests.length >= 100, '根目录测试文件数量合理（实际 ' + onDiskTests.length + ' 个）');

/* ---------- 8. 已知限制同步 ---------- */
ok(/面积超过画布 4 倍/.test(readme), 'README 记录大框跳过阈值（4 倍画布）');
ok(/4/.test(readme) && /maxAreaRatio/.test(read('js/text-extent.js')), '代码 text-extent 有 maxAreaRatio');
ok(/平涂阴影是平面斜投影近似/.test(readme), 'README 说明阴影是斜投影近似（非真实法线阴影）');

/* ---------- 9. 模块映射表 ---------- */
['js/text-extent.js', 'js/text-shadow.js', 'js/anim-export.js'].forEach(f =>
  ok(readme.includes(f), '模块映射表包含 ' + f));

/* ---------- summary ---------- */
console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) {
  fails.forEach(f => console.error('  - ' + f));
  process.exit(1);
}
