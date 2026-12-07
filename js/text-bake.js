/*!
 * text-bake.js — 文本图层烘焙：把一层文字画成透明位图（fill / stroke / shadow）
 * 依赖：NS.textLayout（布字）、NS.textLayers（锚点解析 + 形状级脏标记）。仅浏览器（Canvas2D）可用。
 *
 * 两级缓存（计划约束 4）：
 *   - 布局级参数（startAngle/endAngle/distribution/letterSpacing/rotation/anchor/overflow/autoShrink…）
 *     只重算布局 layoutOf()（纯几何 + measure，不碰像素）；
 *   - 形状级参数（content/fontSize/font/weight/fill/stroke/shadow/path/layoutMode/lineHeight）
 *     才重光栅化 renderGlyphs()，且只针对该层；
 *   - 若新布局与上一版的字形序列**逐字相同**（量化后），即使参数变了也直接复用旧像素（零光栅化）。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const BASE = 2048;   // 所有长度参数的基准（px@2048）

  /* ---- atlas 域守卫（2026-12-07 v2） ----------------------------------
   * atlas 域恒为画布 0..1。扩域会破坏「位图密度 = atlas 密度」这一前提
   * （见 compositeAtlas 顶部注释），曾导致文字完全不可见。 */
  const UNIT_DOMAIN = { x0: 0, y0: 0, x1: 1, y1: 1 };
  const domains = {
    warned: false,
    isUnit(d) {
      if (!d) return true;
      return Math.abs(d.x0) < 1e-6 && Math.abs(d.y0) < 1e-6 &&
        Math.abs(d.x1 - 1) < 1e-6 && Math.abs(d.y1 - 1) < 1e-6;
    },
    /* 位图密度自检：bm 的边长应与 rect（UV）× res 一致；偏差 > 2% 说明密度链断了 */
    warnedDensity: false,
    checkDensity(bm, rectW, rectH, res) {
      if (this.warnedDensity || !bm || !(res > 0)) return true;
      const err = (actual, expect) => {
        if (!(expect > 0)) return 0;
        return Math.abs(actual - expect) / expect;
      };
      const e = Math.max(err(bm.w, rectW * res), err(bm.h, rectH * res));
      if (e <= 0.02) return true;
      this.warnedDensity = true;
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[文本图集] 位图密度与 atlas 不一致（偏差 ' + (e * 100).toFixed(1) +
          '%）：bm=' + bm.w + 'x' + bm.h + ' 期望≈' +
          Math.round(rectW * res) + 'x' + Math.round(rectH * res) +
          '。这通常意味着 atlas 域被改动或 res 跨档后未重烘。');
      }
      return false;
    },
  };

  /* 按图层参数构建路径采样点（画布 UV 0..1，含弧长 s）
   *  straight：以锚点为中点、宽度 0.8 的直线
   *  arc     ：以锚点为圆心、radius 为半径，startAngle→endAngle（0° = 正上、顺时针）
   *  bezier  ：四点路径，锚点作为中心偏移叠加 */
  function buildPath(layer) {
    const c = NS.textLayers.resolveAnchor(layer.anchor);
    if (layer.layoutMode === 'bezier' && layer.path && layer.path.points && layer.path.points.length >= 2) {
      const pts = layer.path.points.map(p => [c.cx + (p[0] - 0.5), c.cy + (p[1] - 0.5)]);
      return rotatePath(NS.textLayout.bezierPath(pts, 256), c, layer.rotation || 0);
    }
    if (layer.layoutMode === 'straight') {
      return rotatePath(NS.textLayout.linePath(c.cx - 0.4, c.cy, c.cx + 0.4, c.cy, 128), c, layer.rotation || 0);
    }
    /* 弧排：圆心 = 排版中心（anchor），半径 = arcRadius（v2 拆分的独立字段）。
     * v1 曾把 anchor.radius 同时当位置半径与弧半径，导致弧线越过画布；这里只认 arcRadius。 */
    const R = (typeof layer.arcRadius === 'number') ? layer.arcRadius : 0.33;
    const arc = NS.textLayout.arcPath(R, layer.startAngle, layer.endAngle, 256, [c.cx, c.cy]);
    return rotatePath(arc, c, layer.rotation || 0);
  }

  /* 绕锚点旋转整条路径（rotation 为度）；旋转后弧长不变，故 s 保留 */
  function rotatePath(pathPts, c, deg) {
    if (!deg) return pathPts;
    const a = deg * Math.PI / 180;
    const cs = Math.cos(a), sn = Math.sin(a);
    return pathPts.map(p => {
      const dx = p.x - c.cx, dy = p.y - c.cy;
      return { x: c.cx + dx * cs - dy * sn, y: c.cy + dx * sn + dy * cs, s: p.s };
    });
  }

  /* 填充样式：渐变 / 单色（最终材质由着色器 shade 决定，这里只决定「字面遮罩的明暗权重」） */
  function fillStyleFor(ctx, layer, sizePx) {
    const f = layer.fill || {};
    if (f.type === 'gradient' && f.from && f.to) {
      const g = ctx.createLinearGradient(-sizePx * 0.5, 0, sizePx * 0.5, 0);
      g.addColorStop(0, f.from);
      g.addColorStop(1, f.to);
      return g;
    }
    return f.color || '#ffffff';
  }

  /**
   * 布局级计算（不产生像素）：路径采样 → layoutOnPath。
   * **单位铁律**：layoutOnPath 全程在 UV（0..1）里工作——路径长度 s 是 UV、字形位置是 UV，
   * 因此传进去的字号 / 字距 / 最小字号都必须是 UV，measure 的量字宽也必须换算成 UV。
   * （旧实现把 px 的字宽和 UV 的路径长直接比大小 → 字永远「装不下」→ 全部被丢弃 → 画布空白。）
   * @returns { layer, res, pathPts, glyphs, shrunkFontSize, overflowed }
   */
  function layoutOf(layer, res) {
    res = res || 1024;
    /* px@2048 → UV（相对 2048 基准徽章域） */
    const uv = px => (px || 0) / BASE;
    const probe = document.createElement('canvas');
    probe.width = probe.height = 1;
    const pctx = probe.getContext('2d');
    const pathPts = buildPath(layer);
    const layout = NS.textLayout.layoutOnPath(pathPts, layer.content, {
      font: layer.font || 'sans-serif',
      weight: layer.weight || 'normal',
      fontSize: uv(layer.fontSize),
      letterSpacing: uv(layer.letterSpacing),
      distribution: layer.distribution,
      orientation: layer.orientation,
      autoFlip: layer.autoFlip,
      overflow: layer.overflow,
      autoShrink: {
        on: !!(layer.autoShrink && layer.autoShrink.on),
        minFontSize: uv(layer.autoShrink ? layer.autoShrink.minFontSize : 0),
      },
      lineHeight: layer.lineHeight,
      /* 量字宽：用「该层字号换算成位图像素」量，再除以 res 换算回 UV。
       * 直接自己拼字体串，不解析 layoutOnPath 传来的 fontStr（避免单位串味） */
      measure: (ch) => {
        pctx.font = `${layer.weight || 'normal'} ${(layer.fontSize || 0) * res / BASE}px ${layer.font || 'sans-serif'}`;
        return pctx.measureText(ch).width / res;
      },
    });
    return {
      layer, res, pathPts,
      glyphs: layout.glyphs,
      shrunkFontSize: layout.shrunkFontSize,
      overflowed: layout.overflowed,
    };
  }

  function maxAlpha(data) {
    let m = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > m) m = data[i];
    return m;
  }

  /**
   * 把布局结果光栅化成 res×res 透明位图（fill / stroke / shadow）。
   * @returns { pixels, res, coverage, glyphs, shrunkFontSize, overflowed, alphaMax }
   *   pixels 为直通 alpha 的 RGBA（renderer 以 NPM 上传；alphaMax 供着色器把遮罩归一化到 0..1）
   */
  function renderGlyphs(lay, res) {
    res = res || lay.res || 1024;
    const layer = lay.layer;
    const scale = px => (px || 0) * res / BASE;
    const c = document.createElement('canvas');
    c.width = c.height = res;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, res, res);

    /* 阴影：一次设置，作用于下面每个字（stroke / fill 都带） */
    const sh = layer.shadow;
    if (sh && sh.blur > 0) {
      ctx.shadowBlur = scale(sh.blur);
      ctx.shadowColor = sh.color || '#000000';
      ctx.shadowOffsetX = scale(sh.dx);
      ctx.shadowOffsetY = scale(sh.dy);
    }

    for (const g of lay.glyphs) {
      const fontPx = g.fontSize * res;   // g.fontSize 是 UV，绘制时换算成位图像素
      ctx.save();
      ctx.translate(g.x * res, g.y * res);
      ctx.rotate(g.angle);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `${layer.weight || 'normal'} ${fontPx}px ${layer.font || 'sans-serif'}`;
      if (layer.stroke && layer.stroke.width > 0) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = scale(layer.stroke.width);
        ctx.strokeStyle = layer.stroke.color || '#000000';
        ctx.strokeText(g.ch, 0, 0);
      }
      ctx.fillStyle = fillStyleFor(ctx, layer, fontPx);
      ctx.fillText(g.ch, 0, 0);
      ctx.restore();
    }

    const img = ctx.getImageData(0, 0, res, res);
    const d = img.data;
    let coverage = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 8) coverage++;
    return {
      pixels: d,
      res,
      coverage,
      glyphs: lay.glyphs,
      shrunkFontSize: lay.shrunkFontSize,
      overflowed: lay.overflowed,
      alphaMax: maxAlpha(d),
    };
  }

  /**
   * 一次性烘焙（形状级变更）：layoutOf + renderGlyphs。
   */
  function bake(layer, res) {
    res = res || 1024;
    return renderGlyphs(layoutOf(layer, res), res);
  }

  /* 布局签名：字形序列（字符 + 量化位置/角度/字号）——决定「像素是否需要重画」 */
  function glyphSig(glyphs) {
    const q = v => Math.round(v * 2048);
    return (glyphs || []).map(g => `${g.ch}:${q(g.x)},${q(g.y)},${q(g.angle)},${q(g.fontSize)}`).join('|');
  }

  /**
   * 两级缓存入口：在「上一版」基础上算出新版布局，并决定是否需要重光栅化。
   * @param prevLayer 上一次烘焙/布局时的图层（形状级参数比较基准；null 表示强制重画）
   * @param nextLayer 当前图层
   * @param prevOut   上一次输出（含 pixels / glyphs）；null 表示强制重画
   * @param res       位图边长
   * @returns { out, rasterized }  out.pixels 可被直接复用
   */
  function apply(prevLayer, nextLayer, prevOut, res) {
    res = res || 1024;
    const lay = layoutOf(nextLayer, res);
    const sameShape = prevLayer && prevOut && !NS.textLayers.isDirtyShape(prevLayer, nextLayer);
    const sameGlyphs = prevOut && prevOut.pixels && glyphSig(prevOut.glyphs) === glyphSig(lay.glyphs);
    if (sameShape && sameGlyphs) {
      return {
        out: {
          pixels: prevOut.pixels, res: prevOut.res, coverage: prevOut.coverage, alphaMax: prevOut.alphaMax,
          glyphs: lay.glyphs, shrunkFontSize: lay.shrunkFontSize, overflowed: lay.overflowed,
        },
        rasterized: false,
      };
    }
    /* 形状级变化：必然重画；布局级变化但字形位置变了 → 也必须重画（位置写进了像素） */
    return { out: renderGlyphs(lay, res), rasterized: true };
  }

  /* 合成签名：图层的烘焙版本 + 叠放 + 材质 → 决定是否需要重新合成（避免每次 sync 都跑一遍） */
  function atlasSig(list, versionOf) {
    return list.map(l => `${l.id}:${versionOf(l.id)}:${l.z || 0}:${l.material || 0}:${(l.heightOffset || 0).toFixed(3)}`).join('|');
  }

  /**
   * 把所有可见文本层合成到**一张** RGBA 图（着色器只需 1 个 sampler）：
   *   R = 字面遮罩（自下而上 over 合成）  G = 最上层贡献像素的材质槽（0..6）
   *   B = 该层字面高度（0..0.3 → 0..255） A = 有无文本（0/255）
   * 每层材质不同，故材质信息必须随像素一起带出来；合成后仍能按像素选材质槽。
   * @param layers    文本图层数组
   * @param baked     { id → { pixels, res, coverage } }
   * @param res       合成图边长（需与烘焙图一致）
   * @param versionOf 取该层烘焙版本号的回调（缺省用 coverage + alphaMax 近似）
   * @returns { pixels, res, count, sig }
   */
  function composite(layers, baked, res, versionOf) {
    res = res || 1024;
    const ver = versionOf || (id => {
      const b = baked[id];
      return b ? `${b.coverage || 0}:${b.alphaMax || 0}` : '0';
    });
    const list = (layers || [])
      .filter(l => l && l.visible !== false && baked[l.id] && baked[l.id].pixels && baked[l.id].res === res)
      .slice()
      .sort((a, b) => (a.z || 0) - (b.z || 0));
    const out = new Uint8ClampedArray(res * res * 4);
    let count = 0;
    for (const l of list) {
      const src = baked[l.id].pixels;
      const slot = Math.max(0, Math.min(255, Math.round(l.material || 0)));
      /* v2：heightOffset 已是归一化 0..1（旧 v1 的 px/0.3 换算在迁移里做过） */
      const hb = Math.max(0, Math.min(255, Math.round((l.heightOffset || 0) * 255)));
      let touched = false;
      for (let i = 0, n = res * res; i < n; i++) {
        const o = i * 4;
        const sa = src[o + 3];
        if (sa === 0) continue;
        touched = true;
        const sA = sa / 255;
        const dA = out[o] / 255;
        /* src over dst：当前层在上，底层保留 (1 − sA) */
        const nA = sA + dA * (1 - sA);
        out[o] = nA * 255;
        out[o + 1] = slot;    // 材质槽取最上层的贡献
        out[o + 2] = hb;      // 该层字面高度
        out[o + 3] = 255;
      }
      if (touched) count++;
    }
    /* 覆盖像素数：面板展示 + 区分「数据空」与「渲染坏」的第一手信号 */
    let alphaCount = 0;
    for (let i = 0, n = res * res; i < n; i++) if (out[i * 4] > 0) alphaCount++;
    return { pixels: out, res, count, alphaCount, sig: atlasSig(list, ver) };
  }

  /* ==================== v3：框级烘焙 / 合成 ==================== */

  /**
   * 框位图像素尺寸：宽高比 = rect 宽高比，长边不超过 maxSize。
   * @param box      TextBoxV3
   * @param maxSize  预览 512 / 导出 2048
   * @param density  每 UV 的像素数（预览 1024 / 导出 2048）
   */
  function boxSize(box, maxSize, density) {
    const rect = (box && box.rect) || { w: 0.2, h: 0.12 };
    const w = Math.max(1e-6, Number(rect.w) || 0.2);
    const h = Math.max(1e-6, Number(rect.h) || 0.12);
    const maxSide = Math.max(w, h);
    const R = Math.max(2, Math.min(density || 1024, (maxSize || 512) / maxSide));
    return { w: Math.max(2, Math.ceil(w * R)), h: Math.max(2, Math.ceil(h * R)), R };
  }

  /* 框内排版：统一走 text-layout-v4（5 种布局）。
   * fit=text 时把 rect 更新为内容包围盒（以旧中心为锚），保证选中框跟随文字。 */
  function layoutBox(box, ctx, autoFit) {
    const rect = box.rect || { w: 0.2, h: 0.12 };
    const pxFont = box.fontSize || 64;
    const measurePx = (ch, fontPx) => {
      ctx.font = `${box.weight || 'normal'} ${fontPx || pxFont}px ${box.font || 'sans-serif'}`;
      const w = ctx.measureText(ch).width;
      return isFinite(w) && w > 0 ? w : (fontPx || pxFont) * 0.6;
    };
    const lay = NS.textLayoutV4.layoutText(box, measurePx);
    if (autoFit !== false && box.fit === 'fixed' && lay.frame) {
      const bd = lay.bounds || { x: 0, y: 0, w: 0, h: 0 };
      const st = box.stroke || {}, sh = box.shadow || {};
      const extra = Math.ceil((Number(st.width) || 0) / 2 +
        (Number(sh.blur) || 0) / 2 +
        Math.max(Math.abs(Number(sh.dx) || 0), Math.abs(Number(sh.dy) || 0)));
      const outside = bd.x - extra < -0.5 || bd.y - extra < -0.5 ||
        bd.x + bd.w + extra > lay.frame.w + 0.5 || bd.y + bd.h + extra > lay.frame.h + 0.5;
      if (lay.overflowed || outside) {
        /* 固定框也保证完整显示：一旦内容/描边/阴影越界，自动切到框随文字并重排一次 */
        box.fit = 'text';
        return layoutBox(box, ctx, false);
      }
    }
    if (box.fit === 'text' && lay.frame && lay.frame.w > 0 && lay.frame.h > 0) {
      const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
      const w = lay.frame.w / BASE, h = lay.frame.h / BASE;
      box.rect = { x: cx - w / 2, y: cy - h / 2, w, h };
    }
    return {
      glyphs: lay.glyphs, frame: lay.frame,
      shrunkFontSize: (lay.fontPx || pxFont) / BASE,
      overflowed: !!lay.overflowed,
      lines: 1,
    };
  }

  /**
   * 烘焙单个文本框：画到 bw×bh 透明位图，输出 R=A=遮罩，G/B=0。
   * @returns { pixels, w, h, coverage, alphaMax, glyphs, shrunkFontSize, overflowed }
   */
  /* 4x 盒式降采样框位图（预览用：先 2048 超采样，再降到 1024 密度）
   * 同时平均 R（距离）与 A（覆盖），并同步降采样颜色图，保证两图同 res。 */
  function downsampleBitmap(bm, w, h) {
    w = Math.max(2, Math.round(w)); h = Math.max(2, Math.round(h));
    if (w === bm.w && h === bm.h) return bm;
    const out = new Uint8ClampedArray(w * h * 4);
    const srcColor = bm.color && bm.color.pixels;
    const colorOut = srcColor ? new Uint8ClampedArray(w * h * 4) : null;
    const sx = bm.w / w, sy = bm.h / h;
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.ceil((y + 1) * sy));
      for (let x = 0; x < w; x++) {
        const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.ceil((x + 1) * sx));
        let sumR = 0, sumA = 0, sumCr = 0, sumCg = 0, sumCb = 0, n = 0;
        for (let yy = y0; yy < y1; yy++) {
          for (let xx = x0; xx < x1; xx++) {
            const so = (yy * bm.w + xx) * 4;
            sumR += bm.pixels[so];
            sumA += bm.pixels[so + 3];
            if (srcColor) { sumCr += srcColor[so]; sumCg += srcColor[so + 1]; sumCb += srcColor[so + 2]; }
            n++;
          }
        }
        const o = (y * w + x) * 4;
        out[o] = Math.round(sumR / n); out[o + 1] = 0; out[o + 2] = 0;
        out[o + 3] = Math.round(sumA / n);
        if (colorOut) {
          colorOut[o] = Math.round(sumCr / n); colorOut[o + 1] = Math.round(sumCg / n);
          colorOut[o + 2] = Math.round(sumCb / n); colorOut[o + 3] = out[o + 3];
        }
      }
    }
    return Object.assign({}, bm, {
      pixels: out, w, h,
      /* 半宽是像素量：重采样后按宽度比例同步缩放 */
      halfWidthPx: bm.halfWidthPx > 0 ? bm.halfWidthPx * (w / Math.max(1, bm.w)) : bm.halfWidthPx,
      color: colorOut ? { pixels: colorOut, w, h, res: Math.max(w, h) } : bm.color,
    });
  }

  /* 到字面边界的距离（0..1，0=边界）：只用 alpha 掩膜的边界像素做 EDT 站点。
   * 归一化按「像素/UV」与固定 0.05 UV 上限，预览/导出不同 res 下语义一致。 */
  const DIST_MAX_UV = 0.05;
  function distancePixels(pixels, w, h, R) {
    const n = w * h;
    const alphaOf = i => pixels[i * 4 + 3];
    const sites = new Uint8Array(n);
    let count = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (alphaOf(i) <= 127) continue;
        const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
          alphaOf(i - 1) <= 127 || alphaOf(i + 1) <= 127 ||
          alphaOf(i - w) <= 127 || alphaOf(i + w) <= 127;
        if (edge) { sites[i] = 1; count++; }
      }
    }
    const dist = new Float32Array(n);
    if (!count || !NS.sdf || !NS.sdf.edt2d) return null;
    NS.sdf.edt2d(sites, w, h, dist);
    const scale = 1 / Math.max(1e-6, R || 1) / DIST_MAX_UV;
    return { dist, scale };
  }

  /* 距离场 3×3 低通：只平滑 R（法线高度），不碰 alpha 轮廓。
   * 大字号/细笔画时，8bit 距离差分会形成规律网格；低通后再求法线可消除。 */
  function smoothDistanceField(dist, w, h) {
    if (!dist || w < 9 || h < 9) return dist;
    const R = 4;
    const a = new Float32Array(w * h);
    const b = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        let s = 0, n = 0;
        for (let k = -R; k <= R; k++) {
          const xx = x + k;
          if (xx < 0 || xx >= w) continue;
          s += dist[y * w + xx]; n++;
        }
        a[i] = s / n;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        let s = 0, n = 0;
        for (let k = -R; k <= R; k++) {
          const yy = y + k;
          if (yy < 0 || yy >= h) continue;
          s += a[yy * w + x]; n++;
        }
        b[i] = s / n;
      }
    }
    return b;
  }

  /* 轮廓（F3）：把字面像素向外扩 dil 像素写入颜色图。
   * 只在「字面覆盖 alpha ≤ 8」的空像素上画，字面本身（A=255）保持不变 → 纯向外扩，不占字宽。
   * 颜色图 A 三态：0 = 空、128 = 轮廓、255 = 字面（片元 isFace/isOutline 判定）。 */
  function applyOutline(colorPixels, geometry, w, h, box, R) {
    const ol = box && box.outline;
    if (!ol || ol.on !== true) return 0;
    const width = Number(ol.width) || 0;
    if (!(width > 0)) return 0;
    const dil = Math.max(1, Math.round(width * (R || 1024) / BASE));
    const hex = String(ol.color || '#000000').replace('#', '');
    const cr = parseInt(hex.slice(0, 2), 16) || 0;
    const cg = parseInt(hex.slice(2, 4), 16) || 0;
    const cb = parseInt(hex.slice(4, 6), 16) || 0;
    /* 两遍膨胀（水平/垂直），等价于曼哈顿距离 ≤ dil 的圆盘近似，O(n·dil) */
    const src = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) src[i] = geometry[i * 4 + 3] > 8 ? 1 : 0;
    const tmp = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (src[y * w + x]) { tmp[y * w + x] = 1; continue; }
        for (let k = 1; k <= dil; k++) {
          const l = x - k, r = x + k;
          if ((l >= 0 && src[y * w + l]) || (r < w && src[y * w + r])) { tmp[y * w + x] = 1; break; }
        }
      }
    }
    const dst = new Uint8Array(w * h);
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) {
        if (tmp[y * w + x]) { dst[y * w + x] = 1; continue; }
        for (let k = 1; k <= dil; k++) {
          const u = y - k, d = y + k;
          if ((u >= 0 && tmp[u * w + x]) || (d < h && tmp[d * w + x])) { dst[y * w + x] = 1; break; }
        }
      }
    }
    let painted = 0;
    for (let i = 0; i < w * h; i++) {
      if (!dst[i] || src[i]) continue;
      const o = i * 4;
      if (geometry[o + 3] > 8) continue;
      colorPixels[o] = cr; colorPixels[o + 1] = cg; colorPixels[o + 2] = cb; colorPixels[o + 3] = 128;
      painted++;
    }
    return painted;
  }

  /* 笔画半宽（2026-12-03 v2，纯函数，可单测）。
   *
   * 片元的径向渐变用 t = dPx / halfPx，所以必须给出「笔画中心到边界的距离，px」。
   * 取内部像素距离的 P90：不能用 max（少数最粗处的峰值会让整片字发暗），
   * 也不能用均值（细笔画会把它拉到接近 0，整片字发白）。
   *
   * 朝向：edt2d 把 0 当站点，前景像素（alpha>127）设为站点后，
   * 其 dist 即「到最近背景的距离」= 笔画内部距离。
   *
   * @param {(Uint8ClampedArray|Uint8Array)} pixels RGBA（只读 alpha）
   * @returns {number} 半宽像素值；无前景或无 EDT 时返回 0
   */
  function strokeHalfWidth(pixels, w, h) {
    if (!pixels || !(w > 0) || !(h > 0) || !NS.sdf || !NS.sdf.edt2d) return 0;
    const n = w * h;
    let fg = 0;
    for (let i = 0; i < n; i++) if (pixels[i * 4 + 3] > 127) fg++;
    if (!fg || fg === n) return 0;   /* 全空 / 全实心都量不出半宽 */
    const sites = new Uint8Array(n);
    for (let i = 0; i < n; i++) sites[i] = pixels[i * 4 + 3] > 127 ? 0 : 1;
    const inner = new Float32Array(n);
    NS.sdf.edt2d(sites, w, h, inner);
    const vals = [];
    for (let i = 0; i < n; i++) if (sites[i] === 0 && inner[i] > 0) vals.push(inner[i]);
    if (!vals.length) return 0;
    vals.sort((a, b) => a - b);
    return vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.9))];
  }

  function bakeBox(box, maxSize, density) {
    /* 先排版：fit=text 会在这里把 rect 更新为内容包围盒 */
    const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const lay = layoutBox(box, probe);
    const size = boxSize(box, maxSize || 512, density || 1024);
    const bw = size.w, bh = size.h, R = size.R;
    const c = document.createElement('canvas');
    c.width = bw; c.height = bh;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, bw, bh);

    const sx = bw / Math.max(1, lay.frame ? lay.frame.w : 0);
    const sy = bh / Math.max(1, lay.frame ? lay.frame.h : 0);
    const scale = px => (px || 0) * R / BASE;
    const sh = box.shadow;
    if (sh && sh.blur > 0) {
      ctx.shadowBlur = scale(sh.blur);
      ctx.shadowColor = sh.color || '#000000';
      ctx.shadowOffsetX = scale(sh.dx);
      ctx.shadowOffsetY = scale(sh.dy);
    }

    for (const g of lay.glyphs) {
      const fontPx = (g.fontPx || 0) * sx;
      if (!(fontPx > 0.01)) continue;
      ctx.save();
      ctx.translate((g.x || 0) * sx, (g.y || 0) * sy);
      if (g.angle) ctx.rotate(g.angle);
      if (g.skew) ctx.transform(1, 0, Math.tan(g.skew * Math.PI / 180), 1, 0, 0);
      if (g.scaleX != null || g.scaleY != null) ctx.scale(g.scaleX || 1, g.scaleY || 1);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `${box.weight || 'normal'} ${fontPx}px ${box.font || 'sans-serif'}`;
      if (box.stroke && box.stroke.width > 0) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = scale(box.stroke.width);
        ctx.strokeStyle = box.stroke.color || '#000000';
        ctx.strokeText(g.ch, 0, 0);
      }
      ctx.fillStyle = fillStyleFor(ctx, box, fontPx);
      ctx.fillText(g.ch, 0, 0);
      ctx.restore();
    }

    const img = ctx.getImageData(0, 0, bw, bh);
    const d = img.data;
    /* 颜色图：保留 Canvas2D 烘焙的 RGB（fill/gradient/stroke），用于片元基色覆盖。
     * 轮廓（F3）：在字面像素外扩 dil 像素，写入 A=128 + 轮廓色；
     * 字面保持 A=255 —— 片元据此区分「字面走材质 / 轮廓走纯色」，不需要新纹理。 */
    const colorPixels = new Uint8ClampedArray(d);
    applyOutline(colorPixels, d, bw, bh, box, R);
    const distInfo = distancePixels(d, bw, bh, R);
    const smoothDist = distInfo ? smoothDistanceField(distInfo.dist, bw, bh) : null;
    /* 笔画半宽（2026-12-03 v2）：片元的径向渐变用 t = dPx / halfPx。
     * 必须在下面把 R 通道覆写成距离**之前**算 —— strokeHalfWidth 只读 alpha，
     * 但提前取能让依赖关系一眼可见。 */
    const halfWidthPx = strokeHalfWidth(d, bw, bh);
    let coverage = 0, alphaMax = 0;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3];
      let r = a;
      if (distInfo) {
        const px = (i >> 2);
        const dv = Math.min(smoothDist[px], distInfo.dist[px]);
        const norm = Number.isFinite(dv) ? Math.min(1, dv * distInfo.scale) : 1;
        r = Math.round(norm * 255);
      }
      d[i] = r; d[i + 1] = 0; d[i + 2] = 0;   // R=距离；G/B 由合成阶段按框常量写
      if (a > 8) coverage++;
      if (a > alphaMax) alphaMax = a;
    }
    return {
      pixels: d, w: bw, h: bh, R,
      color: { pixels: colorPixels, w: bw, h: bh, res: Math.max(bw, bh) },
      colorSig: JSON.stringify([box.fill, box.stroke, box.shadow]),
      coverage, alphaMax,
      /* 笔画半宽（px@本框位图）：渐变 t = dPx / halfWidthPx 的归一化分母。
       * downscale 时按比例缩放（见 downsampleBitmap），避免 P90 因重采样漂移。 */
      halfWidthPx,
      glyphs: lay.glyphs,
      shrunkFontSize: lay.shrunkFontSize,
      overflowed: lay.overflowed,
    };
  }

  /* 双线性采样框位图的 alpha（只在 bbox 内调用） */
  function sampleAlpha(bm, u, v) {
    const w = bm.w, h = bm.h;
    if (!w || !h) return 0;
    const x = Math.min(w - 1, Math.max(0, u * (w - 1)));
    const y = Math.min(h - 1, Math.max(0, v * (h - 1)));
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
    const fx = x - x0, fy = y - y0;
    const p = bm.pixels;
    const A = (xx, yy) => p[(yy * w + xx) * 4 + 3];
    const top = A(x0, y0) * (1 - fx) + A(x1, y0) * fx;
    const bot = A(x0, y1) * (1 - fx) + A(x1, y1) * fx;
    return top * (1 - fy) + bot * fy;
  }

  /**
   * 把所有可见层/框合成到一张 res×res RGBA：
   *   R = 自下而上 over 的遮罩，G = 最上层贡献像素的材质槽，B = heightOffset，A = 有无。
   *
   * ★ atlas 域恒为画布 0..1（2026-12-07 v2，**已回退扩域能力**）。
   *
   * 为什么不能再扩域（重要教训）：
   *   `boxSize()` 的烘焙密度是 `R = maxSize / maxSide`，只与**框自身尺寸**有关，
   *   与 atlas 的 res 没有绑定关系。本函数把位图按「框内 UV → 画布 UV → atlas 像素」
   *   的 1:1 映射写入（`bx * res`），成立的前提正是 **atlas 域 ≡ 画布 0..1**。
   *   一旦域扩张（dw ≠ 1），位图会按错误密度写进 atlas —— 字形塌缩、错位、甚至完全看不见。
   *
   *   若今后确实需要「文字远离画布仍可见」，正确做法是让 bakeBox 的密度与域同步
   *   （方案 B），而不是只改这里的坐标基。
   *
   * @param opts { excludeBoxId, onlyLayerId, ghost, editScope, activeLayerId, buffer }
   *   `opts.domain` 仅为向后兼容保留：任何非单位域都会被忽略并告警一次。
   */
  function compositeAtlas(layers, boxBaked, res, opts) {
    res = res || 1024;
    opts = opts || {};
    /* 只接受单位域；非单位值忽略（防旧调用方悄悄把 atlas 写歪） */
    if (opts.domain && !domains.isUnit(opts.domain) && !domains.warned) {
      domains.warned = true;
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[文本图集] 已忽略非单位域：atlas 域恒为画布 0..1（扩域会破坏位图密度，见 compositeAtlas 注释）');
      }
    }
    const need = res * res * 4;
    const out = (opts.buffer && opts.buffer.length === need)
      ? opts.buffer
      : new Uint8ClampedArray(need);
    if (opts.buffer) out.fill(0);
    const ex = opts.exclude || (opts.excludeBoxId ? { boxId: opts.excludeBoxId } : null);
    const list = [];
    for (const l of (layers || [])) {
      if (!l || l.visible === false) continue;
      for (const b of (l.boxes || [])) {
        if (!b || b.visible === false) continue;
        if (ex && b.id === ex.boxId && (!ex.layerId || l.id === ex.layerId)) continue;
        if (opts.onlyLayerId && l.id !== opts.onlyLayerId) continue;
        list.push({ l, b });
      }
    }
    list.sort((x, y) => ((x.l.z || 0) - (y.l.z || 0)) || ((x.b.z || 0) - (y.b.z || 0)));

    const touched = new Set();
    let alphaCount = 0;
    /* 小端下用 32 位一次写 RGBA，比四次 Uint8ClampedArray 写快约 30–40% */
    const le = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
    const out32 = le ? new Uint32Array(out.buffer) : null;
    /* 颜色图按需分配：只有任一层带 color 时才创建（旧位图/测试无颜色时保持 null） */
    let colorOut = null, color32 = null;
    if (list.some(({ l, b }) => {
      const bm = boxBaked && (boxBaked[l.id + ':' + b.id] || boxBaked[b.id]);
      return bm && bm.color && bm.color.pixels;
    })) {
      colorOut = new Uint8ClampedArray(need);
      color32 = le ? new Uint32Array(colorOut.buffer) : null;
    }
    /* 材质索引图（2026-12-03 v2）：R = 该像素的材质索引（0..6），255 = 无材质。
     * 材质是按**框**指定的，而 uTextTex 是整张合成图 —— 片元必须逐像素知道
     * 该查哪套特征色。A 通道的 4 位槽位不够用（只到 16，且与「有内容」标志共用）。
     * 恒分配（即使全场无材质也填满 255）：片元只有一条采样路径，
     * 「没有材质」用哨兵表达，不用再判断某张纹理在不在。 */
    const matOut = new Uint8ClampedArray(need);
    const mat32 = le ? new Uint32Array(matOut.buffer) : null;
    if (mat32) mat32.fill(0xffffffff);   /* 默认 255 = 无材质 */
    else for (let i = 0; i < need; i += 4) { matOut[i] = 255; matOut[i + 1] = 255; matOut[i + 2] = 255; matOut[i + 3] = 255; }
    for (const { l, b } of list) {
      const bm = boxBaked && (boxBaked[l.id + ':' + b.id] || boxBaked[b.id]);
      if (!bm || !bm.pixels) continue;
      const rect = b.rect || { x: 0, y: 0, w: 0, h: 0 };
      const w = rect.w, h = rect.h;
      if (!(w > 0) || !(h > 0)) continue;
      const cx = rect.x + w / 2, cy = rect.y + h / 2;
      const rad = (b.rotation || 0) * Math.PI / 180;
      const cs = Math.cos(rad), sn = Math.sin(rad);
      const hx = (Math.abs(cs) * w + Math.abs(sn) * h) / 2;
      const hy = (Math.abs(sn) * w + Math.abs(cs) * h) / 2;
      /* 提前剔除：框的 AABB 与 atlas 域无交集时跳过。
       * 真正的像素写入仍由下面的 px/py 判定。 */
      if (cx + hx < 0 || cx - hx > 1 || cy + hy < 0 || cy - hy > 1) continue;
      /* 位图密度自检（2026-12-07 v2）：bm 边长应与 rect(UV)×res 一致。
       * 偏差 > 2% 说明密度链断了（域被改 / res 跨档后未重烘），只告警一次、不改变渲染。 */
      {
        const bmChk = boxBaked && (boxBaked[l.id + ':' + b.id] || boxBaked[b.id]);
        if (bmChk && bmChk.pixels) domains.checkDensity(bmChk, w, h, res);
      }
      /* 超大框保护（方案 Q7）：面积超过 DEFAULTS.maxAreaRatio 个画布时跳过，
       * 避免单个框把 res² 的 atlas 写满（性能预算 R1）。 */
      const maxArea = (NS.textExtent && NS.textExtent.DEFAULTS.maxAreaRatio) || 4;
      if (w * h > maxArea) {
        if (!opts._bigSkipped) opts._bigSkipped = [];
        opts._bigSkipped.push(b.id);
        continue;
      }
      /* 槽位 0..15（A 的 bit3..bit6）；超过 15 会让 bit7 的"有内容"标志与槽位重叠 */
      const slot = Math.round(Math.max(0, Math.min(15, b.material || 0)));
      /* 该框的材质索引（v2）：未知/无 matId → 255（片元据此走纯色分支）。 */
      let matIdx = 255;
      if (matOut && b.matId) {
        const i = NS.textMaterials ? NS.textMaterials.indexOf(b.matId) : -1;
        if (i >= 0) matIdx = i;
      }
      /* 像素里存的是 0..1 的归一化值：片元用 floor(r*255+0.5) 还原索引。
       * 索引 255（无材质）恰好映射到 r=1.0，与哨兵一致。 */
      const matByte = matIdx;
      /* 高度偏移（b.heightOffset）不再进 atlas：B 通道已被距离占用，
       * WebGL1 没有 HALF_FLOAT 也没有第二个 free 通道。高度由 uniform 近似（见 textHeightAt）。 */
      let sa0 = (l.opacity == null ? 1 : Math.max(0, Math.min(1, l.opacity)));
      if (opts.ghost && opts.editScope === 'layer' && opts.activeLayerId &&
          l.id !== opts.activeLayerId) sa0 *= 0.35;

      let wrote = false;
      const P = bm.pixels, C = bm.color && bm.color.pixels, bw = bm.w, bh = bm.h;
      /* 源位图像素密度 = atlas 密度（bakeBox 的 density 与 atlas res 对齐），
       * 用源→目标的 1:1 正向映射，避免逐目标像素求逆+双线性。 */
      for (let sy = 0; sy < bh; sy++) {
        const dv = ((sy + 0.5) / bh - 0.5) * h;
        for (let sx = 0; sx < bw; sx++) {
          const so = (sy * bw + sx) * 4;
          const a = P[so + 3];
          if (a <= 1) continue;
          const du = ((sx + 0.5) / bw - 0.5) * w;
          const bx = cx + cs * du - sn * dv;
          const by = cy + sn * du + cs * dv;
          /* atlas 域 ≡ 画布 0..1：画布 UV × res 即像素坐标。
           * 不要在这里引入域偏移（曾导致位图按错误密度写入 → 文字完全不可见）。 */
          const px = (bx * res) | 0;
          const py = (by * res) | 0;
          if (px < 0 || py < 0 || px >= res || py >= res) continue;
          const sa = a / 255 * sa0;
          const idx = py * res + px;
          /* Atlas 通道语义（2026-12-03 重定义，与片元 textDistAt/textCoverAt/textSlotAt 成对）：
           *
           *   R = 255                         PMA 安全占位（不承载语义）
           *   G = cov                         覆盖度（Canvas2D alpha，含抗锯齿）
           *   B = dist8                       到字面边界的归一化距离低 8 位（0..255）
           *   A = 0x80 | (slot << 3)          有内容标志 + 材质槽位 0..15
           *
           * 历史教训（为什么 RGB 不能有 0）：uTextTex 用 LINEAR 过滤，PixiJS 上传会按 alpha 预乘，
           * RGB 里只要出现 0，PMA 之后片元读到的就是 0。故 R 恒填 255；B/G 承载真实数据。
           *
           * 为什么 A 不再夹带距离高 3 位：旧布局 `0x80 | slot<<3 | (d8 & 7)` 会让槽位被低 3 位污染
           * （槽位被多算 1），且 3 位只能表达 0..7 —— 新增的「木制」槽 9 会直接失效。
           * B 通道已给满 8 位（256 级），足够边带计算，高 3 位让位给槽位（0..15）。 */
          if (out32) {
            const d8 = P[so] & 0xff;          /* R = 距离（0..255） */
            const cov = P[so + 3] & 0xff;     /* A = 覆盖度（Canvas2D alpha，含抗锯齿） */
            /* 小端 u32 布局：字节0=R=0xFF，字节1=G=cov，字节2=B=dist8，字节3=A。
             * 故常量 = 0x0000FF（只置 R 字节）+ cov<<8（G）+ dist8<<16（B）。 */
            out32[idx] = 0x000000ff | (cov << 8) | (d8 << 16) | ((0x80 | (slot << 3)) << 24);
            alphaCount++;   /* 有效像素计数（覆盖度在 G，A 已被槽位/标志占用） */
            if (colorOut) {
              /* 小端：字节 0,1,2,3 = R,G,B,A。out32 的低字节是第一个字节，
               * 所以必须是 (A<<24)|(B<<16)|(G<<8)|R —— 写反会让红蓝互换（金色变蓝紫）。 */
              if (C) color32[idx] = (255 << 24) | (C[so + 2] << 16) | (C[so + 1] << 8) | C[so];
              else color32[idx] = 0;
            }
            /* 材质索引图：四字节都填同一索引，片元只读 R。
             * 填满 A=255 是为了纹理上传时的 PMA 不被压暗。 */
            if (mat32) mat32[idx] = (0xff << 24) | (matByte << 16) | (matByte << 8) | matByte;
          } else {
            const o = idx * 4;
            if (out[o + 3] === 0) alphaCount++;
            out[o] = 255; out[o + 1] = P[so + 3] & 0xff; out[o + 2] = P[so] & 0xff;  /* R=255 · G=覆盖度 · B=距离 */
            out[o + 3] = 0x80 | (slot << 3);                                     /* 与 u32 分支逐位同义 */
            if (colorOut) {
              if (C) {
                colorOut[o] = C[so]; colorOut[o + 1] = C[so + 1]; colorOut[o + 2] = C[so + 2]; colorOut[o + 3] = 255;
              } else { colorOut[o] = 0; colorOut[o + 1] = 0; colorOut[o + 2] = 0; colorOut[o + 3] = 0; }
            }
            if (matOut) { matOut[o] = matByte; matOut[o + 1] = matByte; matOut[o + 2] = matByte; matOut[o + 3] = 255; }
          }
          wrote = true;
        }
      }
      if (wrote) touched.add(l.id);
    }

    const sig = (ex ? 'x:' + (ex.layerId || '') + ':' + ex.boxId + '|' : '') +
      (opts.onlyLayerId ? 'o:' + opts.onlyLayerId + '|' : '') + 'r:' + res + '|' +
      (layers || []).map(l => `${l.id}:${l.visible !== false}:${l.opacity == null ? 1 : l.opacity}:${l.z || 0}:` +
      (l.boxes || []).map(b => `${b.id}:${b.z || 0}:${b.visible !== false}:${b.material || 0}:${b.matId || ''}:${b.heightOffset == null ? 0.2 : b.heightOffset}:${b.rotation || 0}:${b.rect && b.rect.x},${b.rect && b.rect.y},${b.rect && b.rect.w},${b.rect && b.rect.h}:${bmVer(boxBaked, l.id, b.id)}`).join(',')).join('|');
    return {
      pixels: out, res, count: touched.size, alphaCount, sig,
      color: colorOut ? { pixels: colorOut, res } : null,
      matId: { pixels: matOut, res },
      /* 因「面积 > maxAreaRatio」被跳过的框 id（调用方用于 toast 提示） */
      bigSkipped: opts._bigSkipped || [],
    };
  }

  function bmVer(boxBaked, layerId, id) {
    const bm = boxBaked && (boxBaked[layerId + ':' + id] || boxBaked[id]);
    return bm ? (bm.coverage || 0) + ':' + (bm.alphaMax || 0) + ':' + (bm.version || 0) + ':' + (bm.colorSig || '') : '0';
  }

  NS.textBake = {
    bake, layoutOf, renderGlyphs, apply, buildPath, glyphSig, composite, atlasSig,
    boxSize, bakeBox, downsampleBitmap, compositeAtlas, layoutBox, sampleAlpha,
    strokeHalfWidth,
    _test: { buildPath, rotatePath, glyphSig, BASE, atlasSig, boxSize, sampleAlpha },
  };
})();
