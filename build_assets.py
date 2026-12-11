"""할매 감시방 v2 에셋 만들기 (12/11 밤).

영상 조각(색 맞춤 + ✦ 지우기) → public/assets/clips/*.mp4
자세별 말하기 그림(입 3단계 × 눈/팔) → public/assets/puppet/<자세>/*.jpg
대사 24줄 mp3 + 프레임별 입·팔 박자(24fps) → public/assets/audio/*.mp3 + public/data/lines.json
효과음·배경 소리 → public/assets/sfx/*.mp3

    python build_assets.py   (원본 소재 폴더 ../puppet_test, ../state_videos, ../voice_pack, ../sfx 가 있어야 돌아감)
"""
from __future__ import annotations

import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from PIL import Image, ImageFilter

HERE = Path(__file__).parent
ROOT = HERE.parent
PT = ROOT / "puppet_test"
sys.path.insert(0, str(PT))
import render_test2 as r2  # noqa: E402
import render_test4 as r4  # noqa: E402
import render_test5 as r5  # noqa: E402

PUB = HERE / "public"
FPS = 24
SFX = ROOT / "sfx" / "pixabay"

# (이름, 프레임 목록, 색 맞춤 기준(like))
CLIPS = [
    ("idle_watch", list(range(0, 120)), None),
    ("knee_slap", list(range(0, 72)), None),
    ("act_headshake", list(range(0, 72)), None),
    ("tr_watch_scold", r5.SCOLD_IDX, None),
    ("tr_scold_watch_b", list(range(26, 72)), "tr_watch_scold"),
    ("tr_watch_rest", list(range(0, 96)), None),
    ("rest", list(range(0, 120)), None),
    ("tr_rest_watch", list(range(0, 96)), None),
    ("tr_watch_meal", list(range(0, 120)), None),
    ("tr_meal_watch_b", list(range(0, 96)), "tr_watch_meal"),
]
POSE_OF = {"intro": "watch", "sleep": "watch", "away": "watch", "late_night": "watch",
           "distract": "scold", "tab_escape": "scold", "meal": "meal", "break_praise": "rest"}


def write_jpg(arr: np.ndarray, path: Path, mask):
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(r2.clean(arr, mask)).save(path, quality=86, optimize=True)


def encode_clip(name, frames, mask):
    out = PUB / "assets" / "clips" / f"{name}.mp4"
    out.parent.mkdir(parents=True, exist_ok=True)
    p = subprocess.Popen(["ffmpeg", "-nostdin", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "720x1280",
                          "-r", str(FPS), "-i", "-", "-c:v", "libx264", "-preset", "slow", "-crf", "24", "-profile:v", "high",
                          "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", str(out)], stdin=subprocess.PIPE)
    for f in frames:
        p.stdin.write(r2.clean(f, mask).tobytes())
    p.stdin.close()
    p.wait()
    return out


def face_pose_frames(base, pose):
    """찻잔·밥상 자세: 바탕(입 다묾)에 반쯤 연 입·크게 연 입."""
    ref = base[r5.CY0:r5.CY0 + r5.SZ, r5.CX0:r5.CX0 + r5.SZ].astype(np.float32)
    m = r2.soft_mask(150, 190, 56, 46, 10, (r5.SZ, r5.SZ))
    out = {"closed": base}
    for st in ("mid", "open"):
        sp = r5.sprite(PT / f"mouth_{pose}_{st}.png", ref)
        ring = (m[..., 0] > 0.15) & (m[..., 0] < 0.6)
        sp = np.clip(sp + (ref[ring].mean(0) - sp[ring].mean(0)), 0, 255)
        fr = base.copy()
        fr[r5.CY0:r5.CY0 + r5.SZ, r5.CX0:r5.CX0 + r5.SZ] = np.clip(ref * (1 - m) + sp * m, 0, 255).astype(np.uint8)
        out[st] = fr
    return out


def sfx(name, src, ss, dur, peak_db, af=""):
    out = PUB / "assets" / "sfx" / f"{name}.mp3"
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = HERE / "_tmp.wav"
    chain = ",".join(x for x in [af, "aresample=48000"] if x)
    subprocess.run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-ss", str(ss), "-t", str(dur), "-i", str(SFX / src),
                    "-af", chain, "-ac", "1", str(tmp)], check=True)
    a, sr = sf.read(tmp, dtype="float32")
    a = a * (10 ** (peak_db / 20) / (np.abs(a).max() + 1e-9))
    f = int(0.02 * sr)
    a[-f:] *= np.linspace(1, 0, f)
    sf.write(tmp, a, sr)
    subprocess.run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", str(tmp), "-c:a", "libmp3lame", "-q:a", "4", str(out)], check=True)
    tmp.unlink()


def ambience(name, src, ss, dur, rms_db):
    """배경 소리 고리: 끝 2초를 처음과 겹쳐 녹여서 이음매 없이 돈다. 소리 크기는 RMS로 맞춤."""
    out = PUB / "assets" / "sfx" / f"{name}.mp3"
    raw = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-ss", str(ss), "-t", str(dur + 2), "-i", str(SFX / src),
                          "-f", "f32le", "-ac", "2", "-ar", "44100", "-"], capture_output=True, check=True).stdout
    a = np.frombuffer(raw, np.float32).reshape(-1, 2).copy()
    sr, x = 44100, 2 * 44100
    body, tail = a[:-x].copy(), a[-x:]
    w = np.linspace(0, 1, x)[:, None]
    body[:x] = body[:x] * w + tail * (1 - w)
    body *= 10 ** (rms_db / 20) / (np.sqrt((body ** 2).mean()) + 1e-9)
    tmp = HERE / "_tmp.wav"
    sf.write(tmp, np.clip(body, -1, 1), sr)
    subprocess.run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", str(tmp), "-c:a", "libmp3lame", "-b:a", "96k", str(out)], check=True)
    tmp.unlink()


