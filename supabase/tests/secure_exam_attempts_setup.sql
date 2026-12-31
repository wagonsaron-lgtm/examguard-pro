-- Minimal Supabase-like schema for isolated migration tests.
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
do $$ begin create role service_role; exception when duplicate_object then null; end $$;

create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key
);

create table if not exists public.schools (
  id uuid primary key,
  code text not null unique,
  status text not null
);

create table if not exists public.school_exams (
  id uuid primary key,
  school_id text not null,
  school_uuid uuid,
  exam_title text not null,
  exam_type text not null,
  duration_minutes integer not null,
  pdf_data_url text,
  questions_json jsonb,
  answer_key jsonb not null,
  is_active boolean not null,
  status text not null,
  allow_camera_fallback boolean not null default true
);

-- Match the Supabase service role's fixture-management privileges in this
-- isolated test database. These grants do not apply to the production project.
grant all on public.schools, public.school_exams to service_role;
