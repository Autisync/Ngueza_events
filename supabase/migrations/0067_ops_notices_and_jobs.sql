-- =====================================================================
-- 0067 — operational notices and jobs (slice 35b)
--
-- Three gaps the owner closed on 17 December 2026:
--
-- A. A suspended account was told nothing. A supplier's listing already
--    gets `provider_suspended` (0019), but suspending the account behind
--    it (profiles.status, from /admin) sent no email, carried no reason
--    and gave no way to appeal. Now an administrator gives a reason the
--    person will read, and the outbox sends exactly one email on
--    suspension (the reason, and how to appeal) and one on reinstatement.
--
-- B. Nothing deleted the newsletter rows of people who left. A row
--    unsubscribed more than 30 days ago is now deleted by a daily job,
--    with its consent trail (cascade, as 0013 allows). The job has its
--    own heartbeat in job_runs/job_health() like the other two.
--
-- C. A client who said "não recebi" to a supplier's refund statement
--    (refund_attestations.client_response = 'disputed', 0045) reached
--    the supplier only. Now the dispute opens a help request for the
--    team, once, linked to the statement, with a deadline to answer
--    taken from an administrator-editable setting (48 hours by default).
--
-- No amount of money and no refund behaviour changes here: refund
-- statements are read, never written.
-- =====================================================================

