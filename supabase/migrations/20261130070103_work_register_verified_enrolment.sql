-- Verified email enrolment and membership resolution for Work Register.

create table work_register_private.enrolments (
  workspace_id uuid not null references public.work_register_workspaces(id) on delete cascade,
  email_hash bytea not null check (octet_length(email_hash) = 32),
  display_name text not null check (char_length(trim(display_name)) between 1 and 120),
  member_role text not null check (member_role = any (array['admin'::text, 'staff'::text])),
  approved_by uuid,
  approved_at timestamptz not null default now(),
  claimed_at timestamptz,
  primary key (workspace_id, email_hash)
);

grant usage on schema work_register_private to authenticated;
alter table work_register_private.enrolments enable row level security;

create or replace function work_register_private.has_access(
  target_workspace uuid,
  admin_required boolean default false
)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select exists (
    select 1
    from public.work_register_members m
    where m.workspace_id = target_workspace
      and m.user_id = (select auth.uid())
      and m.active
      and (not admin_required or m.role = 'admin')
      and coalesce((select auth.jwt())->>'is_anonymous', 'false') <> 'true'
  );
$$;

create or replace function work_register_private.approve_staff(
  p_workspace uuid,
  p_email text,
  p_display_name text
)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  normal_email text := lower(trim(p_email));
  label text := trim(p_display_name);
begin
  if not work_register_private.has_access(p_workspace, true) then
    raise insufficient_privilege;
  end if;
  if normal_email is null or char_length(normal_email) > 254
      or normal_email !~ '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$'
      or label is null or char_length(label) not between 1 and 120 then
    raise exception 'Enter a staff email and name' using errcode = '22023';
  end if;
  insert into work_register_private.enrolments
    (workspace_id, email_hash, display_name, member_role, approved_by)
  values
    (p_workspace, sha256(convert_to(normal_email, 'UTF8')), label, 'staff', auth.uid())
  on conflict (workspace_id, email_hash) do update
    set display_name = excluded.display_name,
        approved_by = excluded.approved_by,
        approved_at = now()
  where work_register_private.enrolments.member_role = 'staff'
    and work_register_private.enrolments.claimed_at is null;
end;
$$;

create or replace function work_register_private.claim_enrolment()
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  account_id uuid := auth.uid();
  verified_hash bytea;
  approval work_register_private.enrolments%rowtype;
begin
  if account_id is null or coalesce(auth.jwt()->>'is_anonymous', 'false') = 'true' then
    raise insufficient_privilege;
  end if;

  select sha256(convert_to(lower(trim(email)), 'UTF8'))
    into verified_hash
  from auth.users
  where id = account_id
    and email is not null
    and email_confirmed_at is not null
    and deleted_at is null
    and not coalesce(is_anonymous, false);
  if verified_hash is null then return; end if;

  for approval in
    select * from work_register_private.enrolments
    where email_hash = verified_hash and claimed_at is null
    order by workspace_id
    for update
  loop
    insert into public.work_register_members
      (workspace_id, user_id, display_name, role)
    values
      (approval.workspace_id, account_id, approval.display_name, approval.member_role)
    on conflict (workspace_id, user_id) do nothing;

    update work_register_private.enrolments
      set claimed_at = now()
      where workspace_id = approval.workspace_id
        and email_hash = approval.email_hash;
  end loop;
end;
$$;

grant execute on function work_register_private.has_access(uuid, boolean) to authenticated;
grant execute on function work_register_private.approve_staff(uuid, text, text) to authenticated;
grant execute on function work_register_private.claim_enrolment() to authenticated;
