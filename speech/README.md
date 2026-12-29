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

### Large meetings where people report in turn

Automatic clustering merges similar voices when there are many speakers, and a merged cluster cannot be split by naming it. If you know who reported when, use that instead; nobody has to record enrollment clips:

```bash
python run.py transcribe m1
python run.py blocks m1              # proposes schedule.csv: single-speaker stretches with times, a voice hint and the opening words
# fill in the names from the known report order ("report_order" in meta.json); leave non-reports blank
# or write meetings/m1/schedule.csv: name,start,end  (e.g. 张三,0:05:10,0:09:40; several rows per name allowed)
# optional, when people talk about their own projects: agenda.csv with name,topic in speaking order,
# and "host" in meta.json for the person who comments on everyone's report
python run.py agenda m1              # content + voice + order → whose report it is, minute by minute (needs the LLM)
python run.py enroll-meeting m1      # clips from each stretch; other people's interjections are dropped
python run.py enroll
python run.py assign m1              # names every sentence by voice → out/hot+sentence.json
```

For smaller meetings without a schedule, `speakers` lists the detected clusters in `speakers.csv`; fill in names and run `name` (`--save-voices` keeps clips for later meetings).

Voiceprints cut from a meeting make its own scores optimistic. Measure on a **different** meeting.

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
- `enroll-meeting` also stores the average voice of the recording in rooms/. Subtracting it from a clip removes much of the room and microphone, which is what makes clips usable in another meeting. `enroll --exclude`, `agenda --ignore-schedule` and `assign --blind` leave out a meeting's own data to test on it.
- Voiceprints carry over badly between recordings made with different microphones or seating: in one test nearly every sentence stayed 待确认. Use `blocks` and `enroll-meeting` on each new recording; `assign` prefers clips from the same recording. It also favours the person named in `schedule.csv` at that time, so accuracy measured on those same stretches says nothing about voice matching. `blocks` was developed on one meeting, so check its stretches by ear.
- With one far-field microphone, different people score 0.4–0.7 against each other, so `assign` defaults to 0.6: at 0.4, people without a voiceprint are nearly always given someone else's name.
- `agenda` decides whose turn it is; the voice still decides who says each sentence. People named only through it are marked 推测 and get no saved voiceprint. Tested between two real meetings recorded in different rooms or setups, each named with voice clips from the other only (no labels from the tested meeting used): on the second meeting, voice alone named 1% of the labelled speech correctly; the first version of `agenda` frozen after the other meeting reached 57% (16% wrong, 28% pending); after further work on both meetings 76% (10% wrong, 14% pending). Only the 57% is from a meeting not used for development.
- Mark clean, single-speaker rows in an optional `core` column of schedule.csv; voiceprints then come from those only. `enroll-meeting --only NAME --seconds 300` keeps more speech for someone who talks a lot. `--two-voices NAME` saves a second voiceprint for someone who sounds different at times, but it also picks up other people's chatter, so prefer core rows.
- `assign --follow-labels` treats names in schedule.csv as final. Rows named 讨论, and short talk outside the labels, are shown as 讨论 and given to nobody.
- `merge` takes the wording from another tool's transcript (list it as `other_text` in meta.json) and keeps our times and speakers. `correct` on that result may then use words from either transcript as well as the lexicon; every change is checked for similar sound and logged.
- `sheet` writes the result as rows to correct; `甲&乙` marks a stretch with several speakers. Save it as schedule.csv and run again.
- Diarization assigns one speaker at a time, so overlapping speech is always partly missed.
- References corrected from a draft lean towards that draft. Correct against the audio, and keep the excerpt the same for every system compared.

## Results

_No real meeting measured yet._

Scale check on synthetic audio (88 min, 18 pseudo-voices made by pitch-shifting 3 public samples; enrollment from each voice's first turn). It shows which method survives many speakers, not real-room accuracy: there is no overlap, echo or distance.

| Naming method | right name | wrong name |
|---|---|---|
| clusters named by a person | 56.5% | 31.3% |
| per-sentence voice match (`assign`) | 85.2% | 1.2% |

Share of reference time; 12.2% is counted as missed for both, because the reference spans include pauses. Processing took 5.5 min on one shared GPU, about 2.6 GB of memory.

## Minutes

`minutes.py` turns a named transcript into minutes, and measures them against minutes a person approved (plain text in `minutes/<meeting>.txt`).

- `write` first takes notes, each with a quote that must be in the transcript, looks a second time for missed points, and then writes one section per member, the arrangements, the shared topics and the action items. Numbers without a source are counted.
- `background --earlier M` summarises what each member worked on in earlier approved minutes. It only helps to recognise people and terms.
- `lookup.py` checks public names in the minutes (conferences, papers, companies) on the web and writes `out/lookup.csv` with a quote and link for each. It searches for the name plus fixed words only, refuses names holding an attendee, and never edits the minutes. Run it with `--dry-run` first to see what would be sent.
- `docx` writes a Word file to review. Anything in 【】 is highlighted; `--times` shows where each section starts in the recording.
- `facts`, `verify` and `compare` split approved minutes into single facts, look for each in the transcript, and count how many our minutes cover.

On one development meeting, the share of facts found in the recording that our minutes covered rose from 55% (first version) to 78% (glossary, background and second look). Speakers were labelled by a person, and the same local model wrote and judged, so treat this as a way to compare versions, not as accuracy.
