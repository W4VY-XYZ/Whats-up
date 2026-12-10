# What's Up? Rebuild Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild **What's Up?** from its legacy vanilla prototype into a polished, offline-first React + TypeScript PWA with optional Clerk authentication, Supabase Postgres + Storage sync, non-destructive on-device PIN lock/recovery, cross-device MP3 voice notes, and a tactile "Terracotta Printshop" UI.

**Architecture:** IndexedDB (`Dexie`) is the local source of truth for journal entries, binary audio `Blob`s, and per-device settings so every read, write, search, and voice recording works instantaneously offline in both **Device-Only** and **Cloud-Synced** modes. When signed in with Clerk (`@clerk/react`), a serialized background sync engine authenticates directly against Supabase Postgres (`journal_entries`) and Storage (`voice-notes`) using Clerk third-party JWTs and Row-Level Security (`auth.jwt() ->> 'sub'`), encoding recorded audio to MP3 (`audio/mpeg`) for universal iOS/Android/desktop playback.

**Tech Stack:** React 19, TypeScript, Vite, Tailwind CSS v4, `vite-plugin-pwa`, `dexie`, `@clerk/react`, `@supabase/supabase-js`, `motion` (`motion/react`), `lucide-react`, `@breezystack/lamejs`, Vitest, `@testing-library/react`, `fake-indexeddb`.

**Spec:** `docs/superpowers/specs/2026-12-10-whats-up-rebuild-design.md`

## Global Constraints

- English-only copy; zero Nigerian Pidgin or `translations.json` remnants.
- Zero emojis anywhere in the UI chrome (buttons, headers, badges, empty states, errors) except the 6 mood options (`😄 Happy`, `😎 Chill`, `😩 Tired`, `😕 Confused`, `😞 Sad`, `😡 Angry`).
- Strictly "Terracotta Printshop" aesthetic — no futuristic glows, neon, or glassmorphism. Display/entry titles use `Instrument Serif`, UI/body uses `DM Sans`, metadata/timestamps use `IBM Plex Mono`. Light ("Warm Parchment": `#F6F1E7` bg, `#FFFDF8` surface, `#EFE8DA` alt, `#1F1A17` ink, `#C85A32` accent, `#4D6B53` sage) and Dark ("Charcoal Sketchbook": `#181512` bg, `#231F1B` surface, `#2C2722` alt, `#F2ECE1` ink, `#D9734E` accent, `#9CC7A4` sage, `#E6DDD0` border).
- Offline-first PWA: never store audio in `localStorage` or Postgres text columns; never expose `SUPABASE_SERVICE_ROLE_KEY` or `CLERK_SECRET_KEY` in client code.
- Optional on-device PIN: 4–6 digits, 16-byte random salt + PBKDF2-SHA256 (100,000 iterations) via `crypto.subtle`; non-destructive recovery via security question, 12-char recovery code, or interactive Clerk step-up verification.
- All animations respect `prefers-reduced-motion` (`<MotionConfig reducedMotion="user">`).

## Review Focus

1. **Offline Clerk boot with cached cloud workspace (`Task 6`):** When `mode === 'cloud'` and the PWA opens offline, Clerk cannot reach remote servers; the app must unlock into the cached `lastSignedInUserId` workspace instead of hanging on a loading screen.
2. **Serialized sync & concurrent local edits (`Task 5`):** Editing or deleting an entry while a sync tick is already running must not let stale remote state overwrite the newer local `pending_upsert`/`pending_delete` mutation.
3. **Audio blob & Storage cleanup on replace/delete (`Tasks 4, 5, 8`):** Replacing or removing an entry's voice memo or deleting the entry must revoke Object URLs, delete the stale local `audioBlobs` row, and delete the remote Storage object during sync.
4. **Malformed / legacy JSON import resilience (`Task 4`):** Importing broken JSON, empty arrays, or legacy `wetin_dey_sup_gist.json` entries with invalid `audioData` must fail safely or skip invalid audio without corrupting existing IndexedDB entries.
5. **Wrong-PIN cooldown & non-wiping Clerk PIN reset (`Tasks 3, 6`):** Repeated wrong PIN attempts enforce a brief cooldown, and resetting a forgotten PIN via interactive Clerk verification preserves local cached entries instead of triggering sign-out wipe.

---

## File Structure Map

