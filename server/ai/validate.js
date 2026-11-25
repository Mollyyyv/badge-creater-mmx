/*!
 * validate.js — 图片灰度合规校验（P1-2）
 *
 * 三态：
 *  - true  ：可解码且彩色像素占比 < 1%
 *  - false ：可解码且彩色像素占比 ≥ 1%
 *  - null  ：格式不支持或无法解码（页面显示「未校验」，不再冒充合规）
 */
'use strict';

const { PNG } = require('pngjs');
const jpeg = require('jpeg-js');

const COLOR_DELTA = 30;   // max(r,g,b)-min(r,g,b) > 30 计为彩色
const COLOR_LIMIT = 0.01; // 彩色占比 < 1% 视为黑白

function sniffMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  return null;
}

function skipped(note, mime) {
  return { is_valid: null, color_ratio: 0, note, width: 0, height: 0, mime: mime || '' };
}

/**
 * @param {Buffer} buffer 图片字节
 * @param {string} [mime] 服务端声明的 MIME（仅作参考，实际按魔数）
 * @returns {{is_valid:boolean|null,color_ratio:number,note:string,width:number,height:number,mime:string}}
 */
function validate(buffer, mime) {
  const buf = Buffer.isBuffer(buffer) ? buffer : null;
  if (!buf || !buf.length) return skipped('空图片，未校验');

  const kind = sniffMime(buf) || String(mime || '');
  if (kind !== 'image/png' && kind !== 'image/jpeg') {
    return skipped('不支持的图片格式（仅校验 PNG / JPEG），未校验', kind);
  }

  let img;
  try {
    if (kind === 'image/png') {
      img = PNG.sync.read(buf);
    } else {
      img = jpeg.decode(buf, { useTArray: true });
    }
  } catch (e) {
    return skipped('图片无法解码，未校验', kind);
  }
  if (!img || !img.data || !img.width || !img.height) return skipped('图片数据为空，未校验', kind);

  const d = img.data;
  let colored = 0;
  let total = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 16) continue;
    total++;
    const mx = Math.max(d[i], d[i + 1], d[i + 2]);
    const mn = Math.min(d[i], d[i + 1], d[i + 2]);
    if (mx - mn > COLOR_DELTA) colored++;
  }

  const ratio = total ? colored / total : 0;
  const color_ratio = Math.round(ratio * 1000) / 1000;
  const ok = ratio < COLOR_LIMIT;
  return {
    is_valid: ok,
    color_ratio,
    note: ok ? '' : `彩色像素占比 ${(ratio * 100).toFixed(1)}%`,
    width: img.width,
    height: img.height,
    mime: kind,
  };
}

module.exports = { validate, sniffMime, COLOR_DELTA, COLOR_LIMIT };
