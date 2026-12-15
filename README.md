# Meeting Assistant · 视频会议助手

A Next.js web app for managing meetings end to end: scheduling, pre-meeting briefs, recording, minutes, and action items, backed by Supabase.

一个基于 Next.js + Supabase 的会议管理应用，覆盖会前准备、会中记录、会后纪要与待办分发。

## Status

| Feature | Status |
|---|---|
| Meeting CRUD, meeting types, filters | Implemented (Supabase PostgreSQL) |
| Login page (Google OAuth) | **UI only** — OAuth call not wired yet |
| Row-level security policies | Implemented (`supabase/migrations`) |
| Browser audio recording | Implemented (MediaRecorder) |
| Agenda, materials, action-item panels | Implemented (UI + storage) |
| Keyword search with type / attendee / tag / date filters | Implemented (client-side) |
| Speech-to-text (recording or uploaded file) | Implemented — server route `/api/transcribe`, Alibaba Cloud Model Studio `qwen3-asr-flash` |
| AI minutes and action-item extraction | Implemented — server route `/api/minutes`, DeepSeek `deepseek-flash` in JSON mode |
| AI pre-meeting brief | **UI prototype** — returns sample text |
| Deployment | Vercel, or Alibaba Cloud Function Compute (`s.yaml` reads `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` from the shell environment; see `DEPLOY_ALIYUN.md`) |

## Stack

Next.js (App Router) · React · TypeScript · Tailwind CSS · shadcn/ui · Supabase (PostgreSQL, RLS)

## AI pipeline

```
browser                                       server (Next.js route handlers)
───────                                       ──────────────────────────────
recording / audio file
  → decode + resample to 16 kHz mono (Web Audio)
  → split into 120 s WAV chunks ──POST──▶ /api/transcribe → qwen3-asr-flash
  ◀──────────── text per chunk ──────────
transcript ─────────────────────POST──▶ /api/minutes → DeepSeek (JSON mode)
  ◀──── validated minutes ───────────────    → parseMinutes(): normalize / reject
```

- **Chunking.** 120 s of 16 kHz 16-bit mono WAV is about 3.8 MB, below Vercel's 4.5 MB request limit and the ASR model's 5 min / 10 MB limit, so meetings of any length are transcribed chunk by chunk with progress shown.
- **Keys stay on the server.** Provider keys are read only in `src/lib/ai/providers.ts` (marked `server-only`).
- **Output validation.** The model's JSON is parsed and normalized by `parseMinutes()`; unknown fields are dropped, missing people or dates become `未指定` instead of guesses, and invalid output triggers one retry.
- **Prompt injection.** The transcript is passed inside `<transcript>` tags and the system prompt tells the model to treat it as data.
- **Limits.** The routes have no authentication yet (login is UI only), so protect a public deployment (e.g. Vercel deployment protection) to avoid spending API credit.

## Getting started

```bash
npm install
cp .env.local.example .env.local   # Supabase URL/anon key, DEEPSEEK_API_KEY, DASHSCOPE_API_KEY
npm run dev                        # http://localhost:3000
npm test                           # unit tests (vitest)
```

Without Supabase credentials the app stores meetings in the browser (localStorage).

### Database

Run in your Supabase project, in order:

1. `supabase/migrations/20240101000001_initial_schema.sql`
2. `supabase/migrations/20240101000002_rls_policies.sql`
3. optional: `supabase/seed.sql`

## Project structure

```
src/app/          pages: meetings, meeting detail, notes, search, settings, login
src/components/   pre-meeting, post-meeting, agenda, action items, minutes, settings panels
src/hooks/        useMeetings (Supabase or local fallback)
src/app/api/      transcribe and minutes route handlers
src/lib/ai/       WAV encoding, prompt + output validation, provider clients, tests
src/lib/          Supabase client, types, search, storage helpers
supabase/         schema, RLS policies, seed data
```

## Roadmap

- Wire up Supabase Auth with Google OAuth
- Authentication on the AI routes; persist minutes to the `minutes` table instead of localStorage
- LLM pre-meeting brief
- Retrieval over past minutes for the knowledge-base search

## License

MIT
