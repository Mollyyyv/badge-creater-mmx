/*!
 * main.js — 应用主控
 * 职责：全局状态、控件事件路由（applyParam）、SVG 装载（parse + contours）、
 *       SDF 重建（带竞态令牌的异步任务）、uniform 同步、导出调度、启动引导
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /* ================= 默认状态 ================= */

  function defaultState() {
    return {
      mat: { ...NS.materials.PRESETS.gold, key: 'gold' },
      tex: { type: 1, scope: 0, density: 10, depth: 2.2, blur: 0.35, angle: 30, falloff: 0.7 },
      layers: {
        chamferWidth: 24, chamferHeight: 22, chamferFalloff: 0.35,
        reliefHeight: 14, reliefSoft: 55, baseHeight: 8, depthScale: 1.2,
      },
      light: { px: -0.35, py: -0.35, intensity: 1.4, color: [1, 1, 1], ambient: 0.4, fill: 0.5 },
      previewRes: 1024,
      exportRes: 2048,
      debug: false,
      /* 渲染模式：auto 按内容检测（含填充→solid，纯描边→stroke），
       * 切换触发几何重建 + 防抖全量重算（文档 3.2.2 / 3.3.3） */
      renderMode: 'auto',
      effectiveMode: null,
      parsed: null,
      geom: null,
      sdf: null,
      svgName: '',
      svgText: '',
      /* 素材来源：local-upload（本地/内置） | ai-generate（AI 文生图），随快照溯源 */
      svgSource: 'local-upload',
      exporting: false,
      /* 底座图层（默认关闭，右侧面板操作）：形状/尺寸/边框材质/底色/独立位置；
       * fillColor 为 0..1（与 light.color 同约定，ui 的 rgbToHex/hexToRgb01 直接复用） */
      /* 底板层：形状/边框宽度是几何参数（重建 SDF），大小/位置/旋转是图层变换（零重建） */
      base: {
        enabled: false,
        shape: 'circle',
        borderWidth: 28,
        borderMaterial: 'gold',
        fillColor: [0.5, 0.38, 0.84],
      },
      baseSdf: null,
      /* 图案裁切基准（底座启用且可见时生效）：
       * 'solid' = 按底座外侧（默认，与改动前一致）/ 'inner' = 按边框里侧 / 'none' = 不裁切 */
      clipMode: 'solid',
      /* 图层独立变换（双 Pass 架构：各自 sprite 的 UV 变换，零 SDF 重算）
       * x/y 以 px@2048 为基准（正 = 内容向右/下移动），rotation 单位为度 */
      patternTransform: { x: 0, y: 0, scale: 1, rotation: 0 },
      baseTransform: { x: 0, y: 0, scale: 1.2, rotation: 0 },
      /* 图层操作模式：pattern = 图案层，base = 底板层，group = 整体 */
      layerMode: 'pattern',
      patternVisible: true,
      baseVisible: true,
      /* 线稿预览（关闭光照，只看轮廓/平涂） */
      unlit: false,
      /* 文本图层总显隐（顶部工具栏「文本」复选框；单层可见性在层内 visible） */
      textVisible: true,
      /* 图层调试视图（底座面板）：0 = 正常合成，1 = 只底色，2 = 只底座边框，3 = 只图案 */
      baseDebug: 0,
      /* 区域填色：region = 换图时构建的封闭区域图（固定 1024² 内容取景，与底座无关）；
       * fill.fills = 区域 id → #rrggbb，fill.on = 填色贴图已上传（着色器开关） */
      region: null,
      fill: { tool: 'off', color: '#C0392B', fills: {}, on: false, history: [] },
      svgSig: '',
      /* 线稿材质增强：按 SDF 统计的墨线典型半宽自动判定线稿；
       * boost = 增强强度（同时缩放高度收敛/宽化高光/金属补光），relief = 线条立体感 */
      lineArt: { enabled: true, boost: 1, relief: 0.35 },
      /* 区域编辑：regionGraph = regionize.build 输出（彩色区域图，与 regionFill 的空白区填色并存）；
       * selection = 选中集 + 悬浮 id；regionHistory = 区域编辑撤销栈 */
      regionGraph: null,
      selection: { ids: new Set(), hover: 0 },
      regionHistory: [],
      regionRedo: [],
      /* 文本图层（独立第三类图层，与图案/底板平级）：
       * textLayers = NS.textLayers 图层数组；textSelection = 当前编辑层 id；
       * textBaked = { id → { pixels, res, coverage, alphaMax, glyphs } } 形状级烘焙缓存 */
      textLayers: [],
      textSelection: null,
      textBaked: {},        /* id → { pixels, res, coverage, alphaMax, glyphs }（像素缓存） */
      textPrevLayer: {},    /* id → 上次布局所用的图层快照（形状级比较基准） */
      textBakeVersion: {}, /* id → 每次重光栅化 +1（合成图签名，避免重复合成/重传） */
      textAtlas: null,     /* 合成图 { pixels, res, count, sig }（单张纹理的数据源） */
      textCommitMessage: '', /* 最近一次内容提交的可读提示（面板状态行常驻显示） */
      shaderTextSlots: [],  /* 当前参与显示的层（按 z 升序，最多 6 层） */
    };
  }

  let state = defaultState();

  /* ================= 快照（方案存档） ================= */

  const SNAPSHOT_KEY = 'badge.snapshots';
  let snapshots = loadSnapshots();

  function loadSnapshots() {
    try { return JSON.parse(localStorage.getItem(SNAPSHOT_KEY)) || []; } catch (e) { return []; }
  }
  function saveSnapshots() {
    try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshots)); } catch (e) { /* 忽略 */ }
  }

  /* 抓取全部 UI 参数（不含 SVG 原图与派生数据），供快照保存 */
  function captureParams() {
    return {
      mat: {
        key: state.mat.key,
        specular: state.mat.specular, metallic: state.mat.metallic,
        roughness: state.mat.roughness, shininess: state.mat.shininess,
      },
      tex: { ...state.tex },
      layers: { ...state.layers },
      light: {
        px: state.light.px, py: state.light.py, intensity: state.light.intensity,
        color: [...state.light.color], ambient: state.light.ambient, fill: state.light.fill,
      },
      base: {
        enabled: state.base.enabled, shape: state.base.shape,
        borderWidth: state.base.borderWidth,
        borderMaterial: state.base.borderMaterial,
        fillColor: [...state.base.fillColor],
      },
      patternTransform: { ...state.patternTransform },
      baseTransform: { ...state.baseTransform },
      layerMode: state.layerMode,
      patternVisible: state.patternVisible,
      baseVisible: state.baseVisible,
      unlit: state.unlit,
      baseDebug: state.baseDebug,
      clipMode: state.clipMode,
      /* 区域填色：区域 id 与图案强绑定，恢复时用 svgSig 校验是否同一份图案 */
      fill: {
        color: state.fill.color,
        fills: { ...state.fill.fills },
        svgSig: state.svgSig,
      },
      /* 区域编辑：只序列化可编辑 regions 数组（不含 ids Int32Array） */
      regions: state.regionGraph ? state.regionGraph.regions.map(r => ({ ...r })) : null,
      lineArt: { ...state.lineArt },
      renderMode: state.renderMode,
      source: state.svgSource || 'local-upload',
      /* 文本图层：JSON 1:1 保存（未知字段原样保留），恢复后按层重烘 */
      textLayers: NS.textLayers.serialize(state.textLayers),
      textVisible: state.textVisible !== false,
    };
  }

  /* 把快照参数覆盖回当前状态（含材质细调、底座、图案层、光源），并触发重渲染 */
  function applySnapshotParams(p) {
    if (!p) return;
    state.mat = { ...(NS.materials.PRESETS[p.mat.key] || NS.materials.PRESETS.gold), key: p.mat.key };
    if (p.mat.specular != null) state.mat.specular = p.mat.specular;
    if (p.mat.metallic != null) state.mat.metallic = p.mat.metallic;
    if (p.mat.roughness != null) state.mat.roughness = p.mat.roughness;
    if (p.mat.shininess != null) state.mat.shininess = p.mat.shininess;

    if (p.tex) state.tex = { ...p.tex };
    if (p.layers) state.layers = { ...p.layers };

    if (p.light) {
      if (p.light.px != null) state.light.px = p.light.px;
      if (p.light.py != null) state.light.py = p.light.py;
      if (p.light.intensity != null) state.light.intensity = p.light.intensity;
      if (p.light.color) state.light.color = [...p.light.color];
      if (p.light.ambient != null) state.light.ambient = p.light.ambient;
      if (p.light.fill != null) state.light.fill = p.light.fill;
    }

    if (p.base) {
      state.base = {
        enabled: !!p.base.enabled,
        shape: p.base.shape || 'circle',
        borderWidth: p.base.borderWidth != null ? p.base.borderWidth : state.base.borderWidth,
        borderMaterial: p.base.borderMaterial || 'gold',
        fillColor: p.base.fillColor ? [...p.base.fillColor] : state.base.fillColor,
      };
    }
    /* 图层变换：新快照直接恢复；旧快照（shapeOffset/shapeScale、base.radiusScale/offset）
     * 按新语义迁移（位移符号翻转：旧版正值 = 内容左移） */
    if (p.patternTransform) {
      state.patternTransform = { ...state.patternTransform, ...p.patternTransform };
    } else {
      state.patternTransform = {
        x: p.shapeOffset ? -p.shapeOffset[0] : 0,
        y: p.shapeOffset ? -p.shapeOffset[1] : 0,
        scale: p.shapeScale != null ? p.shapeScale : 1,
        rotation: 0,
      };
    }
    if (p.baseTransform) {
      state.baseTransform = { ...state.baseTransform, ...p.baseTransform };
    } else if (p.base) {
      state.baseTransform = {
        x: p.base.offset ? -p.base.offset[0] : 0,
        y: p.base.offset ? -p.base.offset[1] : 0,
        scale: p.base.radiusScale != null ? p.base.radiusScale : 1.2,
        rotation: 0,
      };
    }
    if (p.layerMode) state.layerMode = p.layerMode;
    if (p.patternVisible != null) state.patternVisible = !!p.patternVisible;
    if (p.baseVisible != null) state.baseVisible = !!p.baseVisible;
    if (p.unlit != null) state.unlit = !!p.unlit;
    if (p.baseDebug != null) state.baseDebug = p.baseDebug;
    state.clipMode = (p.clipMode === 'inner' || p.clipMode === 'none') ? p.clipMode : 'solid';
    if (p.lineArt) state.lineArt = { ...state.lineArt, ...p.lineArt };

    /* 区域填色：仅当快照与当前图案一致时恢复（区域 id 与图案强绑定，错位会串色） */
    if (p.fill && p.fill.svgSig && state.region && p.fill.svgSig === state.svgSig) {
      state.fill.fills = { ...(p.fill.fills || {}) };
      state.fill.history = [];
      if (p.fill.color) state.fill.color = p.fill.color;
      applyPaint();
    }

    /* 区域编辑：仅当快照与当前图案一致时，按 region id 对齐恢复可编辑字段（本任务只恢复 state） */
    if (p.regions && p.regions.length && state.regionGraph && p.fill && p.fill.svgSig === state.svgSig) {
      try {
        for (const saved of p.regions) {
          const r = state.regionGraph.regions[saved.id - 1];
          if (r) {
            r.name = saved.name; r.colorOverride = saved.colorOverride; r.material = saved.material;
            r.heightOffset = saved.heightOffset; r.visible = saved.visible; r.locked = saved.locked; r.z = saved.z;
          }
        }
        state.regionHistory = [];
        state.regionRedo = [];
        applyRegionTextures();
      } catch (err) {
        console.warn('[快照恢复] 区域字段恢复失败：', err);
      }
    }

    /* 文本图层：快照里有的按 1:1 恢复（缺省字段用默认层补齐），然后逐层重烘 */
    if (Array.isArray(p.textLayers)) {
      state.textLayers = NS.textLayers.deserialize(p.textLayers);
      state.textVisible = p.textVisible !== false;
      state.textBaked = {};
      state.textPrevLayer = {};
      state.textBakeVersion = {};
      state.textAtlas = null;
      state.textSelection = state.textLayers.length ? state.textLayers[state.textLayers.length - 1].id : null;
      for (const l of state.textLayers) refreshTextLayer(l.id, true);
      syncTextPass();
    }

    /* 渲染模式可能改变几何提取路径，需重建 geom（失败则回退） */
    if (p.renderMode && p.renderMode !== state.renderMode && state.parsed) {
      const prevMode = state.renderMode;
      state.renderMode = p.renderMode;
      const geom = buildGeom(state.parsed, svgDim(state.parsed));
      if (geom) {
        state.geom = geom;
        NS.ui.setFileInfo(state.svgName, state.parsed, geom);
      } else {
        state.renderMode = prevMode;
        const geom2 = buildGeom(state.parsed, svgDim(state.parsed));
        if (geom2) state.geom = geom2;
      }
    }

    NS.ui.resetAll();
    rebuildSdf();
  }

  function refreshSnapshotUi(selectedId) {
    NS.ui.renderSnapshots(snapshots, selectedId);
    const sel = snapshots.find(s => s.id === selectedId);
    NS.ui.renderSnapshotDetail(sel, state);
  }

  /* ================= uniform 同步 ================= */

  function sync() {
    /* 双 Pass：两套 filter 的 uniform 用同一份 state 同步（uPass 在建 Filter 时固定） */
    NS.shader.syncUniforms(NS.renderer.uniforms, state, state.sdf, { base: state.baseSdf });
    NS.shader.syncUniforms(NS.renderer.baseUniforms, state, state.sdf, { base: state.baseSdf });
    /* 文本 Pass：同源同步（纹理由 syncTextPass 绑定；这里只刷标量与相机） */
    const tu = NS.renderer.textUniforms;
    NS.shader.syncUniforms(tu, state, state.sdf || NS.baseSdf.blankShape(64), { base: state.baseSdf });
    NS.shader.syncTextLayers(tu, state.textLayers, state.textBaked);
    if (NS.renderer.setTextVisible) NS.renderer.setTextVisible(state.textVisible !== false);

    /* 图层显隐 + 图层调试视图：只底色/只边框时隐藏图案，只图案时隐藏底板并取消裁切 */
    const dbg = state.baseDebug || 0;
    let pv = state.patternVisible;
    let bv = state.baseVisible && state.base.enabled;
    if (dbg === 3) bv = false;
    else if (dbg === 1 || dbg === 2) pv = false;
    NS.renderer.setLayerVisibility(pv, bv);
  }

  /* ================= 文本图层（独立第三类图层，uPass = 2） ================= */

  const TEXT_MAX = 6;            // 文本图层数量上限（合成图只有一个 sampler，层数由合成容量约束）
  const TEXT_BAKE_RES = 1024;    // 单层烘焙位图分辨率（覆盖 UV 0..1 全域）
  const textStatsCount = { bake: {}, layout: {} };  // 诊断：每层重光栅化 / 重布局次数

  function findTextLayer(id) {
    return state.textLayers.find(x => x.id === id) || null;
  }

  function nextTextId() {
    let k = 1;
    while (findTextLayer('t' + k)) k++;
    return 't' + k;
  }

  /* 把文本层栈同步到文本 Pass：CPU 合成一张 RGBA（R=遮罩/G=材质槽/B=高度/A=有无）
   * → 单张纹理 + uTextOn。合成结果按签名缓存，布局级改动也会因签名变化而重合成。
   * 若合成图的像素数组与上次是同一个（签名未变），直接复用纹理，零上传。 */
  function syncTextPass() {
    if (!NS.renderer || !NS.renderer.textUniforms) return;
    const u = NS.renderer.textUniforms;
    const slots = NS.shader.syncTextLayers(u, state.textLayers, state.textBaked);
    state.shaderTextSlots = slots;
    if (!slots.length) {
      state.textAtlas = null;
      NS.renderer.setTextTexture(null);
      return;
    }
    const out = NS.textBake.composite(state.textLayers, state.textBaked, TEXT_BAKE_RES, id => state.textBakeVersion[id] || 0);
    const prev = state.textAtlas;
    if (prev && prev.sig === out.sig && prev.pixels === out.pixels) {
      NS.renderer.setTextTexture(prev);   // 同一份数据：纹理对象不变，跳过重传
      return;
    }
    state.textAtlas = out;
    NS.renderer.setTextTexture(out);
  }

  /* 两级缓存核心（约束 4）：只重算该层；
   *  - 布局级参数：layoutOf（纯几何 + measure，≤2ms），字形集合不变则复用旧像素；
   *  - 形状级参数：isDirtyShape 判定 → 只重光栅化该层。
   * force = true 时无条件重光栅化（新建 / 需要刷新像素的场合）。 */
  function refreshTextLayer(id, force) {
    const l = findTextLayer(id);
    if (!l) return null;
    const prevOut = state.textBaked[id] || null;
    const prevLayer = state.textPrevLayer[id] || null;
    try {
      const res = force
        ? { out: NS.textBake.bake(l, TEXT_BAKE_RES), rasterized: true }
        : NS.textBake.apply(prevLayer, l, prevOut, TEXT_BAKE_RES);
      state.textBaked[id] = res.out;
      state.textPrevLayer[id] = JSON.parse(JSON.stringify(l));
      textStatsCount.layout[id] = (textStatsCount.layout[id] || 0) + 1;
      if (res.rasterized) {
        textStatsCount.bake[id] = (textStatsCount.bake[id] || 0) + 1;
        state.textBakeVersion[id] = (state.textBakeVersion[id] || 0) + 1;
        state.textAtlas = null;   // 像素变了 → 合成图必须重算
      }
      return res.out;
    } catch (err) {
      console.warn('[文本图层] 烘焙失败：', err);
      NS.ui.toast('文本烘焙失败：' + err.message, true);
      return prevOut;
    }
  }

  /* 诊断信息（验收 2：改 A 层时 B/C 的 bake 计数不变） */
  function textStats() {
    return { bake: { ...textStatsCount.bake }, layout: { ...textStatsCount.layout } };
  }

  function addTextLayer(preset) {
    if (state.textLayers.length >= TEXT_MAX) {
      NS.ui.toast('文本图层最多 ' + TEXT_MAX + ' 层（着色器槽位上限）', 'warn');
      return null;
    }
    const id = nextTextId();
    const layer = preset
      ? Object.assign(NS.textLayers.deserialize([preset])[0], { id })
      : NS.textLayers.defaultLayer(id);
    layer.z = 10 + state.textLayers.length;
    NS.textLayers.clampLayer(layer);   // 预设/克隆进层前先按契约夹紧
    state.textLayers.push(layer);
    state.textSelection = layer.id;
    refreshTextLayer(layer.id, true);
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
    return layer;
  }

  function removeTextLayer(id) {
    const i = state.textLayers.findIndex(x => x.id === id);
    if (i < 0) return;
    state.textLayers.splice(i, 1);
    delete state.textBaked[id];
    delete state.textPrevLayer[id];
    delete state.textBakeVersion[id];
    state.textAtlas = null;
    if (state.textSelection === id) {
      state.textSelection = state.textLayers.length
        ? state.textLayers[Math.min(i, state.textLayers.length - 1)].id : null;
    }
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
  }

  function moveTextLayer(id, delta) {
    const i = state.textLayers.findIndex(x => x.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= state.textLayers.length) return;
    const arr = state.textLayers;
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    arr.forEach((l, k) => { l.z = 10 + k; });   // z 随顺序重排，JSON 语义清晰
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
  }

  function selectTextLayer(id) {
    state.textSelection = id || null;
    NS.ui.updateTextPanel();
  }

  /* 内容提交（G1）：校验/截断 → 写字段 → 夹紧 → 重烘该层 → 合成 → 可读提示。
   * 提示同时进 toast 与面板状态行（toast 会消失，状态行常驻）。 */
  function commitTextContent(id, text) {
    const l = findTextLayer(id);
    if (!l) return { ok: false, message: '未选中文本图层' };
    const draft = NS.textCommit.input(NS.textCommit.create(id, l.content), text);
    const res = NS.textCommit.commit(draft, { layoutMode: l.layoutMode, fontSize: l.fontSize });
    if (!res.ok) {
      NS.ui.toast(res.message, 'warn');
      NS.ui.setTextStatus(res.message);
      return res;
    }
    const before = l.content;
    l.content = res.content;
    NS.textLayers.clampLayer(l);
    state.textCommitMessage = res.message;
    if (l.content !== before || !state.textBaked[id]) refreshTextLayer(id, false);
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
    /* 内容生效后的可见性兜底：内容非空但层被隐藏 → 自动设为可见（A4） */
    if (l.visible === false && l.content) {
      l.visible = true;
      syncTextPass();
      sync();
      NS.ui.updateTextPanel();
      NS.ui.toast(res.message + ' · 已自动设为可见', 'ok');
    } else {
      NS.ui.toast(res.message, res.truncated ? 'warn' : 'ok');
    }
    NS.ui.setTextStatus(res.message);
    return res;
  }

  /* 设置某层参数：写字段 → 按变更层级走两级缓存 → 同步文本 Pass */
  function setTextParam(id, key, val) {
    const l = findTextLayer(id);
    if (!l) return null;
    if (key === 'visible') l.visible = !!val;
    else if (key === 'name') l.name = String(val);
    else if (key === 'material') l.material = Number(val) || 0;
    else if (key === 'z') l.z = Number(val) || 0;
    else if (key === 'anchor') l.anchor = Object.assign({}, l.anchor, val || {});
    else if (key === 'autoShrink') l.autoShrink = Object.assign({}, l.autoShrink, val || {});
    else if (key === 'fill' || key === 'stroke' || key === 'shadow' || key === 'path') {
      l[key] = Object.assign({}, l[key] || {}, val || {});
    } else if (key in l) l[key] = val;
    else return l;

    /* 单一约束点：任何入口写入后都按契约 v2 夹紧（越界 clamp、内容截断、角度归一化） */
    NS.textLayers.clampLayer(l);

    if (key === 'visible' || key === 'z' || key === 'material') {
      /* 纯 uniform / 排序：不碰像素与布局 */
    } else {
      refreshTextLayer(id, false);
    }
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
    return l;
  }

  /* 拖拽移动选中文本层：polar / center → 转 percent 后累加（自动跟随指针） */
  function dragTextLayer(dx, dy) {
    const l = findTextLayer(state.textSelection);
    if (!l) return false;
    const d = NS.renderer.pixelSize || 1;
    const dux = dx / d, duy = dy / d;
    if (!l.anchor || l.anchor.mode !== 'percent') {
      const c = NS.textLayers.resolveAnchor(l.anchor);
      l.anchor = { mode: 'percent', x: c.cx, y: c.cy };
    }
    l.anchor.x = Math.max(-0.5, Math.min(1.5, l.anchor.x + dux));
    l.anchor.y = Math.max(-0.5, Math.min(1.5, l.anchor.y + duy));
    refreshTextLayer(l.id, false);
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
    return true;
  }

  /* 文本层整体缩放（滚轮 / Z 键）：缩放字号（px@2048），形状级 → 只重烘该层 */
  function zoomTextLayer(f) {
    const l = findTextLayer(state.textSelection);
    if (!l) return false;
    const next = Math.round(Math.max(8, Math.min(400, (l.fontSize || 64) * f)));
    if (next === l.fontSize) return true;
    setTextParam(l.id, 'fontSize', next);
    return true;
  }

  /* 徽章 UV → 指定图层内容 UV（与片元 layerUv 同式：平移 → 缩放 → 反向旋转） */
  function badgeToLayerUv(uv, t) {
    const rad = (t.rotation || 0) * Math.PI / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    const sc = Math.max(t.scale, 0.02);
    const px = (uv[0] - 0.5 - t.x / 2048) / sc;
    const py = (uv[1] - 0.5 - t.y / 2048) / sc;
    return [px * c + py * s + 0.5, -px * s + py * c + 0.5];
  }

  /* 图层联合包围盒（徽章 UV）：相机适配视图用 */
  function layerExtent() {
    let e = NS.renderer.extentOf(state.patternTransform, 0.5);
    if (state.base.enabled && state.baseSdf) {
      const r = Math.max(0.05, state.baseSdf.badgeRadiusPx / state.baseSdf.res);
      const b = NS.renderer.extentOf(state.baseTransform, r);
      e = [
        Math.min(e[0], b[0]), Math.min(e[1], b[1]),
        Math.max(e[2], b[2]), Math.max(e[3], b[3]),
      ];
    }
    return e;
  }

  /* ================= 图层交互 ================= */

  /* 当前模式下的可操作图层 */
  function layerTargets() {
    if (state.layerMode === 'group') return [state.patternTransform, state.baseTransform];
    if (state.layerMode === 'base') return [state.baseTransform];
    return [state.patternTransform];
  }

  /* 整体缩放的真组锚点：图案 + 底板联合包围盒中心（徽章 UV） */
  function groupAnchor() {
    const e = layerExtent();
    return { x: (e[0] + e[2]) / 2, y: (e[1] + e[3]) / 2 };
  }

  /* 滚轮缩放当前图层：
   *  图案 / 底板：以鼠标所在徽章 UV 为锚点，只改该层 scale；
   *  整体：以「联合包围盒中心」为真组锚点缩放两层（各自先出现偏移时不会漂移）；
   *  文本：缩放选中文本层的字号。零 SDF 重算。 */
  function zoomLayersAt(f, clientX, clientY) {
    if (state.layerMode === 'text' && zoomTextLayer(f)) return;
    const uv = NS.renderer.screenToSdfUv(clientX, clientY);
    if (!uv) return;
    if (state.layerMode === 'group') {
      const a = groupAnchor();
      const ax = (a.x - 0.5) * 2048, ay = (a.y - 0.5) * 2048;
      for (const t of [state.patternTransform, state.baseTransform]) {
        const s1 = Math.min(4, Math.max(0.2, t.scale * f));
        const k = s1 / t.scale;
        /* 锚点保持不动：off' = a − k·(a − off) */
        t.x = Math.max(-2048, Math.min(2048, ax - k * (ax - t.x)));
        t.y = Math.max(-2048, Math.min(2048, ay - k * (ay - t.y)));
        t.scale = s1;
      }
    } else {
      const ax = (uv[0] - 0.5) * 2048, ay = (uv[1] - 0.5) * 2048;
      for (const t of layerTargets()) {
        const s1 = Math.min(4, Math.max(0.2, t.scale * f));
        if (s1 === t.scale) continue;
        const k = s1 / t.scale;
        t.x = Math.max(-2048, Math.min(2048, ax - k * (ax - t.x)));
        t.y = Math.max(-2048, Math.min(2048, ay - k * (ay - t.y)));
        t.scale = s1;
      }
    }
    sync();
    NS.ui.updateTransforms();
  }

  /* 以画布中心为锚点缩放当前层（供快捷键 Z / Shift+Z 使用，等价于滚轮缩放的离散步进） */
  function zoomCurrent(step) {
    const c = NS.renderer ? NS.renderer.viewCenter() : null;
    if (!c) return; // 无画布信息则不缩放
    zoomLayersAt(step, c.clientX, c.clientY);
  }

  /* 拖拽移动当前图层（dx/dy 为 CSS 像素 → 徽章 UV）。
   * 文本模式：移动选中文本层；否则移动图案/底板图层。 */
  function dragLayers(dx, dy) {
    if (state.layerMode === 'text' && dragTextLayer(dx, dy)) return;
    const d = NS.renderer.pixelSize || 1;
    const dux = dx / d;
    const duy = dy / d;
    for (const t of layerTargets()) {
      t.x = Math.max(-2048, Math.min(2048, t.x + dux * 2048));
      t.y = Math.max(-2048, Math.min(2048, t.y + duy * 2048));
    }
    sync();
    NS.ui.updateTransforms();
  }

  /* 快捷键：V 选择 / K 填色 / 1·2·3 图层模式 / Esc 取消 / L 线稿预览 */
  function initShortcuts() {
    window.addEventListener('keydown', e => {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = String(e.key || '').toLowerCase();
        if (k === 'z') { e.preventDefault(); e.shiftKey ? handlers.onRegionRedo() : handlers.onRegionUndo(); return; }
        if (k === 'y') { e.preventDefault(); handlers.onRegionRedo(); return; }
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = String(e.key || '').toLowerCase();
      if (k === 'v') {
        state.fill.tool = 'off';
        NS.renderer.setFillMode(false);
        NS.ui.updateFill();
      } else if (k === 'k') {
        handlers.onFillTool('fill');
      } else if (k === '1') {
        applyParam('layerMode', 'pattern');
      } else if (k === '2') {
        applyParam('layerMode', 'base');
      } else if (k === '3') {
        applyParam('layerMode', 'group');
      } else if (k === '4') {
        applyParam('layerMode', 'text');
      } else if (k === 'z' && !e.shiftKey) {
        zoomCurrent(1.15);          // 放大当前层
      } else if (k === 'z' && e.shiftKey) {
        zoomCurrent(1 / 1.15);      // 缩小当前层
      } else if (k === 'escape') {
        state.fill.tool = 'off';
        NS.renderer.setFillMode(false);
        NS.ui.updateFill();
      } else if (k === 'l') {
        applyParam('unlit', !state.unlit);
      }
    });
  }

  /* ================= 区域填色 ================= */

  /* 图案签名（FNV-1a）：快照恢复填色时校验是否为同一份图案 */
  function svgSig(text) {
    let h = 0x811c9dc5;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  /* SDF（徽章）UV → 图案层采样坐标，供取点命中 */
  function sdfToShapeUv(uv) {
    return badgeToLayerUv(uv, state.patternTransform);
  }

  /* 区域 id → 填色贴图重绘并上传（零 SDF 重算） */
  function applyPaint() {
    const out = NS.regionFill.rasterizePaint(state.region, state.fill.fills);
    state.fill.on = !!out;
    NS.renderer.setPaint(out);
    sync();
    NS.ui.updateFill();
  }

  /* 区域编辑：id 贴图 + 颜色覆盖贴图上传（零 SDF 重算；regionGraph 为 null 时回落到白纹理） */
  function applyRegionTextures() {
    const rg = state.regionGraph;
    NS.renderer.setRegionTextures(
      rg ? NS.regionize.idPixels(rg) : null,
      rg ? NS.regionize.colorOverridePixels(rg) : null,
      rg ? NS.regionize.regionLutPixels(rg) : null
    );
  }

  /* 区域编辑派发器：统一写字段 + 记撤销 + 触发热点重烘焙（P1 区域级编辑）。
   * material 槽约定 0=inherit、1..6=PRESETS；colorOverride 接受 '#rrggbb' 或 null。
   * 锁定区域禁止编辑（先解锁，锁定开关本身也记撤销）；colorOverride/material/visible 需要重烘焙贴图，
   * heightOffset 存 uRegionLut 纹理 R 行（随 regionLutPixels 重上传），name/locked/z 不触渲染。 */
  function applyRegionOp(regionId, field, value) {
    const rg = state.regionGraph; if (!rg) return;
    const r = rg.regions[regionId - 1]; if (!r) return;
    if (field !== 'locked' && r.locked) { NS.ui.toast('该区域已锁定，先解锁再编辑', 'warn'); return; }
    const prev = r[field];
    if (prev === value) return;
    state.regionHistory.push({ regionId, field, prev, next: value });
    state.regionRedo = []; // 新编辑清空重做栈
    r[field] = value;
    if (field === 'colorOverride' || field === 'material' || field === 'visible') applyRegionTextures();
    sync();
  }

  /* 区域编辑撤销/重做：把一条历史记录写回区域字段并重烘焙/同步 */
  function regionApply(entry, value) {
    const rg = state.regionGraph; if (!rg) return;
    const r = rg.regions[entry.regionId - 1]; if (!r) return;
    r[entry.field] = value;
    if (entry.field === 'colorOverride' || entry.field === 'material' || entry.field === 'visible') applyRegionTextures();
    sync();
    if (NS.ui.updateRegionInspector) NS.ui.updateRegionInspector();
  }

  /* 画布取点 → 区域 id（与 onFillPick 同构：screenToSdfUv → sdfToShapeUv → uvTransform → regionAt） */
  function pickRegion(clientX, clientY) {
    const uv = NS.renderer.screenToSdfUv(clientX, clientY); if (!uv) return 0;
    const suv = sdfToShapeUv(uv);
    const rg = state.regionGraph; if (!rg) return 0;
    const tr = NS.regionFill.uvTransform(state.sdf, rg);
    return NS.regionize.regionAt(rg,
      suv[0] * tr.scale[0] + tr.offset[0],
      suv[1] * tr.scale[1] + tr.offset[1]);
  }

  /* 选中区域：additive（Shift）切换加减；非 additive 单击覆盖选择（点空白清空） */
  function selectRegion(id, additive) {
    if (additive) {
      if (state.selection.ids.has(id)) state.selection.ids.delete(id);
      else if (id) state.selection.ids.add(id);
    } else {
      state.selection.ids = new Set(id ? [id] : []);
    }
    sync();
    if (NS.ui.updateRegionInspector) NS.ui.updateRegionInspector();
  }

  /* ================= 参数路由 ================= */

  const TEX_KEYMAP = { texDensity: 'density', texDepth: 'depth', texBlur: 'blur', texAngle: 'angle', texFalloff: 'falloff' };
  const LIGHT_KEYMAP = { lightIntensity: 'intensity', ambientLight: 'ambient', fillIntensity: 'fill' };
  /* 底座几何参数：变更需重算底座 SDF。形状 / 边框宽度不改变取景盒
   * （底座足迹 = 半径 R 的圆盘，形状无关；边框环完全在 R 内）→ 图案 SDF 复用
   * （skipShape 快路径）。底板大小是图层 UV 变换（纹理域裁切与渲染倍率无关），
   * 同样复用图案 SDF；仅底座开关（取景盒是否需为圆盘留空间）触发全量重建。 */
  const BASE_GEOM_KEYMAP = { baseShape: 'shape', baseBorderWidth: 'borderWidth' };

  function applyParam(key, value) {
    switch (key) {
      case 'mat':
        state.mat = { ...NS.materials.PRESETS[value], key: value };
        NS.ui.updateMat();
        break;
      case 'matSpecular':
        state.mat.specular = value;
        NS.ui.updateMat();
        break;
      case 'matMetallic':
        state.mat.metallic = value;
        NS.ui.updateMat();
        break;
      case 'matRoughness':
        state.mat.roughness = value;
        NS.ui.updateMat();
        break;
      case 'matShininess':
        state.mat.shininess = value;
        NS.ui.updateMat();
        break;
      case 'texType':
        state.tex.type = value;
        NS.ui.updateTexVisibility();
        break;
      case 'texScope':
        state.tex.scope = value;
        break;
      case 'lightPointer':
        break; // 圆盘已写入 state.light.px/py，仅需重同步 uniform
      case 'lightColor':
        state.light.color = value;
        break;
      /* ---- 底座图层：形状/边框宽度是几何参数（重建底座 SDF），其余是图层变换 ---- */
      case 'baseEnabled':
        state.base.enabled = !!value;
        NS.ui.updateBase();
        /* 取景盒依赖底座是否启用（底座圆盘并入取景）→ 必须全量重建图案 SDF，
         * skipShape 会复用旧取景；开关后重新适配视图 */
        fitOnNextBuild = true;
        scheduleRebuild();
        break;
      case 'baseShape':
        state.base.shape = value;
        NS.ui.updateBase();
        if (state.base.enabled) scheduleRebuild({ skipShape: true });
        break;
      case 'baseBorderWidth':
        state.base[BASE_GEOM_KEYMAP[key]] = value;
        NS.ui.updateBase();
        if (state.base.enabled) scheduleRebuild({ skipShape: true });
        break;
      case 'baseBorderMaterial':
        state.base.borderMaterial = value;
        NS.ui.updateBase();
        break;
      case 'baseFillColor':
        state.base.fillColor = value;
        NS.ui.updateBaseFill();
        break;
      /* ---- 图层变换（纯 uniform，零 SDF 重算） ---- */
      case 'baseOffsetX':
        state.baseTransform.x = value;
        break;
      case 'baseOffsetY':
        state.baseTransform.y = value;
        break;
      case 'baseScale':
        state.baseTransform.scale = value;
        break;
      case 'baseRotation':
        state.baseTransform.rotation = value;
        break;
      case 'patternOffsetX':
        state.patternTransform.x = value;
        break;
      case 'patternOffsetY':
        state.patternTransform.y = value;
        break;
      case 'patternScale':
        state.patternTransform.scale = value;
        break;
      case 'patternRotation':
        state.patternTransform.rotation = value;
        break;
      case 'layerMode':
        state.layerMode = value;
        /* 填色工具仅在图案层模式可用 */
        if (value !== 'pattern' && state.fill.tool !== 'off') {
          state.fill.tool = 'off';
          NS.renderer.setFillMode(false);
        }
        NS.ui.updateLayerBar();
        NS.ui.updateFill();
        break;
      case 'patternVisible':
        state.patternVisible = !!value;
        NS.ui.updateLayerBar();
        break;
      case 'textVisible':
        /* 文本图层总显隐（纯 uniform，不重建、不重烘） */
        state.textVisible = !!value;
        sync();
        NS.ui.updateLayerBar();
        break;
      case 'baseVisible':
        state.baseVisible = !!value;
        NS.ui.updateLayerBar();
        break;
      case 'unlit':
        state.unlit = !!value;
        NS.ui.updateLayerBar();
        break;
      case 'baseDebug':
        state.baseDebug = value; /* 纯 uniform：图层调试视图即时切换 */
        break;
      case 'clipMode':
        state.clipMode = value; /* 纯 uniform（uClipMode / uBaseInnerRange），不重建 SDF */
        break;
      /* ---- 线稿材质增强（纯 uniform，零 SDF 重算） ---- */
      case 'lineArtEnabled':
        state.lineArt.enabled = !!value;
        NS.ui.updateLineArt();
        break;
      case 'lineBoost':
        state.lineArt.boost = value;
        NS.ui.updateLineArt();
        break;
      case 'lineRelief':
        state.lineArt.relief = value;
        NS.ui.updateLineArt();
        break;
      default:
        if (key in TEX_KEYMAP) state.tex[TEX_KEYMAP[key]] = value;
        else if (key in LIGHT_KEYMAP) state.light[LIGHT_KEYMAP[key]] = value;
        else if (key in state.layers) state.layers[key] = value;
        else return;
    }
    sync();
  }

  /* ================= SVG 装载与 SDF ================= */

  function svgDim(parsed) {
    const vb = parsed.viewBox;
    return vb
      ? Math.max(vb.w, vb.h)
      : Math.max(parsed.width || 0, parsed.height || 0) || 240;
  }

  /* 渲染模式判定：手动 solid/stroke 优先；auto 按内容路由（文档 3.3.3：
   * 含填充 → 实心 SDF，纯描边 → 描边 SDF） */
  function detectMode(parsed, renderMode) {
    if (renderMode === 'solid' || renderMode === 'stroke') return renderMode;
    return parsed.entries.some(e => e.fill) ? 'solid' : 'stroke';
  }

  /* 按模式提取几何并写入 state.effectiveMode，失败返回 null（已弹错）。
   * stroke 分支跳过闭合轮廓提取，用中心线几何合成 geom（outers/holes 空数组，
   * allBBox/center/radius 由描边基元包围盒给出，供取景与 UI 复用） */
  function buildGeom(parsed, dim) {
    if (detectMode(parsed, state.renderMode) === 'stroke') {
      let geo;
      try {
        geo = NS.strokeSdf.extractGeometry(parsed.entries);
      } catch (err) {
        NS.ui.toast('描边路径提取失败：' + err.message, true);
        return null;
      }
      if (!geo.bbox) {
        NS.ui.toast('未找到可渲染的描边路径（描边模式需要 fill="none" 的描边图形）', true);
        NS.ui.setStatus('导入失败：无描边路径');
        return null;
      }
      const bb = geo.bbox;
      state.effectiveMode = 'stroke';
      return {
        outers: [], holes: [], hasOuter: true,
        allBBox: bb,
        outerBBox: bb,
        center: [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2],
        radius: Math.hypot(bb[2] - bb[0], bb[3] - bb[1]) / 2,
        strokeInfo: { segCount: geo.segCount, maxHw: geo.maxHw },
      };
    }
    let geom;
    try {
      geom = NS.contours.extract(parsed.entries, dim / 2048 * 0.4);
    } catch (err) {
      NS.ui.toast('轮廓提取失败：' + err.message, true);
      return null;
    }
    if (!geom.hasOuter) {
      NS.ui.toast('未找到可渲染的填充图形（徽章需要至少一个闭合填充轮廓）', true);
      NS.ui.setStatus('导入失败：无填充轮廓');
      return null;
    }
    state.effectiveMode = 'solid';
    return geom;
  }

  async function loadSvg(text, name, source) {
    if (!rendererReady) {
      NS.ui.toast('渲染引擎未就绪，无法预览（请先解决渲染引擎加载问题）', true);
      return;
    }
    let parsed;
    try {
      parsed = NS.svgParser.parse(text);
    } catch (err) {
      NS.ui.toast('SVG 解析失败：' + err.message, true);
      return;
    }

    /* 蒙版只取深色填充/描边路径（排除白底、纸色等浅色填充），
     * 使线稿类 SVG 渲染为「黑色线条被材质填充」而不是整块实心方块 */
    parsed.entries = parsed.entries.filter(NS.svgParser.isMaskEntry);
    if (!parsed.entries.length) {
      NS.ui.toast('未找到深色填充路径（当前画稿可能只有浅色填充）', true);
      NS.ui.setStatus('导入失败：无深色填充路径');
      return;
    }

    const geom = buildGeom(parsed, svgDim(parsed));
    if (!geom) return;

    state.parsed = parsed;
    state.geom = geom;
    state.svgName = name;
    state.svgText = text;
    state.svgSource = source || 'local-upload';
    NS.ui.setFileInfo(name, parsed, geom);
    NS.ui.setThumb(text);

    /* 区域填色：换图重建封闭区域图并清空填色（区域 id 与图案强绑定） */
    const prevColor = state.fill.color;
    state.fill = { tool: 'off', color: prevColor, fills: {}, on: false, history: [] };
    state.svgSig = svgSig(text);
    state.region = null;
    try {
      state.region = NS.regionFill.build(parsed, geom);
    } catch (err) {
      console.warn('[区域填色] 区域识别失败：', err);
    }
    /* 区域编辑：区域图与填色区域图并存，换图重建；识别失败则保持空（仅日志） */
    state.regionGraph = null;
    state.selection = { ids: new Set(), hover: 0 };
    state.regionHistory = [];
    state.regionRedo = [];
    try {
      state.regionGraph = NS.regionize.build(parsed, geom);
      applyRegionTextures();
      if (state.regionGraph && state.regionGraph.count > 120) {
        NS.ui.toast('区域数 ' + state.regionGraph.count + ' 超过 120，建议简化画稿或合并碎屑', 'warn');
      }
    } catch (err) {
      console.warn('[区域编辑] 区域识别失败：', err);
      applyRegionTextures(); // 清掉上一 SVG 的残留区域纹理（配合 uRegionOn 门控双保险）
    }
    NS.renderer.setFillMode(false);
    NS.renderer.setPaint(null);
    NS.ui.updateFill();

    await rebuildSdf();
  }

  let sdfJob = 0; // 竞态令牌：仅最后一次构建生效
  let fitOnNextBuild = false; // 底板开关后重新适配相机

  let rebuildTimer = 0;
  /* 防抖重建（300ms，文档 3.2.2 / 4.5.3）：skipShape 请求只重算底座 SDF（图案复用）。
   * 挂起合并策略：任何全量请求把待执行请求升级为全量（高频拖底座滑块时图案零重算） */
  let pendingRebuild = { skipShape: false };
  function scheduleRebuild(opts = {}) {
    if (!opts.skipShape) pendingRebuild.skipShape = false;
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => {
      const o = pendingRebuild;
      pendingRebuild = { skipShape: false };
      rebuildSdf(o);
    }, 300);
  }

  // 渲染输出自检：渲染一帧后读回画布像素，若无可见图元则明确报告（防静默失败）
  async function verifyRenderOutput(token) {
    await new Promise(r => setTimeout(r, 150)); // 等 1-2 帧渲染
    if (token !== sdfJob) return;
    try {
      const stats = NS.renderer.readStats();
      if (!stats || stats.visible === 0) {
        /* 先区分「上下文丢失」与「着色器真的编译失败」——前者编译日志为空，
         * 以前会被笼统显示成「顶点着色器 编译失败」，误导排查方向 */
        const lost = NS.renderer.contextLost || (NS.renderer.diagnose && NS.renderer.diagnose().caps || {}).contextLost;
        if (lost) {
          NS.ui.toast('WebGL 上下文已丢失（GPU 重置或资源超限），画布停止渲染。请刷新页面。', true);
          NS.ui.setStatus('渲染失败：WebGL 上下文丢失');
          return;
        }
        const glErr = NS.shader.selfCheck();
        NS.ui.toast('渲染自检失败：画布无可见图元。' + (glErr || '着色器编译/链接正常'), true);
        NS.ui.setStatus('渲染自检失败：' + (glErr || '画布无可见图元'));
      } else {
        NS.ui.setStatus(`渲染自检通过：可见像素 ${stats.visible} · ${state.svgName || '仅底座'} · ${geomDesc()}${baseDesc()}`);
      }
    } catch (err) {
      NS.ui.toast('渲染自检出错：' + err.message, true);
    }
  }

  /* 几何概要（模式相关：solid 报外轮廓/镂空数，stroke 报描边曲线段数；无图案返回占位） */
  function geomDesc() {
    if (!state.geom) return '无图案';
    return state.effectiveMode === 'stroke'
      ? `描边曲线 ${state.geom.strokeInfo.segCount} 段`
      : `外轮廓 ${state.geom.outers.length} · 镂空 ${state.geom.holes.length}`;
  }

  /* 底座概要（仅底座就绪时附加到状态栏） */
  function baseDesc() {
    if (!state.baseSdf) return '';
    const label = NS.baseSdf.SHAPES[state.base.shape].label;
    return ` · 底座${label} ${state.baseTransform.scale}× 边框${state.base.borderWidth}px`;
  }

  async function rebuildSdf(opts = {}) {
    const res = state.previewRes;
    const token = ++sdfJob;
    const baseOn = state.base.enabled;
    const hasPattern = !!state.parsed;

    /* 无图案且底座关闭：空画布（隐藏旧纹理残留） */
    if (!hasPattern && !baseOn) {
      state.sdf = null;
      state.baseSdf = null;
      NS.renderer.clearSdf();
      NS.ui.toast('画布为空：请上传图案或启用底座');
      NS.ui.setStatus('画布为空：请上传图案或启用底座');
      return;
    }

    const strokeMode = state.effectiveMode === 'stroke';
    /* 底座开启：图案取景并入底座圆盘（半径按规范 1 预留）。底座 SDF 固定按
     * radiusScale = 1 生成，图层大小由 baseTransform.scale 的 UV 缩放实现；
     * 纹理域裁切发生在采样空间，与渲染倍率无关，故只需按 1 预留 →
     * 拖动底板大小滑杆 / 滚轮缩放底板时图案 SDF 无需重算 */
    const fitOpts = baseOn ? { baseRadiusScale: 1 } : null;
    try {
      /* 图案 SDF：skipShape 快路径直接复用现有输出（底座形状/边框宽度调整时图案零重算） */
      let out = opts.skipShape ? state.sdf : null;
      if (!out && hasPattern) {
        NS.ui.setStatus(`生成 ${res}² ${strokeMode ? '描边' : ''}距离场…`);
        out = strokeMode
          ? await NS.strokeSdf.generate(state.parsed, res,
            p => { if (token === sdfJob && (p * 10 | 0) % 3 === 0) NS.ui.setStatus(`生成 ${res}² 描边距离场… ${Math.round(p * 100)}%`); }, fitOpts)
          : await NS.sdf.generate(state.parsed, state.geom, res,
            p => { if (token === sdfJob && (p * 10 | 0) % 3 === 0) NS.ui.setStatus(`生成 ${res}² 距离场… ${Math.round(p * 100)}%`); }, fitOpts);
        if (token !== sdfJob) return; // 已被更新的构建取代（像素数组随 GC 释放）
      }
      if (!out) out = NS.baseSdf.blankShape(res); // 无图案 → 空白图案场（图案层不出现，底座独立渲染）
      state.sdf = out;
      NS.ui.updateLineArt(); // 墨线厚度特征随新 SDF 更新（线稿自动判定提示）

      /* 底座 SDF：闭式生成（与图案同坐标空间，圆/正多边形 + 边框环打包双通道） */
      let baseOut = null;
      if (baseOn) {
        NS.ui.setStatus(`生成底座${NS.baseSdf.SHAPES[state.base.shape].label}距离场…`);
        /* 底座 SDF 固定按规范半径生成（radiusScale = 1），图层大小由 baseTransform.scale
         * 经 UV 变换实现 → 拖动大小滑杆 / 滚轮缩放底板零重建 */
        baseOut = await NS.baseSdf.generate(out, res, { ...state.base, radiusScale: 1, clampToTexture: true },
          p => { if (token === sdfJob && (p * 10 | 0) % 3 === 0) NS.ui.setStatus(`生成底座距离场… ${Math.round(p * 100)}%`); });
        if (token !== sdfJob) return;
      }
      state.baseSdf = baseOut;

      /* 仅底座重建：不重置缩放与取景；但首帧（如首次装载失败后直接启用底座）仍需完整 setSdf 显示画布 */
      if (opts.skipShape && NS.renderer.sdfVisible) NS.renderer.setBaseSdf(baseOut);
      else NS.renderer.setSdf(out, baseOut);
      if (fitOnNextBuild) {
        fitOnNextBuild = false;
        NS.renderer.fit();
      }
      sync();
      NS.ui.setStatus(`距离场 ${res}² · ${geomDesc()}${baseDesc()}`);
      verifyRenderOutput(token);
    } catch (err) {
      if (token !== sdfJob) return;
      NS.ui.toast('距离场生成失败：' + err.message, true);
      NS.ui.setStatus('距离场生成失败');
    }
  }

  /* ================= 事件处理器 ================= */

  const handlers = {
    onParam: applyParam,

    onFile(text, name, source) {
      loadSvg(text, name, source);
    },

    onExportRes(v) { state.exportRes = v; },
    onPreviewRes(v) {
      if (state.previewRes === v) return;
      state.previewRes = v;
      rebuildSdf();
    },
    onDebug(v) {
      state.debug = v;
      // 调试视图现在在着色器内部实现（红=内部距离+，蓝=外部距离−），
      // 不再切换 sprite.filters，避免绕过自定义着色器
      sync();
    },
    onExport() { NS.exporter.exportPng(state); },

    /* 模式切换：重建几何 + 300ms 防抖全量重算（文档 3.2.2）。
     * 目标模式与当前有效模式一致时仅记录选择、不重算；
     * 几何重建失败（如对实心 SVG 强选描边）回滚选择并提示 */
    onRenderMode(v) {
      if (state.renderMode === v) return;
      const prev = state.renderMode;
      state.renderMode = v;
      if (!state.parsed) return;
      if (detectMode(state.parsed, v) === state.effectiveMode) return;
      const geom = buildGeom(state.parsed, svgDim(state.parsed));
      if (!geom) {
        state.renderMode = prev;
        NS.ui.resetAll();
        return;
      }
      state.geom = geom;
      NS.ui.setFileInfo(state.svgName, state.parsed, geom);
      scheduleRebuild();
    },

    onReset() {
      const prevRes = state.previewRes;
      const parsed = state.parsed, geom = state.geom, svgName = state.svgName, svgText = state.svgText;
      /* 渲染模式是用户选择而非材质参数，重置时保留（文档 D5） */
      const renderMode = state.renderMode, effectiveMode = state.effectiveMode;
      /* 底座与图案层位置是用户设计选择（非材质参数），重置时保留（计划 D8）；
       * 区域填色同属设计选择，一并保留（区域图与图案绑定，不重建） */
      const base = state.base, baseSdf = state.baseSdf;
      const patternTransform = state.patternTransform, baseTransform = state.baseTransform;
      const layerMode = state.layerMode, patternVisible = state.patternVisible, baseVisible = state.baseVisible;
      const region = state.region, fill = state.fill, sig = state.svgSig;
      const regionGraph = state.regionGraph, selection = state.selection, regionHistory = state.regionHistory;
      /* 文本图层是用户设计选择（与图案/底板位置同属），重置时保留并重新绑定 Pass */
      const textLayers = state.textLayers, textSelection = state.textSelection;
      const textBaked = state.textBaked, textPrevLayer = state.textPrevLayer;
      const textBakeVersion = state.textBakeVersion, textAtlas = state.textAtlas;
      const textVisible = state.textVisible;
      state = defaultState();
      NS.ui.setState(state);
      state.parsed = parsed;
      state.geom = geom;
      state.svgName = svgName;
      state.svgText = svgText;
      state.renderMode = renderMode;
      state.effectiveMode = effectiveMode;
      state.base = base;
      state.baseSdf = baseSdf;
      state.patternTransform = patternTransform;
      state.baseTransform = baseTransform;
      state.layerMode = layerMode;
      state.patternVisible = patternVisible;
      state.baseVisible = baseVisible;
      state.region = region;
      state.fill = fill;
      state.svgSig = sig;
      state.regionGraph = regionGraph;
      state.selection = selection;
      state.regionHistory = regionHistory;
      state.textLayers = textLayers;
      state.textSelection = textSelection;
      state.textBaked = textBaked;
      state.textPrevLayer = textPrevLayer;
      state.textBakeVersion = textBakeVersion;
      state.textAtlas = textAtlas;
      state.textVisible = textVisible;
      syncTextPass();
      NS.renderer.setFillMode(state.fill.tool !== 'off');
      NS.ui.resetAll();
      if (state.previewRes !== prevRes || !state.sdf) rebuildSdf();
      else if (state.base.enabled && !state.baseSdf) scheduleRebuild();
      else sync();
      NS.ui.toast('参数已重置为默认值');
    },

    /* 移除图案：底座（若开启）独立渲染；无图案且底座关闭 → 空画布 */
    onClearSvg() {
      state.parsed = null;
      state.geom = null;
      state.effectiveMode = null;
      state.svgName = '';
      state.svgText = '';
      state.svgSource = 'local-upload';
      /* 区域图与填色随图案一起清空 */
      state.region = null;
      state.svgSig = '';
      state.fill = { tool: 'off', color: state.fill.color, fills: {}, on: false, history: [] };
      /* 区域编辑随图案一起清空 */
      state.regionGraph = null;
      state.selection = { ids: new Set(), hover: 0 };
      state.regionHistory = [];
      state.regionRedo = [];
      applyRegionTextures();
      NS.renderer.setFillMode(false);
      NS.renderer.setPaint(null);
      NS.ui.setFileInfoCleared();
      NS.ui.setThumb(null);
      NS.ui.updateFill();
      rebuildSdf();
    },

    onLoadSample() {
      loadSvg(NS.sampleSvg, '内置示例.svg', 'local-upload');
    },

    /* ---- 区域填色 ---- */

    /* 填色工具开关；再次点击 = 退出。仅在「图案层」模式下可用 */
    onFillTool(tool) {
      if (state.layerMode !== 'pattern') {
        NS.ui.toast('填色仅在「图案层」模式下可用（快捷键 1 切换）', 'warn');
        return;
      }
      if (!state.region) {
        NS.ui.toast('当前图案没有可填的封闭区域', 'warn');
        return;
      }
      state.fill.tool = state.fill.tool === tool ? 'off' : tool;
      NS.renderer.setFillMode(state.fill.tool !== 'off');
      NS.ui.updateFill();
    },

    onFillColor(hex) {
      state.fill.color = hex;
      NS.ui.updateFill();
    },

    /* 画布取点：SDF UV → 图案层 UV → 区域图 UV → 区域 id。
     * 「无颜色」= 该面域填充置空（不写入 Albedo、透出底层），线条材质不受影响 */
    onFillPick(p) {
      if (state.fill.tool === 'off' || state.layerMode !== 'pattern' ||
        !state.region || !state.sdf) return;
      const uv = NS.renderer.screenToSdfUv(p.clientX, p.clientY);
      if (!uv) return;
      const suv = sdfToShapeUv(uv);
      const tr = NS.regionFill.uvTransform(state.sdf, state.region);
      const id = NS.regionFill.regionAt(
        state.region,
        suv[0] * tr.scale[0] + tr.offset[0],
        suv[1] * tr.scale[1] + tr.offset[1]
      );
      if (!id) {
        NS.ui.toast('该位置不是封闭区域（请点击线条围合的内部）', 'warn');
        return;
      }
      const prev = state.fill.fills[id] || null;
      if (state.fill.color === 'none') {
        if (!prev) { NS.ui.toast('该区域已是无颜色', 'warn'); return; }
        delete state.fill.fills[id];
      } else {
        if (prev === state.fill.color) return;
        state.fill.fills[id] = state.fill.color;
      }
      state.fill.history.push({ id, prev });
      applyPaint();
    },

    onFillUndo() {
      const last = state.fill.history && state.fill.history.pop();
      if (!last) { NS.ui.toast('没有可撤销的填色操作', 'warn'); return; }
      if (last.prev == null) delete state.fill.fills[last.id];
      else state.fill.fills[last.id] = last.prev;
      applyPaint();
    },

    onFillClear() {
      if (!NS.regionFill.fillCount(state.fill.fills)) {
        NS.ui.toast('当前没有填色', 'warn');
        return;
      }
      state.fill.fills = {};
      state.fill.history = [];
      applyPaint();
      NS.ui.toast('已清空全部填色', 'ok');
    },

    /* ---- 区域编辑拾取：点击选中 / Shift 多选 / 悬浮高亮 ---- */

    /* 画布点击分流：填色工具开着走原 onFillPick；否则走区域选中 */
    onCanvasPick(p) {
      if (state.fill.tool !== 'off') { handlers.onFillPick(p); return; }
      const id = pickRegion(p.clientX, p.clientY);
      selectRegion(id, p.shiftKey);
      NS.ui.toast(id ? ('已选中区域 ' + (state.regionGraph.regions[id - 1].name || id)) : '已清空选择', 'ok');
    },

    /* 悬浮高亮：仅当悬浮区域变化时才同步（避免每帧 sync） */
    onHover(clientX, clientY) {
      const id = pickRegion(clientX, clientY);
      if (state.selection.hover !== id) { state.selection.hover = id; sync(); }
    },

    /* ---- 区域编辑（P1 区域级编辑）：本任务只暴露派发入口，T7 再接 UI ---- */
    onRegionColor(regionId, hex) { applyRegionOp(regionId, 'colorOverride', hex); },
    onRegionMaterial(regionId, slot) { applyRegionOp(regionId, 'material', slot); },
    onRegionHeight(regionId, v) { applyRegionOp(regionId, 'heightOffset', v); },
    onRegionVisible(regionId, v) { applyRegionOp(regionId, 'visible', !!v); },
    onRegionName(regionId, name) { applyRegionOp(regionId, 'name', name); },
    onRegionLocked(regionId, v) { applyRegionOp(regionId, 'locked', !!v); },
    onRegionZ(regionId, delta) { const r = state.regionGraph && state.regionGraph.regions[regionId - 1]; if (r) applyRegionOp(regionId, 'z', r.z + delta); },

    /* 区域编辑撤销/重做（只作用于区域编辑，不影响全局参数撤销） */
    onRegionUndo() {
      const e = state.regionHistory.pop(); if (!e) { NS.ui.toast('没有可撤销的区域编辑', 'warn'); return; }
      state.regionRedo.push(e);
      regionApply(e, e.prev);
    },
    onRegionRedo() {
      const e = state.regionRedo.pop(); if (!e) { NS.ui.toast('没有可重做的区域编辑', 'warn'); return; }
      state.regionHistory.push(e);
      regionApply(e, e.next);
    },

    /* ---- 文本图层（独立第三类图层） ---- */
    onAddTextLayer(preset) { return addTextLayer(preset || null); },
    onRemoveTextLayer(id) { removeTextLayer(id); },
    onMoveTextLayer(id, delta) { moveTextLayer(id, delta); },
    onSelectTextLayer(id) { selectTextLayer(id); },
    onSetTextParam(id, key, val) { return setTextParam(id, key, val); },
    onCommitTextContent(id, text) { return commitTextContent(id, text); },
    onTextStats() { return textStats(); },

    /* ---- 快照 ---- */
    onSaveSnapshot() {
      const defaultName = `快照 ${snapshots.length + 1}`;
      NS.ui.openSnapshotNameModal(defaultName, (name) => {
        const thumb = NS.renderer.captureThumbnail ? NS.renderer.captureThumbnail(160) : null;
        const snap = {
          id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          name,
          time: new Date().toLocaleString('zh-CN', { hour12: false }),
          thumb,
          params: captureParams(),
        };
        snapshots.push(snap);
        saveSnapshots();
        refreshSnapshotUi(snap.id);
        NS.ui.toast('已保存快照：' + name, 'ok');
      });
    },

    onApplySnapshot(id) {
      const snap = snapshots.find(s => s.id === id);
      if (!snap) return;
      applySnapshotParams(snap.params);
      NS.ui.toast('已应用快照：' + snap.name, 'ok');
    },

    onSelectSnapshot(id) {
      refreshSnapshotUi(id);
    },

    onDeleteSnapshot(id) {
      snapshots = snapshots.filter(s => s.id !== id);
      saveSnapshots();
      refreshSnapshotUi(null);
      NS.ui.toast('已删除快照', 'ok');
    },

    onClearSnapshots() {
      if (!snapshots.length) { NS.ui.toast('快照库为空', 'warn'); return; }
      snapshots = [];
      saveSnapshots();
      refreshSnapshotUi(null);
      NS.ui.toast('已清空快照库', 'ok');
    },

    onExportSnapshots() {
      if (!snapshots.length) { NS.ui.toast('快照库为空，无可导出内容', 'warn'); return; }
      const data = JSON.stringify({ version: 1, snapshots }, null, 2);
      const blob = new Blob([data], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = '徽章快照库.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      NS.ui.toast('已导出快照库', 'ok');
    },

    onImportSnapshots(file) {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(String(reader.result));
          const list = Array.isArray(data) ? data : (data.snapshots || []);
          if (!list.length) { NS.ui.toast('未找到有效快照数据', 'warn'); return; }
          let imported = 0;
          for (const s of list) {
            if (s && s.params) {
              snapshots.push({
                id: s.id || (Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
                name: s.name || '导入快照',
                time: s.time || new Date().toLocaleString('zh-CN', { hour12: false }),
                thumb: s.thumb || null,
                params: s.params,
              });
              imported++;
            }
          }
          saveSnapshots();
          refreshSnapshotUi(null);
          NS.ui.toast('已导入 ' + imported + ' 条快照', 'ok');
        } catch (err) {
          NS.ui.toast('导入失败：JSON 解析错误', 'err');
        }
      };
      reader.onerror = () => NS.ui.toast('读取文件失败', 'err');
      reader.readAsText(file);
    },

    onRunSelfCheck() {
      const d = NS.renderer.diagnose();
      const stats = NS.renderer.readStats();
      const parts = [];
      parts.push(d.shaderLog ? '着色器自检失败：' + d.shaderLog : '着色器编译/链接正常');
      parts.push(stats ? `可见像素 ${stats.visible}` : '画布统计不可用（渲染未就绪）');
      if (d.textPass) parts.push('文本 Pass ' + d.textPass);
      if (d.caps) {
        parts.push(`GPU：纹理单元 ${d.caps.textureUnits}`
          + ` · 片元 vector ${d.caps.fragVecs}`
          + ` · ${d.caps.webgl2 ? 'WebGL2' : 'WebGL1'}`
          + (d.caps.contextLost ? ' · 上下文已丢失' : ''));
      }
      const msg = parts.join(' · ');
      NS.ui.appendLog(msg);
      NS.ui.toast(d.shaderLog ? '自检未通过：' + d.shaderLog : '渲染自检通过', d.shaderLog ? 'err' : 'ok');
    },

    onZoom: {
      in() { NS.renderer.zoomBy(1.25); },
      out() { NS.renderer.zoomBy(1 / 1.25); },
      fit() { NS.renderer.fit(); },
    },
  };

  /* ================= 启动 ================= */

  let rendererReady = false;

  function boot() {
    NS.ui.init(state, handlers);
    NS.ai.init(state, handlers);
    refreshSnapshotUi(null);
    NS.ui.setStatus('正在初始化 PixiJS 渲染器…');
    try {
      NS.renderer.init(document.getElementById('canvas-wrap'));
    } catch (err) {
      NS.ui.toast('PixiJS 初始化失败：' + err.message + '（请检查浏览器 WebGL 支持）', true);
      NS.ui.setStatus('渲染器不可用：' + err.message);
      return;
    }
    rendererReady = true;
    // 视图缩放变化时重算边缘抗锯齿宽度（sync 含底座 uniform）
    NS.renderer.onViewChange = () => {
      sync();
    };
    // 画布取点分流（填色/区域选中）+ 悬浮高亮
    NS.renderer.onPick = handlers.onCanvasPick;
    NS.renderer.onHover = handlers.onHover;
    // 图层交互：滚轮缩放当前图层 / 左键拖拽移动当前图层 / 相机适配取景
    NS.renderer.onLayerZoom = zoomLayersAt;
    NS.renderer.onLayerDrag = dragLayers;
    NS.renderer.extentProvider = layerExtent;
    initShortcuts();
    NS.ui.resetAll();
    loadSvg(NS.sampleSvg, '内置示例.svg');
  }

  // 全局脚本错误报告（帮助诊断，避免静默失败）
  let errorReported = false;
  window.addEventListener('error', e => {
    if (!e.message || e.target !== window) return; // 过滤资源加载事件
    if (errorReported) return;
    errorReported = true;
    setTimeout(() => {
      NS.ui.toast('脚本错误：' + e.message + '（请按 F12 查看控制台详情）', true);
      NS.ui.setStatus('脚本错误：' + e.message);
    }, 120);
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
