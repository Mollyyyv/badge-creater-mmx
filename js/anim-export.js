/*!
 * anim-export.js — 光照动画的帧参数与导出编排（纯函数可 Node 单测；导出编排仅浏览器侧生效）
 *
 * 帧参数（唯一真源，导出与预览共用）：
 *   time    = k / fps                （uTime，秒）
 *   azimuth = (k / fps) * speedDeg   （主光方位角，从正上方起顺时针）
 *   指针     = azimuthToPointer(azimuth, elevation)
 * 这样「导出第 k 帧」与「预览暂停在第 k 帧」逐像素一致（test-anim-export 守护）。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const LIMITS = { fps: [12, 24, 30], seconds: [1, 10], speed: [6, 180], maxFrames: 300 };

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function frameCount(fps, seconds) {
    const f = clamp(Number(fps) || 24, LIMITS.fps[0], LIMITS.fps[2]);
    const s = clamp(Number(seconds) || 3, LIMITS.seconds[0], LIMITS.seconds[1]);
    return Math.min(LIMITS.maxFrames, Math.max(1, Math.round(f * s)));
  }

  /** 第 k 帧的参数（k 从 0 开始） */
  function frameParams(k, fps, seconds, speedDegPerSec) {
    const f = clamp(Number(fps) || 24, LIMITS.fps[0], LIMITS.fps[2]);
    const s = clamp(Number(seconds) || 3, LIMITS.seconds[0], LIMITS.seconds[1]);
    const sp = clamp(Number(speedDegPerSec) || 36, LIMITS.speed[0], LIMITS.speed[1]);
    const n = frameCount(f, s);
    const kk = clamp(Math.round(Number(k) || 0), 0, n - 1);
    const t = kk / f;
    return { k: kk, frames: n, time: t, azimuth: (t * sp) % 360 };
  }

  /** 方位角/仰角 → 光照盘指针（与 lighting.lightDirFromPointer 互逆） */
  function azimuthToPointer(azimuthDeg, elevationDeg) {
    const az = (Number(azimuthDeg) || 0) * Math.PI / 180;
    const r = clamp(1 - (Number(elevationDeg) || 0) / 90, 0, 1);
    return { px: Math.sin(az) * r, py: -Math.cos(az) * r };
  }

  /** 帧参数 → 直接可用的光向（复用 lighting.lightDirFromPointer，保证与静态预览同源） */
  function frameLightDir(p, elevationDeg) {
    const pt = azimuthToPointer(p.azimuth, elevationDeg == null ? 0 : elevationDeg);
    const raw = NS.lighting.lightDirFromPointer(pt.px, pt.py);
    const len = Math.hypot(raw[0], raw[1], raw[2]) || 1;
    return [raw[0] / len, raw[1] / len, raw[2] / len];
  }

  /**
   * 浏览器侧：导出 WebM（MediaRecorder）或 PNG 序列 zip。
   * 失败一律回退并抛给调用方 toast；不修改 state。
   * @param opts { state, seconds, fps, speed, elevation, onFrame(k, n), grabFrame() -> canvas }
   */
  async function exportAnimation(opts) {
    const o = opts || {};
    const sec = clamp(Number(o.seconds) || 3, LIMITS.seconds[0], LIMITS.seconds[1]);
    const fps = clamp(Number(o.fps) || 24, LIMITS.fps[0], LIMITS.fps[2]);
    const speed = clamp(Number(o.speed) || 36, LIMITS.speed[0], LIMITS.speed[1]);
    const n = frameCount(fps, sec);
    const frames = [];
    for (let k = 0; k < n; k++) {
      const p = frameParams(k, fps, sec, speed);
      const canvas = o.grabFrame ? o.grabFrame(p, k, n) : null;
      if (canvas) frames.push({ k, canvas });
      if (o.onFrame) o.onFrame(k, n);
    }
    if (!frames.length) return { ok: false, reason: 'empty' };
    const canRec = typeof window.MediaRecorder === 'function' &&
      typeof document !== 'undefined' && !!HTMLCanvasElement.prototype.captureStream;
    if (canRec) {
      try {
        const c0 = frames[0].canvas;
        const stream = c0.captureStream(fps);
        const rec = new window.MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 8e6 });
        const chunks = [];
        rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
        const done = new Promise(res => { rec.onstop = res; });
        rec.start();
        const track = stream.getVideoTracks()[0];
        for (const fr of frames) {
          /* 以帧作为 MediaStreamTrack 的输入：换 canvas 不通用，这里用 requestFrame 语义按帧写 */
          if (track && track.requestFrame) track.requestFrame();
          await new Promise(r => setTimeout(r, 1000 / fps));
        }
        rec.stop();
        await done;
        return { ok: true, method: 'webm', blob: new Blob(chunks, { type: 'video/webm' }), frames: n };
      } catch (e) {
        /* 回退到 PNG 序列 */
      }
    }
    return { ok: true, method: 'png-sequence', frames: frames.map(f => f.canvas), count: n };
  }

  NS.animExport = { LIMITS, frameCount, frameParams, azimuthToPointer, frameLightDir, exportAnimation };
})();
