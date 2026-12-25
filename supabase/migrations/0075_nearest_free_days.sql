-- =====================================================================
-- 0075 — the nearest free days, bounded (slice 78, V3 «truthful search»)
--
-- When a dated search finds nothing only because every matching space is
-- taken that day, /procurar offers the nearest days on which one of them
-- is free. Slice 43c (0071) did that through next_free_days: up to 7 days
-- over the next 120. The visitor plan (spec/ux/visitors.md §5 V3) bounds
-- the answer to 3 days within 60 days of the date asked for:
--
--   * a day four months later is not "near"; offering it as a button
--     reads like a promise the search cannot keep;
--   * the bound is also the cost bound. A SECURITY DEFINER function is
--     never inlined, so a caller filtering next_free_days to 60 days
--     still pays for the 121 days it scans when fewer than 3 are free.
--     Here the scan itself stops at 60 days: at most 60 days x 50 spaces
--     resource_is_free probes, each one index lookup on bookings.
--
-- Like resource_is_free (0014) and next_free_days (0071), it returns only
-- what the public calendar already shows: days, never bookings. A visitor
-- reads no booking row (RLS), so "is the next day free" cannot be worked
-- out in the page: not exists over bookings would answer every day.
--
-- The rules, all inside the function so no caller can widen them:
--   * days strictly after p_day, never before today in Africa/Luanda, and
--     never later than p_day + 60;
--   * at most 3 days, in order;
--   * a day is free when ANY of the given spaces is free on it, the
--     whole day, 00:00 to 23:59:59 in Luanda, the way search reads a date;
--   * only active spaces of venues the public may see
--     (provider_is_public: published, verified, the owner's account
--     active, not hidden by moderation, and whatever later rules that
--     function adds), at most the first 50 ids given.
--
-- next_free_days (0071) stays: the build before this one calls it, and
-- dropping it here would break that build between this migration and the
-- deploy. No code calls it once this slice is live; a later migration can
-- drop it then (spec/slices/78-truthful-search.md, owner actions).
-- =====================================================================

create or replace function nearest_free_days(p_resource_ids uuid[], p_day date)
returns setof date
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with bounds as (
    select greatest(p_day + 1, (now() at time zone 'Africa/Luanda')::date) as first_day,
           p_day + 60                                                     as last_day
  ), spaces as (
    select r.id
      from resources r
      join providers p on p.id = r.provider_id
     where r.id = any ((coalesce(p_resource_ids, '{}'::uuid[]))[1:50])
       and r.is_active
       and p.supplier_type = 'venue'
       and provider_is_public(p.id)
  )
  select day::date
    from bounds, generate_series(bounds.first_day, bounds.last_day, interval '1 day') as day
   where p_day is not null
     and exists (
       select 1 from spaces s
        where resource_is_free(s.id,
                               (day::date + time '00:00') at time zone 'Africa/Luanda',
                               (day::date + time '23:59:59') at time zone 'Africa/Luanda'))
   order by day
   limit 3;
$$;

comment on function nearest_free_days(uuid[], date) is
  'Slice 78: up to 3 whole days (Africa/Luanda) after p_day and within 60 days of it, never before today, '
  'on which any of the given spaces of public venues (provider_is_public) is free. Days only, never bookings.';

revoke execute on function nearest_free_days(uuid[], date) from public;
grant execute on function nearest_free_days(uuid[], date) to anon, authenticated, service_role;
