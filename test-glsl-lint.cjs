/*!
 * glsl-lint.cjs — 片元着色器的轻量静态校验（无浏览器 / 无 GPU）
 *
 * 背景：test-shader-syntax.cjs 只做正则匹配，无法发现「调用了不存在的函数」「变量未声明」
 * 「括号不配对」「struct 构造参数个数不对」这类会让真机编译失败的问题。
 * 本脚本把片元源码做一遍词法 + 符号表检查，能拦住绝大多数改动引入的编译错误。
 *
 * 检查项：
 *   1. 注释 / 花括号 / 圆括号配对；
 *   2. 所有被调用但未定义的函数（不含 GLSL 内建）；
 *   3. 所有被使用但未声明的标识符（局部变量 / uniform / varying / 函数参数 / 全局函数）；
 *   4. struct 构造调用（Mat(...)）的参数个数与成员数一致。
 *
 * 用法：node test-glsl-lint.cjs   （退出码 0 = 通过）
 * 注意：这是**静态近似**，不能替代真机编译；但它能拦住「删函数没删干净」这类典型事故。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

/* 两个片元都要 lint：图案层（badge）与文本层（text，2026-12-03 v2 解耦后独立）。
 * 两者符号表互不相干，逐个跑一遍最准确；这里用循环把同一套检查跑两次。 */
const SHADER_IDS = ['badge-fragment-shader', 'text-fragment-shader'];
const SHADER_LABELS = { 'badge-fragment-shader': '图案片元', 'text-fragment-shader': '文本片元' };

/* ===== 对每个片元跑一遍相同的检查 ===== */
for (const SHADER_ID of SHADER_IDS) {
const SHADER_LABEL = SHADER_LABELS[SHADER_ID];
const src = html.match(new RegExp('<script type="x-shader/x-fragment" id="' + SHADER_ID + '">([\\s\\S]*?)<\\/script>'))[1];

/* 去掉注释，保留换行以便报行号 */
const noComment = src.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));

/* ---------- 1. 括号配对 ---------- */
function balance(s, open, close) {
  let d = 0, line = 1;
  for (const ch of s) {
    if (ch === '\n') line++;
    if (ch === open) d++;
    else if (ch === close) { d--; if (d < 0) return { ok: false, line, msg: '多余的 ' + close }; }
  }
  return d === 0 ? { ok: true } : { ok: false, line, msg: '未闭合的 ' + open + '（深度 ' + d + '）' };
}
const b1 = balance(noComment, '{', '}');
ok(b1.ok, '花括号配对' + (b1.ok ? '' : '：第 ' + b1.line + ' 行 ' + b1.msg));
const b2 = balance(noComment, '(', ')');
ok(b2.ok, '圆括号配对' + (b2.ok ? '' : '：第 ' + b2.line + ' 行 ' + b2.msg));

/* ---------- 2. 收集定义与声明 ---------- */
const TYPES = ['float', 'int', 'bool', 'vec2', 'vec3', 'vec4', 'mat2', 'mat3', 'mat4',
  'sampler2D', 'samplerCube', 'void', 'Mat'];

/* 函数定义/声明：类型 名称(...) */
const funcRe = new RegExp(`\\b(?:${TYPES.join('|')})\\s+([A-Za-z_]\\w*)\\s*\\(([^;{)]*)\\)\\s*(;|\\{)`, 'g');
const definedFuncs = new Set();
const funcParams = [];
let m;
while ((m = funcRe.exec(noComment))) {
  definedFuncs.add(m[1]);
  if (m[3] === '{') funcParams.push({ name: m[1], params: m[2] });
}
ok(definedFuncs.size >= (SHADER_ID === 'badge-fragment-shader' ? 30 : 3),
  `[${SHADER_LABEL}] 收集到 ${definedFuncs.size} 个函数定义/声明`);

/* struct 定义 */
const structDefs = {};
const structRe = /struct\s+([A-Za-z_]\w*)\s*\{([\s\S]*?)\}\s*;/g;
while ((m = structRe.exec(noComment))) {
  const fields = Array.from(m[2].matchAll(/\b(?:float|int|bool|vec2|vec3|vec4|mat2|mat3|mat4)\s+([A-Za-z_]\w*)\s*;/g), x => x[1]);
  structDefs[m[1]] = fields;
}

