-- =====================================================================
-- 0054 — the event planner becomes Projects (slice 57a)
--
-- The owner asked for Projects: any goal, not only events (spec/pivot/
-- plan.md §2, decision 4). The planner's four tables are renamed, rows,
-- policies, grants, foreign keys and triggers all kept:
--
--   event_types       -> project_types
--   event_type_needs  -> project_type_needs
--   event_plans       -> projects
--   event_plan_items  -> project_items
--
-- and their columns: event_type_id -> project_type_id, plan_id ->
-- project_id, event_date -> target_date, guest_count -> people_count.
-- Every constraint, index, trigger, policy and function carrying an old
-- name is renamed too, and the three guard functions are rewritten:
-- their bodies are text and named the old tables.
--
-- Expand, then contract (as 0051/0052). The build serving when a person
-- applies this still reads the old names, so each old name is left behind
-- as a view over its new table, with the old column names:
--   * security_invoker, so the caller's RLS applies (a plain view would
--     run as its owner and show every client's plans; asserted below);
--   * single-table and column-for-column, so it is automatically
--     updatable: the old build inserts, updates, locks and deletes
--     through it, and base-table defaults (owner_id = auth.uid()) apply;
--   * the same grants as the table it stands for.
-- 0055 drops them after the slice-57 build is deployed.
-- =====================================================================

do $$
begin
  if to_regclass('public.event_plans') is null or to_regclass('public.projects') is not null then
    raise exception '0054 expects the planner under its old names (0046) and no projects table yet';
  end if;
  -- The build that works through the views below is slice 56's (its planner
  -- queries group by named columns; a view has no primary key to group by).
  -- 0053 ships with it, so its absence means that build cannot be serving.
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'services' and column_name = 'fulfilment_model') then
    raise exception '0054 needs 0053 and the slice-56 build first: an older build breaks on the compatibility views';
  end if;
  -- All four tables at once, in the order the serving build locks them, and
  -- not waiting for long: a client mid-save makes this fail cleanly (retry),
  -- never deadlock or stall the site.
  perform set_config('lock_timeout', '5s', true);
  lock table event_plans, event_plan_items, event_types, event_type_needs in access exclusive mode;
end $$;

-- ---- 1. tables and columns ---------------------------------------------
alter table event_types      rename to project_types;
alter table event_type_needs rename to project_type_needs;
alter table event_plans      rename to projects;
alter table event_plan_items rename to project_items;

alter table project_type_needs rename column event_type_id to project_type_id;
alter table projects           rename column event_type_id to project_type_id;
alter table projects           rename column event_date    to target_date;
alter table projects           rename column guest_count   to people_count;
alter table project_items      rename column plan_id       to project_id;

-- ---- 2. constraint, index, trigger and policy names ----------------------
create or replace function pg_temp.renamed(p_name text) returns text language sql immutable as $$
  select replace(replace(replace(replace(replace(replace(replace(replace(p_name,
           'event_type_needs', 'project_type_needs'),
           'event_types',      'project_types'),
           'event_plan_items', 'project_items'),
           'event_plans',      'projects'),
           'event_type_id',    'project_type_id'),
           'event_date',       'target_date'),
           'guest_count',      'people_count'),
           '_plan_id',         '_project_id');
$$;

do $$
declare r record;
begin
  -- Renaming a primary-key or unique constraint renames its index too.
  for r in
    select c.conname, c.conrelid::regclass as tbl
      from pg_constraint c
     where c.conrelid in ('project_types'::regclass, 'project_type_needs'::regclass,
                          'projects'::regclass, 'project_items'::regclass)
       and pg_temp.renamed(c.conname) <> c.conname
  loop
    execute format('alter table %s rename constraint %I to %I', r.tbl, r.conname, pg_temp.renamed(r.conname));
  end loop;

  for r in
    select i.indexrelid::regclass::text as idx
      from pg_index i
     where i.indrelid in ('project_types'::regclass, 'project_type_needs'::regclass,
                          'projects'::regclass, 'project_items'::regclass)
       and not exists (select 1 from pg_constraint k where k.conindid = i.indexrelid)
       and pg_temp.renamed(i.indexrelid::regclass::text) <> i.indexrelid::regclass::text
  loop
    execute format('alter index %I rename to %I', r.idx, pg_temp.renamed(r.idx));
  end loop;

  for r in
    select t.tgname, t.tgrelid::regclass as tbl
      from pg_trigger t
     where not t.tgisinternal
       and t.tgrelid in ('project_types'::regclass, 'project_type_needs'::regclass,
                         'projects'::regclass, 'project_items'::regclass)
       and pg_temp.renamed(t.tgname) <> t.tgname
  loop
    execute format('alter trigger %I on %s rename to %I', r.tgname, r.tbl, pg_temp.renamed(r.tgname));
  end loop;

  for r in
    select p.polname, p.polrelid::regclass as tbl
      from pg_policy p
     where p.polrelid in ('project_types'::regclass, 'project_type_needs'::regclass,
                          'projects'::regclass, 'project_items'::regclass)
       and pg_temp.renamed(p.polname) <> p.polname
  loop
    execute format('alter policy %I on %s rename to %I', r.polname, r.tbl, pg_temp.renamed(r.polname));
  end loop;
