// 할매 무대: 캔버스 하나에 (1) 미리 만든 영상 조각 (2) 말할 때 사진 인형극(입·눈·팔 그림 바꿔 끼우기)을 이어서 그린다.
// 카메라는 고정, 화면 효과 없음. 조각이 바뀔 때만 0.15초 녹여서 넘긴다.

const FPS = 24;
const W = 720;
const H = 1280;
const FADE_MS = 160;

export async function createStage(canvas, { onSubtitle = () => {}, onBusy = () => {}, onLoad = () => {} } = {}) {
  const ctx = canvas.getContext("2d");
  canvas.width = W;
  canvas.height = H;
  const snap = document.createElement("canvas");
  snap.width = W;
  snap.height = H;
  const snapCtx = snap.getContext("2d");

  const data = await (await fetch("data/lines.json")).json();
  const lines = Object.fromEntries(data.lines.map((l) => [l.id, l]));

  // ── 그림
  const PUPPET = {
    watch: ["co", "cs", "mo", "ms", "oo", "os"],
    scold: ["cb", "cj", "ck", "mb", "mj", "mk", "ob", "oj", "ok"],
    rest: ["c", "m", "o"],
    meal: ["c", "m", "o"],
  };
  const img = {};
  await Promise.all(
    Object.entries(PUPPET).flatMap(([pose, keys]) =>
      keys.map(
        (k) =>
          new Promise((res) => {
            const im = new Image();
            im.onload = () => res();
            im.onerror = () => res();
            im.src = `assets/puppet/${pose}/${k}.jpg`;
            img[`${pose}/${k}`] = im;
          })
      )
    )
  );

  // ── 영상 조각
  // 아이패드 사파리는 preload를 무시해서 처음 틀 때마다 받느라 멈췄다(12/11) → 처음부터 통째로 받아 두고(blob) 그걸 튼다.
  // 다 받기 전에 필요한 조각은 그때 바로 주소로 튼다.
  const vids = {};
  const clipUrl = (n) => `assets/clips/${n}.mp4`;
  for (const name of Object.keys(data.clips)) {
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.setAttribute("playsinline", "");
    v.preload = "auto";
    vids[name] = v;
  }
  function ensureSrc(n) {
    const v = vids[n];
    if (!v.getAttribute("src")) {
      v.src = clipUrl(n);
      v.load();
    }
  }
  const ORDER = ["idle_watch", "tr_watch_scold", "tr_scold_watch_b", "knee_slap", "act_headshake",
    "tr_watch_meal", "tr_meal_watch_b", "tr_watch_rest", "rest", "tr_rest_watch"].filter((n) => vids[n]);
  for (const n of Object.keys(vids)) if (!ORDER.includes(n)) ORDER.push(n);
  (async () => {
    let done = 0;
    for (const n of ORDER) {
      try {
        const b = await (await fetch(clipUrl(n))).blob();
        const v = vids[n];
        const inUse = seg && seg.kind === "clip" && seg.name === n;
        if (!inUse) {
          v.src = URL.createObjectURL(b);
          v.load();
        }
      } catch {}
      onLoad(++done, ORDER.length);
    }
  })();

  // ── 소리 (WebAudio: 아이폰에서도 음량 조절·덮기가 됨)
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  const master = ac.createGain();
  master.connect(ac.destination);
  const voiceGain = ac.createGain();
  const sfxGain = ac.createGain();
  const ambGain = ac.createGain();
  voiceGain.connect(master);
  sfxGain.connect(master);
  ambGain.connect(master);
  ambGain.gain.value = 0.9;
  const bufCache = {};
  function loadBuf(url) {
    if (!bufCache[url]) {
      bufCache[url] = fetch(url)
        .then((r) => r.arrayBuffer())
        .then((b) => new Promise((res, rej) => ac.decodeAudioData(b, res, rej)))
        .catch(() => null);
    }
    return bufCache[url];
  }
  ["slap", "cup", "table_slide", "dish", "click"].forEach((s) => loadBuf(`assets/sfx/${s}.mp3`));

  async function playSfx(name) {
    const buf = await loadBuf(`assets/sfx/${name}.mp3`);
    if (!buf) return;
    const src = ac.createBufferSource();
    src.buffer = buf;
    src.connect(sfxGain);
    src.start();
  }

  // 0.1초 무음 wav (아이폰 소리 길 여는 용)
  function silentWav() {
    const n = 2205, buf = new ArrayBuffer(44 + n * 2), d = new DataView(buf);
    const w = (o, s) => [...s].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
    w(0, "RIFF"); d.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
    d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
    d.setUint32(24, 22050, true); d.setUint32(28, 44100, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true);
    w(36, "data"); d.setUint32(40, n * 2, true);
    return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
  }
  // 전화·다른 앱 때문에 소리가 멈췄으면 다음에 화면을 누를 때 다시 켬
  const wake = () => { if (ac.state !== "running" && ac.state !== "closed") ac.resume().catch(() => {}); };
  ["pointerdown", "touchend", "keydown"].forEach((ev) => document.addEventListener(ev, wake, true));

  let ambSrc = null;
  let ambName = null;
  async function setAmbience(name) {
    if (ambSrc) {
      try { ambSrc.stop(); } catch {}
      ambSrc = null;
    }
    ambName = name;
    if (!name || name === "off") return;
    const buf = await loadBuf(`assets/sfx/amb_${name}.mp3`);
    if (!buf || ambName !== name) return;
    ambSrc = ac.createBufferSource();
    ambSrc.buffer = buf;
    ambSrc.loop = true;
    ambSrc.connect(ambGain);
    ambSrc.start();
  }
  function duck(on) {
    const t = ac.currentTime;
    ambGain.gain.cancelScheduledValues(t);
    ambGain.gain.setTargetAtTime(on ? 0.3 : 0.9, t, on ? 0.08 : 0.6);
  }

  // ── 재생 상태
  let seg = null; // 지금 그리는 조각
  let queue = [];
  // 12/11 사용자: 기다릴 때 무릎 짚는 5초 영상이 계속 돌아서 반복이 티 남
  // → 평소엔 가만히 노려보며 눈만 깜빡이고(사진), 20~40초에 한 번만 그 움직임 영상을 한 번 튼다
  const watchLoop = { kind: "still", pose: "watch", idle: true };
  const FIDGET_MIN = 20000, FIDGET_RAND = 20000;
  let fidgetAt = performance.now() + 9000 + Math.random() * 8000;
  const restLoop = { kind: "clip", name: "rest", loop: true, idle: true }; // 쉬는 시간 동안 찻잔 들고 쉬는 영상
  let idleSeg = watchLoop;
  let fadeFrom = 0; // 녹이기 시작 시각
  let voice = null; // {src, start, line}
  let blinkAt = performance.now() + 2500;
  let muted = false;

  function snapshot() {
    snapCtx.drawImage(canvas, 0, 0);
    fadeFrom = performance.now();
  }

  function startSeg(s) {
    if (seg) snapshot();
    seg = s;
    s.t0 = performance.now();
    s.firedSfx = new Set();
    if (s.kind === "clip") {
      ensureSrc(s.name);
      const v = vids[s.name];
      v.loop = !!s.loop;
      try { v.currentTime = 0; } catch {}
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
    }
    if (s.kind === "talk" && !s.audioStarted) startVoice(s.line);
    onBusy(!s.idle);
  }

  function next() {
    if (seg && seg.kind === "clip") {
      const v = vids[seg.name];
      if (!seg.loop) v.pause();
    }
    const s = queue.shift();
    if (s) startSeg(s);
    else startSeg(idleSeg);
  }

  // 대사 번호표: 받는 중에 다른 대사로 넘어가면 늦게 도착한 앞 대사는 안 튼다
  // (12/11 버그: 작은 창 닫고 알트탭 → 앞 대사가 받는 사이 새 대사가 시작돼 두 목소리가 겹침)
  let voiceTicket = 0;
  async function startVoice(id) {
    const line = lines[id];
    const ticket = ++voiceTicket;
    const buf = await loadBuf(`assets/audio/${id}.mp3`);
    if (!buf || ticket !== voiceTicket) return;
    if (voice) stopVoiceNow();
    const src = ac.createBufferSource();
    src.buffer = buf;
    const g = ac.createGain();   // 대사마다 따로: 끊길 때 이 대사만 줄임
    src.connect(g);
    g.connect(voiceGain);
    const start = ac.currentTime + 0.02;
    src.start(start);
    voice = { src, g, start, line };
    duck(true);
    if (!line.words) onSubtitle(line.text); // 어절 시각이 있으면 그리면서 한 어절씩(frame)
    src.onended = () => {
      if (voice && voice.src === src) {
        voice = null;
        duck(false);
        onSubtitle(null);
      }
    };
  }

  // 다른 상황으로 넘어가며 대사가 끊길 때: 뚝 자르면 '틱' 소리가 나서 0.12초만 줄이며 끊는다
  const CUT_FADE = 0.12;
  function stopVoiceNow() {
    if (!voice) return;
    try { voice.src.onended = null; voice.src.stop(); } catch {}
    voice = null;
  }
  function stopAll() {
    voiceTicket++; // 받는 중인 대사도 취소
    if (voice) {
      const { src, g } = voice;
      const t = ac.currentTime;
      try {
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(g.gain.value, t);
        g.gain.linearRampToValueAtTime(0, t + CUT_FADE);
        src.stop(t + CUT_FADE + 0.01);
      } catch { try { src.stop(); } catch {} }
      voice = null;
      duck(false);
      onSubtitle(null);
    }
    queue = [];
  }

  // ── 그리기
  function drawTalk(s) {
    const pose = s.pose;
    if (!voice) {
      // 소리를 아직 못 불렀으면(받는 중) 다문 입
      ctx.drawImage(img[pose === "watch" ? "watch/co" : pose === "scold" ? "scold/cb" : `${pose}/c`], 0, 0);
      if (performance.now() - s.t0 > 6000) next();
      return;
    }
    const line = voice.line;
    const f = Math.floor((ac.currentTime - voice.start) * FPS);
    const n = line.mouth.length;
    if (f >= n + 6) {
      next();
      return;
    }
    const m = f >= 0 && f < n ? line.mouth[f] : "c";
    let key;
    if (pose === "watch") {
      const now = performance.now();
      if (now > blinkAt + 120) blinkAt = now + 2200 + Math.random() * 2600;
      key = `watch/${m}${now >= blinkAt ? "s" : "o"}`;
    } else if (pose === "scold") {
      const a = f >= 0 && f < n ? line.arm[f] : "b";
      key = `scold/${m}${a}`;
    } else key = `${pose}/${m}`;
    ctx.drawImage(img[key], 0, 0);
  }

  function drawStill(s) {
    const now = performance.now();
    if (now > blinkAt + 120) blinkAt = now + 2200 + Math.random() * 3200;
    ctx.drawImage(img[`watch/c${now >= blinkAt ? "s" : "o"}`], 0, 0);
    if (s === watchLoop && now > fidgetAt && !queue.length) {
      fidgetAt = now + FIDGET_MIN + Math.random() * FIDGET_RAND;
      queue.push({ kind: "clip", name: "idle_watch", idle: true });
      next();
    }
  }

  function drawClip(s) {
    const v = vids[s.name];
    if (v.readyState >= 2) ctx.drawImage(v, 0, 0, W, H);
    else ctx.drawImage(snap, 0, 0);
    const f = Math.floor(v.currentTime * FPS);
    const fx = data.clipSfx[s.name] || [];
    for (const [fr, name] of fx) {
      if (f >= fr && !s.firedSfx.has(fr)) {
        s.firedSfx.add(fr);
        playSfx(name);
      }
    }
    if (s.voiceAt != null && f >= s.voiceAt && !s.voiceFired) {
      s.voiceFired = true;
      startVoice(s.voiceLine);
    }
    if (!s.loop && (v.ended || (v.duration && v.currentTime >= v.duration - 0.01))) next();
    // 아직 못 받아서 8초 넘게 안 움직이면 건너뜀 (멈춘 채 갇히지 않게)
    if (!s.loop && v.readyState < 2 && performance.now() - s.t0 > 8000) next();
    if (s.loop && s.maxMs && performance.now() - s.t0 > s.maxMs) next();
  }

  // 자막: 말한 어절까지만, 문장이 바뀌면 새 쪽 (12/11 사용자: 다음 말이 뭐가 올지 몰라야 재밌다)
  const SUB_LEAD = 0.06;
  function updateWords() {
    const w = voice.line.words;
    const t = ac.currentTime - voice.start + SUB_LEAD;
    let k = -1;
    while (k + 1 < w.length && w[k + 1][0] <= t) k++;
    if (k === voice.k) return;
    voice.k = k;
    if (k < 0) return onSubtitle(null);
    let p = k;
    while (p > 0 && !w[p][2]) p--;
    onSubtitle(w.slice(p, k + 1).map((x) => x[1]).join(" "));
  }

  function frame() {
    if (!seg) startSeg(idleSeg);
    if (voice && voice.line.words) updateWords();
    if (seg.kind === "clip") drawClip(seg);
    else if (seg.kind === "still") drawStill(seg);
    else drawTalk(seg);
    const k = (performance.now() - fadeFrom) / FADE_MS;
    if (k < 1) {
      ctx.globalAlpha = 1 - k;
      ctx.drawImage(snap, 0, 0);
      ctx.globalAlpha = 1;
    }
    schedule();
  }
  // 그리기 박자는 캔버스가 들어 있는 창을 따른다(작은 창으로 옮기면 그 창 기준 → 원래 창을 내려도 안 멈춤)
  let rafWin = null, rafId = 0;
  function schedule() {
    rafWin = canvas.ownerDocument.defaultView || window;
    rafId = rafWin.requestAnimationFrame(frame);
  }
  function kick() {
    try { rafWin && rafWin.cancelAnimationFrame(rafId); } catch {}
    schedule();
  }
  schedule();

  // ── 상황별 순서
  function pick(ids) {
    return ids[Math.floor(Math.random() * ids.length)];
  }
  const byCat = {};
  for (const l of data.lines) (byCat[l.category] ||= []).push(l.id);
  const lastUsed = {};
  function pickLine(cat, only) {
    const pool = (only || byCat[cat]).filter((id) => id !== lastUsed[cat]);
    const id = pick(pool.length ? pool : only || byCat[cat]);
    lastUsed[cat] = id;
    return id;
  }

  function play(kind, opts = {}) {
    stopAll();
    const q = [];
    switch (kind) {
      case "intro":
        q.push({ kind: "talk", pose: "watch", line: pickLine("intro") });
        break;
      case "distract":
      case "tab_escape": {
        const id = opts.line || pickLine(kind);
        q.push({ kind: "clip", name: "tr_watch_scold", voiceAt: data.voiceAtFrame, voiceLine: id });
        q.push({ kind: "talk", pose: "scold", line: id, audioStarted: true });
        q.push({ kind: "clip", name: "tr_scold_watch_b" });
        break;
      }
      case "tab_hidden":
        // 딴 탭으로 가면 화면은 안 보이니(그리기 멈춤) 목소리만 바로 나가게: 감시 자세로 말하기
        q.push({ kind: "talk", pose: "watch", line: pickLine("tab_escape", ["escape_01", "escape_02"]) });
        break;
      case "sleep":
        q.push({ kind: "clip", name: "knee_slap" });
        q.push({ kind: "talk", pose: "watch", line: pickLine("sleep") });
        break;
      case "away":
        q.push({ kind: "clip", name: "act_headshake" });
        q.push({ kind: "talk", pose: "watch", line: pickLine("away", ["away_01", "away_02"]) });
        break;
      case "away_return":
        q.push({ kind: "talk", pose: "watch", line: "away_03" });
        break;
      case "meal":
        q.push({ kind: "clip", name: "tr_watch_meal" });
        q.push({ kind: "talk", pose: "meal", line: pickLine("meal") });
        q.push({ kind: "clip", name: "tr_meal_watch_b" });
        break;
      case "late_night":
        q.push({ kind: "clip", name: "act_headshake" });
        q.push({ kind: "talk", pose: "watch", line: "meal_04" });
        break;
      case "break_start":
        // opts.hold: 진짜 쉬는 시간 → 끝날 때까지 찻잔 들고 쉬는 영상이 돈다(break_end로 끝냄)
        q.push({ kind: "clip", name: "tr_watch_rest" });
        q.push({ kind: "talk", pose: "rest", line: "break_01" });
        if (opts.hold) idleSeg = restLoop;
        else {
          q.push({ kind: "clip", name: "rest", loop: true, maxMs: 5000 });
          q.push({ kind: "talk", pose: "rest", line: "break_02" });
          q.push({ kind: "clip", name: "tr_rest_watch" });
        }
        break;
      case "break_end":
        idleSeg = watchLoop;
        q.push({ kind: "talk", pose: "rest", line: "break_02" });
        q.push({ kind: "clip", name: "tr_rest_watch" });
        break;
      case "praise":
        q.push({ kind: "clip", name: "tr_watch_rest" });
        q.push({ kind: "talk", pose: "rest", line: "praise_01" });
        q.push({ kind: "clip", name: "tr_rest_watch" });
        break;
      case "headshake":
        q.push({ kind: "clip", name: "act_headshake" });
        break;
      default:
        return;
    }
    queue = q;
    next();
  }

  return {
    play,
    click: () => playSfx("click"),
    kick,
    get busy() {
      return !!seg && !seg.idle;
    },
    get resting() {
      return idleSeg === restLoop;
    },
    async unlock() {
      // 아이폰·아이패드 사파리: 무음 모드에서도 소리 나게(playback), 누른 순간 바로 소리 길 열기
      try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch {}
      const resumed = ac.state !== "running" ? ac.resume() : null;
      try {
        const b = ac.createBuffer(1, 1, 22050);
        const s = ac.createBufferSource();
        s.buffer = b;
        s.connect(ac.destination);
        s.start(0);
      } catch {}
      try {
        const a = new Audio(silentWav());
        a.setAttribute("playsinline", "");
        const p = a.play();
        if (p && p.catch) p.catch(() => {});
      } catch {}
      if (resumed) await resumed.catch(() => {});
      Object.values(vids).filter((v) => v.getAttribute("src")).forEach((v) => {
        const p = v.play();
        if (p && p.then) p.then(() => { if (!(seg && seg.kind === "clip" && vids[seg.name] === v)) v.pause(); }).catch(() => {});
      });
    },
    setAmbience,
    get ambience() {
      return ambName;
    },
    setMuted(m) {
      muted = m;
      master.gain.setTargetAtTime(m ? 0 : 1, ac.currentTime, 0.05);
    },
    get muted() {
      return muted;
    },
    lines,
  };
}
