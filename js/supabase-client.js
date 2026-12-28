(() => {
  const SUPABASE_URL = "https://lsgrggezwkqhlthvfldd.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_E7NfqKCWaf3FvSvqvYQoQg_5z5B57by";

  let clientInstance = null;

  function getClient() {
    if (clientInstance) return clientInstance;
    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      console.warn("ExamGuard Pro: Supabase SDK not loaded yet.");
      return null;
    }
    clientInstance = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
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
    url: SUPABASE_URL
  };
})();
