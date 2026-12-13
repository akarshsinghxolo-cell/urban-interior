-- UCD has its own namespaced tables. No existing application table is modified.
create table public.ucd_cloud_companies (
 id uuid primary key, name text not null check(length(name) between 1 and 200),
 version bigint not null default 0 check(version>=0), snapshot jsonb not null,
 created_by uuid not null references auth.users(id), created_at timestamptz not null default now()
);
create table public.ucd_cloud_members (
 company_id uuid not null references public.ucd_cloud_companies(id) on delete cascade,
 user_id uuid not null references auth.users(id), role text not null check(role in ('owner','admin','accountant','sales','viewer')),
 primary key(company_id,user_id)
);
create index ucd_cloud_members_user on public.ucd_cloud_members(user_id,company_id);
create table public.ucd_cloud_events (
 id uuid primary key, company_id uuid not null references public.ucd_cloud_companies(id) on delete cascade,
 seq bigint not null, command jsonb not null, actor_id uuid not null references auth.users(id),
 created_at timestamptz not null default now(), unique(company_id,seq)
);
create table public.ucd_cloud_invites (
 company_id uuid not null references public.ucd_cloud_companies(id) on delete cascade,
 email text not null check(email=lower(email)), role text not null check(role in ('admin','accountant','sales','viewer')),
 created_by uuid not null references auth.users(id), created_at timestamptz not null default now(), primary key(company_id,email)
);
alter table public.ucd_cloud_companies enable row level security;
alter table public.ucd_cloud_members enable row level security;
alter table public.ucd_cloud_events enable row level security;
alter table public.ucd_cloud_invites enable row level security;
revoke all on public.ucd_cloud_companies,public.ucd_cloud_members,public.ucd_cloud_events,public.ucd_cloud_invites from anon,authenticated;
grant select on public.ucd_cloud_companies,public.ucd_cloud_members,public.ucd_cloud_events to authenticated;
grant all on public.ucd_cloud_companies,public.ucd_cloud_members,public.ucd_cloud_events,public.ucd_cloud_invites to service_role;
create policy ucd_members_self on public.ucd_cloud_members for select to authenticated using (user_id=(select auth.uid()));
create policy ucd_companies_member on public.ucd_cloud_companies for select to authenticated using(exists(select 1 from public.ucd_cloud_members m where m.company_id=id and m.user_id=(select auth.uid())));
create policy ucd_events_member on public.ucd_cloud_events for select to authenticated using(exists(select 1 from public.ucd_cloud_members m where m.company_id=ucd_cloud_events.company_id and m.user_id=(select auth.uid())));

-- These functions are SECURITY INVOKER and executable only by the server role.
-- All callers are authenticated in the Edge Function; actor_id is never taken from the request body.
create function public.ucd_cloud_create(p_actor uuid,p_company uuid,p_name text,p_snapshot jsonb)
returns text language plpgsql security invoker set search_path='' as $$
declare current_role text;
begin
 if p_actor is null then raise exception 'Authentication required' using errcode='42501'; end if;
 insert into public.ucd_cloud_companies(id,name,created_by,snapshot) values(p_company,p_name,p_actor,p_snapshot) on conflict(id) do nothing;
 select role into current_role from public.ucd_cloud_members where company_id=p_company and user_id=p_actor;
 if current_role is not null then return current_role; end if;
 if exists(select 1 from public.ucd_cloud_companies where id=p_company and created_by=p_actor and version=0) then
  insert into public.ucd_cloud_members(company_id,user_id,role) values(p_company,p_actor,'owner') on conflict do nothing;
  return 'owner';
 end if;
 raise exception 'Company belongs to another account' using errcode='42501';
end $$;

