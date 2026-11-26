/*!
 * vectorize.js — 矢量化（P1-4）
 *
 * 能力：
 *  - 自动阈值（Otsu，单峰回退 128，clamp [32,224]）；
 *  - 手动阈值（1..254）；
 *  - 反相（黑底白线 → 白底黑线）；
 *  - 预设 line（保线）/ clean（去碎屑、强简化）；
 *  - 返回 threshold_used / auto / paths / ms 供前端显示。
 */
'use strict';

const { PNG } = require('pngjs');
const jpeg = require('jpeg-js');
const { convertBuffer } = require('@visioncortex/vtracer');

const PRESETS = Object.freeze({
  line: { clustering: 'bw', mode: 'spline', filterSpeckle: 4, cornerThreshold: 60, colorPrecision: 6, pathPrecision: 2, simplify: 1.5 },
  clean: { clustering: 'bw', mode: 'spline', filterSpeckle: 12, cornerThreshold: 90, colorPrecision: 6, pathPrecision: 1, simplify: 2.5 },
});

function fail(msg) {
  const e = new Error(msg);
  e.code = 10004;
  return e;
}

function sniff(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  return null;
}

/** 解码为灰度数组（透明像素按白处理）。 */
function toGray(buffer, mime) {
  const kind = sniff(buffer) || String(mime || '');
  let img;
  try {
    if (kind === 'image/png') img = PNG.sync.read(buffer);
    else if (kind === 'image/jpeg') img = jpeg.decode(buffer, { useTArray: true });
    else throw fail('不支持的图片格式（仅 PNG / JPEG）');
  } catch (e) {
    if (e && e.code === 10004) throw e;
    throw fail('图片无法解码');
  }
  if (!img || !img.data || !img.width || !img.height) throw fail('图片数据为空');

  const d = img.data;
  const gray = new Uint8Array(img.width * img.height);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    if (d[i + 3] < 16) { gray[p] = 255; continue; }
    gray[p] = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
  }
  return { gray, width: img.width, height: img.height };
}

/** Otsu 阈值；单峰（无类间方差）返回 128。 */
function otsuThreshold(gray) {
  const hist = new Array(256).fill(0);
  let total = 0;
  for (let i = 0; i < gray.length; i++) { hist[gray[i]]++; total++; }
  if (!total) return 128;

  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];

  let sumB = 0, wB = 0, maxVar = 0, best = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > maxVar) { maxVar = v; best = t; }
  }
  if (!(maxVar > 0)) return 128;

  // 两类均值的中点比「第一个最大方差位置」更稳定（纯双峰时后者会停在暗部端点）
  let sumB2 = 0, wB2 = 0;
  for (let t = 0; t <= best; t++) { wB2 += hist[t]; sumB2 += t * hist[t]; }
  const wF2 = total - wB2;
  if (!wB2 || !wF2) return best;
  const mB2 = sumB2 / wB2;
  const mF2 = (sum - sumB2) / wF2;
  return Math.round((mB2 + mF2) / 2);
}

function grayToPng(gray, w, h) {
  const png = new PNG({ width: w, height: h });
  for (let i = 0, p = 0; p < gray.length; i += 4, p++) {
    const v = gray[p];
    png.data[i] = v; png.data[i + 1] = v; png.data[i + 2] = v; png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

/**
 * @param {Buffer} buffer
 * @param {{threshold?:number,autoThreshold?:boolean,invert?:boolean,preset?:'line'|'clean'}} opts
 */
function run(buffer, opts) {
  const o = opts || {};
  const presetKey = o.preset === 'clean' ? 'clean' : 'line';
  const invert = !!o.invert;

  const wantsAuto = !(o.autoThreshold === false || (o.threshold != null && o.autoThreshold !== true));

  const decoded = toGray(buffer, o.mime);
  const gray = decoded.gray;
  if (invert) {
    for (let i = 0; i < gray.length; i++) gray[i] = 255 - gray[i];
  }

  let thresholdUsed;
  let auto = false;
  if (wantsAuto) {
    const t = otsuThreshold(gray);
    if (t === 128 && !hasBimodal(gray)) {
      thresholdUsed = 128;
      auto = false;
    } else {
      thresholdUsed = Math.min(224, Math.max(32, t));
      auto = true;
    }
  } else {
    const manual = Number(o.threshold);
    thresholdUsed = Number.isFinite(manual)
      ? Math.min(254, Math.max(1, Math.round(manual)))
      : 128;
  }

  const t0 = Date.now();
  const pngBuffer = grayToPng(gray, decoded.width, decoded.height);
  const params = Object.assign({}, PRESETS[presetKey], { binaryThreshold: thresholdUsed });
  let svg;
  try {
    svg = convertBuffer(pngBuffer, params);
  } catch (e) {
    throw fail('矢量化失败：' + ((e && e.message) || '未知错误'));
  }
  if (typeof svg !== 'string' || !svg.includes('<svg')) throw fail('矢量化输出非法');

  /* vtracer 只输出 width/height、不带 viewBox。补一个 viewBox 让 SVG 自描述，
   * 前端 svg-parser 无需依赖 width/height 回退（回退仍在，作为双保险） */
  svg = ensureViewBox(svg, decoded.width, decoded.height);

  return {
    svg,
    threshold_used: thresholdUsed,
    auto,
    invert,
    preset: presetKey,
    paths: (svg.match(/<path/g) || []).length,
    ms: Date.now() - t0,
  };
}

/** 若根 <svg> 缺 viewBox，则按像素尺寸补上（不改已有的 viewBox）。 */
function ensureViewBox(svg, w, h) {
  const tag = /<svg\b[^>]*>/.exec(svg);
  if (!tag) return svg;
  const open = tag[0];
  if (/\sviewBox\s*=/.test(open)) return svg;
  const patched = open.replace(/\s*\/?>$/, m => ` viewBox="0 0 ${w} ${h}"${m}`);
  return svg.slice(0, tag.index) + patched + svg.slice(tag.index + open.length);
}

/** 是否存在可分的双峰（用于区分「Otsu 恰好 128」与「单峰回退」）。 */
function hasBimodal(gray) {
  let min = 255, max = 0;
  for (let i = 0; i < gray.length; i++) {
    if (gray[i] < min) min = gray[i];
    if (gray[i] > max) max = gray[i];
  }
  return max - min > 8;
}

module.exports = { run, toGray, otsuThreshold, grayToPng, PRESETS };
