#!/usr/bin/env node
/*
 * check-repo-hygiene.mjs — 仓库卫生守卫
 *
 * 为什么需要它：2026-12-08 收尾时发现根目录沉淀了 139 个测试文件、396 MB 测试临时目录、
 * 截图与调试图，且 `.gitignore` 长期只有 5 条规则。这一次清理如果不变成可执行的规则，
 * 几个月后同样的问题会原样长回来。本脚本把方案「总册 §3.2 白名单 + §3.3 约束表」写成检查：
 *
 *   C-1 根目录跟踪文件只允许白名单（应用 / 静态资产 / 脚本 / 方案档案 / 元数据）
 *   C-2 不得跟踪测试文件（test*.cjs、test*.html、*-probe.*）
 *   C-3 不得跟踪产生产物目录（.tmp/ .perf/ .screenshots/ .worktrees/ …）
 *   C-4 不得跟踪数据目录（server/data/、server/.cache/、server/.quota.json、server/.prefs.json*）
 *   C-5 前端引用一致：index.html 引用的 js/vendor 都在磁盘上；磁盘上的 js 孤儿必须在白名单
 *
 * 用法：
 *   node scripts/check-repo-hygiene.mjs            # 检查（退出码 0 通过 / 1 失败）
 *   node scripts/check-repo-hygiene.mjs --quiet    # 只输出失败项
 *
 * 覆盖机制：某个命中确属误报时，用 `git add -f` 前先把相对路径加进对应 ALLOW_* 集合，
 * 并在注释里写清理由 —— 这比直接改白名单更难被无意识地滥用。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const QUIET = process.argv.includes('--quiet');

/* C-1：根目录（不含子目录）允许的条目
 * 2026-12-13 开源改造：测试改为随仓库分发，根目录因此允许 test-*.cjs / testlib 等（见 C-2）。 */
const ROOT_ALLOW = new Set([
  '.gitignore', '.gitattributes', 'README.md', 'package.json', 'package-lock.json',
  'index.html', 'DEBUG-NOTES.md', '画面约束提示词.md',
  'css', 'js', 'vendor', 'materials', '图片', 'scripts', 'plan', 'server',
  'test-lib', 'preview.html',
]);
/* 根目录允许的测试文件后缀（test-*.cjs / test.html / *.probe.cjs） */
const ROOT_TEST_RE = /^test(-[a-z0-9-]+)?\.cjs$|^test\.html$/i;

/* C-2：测试文件**必须入库**（开源后测试是项目门的一部分）
 * 只拦「临时探针」这类不该长期存在的文件。 */
const TEST_RE = /(^|\/)test[^/]*\.(cjs|html)$|(^|\/)[^/]*probe[^/]*\.[a-z]+$/i;
const TEST_SHIPPED_RE = /(^|\/)test[^/]*\.(cjs|html)$/i;

/* C-3：产物目录 */
const ARTIFACT_PREFIXES = ['.tmp/', '.perf/', '.screenshots/', '.worktrees/',
  '.trae-html-share-packages/', '.superpowers/', '.dsh/'];

/* C-4：运行时数据 */
const DATA_PREFIXES = ['server/data/', 'server/.cache/', 'server/.prefs.json', 'server/.prefs.json.bak',
  'server/.quota.json'];

/* C-5：当前未被 index.html 加载的 js 模块（保留供排障脚本 / test.html 使用） */
const ORPHAN_JS_ALLOW = new Set(['js/adjust.js']);

/* 显式豁免：键为相对路径，值为理由。只在此处加，且必须写理由。 */
const ALLOW_EXPLICIT = new Map([
  // 遗留：仓库根 .dsh/skills 是本机工具链技能目录，已在 .dsh/ 前缀下由 C-3 覆盖
]);

let pass = 0;
const fails = [];

function check(name, bad, hint) {
  if (!bad.length) {
    pass++;
    if (!QUIET) console.log('\u2713 ' + name);
    return;
  }
  fails.push({ name, bad, hint });
  console.error('\u2717 ' + name);
  for (const f of bad.slice(0, 20)) console.error('    - ' + f);
  if (bad.length > 20) console.error('    … 共 ' + bad.length + ' 项');
  if (hint) console.error('    处理：' + hint);
}

function trackedFiles() {
  /* 不用 execFileSync 管道捕获：受限环境（沙箱）里子进程管道 stdio 会被拒绝。
   * 改为让 git 直接把结果写进临时文件，再读回来。 */
  const out = path.join(os.tmpdir(), 'badge-hygiene-' + process.pid + '.txt');
  try {
    execFileSync('git', ['ls-files', '-z', '--', ':!*.png'], {
      cwd: ROOT, stdio: ['ignore', fs.openSync(out, 'w'), 'ignore'],
    });
    return fs.readFileSync(out, 'utf8').split('\0').filter(Boolean);
  } finally {
    try { fs.unlinkSync(out); } catch (e) { /* 临时文件清理失败不影响结论 */ }
  }
}

const files = trackedFiles();
const allowed = f => ALLOW_EXPLICIT.has(f);

