/*!
 * demo-smoke.mjs — spec-00 §10 的端到端冒烟（Node 侧，无需无头浏览器）
 *
 * 运行：node --no-warnings scripts/demo-smoke.mjs
 *
 * 覆盖演示脚本的核心链路：
 *   起服务 → 建项目 → 保存快照 → 改动 → 应用快照 → doc 相等
 *   → 生成 1 张（mock）→ 历史里可见 → 导出快照包 → 导入回来。
 *
 * 不做像素比对（本机无头浏览器不可用，spec-00 §6.2）：以「快照 doc 逐字节相等 +
 * 原图可由 /api/assets/:id 取回」作为替代验收证据。
 *
 * 所有数据写在 .tmp/demo-smoke-<stamp>/，绝不写 server/data。
 * 判据是「测试前后 server/data 完全没变」而不是「目录不存在」——用户本机正常使用时
 * 该目录本来就在，后者会把「用户在正常使用」误报成测试违规（同 test-lib/prod-data-guard.cjs）。
 * 退出码：0 = 全部通过；1 = 任一步失败。
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(fileURLToPath(import.meta.url), '..', '..');
const WORK = path.join(ROOT, '.tmp', 'demo-smoke-' + Date.now().toString(36));
const DB_FILE = path.join(WORK, 'db', 'badge.db');
const PORT = 8179 + Math.floor(Math.random() * 40);
const BASE = 'http://127.0.0.1:' + PORT;
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

/* 生产数据目录快照：['rel:size:mtimeMs' …]。判据是前后完全一致，而不是「目录不存在」。 */
const PROD_DATA = path.join(ROOT, 'server', 'data');
function prodSnapshot() {
  const out = [];
  const walk = (d, rel) => {
    let names = [];
    try { names = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of names) {
      const r = rel ? rel + '/' + ent.name : ent.name;
      const abs = path.join(d, ent.name);
      if (ent.isDirectory()) { walk(abs, r); continue; }
      try { const st = fs.statSync(abs); out.push(r + ':' + st.size + ':' + st.mtimeMs); }
      catch (e) { out.push(r + ':?'); }
    }
  };
  walk(PROD_DATA, '');
  return out.sort();
}
const PROD_BEFORE = prodSnapshot();

let checks = 0, failures = 0;
function check(name, cond, extra) {
  checks++;
  if (cond) {
    console.log('  OK   ' + name + (extra ? '（' + extra + '）' : ''));
  } else {
    failures++;
    console.error('  FAIL ' + name + (extra ? '（' + extra + '）' : ''));
  }
}
function step(name) {
  console.log('\n[' + new Date().toISOString().slice(11, 19) + '] ' + name);
}
const sha = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 起服务（真实 server/server.js，mock provider） ---------- */
const srv = spawn(process.execPath, ['--no-warnings', 'server/server.js'], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    AI_PROVIDER: 'mock',
    AI_DAILY_LIMIT: '20',
    AI_QUOTA_FILE: path.join(WORK, 'quota.json'),
    AI_CACHE_DIR: path.join(WORK, 'cache'),
    AI_PREFS_FILE: path.join(WORK, 'prefs.json'),
    WB_DB_FILE: DB_FILE,
    DOUBAO_API_KEY: '',
    OPENAI_API_KEY: '',
  },
  stdio: 'ignore',   // 沙箱下 piped stdio 会 EPERM
});
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch (e) { /* 已退出 */ } });

async function request(method, pathname, json) {
  const headers = {};
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const r = await fetch(BASE + pathname, { method, headers, body });
  const buf = Buffer.from(await r.arrayBuffer());
  let parsed = null;
  try { parsed = JSON.parse(buf.toString('utf8')); } catch (e) { parsed = null; }
  return { status: r.status, body: parsed, buf };
}
const get = p => request('GET', p);
const post = (p, json) => request('POST', p, json);

async function waitUp() {
  for (let i = 0; i < 100; i++) {
    if (srv.exitCode != null) throw new Error('后端提前退出，code=' + srv.exitCode);
    try {
      const r = await fetch(BASE + '/api/ai/status');
      if (r.ok) return;
    } catch (e) { /* 等待 */ }
    await sleep(150);
  }
  throw new Error('后端未就绪（端口 ' + PORT + '）');
}

/* ---------- 夹具 ---------- */
const SVG_A = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#111"/></svg>';
const SVG_B = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" fill="#222"/></svg>';

