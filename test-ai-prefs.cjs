/*!
 * test-ai-prefs.cjs — 审美画像单测（纯 Node，临时目录，不碰用户 .prefs.json）
 * 运行：node test-ai-prefs.cjs
 * 依据：plan/2026-12-07_文生图提示词体系与多图审美学习方案/03-preference-learning.md
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

let M;
try {
  M = require('./server/ai/prefs.js');
} catch (e) {
  console.error('FAIL: server/ai/prefs.js 未实现 — ' + e.code);
  process.exit(1);
}

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'badge-prefs-'));
const FILE = path.join(TMP, '.prefs.json');
const fresh = () => {
  try { fs.unlinkSync(FILE); } catch (e) { /* ENOENT */ }
  return M.createPrefs({ file: FILE });
};
const img = (id, variantId, axis, bias) => ({ id, group_id: 'grp_g_abc', variant_id: variantId, axes: axis ? [{ axis, bias }] : [] });
/* 摘要的 counts 只包含「出现过」的档位，取值前先兜底 */
const scoreOf = (axis, level) => {
  const c = axis && axis.counts.find(x => x.level === level);
  return c ? c.score : undefined;
};

/* ---------- 1. 空画像 ---------- */
{
  const p = fresh();
  const s = p.summary();
  eq(s.axes.length, 6, '摘要 6 个轴');
  eq(s.total_choices, 0, '初始 0 次选择');
  eq(s.applied.length, 0, '初始无 applied');
  ok(s.axes.every(a => a.bias === null && a.confidence === 0), '各轴 bias=null / confidence=0');
}

/* ---------- 2. 一次选择：选中 +1 ---------- */
{
  const p = fresh();
  const r = p.record({ chosen: img('img_a_x1', 'line-bold', 'line', 'bold'), siblings: [] });
  const st = r.summary.axes.find(a => a.axis === 'line');
  eq(st.bias, 'bold', '选中轴 bias=bold');
  eq(st.confidence, 1, 'n=1 时 confidence=1.0');
  eq(r.summary.applied.length, 0, 'n=1 尚未 applied（需 n≥2）');
  eq(r.summary.total_choices, 1, '事件计数 1');
  ok(fs.existsSync(FILE), '已落盘');
}

/* ---------- 3. 弱负样本 −0.5，且同档不扣 ---------- */
{
  const p = fresh();
  const chosen = img('img_b_x1', 'line-bold', 'line', 'bold');
  const sibs = [
    img('img_b_x2', 'composition-symmetric', 'composition', 'symmetric'),
    img('img_b_x3', 'line-fine', 'line', 'fine'),
    img('img_b_x4', 'line-uniform', 'line', 'uniform'),
  ];
  const r = p.record({ chosen, siblings: sibs });
  const comp = r.summary.axes.find(a => a.axis === 'composition');
  eq(scoreOf(comp, 'symmetric'), -0.5, '未选中的对称构图记 −0.5');
  eq(comp.bias, null, '只有负分的轴不产生倾向');
  const line = r.summary.axes.find(a => a.axis === 'line');
  eq(scoreOf(line, 'bold'), 1, '选中档 +1');
  eq(scoreOf(line, 'fine'), -0.5, '同轴不同档的兄弟记 −0.5');
  ok(!line.counts.some(c => c.level === 'uniform'), '中性档兄弟不产生条目');
  eq(line.confidence, 1, 'confidence = 最高正分 / n = 1（弱负样本不抬高 n）');
  eq(r.event.rejected_variants.length, 3, '事件记录 3 个被拒变体');
}

/* ---------- 4. 同档不扣 ---------- */
{
  const p = fresh();
  const chosen = img('img_c_x1', 'ornament-none', 'ornament', 'none');
  const sibs = [img('img_c_x2', 'ornament-none2', 'ornament', 'none')];
  const r = p.record({ chosen, siblings: sibs });
  const orn = r.summary.axes.find(a => a.axis === 'ornament');
  eq(scoreOf(orn, 'none'), 1, '同档兄弟不扣分');
}

