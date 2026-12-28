(() => {
  const STORAGE_KEY = "egp_lang";

  const DICT = {
    en: {
      brand: "ExamGuard Pro",
      home: "Home",
      studentPortal: "Student Portal",
      teacherPortal: "Teacher Portal",
      privacyTitle: "Privacy & Data Retention",
      privacyBody: "Proctoring checks run locally in your browser. Snapshots are captured only on violation events and auto-expire per school policy.",
      footerSupport: "Institutional Support"
    },
    am: {
      brand: "ኤክዛምጋርድ ፕሮ",
      home: "መነሻ",
      studentPortal: "የተማሪ መግቢያ",
      teacherPortal: "የመምህር መግቢያ",
      privacyTitle: "ግላዊነት እና የውሂብ ማቆያ",
      privacyBody: "የክትትል ፍተሻዎች በአሳሽዎ ውስጥ በአካባቢው ይሰራሉ። ፎቶዎች የሚነሱት ጥሰት ሲከሰት ብቻ ነው።",
      footerSupport: "ተቋማዊ ድጋፍ"
    }
  };

  function getLang() {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === "am" ? "am" : "en";
  }

  function applyLang(lang = getLang()) {
    const normalized = lang === "am" ? "am" : "en";
    localStorage.setItem(STORAGE_KEY, normalized);
    document.documentElement.lang = normalized;



cat <<'EOF' > js/i18n.js
(() => {
  const STORAGE_KEY = "egp_lang";

  const DICT = {
    en: {
      brand: "ExamGuard Pro",
      home: "Home",
      studentPortal: "Student Portal",
      teacherPortal: "Teacher Portal",
      privacyTitle: "Privacy & Data Retention",
      privacyBody: "Proctoring checks run locally in your browser. Snapshots are captured only on violation events and auto-expire per school policy.",
      footerSupport: "Institutional Support"
    },
    am: {
      brand: "ኤክዛምጋርድ ፕሮ",
      home: "መነሻ",
      studentPortal: "የተማሪ መግቢያ",
      teacherPortal: "የመምህር መግቢያ",
      privacyTitle: "ግላዊነት እና የውሂብ ማቆያ",
      privacyBody: "የክትትል ፍተሻዎች በአሳሽዎ ውስጥ በአካባቢው ይሰራሉ። ፎቶዎች የሚነሱት ጥሰት ሲከሰት ብቻ ነው።",
      footerSupport: "ተቋማዊ ድጋፍ"
    }
  };

  function getLang() {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === "am" ? "am" : "en";
  }

  function applyLang(lang = getLang()) {
    const normalized = lang === "am" ? "am" : "en";
    localStorage.setItem(STORAGE_KEY, normalized);
    document.documentElement.lang = normalized;

    const table = DICT[normalized];
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (table[key]) el.textContent = table[key];
    });
  }

  window.EGP_I18n = {
    getLang,
    setLang: applyLang,
    t: (key) => DICT[getLang()][key] || key
  };

  document.addEventListener("DOMContentLoaded", () => applyLang());
})();
