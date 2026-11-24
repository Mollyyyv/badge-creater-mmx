# 04 · 字体系统与字库扩充（需求 4⑤）

> 文档状态：v1.0（可评审）
> 定位：承接总册 §5.9
> 范围：字体注册表、字体清单、离线/`file://` 加载策略、烘焙就绪、验收；**不改应用代码**
> 与总册关系：`FontDef` 字段以总册 §3.3 为准

## 0. 结论先行

1. **字体分四组**：中文书法与艺术 / 中文印刷 / 西文展示 / 西文正文；设计目标 25 项；当前实施 22 项系统可见 + 5 项 OFL 预留（`available:false`，不进入下拉）。
2. **系统栈优先**：楷（`KaiTi/STKaiti/Kaiti SC`）、隶（`LiSu/STLiti/Baoli SC`）、行（`STXingkai/Xingkai SC/Hannotate SC`）零成本可用；Windows 无 Office 时行书回退楷体，不报错。
3. **内置只选 OFL 字体，默认不随包**：离线构建未下载字体文件；`js/fonts.js` 预留马善政/智芒/站酷小薇/Cinzel/Great Vibes，文件放入 `vendor/fonts/` 并置 `available:true` 后启用。
4. **`file://` 是硬约束**：Chrome 对 `file://` 的 `@font-face` 做 CORS 拦截。内置字体在 `file://` 下失败时 **≤300ms 回退系统栈并只提示一次**；需要内置字体时用 `node server/server.js`（默认 8080）打开。
5. **字体就绪必须触发重烘**：Canvas2D 在字体未加载时会静默用回退字体，烘焙缓存会“记住错误字形”。用 `fontEpoch` + 强制 `refreshBox` 修正。

## 1. 现状基线

| # | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 1 | 字体下拉只有 6 项 | `index.html:964-974` | 无隶书/行书/西文展示体 |
| 2 | 字体值是 CSS 栈 | `js/text-layers.js:72`（`font:'sans-serif'`） | 无 id/分类/许可元数据 |
| 3 | 烘焙直接拼 `ctx.font` | `js/text-bake.js:285`、`:380`；`js/text-layout.js:210` | 字体未加载时静默回退，缓存错误字形 |
| 4 | 无字体加载器/就绪检查 | 全仓库无 `FontFace`/`document.fonts` | 无法知道何时可以重烘 |
| 5 | 无内置字体资源 | `vendor/` 只有 PixiJS | 艺术字体无处可加载 |
| 6 | 字重下拉固定 3 档 | `index.html:975-982` | 单字重艺术字体选 bold 会合成/回退 |

## 2. 字体注册表

### 2.1 契约

```ts
// js/fonts.js
interface FontDef {
  id: string;
  label: string;
  stack: string;                  // 直接写入 box.font
  category: '中文书法与艺术' | '中文印刷' | '西文展示' | '西文正文';
  source: 'system' | 'bundled';
  file?: string;                  // vendor/fonts/xxx.woff2
  license: string;                // 'OFL-1.1' | '系统字体'
  weights?: Array<'normal'|'bold'|'900'>; // 缺省 ['normal','bold']
  preview?: string;               // 下拉里可选的样张字（默认 label）
}

NS.fonts = {
  defs: FontDef[],
  byId(id: string): FontDef | null,
  byStack(stack: string): FontDef | null,
  groups(): Array<{ label: string; items: FontDef[] }>,
  ensure(idOrFamily: string): Promise<'ready'|'unavailable'|'timeout'>,
  epochOf(family: string): number,
  markEpoch(family: string): void,
  isAvailable(def: FontDef): boolean,
};
```

### 2.2 字体清单（25 项）

