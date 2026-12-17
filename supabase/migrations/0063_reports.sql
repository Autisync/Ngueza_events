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
-- Limits: file_report() counts each account's reports itself (5 an hour,
-- 20 a day, mirrored in REPORT_RULES), because a signed-in user can call
-- it straight through PostgREST with their own JWT and skip anything the
-- server counts. request_report_confirmation() counts each mailbox (3 an
-- hour, 10 a day, also in REPORT_RULES) in the same call that holds the
-- report, so a spent allowance costs the same work as a fresh one. The
-- per-IP limit is the server's (lib/rate-limit.ts).
--
-- What a visitor is told never depends on whether that email already
-- reported the target: request_report_confirmation() holds every report
-- and the server mails every link (within the mailbox's allowance, which
-- never shows either). Only whoever opens the link learns it was a
-- duplicate. Otherwise the form would be a yes/no oracle a supplier could
-- feed its clients' addresses to (slice 58 review).
--
-- An account report names its reporter by profiles.email, so that column
-- must be the address the person signs in with: from here a user can no
-- longer rewrite it (profiles_guard_account), and any rewritten before is
-- put back from auth.users (section 0, slice 58 review).
--
-- Apply BEFORE the deploy. The build running today inserts no report, and
-- its admin queue reads and resolves as before (tests/migration-0063.sh);
-- the new build calls file_report() and reads reporter_email, which only
-- exist from here.
-- =====================================================================

-- ---- 0. the account a report names is the account that signed in --------
-- file_report() names the reporter by profiles.email, and the admin queue
-- shows that address as a verified reporter. Until here a signed-in user
-- could rewrite their own profiles.email (profiles_self_update, and the
-- column grant) to any address, an NGUEZA staff address included, and then
-- report "as" that address. The real address lives in auth.users and is
-- copied by 0016's handle_auth_user_updated(), a SECURITY DEFINER trigger
-- that this guard lets through (current_user is then its owner). So the
-- email joins status and the verified flags as something only an
-- administrator or a server path may change.
create or replace function profiles_guard_account()
returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') and not is_admin()
     and (new.status         is distinct from old.status
       or new.email          is distinct from old.email
       or new.email_verified is distinct from old.email_verified
       or new.phone_verified is distinct from old.phone_verified
       or new.deleted_at     is distinct from old.deleted_at) then
    raise exception 'only an administrator may change an account''s email, status or verification'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

revoke all on function profiles_guard_account() from public, anon, authenticated;

-- An address rewritten before 0063 goes back to the one the person signs
-- in with (scripts/live-migration-status.sh counts them first, read-only).
-- No audit row: profiles_audit watches status and role only.
--
-- Two steps, because profiles_email_key is checked row by row: if B moved
-- its profile email away and D then took B's real address, one UPDATE
-- would restore B onto an address D still holds and abort 0063. So every
-- drifted row first moves to an address nobody can hold (the .invalid
-- top-level domain is reserved, and the id makes it unique), and only
-- then takes its auth address. Both in this migration's transaction.
update profiles p
   set email = p.id::text || '@restore.invalid'
  from auth.users u
 where u.id = p.id and u.email is not null and p.email is distinct from u.email;
update profiles p
   set email = u.email
  from auth.users u
 where u.id = p.id and u.email is not null and p.email is distinct from u.email;

-- ---- 1. who reported ----------------------------------------------------
-- An account (reporter_id) or a confirmed email (reporter_email), never
-- both. Both null: an old anonymous row, or an account since deleted
-- (on delete set null), or an email cleared after retention.
alter table reports add column reporter_email citext;
alter table reports add constraint reports_one_reporter
  check (reporter_id is null or reporter_email is null);
