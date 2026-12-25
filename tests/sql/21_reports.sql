-- =====================================================================
-- Reports (0063, slice 58), per role.
--
--   * nobody inserts into reports directly: not a visitor, not a
--     signed-in account, and so nobody can put another account's name on
--     a report;
--   * file_report() is the account's only door: it takes the reporter
--     from the session, refuses an unverified email, refuses what the
--     caller may not report, and answers 'duplicate' for a second open
--     report of the same target;
--   * file_report() holds the per-account limit itself (a signed-in
--     user can call it directly): the sixth call in an hour is 'limited',
--     and so is the 21st in a day; it counts a CRLF line break once;
--   * a user cannot rewrite their own profiles.email, which is how an
--     account reporter is named to the administrator;
--   * after an account's report is resolved it may report the target again;
--   * a booking is reportable only by its client and its supplier;
--   * a supplier never reads reports about them, nor who made them;
--   * report_confirmations is closed to visitors and users; the visitor
--     functions and the purge run as service_role only;
--   * the visitor path: pending, confirmed (twice harmless), duplicate,
--     expired, unknown, gone; a duplicate is 'pending' to whoever types
--     the address and 'duplicate' only to whoever opens the link; +tags
--     and Gmail dots are one mailbox; only bare addresses are stored;
--   * mails sent per IP (0064, slice 58b): 3 an hour, 10 a day, only a
--     call that mails counts, keyed as lib/rate-limit.ts keys it, a missing
--     IP shares the key 'unknown', and the answer stays 'pending';
--   * rows from before 0063 are marked reporter_verified = false, do not
--     count as the account's open report, and an over-long legacy detail
--     does not stop a report being resolved;
--   * the retention sweep.
--
-- Seedless, as the real roles, one transaction rolled back (now() is
-- fixed throughout).
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91580000-0000-0000-0000-000000000001', 'verificado@g58.ao',    'client');
select tests_user('91580000-0000-0000-0000-000000000002', 'por-confirmar@g58.ao', 'client');
select tests_user('91580000-0000-0000-0000-000000000003', 'outro@g58.ao',         'client');
select tests_user('91580000-0000-0000-0000-000000000004', 'dona@g58.ao',          'provider');
select tests_user('91580000-0000-0000-0000-000000000005', 'oculto@g58.ao',        'provider');
select tests_user('91580000-0000-0000-0000-000000000009', 'admin@g58.ao',         'admin');
update profiles set email_verified = false where id = '91580000-0000-0000-0000-000000000002';

do $$
declare
  v_pub uuid := tests_provider('91580000-0000-0000-0000-000000000004', 'venue', 'g58');
  v_hid uuid := tests_provider('91580000-0000-0000-0000-000000000005', 'venue', 'g58h', false);
  v_booking uuid; v_review uuid; v_hidden_review uuid; v_media uuid; v_hidden_media uuid;
begin
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  select v_pub, '91580000-0000-0000-0000-000000000001', r.id, 'completed',
         now() - interval '10 days', now() - interval '9 days'
    from resources r where r.provider_id = v_pub
  returning id into v_booking;
  insert into reviews (provider_id, author_id, booking_id, rating_overall, comment)
  values (v_pub, '91580000-0000-0000-0000-000000000001', v_booking, 4, 'Bom salão')
  returning id into v_review;
  insert into reviews (provider_id, author_id, rating_overall, comment, status)
  values (v_pub, '91580000-0000-0000-0000-000000000003', 1, 'Escondida', 'hidden')
  returning id into v_hidden_review;
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/g58-foto') returning id into v_media;
  insert into media (provider_id, kind, external_id) values (v_hid, 'image', v_hid::text || '/g58h-foto') returning id into v_hidden_media;

  perform set_config('tests.g58_pub', v_pub::text, false);
  perform set_config('tests.g58_hid', v_hid::text, false);
  perform set_config('tests.g58_booking', v_booking::text, false);
  perform set_config('tests.g58_review', v_review::text, false);
  perform set_config('tests.g58_hidden_review', v_hidden_review::text, false);
  perform set_config('tests.g58_media', v_media::text, false);
  perform set_config('tests.g58_hidden_media', v_hidden_media::text, false);
end $$;

-- ---- 1. grants --------------------------------------------------------------
do $$
declare v_bad text;
begin
  if has_table_privilege('anon', 'reports', 'INSERT') or has_table_privilege('authenticated', 'reports', 'INSERT')
     or has_any_column_privilege('anon', 'reports', 'INSERT') or has_any_column_privilege('authenticated', 'reports', 'INSERT') then
    raise exception 'FAIL: a session role still holds INSERT on reports';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'reports' and cmd in ('INSERT', 'ALL')) then
    raise exception 'FAIL: reports still has an insert policy';
  end if;

  select string_agg(r || ':' || p, ', ') into v_bad
    from unnest(array['anon', 'authenticated']) r
   cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
   where has_table_privilege(r, 'report_confirmations', p);
  if v_bad is not null then
    raise exception 'FAIL: report_confirmations is open to session roles: %', v_bad;
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'report_confirmations') then
    raise exception 'FAIL: report_confirmations has a policy; it is service_role only';
  end if;

  if has_function_privilege('anon', 'file_report(text, uuid, text, text)', 'execute') then
    raise exception 'FAIL: a visitor can call file_report()';
  end if;
  if not has_function_privilege('authenticated', 'file_report(text, uuid, text, text)', 'execute') then
    raise exception 'FAIL: a signed-in account cannot call file_report()';
  end if;
  select string_agg(r || ':' || f, ', ') into v_bad
    from unnest(array['anon', 'authenticated']) r
   cross join unnest(array['request_report_confirmation(text, text, uuid, text, text, text, integer, text)',
                           'confirm_report(text)', 'purge_report_data(integer)',
                           'report_target_ok(text, uuid, uuid)', 'report_email_key(text)']) f
   where has_function_privilege(r, f, 'execute');
  if v_bad is not null then
    raise exception 'FAIL: session roles can call service-only report functions: %', v_bad;
  end if;
  if not (has_function_privilege('service_role', 'request_report_confirmation(text, text, uuid, text, text, text, integer, text)', 'execute')
          and has_function_privilege('service_role', 'confirm_report(text)', 'execute')
          and has_function_privilege('service_role', 'purge_report_data(integer)', 'execute')) then
    raise exception 'FAIL: the server lost a report function';
  end if;
  raise notice 'PASS: no direct insert into reports; the pending table and visitor functions are service_role only';
