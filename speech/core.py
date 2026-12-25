"""Pure logic for speaker naming, term correction and scoring. Needs only pypinyin besides the standard library."""
from __future__ import annotations

import bisect
import csv
import difflib
import math
import re
from dataclasses import dataclass, field
from pathlib import Path

from pypinyin import lazy_pinyin

PENDING = "待确认"
DISCUSSION = "讨论"  # scattered talk nobody needs attributed; a person can also write this in schedule.csv
NOISE = "-1"  # sentences the clustering could not place; never named as a group


def check_data_dir(path: str | None) -> Path:
    """Recordings, voiceprints and the real lexicon must never sit inside a git checkout."""
    if not path:
        raise SystemExit("set MEETING_SPEECH_DATA to a directory outside any git repository")
    p = Path(path).expanduser().resolve()
    for d in (p, *p.parents):
        if (d / ".git").exists():
            raise SystemExit(f"{p} is inside the git repository {d}; move the data out")
    return p


# ---------- lexicon ----------

@dataclass
class Term:
    term: str
    aliases: list[str] = field(default_factory=list)
    owners: list[str] = field(default_factory=list)


def load_terms(path: Path) -> list[Term]:
    """CSV columns: term, aliases (known misrecognitions, '|' separated), owners ('|' separated, optional)."""
    if not path.exists():
        return []
    split = lambda s: [x.strip() for x in (s or "").split("|") if x.strip()]
    with path.open(encoding="utf-8-sig", newline="") as f:
        return [Term(r["term"].strip(), split(r.get("aliases")), split(r.get("owners")))
                for r in csv.DictReader(f) if (r.get("term") or "").strip()]


def hotword_string(terms: list[Term]) -> str:
    # FunASR splits hotwords on spaces, so a multi-word English term becomes several hotwords.
    return " ".join(dict.fromkeys(t.term for t in terms))


def sound_key(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", "".join(lazy_pinyin(s)).lower())


def sound_similarity(a: str, b: str) -> float:
    return difflib.SequenceMatcher(None, sound_key(a), sound_key(b), autojunk=False).ratio()


def apply_aliases(segments: list[dict], terms: list[Term]) -> list[dict]:
    """Replace misrecognitions a person has listed. Longest alias first, in one pass, so output is not re-replaced."""
    table = {a: t.term for t in terms for a in t.aliases if a != t.term}
    if not table:
        return []
    # Alternatives include the terms themselves: an alias inside a correct longer term is left alone.
    words = sorted({*table, *(t.term for t in terms)}, key=len, reverse=True)
    pattern = re.compile("|".join(map(re.escape, words)))
    log = []
    for s in segments:
        def sub(m, s=s):
            wrong = m.group(0)
            if wrong not in table:
                return wrong
            log.append({"id": s["id"], "start": s["start"], "wrong": wrong, "right": table[wrong], "by": "alias"})
            return table[wrong]
        s["text"] = pattern.sub(sub, s["text"])
    return log


def apply_corrections(segments: list[dict], proposals: list[dict], terms: list[Term],
                      min_sound: float = 0.6, heard: dict[int, str] | None = None) -> tuple[list[dict], list[dict]]:
    """Apply model-proposed corrections that pass every check; return (applied, rejected with reason).

    `heard` is what a second transcript says around each segment; words found there may be used besides the lexicon.
    """
    lexicon = {t.term for t in terms}
    by_id = {s["id"]: s for s in segments}
    applied, rejected = [], []
    for p in proposals:
        p = p if isinstance(p, dict) else {}
        sid, wrong, right = p.get("id"), p.get("wrong"), p.get("right")
        seg = by_id.get(sid) if isinstance(sid, int) else None
        if seg is None or not isinstance(wrong, str) or not isinstance(right, str) or not wrong.strip():
            reason = "malformed"
        elif right not in lexicon and not (heard and 2 <= len(right) <= 20 and right in heard.get(sid, "")):
            reason = "not in lexicon"
        elif wrong == right or wrong in lexicon:
            reason = "already a term"
        elif seg["text"].count(wrong) != 1:
            reason = "not found exactly once"
        elif wrong in right:
            reason = "would add words"  # e.g. 学习 → 联邦学习
        elif sound_similarity(wrong, right) < min_sound:
            reason = "does not sound alike"
        elif heard and wrong in heard.get(sid, "") and sound_similarity(wrong, right) < 0.9:
            reason = "both transcripts agree"  # e.g. 知识库 → 知识图谱; 联帮学习 → 联邦学习 sounds the same and passes
        else:
            seg["text"] = seg["text"].replace(wrong, right)
            applied.append({"id": sid, "start": seg["start"], "wrong": wrong, "right": right, "by": "llm"})
            continue
        rejected.append({"id": sid, "wrong": wrong, "right": right, "reason": reason})
    return applied, rejected


# ---------- speakers ----------

def cosine(a: list[float], b: list[float]) -> float:
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(x * x for x in b))
    return sum(x * y for x, y in zip(a, b)) / (na * nb) if na and nb else 0.0