- `index.html` — Vite root HTML loading Google Fonts (`Instrument Serif`, `DM Sans`, `IBM Plex Mono`) and app title/meta.
- `vite.config.ts` — Vite + React + Tailwind v4 + `vite-plugin-pwa` (Workbox offline precaching + Google Fonts runtime cache) + Vitest config.
- `vercel.json` — SPA fallback rewrite for client routing.
- `src/styles/tokens.css` & `src/styles/global.css` — Warm Parchment / Charcoal Sketchbook CSS variables, dot-grid canvas, tactile printshop borders/offset shadows, typography classes.
- `src/types/journal.ts` — Core TypeScript interfaces (`MoodId`, `JournalEntry`, `AudioBlobRecord`, `DeviceSettings`, `PinConfig`, `SyncStatus`, `AppMode`).
- `src/lib/moods.ts` — Canonical 6-mood definitions (`MOODS`, `MOOD_MAP`) — the sole home of mood emojis.
- `src/lib/db.ts` — Dexie `WhatsUpDatabase` (`entries`, `audioBlobs`, `deviceSettings`).
- `src/lib/settingsRepository.ts` — Typed read/write helpers for `deviceSettings`.
- `src/lib/pinCrypto.ts` — Web Crypto PBKDF2 hashing, PIN verification, cooldown tracking, recovery code generation, and non-destructive reset helpers.
- `src/lib/audioEncoder.ts` — MediaRecorder MIME negotiation, Web Audio decode + `@breezystack/lamejs` MP3 encoding, and duration calculation.
- `src/lib/entriesRepository.ts` — Local CRUD, soft deletes, search/mood filtering, Device-Only → Cloud adoption, and sign-out cache purge.
- `src/lib/jsonTransfer.ts` — JSON export and schema-validated import (supporting both v2 and legacy `wetin_dey_sup_gist.json`).
- `src/lib/supabaseClient.ts` — `createClerkSupabaseClient(getToken)` factory.
- `src/lib/syncEngine.ts` — Serialized push/pull sync against Supabase `journal_entries` & `voice-notes` Storage + `deleteAllCloudData`.
- `src/context/AppSessionContext.tsx` — React context coordinating theme, mode, Clerk auth + offline fallback, sync state, PIN lock/idle timer, and migration prompt.
- `src/hooks/useVoiceRecorder.ts` — Recording state machine, live `AnalyserNode` waveform bars, MP3 normalization.
- `src/components/TopBar.tsx` — Brand header, sync status pill, theme switcher, PIN lock trigger, menu trigger.
- `src/components/OnboardingScreen.tsx` — First-run choice: Device-Only (with local-only storage notice) vs. Sign in with Clerk.
- `src/components/LockScreen.tsx` — Tactile PIN pad + shake animation + Forgot PIN recovery modal (security question / recovery code / Clerk step-up / wipe fallback).
- `src/components/MigrationModal.tsx` — Prompt when a Device-Only user signs into Clerk with existing local entries.
- `src/components/ComposerCard.tsx` — Mood pill selector, serif title input, thoughts textarea, integrated `VoiceRecorderStrip`, Save Entry button.
- `src/components/VoiceRecorderStrip.tsx` & `src/components/AudioWaveformPlayer.tsx` — Live recording controls + scrubbable waveform audio player.
- `src/components/MoodCadenceStrip.tsx` & `src/components/SearchFilterBar.tsx` — 7-day cadence summary + instant search & mood filter.
- `src/components/EntryCard.tsx` & `src/components/EntryModal.tsx` — Offset-shadow entry cards + reader/editor modal (text + voice replace/remove + delete).
- `src/components/SettingsDrawer.tsx` — Slide-over drawer for Clerk account, sync trigger, PIN lock/recovery config, JSON export/import, cloud data deletion, device reset.
- `src/App.tsx` & `src/main.tsx` — Root providers (`ClerkProvider`, `MotionConfig`, `AppSessionProvider`) and screen orchestration.
- `supabase/migrations/20261210000001_init_journal.sql` — Declarative SQL record of `journal_entries` table, indexes, RLS policies, and `voice-notes` bucket + Storage RLS policies.

---

### Task 1: Project Scaffold, Legacy Cleanup & Design Tokens

**Files:**
- Remove: `script.js`, `style.css`, `translations.json`, `sw.js`, `service-worker.js`, `about.txt`, `js/main.js`, `js/entries.js`, `js/passcode.js`, `js/sidebar.js`, `js/theme.js`, `api/track-user.js`, root icon duplicates (moving `android-chrome-*.png`, `apple-touch-icon.png`, `favicon*` cleanly into `public/`)
- Modify: `.gitignore`, `package.json`, `vercel.json`, `index.html`
- Create: `vite.config.ts`, `tsconfig.json`, `tsconfig.app.json`, `src/types/journal.ts`, `src/styles/tokens.css`, `src/styles/global.css`, `src/lib/moods.ts`, `src/test/setup.ts`, `src/lib/__tests__/moods.test.ts`

**Interfaces:**
- Produces in `src/types/journal.ts`: `MoodId`, `AppMode`, `ThemeMode`, `SyncStatus`, `JournalEntry`, `AudioBlobRecord`, `PinConfig`, `DeviceSettings`
- Produces in `src/lib/moods.ts`: `MOODS: readonly MoodOption[]`, `MOOD_MAP: Record<MoodId, MoodOption>`

- [ ] **Step 1: Back up/remove legacy vanilla files and organize PWA icons in `public/`**

Remove `script.js`, `style.css`, `translations.json`, `sw.js`, `service-worker.js`, `about.txt`, `js/`, `api/`, and `manifest.json` (which `vite-plugin-pwa` will generate). Move `assets/android-chrome-192x192.png`, `assets/android-chrome-512x512.png`, `assets/apple-touch-icon.png`, `assets/favicon-16x16.png`, `favicon-32x32.png`, and `assets/favicon.ico` into `public/` and remove empty `assets/` and root duplicates. Append `.superpowers/` and `dist/` and `.env*.local` to `.gitignore`.

- [ ] **Step 2: Install Vite, React, TypeScript, Tailwind CSS v4, and core runtime/test dependencies**

