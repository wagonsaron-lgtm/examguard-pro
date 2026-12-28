(() => {
  class TeacherWall {
    constructor(options = {}) {
      this.schoolId = options.schoolId || "";
      this.examId = options.examId || "";
      this.alertContainer = options.alertContainer || null;
      this.presenceContainer = options.presenceContainer || null;
      this.onAlert = options.onAlert || (() => {});
      this.onPresenceChange = options.onPresenceChange || (() => {});

      this.channel = null;
      this.alerts = [];
      this.onlineStudents = new Map();
    }

    async connect() {
      const sb = window.EGP_Supabase?.getClient?.();
      if (!sb || !this.schoolId) return;

      await this._loadRecentViolations(sb);

      const channelName = `egp-room:${this.schoolId}:${this.examId || "all"}`;
      this.channel = sb.channel(channelName, {
        config: { presence: { key: "instructor" } }
      });

      this.channel.on("presence", { event: "sync" }, () => {
        const state = this.channel.presenceState();
        this.onlineStudents.clear();
        Object.entries(state).forEach(([key, metas]) => {
          if (key === "instructor") return;
          const latest = Array.isArray(metas) && metas.length ? metas[metas.length - 1] : {};
          this.onlineStudents.set(key, latest);
        });
        this._renderPresence();
        this.onPresenceChange(this.onlineStudents);
      });

      this.channel.on("broadcast", { event: "violation_alert" }, ({ payload }) => {
        if (!payload) return;
        this.pushAlert(payload);
      });

      this.channel.subscribe(async (status) => {
        if (status === "SUBSCRIBED") {
          await this.channel.track({ role: "instructor", at: new Date().toISOString() });
        }
      });
    }

    async _loadRecentViolations(sb) {
      let query = sb
        .from("exam_violations")
        .select("id, student_name, reason, risk_score, snapshot_path, created_at")
        .eq("school_id", this.schoolId)
        .order("created_at", { ascending: false })
        .limit(40);

      if (this.examId) query = query.eq("exam_id", this.examId);
      const { data } = await query;
      if (Array.isArray(data)) {
        this.alerts = data;
        this._renderAlerts();
      }
    }

    pushAlert(payload) {
      this.alerts.unshift(payload);
      this.alerts = this.alerts.slice(0, 80);
      this._renderAlerts();
      this.onAlert(payload);
    }

    async setExamStatus(examId, nextStatus) {
      const sb = window.EGP_Supabase?.getClient?.();
      if (!sb || !examId) return { error: new Error("Missing client or examId") };
      return sb
        .from("school_exams")
        .update({ status: nextStatus })
        .eq("id", examId)
        .select("id, status")
        .single();
    }

    _renderPresence() {
      if (!this.presenceContainer) return;
      const entries = Array.from(this.onlineStudents.values());
      if (!entries.length) {
        this.presenceContainer.innerHTML = `<p class="muted">No active students online.</p>`;
        return;
      }
      this.presenceContainer.innerHTML = entries
        .map((s) => `<div class="status-pill status-active">${this._escape(s.student_name || s.student_code || "Student")}</div>`)
        .join(" ");
    }

    _renderAlerts() {
      if (!this.alertContainer) return;
      if (!this.alerts.length) {
        this.alertContainer.innerHTML = `<p class="muted">No violation alerts yet.</p>`;
        return;
      }
      this.alertContainer.innerHTML = this.alerts
        .map((a) => {
          const time = a.created_at ? new Date(a.created_at).toLocaleTimeString() : "";
          return `
            <div class="alert-item">
              <strong>${this._escape(a.student_name || "Student")}</strong>
              <span> — ${this._escape(a.reason || "ALERT")}</span>
              <div class="muted">Risk: ${Number(a.risk_score || 1)} · ${this._escape(time)}</div>
            </div>
          `;
        })
        .join("");
    }

    _escape(str) {
      return String(str).replace(/[&<>"']/g, (m) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      }[m]));
    }

    disconnect() {
      if (this.channel) {
        const sb = window.EGP_Supabase?.getClient?.();
        sb?.removeChannel?.(this.channel);
        this.channel = null;
      }
    }
  }

  window.EGP_TeacherWall = TeacherWall;
})();
