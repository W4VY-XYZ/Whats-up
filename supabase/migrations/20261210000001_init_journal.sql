-- What's Up? initial Postgres schema, indexes, RLS, and private voice-notes Storage bucket.

create table if not exists public.journal_entries (
  id uuid primary key,
  user_id text not null,
  title text not null default '',
  mood text not null check (mood in ('happy', 'chill', 'tired', 'confused', 'sad', 'angry')),
  text text not null default '',
  audio_path text,
  audio_mime text,
  audio_duration_sec integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists journal_entries_user_updated_idx
  on public.journal_entries (user_id, updated_at desc);

create index if not exists journal_entries_user_active_idx
  on public.journal_entries (user_id)
  where deleted_at is null;

alter table public.journal_entries enable row level security;

create policy "Users can view own journal entries"
  on public.journal_entries
  for select
  to authenticated
  using (((select auth.jwt()) ->> 'sub') = user_id);

create policy "Users can insert own journal entries"
  on public.journal_entries
  for insert
  to authenticated
  with check (((select auth.jwt()) ->> 'sub') = user_id);

create policy "Users can update own journal entries"
  on public.journal_entries
  for update
  to authenticated
  using (((select auth.jwt()) ->> 'sub') = user_id)
  with check (((select auth.jwt()) ->> 'sub') = user_id);

create policy "Users can delete own journal entries"
  on public.journal_entries
  for delete
  to authenticated
  using (((select auth.jwt()) ->> 'sub') = user_id);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'voice-notes',
  'voice-notes',
  false,
  26214400,
  array['audio/mpeg', 'audio/mp4', 'audio/webm', 'audio/ogg', 'audio/wav']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "Users can read own voice notes"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = ((select auth.jwt()) ->> 'sub')
  );

create policy "Users can upload own voice notes"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = ((select auth.jwt()) ->> 'sub')
  );

create policy "Users can update own voice notes"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = ((select auth.jwt()) ->> 'sub')
  )
  with check (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = ((select auth.jwt()) ->> 'sub')
  );

create policy "Users can delete own voice notes"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = ((select auth.jwt()) ->> 'sub')
  );
