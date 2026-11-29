/*!
 * build-materials.cjs — 系统内置素材库离线构建（P0-1）
 *
 * 用途：把「图片/素材/<类别>/*.png|jpg|jpeg」用现有转 svg 代码
 *       （server/ai/vectorize.js 的 run()，即「当前转 svg 代码」）
 *       一次性转成黑白线稿 SVG，落盘 materials/<catId>/<itemId>.svg，
 *       并生成 materials/manifest.json（前端唯一真源）。
 *
 * 用法：
 *   node scripts/build-materials.cjs           # 常规构建（幂等）
 *   node scripts/build-materials.cjs --now     # 强制用当前时间写 generatedAt
 *
 * 退出码：0 成功（允许 skipped/outliers）；1 manifest 写失败；2 源目录缺失/依赖缺失。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* ---------- 依赖解析（跨目录 require，先例见 scripts/mat-stats.cjs） ---------- */
const ROOT = path.resolve(__dirname, '..');
let runVectorize = null;
for (const p of ['../server/ai/vectorize', path.join(ROOT, 'server', 'ai', 'vectorize')]) {
  try { runVectorize = require(p).run; break; } catch (e) { /* try next */ }
}
if (!runVectorize) {
  console.error('[build-materials] 找不到 server/ai/vectorize.js（应在 server/ai/vectorize.js）');
  process.exit(2);
}

/* ---------- 常量 ---------- */
const SRC = path.join(ROOT, '图片', '素材');
const OUT = path.join(ROOT, 'materials');
const MAX_BYTES = 800000;   // 800KB
const MAX_PATHS = 5000;

/* 类别映射唯一真源：中文源目录 → { id, label, order }（order 显式写死，不解析中文数字） */
const CATEGORIES = [
  { dir: '一书籍类',             id: 'books',     label: '书籍类',               order: 1 },
  { dir: '二书写类工具',          id: 'writing',   label: '书写类工具',            order: 2 },
  { dir: '三灯、光、思考意象类',    id: 'light',     label: '灯、光、思考意象类',      order: 3 },
  { dir: '四知识、科技、数据类',    id: 'knowledge', label: '知识、科技、数据类',      order: 4 },
  { dir: '五植物成长意象',        id: 'plant',     label: '植物成长意象',          order: 5 },
  { dir: '六飞鸟与奋进动物意象',    id: 'animal',    label: '飞鸟与奋进动物意象',      order: 6 },
  { dir: '七荣誉、奖章、仪式类',    id: 'honor',     label: '荣誉、奖章、仪式类',      order: 7 },
  { dir: '八人文&警务特色元素',     id: 'police',    label: '人文 & 警务特色元素',    order: 8 },
  { dir: '九时间、勤勉意象',       id: 'time',      label: '时间、勤勉意象',         order: 9 },
  { dir: '十装饰辅助纹样',        id: 'decor',     label: '装饰辅助纹样',          order: 10 },
];
const CATEGORY_BY_DIR = new Map(CATEGORIES.map(c => [c.dir, c]));

const EXT_RE = /\.(png|jpe?g)$/i;

/* ---------- 工具 ---------- */
function md5_8(s) { return crypto.createHash('md5').update(s).digest('hex').slice(0, 8); }

function viewBoxOf(svg) {
  const m = /viewBox\s*=\s*["']0\s+0\s+([\d.]+)\s+([\d.]+)["']/.exec(svg);
  if (!m) return { w: 0, h: 0 };
  return { w: Math.round(Number(m[1])), h: Math.round(Number(m[2])) };
}

function mimeOf(name) {
  return /\.jpe?g$/i.test(name) ? 'image/jpeg' : 'image/png';
}

function latestMtime(dir) {
  let latest = 0;
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else { const m = fs.statSync(full).mtimeMs; if (m > latest) latest = m; }
    }
  })(dir);
  return latest;
}

