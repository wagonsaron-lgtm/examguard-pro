insert into auth.users(id)
values ('11111111-1111-4111-8111-111111111111');

insert into public.schools(id, code, status)
values
  ('22222222-2222-4222-8222-222222222222', 'test-school', 'active'),
  ('44444444-4444-4444-8444-444444444444', 'other-school', 'active');

insert into public.school_exams(
  id, school_id, school_uuid, exam_title, exam_type, duration_minutes,
  questions_json, answer_key, is_active, status
) values (
  '33333333-3333-4333-8333-333333333333',
  'test-school',
  '22222222-2222-4222-8222-222222222222',
  'Secure RPC Test',
  'text',
  15,
  '[{"q":"Question one","options":["Wrong","Correct"]},{"q":"Question two","options":["Correct","Wrong"]}]'::jsonb,
  '[1,0]'::jsonb,
  true,
  'ACTIVE'
);

insert into public.exam_access_codes(
  school_uuid, exam_id, code_hash, student_label, created_by, expires_at
) values (
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
  repeat('a', 64),
  'Test Candidate',
  '11111111-1111-4111-8111-111111111111',
  now() + interval '1 hour'
);

-- Deliberately mismatched tenant ownership: this code belongs to school B,
-- while its exam belongs to school A. The start RPC must reject the pair.
insert into public.exam_access_codes(
  school_uuid, exam_id, code_hash, student_label, created_by, expires_at
) values (
  '44444444-4444-4444-8444-444444444444',
  '33333333-3333-4333-8333-333333333333',
  repeat('c', 64),
  'Cross-school Candidate',
  '11111111-1111-4111-8111-111111111111',
  now() + interval '1 hour'
);

set role service_role;
do $$
declare
  started jsonb;
  resumed jsonb;
  submitted jsonb;