def weighted_mean(vectors: list[list[float]], weights: list[float]) -> list[float]:
    """Mean of unit-normalised vectors, weighted by speech duration."""
    out = [0.0] * len(vectors[0])
    for v, w in zip(vectors, weights):
        n = math.sqrt(sum(x * x for x in v)) or 1.0
        for i, x in enumerate(v):
            out[i] += w * x / n
    return out


def identify(clusters: dict[str, list[float]], voiceprints: dict[str, list[float]], attendees: list[str],
             threshold: float, margin: float) -> dict[str, dict]:
    """Name each cluster from its voiceprint, or leave it pending. Two clusters may be one over-split person."""
    pool = {n: v for n, v in voiceprints.items() if n in attendees}
    out = {}
    for spk, emb in clusters.items():
        if spk == NOISE:
            out[spk] = {"name": None, "by": None, "scores": {}}
            continue
        ranked = sorted(((cosine(emb, v), n) for n, v in pool.items()), reverse=True)
        top = ranked[0][0] if ranked else 0.0
        lead = top - ranked[1][0] if len(ranked) > 1 else top
        ok = bool(ranked) and top >= threshold and lead >= margin
        out[spk] = {"name": ranked[0][1] if ok else None, "by": "voice" if ok else None,
                    "scores": {n: round(s, 3) for s, n in ranked}}
    return out


def parse_clock(s: str) -> float:
    """'75', '1:15' or '1:02:03' → seconds."""
    t = 0.0
    for part in s.strip().replace("：", ":").split(":"):
        t = t * 60 + float(part)
    return t


def person(voice: str) -> str:
    """'甲#2' is a second voice of 甲, e.g. away from the microphone; both are the same person."""
    return voice.split("#")[0]


def load_schedule(path: Path, attendees: list[str], shared: bool = True) -> dict[str, list[tuple[float, float]]]:
    """CSV name,start,end: who speaks in a stretch. A name may have several rows; "甲&乙" means both speak there.

    With shared=False (for voiceprints) rows with several names are left out, and for a person with rows marked in
    the optional `core` column only those are used.
    """
    out: dict[str, list[tuple[float, float]]] = {}
    core: dict[str, list[tuple[float, float]]] = {}
    with path.open(encoding="utf-8-sig", newline="") as f:
        for i, r in enumerate(csv.DictReader(f), 2):
            names = [n.strip() for n in re.split(r"[&＆、/+，,]", r.get("name") or "") if n.strip()]
            if not names:
                continue
            try:
                lo, hi = parse_clock(r["start"]), parse_clock(r["end"])
            except (KeyError, ValueError, AttributeError):
                raise SystemExit(f"{path.name} line {i}: times look like 1:02:03 or 62:03")
            unknown = [n for n in names if n not in attendees and n != DISCUSSION]
            if unknown or hi <= lo:
                raise SystemExit(f"{path.name} line {i}: " + ("end is not after start" if hi <= lo else f"{unknown[0]} is not in the attendee list"))
            if shared or len(names) == 1:
                for name in names:
                    out.setdefault(name, []).append((lo, hi))
                    if (r.get("core") or "").strip():
                        core.setdefault(name, []).append((lo, hi))
    return out if shared else {**out, **core}


