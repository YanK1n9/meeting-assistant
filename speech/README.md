# Named speakers and domain terms · 说话人实名与专业名词

General meeting tools label people "Speaker 1, 2, 3" and mishear domain terms. For a team with fixed members and topics, this pipeline uses a voiceprint per member and a reviewed term list instead. Nothing is trained; models run locally.

```
recording → ASR with hotwords + diarization → match voiceprints over the whole meeting
          → (unsure speakers only) content evidence → term correction → named transcript
```

**No meeting data is in this repository.** Recordings, voiceprints and the real term list live in `MEETING_SPEECH_DATA`; the script refuses a directory inside a git checkout.

## Rules the code enforces

- A cluster is named only if its best voice score passes `--threshold` **and** leads the runner-up by `--margin`; otherwise it stays 待确认. Only attendees are candidates.
- Content evidence never overrides a voice match. The LLM must quote a sentence that exists in the transcript, and the named person's voice score must reach `--floor`.
- An LLM correction is applied only if the replacement is in the term list, the original occurs exactly once in that sentence, the two sound alike (pinyin), and it does not just add words. Every change is logged with its time; rejected proposals are kept.
- Voiceprints require `voiceprint_consent` per member; meetings require `consent`. Deleting `enroll/<name>/` and re-running `enroll` deletes the voiceprint.
- The LLM must be on a local or private address unless `--allow-remote-llm` is passed.

## Data layout

```
members.json                  {"张三": {"voiceprint_consent": true, "topics": "联邦学习"}}
enroll/<name>/*.wav           30–60 s per person, ideally from the meeting microphone
lexicon/terms.csv             term,aliases,owners   (aliases and owners separated by |)
meetings/<id>/audio.*         the whole recording, not chunks
meetings/<id>/meta.json       {"attendees": ["张三", "李四"], "consent": true}
meetings/<id>/ref.csv         start,end,speaker,text   (human reference, from annotate.html)
```

## Running

```bash
pip install -r requirements.txt                  # plus torch / torchaudio for your CUDA version
export MEETING_SPEECH_DATA=/path/outside/any/repo
python run.py enroll
python run.py terms notes1.md notes2.md          # LLM proposes terms → candidates.csv; review → terms.csv
python run.py transcribe m1 --no-hotwords        # baseline → out/base.json
python run.py transcribe m1                      # with hotwords → out/hot.json
python run.py identify m1                        # → out/hot+voice.json
python run.py fuse m1                            # → out/hot+voice+content.json
python run.py correct m1 --input hot+voice       # → out/hot+voice+fix.json
python run.py export m1 --input hot+voice+fix    # readable transcript
python run.py draft m1 --start 600 --minutes 12  # → draft.csv; open annotate.html, save ref.csv
python run.py score m1 m2                        # table of all variants
python -m unittest                               # core logic tests
```

`terms`, `fuse` and `correct` need an OpenAI-compatible server (`LLM_URL`, `LLM_MODEL`), e.g. vLLM. `correct --alias-only` needs none. Set `MODELSCOPE_CACHE` to use downloaded models offline.

## Metrics

| Column | Meaning |
|---|---|
| `cer` | character error rate, punctuation ignored |
| `term_recall`, `term_spurious` | reference term occurrences recovered; extra occurrences (over-correction). Compared by count over the excerpt, not by position |
| `der` | diarization error with the best speaker mapping: were voices separated? No collar, overlap included |
| `speaker_correct / wrong / pending / missed` | share of reference speech time by the name shown |

## Known limits

- Default thresholds are starting points. Set them on development meetings, never on the test meetings; the same applies to the term list and enrollment clips.
- Diarization assigns one speaker at a time, so overlapping speech is always partly missed.
- References corrected from a draft lean towards that draft. Correct against the audio, and keep the excerpt the same for every system compared.

## Results

_No real meeting measured yet._ Only a synthetic clip from public samples has been run, to check that the steps work.
