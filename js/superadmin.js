(() => {
  const client = window.EGP_Supabase?.getClient();
  const loginPanel = document.getElementById("loginPanel");
  const dashboard = document.getElementById("dashboard");
  const form = document.getElementById("loginForm");
  const message = document.getElementById("loginMessage");
  const button = document.getElementById("loginButton");

  function showMessage(text, kind = "") {
    message.textContent = text;
    message.className = "notice" + (kind ? " " + kind : "");
    message.classList.remove("hidden");
  }

  function showLogin() {
    dashboard.classList.add("hidden");
    loginPanel.classList.remove("hidden");
  }

  function showDashboard(user) {
    loginPanel.classList.add("hidden");
    dashboard.classList.remove("hidden");
    document.getElementById("adminIdentity").textContent = user.email || "Authenticated administrator";
  }

  async function verifyPlatformAdmin(user) {
    const { data, error } = await client
      .from("platform_admins")
      .select("user_id")
      .eq("user_id", user.id)
      .maybeSingle();

    if (error) throw error;
    return Boolean(data);
  }

  async function handleSession(session) {
    if (!session?.user) {
      showLogin();
      return;
    }
    try {
      const allowed = await verifyPlatformAdmin(session.user);
      if (!allowed) {
        await client.auth.signOut();
        showLogin();
        showMessage("This account is authenticated but is not on the platform-admin allowlist. Ask the project owner to provision access.", "error");
        return;
      }
      showDashboard(session.user);
    } catch (error) {
      showLogin();
      showMessage("Could not verify administrator access: " + (error.message || "Unknown error"), "error");
    }
  }

  if (!client) {
    showMessage("Supabase client failed to initialize. Check the SDK and project configuration.", "error");
    return;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    button.disabled = true;
    button.textContent = "Signing in…";
    message.classList.add("hidden");
    const email = document.getElementById("email").value.trim();
    const password = document.getElementById("password").value;
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    button.disabled = false;
    button.textContent = "Sign in securely";
    if (error) {
      showMessage(error.message, "error");
      return;
    }
    await handleSession(data.session);
  });

  document.getElementById("logoutButton").addEventListener("click", async () => {
    await client.auth.signOut();
    showLogin();
  });

  client.auth.onAuthStateChange((_event, session) => {
    if (!session) showLogin();
  });

  client.auth.getSession().then(({ data, error }) => {
    if (error) showMessage(error.message, "error");
    else handleSession(data.session);
  });
})();