def label_rows(segments: list[dict], long: float = 20, longest: float = 120, share: float = 0.15) -> list[dict]:
    """Rows for a person to check: one per long turn, and quick back-and-forth folded into one row with several speakers."""
    turns: list[dict] = []
    for s in segments:
        if turns and turns[-1]["spk"] == s["spk"]:
            turns[-1]["end"] = s["end"]
            turns[-1]["text"] += s["text"]
        else:
            turns.append({"spk": s["spk"], "start": s["start"], "end": s["end"], "text": s["text"]})
    rows: list[dict] = []
    for t in turns:
        single = t["end"] - t["start"] >= long
        if not rows or single or rows[-1]["single"] or t["end"] - rows[-1]["start"] > longest:
            rows.append({"start": t["start"], "end": t["end"], "text": "", "time": {}, "single": single})
        r = rows[-1]
        r["end"], r["text"] = t["end"], r["text"] + t["text"]
        r["time"][t["spk"]] = r["time"].get(t["spk"], 0.0) + t["end"] - t["start"]
    for r in rows:
        total = sum(r["time"].values()) or 1
        r["speakers"] = [k for k, v in sorted(r.pop("time").items(), key=lambda x: -x[1]) if v / total >= share]
        del r["single"]
    return rows


def follow_agenda(votes: list[dict[int, float]], items: int) -> list[int]:
    """Agenda item per chunk of the meeting, never moving backwards, that collects the most votes. Items may be skipped."""
    best, back = [0.0] * items, []
    for v in votes:
        came, top = [], 0
        for j in range(items):
            if best[j] > best[top]:
                top = j
            came.append(top)
        best = [best[came[j]] + v.get(j, 0.0) for j in range(items)]
        back.append(came)
    j = max(range(items), key=lambda k: best[k]) if items else 0
    out = []
    for came in reversed(back):
        out.append(j)
        j = came[j]
    return out[::-1]


def main_voice(vectors: list[list[float]], weights: list[float], keep: float = 0.5) -> list[int]:
    """Indices of the dominant voice: drops other people's interjections inside someone's report."""
    # Start from the most central sentence, not the mean, so a loud minority cannot pull the start point.
    centre = max(vectors, key=lambda v: sum(w * cosine(v, u) for u, w in zip(vectors, weights)))
    idx: list[int] = []
    for _ in range(3):
        idx = [i for i, v in enumerate(vectors) if cosine(v, centre) >= keep]
        if not idx:
            return []
        centre = weighted_mean([vectors[i] for i in idx], [weights[i] for i in idx])
    return idx


def follow_labels(segments: list[dict], labels: dict[str, list[tuple[float, float]]], shortest: float = 8) -> None:
    """A person's labels decide. Outside them the voice result stays only for turns of `shortest` seconds or more."""
    inside = [{n for n, spans in labels.items() for lo, hi in spans if lo <= (s["start"] + s["end"]) / 2 < hi} for s in segments]
    i = 0
    while i < len(segments):
        j = i
        while j < len(segments) and segments[j]["spk"] == segments[i]["spk"]:
            j += 1
        short = segments[j - 1]["end"] - segments[i]["start"] < shortest
        for k in range(i, j):
            named = inside[k]
            if len(named) == 1:
                name = next(iter(named))
                segments[k]["spk"] = NOISE if name == DISCUSSION else name
            elif (named and segments[k]["spk"] not in named) or (not named and short):
                segments[k]["spk"] = NOISE
        i = j


