/**
 * A-Frame WebXR Benchmark Runner
 * Exact parity with Unity BenchmarkController.cs:
 * - Reads ../shared/benchmark-config.json
 * - Analytical orbital animation from unified timer t (no dt drift)
 * - Programmatic 60 Hz raycasting
 * - Step-ramp breaking-point test (T4)
 * - Unified telemetry via window.WebXRBenchmarkTelemetry
 */
(function () {
  'use strict';

  let CONFIG = null;
  let ACTIVE_PROFILE_ID = 'T1';
  const tel = window.WebXRBenchmarkTelemetry;

  const ui = {
    hud: document.getElementById('hud'),
    selProfile: document.getElementById('selProfile'),
    inpPair: document.getElementById('inpPair'),
    selHz: document.getElementById('selHz'),
    btnStart: document.getElementById('btnStart'),
    btnCsv: document.getElementById('btnCsv'),
    btnStartupCsv: document.getElementById('btnStartupCsv'),
    status: document.getElementById('status')
  };

  function setStatus(msg) {
    if (ui.status) ui.status.textContent = msg;
  }

  // Deterministic pseudo-random generator (Mulberry32) matching Unity seed
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  AFRAME.registerComponent('webxr-benchmark-runner', {
    init: function () {
      this.units = [];
      this.unitParams = [];
      this.running = false;
      this.simTime = 0;
      this.rayAccum = 0;
      this.raycaster = new THREE.Raycaster();
      this.rayOrigin = new THREE.Vector3(0, 1.6, 0);
      this.rayDir = new THREE.Vector3(0, 0, -1);
      this.glbCache = {};
      this.loader = new THREE.GLTFLoader();

      // Ramp state (T4)
      this.rampElapsed = 0;
      this.rampStepFrames = [];
      this.rampFailStreak = 0;
      this.maxSustainableObjects = 0;

      const sceneEl = this.el.sceneEl;
      sceneEl.addEventListener('renderstart', () => {
        tel.markFirstRender();
      });
      sceneEl.addEventListener('loaded', () => {
        tel.markXRReady();
      });

      // Hide DOM HUD in VR to eliminate DOM overlay cost
      sceneEl.addEventListener('enter-vr', () => {
        if (ui.hud) ui.hud.style.display = 'none';
        const xrSession = sceneEl.xrSession;
        if (xrSession && xrSession.updateTargetFrameRate) {
          const targetHz = parseInt(ui.selHz.value, 10) || 72;
          xrSession.updateTargetFrameRate(targetHz).catch(() => {});
        }
      });
      sceneEl.addEventListener('exit-vr', () => {
        if (ui.hud) ui.hud.style.display = 'block';
      });
    },

    loadGlb: function (url) {
      if (this.glbCache[url]) return Promise.resolve(this.glbCache[url]);
      return new Promise((resolve, reject) => {
        this.loader.load(
          url,
          (gltf) => {
            this.glbCache[url] = gltf.scene;
            resolve(gltf.scene);
          },
          undefined,
          reject
        );
      });
    },

    clearScene: function () {
      const rootObj = document.getElementById('unitsRoot').object3D;
      while (rootObj.children.length > 0) {
        rootObj.remove(rootObj.children[0]);
      }
      const overdrawObj = document.getElementById('overdrawRoot').object3D;
      while (overdrawObj.children.length > 0) {
        overdrawObj.remove(overdrawObj.children[0]);
      }
      this.units = [];
      this.unitParams = [];
    },

    spawnUnits: function (templateScene, count, shadowsEnabled, rng) {
      const rootObj = document.getElementById('unitsRoot').object3D;
      const p = CONFIG.parity;
      const startIndex = this.units.length;

      for (let i = 0; i < count; i++) {
        const idx = startIndex + i;
        const clone = templateScene.clone(true);
        clone.traverse((node) => {
          if (node.isMesh) {
            node.castShadow = shadowsEnabled;
            node.receiveShadow = shadowsEnabled;
          }
        });

        const ring = (idx % 5) + 1;
        const radius = 2.2 + ring * ((p.arenaRadiusMeters - 2.2) / 5.0) + (rng() - 0.5) * 0.4;
        const baseAngle = rng() * Math.PI * 2;
        const speed = 0.25 + rng() * 0.45;
        const baseY = p.arenaHeightMin + rng() * (p.arenaHeightMax - p.arenaHeightMin);
        const phase = rng() * Math.PI * 2;

        clone.position.set(Math.cos(baseAngle) * radius, baseY, Math.sin(baseAngle) * radius);
        rootObj.add(clone);

        this.units.push(clone);
        this.unitParams.push({ radius, baseAngle, speed, baseY, phase });
      }
    },

    buildOverdrawLayers: function (layerCount) {
      const overdrawObj = document.getElementById('overdrawRoot').object3D;
      for (let i = 0; i < layerCount; i++) {
        const r = 1.6 + i * 0.35;
        const geo = new THREE.CylinderGeometry(r, r, 2.2, 32, 1, true);
        const mat = new THREE.MeshStandardMaterial({
          color: i % 2 === 0 ? 0x38bdf8 : 0xf97316,
          transparent: true,
          opacity: 0.16,
          side: THREE.DoubleSide,
          depthWrite: false
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(0, 1.6, 0);
        overdrawObj.add(mesh);
      }
    },

    startProfile: async function (profileId, pairId, targetHz) {
      if (!CONFIG) return;
      ACTIVE_PROFILE_ID = profileId;
      const prof = CONFIG.profiles[profileId];
      setStatus(`Подготовка профиля ${profileId} (${prof.name})...`);

      this.clearScene();
      const dirLight = document.getElementById('dirLight');
      dirLight.setAttribute('light', 'castShadow', prof.shadowsEnabled);

      const template = await this.loadGlb(prof.meshAsset);
      this.activeTemplate = template;
      this.activeShadows = prof.shadowsEnabled;
      this.rng = mulberry32(42069);

      const initialCount = prof.rampMode ? prof.rampStartObjects : prof.objectCount;
      this.spawnUnits(template, initialCount, prof.shadowsEnabled, this.rng);

      if (prof.transparentLayers > 0) {
        this.buildOverdrawLayers(prof.transparentLayers);
      }

      this.simTime = 0;
      this.rayAccum = 0;
      this.rampElapsed = 0;
      this.rampStepFrames = [];
      this.rampFailStreak = 0;
      this.maxSustainableObjects = initialCount;
      this.profile = prof;

      tel.configure({
        engine: 'aframe',
        profileId: profileId,
        pairId: pairId,
        targetHz: targetHz,
        warmupSec: profileId === 'T0' ? 0 : CONFIG.protocol.warmupSeconds,
        recordSec: CONFIG.protocol.recordSeconds,
        isRamp: !!prof.rampMode
      });

      tel.onStateChange = (st) => {
        setStatus(`Профиль ${profileId} | Статус: ${st} | Объектов: ${this.units.length}`);
      };
      tel.onComplete = (summary) => {
        this.running = false;
        ui.btnCsv.disabled = false;
        const extra = prof.rampMode ? `\nMax Objects @ ${targetHz}Hz: ${this.maxSustainableObjects}` : '';
        setStatus(
          `Готово (${profileId})!\nAvg FPS: ${summary.avgFps} | P95: ${summary.p95DtMs} ms | P99: ${summary.p99DtMs} ms\n1% Low: ${summary.onePercentLowFps} FPS | Miss: ${summary.budgetMissPct}%${extra}`
        );
        tel.downloadCSV();
      };

      this.running = true;
      tel.startRun(performance.now());
    },

    tick: function (time, timeDelta) {
      if (!this.running) return;

      const dtSec = Math.min(timeDelta / 1000.0, 0.1);
      this.simTime += dtSec;
      const t = this.simTime;

      // Analytical orbital animation (zero drift, exact Unity parity)
      const n = this.units.length;
      for (let i = 0; i < n; i++) {
        const u = this.units[i];
        const p = this.unitParams[i];
        const angle = p.baseAngle + t * p.speed;
        u.position.x = Math.cos(angle) * p.radius;
        u.position.y = p.baseY + 0.35 * Math.sin(t * 1.5 + p.phase);
        u.position.z = Math.sin(angle) * p.radius;
        u.rotation.y = angle;
        u.rotation.x = t * 0.7 + p.phase;
      }

      // Programmatic 60 Hz raycast burst
      let hits = 0;
      if (this.profile && this.profile.raycastEnabled) {
        this.rayAccum += dtSec;
        const rayInterval = 1.0 / CONFIG.parity.raycastRateHz;
        if (this.rayAccum >= rayInterval) {
          this.rayAccum -= rayInterval;
          const sweepAngle = t * 2.0;
          this.rayDir.set(Math.cos(sweepAngle), 0, Math.sin(sweepAngle)).normalize();
          this.raycaster.set(this.rayOrigin, this.rayDir);
          const rootObj = document.getElementById('unitsRoot').object3D;
          hits = this.raycaster.intersectObjects(rootObj.children, true).length;
        }
      }

      const prevState = tel.state;
      const curState = tel.recordFrame(time, n, hits);

      // Step-ramp evaluation for T4 (only during recording)
      if (this.profile && this.profile.rampMode && curState === 'recording') {
        if (prevState === 'recording' && tel.sampleCount > 0) {
          this.rampStepFrames.push(tel.deltas[tel.sampleCount - 1]);
        }
        this.rampElapsed += dtSec;
        if (this.rampElapsed >= this.profile.rampStepSeconds) {
          this.rampElapsed = 0;
          const sorted = this.rampStepFrames.slice().sort((a, b) => a - b);
          const p95 = sorted.length > 0 ? sorted[Math.floor(sorted.length * 0.95)] : 0;
          const budget = 1000.0 / tel.targetHz;
          this.rampStepFrames = [];

          if (p95 <= budget) {
            this.maxSustainableObjects = this.units.length;
            this.rampFailStreak = 0;
          } else {
            this.rampFailStreak++;
          }

          if (
            this.rampFailStreak >= this.profile.rampStopConsecutiveFailSteps ||
            this.units.length >= this.profile.rampMaxObjects
          ) {
            tel.finishRun();
          } else {
            this.spawnUnits(this.activeTemplate, this.profile.rampStepObjects, this.activeShadows, this.rng);
          }
        }
      }
    }
  });

  // Boot & UI wiring
  fetch('../shared/benchmark-config.json')
    .then((r) => r.json())
    .then((cfg) => {
      CONFIG = cfg;
      tel.engine = 'aframe';
      setStatus(`Конфиг загружен (${cfg.targetDevice}, ${cfg.targetRefreshRateHz} Гц). Готов к запуску.`);
    })
    .catch((err) => {
      setStatus('Ошибка загрузки benchmark-config.json: ' + err.message);
    });

  ui.btnStart.addEventListener('click', async () => {
    const profileId = ui.selProfile.value;
    const pairId = parseInt(ui.inpPair.value, 10) || 1;
    const targetHz = parseInt(ui.selHz.value, 10) || 72;
    const runner = document.getElementById('benchController').components['webxr-benchmark-runner'];

    await runner.startProfile(profileId, pairId, targetHz);
    const sceneEl = document.getElementById('benchScene');
    if (sceneEl.enterVR) {
      sceneEl.enterVR().catch(() => {});
    }
  });

  ui.btnCsv.addEventListener('click', () => {
    tel.downloadCSV();
  });

  ui.btnStartupCsv.addEventListener('click', () => {
    tel.engine = 'aframe';
    tel.pairId = parseInt(ui.inpPair.value, 10) || 1;
    tel.downloadStartupCSV();
  });
})();
