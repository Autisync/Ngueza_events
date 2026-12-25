-- =====================================================================
-- 0081 — the security pass (slice e11)
--
-- The fixes the internal security review of December 2026 found and
-- confirmed in the database. Each section names its finding; the slice
-- file (spec/slices/e11-security-pass.md) holds the proof, the severity
-- and what verification refuted. tests/sql/27_security_pass.sql asserts
-- every one of them per role, and fails on a database without this file.
--
-- The app never calls Supabase's Data API (PostgREST): every query goes
-- through lib/db.ts. But RLS is the boundary this project chose
-- (CLAUDE.md), the anon key is publishable, and a database must refuse
-- what the app would never ask. So each rule below holds for a session
-- role reaching the table directly.
--
--   1. a new listing starts unverified and unpublished; verified_at and
--      verified_by are an administrator's to write (high);
--   2. a manual block names no client (high);
--   3. a review needs the author's own COMPLETED booking AT that
--      business, and cannot carry a reply (medium);
--   4. an offer starts 'submitted' (medium);
--   5. a legal acceptance is timed by the database and names only the
--      person's own booking (low);
--   6. help requests are written by the server only (medium);
--   7. quote requests: 10 an hour and 30 a day per account (medium);
--   8. newsletter: a visitor no longer chooses the tokens or the account;
--      confirmation tokens are kept as sha256 digests (medium, low);
--   9. events: a visitor writes none; an account only its own
--      'booking_requested', naming its own booking, once (low);
--  10. object keys of payment proofs and verification papers carry their
--      booking's or business's prefix (low, medium);
--  11. a suspended or erased account writes nothing (medium);
--  12. administrators can be required to hold an aal2 session in the
--      database itself (medium; off until the owner turns it on);
--  13. definer functions answer only what the caller may know:
--      resource_is_free, booking_fulfilment, review_display_name,
--      quote_request_open_and_matches (low);
--  14. function grants: scheduled and admin jobs not callable by
--      visitors (low);
--  15. every SECURITY DEFINER function searches pg_temp last (low).
--
-- ROLLOUT: apply AFTER the slice e11 deploy. Sections 6, 8 and 9 take
-- away writes the previous build made as a visitor (help requests,
-- newsletter sign-ups with an app-chosen token, analytics events) and
-- section 8 hashes stored confirmation tokens, which only the e11 build
-- looks up. The e11 build works on a database with or without this file
-- (tests/migration-0081.sh proves both).
-- =====================================================================

-- ---- 0. helpers -------------------------------------------------------
-- Inside a SECURITY DEFINER function current_user is the owner, so
-- acting_as_end_user() cannot tell who called. The role GUC can: it is
-- what PostgREST and lib/db.ts asRole() set with SET LOCAL ROLE, and a
-- definer function does not change it.
create or replace function session_role_is_end_user()
returns boolean language sql stable
set search_path = public, pg_temp as $$
  select coalesce(nullif(current_setting('role', true), ''), 'none') in ('anon', 'authenticated');
$$;
comment on function session_role_is_end_user() is
  'True when the session runs as anon or authenticated (SET ROLE), also inside a SECURITY DEFINER function.';

-- ---- 1. a new listing starts unverified and unpublished ----------------
-- providers_guard_verification runs BEFORE UPDATE only, and
-- providers_guard_publish checks only that published implies verified, so
-- an INSERT could arrive 'verified', published, with any verified_by.
-- Named 00 so it sees the row as the caller wrote it, before
-- providers_guard_publish fills published_at and
-- providers_guard_verification fills submitted_at.
create or replace function providers_guard_admin_columns()
returns trigger language plpgsql
set search_path = public, pg_temp as $$
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.verification_status is distinct from 'unverified'
       or new.verified_at is not null or new.verified_by is not null
       or new.rejection_reason is not null or new.submitted_at is not null
       or new.is_published or new.published_at is not null then
      raise exception 'a new listing starts unverified and unpublished; verifying it is an administrator''s decision'
        using errcode = 'insufficient_privilege', constraint = 'providers_new_listing_unverified';
    end if;
    return new;
  end if;
  -- An owner clears a rejection's reason when it asks again
  -- (lib/onboarding.ts); nothing else of the decision is theirs.
  if new.verified_at is distinct from old.verified_at
     or new.verified_by is distinct from old.verified_by
     or (new.rejection_reason is distinct from old.rejection_reason and new.rejection_reason is not null) then
    raise exception 'who verified a listing, and when, is an administrator''s to record'
      using errcode = 'insufficient_privilege', constraint = 'providers_verification_record';
  end if;
  return new;
