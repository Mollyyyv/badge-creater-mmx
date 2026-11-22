/*!
 * text-layout.js — 统一路径布字引擎（直排 / 弧排 / 贝塞尔收敛为「沿弧长布字」）
 * 纯函数，无 DOM / Pixi 依赖；字宽测量通过注入的 measure 回调（Node 用桩）。
 * 坐标一律为徽章 UV（0..1）；角度单位：度数入参（startDeg/endDeg），弧度内部。
 * 角度约定（全工程统一）：0° = 正上方，角度增大 = 顺时针。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /* 弧排：极角顺时针，0° = 正上方（与 anchor 极坐标角度约定一致）；center 可选（默认 0.5,0.5）。
   * 屏幕坐标 y 向下：顺时针角度 d 的单位方向 = (sin d, −cos d) */
  function arcPath(r, startDeg, endDeg, n, center) {
    const out = [];
    if (n < 2) n = 2;
    const cx = center ? center[0] : 0.5;
    const cy = center ? center[1] : 0.5;
    const rad = d => d * Math.PI / 180;
    const a0 = rad(startDeg);
    const a1 = rad(endDeg);
    const L = Math.abs(r * (a1 - a0));
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const a = a0 + (a1 - a0) * t;
      out.push({ x: cx + Math.sin(a) * r, y: cy - Math.cos(a) * r, s: L * t });
    }
    return out;
  }

  function linePath(x0, y0, x1, y1, n) {
    const out = [];
    if (n < 2) n = 2;
    const L = Math.hypot(x1 - x0, y1 - y0);
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      out.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, s: L * t });
    }
    return out;
  }

  /* 三次贝塞尔：points = [[x,y]×4]；其他点数退化为折线 */
  function bezierPath(points, n) {
    const p = points || [];
    if (p.length < 2) return [];
    const seg = p.length - 1;
    const out = [];
    if (n < 2) n = 2;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1) * seg;
      const k = Math.min(Math.floor(t), seg - 1);
      const u = t - k;
      let x, y;
      if (seg === 3) {
        const a = p[0], b = p[1], c = p[2], d = p[3];
        x = (1 - u) * (1 - u) * (1 - u) * a[0] + 3 * (1 - u) * (1 - u) * u * b[0] + 3 * (1 - u) * u * u * c[0] + u * u * u * d[0];
        y = (1 - u) * (1 - u) * (1 - u) * a[1] + 3 * (1 - u) * (1 - u) * u * b[1] + 3 * (1 - u) * u * u * c[1] + u * u * u * d[1];
      } else {
        x = p[k][0] + (p[k + 1][0] - p[k][0]) * u;
        y = p[k][1] + (p[k + 1][1] - p[k][1]) * u;
      }
      out.push({ x, y, s: 0 });
    }
    let s = 0;
    for (let i = 0; i < out.length; i++) {
      if (i > 0) s += Math.hypot(out[i].x - out[i - 1].x, out[i].y - out[i - 1].y);
      out[i].s = s;
    }
    return out;
  }

  function sampleAt(pathPts, s) {
    if (!pathPts || !pathPts.length) return null;
    if (s <= pathPts[0].s) return pathPts[0];
    const last = pathPts[pathPts.length - 1];
    if (s >= last.s) return last;
    for (let i = 1; i < pathPts.length; i++) {
      if (pathPts[i].s >= s) {
        const a = pathPts[i - 1], b = pathPts[i];
        const k = (b.s - a.s) < 1e-9 ? 0 : (s - a.s) / (b.s - a.s);
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, s };
      }
    }
    return last;
  }

  /**
   * 沿路径布字（直排/弧排/贝塞尔统一入口）。
   * @param pathPts 路径采样点（arcPath / linePath / bezierPath 的输出，含弧长 s）
   * @param text    文本（不设字数上限）
   * @param o       { font, weight, fontSize, letterSpacing, distribution, orientation,
   *                  autoFlip, overflow, autoShrink:{on,minFontSize}, lineHeight, measure(ch,fontStr) }
   * @returns { glyphs:[{ch,x,y,s,angle,advance,fontSize}], shrunkFontSize, overflowed, lines }
   *   x/y 为单位圆/路径坐标（UV 0..1），angle 为字形旋转角（弧度，字头沿 +x 基准）；
   *   overflow：'shrink' 缩字号（受 autoShrink 最低字号限制）/ 'clip' 截断越界字 /
   *             'allow' 溢出照排 / 'wrap' 分行（单行路径退化为缩字号，行数仍报 1）
   */
  function layoutOnPath(pathPts, text, o) {
    o = o || {};
    const chars = Array.from(String(text || ''));
    const measure = o.measure || (() => 0.05);
    const font = o.font || 'sans-serif';
    const gap = o.letterSpacing || 0;
    const L = (pathPts && pathPts.length) ? pathPts[pathPts.length - 1].s : 0;
    let size = o.fontSize || 0.06;
    const n = chars.length;
    if (n === 0) return { glyphs: [], shrunkFontSize: size, overflowed: false, lines: 1 };

    const fontStr = () => `${o.weight || 'normal'} ${size}px ${font}`;
    const widths = chars.map(ch => measure(ch, fontStr()));
    const sum = a => a.reduce((x, y) => x + y, 0);
    let overflowed = false;

    /* overflow：'shrink' 缩字号（最低字号仅 autoShrink.on 时生效）/ 'wrap' 分行 /
     * 'allow' 溢出照排 / 'clip' 不缩放，越界字直接被裁掉（与 shrink 可见差异明确） */
    const minFs = (o.autoShrink && o.autoShrink.on) ? (o.autoShrink.minFontSize || size * 0.4) : 0;
    const fits = () => sum(widths) + gap * Math.max(n - 1, 0) <= L + 1e-9;
    if (!fits() && (o.overflow === 'shrink' || o.overflow === 'wrap')) {
      const total0 = sum(widths) + gap * Math.max(n - 1, 0);
      const k = Math.max(minFs > 0 ? minFs / size : 0, Math.min(1, L / Math.max(total0, 1e-9)));
      size *= k;
      for (let i = 0; i < widths.length; i++) widths[i] *= k;
      overflowed = true;
    } else if (!fits()) {
      overflowed = true;   // allow / clip：保留原字号，只报溢出
    }

    const dist = o.distribution || 'evenArc';
    const sList = [];
    if (dist === 'evenAngle') {
      /* 极角等分：非整圆时字会偏离弧长等分点（与 evenArc 可见不同）。
       * 字心 = 等分点 ± 各自半宽，保证首字不错位、也不与相邻字重叠 */
      for (let i = 0; i < n; i++) {
        const base = n > 1 ? L * (i / (n - 1)) : L / 2;
        const off = n > 1 ? (i === 0 ? widths[i] / 2 : i === n - 1 ? -widths[i] / 2 : 0) : 0;
        sList.push(base + off);
      }
    } else if (dist === 'justify') {
      /* 首尾贴两端（首字字头贴起点、末字字尾贴终点），中间自适应 */
      const g = n > 1 ? (L - sum(widths)) / (n - 1) : 0;
      let acc = 0;
      for (let i = 0; i < n; i++) { sList.push(acc + widths[i] / 2); acc += widths[i] + g; }
    } else {
      /* evenArc：字距恒等。字心从「首字半宽」起排，字距 g = (L − 总宽 − 字距加成) / (n − 1)；
       * 超长（g < 0）时自动钳到 0，等分重叠时居中排布，保证不会全部塌到端点外 */
      const span = sum(widths) + gap * Math.max(n - 1, 0);
      let g = n > 1 ? (L - span) / (n - 1) : 0;
      let start = 0;
      if (n > 1 && g < 0) { g = 0; start = (L - span) / 2; }
      let acc = start;
      for (let i = 0; i < n; i++) {
        sList.push(acc + widths[i] / 2);
        acc += widths[i] + g + gap;
      }
    }

    const glyphs = [];
    /* 字整体越出路径端点（字心 ± 半宽 超出 [0,L]）即视为越界：
     *  clip → 丢弃；shrink/wrap 且受最低字号限制没缩够 → 也丢弃（保证不出画）；
     *  allow → 全部保留（故意溢出，交给底板裁切或画布裁切） */
    const totalW = sum(widths) + gap * Math.max(n - 1, 0);
    for (let i = 0; i < n; i++) {
      const s = sList[i];
      const out = totalW > L + 1e-9 && (s - widths[i] / 2 < -1e-9 || s + widths[i] / 2 > L + 1e-9);
      if (out && o.overflow !== 'allow') continue;
      /* 与相邻字重叠（字心间距 < 半宽之和）同样丢弃：装不下就不要画出乱叠的字。
       * 仅在受最低字号限制没缩够（仍溢出）时生效，正常 shrink 装下后不会误删 */
      if (totalW > L + 1e-9 && i > 0 && s - sList[i - 1] < (widths[i] + widths[i - 1]) / 2 - 1e-9) continue;
      const pt = sampleAt(pathPts, s);
      if (!pt) continue;
      glyphs.push({
        ch: chars[i], x: pt.x, y: pt.y, s,
        angle: orientationAngle(pathPts, s, o.orientation, o.autoFlip),
        advance: widths[i], fontSize: size,
      });
    }
    return { glyphs, shrunkFontSize: size, overflowed, lines: 1 };
  }

  /* 朝向：返回字形旋转角（弧度），字形基准沿 +x（字头朝 +x）。
   * faceCenter / faceOut 以路径中心（默认 0.5,0.5）为径向基准：
   *   faceOut = 沿「中心 → 该点」方向（朝外），faceCenter = 其反向（朝内），
   *   autoFlip 时上弧（y < 中心）朝内会倒置 → 再翻转 180°，保证阅读方向朝上；
   * tangent = 路径切线方向，autoFlip 时保证不侧向倒置（cos < 0 翻转）。 */
  function orientationAngle(pathPts, s, mode, autoFlip, center) {
    const cx = center ? center[0] : 0.5;
    const cy = center ? center[1] : 0.5;
    const a = sampleAt(pathPts, Math.max(0, s - 1e-4));
    const b = sampleAt(pathPts, s + 1e-4);
    let tx = b.x - a.x, ty = b.y - a.y;
    const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
    const tangent = Math.atan2(ty, tx);
    if (mode === 'tangent') {
      let ang = tangent;
      if (autoFlip && Math.cos(ang) < 0) ang += Math.PI;
      return ang;
    }
    const pt = sampleAt(pathPts, s);
    const radial = Math.atan2(pt.y - cy, pt.x - cx);   // 指离中心
    if (mode === 'faceOut') return radial;
    let inward = radial + Math.PI;
    if (autoFlip && pt.y < cy) inward += Math.PI;      // 上弧朝内会倒置 → 翻转
    return inward;
  }

  NS.textLayout = {
    arcPath, linePath, bezierPath, sampleAt, layoutOnPath, orientationAngle,
    _test: { arcPath, linePath, bezierPath },
  };
})();
