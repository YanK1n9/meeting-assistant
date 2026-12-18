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

**Judge reliability.** The splitting and the three judgements are made by an LLM at temperature 0. Human points are reviewed by hand once per meeting (`judge` refuses unreviewed files), so every variant is scored against the same denominator. A stratified 20% sample of coverage and grounding labels (stratified by label, so rare labels such as *contradicted* are included) is exported as a **blind** sheet: the judge's label is in a separate key file. The person fills in their own label, and `audit-score` reports raw agreement and Cohen's κ, plus the disagreements. If κ is low, fix the judge prompt or label that part by hand before reading the metrics.

## Variants

| Axis | Values |
|---|---|
| model | `deepseek-flash`, `qwen-plus`, `local` (any OpenAI-compatible server: `LOCAL_LLM_URL`, `LOCAL_LLM_MODEL`) |
| strategy | `whole` (one call) or `segmented` (sentence-aligned chunks of `--chunk-chars`, minutes per chunk, then a merge call) |
| prompt | `v1` = the prompt the app ships; `v2` = v1 + numbered transcript, `refs` evidence on every item, and a rule to cover the second half of the meeting |
| ASR | `qwen3-asr` (cloud, via `asr` step) or any `transcripts/<name>.txt` you produce, e.g. FunASR / Whisper on a local machine |

Cloud ASR and cloud models are refused for a meeting whose `meta.json` has no `consent` field; `--models local` still runs.

## Running

Requires Node 22.6+ (type stripping) and, for the `asr` step, `ffmpeg` on PATH. Keys come from `.env.local` as in the app.

```bash
export MEETING_EVAL_DATA=/path/outside/repo
node eval/real-meetings/run.mts init            # folder layout + example meeting
#   per meeting: meta.json (title, date, attendees, consent), audio.*, human_minutes.md
node eval/real-meetings/run.mts asr             # → transcripts/qwen3-asr.txt
node eval/real-meetings/run.mts points          # → points.json; review by hand, set "reviewed": true
node eval/real-meetings/run.mts generate --models deepseek-flash,qwen-plus --strategies whole,segmented --prompts v1,v2
node eval/real-meetings/run.mts judge --judge deepseek-flash
node eval/real-meetings/run.mts audit-export    # fill audit/audit.csv → human column
node eval/real-meetings/run.mts audit-score
node eval/real-meetings/run.mts report          # → $MEETING_EVAL_DATA/report.md
```

Every step skips work already on disk; `--force` redoes it, `--meetings a,b` limits it. `lib.mts` (chunking, scoring, sampling, κ, CSV) has unit tests: `npm test`.

## Known limits

- The judge is one LLM. When it is the same model as the one being evaluated, the script warns; prefer a different judge model for the headline numbers.
- Recall depends on how carefully the human minutes were written; the same human points are used for all variants, so comparisons between variants are fairer than the absolute number.
- Statements and points from one meeting are not independent, so the Wilson intervals in the report are optimistic. With 10–20 meetings, report per-meeting numbers next to the pooled ones.
- ASR errors (names, numbers) can make a correct statement look contradicted; the grounding prompt allows homophone names, but other ASR errors count against the minutes. A per-meeting character error rate on a few hand-checked minutes is the way to separate the two.

## Results

_Not run yet._
