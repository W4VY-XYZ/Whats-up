# What's Up? — Rebuild Design Specification

**Date:** 2026-12-10  
**Status:** Approved

---

## 1. Intent & Why

Rebuild **What's Up?** from its original vanilla HTML/CSS/JS prototype ([index.html](../../../index.html), [script.js](../../../script.js), [style.css](../../../style.css)) into a cohesive, portfolio-grade, offline-first personal mood and voice journal built with **React**, **TypeScript**, **Clerk**, and **Supabase**.

The original app suffered from structural and reliability limits: `localStorage` storing base64-encoded audio (risking ~5 MB quota failures), a plaintext passcode (`wetinPasscode`) whose reset wiped all user notes, Firebase Google Sign-In that never synced data, an unused/abandoned `js/` refactor alongside duplicate service workers, unwired edit controls (`replaceVoiceBtn`), and disjointed text vs. voice submission flows.

The rebuild keeps the spirit of a private, tactile personal journal while replacing every layer with clean architecture, reliable offline-first storage, optional cloud sync, and an expressive **"Terracotta Printshop"** visual identity.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Offline-first PWA:** Instant reads, writes, search, mood filtering, and voice recording offline via IndexedDB and precached assets (`vite-plugin-pwa`).
- **Dual-mode user choice:**
  1. **Device-Only (No Account):** Users can start journaling immediately with zero sign-up, accompanied by clear, honest UI copy stating that entries and audio live strictly on that device/browser.
  2. **Cloud-Synced (Clerk + Supabase):** Users who sign in with Clerk still work seamlessly offline and automatically sync entries and voice recordings to Supabase Postgres + Storage whenever online.
- **Seamless local-to-cloud upgrade:** A Device-Only user who later signs into Clerk can migrate their existing local entries and voice blobs into their cloud account.
- **Optional on-device PIN lock with non-destructive recovery:** Optional 4–6 digit local PIN (salted + hashed via Web Crypto) with on-device recovery via security question/recovery key (plus Clerk re-verification for signed-in users).
- **Unified composer:** A single entry can hold text, a voice memo, or both, and editing supports updating text, mood, title, and replacing/removing the voice memo.
- **Crafted Art-Creator UI ("Terracotta Printshop"):** Warm tactile editorial aesthetic with `Instrument Serif`, `DM Sans`, and `IBM Plex Mono`, Light/Dark theme switching, engaging motion/transitions, clean vector icons (`lucide-react`), and **English-only copy** (dropping Nigerian Pidgin/`translations.json`).

### Non-Goals
- Multi-user collaboration, shared notebooks, or social feeds.
- Server-side AI transcription, sentiment analysis, or summaries (for v1).
- Preserving legacy vanilla files (`script.js`, `js/`, `sw.js`, `service-worker.js`, `api/track-user.js`, Firebase config).
- Automatic `localStorage` (`wetinEntries` / `wetinPasscode`) migration from the previous domain (browser `localStorage` is origin-scoped and unreadable across domains; clean-slate launch on the new domain, while the in-app JSON Importer accepts both the new backup schema and legacy `wetin_dey_sup_gist.json` exports).

### Anti-Goals
- **No futuristic/sci-fi UI:** No neon glows, cyberpunk grids, or generic glassmorphism.
- **No UI emojis outside the mood selector:** Buttons, navigation, headers, error messages, empty states, and badges must use crisp vector icons (`lucide-react`), never emojis. Only the 6 mood options (`😄 Happy`, `😎 Chill`, `😩 Tired`, `😕 Confused`, `😞 Sad`, `😡 Angry`) use emojis.
- **No base64 audio in `localStorage` or Postgres text columns:** Audio is stored as binary `Blob`s in IndexedDB locally and as files in a private Supabase Storage bucket in the cloud.
- **No silent data loss on forgotten PIN:** Recovery flows must preserve notes unless the user explicitly chooses a last-resort wipe.

---

## 3. Approaches Considered

1. **Vite + React SPA + Direct Clerk–Supabase RLS *(Selected)***
   - Client-side React + TypeScript + Vite PWA. IndexedDB (`Dexie.js`) is the local source of truth; when signed into Clerk, a background sync engine passes Clerk's session token directly to Supabase Postgres + Storage enforced by Row-Level Security (`auth.jwt() ->> 'sub' = user_id`).
   - *Trade-offs:* Zero custom backend servers to deploy/maintain, fast static PWA caching on Vercel, and instant local-first UX. Requires configuring Clerk's native Supabase JWT/third-party auth integration and handling sync/conflict resolution cleanly in the client.
2. **Next.js (App Router) + BFF API Routes + Supabase**
   - Full-stack Next.js with server routes verifying Clerk sessions and talking to Supabase via service role.
   - *Trade-offs:* Useful if server-side webhooks or AI endpoints were needed now, but adds server latency and complicates offline App Router service-worker caching unnecessarily.
