/*!
 * svg-parser.js — SVG 上传与解析模块
 * 功能：
 *  - 解析 viewBox / width / height
 *  - 遍历 DOM，累积 transform 矩阵（支持嵌套 <g>、元素 transform、<use>）
 *  - 将 rect/circle/ellipse/line/polygon/polyline 展开为 path
 *  - 提取 fill / fill-rule / stroke / stroke-width（支持 style 属性内联样式）
 *  - 基础 <text> 支持（填充栅格化；不支持 tspan/渐变文字）
 * 限制：不支持 clipPath/mask/外部引用图像/外部字体；fill 语义按 SVG 默认（无 fill 属性时视为填充）
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};
  const M = NS.matrix;

  const SKIP_TAGS = new Set([
    'defs', 'clippath', 'mask', 'style', 'title', 'desc', 'metadata',
    'pattern', 'marker', 'lineargradient', 'radialgradient', 'filter',
    'script', 'foreignobject', 'image', 'animate', 'animatetransform',
  ]);

  function parseNum(v, dflt) {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : dflt;
  }

  function parseSizeAttr(v, dflt) {
    if (v == null || v === '') return dflt;
    const n = parseFloat(v);
    return Number.isFinite(n) && n > 0 ? n : dflt;
  }

  /* 解析 fill 颜色为相对亮度 0..1。无法解析（渐变/currentColor 等）返回 null。 */
  function fillLuminance(color) {
    if (color == null || color === '') return 0; // 无 fill 属性 → SVG 默认黑
    const c = String(color).trim().toLowerCase();
    if (c === 'none' || c === 'transparent') return null;
    if (c.indexOf('url(') === 0) return null;
    let r = null, g = null, b = null;
    if (c.charAt(0) === '#') {
      let h = c.slice(1);
      if (h.length === 3 || h.length === 4) {
        h = h.split('').map(x => x + x).join('');
      }
      if (h.length === 6 || h.length === 8) {
        r = parseInt(h.slice(0, 2), 16);
        g = parseInt(h.slice(2, 4), 16);
        b = parseInt(h.slice(4, 6), 16);
      }
    } else if (c.indexOf('rgb') === 0) {
      const m = c.match(/([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
      if (m) { r = +m[1]; g = +m[2]; b = +m[3]; }
    } else {
      /* 命名色：借助 Canvas 规范化 */
      try {
        const cx = document.createElement('canvas').getContext('2d');
        cx.fillStyle = '#010203';
        cx.fillStyle = c;
        const v = cx.fillStyle;
        if (v !== '#010203' && v.charAt(0) === '#') {
          r = parseInt(v.slice(1, 3), 16);
          g = parseInt(v.slice(3, 5), 16);
          b = parseInt(v.slice(5, 7), 16);
        }
      } catch (e) { /* 忽略 */ }
    }
    if (r == null || !Number.isFinite(r)) return null;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }

  /* 该条目是否参与渲染（可见图元）：填充 / 描边 / 文字均参与；
   * 不再按亮度丢弃彩色/浅色填充（P0-1 导入保色） */
  function isMaskEntry(e) {
    if (e.kind === 'text') return e.fillColor !== 'none';
    return !!(e.fill || e.stroke);
  }

  function parseInlineStyle(str) {
    const out = {};
    if (!str) return out;
    for (const part of str.split(';')) {
      const idx = part.indexOf(':');
      if (idx < 0) continue;
      out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
    }
    return out;
  }

  /* 绘制属性继承（SVG 继承语义：未声明时继承祖先有效值；
   * Lucide 等图标常在根 <svg> 上声明 stroke / stroke-width / fill="none"，
   * 不继承会导致线宽全按默认 1、且 fill 被误判为 SVG 默认实心填充） */
  function inheritedStroke(node, parent) {
    const style = parseInlineStyle(node.getAttribute('style'));
    const pick = (name, dflt) => {
      if (style[name] != null) return style[name];
      const v = node.getAttribute(name);
      return v != null && v !== '' ? v : dflt;
    };
    return {
      stroke: pick('stroke', parent.stroke),
      strokeWidth: pick('stroke-width', parent.strokeWidth),
      strokeCap: pick('stroke-linecap', parent.strokeCap),
      strokeJoin: pick('stroke-linejoin', parent.strokeJoin),
      fill: pick('fill', parent.fill),
      fillRule: pick('fill-rule', parent.fillRule),
    };
  }

  /* ---------- 形状 → path ---------- */

  function shapeToPath(tag, node) {
    const A = k => parseNum(node.getAttribute(k), 0);
    switch (tag) {
      case 'rect': {
        const x = A('x'), y = A('y'), w = A('width'), h = A('height');
        if (w <= 0 || h <= 0) return null;
        let rx = parseNum(node.getAttribute('rx'), null);
        let ry = parseNum(node.getAttribute('ry'), null);
        if (rx == null && ry == null) rx = ry = 0;
        if (rx == null) rx = ry;
        if (ry == null) ry = rx;
        rx = Math.min(Math.max(rx, 0), w / 2);
        ry = Math.min(Math.max(ry, 0), h / 2);
        if (rx === 0 && ry === 0) return `M${x},${y}h${w}v${h}h${-w}z`;
        return `M${x + rx},${y}h${w - 2 * rx}a${rx},${ry} 0 0 1 ${rx},${ry}v${h - 2 * ry}` +
          `a${rx},${ry} 0 0 1 ${-rx},${ry}h${-(w - 2 * rx)}` +
          `a${rx},${ry} 0 0 1 ${-rx},${-ry}v${-(h - 2 * ry)}a${rx},${ry} 0 0 1 ${rx},${-ry}z`;
      }
      case 'circle': {
        const cx = A('cx'), cy = A('cy'), r = A('r');
        if (r <= 0) return null;
        return `M${cx - r},${cy}a${r},${r} 0 1 0 ${2 * r},0a${r},${r} 0 1 0 ${-2 * r},0z`;
      }
      case 'ellipse': {
        const cx = A('cx'), cy = A('cy'), rx = A('rx'), ry = A('ry');
        if (rx <= 0 || ry <= 0) return null;
        return `M${cx - rx},${cy}a${rx},${ry} 0 1 0 ${2 * rx},0a${rx},${ry} 0 1 0 ${-2 * rx},0z`;
      }
      case 'line':
        return `M${A('x1')},${A('y1')}L${A('x2')},${A('y2')}`;
      case 'polygon': case 'polyline': {
        const pts = (node.getAttribute('points') || '').trim()
          .split(/[\s,]+/).map(Number).filter(Number.isFinite);
        if (pts.length < 4) return null;
        let d = `M${pts[0]},${pts[1]}`;
        for (let i = 2; i < pts.length; i += 2) d += `L${pts[i]},${pts[i + 1]}`;
        if (tag === 'polygon') d += 'z';
        return d;
      }
      default:
        return null;
    }
  }

  function addPathEntry(d, node, m, entries, tag, st) {
    const style = parseInlineStyle(node.getAttribute('style'));
    const fillAttr = node.getAttribute('fill');
    /* fill 优先级：内联 style > 元素属性 > 继承（未声明 = SVG 默认实心黑） */
    const fill = style['fill'] != null ? style['fill']
      : (fillAttr != null && fillAttr !== '' ? fillAttr : (st.fill || ''));
    const fillRule = style['fill-rule'] || node.getAttribute('fill-rule') || st.fillRule || 'nonzero';
    const sw = parseSizeAttr(st.strokeWidth, 1);
    const hasFill = fill !== 'none';
    const hasStroke = st.stroke !== 'none' && sw > 0;
    if (!hasFill && !hasStroke) return;
    entries.push({
      kind: 'path',
      d,
      fill: hasFill,
      fillColor: fill,
      fillRule,
      stroke: hasStroke,
      strokeColor: hasStroke ? (st.stroke || '#000') : null,
      strokeWidth: sw,
      strokeCap: st.strokeCap,
      strokeJoin: st.strokeJoin,
      m,
      path2d: new Path2D(d),
      /* 原始形状标签与参数：描边 SDF 对 <circle> 走闭式距离快路径（无需弧→贝塞尔近似） */
      shape: tag,
      shapeParams: tag === 'circle'
        ? { cx: parseNum(node.getAttribute('cx'), 0), cy: parseNum(node.getAttribute('cy'), 0), r: parseNum(node.getAttribute('r'), 0) }
        : null,
    });
  }

  /* ---------- DOM 遍历 ---------- */

  function walk(node, matrix, entries, ctx) {
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return;
    if (node.getAttribute('display') === 'none') return;
    const vis = node.getAttribute('visibility');
    if (vis === 'hidden' || vis === 'collapse') return;

    const st = inheritedStroke(node, ctx.stroke);
    const childCtx = { doc: ctx.doc, useDepth: ctx.useDepth, visited: ctx.visited, stroke: st };

    // <use>：同文档实例化（带递归保护）
    if (tag === 'use') {
      if (ctx.useDepth >= 8) return;
      const href = (node.getAttribute('href') || node.getAttribute('xlink:href') || '').replace(/^#/, '');
      const target = href ? ctx.doc.getElementById(href) : null;
      if (!target) return;
      const x = parseNum(node.getAttribute('x'), 0);
      const y = parseNum(node.getAttribute('y'), 0);
      const m = M.multiply(matrix, [1, 0, 0, 1, x, y]);
      if (!ctx.visited.has(target)) {
        ctx.visited.add(target);
        walk(target, m, entries, { ...childCtx, useDepth: ctx.useDepth + 1 });
        ctx.visited.delete(target);
      }
      return;
    }

    let m = matrix;
    const tr = node.getAttribute('transform');
    if (tr) m = M.multiply(matrix, M.parseTransform(tr));

    switch (tag) {
      case 'path': {
        const d = node.getAttribute('d');
        if (d) addPathEntry(d, node, m, entries, tag, st);
        return;
      }
      case 'rect': case 'circle': case 'ellipse': case 'line': case 'polygon': case 'polyline': {
        const d = shapeToPath(tag, node);
        if (d) addPathEntry(d, node, m, entries, tag, st);
        return;
      }
      case 'text': {
        const text = node.textContent;
        if (!text || !text.trim()) return;
        const style = parseInlineStyle(node.getAttribute('style'));
        const fillAttr = node.getAttribute('fill');
        const fill = style['fill'] != null ? style['fill']
          : (fillAttr != null && fillAttr !== '' ? fillAttr : (st.fill || ''));
        if (fill === 'none') return;
        entries.push({
          kind: 'text',
          text: text.trim(),
          fillColor: fill,
          x: parseNum(node.getAttribute('x'), 0),
          y: parseNum(node.getAttribute('y'), 0),
          size: parseSizeAttr(
            style['font-size'] != null ? style['font-size'] : node.getAttribute('font-size'), 16),
          family: style['font-family'] || node.getAttribute('font-family') || 'sans-serif',
          weight: style['font-weight'] || node.getAttribute('font-weight') || 'normal',
          anchor: style['text-anchor'] || node.getAttribute('text-anchor') || 'start',
          m,
        });
        return;
      }
      default:
        // <g> <a> <switch> <symbol> <svg> 等：递归子节点
        for (const child of node.children) walk(child, m, entries, childCtx);
    }
  }

  /* ---------- 入口 ---------- */

  function parseSize(wAttr, hAttr) {
    const w = parseFloat(wAttr || '');
    const h = parseFloat(hAttr || '');
    return { w: Number.isFinite(w) ? w : null, h: Number.isFinite(h) ? h : null };
  }

  function parse(text) {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    if (doc.querySelector('parsererror')) throw new Error('不是有效的 SVG 文档');
    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== 'svg') throw new Error('根元素不是 <svg>');

    let viewBox = null;
    const vbAttr = root.getAttribute('viewBox');
    if (vbAttr) {
      const p = vbAttr.trim().split(/[\s,]+/).map(Number);
      if (p.length === 4 && p.every(Number.isFinite) && p[2] > 0 && p[3] > 0) {
        viewBox = { x: p[0], y: p[1], w: p[2], h: p[3] };
      }
    }
    // 无 viewBox 时回退 width/height
    if (!viewBox) {
      const s = parseSize(root.getAttribute('width'), root.getAttribute('height'));
      if (s.w != null && s.h != null && s.w > 0 && s.h > 0) {
        viewBox = { x: 0, y: 0, w: s.w, h: s.h };
      }
    }

    const entries = [];
    const ctx = {
      doc, useDepth: 0, visited: new Set(),
      /* 根 <svg> 的绘制属性作为初始继承值（Lucide 依赖此继承 stroke-width 与 fill="none"） */
      stroke: inheritedStroke(root,
        { stroke: 'none', strokeWidth: 1, strokeCap: 'butt', strokeJoin: 'miter', fill: '', fillRule: 'nonzero' }),
    };
    for (const child of root.children) walk(child, [1, 0, 0, 1, 0, 0], entries, ctx);

    return {
      viewBox,
      width: viewBox ? viewBox.w : null,
      height: viewBox ? viewBox.h : null,
      entries,
    };
  }

  NS.svgParser = { parse, shapeToPath, fillLuminance, isMaskEntry };
})();