| 分组 | id | label | stack（写入 `box.font`） | source | 许可 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| 中文书法与艺术 | `kai-system` | 楷体（系统） | `"KaiTi","STKaiti","Kaiti SC","楷体",serif` | system | 系统字体 | Windows/macOS 均可用 |
| 中文书法与艺术 | `li-system` | 隶书（系统） | `"LiSu","STLiti","Baoli SC","隶书",serif` | system | 系统字体 | Windows 需 Office；macOS 有 Baoli |
| 中文书法与艺术 | `xing-system` | 行楷（系统） | `"STXingkai","Xingkai SC","Hannotate SC","华文行楷",cursive` | system | 系统字体 | 缺失时回退楷体观感 |
| 中文书法与艺术 | `kai-lxgw` | 霞鹜文楷 | `"LXGW WenKai","霞鹜文楷",serif` | bundled | OFL-1.1 | 楷意正文，可读性最好 |
| 中文书法与艺术 | `xing-mashan` | 马善政毛笔楷书 | `"Ma Shan Zheng","马善政楷书",cursive` | bundled | OFL-1.1 | 行楷/毛笔，适合主标题 |
| 中文书法与艺术 | `xing-zhimang` | 智芒行书 | `"Zhi Mang Xing","智芒行书",cursive` | bundled | OFL-1.1 | 行书，字形舒展 |
| 中文书法与艺术 | `cao-longcang` | 龙藏 | `"Long Cang","龙藏",cursive` | bundled | OFL-1.1 | 草书，观赏性强 |
| 中文书法与艺术 | `xing-liujian` | 六剪毛草 | `"Liu Jian Mao Cao","六剪毛草",cursive` | bundled | OFL-1.1 | 毛笔行草 |
| 中文书法与艺术 | `art-xiaowei` | 站酷小薇 | `"ZCOOL XiaoWei","站酷小薇",serif` | bundled | OFL-1.1 | 艺术宋，端庄 |
| 中文书法与艺术 | `art-huangyou` | 站酷庆科黄油 | `"ZCOOL QingKe HuangYou","站酷庆科黄油",sans-serif` | bundled | OFL-1.1 | 艺术黑，厚重 |
| 中文书法与艺术 | `art-kuaile` | 站酷快乐 | `"ZCOOL KuaiLe","站酷快乐",sans-serif` | bundled | OFL-1.1 | 圆润活泼 |
| 中文印刷 | `song-system` | 宋体 | `"SimSun","Songti SC","宋体",serif` | system | 系统字体 | — |
| 中文印刷 | `hei-system` | 黑体 | `"SimHei","Heiti SC","黑体",sans-serif` | system | 系统字体 | — |
| 中文印刷 | `yahei-system` | 微软雅黑 / 苹方 | `"Microsoft YaHei","PingFang SC","微软雅黑","苹方",sans-serif` | system | 系统字体 | 默认正文观感 |
| 中文印刷 | `mono-system` | 等宽 | `"Consolas","SF Mono","Menlo",monospace` | system | 系统字体 | 编号/刻度 |
| 西文展示 | `cinzel` | Cinzel | `"Cinzel",serif` | bundled | OFL-1.1 | 罗马碑文，徽章标题首选 |
| 西文展示 | `playfair` | Playfair Display | `"Playfair Display",serif` | bundled | OFL-1.1 | 高对比衬线 |
| 西文展示 | `cormorant` | Cormorant Garamond | `"Cormorant Garamond",serif` | bundled | OFL-1.1 | 优雅细衬线 |
| 西文展示 | `greatvibes` | Great Vibes | `"Great Vibes",cursive` | bundled | OFL-1.1 | 手写花体 |
| 西文展示 | `bebas` | Bebas Neue | `"Bebas Neue",sans-serif` | bundled | OFL-1.1 | 窄体大写，奖章感 |
| 西文展示 | `oswald` | Oswald | `"Oswald",sans-serif` | bundled | OFL-1.1 | 窄体，适合副标题 |
| 西文展示 | `unifraktur` | UnifrakturCook | `"UnifrakturCook",serif` | bundled | OFL-1.1 | 哥特黑体，装饰 |
| 西文正文 | `montserrat` | Montserrat | `"Montserrat",sans-serif` | bundled | OFL-1.1 | 几何无衬线 |
| 西文正文 | `lora` | Lora | `"Lora",serif` | bundled | OFL-1.1 | 正文衬线 |
| 西文正文 | `inter` | Inter | `"Inter",sans-serif` | bundled | OFL-1.1 | UI 级可读性 |

