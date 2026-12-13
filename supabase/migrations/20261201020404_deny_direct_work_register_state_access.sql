create policy "Deny direct Work Register access"
  on public.uc_work_register_state
  for all
  to anon, authenticated
  using (false)
  with check (false);
