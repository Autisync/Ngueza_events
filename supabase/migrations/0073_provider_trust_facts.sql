-- =====================================================================
-- 0073 — what a visitor may know about how a parceiro works (slice 75)
--
-- The parceiro profile's trust block (visitor UX plan §4.5, stage V4)
-- says two facts drawn from behaviour, never popularity:
--
--   * «Responde normalmente em cerca de 3 horas»: how long the parceiro
--     takes to answer a booking request;
--   * «12 reservas concluídas na NGUEZA»: bookings that actually happened.
--
-- A visitor reads no booking and no booking event (RLS), so either number
-- computed as anon would be zero for everyone, and "0 reservas" reads as
-- a fact about the parceiro (CLAUDE.md, "an empty result is not the same
-- as no constraint"). This SECURITY DEFINER function returns only the two
-- derived numbers, and only for a parceiro the public may see.
--
-- THE SAMPLE RULE (plan §2.2): a number from fewer than 3 cases is not
-- shown at all, here, in the database, so no page can show a weak number
-- by mistake. Below it the column is null; the page then says nothing.
-- The page applies the same 3 to the average of reviews, which visitors
-- may read anyway (lib/profile-labels.ts, TRUST_MIN_SAMPLE).
--
-- WHAT COUNTS
--
--   Completed bookings: status 'completed' (set by the job once the event
--   has ended, 0031) with a client. A manual block has no client.
--
--   Response time: over the requests of the last 365 days that reached a
--   decision about the parceiro's answer:
--     * answered: the first move out of 'requested' to 'accepted' or
--       'rejected' (a rejection is an answer too), timed from the request;
--     * lapsed: 'requested' to 'expired' (the parceiro let the 48 hours
--       run out). It counts as never answered, an infinite time.
--   Not counted: requests still open, cancelled by the client before an
--   answer, or released as 'unavailable' because another booking took the
--   date. None of those says anything about the parceiro.
--   The figure is the median (percentile_cont) in whole hours, rounded
--   up. Lapsed requests sort last as +infinity, so when half or more of
--   the requests lapsed the median is not finite and nothing is shown:
--   «responde normalmente» must not be said of a parceiro who mostly does
--   not. (percentile_cont between a finite time and infinity is infinity;
--   between two infinities it is NaN, which sorts above infinity in
--   Postgres. Both fail `< 'infinity'`.)
--
-- Append-only, no data change, safe on live data: one new function, no
-- table touched. The build that reads it treats a missing function as
-- "nothing to show" (42883), so deploy order does not matter.
-- =====================================================================

create or replace function provider_trust_facts(p_provider uuid)
returns table (completed_bookings integer, response_hours integer)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with completed as (
    select count(*)::int as n
      from bookings b
     where b.provider_id = p_provider
       and b.client_id is not null
       and b.status = 'completed'
  ), decided as (
    select case
             when a.answered_at is not null
               then extract(epoch from (a.answered_at - b.created_at))::float8 / 3600.0
             else 'infinity'::float8
           end as hours
      from bookings b
      cross join lateral (
        select min(e.created_at) filter (where e.to_status in ('accepted', 'rejected')) as answered_at,
               bool_or(e.to_status = 'expired') as lapsed
          from booking_events e
         where e.booking_id = b.id and e.from_status = 'requested'
      ) a
     where b.provider_id = p_provider
       and b.client_id is not null
       and b.created_at > now() - interval '365 days'
       and (a.answered_at is not null or a.lapsed)
  ), response as (
    select count(*)::int as n,
           percentile_cont(0.5) within group (order by hours) as median
      from decided
  )
  select case when c.n >= 3 then c.n end,
         case when r.n >= 3 and r.median < 'infinity'::float8
              then greatest(ceil(r.median), 1)::int end
    from completed c cross join response r
   where provider_is_public(p_provider)
$$;

comment on function provider_trust_facts(uuid) is
  'Slice 75: completed bookings and the median hours to answer a request, each null under 3 cases, '
  'for a parceiro the public may see (provider_is_public); no row otherwise. Numbers only, never bookings.';

revoke all on function provider_trust_facts(uuid) from public;
grant execute on function provider_trust_facts(uuid) to anon, authenticated, service_role;
