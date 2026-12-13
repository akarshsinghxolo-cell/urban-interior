create or replace function public.ucd_cloud_create(p_actor uuid,p_company uuid,p_name text,p_snapshot jsonb)
returns text language plpgsql security invoker set search_path='' as $$
declare member_role text;
begin
 if p_actor is null then raise exception 'Authentication required' using errcode='42501'; end if;
 insert into public.ucd_cloud_companies(id,name,created_by,snapshot) values(p_company,p_name,p_actor,p_snapshot) on conflict(id) do nothing;
 select role into member_role from public.ucd_cloud_members where company_id=p_company and user_id=p_actor;
 if member_role is not null then return member_role; end if;
 if exists(select 1 from public.ucd_cloud_companies where id=p_company and created_by=p_actor and version=0) then
  insert into public.ucd_cloud_members(company_id,user_id,role) values(p_company,p_actor,'owner') on conflict do nothing;
  return 'owner';
 end if;
 raise exception 'Company belongs to another account' using errcode='42501';
end $$;

create or replace function public.ucd_cloud_commit(p_actor uuid,p_company uuid,p_expected bigint,p_operation jsonb,p_snapshot jsonb)
returns bigint language plpgsql security invoker set search_path='' as $$
declare v bigint; existing public.ucd_cloud_events%rowtype; member_role text; command_type text;
begin
 select version into v from public.ucd_cloud_companies where id=p_company for update;
 if not found then raise exception 'Company not found'; end if;
 select role into member_role from public.ucd_cloud_members where company_id=p_company and user_id=p_actor;
 if member_role is null or member_role='viewer' then raise exception 'Not permitted' using errcode='42501'; end if;
 command_type:=p_operation->>'type';
 if member_role='accountant' and command_type in ('settings.save','master.delete') then raise exception 'Not permitted' using errcode='42501'; end if;
 if member_role='sales' and not(command_type='party.save' or (command_type='document.post' and p_operation#>>'{data,type}' in ('sale','estimate','proforma','sale_order','delivery_challan')) or (command_type='payment.post' and p_operation#>>'{data,direction}'='in')) then raise exception 'Not permitted' using errcode='42501'; end if;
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
