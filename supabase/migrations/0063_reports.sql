-- =====================================================================
-- 0063 — reports: verified accounts file directly, visitors confirm by
-- email; nobody chooses who the reporter is (slice 58)
--
-- 0011 gave reports the policy reports_insert_any, "for insert with check
-- (true)". Anyone, visitor or signed-in, could insert a report with ANY
-- reporter_id, and the admin queue (lib/admin.ts reportQueue) shows that
-- account's email as the reporter: one person could put another's name on
-- a denúncia. Nothing in the app inserts a report today (checked for
-- slice 58), so closing the direct insert breaks no screen.
--
-- From here on there are exactly two ways into reports, both functions:
--   * file_report(), for a signed-in account whose email is verified. It
--     sets reporter_id = auth.uid() itself, checks the target is one the
--     caller may report and refuses a second open report of the same
--     target by the same person;
--   * a visitor gives an email address. request_report_confirmation()
--     holds the report in report_confirmations (service_role only) and the
--     server mails a link; confirm_report() turns it into a report with
--     reporter_email set when the link is used. Both are service_role
--     only: the server is the visitor's only door.
--
-- Retention (spec/slices/58-reports.md): a pending report lives for the
-- hours the server passes (24) and is deleted at expiry; a visitor's email
-- on a report is cleared a number of days (90) after the report is
-- resolved. purge_report_data() does both, from the scheduled job. The
-- numbers live in lib/report-labels.ts (REPORT_RULES) and are passed in.
--
-- Apply BEFORE the deploy. The build running today inserts no report, and
-- its admin queue reads and resolves as before (tests/migration-0063.sh);
-- the new build calls file_report() and reads reporter_email, which only
-- exist from here.
-- =====================================================================

-- ---- 0. live may hold duplicates the new indexes would refuse ----------
-- Nothing in the app wrote reports, but the API did let anyone insert.
-- Refuse to apply (and change nothing) rather than pick a winner here.
do $$
declare v_dupes integer;
begin
  select count(*) into v_dupes from (
    select 1 from reports
     where status in ('open', 'reviewing') and reporter_id is not null
     group by reporter_id, target_type, target_id having count(*) > 1
  ) d;
  if v_dupes > 0 then
    raise exception '0063: % reporter/target pair(s) have more than one open report; decide the extra ones in /admin/denuncias, then apply again', v_dupes;
  end if;
end $$;

-- ---- 1. who reported ----------------------------------------------------
-- An account (reporter_id) or a confirmed email (reporter_email), never
-- both. Both null: an old anonymous row, or an account since deleted
-- (on delete set null), or an email cleared after retention.
alter table reports add column reporter_email citext;
alter table reports add constraint reports_one_reporter
  check (reporter_id is null or reporter_email is null);
alter table reports add constraint reports_reporter_email_shape
  check (reporter_email is null or (char_length(reporter_email) between 3 and 254 and reporter_email ~ '^[^@\s]+@[^@\s]+$'));
-- The form allows 1000 characters. NOT VALID: rows from before are not
-- re-checked, every new one is.
alter table reports add constraint reports_detail_length
  check (detail is null or char_length(detail) <= 1000) not valid;

comment on column reports.reporter_email is
  'A visitor''s confirmed email (slice 58). Admins only (reports_admin_read). Cleared by '
  'purge_report_data() a retention period after the report is resolved.';

-- One OPEN report per reporter per target. A resolved one does not count:
-- the same person may report the same thing again later.
create unique index reports_one_open_per_account
  on reports (reporter_id, target_type, target_id)
  where status in ('open', 'reviewing') and reporter_id is not null;
-- citext: the same address in any case is the same reporter.
create unique index reports_one_open_per_email
  on reports (reporter_email, target_type, target_id)
  where status in ('open', 'reviewing') and reporter_email is not null;
-- The retention sweep's lookup.
create index reports_email_retention_idx
  on reports (resolved_at) where reporter_email is not null;

-- ---- 2. nobody inserts directly -------------------------------------------
drop policy if exists reports_insert_any on reports;
revoke insert on reports from anon, authenticated;

-- ---- 3. a visitor's report, waiting for its email to be confirmed ---------
create table report_confirmations (
  id           uuid primary key default gen_random_uuid(),
  -- sha256 of the token mailed to the visitor, hex. The token itself is
  -- never stored: a leaked table confirms nothing.
  token_hash   text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  email        citext not null
                 check (char_length(email) between 3 and 254 and email ~ '^[^@\s]+@[^@\s]+$'),
  -- A visitor may report what the public sees; a booking only by its parties.
  target_type  text not null check (target_type in ('provider', 'review', 'media')),
  target_id    uuid not null,
  reason       text not null check (reason in
                 ('fake_listing', 'misleading_photos', 'fake_review',
                  'no_show', 'offensive', 'wrong_info', 'other')),
  detail       text check (detail is null or char_length(detail) <= 1000),
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  confirmed_at timestamptz,
  report_id    uuid references reports(id) on delete set null,
  constraint report_confirmations_window
    check (expires_at > created_at and expires_at <= created_at + interval '7 days')
);

