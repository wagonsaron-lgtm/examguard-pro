drop policy if exists "Users can create schools" on public.schools;

create policy "Platform admins can create schools"
  on public.schools
  for insert
  to authenticated
  with check (
    exists (
      select 1
      from public.platform_admins p
      where p.user_id = (select auth.uid())
    )
  );

drop policy if exists "Allow public insert school_invites" on public.school_invites;
drop policy if exists "Allow public update school_invites" on public.school_invites;

create index if not exists schools_created_by_idx
  on public.schools (created_by);
