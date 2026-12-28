-- ExamGuard Pro: staff authentication foundation.
-- Existing prototype exam tables are intentionally left unchanged until the
-- student exam-access flow is migrated to authenticated, school-scoped sessions.

create table if not exists public.schools (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9_-]{2,49}$'),
  name text not null check (char_length(name) between 2 and 160),
  contact_email text,
  status text not null default 'active' check (status in ('active','suspended')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.school_memberships (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner','admin','teacher','invigilator')),
  created_at timestamptz not null default now(),
  unique (school_id, user_id)
);

alter table public.schools
  add column if not exists created_by uuid references auth.users(id) on delete set null;
alter table public.schools enable row level security;
alter table public.school_memberships enable row level security;

drop policy if exists "Members can read their own memberships" on public.school_memberships;
create policy "Members can read their own memberships"
  on public.school_memberships for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Users can create their own owner membership" on public.school_memberships;
create policy "Users can create their own owner membership"
  on public.school_memberships for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and role = 'owner'
    and exists (
      select 1 from public.schools s
      where s.id = school_id and s.created_by = (select auth.uid())
    )
  );

drop policy if exists "Users can create schools" on public.schools;
create policy "Users can create schools"
  on public.schools for insert to authenticated
  with check (created_by = (select auth.uid()));

drop policy if exists "School members can read their schools" on public.schools;
drop policy if exists "Members can read their schools" on public.schools;
create policy "Members can read their schools"
  on public.schools for select to authenticated
  using (
    created_by = (select auth.uid())
    or exists (
      select 1 from public.school_memberships m
      where m.school_id = schools.id and m.user_id = (select auth.uid())
    )
  );

grant select, insert on public.schools to authenticated;
grant select, insert on public.school_memberships to authenticated;

create index if not exists idx_school_memberships_user_school
  on public.school_memberships(user_id, school_id);