function makeDoc(tag, patch) {
  const doc = {
    docVersion: 2,
    mat: { key: 'gold', specular: 1, metallic: 0.9, roughness: 0.2, shininess: 32 },
    tex: { type: 0, scope: 0, density: 8, depth: 0.5, blur: 0, angle: 0, falloff: 1 },
    layers: { chamferWidth: 8, chamferHeight: 4, chamferFalloff: 3, reliefHeight: 2, reliefSoft: 1, baseHeight: 0, depthScale: 1 },
    light: { px: 0.5, py: 0.5, intensity: 1, color: [1, 1, 1], ambient: 0.2, fill: 0.3 },
    base: { enabled: true, shape: 'hex', borderWidth: 60, borderMaterial: 'gold', fillColor: [0.5, 0.38, 0.84] },
    patterns: [
      {
        id: 'pat-a',
        name: '图案-a.svg',
        source: 'local-upload',
        svgSha256: sha(SVG_A),
        renderMode: 'auto',
        transform: { x: 0, y: 0, scale: 1, rotation: 0 },
        visible: true,
        material: null,
        materialOverride: null,
        tex: null,
        matPriorityOverride: false,
        fill: { color: '#aabbcc', fills: {}, auto: null },
        regions: null,
        aiMeta: null,
        materialMeta: null,
      },
      {
        id: 'pat-b',
        name: '图案-b.svg',
        source: 'local-upload',
        svgSha256: sha(SVG_B),
        renderMode: 'auto',
        transform: { x: 40, y: 20, scale: 0.8, rotation: -6 },
        visible: true,
        material: null,
        materialOverride: null,
        tex: null,
        matPriorityOverride: false,
        fill: { color: null, fills: {}, auto: null },
        regions: null,
        aiMeta: null,
        materialMeta: null,
      },
    ],
    activePatternId: 'pat-a',
    patternGroupTransform: { x: 0, y: 0, scale: 1, rotation: 0 },
    baseTransform: { x: 0, y: 0, scale: 1, rotation: 0 },
    layerMode: 'pattern',
    baseVisible: true,
    unlit: false,
    baseDebug: 0,
    clipMode: 'solid',
    lineArt: { enabled: false, boost: 1, relief: 1 },
    renderMode: 'auto',
    textLayers: [],
    textVisible: true,
    textMatOn: true,
    textShadow: { on: false, maxDist: 40, alpha: 0.4, color: [0, 0, 0], offsetX: 0.2, offsetY: 0.2 },
    lightAnim: { on: false, speedDegPerSec: 30, seconds: 4, fps: 24, elevation: 45 },
    assets: [],
    camera: { zoom: 1, centerX: 0, centerY: 0 },
  };
  return Object.assign(doc, patch || {});
}

const PATTERNS = [
  { id: 'pat-a', name: '图案-a.svg', source: 'local-upload', svgText: SVG_A },
  { id: 'pat-b', name: '图案-b.svg', source: 'local-upload', svgText: SVG_B },
];

