(() => {
  const SUPABASE_URL = "https://lsrggezqkhlthvflfdd.supabase.co";
  const SUPABASE_ANON_KEY = "REPLACE_WITH_YOUR_SUPABASE_ANON_KEY";

  let clientInstance = null;

  function getClient() {
    if (clientInstance) return clientInstance;
    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      console.warn("ExamGuard Pro: Supabase SDK not loaded yet.");
      return null;
    }
    clientInstance = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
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
