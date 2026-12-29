# Real-meeting evaluation · 真实会议纪要评测

The prompt-injection eval shows the minutes are **safe**; this one measures whether they are **good**: how much of what a person wrote down the AI also captures, and how much of what the AI writes has no basis in the meeting.

**No meeting data is in this repository.** Recordings, transcripts, human minutes and per-item results stay in a directory outside the checkout (`MEETING_EVAL_DATA`); the script refuses to run if that directory is inside the repo. Only code and aggregate numbers are committed.

## Method

```
recording → ASR transcript → AI minutes (variant under test)
                                   │
human minutes → atomic points ─────┼──→ coverage per point        → recall
   (judge splits, a person reviews)│
AI minutes → atomic statements ────┴──→ check against transcript  → hallucination rate
   (decisions / action items taken as-is; summary and discussion split by the judge)
```

**Why the transcript, not the human minutes, decides hallucination.** Human minutes are incomplete. A statement in the AI minutes that the human left out is not an error by itself, so every AI statement is checked against the transcript: *supported*, *unsupported* (no basis) or *contradicted* (wrong person, date, number, or an open question written as decided). Supported statements the human minutes lack are reported as **extra**, not penalized.

| Metric | Definition |
|---|---|
| Recall | (covered + ½ partial) / human points; strict recall counts covered only |
| Hallucination rate | (unsupported + contradicted) / AI statements |
| Contradiction rate | contradicted / AI statements |
| Extra | supported AI statements linked to no human point |
| Action items | recall over human action points, precision = supported AI action items / all AI action items; assignee and deadline accuracy on matched pairs |
| JSON first try | generations whose first response parsed without the retry |
| Cost and latency | model time and tokens per hour of audio |

**Recognition quality without a verbatim reference.** The transcripts are raw ASR output and nobody has a corrected verbatim copy, so a character error rate is not available. The reviewed human points serve as the reference instead: `asr-check` asks, for each point, whether the transcript contains it (*present*), contains it with a key entity wrong (*misrecognized*: a name, date, number or term, with what was heard), or does not contain it (*absent*). This measures recognition of what mattered in the meeting, not of every word. The report then splits every missed or partly covered point by that result: the transcript was right (the minutes step lost it), the ASR garbled it, or it is not in the transcript at all. Hand-correcting a few minutes of audio per meeting is still the way to get a real character error rate, and is optional.

**Judge reliability.** The splitting and the three judgements are made by an LLM at temperature 0. Human points are reviewed by hand once per meeting (`judge` refuses unreviewed files), so every variant is scored against the same denominator. A stratified 20% sample of coverage and grounding labels (stratified by label, so rare labels such as *contradicted* are included) is exported as a **blind** sheet: the judge's label is in a separate key file. The person fills in their own label, and `audit-score` reports raw agreement and Cohen's κ, plus the disagreements. If κ is low, fix the judge prompt or label that part by hand before reading the metrics.

## Variants

| Axis | Values |
|---|---|
| model | `deepseek-flash` (DeepSeek API), `qwen-plus`, `deepseek-v4.1-flash`, `qwen4-35b-a3b` (open-weight, stand-in for a local deployment) via Bailian, `local` (any OpenAI-compatible server: `LOCAL_LLM_URL`, `LOCAL_LLM_MODEL`) |
| judge | `qwen4-max` (default), `glm-5.4` or `kimi-k3.1-pro` for a cross-check on a few meetings; all via Bailian with `DASHSCOPE_API_KEY` |
| strategy | `whole` (one call) or `segmented` (sentence-aligned chunks of `--chunk-chars`, minutes per chunk, then a merge call) |
| prompt | `v1` = the prompt the app ships; `v2` = v1 + numbered transcript, `refs` evidence on every item, and a rule to cover the second half of the meeting |
| ASR | `qwen3-asr` (cloud, via `asr` step) or any `transcripts/<name>.txt` you produce, e.g. FunASR / Whisper on a local machine |

Cloud ASR and cloud models are refused for a meeting whose `meta.json` has no `consent` field; `--models local` still runs.

## Running

Requires Node 22.6+ (type stripping) and, for the `asr` step, `ffmpeg` on PATH. Keys come from `.env.local` as in the app.