create index report_confirmations_expiry_idx on report_confirmations (expires_at);

comment on table report_confirmations is
  'A visitor''s report waiting for its email to be confirmed (slice 58). service_role only: '
  'RLS on, no policy, no grant to anon or authenticated. Deleted at expires_at by purge_report_data().';

alter table report_confirmations enable row level security;
-- No policy on purpose (tests/sql/10_catalog_rules.sql names it), and no
-- grant either: what a table is born with after 0062 still lets anon and
-- authenticated insert, which RLS alone would then have to refuse.
revoke all on report_confirmations from anon, authenticated;

-- ---- 4. what may be reported, by whom --------------------------------------
-- p_reporter null: a visitor. Public things only: a published supplier, a
-- published review of one, a photo of one. A booking only by its client or
-- the owner of its supplier. Not SECURITY DEFINER and callable by no
-- session role: it runs inside the functions below, as their owner.
create or replace function report_target_ok(p_target_type text, p_target_id uuid, p_reporter uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  select case p_target_type
    when 'provider' then provider_is_public(p_target_id)
    when 'review' then exists (
      select 1 from reviews r
       where r.id = p_target_id and r.status = 'published' and provider_is_public(r.provider_id))
    when 'media' then exists (
      select 1 from media m where m.id = p_target_id and provider_is_public(m.provider_id))
    when 'booking' then p_reporter is not null and exists (
      select 1 from bookings b
       where b.id = p_target_id
         and (b.client_id = p_reporter
              or exists (select 1 from providers p where p.id = b.provider_id and p.owner_id = p_reporter)))
    else false
  end;
$$;

revoke all on function report_target_ok(text, uuid, uuid) from public, anon, authenticated;

-- ---- 5. an account files a report ------------------------------------------
-- Returns 'filed', or 'duplicate' when this person already has an open
-- report of this target. Refusals are named (constraint = ...) so the
-- server can say which: report_needs_account, report_needs_verified_email,
-- report_target_invalid, report_detail_too_long, report_reason_invalid.
create or replace function file_report(
  p_target_type text, p_target_id uuid, p_reason text, p_detail text default null
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_profile  profiles%rowtype;
  v_detail   text := nullif(btrim(coalesce(p_detail, '')), '');
  v_id       uuid;
begin
  if v_uid is null then
    raise exception 'sign in to report'
      using errcode = 'insufficient_privilege', constraint = 'report_needs_account';
  end if;
  select * into v_profile from profiles where id = v_uid;
  if not found or v_profile.status <> 'active' then
    raise exception 'only an active account may report'
      using errcode = 'insufficient_privilege', constraint = 'report_needs_account';
  end if;
  if not v_profile.email_verified then
    raise exception 'confirm your email before reporting'
      using errcode = 'insufficient_privilege', constraint = 'report_needs_verified_email';
  end if;
  if p_reason is null or p_reason not in ('fake_listing', 'misleading_photos', 'fake_review',
                                          'no_show', 'offensive', 'wrong_info', 'other') then
    raise exception 'unknown reason %', p_reason
      using errcode = 'check_violation', constraint = 'report_reason_invalid';
  end if;
  if char_length(coalesce(v_detail, '')) > 1000 then
    raise exception 'a report''s detail has at most 1000 characters'
      using errcode = 'check_violation', constraint = 'report_detail_too_long';
  end if;
  if p_target_id is null or not report_target_ok(p_target_type, p_target_id, v_uid) then
    raise exception 'nothing to report here'
      using errcode = 'check_violation', constraint = 'report_target_invalid';
  end if;

  insert into reports (reporter_id, target_type, target_id, reason, detail)
  values (v_uid, p_target_type, p_target_id, p_reason, v_detail)
  on conflict (reporter_id, target_type, target_id)
     where status in ('open', 'reviewing') and reporter_id is not null
  do nothing
  returning id into v_id;

  return case when v_id is null then 'duplicate' else 'filed' end;
end $$;

comment on function file_report(text, uuid, text, text) is
  'The only way a signed-in account files a report (slice 58). reporter_id is auth.uid(); the '
  'account must be active with a verified email; the target must be reportable by it '
  '(report_target_ok). Returns filed, or duplicate when its own report of the target is still open.';

revoke all on function file_report(text, uuid, text, text) from public, anon;
grant execute on function file_report(text, uuid, text, text) to authenticated;

-- ---- 6. a visitor's report waits for its email ------------------------------
-- The server generates the token, mails it, and passes only its hash.
-- Returns 'pending', or 'duplicate' when this email already has an open
-- report of this target. Refusals as file_report's.
create or replace function request_report_confirmation(
  p_email text, p_target_type text, p_target_id uuid, p_reason text, p_detail text,
  p_token_hash text, p_valid_hours integer
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email  citext := lower(btrim(coalesce(p_email, '')));
  v_detail text := nullif(btrim(coalesce(p_detail, '')), '');
begin
  if p_reason is null or p_reason not in ('fake_listing', 'misleading_photos', 'fake_review',
                                          'no_show', 'offensive', 'wrong_info', 'other') then
    raise exception 'unknown reason %', p_reason
      using errcode = 'check_violation', constraint = 'report_reason_invalid';
  end if;
  if char_length(coalesce(v_detail, '')) > 1000 then
    raise exception 'a report''s detail has at most 1000 characters'
      using errcode = 'check_violation', constraint = 'report_detail_too_long';
  end if;
  if p_target_type not in ('provider', 'review', 'media')
     or p_target_id is null or not report_target_ok(p_target_type, p_target_id, null) then
    raise exception 'nothing a visitor can report here'
      using errcode = 'check_violation', constraint = 'report_target_invalid';
  end if;
  if exists (select 1 from reports
              where reporter_email = v_email and target_type = p_target_type
                and target_id = p_target_id and status in ('open', 'reviewing')) then
    return 'duplicate';
  end if;

  insert into report_confirmations (token_hash, email, target_type, target_id, reason, detail, expires_at)
  values (p_token_hash, v_email, p_target_type, p_target_id, p_reason, v_detail,
          now() + make_interval(hours => p_valid_hours));
  return 'pending';
end $$;

comment on function request_report_confirmation(text, text, uuid, text, text, text, integer) is
  'A visitor''s report, held until its email is confirmed (slice 58). service_role only. Returns '
  'pending, or duplicate when the email already has an open report of the target.';

revoke all on function request_report_confirmation(text, text, uuid, text, text, text, integer)
  from public, anon, authenticated;
grant execute on function request_report_confirmation(text, text, uuid, text, text, text, integer)
  to service_role;

-- ---- 7. the link is used --------------------------------------------------
-- Returns 'confirmed' (also the second time: harmless), 'duplicate' (the
-- email already has an open report of the target), 'expired', 'gone' (the
-- target is no longer public) or 'unknown'. The row stays until its
-- expiry so a second click reads 'confirmed', then the sweep deletes it.
create or replace function confirm_report(p_token_hash text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row report_confirmations%rowtype;
  v_id  uuid;
begin
  select * into v_row from report_confirmations where token_hash = p_token_hash for update;
  if not found then
    return 'unknown';
  end if;
  if v_row.confirmed_at is not null then
    return 'confirmed';
  end if;
  if v_row.expires_at <= now() then
    return 'expired';
  end if;
  if not report_target_ok(v_row.target_type, v_row.target_id, null) then
    return 'gone';
  end if;

  insert into reports (reporter_email, target_type, target_id, reason, detail)
  values (v_row.email, v_row.target_type, v_row.target_id, v_row.reason, v_row.detail)
  on conflict (reporter_email, target_type, target_id)
     where status in ('open', 'reviewing') and reporter_email is not null
  do nothing
  returning id into v_id;

  update report_confirmations set confirmed_at = now(), report_id = v_id where id = v_row.id;
  return case when v_id is null then 'duplicate' else 'confirmed' end;
end $$;

comment on function confirm_report(text) is
  'Turns a confirmed visitor report into a report with reporter_email (slice 58). service_role only. '
  'Idempotent: a second call with the same token returns confirmed and writes nothing.';

revoke all on function confirm_report(text) from public, anon, authenticated;
grant execute on function confirm_report(text) to service_role;

-- ---- 8. retention ------------------------------------------------------------
create or replace function purge_report_data(p_email_retention_days integer)
returns table (pending_deleted integer, emails_cleared integer)
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_email_retention_days is null or p_email_retention_days < 1 then
    raise exception 'a retention period of at least one day'
      using errcode = 'check_violation';
  end if;
  delete from report_confirmations where expires_at <= now();
  get diagnostics pending_deleted = row_count;
  -- Not an audited column (reports_audit watches status, resolved_by and
  -- resolution_note), so this writes no audit row.
  update reports set reporter_email = null
   where reporter_email is not null
     and status in ('upheld', 'dismissed')
     and resolved_at < now() - make_interval(days => p_email_retention_days);
  get diagnostics emails_cleared = row_count;
  return next;
end $$;

comment on function purge_report_data(integer) is
  'Scheduled job (slice 58): deletes expired pending visitor reports and clears visitor emails on '
  'reports resolved more than p_email_retention_days ago. service_role only.';

revoke all on function purge_report_data(integer) from public, anon, authenticated;
grant execute on function purge_report_data(integer) to service_role;
