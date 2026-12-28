(() => {
  const client = window.EGP_Supabase?.getClient();
  const loginPanel = document.getElementById("loginPanel");
  const dashboard = document.getElementById("dashboard");
  const loginForm = document.getElementById("loginForm");
  const loginMessage = document.getElementById("loginMessage");
  const loginButton = document.getElementById("loginButton");
  const dashboardMessage = document.getElementById("dashboardMessage");
  const schoolRows = document.getElementById("schoolRows");
  const auditRows = document.getElementById("auditRows");
  const escapeHtml = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const showMessage = (el, text, kind="") => { el.textContent=text; el.className="notice"+(kind?" "+kind:""); el.classList.remove("hidden"); };
  const hideMessage = el => el.classList.add("hidden");
  function showLogin(){dashboard.classList.add("hidden");loginPanel.classList.remove("hidden");}
  function showDashboard(user){loginPanel.classList.add("hidden");dashboard.classList.remove("hidden");document.getElementById("adminIdentity").textContent=user.email||"Authenticated administrator";}
  async function verifyPlatformAdmin(user){
    const {data,error}=await client.from("platform_admins").select("user_id").eq("user_id",user.id).maybeSingle();
    if(error) throw error; return Boolean(data);
  }
  async function callAdminApi(action,payload={}){
    const {data,error}=await client.auth.getSession(); if(error) throw error;
    const token=data.session?.access_token; if(!token) throw new Error("Your session has expired. Sign in again.");
    const response=await fetch(window.EGP_Supabase.url+"/functions/v1/platform-admin",{
      method:"POST",headers:{"Content-Type":"application/json","apikey":window.EGP_Supabase.publishableKey,"Authorization":"Bearer "+token},
      body:JSON.stringify({action,...payload})
    });
    const result=await response.json().catch(()=>({}));
    if(!response.ok) throw new Error(result.error||"Platform admin request failed.");
    return result;
  }
  function formatDate(value){if(!value)return "—";const d=new Date(value);return Number.isNaN(d.getTime())?"—":d.toLocaleDateString(undefined,{year:"numeric",month:"short",day:"numeric"});}
  function renderSchools(schools){
    document.getElementById("schoolListMeta").textContent=schools.length+" shown";
    if(!schools.length){schoolRows.innerHTML='<tr><td colspan="5" class="empty">No schools registered yet.</td></tr>';return;}
    schoolRows.innerHTML=schools.map(s=>{
      const status=s.status==="suspended"?"suspended":"active";const next=status==="active"?"suspended":"active";const label=status==="active"?"Suspend":"Reactivate";
      return `<tr><td><strong>${escapeHtml(s.name)}</strong><div class="muted" style="font-size:.76rem">${escapeHtml(s.contact_email||"No contact email")}</div></td><td><code>${escapeHtml(s.code)}</code></td><td><span class="status ${status}">${status}</span></td><td>${formatDate(s.created_at)}</td><td><button class="btn btn-small" type="button" data-school-id="${escapeHtml(s.id)}" data-next-status="${next}">${label}</button></td></tr>`;
    }).join("");
  }
  function renderAudit(logs){
    if(!logs.length){auditRows.innerHTML='<li class="empty">No administrative activity recorded yet.</li>';return;}
    auditRows.innerHTML=logs.map(e=>{const d=e.details||{};return `<li><strong>${escapeHtml(String(e.action).replaceAll("_"," "))}</strong> — ${escapeHtml(e.entity_type)} ${escapeHtml(d.school_name||d.school_code||"")}<div class="audit-meta">${formatDate(e.created_at)} · Actor ID: ${escapeHtml(e.actor_id||"unknown")}</div></li>`;}).join("");
  }
  async function refreshDashboard(){
    hideMessage(dashboardMessage);const refresh=document.getElementById("refreshButton");refresh.disabled=true;
    try{
      const [o,s,l]=await Promise.all([callAdminApi("overview"),callAdminApi("list_schools"),callAdminApi("list_audit_logs")]);
      document.getElementById("schoolCount").textContent=o.schools??0;document.getElementById("activeSchoolCount").textContent=o.active_schools??0;
      document.getElementById("examCount").textContent=o.exams??0;document.getElementById("violationCount").textContent=o.violations??0;
      renderSchools(s.schools||[]);renderAudit(l.logs||[]);
    }catch(e){showMessage(dashboardMessage,e.message||"Could not load platform data.","error");}
    finally{refresh.disabled=false;}
  }
  async function handleSession(session){
    if(!session?.user){showLogin();return;}
    try{const allowed=await verifyPlatformAdmin(session.user);if(!allowed){await client.auth.signOut();showLogin();showMessage(loginMessage,"This account is authenticated but is not on the platform-admin allowlist.","error");return;}
      showDashboard(session.user);await refreshDashboard();
    }catch(e){showLogin();showMessage(loginMessage,"Could not verify administrator access: "+(e.message||"Unknown error"),"error");}
  }
  if(!client||!window.EGP_Supabase?.publishableKey){showMessage(loginMessage,"Supabase client failed to initialize. Check the SDK and project configuration.","error");return;}
  loginForm.addEventListener("submit",async event=>{
    event.preventDefault();loginButton.disabled=true;loginButton.textContent="Signing in…";hideMessage(loginMessage);
    const {data,error}=await client.auth.signInWithPassword({email:document.getElementById("email").value.trim(),password:document.getElementById("password").value});
    loginButton.disabled=false;loginButton.textContent="Sign in securely";if(error){showMessage(loginMessage,error.message,"error");return;}await handleSession(data.session);
  });
  document.getElementById("createSchoolForm").addEventListener("submit",async event=>{
    event.preventDefault();const button=document.getElementById("createSchoolButton");button.disabled=true;button.textContent="Creating…";
    try{await callAdminApi("create_school",{name:document.getElementById("schoolName").value.trim(),code:document.getElementById("schoolCode").value.trim().toLowerCase(),contact_email:document.getElementById("schoolEmail").value.trim()||null});
      event.target.reset();showMessage(dashboardMessage,"School created successfully.","good");await refreshDashboard();
    }catch(e){showMessage(dashboardMessage,e.message||"Could not create school.","error");}
    finally{button.disabled=false;button.textContent="Create school";}
  });
  schoolRows.addEventListener("click",async event=>{
    const button=event.target.closest("button[data-school-id]");if(!button)return;const schoolId=button.dataset.schoolId;const status=button.dataset.nextStatus;
    if(!window.confirm("Are you sure you want to "+(status==="suspended"?"suspend this school":"reactivate this school")+"?"))return;
    button.disabled=true;try{await callAdminApi("set_school_status",{school_id:schoolId,status});showMessage(dashboardMessage,"School status updated.","good");await refreshDashboard();}
    catch(e){showMessage(dashboardMessage,e.message||"Could not update school status.","error");}finally{button.disabled=false;}
  });
  document.getElementById("refreshButton").addEventListener("click",refreshDashboard);
  document.getElementById("logoutButton").addEventListener("click",async()=>{await client.auth.signOut();showLogin();});
  client.auth.onAuthStateChange((_event,session)=>{if(!session)showLogin();});
  client.auth.getSession().then(({data,error})=>{if(error)showMessage(loginMessage,error.message,"error");else handleSession(data.session);});
})();