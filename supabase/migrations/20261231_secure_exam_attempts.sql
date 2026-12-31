-- Secure exam attempts: one-time teacher-issued access codes and server-only scoring.
-- This migration is source-only until explicitly applied to the Supabase project.

create table if not exists public.exam_access_codes (
  id uuid primary key default gen_random_uuid(),
  school_uuid uuid not null references public.schools(id) on delete cascade,
  exam_id uuid not null references public.school_exams(id) on delete cascade,
  code_hash text not null unique,
  student_label text not null check (char_length(student_label) between 1 and 120),
  created_by uuid not null references auth.users(id),
  expires_at timestamptz not null,
  redeemed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint exam_access_codes_hash_format check (code_hash ~ '^[a-f0-9]{64}$')
);

create index if not exists exam_access_codes_exam_created_idx
  on public.exam_access_codes (exam_id, created_at desc);

create table if not exists public.exam_attempts (
  id uuid primary key default gen_random_uuid(),
  school_uuid uuid not null references public.schools(id) on delete cascade,
  exam_id uuid not null references public.school_exams(id) on delete cascade,
  access_code_id uuid not null unique references public.exam_access_codes(id) on delete cascade,
  student_label text not null check (char_length(student_label) between 1 and 120),
  token_hash text not null unique,
  started_at timestamptz not null default now(),
  expires_at timestamptz not null,
  submitted_at timestamptz,
  answers jsonb,
  score integer,
  total_questions integer,
  created_at timestamptz not null default now(),
  constraint exam_attempts_token_hash_format check (token_hash ~ '^[a-f0-9]{64}$'),
  constraint exam_attempts_answers_array check (answers is null or jsonb_typeof(answers) = 'array'),
  constraint exam_attempts_score_bounds check (
    (score is null and total_questions is null)
    or (score is not null and total_questions is not null and score >= 0 and total_questions >= score)
  )
);

create index if not exists exam_attempts_exam_started_idx
  on public.exam_attempts (exam_id, started_at desc);
create index if not exists exam_attempts_school_started_idx
  on public.exam_attempts (school_uuid, started_at desc);

alter table public.exam_access_codes enable row level security;
alter table public.exam_attempts enable row level security;

revoke all on public.exam_access_codes from public, anon, authenticated;
revoke all on public.exam_attempts from public, anon, authenticated;
grant all on public.exam_access_codes to service_role;
grant all on public.exam_attempts to service_role;

