-- =====================================================================
-- 0066 — upholding a report can hide what was reported (slice 58c)
--
-- Until here an administrator who upheld a denúncia (/admin/denuncias)
-- changed one column, reports.status, and nothing else: the review, the
-- photograph or the listing stayed exactly where the reporter found it.
--
-- Owner decision (17 December 2026): upholding offers a choice, hide or
-- keep. Hiding is reversible (an administrator restores it), it is in the
-- audit log, and the content's owner is told that it is hidden and why:
-- the reason category, never who reported it.
--
-- What "hidden" means, per target a report can have (0063):
--   * review   — reviews.status becomes 'hidden' (a value the column has
--                allowed since 0007 and nothing used). Every public read,
--                every count and every average already filters on
--                status = 'published', in RLS (reviews_public_read) and
--                in every query, definer ones included, so a hidden review
--                leaves the public list, the score and the count at once.
--                Its author still reads it (reviews_public_read), marked.
--                A published review is public only while its supplier is
--                (4b below), so a hidden listing takes its reviews along.
--   * media    — media_public_read refuses a hidden photograph to everyone
--                but the supplier's owner and administrators. A hidden
--                cover stops being the cover; the next visible photograph
--                takes its place.
--   * provider — the LISTING leaves public view: provider_is_public() is
--                false, so search, the public page, the sitemap, JSON-LD,
--                photos, services, new booking requests and quote matching
--                all stop at once (each of them already asks it, or reads
--                through RLS that does). Nothing else changes: the
--                business stays verified, its owner keeps the painel, and
--                bookings and offers already made go on, their parties
--                still reading the supplier's name on them
--                (provider_is_counterparty). Suspension, which already
--                exists, is the step for a business that should not trade
--                on NGUEZA at all: it changes verification, sends its own
--                email and needs re-verification to undo. Hiding is for a
--                listing that should not be SHOWN as it is, and comes back
--                with one click (spec/slices/58c-moderation-hide.md).
--   * booking  — nothing public to hide. Upholding a booking report keeps.
--
-- One record per hide, content_hides, written only by the two functions
-- below (resolve_report and restore_content). At most one active hide per
-- target (a unique partial index), so two administrators upholding two
-- reports of one photograph at the same moment hide it once.
--
-- Apply BEFORE the deploy. The build running today resolves a report with
-- a direct UPDATE on reports, which still works (it keeps, never hides);
-- the new build calls resolve_report() and restore_content(), which only
-- exist from here. tests/migration-0066.sh rehearses both.
-- =====================================================================

-- ---- 0. two check lists grow, whatever other slices added to them -------
-- audit_log.target_type and notification_outbox.kind are CHECK lists that
-- other slices also extend. Reading the list from the catalogue and adding
-- to it, instead of restating it, keeps whatever a neighbouring migration
-- added before this one ran.
create function pg_temp.extend_check(p_table regclass, p_constraint name, p_column name, p_add text[])
returns void language plpgsql as $$
declare
  v_def  text;
  v_vals text[];
begin
  select pg_get_constraintdef(oid) into v_def
    from pg_constraint where conrelid = p_table and conname = p_constraint;
  if v_def is null then
    raise exception 'no constraint % on %', p_constraint, p_table;
  end if;
  select array(select distinct v from (
           select m[1] as v from regexp_matches(v_def, '''([a-z_]+)''', 'g') m
           union select unnest(p_add)) s order by v)
    into v_vals;
  execute format('alter table %s drop constraint %I', p_table, p_constraint);
  execute format('alter table %s add constraint %I check (%I = any (array[%s]))',
                 p_table, p_constraint, p_column,
                 (select string_agg(quote_literal(v), ', ') from unnest(v_vals) v));
end $$;

do $$
begin
  perform pg_temp.extend_check('audit_log', 'audit_log_target_type_check', 'target_type',
                               array['provider', 'review', 'media']);
  perform pg_temp.extend_check('notification_outbox', 'notification_outbox_kind_check', 'kind',
                               array['content_hidden', 'content_restored']);
end $$;