**默认**：新建文本框仍用 `'sans-serif'`（不强制注册表默认），但下拉里增加 `sans-serif` 的「系统无衬线」项，保证旧值可显示。

### 2.3 分类理由

| 分组 | 为什么这样分 | 用户收益 |
| --- | --- | --- |
| 中文书法与艺术 | 用户的原始诉求（楷/隶/行）与观赏性优先 | 一眼找到“手写/毛笔” |
| 中文印刷 | 宋/黑/雅黑/等宽是排版基线 | 正文可读、编号清晰 |
| 西文展示 | 徽章标题/花体/碑文 | 观赏性优先 |
| 西文正文 | 长英文副标题 | 不喧宾夺主 |

## 3. 加载与就绪

### 3.1 加载策略

| 类型 | 策略 | 失败降级 |
| --- | --- | --- |
| system | 不加载，直接写入栈；栈尾是通用族 | 无（浏览器自动回退） |
| bundled Latin | 首次选中时 `document.fonts.load`；≤50KB/款，可预加载前 3 款 | 回退系统栈 |
| bundled CJK | 首次选中时加载；单款目标 ≤10MB | 回退系统栈 + 提示一次 |
| 全部 | 不预加载 CJK；不阻塞首屏 | — |

### 3.2 `ensure()` 实现契约

```ts
async function ensure(idOrFamily: string): Promise<'ready'|'unavailable'|'timeout'> {
  const def = byId(idOrFamily) || byStack(idOrFamily);
  const family = def ? primaryFamily(def.stack) : idOrFamily;
  if (!def || def.source === 'system') {
    return document.fonts.check(`64px "${family}"`) ? 'ready' : 'unavailable';
  }
  if (loaded.has(family)) return 'ready';
  const timeout = new Promise(r => setTimeout(() => r('timeout'), 3000));
  const load = document.fonts.load(`64px "${family}"`, '中Aa').then(list => {
    loaded.add(family);
    markEpoch(family);
    return list.length ? 'ready' : 'unavailable';
  }).catch(() => 'unavailable');
  return Promise.race([load, timeout]);
}
```

**约束**：`document.fonts.load` 可能解析为成功但 `check` 为 false（字体文件损坏）；以 `check` 结果为准。

### 3.3 选中字体流程

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 写模型 | `b.font = def.stack`；`b.fontId = def.id`；若 `def.weights` 不含当前 `weight` → `b.weight='normal'` | 未知 id → 不改 |
| 2 | 立即烘焙 | 用回退栈先出一版 | — |
| 3 | 异步加载 | `ensure(def.id)` | timeout 3000ms |
| 4 | 成功 | `refreshBox(l,b,true)`；`syncTextPass`；状态行「字体已加载」 | 重烘失败 → 保留旧位图 |
| 5 | 失败 | toast 一次「该字体需通过本地服务打开」；保留系统回退栈 | 不反复提示（`Set` 记录） |

### 3.4 字重联动

| 字体 | `weights` | 行为 |
| --- | --- | --- |
| 系统宋/黑/雅黑/等宽 | normal,bold | 字重下拉可用 |
| 马善政/智芒/龙藏/六剪毛草/花体 | normal | 选中后字重固定 normal，下拉禁用并提示「该字体仅常规字重」 |
| 霞鹜文楷 | normal | 同上（可用 Light/Bold 需额外文件，首版不做） |
| 西文展示体 | normal,bold（Bebas/Oswald 具备） | 可用 |