end $$;

-- ---- 2. nobody inserts directly, nobody spoofs a reporter --------------------
set local role anon;
select tests_logout();
do $$
begin
  begin
    insert into reports (reporter_id, target_type, target_id, reason)
    values ('91580000-0000-0000-0000-000000000003', 'provider', current_setting('tests.g58_pub')::uuid, 'fake_listing');
    raise exception 'FAIL: a visitor inserted a report in someone else''s name';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into reports (target_type, target_id, reason)
    values ('provider', current_setting('tests.g58_pub')::uuid, 'fake_listing');
    raise exception 'FAIL: a visitor inserted an anonymous report directly';
  exception when insufficient_privilege then null;
  end;
  begin
    perform file_report('provider', current_setting('tests.g58_pub')::uuid, 'fake_listing', null);
    raise exception 'FAIL: a visitor called file_report()';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from report_confirmations;
    raise exception 'FAIL: a visitor read report_confirmations';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into report_confirmations (token_hash, email, target_type, target_id, reason, expires_at)
    values (repeat('a', 64), 'v@g58.ao', 'provider', current_setting('tests.g58_pub')::uuid, 'other', now() + interval '1 hour');
    raise exception 'FAIL: a visitor wrote report_confirmations';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from reports) <> 0 then
    raise exception 'FAIL: a visitor reads reports';
  end if;
  raise notice 'PASS: a visitor cannot insert a report, call file_report(), or touch the pending table';
end $$;
reset role;

set local role authenticated;
select tests_login_as('91580000-0000-0000-0000-000000000001');
do $$
begin
  begin
    insert into reports (reporter_id, target_type, target_id, reason)
    values ('91580000-0000-0000-0000-000000000003', 'provider', current_setting('tests.g58_pub')::uuid, 'fake_listing');
    raise exception 'FAIL: an account inserted a report in another account''s name';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into reports (reporter_id, target_type, target_id, reason)
    values (auth.uid(), 'provider', current_setting('tests.g58_pub')::uuid, 'fake_listing');
    raise exception 'FAIL: an account inserted a report directly';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from report_confirmations;
    raise exception 'FAIL: an account read report_confirmations';
  exception when insufficient_privilege then null;
  end;
  begin
    perform confirm_report(repeat('a', 64));
    raise exception 'FAIL: an account called confirm_report()';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a signed-in account cannot insert a report, spoof reporter_id, or reach the visitor path';
end $$;

-- The admin queue names an account reporter by profiles.email, so a user
-- who could rewrite it would choose who they appear to be.
do $$
declare v_n integer;
begin
  begin
    update profiles set email = 'presidente@ngueza.co.ao' where id = auth.uid();
    raise exception 'FAIL: a user rewrote their own profiles.email';
  exception when insufficient_privilege then null;
  end;
  update profiles set full_name = 'Verificado G58' where id = auth.uid();
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'FAIL: a user can no longer edit their own name'; end if;
  if (select email::text from profiles where id = auth.uid()) <> 'verificado@g58.ao' then
    raise exception 'FAIL: the profile email changed';
  end if;
  raise notice 'PASS: a user cannot rewrite their own profiles.email (and still edits their name)';
end $$;

-- ---- 3. file_report() ------------------------------------------------------------
do $$
declare v_out text; v_row reports%rowtype;
begin
  v_out := file_report('provider', current_setting('tests.g58_pub')::uuid, 'fake_listing', '  Não existe.  ');
  if v_out <> 'filed' then raise exception 'FAIL: a verified account''s report: %', v_out; end if;
  select * into v_row from reports where target_id = current_setting('tests.g58_pub')::uuid;
  if v_row.reporter_id is distinct from auth.uid() or v_row.reporter_email is not null
     or v_row.detail <> 'Não existe.' or v_row.status <> 'open' or not v_row.reporter_verified then
    raise exception 'FAIL: the report was not filed as the caller (reporter %, email %, detail %)',
      v_row.reporter_id, v_row.reporter_email, v_row.detail;
  end if;

  v_out := file_report('provider', current_setting('tests.g58_pub')::uuid, 'wrong_info', null);
  if v_out <> 'duplicate' then raise exception 'FAIL: a second open report of the same target: %', v_out; end if;
  if (select count(*) from reports where target_id = current_setting('tests.g58_pub')::uuid) <> 1 then
    raise exception 'FAIL: a duplicate open report was written';
  end if;

  if file_report('review', current_setting('tests.g58_review')::uuid, 'fake_review', null) <> 'filed'
     or file_report('media', current_setting('tests.g58_media')::uuid, 'misleading_photos', null) <> 'filed'
     or file_report('booking', current_setting('tests.g58_booking')::uuid, 'no_show', null) <> 'filed' then
    raise exception 'FAIL: a verified account could not report a review, a photo, or its own booking';
  end if;
  raise notice 'PASS: a verified account reports as itself; a second open report of the same target is a duplicate, not a row';
