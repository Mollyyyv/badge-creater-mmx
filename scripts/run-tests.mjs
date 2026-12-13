#!/usr/bin/env node
/*
 * run-tests.mjs — 跑根目录全部 test-*.cjs，汇总结果
 *
 * 用法：
 *   npm test                 # 跑全部
 *   npm test -- text         # 只跑文件名含 "text" 的
 *
 * 为什么不用管道捕获子进程：受限环境（沙箱）会拒绝子进程 stdio 管道（EPERM）。
 * 所以把每个测试的 stdout/stderr 直接重定向到临时文件再读回来——不受此限制。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const filter = process.argv[2] || '';

const files = fs.readdirSync(ROOT)
  .filter(n => /^test-.*\.cjs$/.test(n))
  .filter(n => !filter || n.includes(filter))
  .sort();

if (!files.length) {
  console.error('没有匹配的测试文件' + (filter ? '（过滤：' + filter + '）' : ''));
  process.exit(1);
}

const results = [];
const t0 = Date.now();

for (const name of files) {
  const out = path.join(os.tmpdir(), 'badge-test-' + process.pid + '-' + name + '.log');
  const fd = fs.openSync(out, 'w');
  let code = -1;
  try {
    const r = spawnSync(process.execPath, ['--no-warnings', name], {
      cwd: ROOT, stdio: ['ignore', fd, fd], timeout: 180000,
    });
    code = r.status;
    if (r.error && r.error.code === 'ETIMEDOUT') code = 'TIMEOUT';
  } finally {
    fs.closeSync(fd);
  }
  let tail = '';
  try {
    const txt = fs.readFileSync(out, 'utf8');
    const lines = txt.split(/\r?\n/).filter(l => /通过 \d+ 项|失败 \d+ 项|PASS|FAIL/.test(l));
    tail = (lines[lines.length - 1] || '').trim();
  } catch (e) { /* 读不到不影响结论 */ }
  try { fs.unlinkSync(out); } catch (e) { /* 忽略 */ }

  const okRun = code === 0;
  results.push({ name, ok: okRun, code, tail });
  console.log((okRun ? '  PASS  ' : '  FAIL  ') + name + (tail ? '   ' + tail : ''));
}

const failed = results.filter(r => !r.ok);
const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log('');
console.log('共 ' + results.length + ' 个测试，通过 ' + (results.length - failed.length) +
  '，失败 ' + failed.length + '（' + secs + 's）');
if (failed.length) {
  console.log('');
  console.log('失败清单：');
  for (const f of failed) console.log('  - ' + f.name + '（exit=' + f.code + '）');
  process.exit(1);
}
