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

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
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
      console.error("Required Supabase Edge Function environment values are unavailable.");
      return json(500, { error: "Platform admin service is not configured." });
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

    const { data: allowlistEntry, error: allowlistError } = await admin
      .from("platform_admins")
      .select("user_id")
      .eq("user_id", authData.user.id)
      .maybeSingle();

    if (allowlistError) {
      console.error("Platform allowlist lookup failed:", allowlistError.message);
      return json(500, { error: "Could not verify platform administrator access." });
    }
    if (!allowlistEntry) return json(403, { error: "Platform administrator access required." });

    const body = await req.json().catch(() => null);
    if (!body || typeof body.action !== "string") return json(400, { error: "A valid action is required." });

    const audit = async (action: string, entityType: string, entityId: string | null, details: Record<string, unknown>) => {
      const { error } = await admin.from("platform_audit_logs").insert({
        actor_id: authData.user.id, action, entity_type: entityType, entity_id: entityId, details
      });
      if (error) console.error("Audit log insert failed:", error.message);
    };

    if (body.action === "overview") {
      const [schools, activeSchools, exams, violations] = await Promise.all([
        admin.from("schools").select("id", { count: "exact", head: true }),
        admin.from("schools").select("id", { count: "exact", head: true }).eq("status", "active"),
        admin.from("school_exams").select("id", { count: "exact", head: true }),
        admin.from("exam_violations").select("id", { count: "exact", head: true })
      ]);
      const error = schools.error || activeSchools.error || exams.error || violations.error;
      if (error) {
        console.error("Overview query failed:", error.message);
        return json(500, { error: "Could not load platform overview." });
      }
      return json(200, {
        schools: schools.count ?? 0, active_schools: activeSchools.count ?? 0,
        exams: exams.count ?? 0, violations: violations.count ?? 0
      });
    }

    if (body.action === "list_schools") {
      const { data, error } = await admin.from("schools")
        .select("id,code,name,contact_email,status,created_at")
        .order("created_at", { ascending: false }).limit(250);
      if (error) {
        console.error("School list query failed:", error.message);
        return json(500, { error: "Could not load schools." });
      }
      return json(200, { schools: data ?? [] });
    }

    if (body.action === "create_school") {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const code = typeof body.code === "string" ? body.code.trim().toLowerCase() : "";
      const contactEmail = typeof body.contact_email === "string" ? body.contact_email.trim().toLowerCase() : null;
      if (name.length < 2 || name.length > 160) return json(400, { error: "School name must contain 2–160 characters." });
      if (!/^[a-z0-9][a-z0-9_-]{2,49}$/.test(code)) return json(400, { error: "School code must be 3–50 lowercase letters, numbers, hyphens or underscores." });
      if (contactEmail && (contactEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail))) {
        return json(400, { error: "Enter a valid contact email address." });
      }
      const { data, error } = await admin.from("schools")
        .insert({ name, code, contact_email: contactEmail || null, created_by: authData.user.id, status: "active" })
        .select("id,code,name,contact_email,status,created_at").single();
      if (error) {
        if (error.code === "23505") return json(409, { error: "That school code is already in use." });
        console.error("School create failed:", error.message);
        return json(500, { error: "Could not create school." });
      }
      await audit("school_created", "school", data.id, { school_name: data.name, school_code: data.code });
      return json(201, { school: data });
    }

    if (body.action === "set_school_status") {
      const schoolId = body.school_id;
      const status = body.status;
      if (!isUuid(schoolId)) return json(400, { error: "A valid school ID is required." });
      if (status !== "active" && status !== "suspended") return json(400, { error: "Status must be active or suspended." });
      const { data, error } = await admin.from("schools").update({ status })
        .eq("id", schoolId).select("id,code,name,status").maybeSingle();
      if (error) {
        console.error("School status update failed:", error.message);
        return json(500, { error: "Could not update school status." });
      }
      if (!data) return json(404, { error: "School not found." });
      await audit(status === "suspended" ? "school_suspended" : "school_reactivated", "school", data.id, {
        school_name: data.name, school_code: data.code, status
      });
      return json(200, { school: data });
    }

    if (body.action === "list_audit_logs") {
      const { data, error } = await admin.from("platform_audit_logs")
        .select("id,actor_id,action,entity_type,entity_id,details,created_at")
        .order("created_at", { ascending: false }).limit(50);
      if (error) {
        console.error("Audit log query failed:", error.message);
        return json(500, { error: "Could not load administrative activity." });
      }
      return json(200, { logs: data ?? [] });
    }

    return json(400, { error: "Unsupported platform admin action." });
  } catch (error) {
    console.error("Platform admin request failed:", error instanceof Error ? error.message : "Unknown error");
    return json(500, { error: "Unexpected platform admin error." });
  }
});