def parse_other_text(text: str, offset: float = 0.0) -> list[dict]:
    """Paragraphs of another tool's transcript: '[12:34] 发言人1: …' or '[1:02:03] …'."""
    out = []
    for m in re.finditer(r"^\[(\d+(?::\d+)+)\]\s*(?:[^:：\n]{1,20}[:：])?\s*(.*(?:\n(?!\[\d+:).*)*)", text, re.M):
        body = re.sub(r"\s*\n\s*", "", m.group(2)).strip()
        if body:
            out.append({"start": parse_clock(m.group(1)) + offset, "text": body})
    return out


def align_text(paragraphs: list[dict], segments: list[dict], end: float, slack: float = 8) -> list[dict]:
    """Give another transcript's clauses the times and speakers of our own segments, by matching characters."""
    ours = []  # (character, time, speaker)
    for s in segments:
        t = re.sub(r"[\W_]+", "", s["text"].lower())
        ours += [(c, s["start"] + (k + 0.5) / len(t) * (s["end"] - s["start"]), s["spk"]) for k, c in enumerate(t)]
    times = [o[1] for o in ours]
    out: list[dict] = []
    for i, p in enumerate(paragraphs):
        lo, hi = p["start"], paragraphs[i + 1]["start"] if i + 1 < len(paragraphs) else end
        a, b = bisect.bisect_left(times, lo - slack), bisect.bisect_right(times, hi + slack)
        spoken = [k for k, c in enumerate(p["text"]) if re.match(r"[^\W_]", c)]
        match = difflib.SequenceMatcher(None, [p["text"][k].lower() for k in spoken], [o[0] for o in ours[a:b]], autojunk=False)
        known = {x + n: a + y + n for x, y, size in match.get_matching_blocks() for n in range(size)}
        # Unmatched characters lie between their matched neighbours.
        points = [(-1, lo), *((x, ours[y][1]) for x, y in sorted(known.items())), (len(spoken), max(hi, lo))]
        when, q = [], 0
        for x in range(len(spoken)):
            while points[q + 1][0] < x:
                q += 1
            (x0, t0), (x1, t1) = points[q], points[q + 1]
            when.append(t0 + (t1 - t0) * (x - x0) / (x1 - x0))
        n = 0
        for clause in re.findall(r"[^，。？！；,?!;]+[，。？！；,?!;]*|[，。？！；,?!;]+", p["text"]):
            size = sum(bool(re.match(r"[^\W_]", c)) for c in clause)
            if not size:
                if out:
                    out[-1]["text"] += clause
                continue
            votes: dict[str, int] = {}
            for x in range(n, n + size):
                if x in known:
                    votes[ours[known[x]][2]] = votes.get(ours[known[x]][2], 0) + 1
            t0, t1 = when[n], when[n + size - 1]
            if votes:
                spk = max(votes, key=votes.get)
            else:
                near = min(bisect.bisect_left(times, (t0 + t1) / 2), len(ours) - 1)
                spk = ours[near][2] if ours else NOISE
            out.append({"id": len(out), "start": round(t0, 2), "end": round(max(t1, t0 + 0.1), 2), "spk": spk,
                        "text": clause, "matched": round(sum(votes.values()) / size, 2)})
            n += size
    return out


def two_voices(vectors: list[list[float]], weights: list[float], rounds: int = 20) -> tuple[list[int], list[int]]:
    """Split one person's sentences into two voices (larger first), each ordered from most to least typical.

    Pass vectors with the recording's average voice removed; otherwise the room makes both voices look alike.
    """
    a = max(vectors, key=lambda v: sum(w * cosine(v, u) for u, w in zip(vectors, weights)))
    b = min(vectors, key=lambda v: cosine(v, a))
    parts: list[list[int]] = [[], []]
    for _ in range(rounds):
        new: list[list[int]] = [[], []]
        for i, v in enumerate(vectors):
            new[cosine(v, b) > cosine(v, a)].append(i)
        if new == parts or not all(new):
            break
        parts = new
        a, b = (weighted_mean([vectors[i] for i in p], [weights[i] for i in p]) for p in parts)
    out = [sorted(p, key=lambda i: -cosine(vectors[i], c)) for p, c in zip(parts, (a, b))]
    out.sort(key=lambda p: -sum(weights[i] for i in p))
    return out[0], out[1]


