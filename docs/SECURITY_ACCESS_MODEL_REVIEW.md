# ExamGuard Pro — Tenant Access and Exam Integrity Review

**Review date:** 2026-12-31  
**Branch:** `feature/teacher-management-foundation`  
**Status:** Source and schema review only. No production changes.

## Executive summary

The current repository contains multiple generations of the teacher and student portals. The Super Admin and school-staff Edge Functions add a safer authenticated management path, but the older public portals and permissive database policies still expose exam and monitoring data.

Do not treat the current tenant model as production-secure until the portal generations are consolidated and the access paths below are migrated together.

## Confirmed findings

### 1. Student exam answer-key exposure

`student-exam-v6.html` queries `school_exams` with `.select("*")`. The browser then reads `activeExam.answer_key` to calculate the student's score. The live table schema includes an `answer_key` JSONB column.

The live RLS policy `Allow public read school_exams` grants SELECT to both `anon` and `authenticated` with an unrestricted predicate. A client-side change to select fewer columns would not fix this: a student can still call the Data API directly while that policy exists.

**Required outcome:** only a trusted server function may read the answer key. The student endpoint must return a strict allowlist of exam fields and must never return answer-key data.

### 2. Public exam writes and status changes

The live policies `Allow public insert school_exams` and `Allow public update school_exams` grant unrestricted INSERT and UPDATE to `anon` and `authenticated`.

The legacy `teacher.html` page performs school upserts, exam uploads, exam inserts, and pause/resume updates directly from the browser. It does not establish a signed-in school-owner or teacher session before these actions.

**Required outcome:** move school/exam creation and exam status changes behind authenticated server-side operations that verify the caller's school membership and role. Store exam files privately and issue short-lived access only after authorization.

### 3. Public monitoring records

The live policies `Allow prototype select` and `Allow prototype insert` grant unrestricted SELECT and INSERT on `exam_violations` to `anon` and `authenticated`. The table includes student names, reasons, risk scores, and image evidence fields.

The legacy `js/teacher-wall.js` reads violation records directly from the browser. The student page also inserts monitoring records directly.

**Required outcome:** students submit events through a constrained server endpoint; school staff read records through an authenticated school-scoped endpoint. Evidence files should use private storage and authorized signed URLs, not unrestricted table access.

### 4. Multiple portal generations and schema drift

The public homepage links to `student.html` and `teacher.html`. The `_redirects` file separately routes `/student-dashboard` to `student-exam-v6.html` and `/teacher-dashboard` to the archived `teacher-admin-v5.html`.

The two student pages do not implement the same data flow:
- `student-exam-v6.html` uses `exam_title`, `pdf_data_url`, and `answer_key`.
- `student.html` reads `title`, `questions_json`, `status`, and `is_active`, then saves answers locally only.

The legacy `teacher.html` creates records using `title`, `file_path`, and `questions_json`, while the newer live table also contains the newer fields. The repository's baseline `supabase/schema.sql` does not describe the complete live schema.

**Required outcome:** choose one canonical exam schema and one canonical student/teacher route before writing final RLS policies. Keep an explicit compatibility plan for any legacy exams and links.

### 5. School invite lookup

The live `school_invites` policy allows public SELECT of active invite rows. The student page uses this table to resolve school links.

**Required outcome:** replace broad table reads with a narrowly scoped public lookup endpoint that returns only the minimum school-link information. Verify the school is active before issuing an exam session.

## Recommended implementation sequence

1. **Canonicalize routes and data contract.** Identify the production routes in use, choose the supported student and teacher portal versions, and document the final exam field contract.
2. **Protect teacher operations.** Extend the authenticated `school-admin` Edge Function with school-scoped exam creation, status changes, and authorized exam-file operations. Verify JWTs and check the caller's current `owner` or `admin` membership for every write.
3. **Add server-managed exam attempts.** Create a dedicated attempts/submissions table through a reviewed migration. A server function issues short-lived attempt credentials, returns sanitized questions, validates the attempt, scores answers using the private answer key, and prevents duplicate submissions.
4. **Move monitoring writes and reads.** Send student events to a constrained endpoint with input limits and school/exam validation. Return monitoring records only to authorized staff for the matching school.
5. **Migrate RLS last.** After replacement paths exist and are tested, remove public SELECT/INSERT/UPDATE policies on exams and monitoring records. Add explicit school-member policies or keep access behind Edge Functions as appropriate.
6. **Test before release.** Add tests for anonymous access, invalid/expired sessions, cross-school reads and writes, suspended schools, duplicate submissions, altered answers, oversized evidence, audit failures, and authorized staff access.

## Release blockers

- Answer keys are currently readable through the public exam SELECT policy.
- Public clients can currently insert and update exam records.
- Public clients can currently read and insert monitoring records.
- Legacy teacher actions are not tied to a verified school membership.
- No integration or browser tests have been run for the new student/staff security flow.

## Change boundary

This review did not change database policies, schema, Auth configuration, deployed Edge Functions, or production hosting. The next implementation should be delivered as reviewed source changes and migrations on a draft branch; production changes require a separate explicit approval.
