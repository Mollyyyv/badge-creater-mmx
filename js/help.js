/*!
 * help.js — 每个参数模块的「!」帮助提示（P0-5）
 * 每个 summary 右侧的 .help-btn 打开 popover；内容分「作用 / 参数 / 交互 / 误用」四段。
 * 支持 hover（300ms）/ focus / click 打开，Esc 或点击外部关闭。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const HELP = {
    source: {
      title: '源文件',
      what: '导入徽章图案：拖入或选择本地 SVG，或加载内置示例。',
      params: '无参数。导入后下方显示 viewBox、路径统计与原始矢量缩略预览。',
      how: '拖文件到虚线框，或点击虚线框选择文件；「加载内置示例」恢复示例徽章；「移除图案」清空图案（底座仍可独立渲染）。',
      mis: '彩色/浅色填充也会被保留（不再只剩线框）；仅支持本地 SVG，不支持在线图片链接。',
    },
    ai: {
      title: 'AI 文生图',
      what: '输入文字描述，生成黑白线稿并一键矢量化成 SVG，自动载入「源文件」触发渲染。',
      params: '模型（Doubao / OpenAI 兼容 / 内置离线）、提示词、图像尺寸、生成数量、风格强度、快捷模板。',
      how: '输入描述 → 「开始生成」→ 预览卡片 → 「矢量化转 SVG」→ 调阈值 → 「确认加载到画布」。',
      mis: '需通过 node server/server.js 启动后端；未配置密钥时自动回退内置示例；阈值过高会导致断线。',
    },
    shape: {
      title: '图案层',
      what: '独立调整图案层的位置、缩放与旋转（独立图层 Pass，不重新计算 SDF，实时生效）。',
      params: '图案位置 X / Y（px@2048，范围 −400~400）、图案缩放（0.2~4）、图案旋转（−180°~180°）。',
      how: '在左侧「图层」页悬停「图案层」卡片，点「参数调试」展开本卡；拖动滑块或直接输入；也可在画布上滚轮缩放图案、左键拖拽移动图案（快捷键 1）；Z 放大、Shift+Z 缩小；「复位图案位置与缩放」一键归零。先点卡片进入该层再缩放，避免误操作。',
      mis: '缩放过大可能把图案移出画布；图层缩放不影响底板；Ctrl+滚轮缩放的是画布视图。',
    },
    fill: {
      title: '区域填色',
      what: '给图案中被线条完全围合的空白区域填平涂色（类似绘画软件的油漆桶），颜色跟随图案层平移/缩放；已并入「图案层」卡的「区域填色」子页签。',
      params: '填色工具、填色颜色（取色器、十六进制、5 套配色方案 × 每套 7 色、无颜色）、撤销、清空全部填色。',
      how: '点「填色」后在画布上点击封闭区域；选中「无颜色」再点击已填区域即清除填充；滚轮缩放图案、拖拽移动图案；再次点击工具按钮退出。',
      mis: '只有被线条完整围合的空白区可填（贴边区域与过小碎屑不可填）；填色仅在「图案层」模式可用；填色是平涂色、不受材质光照影响，且属于图案层（会被底板形状裁切）。',
    },
    base: {
      title: '底座图层',
      what: '在图案下方加一个独立底板图层（圆/正多边形），可设边框、底色，并作为独立图层做大小/位置/旋转变换；与图案层可分别显隐。',
      params: '启用底座、形状、边框宽度（几何参数）、底板大小/旋转/位置（图层变换）、边框材质、底色、裁切基准、图层调试。',
      how: '在左侧「图层」页悬停「底板层」卡片，点「参数调试」展开本卡；勾选「启用底座」后调节形状与边框；底板大小/位置/旋转为图层变换（快捷键 2，滚轮缩放底板、拖拽移动底板，Z 放大/Shift+Z 缩小）；「裁切基准」决定图案压到边框时按哪一侧裁；「图层调试」可单独查看底色/边框/图案某一层。',
      mis: '边框宽度必须小于底板半径（越界会被静默钳制）；只有图案层可以拾取面域填色；底板超出画布的部分会被裁切（Ctrl+滚轮缩放画布视图）；底板与图案可分别通过顶部「图案/底板」复选框单独显隐。',
    },
    region: {
      title: '区域检查器',
      what: '点击画布选中区域后，在「区域」面板编辑该区域的名称、颜色、材质、高度、可见性、锁定；多选时可批量改颜色与材质。',
      params: '名称；颜色（取色器 / 十六进制 / 快捷色块）；材质（0=跟随全局，1..6=铜/银/金/铂/钻/全息）；区域高度（px@2048）；可见、锁定、重置该区；多选含批量颜色与批量材质。',
      how: '在画布上点击区域即选中（Shift 点击多选）；在「区域」面板修改各项即实时生效；「重置该区」清空覆盖色 / 材质 / 高度并恢复可见。',
      mis: '区域由图案颜色的连通域自动识别，只有识别到的区域才能编辑；锁定区域不记入撤销；z 层级暂不参与渲染；区域识别失败（如纯线稿无填充）时面板不可用。',
    },
    layer: {
      title: '立体参数',
      what: '控制徽章浮雕/倒角/底板高度的立体层次（px@2048 基准，按分辨率缩放）。',
      params: '倒角宽度/高度/峰值、浮雕高度/软边、底板高度、立体深度。',
      how: '拖动滑块实时生效；倒角峰值越大，倒角隆起越靠外缘。',
      mis: '数值为 2048px 基准，预览与导出的实际像素会按分辨率等比缩放。',
    },
    mat: {
      title: '材质预设',
      what: '整枚徽章的金属/珐琅质感：选预设或细调高光/金属度/粗糙/光泽。',
      params: '材质预设（黄金/白银/铜/铂金/钻石/全息幻彩）+ 高光、金属度、粗糙、光泽；线稿材质增强（自动开关、增强强度、线条立体感）。',
      how: '下拉选预设，或用「精细参数」微调；切换预设会重置四个精细参数；线稿增强按墨线典型半宽自动判定，细线才生效。',
      mis: '钻石/全息等特殊材质有独立的折射/色散行为，细调高光对全息影响有限；线稿增强只作用于图案层，底座边框材质不受影响。',
    },
    tex: {
      title: '程序化纹路',
      what: '给表面叠加高度扰动纹理（同心圆/竖向拉丝/斜向拉丝）。',
      params: '纹路类型、作用域、密度、凹凸深度、模糊（拉丝）、角度（斜向）、衰减（同心）。',
      how: '选类型后按需调密度/深度；角度只对斜向拉丝生效，衰减只对同心圆生效。',
      mis: '竖向拉丝固定竖向（角度滑杆对其无效）；纹路只影响高度，不改变颜色。',
    },
    light: {
      title: '光源设置',
      what: '主光方向与强度、环境光、补光；圆盘拖拽可直观设置主光方向。',
      params: '仰角/方位角、主光强度、主光颜色、环境光、补光强度。',
      how: '拖动圆盘指针，或在仰角/方位角输入框直接填数值（双向联动）。',
      mis: '主光强度过高会过曝高光；环境光过高会让浮雕失去立体感。',
    },
    text: {
      title: '文本图层',
      what: '独立的第三类图层（与图案层、底板层平级）：把文字排成直排/弧排/贝塞尔曲线，参与材质光照，最多 6 层，按 z 合成压在图案之上。',
      params: '内容（≤200 字，Enter 或「应用」确认）、锚点（极坐标 / 画布百分比 / 居中，表示「排版中心」）、弧半径（弧排半径，与锚点分离）、排版（弧排/直排/贝塞尔）、起始/结束角（**0° = 正上方，角度增大 = 顺时针**）、字分布（按极角等分 / 按弧长等距 / 首尾撑满）、朝向（朝圆心 / 背离圆心 / 沿切线）、自动翻转、字距、整体旋转、字号、行高、溢出（缩字号 / 换行 / 允许溢出 / 截断）、最小字号保护、填充（单色 / 渐变）、描边、字面高度（0..100%）、材质槽（跟随全局 / 铜银金铂钻全息）、字体与字重。',
      how: '点图层工具条「＋文本层/＋文本框」新建；在左侧「图层」页悬停文本层卡片，点「参数调试」展开属性卡；点卡片主体进入文本层（快捷键 4）后，拖拽移动选中框、滚轮 / Z·Shift+Z 缩放字号；文本层自动受底板裁切（遵循底座卡「裁切基准」），压到图案之上。',
      mis: '锚点只表示「排版中心位置」，弧排半径用「弧半径」单独控制（两者分离，避免弧线越出画布）；起始/结束角以 0° = 正上、顺时针为正，例如上弧用 −60°..60°、下弧用 120°..240°；文本层自带 anchor、不锁底板仿射，因此「整体」缩放只作用于图案 + 底板，文本层需在「文本」模式下单独缩放；「首尾撑满」与「按弧长等距」在文字刚好装下时结果一致；溢出选「允许溢出」会画出路径端点；最多 6 层（压缩到一张合成图）；布局级参数只重算几何，内容/字号/填充等形状级参数才重烘该层，其他层不受影响。',
    },
    debug: {
      title: '预览与调试',
      what: '预览分辨率、渲染模式、SDF 调试视图、视图复位与渲染自检。',
      params: 'SDF 分辨率、渲染模式（自动/实心/描边）、调试视图开关、自检日志。',
      how: '「运行渲染自检」把着色器编译与可见像素结果写入日志；「适配视图/重置平移缩放」复位画布。',
      mis: 'SDF 距离场调试视图会把徽章显示为红蓝距离图，用于定位生成问题，非成品效果。',
    },
  };

  let popover = null;

  function buildPopover() {
    popover = document.createElement('div');
    popover.className = 'help-pop';
    popover.setAttribute('role', 'tooltip');
    document.body.appendChild(popover);
  }

  function open(btn) {
    const h = HELP[btn.dataset.help];
    if (!h) return;
    close();
    popover.innerHTML =
      `<div class="help-pop-title">${h.title}</div>` +
      `<div class="help-pop-sec"><b>作用</b><span>${h.what}</span></div>` +
      `<div class="help-pop-sec"><b>参数</b><span>${h.params}</span></div>` +
      `<div class="help-pop-sec"><b>交互</b><span>${h.how}</span></div>` +
      `<div class="help-pop-sec"><b>误用</b><span>${h.mis}</span></div>`;
    popover.classList.add('show');
    position(btn);
  }

  function position(btn) {
    const r = btn.getBoundingClientRect();
    const pw = popover.offsetWidth || 300;
    const ph = popover.offsetHeight || 200;
    let left = r.right + 10;
    let top = r.top;
    if (left + pw > window.innerWidth - 8) left = r.left - pw - 10;
    if (left < 8) left = 8;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, window.innerHeight - ph - 8);
    popover.style.left = left + 'px';
    popover.style.top = top + 'px';
  }

  function close() {
    if (popover) popover.classList.remove('show');
  }

  function init() {
    buildPopover();
    let hoverTimer = 0;
    document.addEventListener('mouseover', e => {
      const btn = e.target.closest('.help-btn');
      if (!btn) return;
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => open(btn), 300);
    });
    document.addEventListener('mouseout', e => {
      if (e.target.closest('.help-btn')) clearTimeout(hoverTimer);
    });
    document.addEventListener('click', e => {
      const btn = e.target.closest('.help-btn');
      if (btn) {
        e.preventDefault();
        e.stopPropagation();
        open(btn);
        return;
      }
      if (popover && !popover.contains(e.target)) close();
    });
    document.addEventListener('focusin', e => {
      const btn = e.target.closest('.help-btn');
      if (btn) open(btn);
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  }

  NS.help = { init };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
