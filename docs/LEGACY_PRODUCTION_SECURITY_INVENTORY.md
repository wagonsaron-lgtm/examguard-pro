# Legacy production security inventory

**Inspection date:** 2026-12-31  
**Project:** `ai-exam-proctor` (`lsgrggezwkqhlthvfldd`)  
**Scope:** Read-only catalog inspection. No production objects or policies were changed.

## Confirmed live RLS policies

The following policy names and predicates were read from `pg_policies`:

| Table | Policy | Roles | Operation | Predicate |
|---|---|---|---|---|
| `school_exams` | `Allow public read school_exams` | anon, authenticated | SELECT | `true` |
| `school_exams` | `Allow public insert school_exams` | anon, authenticated | INSERT | `true` |
| `school_exams` | `Allow public update school_exams` | anon, authenticated | UPDATE | `true` |
| `exam_violations` | `Allow prototype select` | anon, authenticated | SELECT | `true` |
| `exam_violations` | `Allow prototype insert` | anon, authenticated | INSERT | `true` |
| `school_invites` | `Allow invite lookup` | anon, authenticated | SELECT | `is_active = true` |
| `school_memberships` | `Members can read their own memberships` | authenticated | SELECT | `user_id = auth.uid()` |
| `school_memberships` | `Users can create their own owner membership` | authenticated | INSERT | Own user, role owner, and school created by same user |
| `schools` | `Members can read their schools` | authenticated | SELECT | Creator or member |
| `schools` | `Platform admins can create schools` | authenticated | INSERT | User exists in platform_admins |

The three policies on `school_exams` allow anonymous and authenticated clients to read, insert, and update every row. The two `exam_violations` policies allow anonymous and authenticated clients to read and insert every row. The active-invite policy exposes active invite rows to anonymous clients; the table includes `invite_code`.

A separate privilege inspection confirmed that `anon` and `authenticated` currently have table-level SELECT, INSERT, and UPDATE grants on `school_exams`, `school_invites`, `exam_violations`, `school_memberships`, and `schools`. Grants do not replace RLS: the row policies still determine which operations succeed. In particular, the current public policies on the first three tables are the immediate exposure.

## Important schema facts observed

- `schools.status` is lowercase `active` or `suspended`.
- `school_memberships.school_id` is a UUID referencing `schools.id`.
- `school_exams.school_id` is a text school code and `school_exams.school_uuid` is the UUID foreign key.
- `school_exams.answer_key` is a JSONB column on the same row as the student-visible question data.
- `exam_violations.image_base64` is a text column; the legacy student page writes snapshots directly from the browser.
- `exam_violations.exam_id` is text, while `school_exams.id` is UUID. Do not assume these legacy identifiers can be joined without an explicit, validated conversion.
- `school_invites` stores `invite_code` in the same row as public school metadata.

## Why the legacy policies are not dropped in this PR

The legacy student page still reads `school_exams` directly and expects the existing public invite flow. The legacy teacher CCTV page also uses the old Realtime topic based on a school code. Removing the public policies before replacing those flows would break existing screens, but leaving them in place means the production application is **not secure for real exam content**.

Do not use the old pages for real exams containing confidential questions or answer keys. Do not upload real student camera images or identity information through the legacy direct-write path.

## Required staged replacement

1. Complete the secure attempt flow and verify it against a non-production Supabase project.
2. Replace the legacy student page's direct exam-table reads with the attempt-token Edge Function. Confirm no browser response contains `answer_key`.
3. Replace the legacy invite lookup with a server-side, rate-limited, single-use invitation/access flow. Do not return raw invitation secrets in list endpoints.
4. Replace the legacy teacher data access with authenticated school membership checks and school-scoped server endpoints.
5. Replace direct browser inserts into `exam_violations` with attempt-token-bound server validation and private evidence storage, if evidence capture is approved.
6. Inventory all consumers, views, functions, storage policies, and grants. Then prepare a separate, reviewed migration that removes only the obsolete policy names listed above and applies least-privilege grants/policies for the replacement workflows.
7. Test both positive and negative cases: a school A owner cannot access school B; a teacher cannot administer another school; an unauthenticated client cannot read exam content, invite secrets, violations, or answer keys.
8. Only after successful staging and explicit approval should production migration, deployment, and route changes be considered.

## Realtime inspection gap

This read-only inspection did not establish the project's Realtime “Allow public access” setting or enumerate `realtime.messages` policies. Those must be inspected before any private-channel rollout. Do not assume a channel is private merely because the client uses a random topic name.
