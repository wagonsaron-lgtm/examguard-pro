# Secure proctoring and CCTV architecture decision

**Status:** Design proposal only. No live video transport or recording is enabled by this document.

## Decision

Do not connect the secure student attempt page to the legacy `exam-stream:<schoolCode>` Realtime channel.

The current legacy implementation has several authorization problems:

- The channel topic is derived from a public school code.
- A teacher identity is generated in browser session storage, so it is not proof of an authenticated teacher.
- The channel is joined without `private: true`.
- Broadcast payloads contain client-supplied student and teacher identifiers.
- The legacy student flow uploads snapshots directly to Storage and writes violation rows directly from the browser.
- The legacy teacher page is currently a design preview, not a verified, authenticated CCTV console.

A random-looking identifier in a browser is not an authorization boundary.

## Proposed trust model

The secure exam attempt currently uses a high-entropy, one-time access code and a separate high-entropy attempt token. The student does not have a Supabase Auth user session. Teachers do have authenticated Supabase accounts and school memberships.

Therefore, a normal Supabase Realtime private-channel policy based only on `auth.uid()` cannot authorize both sides as-is. Do not work around that mismatch by making channels public or trusting client-supplied role fields.

For a future live-media pilot, choose one of these designs after a dedicated threat-model review:

### Option A — Authenticated signaling relay (preferred for the current attempt-token model)

- Student sends signaling messages to a dedicated Edge Function using the attempt bearer token.
- The Edge Function hashes and validates the token against an active, unsubmitted attempt, its active exam, and its active school.
- Teacher sends signaling messages using a Supabase Auth JWT.
- Every teacher request verifies the user's current `school_memberships` row and role on the same `school_uuid` as the attempt. Do not trust a school ID supplied by the browser.
- The relay stores only short-lived signaling envelopes (offer, answer, ICE candidate) in a private table accessible only to the service role. Student and teacher clients never query that table directly.
- Every message is bound server-side to one attempt ID; enforce payload size, message type, TTL, per-attempt rate limits, and maximum connected reviewers.
- A teacher can join only attempts in a school where they have an explicitly authorized invigilator/teacher/admin role. Decide whether all teacher roles may view media; do not silently grant all school members access.
- Stop signaling when the attempt is submitted, expires, the school is suspended, or the teacher's membership is revoked.

This relay is a signaling design, not a media storage service. WebRTC media should remain peer-to-peer where practical. TURN credentials, if required, must be short-lived and server-issued.

### Option B — Short-lived authenticated student identity

This would require a deliberately designed student identity/session model and a secure way to bind that identity to the attempt. Do not treat user-editable metadata as an authorization claim. Do not create a student Auth account or custom JWT flow until token issuance, revocation, claim freshness, and membership/attempt binding have been reviewed and tested.

## Student privacy requirements before camera or microphone work

- Show a clear notice before requesting browser media permission: what is captured, who can view it, when monitoring begins and ends, and whether anything is recorded.
- Require affirmative school-authorized consent and follow applicable school policy and local law, including guardian requirements for minors.
- Camera and microphone must be separate, explicit choices. Audio capture should remain off by default; do not stream ambient audio just because video is enabled.
- Display an unmistakable live-monitoring indicator and provide a clear way to stop the stream where policy permits.
- Do not silently activate media, capture in the background, or continue after the exam ends.
- Do not save snapshots or recordings by default. If a school later approves evidence retention, define a private bucket, short-lived signed access, strict reviewer authorization, retention/deletion schedule, audit logs, size limits, and incident response before implementing uploads.
- Keep automated face-count or browser-focus signals as review indicators, never automatic proof of cheating or a basis for automatic punishment.
- Provide a documented alternative for students with no camera, accessibility needs, limited connectivity, or a device that cannot support the required browser APIs.

## Realtime-specific prerequisites

Supabase Realtime private channels require RLS authorization on `realtime.messages` and the client must join with `config: { private: true }`. The project's “Allow public access” setting must also be disabled before private-channel enforcement can be relied on.

Before considering a private Realtime design:

1. Inspect the project's Realtime public-access setting and all `realtime.messages` policies.
2. Define a trusted identity for both student and teacher participants.
3. Write narrow SELECT and INSERT policies for the exact topic and extension, tied to trusted database membership/attempt records.
4. Test cross-school denial, expired attempt denial, revoked teacher membership, and unauthorized broadcast sender/receiver denial.
5. Test revocation behavior: Realtime authorization is cached for the connection, so removing membership may not immediately stop an already connected client until its JWT is refreshed or expires.
6. Use private channels in every client and verify the server rejects public channel joins.

Current Supabase guidance: [Realtime Authorization](https://supabase.com/docs/guides/realtime/authorization).

## Rollout gates

- No production CCTV channel until the authorization model is implemented and reviewed.
- No camera/audio capture in the secure pilot until notice, consent, retention, and reviewer access are defined.
- No production RLS policy removal until the old student and teacher flows have been replaced and staging tests pass.
- No production deployment or database migration without explicit approval.
