/**
 * Automated Meta Quest 3S WebXR Benchmark Runner via Chrome DevTools Protocol (CDP)
 * Uses Node.js 22 built-in WebSocket & fetch (zero external dependencies).
 *
 * Usage:
 *   node project/analysis/run_quest_benchmark.mjs [--smoke] [--pairs 3] [--warmup 5] [--record 20]
 */
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

const ADB = 'C:\\Users\\arvin\\AppData\\Roaming\\SideQuest\\platform-tools\\adb.exe';
const CDP_HTTP = 'http://127.0.0.1:9222/json';
const RESULTS_DIR = path.resolve('project/results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const args = process.argv.slice(2);
const getArg = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? Number(args[i + 1]) : def;
};
const IS_SMOKE = args.includes('--smoke');
const PAIRS = IS_SMOKE ? 1 : getArg('--pairs', 3);
const WARMUP_SEC = IS_SMOKE ? 3 : getArg('--warmup', 5);
const RECORD_SEC = IS_SMOKE ? 8 : getArg('--record', 20);
const T0_RUNS = IS_SMOKE ? 1 : getArg('--t0', 3);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function wakeQuestScreen() {
  try {
    // Keep headset screen awake during benchmark
    execFileSync(ADB, ['shell', 'svc', 'power', 'stayon', 'usb'], { stdio: 'ignore' });
    execFileSync(ADB, ['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'], { stdio: 'ignore' });
  } catch {}
}

function getQuestTelemetry() {
  try {
    const bat = execFileSync(ADB, ['shell', 'dumpsys', 'battery'], { encoding: 'utf8' });
    const lvl = (bat.match(/level:\s*(\d+)/) || [])[1] || '?';
    const temp = (bat.match(/temperature:\s*(\d+)/) || [])[1] || '?';
    return { batteryPct: Number(lvl), tempC: Number(temp) / 10 };
  } catch {
    return { batteryPct: -1, tempC: -1 };
  }
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 1;
    this.pending = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
    });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    };
  }

  send(method, params = {}) {
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJS(expression, { awaitPromise = false, userGesture = false } = {}) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
      userGesture,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text + ': ' + JSON.stringify(res.exceptionDetails.exception));
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    if (this.ws) this.ws.close();
  }
}

async function getPageClient() {
  const res = await fetch(CDP_HTTP);
  const targets = await res.json();
  const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) throw new Error('No page tab found in Meta Quest Browser');
  const client = new CDPClient(page.webSocketDebuggerUrl);
  await client.connect();
  await client.send('Page.enable');
  await client.send('Network.enable');
  await client.send('Runtime.enable');
  return client;
}

async function navigateAndWaitReady(client, engine, clearCache = false) {
  const url =
    engine === 'aframe'
      ? 'http://localhost:8080/aframe-benchmark/'
      : 'http://localhost:8080/unity-build/';

  if (clearCache) {
    await client.send('Network.clearBrowserCache');
    await client.send('Network.setCacheDisabled', { cacheDisabled: true });
  } else {
    await client.send('Network.setCacheDisabled', { cacheDisabled: false });
  }

  await client.send('Page.navigate', { url });
  await sleep(1500);

  // Wait until engine is ready (max 45s)
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    try {
      const ready = await client.evalJS(
        engine === 'aframe'
          ? `Boolean(window.WebXRBenchmarkTelemetry && document.getElementById('benchController')?.components?.['webxr-benchmark-runner'] && document.getElementById('status')?.textContent?.includes('Готов'))`
          : `Boolean(window.__unityInstance && window.WebXRBenchmarkTelemetry)`
      );
      if (ready) {
        await sleep(500);
        return true;
      }
    } catch {}
    await sleep(500);
  }
  throw new Error(`Timeout waiting for ${engine} to become ready`);
}

async function runStartupT0(client, engine) {
  console.log(`\n=== [T0 Startup] ${engine.toUpperCase()} (${T0_RUNS} cold + ${T0_RUNS} warm) ===`);
  for (const mode of ['cold', 'warm']) {
    for (let i = 1; i <= T0_RUNS; i++) {
      // Prime cache once before first warm run
      if (mode === 'warm' && i === 1) {
        await navigateAndWaitReady(client, engine, false);
      }
      await navigateAndWaitReady(client, engine, mode === 'cold');
      const m = await client.evalJS(`window.WebXRBenchmarkTelemetry.getStartupMetrics()`);
      const fname = `startup_${engine}_T0_${mode}_pair${i}.csv`;
      const csv = [
        'engine,profile,mode,pair_id,transfer_mb,uncompressed_mb,ttfr_sec,ttxr_sec,js_heap_mb',
        `${engine},T0,${mode},${i},${m.transferMB},${m.uncompressedMB},${m.ttfrSec},${m.ttxrSec},${m.jsHeapMB}`,
      ].join('\n');
      fs.writeFileSync(path.join(RESULTS_DIR, fname), csv, 'utf8');
      console.log(
        `  [${mode} #${i}] transfer=${m.transferMB}MB uncomp=${m.uncompressedMB}MB TTFR=${m.ttfrSec}s TTXR=${m.ttxrSec}s heap=${m.jsHeapMB}MB`
      );
    }
  }
}

