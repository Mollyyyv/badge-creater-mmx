#!/usr/bin/env node
'use strict';
/*
 * test-render-copy.cjs — 渲染服务文案与接口契约闸门（方案 P1-T4）
 *
 * 守护两件事，全部是**源码静态断言**（不启动服务、不发请求、不读 server/data/）：
 *   1. server/render/render-badge.js 的失败文案：7 条新文案必须都在，6 条旧文案必须绝迹，
 *      错误码收敛为 4 种，renderError 调用点恰好 12 处；
 *   2. server/server.js 的失败响应契约：RENDER_STAGE_HINT 覆盖 7 个 stage，
 *      失败响应 detail 带 stage + hint 且**不泄露 snapshotId**，
 *      RENDER_CODE_TO_HTTP 恰好 3 条（400/422/503），BADGE_RENDER_TOKEN 未配置时不阻断；
 *   3. server/package.json 依赖集合收敛为 { @visioncortex/vtracer, jpeg-js, pngjs }。
 *
 * 运行：node --no-warnings test-render-copy.cjs
 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
let pass = 0;
let fail = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fail++; fails.push(m); console.error('  \u2717 ' + m); } };
const eq = (a, b, m) => ok(a === b, m + '（期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a) + '）');

const renderSrc = fs.readFileSync(path.join(ROOT, 'server/render/render-badge.js'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server/server.js'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/package.json'), 'utf8'));

/* 注释行去掉后再断文案：避免「注释里还留着旧文案」把断言刷绿，
 * 或「注释里提到新关键词」把断言刷绿。只保留真实代码字符。 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}
const renderCode = stripComments(renderSrc);
const serverCode = stripComments(serverSrc);

/* ---------- #1 新文案 7 条（brief §任务 A 的 7 个错误 message，逐字比对） ----------
 * 用完整文案而不是关键词：关键词比对挡不住「有人把整句换成含 WebGL 的模糊句」
 * （评审变异 M8 曾 16/16 全绿地绕过）。文案必须与 brief 一字不差。 */
const NEW_COPY_EXACT = [
  '生成器服务端无法无头渲染：找不到 Microsoft Edge（请安装 Edge，并确认生成器进程有权启动它）',
  '生成器服务端无头渲染未就绪：Edge 无头进程没有拉起页面（检查 msedge.exe 是否被安全软件拦截）',
  '生成器页面未完成 boot：无头渲染环境没有加载出工作台（检查生成器进程是否有权限读取工作区文件）',
  '生成器页面渲染器 / viewModel 未就绪：无头渲染环境异常（与浏览器 WebGL 无关，看生成器进程 stderr）',
  '生成器服务端导出链路异常：导出截获钩子安装失败（看生成器进程 stderr 定位页面脚本）',
  '生成器页面脚本未加载（historyStore / restoreProjectDoc 不可用）',
  '快照应用失败：',
];
const missingNew = NEW_COPY_EXACT.filter(s => renderCode.indexOf(s) < 0);
eq(missingNew.length, 0, '#1 render-badge.js 含 7 条新文案（逐字）' + (missingNew.length ? '，缺：' + JSON.stringify(missingNew) : ''));

/* 非法 id 那条是拼接式：要求「与生成器渲染环境无关」+「从设计工作台快照卡上的「复制」取得」都在 */
ok(renderCode.indexOf('与生成器渲染环境无关') >= 0, '#1b 非法快照 id 文案点明「与生成器渲染环境无关」');
ok(renderCode.indexOf('请从设计工作台快照卡上的「复制」取得') >= 0, '#1c 非法快照 id 文案给出取得路径');

/* ---------- #2 旧文案的「旧版整句」必须为 0 ----------
 * 注意：新文案**有意**保留了「渲染器 / viewModel 未就绪」「导出截获钩子安装失败」
 * 「historyStore / restoreProjectDoc 不可用」这些词（作为括号里的细节说明），
 * 所以不能按裸关键词判残留，只能按**旧版整句**判：
 *   旧版是「整句就是它」，新版是「前缀是新的、原词被包进括号」。
 * 2026-12-11 修正：上一版按裸关键词断言，Task 2 落地后产生 3 条假阳性。 */
const OLD_COPY = [
  '找不到 Edge 可执行文件',
  '未发现页面 target',
  "'应用未完成 boot'",
  "'渲染器 / viewModel 未就绪'",
  "'导出截获钩子安装失败'",
  "'Badge.historyStore / Badge.restoreProjectDoc 不可用'",
];
const leftover = OLD_COPY.filter(s => renderCode.indexOf(s) >= 0);
eq(leftover.length, 0, '#2 旧版整句全部消失（残留：' + JSON.stringify(leftover) + '）');