async function main() {
  await waitUp();
  const health = await get('/api/db/health');
  const healthData = health.body && (health.body.data || health.body.health);
  check('数据库已打开（/api/db/health ok）', health.status === 200 && health.body &&
    health.body.code === 0 && healthData && healthData.ok === true,
  healthData && ('schema v' + healthData.version));

  /* 1. 建项目 */
  step('1/8 建项目');
  const prj = await post('/api/projects', { title: '演示项目' });
  check('POST /api/projects 200', prj.status === 200 && prj.body && prj.body.code === 0,
    prj.body && prj.body.data && prj.body.data.id);
  const projectId = prj.body && prj.body.data && prj.body.data.id;
  if (!projectId) throw new Error('建项目失败：' + JSON.stringify(prj.body));

  /* 2. 保存快照 */
  step('2/8 保存快照「S1-基线」');
  const doc = makeDoc('base');
  const saved = await post('/api/snapshots', {
    projectId,
    name: 'S1-基线',
    kind: 'manual',
    origin: 'web',
    doc,
    patterns: PATTERNS,
  });
  check('POST /api/snapshots 200（doc + 图案原文入库）',
    saved.status === 200 && saved.body && saved.body.code === 0 && saved.body.data && /^snp_/.test(saved.body.data.id),
  saved.body && JSON.stringify(saved.body).slice(0, 300));
  const snapshotId = saved.body && saved.body.data && saved.body.data.id;
  if (!snapshotId) throw new Error('保存快照失败：' + JSON.stringify(saved.body));

  /* 3. 改动（模拟用户改参数：材质、底座形状、图案缩放） */
  step('3/8 改动 3 处参数');
  const changed = makeDoc('base', {
    mat: Object.assign({}, doc.mat, { key: 'silver', metallic: 0.4 }),
    base: Object.assign({}, doc.base, { shape: 'circle' }),
  });
  changed.patterns[0].transform = { x: 120, y: -80, scale: 1.6, rotation: 12 };
  check('本地改动生效（与基线不同）', JSON.stringify(changed) !== JSON.stringify(doc));

  /* 4. 应用快照：取回 doc，与保存时逐字节比较 */
  step('4/8 应用快照 → doc 相等');
  const applied = await get('/api/snapshots/' + snapshotId + '?include=doc');
  check('GET ?include=doc 200', applied.status === 200 && applied.body && applied.body.code === 0);
  const restored = applied.body && applied.body.data;
  check('应用后 doc 与保存时逐字节相等', restored && JSON.stringify(restored.doc) === JSON.stringify(doc));
  check('图案原文齐全（2 条 svgText）',
    restored && Array.isArray(restored.patterns) && restored.patterns.length === 2 &&
    restored.patterns.every(p => typeof p.svgText === 'string' && p.svgText.length > 0));

  /* 5. 生成 1 张 mock 图片 */
  step('5/8 文生图 1 张（mock provider）');
  const prompt = '一册打开的书，右页翻起';
  const genRes = await post('/api/ai/text2image', {
    model: 'mock',
    prompt,
    size: '1024x1024',
    detail: 'standard',
    batch: 1,
    variantIndex: 0,
    projectId,
  });
  const img = genRes.body && genRes.body.data && genRes.body.data[0];
  check('POST /api/ai/text2image 200', genRes.status === 200 && genRes.body && genRes.body.code === 0,
    img && img.img_url);
  check('返回 generation_id / asset_id', !!img && /^gen_/.test(img.generation_id || '') && /^ast_/.test(img.asset_id || ''));
  const assetId = img && img.asset_id;
  const imgGet = await get('/api/assets/' + assetId);
  check('原图可由 /api/assets/:id 取回', imgGet.status === 200 && imgGet.buf.length > 0,
    imgGet.buf.length + ' 字节');

  /* 6. 历史里可见 */
  step('6/8 生成历史里可见');
  const hist = await get('/api/history/generations?limit=10&projectId=' + projectId);
  const items = (hist.body && hist.body.data && hist.body.data.items) || [];
  const hit = items.find(x => x.id === (img && img.generation_id));
  check('GET /api/history/generations 里有这条记录', hist.status === 200 && !!hit);
  check('用户原文逐字保留', !!hit && hit.user_prompt === prompt, hit && hit.user_prompt);
  check('完整提示词可追溯（含七段标记）', !!hit && typeof hit.prompt_used === 'string' &&
    ['【主体】', '【风格】', '【构图】', '【线条】', '【用色】', '【细节】', '【禁止】'].every(k => hit.prompt_used.includes(k)));
  check('提示词组装输入非空', !!hit && hit.prompt_meta && typeof hit.prompt_meta === 'object' &&
    !!hit.prompt_meta.prefsSnapshot);
  const assetFile = path.join(path.dirname(DB_FILE), 'images', assetId + '.png');
  const assetFileJpg = path.join(path.dirname(DB_FILE), 'images', assetId + '.jpg');
  check('原图永久落盘（server/data 之外的演示数据目录）', fs.existsSync(assetFile) || fs.existsSync(assetFileJpg));

  /* 7. 导出快照包 */
  step('7/8 导出快照包');
  const exp = await get('/api/snapshots/' + snapshotId + '/export');
  const pkg = exp.body && exp.body.data;
  check('GET /api/snapshots/:id/export 200', exp.status === 200 && !!pkg);
  check('包格式 badge.snapshot.pkg v2', !!pkg && pkg.format === 'badge.snapshot.pkg' && pkg.version === 2);
  check('包内 doc 与保存时逐字节相等', !!pkg && JSON.stringify(pkg.doc) === JSON.stringify(doc));
  check('包内图案原文齐全', !!pkg && Array.isArray(pkg.patterns) && pkg.patterns.length === 2);

  /* 8. 导入回来 */
  step('8/8 导入快照包');
  const imp = await post('/api/snapshots/import', Object.assign({ projectId }, pkg));
  check('POST /api/snapshots/import 200', imp.status === 200 && imp.body && imp.body.code === 0);
  const imported = imp.body && imp.body.data;
  check('导入生成新快照 id', !!imported && /^snp_/.test(imported.id) && imported.id !== snapshotId, imported && imported.id);
  check('导入后 doc 与导出包逐字节相等', !!imported && JSON.stringify(imported.doc) === JSON.stringify(pkg.doc));
  check('导入后图案原文齐全', !!imported && imported.patterns && imported.patterns[0].svgText === SVG_A);

  /* 守卫：server/data 前后完全一致（不是「不存在」） */
  const after = prodSnapshot();
  const prodChanged = after.filter(x => !PROD_BEFORE.includes(x)).concat(PROD_BEFORE.filter(x => !after.includes(x)));
  check('未改动 server/data（生产目录；演示数据全部在 .tmp/）', prodChanged.length === 0,
    prodChanged.length ? '变了：' + prodChanged.slice(0, 3).join(', ') : '');

  console.log('\n演示冒烟：' + (checks - failures) + '/' + checks + ' 项通过' +
    (failures ? '，' + failures + ' 项失败' : '') + ' → ' + (failures ? 'FAIL' : 'SMOKE OK'));
  console.log('演示数据（可删）：' + WORK);
  await shutdown(failures ? 1 : 0);
}

/** 先等子进程退出再 process.exit，避免 Windows 上句柄正在关闭时触发 libuv 断言 */
async function shutdown(code) {
  if (srv.exitCode == null) {
    const done = new Promise(resolve => {
      let timer = null;
      const finish = () => { if (timer) clearTimeout(timer); resolve(); };
      srv.once('exit', finish);
      timer = setTimeout(finish, 2000);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
    try { srv.kill('SIGKILL'); } catch (e) { /* 忽略 */ }
    await done;
  }
  process.exit(code);
}

main().catch(async e => {
  console.error('\n演示冒烟失败：' + (e && (e.stack || e.message)));
  await shutdown(1);
});
