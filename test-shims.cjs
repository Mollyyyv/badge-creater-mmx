/*!
 * test-shims.cjs — Node 无浏览器自测用的浏览器全局垫片（供 test-adjust.cjs 等复用）
 * 覆盖：window / Path2D（纯构造桩）/ DOMParser（极简 XML 解析，仅够 svg-parser 使用）。
 */
'use strict';

globalThis.window = globalThis;
class Path2DStub { constructor(d) { this.d = d; } }   // 纯构造，Node 无真实栅格化
globalThis.Path2D = Path2DStub;

/* 极简 XML 解析：元素/属性/子元素/文本。
 * 假设双引号属性、无命名空间解析；测试夹具均为简单 SVG */
class XmlEl {
  constructor(tagName, attrs, parent) {
    this.nodeType = 1;
    this.tagName = tagName;
    this._attrs = attrs;
    this.parent = parent;
    this.children = [];
  }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; }
  get textContent() {
    let s = '';
    const walk = n => {
      if (n.nodeType === 3) { s += n.data; return; }
      for (const c of n.children) walk(c);
    };
    walk(this);
    return s;
  }
}
class XmlDoc {
  constructor(text) {
    const re = /<(\/?)([a-zA-Z][\w:.-]*)((?:\s+[a-zA-Z_:][\w:.-]*\s*=\s*"[^"]*")*)\s*(\/?)>|(?:<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE[^>]*>)|([^<]+)/g;
    const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*"([^"]*)"/g;
    this.documentElement = null;
    let cur = null;
    let m;
    while ((m = re.exec(text))) {
      if (m[5] !== undefined) {
        if (cur) cur.children.push({ nodeType: 3, data: m[5], children: [] });
        continue;
      }
      if (m[2] === undefined) continue;   // 声明/注释/CDATA/DOCTYPE：跳过
      if (m[1]) { cur = cur && cur.parent; continue; }
      const attrs = {};
      let am;
      while ((am = attrRe.exec(m[3]))) attrs[am[1]] = am[2];
      const el = new XmlEl(m[2], attrs, cur);
      if (!cur) { cur = el; this.documentElement = el; }
      else cur.children.push(el);
      if (!m[4]) cur = el;
    }
  }
  querySelector() { return null; }        // 仅被用于查 parsererror
  getElementById(id) {
    const walk = n => {
      for (const c of n.children) {
        if (c.nodeType === 1 && c.getAttribute('id') === id) return c;
        const r = walk(c);
        if (r) return r;
      }
      return null;
    };
    return this.documentElement ? walk(this.documentElement) : null;
  }
}
globalThis.DOMParser = class { parseFromString(text) { return new XmlDoc(text); } };