end $$;

-- What the caller may not report, and malformed input: each refused, by name.
do $$
declare
  v_case record; v_c text;
begin
  for v_case in
    select * from (values
      ('hidden supplier',       'provider', current_setting('tests.g58_hid'),           'fake_listing', null::text, 'report_target_invalid'),
      ('hidden review',         'review',   current_setting('tests.g58_hidden_review'), 'fake_review',  null, 'report_target_invalid'),
      ('hidden supplier photo', 'media',    current_setting('tests.g58_hidden_media'),  'offensive',    null, 'report_target_invalid'),
      ('nothing at all',        'provider', gen_random_uuid()::text,                    'fake_listing', null, 'report_target_invalid'),
      ('a supplier as a review','review',   current_setting('tests.g58_pub'),           'fake_review',  null, 'report_target_invalid'),
      ('unknown target type',   'profile',  current_setting('tests.g58_pub'),           'other',        null, 'report_target_invalid'),
      ('unknown reason',        'provider', current_setting('tests.g58_pub'),           'boring',       null, 'report_reason_invalid'),
      ('detail too long',       'review',   current_setting('tests.g58_review'),        'offensive',    repeat('x', 1001), 'report_detail_too_long')
    ) as t(label, target_type, target_id, reason, detail, expected)
  loop
    begin
      perform file_report(v_case.target_type, v_case.target_id::uuid, v_case.reason, v_case.detail);
      raise exception 'FAIL: % was accepted', v_case.label;
    exception when check_violation then
      get stacked diagnostics v_c = constraint_name;
      if v_c is distinct from v_case.expected then
        raise exception 'FAIL: % refused as % (expected %)', v_case.label, v_c, v_case.expected;
      end if;
    end;
  end loop;
  raise notice 'PASS: hidden or unknown targets, unknown reasons and over-long detail are refused by name';
end $$;

-- An account whose email is not confirmed is refused by name.
select tests_login_as('91580000-0000-0000-0000-000000000002');
do $$
declare v_c text;
begin
  begin
    perform file_report('provider', current_setting('tests.g58_pub')::uuid, 'fake_listing', null);
    raise exception 'FAIL: an unverified account filed a report';
  exception when insufficient_privilege then
    get stacked diagnostics v_c = constraint_name;
    if v_c is distinct from 'report_needs_verified_email' then
      raise exception 'FAIL: an unverified account refused as % (expected report_needs_verified_email)', v_c;
    end if;
  end;
  raise notice 'PASS: an account whose email is not confirmed is refused (report_needs_verified_email)';
end $$;

-- A booking: its client (above) and its supplier, nobody else.
select tests_login_as('91580000-0000-0000-0000-000000000003');
do $$
declare v_c text;
begin
  begin
    perform file_report('booking', current_setting('tests.g58_booking')::uuid, 'no_show', null);
    raise exception 'FAIL: a stranger reported someone else''s booking';
  exception when check_violation then
    get stacked diagnostics v_c = constraint_name;
    if v_c is distinct from 'report_target_invalid' then raise exception 'FAIL: refused as %', v_c; end if;
  end;
  if (select count(*) from reports) <> 0 then
    raise exception 'FAIL: an account reads reports it did not make';
  end if;
  raise notice 'PASS: a booking cannot be reported by someone who is not a party to it';
end $$;

select tests_login_as('91580000-0000-0000-0000-000000000004');
do $$
begin
  if file_report('booking', current_setting('tests.g58_booking')::uuid, 'no_show', 'O cliente não apareceu.') <> 'filed' then
    raise exception 'FAIL: the supplier could not report its own booking';
  end if;
  -- ---- 4. the supplier never sees reports about them ----
  if exists (select 1 from reports where reporter_id is distinct from auth.uid()) then
    raise exception 'FAIL: the supplier reads reports about them (and who made them)';
  end if;
  if (select count(*) from reports) <> 1 then
    raise exception 'FAIL: the supplier should read exactly their own one report';
  end if;
  raise notice 'PASS: a supplier reports its own booking, and reads no report about its listing, review, photo or booking';
end $$;

select tests_login_as('91580000-0000-0000-0000-000000000001');
do $$
begin
  if (select count(*) from reports) <> 4 or exists (select 1 from reports where reporter_id <> auth.uid()) then
    raise exception 'FAIL: a reporter reads exactly their own reports';
  end if;
  raise notice 'PASS: a reporter reads only their own reports';
end $$;

select tests_login_as('91580000-0000-0000-0000-000000000009');
do $$
begin
  if (select count(*) from reports) <> 5 then
    raise exception 'FAIL: an administrator reads every report (got %)', (select count(*) from reports);
  end if;
  raise notice 'PASS: an administrator reads every report';
end $$;
reset role;

