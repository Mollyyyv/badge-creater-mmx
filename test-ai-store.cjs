/*!
 * test-ai-store.cjs — 图片磁盘缓存（P1-1）
 * 运行：node test-ai-store.cjs
 * 覆盖：落盘/读取、列表排序、TTL、LRU、损坏 sidecar、路径穿越、字节上限。
 */
'use strict';

const fs = require('fs');
const path = require('path');

let createStore;
try {
  ({ createStore } = require('./server/ai/store.js'));
} catch (e) {
  console.error('FAIL: server/ai/store.js 未实现 — ' + e.code);
  process.exit(1);
}

const ROOT = __dirname;
const BASE = path.join(ROOT, '.tmp');
fs.mkdirSync(BASE, { recursive: true });

const stamp = Date.now().toString(36);
const dir1 = path.join(BASE, 'store-' + stamp + '-a');
const dir2 = path.join(BASE, 'store-' + stamp + '-b');
const dir3 = path.join(BASE, 'store-' + stamp + '-c');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);
const B1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const B2 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 5, 6, 7, 8]);

function meta(extra) {
  return Object.assign({
    provider: 'mock', model: 'mock', prompt: '五角星', prompt_used: '【主体】五角星',
    size: '1024x1024', detail: 'standard',
    is_valid: true, color_ratio: 0, note: '', width: 1024, height: 1024,
  }, extra || {});
}

const store = createStore({ dir: dir1, ttlHours: 24, maxFiles: 200, maxBytes: 1024 * 1024 });

/* 1. 落盘与读取 */
const s1 = store.save({ buffer: B1, mime: 'image/png', meta: meta() });
ok(/^img_[a-z0-9]+_[a-z0-9]{6}$/.test(s1.id), 'id 格式 img_<base36>_<6 hex>');
eq(s1.mime, 'image/png', '返回 MIME');
eq(s1.width, 1024, '返回 width');
ok(fs.existsSync(path.join(dir1, s1.id + '.png')), 'PNG 落盘扩展名 .png');
ok(fs.existsSync(path.join(dir1, s1.id + '.json')), 'sidecar 落盘');
const got = store.get(s1.id);
ok(got && Buffer.compare(got.buffer, B1) === 0, '读取内容一致');
eq(got.mime, 'image/png', '读取 MIME 一致');
eq(got.record.prompt, '五角星', '读取元数据一致');

/* 2. JPEG 扩展名 */
const s2 = store.save({ buffer: B2, mime: 'image/jpeg', meta: meta({ prompt: '麦穗' }) });
ok(fs.existsSync(path.join(dir1, s2.id + '.jpg')), 'JPEG 落盘扩展名 .jpg');

/* 3. 列表倒序与 limit */
const list = store.list(10);
eq(list.length, 2, '列表 2 条');
eq(list[0].id, s2.id, '列表按 created_at 倒序');
eq(store.list(1).length, 1, 'limit 生效');
ok(typeof list[0].img_url === 'string' && list[0].img_url.includes(s2.id), '列表带 img_url');

/* 4. TTL */
store.cleanup(Date.now() + 25 * 3600 * 1000);
eq(store.get(s1.id), null, 'TTL 过期后 get 返回 null');
eq(store.list(10).length, 0, 'TTL 过期后列表为空');

/* 5. LRU（maxFiles=2） */
const store2 = createStore({ dir: dir2, ttlHours: 24, maxFiles: 2, maxBytes: 1024 * 1024 });
const a = store2.save({ buffer: B1, mime: 'image/png', meta: meta({ prompt: 'A' }) });
await0();
const b = store2.save({ buffer: B1, mime: 'image/png', meta: meta({ prompt: 'B' }) });
await0();
const c = store2.save({ buffer: B1, mime: 'image/png', meta: meta({ prompt: 'C' }) });
eq(store2.list(10).length, 2, 'maxFiles=2 只保留 2 条');
ok(!store2.get(a.id), '最旧一条被 LRU 删除');
ok(store2.get(b.id) && store2.get(c.id), '较新两条保留');

/* 6. 字节上限（maxBytes=1000，每张 600） */
const store3 = createStore({ dir: dir3, ttlHours: 24, maxFiles: 200, maxBytes: 1000 });
const big = Buffer.alloc(600, 7);
const d1 = store3.save({ buffer: big, mime: 'image/png', meta: meta() });
await0();
const d2 = store3.save({ buffer: big, mime: 'image/png', meta: meta() });
eq(store3.list(10).length, 1, 'maxBytes 触发删除，只留 1 条');
ok(!store3.get(d1.id) && !!store3.get(d2.id), '保留最新一条');

/* 7. 损坏 sidecar 与路径穿越 */
fs.writeFileSync(path.join(dir1, 'img_dead_beef00.json'), '{bad json');
eq(store.get('img_dead_beef00'), null, '损坏 sidecar get 返回 null');
eq(store.get('../server.js'), null, '路径穿越 id 返回 null');
eq(store.get('nope'), null, '非法 id 返回 null');

function await0() { const t = Date.now(); while (Date.now() - t < 2) { /* 保证 created_at 不同 */ } }

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
// 清理留给 .tmp（沙箱下 rmSync 递归删除会触发 Node 异常，测试目录不参与提交）
process.exit(fail ? 1 : 0);
