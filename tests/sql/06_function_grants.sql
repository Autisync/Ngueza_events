-- =====================================================================
-- What a visitor may execute.
--
-- A SECURITY DEFINER function runs with its owner's rights, bypassing RLS.
-- Every one that anon can call is part of the public attack surface, so
-- this list is explicit and the build fails when it grows by accident —
-- which is exactly what happened in 0030/0031, where "revoke ... from
-- public" left Supabase's own default grant to anon in place (see 0034).
--
-- Adding a function here is a decision: it must return only what a
-- visitor may know (CLAUDE.md), or check is_admin()/ownership itself.
-- =====================================================================
\set ON_ERROR_STOP on

do $$
declare
  v_unexpected text;
begin
  select string_agg(p.proname, ', ' order by p.proname) into v_unexpected
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosecdef
     and p.prorettype <> 'trigger'::regtype
     and has_function_privilege('anon', p.oid, 'execute')
     and p.proname not in (
       -- RLS helpers: policies call them as the caller, so anon must too.
       'is_admin', 'owns_provider', 'owns_quote_request', 'current_role_name',
       -- The caller's own supplier ids; nothing for a visitor (0057).
       'owned_provider_ids',
       'has_offered_on_quote_request', 'booking_is_authors', 'provider_is_public',
       -- quote_request_open_and_matches: authenticated only since 0081.
       -- Public facts, deliberately: a boolean, or a display name.
       'resource_is_free', 'review_display_name',
       -- admin_provider_health: authenticated only since 0081 (it checks
       -- is_admin() itself and raises otherwise, 0024).
       -- A supplier's street, only to whoever address_visibility allows (0051).
       'provider_address',
       -- RLS helpers of 0066 (slice 58c): whether the public may see a
       -- photograph (a boolean, false alike for hidden, not public and
       -- nonexistent; content_is_hidden() itself is NOT callable), and
       -- whether the caller booked or was offered by a supplier (false
       -- without a session).
       'media_is_public', 'provider_is_counterparty',
       -- A public parceiro's two whole numbers (cancellations, bookings),
       -- and only from the minimum number of bookings (0069, slice 47b).
       'provider_cancellation_rate',
       -- Free days of public spaces, never bookings (0071), and the
       -- bounded version /procurar reads since slice 78 (0083).
       'next_free_days', 'nearest_free_days',
       -- A public parceiro's completed bookings and median hours to
       -- answer, each only from 3 cases (0073, slice 75).
       'provider_trust_facts',
       -- Whether an appointment offering of a public parceiro is free at
       -- a start, its free starts on a day and its free days: a boolean,
       -- instants and dates, never a count, a client, a reason or a note
       -- (0078, slice 59b; tests/sql/78_appointment_bookings.sql).
       'service_is_free', 'service_free_slots', 'service_free_days'
     );

  if v_unexpected is not null then
    raise exception 'FAIL: anon can execute SECURITY DEFINER function(s) not on the allowlist: %', v_unexpected;
  end if;
  raise notice 'PASS: every SECURITY DEFINER function anon can call is on the allowlist';
end $$;

do $$
begin
  if has_function_privilege('anon', 'complete_past_bookings()', 'execute')
     or has_function_privilege('authenticated', 'complete_past_bookings()', 'execute')
     or has_function_privilege('anon', 'expire_stale_quote_requests()', 'execute')
     or has_function_privilege('authenticated', 'expire_stale_quote_requests()', 'execute') then
    raise exception 'FAIL: a scheduled-job function is callable by an end user';
  end if;
  if not has_function_privilege('service_role', 'complete_past_bookings()', 'execute') then
    raise exception 'FAIL: the job can no longer run complete_past_bookings()';
  end if;
  raise notice 'PASS: scheduled-job functions are callable by the job only';
end $$;