3. **Vite + React SPA + Supabase Edge Functions Gateway**
   - Static Vite PWA calling Deno Edge Functions for all Supabase reads/writes.
   - *Trade-offs:* Adds an extra deployment runtime and network hop on every sync call without clear benefit over native Clerk–Supabase RLS.

---

## 4. Tech Stack & Constraints

- **Framework & Build:** React 19 + TypeScript + Vite + `vite-plugin-pwa` (Workbox).
- **Styling & Typography:** CSS custom properties + Tailwind CSS; Google Fonts (`Instrument Serif`, `DM Sans`, `IBM Plex Mono`) cached via PWA runtime caching with clean system serif/sans/mono fallbacks offline.
- **Animation & Icons:** `motion` (Framer Motion) respecting `prefers-reduced-motion`; `lucide-react` for all UI icons.
- **Local Database & Audio Encoding:** `dexie` (IndexedDB) for entries, binary audio `Blob`s, sync metadata, and per-device settings/PIN credentials. Cross-device voice playback is guaranteed by encoding recorded audio to a universally supported format (`audio/mpeg` MP3 via in-browser encoding, or native `audio/mp4` AAC where supported and normalized to MP3 when `MediaRecorder` outputs WebM/Opus so iOS Safari and desktop/Android play every synced recording).
- **Auth:** `@clerk/react` (`ClerkProvider`, `useAuth`, `useUser`, `useClerk`). Publishable key via `VITE_CLERK_PUBLISHABLE_KEY`.
- **Cloud Database & Storage:** `@supabase/supabase-js` configured with Clerk's `getToken()` via `accessToken` callback (Clerk Third-Party Auth integration in Supabase). Keys via `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`.
- **Hosting:** Vercel static build (`dist/`), with SPA rewrite fallback and PWA headers.

---

## 5. Data Model, Storage & Sync Architecture

### 5.1 Local IndexedDB Schema (`Dexie`)
- **`entries` table** (indexed by `id`, `userId`, `mood`, `updatedAt`, `syncStatus`, `deletedAt`):
  - `id: string` (UUID v4)
  - `userId: string | null` (`null` in Device-Only mode; Clerk `userId` when owned by a signed-in user)
  - `title: string`
  - `mood: 'happy' | 'chill' | 'tired' | 'confused' | 'sad' | 'angry'`
  - `text: string`
  - `hasAudio: boolean`
  - `audioLocalKey: string | null` (key in `audioBlobs` table)
  - `audioStoragePath: string | null` (Supabase Storage path `${userId}/${id}.${ext}`)
  - `audioMime: string | null`
  - `audioDurationSec: number | null`
  - `createdAt: string` (ISO 8601 UTC)
  - `updatedAt: string` (ISO 8601 UTC)
  - `deletedAt: string | null` (ISO 8601 UTC tombstone for sync)
  - `syncStatus: 'local_only' | 'pending_upsert' | 'pending_delete' | 'synced' | 'error'`
  - `syncError: string | null`
- **`audioBlobs` table** (keyed by `key: string`):
  - `key: string` (`${entryId}` or UUID)
  - `blob: Blob`
  - `mime: string`
  - `durationSec: number`
  - `updatedAt: string`
- **`deviceSettings` table** (singleton keys, never synced to cloud):
  - `mode: 'unset' | 'device_only' | 'cloud'`
  - `theme: 'light' | 'dark'`
  - `lastSyncedAt: Record<string, string>` (per `userId`)
  - `pinConfig: { enabled: boolean; saltHex: string; pinHashHex: string; idleTimeoutMs: number; recoveryType: 'question' | 'code'; recoveryQuestion?: string; recoverySaltHex: string; recoveryHashHex: string } | null`

### 5.2 Supabase Postgres & Storage Schema
- **Table `public.journal_entries`:**
  - `id uuid primary key`
  - `user_id text not null`
  - `title text not null default ''`
  - `mood text not null check (mood in ('happy', 'chill', 'tired', 'confused', 'sad', 'angry'))`
  - `text text not null default ''`
  - `audio_path text`
  - `audio_mime text`
  - `audio_duration_sec integer`
  - `created_at timestamptz not null default now()`
  - `updated_at timestamptz not null default now()`
  - `deleted_at timestamptz`
  - Indexes: `(user_id, updated_at desc)` and `(user_id) where deleted_at is null`.
  - **RLS (`public.journal_entries`):**
    - Enable RLS; grant `SELECT, INSERT, UPDATE, DELETE` to `authenticated`.
    - `SELECT`, `INSERT`, `UPDATE`, `DELETE` policies scoped `TO authenticated` checking `(select auth.jwt() ->> 'sub') = user_id` (with both `USING` and `WITH CHECK` on `UPDATE`, and `WITH CHECK` on `INSERT`).