-- ---- 1. the record of what was hidden ------------------------------------
create table content_hides (
  id           uuid primary key default gen_random_uuid(),
  target_type  text not null check (target_type in ('provider', 'review', 'media')),
  -- No foreign key: the target is one of three tables. A target deleted
  -- since (an owner removing a hidden photograph) leaves its history here.
  target_id    uuid not null,
  -- The supplier the content belongs to, or the one a review is about.
  provider_id  uuid not null references providers(id) on delete cascade,
  report_id    uuid references reports(id) on delete set null,
  -- What the owner is told: the report's reason category, never the
  -- reporter, never the administrator's note.
  reason       text not null check (reason in
                 ('fake_listing', 'misleading_photos', 'fake_review',
                  'no_show', 'offensive', 'wrong_info', 'other')),
  hidden_by    uuid references profiles(id) on delete set null,
  hidden_at    timestamptz not null default now(),
  restored_by  uuid references profiles(id) on delete set null,
  restored_at  timestamptz,
  constraint content_hides_restored_after check (restored_at is null or restored_at >= hidden_at),
  constraint content_hides_restorer_restored check (restored_by is null or restored_at is not null)
);

-- One active hide per target. Also what makes two administrators hiding
-- one target at once hide it once (ON CONFLICT in hide_content()).
create unique index content_hides_one_active
  on content_hides (target_type, target_id) where restored_at is null;
create index content_hides_provider_idx on content_hides (provider_id, hidden_at desc);
create index content_hides_active_idx on content_hides (hidden_at desc, id desc) where restored_at is null;
create index content_hides_report_idx on content_hides (report_id) where report_id is not null;

comment on table content_hides is
  'Content hidden after an upheld report (slice 58c). Written only by resolve_report() and '
  'restore_content(), SECURITY DEFINER. Read by administrators and by the content''s owner.';

alter table content_hides enable row level security;

-- Whose content it is: the supplier's owner for a listing or a photograph;
-- a review's author for a review (not the supplier it is about).
create policy content_hides_read on content_hides
  for select using (
    is_admin()
    or (target_type in ('provider', 'media') and owns_provider(provider_id))
    or (target_type = 'review'
        and exists (select 1 from reviews r where r.id = content_hides.target_id and r.author_id = auth.uid()))
  );

-- Read for signed-in users (rows by the policy above), nothing for
-- visitors, written by nobody but the functions below.
revoke all on content_hides from anon, authenticated;
grant select on content_hides to authenticated;

