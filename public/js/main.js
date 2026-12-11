import { createStage } from "./stage.js";
import { createVisionWatcher, prefetchVision } from "./vision-watcher.js";

let stageRoot = null; // 작은 창으로 옮겨도 찾을 수 있게 무대 안부터 찾음
const $ = (s) => (stageRoot && stageRoot.querySelector(s)) || document.querySelector(s);
const sub = $("#sub");
const stageEl = $("#stage");
stageRoot = stageEl;
const startEl = $("#start");
const sheet = $("#sheet");
const clockEl = $("#clock");
const camBox = $("#cam");
const faceBox = $("#facebox");
const camVideo = $("#camvideo");
const camLabel = $(".camlabel");

// ── 설정(이 기기에만 저장)
// 12/11: 기본 방 소리를 아궁이 → 귀뚜라미로 바꿈. 예전에 저장된 값은 한 번만 지움 (자막도 기본 켜기로 다시)
try {
  if (localStorage.getItem("halmae.subsVer") !== "2") {
    localStorage.removeItem("halmae.subs");
    localStorage.setItem("halmae.subsVer", "2");
  }
  if (localStorage.getItem("halmae.ambVer") !== "2") {
    localStorage.removeItem("halmae.ambience");
    localStorage.setItem("halmae.ambVer", "2");
  }
} catch {}
const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem("halmae." + k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem("halmae." + k, JSON.stringify(v));
    } catch {}
  },
};
const settings = {
  focusMin: store.get("focusMin", 50),
  breakMin: store.get("breakMin", 10),
  sensitivity: store.get("sensitivity", "normal"),
  ambience: store.get("ambience", "crickets"),
  subs: store.get("subs", "on"), // 12/11 사용자: 어절씩 뜨는 자막으로 바꾸고 기본 켜기
};

let lastSub = null;
function setSub(text) {
  lastSub = text;
  if (!text || settings.subs !== "on") {
    sub.hidden = true;
    sub.textContent = "";
    return;
  }
  sub.hidden = false;
  sub.innerHTML = "";
  text.split(/(\[삐—\])/).forEach((part) => {
    if (part === "[삐—]") {
      const b = document.createElement("span");
      b.className = "beep";
      b.textContent = "삐—";
      sub.appendChild(b);
    } else sub.appendChild(document.createTextNode(part));
  });
}

const loadNote = $("#loadnote");
const stage = await createStage($("#canvas"), {
  onSubtitle: setSub,
  onLoad: (n, total) => {
    loadNote.textContent = n < total ? `할매 영상 받는 중 ${n}/${total}` : "";
  },
});
$("#go").disabled = false;
prefetchVision();
$("#peek").disabled = false;
loadNote.textContent = "할매 영상 받는 중";

// ── 공부 시간 (집중 → 쉬는 시간)
let studying = false;
let phase = "focus"; // focus | break
let phaseStart = 0;
let focusedMs = 0; // 이번 집중에서 딴짓 없이 버틴 시간
let lastTick = 0;
let praised = false;
const fired = {}; // 밥때·새벽 알림을 같은 구간에 한 번만
const cooldown = {};

function fmt(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return (h ? h + ":" : "") + String(m).padStart(2, "0") + ":" + String(ss).padStart(2, "0");
}

function trigger(kind, opts) {
  const now = Date.now();
  if (paused) return false; // 일시정지 중엔 감시·칭찬 다 쉼 (단축키로 직접 트는 건 됨)
  const cd = { distract: 20000, tab_escape: 15000, tab_hidden: 15000, sleep: 25000, away: 30000, away_return: 15000 }[kind] || 0;
  if (cd && cooldown[kind] && now - cooldown[kind] < cd) return false;
  if (stage.busy && !opts?.force) return false;
  if (phase === "break" && studying && ["distract", "sleep", "away", "tab_escape"].includes(kind)) return false;
  cooldown[kind] = now;
  if (["distract", "sleep", "away", "tab_escape"].includes(kind)) {
    focusedMs = 0;
    praised = false;
  }
  stage.play(kind, opts);
  return true;
}