- **Private Storage Bucket `voice-notes`:**
  - `public: false`, max file size limit (e.g., 25 MB), allowed audio MIME types (`audio/mpeg`, `audio/mp4`, plus legacy `audio/webm`/`audio/ogg`/`audio/wav` if imported).
  - **Storage RLS (`storage.objects`):**
    - `SELECT`, `INSERT`, `UPDATE`, `DELETE` policies `TO authenticated` checking `bucket_id = 'voice-notes'` and `(storage.foldername(name))[1] = (select auth.jwt() ->> 'sub')`. (Note: `INSERT + SELECT + UPDATE` are all required for upsert/replace.)

### 5.3 Sync Engine & Mode Transitions
- **All reads and writes hit IndexedDB first**, so UI updates optimistically and works identically offline or online.
- **Sync triggers (when `mode === 'cloud'` and signed in + `navigator.onLine`):**
  1. On app boot / Clerk session ready.
  2. Immediately after entry create, edit, or delete (debounced slightly or queued).
  3. On browser `online` event and `visibilitychange` (tab refocused).
  4. Manual "Sync Now" button in the top sync pill / settings drawer.
- **Push phase:**
  - For each `pending_upsert` entry: if `hasAudio` and local `audioBlobs` record is newer or unuploaded, upload/upsert to `voice-notes/${userId}/${entry.id}.${ext}`; if audio was removed (`!hasAudio` && previous `audioStoragePath`), remove the old Storage object. Then upsert row into `journal_entries` and mark `synced`.
  - For each `pending_delete` entry: if `audioStoragePath` exists, delete Storage object; update `journal_entries` with `deleted_at = entry.deletedAt, updated_at = entry.updatedAt`; mark `synced` (or purge locally after sync).
