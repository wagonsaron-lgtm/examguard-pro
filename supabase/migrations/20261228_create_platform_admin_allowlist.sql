-- ExamGuard Pro: platform super-admin allowlist
-- Only trusted project owners should insert rows through the Supabase SQL Editor.
create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.platform_admins enable row level security;
revoke all on table public.platform_admins from anon, authenticated;
grant select on table public.platform_admins to authenticated;

drop policy if exists "Platform admins can verify their own membership" on public.platform_admins;
create policy "Platform admins can verify their own membership"
  on public.platform_admins
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

comment on table public.platform_admins is
  'Allowlist for ExamGuard Pro platform administrators. Manage rows only from trusted SQL/admin tooling.';
