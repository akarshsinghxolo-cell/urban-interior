create table if not exists public.uc_work_register_state (
  workspace_id text primary key,
  revision bigint not null default -1 check (revision >= -1),
  state jsonb not null default '{"version":-1,"records":[],"audit":[],"recoveries":[]}'::jsonb
    check (jsonb_typeof(state) = 'object'),
  updated_by text not null,
  updated_at timestamptz not null default now()
);

alter table public.uc_work_register_state enable row level security;

revoke all on table public.uc_work_register_state from anon, authenticated;
grant select, insert, update on table public.uc_work_register_state to service_role;

comment on table public.uc_work_register_state is
  'Server-only shared state for the authenticated Urban Castle Work Register.';