create function public.ucd_cloud_commit(p_actor uuid,p_company uuid,p_expected bigint,p_operation jsonb,p_snapshot jsonb)
returns bigint language plpgsql security invoker set search_path='' as $$
declare v bigint; existing public.ucd_cloud_events%rowtype; current_role text; command_type text;
begin
 select version into v from public.ucd_cloud_companies where id=p_company for update;
 if not found then raise exception 'Company not found'; end if;
 select role into current_role from public.ucd_cloud_members where company_id=p_company and user_id=p_actor;
 if current_role is null or current_role='viewer' then raise exception 'Not permitted' using errcode='42501'; end if;
 command_type:=p_operation->>'type';
 if current_role='accountant' and command_type in ('settings.save','master.delete') then raise exception 'Not permitted' using errcode='42501'; end if;
 if current_role='sales' and not(command_type='party.save' or (command_type='document.post' and p_operation#>>'{data,type}' in ('sale','estimate','proforma','sale_order','delivery_challan')) or (command_type='payment.post' and p_operation#>>'{data,direction}'='in')) then raise exception 'Not permitted' using errcode='42501'; end if;
 select * into existing from public.ucd_cloud_events where id=(p_operation->>'id')::uuid;
 if found then
  if existing.company_id<>p_company or existing.command<>p_operation then raise exception 'Operation identity mismatch'; end if;
  return existing.seq;
 end if;
 if v<>p_expected then raise exception 'Concurrent change; retry' using errcode='40001'; end if;
 if (p_operation->>'companyId')::uuid<>p_company or (p_operation->>'schemaVersion')::integer<>1 then raise exception 'Invalid command envelope'; end if;
 v:=v+1;
 insert into public.ucd_cloud_events(id,company_id,seq,command,actor_id) values((p_operation->>'id')::uuid,p_company,v,p_operation,p_actor);
 update public.ucd_cloud_companies set version=v,snapshot=p_snapshot,name=p_snapshot#>>'{settings,name}' where id=p_company;
 return v;
end $$;

create function public.ucd_cloud_manage(p_actor uuid,p_company uuid,p_action text,p_args jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare r text; target_role text;
begin
 perform 1 from public.ucd_cloud_companies where id=p_company for update;
 select role into r from public.ucd_cloud_members where company_id=p_company and user_id=p_actor;
 if r is null or r not in ('owner','admin') then raise exception 'Admin access required' using errcode='42501'; end if;
 if p_action='invite' then
  target_role:=p_args->>'role';
  if target_role is null or target_role not in ('admin','accountant','sales','viewer') or (target_role='admin' and r<>'owner') then raise exception 'Invalid role' using errcode='42501'; end if;
  if length(p_args->>'email')>254 or (p_args->>'email') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception 'Invalid email'; end if;
  insert into public.ucd_cloud_invites(company_id,email,role,created_by) values(p_company,lower(p_args->>'email'),target_role,p_actor)
  on conflict(company_id,email) do update set role=excluded.role,created_by=excluded.created_by;
 elsif p_action='revoke' then
  select role into target_role from public.ucd_cloud_members where company_id=p_company and user_id=(p_args->>'userId')::uuid;
  if target_role='owner' or (target_role='admin' and r<>'owner') then raise exception 'Owner access required' using errcode='42501'; end if;
  delete from public.ucd_cloud_members where company_id=p_company and user_id=(p_args->>'userId')::uuid;
  delete from public.ucd_cloud_invites where company_id=p_company and email=(select lower(email) from auth.users where id=(p_args->>'userId')::uuid);
 else raise exception 'Invalid management action'; end if;
 return '{"ok":true}'::jsonb;
end $$;

create function public.ucd_cloud_join(p_actor uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare mail text; invitation record; result jsonb:='[]'::jsonb;
begin
 select lower(email) into mail from auth.users where id=p_actor and email_confirmed_at is not null;
 if mail is null then raise exception 'Confirm your email before accepting invitations' using errcode='42501'; end if;
 for invitation in select * from public.ucd_cloud_invites where email=mail order by company_id loop
  perform 1 from public.ucd_cloud_companies where id=invitation.company_id for update;
  -- Recheck after acquiring the same lock used for revocation.
  if not exists(select 1 from public.ucd_cloud_invites where company_id=invitation.company_id and email=mail) then continue; end if;
  insert into public.ucd_cloud_members(company_id,user_id,role) values(invitation.company_id,p_actor,invitation.role) on conflict do nothing;
  delete from public.ucd_cloud_invites where company_id=invitation.company_id and email=mail;
  result:=result||jsonb_build_array((select jsonb_build_object('id',c.id,'name',c.name,'role',m.role) from public.ucd_cloud_companies c join public.ucd_cloud_members m on c.id=m.company_id where c.id=invitation.company_id and m.user_id=p_actor));
 end loop;
 return result;
end $$;
revoke execute on function public.ucd_cloud_create(uuid,uuid,text,jsonb),public.ucd_cloud_commit(uuid,uuid,bigint,jsonb,jsonb),public.ucd_cloud_manage(uuid,uuid,text,jsonb),public.ucd_cloud_join(uuid) from public,anon,authenticated;
grant execute on function public.ucd_cloud_create(uuid,uuid,text,jsonb),public.ucd_cloud_commit(uuid,uuid,bigint,jsonb,jsonb),public.ucd_cloud_manage(uuid,uuid,text,jsonb),public.ucd_cloud_join(uuid) to service_role;
