/*!
 * text-layout-v4.js — 文本框五种布局引擎（纯函数，无 DOM / Canvas 依赖）
 * 坐标：px@2048，frame 左上角为原点；glyphs 的 x/y 为字面中心。
 * 五种 kind：straight / archUp / archDown / ring / diagonal。
 * 朝向：out = 字顶背离圆心；in = 字顶指向圆心。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};
  const B = 2048;
  const PAD = 4;

  /* 内容包围盒内边距：除基础 PAD 外，把描边半宽、轮廓全宽、阴影模糊/偏移算进来，
   * 否则 fit=text 的框会裁掉描边/轮廓/阴影，看起来“文字被框切断”。 */
  function padOf(box) {
    const st = (box && box.stroke) || {};
    const sh = (box && box.shadow) || {};
    const ol = (box && box.outline) || {};
    const outlineW = (ol.on === true) ? (Number(ol.width) || 0) : 0;
    const extra = (Number(st.width) || 0) / 2 + outlineW +
      (Number(sh.blur) || 0) / 2 +
      Math.max(Math.abs(Number(sh.dx) || 0), Math.abs(Number(sh.dy) || 0));
    /* 余量随字号比例增大：固定 4px 在大字号下趋近 0，重音/大升部字形会被框位图切掉 */
    return Math.ceil(Math.max(PAD, 0.12 * fontPxOf(box)) + Math.max(0, extra));
  }
  const KINDS = ['straight', 'archUp', 'archDown', 'ring', 'diagonal'];

  const num = (v, d) => (typeof v === 'number' && isFinite(v)) ? v : d;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function fontPxOf(box) { return clamp(num(box && box.fontSize, 64), 8, 400); }

  function measureAt(measure, ch, fontPx) {
    if (typeof measure === 'function') {
      const v = Number(measure(ch, fontPx));
      return isFinite(v) && v > 0 ? v : fontPx * 0.6;
    }
    const code = ch.codePointAt(0);
    return (code >= 0x2E80 ? 1 : 0.6) * fontPx;
  }

  /* 字形四角（含剪切 + 旋转）→ 世界包围盒 */
  function glyphCorners(g, measure) {
    const sx = g.scaleX || 1, sy = g.scaleY || 1;
    const w = Math.max(1, measureAt(measure, g.ch, g.fontPx)) * sx;
    /* 高度：1.2 em 保守估算（覆盖重音/大升部/大降部），配合 padOf 的比例余量避免被框切 */
    const h = g.fontPx * 1.2 * sy;
    const skew = Math.tan((g.skew || 0) * Math.PI / 180);
    const ca = Math.cos(g.angle || 0), sa = Math.sin(g.angle || 0);
    const out = [];
    for (const sx of [-0.5, 0.5]) {
      for (const sy of [-0.5, 0.5]) {
        let lx = sx * w, ly = sy * h;
        lx += skew * ly;                 // 水平剪切
        const rx = ca * lx - sa * ly;
        const ry = sa * lx + ca * ly;
        out.push([g.x + rx, g.y + ry]);
      }
    }
    return out;
  }

  function boundsOf(glyphs, measure) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const g of glyphs) {
      for (const [x, y] of glyphCorners(g, measure)) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    if (!isFinite(minX)) return { x: 0, y: 0, w: 0, h: 0 };
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }

  function shiftGlyphs(glyphs, dx, dy) {
    for (const g of glyphs) { g.x += dx; g.y += dy; }
    return glyphs;
  }

  /* ---------- 直排 / 斜排 ---------- */

  function layoutStraight(box, measure) {
    const fit = box.fit === 'text';
    const lay = box.layout || {};
    const flow = (lay.kind === 'diagonal' ? num(lay.flowAngle, 30) : num(lay.flowAngle, 0)) * Math.PI / 180;
    const skew = clamp(num(lay.glyphSkew, 0), -45, 45);
    const rect = box.rect || { w: 0.2, h: 0.12 };
    const frameW = Math.max(1, rect.w * B);
    const frameH = Math.max(1, rect.h * B);
    let fontPx = fontPxOf(box);
    const lineHeight = clamp(num(box.lineHeight, 1.2), 0.8, 2.4);
    const spacing = clamp(num(box.letterSpacing, 0), -20, 60);
    const align = ['left', 'center', 'right', 'justify'].includes(box.align) ? box.align : 'center';
    const valign = ['top', 'middle', 'bottom'].includes(box.valign) ? box.valign : 'middle';
    const overflow = ['shrink', 'wrap', 'clip', 'allow'].includes(box.overflow) ? box.overflow : 'wrap';
    const text = String(box.content == null ? '' : box.content);
    const paragraphs = text.split('\n');
    const noWrap = fit || overflow === 'shrink' || overflow === 'allow';
    const pad = padOf(box);
    if (!text) {
      const fw = Math.max(fontPx * 2, 24) + pad * 2;
      const fh = Math.max(fontPx * lineHeight, 16) + pad * 2;
      return { glyphs: [], frame: fit ? { w: fw, h: fh } : { w: frameW, h: frameH },
        bounds: { x: pad, y: pad, w: fw - pad * 2, h: fh - pad * 2 }, overflowed: false, fontPx };
    }

    function build(font) {
      const lines = [];
      for (const para of paragraphs) {
        const chars = Array.from(para);
        let cur = [], curW = 0;
        const push = () => { lines.push(cur); cur = []; curW = 0; };
        for (const ch of chars) {
          const w = measureAt(measure, ch, font);
          if (!noWrap && cur.length && curW + spacing + w > frameW + 1e-6) push();
          cur.push({ ch, w });
          curW += (cur.length > 1 ? spacing : 0) + w;
        }
        push();
      }
      const widths = lines.map(ln => {
        let w = 0;
        for (let i = 0; i < ln.length; i++) { w += ln[i].w + (i ? spacing : 0); }
        return w;
      });
      return { lines, widths, maxW: widths.length ? Math.max(...widths) : 0 };
    }

    let built = build(fontPx);
    let lineH = fontPx * lineHeight;
    let totalH = built.lines.length * lineH;
    /* 固定框：溢出才缩字号；fit=text 不缩 */
    let guard = 0;
    while (!fit && guard++ < 4 && (built.maxW > frameW + 1e-6 || totalH > frameH + 1e-6)) {
      if (overflow !== 'shrink' && !(box.autoShrink && box.autoShrink.on !== false)) break;
      const k = Math.min(frameW / Math.max(built.maxW, 1e-6), frameH / Math.max(totalH, 1e-6), 1);
      const next = Math.max(num(box.autoShrink && box.autoShrink.minFontSize, 8), Math.floor(fontPx * k));
      if (!(next >= 1) || next >= fontPx) break;
      fontPx = next;
      built = build(fontPx);
      lineH = fontPx * lineHeight;
      totalH = built.lines.length * lineH;
    }

    const blockW = fit ? built.maxW : frameW;
    const blockH = fit ? built.lines.length * lineH : frameH;
    /* 先以块左上为原点排字 */
    const originX = fit ? 0 : (align === 'center' ? (frameW - built.maxW) / 2 : (align === 'right' ? frameW - built.maxW : 0));
    const originY = fit ? 0 : (valign === 'bottom' ? frameH - totalH : (valign === 'middle' ? (frameH - totalH) / 2 : 0));
    const glyphs = [];
    for (let li = 0; li < built.lines.length; li++) {
      const ln = built.lines[li];
      const lw = built.widths[li];
      let x0 = originX;
      if (fit) {
        if (align === 'center') x0 = (blockW - lw) / 2;
        else if (align === 'right') x0 = blockW - lw;
      } else if (align === 'center') x0 = (frameW - lw) / 2;
      else if (align === 'right') x0 = frameW - lw;
      const gapExtra = (!fit && align === 'justify' && li < built.lines.length - 1 && ln.length > 1)
        ? (frameW - lw) / (ln.length - 1) : 0;
      let cursor = x0;
      const cy = originY + li * lineH + lineH / 2;
      for (let i = 0; i < ln.length; i++) {
        const it = ln[i];
        glyphs.push({
          ch: it.ch, x: cursor + it.w / 2, y: cy,
          angle: flow, skew, scaleY: 1, fontPx, advance: it.w, line: li,
        });
        cursor += it.w + gapExtra + (i < ln.length - 1 ? spacing : 0);
      }
    }
    /* 走势角：绕块中心整体旋转位置；字形角度也随基线 */
    const cx = fit ? blockW / 2 : frameW / 2;
    const cy0 = fit ? blockH / 2 : frameH / 2;
    const ca = Math.cos(flow), sa = Math.sin(flow);
    for (const g of glyphs) {
      const dx = g.x - cx, dy = g.y - cy0;
      g.x = cx + ca * dx - sa * dy;
      g.y = cy0 + sa * dx + ca * dy;
    }

    if (fit) {
      const bd = boundsOf(glyphs, measure);
      shiftGlyphs(glyphs, -bd.x + pad, -bd.y + pad);
      return {
        glyphs, frame: { w: bd.w + pad * 2, h: bd.h + pad * 2 },
        bounds: { x: pad, y: pad, w: bd.w, h: bd.h },
        overflowed: false, fontPx,
      };
    }
    return {
      glyphs, frame: { w: frameW, h: frameH },
      bounds: boundsOf(glyphs, measure), overflowed: built.maxW > frameW + 1e-6 || totalH > frameH + 1e-6, fontPx,
    };
  }

  /* ---------- 上弧 / 下弧 ---------- */

  function layoutArch(box, measure) {
    const lay = box.layout || {};
    const kind = lay.kind === 'archDown' ? 'archDown' : 'archUp';
    const fit = box.fit === 'text';
    const rect = box.rect || { w: 0.2, h: 0.12 };
    const frameW = Math.max(1, rect.w * B);
    const frameH = Math.max(1, rect.h * B);
    const text = Array.from(String(box.content == null ? '' : box.content).replace(/\n/g, ''));
    let fontPx = fontPxOf(box);
    const spacing = clamp(num(box.letterSpacing, 0), -20, 60);
    const orientation = lay.orientation === 'in' ? 'in' : 'out';
    const curvature = clamp(num(lay.curvature, 50), 0, 100);
    const pad = padOf(box);
    if (!text.length || curvature < 0.5) {
      const flat = layoutStraight(Object.assign({}, box, {
        layout: Object.assign({}, lay, { kind: 'straight', flowAngle: 0 }),
      }), measure);
      return flat;
    }

    let widths = text.map(ch => measureAt(measure, ch, fontPx));
    let total = widths.reduce((s, w) => s + w, 0) + spacing * Math.max(0, text.length - 1);
    const W = fit ? total : frameW;
    const h = curvature / 100 * W / 2;
    let R, theta;
    if (h < 0.5) { R = 1e9; theta = 0; }
    else {
      R = (W * W / 4 + h * h) / (2 * h);
      theta = Math.asin(clamp((W / 2) / R, -1, 1));
    }
    /* 固定框：字总宽超过弦长时缩字号，保证落在弧内 */
    if (!fit && total > W && total > 0) {
      const k = W / total;
      fontPx = Math.max(8, Math.floor(fontPx * k));
      widths = text.map(ch => measureAt(measure, ch, fontPx));
      total = widths.reduce((s, w) => s + w, 0) + spacing * Math.max(0, text.length - 1);
    }

    const glyphs = [];
    let cursor = 0;
    const denom = Math.max(total, 1e-6);
    for (let i = 0; i < text.length; i++) {
      const mid = cursor + widths[i] / 2;
      const t = clamp(mid / denom, 0, 1);
      const s = -theta + 2 * theta * t;
      let x = W / 2 + R * Math.sin(s);
      let y = R - R * Math.cos(s);         // 上弧：顶点 y=0
      if (kind === 'archDown') y = 2 * h - y; // 下弧：镜像
      const ang = kind === 'archDown'
        ? (orientation === 'out' ? Math.PI - s : -s)
        : (orientation === 'out' ? s : s + Math.PI);
      glyphs.push({ ch: text[i], x, y, angle: ang, skew: 0, scaleY: 1, fontPx, advance: widths[i], line: 0 });
      cursor += widths[i] + spacing;
    }

    const cx = fit ? W / 2 : frameW / 2;
    const cy = fit ? Math.max(...glyphs.map(g => g.y)) / 2 : frameH / 2;
    if (!fit) {
      const bd0 = boundsOf(glyphs, measure);
      shiftGlyphs(glyphs, cx - (bd0.x + bd0.w / 2), cy - (bd0.y + bd0.h / 2));
    }
    if (fit) {
      const bd = boundsOf(glyphs, measure);
      shiftGlyphs(glyphs, -bd.x + pad, -bd.y + pad);
      return {
        glyphs, frame: { w: bd.w + pad * 2, h: bd.h + pad * 2 },
        bounds: { x: pad, y: pad, w: bd.w, h: bd.h },
        overflowed: false, fontPx,
      };
    }
    return {
      glyphs, frame: { w: frameW, h: frameH },
      bounds: boundsOf(glyphs, measure), overflowed: total > W + 1e-6, fontPx,
    };
  }

  /* ---------- 整圈环字 ---------- */

  function layoutRing(box, measure) {
    const lay = box.layout || {};
    const fit = box.fit === 'text';
    const rect = box.rect || { w: 0.2, h: 0.12 };
    const frameW = Math.max(1, rect.w * B);
    const frameH = Math.max(1, rect.h * B);
    const text = Array.from(String(box.content == null ? '' : box.content).replace(/\n/g, ''));
    let fontPx = fontPxOf(box);
    const spacing = clamp(num(box.letterSpacing, 0), -20, 60);
    const orientation = lay.orientation === 'in' ? 'in' : 'out';
    const dir = lay.direction === 'ccw' ? -1 : 1;
    const start = num(lay.startAngle, 0) * Math.PI / 180;
    const spread = lay.spread === 'natural' ? 'natural' : 'full';
    const pad = padOf(box);
    let R = clamp(num(lay.radius, 0.35), 0.05, 0.49) * B;
    if (fit && !text.length) return { glyphs: [], frame: { w: 2 * R + pad * 2, h: 2 * R + pad * 2 }, bounds: { x: pad, y: pad, w: 2 * R, h: 2 * R }, overflowed: false, fontPx };

    let widths = text.map(ch => measureAt(measure, ch, fontPx));
    let total = widths.reduce((s, w) => s + w, 0) + spacing * Math.max(0, text.length - 1);
    /* 自然排布：按弧长；整圈铺满：角度等分 */
    const glyphs = [];
    const cx = R + pad, cy = R + pad;
    if (spread === 'full') {
      const n = Math.max(1, text.length);
      const step = (Math.PI * 2) / n;
      for (let i = 0; i < text.length; i++) {
        const a = start + dir * step * i;
        glyphs.push({
          ch: text[i],
          x: cx + R * Math.sin(a), y: cy - R * Math.cos(a),
          angle: orientation === 'out' ? a : a + Math.PI,
          skew: 0, scaleY: 1, fontPx, advance: widths[i], line: 0,
        });
      }
    } else {
      let acc = 0;
      for (let i = 0; i < text.length; i++) {
        const mid = acc + widths[i] / 2;
        const a = start + dir * (mid / Math.max(R, 1e-6));
        glyphs.push({
          ch: text[i],
          x: cx + R * Math.sin(a), y: cy - R * Math.cos(a),
          angle: orientation === 'out' ? a : a + Math.PI,
          skew: 0, scaleY: 1, fontPx, advance: widths[i], line: 0,
        });
        acc += widths[i] + spacing;
      }
    }

    if (fit) {
      /* 环字框保持正方形，便于参考圆与半径手柄对齐 */
      const bd = boundsOf(glyphs, measure);
      const side = Math.max(2 * R, bd.w, bd.h) + pad * 2;
      shiftGlyphs(glyphs, (side - bd.w) / 2 - bd.x, (side - bd.h) / 2 - bd.y);
      return {
        glyphs, frame: { w: side, h: side },
        bounds: { x: pad, y: pad, w: side - pad * 2, h: side - pad * 2 },
        overflowed: total > 2 * Math.PI * R, fontPx,
      };
    }
    return {
      glyphs, frame: { w: frameW, h: frameH },
      bounds: boundsOf(glyphs, measure), overflowed: total > 2 * Math.PI * R, fontPx,
    };
  }

  function layoutText(box, measure) {
    const kind = box && box.layout && box.layout.kind;
    let res;
    if (kind === 'archUp' || kind === 'archDown') res = layoutArch(box, measure);
    else if (kind === 'ring') res = layoutRing(box, measure);
    else if (kind === 'straight' || kind === 'diagonal') res = layoutStraight(box, measure);
    else res = layoutStraight(Object.assign({}, box, {
      layout: Object.assign({}, box && box.layout, { kind: 'straight' }),
    }), measure);
    return applyStretch(box, res, measure);
  }

  /* 字形/字距伸缩：在排版结果上绕内容中心（fit）或框中心（fixed）缩放。 */
  function applyStretch(box, res, measure) {
    const sx = clamp(num(box && box.stretchX, 1), 0.25, 4);
    const sy = clamp(num(box && box.stretchY, 1), 0.25, 4);
    if (sx === 1 && sy === 1) return res;
    const fit = box.fit === 'text';
    const bd0 = boundsOf(res.glyphs, measure);
    const cx = fit ? bd0.x + bd0.w / 2 : res.frame.w / 2;
    const cy = fit ? bd0.y + bd0.h / 2 : res.frame.h / 2;
    for (const g of res.glyphs) {
      g.x = cx + (g.x - cx) * sx;
      g.y = cy + (g.y - cy) * sy;
      g.scaleX = (g.scaleX || 1) * sx;
      g.scaleY = (g.scaleY || 1) * sy;
    }
    if (!fit) {
      return Object.assign({}, res, { glyphs: res.glyphs, bounds: boundsOf(res.glyphs, measure) });
    }
    const bd = boundsOf(res.glyphs, measure);
    const pad = padOf(box);
    shiftGlyphs(res.glyphs, -bd.x + pad, -bd.y + pad);
    return Object.assign({}, res, {
      glyphs: res.glyphs,
      frame: { w: bd.w + pad * 2, h: bd.h + pad * 2 },
      bounds: { x: pad, y: pad, w: bd.w, h: bd.h },
    });
  }

  NS.textLayoutV4 = { layoutText, layoutStraight, layoutArch, layoutRing, boundsOf, glyphCorners, KINDS, B, PAD };
})();