/* 全局声明（uniform / varying / const / attribute）与全局变量 */
const globalNames = new Set();
for (const mm of noComment.matchAll(/\b(?:uniform|varying|attribute)\s+(?:\w+\s+)?([A-Za-z_]\w*)\s*;/g)) globalNames.add(mm[1]);
for (const mm of noComment.matchAll(/\bconst\s+\w+\s+([A-Za-z_]\w*)\s*=/g)) globalNames.add(mm[1]);
/* 全局非 const 变量（形如 `vec4 name = ...;` 在顶层） */

/* 预处理宏与精度语句 */
const RESERVED = new Set([
  'precision', 'mediump', 'highp', 'lowp', 'uniform', 'varying', 'attribute', 'const', 'return',
  'if', 'else', 'for', 'while', 'break', 'continue', 'discard', 'struct', 'void', 'true', 'false',
  'in', 'out', 'inout', 'gl_FragColor', 'gl_Position', 'gl_FragCoord', 'gl_PointCoord',
  'gl_FrontFacing', 'gl_FragData', 'define', 'ifdef', 'ifndef', 'endif', 'else',
  ...TYPES, ...Object.keys(structDefs),
]);

const BUILTIN_FUNCS = new Set([
  'radians', 'degrees', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan',
  'pow', 'exp', 'log', 'exp2', 'log2', 'sqrt', 'inversesqrt',
  'abs', 'sign', 'floor', 'ceil', 'fract', 'mod', 'min', 'max', 'clamp', 'mix', 'step', 'smoothstep',
  'length', 'distance', 'dot', 'cross', 'normalize', 'faceforward', 'reflect', 'refract',
  'matrixCompMult', 'lessThan', 'lessThanEqual', 'greaterThan', 'greaterThanEqual', 'equal',
  'notEqual', 'any', 'all', 'not',
  'texture2D', 'texture2DProj', 'textureCube',
  'dFdx', 'dFdy', 'fwidth', 'vec2', 'vec3', 'vec4', 'mat2', 'mat3', 'mat4',
  'int', 'float', 'bool', 'main',
]);

/* ---------- 3. 函数体内：调用与变量使用 ---------- */
const bodyRe = /(?:^|\n)\s*(?:(?:uniform|varying|attribute)\s+[^;]*;|const\s+[^;]*;|[^;{}]*;|\s*)*?/; /* 占位，未用 */