/* ---------- 5. 中性选择只记事件 ---------- */
{
  const p = fresh();
  const r = p.record({ chosen: img('img_d_x1', 'composition-centered', 'composition', 'centered'), siblings: [] });
  eq(r.summary.axes.every(a => a.bias === null), true, '中性档不产生倾向');
  eq(r.summary.total_choices, 1, '但事件仍被记录');
}

/* ---------- 6. 置信度与 applied 阈值 ---------- */
{
  const p = fresh();
  p.record({ chosen: img('img_e_x1', 'line-bold', 'line', 'bold'), siblings: [] });
  const s1 = p.record({ chosen: img('img_e_x2', 'line-bold', 'line', 'bold'), siblings: [] }).summary;
  const line1 = s1.axes.find(a => a.axis === 'line');
  eq(line1.confidence, 1, '2 选 2 中（无弱负）confidence=1');
  eq(s1.applied.length, 1, 'n=2 且 conf≥0.6 → applied');
  eq(s1.applied[0].axis, 'line', 'applied 轴为 line');

  /* 同轴兄弟变体是 fine 时记 −0.5：2 次选择 → bold 2 / fine -1 → confidence = 2 / 2 = 1 */
  const p2 = fresh();
  p2.record({ chosen: img('img_e_y1', 'line-bold', 'line', 'bold'), siblings: [img('img_e_y2', 'line-fine', 'line', 'fine')] });
  const sy2 = p2.record({ chosen: img('img_e_y3', 'line-bold', 'line', 'bold'), siblings: [img('img_e_y4', 'line-fine', 'line', 'fine')] }).summary;
  const lineY = sy2.axes.find(a => a.axis === 'line');
  eq(scoreOf(lineY, 'fine'), -1, '两次同轴弱负累计 −1');
  eq(lineY.confidence, 1, 'confidence = 最高正分 / n = 2/2');

  /* 交替选择会压低置信度（此时无弱负样本，纯按正分交替） */
  const p3 = fresh();
  p3.record({ chosen: img('img_e_z', 'line-bold', 'line', 'bold'), siblings: [] });
  const z1 = p3.record({ chosen: img('img_e_z2', 'line-bold', 'line', 'bold'), siblings: [] }).summary;
  eq(z1.axes.find(a => a.axis === 'line').confidence, 1, '两次同选 → confidence=1');
  const z2 = p3.record({ chosen: img('img_e_z3', 'line-fine', 'line', 'fine'), siblings: [] }).summary;
  eq(z2.axes.find(a => a.axis === 'line').confidence, 0.67, 'bold2/fine1 → confidence≈0.67');
  const z3 = p3.record({ chosen: img('img_e_z4', 'line-fine', 'line', 'fine'), siblings: [] }).summary;
  const line3 = z3.axes.find(a => a.axis === 'line');
  eq(line3.confidence, 0.5, 'bold2/fine2 → confidence=0.5');
  eq(line3.bias, 'bold', '并列时保留原倾向 bold');
  eq(z3.applied.length, 0, 'confidence<0.6 → 不再 applied');
}

/* ---------- 7. 持久化：重启后仍在 ---------- */
{
  const p1 = fresh();
  p1.record({ chosen: img('img_f_x1', 'scale-large', 'scale', 'large'), siblings: [] });
  p1.record({ chosen: img('img_f_x2', 'scale-large', 'scale', 'large'), siblings: [] });
  const p2 = M.createPrefs({ file: FILE });
  const s = p2.summary();
  eq(s.total_choices, 2, '重启后事件数仍为 2');
  eq(s.axes.find(a => a.axis === 'scale').bias, 'large', '重启后倾向仍为 large');
  eq(p2.recovered, false, '正常读取 recovered=false');
}

/* ---------- 8. reset 全部 ---------- */
{
  const p = fresh();
  p.record({ chosen: img('img_g_x1', 'line-bold', 'line', 'bold'), siblings: [] });
  const s = p.reset();
  eq(s.axes.every(a => a.bias === null), true, 'reset 后无倾向');
  eq(s.total_choices, 0, 'reset 后事件清空');
  eq(s.applied.length, 0, 'reset 后无 applied');
}

