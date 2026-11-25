/*!
 * export-config.js — 导出格式/尺寸/质量/背景/文件名（纯函数）
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};
  const SIZES = [1024, 2048, 4096];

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
    const fallbackName = `徽章-${size}px.${extForFormat(format)}`;
    const filename = String(i.filename || fallbackName).replace(/[\\/:*?"<>|]/g, '_');
    return { format, size, quality, background, filename };
  }

  NS.exportConfig = { normalizeExportConfig, extForFormat, SIZES };
})();
