import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function getKeys(name: string): Record<string, string> {
  const raw = Deno.env.get(name);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function randomHex(bytes = 32): string {
  const values = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(values, (value) => value.toString(16).padStart(2, "0")).join("");
}

async function readBodyLimited(req: Request, maxBytes: number): Promise<string | null> {
  const declaredLength = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return null;
  if (!req.body) return "";

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}


Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "Method not allowed." });

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const publishableKey = getKeys("SUPABASE_PUBLISHABLE_KEYS").default ||
      Deno.env.get("SUPABASE_ANON_KEY");
    const secretKey = getKeys("SUPABASE_SECRET_KEYS").default ||
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!url || !publishableKey || !secretKey) {
      console.error("Required school admin environment values are unavailable.");
      return json(500, { error: "School administration service is not configured." });
    }

    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!token) return json(401, { error: "Authentication required." });

    const authClient = createClient(url, publishableKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: authData, error: authError } = await authClient.auth.getUser(token);
    if (authError || !authData.user) return json(401, { error: "Your session is invalid or expired." });

    const admin = createClient(url, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const rawBody = await readBodyLimited(req, 4_500_000);
    if (rawBody === null) return json(413, { error: "Request is too large." });
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(rawBody);
    } catch (_) {
      return json(400, { error: "Request body must be valid JSON." });
    }
    if (!body || typeof body.action !== "string") {
      return json(400, { error: "A valid action is required." });
    }

    // Teacher workspace school discovery is limited to schools with an active staff membership.
    if (body.action === "list_staff_schools") {
      const { data: memberships, error: membershipsError } = await admin
        .from("school_memberships")
        .select("school_id,role")
        .eq("user_id", authData.user.id)
        .in("role", ["owner", "admin", "teacher", "invigilator"]);
      if (membershipsError) {
        console.error("Staff school lookup failed:", membershipsError.message);
        return json(500, { error: "Could not load your assigned schools." });
      }
      const schoolIds = [...new Set((memberships ?? []).map((row) => row.school_id))];
      if (!schoolIds.length) return json(200, { schools: [] });
      const { data: rows, error } = await admin.from("schools")
        .select("id,name,status").in("id", schoolIds).order("name", { ascending: true });
      if (error) {
        console.error("Staff school details lookup failed:", error.message);
        return json(500, { error: "Could not load school details." });
      }
      const roleBySchool = new Map((memberships ?? []).map((row) => [row.school_id, row.role]));
      return json(200, { schools: (rows ?? []).map((row) => ({
        id: row.id, name: row.name, status: row.status, role: roleBySchool.get(row.id) ?? null
      })) });
    }

    // Return only schools this signed-in user manages. This keeps school discovery
    // server-side instead of depending on browser queries to privileged membership data.
    if (body.action === "list_managed_schools") {
      const { data: memberships, error: membershipsError } = await admin
        .from("school_memberships")
        .select("school_id,role")
        .eq("user_id", authData.user.id)
        .in("role", ["owner", "admin"]);

      if (membershipsError) {
        console.error("Managed school lookup failed:", membershipsError.message);
        return json(500, { error: "Could not load your managed schools." });
      }

      const schoolIds = [...new Set((memberships ?? []).map((row) => row.school_id))];
      if (!schoolIds.length) return json(200, { schools: [] });

      const { data: managedSchools, error: managedSchoolsError } = await admin
        .from("schools")
        .select("id,name,status")
        .in("id", schoolIds)
        .order("name", { ascending: true });

      if (managedSchoolsError) {
        console.error("Managed school details lookup failed:", managedSchoolsError.message);
        return json(500, { error: "Could not load your school details." });
      }

      const roleBySchool = new Map((memberships ?? []).map((row) => [row.school_id, row.role]));
      return json(200, {
        schools: (managedSchools ?? []).map((row) => ({
          id: row.id,
          name: row.name,
          status: row.status,
          role: roleBySchool.get(row.id) ?? null
        }))
      });
    }

    const schoolId = body.school_id;
    if (!isUuid(schoolId)) return json(400, { error: "A valid school ID is required." });

    const { data: school, error: schoolError } = await admin
      .from("schools")
      .select("id,name,code,status")
      .eq("id", schoolId)
      .maybeSingle();

    if (schoolError) {
      console.error("School lookup failed:", schoolError.message);
      return json(500, { error: "Could not verify this school." });
    }
    if (!school) return json(404, { error: "School not found." });
    if (school.status !== "active") {
      return json(403, { error: "This school is suspended. Reactivate it before managing staff." });
    }

    const { data: membership, error: membershipLookupError } = await admin
      .from("school_memberships")
      .select("role")
      .eq("school_id", schoolId)
      .eq("user_id", authData.user.id)
      .maybeSingle();

    if (membershipLookupError) {
      console.error("School administrator membership lookup failed:", membershipLookupError.message);
      return json(500, { error: "Could not verify your school permissions." });
    }
    if (!membership || !["owner", "admin", "teacher", "invigilator"].includes(membership.role)) {
      return json(403, { error: "You do not have staff access to this school." });
    }
    const staffReadOnlyActions = ["list_exams", "list_exam_attempts", "list_exam_events"];
    if (["teacher", "invigilator"].includes(membership.role) && !staffReadOnlyActions.includes(body.action)) {
      return json(403, { error: "Teacher and invigilator accounts have read-only monitoring access." });
    }

    const audit = async (
      action: string,
      entityId: string | null,
      details: Record<string, unknown>,
      entityType = "school_membership"
    ) => {
      const { error } = await admin.from("platform_audit_logs").insert({
        actor_id: authData.user.id,
        action,
        entity_type: entityType,
        entity_id: entityId,
        details: { school_id: schoolId, school_name: school.name, ...details }
      });
      if (error) {
        console.error("School staff audit insert failed:", error.message);
        return false;
      }
      return true;
    };

    if (body.action === "create_exam") {
      const title = typeof body.exam_title === "string" ? body.exam_title.trim() : "";
      const examType = body.exam_type === "pdf" ? "pdf" : body.exam_type === "text" ? "text" : "";
      const duration = Number(body.duration_minutes);
      const questions = body.questions;
      const answerKey = body.answer_key;
      const pdfDataUrl = typeof body.pdf_data_url === "string" ? body.pdf_data_url : null;

      if (title.length < 3 || title.length > 180) {
        return json(400, { error: "Exam title must contain 3–180 characters." });
      }
      if (!examType) return json(400, { error: "Exam type must be text or pdf." });
      if (!Number.isInteger(duration) || duration < 5 || duration > 300) {
        return json(400, { error: "Exam duration must be between 5 and 300 minutes." });
      }
      if (!Array.isArray(questions) || questions.length < 1 || questions.length > 500 ||
          !Array.isArray(answerKey) || answerKey.length !== questions.length) {
        return json(400, { error: "Questions and answer key must be arrays with the same 1–500 item count." });
      }

      if (examType === "text") {
        for (const question of questions) {
          if (!question || typeof question !== "object" || Array.isArray(question)) {
            return json(400, { error: "Each text question must be an object." });
          }
          const prompt = question.q ?? question.question ?? question.prompt;
          const options = question.options;
          if (typeof prompt !== "string" || prompt.trim().length < 1 || prompt.length > 3000 ||
              !Array.isArray(options) || options.length < 2 || options.length > 4 ||
              options.some((option) => typeof option !== "string" || !option.trim() || option.length > 1000)) {
            return json(400, { error: "Each text question needs a prompt and 2–4 text options." });
          }
        }
      } else {
        if (!pdfDataUrl || !/^data:application\/pdf;base64,/i.test(pdfDataUrl) || pdfDataUrl.length > 4_000_000) {
          return json(400, { error: "Upload a PDF smaller than approximately 3 MB." });
        }
        try {
          const encodedPdf = pdfDataUrl.slice(pdfDataUrl.indexOf(",") + 1);
          const pdfHeader = atob(encodedPdf.slice(0, 16));
          if (!pdfHeader.startsWith("%PDF-")) {
            return json(400, { error: "The selected file does not have a valid PDF header." });
          }
        } catch (_) {
          return json(400, { error: "The selected PDF file could not be validated." });
        }
        if (questions.some((question) =>
          !question || typeof question !== "object" || Array.isArray(question) ||
          !["mcq", "tf"].includes(String(question.type || "mcq").toLowerCase())
        )) {
          return json(400, { error: "PDF question metadata must use mcq or tf question types." });
        }
      }

      for (let index = 0; index < answerKey.length; index++) {
        const value = answerKey[index];
        const type = examType === "pdf" ? String(questions[index]?.type || "mcq").toLowerCase() : "mcq";
        const maxValue = type === "tf" ? 1 : examType === "text" ? questions[index].options.length - 1 : 3;
        if (!Number.isInteger(value) || value < 0 || value > Math.min(3, maxValue)) {
          return json(400, { error: "Each correct answer must be a valid zero-based option index." });
        }
      }

      const storedQuestions = examType === "pdf"
        ? { items: questions.map((question) => ({ type: String(question.type || "mcq").toLowerCase() })) }
        : questions.map((question) => ({
            q: String(question.q ?? question.question ?? question.prompt).trim(),
            options: (question.options as string[]).map((option: string) => option.trim())
          }));

      const { data: exam, error } = await admin
        .from("school_exams")
        .insert({
          school_id: school.code,
          school_uuid: schoolId,
          exam_title: title,
          exam_type: examType,
          duration_minutes: duration,
          pdf_data_url: examType === "pdf" ? pdfDataUrl : null,
          questions_json: storedQuestions,
          answer_key: answerKey,
          status: "ACTIVE",
          is_active: true
        })
        .select("id,exam_title,exam_type,duration_minutes,status,is_active,created_at")
        .single();

      if (error || !exam) {
        console.error("School exam creation failed:", error?.message ?? "No row returned");
        return json(500, { error: "Could not create this exam." });
      }

      const auditLogged = await audit("school_exam_created", exam.id, {
        exam_title: exam.exam_title,
        exam_type: exam.exam_type,
        duration_minutes: exam.duration_minutes
      }, "school_exam");

      return json(201, {
        exam,
        audit_logged: auditLogged,
        warning: auditLogged ? null : "The exam was created, but its audit event could not be saved."
      });
    }

    if (body.action === "list_exams") {
      const { data: exams, error } = await admin
        .from("school_exams")
        .select("id,exam_title,exam_type,duration_minutes,status,is_active,created_at")
        .eq("school_id", school.code)
        .order("created_at", { ascending: false })
        .limit(100);

      if (error) {
        console.error("School exam list failed:", error.message);
        return json(500, { error: "Could not load this school's exams." });
      }
      return json(200, { exams: exams ?? [] });
    }

    if (body.action === "list_exam_attempts") {
      const { data: attempts, error } = await admin
        .from("exam_attempts")
        .select("id,exam_id,student_label,started_at,expires_at,submitted_at,score,total_questions")
        .eq("school_uuid", schoolId)
        .order("started_at", { ascending: false })
        .limit(100);

      if (error) {
        console.error("Exam attempt list failed:", error.message);
        return json(500, { error: "Could not load exam submissions." });
      }

      const examIds = [...new Set((attempts ?? []).map((row) => row.exam_id))];
      const { data: examRows, error: examLookupError } = examIds.length
        ? await admin.from("school_exams").select("id,exam_title").in("id", examIds)
        : { data: [], error: null };

      if (examLookupError) {
        console.error("Exam title lookup failed:", examLookupError.message);
        return json(500, { error: "Could not load exam titles for submissions." });
      }

      const titleById = new Map((examRows ?? []).map((row) => [row.id, row.exam_title]));
      return json(200, {
        attempts: (attempts ?? []).map((row) => ({
          ...row,
          exam_title: titleById.get(row.exam_id) ?? "Exam"
        }))
      });
    }

    if (body.action === "list_exam_events") {
      const { data: events, error } = await admin
        .from("exam_attempt_events")
        .select("id,attempt_id,exam_id,event_type,severity,risk_points,created_at")
        .eq("school_uuid", schoolId)
        .order("created_at", { ascending: false })
        .limit(200);

      if (error) {
        console.error("Exam proctoring event list failed:", error.message);
        return json(500, { error: "Could not load this school's proctoring events." });
      }

      const attemptIds = [...new Set((events ?? []).map((row) => row.attempt_id))];
      const examIds = [...new Set((events ?? []).map((row) => row.exam_id))];
      const [attemptResult, examResult] = await Promise.all([
        attemptIds.length
          ? admin.from("exam_attempts").select("id,student_label").eq("school_uuid", schoolId).in("id", attemptIds)
          : Promise.resolve({ data: [], error: null }),
        examIds.length
          ? admin.from("school_exams").select("id,exam_title").eq("school_id", school.code).in("id", examIds)
          : Promise.resolve({ data: [], error: null })
      ]);

      if (attemptResult.error || examResult.error) {
        console.error("Proctoring event context lookup failed:",
          attemptResult.error?.message ?? examResult.error?.message);
        return json(500, { error: "Could not load candidate details for proctoring events." });
      }

      const studentByAttempt = new Map((attemptResult.data ?? []).map((row) => [row.id, row.student_label]));
      const titleByExam = new Map((examResult.data ?? []).map((row) => [row.id, row.exam_title]));
      return json(200, {
        events: (events ?? []).map((row) => ({
          ...row,
          student_label: studentByAttempt.get(row.attempt_id) ?? "Candidate",
          exam_title: titleByExam.get(row.exam_id) ?? "Exam"
        }))
      });
    }

    if (body.action === "set_exam_status") {
      const examId = body.exam_id;
      const status = typeof body.status === "string" ? body.status.toUpperCase() : "";
      if (!isUuid(examId)) return json(400, { error: "A valid exam ID is required." });
      if (!["ACTIVE", "PAUSED", "CLOSED"].includes(status)) {
        return json(400, { error: "Status must be ACTIVE, PAUSED, or CLOSED." });
      }

      const { data: updatedExam, error } = await admin
        .from("school_exams")
        .update({ status, is_active: status === "ACTIVE" })
        .eq("id", examId)
        .eq("school_id", school.code)
        .select("id,exam_title,status,is_active")
        .maybeSingle();

      if (error) {
        console.error("Exam status update failed:", error.message);
        return json(500, { error: "Could not update this exam." });
      }
      if (!updatedExam) return json(404, { error: "Exam not found in this school." });

      const auditLogged = await audit("school_exam_status_changed", updatedExam.id, {
        exam_title: updatedExam.exam_title,
        status: updatedExam.status
      }, "school_exam");

      return json(200, {
        exam: updatedExam,
        audit_logged: auditLogged,
        warning: auditLogged ? null : "Exam status changed, but its audit event could not be saved."
      });
    }

    if (body.action === "issue_exam_access") {
      const examId = body.exam_id;
      const studentLabel = typeof body.student_label === "string" ? body.student_label.trim() : "";
      const requestedMinutes = Number(body.expires_in_minutes ?? 60);
      const expiresInMinutes = Number.isFinite(requestedMinutes)
        ? Math.max(5, Math.min(1440, Math.floor(requestedMinutes)))
        : 60;

      if (!isUuid(examId)) return json(400, { error: "A valid exam ID is required." });
      if (studentLabel.length < 1 || studentLabel.length > 120) {
        return json(400, { error: "Student label must contain 1–120 characters." });
      }

      const { data: exam, error: examError } = await admin
        .from("school_exams")
        .select("id,exam_title,school_id,status,is_active")
        .eq("id", examId)
        .eq("school_id", school.code)
        .maybeSingle();

      if (examError) {
        console.error("Exam access lookup failed:", examError.message);
        return json(500, { error: "Could not verify the selected exam." });
      }
      if (!exam) return json(404, { error: "Exam not found in this school." });
      if (!exam.is_active || String(exam.status).toUpperCase() !== "ACTIVE") {
        return json(409, { error: "Activate the exam before issuing student access." });
      }

      const accessCode = randomHex();
      const codeHash = await sha256Hex(accessCode);
      const expiresAt = new Date(Date.now() + expiresInMinutes * 60_000).toISOString();
      const { data: accessRow, error: accessError } = await admin
        .from("exam_access_codes")
        .insert({
          school_uuid: schoolId,
          exam_id: examId,
          code_hash: codeHash,
          student_label: studentLabel,
          created_by: authData.user.id,
          expires_at: expiresAt
        })
        .select("id,expires_at")
        .single();

      if (accessError || !accessRow) {
        console.error("Exam access code creation failed:", accessError?.message ?? "No row returned");
        return json(500, { error: "Could not create student exam access." });
      }

      const auditLogged = await audit("exam_access_code_issued", accessRow.id, {
        exam_id: examId,
        exam_title: exam.exam_title,
        student_label: studentLabel,
        expires_at: accessRow.expires_at
      }, "exam_access_code");

      return json(201, {
        access_code: accessCode,
        student_label: studentLabel,
        exam_id: examId,
        expires_at: accessRow.expires_at,
        audit_logged: auditLogged,
        warning: auditLogged ? null : "The access code was created, but its audit event could not be saved. Review server logs."
      });
    }

    if (body.action === "list_teachers") {
      const { data: rows, error } = await admin
        .from("school_memberships")
        .select("id,user_id,role,created_at")
        .eq("school_id", schoolId)
        .in("role", ["teacher", "invigilator"])
        .order("created_at", { ascending: true })
        .limit(250);

      if (error) {
        console.error("Teacher list query failed:", error.message);
        return json(500, { error: "Could not load this school's teachers." });
      }

      const teachers = await Promise.all((rows ?? []).map(async (row) => {
        const { data, error: userError } = await admin.auth.admin.getUserById(row.user_id);
        if (userError) console.error("Teacher email lookup failed:", userError.message);
        return {
          membership_id: row.id,
          email: data?.user?.email ?? "Unavailable",
          role: row.role,
          created_at: row.created_at
        };
      }));

      return json(200, { school: { id: school.id, name: school.name }, teachers });
    }

    if (body.action === "invite_teacher") {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json(400, { error: "Enter a valid teacher email address." });
      }

      const redirectSetting = Deno.env.get("EGP_TEACHER_INVITE_REDIRECT_URL")?.trim();
      let inviteRedirectTo = "";
      try {
        if (!redirectSetting) throw new Error("Missing redirect setting.");
        const parsedRedirect = new URL(redirectSetting);
        if (parsedRedirect.protocol !== "https:" || parsedRedirect.hash) {
          throw new Error("Invitation redirect must be an HTTPS URL without a fragment.");
        }
        inviteRedirectTo = parsedRedirect.toString();
      } catch (_) {
        console.error("Teacher invitation redirect is not configured with a valid HTTPS URL.");
        return json(500, {
          error: "Teacher invitation is not configured yet. Ask the platform administrator to set the staging invitation redirect URL."
        });
      }

      const { data: invitation, error: invitationError } =
        await admin.auth.admin.inviteUserByEmail(email, { redirectTo: inviteRedirectTo });

      if (invitationError || !invitation.user) {
        const message = invitationError?.message ?? "Invitation could not be created.";
        console.error("Teacher invitation failed:", message);
        if (/already|registered|exists/i.test(message)) {
          return json(409, { error: "This email may already have an account. Existing-user assignment is not enabled yet." });
        }
        if (/rate limit|too many|email.*send/i.test(message)) {
          return json(429, { error: "The email provider is rate-limiting invitations. Check Auth email delivery settings and try again later." });
        }
        return json(502, { error: "Supabase could not send the invitation. Check Auth email delivery settings." });
      }

      const invitedUserId = invitation.user.id;
      const { data: newMembership, error: insertError } = await admin
        .from("school_memberships")
        .insert({ school_id: schoolId, user_id: invitedUserId, role: "teacher" })
        .select("id,role,created_at")
        .single();

      if (insertError || !newMembership) {
        console.error("Teacher membership creation failed after invite:", insertError?.message ?? "No row returned");
        const auditLogged = await audit("teacher_invitation_membership_failed", null, {
          invited_email: email,
          invited_user_id: invitedUserId,
          error_code: insertError?.code ?? null
        });
        return json(500, {
          error: "An invitation was sent, but school access could not be assigned. Do not resend yet; an administrator must review the pending account.",
          invitation_sent: true,
          audit_logged: auditLogged
        });
      }

      const auditLogged = await audit("teacher_invited", newMembership.id, {
        invited_email: email,
        role: "teacher"
      });

      return json(201, {
        teacher: {
          membership_id: newMembership.id,
          email,
          role: newMembership.role,
          created_at: newMembership.created_at
        },
        audit_logged: auditLogged,
        warning: auditLogged ? null : "Teacher access was created, but the audit event could not be saved. Review the server logs."
      });
    }

    return json(400, { error: "Unsupported school administration action." });
  } catch (error) {
    console.error("School administration request failed:", error instanceof Error ? error.message : "Unknown error");
    return json(500, { error: "Unexpected school administration error." });
  }
});