def report_blocks(starts: list[float], vectors: list[list[float]], weights: list[float], count: int,
                  floor: float = 0.3, power: float = 0.5, shortest: float = 40, window: float = 15) -> list[tuple[float, float]]:
    """The `count` non-overlapping stretches (seconds, in time order) that sound most like one person each.

    Exact search over all splits. A stretch scores by how alike its sentences are after removing the meeting's
    average voice, and by its length to `power`, so a two-minute report can still beat ten minutes of chatter.
    """
    import numpy as np
    w = np.asarray(weights, float)[:, None]
    unit = lambda m: m / np.maximum(np.linalg.norm(m, axis=1, keepdims=True), 1e-9)
    e = unit(np.asarray(vectors, float))
    x = unit(e - (e * w).sum(0) / w.sum()) * w
    slot = np.floor(np.asarray(starts) / window).astype(int)
    slots = np.unique(slot)
    y = np.array([x[slot == s].sum(0) for s in slots])
    t = len(slots)
    p = np.zeros((t + 1, t + 1))
    p[1:, 1:] = (y @ y.T).cumsum(0).cumsum(1)
    d = np.diag(p)
    length = np.sqrt(np.maximum(d[None, :] + d[:, None] - p - p.T, 0))  # |sum of vectors i..j|
    cum = np.r_[0, np.array([w[slot == s].sum() for s in slots]).cumsum()]
    secs = cum[None, :] - cum[:, None]
    ok = secs >= shortest
    safe = np.where(ok, secs, 1)
    gain = np.where(ok, (length / safe - floor) * (safe / 60) ** power, -np.inf)
    best, steps = np.zeros(t + 1), []
    for _ in range(count):
        total = best[:, None] + gain
        i = total.argmax(0)
        value = total[i, np.arange(t + 1)]
        top = np.maximum.accumulate(value)
        if not np.isfinite(top[-1]) or top[-1] <= best[-1]:
            break  # no further stretch improves the result
        steps.append((i, np.maximum.accumulate(np.where(value >= top, np.arange(t + 1), 0))))
        best = top
    out, j = [], t
    for i, at in reversed(steps):
        end = at[j]
        j = i[end]
        out.append((float(slots[j] * window), float((slots[end - 1] + 1) * window)))
    return out[::-1]


def assign_sentences(segments: list[dict], embeddings: dict[int, list[float]], voiceprints: dict[str, list[float]],
                     threshold: float, switch: float, expected: dict[int, dict[str, float]] | None = None) -> None:
    """Name every sentence from its own voice, smoothed over time (Viterbi). Sets spk to a name or NOISE.

    A sentence scores its similarity to each voiceprint; "nobody I know" scores `threshold`. Changing speaker
    costs `switch`, and short sentences weigh less, so a one-second "嗯" follows its surroundings.
    `expected` adds a bonus for people likely to be speaking then, small enough that a clear other voice still wins.
    """
    states = [*voiceprints, NOISE]
    if not segments:
        return
    total, back = [0.0] * len(states), []
    for s in segments:
        emb = embeddings.get(s["id"])
        w = min(s["end"] - s["start"], 3.0) / 3.0
        best = max(range(len(states)), key=lambda j: total[j])
        nxt, came = [], []
        for j, name in enumerate(states):
            stay = total[j] >= total[best] - switch
            came.append(j if stay else best)
            emit = 0.0 if emb is None else threshold if name == NOISE else cosine(emb, voiceprints[name])
            if emb is not None and expected:
                emit += expected.get(s["id"], {}).get(person(name), 0.0)
            nxt.append((total[j] if stay else total[best] - switch) + w * emit)
        total = nxt
        back.append(came)
    j = max(range(len(states)), key=lambda j: total[j])
    for s, came in zip(reversed(segments), reversed(back)):
        s["spk"] = person(states[j])
        j = came[j]