-- A bare address only: no display name, comment, list or quoting
-- ("x<a@b.c>", "(c)a@b.c", "a,b@c.d"), which a mailer would parse into a
-- different mailbox than the string the limits and the duplicate check
-- see. Same pattern as lib/report-labels.ts REPORT_EMAIL and as
-- report_confirmations below.
alter table reports add constraint reports_reporter_email_shape
  check (reporter_email is null or (char_length(reporter_email) between 3 and 254
         and reporter_email ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'));
-- The form allows 1000 characters of detail, and both functions below
-- refuse more. Not a table constraint: Postgres checks a constraint on
-- every UPDATE, even a NOT VALID one, so a longer detail written before
-- 0063 (the open insert allowed any length) would make that report
-- impossible to resolve.

-- Whether the database established who reported. True only for a row
-- written by file_report() (the session's account) or confirm_report()
-- (an email whose owner opened the link). Every row from before 0063 is
-- false: reports_insert_any let anyone write any reporter_id, so the
-- account on an old row may not be the person who reported. The admin
-- queue says so.
alter table reports add column reporter_verified boolean not null default false;
comment on column reports.reporter_verified is
  'True when the reporter was established by file_report() or confirm_report() (slice 58). False '
  'for rows from before 0063, whose reporter_id anyone could choose.';

comment on column reports.reporter_email is
  'A visitor''s confirmed email (slice 58). Admins only (reports_admin_read). Cleared by '
  'purge_report_data() a retention period after the report is resolved.';

-- One OPEN report per reporter per target. A resolved one does not count:
-- the same person may report the same thing again later. Nor does a row
-- from before 0063 (reporter_verified false): anyone could have written it
-- in this account's name, and it must not answer "duplicate" to the
-- account's own report. That is also why 0063 needs no pre-flight over
-- old duplicates: none of them is in this index.
create unique index reports_one_open_per_account
  on reports (reporter_id, target_type, target_id)
  where status in ('open', 'reviewing') and reporter_id is not null and reporter_verified;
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
                 check (char_length(email) between 3 and 254
                        and email ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'),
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

-- One mailbox, however it is spelt: lower case, without a +tag, and for
-- Gmail without dots (Gmail delivers all of those to the same inbox).
-- confirm_report() uses it so one person cannot hold several open reports
-- of one target under variants of one address, and
-- request_report_confirmation() keys the per-mailbox limit on it.
-- Callable by no session role, like report_target_ok().
create or replace function report_email_key(p_email text)
returns text
language sql
immutable
strict
set search_path = pg_catalog
as $$
  select case when s.domain in ('gmail.com', 'googlemail.com')
              then replace(s.local, '.', '') || '@gmail.com'
              else s.local || '@' || s.domain end
    from (select split_part(split_part(lower(btrim(p_email)), '@', 1), '+', 1) as local,
                 split_part(lower(btrim(p_email)), '@', 2) as domain) s;
$$;

revoke all on function report_email_key(text) from public, anon, authenticated;

-- ---- 5. an account files a report ------------------------------------------
-- Returns 'filed'; 'duplicate' when this person already has an open
-- report of this target; 'limited' once the account has reported 5 times
-- this hour or 20 today (REPORT_RULES.accountPerHour / accountPerDay;
-- every call that gets this far counts, a duplicate included). Refusals
-- are named (constraint = ...) so the server can say which:
-- report_needs_account, report_needs_verified_email,
-- report_target_invalid, report_detail_too_long, report_reason_invalid.
--
-- The limit is here, not only in the server, because authenticated can
-- call this function directly. Bucket names and key hashing are
-- lib/rate-limit.ts's (sha256 of bucket, a zero byte, the key), so both
-- sides would count in the same rate_limit_hits rows.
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
  -- A browser sends a textarea's line breaks as CRLF; count each as one.
  v_detail   text := nullif(btrim(replace(coalesce(p_detail, ''), E'\r\n', E'\n')), '');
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

  if not rate_limit_hit('report:account:h',
           encode(sha256(convert_to('report:account:h', 'UTF8') || '\x00'::bytea || convert_to(v_uid::text, 'UTF8')), 'hex'),
           5, 3600)
     or not rate_limit_hit('report:account:d',
           encode(sha256(convert_to('report:account:d', 'UTF8') || '\x00'::bytea || convert_to(v_uid::text, 'UTF8')), 'hex'),
           20, 86400) then
    return 'limited';
  end if;

  insert into reports (reporter_id, reporter_verified, target_type, target_id, reason, detail)
  values (v_uid, true, p_target_type, p_target_id, p_reason, v_detail)
  on conflict (reporter_id, target_type, target_id)
     where status in ('open', 'reviewing') and reporter_id is not null and reporter_verified
  do nothing
  returning id into v_id;

  return case when v_id is null then 'duplicate' else 'filed' end;
end $$;

comment on function file_report(text, uuid, text, text) is
  'The only way a signed-in account files a report (slice 58). reporter_id is auth.uid(); the '
  'account must be active with a verified email; the target must be reportable by it '
  '(report_target_ok). Returns filed; duplicate when its own report of the target is still open; '
  'limited past 5 an hour or 20 a day.';

revoke all on function file_report(text, uuid, text, text) from public, anon;
grant execute on function file_report(text, uuid, text, text) to authenticated;

-- ---- 6. a visitor's report waits for its email ------------------------------
-- The server generates the token and passes only its hash. outcome is
-- 'pending', always: whether or not this email already has an open report
-- of the target (confirm_report() tells the duplicate to whoever opens the
-- link), and whether or not its mailbox is past its allowance. send_mail
-- says whether the server mails the link: false past 3 attempts this hour
-- or 10 today for this mailbox, however spelt (report_email_key;
-- REPORT_RULES.mailboxPerHour / mailboxPerDay).
--
-- Both cases do the same work here, the count and the insert, so neither
-- the answer nor how long it takes tells a prober that an address used
-- the form (slice 58 verification). Past the allowance the report is held
-- like any other, but its link is never mailed, so nobody can confirm it,
-- and the sweep deletes it at its expiry like every pending report.
-- Bucket names and key hashing are lib/rate-limit.ts's. Refusals as
-- file_report's, checked before anything is counted.
create or replace function request_report_confirmation(
  p_email text, p_target_type text, p_target_id uuid, p_reason text, p_detail text,
  p_token_hash text, p_valid_hours integer,
  out outcome text, out send_mail boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email  citext := lower(btrim(coalesce(p_email, '')));
  v_detail text := nullif(btrim(replace(coalesce(p_detail, ''), E'\r\n', E'\n')), '');
  v_key    text;
  v_hour   boolean;
  v_day    boolean;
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

  -- Both windows are counted on every call, as lib/rate-limit.ts allowAll
  -- does: an attempt refused by one still uses up the other.
  v_key  := coalesce(report_email_key(v_email::text), '');
  v_hour := rate_limit_hit('report:email:h',
              encode(sha256(convert_to('report:email:h', 'UTF8') || '\x00'::bytea || convert_to(v_key, 'UTF8')), 'hex'),
              3, 3600);
  v_day  := rate_limit_hit('report:email:d',
              encode(sha256(convert_to('report:email:d', 'UTF8') || '\x00'::bytea || convert_to(v_key, 'UTF8')), 'hex'),
              10, 86400);

  insert into report_confirmations (token_hash, email, target_type, target_id, reason, detail, expires_at)
  values (p_token_hash, v_email, p_target_type, p_target_id, p_reason, v_detail,
          now() + make_interval(hours => p_valid_hours));
  outcome   := 'pending';
  send_mail := v_hour and v_day;
end $$;

comment on function request_report_confirmation(text, text, uuid, text, text, text, integer) is
  'A visitor''s report, held until its email is confirmed (slice 58). service_role only. outcome is '
  'pending whether or not the email already reported the target (confirm_report says so) and whether '
  'or not its mailbox is past 3 an hour / 10 a day; send_mail is false past that, and the server then '
  'mails nothing. Same work either way.';

revoke all on function request_report_confirmation(text, text, uuid, text, text, text, integer)
  from public, anon, authenticated;
grant execute on function request_report_confirmation(text, text, uuid, text, text, text, integer)
  to service_role;

-- ---- 7. the link is used --------------------------------------------------
-- Returns 'confirmed', 'duplicate' (the same mailbox, however spelt,
-- already has an open report of the target), 'expired', 'gone' (the
-- target is no longer public) or 'unknown'. A second click while the link
-- is valid repeats the first answer and writes nothing. The row stays
-- until its expiry, then the sweep deletes it, confirmed or not (it holds
-- the email); a press after that says 'unknown', like any spent link.
create or replace function confirm_report(p_token_hash text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row report_confirmations%rowtype;
  v_id  uuid;
  v_key text;
begin
  select * into v_row from report_confirmations where token_hash = p_token_hash for update;
  if not found then
    return 'unknown';
  end if;
  if v_row.confirmed_at is not null then
    return case when v_row.report_id is null then 'duplicate' else 'confirmed' end;
  end if;
  if v_row.expires_at <= now() then
    return 'expired';
  end if;
  if not report_target_ok(v_row.target_type, v_row.target_id, null) then
    return 'gone';
  end if;

  -- Two links for one target under variants of one mailbox, confirmed at
  -- once, must not both pass the check below: serialise on the pair.
  v_key := report_email_key(v_row.email::text);
  perform pg_advisory_xact_lock(
    hashtextextended('report_confirm:' || v_key || ':' || v_row.target_type || ':' || v_row.target_id::text, 0));
  if exists (select 1 from reports r
              where r.target_type = v_row.target_type and r.target_id = v_row.target_id
                and r.status in ('open', 'reviewing') and r.reporter_email is not null
                and report_email_key(r.reporter_email::text) = v_key) then
    update report_confirmations set confirmed_at = now(), report_id = null where id = v_row.id;
    return 'duplicate';
  end if;

  -- reports_one_open_per_email stays the backstop for the exact address.
  insert into reports (reporter_email, reporter_verified, target_type, target_id, reason, detail)
  values (v_row.email, true, v_row.target_type, v_row.target_id, v_row.reason, v_row.detail)
  on conflict (reporter_email, target_type, target_id)
     where status in ('open', 'reviewing') and reporter_email is not null
  do nothing
  returning id into v_id;

  update report_confirmations set confirmed_at = now(), report_id = v_id where id = v_row.id;
  return case when v_id is null then 'duplicate' else 'confirmed' end;
end $$;

comment on function confirm_report(text) is
  'Turns a confirmed visitor report into a report with reporter_email (slice 58). service_role only. '
  'Idempotent while the link is valid: a second call with the same token repeats the first answer '
  'and writes nothing. After expires_at the sweep deletes the row and the answer is unknown.';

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
