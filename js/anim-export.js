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
  const MEDIA = {
    candidates: ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'],
    bitrate: 8e6,
  };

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
   * 浏览器侧：按帧渲染 → 编码 WebM（MediaRecorder + captureStream）。
   *
   * 关键点（与「导出第 k 帧 == 预览第 k 帧」的契约对齐）：
   *   · 所有帧画在**同一张** canvas 上（captureStream 捕获的是这张 canvas 的实时内容）；
   *   · grabFrame(p, k, n) 负责把第 k 帧画进这张 canvas（main 里用 renderer 单帧渲染 + putImageData）；
   *   · 每帧 `await 帧时长`（fps 间隔），MediaRecorder 才能按时间轴采到每一帧。
   *
   * 失败（无 MediaRecorder / 不支持 mimeType / 录制异常）→ 返回 { ok:false } 由调用方 toast，
   * 不抛异常、不修改 state。
   */
  async function exportAnimation(opts) {
    const o = opts || {};
    const sec = clamp(Number(o.seconds) || 3, LIMITS.seconds[0], LIMITS.seconds[1]);
    const fps = clamp(Number(o.fps) || 24, LIMITS.fps[0], LIMITS.fps[2]);
    const speed = clamp(Number(o.speed) || 36, LIMITS.speed[0], LIMITS.speed[1]);
    const n = frameCount(fps, sec);
    const hasDoc = typeof document !== 'undefined' || !!window.document;
    if (typeof window.MediaRecorder !== 'function' || !hasDoc ||
        !window.HTMLCanvasElement || !window.HTMLCanvasElement.prototype.captureStream) {
      return { ok: false, reason: 'no-mediarecorder', frames: n };
    }
    const canvas = o.canvas || (o.createCanvas ? o.createCanvas() : null);
    if (!canvas) return { ok: false, reason: 'no-canvas', frames: n };
    let stream = null;
    let rec = null;
    const chunks = [];
    try {
      const mime = MEDIA.candidates.find(mm => window.MediaRecorder.isTypeSupported && window.MediaRecorder.isTypeSupported(mm)) ||
        'video/webm';
      stream = canvas.captureStream(fps);
      rec = new window.MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: MEDIA.bitrate });
      rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
      const stopped = new Promise(resolve => { rec.onstop = resolve; });
      rec.start();
      for (let k = 0; k < n; k++) {
        const p = frameParams(k, fps, sec, speed);
        if (o.grabFrame) o.grabFrame(p, k, n);          // 把第 k 帧画进同一张 canvas
        await new Promise(r => setTimeout(r, 1000 / fps));
        if (o.onFrame) o.onFrame(k + 1, n);
      }
      rec.stop();
      await stopped;
      const blob = new Blob(chunks, { type: 'video/webm' });
      if (!blob.size) return { ok: false, reason: 'empty-blob', frames: n };
      return { ok: true, method: 'webm', mime, blob, frames: n };
    } catch (e) {
      return { ok: false, reason: 'record-failed', error: String(e && e.message || e), frames: n };
    } finally {
      try { if (rec && rec.state !== 'inactive') rec.stop(); } catch (e2) { /* ignore */ }
      try { if (stream) stream.getTracks().forEach(t => t.stop()); } catch (e3) { /* ignore */ }
    }
  }

  NS.animExport = { LIMITS, MEDIA, frameCount, frameParams, azimuthToPointer, frameLightDir, exportAnimation };
})();