/* ---------- 主流程 ---------- */
function main(argv) {
  const useNow = argv.includes('--now');

  if (!fs.existsSync(SRC)) {
    console.error('[build-materials] 源目录不存在：' + SRC);
    process.exit(2);
  }

  // 1. 扫描分组（按直接父目录 = 类别）
  const byCategory = new Map();
  for (const catDir of fs.readdirSync(SRC, { withFileTypes: true })) {
    if (!catDir.isDirectory()) continue;
    const cat = CATEGORY_BY_DIR.get(catDir.name);
    if (!cat) { console.warn('[build-materials] 跳过未映射目录：' + catDir.name); continue; }
    const files = fs.readdirSync(path.join(SRC, catDir.name))
      .filter(f => EXT_RE.test(f))
      .sort();
    byCategory.set(cat.id, { cat, files: files.map(f => ({ f, full: path.join(SRC, catDir.name, f) })) });
  }

  fs.mkdirSync(OUT, { recursive: true });

  const categories = [];
  let total = 0, skipped = 0, totalBytes = 0, outliers = 0;
  const skippedList = [];

  for (const cat of CATEGORIES) {
    const group = byCategory.get(cat.id);
    if (!group) continue;
    const materials = [];

    for (const { f, full } of group.files) {
      const relSource = path.relative(ROOT, full).split(path.sep).join('/');
      const itemId = cat.id + '-' + md5_8(relSource);
      const name = f.replace(EXT_RE, '');

      let buf, result;
      try {
        buf = fs.readFileSync(full);
        result = runVectorize(buf, { mime: mimeOf(f), preset: 'clean', autoThreshold: true, invert: false });
      } catch (e) {
        skipped++; skippedList.push({ source: relSource, reason: '矢量化失败：' + (e && e.message || e) });
        console.warn('[build-materials] 跳过（矢量化失败）' + relSource + '：' + (e && e.message || e));
        continue;
      }

      const svg = result.svg;
      if (!result.paths || result.paths <= 0 || !svg.includes('<svg')) {
        skipped++; skippedList.push({ source: relSource, reason: '空矢量化（paths=' + result.paths + '）' });
        console.warn('[build-materials] 跳过（空矢量化）' + relSource);
        continue;
      }

      const { w, h } = viewBoxOf(svg);
      const bytes = Buffer.byteLength(svg, 'utf8');
      const isOutlier = bytes > MAX_BYTES || result.paths > MAX_PATHS;
      if (isOutlier) { outliers++; console.warn(`[build-materials] 超预算 ${relSource}：${result.paths} paths / ${(bytes/1024).toFixed(0)}KB`); }

      const catDir = path.join(OUT, cat.id);
      fs.mkdirSync(catDir, { recursive: true });
      fs.writeFileSync(path.join(catDir, itemId + '.svg'), svg, 'utf8');

      materials.push({
        id: itemId,
        name,
        category: cat.id,
        svg: 'materials/' + cat.id + '/' + itemId + '.svg',
        w, h,
        paths: result.paths,
        bytes,
        source: relSource,
      });
      total++; totalBytes += bytes;
    }

    materials.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    categories.push({ id: cat.id, label: cat.label, order: cat.order, count: materials.length, materials });
  }

  categories.sort((a, b) => a.order - b.order);

  const manifest = {
    version: 1,
    generatedAt: useNow ? new Date().toISOString() : new Date(latestMtime(SRC)).toISOString(),
    presets: { preset: 'clean', autoThreshold: true, invert: false, note: '彩色伪3D源图，灰度+Otsu+clean 预设去碎屑强简化' },
    stats: { total, skipped, totalBytes, outliers },
    categories,
  };

  try {
    fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  } catch (e) {
    console.error('[build-materials] manifest 写失败：' + e.message);
    process.exit(1);
  }

  console.log(`[build-materials] total=${total} skipped=${skipped} outliers=${outliers} totalBytes=${(totalBytes/1024/1024).toFixed(2)}MB`);
  console.log('[build-materials] 输出目录：' + OUT);
  for (const c of categories) console.log(`  ${c.order.toString().padStart(2)} ${c.label}: ${c.count}`);
  if (skippedList.length) console.log('[build-materials] 跳过明细：\n' + skippedList.map(s => '  - ' + s.source + '（' + s.reason + '）').join('\n'));
  return 0;
}

main(process.argv.slice(2));