-- Several slices widen the same CHECK lists (the outbox's kinds, the
-- audit trail's targets). Rebuild each from what the database holds now
-- plus what this migration adds, so applying the neighbouring migrations
-- in any order never drops a value another one added (the pattern of
-- 0061, section 5). Postgres prints an IN list as ARRAY['a'::text, ...];
-- it is read back from there and written as an IN list again.
create function pg_temp.widen_in_check(p_table regclass, p_constraint text, p_column text, p_add text[])
returns void language plpgsql as $$
declare
  v_values text[];
begin
  select array_agg(distinct m[1]) into v_values
    from pg_constraint c,
         regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') as m
   where c.conname = p_constraint and c.conrelid = p_table;
  if v_values is null or cardinality(v_values) < 2 then
    raise exception 'could not read % (found %)', p_constraint, v_values;
  end if;
  v_values := array(select distinct v from unnest(v_values || p_add) v order by v);
  execute format('alter table %s drop constraint %I', p_table, p_constraint);
  execute format('alter table %s add constraint %I check (%I in (%s))',
                 p_table, p_constraint, p_column,
                 (select string_agg(quote_literal(v), ', ' order by v) from unnest(v_values) v));
end $$;

-- =====================================================================
-- A. Suspension notices
-- =====================================================================

-- ---- A1. the reason the person reads ---------------------------------
-- Written by an administrator in the same UPDATE that suspends, and
-- cleared when the account stops being suspended. It is shown to the
-- person (the email, and their own profile row), so it is never an
-- internal note: those stay in admin_notes (0040), which nothing here
-- reads.
alter table profiles add column suspension_reason text
  check (suspension_reason is null or char_length(suspension_reason) between 3 and 1000);

comment on column profiles.suspension_reason is
  'Why the account is suspended, in words the person reads (the suspension email). Null unless status = suspended.';

-- A separate trigger, not another branch of profiles_guard_account():
-- other slices re-create that function, and a re-creation here would
-- silently undo theirs (or theirs this). INVOKER, so current_user is the
-- real caller (the same test profiles_guard_account makes).
create or replace function profiles_suspension_reason()
returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE'
     and current_user in ('authenticated', 'anon') and not is_admin()
     and new.suspension_reason is distinct from old.suspension_reason then
    raise exception 'only an administrator may give a suspension reason'
      using errcode = 'insufficient_privilege';
  end if;
  -- The reason is what the person was emailed when they were suspended
  -- (the outbox sends only on the change of status). Rewriting it while
  -- the account stays suspended would send nothing, yet the console
  -- would show the new text as the one sent; so from a session it is
  -- fixed until the suspension ends. To say something else, reinstate
  -- and suspend again, which emails the new reason.
  if tg_op = 'UPDATE'
     and current_user in ('authenticated', 'anon')
     and old.status = 'suspended' and new.status = 'suspended'
     and new.suspension_reason is distinct from old.suspension_reason then
    raise exception 'a suspension reason is fixed once emailed; reinstate and suspend again to change it'
      using errcode = 'check_violation', constraint = 'suspension_reason_fixed';
  end if;
  -- A reason belongs to a suspension. Reinstating, erasing or creating
  -- an account clears it, whoever does it, so it is never shown later.
  if new.status <> 'suspended' then
    new.suspension_reason := null;
  end if;
  return new;
end $$;

revoke all on function profiles_suspension_reason() from public, anon, authenticated;

create trigger profiles_suspension_reason
  before insert or update on profiles
  for each row execute function profiles_suspension_reason();

-- An erased account stays erased. Nothing in a session brings a
-- 'deleted' account back, administrators included: profiles_guard_account
-- (0059) lets an administrator set any status, and a hand-made form post
-- could set 'active' on an erased row whose deleted_at stays set (and
-- whose data may already be gone). A server path (service role, a
-- migration) can still correct a mistake by hand. The constraint name
-- reaches lib/admin as the refusal 'deleted'.
create or replace function profiles_guard_erased()
returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon')
     and old.status = 'deleted' and new.status is distinct from 'deleted' then
    raise exception 'an erased account cannot be reactivated or suspended'
      using errcode = 'check_violation', constraint = 'admin_status_deleted';
  end if;
  return new;
end $$;

revoke all on function profiles_guard_erased() from public, anon, authenticated;

create trigger profiles_guard_erased
  before update of status on profiles
  for each row execute function profiles_guard_erased();

-- The audit trail records the reason with the change of status, under
-- the administrator's name (0018 watched status and role only).
drop trigger profiles_audit on profiles;
create trigger profiles_audit
  after update on profiles
  for each row execute function audit_changes('profile', 'status', 'role', 'suspension_reason');

-- ---- A2. the two emails ---------------------------------------------
select pg_temp.widen_in_check('public.notification_outbox', 'notification_outbox_kind_check', 'kind',
                              array['account_suspended', 'account_reinstated']);

-- Rides on audit_log, as the supplier notices do (0019): the audit row
-- exists only when status actually changed, so a second click or a
-- replayed form, which changes nothing, writes no audit row and sends
-- nothing. The audit row's id is the outbox's idempotency key
-- (source_table, source_id, kind, recipient_id), so a retried trigger
-- cannot enqueue twice either. The context holds the reason and the
-- person's name, nothing else: no administrator, no note.
create or replace function enqueue_account_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old  text := new.before ->> 'status';
  v_new  text := new.after  ->> 'status';
  v_kind text;
begin
  if new.target_type <> 'profile' or v_new is null then
    return null;
  end if;
  v_kind := case
    when v_new = 'suspended' and v_old = 'active'    then 'account_suspended'
    when v_new = 'active'    and v_old = 'suspended' then 'account_reinstated'
    else null  -- 'deleted' is erasure (§37): nobody to write to
  end;
  if v_kind is null then
    return null;
  end if;

  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  select v_kind, p.email, p.id,
         jsonb_build_object(
           'profile_id', p.id,
           'full_name',  p.full_name,
           'reason',     case when v_kind = 'account_suspended' then new.after ->> 'suspension_reason' end),
         'audit_log', new.id
    from profiles p
   where p.id = new.target_id and p.email is not null
  on conflict (source_table, source_id, kind, recipient_id) do nothing;
  return null;
end $$;

revoke all on function enqueue_account_notification() from public, anon, authenticated;

create trigger audit_log_notify_account
  after insert on audit_log
  for each row execute function enqueue_account_notification();

-- =====================================================================
-- B. Newsletter retention and the daily job
-- =====================================================================

-- ---- B1. the purge ----------------------------------------------------
-- Rows unsubscribed more than 30 days ago go, and their consent events
-- with them (on delete cascade; 0013 allows exactly that). Safe to run
-- twice, at once, or on an empty table: a second run finds nothing older
-- than 30 days left. A row an administrator marked unsubscribed without
-- a time counts from its last change.
--
-- Until then an unsubscribed address cannot be put back on the list:
-- subscribe() leaves an existing row as it is and sends nothing, and
-- confirm() moves only a pending row (lib/newsletter.ts). After the
-- purge the address is unknown again; signing it up starts a fresh
-- double opt-in, and nothing is sent to it but that one confirmation.
create or replace function purge_unsubscribed_newsletter()
returns integer
language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  delete from newsletter_subscribers
   where status = 'unsubscribed'
     and coalesce(unsubscribed_at, updated_at) < now() - interval '30 days';
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function purge_unsubscribed_newsletter() from public, anon, authenticated;
grant execute on function purge_unsubscribed_newsletter() to service_role;

-- ---- B2. a third job, with its heartbeat ------------------------------
select pg_temp.widen_in_check('public.job_runs', 'job_runs_job_check', 'job', array['daily']);

-- 0037's function with one more expected job. 'daily' runs once a day
-- (/api/cron/daily) and is stale after 49 hours: two missed runs, and an
-- hour's slack for a slow one. Past two hours the detail reads in hours,
-- not "último sucesso há 1500 min".
create or replace function job_health()
returns table (check_name text, healthy boolean, detail text, last_ok_at timestamptz)
language sql stable security definer set search_path = public as $$
  with last_ok as (
    select job, max(finished_at) as at from job_runs where ok group by job
  ), expected(job, stale_after) as (
    values ('expire', interval '15 minutes'), ('notify', interval '10 minutes'),
           ('daily', interval '49 hours')
  )
  select e.job,
         coalesce(l.at > now() - e.stale_after, false),
         case when l.at is null then 'nunca correu com sucesso'
              when l.at > now() - interval '2 hours'
                then 'último sucesso há ' || floor(extract(epoch from (now() - l.at)) / 60)::text || ' min'
              else 'último sucesso há ' || floor(extract(epoch from (now() - l.at)) / 3600)::text || ' h' end,
         l.at
    from expected e left join last_ok l on l.job = e.job
  union all
  select 'outbox',
         not exists (select 1 from notification_outbox
                      where status in ('pending', 'sending') and created_at < now() - interval '15 minutes')
         and (select count(*) from notification_outbox
               where status = 'failed' and created_at > now() - interval '1 hour') < 5,
         (select count(*) from notification_outbox where status in ('pending', 'sending'))::text
           || ' por enviar, '
           || (select count(*) from notification_outbox
                where status = 'failed' and created_at > now() - interval '1 hour')::text
           || ' falhados na última hora',
         null
  order by 1;
$$;

revoke all on function job_health() from public, anon, authenticated;
grant execute on function job_health() to service_role;

-- =====================================================================
-- C. A client's dispute opens a help request
-- =====================================================================

-- ---- C1. settings an administrator changes at runtime -----------------
-- One row, typed columns (never key/value text), each with its own CHECK.
-- Today it holds one value: how long the team has to answer a help
-- request opened by a dispute. Changing it applies to disputes opened
-- after the change; a request keeps the deadline it was given.
create table platform_settings (
  id                     uuid primary key default gen_random_uuid(),
  singleton              boolean not null default true unique check (singleton),
  dispute_response_hours integer not null default 48
                           check (dispute_response_hours between 1 and 720),
  updated_at             timestamptz not null default now()
);

insert into platform_settings default values;

alter table platform_settings enable row level security;
create policy platform_settings_admin_read on platform_settings
  for select using (is_admin());
create policy platform_settings_admin_update on platform_settings
  for update using (is_admin()) with check (is_admin());

-- Grants match intent (0062): visitors nothing; signed-in users read and
-- change the one value under RLS (administrators only); nobody adds or
-- removes the row.
revoke all on platform_settings from anon;
revoke insert, update, delete on platform_settings from authenticated;
grant update (dispute_response_hours) on platform_settings to authenticated;

create trigger platform_settings_updated_at
  before update on platform_settings
  for each row execute function set_updated_at();

select pg_temp.widen_in_check('public.audit_log', 'audit_log_target_type_check', 'target_type',
                              array['setting']);

create trigger platform_settings_audit
  after update on platform_settings
  for each row execute function audit_changes('setting', 'dispute_response_hours');

-- ---- C2. a help request can belong to a dispute -----------------------
-- One column, one direction: the help request names the refund statement
-- it was opened for, and the statement finds its request by that column
-- (unique, so there is one). A second column on refund_attestations
-- pointing back would be a copy that could disagree with this one.
alter table support_requests
  add column refund_attestation_id bigint references refund_attestations(id) on delete restrict,
  add column respond_by timestamptz;

alter table support_requests
  add constraint support_requests_one_per_dispute unique (refund_attestation_id),
  add constraint support_requests_dispute_has_deadline
    check (refund_attestation_id is null or respond_by is not null);

create index support_requests_respond_by_idx on support_requests (respond_by)
  where status = 'open' and respond_by is not null;

-- Only the database links a request to a dispute or sets its deadline.
-- Without this a client could file a request naming the statement first
-- and take its one slot.
drop policy support_requests_insert on support_requests;
create policy support_requests_insert on support_requests
  for insert to anon, authenticated with check (
    status = 'open' and resolved_at is null and resolved_by is null
    and refund_attestation_id is null and respond_by is null
    and (profile_id is null or profile_id = auth.uid())
  );

-- The link never changes, for anyone: the request and the dispute stay
-- each other's.
create or replace function support_requests_guard_dispute()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.refund_attestation_id is distinct from old.refund_attestation_id then
    raise exception 'a help request''s dispute cannot be changed'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

revoke all on function support_requests_guard_dispute() from public, anon, authenticated;

create trigger support_requests_guard_dispute
  before update on support_requests
  for each row execute function support_requests_guard_dispute();

-- ---- C3. the request itself --------------------------------------------
-- The words of a dispute's help request. Plain text: the team reads the
-- amounts, the method and both parties on the booking's console page,
-- where lib/money formats them (no currency arithmetic or formatting in
-- SQL). Called only from the SECURITY DEFINER code below, so it reads as
-- that code's owner; nobody else may call it.
create or replace function dispute_help_message(p_attestation bigint, p_preamble text)
returns text language sql stable set search_path = public as $$
  select left(
           coalesce(p_preamble || E'\n\n', '')
           || 'O cliente diz que não recebeu a devolução que ' || p.name
           || ' registou na reserva ' || upper(left(b.id::text, 8)) || '.'
           || case when nullif(btrim(ra.client_note), '') is not null
                   then E'\n\nNota do cliente:\n' || btrim(ra.client_note) else '' end,
           4000)
    from refund_attestations ra
    join bookings b  on b.id = ra.booking_id
    join providers p on p.id = b.provider_id
   where ra.id = p_attestation;
$$;

revoke all on function dispute_help_message(bigint, text) from public, anon, authenticated;

-- Opens the request in the same transaction as the client's answer.
-- SECURITY DEFINER: it reads the client's address and the setting, which
-- the client cannot, and writes a request the insert policy refuses to
-- them. ON CONFLICT on the unique link makes it one request per dispute
-- even if the answer were written twice; the 0045 guard already lets a
-- client answer only once, and row locking serialises two at once.
create or replace function open_dispute_help_request()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_hours integer;
begin
  if new.client_response is distinct from 'disputed' or old.client_response = 'disputed' then
    return null;
  end if;
  select dispute_response_hours into v_hours from platform_settings;

  insert into support_requests
    (profile_id, email, topic, booking_ref, message, refund_attestation_id, respond_by)
  select b.client_id, c.email, 'pagamento', upper(left(b.id::text, 8)),
         dispute_help_message(new.id, 'Aberto automaticamente por uma disputa de devolução.'),
         new.id, now() + make_interval(hours => coalesce(v_hours, 48))
    from bookings b
    join profiles c on c.id = b.client_id
   where b.id = new.booking_id
  on conflict (refund_attestation_id) do nothing;
  return null;
end $$;

revoke all on function open_dispute_help_request() from public, anon, authenticated;

create trigger refund_attestations_open_help
  after update of client_response on refund_attestations
  for each row execute function open_dispute_help_request();

-- The team's email for a new request (0038) now carries the deadline, so
-- it can be triaged from the inbox. Otherwise 0038's body unchanged.
create or replace function enqueue_support_request_notification()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  select 'support_request_new', p.email, p.id,
         jsonb_build_object(
           'support_request_id', new.id, 'topic', new.topic, 'email', new.email,
           'booking_ref', new.booking_ref, 'message', left(new.message, 600),
           'respond_by', new.respond_by, 'dispute', new.refund_attestation_id is not null),
         'support_requests', ('x' || substr(md5(new.id::text), 1, 15))::bit(60)::bigint
    from profiles p
   where p.role = 'admin' and p.status = 'active'
  on conflict (source_table, source_id, kind, recipient_id) do nothing;
  return null;
end $$;

-- ---- C4. disputes from before 0067 --------------------------------------
-- Every dispute already recorded gets its request now, once, with a
-- deadline counted from today (scripts/live-migration-status.sh counts
-- them first, read-only). The team is emailed for each, as for a new one.
insert into support_requests
  (profile_id, email, topic, booking_ref, message, refund_attestation_id, respond_by)
select b.client_id, c.email, 'pagamento', upper(left(b.id::text, 8)),
       dispute_help_message(ra.id,
         'Aberto ao activar os pedidos automáticos, para uma disputa registada a '
         || to_char(ra.responded_at at time zone 'Africa/Luanda', 'DD/MM/YYYY') || '.'),
       ra.id, now() + make_interval(hours => (select dispute_response_hours from platform_settings))
  from refund_attestations ra
  join bookings b on b.id = ra.booking_id
  join profiles c on c.id = b.client_id
 where ra.client_response = 'disputed'
on conflict (refund_attestation_id) do nothing;
