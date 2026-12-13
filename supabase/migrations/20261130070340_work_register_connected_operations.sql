-- Connected operations, audit history, file reservation and RLS for Work Register.

create or replace function work_register_private.set_revision()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  new.revision := old.revision + 1;
  new.updated_at := now();
  return new;
end;
$$;

create or replace function work_register_private.guard_client()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if TG_OP = 'UPDATE'
      and new.assigned_to is distinct from old.assigned_to
      and current_user = 'authenticated'
      and not work_register_private.has_access(new.workspace_id, true) then
    raise exception 'Only a Work Register admin can change assignments' using errcode = '42501';
  end if;

  new.client_name := btrim(new.client_name);
  if TG_OP = 'INSERT' then
    new.completed_at := case when new.completed then now() end;
  elsif new.completed is distinct from old.completed then
    new.completed_at := case when new.completed then now() end;
  end if;
  return new;
end;
$$;

create or replace function work_register_private.guard_attachment()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if new.ready and not old.ready and not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'work-register-media'
      and o.name = old.object_path
  ) then
    raise exception 'Upload the original file before confirming it' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function work_register_private.log_change()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  previous_row jsonb;
  current_row jsonb;
  entity jsonb;
  target_workspace uuid;
begin
  if TG_OP <> 'INSERT' then previous_row := to_jsonb(old); end if;
  if TG_OP <> 'DELETE' then current_row := to_jsonb(new); end if;
  entity := coalesce(current_row, previous_row);
  target_workspace := (entity->>'workspace_id')::uuid;

  update public.work_register_workspaces
    set revision = revision + 1, updated_at = now()
    where id = target_workspace;
  if found then
    insert into public.work_register_activity
      (workspace_id, actor_id, entity_table, entity_id, action, before_row, after_row)
    values
      (target_workspace, auth.uid(), TG_TABLE_NAME,
       coalesce(entity->>'id', entity->>'user_id')::uuid,
       lower(TG_OP), previous_row, current_row);
  end if;
  return null;
end;
$$;

create or replace function work_register_private.reserve_files(
  p_workspace uuid,
  p_update uuid,
  p_files jsonb
)
returns void
language plpgsql
set search_path to ''
as $$
declare
  f jsonb;
begin
  if p_files is null then return; end if;
  for f in select * from jsonb_array_elements(p_files)
  loop
    insert into public.work_register_attachments
      (workspace_id, id, update_id, file_name, content_type, size_bytes)
    values
      (p_workspace, (f->>'id')::uuid, p_update, f->>'name',
       coalesce(nullif(f->>'type', ''), 'application/octet-stream'),
       coalesce((f->>'size')::bigint, 0))
    on conflict (workspace_id, id) do nothing;
    if not exists (
      select 1 from public.work_register_attachments a
      where a.workspace_id = p_workspace
        and a.id = (f->>'id')::uuid
        and a.update_id = p_update
        and a.uploaded_by = auth.uid()
    ) then
      raise exception 'Attachment identity already exists' using errcode = '23505';
    end if;
  end loop;
end;
$$;

create or replace function work_register_private.save_reminder(
  p_workspace uuid,
  p_update uuid,
  p_item jsonb,
  p_recipient uuid
)
returns void
language plpgsql
set search_path to ''
as $$
begin
  if p_item is null or p_item = 'null'::jsonb then
    update public.work_register_reminders
      set active = false
      where workspace_id = p_workspace
        and update_id = p_update
        and remind_for = p_recipient
        and active;
  else
    insert into public.work_register_reminders
      (workspace_id, update_id, remind_for, due_at, note)
    values
      (p_workspace, p_update, p_recipient, (p_item->>'at')::timestamptz,
       coalesce(p_item->>'note', ''))
    on conflict (workspace_id, update_id, remind_for) do update
      set due_at = excluded.due_at,
          note = excluded.note,
          active = true;
  end if;
end;
$$;

grant execute on function work_register_private.reserve_files(uuid, uuid, jsonb) to authenticated;
grant execute on function work_register_private.save_reminder(uuid, uuid, jsonb, uuid) to authenticated;

create trigger work_register_client_rules
  before insert or update on public.work_register_clients
  for each row execute function work_register_private.guard_client();
create trigger work_register_client_revision
  before update on public.work_register_clients
  for each row execute function work_register_private.set_revision();
create trigger work_register_update_revision
  before update on public.work_register_updates
  for each row execute function work_register_private.set_revision();
create trigger work_register_reminder_revision
  before update on public.work_register_reminders
  for each row execute function work_register_private.set_revision();
create trigger work_register_attachment_revision
  before update on public.work_register_attachments
  for each row execute function work_register_private.set_revision();
create trigger work_register_attachment_file_check
  before update on public.work_register_attachments
  for each row execute function work_register_private.guard_attachment();

create trigger work_register_clients_audit
  after insert or update or delete on public.work_register_clients
  for each row execute function work_register_private.log_change();