## 4. `file://` 与本地服务

| 打开方式 | 系统字体 | 内置字体 | 提示 |
| --- | --- | --- | --- |
| 双击 `index.html`（`file://`） | 可用 | Chrome CORS 拦截，`ensure` 返回 unavailable | 首次选中内置字体时 toast 一次：「内置字体需在项目目录运行 `node server/server.js` 后访问 http://localhost:8080」 |
| `node server/server.js`（http） | 可用 | 可用（同源） | 无 |
| 其他静态服务器 | 可用 | 可用 | 无 |

**启动检测**：`location.protocol === 'file:'` → 在帮助 popover 与字体下拉底部加一行说明；不弹模态。

## 5. 文件级改动清单

### 现有文件

| 文件 | 改动 | 关键签名 | 风险 |
| --- | --- | --- | --- |
| `index.html` | `sel-text-font` 改为空 `<select>` + `<optgroup>` 由 JS 填；新增 `<link rel=stylesheet href=css/fonts.css>`；`<script src=js/fonts.js>` 放在 `text-layers.js` 前 | — | 低 |
| `js/fonts.js`（新增） | 注册表 + `ensure` + `groups` | `NS.fonts` | 中：加载失败必须不抛 |
| `js/ui.js` | `initTextPanel` 填充分组下拉（替换 6 个 option）；字重联动；菜单字体下拉复用 | `populateFontSelect(sel)` | 低 |
| `js/main.js` | 新增 `onSetTextFont(layerId, fontId)`；字体就绪后强制重烘 | `setTextFont(layerId, fontId)` | 中：异步与层切换竞态 |
| `js/text-layers.js` | `defaultBox` 增加 `fontId`（可选）；`clampBox` 保留 `fontId`；`BOX_SHAPE_KEYS` 不变（font 字符串已包含） | — | 低 |
| `css/fonts.css`（v1.1 未创建） | 有字体文件后再声明 `@font-face`；当前 22 项系统字体无需 CSS | — | 中：路径/格式 |
| `css/style.css` | 字体下拉分组间距；禁用态样式 | — | 低 |
| `js/help.js` | 补字体分组、字重联动、`file://` 说明 | — | 低 |
| `README.md` | 增加「内置字体需本地服务」说明 | — | 低 |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| `js/fonts.js` | `NS.fonts` | 唯一字体元数据源 |
| `css/fonts.css` | `@font-face` ×N | 仅声明，不写逻辑 |
| `vendor/fonts/*.woff2` | — | 字体文件 |
| `vendor/fonts/LICENSES.md` | — | 每款字体许可与来源 URL |
| `test-fonts.cjs` | — | 注册表纯函数单测 |
| `test/fonts.html` | — | 浏览器字体可用性检查页 |

## 6. 性能与内存预算

| 指标 | 目标 | 测量点 | 降级 |
| --- | --- | --- | --- |
| 首屏字体加载 | 0 字节（不预加载 CJK） | Network | — |
| 内置拉丁首用 | ≤200ms | `ensure` 耗时 | 回退系统栈 |
| 内置 CJK 首用 | ≤1500ms | `ensure` 耗时 | 回退系统栈 |
| 首包字体总量 | ≤20MB | `vendor/fonts` 目录 | 只保留马善政/智芒 + 拉丁 |
| 单款文件 | ≤10MB | 文件大小 | 换更小的子集/字重 |
| 字体就绪重烘 | ≤8ms/框（1024） | `refreshBox` | 只重烘可见框 |

**内存**：字体由浏览器管理，不额外占用 JS 堆；`ensure` 结果缓存为 `Map<string, Promise>`。

## 7. 迁移与兼容

