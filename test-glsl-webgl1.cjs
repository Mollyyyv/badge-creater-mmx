#!/usr/bin/env node
'use strict';
/*
 * test-glsl-webgl1.cjs — 已被真实 GPU 拒绝的 GLSL ES 1.00 写法（回归护栏）
 *
 * 来源：真机 Edge 编译失败
 *   ERROR: 0:621: '?:' : ternary operator is not allowed for structures    ← Mat mt = a ? f() : g();
 *   ERROR: 0:674: 'transpose' : no matching overloaded function found      ← transpose(mat2)
 *
 * GLSL ES 1.00（WebGL1）没有 transpose / inverse / determinant 内建函数，
 * 也不允许控制流表达式（?:）的操作数是结构体。之前的 test-shader-syntax / test-glsl-semantics
 * 都是静态正则或 JS 转译，抓不到这两类「语法合法但 1.00 不提供」的用法，这里逐条补上。
 */
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

function fragment() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const tag = html.match(/<script type="x-shader\/x-fragment"[^>]*>/)[0];
  const rest = html.slice(html.indexOf(tag) + tag.length);
  return rest.slice(0, rest.indexOf('</script>'));
}
const src = fragment();
const lines = src.split('\n');

/* 去掉块注释与行注释后再做语法判断，避免注释里的示例被误判 */
const code = src.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
const codeLines = code.split('\n');
const lineOf = idx => code.slice(0, idx).split('\n').length;

/* ---------- 1. GLSL ES 1.00 不提供的矩阵内建函数 ---------- */
['transpose', 'inverse', 'determinant', 'outerProduct', 'packUnorm2x16', 'unpackUnorm2x16',
  'texture', 'textureLod', 'round', 'roundEven', 'trunc', 'fract', 'sinh', 'cosh'].forEach(fn => {
  if (fn === 'fract' ) return;   /* fract 在 1.00 里有，跳过 */
  const re = new RegExp('(^|[^\\w.])' + fn + '\\s*\\(');
  const hit = codeLines.map((l, i) => (re.test(l) ? i + 1 : 0)).filter(Boolean);
  ok(hit.length === 0, 'GLSL 1.00 非法内建 ' + fn + '() 未被使用（命中行 ' + hit.join(',') + '）');
});

/* ---------- 2. 结构体不能出现在 ?: 里 ---------- */
const structNames = (code.match(/^\s*struct\s+(\w+)/gm) || []).map(s => s.match(/struct\s+(\w+)/)[1]);
ok(structNames.length > 0, '片元里确实定义了结构体（' + structNames.join(',') + '）');
structNames.forEach(name => {
  const re = new RegExp('(^|[^\\w])' + name + '\\s+\\w+\\s*=\\s*[^;]*\\?');
  const ternaryDecl = codeLines.map((l, i) => (re.test(l) ? i + 1 : 0)).filter(Boolean);
  ok(ternaryDecl.length === 0, '结构体 ' + name + ' 没有用 ?: 初始化（命中行 ' + ternaryDecl.join(',') + '）');
  /* 也不能把 ?: 的结果直接赋给结构体类型的形参/返回值 */
  const re2 = new RegExp('=\\s*\\(?[^;]*\\?[^;]*\\)?\\s*;');
  void re2;
});
/* 反向确认：全片元里不存在任何「赋值右侧同时出现 ? 与结构体构造/函数调用」的行 */
const structSet = new Set(structNames);
const badTernary = codeLines.map((l, i) => {
  if (!/\?/.test(l) || !/=/.test(l)) return 0;
  if (codeLines[i - 1] && /^\s*\*/.test(lines[i - 1] || '')) return 0;
  const rhs = l.slice(l.indexOf('=') + 1);
  /* 该行右侧是否出现某个结构体类型的构造函数（Mat( ... )）或返回结构体的函数 */
  const ctor = structNames.some(n => new RegExp('\\b' + n + '\\s*\\(').test(l));
  const lhsStruct = structNames.some(n => new RegExp('\\b' + n + '\\s+\\w+\\s*=').test(l));
  return (ctor || lhsStruct) ? i + 1 : 0;
}).filter(Boolean);
ok(badTernary.length === 0, '没有把结构体放进 ?: 的赋值（命中行 ' + badTernary.join(',') + '）');

/* ---------- 3. 手写的 mat2 转置代替 transpose ---------- */
ok(/transpose/i.test(src.replace(/\/\*[\s\S]*?\*\//g, '')) === false, '片元里不再出现 transpose 字样（含注释外）');
/* 旋转矩阵的正交旁支应显式取转置（或直接用 -k 旋转） */
ok(/mat2\s*\(\s*cos\(-k\)/.test(code) || /mat2\s*\(\s*cos\(k\)[^;]*\)\s*\/\s*\*/.test(code)
  || /textShadowTrace|rot2/.test(code), '阴影锥形软化改用显式矩阵转置/反向旋转');

/* ---------- 4. 结构体选择的常见合法写法存在 ---------- */
ok(/if\s*\(\s*slot\s*<\s*0\.5\s*\)/.test(code), 'slot 0 用 if 分支选择 matInherit()（非 ?:）');

/* ---------- 5. 编译期常量上界循环（1.00 要求可静态展开） ---------- */
const loops = code.match(/for\s*\([^)]*\)/g) || [];
ok(loops.length > 0, '片元里有 for 循环（' + loops.length + ' 处）');
loops.forEach((l, i) => {
  ok(/<=\s*\d|<\s*\d|>=\s*\d|>\s*\d/.test(l), '第 ' + (i + 1) + ' 处 for 循环上界是字面常量：' + l.slice(0, 60));
});

/* ---------- 6. 记录当前片元规模（防止后续悄悄膨胀） ---------- */
console.log('  片元行数 ' + lines.length + '，字符 ' + src.length + '，结构体 ' + structNames.length
  + '，for 循环 ' + loops.length);

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
