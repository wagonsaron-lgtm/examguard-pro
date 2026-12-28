(() => {
  function seededShuffle(items, seedStr) {
    const arr = items.slice();
    let h = 2166136261;
    for (let i = 0; i < seedStr.length; i += 1) {
      h ^= seedStr.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    for (let i = arr.length - 1; i > 0; i -= 1) {
      h ^= h << 13;
      h ^= h >>> 17;
      h ^= h << 5;
      const j = Math.abs(h) % (i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  class ExamEngine {
    constructor(options = {}) {
      this.examId = options.examId || "default";
      this.studentKey = options.studentKey || "guest";
      this.durationSeconds = (options.durationMinutes || 60) * 60;
      this.onTick = options.onTick || (() => {});
      this.onExpire = options.onExpire || (() => {});
      this.onSave = options.onSave || (() => {});

      this.storageKey = `egp_answers_${this.examId}_${this.studentKey}`;
      this.questions = [];
      this.answers = this._loadSavedAnswers();
      this.remaining = this.durationSeconds;
      this.tickId = null;
      this.saveId = null;
      this.paused = false;
    }

    _loadSavedAnswers() {
      try {
        const raw = localStorage.getItem(this.storageKey);
        return raw ? JSON.parse(raw) : {};
      } catch (_) {
        return {};
      }
    }

    setQuestions(rawQuestions = []) {
      this.questions = seededShuffle(rawQuestions, `${this.examId}:${this.studentKey}`).map((q) => ({
        ...q,
        shuffledOptions: seededShuffle(Array.isArray(q.options) ? q.options : [], `${q.id}:${this.studentKey}`)
      }));
      return this.questions;
    }

    setAnswer(questionId, optionValue) {
      this.answers[questionId] = optionValue;
      this.saveNow();
    }

    saveNow() {
      try {
        localStorage.setItem(this.storageKey, JSON.stringify(this.answers));
        this.onSave(this.answers);
      } catch (_) {
        // Storage quota fallback
      }
    }

    start() {
      this.stop();
      this.tickId = window.setInterval(() => {
        if (this.paused) return;
        this.remaining -= 1;
        this.onTick(Math.max(0, this.remaining));
        if (this.remaining <= 0) {
          this.stop();
          this.onExpire(this.answers);
        }
      }, 1000);

      this.saveId = window.setInterval(() => {
        if (!this.paused) this.saveNow();
      }, 5000);
    }

    setPaused(isPaused) {
      this.paused = Boolean(isPaused);
    }

    stop() {
      if (this.tickId) clearInterval(this.tickId);
      if (this.saveId) clearInterval(this.saveId);
      this.tickId = null;
      this.saveId = null;
    }

    renderWatermarkCanvas(canvasEl, watermarkText, pageLabel = "EXAM SHEET") {
      if (!canvasEl) return;
      const ctx = canvasEl.getContext("2d");
      const w = canvasEl.width || 820;
      const h = canvasEl.height || 520;
      canvasEl.width = w;
      canvasEl.height = h;

      ctx.fillStyle = "#0b1021";
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = "#e2e8f0";
      ctx.font = "600 18px system-ui, sans-serif";
      ctx.fillText(pageLabel, 28, 42);

      ctx.save();
      ctx.globalAlpha = 0.14;
      ctx.fillStyle = "#94a3b8";
      ctx.font = "700 16px system-ui, sans-serif";
      ctx.rotate(-0.28);
      for (let y = -120; y < h + 220; y += 95) {
        for (let x = -220; x < w + 220; x += 280) {
          ctx.fillText(watermarkText, x, y);
        }
      }
      ctx.restore();

      canvasEl.addEventListener("contextmenu", (e) => e.preventDefault());
    }
  }

  window.EGP_ExamEngine = ExamEngine;
})();
