/*!
 * ai-acceptance.mjs — 真实文生图基准回归（P2 / G1）
 *
 * 用法：
 *   node scripts/ai-acceptance.mjs [输出目录]
 * 依赖：已启动 `node server/server.js`（默认 8080），且 server/.env 已配置真实模型。
 * 输出：<目录>/<序号>-<slug>.<ext> + report.json（耗时/字节/校验/提示词）
 *
 * 注意：会消耗真实额度；一次调用一张。
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.AI_BASE || 'http://127.0.0.1:8080';
const OUT = path.resolve(process.argv[2] || 'plan/2026-11-25_AI文生图第一轮优化方案/baseline/acceptance');

const PROMPTS = [
  { slug: 'school-badge', text: '简约校徽，书本与火炬' },
  { slug: 'wheat-star', text: '麦穗环绕五角星' },
  { slug: 'gear-wrench', text: '齿轮与扳手交叉，工业风' },
  { slug: 'books-torch', text: '书本、火炬、橄榄枝环绕' },
];

fs.mkdirSync(OUT, { recursive: true });

async function one(item, idx) {
  const t0 = Date.now();
  const resp = await fetch(BASE + '/api/ai/text2image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'doubao-image', prompt: item.text, size: '1024x1024', detail: 'standard' }),
  });
  const d = await resp.json().catch(() => ({}));
  if (d.code !== 0) throw new Error(`${item.slug}: HTTP ${resp.status} code ${d.code} ${d.msg || ''}`);
  const img = d.data[0];
  const r = await fetch(BASE + img.img_url);
  if (!r.ok) throw new Error(`${item.slug}: 图片读取 ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const ext = img.mime === 'image/jpeg' ? 'jpg' : 'png';
  const file = path.join(OUT, `${idx}-${item.slug}.${ext}`);
  fs.writeFileSync(file, buf);
  return {
    idx,
    slug: item.slug,
    prompt: item.text,
    file: path.relative(process.cwd(), file),
    provider: d.provider,
    model: d.model,
    elapsed_ms: Date.now() - t0,
    server_elapsed_ms: d.elapsed_ms,
    bytes: buf.length,
    mime: img.mime,
    is_valid: img.is_valid,
    color_ratio: img.color_ratio,
    note: img.note || '',
  };
}

const report = { base: BASE, started_at: new Date().toISOString(), items: [] };
for (let i = 0; i < PROMPTS.length; i++) {
  try {
    const row = await one(PROMPTS[i], i + 1);
    report.items.push(row);
    console.log(`OK  ${row.slug}  ${(row.elapsed_ms / 1000).toFixed(1)}s  ${row.bytes}B  ${row.file}`);
  } catch (e) {
    report.items.push({ idx: i + 1, slug: PROMPTS[i].slug, prompt: PROMPTS[i].text, error: String(e.message || e) });
    console.error(`ERR ${PROMPTS[i].slug}: ${e.message || e}`);
  }
}
report.finished_at = new Date().toISOString();
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
const okCount = report.items.filter(x => !x.error).length;
console.log(`\n完成 ${okCount}/${PROMPTS.length}，报告：${path.join(OUT, 'report.json')}`);
process.exit(okCount === PROMPTS.length ? 0 : 1);
