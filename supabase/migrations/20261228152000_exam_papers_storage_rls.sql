-- Restrict private exam-paper objects to staff belonging to the school
-- encoded as the first folder in the object path: <school-code>/<filename>.

drop policy if exists "School staff can read exam papers" on storage.objects;
drop policy if exists "School staff can upload exam papers" on storage.objects;
drop policy if exists "School staff can update exam papers" on storage.objects;

create policy "School staff can read exam papers"
on storage.objects for select to authenticated
using (
  bucket_id = 'exam-papers'
  and exists (
    select 1 from public.schools s
    join public.school_memberships m on m.school_id = s.id
    where s.code = (storage.foldername(name))[1]
      and m.user_id = (select auth.uid())
  )
);

create policy "School staff can upload exam papers"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'exam-papers'
  and exists (
    select 1 from public.schools s
    join public.school_memberships m on m.school_id = s.id
    where s.code = (storage.foldername(name))[1]
      and m.user_id = (select auth.uid())
      and m.role in ('owner','admin','teacher')
  )
);

create policy "School staff can update exam papers"
on storage.objects for update to authenticated
using (
  bucket_id = 'exam-papers'
  and exists (
    select 1 from public.schools s
    join public.school_memberships m on m.school_id = s.id
    where s.code = (storage.foldername(name))[1]
      and m.user_id = (select auth.uid())
      and m.role in ('owner','admin','teacher')
  )
)
with check (
  bucket_id = 'exam-papers'
  and exists (
    select 1 from public.schools s
    join public.school_memberships m on m.school_id = s.id
    where s.code = (storage.foldername(name))[1]
      and m.user_id = (select auth.uid())
      and m.role in ('owner','admin','teacher')
  )
);