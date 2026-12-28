insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('proctor-snapshots', 'proctor-snapshots', false, 1048576, array['image/webp']::text[]),
  ('exam-papers', 'exam-papers', false, 26214400, array['application/pdf', 'application/json']::text[])
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
