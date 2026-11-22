# Task 4 brief — 片元逐区域材质 / 颜色 / 高度 / 选中描边

P1 第 4 个任务（最核心）：让片元着色器按区域 id 做逐区域材质（6 预设 + inherit）、逐区域颜色覆盖、逐区域高度，并对选中/悬浮区域描边。同时修一个前序遗漏（R8）。

## 前置修正（R8，必做）
renderer.js 与 exporter.js 里 uIdTex / uRegionColorTex 的 `PIXI.Texture.fromBuffer` 参数从 `{scaleMode:LINEAR, mipmap:ON}` 改为 `{scaleMode:NEAREST, mipmap:OFF}`（id 图必须点采样，否则区域边界插值破坏 id 判等与材质 LUT 索引；颜色覆盖图同理）。uSdfTex / uPaintTex 保持 LINEAR 不变。

## 1. js/shader.js — createUniforms 新增（uPaintOn 附近）
```js
uRegionUvScale: [1, 1], uRegionUvOffset: [0, 0],
uSelectedId: 0, uHoverId: 0,
uMatLutBase: new Array(8).fill([0, 0, 0, 0]),
uMatLutP0: new Array(8).fill([0, 0, 0, 0]),
uMatLutP1: new Array(8).fill([0, 0, 0, 0]),
uMatLutP2: new Array(8).fill([0, 0, 0, 0]),
uRegionHeight: new Array(128).fill(0),
```

## 2. js/shader.js — syncUniforms 填充（uPaintOn 计算附近，`s = res/2048` 已定义）
```js
if (st.regionGraph && sdf.fit && NS.regionFill) {
  const tr = NS.regionFill.uvTransform(sdf, st.regionGraph);
  u.uRegionUvScale = tr.scale;
  u.uRegionUvOffset = tr.offset;
}
const KEYS = NS.materials.KEYS; // [copper,silver,gold,platinum,diamond,hologram]
u.uMatLutBase = [[0, 0, 0, 0]];
u.uMatLutP0 = [[0, 0, 0, 0]];
u.uMatLutP1 = [[0, 0, 0, 0]];
u.uMatLutP2 = [[0, 0, 0, 0]];
for (let i = 0; i < KEYS.length; i++) {
  const m = NS.materials.PRESETS[KEYS[i]];
  u.uMatLutBase.push(m.baseColor.map(v => v / 255));
  u.uMatLutP0.push([m.metallic, m.roughness, m.shininess, m.ior]);
  u.uMatLutP1.push([m.ambient, m.diffuse, m.specular, m.hologram ? 1 : 0]);
  u.uMatLutP2.push([m.hueShiftSpeed, m.hologramStrength, 0, 0]);
}
const hArr = new Array(128).fill(0);
if (st.regionGraph) for (const r of st.regionGraph.regions) if (r.id < 128) hArr[r.id] = r.heightOffset * s;
u.uRegionHeight = hArr;
const sel = st.selection || { ids: new Set(), hover: 0 };
u.uSelectedId = (sel.ids && sel.ids.size === 1) ? Array.from(sel.ids)[0] : 0;
u.uHoverId = sel.hover || 0;
```

## 3. index.html 片元 — 采样函数（matShapeShade 之后、shade 之前）
```glsl
float regionIdUv(vec2 ruv) {
  vec4 id = texture2D(uIdTex, ruv);
  return floor(id.r * 255.0 + 0.5) + floor(id.g * 255.0 + 0.5) * 256.0;
}
float regionIdAt(vec2 puv) { return regionIdUv(puv * uRegionUvScale + uRegionUvOffset); }

Mat matRegion(float slot) {
  if (slot < 0.5) return matShape();
  int s = int(slot);
  return Mat(uMatLutBase[s].rgb, uMatLutP1[s].x, uMatLutP1[s].y, uMatLutP1[s].z,
             uMatLutP0[s].z, uMatLutP0[s].x, uMatLutP0[s].y, uMatLutP0[s].w,
             uMatLutP1[s].w, uMatLutP2[s].x, uMatLutP2[s].y, uLineMetalFill);
}
```

