"""할매 대사 어절별 시각 → lines.json 의 words (12/11 사용자: 자막을 한 번에 다 보여 주면 긴장감이 없다, 어절씩).

대사 mp3를 faster-whisper(small, 낱말 시각)로 받아 적고, 화면 글(display_text)의 글자와 맞춰 어절마다 시작 시각을 잡는다.
삐 처리된 어절([삐—]가 든 어절)은 manifest의 beep_span_s 시작으로. 못 맞춘 어절은 앞뒤 사이를 글자 수로 나눠 채운다.
문장 끝(? ! .)에서 자막 쪽을 넘기고, 쉼표에서도 그 쪽이 이미 길면(PAGE_CHARS 글자 넘게) 넘긴다.
결과는 voice_pack/word_times.json 에 저장해 두고(다시 받아 적지 않음), lines.json 의 각 줄에 words = [[초, 어절, 새쪽(0/1)], ...] 로 넣는다.

    python word_times.py   (원본 소재 폴더 ../voice_pack 이 있어야 돌아감)
"""
from __future__ import annotations

import difflib
import json
import re
from pathlib import Path

HERE = Path(__file__).parent
ROOT = HERE.parent
VP = ROOT / "voice_pack"
CACHE = VP / "word_times.json"
PAGE_CHARS = 14
BEEP = "[삐—]"


def plain(s: str) -> str:
    return re.sub(r"[^0-9A-Za-z가-힣]", "", s)


def transcribe_all(items: list[dict]) -> dict:
    cache = json.loads(CACHE.read_text(encoding="utf-8")) if CACHE.exists() else {}
    todo = [it for it in items if it["id"] not in cache]
    if todo:
        from faster_whisper import WhisperModel
        model = WhisperModel("small", device="cpu", compute_type="int8")
        for it in todo:
            # av 버전 충돌로 파일 경로 대신 16kHz 배열을 넘긴다 (CLAUDE.md)
            import librosa
            audio, _sr = librosa.load(str(VP / it["wav"]), sr=16000, mono=True)
            segs, _ = model.transcribe(audio, language="ko", word_timestamps=True,
                                       initial_prompt=it["tts_text"], vad_filter=False)
            words = [[round(w.start, 3), round(w.end, 3), w.word] for s in segs for w in (s.words or [])]
            cache[it["id"]] = words
            print(it["id"], len(words), "words")
        CACHE.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")
    return cache


def align(item: dict, asr: list) -> list:
    text = item["display_text"]
    toks = text.split()
    # 화면 글 글자열(삐 어절은 맞추기에서 뺌) ↔ 받아 적은 글자열
    tchars, towner = [], []
    for k, t in enumerate(toks):
        if BEEP in t:
            continue
        for ch in plain(t):
            tchars.append(ch)
            towner.append(k)
    achars, atime = [], []
    for st, en, w in asr:
        p = plain(w)
        for j, ch in enumerate(p):
            achars.append(ch)
            atime.append(st + (en - st) * j / max(1, len(p)))
    sm = difflib.SequenceMatcher(None, "".join(tchars), "".join(achars), autojunk=False)
    first = {}
    for a, b, n in sm.get_matching_blocks():
        for d in range(n):
            k = towner[a + d]
            if k not in first:
                first[k] = atime[b + d]
            # 어절 첫 글자가 안 맞고 둘째 글자부터 맞으면 그 시각에서 조금 당김
    starts: list[float | None] = []
    for k, t in enumerate(toks):
        if BEEP in t and item.get("beep_span_s"):
            starts.append(float(item["beep_span_s"][0]))
        else:
            starts.append(first.get(k))
    # 빈칸 채우기: 앞뒤 아는 시각 사이를 글자 수 비율로
    n = len(toks)
    dur = float(item["duration_s"])
    known = [i for i, s in enumerate(starts) if s is not None]
    if not known:
        starts = [dur * i / n for i in range(n)]
    else:
        if starts[0] is None:
            starts[0] = 0.0
        if starts[-1] is None:
            starts[-1] = max(starts[i] for i in known) if known[-1] != n - 1 else starts[-1]
        i = 0
        while i < n:
            if starts[i] is None:
                j = i
                while starts[j] is None:
                    j += 1
                a, b = starts[i - 1], starts[j]
                w = [len(plain(toks[x])) or 1 for x in range(i - 1, j)]
                tot = sum(w)
                acc = 0
                for x in range(i, j):
                    acc += w[x - i]
                    starts[x] = a + (b - a) * acc / tot
                i = j
            i += 1
    # 뒤로 가지 않게
    for i in range(1, n):
        starts[i] = max(starts[i], starts[i - 1] + 0.04)
    out = []
    page_len = 0
    prev = ""
    for i, t in enumerate(toks):
        new = 1 if i == 0 or prev.endswith(("?", "!", ".")) or (prev.endswith(",") and page_len >= PAGE_CHARS) else 0
        if new:
            page_len = 0
        page_len += len(t) + 1
        out.append([round(starts[i], 3), t, new])
        prev = t
    return out


def main():
    items = json.loads((VP / "manifest.json").read_text(encoding="utf-8"))["items"]
    asr = transcribe_all(items)
    by = {it["id"]: it for it in items}
    p = HERE / "public" / "data" / "lines.json"
    d = json.loads(p.read_text(encoding="utf-8"))
    for ln in d["lines"]:
        it = by[ln["id"]]
        ln["words"] = align(it, asr[ln["id"]])
        assert " ".join(w[1] for w in ln["words"]) == ln["text"], ln["id"]
    p.write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")
    return d


if __name__ == "__main__":
    d = main()
    for ln in d["lines"][:4] + d["lines"][13:15]:
        print(ln["id"], " ".join(("\n   | " if w[2] else "") + f"{w[0]:.2f}:{w[1]}" for w in ln["words"]))
