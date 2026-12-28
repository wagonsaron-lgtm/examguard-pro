(() => {
  const SNAP_W = 320;
  const SNAP_H = 240;
  const SNAP_QUALITY = 0.55;
  const COOLDOWN_MS = 12000;

  class ProctorAI {
    constructor(options = {}) {
      this.videoEl = options.videoEl || null;
      this.examId = options.examId || "";
      this.schoolId = options.schoolId || "";
      this.studentId = options.studentId || "";
      this.studentName = options.studentName || "Student";
      this.allowCameraFallback = Boolean(options.allowCameraFallback);
      this.onViolation = options.onViolation || (() => {});
      this.onStatus = options.onStatus || (() => {});

      this.stream = null;
      this.landmarker = null;
      this.timerId = null;
      this.running = false;
      this.paused = false;
      this.lastViolationAt = new Map();
      this.boundHandlers = {};
    }

    async start() {
      if (this.running) return;
      this.running = true;
      this._bindBrowserGuards();
      await this._checkSecondaryDisplays();
      await this._initCameraOrFallback();
      await this._initFaceLandmarker();

      this.timerId = window.setInterval(() => {
        if (!this.running || this.paused) return;
        this._runDetectionTick();
      }, 1500);
    }

    setPaused(isPaused) {
      this.paused = Boolean(isPaused);
      this.onStatus(this.paused ? "PAUSED" : "ACTIVE");
    }

    stop() {
      this.running = false;
      if (this.timerId) {
        clearInterval(this.timerId);
        this.timerId = null;
      }
      this._unbindBrowserGuards();
      if (this.stream) {
        this.stream.getTracks().forEach((t) => t.stop());
        this.stream = null;
      }
    }

    _bindBrowserGuards() {
      this.boundHandlers.visibility = () => {
        if (document.hidden && !this.paused) {
          this._report("TAB_SWITCH", 2);
        }
      };
      this.boundHandlers.blur = () => {
        if (!this.paused) {
          this._report("WINDOW_BLUR", 1);
        }
      };
      this.boundHandlers.fullscreen = () => {
        if (!document.fullscreenElement && this.running && !this.paused) {
          this._report("FULLSCREEN_EXIT", 2);
        }
      };

      document.addEventListener("visibilitychange", this.boundHandlers.visibility);
      window.addEventListener("blur", this.boundHandlers.blur);
      document.addEventListener("fullscreenchange", this.boundHandlers.fullscreen);
    }

    _unbindBrowserGuards() {
      if (this.boundHandlers.visibility) {
        document.removeEventListener("visibilitychange", this.boundHandlers.visibility);
      }
      if (this.boundHandlers.blur) {
        window.removeEventListener("blur", this.boundHandlers.blur);
      }
      if (this.boundHandlers.fullscreen) {
        document.removeEventListener("fullscreenchange", this.boundHandlers.fullscreen);
      }
    }

    async _checkSecondaryDisplays() {
      if (!("getScreenDetails" in window)) return;
      try {
        const details = await window.getScreenDetails();
        if (Array.isArray(details.screens) && details.screens.length > 1) {
          this._report("MULTI_MONITOR", 3);
        }
      } catch (_) {
        // Permission denied or unsupported browser; ignore safely
      }
    }

    async _initCameraOrFallback() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (!this.allowCameraFallback) {
          this._report("CAMERA_UNAVAILABLE", 3);
        }
        this.onStatus("SCREEN_GUARD_ONLY");
        return;
      }

      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 5, max: 10 } },
          audio: false
        });
        if (this.videoEl) {
          this.videoEl.srcObject = this.stream;
          await this.videoEl.play().catch(() => {});
        }
        this.onStatus("CAMERA_READY");
      } catch (_) {
        if (!this.allowCameraFallback) {
          this._report("CAMERA_DENIED", 3);
        }
        this.onStatus("FALLBACK_ACTIVE");
      }
    }

    async _initFaceLandmarker() {
      const vision = window.EGP_Vision;
      if (!vision || !vision.FaceLandmarker || !vision.FilesetResolver) {
        this.onStatus("GUARD_FALLBACK_NO_WASM");
        return;
      }
      try {
        const fileset = await vision.FilesetResolver.forVisionTasks(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
        );
        this.landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
          baseOptions: {
            modelAssetPath:
              "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
            delegate: "CPU"
          },
          runningMode: "VIDEO",
          numFaces: 2
        });
      } catch (_) {
        this.landmarker = null;
      }
    }

    _runDetectionTick() {
      if (!this.landmarker || !this.videoEl || this.videoEl.readyState < 2) return;
      try {
        const res = this.landmarker.detectForVideo(this.videoEl, performance.now());
        const count = res?.faceLandmarks?.length || 0;
        if (count === 0) {
          this._report("NO_FACE", 2);
        } else if (count > 1) {
          this._report("MULTIPLE_FACES", 3);
        }
      } catch (_) {
        // Skip noisy frame errors on low-end CPUs
      }
    }

    async _captureWebpBlob() {
      if (!this.videoEl || this.videoEl.readyState < 2) return null;
      const canvas = document.createElement("canvas");
      canvas.width = SNAP_W;
      canvas.height = SNAP_H;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(this.videoEl, 0, 0, SNAP_W, SNAP_H);
      return new Promise((resolve) => {
        canvas.toBlob((blob) => resolve(blob), "image/webp", SNAP_QUALITY);
      });
    }

    async _report(reason, riskScore = 1) {
      if (!this.running || this.paused) return;
      const now = Date.now();
      const prev = this.lastViolationAt.get(reason) || 0;
      if (now - prev < COOLDOWN_MS) return;
      this.lastViolationAt.set(reason, now);

      const blob = await this._captureWebpBlob();
      let snapshotPath = null;

      const sb = window.EGP_Supabase?.getClient?.();
      if (sb && blob && this.studentId) {
        const path = `${this.studentId}/${this.examId || "exam"}_${now}.webp`;
        const { error: upErr } = await sb.storage
          .from("proctor-snapshots")
          .upload(path, blob, { contentType: "image/webp", upsert: false });
        if (!upErr) snapshotPath = path;
      }

      const payload = {
        exam_id: this.examId,
        school_id: this.schoolId,
        student_id: this.studentId,
        student_name: this.studentName,
        reason,
        risk_score: riskScore,
        snapshot_path: snapshotPath,
        created_at: new Date().toISOString()
      };

      if (sb && this.examId && this.studentId) {
        await sb.from("exam_violations").insert([payload]);
      }

      this.onViolation(payload);
    }
  }

  window.EGP_ProctorAI = ProctorAI;
})();