## 4. index.html 片元 — heightAt 末尾叠加区域高度
在 `heightAt` 内 `hAbove = min(hAbove, uSlopeCap * m);` 之后、`return h + hAbove;` 之前加：
```glsl
  float rid = regionIdAt(puv);
  hAbove += uRegionHeight[int(clamp(rid, 0.0, 127.0))];
```

## 5. index.html 片元 — main() 图案 Pass 材质选择
把现有 `vec3 col = shade(N, matShapeShade(albedo));`（在 `else` 分支里）替换为：
```glsl
    float rid = regionIdAt(puv);
    float slot = floor(texture2D(uIdTex, puv * uRegionUvScale + uRegionUvOffset).b * 255.0 + 0.5);
    Mat mt = matRegion(slot);
    vec4 rc = texture2D(uRegionColorTex, puv * uRegionUvScale + uRegionUvOffset);
    if (rc.a > 0.5) {
      mt.baseColor = rc.rgb;
    } else if (slot < 0.5 && uAlbedoOn > 0.5) {
      vec3 c = albedo.rgb;
      float chroma = max(max(abs(c.r - c.g), abs(c.g - c.b)), abs(c.b - c.r));
      mt.baseColor = mix(mt.baseColor, c, step(0.05, chroma) * albedo.a);
    }
    vec3 col = shade(N, mt);
    col = mix(col, paint.rgb, paintCov);
```
（注意：`rid` 变量已在 main() 里声明一次，高度场/选中描边复用；若声明冲突，合并到一处。）

在 `gl_FragColor = vec4(col * alpha, alpha);` 之前加选中/悬浮描边：
```glsl
  float sel = (rid == uSelectedId) ? 1.0 : 0.0;
  float hov = (rid == uHoverId) ? 1.0 : 0.0;
  if (sel > 0.5 || hov > 0.5) {
    vec2 e0 = vec2(1.0) / 1024.0;
    float nSum = regionIdAt(puv + vec2(e0.x, 0.0)) + regionIdAt(puv - vec2(e0.x, 0.0))
               + regionIdAt(puv + vec2(0.0, e0.y)) + regionIdAt(puv - vec2(0.0, e0.y));
    float edge = (abs(nSum - rid * 4.0) > 0.5) ? 1.0 : 0.0;
    col = mix(col, vec3(1.0, 0.45, 0.15), sel * 0.18);
    col = mix(col, vec3(1.0, 0.45, 0.15), (sel * 0.8 + hov * 0.5) * edge);
  }
```

## 6. main.js — 不改（loadSvg catch 复位纹理留 T5）

## 验证
- `node --check js/shader.js` 通过。
- 浏览器 `NS.shader.selfCheck()` 编译/链接成功（若有 uniform 数组不支持报错，回退见下）。
- 真机：导入彩色 SVG 后改全局材质只影响 inherit 区域（区域材质在 T5 提供编辑入口前默认全 inherit，观感应与改动前一致）。

## 回退（仅当 uniform 数组在真机 selfCheck/渲染失败）
把 `uRegionHeight[128]` 改为 128×1 RGBA 纹理 `uHeightLut`，`uMatLut*` 改为 8×1 RGBA 纹理 `uMatLut`，片元用 `texture2D(uMatLut, vec2((float(s)+0.5)/8.0, 0.5))` 手动索引（NEAREST）。先按 uniform 数组实现，真机报错再切。

## 约束
- 不派 subagent；不改 EDT/SDF；uSdfTex/uPaintTex 滤波不变；材质 LUT 值必须来自 NS.materials.PRESETS（不硬编码新数值）；inherit 槽走全局标量 uniform 现有路径，保证零区域编辑时观感不变。

## 报告契约
完整报告写 C:\Users\mumuxi\Desktop\徽章生成器-伪3D\.superpowers\sdd\2026-11-22_P1区域级编辑实施计划\task-4-report.md；返回只含：状态、提交 hash、node --check 结果、selfCheck 结果、疑虑。
