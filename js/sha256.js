/*!
 * sha256.js — 纯 JS SHA-256（同步），输入 UTF-8 字符串，输出 64 位小写 hex
 *
 * 为什么自己写而不用 crypto.subtle：
 *   1. crypto.subtle 只在 **安全上下文**（https / localhost）存在。本工具经常被
 *      `file://` 打开，也常通过局域网 http 地址访问 —— 这两种情况下 subtle 是 undefined，
 *      图案摘要算不出来，快照就存不了。
 *   2. 双端一致性：服务端（server/ai/db/doc.js）用 node:crypto。若前端走 subtle、后端走 crypto，
 *      两套实现的边界行为（BOM、孤立代理项）只要有一点差别，同一份 SVG 就会算出两个 hash，
 *      表现为"快照在服务端找不到自己的图案原文"。只用一份纯 JS 实现，双端逐字节可控。
 *   3. 绝不引入 crypto.subtle 分支（spec-02 §7.2 风险表末行：直接统一用纯 JS 版）。
 *
 * 实现：标准 FIPS 180-4，逐 512 位块压缩。距离缓存在模块级对象里（每块用完即覆写），
 * 不按 64 轮分配临时数组 —— 200KB 的 SVG（≈3200 块）也不会产生 GC 抖动。
 *
 * 字符集：先按 UTF-8 编码（与 node 的 Buffer.from(str, 'utf8') 同一规则：孤立代理项 → U+FFFD），
 * 因此中文 3 字节、emoji 4 字节、\r\n 原样 2 字节，与服务端 crypto.createHash(...).update(s,'utf8') 一致。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /* 前 64 个素数立方根小数部分的高 32 位（FIPS 180-4 §5.3.3） */
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  /* 初始哈希值：前 8 个素数平方根小数部分的高 32 位（FIPS 180-4 §5.3.3） */
  const H0 = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

  /* W 是块调度表：64 个字，每块重算，模块级复用 */
  const W = new Array(64);

  /** 32 位循环右移（>>> 保证无符号；shift 为 0 时 >>> 32 === >>> 0） */
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  /**
   * UTF-8 编码。与 TextEncoder / Buffer.from(s,'utf8') 规则一致：
   *   - 0x00–0x7F：1 字节
   *   - 孤立代理项（D800–DFFF 未成对）：编码成 U+FFFD 的 EF BF BD（不让非法 UTF-16 撕裂摘要）
   */
  function utf8Bytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        const d = str.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) {
          c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
          i++;
        } else {
          c = 0xfffd;
        }
      } else if (c >= 0xd800 && c <= 0xdfff) {
        c = 0xfffd;
      }
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c < 0x10000) {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      } else {
        out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return out;
  }

  /** 压缩一个 512 位块（bytes[off .. off+63]），就地更新 H */
  function compress(H, bytes, off) {
    for (let t = 0; t < 16; t++) {
      const j = off + t * 4;
      W[t] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
    }
    for (let t = 16; t < 64; t++) {
      const w15 = W[t - 15];
      const w2 = W[t - 2];
      const s0 = (rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)) >>> 0;
      const s1 = (rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)) >>> 0;
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
    }

    let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let t = 0; t < 64; t++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const t1 = (((h + S1) >>> 0) + ((ch + K[t]) >>> 0) + W[t]) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e;
      e = (d + t1) >>> 0;
      d = c; c = b; b = a;
      a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }

  /** 字节数组 → 64 位小写 hex（每字节固定 2 位，前导零不丢） */
  function toHex(H) {
    let s = '';
    for (let i = 0; i < 8; i++) {
      const v = H[i];
      s += (v >>> 28 & 15).toString(16) + (v >>> 24 & 15).toString(16) +
        (v >>> 20 & 15).toString(16) + (v >>> 16 & 15).toString(16) +
        (v >>> 12 & 15).toString(16) + (v >>> 8 & 15).toString(16) +
        (v >>> 4 & 15).toString(16) + (v & 15).toString(16);
    }
    return s;
  }

  /**
   * SHA-256 of a UTF-8 string.
   * @param {string} str 任意 JS 字符串（中文 / emoji / \r\n 均按 UTF-8 字节处理）
   * @returns {string} 64 位小写 hex
   */
  function hex(str) {
    const input = typeof str === 'string' ? str : String(str == null ? '' : str);
    /* 位长按 **字节数** 计（不是 UTF-16 码元数）：中文一个字符 3 字节，长度前缀必须是 24 位 */
    const bytes = utf8Bytes(input);
    const bitLen = bytes.length * 8;

    /* 填充：0x80 + 若干 0x00，使 (len + 1 + k + 8) % 64 === 0；末尾 64 位存原始位长（大端） */
    const padded = bytes;
    padded.push(0x80);
    while (padded.length % 64 !== 56) padded.push(0);
    /* JS 位运算只有 32 位，高于 2^32 位的长度拆成高低两半写（≈512MB 以上字符串才会用到高位） */
    const hiLen = Math.floor(bitLen / 0x100000000);
    const loLen = bitLen >>> 0;
    padded.push((hiLen >>> 24) & 255, (hiLen >>> 16) & 255, (hiLen >>> 8) & 255, hiLen & 255);
    padded.push((loLen >>> 24) & 255, (loLen >>> 16) & 255, (loLen >>> 8) & 255, loLen & 255);

    const H = H0.slice();
    for (let off = 0; off < padded.length; off += 64) compress(H, padded, off);
    return toHex(H);
  }

  NS.sha256 = { hex };
})();