/* ---------- #3 renderError( 恰好 12 处 ---------- */
eq((renderCode.match(/renderError\(/g) || []).length, 12, '#3 renderError( 出现次数');

/* ---------- #4 错误码恰好 4 种 ---------- */
const codes = [...new Set((renderCode.match(/BADGE_[A-Z_]+/g) || []))].sort();
eq(JSON.stringify(codes), JSON.stringify(['BADGE_ASSET_MISSING', 'BADGE_RENDER_FAILED', 'BADGE_RESOURCE_EXHAUSTED', 'BADGE_SPEC_INVALID']), '#4 code 字面量去重后 4 种');

/* ---------- #5 server.js RENDER_STAGE_HINT + 7 个 stage 键 ---------- */
const STAGES = ['validate', 'spawn', 'boot', 'export', 'applySnapshot', 'render', 'unknown'];
{
  const hasMap = serverCode.indexOf('RENDER_STAGE_HINT') >= 0;
  ok(hasMap, '#5a server.js 含 RENDER_STAGE_HINT');
  /* 只在 RENDER_STAGE_HINT 的 { … } 块内查 stage 键：块外零散出现同名标识符不算数 */
  const mapBlock = serverCode.match(/RENDER_STAGE_HINT\s*=\s*\{([\s\S]*?)\}/);
  const mapBody = mapBlock ? mapBlock[1] : '';
  /* 变量装的是「已覆盖的键」；后者是「缺哪些」——名字别反（2026-12-11 评审 I-2） */
  const coveredStages = STAGES.filter(s => new RegExp('\\b' + s + '\\b').test(mapBody));
  const missingStages = STAGES.filter(s => coveredStages.indexOf(s) < 0);
  eq(coveredStages.length, STAGES.length, '#5b RENDER_STAGE_HINT 覆盖 7 个 stage 键' + (missingStages.length ? '，缺：' + JSON.stringify(missingStages) : ''));
}

/* ---------- #6 失败响应 detail 含 stage + hint，且不含 snapshotId ----------
 * 注意：detail 的**运行时**行为由 test-render-contract.cjs 验（真起服务真发请求）。
 * 这里只做「源码里确实带了这三个键」的粗筛，不绑定具体写法——
 * 2026-12-11 评审 I-1 后改成 `detail: Object.assign({}, detail, { stage, hint })`，
 * 旧正则只认 `detail: {`，属于把测试绑死在实现细节上。 */
{
  const respMatch = serverCode.match(/return json\(res,\s*http,\s*\{[\s\S]{0,600}?\}\);/);
  ok(!!respMatch, '#6a 找到失败分支的 `return json(res, http, { … })`');
  const detailText = respMatch ? respMatch[0] : '';
  ok(detailText.indexOf('stage') >= 0, '#6b 失败响应含 stage（实际 ' + JSON.stringify(detailText.slice(0, 160)) + '）');
  ok(detailText.indexOf('hint') >= 0, '#6c 失败响应含 hint（实际 ' + JSON.stringify(detailText.slice(0, 160)) + '）');
  ok(detailText !== '' && detailText.indexOf('snapshotId') < 0, '#6d 失败响应不含 snapshotId（不泄露快照 id）');
  /* #6e：detail 是「只加不减」——traceId 是既有契约字段。
   * 它可能在 `const detail = { traceId }` 里，也可能被 Object.assign 展开进来，
   * 所以查**整个 renderBadgeRoute 函数体**，而不是只查那一条 return。 */
  const routeFn = serverCode.match(/async function renderBadgeRoute[\s\S]*?\n\}/);
  const routeBody = routeFn ? routeFn[0] : '';
  ok(routeBody !== '' && /traceId/.test(routeBody), '#6e 失败响应链路保留 traceId（不删既有字段）');
}

/* ---------- #7 RENDER_CODE_TO_HTTP 恰好 3 条，值 400 / 422 / 503 ---------- */
{
  const block = serverCode.match(/const RENDER_CODE_TO_HTTP\s*=\s*\{([\s\S]*?)\};/);
  ok(!!block, '#7a 找到 RENDER_CODE_TO_HTTP 定义');
  const entries = [...(block ? block[1] : '').matchAll(/(BADGE_[A-Z_]+)\s*:\s*(\d{3})/g)]
    .map(m => [m[1], Number(m[2])]);
  eq(entries.length, 3, '#7b RENDER_CODE_TO_HTTP 条目数');
  eq(JSON.stringify(entries.map(e => e[1]).sort((a, b) => a - b)), JSON.stringify([400, 422, 503]), '#7c 映射值为 400 / 422 / 503');
}