function tick() {
  const now = Date.now();
  const dt = lastTick ? now - lastTick : 0;
  lastTick = now;
  if (studying && paused) {
    phaseStart += dt; // 시계 멈춤
    const len = (phase === "focus" ? settings.focusMin : settings.breakMin) * 60000;
    clockEl.textContent = "멈춤 " + fmt(len - (now - phaseStart));
  } else if (studying) {
    const len = (phase === "focus" ? settings.focusMin : settings.breakMin) * 60000;
    const left = len - (now - phaseStart);
    clockEl.textContent = (phase === "focus" ? "공부 " : "쉬는 시간 ") + fmt(left);
    if (phase === "focus") {
      focusedMs += dt;
      if (!praised && focusedMs > Math.min(25, settings.focusMin * 0.6) * 60000) {
        if (trigger("praise")) praised = true;
      }
      if (left <= 0 && !stage.busy) {
        phase = "break";
        phaseStart = now;
        stage.play("break_start", { hold: true });
      }
    } else if (left <= 0) {
      phase = "focus";
      phaseStart = now;
      focusedMs = 0;
      praised = false;
      stage.play("break_end", { force: true });
    }
    // 밥때·새벽 (실제 시계)
    const d = new Date();
    const hm = d.getHours() * 60 + d.getMinutes();
    const day = d.toDateString();
    const win = hm >= 710 && hm <= 790 ? "lunch" : hm >= 1080 && hm <= 1170 ? "dinner" : hm >= 60 && hm <= 270 ? "night" : null;
    if (win && phase === "focus" && !fired[day + win] && !stage.busy) {
      fired[day + win] = true;
      stage.play(win === "night" ? "late_night" : "meal");
    }
  }
  setTimeout(tick, 500);
}

// ── 카메라 감시
const watcher = createVisionWatcher({
  videoEl: camVideo,
  onEvent: (ev, opts) => {
    if (!studying) return;
    trigger(ev, opts);
  },
  onStatus: (st) => {
    camBox.dataset.state = st.chipState;
    camLabel.textContent = "할매 눈";
  },
  onFace: (b) => {
    if (!b) {
      faceBox.hidden = true;
      return;
    }
    faceBox.hidden = false;
    // 미러링(좌우 반전)된 화면 기준
    faceBox.style.left = (1 - b.x - b.w) * 100 + "%";
    faceBox.style.top = b.y * 100 + "%";
    faceBox.style.width = b.w * 100 + "%";
    faceBox.style.height = b.h * 100 + "%";
  },
});
watcher.setSensitivity(settings.sensitivity);