-- A home service's address (0079, slice 59c): the parceiro's and
-- administrators' read, never a visitor's; the purge is the job's alone.
do $$
begin
  if has_function_privilege('anon', 'booking_service_address(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'booking_service_address(uuid)', 'execute') then
    raise exception 'FAIL: booking_service_address() is callable by a visitor, or not by a signed-in user';
  end if;
  if has_function_privilege('anon', 'purge_booking_addresses()', 'execute')
     or has_function_privilege('authenticated', 'purge_booking_addresses()', 'execute')
     or not has_function_privilege('service_role', 'purge_booking_addresses()', 'execute') then
    raise exception 'FAIL: purge_booking_addresses() is not the job''s alone';
  end if;
  raise notice 'PASS: a client''s address is read by no visitor, and purged by the job only';
end $$;

do $$
begin
  if has_function_privilege('anon', 'booking_client_contact(uuid)', 'execute') then
    raise exception 'FAIL: a visitor can call booking_client_contact()';
  end if;
  raise notice 'PASS: a client''s contact is not even callable by a visitor';
end $$;

-- Sessions (0059): none of them is a visitor's, and the one that lists any
-- account's sessions without a check is not even a signed-in user's.
do $$
declare v_bad text;
begin
  select string_agg(f, ', ') into v_bad
    from unnest(array['session_check(uuid)', 'my_sessions()', 'end_my_session(uuid)',
                      'end_my_other_sessions(uuid)', 'admin_user_sessions(uuid)',
                      'admin_end_user_sessions(uuid)', 'sessions_of(uuid)',
                      'sweep_ended_sessions()',
                      'session_state(timestamptz, timestamptz, timestamptz, boolean)']) f
   where has_function_privilege('anon', f, 'execute');
  if v_bad is not null then
    raise exception 'FAIL: a visitor can call session function(s): %', v_bad;
  end if;
  if has_function_privilege('authenticated', 'sessions_of(uuid)', 'execute') then
    raise exception 'FAIL: a signed-in user can call sessions_of(), which checks nobody';
  end if;
  if has_function_privilege('authenticated', 'sweep_ended_sessions()', 'execute') then
    raise exception 'FAIL: a signed-in user can run the session sweep, which only the scheduled job may';
  end if;
  raise notice 'PASS: session functions are not callable by a visitor; sessions_of() and the sweep by no end user';
end $$;

-- Administrators' user list, user page and roles (0060): no visitor's.
-- Signed-in users may call them because each checks is_admin() itself
-- (and admin_set_role() an aal2 session); tests/sql/18_admin_users.sql
-- asserts the refusals per role.
do $$
declare v_bad text;
begin
  select string_agg(f, ', ') into v_bad
    from unnest(array['admin_users(text, text, text, timestamptz, uuid, integer)', 'admin_user(uuid)',
                      'admin_set_role(uuid, text)']) f
   where has_function_privilege('anon', f, 'execute');
  if v_bad is not null then
    raise exception 'FAIL: a visitor can call admin user function(s): %', v_bad;
  end if;
  raise notice 'PASS: the admin user functions are not callable by a visitor';
end $$;

do $$
begin
  if has_function_privilege('anon', 'publish_legal_document(text, text, text, timestamptz)', 'execute') then
    raise exception 'FAIL: a visitor can call publish_legal_document()';
  end if;
  if not has_function_privilege('authenticated', 'publish_legal_document(text, text, text, timestamptz)', 'execute') then
    raise exception 'FAIL: an administrator can no longer reach publish_legal_document()';
  end if;
  if (select prosecdef from pg_proc where oid = 'session_aal()'::regprocedure)
     or (select prosecdef from pg_proc where oid = 'legal_placeholders(text)'::regprocedure)
     or (select prosecdef from pg_proc where oid = 'legal_draft_fingerprint(text, text)'::regprocedure)
     or (select prosecdef from pg_proc where oid = 'providers_require_supplier_terms()'::regprocedure) then
    raise exception 'FAIL: a legal helper became SECURITY DEFINER';
  end if;
  raise notice 'PASS: publishing a legal document is not even callable by a visitor (0061)';
end $$;

-- Reports (0063, slice 58): file_report() is a signed-in account's only
-- door and checks the session itself; the visitor path, the purge and the
-- target check are the server's. tests/sql/21_reports.sql asserts each
-- refusal per role.
do $$
declare v_bad text;
begin
  select string_agg(f, ', ') into v_bad
    from unnest(array['file_report(text, uuid, text, text)',
                      'request_report_confirmation(text, text, uuid, text, text, text, integer, text)',
                      'confirm_report(text)', 'purge_report_data(integer)',
                      'report_target_ok(text, uuid, uuid)', 'report_email_key(text)']) f
   where has_function_privilege('anon', f, 'execute');
  if v_bad is not null then
    raise exception 'FAIL: a visitor can call report function(s): %', v_bad;
  end if;
  select string_agg(f, ', ') into v_bad
    from unnest(array['request_report_confirmation(text, text, uuid, text, text, text, integer, text)',
                      'confirm_report(text)', 'purge_report_data(integer)',
                      'report_target_ok(text, uuid, uuid)', 'report_email_key(text)']) f
   where has_function_privilege('authenticated', f, 'execute');
  if v_bad is not null then
    raise exception 'FAIL: a signed-in user can call the server''s report function(s): %', v_bad;
  end if;
  if (select prosecdef from pg_proc where oid = 'report_target_ok(text, uuid, uuid)'::regprocedure) then
    raise exception 'FAIL: report_target_ok() became SECURITY DEFINER';
  end if;
  raise notice 'PASS: no report function is a visitor''s; only file_report() is a signed-in user''s (0063)';
end $$;

-- Hiding reported content (0066, slice 58c): an administrator's decision
-- and restore check is_admin() themselves; the hide itself runs only
-- inside the decision. tests/sql/22_moderation_hide.sql asserts each.
do $$
begin
  if has_function_privilege('anon', 'resolve_report(uuid, text, boolean, text)', 'execute')
     or has_function_privilege('anon', 'restore_content(uuid, text)', 'execute') then
    raise exception 'FAIL: a visitor can call resolve_report() or restore_content()';
  end if;
  if has_function_privilege('anon', 'hide_content(text, uuid, text, uuid, text)', 'execute')
     or has_function_privilege('authenticated', 'hide_content(text, uuid, text, uuid, text)', 'execute') then
    raise exception 'FAIL: a session role can call hide_content() directly';
  end if;
  raise notice 'PASS: deciding and restoring are not a visitor''s; hiding runs only inside a decision (0066)';
end $$;
