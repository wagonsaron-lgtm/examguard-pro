(() => {
  "use strict";

  class SecureAttemptMonitor {
    constructor(options = {}) {
      this.attemptToken = options.attemptToken || "";
      this.sendEvent = typeof options.sendEvent === "function" ? options.sendEvent : async () => {};
      this.onStatus = typeof options.onStatus === "function" ? options.onStatus : () => {};
      this.running = false;
      this.heartbeatId = null;
      this.lastSent = new Map();
      this.handlers = {};
    }

    async start() {
      if (this.running || !/^[a-f0-9]{64}$/i.test(this.attemptToken)) return;
      this.running = true;
      this.handlers.visibility = () => {
        if (document.hidden) this.report("TAB_SWITCH");
      };
      this.handlers.blur = () => this.report("WINDOW_BLUR");
      this.handlers.fullscreen = () => {
        if (!document.fullscreenElement) this.report("FULLSCREEN_EXIT");
      };
      this.handlers.clipboard = () => this.report("COPY_PASTE");

      document.addEventListener("visibilitychange", this.handlers.visibility);
      window.addEventListener("blur", this.handlers.blur);
      document.addEventListener("fullscreenchange", this.handlers.fullscreen);
      ["copy", "cut", "paste"].forEach((name) =>
        document.addEventListener(name, this.handlers.clipboard)
      );

      this.onStatus("Browser session monitoring is active. Camera, microphone, and live CCTV are not enabled in this pilot.");
      await this.report("PROCTORING_STARTED", true);
      // Submission can stop monitoring while the initial event request is pending.
      // Do not create a heartbeat interval after that stop has already completed.
      if (!this.running) return;
      this.heartbeatId = window.setInterval(() => this.report("HEARTBEAT", true), 30000);
    }

    async report(eventType, force = false) {
      if (!this.running) return;
      const now = Date.now();
      const previous = this.lastSent.get(eventType) || 0;
      if (!force && now - previous < 10000) return;
      this.lastSent.set(eventType, now);
      try {
        await this.sendEvent(eventType);
      } catch (_) {
        this.onStatus("Monitoring connection interrupted. Some events may not have reached the server.");
      }
    }

    async stop() {
      if (!this.running) return;
      this.running = false;
      if (this.heartbeatId) window.clearInterval(this.heartbeatId);
      this.heartbeatId = null;
      document.removeEventListener("visibilitychange", this.handlers.visibility);
      window.removeEventListener("blur", this.handlers.blur);
      document.removeEventListener("fullscreenchange", this.handlers.fullscreen);
      ["copy", "cut", "paste"].forEach((name) =>
        document.removeEventListener(name, this.handlers.clipboard)
      );
      try {
        await this.sendEvent("PROCTORING_STOPPED");
      } catch (_) {}
      this.onStatus("Browser session monitoring stopped.");
    }
  }

  window.EGP_SecureAttemptMonitor = SecureAttemptMonitor;
})();
