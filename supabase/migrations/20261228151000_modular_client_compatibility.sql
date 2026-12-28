-- Compatibility columns for the modular teacher/student clients.
-- Keep the legacy fields until student authentication and tenant isolation ship.

alter table public.school_exams
  add column if not exists title text,
  add column if not exists file_path text,
  add column if not exists status text not null default 'ACTIVE',
  add column if not exists allow_camera_fallback boolean not null default true,
  alter column exam_type set default 'text',
  alter column answer_key set default '{}'::jsonb;

alter table public.exam_violations
  add column if not exists exam_id text,
  add column if not exists student_id text not null default '',
  add column if not exists snapshot_path text,
  alter column violation_code set default 'PROCTOR_ALERT',
  alter column image_base64 set default '';

update public.school_exams
set title = coalesce(title, exam_title)
where title is null;

create index if not exists idx_school_exams_status on public.school_exams(status);
create index if not exists idx_exam_violations_exam_created
  on public.exam_violations(exam_id, created_at desc);