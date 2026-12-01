using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using UnityEngine;

namespace WebXRBenchmark
{
    [Serializable]
    public class StartArgs
    {
        public string profileId = "T1";
        public int pairId = 1;
        public int targetHz = 72;
    }

    /// <summary>
    /// Exact parity implementation of the WebXR Benchmark for Unity WebXR (Meta Quest 3S).
    /// Matches aframe-benchmark/benchmark.js: same Mulberry32 PRNG, analytical orbital motion,
    /// 60 Hz programmatic raycast, T3 overdraw + 2048 shadows, and T4 step-ramp breaking point.
    /// </summary>
    public class BenchmarkController : MonoBehaviour
    {
        [Header("Shared Asset Prefabs (imported from shared/assets/*.glb)")]
        public GameObject lowpolyUnitPrefab;
        public GameObject highpolyUnitPrefab;

        [Header("Scene References")]
        public Light directionalLight;
        public Transform unitsRoot;
        public Transform overdrawRoot;

        [Header("Parity Constants (matching benchmark-config.json)")]
        public float arenaRadiusMeters = 6.5f;
        public float arenaHeightMin = 0.6f;
        public float arenaHeightMax = 3.4f;
        public float raycastRateHz = 60f;
        public float warmupSeconds = 15f;
        public float recordSeconds = 60f;

#if UNITY_WEBGL && !UNITY_EDITOR
        [DllImport("__Internal")] private static extern void Bench_MarkFirstRender();
        [DllImport("__Internal")] private static extern void Bench_MarkXRReady();
        [DllImport("__Internal")] private static extern void Bench_ConfigureAndStart(
            string profileId, int pairId, int targetHz, float warmupSec, float recordSec, int isRamp);
        [DllImport("__Internal")] private static extern int Bench_RecordFrame(int activeObjects, int raycastHits);
        [DllImport("__Internal")] private static extern void Bench_FinishRun();
#else
        private static void Bench_MarkFirstRender() { }
        private static void Bench_MarkXRReady() { }
        private static void Bench_ConfigureAndStart(string p, int pair, int hz, float w, float r, int ramp) { }
        private static int Bench_RecordFrame(int activeObjects, int raycastHits) => 2;
        private static void Bench_FinishRun() { }
#endif

        private struct UnitParam
        {
            public float radius;
            public float baseAngle;
            public float speed;
            public float baseY;
            public float phase;
        }

        private readonly List<Transform> _units = new List<Transform>(1200);
        private readonly List<UnitParam> _params = new List<UnitParam>(1200);

        private bool _running;
        private bool _isRamp;
        private bool _raycastEnabled;
        private bool _shadowsEnabled;
        private int _targetHz = 72;
        private float _simTime;
        private float _rayAccum;
        private uint _rngState;

        // Ramp state (T4)
        private float _rampElapsed;
        private readonly List<float> _rampStepDeltas = new List<float>(512);
        private int _rampFailStreak;
        private int _maxSustainableObjects;
        private GameObject _activeTemplate;

        private void Start()
        {
            Application.targetFrameRate = -1; // WebXR compositor controls frame pacing
            QualitySettings.shadowResolution = ShadowResolution.VeryHigh; // 2048x2048 parity
            Bench_MarkFirstRender();
            Bench_MarkXRReady();
        }

        // Mulberry32 deterministic PRNG matching benchmark.js (seed = 42069)
        private float NextRand()
        {
            _rngState += 0x6D2B79F5u;
            uint t = _rngState;
            t = (t ^ (t >> 15)) * (t | 1u);
            t ^= t + (t ^ (t >> 7)) * (t | 61u);
            return ((t ^ (t >> 14)) >> 0) / 4294967296f;
        }

        public void StartProfileFromJS(string jsonArgs)
        {
            StartArgs args = string.IsNullOrEmpty(jsonArgs)
                ? new StartArgs()
                : JsonUtility.FromJson<StartArgs>(jsonArgs);
            StartProfile(args.profileId, args.pairId, args.targetHz);
        }