begin
  started := public.start_exam_attempt(repeat('a', 64), repeat('b', 64));
  if started ->> 'student_label' <> 'Test Candidate' then
    raise exception 'start_exam_attempt returned unexpected candidate';
  end if;

  resumed := public.resume_exam_attempt(repeat('b', 64));
  if resumed ->> 'attempt_id' <> started ->> 'attempt_id' then
    raise exception 'resume_exam_attempt did not return the active attempt';
  end if;

  submitted := public.record_exam_attempt_event(repeat('b', 64), 'TAB_SWITCH');
  if (submitted ->> 'recorded')::boolean is not true or
     (submitted ->> 'risk_points')::integer <> 8 then
    raise exception 'valid proctoring event was not recorded with server risk';
  end if;
  resumed := public.record_exam_attempt_event(repeat('b', 64), 'TAB_SWITCH');
  if (resumed ->> 'recorded')::boolean is not false then
    raise exception 'duplicate proctoring event was not rate limited';
  end if;

  -- Simulate a corrupted cross-tenant exam reference after an attempt exists.
  -- Every attempt RPC must independently reject the mismatch.
  update public.school_exams
  set school_id = 'other-school',
      school_uuid = '44444444-4444-4444-8444-444444444444'
  where id = '33333333-3333-4333-8333-333333333333';

  begin
    perform public.resume_exam_attempt(repeat('b', 64));
    raise exception 'resume accepted an exam owned by another school';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%EXAM_UNAVAILABLE%' then raise; end if;
  end;

  begin
    perform public.submit_exam_attempt(repeat('b', 64), '[1,0]'::jsonb);
    raise exception 'submit accepted an exam owned by another school';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%EXAM_UNAVAILABLE%' then raise; end if;
  end;

  begin
    perform public.record_exam_attempt_event(repeat('b', 64), 'WINDOW_BLUR');
    raise exception 'event recording accepted an exam owned by another school';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%EXAM_UNAVAILABLE%' then raise; end if;
  end;

  update public.school_exams
  set school_id = 'test-school',
      school_uuid = '22222222-2222-4222-8222-222222222222'
  where id = '33333333-3333-4333-8333-333333333333';

  update public.schools set status = 'suspended'
  where id = '22222222-2222-4222-8222-222222222222';
  begin
    perform public.record_exam_attempt_event(repeat('b', 64), 'WINDOW_BLUR');
    raise exception 'event was accepted while school was suspended';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%SCHOOL_UNAVAILABLE%' then raise; end if;
  end;
  update public.schools set status = 'active'
  where id = '22222222-2222-4222-8222-222222222222';

  update public.school_exams set status = 'PAUSED', is_active = false
  where id = '33333333-3333-4333-8333-333333333333';
  begin
    perform public.record_exam_attempt_event(repeat('b', 64), 'WINDOW_BLUR');
    raise exception 'event was accepted while exam was paused';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%EXAM_UNAVAILABLE%' then raise; end if;
  end;
  update public.school_exams set status = 'ACTIVE', is_active = true
  where id = '33333333-3333-4333-8333-333333333333';

  begin
    perform public.record_exam_attempt_event(repeat('b', 64), 'NOT_ALLOWED');
    raise exception 'unsupported proctoring event type was accepted';
  exception when sqlstate '22023' then
    null;
  end;

  begin
    perform public.submit_exam_attempt(repeat('b', 64), '[9,0]'::jsonb);
    raise exception 'out-of-range answer was accepted';
  exception when sqlstate '22023' then
    null;
  end;

  submitted := public.submit_exam_attempt(repeat('b', 64), '[1,1]'::jsonb);
  if (submitted ->> 'score')::integer <> 1 then
    raise exception 'server-side score was incorrect';
  end if;
  if (submitted ->> 'total_questions')::integer <> 2 then
    raise exception 'server-side question count was incorrect';
  end if;

  begin
    perform public.record_exam_attempt_event(repeat('b', 64), 'WINDOW_BLUR');
    raise exception 'proctoring event was accepted after submission';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%ATTEMPT_ALREADY_SUBMITTED%' then
      raise;
    end if;
  end;

  begin
    perform public.submit_exam_attempt(repeat('b', 64), '[1,1]'::jsonb);
    raise exception 'duplicate submission was accepted';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%ATTEMPT_ALREADY_SUBMITTED%' then
      raise;
    end if;
  end;

  begin
    perform public.start_exam_attempt(repeat('a', 64), repeat('c', 64));
    raise exception 'one-time access code was reused';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%ACCESS_CODE_INVALID_OR_USED%' then
      raise;
    end if;
  end;

  begin
    perform public.start_exam_attempt(repeat('c', 64), repeat('d', 64));
    raise exception 'cross-school access code was accepted for another school exam';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%EXAM_UNAVAILABLE%' then
      raise;
    end if;
  end;
end $$;
reset role;

set role authenticated;
do $$
begin
  begin
    perform 1 from public.exam_attempt_events;
    raise exception 'authenticated direct proctoring event read was not blocked';
  exception when insufficient_privilege then
    null;
  end;

  begin
    perform public.record_exam_attempt_event(repeat('b', 64), 'TAB_SWITCH');
    raise exception 'authenticated proctoring event RPC execution was not blocked';
  exception when insufficient_privilege then
    null;
  end;
end $$;
reset role;

set role anon;
do $$
begin
  begin
    perform 1 from public.exam_attempts;
    raise exception 'anonymous table read was not blocked';
  exception when insufficient_privilege then
    null;
  end;

  begin
    perform 1 from public.exam_attempt_events;
    raise exception 'anonymous proctoring event read was not blocked';
  exception when insufficient_privilege then
    null;
  end;

  begin
    perform public.record_exam_attempt_event(repeat('b', 64), 'TAB_SWITCH');
    raise exception 'anonymous proctoring event RPC execution was not blocked';
  exception when insufficient_privilege then
    null;
  end;

  begin
    perform public.resume_exam_attempt(repeat('b', 64));
    raise exception 'anonymous RPC execution was not blocked';
  exception when insufficient_privilege then
    null;
  end;
end $$;
reset role;
