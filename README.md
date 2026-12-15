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
| Transcription, AI minutes, AI pre-meeting brief | **UI prototype** — currently returns sample text; LLM / speech-to-text integration is planned |
| Deployment | Vercel, or Alibaba Cloud Function Compute (`s.yaml` reads `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` from the shell environment; see `DEPLOY_ALIYUN.md`) |

## Stack

Next.js (App Router) · React · TypeScript · Tailwind CSS · shadcn/ui · Supabase (PostgreSQL, RLS)

## Getting started

```bash
npm install
cp .env.local.example .env.local   # fill in NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY
npm run dev                        # http://localhost:3000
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
src/lib/          Supabase client, types, search, storage helpers
supabase/         schema, RLS policies, seed data
```

## Roadmap

- Wire up Supabase Auth with Google OAuth
- Server-side API route for speech-to-text and LLM minutes / action-item extraction
- Retrieval over past minutes for the knowledge-base search

## License

MIT
