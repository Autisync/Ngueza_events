-- =====================================================================
-- 0069 — a parceiro's cancellations, recorded and shown (slice 47b)
--
-- Owner decision, 17 December 2026: a parceiro who cancels a confirmed
-- booking pays no money penalty. Instead:
--
--   * the cancellation is on the record. It already is: every change of
--     status is a booking_events row (0005), with who made it. Nothing is
--     copied; everything below is derived from that trail;
--   * repeated cancellations flag the parceiro for an administrator to
--     review: when the cancellations that count, inside a window, reach a
--     threshold (both administrator settings, 2 in 90 days by default),
--     once per crossing;
--   * the parceiro sees its own rate on its dashboard, and clients see it
--     on the public profile only once the parceiro has a minimum number
--     of confirmed bookings (a setting, 10 by default).
--
-- WHAT COUNTS, in one place (provider_counted_cancellations): a
-- booking_events row that moved a real booking (one with a client) from
-- 'confirmed' to 'cancelled_provider', made by the parceiro's own
-- account (the provider's owner). So these do not count:
--   * a client's cancellation ('cancelled_client');
--   * an administrator's cancellation, for fraud or otherwise (the actor
--     is the administrator), and anything the server did as service_role
--     (no actor);
--   * expiries ('expired', set only by the job), rejections, the release
--     of competing requests ('unavailable');
--   * a cancellation before confirmation (accepted or awaiting payment):
--     the client had not yet been promised the date;
--   * the parceiro unblocking its own manual block (no client).
-- And no way around it: a confirmed booking cannot be marked 'no_show'
-- by the parceiro before it starts (section 2).
--
-- The public learns two whole numbers and nothing else, through a
-- SECURITY DEFINER function: a visitor can read no booking or event, so
-- anything computed as anon would answer "no cancellations" for everyone
-- (CLAUDE.md, "an empty result is not the same as no constraint").
-- =====================================================================

-- ---- 1. settings an administrator changes at runtime -------------------
-- Columns on 0067's one-row table, each with its own CHECK. A change
-- applies from the next cancellation; a flag keeps the threshold and the
-- window it was raised under.
alter table platform_settings
  add column cancellation_flag_threshold integer not null default 2
    check (cancellation_flag_threshold between 2 and 50),
  add column cancellation_flag_window_days integer not null default 90
    check (cancellation_flag_window_days between 7 and 730),
  add column cancellation_public_min_bookings integer not null default 10
    check (cancellation_public_min_bookings between 1 and 1000);

-- Under RLS (0067): only administrators match the row.
grant update (cancellation_flag_threshold, cancellation_flag_window_days, cancellation_public_min_bookings)
  on platform_settings to authenticated;

-- Its own audit trigger rather than a re-creation of 0067's: a neighbour
-- adding its own setting re-creates nothing of ours, and we nothing of
-- theirs.
create trigger platform_settings_audit_cancellations
  after update on platform_settings
  for each row execute function audit_changes('setting',
    'cancellation_flag_threshold', 'cancellation_flag_window_days', 'cancellation_public_min_bookings');

-- ---- 2. no other way out of a confirmed booking ---------------------------
-- A parceiro could leave a confirmed booking without it ever counting:
-- mark it 'no_show' («Cliente não compareceu») before the date. That
-- frees the date (no_show is not in bookings_no_double_booking), adds a
-- confirmed booking to the denominator and raises no flag. The screen
-- only offers it once the booking has started; now the database says so
-- too, as bookings_guard_completion (0031) does for 'completed'. An
-- administrator and the server (service_role) may still record it.
-- A no-show from before 0069 stays as it is
-- (scripts/live-migration-status.sh counts them, read-only).
create or replace function bookings_guard_no_show()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.status = 'no_show' and old.status is distinct from 'no_show'
     and acting_as_end_user() and not is_admin()
     and now() < old.starts_at then
    raise exception 'a no-show can only be recorded once the booking has started'
      using errcode = 'check_violation', constraint = 'bookings_no_show_after_start';
  end if;
  return new;
end $$;

revoke all on function bookings_guard_no_show() from public, anon, authenticated;

create trigger bookings_02_guard_no_show
  before update on bookings
  for each row execute function bookings_guard_no_show();

-- ---- 3. what counts --------------------------------------------------------
-- The only definition of a counted cancellation. Plain (not SECURITY
-- DEFINER) and callable by no session role: it runs inside the functions
-- below, as their owner.
create or replace function provider_counted_cancellations(p_provider uuid)
returns table (event_id bigint, booking_id uuid, cancelled_at timestamptz)
language sql stable set search_path = public as $$
  select e.id, e.booking_id, e.created_at
    from bookings b
    join providers p       on p.id = b.provider_id
    join booking_events e  on e.booking_id = b.id
   where b.provider_id = p_provider
     and b.client_id is not null
     and e.from_status = 'confirmed'
     and e.to_status   = 'cancelled_provider'
     and e.actor_id    = p.owner_id