```bash
export MEETING_EVAL_DATA=/path/outside/repo
node eval/real-meetings/run.mts init            # folder layout + example meeting
node eval/real-meetings/run.mts estimate --variants 4   # token estimate before spending quota
#   per meeting: meta.json (title, date, attendees, consent), audio.*, human_minutes.md
node eval/real-meetings/run.mts asr             # → transcripts/qwen3-asr.txt
node eval/real-meetings/run.mts points          # → points.json; review by hand, set "reviewed": true
node eval/real-meetings/run.mts asr-check       # → asr_check.<asr>.json: recognition of each human point
node eval/real-meetings/run.mts generate --models deepseek-flash,qwen-plus --strategies whole,segmented --prompts v1,v2
node eval/real-meetings/run.mts judge --judge deepseek-flash
node eval/real-meetings/run.mts audit-export    # fill audit/audit.csv → human column
node eval/real-meetings/run.mts audit-score
node eval/real-meetings/run.mts report          # → $MEETING_EVAL_DATA/report.md
```

Every step skips work already on disk; `--force` redoes it, `--meetings a,b` limits it. `lib.mts` (chunking, scoring, sampling, κ, CSV) has unit tests: `npm test`.

## Known limits

- Free quota on Bailian is about 1M tokens per model; judging 15 meetings × 8 variants needs over 10M. Run `estimate` first, judge the key comparisons with `qwen4-max`, and cross-check 2–3 meetings with `glm-5.4`: if both judges rank the variants the same way, the ranking does not depend on the judge.
- The judge is one LLM. When it is the same model as the one being evaluated, the script warns; prefer a different judge model for the headline numbers.
- Recall depends on how carefully the human minutes were written; the same human points are used for all variants, so comparisons between variants are fairer than the absolute number.
- Statements and points from one meeting are not independent, so the Wilson intervals in the report are optimistic. With 10–20 meetings, report per-meeting numbers next to the pooled ones.
- Grounding is checked against the raw transcript. If ASR heard a wrong name or date and the minutes repeat it, the statement counts as supported; it shows up only as a missed or partly covered human point, which `asr-check` then attributes to ASR.
- `asr-check` only sees what the human minutes mention; an entity misrecognized elsewhere in the meeting is not counted. *Absent* mixes "ASR lost it" with "the note-taker added it from outside the meeting".

## Results

Evaluated on **3 real research-group meetings** (414 human-reviewed atomic points; anonymized as M1–M3) using `qwen4-max` as the primary judge and raw cloud ASR (`qwen`) transcripts.

| variant (model · strategy · prompt · ASR) | meetings | recall | strict recall | hallucination | contradicted | extra | action recall / precision | assignee / deadline correct | JSON first try |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `deepseek-flash · whole · v1 · qwen` | 3 | 47.6% | 35.7% [31, 40] | 2.2% [1, 4] | 1.7% | 110 | 71.4% / 95.3% | 48.0% / 64.3% | 100.0% |
| `deepseek-flash · whole · v2 · qwen` | 3 | **75.1%** | **67.9%** [63, 72] | 2.8% [2, 4] | 2.0% | 229 | **77.1%** / 94.2% | 51.9% / 53.8% | 66.7% |
| `qwen4-35b-a3b · whole · v1 · qwen` | 3 | 75.0% | 66.9% [62, 71] | 3.7% [3, 5] | 3.1% | 286 | 68.6% / 95.0% | 35.4% / 50.0% | 66.7% |

- **Per-meeting recall (`deepseek-flash` v1 → v2)**: M1 `61.1% → 82.2%`, M2 `56.1% → 79.2%`, M3 `33.4% → 68.0%` (+27.5 pp pooled).
- **Judge vs. human blind audit (20% stratified sample, 255 items on M3)**:
  - `coverage` (`n = 106`): **88%** raw agreement, **Cohen's κ = 0.81**.
  - `grounding` (`n = 149`): **98%** raw agreement (146/149; κ degenerates to 0.00 under single-class human labels due to extreme prevalence).
- **Recognition attribution (`asr-check` on M3, 178 points)**: 68.5% present, 30.3% misrecognized, 1.1% absent; entity accuracy **84.7%**, with person names at only **27.4% (17/62)**. Among missed/partial points in `deepseek-flash · v2`, **61.4%** were lost by summarization and **35.7%** were caused by ASR entity misrecognition.
- **Cross-meeting blind speaker verification (separate held-out meeting M1, 24 segments / 1,921.8 s, zero enrollment overlap)**: **82.7%** precision on decided segments (58.4% duration coverage), 48.3% overall duration accuracy, 10.1% wrong, and 41.6% deferred as uncertain.