/* C-1 根目录白名单 */
const badRoot = files
  .filter(f => !f.includes('/'))
  .filter(f => !ROOT_ALLOW.has(f) && !ROOT_TEST_RE.test(f) && !allowed(f));
check('C-1 根目录只保留应用、文档与测试（白名单 ' + ROOT_ALLOW.size + ' 项 + test-*.cjs）', badRoot,
  '把文件移进子目录，或删掉/取消跟踪：git rm --cached <文件>');

/* C-2 测试文件：
 *   C-2a 临时探针（*probe*）不得入库 —— 那是排障残留
 *   C-2b 测试**应当**入库（开源后贡献者要有办法验证自己的改动），只报告「磁盘上有但没入库」的漏网
 */
const badProbe = files.filter(f => /(^|\/)[^/]*probe[^/]*\.[a-z]+$/i.test(f) && !allowed(f));
check('C-2a 没有临时探针脚本被跟踪', badProbe,
  'git rm --cached <文件>（*probe* 是排障残留，不进版本库）');

const onDiskTests = fs.readdirSync(ROOT).filter(n => /^test[^/]*\.cjs$/i.test(n));
const untrackedTests = onDiskTests.filter(n => !files.includes(n));
check('C-2b 磁盘上的测试文件都已入库（' + onDiskTests.length + ' 个）', untrackedTests,
  'git add <文件>：开源后测试随仓库分发，否则贡献者无从验证');

/* C-3 产物目录 */
const badArtifact = files.filter(f => ARTIFACT_PREFIXES.some(p => f.startsWith(p)) && !allowed(f));
check('C-3 没有产物目录被跟踪（' + ARTIFACT_PREFIXES.join(' ') + '）', badArtifact,
  'git rm --cached -r <目录>，并把目录补进 .gitignore');

/* C-4 运行时数据 */
const badData = files.filter(f => DATA_PREFIXES.some(p => f.startsWith(p)) && !allowed(f));
check('C-4 没有运行时数据被跟踪（server/data/ server/.cache/ .quota.json .prefs.json）', badData,
  'git rm --cached -r <路径>；数据只在本机，绝不进版本库');

/* C-5 前端引用一致：index.html 引用的脚本都在磁盘上，磁盘孤儿在白名单内 */
const htmlPath = path.join(ROOT, 'index.html');
if (fs.existsSync(htmlPath)) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const refs = [...new Set([...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)]
    .map(m => m[1])
    .filter(src => /^(js|vendor)\//.test(src)))];
  const missing = refs.filter(src => !fs.existsSync(path.join(ROOT, src)));
  check('C-5a index.html 引用的 ' + refs.length + ' 个脚本都在磁盘上', missing,
    '补回缺失的脚本，或从 index.html 删除该 <script>');

  const orphans = [];
  for (const dir of ['js', 'vendor']) {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) continue;
    for (const name of fs.readdirSync(abs)) {
      if (!name.endsWith('.js')) continue;
      const rel = dir + '/' + name;
      if (!refs.includes(rel) && !ORPHAN_JS_ALLOW.has(rel)) orphans.push(rel);
    }
  }
  check('C-5b 没有未加载的 js 孤儿（白名单 ' + [...ORPHAN_JS_ALLOW].join(', ') + '）', orphans,
    '加进 index.html 的 <script>，或删除该文件，或加进 ORPHAN_JS_ALLOW 并写明理由');
} else {
  check('C-5 index.html 存在', ['index.html 缺失'], '恢复应用入口');
}

/* C-6 守卫自身可用：.gitignore 必须覆盖「产物与数据」，且**不能**把测试再挡回去 */
const gi = fs.existsSync(path.join(ROOT, '.gitignore')) ? fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8') : '';
const wantIgnore = ['.tmp/', '.screenshots/', 'server/data/'];
const missingIgnore = wantIgnore.filter(p => !gi.split(/\r?\n/).some(line => line.trim() === p));
check('C-6a .gitignore 覆盖产物与数据规则', missingIgnore.map(p => '缺少规则：' + p),
  '在 .gitignore 中补回该规则');

/* 开源口径：测试必须能被跟踪。若有人把 /test-*.cjs 加回 .gitignore，这里立刻报。 */
const testIgnoreRules = gi.split(/\r?\n/)
  .map(l => l.trim())
  .filter(l => l && !l.startsWith('#') && !l.startsWith('!'))
  .filter(l => /test/i.test(l) && TEST_SHIPPED_RE.test(l.replace(/^\/+/, '').replace(/\*.*$/, 'x')));
check('C-6b .gitignore 没有把测试挡在版本库外', testIgnoreRules.map(l => '不该出现的规则：' + l),
  '删掉 .gitignore 里的测试忽略规则：开源版测试随仓库分发');

if (fails.length) {
  console.error('\n[hygiene] FAIL ' + fails.length + ' 项 / 通过 ' + pass + ' 项');
  process.exit(1);
}
console.log('[hygiene] PASS ' + pass + ' 项 · 跟踪文件 ' + files.length + ' 个');