end $$;

-- ---- 3. the guards, rewritten under their new names ----------------------
-- The triggers keep pointing at the same functions (by oid) through the
-- renames; the bodies are then replaced to name the new tables. New lock
-- keys and constraint labels: the old build maps both label sets (#71).
alter function event_plans_guard()      rename to projects_guard;
alter function event_plans_cap()        rename to projects_cap;
alter function event_plan_items_guard() rename to project_items_guard;

create or replace function projects_guard()
returns trigger language plpgsql as $$
begin
  if new.owner_id is distinct from old.owner_id or new.created_at is distinct from old.created_at then
    raise exception 'a project keeps its owner'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

-- At most 30 active projects per person.
create or replace function projects_cap()
returns trigger language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('projects:' || new.owner_id::text, 0));
  if (select count(*) from projects
       where owner_id = new.owner_id and archived_at is null) >= 30 then
    raise exception 'active project limit reached'
      using errcode = 'check_violation', constraint = 'projects_limit';
  end if;
  return new;
end $$;

-- A line stays in its project, links only its owner's own bookings, and a
-- project holds at most 60 lines.
create or replace function project_items_guard()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.project_id is distinct from old.project_id then
    raise exception 'a line stays in its project'
      using errcode = 'insufficient_privilege';
  end if;

  if new.booking_id is not null
     and (tg_op = 'INSERT' or new.booking_id is distinct from old.booking_id) then
    if not exists (
      select 1 from bookings b
        join projects p on p.id = new.project_id
       where b.id = new.booking_id and b.client_id = p.owner_id
    ) then
      raise exception 'a project links only its owner''s own bookings'
        using errcode = 'check_violation', constraint = 'project_items_own_booking';
    end if;
  end if;

  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('project_items:' || new.project_id::text, 0));
    if (select count(*) from project_items where project_id = new.project_id) >= 60 then
      raise exception 'line limit reached for this project'
        using errcode = 'check_violation', constraint = 'project_items_limit';
    end if;
  end if;
  return new;
end $$;

-- ---- 4. the old names, for the build still serving ------------------------
create view event_types with (security_invoker = true) as
  select id, slug, name, description, sort_order, is_active, created_at
    from project_types;

create view event_type_needs with (security_invoker = true) as
  select id, project_type_id as event_type_id, name, category_id, budget_share_bp, weeks_before,
         sort_order, is_active, created_at
    from project_type_needs;

create view event_plans with (security_invoker = true) as
  select id, owner_id, project_type_id as event_type_id, title, target_date as event_date,
         people_count as guest_count, location_id, budget_minor, notes, archived_at, created_at, updated_at
    from projects;

create view event_plan_items with (security_invoker = true) as
  select id, project_id as plan_id, name, category_id, status, estimate_minor, actual_minor,
         due_date, booking_id, notes, sort_order, created_at, updated_at
    from project_items;

-- The same grants as the tables they stand for (0046).
revoke all on event_types, event_type_needs, event_plans, event_plan_items from anon, authenticated;
grant select on event_types, event_type_needs to anon;
grant select, insert, update, delete on event_types, event_type_needs to authenticated;
grant select, insert, update on event_plans to authenticated;
grant select, insert, update, delete on event_plan_items to authenticated;

do $$
declare v_bad text;
begin
  select string_agg(c.relname, ', ') into v_bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'v'
     and c.relname in ('event_types', 'event_type_needs', 'event_plans', 'event_plan_items')
     and not ('security_invoker=true' = any (coalesce(c.reloptions, '{}')));
  if v_bad is not null then
    raise exception 'compatibility views without security_invoker would bypass RLS: %', v_bad;
  end if;
end $$;