def place_noise(segments: list[dict], embeddings: dict[int, list[float]], clusters: dict[str, list[float]],
                threshold: float = 0.5) -> int:
    """Move unplaced sentences to the nearest cluster when the voice is close enough; return how many moved."""
    moved = 0
    for s in segments:
        if s["spk"] == NOISE and s["id"] in embeddings and clusters:
            best = max((cosine(embeddings[s["id"]], v), k) for k, v in clusters.items() if k != NOISE)
            if best[0] >= threshold:
                s["spk"] = best[1]
                moved += 1
    return moved


def names_from_person(rows: list[dict], speakers: dict[str, dict], attendees: list[str]) -> dict[str, dict]:
    """Names a person typed into speakers.csv. Several clusters may get one name; blank stays pending."""
    out = {k: {"name": None, "by": None, "scores": v.get("scores", {})} for k, v in speakers.items()}
    for i, r in enumerate(rows, 2):
        spk, name = r["spk"].strip(), (r.get("name") or "").strip()
        if not name:
            continue
        if spk not in out or spk == NOISE:
            raise SystemExit(f"speakers.csv line {i}: speaker {spk} cannot be named")
        if name not in attendees:
            raise SystemExit(f"speakers.csv line {i}: {name} is not in the attendee list")
        out[spk].update(name=name, by="person")
    return out


def accept_content(speakers: dict[str, dict], answers: list[dict], segments: list[dict], attendees: list[str],
                   floor: float) -> list[dict]:
    """Fill pending speakers from content evidence. Never overrides a voice match; evidence must be a real quote."""
    text = {s["id"]: s["text"] for s in segments}
    rejected = []
    for a in answers:
        a = a if isinstance(a, dict) else {}
        spk, name, quote, sid = str(a.get("speaker")), a.get("name"), a.get("quote"), a.get("segment")
        info = speakers.get(spk)
        if name is None:
            continue
        if info is None or info["name"]:
            reason = "speaker unknown or already named"
        elif name not in attendees:
            reason = "not an attendee"
        elif info["scores"].get(name, floor) < floor:
            reason = "voice does not match"
        elif not isinstance(quote, str) or len(quote.strip()) < 2 or not isinstance(sid, int) or quote not in text.get(sid, ""):
            reason = "quote not in transcript"
        else:
            info.update(name=name, by="content", evidence={"segment": sid, "quote": quote})
            continue
        rejected.append({**a, "reason": reason})
    return rejected


# ---------- scoring ----------

def normalize(s: str) -> str:
    return re.sub(r"[\W_]+", "", s.lower())


def edit_distance(a: str, b: str) -> int:
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i]
        for j, y in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[-1] + 1, prev[j - 1] + (x != y)))
        prev = cur
    return prev[-1]


def count_terms(text: str, terms: list[Term]) -> dict[str, int]:
    """Longest match first, so a term inside a longer term is not counted twice."""
    keys = {normalize(t.term): t.term for t in terms if normalize(t.term)}
    if not keys:
        return {}
    out: dict[str, int] = {}
    for m in re.finditer("|".join(map(re.escape, sorted(keys, key=len, reverse=True))), normalize(text)):
        out[keys[m.group(0)]] = out.get(keys[m.group(0)], 0) + 1
    return out


def _best_mapping(overlap: list[list[int]]) -> int:
    """Largest total overlap of a one-to-one ref/hyp speaker mapping (Hungarian algorithm, O(n^3))."""
    if not overlap or not overlap[0]:
        return 0
    rows = overlap if len(overlap) <= len(overlap[0]) else [list(c) for c in zip(*overlap)]
    n, m = len(rows), len(rows[0])
    u, v, match = [0] * (n + 1), [0] * (m + 1), [0] * (m + 1)
    for i in range(1, n + 1):
        match[0], j0 = i, 0
        low, prev, used = [math.inf] * (m + 1), [0] * (m + 1), [False] * (m + 1)
        while match[j0]:
            used[j0] = True
            i0, delta, j1 = match[j0], math.inf, 0
            for j in range(1, m + 1):
                if not used[j]:
                    cost = -rows[i0 - 1][j - 1] - u[i0] - v[j]
                    if cost < low[j]:
                        low[j], prev[j] = cost, j0
                    if low[j] < delta:
                        delta, j1 = low[j], j
            for j in range(m + 1):
                if used[j]:
                    u[match[j]] += delta
                    v[j] -= delta
                else:
                    low[j] -= delta
            j0 = j1
        while j0:
            match[j0] = match[prev[j0]]
            j0 = prev[j0]
    return sum(rows[match[j] - 1][j - 1] for j in range(1, m + 1) if match[j])


