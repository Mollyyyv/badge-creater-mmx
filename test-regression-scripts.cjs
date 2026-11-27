/*!
 * test-regression-scripts.cjs — 回归脚本的静态契约（防止脚本与页面 API 漂移）
 *
 * 覆盖：
 *   ① cdp-client 被 ui-smoke 与 text-light-regression 共用（不再各自实现一份 WS）
 *   ② text-light-regression 只通过 Badge.debug.state / NS.handlers 等已导出面访问页面
 *   ③ 回归用例 id 与方案 §5 的验收编号对得上（T1/T2/T3 覆盖 V1/V2/V3 的核心断言）
 *   ④ .ps1 与 .mjs 两处入口都存在
 *
 * 运行：node test-regression-scripts.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- ① 共用 CDP 客户端 ---------- */
const cdpClient = read('scripts/cdp-client.mjs');
const smoke = read('scripts/ui-smoke.mjs');
const reg = read('scripts/text-light-regression.mjs');
ok(/export class CdpSocket/.test(cdpClient) && /export function cdp/.test(cdpClient), 'cdp-client 导出 CdpSocket/cdp');
ok(/from '\.\/cdp-client\.mjs'/.test(smoke), 'ui-smoke 使用共用 CDP 客户端');
ok(/from '\.\/cdp-client\.mjs'/.test(reg), 'text-light-regression 使用共用 CDP 客户端');
ok(!/class CdpSocket/.test(reg), '回归脚本不再内联 WebSocket 实现');

/* ---------- ② 只访问已导出的公开面 ---------- */
const mainSrc = read('js/main.js');
ok(/NS\.debug = \{/.test(mainSrc), 'main.js 导出 NS.debug');
ok(/get state\(\) \{ return state; \}/.test(mainSrc), 'NS.debug.state 只读出口存在');
ok(/syncFrameUniforms\(\) \{/.test(mainSrc), 'NS.debug.syncFrameUniforms 存在');
ok(/NS\.handlers = handlers;/.test(mainSrc), 'NS.handlers 曝光给回归脚本');
ok(/NS\.applyParam = applyParam;/.test(mainSrc), 'NS.applyParam 曝光给回归脚本');
/* 回归脚本内不得直接写 Badge.state.*（必须走 Badge.debug.state） */
ok(!/\bBadge\.state\.\w+\s*=/.test(reg) && !/B\.state\.\w+\s*=/.test(reg), '回归脚本不直接写 Badge.state');
ok(/Badge\.debug\.state/.test(reg), '回归脚本读状态走 Badge.debug.state');
ok(/\.handlers\.onAddTextLayerPreset\(/.test(reg) && /\.handlers\.onSetTextParam\(/.test(reg),
  '回归脚本经 handlers 触发编辑（与 UI 同一条写入口）');

/* ---------- ③ 用例覆盖 ---------- */
ok(/T1\.canvas-extent/.test(reg), 'T1 对应 V1（画布全域）');
ok(/T2\.materials-distinct/.test(reg), 'T2 对应 V2（材质可区分）');
ok(/T3\.shadow-length-model/.test(reg) && /T3\.shadow-direction-model/.test(reg), 'T3 对应 V3（阴影长度/方向）');
ok(/for \(const az of \[0, 90, 180, 270\]\)/.test(reg), 'T3 覆盖四方位');
ok(/\[3\.44, 30, 45, 60, 89\.9\]/.test(reg), 'T3 覆盖五档仰角（与 03 册 §2.5 一致）');
ok(/report\.json/.test(reg), '输出 report.json');

/* ---------- ③b verify-shader 端到端入口 ---------- */
const vs = read('scripts/verify-shader.cjs');
ok(/fragment-sha256/.test(vs), 'verify-shader 输出片元 SHA-256');
ok(/--run/.test(vs) && /COMPILE_OK/.test(vs), 'verify-shader --run 输出 COMPILE_OK 结论');
ok(/badge-fragment-shader/.test(vs), 'verify-shader 读取 index.html 的真实片元');

/* ---------- ④ 入口文件 ---------- */
ok(fs.existsSync(path.join(ROOT, 'scripts', 'text-light-regression.ps1')), '.ps1 入口存在');
const ps1 = read('scripts/text-light-regression.ps1');
ok(/remote-debugging-port=\$Port/.test(ps1) && /text-light-regression\.mjs/.test(ps1), '.ps1 启动浏览器并调用 .mjs');
ok(/--allow-file-access-from-files/.test(ps1), '.ps1 允许 file:// 访问本地资源（字体/示例）');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