Run:
```powershell
npm uninstall firebase redis
npm install react@^19 react-dom@^19 @clerk/react@^6.20.1 @supabase/supabase-js@^2.120.0 dexie@^4.4.7 motion@^15.0.2 lucide-react@^1.89.0 @breezystack/lamejs@^1.2.7
npm install -D typescript @types/react @types/react-dom vite @vitejs/plugin-react tailwindcss @tailwindcss/vite vite-plugin-pwa vitest jsdom @testing-library/react @testing-library/jest-dom @testing-library/user-event fake-indexeddb
```
Expected: `package.json` and `package-lock.json` updated cleanly with zero peer errors.

- [ ] **Step 3: Configure `package.json` scripts, `tsconfig.json`, `tsconfig.app.json`, `vite.config.ts`, `vercel.json`, and `index.html`**

Set `package.json` scripts: `"dev": "vite"`, `"build": "tsc -b && vite build"`, `"preview": "vite preview"`, `"test": "vitest run"`, `"test:watch": "vitest"`.
Configure `vite.config.ts` with `react()`, `tailwindcss()`, `VitePWA({ registerType: 'autoUpdate', includeAssets: ['favicon.ico', 'apple-touch-icon.png', 'android-chrome-192x192.png', 'android-chrome-512x512.png'], manifest: { name: "What's Up?", short_name: "What's Up", theme_color: '#C85A32', background_color: '#F6F1E7', display: 'standalone', icons: [...] }, workbox: { globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'], runtimeCaching: [...] } })`, plus `test: { environment: 'jsdom', setupFiles: ['./src/test/setup.ts'] }`.
Configure `vercel.json` with `{ "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }] }`.
Write `index.html` with `<title>What's Up?</title>`, Google Fonts links for `Instrument Serif`, `DM Sans`, and `IBM Plex Mono`, and `<div id="root"></div>` + `<script type="module" src="/src/main.tsx"></script>`.

- [ ] **Step 4: Write failing test for `MOODS` and domain types**

Create `src/lib/__tests__/moods.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { MOODS, MOOD_MAP } from '../moods';

describe('moods', () => {
  it('defines exactly the 6 canonical moods with emojis', () => {
    expect(MOODS.map((m) => m.id)).toEqual([
      'happy',
      'chill',
      'tired',
      'confused',
      'sad',
      'angry',
    ]);
    for (const mood of MOODS) {
      expect(mood.emoji.length).toBeGreaterThan(0);
      expect(MOOD_MAP[mood.id]).toEqual(mood);
    }
  });
});
```

- [ ] **Step 5: Run test to verify it fails**

Run: `npx vitest run src/lib/__tests__/moods.test.ts`
Expected: FAIL because `../moods` does not exist yet.

- [ ] **Step 6: Create `src/types/journal.ts`, `src/lib/moods.ts`, `src/styles/tokens.css`, `src/styles/global.css`, and `src/test/setup.ts`**

Define all types (`MoodId`, `AppMode`, `ThemeMode`, `SyncStatus`, `JournalEntry`, `AudioBlobRecord`, `PinConfig`, `DeviceSettings`) in `src/types/journal.ts`. Implement `MOODS` and `MOOD_MAP` in `src/lib/moods.ts`. Implement `Warm Parchment` (`:root`) and `Charcoal Sketchbook` (`[data-theme="dark"]`) tokens, dot-grid background, `--font-display: 'Instrument Serif', Georgia, serif`, `--font-sans: 'DM Sans', system-ui, sans-serif`, `--font-mono: 'IBM Plex Mono', monospace`, and tactile offset-shadow utility classes in `src/styles/tokens.css` & `src/styles/global.css`. Set up `@testing-library/jest-dom/vitest` and `fake-indexeddb/auto` in `src/test/setup.ts`.

- [ ] **Step 7: Run test and verify pass, then commit**

Run: `npx vitest run src/lib/__tests__/moods.test.ts`
Expected: PASS (1 test).
Commit: `chore: scaffold Vite React TS PWA with Terracotta Printshop tokens and domain types`

---

### Task 2: IndexedDB (`Dexie`) Schema & Device Settings Repository

**Files:**
- Create: `src/lib/db.ts`, `src/lib/settingsRepository.ts`, `src/lib/__tests__/settingsRepository.test.ts`

**Interfaces:**
- Consumes: `src/types/journal.ts` (`JournalEntry`, `AudioBlobRecord`, `DeviceSettings`, `AppMode`, `ThemeMode`)
- Produces in `src/lib/db.ts`: `WhatsUpDatabase`, `createDatabase(name?: string): WhatsUpDatabase`, `db: WhatsUpDatabase`
- Produces in `src/lib/settingsRepository.ts`: `DEFAULT_DEVICE_SETTINGS: DeviceSettings`, `getDeviceSettings(database?: WhatsUpDatabase): Promise<DeviceSettings>`, `updateDeviceSettings(patch: Partial<DeviceSettings>, database?: WhatsUpDatabase): Promise<DeviceSettings>`, `setAppMode(mode: AppMode, lastSignedInUserId?: string | null, database?: WhatsUpDatabase): Promise<DeviceSettings>`, `setTheme(theme: ThemeMode, database?: WhatsUpDatabase): Promise<DeviceSettings>`

