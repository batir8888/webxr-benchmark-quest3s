#if UNITY_EDITOR
using System.Linq;
using System.IO;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEditor.SceneManagement;
using UnityEditor.XR.Management;
using UnityEngine;
using WebXRBenchmark;

namespace WebXRBenchmark.Editor
{
    internal static class BenchmarkProjectSetup
    {
        private const string ScenePath = "Assets/Scenes/Benchmark.unity";

        [MenuItem("Benchmark/Build WebGL (Quest 3S)")]
        public static void BuildWebGL()
        {
            if (EditorUserBuildSettings.activeBuildTarget != BuildTarget.WebGL)
                throw new BuildFailedException("Switch to WebGL before building (or pass -buildTarget WebGL).");
            var xr = XRGeneralSettingsPerBuildTarget.XRGeneralSettingsForBuildTarget(BuildTargetGroup.WebGL);
            if (xr == null || !xr.InitManagerOnStart || xr.Manager == null ||
                !xr.Manager.activeLoaders.Any(loader => loader != null && loader.GetType().FullName == "WebXR.WebXRLoader"))
                throw new BuildFailedException("On the WebGL tab of XR Plug-in Management, enable WebXR Export and Initialize XR on Startup.");

            if (!Application.isBatchMode && !EditorSceneManager.SaveCurrentModifiedScenesIfUserWantsTo())
                return;

            // The project can be opened from a clean clone without generated GLB .meta files.
            // Resolve the current import GUIDs before building, without regenerating the scene.
            var scene = EditorSceneManager.OpenScene(ScenePath, OpenSceneMode.Single);
            var controller = UnityEngine.Object.FindAnyObjectByType<BenchmarkController>();
            if (controller == null)
                throw new BuildFailedException("BenchmarkController is missing from " + ScenePath);

            var low = AssetDatabase.LoadAssetAtPath<GameObject>("Assets/BenchmarkAssets/lowpoly_unit.glb");
            var high = AssetDatabase.LoadAssetAtPath<GameObject>("Assets/BenchmarkAssets/highpoly_unit.glb");
            if (low == null || high == null)
                throw new BuildFailedException("Both benchmark GLBs must import successfully before building.");

            if (controller.lowpolyUnitPrefab != low || controller.highpolyUnitPrefab != high)
            {
                controller.lowpolyUnitPrefab = low;
                controller.highpolyUnitPrefab = high;
                EditorSceneManager.MarkSceneDirty(scene);
                if (!EditorSceneManager.SaveScene(scene))
                    throw new BuildFailedException("Could not save the benchmark's GLB references.");
            }

            PlayerSettings.WebGL.template = "PROJECT:WebXRBenchmark";
            // GitHub Pages does not allow configuring Content-Encoding for precompressed files.
            PlayerSettings.WebGL.compressionFormat = WebGLCompressionFormat.Disabled;
            PlayerSettings.WebGL.decompressionFallback = false;

            var output = Path.GetFullPath(Path.Combine(Application.dataPath, "../../unity-build"));
            var report = BuildPipeline.BuildPlayer(new BuildPlayerOptions
            {
                scenes = new[] { ScenePath },
                locationPathName = output,
                target = BuildTarget.WebGL,
                options = BuildOptions.None
            });
            if (report.summary.result != BuildResult.Succeeded)
                throw new BuildFailedException("WebGL build failed: " + report.summary.result);
            PatchWebXRMainLoop(Path.Combine(output, "Build"));
            var index = File.ReadAllText(Path.Combine(output, "index.html"));
            if (!index.Contains("id=\"btnVR\"") || !index.Contains("id=\"btnCsv\""))
                throw new BuildFailedException("The generated page is missing the WebXR Benchmark template.");
        }

        // WebXR Export 0.25 expects Browser.mainLoop. Unity 6000.6 emits MainLoop separately.
        private static void PatchWebXRMainLoop(string buildDir)
        {
            foreach (var path in Directory.GetFiles(buildDir, "*.framework.js"))
            {
                var framework = File.ReadAllText(path);
                if (!framework.Contains("var MainLoop="))
                    continue;

                var patched = System.Text.RegularExpressions.Regex.Replace(framework,
                    @"(GetBrowserObject\s*=\s*function\s*\(\)\s*\{)\s*return Browser;\s*\}",
                    "$1\n" + @"  if (typeof Browser !== 'undefined' && Browser.mainLoop) return Browser;
  if (typeof MainLoop === 'undefined') throw new Error('WebXR: no Emscripten main loop');
  return {
    mainLoop: MainLoop,
    get requestAnimationFrame() { return MainLoop.requestAnimationFrame; },
    set requestAnimationFrame(fn) { MainLoop.requestAnimationFrame = fn; }
  };
}");
                if (patched != framework)
                    File.WriteAllText(path, patched);
            }
        }
    }
}
#endif