-- Atomically redeem one code and create exactly one attempt.
create or replace function public.start_exam_attempt(
  p_code_hash text,
  p_token_hash text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_code public.exam_access_codes%rowtype;
  v_school public.schools%rowtype;
  v_exam public.school_exams%rowtype;
  v_attempt public.exam_attempts%rowtype;
begin
  if p_code_hash is null or p_code_hash !~ '^[a-f0-9]{64}$'
     or p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$' then
    raise exception using errcode = '22023', message = 'INVALID_ACCESS_CREDENTIAL';
  end if;

  select * into v_code
  from public.exam_access_codes
  where code_hash = p_code_hash
    and redeemed_at is null
    and expires_at > now()
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'ACCESS_CODE_INVALID_OR_USED';
  end if;

  select * into v_school
  from public.schools
  where id = v_code.school_uuid
    and status = 'active';

  if not found then
    raise exception using errcode = 'P0001', message = 'SCHOOL_UNAVAILABLE';
  end if;

  select * into v_exam
  from public.school_exams
  where id = v_code.exam_id
    and school_id = v_school.code
    and (school_uuid is null or school_uuid = v_school.id)
    and is_active is true
    and upper(status) = 'ACTIVE';

  if not found then
    raise exception using errcode = 'P0001', message = 'EXAM_UNAVAILABLE';
  end if;

  insert into public.exam_attempts (
    school_uuid, exam_id, access_code_id, student_label, token_hash, expires_at
  ) values (
    v_school.id,
    v_exam.id,
    v_code.id,
    v_code.student_label,
    p_token_hash,
    now() + make_interval(mins => greatest(1, least(v_exam.duration_minutes, 300))) + interval '2 minutes'
  )
  returning * into v_attempt;

  update public.exam_access_codes
  set redeemed_at = now()
  where id = v_code.id;

  return jsonb_build_object(
    'attempt_id', v_attempt.id,
    'exam_id', v_attempt.exam_id,
    'school_uuid', v_attempt.school_uuid,
    'student_label', v_attempt.student_label,
    'started_at', v_attempt.started_at,
    'expires_at', v_attempt.expires_at
  );
end;
$$;

-- Allow the same browser tab to recover an active attempt after a refresh.
create or replace function public.resume_exam_attempt(
  p_token_hash text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $
declare
  v_attempt public.exam_attempts%rowtype;
  v_school_status text;
  v_exam_status text;
begin
  if p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}
create or replace function public.submit_exam_attempt(
  p_token_hash text,
  p_answers jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.exam_attempts%rowtype;
  v_key jsonb;
  v_school_status text;
  v_questions jsonb;
  v_exam_type text;
  v_question jsonb;
  v_option_count integer;
  v_total integer;
  v_score integer := 0;
  v_i integer;
  v_correct jsonb;
  v_answer jsonb;
  v_answer_number numeric;
  v_correct_number numeric;
begin
  if p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}
    raise exception using errcode = '22023', message = 'INVALID_SUBMISSION';
  end if;

  select a.* into v_attempt
  from public.exam_attempts a
  where a.token_hash = p_token_hash
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'ATTEMPT_NOT_FOUND';
  end if;

  select e.answer_key, e.questions_json, e.exam_type
  into v_key, v_questions, v_exam_type
  from public.school_exams e
  where e.id = v_attempt.exam_id;

  select s.status into v_school_status
  from public.schools s
  where s.id = v_attempt.school_uuid;

  if v_school_status <> 'active' then
    raise exception using errcode = 'P0001', message = 'SCHOOL_UNAVAILABLE';
  end if;

  if v_attempt.submitted_at is not null then
    raise exception using errcode = 'P0001', message = 'ATTEMPT_ALREADY_SUBMITTED';
  end if;

  if v_attempt.expires_at < now() - interval '2 minutes' then
    raise exception using errcode = 'P0001', message = 'ATTEMPT_EXPIRED';
  end if;

  if jsonb_typeof(v_key) is distinct from 'array' then
    raise exception using errcode = 'P0001', message = 'EXAM_ANSWER_KEY_INVALID';
  end if;

  v_total := jsonb_array_length(v_key);
  if v_total < 1 or v_total > 500 or jsonb_array_length(p_answers) <> v_total then
    raise exception using errcode = '22023', message = 'ANSWER_COUNT_MISMATCH';
  end if;

  if v_exam_type <> 'pdf' then
    if jsonb_typeof(v_questions) is distinct from 'array' then
      raise exception using errcode = 'P0001', message = 'EXAM_QUESTIONS_INVALID';
    end if;
    if jsonb_array_length(v_questions) <> v_total then
      raise exception using errcode = 'P0001', message = 'EXAM_QUESTIONS_INVALID';
    end if;
  end if;

  for v_i in 0..v_total - 1 loop
    v_correct := v_key -> v_i;
    v_answer := p_answers -> v_i;

    if v_exam_type = 'pdf' then
      v_question := v_questions -> 'items' -> v_i;
      if lower(coalesce(v_question ->> 'type', 'mcq')) = 'tf' then
        v_option_count := 2;
      else
        v_option_count := 4;
      end if;
    else
      v_question := v_questions -> v_i;
      if jsonb_typeof(v_question -> 'options') is distinct from 'array' then
        raise exception using errcode = 'P0001', message = 'EXAM_QUESTIONS_INVALID';
      end if;
      v_option_count := jsonb_array_length(v_question -> 'options');
      if v_option_count < 2 or v_option_count > 4 then
        raise exception using errcode = 'P0001', message = 'EXAM_QUESTIONS_INVALID';
      end if;
    end if;

    if jsonb_typeof(v_correct) <> 'number' then
      raise exception using errcode = 'P0001', message = 'EXAM_ANSWER_KEY_INVALID';
    end if;

    v_correct_number := (v_correct #>> '{}')::numeric;
    if trunc(v_correct_number) <> v_correct_number or v_correct_number < 0 or v_correct_number >= v_option_count then
      raise exception using errcode = 'P0001', message = 'EXAM_ANSWER_KEY_INVALID';
    end if;

    if v_answer is not null and v_answer <> 'null'::jsonb then
      if jsonb_typeof(v_answer) <> 'number' then
        raise exception using errcode = '22023', message = 'ANSWER_VALUE_INVALID';
      end if;
      v_answer_number := (v_answer #>> '{}')::numeric;
      if trunc(v_answer_number) <> v_answer_number or v_answer_number < 0 or v_answer_number >= v_option_count then
        raise exception using errcode = '22023', message = 'ANSWER_VALUE_INVALID';
      end if;
      if v_answer_number = v_correct_number then
        v_score := v_score + 1;
      end if;
    end if;
  end loop;

  update public.exam_attempts
  set answers = p_answers,
      score = v_score,
      total_questions = v_total,
      submitted_at = now()
  where id = v_attempt.id;

  return jsonb_build_object(
    'attempt_id', v_attempt.id,
    'score', v_score,
    'total_questions', v_total,
    'submitted_at', now()
  );
end;
$$;

revoke all on function public.start_exam_attempt(text, text) from public, anon, authenticated;
revoke all on function public.resume_exam_attempt(text) from public, anon, authenticated;
revoke all on function public.submit_exam_attempt(text, jsonb) from public, anon, authenticated;
grant execute on function public.start_exam_attempt(text, text) to service_role;
grant execute on function public.resume_exam_attempt(text) to service_role;
grant execute on function public.submit_exam_attempt(text, jsonb) to service_role;

     or p_answers is null or jsonb_typeof(p_answers) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'INVALID_SUBMISSION';
  end if;

  select a.* into v_attempt
  from public.exam_attempts a
  where a.token_hash = p_token_hash
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'ATTEMPT_NOT_FOUND';
  end if;

  select e.answer_key into v_key
  from public.school_exams e
  where e.id = v_attempt.exam_id;

  select s.status into v_school_status
  from public.schools s
  where s.id = v_attempt.school_uuid;

  if v_school_status <> 'active' then
    raise exception using errcode = 'P0001', message = 'SCHOOL_UNAVAILABLE';
  end if;

  if v_attempt.submitted_at is not null then
    raise exception using errcode = 'P0001', message = 'ATTEMPT_ALREADY_SUBMITTED';
  end if;

  if v_attempt.expires_at < now() - interval '2 minutes' then
    raise exception using errcode = 'P0001', message = 'ATTEMPT_EXPIRED';
  end if;

  if jsonb_typeof(v_key) <> 'array' then
    raise exception using errcode = 'P0001', message = 'EXAM_ANSWER_KEY_INVALID';
  end if;

  v_total := jsonb_array_length(v_key);
  if v_total < 1 or v_total > 500 or jsonb_array_length(p_answers) <> v_total then
    raise exception using errcode = '22023', message = 'ANSWER_COUNT_MISMATCH';
  end if;

  for v_i in 0..v_total - 1 loop
    v_correct := v_key -> v_i;
    v_answer := p_answers -> v_i;

    if jsonb_typeof(v_correct) <> 'number' then
      raise exception using errcode = 'P0001', message = 'EXAM_ANSWER_KEY_INVALID';
    end if;

    v_correct_number := (v_correct #>> '{}')::numeric;
    if trunc(v_correct_number) <> v_correct_number or v_correct_number < 0 or v_correct_number > 3 then
      raise exception using errcode = 'P0001', message = 'EXAM_ANSWER_KEY_INVALID';
    end if;

    if v_answer <> 'null'::jsonb then
      if jsonb_typeof(v_answer) <> 'number' then
        raise exception using errcode = '22023', message = 'ANSWER_VALUE_INVALID';
      end if;
      v_answer_number := (v_answer #>> '{}')::numeric;
      if trunc(v_answer_number) <> v_answer_number or v_answer_number < 0 or v_answer_number > 3 then
        raise exception using errcode = '22023', message = 'ANSWER_VALUE_INVALID';
      end if;
      if v_answer_number = v_correct_number then
        v_score := v_score + 1;
      end if;
    end if;
  end loop;

  update public.exam_attempts
  set answers = p_answers,
      score = v_score,
      total_questions = v_total,
      submitted_at = now()
  where id = v_attempt.id;

  return jsonb_build_object(
    'attempt_id', v_attempt.id,
    'score', v_score,
    'total_questions', v_total,
    'submitted_at', now()
  );
end;
$$;

revoke all on function public.start_exam_attempt(text, text) from public, anon, authenticated;
revoke all on function public.submit_exam_attempt(text, jsonb) from public, anon, authenticated;
grant execute on function public.start_exam_attempt(text, text) to service_role;
grant execute on function public.submit_exam_attempt(text, jsonb) to service_role;
 then
    raise exception using errcode = '22023', message = 'INVALID_ATTEMPT_TOKEN';
  end if;

  select a.* into v_attempt
  from public.exam_attempts a
  where a.token_hash = p_token_hash
    and a.submitted_at is null
    and a.expires_at >= now() - interval '2 minutes';

  if not found then
    raise exception using errcode = 'P0001', message = 'ATTEMPT_NOT_RESUMABLE';
  end if;

  select s.status into v_school_status
  from public.schools s
  where s.id = v_attempt.school_uuid;

  select e.status into v_exam_status
  from public.school_exams e
  where e.id = v_attempt.exam_id;

  if v_school_status is distinct from 'active' then
    raise exception using errcode = 'P0001', message = 'SCHOOL_UNAVAILABLE';
  end if;
  if upper(coalesce(v_exam_status, '')) <> 'ACTIVE' then
    raise exception using errcode = 'P0001', message = 'EXAM_UNAVAILABLE';
  end if;

  return jsonb_build_object(
    'attempt_id', v_attempt.id,
    'exam_id', v_attempt.exam_id,
    'school_uuid', v_attempt.school_uuid,
    'student_label', v_attempt.student_label,
    'started_at', v_attempt.started_at,
    'expires_at', v_attempt.expires_at
  );
end;
$;

-- Score submissions inside the database using the private answer_key.
create or replace function public.submit_exam_attempt(
  p_token_hash text,
  p_answers jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.exam_attempts%rowtype;
  v_key jsonb;
  v_school_status text;
  v_total integer;
  v_score integer := 0;
  v_i integer;
  v_correct jsonb;
  v_answer jsonb;
  v_answer_number numeric;
  v_correct_number numeric;
begin
  if p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}
    raise exception using errcode = '22023', message = 'INVALID_SUBMISSION';
  end if;

  select a.* into v_attempt
  from public.exam_attempts a
  where a.token_hash = p_token_hash
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'ATTEMPT_NOT_FOUND';
  end if;

  select e.answer_key into v_key
  from public.school_exams e
  where e.id = v_attempt.exam_id;

  select s.status into v_school_status
  from public.schools s
  where s.id = v_attempt.school_uuid;

  if v_school_status <> 'active' then
    raise exception using errcode = 'P0001', message = 'SCHOOL_UNAVAILABLE';
  end if;

  if v_attempt.submitted_at is not null then
    raise exception using errcode = 'P0001', message = 'ATTEMPT_ALREADY_SUBMITTED';
  end if;

  if v_attempt.expires_at < now() - interval '2 minutes' then
    raise exception using errcode = 'P0001', message = 'ATTEMPT_EXPIRED';
  end if;

  if jsonb_typeof(v_key) is distinct from 'array' then
    raise exception using errcode = 'P0001', message = 'EXAM_ANSWER_KEY_INVALID';
  end if;

  v_total := jsonb_array_length(v_key);
  if v_total < 1 or v_total > 500 or jsonb_array_length(p_answers) <> v_total then
    raise exception using errcode = '22023', message = 'ANSWER_COUNT_MISMATCH';
  end if;

  for v_i in 0..v_total - 1 loop
    v_correct := v_key -> v_i;
    v_answer := p_answers -> v_i;

    if jsonb_typeof(v_correct) <> 'number' then
      raise exception using errcode = 'P0001', message = 'EXAM_ANSWER_KEY_INVALID';
    end if;

    v_correct_number := (v_correct #>> '{}')::numeric;
    if trunc(v_correct_number) <> v_correct_number or v_correct_number < 0 or v_correct_number > 3 then
      raise exception using errcode = 'P0001', message = 'EXAM_ANSWER_KEY_INVALID';
    end if;

    if v_answer is not null and v_answer <> 'null'::jsonb then
      if jsonb_typeof(v_answer) <> 'number' then
        raise exception using errcode = '22023', message = 'ANSWER_VALUE_INVALID';
      end if;
      v_answer_number := (v_answer #>> '{}')::numeric;
      if trunc(v_answer_number) <> v_answer_number or v_answer_number < 0 or v_answer_number > 3 then
        raise exception using errcode = '22023', message = 'ANSWER_VALUE_INVALID';
      end if;
      if v_answer_number = v_correct_number then
        v_score := v_score + 1;
      end if;
    end if;
  end loop;

  update public.exam_attempts
  set answers = p_answers,
      score = v_score,
      total_questions = v_total,
      submitted_at = now()
  where id = v_attempt.id;

  return jsonb_build_object(
    'attempt_id', v_attempt.id,
    'score', v_score,
    'total_questions', v_total,
    'submitted_at', now()
  );
end;
$$;

revoke all on function public.start_exam_attempt(text, text) from public, anon, authenticated;
revoke all on function public.submit_exam_attempt(text, jsonb) from public, anon, authenticated;
grant execute on function public.start_exam_attempt(text, text) to service_role;
grant execute on function public.submit_exam_attempt(text, jsonb) to service_role;

     or p_answers is null or jsonb_typeof(p_answers) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'INVALID_SUBMISSION';
  end if;

  select a.* into v_attempt
  from public.exam_attempts a
  where a.token_hash = p_token_hash
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'ATTEMPT_NOT_FOUND';
  end if;

  select e.answer_key into v_key
  from public.school_exams e
  where e.id = v_attempt.exam_id;

  select s.status into v_school_status
  from public.schools s
  where s.id = v_attempt.school_uuid;

  if v_school_status <> 'active' then
    raise exception using errcode = 'P0001', message = 'SCHOOL_UNAVAILABLE';
  end if;

  if v_attempt.submitted_at is not null then
    raise exception using errcode = 'P0001', message = 'ATTEMPT_ALREADY_SUBMITTED';
  end if;

  if v_attempt.expires_at < now() - interval '2 minutes' then
    raise exception using errcode = 'P0001', message = 'ATTEMPT_EXPIRED';
  end if;

  if jsonb_typeof(v_key) <> 'array' then
    raise exception using errcode = 'P0001', message = 'EXAM_ANSWER_KEY_INVALID';
  end if;

  v_total := jsonb_array_length(v_key);
  if v_total < 1 or v_total > 500 or jsonb_array_length(p_answers) <> v_total then
    raise exception using errcode = '22023', message = 'ANSWER_COUNT_MISMATCH';
  end if;

  for v_i in 0..v_total - 1 loop
    v_correct := v_key -> v_i;
    v_answer := p_answers -> v_i;

    if jsonb_typeof(v_correct) <> 'number' then
      raise exception using errcode = 'P0001', message = 'EXAM_ANSWER_KEY_INVALID';
    end if;

    v_correct_number := (v_correct #>> '{}')::numeric;
    if trunc(v_correct_number) <> v_correct_number or v_correct_number < 0 or v_correct_number > 3 then
      raise exception using errcode = 'P0001', message = 'EXAM_ANSWER_KEY_INVALID';
    end if;

    if v_answer <> 'null'::jsonb then
      if jsonb_typeof(v_answer) <> 'number' then
        raise exception using errcode = '22023', message = 'ANSWER_VALUE_INVALID';
      end if;
      v_answer_number := (v_answer #>> '{}')::numeric;
      if trunc(v_answer_number) <> v_answer_number or v_answer_number < 0 or v_answer_number > 3 then
        raise exception using errcode = '22023', message = 'ANSWER_VALUE_INVALID';
      end if;
      if v_answer_number = v_correct_number then
        v_score := v_score + 1;
      end if;
    end if;
  end loop;

  update public.exam_attempts
  set answers = p_answers,
      score = v_score,
      total_questions = v_total,
      submitted_at = now()
  where id = v_attempt.id;

  return jsonb_build_object(
    'attempt_id', v_attempt.id,
    'score', v_score,
    'total_questions', v_total,
    'submitted_at', now()
  );
end;
$$;

revoke all on function public.start_exam_attempt(text, text) from public, anon, authenticated;
revoke all on function public.submit_exam_attempt(text, jsonb) from public, anon, authenticated;
grant execute on function public.start_exam_attempt(text, text) to service_role;
grant execute on function public.submit_exam_attempt(text, jsonb) to service_role;
