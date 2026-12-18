-- =====================================================================
-- 0065 — every account accepts the terms and states it is 18 or over,
-- whichever way it was created (slice 41c)
--
-- Until here only the email sign-up form recorded acceptance (0042,
-- lib/legal.ts recordSignupAcceptance) and asked for the 18+ statement, and
-- the statement itself was recorded nowhere: the checkbox carried it, the
-- database kept only the terms and privacy rows. An account created with
-- Google skipped both. Owner decision (17 December 2026): after the first
-- sign-in, a one-time screen that cannot be skipped asks for both, and
-- records them exactly as the email form does.
--
-- What this adds:
--   1. age_confirmations: one row per account that stated it is 18 or
--      over, and when. Written by the server at email sign-up and by
--      accept_signup_terms(); no session role inserts, changes or removes
--      a row.
--   2. signup_requirements_missing(profile): what an account still lacks,
--      of 'terms', 'privacy' and 'age'. A kind with no version in force is
--      not required. Any version counts: the screen is one-time, and a
--      new version does not by itself ask everyone again.
--   3. accept_signup_terms(documents, adult): the screen's one write. It
--      records, for the caller only, the missing kinds at the versions the
--      screen showed (refused if one is no longer in force) and the 18+
--      statement, in one transaction.
--   4. require_signup_acceptance(): a BEFORE INSERT trigger on the writes
--      that commit an account to someone else: bookings, quote requests,
--      quote offers, reviews, reports and supplier registration. A signed-in
--      user can reach these through PostgREST with the public anon key and
--      their own token, skipping the app entirely; without this the screen
--      could be skipped with curl.
--
-- Administrators are exempt everywhere (the screen, the trigger): they are
-- NGUEZA's staff accounts, created by scripts/bootstrap-admin.sh or
-- promoted in /admin/utilizadores, and the console must not stop behind a
-- marketplace screen during an incident. A demoted administrator is an
-- ordinary account again and sees the screen.
--
-- No backfill. Every existing account without these records sees the
-- screen once on its next visit, email sign-ups included: the 18+
-- statement was never recorded, and a record cannot be invented from the
-- date the checkbox text changed.
--
-- Apply AFTER the deploy. Once applied, no account may book, ask for
-- quotes, review, report or register a business until it has stated it
-- is 18 or over, and no account has yet (the statement was never
-- recorded): the build running today has no screen, so its people would
-- meet an error page. The slice-41c build works on a database without
-- 0065 (lib/legal.ts acceptanceSchemaReady: until it is applied, nobody
-- is asked, as today) and sends each account to the screen from the
-- first request after it is.
-- =====================================================================

-- ---- 1. the 18+ statement --------------------------------------------------
create table age_confirmations (
  profile_id    uuid primary key references profiles(id) on delete cascade,
  confirmed_at  timestamptz not null default now()
);

comment on table age_confirmations is
  'Accounts that stated they are 18 or over, and when (slice 41c). Server-written only.';

alter table age_confirmations enable row level security;
create policy age_confirmations_own_read on age_confirmations
  for select using (profile_id = auth.uid() or is_admin());

-- Read only, for the person and administrators. Nobody but the server
-- writes: accept_signup_terms() (SECURITY DEFINER) and the email sign-up
-- (service_role).
revoke all on age_confirmations from anon, authenticated;
grant select on age_confirmations to authenticated;

-- ---- 2. what an account still lacks ----------------------------------------
-- INVOKER on purpose: as a signed-in user it sees only that user's rows
-- (RLS), so asking about someone else answers "everything", never a fact
-- about them. The server (service_role) and the trigger below ask about
-- the account acting.
create or replace function signup_requirements_missing(p_profile uuid)
returns text[] language sql stable set search_path = public as $$
  select coalesce(array_agg(m.k order by m.ord), '{}')
    from (
      select r.k, r.ord
        from unnest(array['terms', 'privacy']) with ordinality as r(k, ord)
       where exists (select 1 from legal_current c where c.kind = r.k)
         and not exists (
           select 1 from legal_acceptances a join legal_documents d on d.id = a.document_id
            where a.profile_id = p_profile and d.kind = r.k)
      union all
      select 'age', 3
       where not exists (select 1 from age_confirmations g where g.profile_id = p_profile)
    ) m;
$$;

