// 폰 찾기 (COCO 'cell phone')를 화면과 따로 도는 일꾼에서 돌린다.
// 12/11: 화면 쪽에서 돌리니 준비 0.44초 멈춤 + 0.38초마다 60ms씩 붙잡아서 할매 움직임이 끊겼다.
const BUNDLE = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs";
const WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm";
const MODEL = "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite";

// MediaPipe는 일꾼 안에서 wasm 로더를 importScripts로 부르는데, module 일꾼엔 그게 없어서 동기 XHR + 전역 eval로 대신한다
self.importScripts = (...urls) => {
  for (const u of urls) {
    const x = new XMLHttpRequest();
    x.open("GET", u, false);
    x.send();
    (0, eval)(x.responseText);
  }
};

let det = null;
self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === "init") {
    try {
      const { FilesetResolver, ObjectDetector } = await import(BUNDLE);
      const vision = await FilesetResolver.forVisionTasks(WASM);
      for (const delegate of ["GPU", "CPU"]) {
        try {
          det = await ObjectDetector.createFromOptions(vision, {
            baseOptions: { modelAssetPath: MODEL, delegate },
            runningMode: "IMAGE",
            scoreThreshold: 0.3,
            maxResults: 3,
            categoryAllowlist: ["cell phone"],
          });
          self.postMessage({ type: "ready", ok: true, delegate });
          return;
        } catch {}
      }
      self.postMessage({ type: "ready", ok: false });
    } catch (err) {
      self.postMessage({ type: "ready", ok: false, err: String(err) });
    }
  } else if (m.type === "frame") {
    let boxes = [];
    try {
      if (det) {
        const r = det.detect(m.bitmap);
        boxes = (r.detections || []).map((d) => ({
          score: d.categories?.[0]?.score ?? 0,
          w: d.boundingBox?.width || 0,
          h: d.boundingBox?.height || 0,
        }));
      }
    } catch {}
    try { m.bitmap.close(); } catch {}
    self.postMessage({ type: "result", boxes, w: m.w, h: m.h });
  }
};
