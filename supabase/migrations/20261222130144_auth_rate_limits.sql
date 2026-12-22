create schema if not exists uc_private;

revoke all on schema uc_private from public, anon, authenticated;

create table if not exists uc_private.auth_rate_limits (
  key_hash text primary key,
  attempts timestamptz[] not null default '{}',
  updated_at timestamptz not null default now(),
  constraint auth_rate_limits_key_hash_check check (key_hash ~ '^[0-9a-f]{64}$'),
  constraint auth_rate_limits_attempts_check check (cardinality(attempts) <= 100)
);

revoke all on table uc_private.auth_rate_limits from public, anon, authenticated;

create or replace function public.consume_auth_rate_limit(
  p_key_hash text,
  p_max_attempts integer,
  p_window_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_attempts timestamptz[];
  v_retry_after integer;
begin
  if p_key_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid rate-limit key';
  end if;
  if p_max_attempts < 1 or p_max_attempts > 100 then
    raise exception 'Invalid rate-limit attempt count';
  end if;
  if p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'Invalid rate-limit window';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_key_hash));

  select attempts
    into v_attempts
    from uc_private.auth_rate_limits
   where key_hash = p_key_hash;

  select coalesce(pg_catalog.array_agg(attempt order by attempt), '{}')
    into v_attempts
    from pg_catalog.unnest(coalesce(v_attempts, '{}')) as attempt
   where attempt > v_now - pg_catalog.make_interval(secs => p_window_seconds);

  if cardinality(v_attempts) >= p_max_attempts then
    v_retry_after := greatest(
      1,
      ceil(extract(epoch from ((v_attempts[1] + pg_catalog.make_interval(secs => p_window_seconds)) - v_now)))::integer
    );
    return pg_catalog.jsonb_build_object('ok', false, 'retryAfterSec', v_retry_after);
  end if;

  v_attempts := pg_catalog.array_append(v_attempts, v_now);
  insert into uc_private.auth_rate_limits (key_hash, attempts, updated_at)
  values (p_key_hash, v_attempts, v_now)
  on conflict (key_hash) do update
    set attempts = excluded.attempts,
        updated_at = excluded.updated_at;

  return pg_catalog.jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.consume_auth_rate_limit(text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.consume_auth_rate_limit(text, integer, integer)
  to service_role;