        public void StartProfile(string profileId, int pairId = 1, int targetHz = 72)
        {
            ClearScene();
            _rngState = 42069u;
            _targetHz = targetHz;
            _simTime = 0f;
            _rayAccum = 0f;
            _rampElapsed = 0f;
            _rampStepDeltas.Clear();
            _rampFailStreak = 0;

            int initialCount = 100;
            int transparentLayers = 0;
            _isRamp = false;
            _raycastEnabled = true;
            _shadowsEnabled = false;
            _activeTemplate = lowpolyUnitPrefab;

            switch (profileId)
            {
                case "T0":
                    initialCount = 100;
                    _raycastEnabled = false;
                    break;
                case "T1":
                    initialCount = 100;
                    break;
                case "T2":
                    initialCount = 800;
                    break;
                case "T3":
                    initialCount = 100;
                    _activeTemplate = highpolyUnitPrefab != null ? highpolyUnitPrefab : lowpolyUnitPrefab;
                    _shadowsEnabled = true;
                    transparentLayers = 2;
                    break;
                case "T4":
                    initialCount = 100;
                    _isRamp = true;
                    break;
            }

            if (directionalLight != null)
            {
                directionalLight.shadows = _shadowsEnabled ? LightShadows.Soft : LightShadows.None;
            }

            SpawnUnits(initialCount);
            if (transparentLayers > 0)
            {
                BuildOverdrawLayers(transparentLayers);
            }

            _maxSustainableObjects = initialCount;
            _running = true;

            float wSec = profileId == "T0" ? 0f : warmupSeconds;
            Bench_ConfigureAndStart(profileId, pairId, targetHz, wSec, recordSeconds, _isRamp ? 1 : 0);
        }

        private void ClearScene()
        {
            if (unitsRoot != null)
            {
                for (int i = unitsRoot.childCount - 1; i >= 0; i--)
                    Destroy(unitsRoot.GetChild(i).gameObject);
            }
            if (overdrawRoot != null)
            {
                for (int i = overdrawRoot.childCount - 1; i >= 0; i--)
                    Destroy(overdrawRoot.GetChild(i).gameObject);
            }
            _units.Clear();
            _params.Clear();
        }

        private void SpawnUnits(int count)
        {
            int startIndex = _units.Count;
            for (int i = 0; i < count; i++)
            {
                int idx = startIndex + i;
                GameObject go;
                if (_activeTemplate != null)
                {
                    go = Instantiate(_activeTemplate, unitsRoot);
                }
                else
                {
                    go = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                    go.transform.SetParent(unitsRoot, false);
                    go.transform.localScale = Vector3.one * 0.4f;
                }

                // Ensure collider exists for T2/T1 raycast parity
                if (go.GetComponentInChildren<Collider>() == null)
                {
                    var sc = go.AddComponent<SphereCollider>();
                    sc.radius = 0.2f;
                }

                foreach (var rend in go.GetComponentsInChildren<Renderer>())
                {
                    rend.shadowCastingMode = _shadowsEnabled
                        ? UnityEngine.Rendering.ShadowCastingMode.On
                        : UnityEngine.Rendering.ShadowCastingMode.Off;
                    rend.receiveShadows = _shadowsEnabled;
                }

                int ring = (idx % 5) + 1;
                float radius = 2.2f + ring * ((arenaRadiusMeters - 2.2f) / 5.0f) + (NextRand() - 0.5f) * 0.4f;
                float baseAngle = NextRand() * Mathf.PI * 2f;
                float speed = 0.25f + NextRand() * 0.45f;
                float baseY = arenaHeightMin + NextRand() * (arenaHeightMax - arenaHeightMin);
                float phase = NextRand() * Mathf.PI * 2f;

                go.transform.localPosition = new Vector3(
                    Mathf.Cos(baseAngle) * radius,
                    baseY,
                    Mathf.Sin(baseAngle) * radius
                );

                _units.Add(go.transform);
                _params.Add(new UnitParam
                {
                    radius = radius,
                    baseAngle = baseAngle,
                    speed = speed,
                    baseY = baseY,
                    phase = phase
                });
            }
        }

