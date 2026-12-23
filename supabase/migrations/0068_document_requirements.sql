-- =====================================================================
-- 0068 — «Verificado» means every required document is accepted
--        (slice 54a)
--
-- Before this, which papers a supplier owed was one column on
-- document_kinds (required_for: all / venue / service / none), changed by
-- SQL, and the database's floor under verifying (0044) was "at least one
-- accepted document". A supplier could be verified, published and shown
-- as «Verificado» with an identity card alone.
--
-- Owner decision, 17 Dec 2026: «Verificado» only when every document kind
-- required for the parceiro's type is accepted, and the required kinds
-- are rows administrators manage, per category.
--
-- 1. document_requirements: a kind, and optionally a category (NULL = every
--    category) and a supplier type (NULL = both). A parceiro owes the
--    general rows plus the rows of each category it is in (its own and
--    its active services'), and of their ancestors. Seeded from
--    document_kinds.required_for, so today's checklist is unchanged.
-- 2. provider_documents.valid_until: an administrator may record when an
--    accepted paper stops being valid (an identity card's expiry). An
--    expired document no longer counts.
-- 3. providers.documents_complete, derived here and nowhere else: every
--    required kind has an accepted, unexpired document. Recomputed by
--    triggers when a document is decided, withdrawn or changed, when a
--    requirement or a kind changes, when the parceiro's categories or
--    type change, when a category moves; and by the scheduled job when a
--    document expires (refresh_expired_documents()).
-- 4. providers.documents_grace: set by this migration on every parceiro
--    verified (or suspended) today whose documents are not complete. It
--    keeps the badge until an administrator applies the rule
--    (/admin/documentos), which is the owner's moment to choose. It clears
--    itself when the documents become complete. Nobody sets it to true.
-- 5. providers.verified_badge, a generated column: verified, and documents
--    complete or under grace. This is what the public «Verificado» shows.
--    Being listed stays verification_status = 'verified' (an
--    administrator's decision, unchanged): a listed parceiro whose papers
--    lapse keeps its listing and loses the badge.
-- 6. The floor under verifying: every required kind accepted, not one.
--    Reinstating a suspended parceiro stays exempt (they were verified
--    before).
--
-- No data is removed. Nobody loses the badge when this is applied.
-- =====================================================================

-- Widens an IN-list check from whatever the database holds now, so
-- migrations applied in either order never drop a value another one
-- added (the same pattern as 0061, section 5).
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

-- ---- 1. the requirements ----------------------------------------------
create table document_requirements (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null references document_kinds (slug) on update cascade on delete cascade,
  -- NULL: every category. A category covers everything beneath it.
  category_id   uuid references categories (id) on delete cascade,
  -- NULL: venues and services alike.
  supplier_type text check (supplier_type in ('venue', 'service')),
  created_at    timestamptz not null default now(),
  created_by    uuid references profiles (id) on delete set null,
  constraint document_requirements_scope_key unique nulls not distinct (kind, category_id, supplier_type)
);

create index document_requirements_category_idx on document_requirements (category_id)
  where category_id is not null;

comment on table document_requirements is
  'Which document kinds a parceiro must have accepted to show «Verificado» (slice 54a). '
  'A row with no category applies to every category; with no supplier_type, to both types. '
  'Managed by administrators at /admin/documentos.';

alter table document_requirements enable row level security;

-- What NGUEZA asks for is public policy: the help page and the checklist
-- show it to anyone. Writing it is an administrator's.
create policy document_requirements_read on document_requirements
  for select using (true);
create policy document_requirements_admin_write on document_requirements
  for all to authenticated using (is_admin()) with check (is_admin());

-- Add and remove, no update: the page only adds and removes rows, and the
-- audit log records exactly those two. Changing a row's scope is removing
-- it and adding another, so every change has an actor and a record.
revoke all on document_requirements from anon, authenticated;
grant select on document_requirements to anon;
grant select, insert, delete on document_requirements to authenticated;

-- Seeded from the column it replaces, as it stands in this database:
-- 'all' is a general row, 'venue' / 'service' a general row for that type.
insert into document_requirements (kind, category_id, supplier_type)
select slug, null, case required_for when 'all' then null else required_for end
  from document_kinds
 where required_for in ('all', 'venue', 'service')
on conflict on constraint document_requirements_scope_key do nothing;

comment on column document_kinds.required_for is
  'Superseded by document_requirements (0068) and no longer read by the application. '
  'Kept so the build deployed before 0068 keeps working until the next one ships.';

-- ---- 2. documents that stop being valid ---------------------------------
alter table provider_documents add column valid_until date;
comment on column provider_documents.valid_until is
  'Last day (Africa/Luanda) an accepted document counts. NULL: it does not expire. '
  'Set by the administrator who accepts it (slice 54a).';

create index provider_documents_valid_until_idx on provider_documents (valid_until)
  where status = 'accepted' and valid_until is not null;

-- ---- 3. what a parceiro owes, and what is missing -----------------------

-- Every category a parceiro is in: its own, its active services', and all
-- of their ancestors. Plain SQL; it runs inside the functions below.
create function provider_category_ids(p_provider uuid)
returns setof uuid language sql stable set search_path = public as $$
  with recursive mine(id) as (
    select p.category_id from providers p where p.id = p_provider
    union
    select s.category_id from services s where s.provider_id = p_provider and s.is_active
    union
    select c.parent_id from categories c join mine m on c.id = m.id where c.parent_id is not null
  )
  select id from mine;
$$;

-- The kinds a parceiro must have accepted: general rows, rows for its
-- type, rows for any of its categories. Retired kinds owe nothing.
create function provider_required_kinds(p_provider uuid)
returns setof text language sql stable set search_path = public as $$
  select distinct r.kind
    from document_requirements r
    join document_kinds k on k.slug = r.kind and k.is_active
    join providers p on p.id = p_provider
   where (r.supplier_type is null or r.supplier_type = p.supplier_type)
     and (r.category_id is null or r.category_id in (select provider_category_ids(p_provider)));
$$;

-- An accepted document that has not passed its last valid day.
create function document_counts(p_status text, p_valid_until date)
returns boolean language sql stable as $$
  select p_status = 'accepted'
     and (p_valid_until is null or p_valid_until >= (now() at time zone 'Africa/Luanda')::date);
$$;

-- Required kinds with no accepted, unexpired document, in a stable order.
create function provider_missing_kinds(p_provider uuid)
returns text[] language sql stable set search_path = public as $$
  select coalesce(array_agg(r.kind order by k.sort_order, r.kind), '{}')
    from provider_required_kinds(p_provider) r(kind)
    join document_kinds k on k.slug = r.kind
   where not exists (select 1 from provider_documents d
                      where d.provider_id = p_provider and d.kind = r.kind
                        and document_counts(d.status, d.valid_until));
$$;

-- For the owner's checklist and the administrator's review page: the
-- kinds this parceiro owes. Nothing for anyone else, so a signed-in user
-- cannot read another parceiro's inactive services' categories through it.
create function provider_required_document_kinds(p_provider uuid)
returns setof text language sql stable security definer set search_path = public as $$
  select k from provider_required_kinds(p_provider) k
   where owns_provider(p_provider) or is_admin();
$$;

-- ---- 4. the derived columns ---------------------------------------------
alter table providers add column documents_complete boolean not null default false;
alter table providers add column documents_grace boolean not null default false;
alter table providers add column verified_badge boolean
  generated always as (verification_status = 'verified' and (documents_complete or documents_grace)) stored;

comment on column providers.documents_complete is
  'Every required document kind has an accepted, unexpired document (slice 54a). '
  'Derived by the database: refresh_document_status(); never written by the application.';
comment on column providers.documents_grace is
  'Verified before 0068 without every required document: keeps «Verificado» until an '
  'administrator applies the rule. Clears itself when the documents become complete.';
comment on column providers.verified_badge is
  'What the public «Verificado» badge shows: verified, and documents complete or under grace.';

-- Everyone reads the badge. Whether a parceiro's papers are complete, and
-- whether it keeps the badge under grace, is between that parceiro and
-- NGUEZA: not a column other signed-in users read (the 0058 direction),
-- served to the owner and administrators by provider_document_flags().
grant select (verified_badge) on providers to anon, authenticated;

create function provider_document_flags(p_provider uuid)
returns table (documents_complete boolean, documents_grace boolean)
language sql stable security definer set search_path = public as $$
  select p.documents_complete, p.documents_grace
    from providers p
   where p.id = p_provider and (owns_provider(p_provider) or is_admin());
$$;

comment on function provider_document_flags(uuid) is
  'documents_complete and documents_grace of one parceiro, for its owner and administrators; '
  'no row for anyone else (slice 54a).';

-- Recomputes documents_complete for the given parceiros (all when NULL),
-- and ends the grace of any whose documents are now complete. Writes only
-- rows that change. Runs as the owner so a trigger fired by a supplier's
-- own write (adding a service) can update the derived columns, which the
-- guard below refuses to session roles.
--
-- Locks before it reads. Without them two transactions can each compute
-- from a snapshot missing the other's write and leave documents_complete
-- true with a required kind missing: an administrator accepting the last
-- paper while another adds a requirement, each seeing the row already
-- holds what it computed, so neither waits for the other. So:
--   * a change to the rules (a requirement, a kind, a category's place;
--     or every parceiro at once) holds the 'document_status' lock
--     exclusively, taken by its trigger before it works out who it
--     reaches (document_rules_lock());
--   * a change to one parceiro's papers, services or category holds it
--     shared, then locks those parceiros' rows in id order.
-- Each waits for the other to commit, then reads in a new snapshot that
-- holds it. Two changes to one parceiro wait on its row; changes to
-- different parceiros do not wait at all. FOR NO KEY UPDATE, the lock an
-- UPDATE of these columns takes, does not conflict with the KEY SHARE a
-- new document's or service's foreign key holds on the same row.
create function refresh_document_status(p_ids uuid[])
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
begin
  if p_ids is null then
    perform pg_advisory_xact_lock(hashtextextended('document_status', 0));
  else
    perform pg_advisory_xact_lock_shared(hashtextextended('document_status', 0));
    perform 1 from providers where id = any (p_ids) order by id for no key update;
  end if;
  -- A new statement, so a new snapshot: it holds whatever the locks above
  -- waited for.
  with fresh as (
    select p.id, cardinality(provider_missing_kinds(p.id)) = 0 as complete
      from providers p
     where p_ids is null or p.id = any (p_ids)
  )
  update providers p
     set documents_complete = f.complete,
         documents_grace    = p.documents_grace and not f.complete
    from fresh f
   where p.id = f.id
     and (p.documents_complete is distinct from f.complete or (p.documents_grace and f.complete));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- Taken by a change to the rules before it works out whom it reaches, so
-- a parceiro adding a service in that category, or a paper being accepted,
-- is either seen committed or waits (see refresh_document_status).
create function document_rules_lock()
returns void language sql volatile set search_path = public as $$
  select pg_advisory_xact_lock(hashtextextended('document_status', 0));
$$;

-- The parceiros a requirement can reach: of its type, in its category or
-- beneath it (through their own category or an active service's).
create function document_requirement_reach(p_category uuid, p_supplier_type text)
returns uuid[] language sql stable set search_path = public as $$
  select coalesce(array_agg(p.id), '{}')
    from providers p
   where (p_supplier_type is null or p.supplier_type = p_supplier_type)
     and (p_category is null
          or p.category_id in (select id from category_descendants(p_category))
          or exists (select 1 from services s
                      where s.provider_id = p.id and s.is_active
                        and s.category_id in (select id from category_descendants(p_category))));
$$;

-- What asking for a paper would do, before it is asked for: how many
-- parceiros the requirement would reach, and how many of them would stop
-- showing «Verificado» at once (badge shown on complete papers, no
-- accepted, unexpired one of this kind). For the administrator's confirm
-- step at /admin/documentos; zeros for anyone else.
create function document_requirement_preview(p_kind text, p_category uuid, p_supplier_type text)
returns table (reach integer, losing integer)
language sql stable security definer set search_path = public as $$
  select count(*)::int,
         count(*) filter (where p.verified_badge and not p.documents_grace
                            and exists (select 1 from document_kinds k where k.slug = p_kind and k.is_active)
                            and not exists (select 1 from provider_documents d
                                             where d.provider_id = p.id and d.kind = p_kind
                                               and document_counts(d.status, d.valid_until)))::int
    from providers p
   where is_admin()
     and p.id = any (document_requirement_reach(p_category, p_supplier_type));
$$;

-- The scheduled job (app/api/cron/expire): parceiros shown as complete
-- who hold an accepted document past its last valid day. Returns how many
-- changed.
create function refresh_expired_documents()
returns integer language plpgsql security definer set search_path = public as $$
begin
  return refresh_document_status(array(
    select distinct p.id
      from providers p
      join provider_documents d on d.provider_id = p.id
     where p.documents_complete
       and d.status = 'accepted'
       and d.valid_until < (now() at time zone 'Africa/Luanda')::date));
end $$;

-- ---- 5. the triggers that keep it true ------------------------------------
create function provider_documents_refresh_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    perform refresh_document_status(array[old.provider_id]);
  elsif tg_op = 'UPDATE' and new.provider_id is distinct from old.provider_id then
    perform refresh_document_status(array[old.provider_id, new.provider_id]);
  else
    perform refresh_document_status(array[new.provider_id]);
  end if;
  return null;
end $$;

create trigger provider_documents_refresh_status
  after insert or delete or update of status, kind, valid_until, provider_id on provider_documents
  for each row execute function provider_documents_refresh_status();

create function services_refresh_document_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    perform refresh_document_status(array[old.provider_id]);
  elsif tg_op = 'UPDATE' then
    perform refresh_document_status(array[old.provider_id, new.provider_id]);
  else
    perform refresh_document_status(array[new.provider_id]);
  end if;
  return null;
end $$;

create trigger services_refresh_document_status
  after insert or delete or update of category_id, is_active, provider_id on services
  for each row execute function services_refresh_document_status();

-- A new listing, or a change of category or type. The refresh itself
-- writes neither column, so this does not fire again.
create function providers_refresh_document_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform refresh_document_status(array[new.id]);
  return null;
end $$;

create trigger providers_refresh_document_status
  after insert or update of category_id, supplier_type on providers
  for each row execute function providers_refresh_document_status();

create function document_requirements_refresh_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform document_rules_lock();
  if tg_op in ('UPDATE', 'DELETE') then
    perform refresh_document_status(document_requirement_reach(old.category_id, old.supplier_type));
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform refresh_document_status(document_requirement_reach(new.category_id, new.supplier_type));
  end if;
  return null;
end $$;

create trigger document_requirements_refresh_status
  after insert or update or delete on document_requirements
  for each row execute function document_requirements_refresh_status();

-- Retiring or reactivating a kind changes what its requirements ask for.
create function document_kinds_refresh_status()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  r record;
begin
  perform document_rules_lock();
  for r in select category_id, supplier_type from document_requirements where kind = new.slug loop
    perform refresh_document_status(document_requirement_reach(r.category_id, r.supplier_type));
  end loop;
  return null;
end $$;

create trigger document_kinds_refresh_status
  after update of is_active on document_kinds
  for each row when (new.is_active is distinct from old.is_active)
  execute function document_kinds_refresh_status();

-- Moving a category changes the ancestors of everything beneath it.
create function categories_refresh_document_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform document_rules_lock();
  perform refresh_document_status(document_requirement_reach(new.id, null));
  return null;
end $$;

create trigger categories_refresh_document_status
  after update of parent_id on categories
  for each row when (new.parent_id is distinct from old.parent_id)
  execute function categories_refresh_document_status();

-- ---- 6. nobody writes the derived columns ---------------------------------
-- INVOKER, like providers_guard_behaviour (0047), so acting_as_end_user()
-- sees the real caller. The refresh runs as the owner and passes. An
-- administrator may end a grace (true -> false) and nothing else.
create function providers_guard_documents()
returns trigger language plpgsql as $$
begin
  if not acting_as_end_user() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.documents_complete or new.documents_grace then
      raise exception 'whether a listing''s documents are complete is the database''s to work out'
        using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;
  if new.documents_complete is distinct from old.documents_complete
     or (new.documents_grace and not old.documents_grace)
     or (new.documents_grace is distinct from old.documents_grace and not is_admin()) then
    raise exception 'whether a listing''s documents are complete is the database''s to work out'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger providers_guard_documents
  before insert or update on providers
  for each row execute function providers_guard_documents();

-- ---- 7. the floor under verifying -----------------------------------------
-- Everything 0044 allowed, with the floor raised from "one accepted
-- document" to "every required kind accepted and unexpired" (and still at
-- least one, should a parceiro's type ever owe nothing). Reinstating a
-- suspended parceiro stays exempt.
create or replace function providers_guard_verification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_missing text[];
begin
  if new.verification_status is not distinct from old.verification_status then
    return new;
  end if;

  if new.verification_status = 'pending' then
    new.submitted_at := now();
  end if;

  if is_admin() then
    if new.verification_status = 'verified' and old.verification_status <> 'suspended' then
      if not exists (select 1 from provider_documents d
                      where d.provider_id = new.id and document_counts(d.status, d.valid_until)) then
        raise exception 'a supplier cannot be verified without an accepted document'
          using errcode = 'check_violation', constraint = 'providers_verified_needs_document';
      end if;
      v_missing := provider_missing_kinds(new.id);
      if cardinality(v_missing) > 0 then
        raise exception 'a supplier cannot be verified while required documents are not accepted: %',
          array_to_string(v_missing, ', ')
          using errcode = 'check_violation', constraint = 'providers_verified_needs_documents';
      end if;
    end if;
    return new;
  end if;

  if old.verification_status in ('unverified', 'rejected')
     and new.verification_status = 'pending'
     and owns_provider(new.id) then
    return new;
  end if;

  raise exception 'verification % -> % is an administrator''s decision',
    old.verification_status, new.verification_status
    using errcode = 'insufficient_privilege';
end $$;

-- ---- 8. today's parceiros ----------------------------------------------
-- Work out every parceiro's documents, then give grace to whoever is
-- verified or suspended today without all of them, so nobody loses the
-- badge when this is applied. updated_at is left alone: nothing a person
-- did changed, and the admin queue orders by it.
alter table providers disable trigger providers_updated_at;
select refresh_document_status(null);
update providers set documents_grace = true
 where verification_status in ('verified', 'suspended') and not documents_complete;
alter table providers enable trigger providers_updated_at;

-- ---- 9. the record -----------------------------------------------------
-- After the backfill, so applying this writes no audit rows.
select pg_temp.widen_in_check('public.audit_log', 'audit_log_target_type_check', 'target_type',
                              array['document_requirement']);

-- When a parceiro gained or lost complete documents, and who ended a grace.
create trigger providers_documents_audit
  after update on providers
  for each row execute function audit_changes('provider', 'documents_complete', 'documents_grace');

-- Who asked for which paper, and when it stopped being asked for.
create function audit_document_requirement()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_row document_requirements := case when tg_op = 'DELETE' then old else new end;
  v_doc jsonb := jsonb_build_object('kind', v_row.kind, 'category_id', v_row.category_id,
                                    'supplier_type', v_row.supplier_type);
begin
  insert into audit_log (actor_id, target_type, target_id, before, after)
  values (auth.uid(), 'document_requirement', v_row.id,
          case when tg_op = 'DELETE' then v_doc else '{}'::jsonb end,
          case when tg_op = 'DELETE' then '{}'::jsonb else v_doc end);
  return null;
end $$;

create trigger document_requirements_audit
  after insert or delete on document_requirements
  for each row execute function audit_document_requirement();

-- Who recorded an expiry on a document.
create trigger provider_documents_valid_until_audit
  after update of valid_until on provider_documents
  for each row execute function audit_changes('document', 'valid_until');

-- ---- 10. who may call what ---------------------------------------------
-- Internal: run inside triggers, policies' helpers and the functions above.
revoke execute on function
  provider_category_ids(uuid), provider_required_kinds(uuid), provider_missing_kinds(uuid),
  refresh_document_status(uuid[]), document_requirement_reach(uuid, text), document_rules_lock(),
  refresh_expired_documents(),
  provider_documents_refresh_status(), services_refresh_document_status(),
  providers_refresh_document_status(), document_requirements_refresh_status(),
  document_kinds_refresh_status(), categories_refresh_document_status(),
  audit_document_requirement()
  from public, anon, authenticated;

-- The scheduled job.
grant execute on function refresh_expired_documents() to service_role;

-- The checklist and the flags: a signed-in owner or administrator; each
-- checks itself.
revoke execute on function provider_required_document_kinds(uuid), provider_document_flags(uuid)
  from public, anon;
grant execute on function provider_required_document_kinds(uuid), provider_document_flags(uuid)
  to authenticated;

-- The confirm step before a requirement is added: administrators; it
-- returns zeros for anyone else.
revoke execute on function document_requirement_preview(text, uuid, text) from public, anon;
grant execute on function document_requirement_preview(text, uuid, text) to authenticated;
