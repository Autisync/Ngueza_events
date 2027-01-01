-- =====================================================================
-- 0084 — how many people opened a parceiro's page, and how many asked
-- (slice 92, the parceiro's first screen)
--
-- `events` is read by administrators only (0010, 0081), and stays so: its
-- rows carry sessions and search props. A parceiro may know two whole
-- numbers about their own page over the same days, so their dashboard can
-- say «42 pessoas viram a sua página, 6 pediram»:
--
--   * viewers:  distinct browsing sessions that opened the public page. A
--     view with no session cannot be told from another and is left out, so
--     the number is never larger than the truth.
--   * requests: bookings clients asked for. Dates the parceiro blocked
--     themselves are not requests.
--
-- Whole days back from now, 1 to 90. Only the owner or an administrator
-- gets a row; anyone else gets none, the same answer as for a business that
-- does not exist.
-- =====================================================================

create or replace function provider_attention(p_provider_id uuid, p_days integer default 30)
returns table (viewers integer, requests integer)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with span as (select now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 90)) as since)
  select (select count(distinct e.session_id) from events e, span
           where e.provider_id = p_provider_id and e.name = 'provider_viewed'
             and e.session_id is not null and e.created_at >= span.since)::int,
         (select count(*) from bookings b, span
           where b.provider_id = p_provider_id and b.status <> 'blocked' and b.client_id is not null
             and b.created_at >= span.since)::int
   where owns_provider(p_provider_id) or is_admin();
$$;

comment on function provider_attention is
  'Distinct sessions that opened a parceiro''s page and bookings asked for, '
  'over the last p_days (1-90). Only for the owner or an administrator.';

revoke all on function provider_attention(uuid, integer) from public, anon;
grant execute on function provider_attention(uuid, integer) to authenticated;
