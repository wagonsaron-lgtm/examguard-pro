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
      if (error) {
        console.error("Audit log insert failed:", error.message);
        return false;
      }
      return true;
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

    if (body.action === "list_school_owners") {
      const schoolId = body.school_id;
      if (!isUuid(schoolId)) return json(400, { error: "A valid school ID is required." });

      const { data: school, error: schoolError } = await admin
        .from("schools").select("id").eq("id", schoolId).maybeSingle();
      if (schoolError) {
        console.error("School lookup failed:", schoolError.message);
        return json(500, { error: "Could not verify the selected school." });
      }
      if (!school) return json(404, { error: "School not found." });

      const { data: memberships, error: membershipError } = await admin
        .from("school_memberships")
        .select("user_id,role,created_at")
        .eq("school_id", schoolId)
        .in("role", ["owner", "admin"])
        .order("created_at", { ascending: true });

      if (membershipError) {
        console.error("School administrator lookup failed:", membershipError.message);
        return json(500, { error: "Could not load school administrators." });
      }

      const owners = await Promise.all((memberships ?? []).map(async (membership) => {
        const { data, error } = await admin.auth.admin.getUserById(membership.user_id);
        if (error) {
          console.error("Administrator profile lookup failed:", error.message);
          return { email: "Unavailable", role: membership.role, created_at: membership.created_at };
        }
        return {
          email: data.user?.email ?? "Unavailable",
          role: membership.role,
          created_at: membership.created_at
        };
      }));

      return json(200, { owners });
    }

    if (body.action === "invite_school_owner") {
      const schoolId = body.school_id;
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";

      if (!isUuid(schoolId)) return json(400, { error: "A valid school ID is required." });
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json(400, { error: "Enter a valid owner email address." });
      }

      const { data: school, error: schoolError } = await admin
        .from("schools").select("id,name,status").eq("id", schoolId).maybeSingle();
      if (schoolError) {
        console.error("School lookup failed:", schoolError.message);
        return json(500, { error: "Could not verify the selected school." });
      }
      if (!school) return json(404, { error: "School not found." });
      if (school.status !== "active") return json(409, { error: "Reactivate this school before inviting an owner." });

      const { data: invitation, error: invitationError } = await admin.auth.admin.inviteUserByEmail(email);
      if (invitationError || !invitation.user) {
        const message = invitationError?.message ?? "Invitation could not be created.";
        console.error("Owner invitation failed:", message);
        if (/already|registered|exists/i.test(message)) {
          return json(409, { error: "This email may already have an account. Use the existing account-management process instead." });
        }
        if (/rate limit|too many|email.*send/i.test(message)) {
          return json(429, { error: "The email provider is rate-limiting invitations. Check Auth email delivery settings and try again later." });
        }
        return json(502, { error: "Supabase could not send the invitation. Check Auth email delivery settings." });
      }

      const invitedUserId = invitation.user.id;
      const { error: membershipError } = await admin.from("school_memberships").insert({
        school_id: schoolId,
        user_id: invitedUserId,
        role: "owner"
      });

      if (membershipError) {
        console.error("Owner membership creation failed after invitation:", membershipError.message);
        const auditLogged = await audit("school_owner_invitation_membership_failed", "school", schoolId, {
          school_name: school.name,
          invited_email: email,
          invited_user_id: invitedUserId,
          error_code: membershipError.code ?? null,
          role: "owner"
        });
        return json(500, {
          error: "An invitation was sent, but school access could not be assigned. Do not resend yet; an administrator must review the pending account.",
          invitation_sent: true,
          audit_logged: auditLogged
        });
      }

      const auditLogged = await audit("school_owner_invited", "school", schoolId, {
        school_name: school.name,
        invited_email: email,
        role: "owner"
      });

      return json(200, {
        email,
        school_name: school.name,
        user_id: invitedUserId,
        audit_logged: auditLogged,
        warning: auditLogged ? null : "Owner access was created, but the audit event could not be saved. Review the server logs."
      });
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
