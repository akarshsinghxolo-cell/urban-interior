revoke all on table public.uc_work_register_state from anon, authenticated, service_role;
grant select, insert, update on table public.uc_work_register_state to service_role;