function checkFunction(fname, body) {
  const params = (funcParams.find(f => f.name === fname) || { params: '' }).params;
  const scope = new Set(globalNames);
  for (const p of params.split(',')) {
    const pm = p.trim().match(/(?:const\s+)?(?:in\s+|out\s+|inout\s+)?\w+\s+([A-Za-z_]\w*)$/);
    if (pm) scope.add(pm[1]);
  }
  /* 局部声明：截到 `=` 之前，再按逗号切分（支持 vec4 a = f(x), b = y; / Mat mt = ...;） */
  const TYPE_ALT = 'float|int|bool|vec2|vec3|vec4|mat2|mat3|mat4|Mat';
  for (const mm of body.matchAll(new RegExp(`\\b(?:${TYPE_ALT})\\s+([^;{}]+);`, 'g'))) {
    let decl = mm[1];
    const eq = decl.indexOf('=');
    if (eq >= 0) decl = decl.slice(0, eq);
    for (const part of decl.split(',')) {
      const nm = part.trim().match(/^([A-Za-z_]\w*)/);
      if (nm) scope.add(nm[1]);
    }
  }
  /* 带初始化的多变量声明：vec4 a = ..., b = ...; 中 `,` 之后的声明项 */
  for (const mm of body.matchAll(new RegExp(`\\b(?:${TYPE_ALT})\\s+\\w+\\s*=`, 'g'))) {
    /* 找到该语句的终点，扫描语句体里的 `, name =` */
    const rest = body.slice(mm.index);
    const end = rest.indexOf(';');
    if (end < 0) continue;
    for (const cm of rest.slice(0, end).matchAll(/,\s*([A-Za-z_]\w*)\s*=/g)) scope.add(cm[1]);
  }
  /* for 循环变量 */
  for (const mm of body.matchAll(/for\s*\(\s*(?:float|int)\s+([A-Za-z_]\w*)/g)) scope.add(mm[1]);

  /* 调用：标识符后跟 ( —— 先把结构体成员调用与 swizzle 排除 */
  const calls = new Set();
  for (const mm of body.matchAll(/(?<![.\w])([A-Za-z_]\w*)\s*\(/g)) calls.add(mm[1]);
  /* 本片元用「先声明后使用」，函数可能定义在调用点之后 → 只要全局有定义即算已声明 */
  const known = new Set([...definedFuncs, ...allDeclaredFuncs]);
  const undefCalls = [...calls].filter(c => !known.has(c) && !BUILTIN_FUNCS.has(c) && !RESERVED.has(c));
  ok(undefCalls.length === 0, `${fname}() 内无未定义函数调用${undefCalls.length ? '：' + undefCalls.join(', ') : ''}`);

  /* struct 构造：Mat(...) 参数个数 */
  for (const [sname, fields] of Object.entries(structDefs)) {
    const re = new RegExp(`(?<![.\\w])${sname}\\s*\\(([^()]*)\\)`, 'g');
    let sm;
    while ((sm = re.exec(body))) {
      const args = sm[1].split(',').map(x => x.trim()).filter(Boolean);
      /* 参数里若含嵌套函数调用，计数会偏差；出现括号就跳过（正则已排除成对括号内容） */
      ok(args.length === fields.length,
        `${fname}() 内 ${sname}(...) 参数个数 = ${fields.length}（实际 ${args.length}）`);
    }
  }

  /* 标识符使用：排除关键字 / 类型 / 已声明 / swizzle（紧跟在 . 之后） */
  const SWZ = /^(?:[xyzw]{1,4}|[rgba]{1,4}|[stpq]{1,4})$/;
  const used = new Set();
  for (const mm of body.matchAll(/(?<![.\w])([A-Za-z_]\w*)\b/g)) used.add(mm[1]);
  const unknown = [...used].filter(id => {
    if (RESERVED.has(id)) return false;
    if (definedFuncs.has(id)) return false;
    if (BUILTIN_FUNCS.has(id)) return false;
    if (scope.has(id)) return false;
    if (SWZ.test(id)) return false;
    /* 结构体成员名（x.field 形式已在正则里排除，但参数名可能与成员同名，这里放行已知成员） */
    for (const fields of Object.values(structDefs)) if (fields.includes(id)) return false;
    return true;
  });
  ok(unknown.length === 0, `${fname}() 内无未声明标识符${unknown.length ? '：' + unknown.join(', ') : ''}`);
}

/* 提取每个函数体：行首 `类型 名称(参数) {`，再按花括号深度配对。
 * 必须用行首锚定：函数参数列表里不能出现换行后的表达式，否则会跨越上一个函数的函数体。 */
function extractFunctions(s) {
  const out = [];
  const headRe = new RegExp(`^[ \\t]*(?:${TYPES.join('|')})\\s+([A-Za-z_]\\w*)\\s*\\([^;{)\\n]*\\)\\s*\\{`, 'gm');
  let hm;
  while ((hm = headRe.exec(s))) {
    const name = hm[1];
    let i = hm.index + hm[0].length - 1;   /* 指向 '{' */
    let depth = 0, start = i;
    for (; i < s.length; i++) {
      if (s[i] === '{') depth++;
      else if (s[i] === '}') { depth--; if (depth === 0) break; }
    }
    out.push({ name, body: s.slice(start + 1, i) });
  }
  return out;
}

/* struct 定义体不能当函数体扫描，先剔除 */
let bodySrc = noComment.replace(/struct\s+[A-Za-z_]\w*\s*\{[\s\S]*?\}\s*;/g, mm => mm.replace(/[^\n]/g, ' '));
const funcs = extractFunctions(bodySrc);
ok(funcs.length >= (SHADER_ID === 'badge-fragment-shader' ? 30 : 3), `[${SHADER_LABEL}] 提取到 ${funcs.length} 个函数体`);

/* 全局函数名（定义 + 前向声明）；main 只在函数体内被隐式调用 */
const allDeclaredFuncs = new Set();
for (const mm of bodySrc.matchAll(new RegExp(`\\b(?:${TYPES.join('|')})\\s+([A-Za-z_]\\w*)\\s*\\(`, 'g'))) {
  allDeclaredFuncs.add(mm[1]);
}

for (const f of funcs) checkFunction(f.name, f.body);

} /* end for SHADER_ID */

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
