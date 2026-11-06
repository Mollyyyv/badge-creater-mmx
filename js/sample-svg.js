/*!
 * sample-svg.js — 内置示例徽章
 * 结构：圆形底板（外轮廓）+ 内环（evenodd 圆环 + 镂空孔）+ 五角星浮雕 +
 *       文字 + 两颗铆钉，演示外轮廓倒角、镂空、浮雕与纹路效果
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  NS.sampleSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240">
  <!-- 底板（外轮廓） -->
  <path d="M8,120 a112,112 0 1,0 224,0 a112,112 0 1,0 -224,0 z"/>
  <!-- 内环（evenodd 圆环带 + 镂空孔） -->
  <path fill-rule="evenodd" d="M24,120 a96,96 0 1,0 192,0 a96,96 0 1,0 -192,0 z M44,120 a76,76 0 1,1 152,0 a76,76 0 1,1 -152,0 z M113,202 a7,7 0 1,0 14,0 a7,7 0 1,0 -14,0 z"/>
  <!-- 五角星浮雕 -->
  <path d="M120,64 L133.5,103.4 L175.2,104.1 L141.9,129.1 L154.1,168.9 L120,145 L85.9,168.9 L98.1,129.1 L64.8,104.1 L106.5,103.4 Z"/>
  <!-- 文字 -->
  <text x="120" y="130" font-family="Georgia, 'Times New Roman', serif" font-size="22" font-weight="bold" text-anchor="middle">徽章</text>
  <!-- 铆钉 -->
  <circle cx="88" cy="200" r="7"/>
  <circle cx="152" cy="200" r="7"/>
</svg>`;
})();