def main():
    mask = r2.star_mask()
    PUB.mkdir(parents=True, exist_ok=True)
    vids = {}
    for name, idx, like in CLIPS:
        v = r4.load_clip(name, like=like)
        vids[name] = v
        out = encode_clip(name, [v[i] for i in idx], mask)
        print(f"clip {name}: {len(idx)} frames, {out.stat().st_size // 1024} KB")

    # ── 자세별 말하기 그림
    bases = {"watch": vids["idle_watch"][0], "scold": vids["tr_watch_scold"][95],
             "rest": vids["tr_watch_rest"][95], "meal": vids["tr_watch_meal"][119]}
    pdir = PUB / "assets" / "puppet"
    tf = r2.talk_frames(bases["watch"])
    for (mo, ey), fr in tf.items():
        write_jpg(fr, pdir / "watch" / f"{mo[0]}{'s' if ey == 'shut' else 'o'}.jpg", mask)   # co/cs/mo/ms/oo/os
    sf_ = r5.scold_talk_frames(bases["scold"])
    layers = r5.arm_layers(bases["scold"])
    for mo, fr in sf_.items():
        for arm in ("base", "jab", "back"):
            write_jpg(r5.with_arm(fr, arm, layers), pdir / "scold" / f"{mo[0]}{ {'base': 'b', 'jab': 'j', 'back': 'k'}[arm]}.jpg", mask)   # 입(c/m/o)+팔(b/j/k)
    for pose in ("rest", "meal"):
        for mo, fr in face_pose_frames(bases[pose], pose).items():
            write_jpg(fr, pdir / pose / f"{mo[0]}.jpg", mask)
    print("puppet frames:", sum(1 for _ in pdir.rglob("*.jpg")))

    # ── 대사: mp3 복사 + 입·팔 박자
    man = json.loads((ROOT / "voice_pack" / "manifest.json").read_text(encoding="utf-8"))
    adir = PUB / "assets" / "audio"
    adir.mkdir(parents=True, exist_ok=True)
    lines = []
    keep = r2.LEAD
    r2.LEAD = 0.0
    for it in man["items"]:
        wav, sr = sf.read(ROOT / "voice_pack" / it["wav"], dtype="float32")
        wav = wav.mean(1) if wav.ndim > 1 else wav
        n = int(math.ceil(len(wav) / sr * FPS)) + 4
        beep = it["beep_span_s"] if it.get("beep_span_s") else None
        mouth = "".join(s[0] for s in r2.mouth_track(wav, sr, n, beep))          # c/m/o
        arm = "".join({"base": "b", "jab": "j", "back": "k"}[a] for a in r5.arm_track(wav, sr, n, 0.0))
        shutil.copy(ROOT / "voice_pack" / it["mp3"], adir / f"{it['id']}.mp3")
        lines.append({"id": it["id"], "category": it["category"], "pose": POSE_OF[it["category"]],
                      "text": it["display_text"], "duration": round(len(wav) / sr, 3),
                      "beep": it.get("beep_span_s"), "mouth": mouth, "arm": arm})
    r2.LEAD = keep
    (PUB / "data").mkdir(exist_ok=True)
    meta = {"fps": FPS, "voiceAtFrame": r5.SCOLD_IDX.index(r5.VOICE_AT),
            "clips": {n: {"frames": len(i)} for n, i, _ in CLIPS},
            # 효과음: 영상 안 프레임(내보낸 영상 기준)
            "clipSfx": {"knee_slap": [[43, "slap"]], "tr_watch_rest": [[33, "cup"]], "tr_rest_watch": [[34, "cup"]],
                        "tr_watch_meal": [[58, "table_slide"], [75, "dish"]], "tr_meal_watch_b": [[44, "table_slide"]]},
            "lines": lines}
    (PUB / "data" / "lines.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    print("lines:", len(lines))

    # ── 효과음·배경
    sfx("slap", "slap_46792.mp3", 0.08, 0.6, -6)
    sfx("cup", "cup_table_91925.mp3", 0.085, 0.47, -16)
    sfx("table_slide", "table_chest_slid_90317.mp3", 0.08, 0.85, -12)
    sfx("dish", "dish_put_80565.mp3", 1.78, 0.45, -14)
    sfx("click", "ui_wood_click_634791.mp3", 0.012, 0.2, -12)   # 버튼 누를 때 나무 똑 (12/11)
    ambience("amb_fire", "amb_fire_stove_6468.mp3", 5, 40, -30)
    ambience("amb_crickets", "amb_crickets_22484.mp3", 5, 40, -34)
    ambience("amb_rain", "amb_rain_tile_14515.mp3", 30, 40, -30)
    tot = sum(f.stat().st_size for f in PUB.rglob("*") if f.is_file())
    print(f"public total {tot / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
