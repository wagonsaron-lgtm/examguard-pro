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

function randomHex(bytes = 32): string {
  const values = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(values, (value) => value.toString(16).padStart(2, "0")).join("");
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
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

function sanitizeQuestions(raw: unknown): unknown[] {
  const source = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).items)
      ? (raw as Record<string, unknown>).items as unknown[]
      : [];

  const allowed = ["id", "q", "question", "prompt", "text", "type", "options", "marks", "points"];
  return source.slice(0, 500).map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return {};
    const record = item as Record<string, unknown>;
    const safe: Record<string, unknown> = {};
    for (const key of allowed) {
      if (key in record) safe[key] = record[key];
    }
    if (Array.isArray(safe.options)) {
      safe.options = safe.options.slice(0, 8).map((option) =>
        typeof option === "string" ? option.slice(0, 1000) : ""
      );
    } else {
      delete safe.options;
    }
    for (const key of ["id", "q", "question", "prompt", "text", "type"]) {
      if (typeof safe[key] === "string") safe[key] = (safe[key] as string).slice(0, 3000);
    }
    return safe;
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "Method not allowed." });

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const secretKey = getKeys("SUPABASE_SECRET_KEYS").default ||
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!url || !secretKey) {
      console.error("Student exam service environment is unavailable.");
      return json(500, { error: "Exam service is not configured." });
    }

    const admin = createClient(url, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const rawBody = await readBodyLimited(req, 64_000);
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

    if (body.action === "start_attempt") {
      const accessCode = typeof body.access_code === "string" ? body.access_code.trim().toLowerCase() : "";
      if (!/^[a-f0-9]{64}$/.test(accessCode)) {
        return json(400, { error: "Enter a valid exam access code." });
      }

      const attemptToken = randomHex();
      const [codeHash, tokenHash] = await Promise.all([sha256(accessCode), sha256(attemptToken)]);
      const { data: codeRow, error: codeLookupError } = await admin
        .from("exam_access_codes")
        .select("id,exam_id")
        .eq("code_hash", codeHash)
        .is("redeemed_at", null)
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();

      if (codeLookupError || !codeRow) {
        return json(409, { error: "This code is invalid, expired, already used, or the exam is unavailable." });
      }

      const { data: preflightExam, error: preflightError } = await admin
        .from("school_exams")
        .select("pdf_data_url,exam_type")
        .eq("id", codeRow.exam_id)
        .maybeSingle();

      if (preflightError || !preflightExam) {
        return json(409, { error: "This code is invalid, expired, already used, or the exam is unavailable." });
      }
      if (preflightExam.exam_type === "pdf" &&
          typeof preflightExam.pdf_data_url === "string" &&
          preflightExam.pdf_data_url.length > 12_000_000) {
        return json(413, { error: "This exam PDF is too large for secure delivery. Ask the school to upload a smaller file." });
      }

      const { data: started, error: startError } = await admin.rpc("start_exam_attempt", {
        p_code_hash: codeHash,
        p_token_hash: tokenHash
      });

      if (startError || !started?.exam_id) {
        const message = startError?.message || "";
        const status = /INVALID|USED|EXPIRED|UNAVAILABLE/i.test(message) ? 409 : 500;
        if (status === 500) console.error("Attempt creation failed:", message);
        return json(status, {
          error: status === 409
            ? "This code is invalid, expired, already used, or the exam is unavailable."
            : "Could not start this exam. Contact the school administrator."
        });
      }

      const { data: exam, error: examError } = await admin
        .from("school_exams")
        .select("id,school_id,exam_title,exam_type,duration_minutes,pdf_data_url,questions_json,answer_key,allow_camera_fallback")
        .eq("id", started.exam_id)
        .maybeSingle();

      if (examError || !exam) {
        console.error("Started exam could not be loaded:", examError?.message || "No exam row");
        return json(500, { error: "The exam session was created, but exam content could not be loaded. Contact the school administrator." });
      }

      if (!Array.isArray(exam.answer_key) || exam.answer_key.length < 1 || exam.answer_key.length > 500) {
        return json(409, { error: "This exam does not have a valid answer sheet. Contact the school administrator." });
      }

      const safeQuestions = sanitizeQuestions(exam.questions_json);
      if (exam.exam_type !== "pdf" && safeQuestions.length !== exam.answer_key.length) {
        return json(409, { error: "The exam question data is incomplete. Contact the school administrator." });
      }

      const safeExam: Record<string, unknown> = {
        id: exam.id,
        title: exam.exam_title,
        type: exam.exam_type,
        duration_minutes: exam.duration_minutes,
        question_count: exam.answer_key.length,
        questions: safeQuestions,
        allow_camera_fallback: Boolean(exam.allow_camera_fallback)
      };

      if (exam.exam_type === "pdf" && typeof exam.pdf_data_url === "string") {
        if (!/^data:application\/pdf;base64,/i.test(exam.pdf_data_url)) {
          return json(409, { error: "The exam PDF is not stored in a supported format. Contact the school administrator." });
        }
        safeExam.pdf_data_url = exam.pdf_data_url;
      }

      return json(200, {
        attempt_token: attemptToken,
        attempt_id: started.attempt_id,
        student_label: started.student_label,
        started_at: started.started_at,
        expires_at: started.expires_at,
        exam: safeExam
      });
    }

    if (body.action === "resume_attempt") {
      const attemptToken = typeof body.attempt_token === "string" ? body.attempt_token.trim().toLowerCase() : "";
      if (!/^[a-f0-9]{64}$/.test(attemptToken)) {
        return json(400, { error: "A valid exam session is required." });
      }

      const tokenHash = await sha256(attemptToken);
      const { data: started, error: resumeError } = await admin.rpc("resume_exam_attempt", {
        p_token_hash: tokenHash
      });

      if (resumeError || !started?.exam_id) {
        return json(409, { error: "This exam session can no longer be resumed." });
      }

      const { data: exam, error: examError } = await admin
        .from("school_exams")
        .select("id,school_id,exam_title,exam_type,duration_minutes,pdf_data_url,questions_json,answer_key,allow_camera_fallback")
        .eq("id", started.exam_id)
        .maybeSingle();

      if (examError || !exam || !Array.isArray(exam.answer_key) ||
          exam.answer_key.length < 1 || exam.answer_key.length > 500) {
        return json(409, { error: "The exam content is unavailable. Contact the school administrator." });
      }

      const safeQuestions = sanitizeQuestions(exam.questions_json);
      if (exam.exam_type !== "pdf" && safeQuestions.length !== exam.answer_key.length) {
        return json(409, { error: "The exam question data is incomplete. Contact the school administrator." });
      }

      const safeExam: Record<string, unknown> = {
        id: exam.id,
        title: exam.exam_title,
        type: exam.exam_type,
        duration_minutes: exam.duration_minutes,
        question_count: exam.answer_key.length,
        questions: safeQuestions,
        allow_camera_fallback: Boolean(exam.allow_camera_fallback)
      };

      if (exam.exam_type === "pdf" && typeof exam.pdf_data_url === "string") {
        if (!/^data:application\/pdf;base64,/i.test(exam.pdf_data_url)) {
          return json(409, { error: "The exam PDF is not stored in a supported format. Contact the school administrator." });
        }
        safeExam.pdf_data_url = exam.pdf_data_url;
      }

      return json(200, {
        attempt_id: started.attempt_id,
        student_label: started.student_label,
        started_at: started.started_at,
        expires_at: started.expires_at,
        exam: safeExam
      });
    }

    if (body.action === "record_event") {
      const attemptToken = typeof body.attempt_token === "string"
        ? body.attempt_token.trim().toLowerCase()
        : "";
      const eventType = typeof body.event_type === "string" ? body.event_type.toUpperCase() : "";
      const allowedEvents = new Set([
        "TAB_SWITCH", "WINDOW_BLUR", "FULLSCREEN_EXIT", "COPY_PASTE",
        "PROCTORING_STARTED", "PROCTORING_STOPPED", "HEARTBEAT"
      ]);

      if (!/^[a-f0-9]{64}$/.test(attemptToken)) {
        return json(400, { error: "A valid exam session is required." });
      }
      if (!allowedEvents.has(eventType)) {
        return json(400, { error: "This monitoring event is not supported." });
      }

      const tokenHash = await sha256(attemptToken);
      const { data, error } = await admin.rpc("record_exam_attempt_event", {
        p_token_hash: tokenHash,
        p_event_type: eventType
      });

      if (error || !data) {
        const detail = error?.message || "";
        const conflict = /NOT_FOUND|ALREADY_SUBMITTED|EXPIRED|UNAVAILABLE/i.test(detail);
        if (!conflict) console.error("Proctor event recording failed:", detail);
        return json(conflict ? 409 : 500, {
          error: conflict
            ? "This exam session is no longer active."
            : "The monitoring event could not be recorded."
        });
      }

      return json(200, {
        recorded: Boolean(data.recorded),
        event_type: eventType,
        severity: data.severity ?? "info",
        risk_points: Number(data.risk_points) || 0,
        created_at: data.created_at ?? null
      });
    }

    if (body.action === "submit_attempt") {
      const attemptToken = typeof body.attempt_token === "string" ? body.attempt_token.trim().toLowerCase() : "";
      const answers = body.answers;
      if (!/^[a-f0-9]{64}$/.test(attemptToken)) {
        return json(400, { error: "A valid exam session is required." });
      }
      if (!Array.isArray(answers) || answers.length < 1 || answers.length > 500) {
        return json(400, { error: "The submitted answer sheet is invalid." });
      }
      if (answers.some((answer) =>
        answer !== null && (!Number.isInteger(answer) || answer < 0 || answer > 3)
      )) {
        return json(400, { error: "One or more answers are invalid." });
      }

      const tokenHash = await sha256(attemptToken);
      const { data, error } = await admin.rpc("submit_exam_attempt", {
        p_token_hash: tokenHash,
        p_answers: answers
      });

      if (error || !data) {
        const message = error?.message || "";
        const conflict = /NOT_FOUND|ALREADY_SUBMITTED|EXPIRED|UNAVAILABLE|MISMATCH/i.test(message);
        if (!conflict) console.error("Exam submission failed:", message);
        return json(conflict ? 409 : 500, {
          error: conflict
            ? "This exam session is no longer valid or has already been submitted."
            : "The exam could not be submitted. Keep this page open and contact the school administrator."
        });
      }

      return json(200, {
        submitted: true,
        score: data.score,
        total_questions: data.total_questions,
        submitted_at: data.submitted_at
      });
    }

    return json(400, { error: "Unsupported student exam action." });
  } catch (error) {
    console.error("Student exam request failed:", error instanceof Error ? error.message : "Unknown error");
    return json(500, { error: "Unexpected exam service error." });
  }
});
