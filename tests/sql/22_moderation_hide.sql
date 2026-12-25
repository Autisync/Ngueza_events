-- =====================================================================
-- Upholding a report can hide what was reported (0066, slice 58c), per
-- role.
--
--   * content_hides: visitors read nothing; signed-in users only SELECT,
--     and only their own content's rows (a supplier's listing and
--     photographs; a review's author, not the supplier it is about);
--     nobody writes it but resolve_report() and restore_content();
--   * only an administrator decides a report or restores; upholding a
--     report of a provider, review or photograph needs the choice (hide
--     or keep); a booking or a dismissal hides nothing;
--   * a hidden review leaves every public and signed-in read but its
--     author's and the administrators': the list, the score and the count
--     (visitors, another client, the supplier it is about);
--   * a hidden photograph leaves every read but its owner's and the
--     administrators'; it stops being the cover, the next visible one
--     takes over, and it cannot be made the cover again;
--   * a hidden listing is not public (provider_is_public): visitors and
--     other users read none of it, its reviews included, it takes no booking request, no quote
--     request matches it; its owner keeps it, and a client with a booking
--     still reads its name on that booking;
--   * hiding writes the audit log and tells the owner, with the reason
--     category and nothing about the reporter;
--   * a decided report is not decided again; an active hide is not
--     repeated; a target gone since says so;
--   * nobody moves a review into or out of 'hidden' directly, an
--     administrator included;
--   * restoring puts everything back, the score included, and tells the
--     owner; a second restore says not_hidden; a target may be hidden again;
--     a photograph the owner deleted meanwhile is not announced as visible;
--   * an offer from a listing that is not public (hidden, suspended) cannot
--     be accepted: the request stays open, the other offers live;
--   * the author of a hidden review can neither edit it nor post it again
--     (a review needs the author's own booking);
--   * keeping a report of something already hidden says so;
--   * nobody but the database's own code asks content_is_hidden(); the
--     owner reads why, not who hid it or which report.
--
-- Seedless, as the real roles, one transaction rolled back.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91660000-0000-0000-0000-000000000001', 'dona@g58c.ao',    'provider');
select tests_user('91660000-0000-0000-0000-000000000002', 'cliente@g58c.ao', 'client');
select tests_user('91660000-0000-0000-0000-000000000003', 'outro@g58c.ao',   'client');
select tests_user('91660000-0000-0000-0000-000000000004', 'terceiro@g58c.ao', 'client');
select tests_user('91660000-0000-0000-0000-000000000005', 'suspensa@g58c.ao', 'provider');
select tests_user('91660000-0000-0000-0000-000000000009', 'admin@g58c.ao',   'admin');

do $$
declare
  v_owner  uuid := '91660000-0000-0000-0000-000000000001';
  v_client uuid := '91660000-0000-0000-0000-000000000002';
  v_other  uuid := '91660000-0000-0000-0000-000000000003';
  v_pub uuid := tests_provider(v_owner, 'venue', 'g58c');
  v_lst uuid := tests_provider(v_owner, 'venue', 'g58cq');
  -- A third listing, whose owner is suspended below.
  v_sus uuid := tests_provider('91660000-0000-0000-0000-000000000005', 'venue', 'g58cs');
  v_b1 uuid; v_b2 uuid; v_bq uuid; v_r1 uuid; v_r2 uuid; v_rl uuid; v_m1 uuid; v_m2 uuid; v_m3 uuid;
  v_qo uuid; v_ol uuid; v_op uuid; v_os uuid;
begin
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  select v_pub, v_client, r.id, 'completed', now() - interval '20 days', now() - interval '19 days'
    from resources r where r.provider_id = v_pub returning id into v_b1;
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  select v_pub, v_other, r.id, 'completed', now() - interval '10 days', now() - interval '9 days'
    from resources r where r.provider_id = v_pub returning id into v_b2;
  -- The client also has a booking with the listing that will be hidden.
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  select v_lst, v_client, r.id, 'completed', now() - interval '30 days', now() - interval '29 days'
    from resources r where r.provider_id = v_lst returning id into v_bq;

  insert into reviews (provider_id, author_id, booking_id, rating_overall, comment)
  values (v_pub, v_client, v_b1, 1, 'Comentário denunciado') returning id into v_r1;
  insert into reviews (provider_id, author_id, booking_id, rating_overall, comment)
  values (v_pub, v_other, v_b2, 5, 'Excelente') returning id into v_r2;
  -- A review of the listing that will be hidden: it goes with the listing.
  insert into reviews (provider_id, author_id, booking_id, rating_overall, comment)
  values (v_lst, v_client, v_bq, 4, 'Sobre a página escondida') returning id into v_rl;

  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/a') returning id into v_m1;
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/b') returning id into v_m2;
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/c') returning id into v_m3;
  insert into media (provider_id, kind, external_id) values (v_lst, 'image', v_lst::text || '/q');

  insert into reports (id, reporter_id, reporter_verified, target_type, target_id, reason, detail) values
    ('91660000-0000-0000-00aa-000000000001', v_other, true, 'review',   v_r1,  'fake_review', 'O denunciante escreveu isto'),
    ('91660000-0000-0000-00aa-000000000002', v_other, true, 'media',    v_m1,  'misleading_photos', null),
    ('91660000-0000-0000-00aa-000000000003', v_other, true, 'provider', v_lst, 'wrong_info', null),
    ('91660000-0000-0000-00aa-000000000004', v_client, true, 'booking', v_b1,  'no_show', null),
    ('91660000-0000-0000-00aa-000000000005', v_other, true, 'provider', v_pub, 'other', null),
    ('91660000-0000-0000-00aa-000000000006', v_other, true, 'media',    v_m2,  'offensive', null),
    ('91660000-0000-0000-00aa-000000000007', '91660000-0000-0000-0000-000000000004', true, 'media', v_m1, 'offensive', null),
    ('91660000-0000-0000-00aa-000000000008', v_other, true, 'media',    v_m3,  'offensive', null),
    ('91660000-0000-0000-00aa-000000000009', '91660000-0000-0000-0000-000000000004', true, 'review', v_r1, 'offensive', null),
    ('91660000-0000-0000-00aa-000000000010', v_client, true, 'media',    v_m1,  'offensive', null);

  -- The client's quote request, with offers made before any decision: one
  -- from the listing that will be hidden, one from a public listing, one
  -- from a listing whose owner is then suspended.
  insert into quote_requests (client_id, category_id, location_id, description)
  select v_client, p.category_id, p.location_id, 'Pedido com propostas antes da decisão'
    from providers p where p.id = v_lst returning id into v_qo;
  insert into quote_offers (quote_request_id, provider_id, price_minor) values (v_qo, v_lst, 100000) returning id into v_ol;
  insert into quote_offers (quote_request_id, provider_id, price_minor) values (v_qo, v_pub, 120000) returning id into v_op;
  insert into quote_offers (quote_request_id, provider_id, price_minor) values (v_qo, v_sus, 90000) returning id into v_os;
  update profiles set status = 'suspended' where id = '91660000-0000-0000-0000-000000000005';

  -- The third photo is deleted by its owner after it was reported.
  delete from media where id = v_m3;

  perform set_config('tests.pub', v_pub::text, false);
  perform set_config('tests.lst', v_lst::text, false);
  perform set_config('tests.r1', v_r1::text, false);
  perform set_config('tests.m1', v_m1::text, false);
  perform set_config('tests.m2', v_m2::text, false);
  perform set_config('tests.m3', v_m3::text, false);
  perform set_config('tests.bq', v_bq::text, false);
  perform set_config('tests.rl', v_rl::text, false);
  perform set_config('tests.b1', v_b1::text, false);
  perform set_config('tests.qo', v_qo::text, false);
  perform set_config('tests.ol', v_ol::text, false);
  perform set_config('tests.op', v_op::text, false);
  perform set_config('tests.os', v_os::text, false);
end $$;

-- What a reader computes for the supplier's public score: verified,
-- published reviews only (lib/provider.ts, lib/search.ts).
create function pg_temp.score(p_provider uuid) returns text language sql stable as $$
  select coalesce(round(avg(rating_overall), 1)::text, '-') || '/' || count(*)::text
    from reviews where provider_id = p_provider and status = 'published' and is_verified
$$;

-- ---- 1. grants -------------------------------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(r || ':' || p, ', ') into v_bad
    from unnest(array['anon', 'authenticated']) r
   cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
   where has_table_privilege(r, 'content_hides', p)
      or (p in ('INSERT', 'UPDATE') and has_any_column_privilege(r, 'content_hides', p));
  if v_bad is not null then
    raise exception 'FAIL: content_hides is writable by session roles: %', v_bad;
  end if;
  if has_table_privilege('anon', 'content_hides', 'SELECT') then
    raise exception 'FAIL: a visitor may read content_hides';
  end if;
  if not (has_column_privilege('authenticated', 'content_hides', 'reason', 'SELECT')
          and has_column_privilege('authenticated', 'content_hides', 'target_type', 'SELECT')
          and has_column_privilege('authenticated', 'content_hides', 'hidden_at', 'SELECT')) then
    raise exception 'FAIL: a signed-in owner cannot read why their content is hidden';
  end if;
  -- The owner is told the reason category, not which administrator hid or
  -- restored it, nor the report it came from.
  if has_table_privilege('authenticated', 'content_hides', 'SELECT')
     or has_column_privilege('authenticated', 'content_hides', 'hidden_by', 'SELECT')
     or has_column_privilege('authenticated', 'content_hides', 'restored_by', 'SELECT')
     or has_column_privilege('authenticated', 'content_hides', 'report_id', 'SELECT') then
    raise exception 'FAIL: a signed-in user may read who hid content or which report it came from';
  end if;
  -- "Was this id hidden by NGUEZA?" is the database's own question, not a
  -- visitor's or a competitor's; the public one is media_is_public().
  if has_function_privilege('anon', 'content_is_hidden(text, uuid)', 'execute')
     or has_function_privilege('authenticated', 'content_is_hidden(text, uuid)', 'execute') then
    raise exception 'FAIL: a session role can ask content_is_hidden()';
  end if;
  if not has_function_privilege('anon', 'media_is_public(uuid)', 'execute') then
    raise exception 'FAIL: media_public_read cannot ask media_is_public() for a visitor';
  end if;
  if exists (select 1 from pg_policies where tablename = 'content_hides' and cmd <> 'SELECT') then
    raise exception 'FAIL: content_hides has a write policy';
  end if;
  select string_agg(r || ':' || f, ', ') into v_bad
    from unnest(array['anon', 'authenticated']) r
   cross join unnest(array['hide_content(text, uuid, text, uuid, text)']) f
   where has_function_privilege(r, f, 'execute');
  if v_bad is not null then
    raise exception 'FAIL: a session role can call hide_content() directly: %', v_bad;
  end if;
  if has_function_privilege('anon', 'resolve_report(uuid, text, boolean, text)', 'execute')
     or has_function_privilege('anon', 'restore_content(uuid, text)', 'execute') then
    raise exception 'FAIL: a visitor can call resolve_report() or restore_content()';
  end if;
  if not (has_function_privilege('authenticated', 'resolve_report(uuid, text, boolean, text)', 'execute')
          and has_function_privilege('authenticated', 'restore_content(uuid, text)', 'execute')) then
    raise exception 'FAIL: an administrator cannot reach resolve_report() or restore_content()';
  end if;
  raise notice 'PASS: content_hides is read-only to signed-in users, closed to visitors; only the two functions write it';
end $$;

-- ---- 2. only an administrator decides -----------------------------------------
set local role authenticated;
select tests_login_as('91660000-0000-0000-0000-000000000001');
do $$
begin
  begin
    perform resolve_report('91660000-0000-0000-00aa-000000000005', 'dismissed', null, null);
    raise exception 'FAIL: the supplier decided a report about them';
  exception when insufficient_privilege then null;
  end;
  begin
    perform restore_content(gen_random_uuid(), null);
    raise exception 'FAIL: a supplier called restore_content()';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into content_hides (target_type, target_id, provider_id, reason)
    values ('provider', current_setting('tests.pub')::uuid, current_setting('tests.pub')::uuid, 'other');
    raise exception 'FAIL: a supplier wrote content_hides';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a supplier cannot decide a report, restore, or write content_hides';
end $$;
select tests_login_as('91660000-0000-0000-0000-000000000003');
do $$
begin
  begin
    perform resolve_report('91660000-0000-0000-00aa-000000000001', 'upheld', true, null);
    raise exception 'FAIL: a reporter decided their own report';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a reporter cannot decide their own report';
end $$;
reset role;

-- ---- 3. the choice -----------------------------------------------------------
set local role authenticated;
select tests_login_as('91660000-0000-0000-0000-000000000009');
do $$
begin
  begin
    perform resolve_report('91660000-0000-0000-00aa-000000000003', 'upheld', null, null);
    raise exception 'FAIL: a provider report was upheld without choosing hide or keep';
  exception when check_violation then
    if sqlerrm not like '%choose hide or keep%' then raise; end if;
  end;
  begin
    perform resolve_report('91660000-0000-0000-00aa-000000000004', 'upheld', true, null);
    raise exception 'FAIL: a booking report hid something';
  exception when check_violation then null;
  end;
  begin
    perform resolve_report('91660000-0000-0000-00aa-000000000005', 'dismissed', true, null);
    raise exception 'FAIL: a dismissed report hid something';
  exception when check_violation then null;
  end;
  begin
    perform resolve_report('91660000-0000-0000-00aa-000000000005', 'maybe', false, null);
    raise exception 'FAIL: an unknown outcome was accepted';
  exception when check_violation then null;
  end;
  if (select count(*) from reports where status = 'open') <> 10 then
    raise exception 'FAIL: a refused decision changed a report';
  end if;
  raise notice 'PASS: upholding a provider, review or photo needs hide or keep; a booking or a dismissal hides nothing';
end $$;

-- ---- 4. the decisions ----------------------------------------------------------
do $$
declare v text;
begin
  v := resolve_report('91660000-0000-0000-00aa-000000000001', 'upheld', true, '  Nota interna  ');
  if v <> 'hidden' then raise exception 'FAIL: hiding a review answered %', v; end if;
  v := resolve_report('91660000-0000-0000-00aa-000000000001', 'dismissed', false, null);
  if v <> 'already_decided' then raise exception 'FAIL: a decided report was decided again (%)', v; end if;
  v := resolve_report('91660000-0000-0000-00aa-000000000002', 'upheld', true, null);
  if v <> 'hidden' then raise exception 'FAIL: hiding a photo answered %', v; end if;
  v := resolve_report('91660000-0000-0000-00aa-000000000003', 'upheld', true, null);
  if v <> 'hidden' then raise exception 'FAIL: hiding a listing answered %', v; end if;
  v := resolve_report('91660000-0000-0000-00aa-000000000004', 'upheld', false, null);
  if v <> 'kept' then raise exception 'FAIL: upholding a booking report answered %', v; end if;
  v := resolve_report('91660000-0000-0000-00aa-000000000005', 'dismissed', null, null);
  if v <> 'dismissed' then raise exception 'FAIL: dismissing answered %', v; end if;
  v := resolve_report('91660000-0000-0000-00aa-000000000006', 'upheld', false, null);
  if v <> 'kept' then raise exception 'FAIL: keeping answered %', v; end if;
  -- A second report of the photo already hidden.
  v := resolve_report('91660000-0000-0000-00aa-000000000007', 'upheld', true, null);
  if v <> 'already_hidden' then raise exception 'FAIL: a second hide of one photo answered %', v; end if;
  -- A third report of it, upheld with keep (the queue sends keep when the
  -- target is already hidden): it says hidden, not "it stays visible".
  v := resolve_report('91660000-0000-0000-00aa-000000000010', 'upheld', false, null);
  if v <> 'already_hidden' then raise exception 'FAIL: keeping a report of a hidden photo answered %', v; end if;

  if (select status from reports where id = '91660000-0000-0000-00aa-000000000001') <> 'upheld'
     or (select resolution_note from reports where id = '91660000-0000-0000-00aa-000000000001') <> 'Nota interna'
     or (select resolved_by from reports where id = '91660000-0000-0000-00aa-000000000001') <> auth.uid()
     or (select status from reports where id = '91660000-0000-0000-00aa-000000000007') <> 'upheld' then
    raise exception 'FAIL: the reports were not resolved as decided';
  end if;
  if (select count(*) from content_hides where restored_at is null) <> 3 then
    raise exception 'FAIL: expected 3 active hides, found %', (select count(*) from content_hides where restored_at is null);
  end if;
  if (select count(*) from content_hides where target_id = current_setting('tests.m1')::uuid) <> 1 then
    raise exception 'FAIL: one photo reported twice was hidden twice';
  end if;
  if (select status from reviews where id = current_setting('tests.r1')::uuid) <> 'hidden' then
    raise exception 'FAIL: the hidden review is still %', (select status from reviews where id = current_setting('tests.r1')::uuid);
  end if;
  raise notice 'PASS: hide, keep, dismiss; a decided report is not decided again; one photo reported twice is hidden once';
end $$;

-- The target deleted before the decision.
do $$
declare v text;
begin
  v := resolve_report('91660000-0000-0000-00aa-000000000008', 'upheld', true, null);
  if v <> 'gone' then raise exception 'FAIL: hiding a deleted photo answered %', v; end if;
  if (select status from reports where id = '91660000-0000-0000-00aa-000000000008') <> 'upheld' then
    raise exception 'FAIL: a report of a deleted photo was not resolved';
  end if;
  raise notice 'PASS: a target deleted since is gone; the report is still resolved';
end $$;

-- The record: audit log and the owner's notification.
do $$
declare v_ctx jsonb;
begin
  if (select count(*) from audit_log where target_type in ('review', 'media', 'provider')
                                         and after ->> 'hidden' = 'true' and actor_id = auth.uid()) <> 3 then
    raise exception 'FAIL: hiding did not write one audit row per hidden target';
  end if;
  if not exists (select 1 from audit_log where target_type = 'review' and target_id = current_setting('tests.r1')::uuid
                                           and after ->> 'reason' = 'fake_review' and note = 'Nota interna') then
    raise exception 'FAIL: the review''s audit row lacks its reason or note';
  end if;
  -- What the review said when it was hidden, kept as evidence.
  if not exists (select 1 from audit_log where target_type = 'review' and target_id = current_setting('tests.r1')::uuid
                                           and after ->> 'hidden' = 'true'
                                           and before ->> 'comment' = 'Comentário denunciado'
                                           and (before ->> 'rating_overall')::int = 1) then
    raise exception 'FAIL: the review''s audit row does not keep what it said when it was hidden';
  end if;
  select context into v_ctx from notification_outbox
   where kind = 'content_hidden' and recipient_id = '91660000-0000-0000-0000-000000000002';
  if v_ctx is null or v_ctx ->> 'reason' <> 'fake_review' or v_ctx ->> 'target_type' <> 'review' then
    raise exception 'FAIL: the review''s author was not told why: %', v_ctx;
  end if;
  if v_ctx::text like '%91660000-0000-0000-0000-000000000003%' or v_ctx::text like '%denunciante%'
     or v_ctx::text like '%Nota interna%' then
    raise exception 'FAIL: the author''s notification names the reporter or the internal note: %', v_ctx;
  end if;
  if (select count(*) from notification_outbox where kind = 'content_hidden'
                                                 and recipient_id = '91660000-0000-0000-0000-000000000001') <> 2 then
    raise exception 'FAIL: the supplier was not told once per hidden photo and listing';
  end if;
  raise notice 'PASS: each hide is in the audit log and told to its owner with the reason, not the reporter';
end $$;

-- Nobody flips a review's hidden status directly, an administrator included.
do $$
begin
  begin
    update reviews set status = 'published' where id = current_setting('tests.r1')::uuid;
    raise exception 'FAIL: an administrator un-hid a review by hand';
  exception when insufficient_privilege then null;
  end;
  begin
    update reviews set status = 'hidden'
     where provider_id = current_setting('tests.pub')::uuid and status = 'published';
    raise exception 'FAIL: an administrator hid a review by hand';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a review moves into or out of hidden only through a decision';
end $$;
reset role;

-- ---- 5. what a visitor sees ---------------------------------------------------------
set local role anon;
select tests_logout();
do $$
begin
  if exists (select 1 from reviews where id = current_setting('tests.r1')::uuid) then
    raise exception 'FAIL: a visitor reads a hidden review';
  end if;
  if pg_temp.score(current_setting('tests.pub')::uuid) <> '5.0/1' then
    raise exception 'FAIL: the public score still counts the hidden review: %', pg_temp.score(current_setting('tests.pub')::uuid);
  end if;
  if exists (select 1 from media where id = current_setting('tests.m1')::uuid) then
    raise exception 'FAIL: a visitor reads a hidden photo';
  end if;
  if (select id from media where provider_id = current_setting('tests.pub')::uuid and is_cover) is distinct from current_setting('tests.m2')::uuid then
    raise exception 'FAIL: the next visible photo did not become the cover';
  end if;
  if exists (select 1 from providers where id = current_setting('tests.lst')::uuid)
     or exists (select 1 from media where provider_id = current_setting('tests.lst')::uuid)
     or exists (select 1 from resources where provider_id = current_setting('tests.lst')::uuid)
     or provider_is_public(current_setting('tests.lst')::uuid) then
    raise exception 'FAIL: a visitor reads a hidden listing';
  end if;
  if exists (select 1 from reviews where provider_id = current_setting('tests.lst')::uuid) then
    raise exception 'FAIL: a visitor reads the reviews of a hidden listing';
  end if;
  if not exists (select 1 from providers where id = current_setting('tests.pub')::uuid) then
    raise exception 'FAIL: hiding a photo hid the whole listing';
  end if;
  if media_is_public(current_setting('tests.m1')::uuid)
     or not media_is_public(current_setting('tests.m2')::uuid)
     or media_is_public(current_setting('tests.m3')::uuid) then
    raise exception 'FAIL: media_is_public() answers wrong as a visitor';
  end if;
  begin
    perform content_is_hidden('review', current_setting('tests.r1')::uuid);
    raise exception 'FAIL: a visitor asked whether a review was hidden by NGUEZA';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from content_hides;
    raise exception 'FAIL: a visitor read content_hides';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a visitor reads no hidden review, photo or listing; the score leaves the hidden review out';
end $$;
reset role;

-- ---- 6. another signed-in client --------------------------------------------------------
set local role authenticated;
select tests_login_as('91660000-0000-0000-0000-000000000004');
do $$
begin
  if exists (select 1 from reviews where id = current_setting('tests.r1')::uuid)
     or exists (select 1 from media where id = current_setting('tests.m1')::uuid)
     or exists (select 1 from providers where id = current_setting('tests.lst')::uuid)
     or exists (select 1 from reviews where id = current_setting('tests.rl')::uuid) then
    raise exception 'FAIL: another signed-in user reads hidden content';
  end if;
  if pg_temp.score(current_setting('tests.pub')::uuid) <> '5.0/1' then
    raise exception 'FAIL: another user''s score counts the hidden review';
  end if;
  if exists (select 1 from content_hides) then
    raise exception 'FAIL: another user reads someone''s hides';
  end if;
  begin
    perform file_report('media', current_setting('tests.m1')::uuid, 'offensive', null);
    raise exception 'FAIL: a hidden photo could be reported again';
  exception when check_violation then null;
  end;
  begin
    insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
    select current_setting('tests.lst')::uuid, auth.uid(), r.id, 'requested', now() + interval '40 days', now() + interval '41 days'
      from resources r where r.provider_id = current_setting('tests.lst')::uuid;
    -- No row: the client cannot even read the hidden listing's spaces.
    if found then raise exception 'FAIL: a booking request reached a hidden listing'; end if;
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: another client reads no hidden content, cannot report a hidden photo, cannot book a hidden listing';
end $$;
reset role;

-- ---- 7. the supplier it belongs to (and that a review is about) ---------------------------
set local role authenticated;
select tests_login_as('91660000-0000-0000-0000-000000000001');
do $$
begin
  if not exists (select 1 from media where id = current_setting('tests.m1')::uuid)
     or not exists (select 1 from providers where id = current_setting('tests.lst')::uuid) then
    raise exception 'FAIL: the owner lost sight of their own hidden photo or listing';
  end if;
  if (select string_agg(target_type || ':' || reason, ',' order by target_type) from content_hides) <> 'media:misleading_photos,provider:wrong_info' then
    raise exception 'FAIL: the owner reads the wrong hides: %', (select string_agg(target_type || ':' || reason, ',' order by target_type) from content_hides);
  end if;
  -- A published review about a hidden listing stays on its owner's painel.
  if not exists (select 1 from reviews where id = current_setting('tests.rl')::uuid) then
    raise exception 'FAIL: the owner lost the published reviews of their hidden listing';
  end if;
  -- The review is someone else's: the supplier it is about does not read it.
  if exists (select 1 from reviews where id = current_setting('tests.r1')::uuid) then
    raise exception 'FAIL: the supplier reads a hidden review about them';
  end if;
  if pg_temp.score(current_setting('tests.pub')::uuid) <> '5.0/1' then
    raise exception 'FAIL: the supplier''s own count includes the hidden review';
  end if;
  begin
    update media set is_cover = false where provider_id = current_setting('tests.pub')::uuid and is_cover;
    update media set is_cover = true where id = current_setting('tests.m1')::uuid;
    raise exception 'FAIL: the owner made a hidden photo the cover';
  exception when check_violation then null;
  end;
  begin
    update content_hides set restored_at = now() where target_id = current_setting('tests.m1')::uuid;
    raise exception 'FAIL: the owner restored their own photo';
  exception when insufficient_privilege then null;
  end;
  begin
    perform hidden_by from content_hides;
    raise exception 'FAIL: the owner read which administrator hid their content';
  exception when insufficient_privilege then null;
  end;
  begin
    perform report_id from content_hides;
    raise exception 'FAIL: the owner read which report their content was hidden after';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: the owner reads their hidden photo and listing and why; not the review about them; cannot undo a hide';
end $$;
reset role;

-- ---- 8. the review's author -----------------------------------------------------------------
set local role authenticated;
select tests_login_as('91660000-0000-0000-0000-000000000002');
do $$
begin
  if (select status from reviews where id = current_setting('tests.r1')::uuid) is distinct from 'hidden' then
    raise exception 'FAIL: the author does not read their own hidden review, marked';
  end if;
  if (select string_agg(target_type || ':' || reason, ',') from content_hides) is distinct from 'review:fake_review' then
    raise exception 'FAIL: the author reads the wrong hides: %', (select string_agg(target_type || ':' || reason, ',') from content_hides);
  end if;
  begin
    update reviews set status = 'published' where id = current_setting('tests.r1')::uuid;
    raise exception 'FAIL: the author un-hid their own review';
  exception when insufficient_privilege then null;
  end;
  -- A client with a booking keeps the hidden listing's name on it, and
  -- nothing else of it.
  if not exists (select 1 from bookings b join providers p on p.id = b.provider_id
                  where b.id = current_setting('tests.bq')::uuid) then
    raise exception 'FAIL: the client lost their booking with a hidden listing';
  end if;
  if exists (select 1 from media where provider_id = current_setting('tests.lst')::uuid) then
    raise exception 'FAIL: a client with a booking reads a hidden listing''s photos';
  end if;
  raise notice 'PASS: the author reads their review, marked, and why; a client keeps their booking with a hidden listing';
end $$;

-- The author can neither change a hidden review nor post it again.
do $$
begin
  begin
    update reviews set comment = 'Editado enquanto escondido' where id = current_setting('tests.r1')::uuid;
    raise exception 'FAIL: the author edited the words of a hidden review';
  exception when insufficient_privilege then null;
  end;
  begin
    update reviews set rating_overall = 5 where id = current_setting('tests.r1')::uuid;
    raise exception 'FAIL: the author changed the stars of a hidden review';
  exception when insufficient_privilege then null;
  end;
  begin
    perform hidden_by from content_hides;
    raise exception 'FAIL: the author read which administrator hid their review';
  exception when insufficient_privilege then null;
  end;
  -- Reposting it without a booking (reviews_author_insert used to take
  -- booking_id null)...
  begin
    insert into reviews (provider_id, author_id, rating_overall, comment)
    values (current_setting('tests.pub')::uuid, auth.uid(), 1, 'Comentário denunciado (de novo)');
    raise exception 'FAIL: the author posted a hidden review again, without a booking';
  exception when insufficient_privilege then null;
  end;
  -- ...or on the same booking: one review per booking.
  begin
    insert into reviews (provider_id, author_id, booking_id, rating_overall, comment)
    values (current_setting('tests.pub')::uuid, auth.uid(), current_setting('tests.b1')::uuid, 1, 'Comentário denunciado (de novo)');
    raise exception 'FAIL: the author posted a hidden review again, on the same booking';
  exception when unique_violation then null;
  end;
  if (select comment from reviews where id = current_setting('tests.r1')::uuid) <> 'Comentário denunciado' then
    raise exception 'FAIL: the hidden review''s words changed';
  end if;
  raise notice 'PASS: the author of a hidden review can neither edit it nor post it again';
end $$;

-- An offer from a listing that is not public cannot be accepted, though
-- the client reads it on their request (provider_is_counterparty).
do $$
begin
  if not exists (select 1 from quote_offers qo join providers p on p.id = qo.provider_id
                  where qo.id = current_setting('tests.ol')::uuid) then
    raise exception 'FAIL: the client lost an offer from a hidden listing from their request';
  end if;
  begin
    update quote_offers set status = 'accepted' where id = current_setting('tests.ol')::uuid;
    raise exception 'FAIL: the client accepted an offer from a hidden listing';
  exception when insufficient_privilege then
    if sqlerrm not like '%not public%' then raise; end if;
  end;
  begin
    update quote_offers set status = 'accepted' where id = current_setting('tests.os')::uuid;
    raise exception 'FAIL: the client accepted an offer from a suspended parceiro';
  exception when insufficient_privilege then
    if sqlerrm not like '%not public%' then raise; end if;
  end;
  if (select status from quote_requests where id = current_setting('tests.qo')::uuid) <> 'open'
     or (select string_agg(status, ',') from quote_offers where quote_request_id = current_setting('tests.qo')::uuid)
        <> 'submitted,submitted,submitted' then
    raise exception 'FAIL: a refused accept closed the request or decided an offer';
  end if;
  -- Declining it is still the client's to do.
  update quote_offers set status = 'declined' where id = current_setting('tests.os')::uuid;
  if not found then raise exception 'FAIL: the client could not decline an offer from a suspended parceiro'; end if;
  raise notice 'PASS: an offer from a hidden or suspended listing cannot be accepted; the request stays open';
end $$;
reset role;

-- ---- 9. quote matching -------------------------------------------------------------------------
do $$
declare v_q uuid;
begin
  insert into quote_requests (client_id, category_id, location_id, description)
  select '91660000-0000-0000-0000-000000000002', p.category_id, p.location_id, 'Preciso de um espaço para 80 pessoas'
    from providers p where p.id = current_setting('tests.lst')::uuid
  returning id into v_q;
  if quote_request_open_and_matches(v_q, current_setting('tests.lst')::uuid) then
    raise exception 'FAIL: a quote request matches a hidden listing';
  end if;
  if exists (select 1 from notification_outbox where kind = 'quote_request_new' and source_id = v_q::text) then
    raise exception 'FAIL: a hidden listing was told about a new quote request';
  end if;
  perform set_config('tests.q', v_q::text, false);
  raise notice 'PASS: a hidden listing receives no quote request';
end $$;

-- ---- 10. restoring -------------------------------------------------------------------------------
set local role authenticated;
select tests_login_as('91660000-0000-0000-0000-000000000009');
do $$
declare v text; v_h uuid;
begin
  select id into v_h from content_hides where target_id = current_setting('tests.r1')::uuid and restored_at is null;
  v := restore_content(v_h, 'Revisto');
  if v <> 'restored' then raise exception 'FAIL: restoring a review answered %', v; end if;
  v := restore_content(v_h, null);
  if v <> 'not_hidden' then raise exception 'FAIL: restoring twice answered %', v; end if;
  if (select status from reviews where id = current_setting('tests.r1')::uuid) <> 'published' then
    raise exception 'FAIL: the restored review is not published';
  end if;
  if not exists (select 1 from audit_log where target_id = current_setting('tests.r1')::uuid
                                           and after ->> 'hidden' = 'false' and note = 'Revisto') then
    raise exception 'FAIL: restoring wrote no audit row';
  end if;
  if not exists (select 1 from notification_outbox where kind = 'content_restored'
                                                     and recipient_id = '91660000-0000-0000-0000-000000000002') then
    raise exception 'FAIL: the author was not told their review is back';
  end if;

  perform restore_content(id, null) from content_hides
   where target_id in (current_setting('tests.m1')::uuid, current_setting('tests.lst')::uuid) and restored_at is null;

  -- Hidden again by a later report.
  v := resolve_report('91660000-0000-0000-00aa-000000000009', 'upheld', true, null);
  if v <> 'hidden' then raise exception 'FAIL: a restored review could not be hidden again (%)', v; end if;
  if (select count(*) from content_hides where target_id = current_setting('tests.r1')::uuid) <> 2
     or (select count(*) from content_hides where target_id = current_setting('tests.r1')::uuid and restored_at is null) <> 1 then
    raise exception 'FAIL: a second hide of one review did not keep its history';
  end if;
  v := restore_content((select id from content_hides where target_id = current_setting('tests.r1')::uuid and restored_at is null), null);
  raise notice 'PASS: restoring puts it back, is logged and told; twice says not_hidden; a target can be hidden again';
end $$;
reset role;

set local role anon;
select tests_logout();
do $$
begin
  if not exists (select 1 from reviews where id = current_setting('tests.r1')::uuid)
     or pg_temp.score(current_setting('tests.pub')::uuid) <> '3.0/2' then
    raise exception 'FAIL: the restored review is not back in the list and the score (%)', pg_temp.score(current_setting('tests.pub')::uuid);
  end if;
  if not exists (select 1 from media where id = current_setting('tests.m1')::uuid)
     or not exists (select 1 from providers where id = current_setting('tests.lst')::uuid)
     or not provider_is_public(current_setting('tests.lst')::uuid) then
    raise exception 'FAIL: the restored photo or listing is not public again';
  end if;
  if not exists (select 1 from reviews where id = current_setting('tests.rl')::uuid) then
    raise exception 'FAIL: a restored listing''s reviews are not public again';
  end if;
  raise notice 'PASS: after restoring, a visitor reads the review, the photo and the listing again, and the score is back';
end $$;
reset role;

-- Quote matching is answered to the listing's owner since 0080 (slice
-- e11), no longer to a visitor.
set local role authenticated;
select tests_login_as('91660000-0000-0000-0000-000000000001');
do $$
begin
  if quote_request_open_and_matches(current_setting('tests.q')::uuid, current_setting('tests.lst')::uuid) is not true then
    raise exception 'FAIL: a restored listing is still out of quote matching';
  end if;
  raise notice 'PASS: a restored listing is back in quote matching';