        private void BuildOverdrawLayers(int layerCount)
        {
            Shader std = Shader.Find("Universal Render Pipeline/Lit") ?? Shader.Find("Standard");
            for (int i = 0; i < layerCount; i++)
            {
                float r = 1.6f + i * 0.35f;
                var cyl = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
                Destroy(cyl.GetComponent<Collider>());
                cyl.transform.SetParent(overdrawRoot, false);
                cyl.transform.localPosition = new Vector3(0f, 1.6f, 0f);
                cyl.transform.localScale = new Vector3(r * 2f, 1.1f, r * 2f);

                var mat = new Material(std);
                Color col = (i % 2 == 0) ? new Color(0.22f, 0.74f, 0.97f, 0.16f) : new Color(0.98f, 0.45f, 0.09f, 0.16f);
                mat.color = col;
                mat.SetFloat("_Mode", 3f); // Transparent
                mat.SetInt("_SrcBlend", (int)UnityEngine.Rendering.BlendMode.SrcAlpha);
                mat.SetInt("_DstBlend", (int)UnityEngine.Rendering.BlendMode.OneMinusSrcAlpha);
                mat.SetInt("_ZWrite", 0);
                mat.renderQueue = 3000;
                cyl.GetComponent<Renderer>().sharedMaterial = mat;
            }
        }

        private void Update()
        {
            if (!_running) return;

            float dt = Mathf.Min(Time.unscaledDeltaTime, 0.1f);
            _simTime += dt;
            float t = _simTime;

            // Analytical orbital animation (exact parity with A-Frame)
            int n = _units.Count;
            for (int i = 0; i < n; i++)
            {
                UnitParam p = _params[i];
                float angle = p.baseAngle + t * p.speed;
                Transform tr = _units[i];
                tr.localPosition = new Vector3(
                    Mathf.Cos(angle) * p.radius,
                    p.baseY + 0.35f * Mathf.Sin(t * 1.5f + p.phase),
                    Mathf.Sin(angle) * p.radius
                );
                tr.localRotation = Quaternion.Euler(
                    (t * 0.7f + p.phase) * Mathf.Rad2Deg,
                    angle * Mathf.Rad2Deg,
                    0f
                );
            }

            // Programmatic 60 Hz raycast burst
            int hits = 0;
            if (_raycastEnabled)
            {
                _rayAccum += dt;
                float rayInterval = 1f / raycastRateHz;
                if (_rayAccum >= rayInterval)
                {
                    _rayAccum -= rayInterval;
                    float sweepAngle = t * 2f;
                    Vector3 dir = new Vector3(Mathf.Cos(sweepAngle), 0f, Mathf.Sin(sweepAngle)).normalized;
                    hits = Physics.RaycastAll(new Vector3(0f, 1.6f, 0f), dir, arenaRadiusMeters + 2f).Length;
                }
            }

            int state = Bench_RecordFrame(n, hits);
            if (state == 3) // done
            {
                _running = false;
                return;
            }

            // Step-ramp breaking-point evaluation (T4)
            if (_isRamp && state == 2) // recording
            {
                _rampStepDeltas.Add(Time.unscaledDeltaTime * 1000f);
                _rampElapsed += dt;
                if (_rampElapsed >= 5f)
                {
                    _rampElapsed = 0f;
                    _rampStepDeltas.Sort();
                    float p95 = _rampStepDeltas.Count > 0
                        ? _rampStepDeltas[Mathf.FloorToInt(_rampStepDeltas.Count * 0.95f)]
                        : 0f;
                    float budget = 1000f / _targetHz;
                    _rampStepDeltas.Clear();

                    if (p95 <= budget)
                    {
                        _maxSustainableObjects = _units.Count;
                        _rampFailStreak = 0;
                    }
                    else
                    {
                        _rampFailStreak++;
                    }

                    if (_rampFailStreak >= 2 || _units.Count >= 1200)
                    {
                        _running = false;
                        Bench_FinishRun();
                    }
                    else
                    {
                        SpawnUnits(50);
                    }
                }
            }
        }
    }
}
