/* Download PixiJS 7.4.2 UMD bundle and save to vendor/. */
'use strict';
const https = require('https');
const fs = require('fs');
const path = require('path');

const urls = [
  'https://unpkg.com/pixi.js@7.4.2/dist/pixi.min.js',
  'https://cdn.jsdelivr.net/npm/pixi.js@7.4.2/dist/pixi.min.js',
];

function get(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        resolve(get(new URL(res.headers.location, url).toString()));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('HTTP ' + res.statusCode + ' for ' + url));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('timeout')));
  });
}

(async () => {
  const outDir = path.join(__dirname, '..', 'vendor');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'pixi-7.4.2.min.js');
  let lastErr = null;
  for (const url of urls) {
    try {
      const buf = await get(url);
      if (buf.length < 400000) {
        throw new Error('unexpected small size: ' + buf.length + ' from ' + url);
      }
      const head = buf.toString('utf8', 0, 200);
      if (!head.includes('pixi.js - v7.4.2')) {
        throw new Error('version banner mismatch from ' + url);
      }
      fs.writeFileSync(outFile, buf);
      console.log('OK ' + url + ' -> ' + buf.length + ' bytes -> ' + outFile);
      return;
    } catch (err) {
      lastErr = err;
      console.error('FAIL ' + url + ' : ' + err.message);
    }
  }
  console.error('ALL FAILED: ' + (lastErr && lastErr.message));
  process.exit(1);
})();