$$;

-- Counted cancellations, and the real bookings that were ever confirmed
-- (the denominator: a booking cancelled after confirmation is one of
-- them; one inserted already completed, as the demo seed does, too).
create or replace function provider_cancellation_tally(p_provider uuid)
returns table (cancellations integer, bookings integer)
language sql stable set search_path = public as $$
  select (select count(*)::int from provider_counted_cancellations(p_provider)),
         (select count(distinct e.booking_id)::int
            from bookings b
            join booking_events e on e.booking_id = b.id
           where b.provider_id = p_provider
             and b.client_id is not null
             and e.to_status in ('confirmed', 'completed'))
$$;

revoke all on function provider_counted_cancellations(uuid) from public, anon, authenticated;
revoke all on function provider_cancellation_tally(uuid) from public, anon, authenticated;

-- ---- 4. what the public may know ------------------------------------------
-- Two numbers, for a parceiro a visitor can see, once it has the minimum
-- number of confirmed bookings; otherwise no row at all, so "not shown"
-- never reads as "never cancels".
create or replace function provider_cancellation_rate(p_provider uuid)
returns table (cancellations integer, bookings integer)
language sql stable security definer set search_path = public as $$
  select t.cancellations, t.bookings
    from platform_settings s
    cross join lateral provider_cancellation_tally(p_provider) t
   where provider_is_public(p_provider)
     and t.bookings >= s.cancellation_public_min_bookings
$$;

revoke all on function provider_cancellation_rate(uuid) from public;
grant execute on function provider_cancellation_rate(uuid) to anon, authenticated, service_role;

-- ---- 5. what the parceiro (and an administrator) sees ----------------------
-- Its own numbers, whether or not clients see them yet, and from when.
-- The settings are read here as the function's owner: a parceiro cannot
-- read platform_settings itself.
create or replace function provider_cancellation_summary(p_provider uuid)
returns table (cancellations integer, bookings integer, recent_cancellations integer,
               window_days integer, public_min_bookings integer, shown_publicly boolean)
language sql stable security definer set search_path = public as $$
  select t.cancellations, t.bookings,
         (select count(*)::int from provider_counted_cancellations(p_provider) c
           where c.cancelled_at > now() - make_interval(days => s.cancellation_flag_window_days)),
         s.cancellation_flag_window_days, s.cancellation_public_min_bookings,
         provider_is_public(p_provider) and t.bookings >= s.cancellation_public_min_bookings
    from platform_settings s
    cross join lateral provider_cancellation_tally(p_provider) t
   where owns_provider(p_provider) or is_admin()
$$;

revoke all on function provider_cancellation_summary(uuid) from public, anon;
grant execute on function provider_cancellation_summary(uuid) to authenticated, service_role;

-- ---- 6. the flag -------------------------------------------------------------
-- One row per crossing. A crossing is the moment the counted
-- cancellations inside the window that no earlier flag covers reach the
-- threshold; the row names them (cancellation_event_ids), so the next
-- flag needs as many new ones again. booking_event_id, the cancellation
-- that crossed, is unique: the same event never raises two.
create table provider_cancellation_flags (
  id                     bigint generated always as identity primary key,
  provider_id            uuid not null references providers(id) on delete cascade,
  booking_event_id       bigint not null references booking_events(id),
  cancellation_event_ids bigint[] not null check (cardinality(cancellation_event_ids) >= 1),
  threshold              integer not null,
  window_days            integer not null,
  status                 text not null default 'open' check (status in ('open', 'reviewed')),
  review_note            text check (review_note is null or char_length(review_note) <= 1000),
  reviewed_by            uuid references profiles(id) on delete set null,
  reviewed_at            timestamptz,
  created_at             timestamptz not null default now(),
  constraint provider_cancellation_flags_one_per_event unique (booking_event_id),
  constraint provider_cancellation_flags_review_complete
    check ((status = 'reviewed') = (reviewed_at is not null))
);

create index provider_cancellation_flags_open_idx on provider_cancellation_flags (created_at, id)
  where status = 'open';
create index provider_cancellation_flags_provider_idx on provider_cancellation_flags (provider_id);

alter table provider_cancellation_flags enable row level security;

-- Administrators only. The parceiro sees its numbers (section 5), not the
-- team's queue.
create policy provider_cancellation_flags_admin_read on provider_cancellation_flags
  for select using (is_admin());
