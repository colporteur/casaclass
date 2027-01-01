-- Casa Class: database for Neon.
-- Run on an empty Neon branch that has the Data API on (with Neon Auth, which
-- hands out the visitors' anonymous passes). To load old rows afterwards:
--   pg_restore --data-only -n public --single-transaction --no-owner -d <connection string> casa.dump

create table if not exists public.speakers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text,
  rotation_order integer,           -- nullable: guest speakers don't sit in rotation
  is_regular boolean not null default true,
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists speakers_rotation_idx
  on public.speakers (rotation_order)
  where rotation_order is not null;

create table if not exists public.presentations (
  id uuid primary key default gen_random_uuid(),
  scheduled_date date not null unique,
  speaker_id uuid references public.speakers(id) on delete set null deferrable initially deferred,
  topic_title text,
  topic_description text,
  transcript text,
  summary text,
  summary_generated_at timestamptz,
  status text not null default 'scheduled',  -- 'scheduled' | 'completed' | 'cancelled'
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists presentations_date_idx
  on public.presentations (scheduled_date);

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists presentations_touch on public.presentations;
create trigger presentations_touch
  before update on public.presentations
  for each row execute function public.touch_updated_at();

create table if not exists public.resources (
  id uuid primary key default gen_random_uuid(),
  presentation_id uuid not null references public.presentations(id) on delete cascade deferrable initially deferred,
  kind text not null default 'link',       -- 'book' | 'link' | 'other'
  title text not null,
  url text,
  notes text,
  added_by text,                            -- name only (no auth)
  created_at timestamptz not null default now()
);

create index if not exists resources_presentation_idx
  on public.resources (presentation_id);

create table if not exists public.questions (
  id uuid primary key default gen_random_uuid(),
  presentation_id uuid not null references public.presentations(id) on delete cascade deferrable initially deferred,
  question text not null,
  asked_by text,
  created_at timestamptz not null default now()
);

create index if not exists questions_presentation_idx
  on public.questions (presentation_id);

create table if not exists public.topic_suggestions (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  suggested_speaker_id uuid references public.speakers(id) on delete set null deferrable initially deferred,
  suggested_by text,
  status text not null default 'proposed',  -- 'proposed' | 'scheduled' | 'archived'
  votes integer not null default 0,
  created_at timestamptz not null default now()
);

alter table public.presentations
  add column if not exists co_speaker_ids uuid[] not null default array[]::uuid[];

create table if not exists public.extracted_facts (
  id uuid primary key default gen_random_uuid(),
  presentation_id uuid not null references public.presentations(id) on delete cascade deferrable initially deferred,
  fact_text text not null,
  ordinal integer not null default 0,           -- preserves extraction order
  label text,                                    -- 'true' | 'false' | 'partly_true' | 'unverifiable' | 'disputed' | 'outdated'
  reasoning text,                                -- Claude's explanation for the label
  sources text,                                  -- optional, free-text source notes (future use)
  extracted_at timestamptz not null default now(),
  analyzed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists extracted_facts_presentation_idx
  on public.extracted_facts (presentation_id, ordinal);

alter table public.extracted_facts
  add column if not exists distortion_label text,            -- 'exaggerated' | 'understated' | 'misleading' | 'cherry_picked' | 'missing_context' | 'conflation' | 'undistorted'
  add column if not exists distortion_reasoning text,
  add column if not exists distortion_analyzed_at timestamptz;

alter table public.extracted_facts
  add column if not exists evidence_quality_label text,           -- 'primary_source' | 'secondary_source' | 'vague_appeal' | 'anecdote' | 'no_support'
  add column if not exists evidence_quality_reasoning text,
  add column if not exists evidence_quality_analyzed_at timestamptz;

create table if not exists public.logical_fallacies (
  id uuid primary key default gen_random_uuid(),
  presentation_id uuid not null references public.presentations(id) on delete cascade deferrable initially deferred,
  passage_quote text not null,                                    -- the bit of transcript flagged
  fallacy_type text not null,                                     -- one of 12 categories (see edge function)
  severity text not null default 'moderate',                      -- 'minor' | 'moderate' | 'serious'
  explanation text,
  ordinal integer not null default 0,
  analyzed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists logical_fallacies_presentation_idx
  on public.logical_fallacies (presentation_id, ordinal);

create table if not exists public.consistency_issues (
  id uuid primary key default gen_random_uuid(),
  presentation_id uuid not null references public.presentations(id) on delete cascade deferrable initially deferred,
  description text not null,                                      -- what the contradiction is
  fact_a text,                                                    -- the first claim
  fact_b text,                                                    -- the conflicting claim
  severity text not null default 'moderate',
  ordinal integer not null default 0,
  analyzed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists consistency_issues_presentation_idx
  on public.consistency_issues (presentation_id, ordinal);

create table if not exists public.steelman_assessments (
  id uuid primary key default gen_random_uuid(),
  presentation_id uuid not null unique references public.presentations(id) on delete cascade deferrable initially deferred,
  score numeric not null default 0,                               -- 0.0 .. 1.0
  summary text,                                                    -- one-paragraph overall judgment
  engaged_views text,                                              -- which opposing views the speaker engaged
  omitted_views text,                                              -- which strong opposing views were missed
  analyzed_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.extracted_facts
  add column if not exists excluded boolean not null default false;

-- ---------------------------------------------------------------------------
-- "Has anything changed?" The page asks this one small table every 15 seconds
-- and reloads only what changed (it replaces Supabase's live updates).
-- ---------------------------------------------------------------------------
create table if not exists public.table_versions (
  table_name text primary key,
  version bigint not null default 1
);

create or replace function public.bump_table_version()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.table_versions set version = version + 1 where table_name = tg_table_name;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- Access: no logins. Anyone with the link can read and edit, as before.
-- Visitors arrive as Neon's "anonymous" role.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  for t in select unnest(array['speakers','presentations','resources','questions','topic_suggestions',
                               'extracted_facts','logical_fallacies','consistency_issues','steelman_assessments']) loop
    insert into public.table_versions (table_name) values (t) on conflict do nothing;
    execute format('drop trigger if exists bump_version on public.%I;', t);
    execute format('create trigger bump_version after insert or update or delete or truncate on public.%I for each statement execute function public.bump_table_version();', t);
    execute format('alter table public.%I enable row level security;', t);
    execute format('drop policy if exists %I on public.%I;', t || '_open', t);
    execute format('create policy %I on public.%I for all to anonymous, authenticated using (true) with check (true);', t || '_open', t);
    execute format('grant select, insert, update, delete on public.%I to anonymous, authenticated;', t);
  end loop;
end $$;

alter table public.table_versions enable row level security;
drop policy if exists table_versions_read on public.table_versions;
create policy table_versions_read on public.table_versions for select to anonymous, authenticated using (true);
grant select on public.table_versions to anonymous, authenticated;
grant usage on schema public to anonymous, authenticated;
revoke execute on function public.bump_table_version() from public;