- [ ] **Step 1: Write failing tests for Dexie database and settings repository**

Create `src/lib/__tests__/settingsRepository.test.ts` asserting:
- `getDeviceSettings(testDb)` returns `DEFAULT_DEVICE_SETTINGS` (`mode: 'unset'`, `theme: 'light'`, `lastSignedInUserId: null`, `lastSyncedAt: {}`, `pinConfig: null`) on an empty DB.
- `setTheme('dark', testDb)` and `setAppMode('cloud', 'user_123', testDb)` persist across reads and merge cleanly without clobbering other fields.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/__tests__/settingsRepository.test.ts`
Expected: FAIL with missing module `../db` / `../settingsRepository`.

- [ ] **Step 3: Implement `src/lib/db.ts` and `src/lib/settingsRepository.ts`**

Configure Dexie v1 tables:
- `entries: 'id, userId, mood, updatedAt, syncStatus, deletedAt'`
- `audioBlobs: 'key, updatedAt'`
- `deviceSettings: 'id'` (singleton key `'singleton'`)
Accept an optional `database` argument (defaulting to singleton `db`) so tests run isolated instances against `fake-indexeddb`.

- [ ] **Step 4: Run test to verify it passes and commit**

Run: `npx vitest run src/lib/__tests__/settingsRepository.test.ts`
Expected: PASS.
Commit: `feat: add Dexie IndexedDB schema and device settings repository`

---

### Task 3: On-Device PIN Hashing, Cooldown & Non-Destructive Recovery

**Files:**
- Create: `src/lib/pinCrypto.ts`, `src/lib/__tests__/pinCrypto.test.ts`

**Interfaces:**
- Consumes: `src/types/journal.ts` (`PinConfig`), `src/lib/settingsRepository.ts` (`getDeviceSettings`, `updateDeviceSettings`), `src/lib/db.ts` (`WhatsUpDatabase`)
- Produces in `src/lib/pinCrypto.ts`:
  - `validatePinFormat(pin: string): boolean` (4–6 numeric digits)
  - `generateRecoveryCode(): string` (format `XXXX-XXXX-XXXX`, unambiguous uppercase alphanumeric)
  - `setupPinLock(input: { pin: string; idleTimeoutMs: number; recovery: { type: 'question'; question: string; answer: string } | { type: 'code'; code: string } }, database?: WhatsUpDatabase): Promise<PinConfig>`
  - `verifyPin(pin: string, database?: WhatsUpDatabase): Promise<{ ok: boolean; cooldownRemainingMs: number }>`
  - `verifyRecoverySecret(secret: string, database?: WhatsUpDatabase): Promise<boolean>`
  - `resetPinWithRecovery(secret: string, newPin: string, database?: WhatsUpDatabase): Promise<boolean>`
  - `resetPinAfterClerkReverification(newPin: string | null, database?: WhatsUpDatabase): Promise<void>` (sets new PIN or disables PIN when `null` without touching entries)
  - `disablePinLock(database?: WhatsUpDatabase): Promise<void>`

- [ ] **Step 1: Write failing tests covering PIN setup, verification, wrong-PIN cooldown, recovery question/code, and Clerk reset**

Create `src/lib/__tests__/pinCrypto.test.ts`:
- `setupPinLock` hashes PIN and recovery answer/code using random 16-byte salts (assert neither plaintext PIN nor plaintext answer appears anywhere in stored `PinConfig`).
- `verifyPin` returns `{ ok: true, cooldownRemainingMs: 0 }` for correct PIN, and after 5 consecutive failures enforces a non-zero `cooldownRemainingMs` (Review Focus #5).
- `verifyRecoverySecret` normalizes whitespace/case for security question answers and hyphens/case for recovery codes.
- `resetPinWithRecovery` updates the PIN hash on valid secret and returns `false` on wrong secret.
- `resetPinAfterClerkReverification` replaces or disables the PIN while leaving `entries` untouched.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/__tests__/pinCrypto.test.ts`
Expected: FAIL because `../pinCrypto` does not exist.

- [ ] **Step 3: Implement `src/lib/pinCrypto.ts`**