create policy provider_cancellation_flags_admin_review on provider_cancellation_flags
  for update using (is_admin()) with check (is_admin());

-- Grants match intent (0062): visitors nothing; signed-in accounts read
-- and record a review under RLS (administrators); only the trigger below
-- raises a flag, and nobody removes one.
revoke all on provider_cancellation_flags from anon;
revoke insert, update, delete on provider_cancellation_flags from authenticated;
grant select on provider_cancellation_flags to authenticated;
grant update (status, review_note) on provider_cancellation_flags to authenticated;

-- A review is recorded once, by whoever makes it, and changes nothing
-- else. INVOKER, so auth.uid() is the administrator.
create or replace function provider_cancellation_flags_review()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.status = 'reviewed' then
    raise exception 'this flag has already been reviewed'
      using errcode = 'check_violation', constraint = 'cancellation_flag_reviewed';
  end if;
  if new.provider_id is distinct from old.provider_id
     or new.booking_event_id is distinct from old.booking_event_id
     or new.cancellation_event_ids is distinct from old.cancellation_event_ids
     or new.threshold is distinct from old.threshold
     or new.window_days is distinct from old.window_days
     or new.created_at is distinct from old.created_at
     or new.status is distinct from 'reviewed' then
    raise exception 'only a review may be recorded on a cancellation flag'
      using errcode = 'insufficient_privilege';
  end if;
  new.reviewed_by := auth.uid();
  new.reviewed_at := now();
  return new;
end $$;

revoke all on function provider_cancellation_flags_review() from public, anon, authenticated;

create trigger provider_cancellation_flags_review
  before update on provider_cancellation_flags
  for each row execute function provider_cancellation_flags_review();

-- Raised in the same transaction as the cancellation. SECURITY DEFINER:
-- it reads every event of the parceiro's bookings and the settings, and
-- writes a table no session role may insert into.
--
-- Two cancellations by one parceiro at once must not each count only
-- itself and both stay under the threshold, so the count runs under an
-- advisory lock per provider. The second waits for the first to commit,
-- and its count (a new statement, so a new snapshot under READ
-- COMMITTED) then sees it.
create or replace function raise_cancellation_flag()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_provider  uuid;
  v_threshold integer;
  v_window    integer;
  v_ids       bigint[];
begin
  select b.provider_id into v_provider from bookings b where b.id = new.booking_id;
  if v_provider is null
     or not exists (select 1 from provider_counted_cancellations(v_provider) c where c.event_id = new.id) then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('provider_cancellation_flags:' || v_provider::text, 0));

  select cancellation_flag_threshold, cancellation_flag_window_days
    into v_threshold, v_window
    from platform_settings;
  v_threshold := coalesce(v_threshold, 2);
  v_window := coalesce(v_window, 90);

  select array_agg(c.event_id order by c.event_id) into v_ids
    from provider_counted_cancellations(v_provider) c
   where c.cancelled_at > now() - make_interval(days => v_window)
     and not exists (select 1 from provider_cancellation_flags f
                      where f.provider_id = v_provider
                        and c.event_id = any (f.cancellation_event_ids));

  if coalesce(cardinality(v_ids), 0) >= v_threshold then
    insert into provider_cancellation_flags
      (provider_id, booking_event_id, cancellation_event_ids, threshold, window_days)
    values (v_provider, new.id, v_ids, v_threshold, v_window)
    on conflict (booking_event_id) do nothing;
  end if;
  return null;
end $$;

revoke all on function raise_cancellation_flag() from public, anon, authenticated;

create trigger booking_events_cancellation_flag
  after insert on booking_events
  for each row
  when (new.from_status = 'confirmed' and new.to_status = 'cancelled_provider')
  execute function raise_cancellation_flag();

-- ---- 7. cancellations from before 0069 ---------------------------------------
-- A parceiro already over the threshold inside the window gets one flag
-- now, covering those cancellations, raised at the latest of them
-- (scripts/live-migration-status.sh counts them first, read-only).
insert into provider_cancellation_flags
  (provider_id, booking_event_id, cancellation_event_ids, threshold, window_days)
select x.provider_id, x.ids[cardinality(x.ids)], x.ids,
       s.cancellation_flag_threshold, s.cancellation_flag_window_days
  from platform_settings s
  cross join lateral (
    select p.id as provider_id, array_agg(c.event_id order by c.event_id) as ids
      from providers p
      cross join lateral provider_counted_cancellations(p.id) c
     where c.cancelled_at > now() - make_interval(days => s.cancellation_flag_window_days)
     group by p.id
  ) x
 where cardinality(x.ids) >= s.cancellation_flag_threshold
on conflict (booking_event_id) do nothing;
