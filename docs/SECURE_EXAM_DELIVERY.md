# Secure Exam Delivery — Implementation Notes

**Branch:** `feature/teacher-management-foundation`  
**State:** Draft implementation. No Supabase migration or Edge Function has been deployed.

## Components added

- `supabase/migrations/20261231_secure_exam_attempts.sql`
  - Creates `exam_access_codes` and `exam_attempts`.
  - Enables RLS and revokes direct access from `anon` and `authenticated`.
  - Adds service-role-only database functions to atomically redeem a one-time code, resume an active attempt, and score a submission using the private `school_exams.answer_key`.
- `supabase/functions/student-exam/index.ts`
  - Public Edge Function protected by high-entropy, one-time access codes and attempt bearer tokens.
  - Adds `record_event`, which validates the attempt token and records only allowlisted browser-integrity signals through a private database RPC.
  - Delivers a strict allowlist of exam fields; the answer key is read only server-side and is never included in the response.
  - Validates submissions and returns only the resulting score and question count.
- `supabase/functions/school-admin/index.ts`
  - Adds authorized exam creation, exam listing, pause/activate/close, attempt listing, and one-time student-code issuance.
  - Every action runs only after the signed-in caller's owner/admin membership in the selected active school has been verified.
- `school-admin.html`
  - Provides owner/admin teacher management, exam creation and status controls, one-time access-code issuance, exam-submission review, and school-scoped integrity-event review.
- `teacher.html`
  - Replaces the legacy direct-table teacher portal with authenticated, read-only monitoring. It discovers only assigned staff schools and loads exams, attempts, and integrity events through the authenticated Edge Function.
- `student-secure.html`
  - Adds a student code-entry and exam-delivery page with server-side scoring and same-tab session recovery.
- `js/secure-attempt-monitor.js`
  - Adds opt-in page-lifecycle signal reporting for tab visibility, window focus, fullscreen changes, clipboard events, and session heartbeat. It does not capture camera or microphone media.
- `docs/LEGACY_PRODUCTION_SECURITY_INVENTORY.md`
  - Records the exact legacy public RLS policies and grants found during a read-only inspection of the connected project.
- `docs/SECURE_PROCTORING_ARCHITECTURE.md`
  - Documents why the legacy CCTV channel must not be reused and defines privacy and authorization gates for a future pilot.

## Access-code lifecycle

1. A signed-in school owner/admin creates an exam through `school-admin.html`.
2. The administrator issues a one-time code for a student label and expiry.
3. Only a SHA-256 hash of the code is stored. The raw code is returned once to the administrator.
4. The student enters the code on `student-secure.html`.
5. The Edge Function hashes the code and calls the atomic `start_exam_attempt` database function. A code can create only one attempt.
6. The server returns a random 256-bit attempt token and sanitized exam content. The token is stored in the browser tab's `sessionStorage`.
7. The student submits zero-based answer indexes. The server scores them against `answer_key` and records the result. Duplicate or expired submissions are rejected.
8. The school admin can view attempts and scores in the staff console.

## API contract

The `student-exam` function accepts POST actions:

- `start_attempt`: `{ action, access_code }`
- `resume_attempt`: `{ action, attempt_token }`
- `submit_attempt`: `{ action, attempt_token, answers }`
- `record_event`: `{ action, attempt_token, event_type }`

The student endpoint is configured with `verify_jwt = false` because students do not currently have Auth accounts. This is intentional only because every operation requires a high-entropy, one-time code or attempt token, and all database operations use the server-side secret key. Never put a Supabase secret/service-role key in browser code.

The `school-admin` function remains JWT-authenticated and verifies the signed-in user's membership and school status for each request. Owner/admin memberships retain management actions. Teacher/invigilator memberships are limited server-side to `list_exams`, `list_exam_attempts`, and `list_exam_events`; other actions are rejected.

## Current limitations and release blockers

- The secure student page is a delivery/scoring pilot; it does **not** yet include the existing camera, audio, CCTV, or violation-monitoring workflow.
- Student labels are assigned by school staff; this flow does not independently authenticate a student's legal identity.
- PDF delivery currently uses a base64 data URL and limits the PDF to approximately 3 MB. A private Storage bucket with short-lived signed URLs should replace this before broad use.
- The new migration has not been applied. The new tables and RPCs do not exist in the connected production database yet.
- Existing public policies on `school_exams`, `exam_violations`, `school_invites`, and `schools` have **not** been changed. The legacy student and teacher pages may still use those paths.
- Do not route all students to `student-secure.html` or remove the legacy policies until the complete proctoring and violation-event workflow has been migrated and verified.
- GitHub Actions run #61 completed successfully on commit `95289c2` (2027-01-01), passing the Deno Edge Function type checks, browser JavaScript syntax checks, and PostgreSQL 16 migration/RPC tests. The SQL test suite covers one-time redemption, attempt resume, invalid answer rejection, server-side scoring, duplicate-submission rejection, event authorization/cooldowns, and anonymous/authenticated access denial. This CI result validates the isolated test environment only; staging integration and browser end-to-end tests remain required.
- These SQL tests use a minimal Supabase-like schema, not the connected Supabase project. The latest tests also verify that suspended schools and paused exams reject event recording, and that both `anon` and `authenticated` roles cannot read the private event table or execute its RPC. The read-only teacher portal and its role gate still require a passing CI run, browser test, cross-school integration test, concurrent redemption test, and full end-to-end exam test. No live-media authorization test has run.


## Attempt-bound integrity monitoring

- The secure student page sends a small allowlisted set of browser-session signals to the public `student-exam` Edge Function using its 256-bit attempt token.
- The function hashes the token and calls the service-role-only `record_exam_attempt_event` RPC. School, exam, candidate, severity, and risk points are derived server-side; the browser cannot choose another school or inflate risk values.
- `exam_attempt_events` has RLS enabled and direct access revoked from `anon` and `authenticated`. The school admin endpoint checks the caller's active owner/admin membership before returning events for that school.
- Event types include tab changes, window blur, fullscreen exit, clipboard activity, monitoring start/stop, and a low-frequency heartbeat. The database applies per-event cooldowns.
- These are review signals, not proof of misconduct. The pilot deliberately does not capture or store camera frames, microphone recordings, or live video.
- The legacy CCTV Realtime channel is not reused: its channel name is based on a public school code and its teacher identity is generated in browser session storage. It needs authenticated teacher membership, private-channel authorization, and a school/attempt-scoped signaling design before it can safely carry student media.
- The old `exam_violations` public policies and legacy student page remain unchanged. The secure event path is additive and does not yet make the production portal safe.

## Required validation before deployment

1. Apply the migration to a disposable staging project, not production.
2. Verify one-time code redemption is atomic under concurrent requests.
3. Verify invalid, expired, reused, and cross-school codes fail.
4. Verify the student response contains no `answer_key`, even for PDF exams.
5. Verify malformed answer arrays, out-of-range options, duplicate submissions, and expired attempts fail.
6. Verify a suspended school cannot start or submit an attempt.
7. Verify only an authenticated owner/admin can create exams, change status, issue codes, and view submissions.
8. Verify RLS blocks direct `anon` and `authenticated` access to the new attempt tables.
9. Verify browser-integrity event allowlisting, cooldowns, school/exam status gates, and rejection after submission.
10. Integrate any future camera/live-media feature only after the separate privacy and signaling architecture review is approved.
11. Only then prepare a separate migration to remove the legacy public exam, invite, and violation policies and update the production routes.

## Change boundary

All changes in this branch are GitHub source changes only. No live SQL, Edge Function deployment, production hosting change, or PR merge has been performed.