end $$;
reset role;

-- The restored listing's offer can be accepted again.
set local role authenticated;
select tests_login_as('91660000-0000-0000-0000-000000000002');
do $$
begin
  update quote_offers set status = 'accepted' where id = current_setting('tests.ol')::uuid;
  if not found then raise exception 'FAIL: the client could not accept an offer from a restored listing'; end if;
  raise notice 'PASS: once the listing is back, its offer can be accepted';
end $$;
reset role;

-- A photograph its owner deleted while hidden: restoring closes the
-- record, and nobody is told it is "visible again".
do $$
declare v_m uuid;
begin
  insert into media (provider_id, kind, external_id)
  values (current_setting('tests.pub')::uuid, 'image', current_setting('tests.pub') || '/d') returning id into v_m;
  insert into reports (id, reporter_id, reporter_verified, target_type, target_id, reason)
  values ('91660000-0000-0000-00aa-000000000011', '91660000-0000-0000-0000-000000000003', true, 'media', v_m, 'offensive');
  perform set_config('tests.m4', v_m::text, false);
end $$;
set local role authenticated;
select tests_login_as('91660000-0000-0000-0000-000000000009');
select resolve_report('91660000-0000-0000-00aa-000000000011', 'upheld', true, null);
select tests_login_as('91660000-0000-0000-0000-000000000001');
delete from media where id = current_setting('tests.m4')::uuid;
select tests_login_as('91660000-0000-0000-0000-000000000009');
do $$
declare v text; v_h uuid;
begin
  select id into v_h from content_hides where target_id = current_setting('tests.m4')::uuid and restored_at is null;
  if v_h is null then raise exception 'FAIL: the fourth photo was not hidden'; end if;
  v := restore_content(v_h, null);
  if v <> 'restored' then raise exception 'FAIL: restoring a deleted photo''s hide answered %', v; end if;
  if exists (select 1 from notification_outbox where kind = 'content_restored' and source_id = v_h::text) then
    raise exception 'FAIL: the owner was told a deleted photo is visible again';
  end if;
  if not exists (select 1 from audit_log where target_id = current_setting('tests.m4')::uuid
                                           and after ->> 'hidden' = 'false' and after ->> 'target_exists' = 'false') then
    raise exception 'FAIL: restoring a deleted photo''s hide wrote no audit row saying it was gone';
  end if;
  raise notice 'PASS: restoring a photo its owner deleted closes the record and tells nobody it is visible';
end $$;
reset role;

rollback;
