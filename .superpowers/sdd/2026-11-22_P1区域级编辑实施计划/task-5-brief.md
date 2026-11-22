# Task 5 brief — 区域编辑 ops（applyRegionOp）+ R11/R12 修复

P1 第 5 个任务：实现区域编辑派发器 applyRegionOp 与各 handlers，并**先修两个 T4 遗留缺陷**（R11 uRegionOn 门控、R12 visible 语义），再加 loadSvg catch 复位。

## 0. 必做修复（先做，再写 ops）

### R11 — uRegionOn 门控（修 T4 的 2 个 Critical）
根因：regionGraph 为 null（regionize.build 抛异常）时 uIdTex/uRegionColorTex = WHITE，片元读出 slot=255 越界、rc.a=1.0 把徽章染白。

- js/shader.js createUniforms 加 `uRegionOn: 0`；syncUniforms 加 `u.uRegionOn = st.regionGraph ? 1 : 0;`。
- index.html 片元，把所有区域读取用 uRegionOn 门控：
  - heightAt 里：`if (uRegionOn > 0.5) { float rid = regionIdAt(puv); hAbove += uRegionHeight[int(clamp(rid, 0.0, 127.0))]; }`
  - main() 图案 Pass：`float rid = (uRegionOn > 0.5) ? regionIdAt(puv) : 0.0;`，`float slot = (uRegionOn > 0.5) ? floor(texture2D(uIdTex, puv * uRegionUvScale + uRegionUvOffset).b * 255.0 + 0.5) : 0.0;`，颜色覆盖 `if (uRegionOn > 0.5 && rc.a > 0.5)`，选中描边 `if (uRegionOn > 0.5 && (sel > 0.5 || hov > 0.5))`。

### R12 — visible 语义
- js/regionize.js 的 `idPixels`：把 `px[o+3] = id ? 255 : 0` 改为 `px[o+3] = (id && r.visible) ? 255 : 0`（`r` 是 `rg.regions[id-1]`，需先取到）。
- index.html 片元 main() 图案 Pass，在 `float alpha = max(aInk, paintA); if (alpha <= 0.0) ...` 之后加：
```glsl
  float idA = texture2D(uIdTex, puv * uRegionUvScale + uRegionUvOffset).a;
  if (uRegionOn > 0.5 && rid > 0.5 && idA < 0.5) { gl_FragColor = vec4(0.0); return; }
```

### loadSvg catch 复位
js/main.js loadSvg 里 regionGraph 构建的 catch 分支，加 `applyRegionTextures();`（清掉上一 SVG 的残留纹理；配合 uRegionOn 门控双保险）。

## 1. applyRegionOp + handlers（js/main.js）
```js
function applyRegionOp(regionId, field, value) {
  const rg = state.regionGraph; if (!rg) return;
  const r = rg.regions[regionId - 1]; if (!r) return;
  const prev = r[field];
  if (prev === value) return;
  if (!r.locked) state.regionHistory.push({ regionId, field, prev, next: value });
  r[field] = value;
  if (field === 'colorOverride' || field === 'material' || field === 'visible') applyRegionTextures();
  sync();
}
```
在 handlers 里新增（ui.js 后续 T7 才接线，本任务只暴露）：
```js
onRegionColor(regionId, hex) { applyRegionOp(regionId, 'colorOverride', hex); },
onRegionMaterial(regionId, slot) { applyRegionOp(regionId, 'material', slot); },
onRegionHeight(regionId, v) { applyRegionOp(regionId, 'heightOffset', v); },
onRegionVisible(regionId, v) { applyRegionOp(regionId, 'visible', !!v); },
onRegionName(regionId, name) { applyRegionOp(regionId, 'name', name); },
onRegionLocked(regionId, v) { applyRegionOp(regionId, 'locked', !!v); },
onRegionZ(regionId, delta) { const r = state.regionGraph && state.regionGraph.regions[regionId - 1]; if (r) applyRegionOp(regionId, 'z', r.z + delta); },
```
（material 槽约定 0=inherit、1..6=PRESETS；colorOverride 接受 '#rrggbb' 或 null 恢复原始色。）

## 2. applySnapshotParams 恢复后重烘焙
js/main.js applySnapshotParams 里，在现有 regions 恢复块之后加 `applyRegionTextures();`（让恢复的可编辑字段真正落到纹理）。

## 验证
- `node --check js/main.js js/shader.js` 通过；`node test-region.cjs` 仍 63 全绿（idPixels 改动后 visible 断言需更新——若 test-region.cjs 有 idPixels A 通道断言，同步改，并在报告说明）。
- 浏览器 selfCheck 通过（uRegionOn 只是 float uniform，不新增 sampler）。

## 约束
- 不派 subagent；不改 EDT/SDF；R11/R12 是修复 T4 缺陷，必须完整实现。
- handlers 只暴露、不接 UI（T7 接线）。

## 报告契约
完整报告写 C:\Users\mumuxi\Desktop\徽章生成器-伪3D\.superpowers\sdd\2026-11-22_P1区域级编辑实施计划\task-5-report.md；返回只含：状态、提交 hash、node --check 结果、test-region 结果、selfCheck 结果、疑虑。
