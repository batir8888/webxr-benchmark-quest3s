#if UNITY_EDITOR
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace WebXRBenchmark.Editor
{
    public static class BenchmarkProjectSetup
    {
        [MenuItem("Benchmark/1. Sync Shared GLB Assets")]
        public static void SyncSharedAssets()
        {
            string sharedDir = Path.GetFullPath(Path.Combine(Application.dataPath, "../../shared/assets"));
            string dstDir = Path.Combine(Application.dataPath, "BenchmarkAssets");
            Directory.CreateDirectory(dstDir);

            foreach (string file in Directory.GetFiles(sharedDir, "*.glb"))
            {
                string dest = Path.Combine(dstDir, Path.GetFileName(file));
                File.Copy(file, dest, true);
            }
            AssetDatabase.Refresh();
            Debug.Log("[Benchmark] Synced shared GLB assets to Assets/BenchmarkAssets/");
        }

        [MenuItem("Benchmark/2. Create Benchmark Scene")]
        public static void CreateBenchmarkScene()
        {
            var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);

            // Camera Rig at (0, 1.6, 0)
            var rig = new GameObject("CameraRig");
            var camObj = new GameObject("Main Camera");
            camObj.tag = "MainCamera";
            camObj.transform.SetParent(rig.transform, false);
            camObj.transform.localPosition = new Vector3(0f, 1.6f, 0f);
            var cam = camObj.AddComponent<Camera>();
            cam.clearFlags = CameraClearFlags.SolidColor;
            cam.backgroundColor = new Color(0.06f, 0.09f, 0.16f, 1f);
            cam.nearClipPlane = 0.05f;
            cam.farClipPlane = 100f;

            // Directional Light
            var lightObj = new GameObject("Directional Light");
            lightObj.transform.position = new Vector3(5f, 10f, 5f);
            lightObj.transform.LookAt(Vector3.zero);
            var light = lightObj.AddComponent<Light>();
            light.type = LightType.Directional;
            light.intensity = 1.1f;
            light.shadows = LightShadows.None;

            // Arena Floor
            var floor = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
            floor.name = "ArenaFloor";
            floor.transform.position = new Vector3(0f, -0.05f, 0f);
            floor.transform.localScale = new Vector3(20f, 0.05f, 20f);

            // Containers
            var unitsRoot = new GameObject("UnitsRoot");
            var overdrawRoot = new GameObject("OverdrawRoot");

            // Benchmark Controller
            var ctrlObj = new GameObject("BenchmarkController");
            var ctrl = ctrlObj.AddComponent<BenchmarkController>();
            ctrl.directionalLight = light;
            ctrl.unitsRoot = unitsRoot.transform;
            ctrl.overdrawRoot = overdrawRoot.transform;

            // Auto-wire imported GLB prefabs if present
            ctrl.lowpolyUnitPrefab = AssetDatabase.LoadAssetAtPath<GameObject>("Assets/BenchmarkAssets/lowpoly_unit.glb");
            ctrl.highpolyUnitPrefab = AssetDatabase.LoadAssetAtPath<GameObject>("Assets/BenchmarkAssets/highpoly_unit.glb");

            Directory.CreateDirectory(Path.Combine(Application.dataPath, "Scenes"));
            string scenePath = "Assets/Scenes/Benchmark.unity";
            EditorSceneManager.SaveScene(scene, scenePath);
            EditorBuildSettings.scenes = new[] { new EditorBuildSettingsScene(scenePath, true) };
            Debug.Log("[Benchmark] Created scene at " + scenePath);
        }

        [MenuItem("Benchmark/3. Build WebGL (Quest 3S)")]
        public static void BuildWebGL()
        {
            PlayerSettings.WebGL.template = "PROJECT:WebXRBenchmark";
            PlayerSettings.WebGL.compressionFormat = WebGLCompressionFormat.Brotli;
            PlayerSettings.WebGL.decompressionFallback = false;
            PlayerSettings.colorSpace = ColorSpace.Linear;
            QualitySettings.antiAliasing = 4;

            string outDir = Path.GetFullPath(Path.Combine(Application.dataPath, "../../unity-build"));
            var opts = new BuildPlayerOptions
            {
                scenes = new[] { "Assets/Scenes/Benchmark.unity" },
                locationPathName = outDir,
                target = BuildTarget.WebGL,
                options = BuildOptions.None
            };
            var report = BuildPipeline.BuildPlayer(opts);
            Debug.Log($"[Benchmark] WebGL Build finished: {report.summary.result} -> {outDir}");
        }
    }
}
#endif