def score(ref: list[dict], hyp: list[dict], speakers: dict[str, dict], terms: list[Term], step: float = 0.1) -> dict:
    """ref rows: start, end (s), speaker, text. hyp segments: start, end (s), spk, text. No forgiveness collar."""
    lo, hi = min(r["start"] for r in ref), max(r["end"] for r in ref)
    inside = [h for h in hyp if lo <= (h["start"] + h["end"]) / 2 <= hi]
    by_time = lambda rows: "".join(r["text"] for r in sorted(rows, key=lambda r: r["start"]))
    rt, ht = by_time(ref), by_time(inside)
    nr = normalize(rt)
    rc, hc = count_terms(rt, terms), count_terms(ht, terms)
    hit = sum(min(n, hc.get(t, 0)) for t, n in rc.items())
    spurious = sum(max(0, n - rc.get(t, 0)) for t, n in hc.items())

    n = round((hi - lo) / step)
    def frames(rows, key):
        out = [set() for _ in range(n)]
        for r in rows:
            for i in range(max(0, round((r["start"] - lo) / step)), min(n, round((r["end"] - lo) / step))):
                out[i].add(r[key])
        return out
    rf, hf = frames(ref, "speaker"), frames(hyp, "spk")
    total = sum(map(len, rf))
    miss = sum(max(0, len(a) - len(b)) for a, b in zip(rf, hf))
    false_alarm = sum(max(0, len(b) - len(a)) for a, b in zip(rf, hf))
    rs, hs = sorted(set().union(*rf)), sorted(set().union(*hf))
    overlap = [[sum(r in a and h in b for a, b in zip(rf, hf)) for h in hs] for r in rs]
    confusion = sum(min(len(a), len(b)) for a, b in zip(rf, hf)) - _best_mapping(overlap)

    correct = wrong = pending = 0
    for a, b in zip(rf, hf):
        names = [speakers.get(h, {}).get("name") for h in b]
        good = len(a & {x for x in names if x})
        correct += good
        rest = min(len(a), len(b)) - good
        unnamed = min(rest, names.count(None))
        pending += unnamed
        wrong += rest - unnamed
    pct = lambda k, d: round(k / d, 4) if d else None
    return {
        "cer": pct(edit_distance(nr, normalize(ht)), len(nr)),
        "term_recall": pct(hit, sum(rc.values())), "term_spurious": spurious, "term_ref": sum(rc.values()),
        "der": pct(miss + false_alarm + confusion, total),
        "speaker_correct": pct(correct, total), "speaker_wrong": pct(wrong, total),
        "speaker_pending": pct(pending, total), "speaker_missed": pct(miss, total),
        "ref_seconds": round(hi - lo, 1),
    }


def load_ref(path: Path) -> list[dict]:
    with path.open(encoding="utf-8-sig", newline="") as f:
        rows = [{"start": float(r["start"]), "end": float(r["end"]), "speaker": r["speaker"].strip(), "text": r["text"]}
                for r in csv.DictReader(f)]
    bad = [i + 2 for i, r in enumerate(rows) if r["end"] <= r["start"] or r["speaker"] in ("", PENDING) or re.fullmatch(r"说话人\d+", r["speaker"])]
    if not rows or bad:
        raise SystemExit(f"{path}: " + (f"fix time or speaker on lines {bad[:20]}" if rows else "empty"))
    return rows