Use `globalThis.crypto.subtle` (`PBKDF2` + `SHA-256`, 100,000 iterations, 256 bits) and constant-time byte comparison. Store consecutive failure count & `cooldownUntil` timestamp in `deviceSettings` (or in-memory + `deviceSettings` so reloads don't reset cooldown).

- [ ] **Step 4: Run test to verify it passes and commit**

Run: `npx vitest run src/lib/__tests__/pinCrypto.test.ts`
Expected: PASS.
Commit: `feat: implement PBKDF2 on-device PIN lock and recovery crypto`

---

### Task 4: Entries Repository, MP3 Audio Normalization & JSON Export/Import

**Files:**
- Create: `src/lib/audioEncoder.ts`, `src/lib/entriesRepository.ts`, `src/lib/jsonTransfer.ts`, `src/lib/__tests__/entriesRepository.test.ts`, `src/lib/__tests__/jsonTransfer.test.ts`, `src/lib/__tests__/audioEncoder.test.ts`

**Interfaces:**
- Consumes: `src/types/journal.ts`, `src/lib/db.ts`
- Produces in `src/lib/audioEncoder.ts`:
  - `encodePcmToMp3(samples: Float32Array, sampleRate: number): Blob` (`audio/mpeg` via `@breezystack/lamejs`)
  - `normalizeRecordedAudio(rawBlob: Blob, fallbackDurationSec?: number): Promise<{ blob: Blob; mime: string; durationSec: number }>` (keeps `audio/mp4` as-is if already AAC/MP4, otherwise decodes via `AudioContext` and encodes to MP3)
  - `pickSupportedRecorderMime(): string` (prefers `audio/mp4` when `MediaRecorder.isTypeSupported`, else `audio/webm;codecs=opus` / `audio/webm`)
- Produces in `src/lib/entriesRepository.ts`:
  - `createEntry(input: { userId: string | null; title: string; mood: MoodId; text: string; audio?: { blob: Blob; mime: string; durationSec: number } | null }, database?: WhatsUpDatabase): Promise<JournalEntry>`
  - `updateEntry(id: string, patch: { title?: string; mood?: MoodId; text?: string; audio?: { blob: Blob; mime: string; durationSec: number } | null | 'keep' }, database?: WhatsUpDatabase): Promise<JournalEntry>` (deletes old `audioBlobs` row when audio is replaced or set to `null`!)
  - `softDeleteEntry(id: string, database?: WhatsUpDatabase): Promise<void>` (sets `deletedAt`, removes local `audioBlobs`, sets `syncStatus: 'pending_delete'` for cloud entries or purges immediately if `local_only`)
  - `listActiveEntries(userId: string | null, database?: WhatsUpDatabase): Promise<JournalEntry[]>`
  - `filterEntries(entries: JournalEntry[], opts: { mood: MoodId | 'all'; search: string }): JournalEntry[]`
  - `getAudioBlob(key: string, database?: WhatsUpDatabase): Promise<AudioBlobRecord | undefined>`
  - `adoptDeviceEntriesForUser(userId: string, database?: WhatsUpDatabase): Promise<number>`
  - `clearUserCloudCache(userId: string, database?: WhatsUpDatabase): Promise<void>`
  - `clearAllDeviceData(database?: WhatsUpDatabase): Promise<void>`
- Produces in `src/lib/jsonTransfer.ts`:
  - `exportEntriesToJson(entries: JournalEntry[]): string`
  - `parseImportedEntries(jsonText: string): { entries: Array<Pick<JournalEntry, 'title' | 'mood' | 'text' | 'createdAt' | 'updatedAt'> & { legacyAudioDataUrl?: string }>; skippedCount: number }`

- [ ] **Step 1: Write failing tests for `audioEncoder`, `entriesRepository`, and `jsonTransfer`**

Include tests specifically covering:
- `encodePcmToMp3` produces a non-empty `Blob` with `type: 'audio/mpeg'`.
- `updateEntry` with `audio: null` or a replacement `Blob` deletes the previous `audioBlobs` record and marks cloud entries `pending_upsert` (Review Focus #3).
- `softDeleteEntry` removes local `audioBlobs`, purges `local_only` entries, and marks `userId !== null` entries as `pending_delete` with `deletedAt`.
- `adoptDeviceEntriesForUser` moves `userId: null` entries to the signed-in `userId` and marks them `pending_upsert`.
- `parseImportedEntries` handles v2 JSON, legacy `wetin_dey_sup_gist.json` arrays (`type: 'text' | 'voice'`, `date`, `audioData`), rejects invalid JSON with a clear error, and skips invalid records without throwing (Review Focus #4).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/lib/__tests__/audioEncoder.test.ts src/lib/__tests__/entriesRepository.test.ts src/lib/__tests__/jsonTransfer.test.ts`
Expected: FAIL with missing module errors.

- [ ] **Step 3: Implement `src/lib/audioEncoder.ts`, `src/lib/entriesRepository.ts`, and `src/lib/jsonTransfer.ts`**

Keep each file focused and single-purpose. Use `crypto.randomUUID()` for entry/blob IDs. Ensure `updateEntry` cleans up replaced blobs atomically in a Dexie transaction (`db.transaction('rw', db.entries, db.audioBlobs, ...)`).

- [ ] **Step 4: Run tests to verify they pass and commit**

Run: `npx vitest run src/lib/__tests__/audioEncoder.test.ts src/lib/__tests__/entriesRepository.test.ts src/lib/__tests__/jsonTransfer.test.ts`
Expected: PASS.
Commit: `feat: add entries repository, MP3 audio normalization, and JSON import/export`

---

### Task 5: Supabase Schema, Clerk Integration & Cloud Sync Engine

**Files:**
- Create: `supabase/migrations/20261210000001_init_journal.sql`, `src/lib/supabaseClient.ts`, `src/lib/syncEngine.ts`, `src/lib/__tests__/syncEngine.test.ts`, `.env.example`
- Configure via MCP: Clerk `session.claims = { role: "authenticated" }`, Supabase project `vweyifkuwegyfnycyclh` Clerk third-party auth + `journal_entries` table/RLS + `voice-notes` bucket/RLS, plus `.env.local` (never committed).

**Interfaces:**
- Consumes: `src/types/journal.ts`, `src/lib/db.ts`, `src/lib/settingsRepository.ts`
- Produces in `src/lib/supabaseClient.ts`: `createClerkSupabaseClient(getToken: () => Promise<string | null>): SupabaseClient`
- Produces in `src/lib/syncEngine.ts`:
  - `SyncResult`: `{ pushed: number; pulled: number; errors: string[] }`
  - `runSync(params: { userId: string; supabase: SupabaseClient; database?: WhatsUpDatabase }): Promise<SyncResult>` (serialized per-process lock so concurrent calls queue/coalesce)
  - `downloadRemoteAudio(params: { audioPath: string; entryId: string; mime: string; durationSec: number | null; supabase: SupabaseClient; database?: WhatsUpDatabase }): Promise<Blob>`
  - `deleteAllCloudData(params: { userId: string; supabase: SupabaseClient; database?: WhatsUpDatabase }): Promise<void>`

- [ ] **Step 1: Write `supabase/migrations/20261210000001_init_journal.sql` and apply schema + RLS to Supabase via MCP**

SQL includes:
- `public.journal_entries` table, indexes `(user_id, updated_at desc)` and `(user_id) where deleted_at is null`.
- RLS enabled on `public.journal_entries` with `SELECT, INSERT, UPDATE, DELETE` policies `TO authenticated` checking `(select auth.jwt() ->> 'sub') = user_id`.
- Private `storage.buckets` insert (`id = 'voice-notes'`, `public = false`, `file_size_limit = 26214400`, `allowed_mime_types = ARRAY['audio/mpeg','audio/mp4','audio/webm','audio/ogg','audio/wav']`).
- `storage.objects` policies for `SELECT, INSERT, UPDATE, DELETE` `TO authenticated` checking `bucket_id = 'voice-notes' AND (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub')`.
Apply via `supabase_mcp` `apply_migration` (or `execute_sql` then verify with `get_advisors`), and configure Clerk `session.claims` (`role: "authenticated"`) via `clerk_clerk` `patch_instance_config` (`dry_run` first). Enable Clerk third-party auth in Supabase (check if available via CLI/dashboard or document exact one-click step if MCP doesn't expose auth third-party config). Write `.env.example` and populate untracked `.env.local` with `VITE_CLERK_PUBLISHABLE_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`.

- [ ] **Step 2: Write failing tests for `syncEngine`**

Create `src/lib/__tests__/syncEngine.test.ts` with a fake/mocked `SupabaseClient` + `fake-indexeddb` testing:
- Pushing `pending_upsert` entry with local audio uploads to Storage `voice-notes/${userId}/${id}.mp3`, upserts `journal_entries` row, and sets `syncStatus: 'synced'`.
- Pushing `pending_upsert` entry whose audio was removed (`!hasAudio && audioStoragePath`) deletes the old Storage file and clears `audio_path` (Review Focus #3).
- Pushing `pending_delete` deletes Storage object if present, updates remote `deleted_at`, and marks local row `synced` / purged.
- Pulling newer remote rows updates local store, while ignoring older remote rows when local holds a newer `pending_upsert`.
- Concurrent `runSync` calls serialize cleanly so an edit made mid-sync is never overwritten by an in-flight pull (Review Focus #2).
- `deleteAllCloudData` removes Storage files and remote `journal_entries` rows for `userId` and clears local cloud cache.

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run src/lib/__tests__/syncEngine.test.ts`
Expected: FAIL with missing module errors.

- [ ] **Step 4: Implement `src/lib/supabaseClient.ts` and `src/lib/syncEngine.ts`**

Use `createClient(url, publishableKey, { accessToken: async () => (await getToken()) ?? null })`. Implement an internal mutex/promise chain in `syncEngine.ts` to serialize `runSync` executions and track `syncStartedAt` to guard local edits made during an active sync.

- [ ] **Step 5: Run tests to verify pass and commit**

Run: `npx vitest run src/lib/__tests__/syncEngine.test.ts`
Expected: PASS.
Commit: `feat: add Supabase schema, Clerk-Supabase client, and serialized sync engine`

---

### Task 6: App Session Context, Onboarding Mode Choice & Lock Screen

**Files:**
- Create: `src/context/AppSessionContext.tsx`, `src/components/OnboardingScreen.tsx`, `src/components/LockScreen.tsx`, `src/components/MigrationModal.tsx`, `src/components/__tests__/AppSessionAndLock.test.tsx`

**Interfaces:**
- Consumes: `src/lib/settingsRepository.ts`, `src/lib/pinCrypto.ts`, `src/lib/entriesRepository.ts`, `src/lib/syncEngine.ts`, `@clerk/react` (`useAuth`, `useUser`, `useClerk`, `useReverification`)
- Produces in `src/context/AppSessionContext.tsx`: `AppSessionProvider`, `useAppSession()` exposing `{ settings, mode, activeUserId, isOnline, isUnlocked, isSyncing, syncStatusLabel, pendingCount, pendingMigrationCount, toggleTheme, chooseDeviceOnly, triggerSignIn, signOutCleanly, confirmMigration, skipMigration, lockNow, unlockWithPin, triggerSync }`

- [ ] **Step 1: Write failing tests for offline Clerk boot, Onboarding mode choice, LockScreen recovery, and MigrationModal**

Create `src/components/__tests__/AppSessionAndLock.test.tsx`:
- When `settings.mode === 'cloud'`, `settings.lastSignedInUserId === 'user_1'`, and `useAuth()` reports `{ isLoaded: false }` while `navigator.onLine === false`, `AppSessionProvider` resolves offline cached mode without blocking indefinitely (Review Focus #1).
- `OnboardingScreen` displays explicit "Device-Only" notice ("Your entries and voice notes stay strictly on this device...") and calls `chooseDeviceOnly` on click.
- `LockScreen` shows PIN error & shake state on wrong PIN, opens Forgot PIN modal, recovers non-destructively with recovery secret, and triggers Clerk step-up verification without wiping local entries (Review Focus #5).
- `MigrationModal` appears when signing into Clerk with existing `userId: null` local entries.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/__tests__/AppSessionAndLock.test.tsx`
Expected: FAIL with missing components/context.

- [ ] **Step 3: Implement `AppSessionContext.tsx`, `OnboardingScreen.tsx`, `LockScreen.tsx`, and `MigrationModal.tsx`**

Ensure zero emojis in any UI chrome, crisp `lucide-react` icons (`Lock`, `ShieldCheck`, `Cloud`, `Smartphone`, `KeyRound`), and smooth `motion/react` animations. In `LockScreen`, support keyboard digit entry, backspace, and on-screen tactile PIN buttons. For Clerk step-up PIN reset, use Clerk's `useReverification` / interactive re-verification so an idle unlocked session cannot bypass the PIN silently, and ensure local entries stay intact.

- [ ] **Step 4: Run test to verify it passes and commit**

Run: `npx vitest run src/components/__tests__/AppSessionAndLock.test.tsx`
Expected: PASS.
Commit: `feat: add AppSessionContext, onboarding mode selection, lock screen, and migration modal`

---

### Task 7: Voice Memo Recorder, Live Waveform & Audio Player

**Files:**
- Create: `src/hooks/useVoiceRecorder.ts`, `src/components/VoiceRecorderStrip.tsx`, `src/components/AudioWaveformPlayer.tsx`, `src/components/__tests__/VoiceRecorderStrip.test.tsx`

**Interfaces:**
- Consumes: `src/lib/audioEncoder.ts`, `src/lib/entriesRepository.ts` (`getAudioBlob`), `src/lib/syncEngine.ts` (`downloadRemoteAudio`)
- Produces in `src/hooks/useVoiceRecorder.ts`: `useVoiceRecorder()` returning `{ status: 'idle' | 'recording' | 'encoding' | 'ready' | 'error', error: string | null, durationSec: number, levels: number[], recordedAudio: { blob: Blob; mime: string; durationSec: number } | null, startRecording, stopRecording, clearRecording, loadExistingAudio }`
- Produces in `src/components/VoiceRecorderStrip.tsx`: `<VoiceRecorderStrip />`
- Produces in `src/components/AudioWaveformPlayer.tsx`: `<AudioWaveformPlayer entry={entry} />`

- [ ] **Step 1: Write failing tests for `VoiceRecorderStrip` and `AudioWaveformPlayer`**

Create `src/components/__tests__/VoiceRecorderStrip.test.tsx`:
- Renders Start Recording control with Lucide `Mic` icon (no emojis) and live timer `00:00`.
- Shows friendly error message if `getUserMedia` rejects.
- When `recordedAudio` is ready, renders inline preview + clear/re-record button.
- `AudioWaveformPlayer` revokes Object URLs on unmount / audio replacement (Review Focus #3).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/__tests__/VoiceRecorderStrip.test.tsx`
Expected: FAIL because hook/components do not exist.

- [ ] **Step 3: Implement `useVoiceRecorder.ts`, `VoiceRecorderStrip.tsx`, and `AudioWaveformPlayer.tsx`**

Use Web Audio `AnalyserNode` (`requestAnimationFrame`) to drive 20 tactile vertical waveform bars while recording, and a clean custom scrubbable play/pause bar + duration readout (`IBM Plex Mono`) in `AudioWaveformPlayer.tsx` that fetches/caches remote audio via `downloadRemoteAudio` on demand if `audioLocalKey` isn't cached yet.

- [ ] **Step 4: Run test to verify it passes and commit**

Run: `npx vitest run src/components/__tests__/VoiceRecorderStrip.test.tsx`
Expected: PASS.
Commit: `feat: add MP3 voice recorder hook, live waveform strip, and scrubbable audio player`

---

### Task 8: Studio Desk, Unified Composer, Mood Cadence & Entry Archive

**Files:**
- Create: `src/components/TopBar.tsx`, `src/components/ComposerCard.tsx`, `src/components/MoodCadenceStrip.tsx`, `src/components/SearchFilterBar.tsx`, `src/components/EntryCard.tsx`, `src/components/EntryModal.tsx`, `src/components/__tests__/StudioWorkspace.test.tsx`

**Interfaces:**
- Consumes: `src/context/AppSessionContext.tsx`, `src/lib/moods.ts`, `src/lib/entriesRepository.ts`, `src/components/VoiceRecorderStrip.tsx`, `src/components/AudioWaveformPlayer.tsx`
- Produces: Complete Studio Desk UI components (`TopBar`, `ComposerCard`, `MoodCadenceStrip`, `SearchFilterBar`, `EntryCard`, `EntryModal`)

- [ ] **Step 1: Write failing integration tests for composer, filtering, editing (including voice replace/remove), and deletion**

Create `src/components/__tests__/StudioWorkspace.test.tsx`:
- Selecting a mood pill + typing title/thoughts and clicking Save Entry persists to IndexedDB and renders the new `EntryCard` immediately.
- Mood emojis appear only in the mood selector/mood pill; buttons, empty states, and headings contain zero emojis.
- Searching by title/body and filtering by mood updates the visible entry list.
- Opening `EntryModal`, editing title/mood/text, removing or replacing voice audio, and saving updates the entry and cleans up the old audio blob (Review Focus #3).
- Deleting an entry from `EntryModal` removes it from the active feed.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/__tests__/StudioWorkspace.test.tsx`
Expected: FAIL with missing components.

- [ ] **Step 3: Implement `TopBar`, `ComposerCard`, `MoodCadenceStrip`, `SearchFilterBar`, `EntryCard`, and `EntryModal`**

Apply Terracotta Printshop styling (`1.5px–2px` ink borders, `3px–4px` offset shadows, `Instrument Serif` entry titles, `DM Sans` body, `IBM Plex Mono` metadata). Animate mood pill selection (`layoutId="activeMoodPill"`), card hover/tap (`motion.article`), and modal open/close (`AnimatePresence`).

- [ ] **Step 4: Run test to verify it passes and commit**

Run: `npx vitest run src/components/__tests__/StudioWorkspace.test.tsx`
Expected: PASS.
Commit: `feat: build Terracotta Printshop studio desk, composer, cadence strip, and entry modal`

---

### Task 9: Settings Drawer, Root App Wiring, PWA Verification & End-to-End Check

**Files:**
- Create: `src/components/SettingsDrawer.tsx`, `src/components/__tests__/SettingsDrawer.test.tsx`, `src/App.tsx`, `src/main.tsx`

**Interfaces:**
- Consumes: All context, repositories, sync engine, and workspace components
- Produces: Full runnable PWA in `src/main.tsx` and `src/App.tsx`

- [ ] **Step 1: Write failing tests for `SettingsDrawer` (PIN setup/change/disable, JSON export/import, sign-out with unsynced check, delete all cloud data)**

Create `src/components/__tests__/SettingsDrawer.test.tsx` verifying:
- Enabling PIN lock requires recovery question or generated recovery code before saving.
- Importing valid v2 or legacy JSON adds entries cleanly; invalid JSON displays an inline error without touching existing entries (Review Focus #4).
- Clicking Sign Out while offline with `pending_upsert` entries prompts a confirmation warning before wiping local cache.
- Clicking "Delete All Cloud Data" requires explicit confirmation and invokes `deleteAllCloudData`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/__tests__/SettingsDrawer.test.tsx`
Expected: FAIL with missing `SettingsDrawer`.

- [ ] **Step 3: Implement `SettingsDrawer.tsx`, `src/App.tsx`, and `src/main.tsx`**

Wrap `App` in `<ClerkProvider publishableKey={import.meta.env.VITE_CLERK_PUBLISHABLE_KEY}>` (gracefully tolerating missing key in Device-Only test/offline environments if needed—note: render a clear config notice if `VITE_CLERK_PUBLISHABLE_KEY` is missing in production, or wrap conditionally) and `<MotionConfig reducedMotion="user">`. Connect `TopBar`, `ComposerCard`, `MoodCadenceStrip`, `SearchFilterBar`, `EntryCard` grid, `EntryModal`, `SettingsDrawer`, `OnboardingScreen`, `LockScreen`, and `MigrationModal`.

- [ ] **Step 4: Run full test suite, typecheck, and production PWA build**

Run:
```powershell
npx vitest run
npm run build
```
Expected: All unit/component tests PASS, `tsc -b` exits 0, `vite build` generates `dist/` including PWA manifest and service worker (`dist/sw.js`).

- [ ] **Step 5: Verify live app in browser (Desktop & Mobile viewports, Light/Dark themes, Device-Only + Clerk + Supabase sync)**

Start `npm run dev` (or `npm run preview`) and inspect via browser subagent: verify Onboarding, Device-Only journaling, Voice recording, Light/Dark theme switch, PIN lock/recovery, Clerk sign-in + Supabase sync, and console/network cleanliness. Commit final polish.

---

## Self-Review Checklist (Verified)
- **Spec coverage:** Offline PWA (Tasks 1, 9), Device-Only vs. Cloud mode (Tasks 2, 6), Supabase Postgres + Storage + Clerk JWT RLS (Task 5), Cross-device MP3 playback (Tasks 4, 7), Optional PBKDF2 PIN + non-destructive recovery + Clerk step-up (Tasks 3, 6, 9), Terracotta Printshop typography/themes/zero-UI-emoji rule (Tasks 1, 6, 7, 8, 9), Legacy JSON import (Tasks 4, 9).
- **Type consistency:** `MoodId`, `JournalEntry`, `AudioBlobRecord`, `DeviceSettings`, `PinConfig`, `WhatsUpDatabase`, `createEntry`, `updateEntry`, `softDeleteEntry`, `runSync`, `deleteAllCloudData` match across all Interfaces blocks.
- **Review Focus coverage:** Every one of the 5 items in `## Review Focus` has explicit test assertions mapped to its owning task.
