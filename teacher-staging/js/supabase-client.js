(() => {
  const ENVIRONMENTS = {
    production: {
      url: "https://lsgrggezwkqhlthvfldd.supabase.co",
      publishableKey: "sb_publishable_E7NfqKCWaf3FvSvqvYQoQg_5z5B57by"
    },
    staging: {
      url: "https://ydmlowhccemjkjhefinm.supabase.co",
      publishableKey: "sb_publishable_uITHzh1JAO46iV1zkHMrSw_FOrNfnY0"
    }
  };

  // Production remains the default. Use ?egp_env=staging only for controlled QA.
  const requestedEnvironment = new URLSearchParams(window.location.search).get("egp_env");
  const environment = requestedEnvironment === "staging" ? "staging" : "production";
  const config = ENVIRONMENTS[environment];
  let clientInstance = null;

  function getClient() {
    if (clientInstance) return clientInstance;
    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      console.warn("ExamGuard Pro: Supabase SDK not loaded yet.");
      return null;
    }
    clientInstance = window.supabase.createClient(config.url, config.publishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });
    return clientInstance;
  }

  window.EGP_Supabase = {
    getClient,
    url: config.url,
    publishableKey: config.publishableKey,
    environment
  };
})();