| 旧值 | 新显示 | 规则 |
| --- | --- | --- |
| `sans-serif` / `serif` / `monospace` | 「系统无衬线/衬线/等宽」 | 注册表加 3 个系统项，保持原字符串 |
| 旧中文栈（雅黑/宋体/楷体） | 对应系统项 | `byStack` 精确匹配失败时，用首族名模糊匹配 |
| 未知自定义栈 | 「自定义字体」只读项 | 不覆盖、不丢失；`fontId='custom'` |
| 旧 JSON 无 `fontId` | 允许 | 反序列化后按栈反查，查不到置 `custom` |

## 8. 验收与风险

### 验收

| 编号 | 判据 |
| --- | --- |
| F-01 | 下拉 ≥20 项、4 个 `optgroup`；每组 ≥3 项 |
| F-02 | Windows 无 Office：楷体 + 至少 1 个艺术中文字体可用；macOS：楷/隶/行三类均可选 |
| F-03 | `http://localhost:8080` 下选「马善政毛笔楷书」≤1.5s 文字变形生效；`document.fonts.check` 为 true |
| F-04 | `file://` 下选内置字体 ≤300ms 回退，仅提示 1 次，不报错、不白屏 |
| F-05 | 单字重字体选 bold：字重下拉禁用并提示；渲染不变形 |
| F-06 | 常用 3500 字抽样 200 字在 3 款内置中文字体中无 tofu（缺字方块） |
| F-07 | 字体切换后 Ctrl+Z 可回退到上一字体与字重 |
| F-08 | `test-fonts.cjs` 全过；`vendor/fonts/LICENSES.md` 每款都有来源 |

### 风险

| 编号 | 风险 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- |
| R1 | CJK 字体过大拖慢 | 首用 >1.5s | 只内置 2–3 款、按需加载 | 体积超 20MB 则砍到 1 款 |
| R2 | `file://` CORS 拦截 | `ensure`=unavailable | 启动检测 + 一次提示 | 系统栈保底 |
| R3 | 字体缺字（tofu） | 方框 | 预发布抽样 200 字 | 回退系统栈 |
| R4 | 字体加载竞态（切层后回调） | 重烘到错误层 | 回调校验 `layerId+boxId` 仍存在 | 丢弃过期回调 |
| R5 | 单字重字体合成 bold 变形 | 字重下拉可选 | `weights` 元数据 + 禁用 | 强制 normal |
| R6 | 许可问题 | 发布审核 | 只收 OFL-1.1；LICENSES.md 留档 | 移除该字体 |
| R7 | 字体名与系统冲突 | 选中后仍是旧字形 | `fontId` 优先、栈首族唯一命名 | 加 `Badge` 前缀（仅内置重命名） |

## 9. 待主控确认

| # | 事项 | 默认 | 拍板人 |
| --- | --- | --- | --- |
| Q3 | 隶书是否内置 | 不内置，走系统栈 | 主控 |
| Q11 | 首批内置中文艺术字体 | **0 随包 + 5 预留**（马善政/智芒/站酷小薇/Cinzel/Great Vibes） | 主控 |
| Q12 | 是否接受 `file://` 下内置字体不可用 | 接受，提示一次 | 主控 |

## 附：与现有代码的对接锚点

| 锚点 | 位置 |
| --- | --- |
| 字体下拉 | `index.html:964-974` |
| 字重下拉 | `index.html:975-982` |
| 字体写模型 | `js/ui.js:695` |
| 默认字体 | `js/text-layers.js:72` |
| 字重默认 | `js/text-layers.js:73` |
| 烘焙拼字体 | `js/text-bake.js:285`、`:380` |
| 布局量字 | `js/text-layout.js:210` |
| 形状脏标记 | `js/text-layers.js:32-35` |
| 强制重烘 | `js/main.js:353-376` |
| 菜单字体项（新增） | `03-text-material.md` §3.1 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-24 | 首版：25 项字体清单、系统栈优先、OFL 内置、就绪重烘、`file://` 降级 |
| v1.1 | 2026-11-24 | 实施：22 项系统字体可见；5 项 OFL 预留 `available:false`；离线未下载字体文件 |