/* ---------- #8 BADGE_RENDER_TOKEN 未配置时不阻断 ---------- */
ok(/if\s*\(\s*!\s*RENDER_TOKEN\s*\)\s*\{/.test(serverCode), '#8a 存在 `if (!RENDER_TOKEN)` 分支');
{
  const branch = serverCode.match(/if\s*\(\s*!\s*RENDER_TOKEN\s*\)\s*\{([\s\S]*?)\n\}/);
  const body = branch ? branch[1] : '';
  ok(body.indexOf('console.warn') >= 0, '#8b 该分支是告警（console.warn），不阻断请求（实际 ' + JSON.stringify(body.trim()) + '）');
  /* 反断言：告警分支里不许出现 return / throw / process.exit —— 否则「未配置 token」会变成拒服务。
   * 评审变异 M3 曾在该分支加早退，而旧断言照样全绿。 */
  ok(!/\b(return|throw|process\.exit)\b/.test(body), '#8c 告警分支内无 return / throw / process.exit（不阻断）');
}

/* ---------- #10 health 的三个独立排障键（评审变异 M4b/M4c 漏检，补齐） ---------- */
{
  const healthBlock = serverCode.match(/function renderHealthRoute[\s\S]*?\n\}/);
  const hb = healthBlock ? healthBlock[0] : '';
  ok(hb !== '', '#10a 找到 renderHealthRoute');
  ok(/renderToken\s*:/.test(hb), '#10b health 返回 renderToken');
  ok(/lastErrorCode\s*:/.test(hb), '#10c health 返回 lastErrorCode');
  ok(/lastErrorAt\s*:/.test(hb), '#10d health 返回 lastErrorAt');
  /* 反断言：lastErrorCode 不能写死为 null，必须真的读最近一次失败（变异 M5） */
  ok(!/lastErrorCode\s*:\s*null\b/.test(hb), '#10e lastErrorCode 不是硬编码 null');
}

/* ---------- #11 lastRenderError 只在失败分支写，且成功分支不清空（变异 M1 漏检） ---------- */
{
  /* 只数「重新赋值」：`let lastRenderError = null;` 是声明，不算写入。
   * 去掉声明后，赋值点必须恰好 1 处，且落在 catch 失败分支内。 */
  const declPattern = /(?:let|var|const)\s+lastRenderError\s*=[^;]*;/;
  const declMatch = serverCode.match(declPattern);
  const declIdx = declMatch ? serverCode.indexOf(declMatch[0]) : -1;
  const noDecl = declMatch ? serverCode.replace(declMatch[0], '') : serverCode;
  const writes = [...noDecl.matchAll(/lastRenderError\s*=(?!=)/g)];
  eq(writes.length, 1, '#11a 除声明外，lastRenderError 只在 1 处被赋值');
  const catchIdx = serverCode.indexOf('} catch (err) {');
  /* 把去掉声明后的偏移换算回原文位置：声明在 catch 之前，故减去声明长度即可 */
  const writeIdxRaw = writes.length ? writes[0].index : -1;
  const writeIdx = declIdx >= 0 && writeIdxRaw > declIdx ? writeIdxRaw + declMatch[0].length : writeIdxRaw;
  ok(catchIdx >= 0 && writeIdx > catchIdx, '#11b 该赋值在 catch (err) 失败分支内');
  /* 成功分支（return json(res, 200 …)）之前不得出现 lastRenderError = null —— 否则
   * 「一次成功就把上次失败抹掉」，health 的 lastErrorCode 永远看不到历史失败。 */
  const okIdx = serverCode.indexOf("return json(res, 200, {\n      code: 0");
  const clearBeforeSuccess = okIdx >= 0 && /lastRenderError\s*=\s*null/.test(serverCode.slice(0, okIdx));
  ok(!clearBeforeSuccess, '#11c 成功路径不会把 lastRenderError 清成 null');
}

/* ---------- #9 server/package.json 依赖集合 ---------- */
eq(JSON.stringify(Object.keys(pkg.dependencies || {}).sort()), JSON.stringify(['@visioncortex/vtracer', 'jpeg-js', 'pngjs']), '#9 server/package.json dependencies 键集合');

/* ---------- 汇总 ---------- */
console.log('');
if (fail) {
  console.error('失败项：');
  for (const m of fails) console.error('  · ' + m);
}
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
process.exit(fail ? 1 : 0);
