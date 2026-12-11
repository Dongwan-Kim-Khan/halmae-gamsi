/**
 * 웹캠 공부 감시 모듈: MediaPipe FaceLandmarker(GPU -> CPU) + Canvas 폴백.
 */

const MEDIAPIPE_BUNDLE =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs";
const MEDIAPIPE_WASM =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm";
const FACE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
// 폰 찾기 (12/11 사용자: 폰을 카메라 앞에 들고 보면 고개가 안 숙여져서 못 잡음) → COCO 'cell phone'
// 아이폰·아이패드는 폰 찾기를 0.6초에 한 번만(무거움), 컴퓨터는 0.3초에 한 번
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const PHONE_EVERY = IS_IOS ? 4 : 2;
const PHONE_LINES = ["distract_01", "distract_05", "distract_01", "distract_03"]; // 01 = "핸드폰에서 뭔 노다지가"

const SENSITIVITY_PRESETS = {
  mild: {
    yawDiff: 0.21,
    pitchDownDiff: 0.14,
    blinkScore: 0.56,
    lookDownScore: 0.62,
    distractHoldMs: 3200,
    phoneHoldMs: 2000,
    sleepHoldMs: 2800,
    awayHoldMs: 4200,
  },
  normal: {
    yawDiff: 0.15,
    pitchDownDiff: 0.10,
    blinkScore: 0.46,
    lookDownScore: 0.52,
    distractHoldMs: 2200,
    phoneHoldMs: 1100,
    sleepHoldMs: 2000,
    awayHoldMs: 3000,
  },
  spicy: {
    yawDiff: 0.11,
    pitchDownDiff: 0.075,
    blinkScore: 0.38,
    lookDownScore: 0.44,
    distractHoldMs: 1400,
    phoneHoldMs: 700,
    sleepHoldMs: 1300,
    awayHoldMs: 2000,
  },
};

// 시작 화면에 있는 동안 얼굴 감시에 필요한 파일을 미리 받아 둔다(누르고 나서 기다리지 않게)
export function prefetchVision() {
  const go = () => {
    for (const u of [MEDIAPIPE_BUNDLE, FACE_MODEL_URL, MEDIAPIPE_WASM + "/vision_wasm_internal.js", MEDIAPIPE_WASM + "/vision_wasm_internal.wasm"]) {
      fetch(u, { priority: "low" }).catch(() => {});
    }
  };
  if ("requestIdleCallback" in window) requestIdleCallback(go, { timeout: 3000 });
  else setTimeout(go, 1500);
}

