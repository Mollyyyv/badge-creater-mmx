/*!
 * export-config.js — 导出格式/尺寸/质量/背景/输出范围/文件名（纯函数）
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};
  const SIZES = [1024, 2048, 4096];
  /* 输出范围：
   *   crop   = 透明裁切（默认）—— 相机与预览同式取景，像素层只把内容居中，不缩放
   *   canvas = 画布 —— 与画布视口 1:1 复刻（同缩放、同位置、含空白）
   * 二者的取景公式都由 NS.viewModel 给出，本字段只决定「像素层是否居中」。 */
  const RANGES = ['crop', 'canvas'];

  function extForFormat(f) { return f === 'jpeg' ? 'jpg' : f; }

  function normalizeExportConfig(input) {
    const i = input || {};
    const format = ['png', 'jpeg', 'webp'].includes(i.format) ? i.format : 'png';
    const rawSize = Number(i.size);
    const size = rawSize > 4096 ? 4096 : (SIZES.includes(rawSize) ? rawSize : 2048);
    const rawQ = i.quality == null ? 0.92 : Number(i.quality);
    const quality = Math.max(0.6, Math.min(1, Number.isFinite(rawQ) ? rawQ : 0.92));
    const background = format === 'jpeg' ? 'white'
      : (i.background === 'white' ? 'white' : 'transparent');
    const range = RANGES.includes(i.range) ? i.range : 'crop';
    const fallbackName = `徽章-${size}px.${extForFormat(format)}`;
    const filename = String(i.filename || fallbackName).replace(/[\\/:*?"<>|]/g, '_');
    return { format, size, quality, background, range, filename };
  }

  NS.exportConfig = { normalizeExportConfig, extForFormat, SIZES, RANGES };
})();
