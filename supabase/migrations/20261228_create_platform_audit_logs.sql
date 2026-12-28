create table if not exists public.platform_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users(id) on delete set null,
  action text not null check (char_length(action) between 2 and 80),
  entity_type text not null check (char_length(entity_type) between 2 and 60),
  entity_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists platform_audit_logs_created_at_idx
  on public.platform_audit_logs (created_at desc);
create index if not exists platform_audit_logs_actor_id_idx
  on public.platform_audit_logs (actor_id, created_at desc);

alter table public.platform_audit_logs enable row level security;
revoke all on table public.platform_audit_logs from public, anon, authenticated;
grant select, insert on table public.platform_audit_logs to service_role;