export function createVisionWatcher({
  videoEl,
  onStatus = null,
  onEvent = null,
  onFace = null, // (box | null) 얼굴 칸 {x,y,w,h} 0~1 (카메라 화면 기준)
}) {
  let autoCalibLeft = 0; // 켠 직후 몇 프레임은 지금 자세를 기준으로 삼음
  let stream = null;
  let landmarker = null;
  let phoneTick = 0;
  let phoneAccumMs = 0;
  let phoneSeenAt = 0; // 마지막으로 폰이 보인 시각 (폰이 얼굴을 가려도 '자리 비움'으로 안 치게)
  let phoneCount = 0;
  let mode = "idle"; // "mediapipe" | "canvas" | "idle"
  let running = false;
  let monitoring = false;
  let timerId = 0;
  let timerWin = null;
  let sensitivity = "normal";

  let baseYaw = 0.0;
  let basePitch = 0.18;
  let lastPose = null;

  let awayAccumMs = 0;
  let sleepAccumMs = 0;
  let distractAccumMs = 0;
  let wasLongAway = false;
  let lastTickTs = 0;

  // Canvas fallback state
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 48;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  let prevLuma = null;
  let darkAccumMs = 0;

  async function initLandmarker() {
    if (landmarker) return true;
    try {
      const visionMod = await import(MEDIAPIPE_BUNDLE);
      const { FilesetResolver, FaceLandmarker } = visionMod;
      const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM);

      for (const delegate of ["GPU", "CPU"]) {
        try {
          landmarker = await FaceLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: FACE_MODEL_URL,
              delegate,
            },
            outputFaceBlendshapes: true,
            runningMode: "VIDEO",
            numFaces: 1,
          });
          mode = "mediapipe";
          // 폰 찾기 일꾼은 얼굴 감시가 돌고 1초 뒤에 (일꾼이라 화면은 안 멈춤)
          setTimeout(initPhoneDetector, 1000);
          return true;
        } catch {}
      }
    } catch {}
    mode = "canvas";
    return false;
  }

  // 폰 찾기는 일꾼(phone-worker.js)에서: 화면 쪽은 카메라 한 장을 작게 떠서 넘기기만 한다
  let phoneWorker = null;
  let phoneReady = false;
  let phoneBusy = false;
  function initPhoneDetector() {
    if (phoneWorker) return;
    try {
      phoneWorker = new Worker(new URL("./phone-worker.js", import.meta.url), { type: "module" });
    } catch {
      return;
    }
    phoneWorker.onmessage = (e) => {
      const m = e.data;
      if (m.type === "ready") phoneReady = !!m.ok;
      else if (m.type === "result") {
        phoneBusy = false;
        const area = m.w * m.h;
        // 책상에 누워 있는 작은 폰은 빼고, 손에 들어 화면 0.6% 넘게 크게 보이는 폰만
        if (m.boxes.some((b) => b.score >= 0.3 && (b.w * b.h) / area >= 0.006)) phoneSeenAt = performance.now();
      }
    };
    phoneWorker.onerror = () => { phoneReady = false; };
    phoneWorker.postMessage({ type: "init" });
  }
  function sendPhoneFrame() {
    if (!phoneReady || phoneBusy || !videoEl.videoWidth) return;
    phoneBusy = true;
    const w = 480;
    const h = Math.round((w * videoEl.videoHeight) / videoEl.videoWidth);
    createImageBitmap(videoEl, { resizeWidth: w, resizeHeight: h })
      .then((bitmap) => phoneWorker.postMessage({ type: "frame", bitmap, w, h }, [bitmap]))
      .catch(() => { phoneBusy = false; });
  }

  // 폰이 보이면 true
  function checkPhone(nowMs, dt) {
    if (!phoneReady) return false;
    const preset = SENSITIVITY_PRESETS[sensitivity] || SENSITIVITY_PRESETS.normal;
    phoneTick += 1;
    if (phoneTick % PHONE_EVERY === 0) sendPhoneFrame();
    const recent = nowMs - phoneSeenAt < 700;
    if (recent) phoneAccumMs += dt;
    else phoneAccumMs = Math.max(0, phoneAccumMs - dt * 1.5);
    if (phoneAccumMs >= preset.phoneHoldMs) {
      emitStatus("alert", "폰 적발", "폰 들고 있음", 100);
      if (monitoring && onEvent) onEvent("distract", { line: PHONE_LINES[phoneCount++ % PHONE_LINES.length] });
      phoneAccumMs = preset.phoneHoldMs * 0.3;
      return true;
    }
    if (recent) {
      emitStatus("warn", "폰 의심", "폰이 보임", (phoneAccumMs / preset.phoneHoldMs) * 100);
      return true;
    }
    return false;
  }

  function extractBlendshapeMap(result) {
    const map = {};
    const list = result?.faceBlendshapes?.[0]?.categories;
    if (!list) return map;
    for (const c of list) {
      map[c.categoryName] = c.score;
    }
    return map;
  }

  function computeHeadRatios(lm) {
    // 1: nose tip, 33: left eye outer, 263: right eye outer, 152: chin, 10: forehead
    const nose = lm[1];
    const leftEdge = lm[234] || lm[33];
    const rightEdge = lm[454] || lm[263];
    const top = lm[10];
    const chin = lm[152];

    const faceWidth = Math.max(0.04, Math.hypot(rightEdge.x - leftEdge.x, rightEdge.y - leftEdge.y));
    const faceMidX = 0.5 * (leftEdge.x + rightEdge.x);
    const yawRatio = (nose.x - faceMidX) / faceWidth;

    const faceHeight = Math.max(0.05, chin.y - top.y);
    const eyeMidY = 0.5 * (lm[33].y + lm[263].y);
    const pitchRatio = (nose.y - eyeMidY) / faceHeight;

    // Fallback eye openness ratio (if blendshapes unavailable)
    const leftEyeH = Math.abs(lm[159].y - lm[145].y);
    const rightEyeH = Math.abs(lm[386].y - lm[374].y);
    const eyeOpenRatio = (leftEyeH + rightEyeH) / (2 * faceHeight);

    return { yawRatio, pitchRatio, eyeOpenRatio };
  }

  function resetAccumulators() {
    awayAccumMs = 0;
    sleepAccumMs = 0;
    distractAccumMs = 0;
    phoneAccumMs = 0;
  }

  function emitStatus(chipState, chipText, detailText, meterPct) {
    if (onStatus) {
      onStatus({
        mode,
        chipState, // "idle" | "focused" | "warn" | "alert"
        chipText,
        detailText,
        meterPct: Math.max(0, Math.min(100, Math.round(meterPct))),
      });
    }
  }

  function processMediaPipeFrame(nowMs, dt) {
    const preset = SENSITIVITY_PRESETS[sensitivity] || SENSITIVITY_PRESETS.normal;
    let res;
    try {
      res = landmarker.detectForVideo(videoEl, nowMs);
    } catch {
      return;
    }

    const lm = res?.faceLandmarks?.[0];
    const phoneNow = autoCalibLeft > 0 ? false : checkPhone(nowMs, dt);
    if (onFace) {
      if (lm) {
        let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
        for (const p of lm) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
        onFace({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
      } else onFace(null);
    }
    if (!lm && phoneNow) {
      // 폰이 얼굴을 가린 것: 자리 비움으로 세지 않음
      awayAccumMs = 0;
      return;
    }
    if (!lm) {
      sleepAccumMs = Math.max(0, sleepAccumMs - dt * 1.5);
      distractAccumMs = Math.max(0, distractAccumMs - dt * 1.5);
      awayAccumMs += dt;
      if (awayAccumMs > 5000) wasLongAway = true;

      const pct = (awayAccumMs / preset.awayHoldMs) * 100;
      if (awayAccumMs >= preset.awayHoldMs) {
        emitStatus("alert", "자리 비움", "책상에서 이탈함", 100);
        if (monitoring && onEvent) onEvent("away");
        awayAccumMs = preset.awayHoldMs * 0.4;
      } else {
        emitStatus("warn", "얼굴 탐색 중", "카메라에 얼굴이 안 잡힘", pct);
      }
      return;
    }

    if (wasLongAway && awayAccumMs >= 1200) {
      wasLongAway = false;
      if (monitoring && onEvent) onEvent("away_return");
    }
    awayAccumMs = 0;

    const pose = computeHeadRatios(lm);
    lastPose = pose;
    if (autoCalibLeft > 0) {
      autoCalibLeft -= 1;
      baseYaw = baseYaw * 0.7 + pose.yawRatio * 0.3;
      basePitch = basePitch * 0.7 + pose.pitchRatio * 0.3;
      if (autoCalibLeft === 0) resetAccumulators();
      emitStatus("focused", "자세 맞추는 중", "", 0);
      return;
    }
    if (phoneNow) {
      sleepAccumMs = 0;
      distractAccumMs = 0;
      return;
    }
    const bs = extractBlendshapeMap(res);

    const blinkLeft = bs.eyeBlinkLeft ?? (pose.eyeOpenRatio < 0.018 ? 0.7 : 0.1);
    const blinkRight = bs.eyeBlinkRight ?? (pose.eyeOpenRatio < 0.018 ? 0.7 : 0.1);
    const avgBlink = 0.5 * (blinkLeft + blinkRight);
    const lookDown = 0.5 * ((bs.eyeLookDownLeft ?? 0) + (bs.eyeLookDownRight ?? 0));

    const yawDelta = Math.abs(pose.yawRatio - baseYaw);
    const pitchDelta = pose.pitchRatio - basePitch;

    const isSleeping = avgBlink >= preset.blinkScore || (pitchDelta > preset.pitchDownDiff * 1.4 && avgBlink >= preset.blinkScore * 0.8);
    const isDistracted =
      yawDelta >= preset.yawDiff ||
      pitchDelta >= preset.pitchDownDiff ||
      lookDown >= preset.lookDownScore;

    if (isSleeping) {
      sleepAccumMs += dt;
      distractAccumMs = Math.max(0, distractAccumMs - dt);
      const pct = (sleepAccumMs / preset.sleepHoldMs) * 100;
      if (sleepAccumMs >= preset.sleepHoldMs) {
        emitStatus("alert", "졸음 감지", "눈 감고 꾸벅꾸벅 조는 중", 100);
        if (monitoring && onEvent) onEvent("sleep");
        sleepAccumMs = preset.sleepHoldMs * 0.35;
      } else {
        emitStatus("warn", "눈 감음 의심", "졸지 말고 눈 떠", pct);
      }
      return;
    }

    sleepAccumMs = Math.max(0, sleepAccumMs - dt * 1.5);

    if (isDistracted) {
      distractAccumMs += dt;
      const pct = (distractAccumMs / preset.distractHoldMs) * 100;
      const reason = yawDelta >= preset.yawDiff ? "고개 딴 데 돌림" : "아래(폰) 쳐다보는 중";
      if (distractAccumMs >= preset.distractHoldMs) {
        emitStatus("alert", "딴짓 적발", reason, 100);
        if (monitoring && onEvent) onEvent("distract");
        distractAccumMs = preset.distractHoldMs * 0.35;
      } else {
        emitStatus("warn", "딴짓 의심", reason, pct);
      }
      return;
    }

    distractAccumMs = Math.max(0, distractAccumMs - dt * 2.0);
    const residualPct = Math.max(
      (distractAccumMs / preset.distractHoldMs) * 100,
      (sleepAccumMs / preset.sleepHoldMs) * 100
    );
    emitStatus("focused", "집중 중", "눈 똑바로 뜨고 공부 중", residualPct);
  }

  function processCanvasFallbackFrame(dt) {
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const total = canvas.width * canvas.height;
    let sumLuma = 0;
    let diffSum = 0;
    const curLuma = new Uint8Array(total);
    for (let i = 0, p = 0; i < total; i += 1, p += 4) {
      const y = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
      curLuma[i] = y;
      sumLuma += y;
      if (prevLuma) diffSum += Math.abs(y - prevLuma[i]);
    }
    prevLuma = curLuma;

    const avgBrightness = sumLuma / total;
    const avgMotion = diffSum / total;

    if (avgBrightness < 16) {
      darkAccumMs += dt;
      if (darkAccumMs >= 3000) {
        emitStatus("alert", "카메라 가림", "렌즈 가리지 마라", 100);
        if (monitoring && onEvent) onEvent("away");
        darkAccumMs = 1200;
      } else {
        emitStatus("warn", "화면 어두움", "카메라 가림 확인 중", (darkAccumMs / 3000) * 100);
      }
      return;
    }
    darkAccumMs = 0;
    const pct = Math.min(100, avgMotion * 3.5);
    if (avgMotion > 18) {
      emitStatus("warn", "움직임 큼", "간이 감지 모드 (자리 이동 의심)", pct);
    } else {
      emitStatus("focused", "감시 연결됨", "간이 감지 모드 작동 중", pct);
    }
  }

  function loop() {
    if (!running) return;
    const now = performance.now();
    const dt = lastTickTs ? Math.min(400, now - lastTickTs) : 140;
    lastTickTs = now;

    if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
      if (mode === "mediapipe" && landmarker) {
        processMediaPipeFrame(now, dt);
      } else {
        processCanvasFallbackFrame(dt);
      }
    }

    timerWin = videoEl.ownerDocument.defaultView || window; // 카메라 화면이 든 창의 타이머(작은 창으로 옮겨도 안 느려짐)
    timerId = timerWin.setTimeout(loop, 145);
  }

  return {
    get isCameraOn() {
      return running;
    },
    get mode() {
      return mode;
    },
    async startCamera() {
      if (running) return { ok: true, mode };
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("이 브라우저에서는 카메라 접근(getUserMedia)을 지원하지 않아.");
      }
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 640 },
          height: { ideal: 360 },
        },
        audio: false,
      });
      videoEl.srcObject = stream;
      await videoEl.play();
      await initLandmarker();
      resetAccumulators();
      autoCalibLeft = 14;
      lastTickTs = 0;
      running = true;
      loop();
      return { ok: true, mode };
    },
    stopCamera() {
      running = false;
      if (timerId) {
        try { (timerWin || window).clearTimeout(timerId); } catch {}
        timerId = 0;
      }
      if (stream) {
        for (const t of stream.getTracks()) t.stop();
        stream = null;
      }
      videoEl.srcObject = null;
      prevLuma = null;
      resetAccumulators();
      mode = "idle";
      emitStatus("idle", "대기 중", "딴짓 누적 게이지", 0);
    },
    kick() {
      // 카메라 화면을 다른 창으로 옮긴 뒤: 예약한 타이머를 새 창으로
      if (!running) return;
      try { (timerWin || window).clearTimeout(timerId); } catch {}
      try { videoEl.play(); } catch {}
      loop();
    },
    setMonitoring(active) {
      monitoring = Boolean(active);
      if (!monitoring) {
        resetAccumulators();
      }
    },
    setSensitivity(level) {
      if (SENSITIVITY_PRESETS[level]) {
        sensitivity = level;
      }
    },
    calibrate() {
      if (!lastPose) return false;
      baseYaw = lastPose.yawRatio;
      basePitch = lastPose.pitchRatio;
      resetAccumulators();
      emitStatus("focused", "자세 기준 저장됨", "지금 자세 기준으로 감시 시작", 0);
      return true;
    },
  };
}
