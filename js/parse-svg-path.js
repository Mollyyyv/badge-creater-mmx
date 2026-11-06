/*!
 * parse-svg-path.js — SVG path 数据解析（自包含实现，算法源自 hughsk/parse-svg-path，MIT）
 * 将 path d 字符串解析为命令数组：[op, ...args]，如 ['M', 10, 20] / ['C', x1, y1, x2, y2, x, y] / ['Z']
 * 相对坐标保持小写 op，调用方自行换算。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const ARG_COUNT = { a: 7, c: 6, h: 1, l: 2, m: 2, q: 4, s: 4, t: 2, v: 1, z: 0 };
  const SEGMENT_RE = /([astvzqmhlc])([^astvzqmhlc]*)/gi;
  const NUMBER_RE = /-?[0-9]*\.?[0-9]+(?:[eE][-+]?[0-9]+)?/g;

  function parseValues(str) {
    const nums = str.match(NUMBER_RE);
    return nums ? nums.map(Number) : [];
  }

  function parse(path) {
    const data = [];
    path.replace(SEGMENT_RE, (_, op, argsStr) => {
      let type = op.toLowerCase();
      const args = parseValues(argsStr);
      // 参数多于一对的 moveto 自动转为 lineto
      if (type === 'm' && args.length > 2) {
        data.push([op].concat(args.splice(0, 2)));
        type = 'l';
        op = op === 'm' ? 'l' : 'L';
      }
      while (true) {
        if (args.length === ARG_COUNT[type]) {
          data.push([op].concat(args));
          return;
        }
        if (args.length < ARG_COUNT[type]) throw new Error('malformed path data');
        data.push([op].concat(args.splice(0, ARG_COUNT[type])));
      }
    });
    return data;
  }

  NS.parseSvgPath = parse;
})();