// ── 창 벗어나기 감시
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (!studying || phase !== "focus" || pipWin) return; // 작은 창을 띄웠으면 딴 창 보는 게 정상
  if (document.hidden) {
    hiddenAt = Date.now();
    trigger("tab_hidden", { force: true });
  } else if (hiddenAt && Date.now() - hiddenAt > 4000) {
    // 돌아오면 삿대질하며 "딴 데서 신나게 구경 잘 허고 오셨대유?"
    setTimeout(() => trigger("tab_escape", { force: true, line: "escape_04" }), 400);
    hiddenAt = 0;
  }
});
document.addEventListener("mouseout", (e) => {
  if (!studying || phase !== "focus" || pipWin) return;
  // 창 닫기 버튼 쪽(위)으로 마우스가 나가면 "할미 창 끄려고 손가락이 근질근질허신가 보네?"
  if (!e.relatedTarget && e.clientY <= 8) trigger("tab_escape", { line: "escape_03" });
});
window.addEventListener("beforeunload", (e) => {
  if (studying) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// ── 일시정지: 잠깐 딴 일 할 때 (버튼 또는 스페이스)
let paused = false;
const pauseBtn = $("#pausebtn");
function setPaused(on) {
  if (!studying) return;
  paused = on;
  watcher.setMonitoring(!on);
  document.body.classList.toggle("paused", on);
  pauseBtn.textContent = on ? "다시 시작" : "일시정지";
  pauseBtn.setAttribute("aria-pressed", String(on));
  toast(on ? "할매도 잠깐 쉬어요. 다시 시작 누르면 이어서 봐요." : "다시 감시 시작!");
}
pauseBtn.addEventListener("click", () => setPaused(!paused));

// ── 시작
async function begin(withCam) {
  await stage.unlock();
  stage.setAmbience(settings.ambience === "auto" ? autoAmb() : settings.ambience);
  startEl.hidden = true;
  document.body.classList.add("running");
  studying = withCam;
  phase = "focus";
  phaseStart = Date.now();
  focusedMs = 0;
  if (withCam) {
    try {
      camBox.hidden = false;
      await watcher.startCamera();
      watcher.setMonitoring(true);
    } catch (err) {
      camBox.hidden = true;
      toast("카메라를 못 켰어요. 창 끄기·딴 탭 감시만 해요.");
    }
    clockEl.hidden = false;
  } else {
    document.body.classList.add("demo");
    openSheet(true);
  }
  setTimeout(() => stage.play("intro"), 600);
}
function autoAmb() {
  const h = new Date().getHours();
  return h >= 19 || h < 6 ? "crickets" : "fire";
}

$("#go").addEventListener("click", () => begin(true));
$("#peek").addEventListener("click", () => begin(false));

// ── 메뉴
// 메뉴: 아래에서 올라오고 내려감 (12/11). 닫혀도 DOM엔 남아 있고 inert로 못 누르게
function openSheet(on) {
  sheet.hidden = false;
  sheet.classList.toggle("open", on);
  sheet.inert = !on;
}
$("#menu").addEventListener("click", () => openSheet(!sheet.classList.contains("open")));
// 버튼 누를 때 나무 '똑' (Pixabay 'UI Click Wooden')
stageEl.addEventListener("pointerdown", (e) => {
  const b = e.target.closest("button");
  if (b && !b.disabled) stage.click();
});
$("#pipback").addEventListener("pointerdown", () => stage.click());
$("#sheetclose").addEventListener("click", () => openSheet(false));
document.querySelectorAll("[data-try]").forEach((b) =>
  b.addEventListener("click", () => {
    const k = b.dataset.try;
    stage.play(k === "break" ? "break_start" : k);
  })
);
function bindSeg(name, key, onChange) {
  stageEl.querySelectorAll(`[data-${name}]`).forEach((b) => {
    if (String(b.dataset[name]) === String(settings[key])) b.setAttribute("aria-pressed", "true");
    b.addEventListener("click", () => {
      stageEl.querySelectorAll(`[data-${name}]`).forEach((x) => x.setAttribute("aria-pressed", "false"));
      b.setAttribute("aria-pressed", "true");
      const v = isNaN(+b.dataset[name]) ? b.dataset[name] : +b.dataset[name];
      settings[key] = v;
      store.set(key, v);
      onChange && onChange(v);
    });
  });
}
bindSeg("amb", "ambience", (v) => stage.setAmbience(v === "auto" ? autoAmb() : v));
bindSeg("sens", "sensitivity", (v) => watcher.setSensitivity(v));
bindSeg("subs", "subs", () => setSub(lastSub));
bindSeg("focus", "focusMin");
bindSeg("brk", "breakMin");
$("#recal").addEventListener("click", () => {
  if (watcher.calibrate()) toast("지금 자세를 기준으로 잡았어요.");
  else toast("카메라에 얼굴이 보여야 해요.");
});
$("#mute").addEventListener("click", () => {
  stage.setMuted(!stage.muted);
  $("#mute").setAttribute("aria-pressed", String(stage.muted));
  $("#mute").textContent = stage.muted ? "소리 켜기" : "소리 끄기";
});

let toastTimer = 0;
function toast(t) {
  const el = $("#toast");
  el.textContent = t;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 2600);
}

// ── 촬영용 단축키: 1~9 상황, Shift+숫자 = 3초 뒤에(혼자 찍을 때 자세 잡을 시간), H 화면 글자 숨기기, C 카메라 창 숨기기
const KEYS = { 1: "intro", 2: "distract", 3: "sleep", 4: "away", 5: "tab_escape", 6: "meal", 7: "late_night", 8: "break_start", 9: "praise" };
const SHIFTED = { "!": 1, "@": 2, "#": 3, "$": 4, "%": 5, "^": 6, "&": 7, "*": 8, "(": 9 };
function onKey(e) {
  if (e.target.closest && e.target.closest("input, textarea")) return;
  if ((e.key === "p" || e.key === "P") && !e.shiftKey) return void togglePip();
  if (e.code === "Space") {
    e.preventDefault();
    return void setPaused(!paused);
  }
  const digit = e.code && e.code.startsWith("Digit") ? e.code.slice(5) : null;
  if (e.shiftKey && (SHIFTED[e.key] || (digit && KEYS[digit]))) {
    const k = KEYS[SHIFTED[e.key] || digit];
    setTimeout(() => stage.play(k), 3000);
    return;
  }
  if (KEYS[e.key]) stage.play(KEYS[e.key]);
  else if (e.key === "h" || e.key === "H") document.body.classList.toggle("clean");
  else if (e.key === "c" || e.key === "C") camBox.classList.toggle("off");
  else if (e.key === "Escape") openSheet(false);
}
document.addEventListener("keydown", onKey);

// ── 작은 창 (Document Picture-in-Picture, 크롬·엣지): 다른 창 위에 할매만 작게 띄워 두고 공부
let pipWin = null;
const canPip = "documentPictureInPicture" in window;
if (canPip) document.body.classList.add("canpip");
async function togglePip() {
  if (pipWin) {
    pipWin.close();
    return;
  }
  if (!canPip) {
    toast("작은 창은 크롬·엣지 컴퓨터에서만 돼요.");
    return;
  }
  try {
    pipWin = await documentPictureInPicture.requestWindow({ width: 300, height: 533 });
  } catch {
    toast("작은 창을 못 열었어요.");
    return;
  }
  const pd = pipWin.document;
  pd.title = "할매 감시방";
  for (const ss of document.styleSheets) {
    try {
      const st = pd.createElement("style");
      st.textContent = [...ss.cssRules].map((r) => r.cssText).join(" ");
      pd.head.append(st);
    } catch {
      if (ss.href) {
        const l = pd.createElement("link");
        l.rel = "stylesheet";
        l.href = ss.href;
        pd.head.append(l);
      }
    }
  }
  pd.body.className = document.body.className;
  pd.body.append(stageEl);
  pd.addEventListener("keydown", onKey);
  document.body.classList.add("inpip");
  $("#pipbtn").textContent = "돌아가기";
  stage.kick();
  watcher.kick();
  pipWin.addEventListener("pagehide", () => {
    document.body.prepend(stageEl);
    document.body.classList.remove("inpip");
    $("#pipbtn").textContent = "작은 창";
    pipWin = null;
    stage.kick();
    watcher.kick();
  });
}
// 몸통 class(clean·running 등)를 작은 창에도 똑같이
new MutationObserver(() => {
  if (pipWin) pipWin.document.body.className = document.body.className;
}).observe(document.body, { attributes: true, attributeFilter: ["class"] });
$("#pipbtn").addEventListener("click", togglePip);
$("#pipback").addEventListener("click", () => pipWin && pipWin.close());

tick();
document.body.classList.add("ready");