comment on function signup_requirements_missing(uuid) is
  'Of terms, privacy and age, what this account has not yet accepted or stated (slice 41c).';

revoke all on function signup_requirements_missing(uuid) from public, anon;
grant execute on function signup_requirements_missing(uuid) to authenticated, service_role;

-- ---- 3. the screen's write -------------------------------------------------
-- p_documents: the ids of the versions the screen linked to. A kind still
-- missing must be accepted at the version in force now, and that version
-- must be one the screen showed: if a new version took effect in between,
-- the person is asked again rather than recorded against a text they were
-- not shown (signup_acceptance_stale). p_adult must be true while the 18+
-- statement is missing (signup_acceptance_age). Returns what is still
-- missing afterwards: '{}'.
create or replace function accept_signup_terms(p_documents uuid[], p_adult boolean)
returns text[] language plpgsql security definer set search_path = public as $$
declare
  v_uid     uuid := auth.uid();
  v_missing text[];
  v_kind    text;
  v_doc     uuid;
begin
  if v_uid is null then
    raise exception 'sign in first' using errcode = 'insufficient_privilege';
  end if;
  -- One at a time per account: a double press records once.
  perform 1 from profiles where id = v_uid and status = 'active' for update;
  if not found then
    raise exception 'this account is not active' using errcode = 'insufficient_privilege';
  end if;

  v_missing := signup_requirements_missing(v_uid);

  if 'age' = any(v_missing) and p_adult is not true then
    raise exception 'the 18+ statement is required'
      using errcode = 'check_violation', constraint = 'signup_acceptance_age';
  end if;

  foreach v_kind in array v_missing loop
    continue when v_kind = 'age';
    select id into v_doc from legal_current where kind = v_kind;
    if v_doc is null or not (v_doc = any(coalesce(p_documents, '{}'))) then
      raise exception 'the % version in force is not the one shown', v_kind
        using errcode = 'check_violation', constraint = 'signup_acceptance_stale';
    end if;
    insert into legal_acceptances (profile_id, document_id, context)
    values (v_uid, v_doc, 'signup');
  end loop;

  if 'age' = any(v_missing) then
    insert into age_confirmations (profile_id) values (v_uid) on conflict (profile_id) do nothing;
  end if;

  return signup_requirements_missing(v_uid);
end $$;

comment on function accept_signup_terms(uuid[], boolean) is
  'Records the caller''s acceptance of the terms and privacy versions shown and the 18+ statement (slice 41c).';

revoke all on function accept_signup_terms(uuid[], boolean) from public, anon;
grant execute on function accept_signup_terms(uuid[], boolean) to authenticated;

-- ---- 4. the database refuses key writes until then ------------------------
-- The account acting is auth.uid(): a signed-in session writing directly,
-- or through a SECURITY DEFINER function it called (file_report() inserts
-- reports as the function's owner, with the caller's auth.uid()). Visitors
-- (no auth.uid()), the server (service_role) and migrations pass, as do
-- administrators. INVOKER, so is_admin() and auth.uid() are the caller's.
--
-- INSERT only. Each of these creates a commitment towards someone else. A
-- state change to something that already exists (a supplier answering a
-- booking made before this slice) stays possible, so nothing in flight is
-- stranded; the app sends that account to the screen first anyway.
create or replace function require_signup_acceptance()
returns trigger language plpgsql set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or current_user = 'service_role' or is_admin() then
    return new;
  end if;
  if cardinality(signup_requirements_missing(v_uid)) > 0 then
    raise exception 'accept the terms and confirm you are 18 or over first'
      using errcode = 'check_violation', constraint = 'signup_acceptance_required';
  end if;
  return new;
end $$;

revoke all on function require_signup_acceptance() from public, anon, authenticated;

create trigger bookings_require_signup_acceptance
  before insert on bookings for each row execute function require_signup_acceptance();
create trigger quote_requests_require_signup_acceptance
  before insert on quote_requests for each row execute function require_signup_acceptance();
create trigger quote_offers_require_signup_acceptance
  before insert on quote_offers for each row execute function require_signup_acceptance();
create trigger reviews_require_signup_acceptance
  before insert on reviews for each row execute function require_signup_acceptance();
create trigger reports_require_signup_acceptance
  before insert on reports for each row execute function require_signup_acceptance();
create trigger providers_require_signup_acceptance
  before insert on providers for each row execute function require_signup_acceptance();