-- ---- 2. is it hidden? ----------------------------------------------------
-- SECURITY DEFINER because RLS policies ask it on behalf of visitors, who
-- read no content_hides row: a "not exists" over the table as anon would
-- answer "not hidden" for everything (CLAUDE.md, "an empty result is not
-- the same as no constraint"). It says only whether an id is hidden.
create or replace function content_is_hidden(p_target_type text, p_target_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from content_hides h
                  where h.target_type = p_target_type and h.target_id = p_target_id
                    and h.restored_at is null);
$$;

revoke all on function content_is_hidden(text, uuid) from public, anon, authenticated;
grant execute on function content_is_hidden(text, uuid) to anon, authenticated, service_role;

-- ---- 3. a hidden listing is not public -----------------------------------
-- Every public read path asks this, directly or through RLS on providers.
create or replace function provider_is_public(p_provider_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from providers p join profiles pr on pr.id = p.owner_id
     where p.id = p_provider_id
       and p.is_published and p.verification_status = 'verified'
       and pr.status = 'active'
       and not exists (select 1 from content_hides h
                        where h.target_type = 'provider' and h.target_id = p.id
                          and h.restored_at is null)
  );
$$;

-- The client of a booking, or of an offer, with this supplier. They keep
-- reading the supplier's name on their own booking or offer when the
-- listing is no longer public: hidden, but also unpublished or suspended,
-- where until here "As minhas reservas" lost the booking (an inner join on
-- a provider row RLS had taken away). Display columns only, as for anyone
-- signed in (0058). The public page stays closed to them: it is read as a
-- visitor.
create or replace function provider_is_counterparty(p_provider_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and (
    exists (select 1 from bookings b where b.provider_id = p_provider_id and b.client_id = auth.uid())
    or exists (select 1 from quote_offers qo join quote_requests qr on qr.id = qo.quote_request_id
                where qo.provider_id = p_provider_id and qr.client_id = auth.uid())
  );
$$;

-- anon too: Postgres checks EXECUTE on every function a policy names when
-- it plans the policy, evaluated or not. It answers false without a session.
revoke all on function provider_is_counterparty(uuid) from public, anon, authenticated;
grant execute on function provider_is_counterparty(uuid) to anon, authenticated, service_role;

drop policy providers_public_read on providers;
create policy providers_public_read on providers
  for select using (
    provider_is_public(id) or owner_id = auth.uid() or is_admin()
    or provider_is_counterparty(id)
  );

-- ---- 4. a hidden photograph is not public --------------------------------
drop policy media_public_read on media;
create policy media_public_read on media
  for select using (
    (provider_is_public(provider_id) and not content_is_hidden('media', id))
    or owns_provider(provider_id) or is_admin()
  );

-- A hidden photograph cannot be made the cover again: the cover is what
-- search shows, and a hidden one would leave the listing without one.
create or replace function media_guard_hidden_cover()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.is_cover and not coalesce(old.is_cover, false) and content_is_hidden('media', new.id) then
    raise exception 'a hidden photograph cannot be the cover'
      using errcode = 'check_violation', constraint = 'media_hidden_cover';
  end if;
  return new;
end $$;

revoke all on function media_guard_hidden_cover() from public, anon, authenticated;

create trigger media_guard_hidden_cover
  before update of is_cover on media
  for each row execute function media_guard_hidden_cover();

-- When the cover is deleted the next photograph becomes the cover (0032):
-- the next VISIBLE one.
create or replace function media_promote_cover()
returns trigger
language plpgsql
as $$
begin
  if old.is_cover then
    update media set is_cover = true
     where id = (
       select m.id from media m
        where m.provider_id = old.provider_id and m.kind = 'image'
          and not content_is_hidden('media', m.id)
        order by m.sort_order, m.created_at, m.id
        limit 1
     );
  end if;
  return null;
end $$;

-- ---- 4b. a listing out of public view takes its reviews with it --------------
-- Until here reviews_public_read let anyone read every published review,
-- whatever became of the supplier: the page of a hidden (or suspended, or
-- unpublished) listing 404s, but its reviews stayed one anon-key query
-- away. Now a published review is public while its supplier is. Its
-- author always reads it (hidden or not, marked); the supplier's owner
-- reads the published ones about them, so the painel's list, score and
-- count survive the listing being hidden; administrators read all.
drop policy reviews_public_read on reviews;
create policy reviews_public_read on reviews
  for select using (
    (status = 'published' and (provider_is_public(provider_id) or owns_provider(provider_id)))
    or author_id = auth.uid()
    or is_admin()
  );

-- ---- 5. a hidden review is moved by the functions only --------------------
-- reviews.status 'hidden' and an active content_hides row go together. A
-- session role (an administrator included, through reviews_author_update)
-- may not move a review into or out of 'hidden' directly: hiding has a
-- reason, a record and a notification, and restoring too. The functions
-- below run as their owner, so current_user is not a session role there.
create or replace function reviews_guard_moderation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon')
     and new.status is distinct from old.status
     and (new.status = 'hidden' or old.status = 'hidden') then
    raise exception 'a review is hidden and restored only through a report''s decision'
      using errcode = 'insufficient_privilege', constraint = 'reviews_hidden_by_moderation';
  end if;
  return new;
end $$;

revoke all on function reviews_guard_moderation() from public, anon, authenticated;

create trigger reviews_guard_moderation
  before update of status on reviews
  for each row execute function reviews_guard_moderation();

-- reviews.status has allowed 'hidden' since 0007 and nothing in the app
-- ever set it, but a hand-made one on live would now have no record and,
-- with the guard above, no way back. Give each one a record (reason
-- 'other', nobody named), so it is on the administrators' list of hidden
-- content and can be restored from there.
insert into content_hides (target_type, target_id, provider_id, reason, hidden_at)
select 'review', r.id, r.provider_id, 'other', coalesce(r.updated_at, r.created_at)
  from reviews r
 where r.status = 'hidden'
on conflict do nothing;

-- ---- 6. a hidden photograph cannot be reported again -----------------------
-- Same as 0063 but for media: a visitor never sees a hidden photograph, so
-- one is not a target either.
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
      select 1 from media m
       where m.id = p_target_id and provider_is_public(m.provider_id)
         and not content_is_hidden('media', m.id))
    when 'booking' then p_reporter is not null and exists (
      select 1 from bookings b
       where b.id = p_target_id
         and (b.client_id = p_reporter
              or exists (select 1 from providers p where p.id = b.provider_id and p.owner_id = p_reporter)))
    else false
  end;
$$;

revoke all on function report_target_ok(text, uuid, uuid) from public, anon, authenticated;

-- ---- 7. a hidden listing is out of quote matching too --------------------
-- These read is_published and verification_status themselves (they also
-- admit nothing provider_is_public refuses on the owner's account, which
-- is why they never called it). A hidden listing receives no new request
-- and can make no new offer; offers already made stand.
create or replace function quote_request_open_and_matches(p_quote_request_id uuid, p_provider_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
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

create or replace function enqueue_quote_request_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into notification_outbox
    (kind, to_email, recipient_id, context, source_table, source_id)
  select
    'quote_request_new',
    pr.email,
    p.owner_id,
    jsonb_build_object(
      'quote_request_id', new.id,
      'category_name', (select name from categories where id = new.category_id),
      'location_name', (select name from locations where id = new.location_id),
      'event_date', new.event_date,
      'capacity', new.capacity,
      'description', left(new.description, 280)
    ),
    'quote_requests', new.id::text
  from providers p
  join profiles pr on pr.id = p.owner_id
  where p.is_published and p.verification_status = 'verified'
    and not p.is_demo
    and not content_is_hidden('provider', p.id)
    -- provider_serves_zone's rule, as one set over every supplier.
    and (p.location_id in (select id from location_descendants(new.location_id))
         or p.id in (select a.provider_id from provider_service_areas a
                      where a.location_id in (select id from location_descendants(new.location_id))
                         or a.location_id in (select id from location_ancestors(new.location_id))))
    and (
      p.category_id in (select id from category_scope(new.category_id))
      or exists (
        select 1 from services sv
         where sv.provider_id = p.id and sv.is_active
           and sv.category_id in (select id from category_scope(new.category_id))
      )
    )
  order by p.created_at
  limit 50
  on conflict (source_table, source_id, kind, recipient_id) do nothing;
  return null;
end $$;

drop policy quote_requests_matching_supplier_read on quote_requests;
create policy quote_requests_matching_supplier_read on quote_requests
  for select using (
    has_offered_on_quote_request(id)
    or (
      status = 'open'
      and exists (
        select 1 from providers p
         where p.id in (select owned_provider_ids())
           and p.is_published and p.verification_status = 'verified'
           and not content_is_hidden('provider', p.id)
           and provider_serves_zone(p.id, p.location_id, quote_requests.location_id)
           and (
             p.category_id in (select id from category_scope(quote_requests.category_id))
             or exists (
               select 1 from services sv
                where sv.provider_id = p.id and sv.is_active
                  and sv.category_id in (select id from category_scope(quote_requests.category_id))
             )
           )
      )
    )
  );

-- ---- 8. hiding, inside a report's decision ---------------------------------
-- Not callable by any session role: resolve_report() runs it, as its owner.
-- Returns the hide's id, or null with p_outcome 'already_hidden' (another
-- administrator's hide is active) or 'gone' (the target no longer exists).
create or replace function hide_content(
  p_target_type text, p_target_id uuid, p_reason text, p_report_id uuid, p_note text,
  out hide_id uuid, out outcome text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_provider   uuid;
  v_owner      uuid;
  v_is_cover   boolean := false;
  v_booking    uuid;
  v_name       text;
  v_slug       text;
  v_email      citext;
begin
  -- Lock the target row, so a hide and a concurrent edit or delete of the
  -- same photograph or review serialise.
  case p_target_type
    when 'provider' then
      select p.id, p.owner_id into v_provider, v_owner from providers p where p.id = p_target_id for update;
    when 'review' then
      select r.provider_id, r.author_id, r.booking_id into v_provider, v_owner, v_booking
        from reviews r where r.id = p_target_id for update;
    when 'media' then
      select m.provider_id, m.is_cover into v_provider, v_is_cover from media m where m.id = p_target_id for update;
      select p.owner_id into v_owner from providers p where p.id = v_provider;
    else
      raise exception 'nothing to hide in a %', p_target_type
        using errcode = 'check_violation', constraint = 'report_hide_not_applicable';
  end case;
  if v_provider is null then
    outcome := 'gone';
    return;
  end if;

  insert into content_hides (target_type, target_id, provider_id, report_id, reason, hidden_by)
  values (p_target_type, p_target_id, v_provider, p_report_id, p_reason, auth.uid())
  on conflict (target_type, target_id) where restored_at is null do nothing
  returning id into hide_id;
  if hide_id is null then
    outcome := 'already_hidden';
    return;
  end if;

  if p_target_type = 'review' then
    update reviews set status = 'hidden' where id = p_target_id and status = 'published';
  elsif p_target_type = 'media' and v_is_cover then
    -- The next visible photograph becomes the cover, as when one is deleted.
    update media set is_cover = false where id = p_target_id;
    update media set is_cover = true
     where id = (select m.id from media m
                  where m.provider_id = v_provider and m.kind = 'image' and m.id <> p_target_id
                    and not content_is_hidden('media', m.id)
                  order by m.sort_order, m.created_at, m.id
                  limit 1);
  end if;

  insert into audit_log (actor_id, target_type, target_id, before, after, note)
  values (auth.uid(), p_target_type, p_target_id,
          jsonb_build_object('hidden', false),
          jsonb_build_object('hidden', true, 'reason', p_reason, 'report_id', p_report_id),
          p_note);

  select p.name, p.slug into v_name, v_slug from providers p where p.id = v_provider;
  select pr.email into v_email from profiles pr where pr.id = v_owner;
  if v_email is not null then
    insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
    values ('content_hidden', v_email, v_owner,
            jsonb_build_object('hide_id', hide_id, 'target_type', p_target_type, 'reason', p_reason,
                               'provider_id', v_provider, 'provider_name', v_name,
                               'provider_slug', v_slug, 'booking_id', v_booking),
            'content_hides', hide_id::text)
    on conflict (source_table, source_id, kind, recipient_id) do nothing;
  end if;
  outcome := 'hidden';
end $$;

revoke all on function hide_content(text, uuid, text, uuid, text) from public, anon, authenticated;

-- ---- 9. a report's decision -------------------------------------------------
-- The administrator's one door for deciding a report (the direct UPDATE
-- still works for the build deployed today; it can only keep).
--
-- p_outcome 'upheld' or 'dismissed'. p_hide: for an upheld report of a
-- provider, review or photograph the administrator must choose, true
-- (hide) or false (keep); null is refused (report_hide_choice_required).
-- A booking has nothing to hide: true is refused
-- (report_hide_not_applicable), as is hiding a dismissed report.
--
-- Returns 'dismissed', 'kept', 'hidden', 'already_hidden' (upheld; the
-- target was already hidden by another decision), 'gone' (upheld; the
-- target no longer exists) or 'already_decided' (another administrator
-- decided it first: the UPDATE below waits for their transaction and then
-- finds the report no longer open, so a decision is never overwritten).
create or replace function resolve_report(
  p_report_id uuid, p_outcome text, p_hide boolean default null, p_note text default null
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_report reports%rowtype;
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
  v_hide   record;
begin
  if not is_admin() then
    raise exception 'only an administrator decides a report'
      using errcode = 'insufficient_privilege';
  end if;
  if p_outcome is null or p_outcome not in ('upheld', 'dismissed') then
    raise exception 'a report is upheld or dismissed, not %', p_outcome
      using errcode = 'check_violation', constraint = 'report_outcome_invalid';
  end if;
  if char_length(coalesce(v_note, '')) > 1000 then
    raise exception 'a decision''s note has at most 1000 characters'
      using errcode = 'check_violation', constraint = 'report_note_too_long';
  end if;

  update reports
     set status = p_outcome, resolution_note = v_note, resolved_by = auth.uid(), resolved_at = now()
   where id = p_report_id and status in ('open', 'reviewing')
  returning * into v_report;
  if not found then
    return 'already_decided';
  end if;

  -- The checks on the choice come after the update so that a report
  -- already decided answers already_decided whatever was chosen; a refusal
  -- here rolls the update back.
  if p_outcome = 'dismissed' then
    if p_hide then
      raise exception 'a dismissed report hides nothing'
        using errcode = 'check_violation', constraint = 'report_hide_not_applicable';
    end if;
    return 'dismissed';
  end if;

  if v_report.target_type = 'booking' then
    if p_hide then
      raise exception 'a booking has nothing public to hide'
        using errcode = 'check_violation', constraint = 'report_hide_not_applicable';
    end if;
    return 'kept';
  end if;

  if p_hide is null then
    raise exception 'upholding a report of a %, choose hide or keep', v_report.target_type
      using errcode = 'check_violation', constraint = 'report_hide_choice_required';
  end if;
  if not p_hide then
    return 'kept';
  end if;

  select * into v_hide
    from hide_content(v_report.target_type, v_report.target_id, v_report.reason, v_report.id, v_note);
  return v_hide.outcome;
end $$;

comment on function resolve_report(uuid, text, boolean, text) is
  'An administrator decides a report (slice 58c). Upholding a provider, review or media report '
  'requires a choice, hide (true) or keep (false). Returns dismissed, kept, hidden, already_hidden, '
  'gone or already_decided. Hiding writes content_hides, the audit log and the owner''s notification.';

revoke all on function resolve_report(uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function resolve_report(uuid, text, boolean, text) to authenticated;

-- ---- 10. restoring ------------------------------------------------------------
-- Returns 'restored', or 'not_hidden' when the hide was already restored
-- (by another administrator, a moment ago) or does not exist. A review
-- deleted since stays deleted; a photograph likewise.
create or replace function restore_content(p_hide_id uuid, p_note text default null)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hide  content_hides%rowtype;
  v_note  text := nullif(btrim(coalesce(p_note, '')), '');
  v_owner uuid;
  v_booking uuid;
  v_name  text;
  v_slug  text;
  v_email citext;
begin
  if not is_admin() then
    raise exception 'only an administrator restores hidden content'
      using errcode = 'insufficient_privilege';
  end if;
  if char_length(coalesce(v_note, '')) > 1000 then
    raise exception 'a note has at most 1000 characters'
      using errcode = 'check_violation', constraint = 'report_note_too_long';
  end if;

  update content_hides
     set restored_at = now(), restored_by = auth.uid()
   where id = p_hide_id and restored_at is null
  returning * into v_hide;
  if not found then
    return 'not_hidden';
  end if;

  if v_hide.target_type = 'review' then
    update reviews set status = 'published' where id = v_hide.target_id and status = 'hidden'
    returning author_id, booking_id into v_owner, v_booking;
    if v_owner is null then
      select author_id, booking_id into v_owner, v_booking from reviews where id = v_hide.target_id;
    end if;
  else
    select p.owner_id into v_owner from providers p where p.id = v_hide.provider_id;
  end if;

  insert into audit_log (actor_id, target_type, target_id, before, after, note)
  values (auth.uid(), v_hide.target_type, v_hide.target_id,
          jsonb_build_object('hidden', true),
          jsonb_build_object('hidden', false, 'hide_id', v_hide.id),
          v_note);

  select p.name, p.slug into v_name, v_slug from providers p where p.id = v_hide.provider_id;
  select pr.email into v_email from profiles pr where pr.id = v_owner;
  if v_email is not null then
    insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
    values ('content_restored', v_email, v_owner,
            jsonb_build_object('hide_id', v_hide.id, 'target_type', v_hide.target_type,
                               'reason', v_hide.reason, 'provider_id', v_hide.provider_id,
                               'provider_name', v_name, 'provider_slug', v_slug,
                               'booking_id', v_booking),
            'content_hides', v_hide.id::text)
    on conflict (source_table, source_id, kind, recipient_id) do nothing;
  end if;
  return 'restored';
end $$;

comment on function restore_content(uuid, text) is
  'An administrator puts hidden content back (slice 58c). Returns restored or not_hidden. '
  'Writes the audit log and the owner''s notification.';

revoke all on function restore_content(uuid, text) from public, anon, authenticated;
grant execute on function restore_content(uuid, text) to authenticated;