-- ---- 5. the visitor path (service_role) -------------------------------------
set local role service_role;
select tests_logout();
do $$
declare v_out text; v_row reports%rowtype; v_c text;
begin
  -- pending, then confirmed, then confirmed again (harmless)
  select outcome into v_out
    from request_report_confirmation('Visitante@G58.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                                     'fake_listing', 'Fotos de outro salão.', repeat('1', 64), 24);
  if v_out <> 'pending' then raise exception 'FAIL: a visitor report was not held: %', v_out; end if;
  if (select count(*) from reports where reporter_email is not null) <> 0 then
    raise exception 'FAIL: a pending visitor report reached the queue before confirmation';
  end if;
  if (select email::text from report_confirmations where token_hash = repeat('1', 64)) <> 'visitante@g58.ao'
     or (select expires_at - created_at from report_confirmations where token_hash = repeat('1', 64)) <> interval '24 hours' then
    raise exception 'FAIL: the pending row does not hold the lower-cased email and a 24-hour link';
  end if;

  if confirm_report(repeat('1', 64)) <> 'confirmed' then raise exception 'FAIL: the link did not confirm'; end if;
  select * into v_row from reports where reporter_email = 'visitante@g58.ao';
  if v_row.reporter_id is not null or v_row.reason <> 'fake_listing' or v_row.status <> 'open' then
    raise exception 'FAIL: the confirmed report is not the visitor''s';
  end if;
  if confirm_report(repeat('1', 64)) <> 'confirmed' then raise exception 'FAIL: a second confirmation is not harmless'; end if;
  if (select count(*) from reports where reporter_email = 'visitante@g58.ao') <> 1 then
    raise exception 'FAIL: a second confirmation filed a second report';
  end if;

  if not v_row.reporter_verified then
    raise exception 'FAIL: a confirmed visitor report is not marked reporter_verified';
  end if;

  -- The same email (any case) with the report still open: the answer to
  -- whoever typed it is the same as for a fresh address ('pending'), so the
  -- form cannot tell a supplier which of its clients reported it. Only the
  -- link says 'duplicate', and says it again on a second press.
  if (select row(outcome, send_mail)::text
        from request_report_confirmation('VISITANTE@g58.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                                         'other', null, repeat('2', 64), 24, '10.58.0.1'))
     is distinct from
     (select row(outcome, send_mail)::text
        from request_report_confirmation('nunca@g58.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                                         'other', null, repeat('a', 64), 24, '10.58.0.2')) then
    raise exception 'FAIL: the form answers an address that already reported differently from a fresh one';
  end if;
  if confirm_report(repeat('2', 64)) <> 'duplicate' or confirm_report(repeat('2', 64)) <> 'duplicate' then
    raise exception 'FAIL: the link of a duplicate does not say duplicate (twice)';
  end if;
  if (select count(*) from reports where reporter_email = 'visitante@g58.ao') <> 1 then
    raise exception 'FAIL: a duplicate visitor report was filed';
  end if;

  -- +tags and Gmail dots are one mailbox: the second spelling is a duplicate.
  perform request_report_confirmation('Ana.Maria@gmail.com', 'media', current_setting('tests.g58_media')::uuid, 'offensive', null, repeat('b', 64), 24);
  perform request_report_confirmation('anamaria+g58@googlemail.com', 'media', current_setting('tests.g58_media')::uuid, 'offensive', null, repeat('c', 64), 24);
  perform request_report_confirmation('ana.maria+g58@exemplo.ao', 'media', current_setting('tests.g58_media')::uuid, 'offensive', null, repeat('d', 64), 24);
  perform request_report_confirmation('anamaria@exemplo.ao', 'media', current_setting('tests.g58_media')::uuid, 'offensive', null, repeat('e', 64), 24);
  if confirm_report(repeat('b', 64)) <> 'confirmed' or confirm_report(repeat('c', 64)) <> 'duplicate'
     or confirm_report(repeat('d', 64)) <> 'confirmed' or confirm_report(repeat('e', 64)) <> 'confirmed' then
    raise exception 'FAIL: variants of one mailbox are not one reporter (dots matter outside Gmail)';
  end if;

  -- The mailbox allowance (3 an hour, REPORT_RULES.mailboxPerHour), however
  -- the address is spelt: past it the answer is still 'pending' and the
  -- report is still held (the same work, so the same time), but send_mail
  -- is false and the server mails nothing. Each from an IP of its own, so
  -- only the mailbox's allowance is in play (the IP's is section 5b).
  select string_agg(r.outcome || '/' || r.send_mail, ' ' order by e.n) into v_c
    from unnest(array['limite@g58.ao', 'LIMITE+1@g58.ao', 'limite+2@g58.ao', 'Limite+3@G58.ao'])
         with ordinality e(addr, n)
   cross join lateral request_report_confirmation(e.addr, 'provider', current_setting('tests.g58_pub')::uuid,
                                                  'other', null, md5('limite' || e.n) || md5('g58' || e.n), 24,
                                                  '10.58.1.' || e.n) r;
  if v_c <> 'pending/true pending/true pending/true pending/false' then
    raise exception 'FAIL: the mailbox allowance is not 3 an hour across spellings, or it shows: %', v_c;
  end if;
  if (select count(*) from report_confirmations where email like 'limite%@g58.ao') <> 4 then
    raise exception 'FAIL: a report past the mailbox allowance was not held like the others';
  end if;

  -- Only a bare address is stored: a display name, comment or list would
  -- reach a different mailbox than the one counted.
  for v_out in select unnest(array['x<visitante@g58.ao>', '(c)visitante@g58.ao', 'a,visitante@g58.ao', 'a b@g58.ao']) loop
    begin
      perform request_report_confirmation(v_out, 'provider', current_setting('tests.g58_pub')::uuid,
                                          'other', null, repeat('5', 64), 24);
      raise exception 'FAIL: % was held as an email', v_out;
    exception when check_violation then null;
    end;
  end loop;

  -- A line break counts once, however the browser sent it.
  perform request_report_confirmation('crlf@g58.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                                      'other', repeat(E'x\r\n', 400), repeat('9', 64), 24);
  if (select detail from report_confirmations where token_hash = repeat('9', 64)) <> repeat(E'x\n', 400) then
    raise exception 'FAIL: CRLF line breaks were not stored as one character each';
  end if;

  -- two pending for one target, both confirmed: the second is a duplicate
  perform request_report_confirmation('dupla@g58.ao', 'review', current_setting('tests.g58_review')::uuid, 'fake_review', null, repeat('3', 64), 24);
  perform request_report_confirmation('dupla@g58.ao', 'review', current_setting('tests.g58_review')::uuid, 'offensive', null, repeat('4', 64), 24);
  if confirm_report(repeat('3', 64)) <> 'confirmed' or confirm_report(repeat('4', 64)) <> 'duplicate' then
    raise exception 'FAIL: two pending reports of one target by one email made two open reports';
  end if;

  -- a visitor cannot report a booking, nor anything hidden
  for v_out in select unnest(array['booking', 'provider']) loop
    begin
      perform request_report_confirmation('v@g58.ao', v_out,
        case v_out when 'booking' then current_setting('tests.g58_booking') else current_setting('tests.g58_hid') end::uuid,
        'other', null, repeat('5', 64), 24);
      raise exception 'FAIL: a visitor report of a % (booking, or hidden) was held', v_out;
    exception when check_violation then
      get stacked diagnostics v_c = constraint_name;
      if v_c is distinct from 'report_target_invalid' then raise exception 'FAIL: refused as %', v_c; end if;
    end;
  end loop;

  -- unknown and expired links
  if confirm_report(repeat('f', 64)) <> 'unknown' then raise exception 'FAIL: an unknown token is not unknown'; end if;
  raise notice 'PASS: a visitor report waits for its email, confirms once (twice harmless), and duplicates, bookings and hidden targets are refused; past its mailbox allowance it is held, answered pending, and not mailed';
end $$;
reset role;

-- ---- 5b. mails sent per IP (0064, slice 58b) ------------------------------
-- request_report_confirmation() holds a second allowance next to the
-- mailbox's: 3 mails SENT an hour, 10 a day, per IP (REPORT_RULES
-- .mailPerIpHour / mailPerIpDay; buckets report:mailip:h / :d, keys hashed
-- as lib/rate-limit.ts rateLimitKey). Only a call answering send_mail =
-- true counts; the answer is 'pending' whatever happens; a missing IP is
-- the shared key 'unknown', not a free pass.
create or replace function pg_temp.mailip(p_bucket text, p_ip text) returns integer
language sql as $$
  select coalesce((select hits from rate_limit_hits
                    where bucket = p_bucket
                      and key = encode(sha256(convert_to(p_bucket, 'UTF8') || '\x00'::bytea
                                              || convert_to(p_ip, 'UTF8')), 'hex')
                      and window_start = to_timestamp(floor(extract(epoch from now())
                                           / case p_bucket when 'report:mailip:h' then 3600 else 86400 end)
                                           * case p_bucket when 'report:mailip:h' then 3600 else 86400 end)), -1)
$$;
set local role service_role;
do $$
declare v_c text; v_n integer;
begin
  -- Only one function by that name: the 7-argument one is gone, and a call
  -- with 7 arguments (the build deployed before 0064) still resolves.
  if (select count(*) from pg_proc where proname = 'request_report_confirmation') <> 1 then
    raise exception 'FAIL: more than one request_report_confirmation() exists';
  end if;

  -- One IP, five fresh mailboxes: three mails, then none, and the answer
  -- never changes. Only the three sent are counted.
  select string_agg(r.outcome || '/' || r.send_mail, ' ' order by e.n) into v_c
    from generate_series(1, 5) e(n)
   cross join lateral request_report_confirmation('ip' || e.n || '@g58b.ao', 'provider',
                current_setting('tests.g58_pub')::uuid, 'other', null, md5('g58b-ip' || e.n) || md5('x' || e.n), 24,
                '41.58.0.1') r;
  if v_c <> 'pending/true pending/true pending/true pending/false pending/false' then
    raise exception 'FAIL: one IP is not limited to 3 mails an hour, or the limit shows: %', v_c;
  end if;
  if pg_temp.mailip('report:mailip:h', '41.58.0.1') <> 3 or pg_temp.mailip('report:mailip:d', '41.58.0.1') <> 3 then
    raise exception 'FAIL: the IP''s windows hold %/% instead of the 3 mails sent',
      pg_temp.mailip('report:mailip:h', '41.58.0.1'), pg_temp.mailip('report:mailip:d', '41.58.0.1');
  end if;
  if (select count(*) from report_confirmations where email like 'ip_@g58b.ao') <> 5 then
    raise exception 'FAIL: a report past the IP''s allowance was not held like the others';
  end if;

  -- The key is the trimmed, lower-cased IP: spelt differently, one IP.
  if (select send_mail from request_report_confirmation('ip6@g58b.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                                'other', null, repeat('b1', 32), 24, '  41.58.0.1 ')) then
    raise exception 'FAIL: whitespace around the IP gives it a fresh allowance';
  end if;
  perform request_report_confirmation('v6a@g58b.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                                      'other', null, repeat('b2', 32), 24, 'FE80::58');
  if pg_temp.mailip('report:mailip:h', 'fe80::58') <> 1 then
    raise exception 'FAIL: an IPv6 address is not keyed lower-cased, as lib/rate-limit.ts keys it';
  end if;

  -- An attempt that mails nothing costs its IP nothing: a spent mailbox
  -- (the 'limite' one above, 4 tries this hour) from a fresh IP.
  select row(outcome, send_mail)::text into v_c
    from request_report_confirmation('limite@g58.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                                     'other', null, repeat('b3', 32), 24, '41.58.0.2');
  if v_c <> '(pending,f)' then raise exception 'FAIL: a spent mailbox was mailed, or answered differently: %', v_c; end if;
  if pg_temp.mailip('report:mailip:h', '41.58.0.2') <> 0 or pg_temp.mailip('report:mailip:d', '41.58.0.2') <> 0 then
    raise exception 'FAIL: an attempt that sent nothing was counted against its IP';
  end if;
  select string_agg(r.send_mail::text, ' ' order by e.n) into v_c
    from generate_series(1, 3) e(n)
   cross join lateral request_report_confirmation('fresca' || e.n || '@g58b.ao', 'provider',
                current_setting('tests.g58_pub')::uuid, 'other', null, md5('g58b-fr' || e.n) || md5('y' || e.n), 24,
                '41.58.0.2') r;
  if v_c <> 'true true true' then
    raise exception 'FAIL: after an unsent attempt the IP did not still have 3 mails: %', v_c;
  end if;

  -- The day's allowance (10): a full day refuses, and the hour is not
  -- charged for a mail that did not go.
  insert into rate_limit_hits (bucket, key, window_start, hits)
  values ('report:mailip:d',
          encode(sha256(convert_to('report:mailip:d', 'UTF8') || '\x00'::bytea || convert_to('41.58.0.3', 'UTF8')), 'hex'),
          to_timestamp(floor(extract(epoch from now()) / 86400) * 86400), 9);
  if not (select send_mail from request_report_confirmation('dia1@g58b.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                                    'other', null, repeat('b4', 32), 24, '41.58.0.3')) then
    raise exception 'FAIL: the 10th mail of the day was refused';
  end if;
  if (select send_mail from request_report_confirmation('dia2@g58b.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                                'other', null, repeat('b5', 32), 24, '41.58.0.3')) then
    raise exception 'FAIL: an IP was mailed an 11th time in a day';
  end if;
  if pg_temp.mailip('report:mailip:h', '41.58.0.3') <> 1 or pg_temp.mailip('report:mailip:d', '41.58.0.3') <> 10 then
    raise exception 'FAIL: a refused day charged the hour, or the day went past 10: %/%',
      pg_temp.mailip('report:mailip:h', '41.58.0.3'), pg_temp.mailip('report:mailip:d', '41.58.0.3');
  end if;

  -- No IP is not a free pass: null, blank, and the 7-argument call all
  -- share one allowance, keyed 'unknown'.
  delete from rate_limit_hits where key in (
    encode(sha256(convert_to('report:mailip:h', 'UTF8') || '\x00'::bytea || convert_to('unknown', 'UTF8')), 'hex'),
    encode(sha256(convert_to('report:mailip:d', 'UTF8') || '\x00'::bytea || convert_to('unknown', 'UTF8')), 'hex'));
  select concat_ws(' ',
    (select send_mail from request_report_confirmation('sem1@g58b.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                             'other', null, repeat('c1', 32), 24, null)),
    (select send_mail from request_report_confirmation('sem2@g58b.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                             'other', null, repeat('c2', 32), 24, '')),
    (select send_mail from request_report_confirmation('sem3@g58b.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                             'other', null, repeat('c3', 32), 24)),
    (select send_mail from request_report_confirmation('sem4@g58b.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                             'other', null, repeat('c4', 32), 24, '   '))) into v_c;
  if v_c <> 't t t f' then
    raise exception 'FAIL: requests without an IP do not share one allowance of 3: %', v_c;
  end if;
  if pg_temp.mailip('report:mailip:h', 'unknown') <> 3 then
    raise exception 'FAIL: requests without an IP are not counted under unknown';
  end if;

  -- Refusals are checked before anything is counted, the IP included.
  begin
    perform request_report_confirmation('nada@g58b.ao', 'provider', current_setting('tests.g58_hid')::uuid,
                                        'other', null, repeat('c5', 32), 24, '41.58.0.4');
    raise exception 'FAIL: a hidden target was held';
  exception when check_violation then null;
  end;
  if pg_temp.mailip('report:mailip:h', '41.58.0.4') <> -1 then
    raise exception 'FAIL: a refused report touched its IP''s allowance';
  end if;
  raise notice 'PASS: mails sent per IP: 3 an hour, 10 a day, only sent mails count, keyed as the server keys it, no IP shares one allowance, and the answer is pending throughout';
end $$;
reset role;

-- An expired link, and a target that went away before the click.
insert into report_confirmations (token_hash, email, target_type, target_id, reason, created_at, expires_at)
values (repeat('6', 64), 'tarde@g58.ao', 'provider', current_setting('tests.g58_pub')::uuid, 'other',
        now() - interval '25 hours', now() - interval '1 hour');
insert into report_confirmations (token_hash, email, target_type, target_id, reason, expires_at)
values (repeat('7', 64), 'foto@g58.ao', 'media', current_setting('tests.g58_media')::uuid, 'offensive',
        now() + interval '24 hours');
delete from reports where target_type = 'media';
delete from media where id = current_setting('tests.g58_media')::uuid;
set local role service_role;
do $$
begin
  if confirm_report(repeat('6', 64)) <> 'expired' then raise exception 'FAIL: an expired link did not read expired'; end if;
  if confirm_report(repeat('7', 64)) <> 'gone' then raise exception 'FAIL: a link to a deleted photo did not read gone'; end if;
  if exists (select 1 from reports where reporter_email in ('tarde@g58.ao', 'foto@g58.ao')) then
    raise exception 'FAIL: an expired or gone link filed a report';
  end if;
  raise notice 'PASS: an expired link and a link to something since removed file nothing, and say which';
end $$;
reset role;

-- ---- 6. the queue still works for an administrator ---------------------------
set local role authenticated;
select tests_login_as('91580000-0000-0000-0000-000000000009');
do $$
declare v_id uuid;
begin
  -- Through resolve_report(), the only way since 0082 (no direct UPDATE).
  -- STRICT: exactly one open report of each kind, as the old row_count = 1.
  begin
    select id into strict v_id from reports where reporter_email = 'visitante@g58.ao' and status in ('open', 'reviewing');
  exception when no_data_found or too_many_rows then
    raise exception 'FAIL: expected exactly one open visitor report (%)', sqlerrm;
  end;
  if resolve_report(v_id, 'dismissed', null, 'g58') <> 'dismissed' then
    raise exception 'FAIL: an administrator could not resolve a visitor report';
  end if;
  begin
    select id into strict v_id from reports
     where reporter_id = '91580000-0000-0000-0000-000000000001' and target_type = 'provider' and status = 'open';
  exception when no_data_found or too_many_rows then
    raise exception 'FAIL: expected exactly one open account report (%)', sqlerrm;
  end;
  if resolve_report(v_id, 'dismissed', null, 'g58') <> 'dismissed' then
    raise exception 'FAIL: an administrator could not resolve an account report';
  end if;
  raise notice 'PASS: an administrator resolves a visitor report and an account report as before';
end $$;
reset role;

-- Once resolved, the same account may report the same thing again (its
-- earlier calls this hour are forgotten first: the limit is tested below).
delete from rate_limit_hits where bucket like 'report:%';
set local role authenticated;
select tests_login_as('91580000-0000-0000-0000-000000000001');
do $$
begin
  if file_report('provider', current_setting('tests.g58_pub')::uuid, 'wrong_info', null) <> 'filed' then
    raise exception 'FAIL: a resolved account report still blocks a new one';
  end if;
  raise notice 'PASS: only an OPEN report blocks an account from reporting the target again';
end $$;

-- The account limit lives in file_report(), so calling it directly (as
-- PostgREST lets any signed-in user) gains nothing: 5 an hour, then
-- 'limited', duplicates counted.
select tests_login_as('91580000-0000-0000-0000-000000000003');
do $$
declare v_out text; i integer;
begin
  for i in 1..5 loop
    v_out := file_report('review', current_setting('tests.g58_review')::uuid, 'fake_review', null);
    if v_out not in ('filed', 'duplicate') then raise exception 'FAIL: call % of 5 refused: %', i, v_out; end if;
  end loop;
  if file_report('provider', current_setting('tests.g58_pub')::uuid, 'fake_listing', null) <> 'limited' then
    raise exception 'FAIL: a sixth report in an hour was not limited';
  end if;
  if exists (select 1 from reports where reporter_id = auth.uid() and target_type = 'provider') then
    raise exception 'FAIL: the limited report was written';
  end if;
  raise notice 'PASS: file_report() refuses a sixth report in an hour from one account (limited), however it is called';
end $$;
reset role;

-- The daily limit (20) on its own: the supplier's day counter is set to 18
-- as if earlier hours had used them, so its hourly counter stays low.
-- Same key hashing as file_report() and lib/rate-limit.ts.
insert into rate_limit_hits (bucket, key, window_start, hits)
values ('report:account:d',
        encode(sha256(convert_to('report:account:d', 'UTF8') || '\x00'::bytea
                      || convert_to('91580000-0000-0000-0000-000000000004', 'UTF8')), 'hex'),
        to_timestamp(floor(extract(epoch from now()) / 86400) * 86400), 18)
on conflict (bucket, key, window_start) do update set hits = 18;
set local role authenticated;
select tests_login_as('91580000-0000-0000-0000-000000000004');
do $$
declare v_out text;
begin
  -- 19th today. A browser's CRLF counts once: 1201 characters as sent,
  -- 801 once each CRLF is one line break, within the 1000.
  v_out := file_report('review', current_setting('tests.g58_review')::uuid, 'offensive', repeat(E'x\r\n', 400) || 'y');
  if v_out <> 'filed' then raise exception 'FAIL: a detail of 801 characters sent with CRLF: %', v_out; end if;
  if (select detail from reports where reporter_id = auth.uid() and target_type = 'review') <> repeat(E'x\n', 400) || 'y' then
    raise exception 'FAIL: file_report() did not store CRLF line breaks as one character each';
  end if;
  -- 20th today: still allowed. 21st: limited.
  if file_report('provider', current_setting('tests.g58_pub')::uuid, 'wrong_info', null) <> 'filed' then
    raise exception 'FAIL: the 20th report in a day was refused';
  end if;
  v_out := file_report('booking', current_setting('tests.g58_booking')::uuid, 'other', null);
  if v_out <> 'limited' then raise exception 'FAIL: the 21st report in a day was not limited: %', v_out; end if;
  raise notice 'PASS: file_report() counts CRLF once, and refuses the 21st report in a day (limited)';
end $$;
reset role;

-- Once resolved, the same visitor may report the same thing again.
set local role service_role;
do $$
begin
  perform request_report_confirmation('visitante@g58.ao', 'provider', current_setting('tests.g58_pub')::uuid,
                                      'wrong_info', null, repeat('8', 64), 24);
  if confirm_report(repeat('8', 64)) <> 'confirmed' then
    raise exception 'FAIL: a resolved visitor report still blocks a new one';
  end if;
  raise notice 'PASS: only an OPEN report blocks a visitor from reporting the target again';
end $$;
reset role;

-- ---- 7. retention ------------------------------------------------------------
-- The resolved visitor report was decided 91 days ago; the other visitor
-- report is open. The expired link is past its time.
update reports set resolved_at = now() - interval '91 days' where reporter_email = 'visitante@g58.ao' and status = 'dismissed';
set local role service_role;
do $$
declare v_pending integer; v_cleared integer;
begin
  select pending_deleted, emails_cleared into v_pending, v_cleared from purge_report_data(90);
  if v_cleared <> 1 then raise exception 'FAIL: % visitor emails cleared (expected 1)', v_cleared; end if;
  if v_pending <> 1 then raise exception 'FAIL: % pending reports deleted (expected the 1 expired)', v_pending; end if;
  if exists (select 1 from reports where reporter_email = 'visitante@g58.ao' and status = 'dismissed') then
    raise exception 'FAIL: the email stayed on a report resolved past retention';
  end if;
  if not exists (select 1 from reports where reporter_email = 'visitante@g58.ao' and status = 'open') then
    raise exception 'FAIL: the email of the same visitor''s newer, open report was cleared';
  end if;
  if not exists (select 1 from reports where reporter_email = 'dupla@g58.ao' and status = 'open') then
    raise exception 'FAIL: the email of an open report was cleared';
  end if;
  if exists (select 1 from report_confirmations where token_hash = repeat('6', 64))
     or not exists (select 1 from report_confirmations where token_hash = repeat('8', 64)) then
    raise exception 'FAIL: the sweep deleted the wrong pending reports';
  end if;
  begin
    perform purge_report_data(0);
    raise exception 'FAIL: a zero-day retention was accepted';
  exception when check_violation then null;
  end;
  raise notice 'PASS: the sweep deletes expired pending reports and clears visitor emails 90 days after resolution, nothing else';
end $$;
reset role;

-- ---- 8. the table's own rules, under the functions ----------------------------
do $$
begin
  begin
    insert into reports (reporter_id, reporter_verified, target_type, target_id, reason)
    values ('91580000-0000-0000-0000-000000000003', true, 'provider', current_setting('tests.g58_pub')::uuid, 'other');
    insert into reports (reporter_id, reporter_verified, target_type, target_id, reason)
    values ('91580000-0000-0000-0000-000000000003', true, 'provider', current_setting('tests.g58_pub')::uuid, 'other');
    raise exception 'FAIL: two open reports by one account of one target';
  exception when unique_violation then null;
  end;
  begin
    insert into reports (reporter_id, reporter_email, target_type, target_id, reason)
    values ('91580000-0000-0000-0000-000000000003', 'x@g58.ao', 'review', current_setting('tests.g58_review')::uuid, 'other');
    raise exception 'FAIL: a report with both an account and an email';
  exception when check_violation then null;
  end;
  begin
    insert into reports (reporter_email, target_type, target_id, reason)
    values ('x<visitante@g58.ao>', 'review', current_setting('tests.g58_review')::uuid, 'other');
    raise exception 'FAIL: a report with a display-name email';
  exception when check_violation then null;
  end;
  raise notice 'PASS: the table itself refuses a second open report, two reporters, and a non-bare email';
end $$;

-- Rows as the old open insert wrote them, in an account's name (anyone
-- could): not marked verified, two of them open for one target, and a
-- detail longer than the form allows. None of it stops the account's own
-- report, nor an administrator resolving them.
delete from rate_limit_hits where bucket like 'report:%';
insert into reports (reporter_id, target_type, target_id, reason, detail)
values ('91580000-0000-0000-0000-000000000005', 'review', current_setting('tests.g58_review')::uuid, 'other', repeat('x', 1500)),
       ('91580000-0000-0000-0000-000000000005', 'review', current_setting('tests.g58_review')::uuid, 'other', 'Segunda, antiga.');
set local role authenticated;
select tests_login_as('91580000-0000-0000-0000-000000000005');
do $$
begin
  if file_report('review', current_setting('tests.g58_review')::uuid, 'fake_review', null) <> 'filed' then
    raise exception 'FAIL: an old open report in this account''s name blocks its own report';
  end if;
  raise notice 'PASS: old reports written in an account''s name do not count as its open report';
end $$;
select tests_login_as('91580000-0000-0000-0000-000000000009');
do $$
declare v_id uuid;
begin
  if exists (select 1 from reports where reporter_id = '91580000-0000-0000-0000-000000000005' and target_type = 'review'
                                     and reporter_verified and detail is not null) then
    raise exception 'FAIL: a report written outside the two functions is marked reporter_verified';
  end if;
  begin
    select id into strict v_id from reports
     where reporter_id = '91580000-0000-0000-0000-000000000005' and target_type = 'review' and status = 'open'
       and char_length(detail) = 1500;
  exception when no_data_found or too_many_rows then
    raise exception 'FAIL: expected exactly one open legacy report with a long detail (%)', sqlerrm;
  end;
  if resolve_report(v_id, 'dismissed', null, null) <> 'dismissed' then
    raise exception 'FAIL: a legacy report with a long detail could not be resolved';
  end if;
  raise notice 'PASS: a legacy row reads as an unverified reporter, and its over-long detail does not block resolving it';
end $$;
reset role;

rollback;
