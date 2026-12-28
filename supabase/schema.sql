-- ExamGuard Pro baseline schema & RLS (run in Supabase SQL Editor)

create table if not exists public.schools (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  contact_email text,
  created_at timestamptz not null default now()
);

create table if not exists public.school_exams (
  id uuid primary key default gen_random_uuid(),
  school_id text not null references public.schools(code) on delete cascade,
  title text not null,
  duration_minutes int not null default 60,
  file_path text,
  questions_json jsonb not null default '[]'::jsonb,
  status text not null default 'ACTIVE',
  is_active boolean not null default true,
  allow_camera_fallback boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.exam_violations (
  id uuid primary key default gen_random_uuid(),
  exam_id text not null,
  school_id text not null,
  student_id text not null default '',
  student_name text not null,
  reason text not null,
  risk_score int not null default 1,
  snapshot_path text,
  created_at timestamptz not null default now()
);

alter table public.schools enable row level security;
alter table public.school_exams enable row level security;
alter table public.exam_violations enable row level security;

-- Publishable-key prototype policies (tighten with auth roles for production)
drop policy if exists "schools_select_all" on public.schools;
create policy "schools_select_all" on public.schools for select using (true);

drop policy if exists "schools_upsert_all" on public.schools;
create policy "schools_upsert_all" on public.schools for insert with check (true);

drop policy if exists "schools_update_all" on public.schools;
create policy "schools_update_all" on public.schools for update using (true);

drop policy if exists "exams_select_all" on public.school_exams;
create policy "exams_select_all" on public.school_exams for select using (true);

drop policy if exists "exams_insert_all" on public.school_exams;
create policy "exams_insert_all" on public.school_exams for insert with check (true);

drop policy if exists "exams_update_all" on public.school_exams;
create policy "exams_update_all" on public.school_exams for update using (true);

drop policy if exists "violations_select_all" on public.exam_violations;
create policy "violations_select_all" on public.exam_violations for select using (true);

drop policy if exists "violations_insert_all" on public.exam_violations;
create policy "violations_insert_all" on public.exam_violations for insert with check (true);

-- Storage buckets (create if missing)
insert into storage.buckets (id, name, public)
values ('proctor-snapshots', 'proctor-snapshots', false),
       ('exam-papers', 'exam-papers', false)
on conflict (id) do nothing;