async function runProfile(client, engine, profileId, pairId) {
  wakeQuestScreen();
  await navigateAndWaitReady(client, engine, false);

  // Override warmup/record durations cleanly in-memory for the run
  if (engine === 'aframe') {
    await client.evalJS(
      `(async () => {
        const runner = document.getElementById('benchController').components['webxr-benchmark-runner'];
        const tel = window.WebXRBenchmarkTelemetry;
        // Patch config protocol durations before starting
        const resp = await fetch('../shared/benchmark-config.json');
        await runner.startProfile('${profileId}', ${pairId}, 72);
        tel.warmupSec = ${WARMUP_SEC};
        tel.recordSec = ${RECORD_SEC};
        tel.onComplete = (s) => { runner.running = false; window.__benchDone = s; };
        window.__benchDone = null;
        const sceneEl = document.getElementById('benchScene');
        if (sceneEl && sceneEl.enterVR) { sceneEl.enterVR().catch(() => {}); }
      })()`,
      { awaitPromise: true, userGesture: true }
    );
  } else {
    await client.evalJS(
      `(() => {
        const tel = window.WebXRBenchmarkTelemetry;
        window.__benchDone = null;
        tel.onComplete = (s) => { window.__benchDone = s; };
        window.startUnityProfile('${profileId}', ${pairId}, 72);
        tel.warmupSec = ${WARMUP_SEC};
        tel.recordSec = ${RECORD_SEC};
        const inst = window.__unityInstance;
        if (inst && inst.Module && inst.Module.WebXR) {
          try { inst.Module.WebXR.toggleVR(); } catch (e) {}
        }
      })()`,
      { userGesture: true }
    );
  }

  // Wait for completion (up to 180s for T4 ramp)
  const maxWaitMs = profileId === 'T4' ? 180000 : (WARMUP_SEC + RECORD_SEC + 30) * 1000;
  const start = Date.now();
  let summary = null;
  while (Date.now() - start < maxWaitMs) {
    await sleep(1000);
    const st = await client.evalJS(`({ state: window.WebXRBenchmarkTelemetry?.state, samples: window.WebXRBenchmarkTelemetry?.sampleCount, done: window.__benchDone })`);
    if (st && st.done) {
      summary = st.done;
      break;
    }
  }
  if (!summary) {
    // Force finish if T4 or timer didn't trigger
    summary = await client.evalJS(`(() => { window.WebXRBenchmarkTelemetry.finishRun(); return window.WebXRBenchmarkTelemetry.computeSummary(); })()`);
  }

  const csv = await client.evalJS(`window.WebXRBenchmarkTelemetry.exportCSV()`);
  const fname = `bench_${engine}_${profileId}_pair${pairId}.csv`;
  fs.writeFileSync(path.join(RESULTS_DIR, fname), csv, 'utf8');
  const q = getQuestTelemetry();
  console.log(
    `  [${engine.toUpperCase()} ${profileId} pair#${pairId}] samples=${summary.samples} AvgFPS=${summary.avgFps} Med=${summary.medianDtMs}ms P95=${summary.p95DtMs}ms P99=${summary.p99DtMs}ms 1%Low=${summary.onePercentLowFps} Miss=${summary.budgetMissPct}% Spikes=${summary.gcSpikeCount} (Bat:${q.batteryPct}% ${q.tempC}C)`
  );
  return summary;
}

async function main() {
  wakeQuestScreen();
  const client = await getPageClient();
  console.log(`Connected to Meta Quest 3S Browser via CDP. Mode: ${IS_SMOKE ? 'SMOKE' : 'FULL'} (pairs=${PAIRS}, warmup=${WARMUP_SEC}s, record=${RECORD_SEC}s)`);

  try {
    await runStartupT0(client, 'aframe');
    await runStartupT0(client, 'unity');

    const profiles = IS_SMOKE ? ['T1'] : ['T1', 'T2', 'T3', 'T4'];
    for (const prof of profiles) {
      console.log(`\n=== Profile ${prof} (${PAIRS} AB/BA pairs) ===`);
      for (let p = 1; p <= PAIRS; p++) {
        const order = p % 2 === 1 ? ['unity', 'aframe'] : ['aframe', 'unity'];
        for (const eng of order) {
          await runProfile(client, eng, prof, p);
          await sleep(2000);
        }
      }
    }
    console.log('\nALL BENCHMARK RUNS COMPLETED! Raw CSVs saved to:', RESULTS_DIR);
  } finally {
    client.close();
  }
}

main().catch((err) => {
  console.error('BENCHMARK ERROR:', err);
  process.exit(1);
});