end $$;

create trigger providers_00_guard_admin_columns
  before insert or update on providers
  for each row execute function providers_guard_admin_columns();

-- ---- 2. a manual block names no client --------------------------------
-- bookings_client_required forces a client on every row but a block, and
-- nothing forced the reverse: a parceiro could block a date "for" any
-- profile, which put the row in that person's bookings, answered their
-- name through booking_client_contact(), and let the definer triggers mail
-- them text the parceiro wrote (cancellation, refund attestation).
drop policy bookings_client_insert on bookings;
create policy bookings_client_insert on bookings for insert
  with check (
    (client_id = auth.uid() and status = 'requested' and starts_at > now()
       and not owns_provider(provider_id) and provider_is_public(provider_id))
    or (owns_provider(provider_id) and status = 'blocked' and client_id is null)
    or is_admin()
  );

-- And for everyone, administrators and the server included. NOT VALID: a
-- block written before this file is left as it is; every new row and
-- every update is checked. client_id cannot change on update
-- (bookings_guard_columns).
alter table bookings add constraint bookings_block_has_no_client
  check (status <> 'blocked' or client_id is null) not valid;

-- ---- 3. a review: own completed booking at that business, no reply -----
create or replace function booking_reviewable(p_booking_id uuid, p_provider_id uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select exists (
    select 1 from bookings
     where id = p_booking_id and client_id = auth.uid()
       and provider_id = p_provider_id and status = 'completed'
  );
$$;
comment on function booking_reviewable(uuid, uuid) is
  'Whether the caller may review p_provider_id on p_booking_id: their own booking, at that business, completed.';
revoke all on function booking_reviewable(uuid, uuid) from public, anon, authenticated;
grant execute on function booking_reviewable(uuid, uuid) to authenticated;

-- booking_is_authors and "booking_id IS NOT NULL" stay in the text:
-- scripts/live-migration-status.sh recognises 0066 by the latter.
drop policy reviews_author_insert on reviews;
create policy reviews_author_insert on reviews for insert
  with check (
    author_id = auth.uid()
    and booking_id is not null
    and booking_is_authors(booking_id)
    and booking_reviewable(booking_id, provider_id)
    and not owns_provider(provider_id)
    and provider_reply is null and provider_replied_at is null
    and status = 'published'
  );

-- ---- 4. an offer starts 'submitted' ------------------------------------
-- Both guard triggers run BEFORE UPDATE only, so an offer could be born
-- 'accepted': the «Proposta aceite» price the client never accepted, and
-- quote_offers_one_accepted_per_request then refused every real one.
drop policy quote_offers_supplier_insert on quote_offers;
create policy quote_offers_supplier_insert on quote_offers for insert
  with check (
    owns_provider(provider_id)
    and quote_request_open_and_matches(quote_request_id, provider_id)
    and status = 'submitted'
  );

-- ---- 5. a legal acceptance: timed by the database, own booking only ----
drop policy legal_acceptances_own_insert on legal_acceptances;
create policy legal_acceptances_own_insert on legal_acceptances for insert
  with check (
    profile_id = auth.uid()
    and document_id in (select id from legal_current)
    and (booking_id is null or booking_is_authors(booking_id))
  );

create or replace function legal_acceptances_set_accepted_at()
returns trigger language plpgsql
set search_path = public, pg_temp as $$
begin
  -- The evidence of when a person accepted is the database's clock, never
  -- a value the person sent.
  if acting_as_end_user() then
    new.accepted_at := now();
  end if;
  return new;
end $$;

create trigger legal_acceptances_set_accepted_at
  before insert on legal_acceptances
  for each row execute function legal_acceptances_set_accepted_at();

-- ---- 6. help requests are written by the server ------------------------
-- The form's limit (5 an hour per IP) lived only in the server action,
-- while anon could insert directly and every row mailed every active
-- administrator (a SECURITY DEFINER trigger). lib/support.ts now writes
-- as service_role after the action counted the visitor's IP; a session
-- role writes nothing.
drop policy support_requests_insert on support_requests;
revoke insert on support_requests from anon, authenticated;

-- ---- 7. quote requests: a limit per account ----------------------------
-- Each request mails up to 50 matching parceiros the requester's own
-- text, and nothing limited how many an account posts. 10 an hour and 30
-- a day, counted in rate_limit_hits with the hashing lib/rate-limit.ts
-- uses (buckets quote:account:h and quote:account:d). A refused insert
-- rolls its own count back, so only requests that went through count.
create or replace function quote_request_rate_ok()
returns boolean language plpgsql volatile security definer
set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return true;
  end if;
  return rate_limit_hit('quote:account:h',
           encode(sha256(convert_to('quote:account:h', 'UTF8') || '\x00'::bytea || convert_to(v_uid::text, 'UTF8')), 'hex'),
           10, 3600)
     and rate_limit_hit('quote:account:d',
           encode(sha256(convert_to('quote:account:d', 'UTF8') || '\x00'::bytea || convert_to(v_uid::text, 'UTF8')), 'hex'),
           30, 86400);
end $$;
comment on function quote_request_rate_ok() is
  'Counts one quote request for the caller; false past 10 an hour or 30 a day. Called by quote_requests_rate_limit.';
revoke all on function quote_request_rate_ok() from public, anon, authenticated;
grant execute on function quote_request_rate_ok() to authenticated;

create or replace function quote_requests_rate_limit()
returns trigger language plpgsql
set search_path = public, pg_temp as $$
begin
  if acting_as_end_user() and not is_admin() and not quote_request_rate_ok() then
    raise exception 'too many quote requests from this account; try again later'
      using errcode = 'check_violation', constraint = 'quote_requests_rate_limited';
  end if;
  return new;
end $$;

create trigger quote_requests_rate_limit
  before insert on quote_requests
  for each row execute function quote_requests_rate_limit();

-- ---- 8. newsletter: the visitor chooses neither tokens nor account -----
-- With INSERT on every column, a visitor could sign up someone else's
-- address with a confirmation token of their own choosing, then confirm
-- it without the owner ever seeing the mail, and attach it to another
-- person's profile. Now a session role writes only what the form asks;
-- lib/newsletter.ts sets the token as service_role and mails it.
revoke insert on newsletter_subscribers from anon, authenticated;
grant insert (email, audience, status, interests, source, source_detail, locale)
  on newsletter_subscribers to anon, authenticated;

-- Confirmation tokens at rest become their sha256 (hex, 64 characters);
-- the e11 build hashes what it is handed before looking it up. A token of
-- the previous build is 48 hex characters, so a row is hashed once and
-- only once.
update newsletter_subscribers
   set confirm_token = encode(sha256(convert_to(confirm_token, 'UTF8')), 'hex')
 where confirm_token is not null and char_length(confirm_token) <> 64;

-- ---- 9. events: no visitor writes; an account, its own booking request --
-- events_public_insert was WITH CHECK (true) for anon: anyone could add
-- contact reveals (the §32 leakage numerator) by the thousand. The e11
-- build writes visitors' events as service_role, after the contact route
-- checked origin and rate; the one event an account writes is its booking
-- request, in the booking's own transaction (lib/booking.ts).
drop policy events_public_insert on events;
revoke insert on events from anon;

-- The booking request is the §32 denominator, so it must be as hard to
-- forge as the numerator: the event names its booking (props.booking_id),
-- which must be the account's own request at the business the event
-- names, and a booking has at most one such event. Invoker rights: the
-- account reads its own bookings under RLS, in the booking's transaction.
create or replace function booking_request_event_ok(p_props jsonb, p_provider uuid)
returns boolean language plpgsql stable
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if jsonb_typeof(p_props -> 'booking_id') is distinct from 'string'
     or (p_props ->> 'booking_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  v_id := (p_props ->> 'booking_id')::uuid;
  return exists (
    select 1 from bookings b
     where b.id = v_id
       and b.client_id = auth.uid()
       and b.provider_id = p_provider
       and b.status <> 'blocked');
end $$;
revoke all on function booking_request_event_ok(jsonb, uuid) from public, anon;
grant execute on function booking_request_event_ok(jsonb, uuid) to authenticated;

create unique index events_one_booking_request on events ((props ->> 'booking_id'))
  where name = 'booking_requested' and props ? 'booking_id';

create policy events_own_booking_request on events for insert to authenticated
  with check (name = 'booking_requested'
              and profile_id = auth.uid()
              and booking_request_event_ok(props, provider_id));

-- And the clock is the database's: an account cannot date its event into
-- another day or month of the admin counts.
revoke insert on events from authenticated;
grant insert (name, session_id, profile_id, provider_id, props) on events to authenticated;

-- ---- 10. object keys carry their owner's prefix -------------------------
-- The route handlers checked the prefix; the tables did not. A proof row
-- pointing at another business's identity papers got a signed read URL
-- from GET /api/reservas/comprovativo; a verification row pointing at a
-- foreign key had the object deleted by withdrawDocument(). NOT VALID, as
-- 0032 did for media: every new row is checked, old ones are left.
alter table payment_documents add constraint payment_documents_key_in_booking_prefix
  check (starts_with(external_id, booking_id::text || '/')) not valid;
alter table provider_documents add constraint provider_documents_key_in_provider_prefix
  check (starts_with(external_id, provider_id::text || '/')) not valid;

-- ---- 11. a suspended or erased account writes nothing --------------------
-- Suspension lived in lib/auth.ts alone; nothing in the database read
-- profiles.status, and a suspended person who signed in again could keep
-- writing. A RESTRICTIVE policy is ANDed with every permissive one, so
-- each command authenticated may run on a table now also needs an active
-- account. Reads are untouched (the app shows a suspended person nothing
-- anyway). Not on profiles (the person's own row, and the suspension
-- notice) nor notification_outbox (marking a notice read).
create or replace function account_is_active()
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select not exists (select 1 from profiles where id = auth.uid() and status <> 'active');
$$;
comment on function account_is_active() is
  'False when the calling account is suspended or erased; true without a session. Used by the *_active_account_* policies.';
revoke all on function account_is_active() from public, anon, authenticated;
grant execute on function account_is_active() to authenticated;

do $$
declare
  r record;
  v_cmd text;
  v_rel text;
begin
  for r in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity
       and c.relname not in ('profiles', 'notification_outbox')
     order by c.relname
  loop
    v_rel := format('public.%I', r.relname);
    foreach v_cmd in array array['insert', 'update', 'delete'] loop
      if has_table_privilege('authenticated', v_rel, v_cmd)
         or (v_cmd <> 'delete' and has_any_column_privilege('authenticated', v_rel, v_cmd)) then
        execute format('create policy %I on %s as restrictive for %s to authenticated %s',
          r.relname || '_active_account_' || v_cmd, v_rel, v_cmd,
          case v_cmd
            when 'insert' then 'with check (account_is_active())'
            when 'update' then 'using (account_is_active()) with check (account_is_active())'
            else 'using (account_is_active())'
          end);
      end if;
    end loop;
  end loop;
end $$;

-- ---- 12. administrators on an aal2 session, in the database --------------
-- The second factor was enforced by the app alone, behind
-- ADMIN_REQUIRE_MFA=1; is_admin() never looked. With the flag on, an
-- administrator's aal1 session is an ordinary account to every policy and
-- function that asks is_admin(), whatever the app or a second client does.
-- Off by default so no database locks its administrators out; the owner
-- turns it on (spec/slices/e11-security-pass.md) once every administrator
-- has enrolled. No session role may change it: on, an aal1 administrator
-- is no administrator; off, only the owner's SQL turns it on.
alter table platform_settings
  add column admin_requires_aal2 boolean not null default false;

create or replace function is_admin()
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select coalesce((select role = 'admin' and status = 'active' from profiles where id = auth.uid()), false)
     and (session_aal() = 'aal2'
          or not coalesce((select admin_requires_aal2 from platform_settings limit 1), false));
$$;

-- ---- 13. definer functions answer only what the caller may know ---------
-- resource_is_free: the booked and free dates of any space, unpublished
-- and inactive ones included. Now, for a session role, only of a space
-- that is active at a public business, or that the caller owns or
-- administers; otherwise null (unknown). Triggers and the server (no
-- session role) get the whole answer, as before.
create or replace function resource_is_free(p_resource_id uuid, p_from timestamptz, p_to timestamptz)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select case
    when session_role_is_end_user()
         and not exists (select 1 from resources r
                          where r.id = p_resource_id
                            and ((r.is_active and provider_is_public(r.provider_id))
                                 or owns_provider(r.provider_id) or is_admin()))
      then null
    else not exists (
      select 1
        from bookings b
       where b.resource_id = p_resource_id
         and b.status = any (booking_occupying_statuses())
         and tstzrange(b.starts_at, b.ends_at) && tstzrange(p_from, p_to)
    )
  end;
$$;

-- booking_fulfilment: the model and limit of any business, and an
-- ownership oracle for service ids. Now only of a business the caller may
-- see (public, their own, one they booked or were offered by, or any for
-- an administrator); otherwise 'unknown provider', as bookings_set_shape
-- says for a business the caller cannot see.
create or replace function booking_fulfilment(p_provider uuid, p_service uuid, out model text, out capacity integer)
returns record language plpgsql stable security definer
set search_path = public, pg_temp as $$
begin
  if session_role_is_end_user()
     and not (provider_is_public(p_provider) or owns_provider(p_provider)
              or provider_is_counterparty(p_provider) or is_admin()) then
    raise exception 'unknown provider %', p_provider using errcode = 'foreign_key_violation';
  end if;
  if p_service is null then
    select case p.supplier_type when 'venue' then 'exclusive_slot' else 'capacity_slot' end,
           p.concurrency_limit
      into model, capacity
      from providers p where p.id = p_provider;
    return;
  end if;
  select s.fulfilment_model, coalesce(s.concurrency_limit, p.concurrency_limit)
    into model, capacity
    from services s join providers p on p.id = s.provider_id
   where s.id = p_service and s.provider_id = p_provider;
  if not found then
    raise exception 'service % does not belong to provider %', p_service, p_provider
      using errcode = 'check_violation', constraint = 'bookings_service_provider';
  end if;
end $$;

-- review_display_name: 'First L.' of any profile id. Now only of someone
-- who wrote a published review (or to the author, or an administrator).
create or replace function review_display_name(p_author_id uuid)
returns text language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare
  v_name  text;
  v_parts text[];
begin
  if not (exists (select 1 from reviews where author_id = p_author_id and status = 'published')
          -- coalesce: without a session auth.uid() is null, and a null
          -- here would skip the refusal (not null is null, not true).
          or coalesce(p_author_id = auth.uid(), false) or is_admin()) then
    return 'Cliente NGUEZA';
  end if;
  select full_name into v_name from profiles where id = p_author_id;
  if v_name is null or btrim(v_name) = '' then
    return 'Cliente NGUEZA';
  end if;
  v_parts := regexp_split_to_array(btrim(v_name), '\s+');
  if array_length(v_parts, 1) = 1 then
    return v_parts[1];
  end if;
  return v_parts[1] || ' ' || left(v_parts[array_length(v_parts, 1)], 1) || '.';
end $$;

-- quote_request_open_and_matches: whether any client's request is open
-- and matches a business, to anyone. Now to that business's owner or an
-- administrator (the offer policy and the parceiro's inbox), and to no
-- visitor at all.
create or replace function quote_request_open_and_matches(p_quote_request_id uuid, p_provider_id uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select (not session_role_is_end_user() or owns_provider(p_provider_id) or is_admin())
    and exists (
    select 1 from quote_requests qr, providers p
     where qr.id = p_quote_request_id
       and p.id = p_provider_id
       and qr.status = 'open'
       and qr.expires_at > now()
       and (qr.event_date is null or qr.event_date >= (now() at time zone 'Africa/Luanda')::date)
       and p.is_published and p.verification_status = 'verified'
       and not p.is_demo
       and not content_is_hidden('provider', p.id)
       and provider_serves_zone(p.id, p.location_id, qr.location_id)
       and (
         p.category_id in (select id from category_scope(qr.category_id))
         or exists (
           select 1 from services sv
            where sv.provider_id = p.id and sv.is_active
              and sv.category_id in (select id from category_scope(qr.category_id))
         )
       )
  );
$$;
revoke execute on function quote_request_open_and_matches(uuid, uuid) from public, anon;

-- ---- 14. scheduled and admin jobs are not for visitors --------------------
-- The cron routes run expire_stale_bookings() as service_role; the
-- analytics page calls admin_provider_health() as the administrator
-- (authenticated), which checks is_admin() itself.
revoke execute on function expire_stale_bookings() from public, anon, authenticated;
revoke execute on function admin_provider_health() from public, anon;

-- ---- 15. every SECURITY DEFINER function searches pg_temp last -------------
-- Without pg_temp in search_path, Postgres looks in the session's
-- temporary schema FIRST for tables: a session that could create a temp
-- table named profiles would make is_admin() say true. Last, so nothing
-- here is replaced by a temporary object. Runs at the end of this file,
-- after every function above was (re)created.
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prosecdef
       and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c
                        where c ~ '^search_path=.*pg_temp')
  loop
    execute format('alter function %s set search_path = public, pg_temp', f.sig);
  end loop;
end $$;