- **Pull phase:**
  - Fetch `journal_entries` where `updated_at > lastSyncedAt[userId]` (or all rows on first sync on a device).
  - Merge using **last-write-wins by `updatedAt`**: if remote is newer than local (and local isn't holding a newer unsynced mutation), update local entry; if `deleted_at` is set remotely, remove/tombstone locally and delete cached `audioBlobs` entry.
  - Audio blobs for remote voice entries are cached lazily in `audioBlobs` on first playback (and optionally prefetched when online) so played voice notes remain available offline.
- **Device-Only → Clerk Sign-In Migration:**
  - If a user has local entries with `userId === null` when they sign in with Clerk, show a one-time migration dialog: *"Move N device-only entries into your cloud account?"*
  - Confirming re-assigns `userId = clerkUserId`, renames/links local audio keys, marks them `pending_upsert`, and triggers sync. Declining keeps them `local_only` (only visible if they switch back to Device-Only mode) or lets them export JSON first.
- **Offline Clerk Behavior:**
  - While offline, Clerk may not be able to reach its network API to mint fresh JWTs, so if the user already chose Cloud mode on this device (`lastSignedInUserId` cached in `deviceSettings`), the app allows offline reading and creating/editing entries queued under that `userId` (`pending_upsert`), and syncs once connectivity and Clerk session refresh succeed.
- **Sign-Out & Cloud Data Deletion *(Builder Call)*:**
  - Signing out warns if `pending_upsert`/`pending_delete` entries exist while offline; once confirmed (or synced), clears cached cloud entries/blobs for that `userId` from IndexedDB so private cloud notes don't linger on a shared device, and returns to the mode selector.
  - Because Approach 1 uses no custom backend webhook server, cloud cleanup is handled via an explicit in-app **"Delete All Cloud Data"** action (deletes all `journal_entries` rows and `voice-notes` Storage objects via RLS before sign-out/account deletion) rather than a `user.deleted` webhook.

---

## 6. Optional On-Device PIN Lock & Recovery

- **Strictly local:** PIN configuration lives only in `deviceSettings` in IndexedDB and is never uploaded to Supabase.
- **Hashing:** 4–6 digit PIN is salted with 16 random bytes (`crypto.getRandomValues`) and hashed with PBKDF2-SHA256 (100,000 iterations) via `crypto.subtle`.
- **Enabling PIN:** User enters & confirms a 4–6 digit PIN, then configures an on-device recovery method:
  - **Option A — Security Question:** Pick/write a question and enter an answer (normalized trim + lowercase, salted & PBKDF2-hashed).
  - **Option B — Recovery Code:** App generates a high-entropy 12-character code (e.g., `XXXX-XXXX-XXXX`), displays it once with Copy + Download `.txt`, and stores only its salted hash.
- **Locking:**
  - Configurable idle timeout (`5 min`, `15 min`, `30 min`, `Off`) + manual **Lock** button in the top bar.
  - On app launch, if `pinConfig?.enabled` is true, render the Lock Screen before revealing journal content.
- **On-Device PIN Reset / Retrieval:**
  - Clicking **Forgot PIN?** opens the recovery modal (without wiping data):
    1. **Device Recovery:** Verify via the configured Security Question or Recovery Code → immediately allows setting a new PIN (or disabling PIN) while keeping all entries intact.
    2. **Clerk Verification (if signed into Clerk & online) *(Builder Call)*:** Require interactive step-up verification (Clerk reverification / interactive re-authentication, never trusting an already-unlocked session silently) to clear or reset the on-device PIN without clearing the local cache.
    3. **Last-Resort Reset:** Explicitly labeled *"Erase all device data & reset PIN"* with double confirmation if both PIN and recovery method are lost.

---

## 7. Visual & UX Design ("Terracotta Printshop")

### Typography & Tokens
- **Display / Headings / Entry Titles:** `Instrument Serif`
- **UI & Body Copy:** `DM Sans`
- **Metadata / Timestamps / Durations / Badges:** `IBM Plex Mono`
- **Light Theme ("Warm Parchment"):**
  - Canvas `#F6F1E7` with subtle 16px dot-grid texture, Surface `#FFFDF8`, Alt Surface `#EFE8DA`, Ink `#1F1A17`, Muted Ink `#6C6058`, Terracotta Accent `#C85A32`, Sage Sync `#4D6B53`, crisp `1.5px–2px` ink borders and `3px–4px` offset shadows.
- **Dark Theme ("Charcoal Sketchbook"):**
  - Canvas `#181512`, Surface `#231F1B`, Alt Surface `#2C2722`, Ink `#F2ECE1`, Muted Ink `#B0A597`, Terracotta Glow `#D9734E`, Soft Sage `#9CC7A4`, warm cream borders `#E6DDD0` with terracotta offset shadows.

### Core Screens & Components
1. **Onboarding / Mode Choice Screen** (shown when `mode === 'unset'`):
   - Tactile split card explaining **Cloud Sync (Sign in with Clerk)** vs. **Device-Only Mode** (explicitly stating data stays strictly on this device and won't transfer if browser data is cleared).
2. **Top Studio Bar:**
   - Brand title (`What's Up?`), interactive Sync/Mode pill (`Device Only`, `Synced`, `Syncing`, `Offline · N queued`, `Sync Error`), Theme toggle button, Lock button (when PIN enabled), Menu drawer trigger.
3. **Studio Desk (Two-column on desktop, stacked on mobile):**
   - **Left — Unified Composer Card:**
     - 6-mood pill selector (only place emojis appear).
     - Dashed-underline `Instrument Serif` title input + `DM Sans` thoughts textarea.
     - Integrated **Voice Memo Strip**: Start/Stop recording (`MediaRecorder`), live animated audio bars via Web Audio `AnalyserNode` while recording, inline playback preview with duration & remove/re-record button before saving.
     - Single **Save Entry** button (requires mood + either text or voice memo).
   - **Right — Mood Cadence & Archive Feed:**
     - **Recent Cadence Strip:** Entry count + last 7 days' mood cadence summary (using clean geometric/ink indicators or the mood emoji pill).
     - **Search & Filter Bar:** Instant search across title + body + mood filter dropdown/chips.
     - **Entry Cards:** Tactile offset-shadow cards showing title, mood badge, timestamp, text preview, and inline scrubbable voice player if `hasAudio`. Clicking opens a clean **Reader / Edit Modal** where users can read full text, play audio, edit title/mood/text, or replace/remove the voice recording.
4. **Slide-Over Settings / Account Drawer:**
   - Clerk account card (Sign in / Upgrade Device-Only to Cloud / User info / Sign out).
   - Sync status + manual Sync Now + Device-Only notice if unauthenticated.
   - PIN Lock controls (Enable / Change / Disable PIN, change idle timeout, view/update recovery method).
   - Export JSON backup (entries metadata + text; notes that audio files are downloadable individually from entries or synced in cloud), Import JSON backup (supporting both the new backup format and legacy `wetin_dey_sup_gist.json` exports), & Clear Device Data *(Builder Call)*.
5. **Animations (`motion`):**
   - Spring-animated mood pill selection, staggered entry card entrance, tactile press/lift hover physics (`translate(-2px, -2px)`), smooth theme transition, modal & drawer slide/backdrop fade, recording pulse & waveform bars, and wrong-PIN shake animation.

---

## 8. What's Left to the Builder

- Exact React directory/module organization under `src/`.
- Tailwind CSS / CSS custom-property setup and `vite-plugin-pwa` Workbox configuration.
- Web Audio waveform canvas/SVG visualization implementation details.
- Unit/component test suite setup (`vitest` + `@testing-library/react` + `fake-indexeddb` for Dexie/sync tests).
- Wiring Clerk–Supabase integration and applying the Supabase SQL migration & Storage bucket policies via MCP.
