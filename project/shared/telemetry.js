/**
 * Unified WebXR Benchmark Telemetry Module
 * Shared verbatim by both A-Frame and Unity WebXR builds to guarantee
 * identical frame-timing measurement and CSV output format.
 */
(function (global) {
  'use strict';

  const navStart = performance.timeOrigin || Date.now();
  let ttfrMs = null;
  let ttxrMs = null;

  class WebXRBenchmarkTelemetry {
    constructor() {
      this.engine = 'unknown';
      this.profileId = 'T1';
      this.pairId = 1;
      this.targetHz = 72;
      this.warmupSec = 15;
      this.recordSec = 60;

      this.state = 'idle'; // idle | warmup | recording | done
      this.startTimeMs = 0;
      this.lastFrameTimeMs = 0;
      this.frameIndex = 0;

      // Pre-allocated arrays to avoid GC pressure during recording
      this.maxSamples = 120 * 180; // up to 3 min at 120Hz
      this.timestamps = new Float64Array(this.maxSamples);
      this.deltas = new Float32Array(this.maxSamples);
      this.objectCounts = new Int32Array(this.maxSamples);
      this.raycastHits = new Int32Array(this.maxSamples);
      this.sampleCount = 0;

      this.onStateChange = null;
      this.onComplete = null;
    }

    markFirstRender() {
      if (ttfrMs === null) {
        ttfrMs = performance.now();
        performance.mark('bench_ttfr');
      }
    }

    markXRReady() {
      if (ttxrMs === null) {
        ttxrMs = performance.now();
        performance.mark('bench_ttxr');
      }
    }

    getStartupMetrics() {
      let transferBytes = 0;
      let decodedBytes = 0;
      const entries = performance.getEntriesByType('resource') || [];
      for (let i = 0; i < entries.length; i++) {
        transferBytes += entries[i].transferSize || 0;
        decodedBytes += entries[i].decodedBodySize || 0;
      }
      const nav = performance.getEntriesByType('navigation')[0];
      if (nav) {
        transferBytes += nav.transferSize || 0;
        decodedBytes += nav.decodedBodySize || 0;
      }
      const mem = performance.memory
        ? Math.round((performance.memory.usedJSHeapSize / 1048576) * 100) / 100
        : -1;

      return {
        engine: this.engine,
        transferMB: Math.round((transferBytes / 1048576) * 1000) / 1000,
        uncompressedMB: Math.round((decodedBytes / 1048576) * 1000) / 1000,
        ttfrSec: ttfrMs !== null ? Math.round((ttfrMs / 1000) * 1000) / 1000 : -1,
        ttxrSec: ttxrMs !== null ? Math.round((ttxrMs / 1000) * 1000) / 1000 : -1,
        jsHeapMB: mem,
        userAgent: navigator.userAgent
      };
    }

    configure(opts) {
      this.engine = opts.engine || this.engine;
      this.profileId = opts.profileId || this.profileId;
      this.pairId = opts.pairId || 1;
      this.targetHz = opts.targetHz || 72;
      this.warmupSec = opts.warmupSec !== undefined ? opts.warmupSec : 15;
      this.recordSec = opts.recordSec !== undefined ? opts.recordSec : 60;
      this.isRamp = !!opts.isRamp;
    }

    startRun(nowMs) {
      const t = nowMs || performance.now();
      this.state = this.warmupSec > 0 ? 'warmup' : 'recording';
      this.startTimeMs = t;
      this.lastFrameTimeMs = t;
      this.frameIndex = 0;
      this.sampleCount = 0;
      if (this.onStateChange) this.onStateChange(this.state, 0);
    }

    /**
     * Call exactly once per XRSession.requestAnimationFrame (or engine frame tick)
     * with the XR frame timestamp in ms.
     */
    recordFrame(xrTimestampMs, activeObjectCount, raycastHitCount) {
      if (this.state === 'idle' || this.state === 'done') return this.state;

      const t = xrTimestampMs || performance.now();
      const elapsedSec = (t - this.startTimeMs) / 1000.0;

      if (this.state === 'warmup') {
        if (elapsedSec >= this.warmupSec) {
          this.state = 'recording';
          this.startTimeMs = t;
          this.lastFrameTimeMs = t;
          this.frameIndex = 0;
          this.sampleCount = 0;
          if (this.onStateChange) this.onStateChange(this.state, 0);
        }
        return this.state;
      }

      // Recording state
      const dt = t - this.lastFrameTimeMs;
      this.lastFrameTimeMs = t;

      if (this.frameIndex > 0 && this.sampleCount < this.maxSamples) {
        this.timestamps[this.sampleCount] = t - this.startTimeMs;
        this.deltas[this.sampleCount] = dt;
        this.objectCounts[this.sampleCount] = activeObjectCount || 0;
        this.raycastHits[this.sampleCount] = raycastHitCount || 0;
        this.sampleCount++;
      }
      this.frameIndex++;

      if (!this.isRamp && elapsedSec >= this.recordSec) {
        this.finishRun();
      }
      return this.state;
    }

    finishRun() {
      if (this.state === 'done') return;
      this.state = 'done';
      if (this.onStateChange) this.onStateChange('done', this.sampleCount);
      if (this.onComplete) this.onComplete(this.computeSummary());
    }

    computeSummary() {
      const n = this.sampleCount;
      if (n === 0) return { samples: 0 };

      const arr = Array.from(this.deltas.subarray(0, n)).sort((a, b) => a - b);
      let sum = 0;
      for (let i = 0; i < n; i++) sum += arr[i];
      const meanDt = sum / n;

      const pct = (p) => arr[Math.min(n - 1, Math.floor((p / 100) * n))];
      const medianDt = pct(50);
      const p95Dt = pct(95);
      const p99Dt = pct(99);
      const iqrDt = pct(75) - pct(25);

      // 1% Low FPS & 0.1% Low FPS
      const top1Count = Math.max(1, Math.ceil(n * 0.01));
      const top01Count = Math.max(1, Math.ceil(n * 0.001));
      let sum1 = 0;
      for (let i = n - top1Count; i < n; i++) sum1 += arr[i];
      let sum01 = 0;
      for (let i = n - top01Count; i < n; i++) sum01 += arr[i];

      const budget = 1000.0 / this.targetHz;
      let miss = 0, stutter = 0, spikes = 0;
      for (let i = 0; i < n; i++) {
        if (arr[i] > budget * 1.15) miss++;
        if (arr[i] > budget * 1.5) stutter++;
        if (arr[i] > budget * 2.0) spikes++;
      }

      return {
        engine: this.engine,
        profileId: this.profileId,
        pairId: this.pairId,
        targetHz: this.targetHz,
        samples: n,
        avgFps: +(1000 / meanDt).toFixed(2),
        medianDtMs: +medianDt.toFixed(3),
        p95DtMs: +p95Dt.toFixed(3),
        p99DtMs: +p99Dt.toFixed(3),
        iqrDtMs: +iqrDt.toFixed(3),
        onePercentLowFps: +(1000 / (sum1 / top1Count)).toFixed(2),
        pointOnePercentLowFps: +(1000 / (sum01 / top01Count)).toFixed(2),
        budgetMissPct: +((miss / n) * 100).toFixed(2),
        severeStutterPct: +((stutter / n) * 100).toFixed(2),
        gcSpikeCount: spikes
      };
    }

    exportCSV() {
      const lines = [
        'engine,profile,pair_id,target_hz,frame_idx,elapsed_ms,dt_ms,active_objects,raycast_hits'
      ];
      for (let i = 0; i < this.sampleCount; i++) {
        lines.push(
          `${this.engine},${this.profileId},${this.pairId},${this.targetHz},${i + 1},` +
          `${this.timestamps[i].toFixed(3)},${this.deltas[i].toFixed(3)},` +
          `${this.objectCounts[i]},${this.raycastHits[i]}`
        );
      }
      return lines.join('\n');
    }

    downloadCSV() {
      const csv = this.exportCSV();
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const filename = `bench_${this.engine}_${this.profileId}_pair${this.pairId}_${ts}.csv`;
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return filename;
    }

    downloadStartupCSV() {
      const m = this.getStartupMetrics();
      const csv = [
        'engine,profile,pair_id,transfer_mb,uncompressed_mb,ttfr_sec,ttxr_sec,js_heap_mb',
        `${m.engine},T0,${this.pairId},${m.transferMB},${m.uncompressedMB},${m.ttfrSec},${m.ttxrSec},${m.jsHeapMB}`
      ].join('\n');
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const filename = `startup_${m.engine}_T0_pair${this.pairId}_${ts}.csv`;
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return filename;
    }
  }

  global.WebXRBenchmarkTelemetry = new WebXRBenchmarkTelemetry();
})(window);