/* ---------- 9. reset 单轴 ---------- */
{
  const p = fresh();
  p.record({ chosen: img('img_h_x1', 'line-bold', 'line', 'bold'), siblings: [] });
  p.record({ chosen: img('img_h_x2', 'scale-large', 'scale', 'large'), siblings: [] });
  const s = p.reset({ axis: 'line' });
  eq(s.axes.find(a => a.axis === 'line').bias, null, '单轴 reset 只清 line');
  eq(s.axes.find(a => a.axis === 'scale').bias, 'large', 'scale 保留');
  const again = p.reset({ axis: 'nope' });
  eq(again.axes.every(a => a.bias === null), true, '未知轴 reset 视为全部清空（容错语义）');
}

/* ---------- 10. 损坏文件恢复 ---------- */
{
  fs.writeFileSync(FILE, '{ this is not json ');
  const p = M.createPrefs({ file: FILE });
  const s = p.summary();
  eq(s.total_choices, 0, '损坏文件 → 空白像');
  const loaded = p.load();
  eq(loaded.recovered, true, 'load() 报告 recovered=true');
  ok(fs.existsSync(FILE + '.bak'), '损坏文件已备份为 .bak');
  fs.unlinkSync(FILE + '.bak');
}

/* ---------- 11. 版本不匹配也恢复 ---------- */
{
  fs.writeFileSync(FILE, JSON.stringify({ version: 99, axes: {}, events: [] }));
  const p = M.createPrefs({ file: FILE });
  eq(p.load().recovered, true, '版本不匹配 → recovered=true');
  try { fs.unlinkSync(FILE + '.bak'); } catch (e) { /* 忽略 */ }
}

/* ---------- 12. 事件 FIFO 上限 ---------- */
{
  const p = fresh();
  for (let i = 0; i < 55; i++) p.record({ chosen: img('img_i_' + i, 'line-bold', 'line', 'bold'), siblings: [] });
  const s = p.summary();
  eq(s.total_choices, 50, '事件上限 50 条');
  const file = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  eq(file.events.length, 50, '落盘事件也 ≤50');
  ok(file.events[file.events.length - 1].image_id === 'img_i_54', '保留最新事件');
}

/* ---------- 13. 写盘失败回滚 ---------- */
{
  const p = fresh();
  p.record({ chosen: img('img_j_x1', 'line-bold', 'line', 'bold'), siblings: [] });
  const before = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  /* 用目录名占用目标路径的 rename 会失败：把文件删掉并用同名目录占位 */
  fs.unlinkSync(FILE);
  fs.mkdirSync(FILE);
  let threw = false;
  try { p.record({ chosen: img('img_j_x2', 'line-fine', 'line', 'fine'), siblings: [] }); }
  catch (e) { threw = true; ok(e && e.code === 10003, '写盘失败抛 10003'); }
  ok(threw, '写盘失败会被抛出');
  const s = p.summary();
  const line = s.axes.find(a => a.axis === 'line');
  eq(line.bias, 'bold', '内存已回滚到写盘前状态');
  eq(s.total_choices, 1, '事件也回滚');
  fs.rmdirSync(FILE);
  fs.writeFileSync(FILE, JSON.stringify(before));
}

/* ---------- 14. 并发顺序执行（Node 单线程，不丢事件） ---------- */
{
  const p = fresh();
  const tasks = [];
  for (let i = 0; i < 5; i++) tasks.push(Promise.resolve().then(() => p.record({ chosen: img('img_k_' + i, 'line-bold', 'line', 'bold'), siblings: [] })));
  Promise.all(tasks).then(() => {
    const s = p.summary();
    eq(s.total_choices, 5, '5 次记录全部落盘');
    eq(s.axes.find(a => a.axis === 'line').confidence, 1, '5 选 5 中 confidence=1');

    console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
    process.exit(fail ? 1 : 0);
  }).catch(e => {
    console.error('FAIL: ' + (e && e.stack));
    process.exit(1);
  });
}
