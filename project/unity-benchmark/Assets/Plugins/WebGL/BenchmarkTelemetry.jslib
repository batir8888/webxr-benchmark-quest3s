mergeInto(LibraryManager.library, {
  Bench_MarkFirstRender: function () {
    if (window.WebXRBenchmarkTelemetry) {
      window.WebXRBenchmarkTelemetry.markFirstRender();
    }
  },
  Bench_MarkXRReady: function () {
    if (window.WebXRBenchmarkTelemetry) {
      window.WebXRBenchmarkTelemetry.markXRReady();
    }
  },
  Bench_ConfigureAndStart: function (profilePtr, pairId, targetHz, warmupSec, recordSec, isRamp) {
    if (!window.WebXRBenchmarkTelemetry) return;
    var profileId = UTF8ToString(profilePtr);
    window.WebXRBenchmarkTelemetry.configure({
      engine: 'unity',
      profileId: profileId,
      pairId: pairId,
      targetHz: targetHz,
      warmupSec: warmupSec,
      recordSec: recordSec,
      isRamp: !!isRamp
    });
    window.WebXRBenchmarkTelemetry.startRun(performance.now());
  },
  Bench_RecordFrame: function (activeObjects, raycastHits) {
    if (!window.WebXRBenchmarkTelemetry) return 0;
    var st = window.WebXRBenchmarkTelemetry.recordFrame(performance.now(), activeObjects, raycastHits);
    if (st === 'warmup') return 1;
    if (st === 'recording') return 2;
    if (st === 'done') return 3;
    return 0;
  },
  Bench_FinishRun: function () {
    if (window.WebXRBenchmarkTelemetry) {
      window.WebXRBenchmarkTelemetry.finishRun();
    }
  }
});