create trigger work_register_updates_audit
  after insert or update or delete on public.work_register_updates
  for each row execute function work_register_private.log_change();
create trigger work_register_attachments_audit
  after insert or update or delete on public.work_register_attachments
  for each row execute function work_register_private.log_change();
create trigger work_register_reminders_audit
  after insert or update or delete on public.work_register_reminders
  for each row execute function work_register_private.log_change();
create trigger work_register_members_audit
  after insert or update or delete on public.work_register_members
  for each row execute function work_register_private.log_change();

grant select on table public.work_register_workspaces to authenticated;
grant select on table public.work_register_members to authenticated;
grant select, insert, update on table public.work_register_clients to authenticated;
grant select, insert, update on table public.work_register_updates to authenticated;
grant select, insert, update on table public.work_register_attachments to authenticated;
grant select, insert, update on table public.work_register_reminders to authenticated;
grant select, insert on table public.work_register_receipts to authenticated;
grant select on table public.work_register_activity to authenticated;

create policy work_register_workspace_read
  on public.work_register_workspaces for select to authenticated
  using (work_register_private.has_access(id));
create policy work_register_directory_read
  on public.work_register_members for select to authenticated
  using (work_register_private.has_access(workspace_id));
create policy work_register_clients_read
  on public.work_register_clients for select to authenticated
  using (work_register_private.has_access(workspace_id));
create policy work_register_clients_create
  on public.work_register_clients for insert to authenticated
  with check (work_register_private.has_access(workspace_id)
    and created_by = (select auth.uid())
    and (assigned_to is null or work_register_private.has_access(workspace_id, true)));
create policy work_register_clients_edit
  on public.work_register_clients for update to authenticated
  using (work_register_private.has_access(workspace_id))
  with check (work_register_private.has_access(workspace_id));
create policy work_register_updates_read
  on public.work_register_updates for select to authenticated
  using (work_register_private.has_access(workspace_id));
create policy work_register_updates_create
  on public.work_register_updates for insert to authenticated
  with check (work_register_private.has_access(workspace_id) and created_by = (select auth.uid()));
create policy work_register_updates_edit
  on public.work_register_updates for update to authenticated
  using (work_register_private.has_access(workspace_id))
  with check (work_register_private.has_access(workspace_id));
create policy work_register_attachments_read
  on public.work_register_attachments for select to authenticated
  using (work_register_private.has_access(workspace_id));
create policy work_register_attachments_reserve
  on public.work_register_attachments for insert to authenticated
  with check (work_register_private.has_access(workspace_id)
    and uploaded_by = (select auth.uid()) and not ready);
create policy work_register_attachments_confirm
  on public.work_register_attachments for update to authenticated
  using (work_register_private.has_access(workspace_id)
    and uploaded_by = (select auth.uid()) and not ready)
  with check (work_register_private.has_access(workspace_id)
    and uploaded_by = (select auth.uid()) and ready);
create policy work_register_reminders_read
  on public.work_register_reminders for select to authenticated
  using (work_register_private.has_access(workspace_id)
    and (remind_for = (select auth.uid()) or work_register_private.has_access(workspace_id, true)));
create policy work_register_reminders_create
  on public.work_register_reminders for insert to authenticated
  with check (work_register_private.has_access(workspace_id)
    and created_by = (select auth.uid())
    and (remind_for = (select auth.uid()) or work_register_private.has_access(workspace_id, true)));
create policy work_register_reminders_edit
  on public.work_register_reminders for update to authenticated
  using (work_register_private.has_access(workspace_id)
    and (remind_for = (select auth.uid()) or work_register_private.has_access(workspace_id, true)))
  with check (work_register_private.has_access(workspace_id)
    and (remind_for = (select auth.uid()) or work_register_private.has_access(workspace_id, true)));
create policy work_register_receipts_read
  on public.work_register_receipts for select to authenticated
  using (work_register_private.has_access(workspace_id) and submitted_by = (select auth.uid()));
create policy work_register_receipts_write
  on public.work_register_receipts for insert to authenticated
  with check (work_register_private.has_access(workspace_id) and submitted_by = (select auth.uid()));
create policy work_register_activity_read
  on public.work_register_activity for select to authenticated
  using (work_register_private.has_access(workspace_id)
    and (actor_id = (select auth.uid()) or work_register_private.has_access(workspace_id, true)));

create policy work_register_media_read
  on storage.objects for select to authenticated
  using (
    bucket_id = 'work-register-media'
    and exists (
      select 1 from public.work_register_attachments a
      where a.object_path = objects.name
        and (a.ready or a.uploaded_by = (select auth.uid()))
        and work_register_private.has_access(a.workspace_id)
    )
  );
create policy work_register_media_upload
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'work-register-media'
    and exists (
      select 1 from public.work_register_attachments a
      where a.object_path = objects.name
        and not a.ready
        and a.uploaded_by = (select auth.uid())
        and work_register_private.has_access(a.workspace_id)
    )
  );
