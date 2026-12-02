-- =====================================================================
-- 0056 — templates for any goal (slice 57b)
--
-- The planner's event types become templates for any project (plan §3):
-- a wedding, renovating a kitchen, moving house, a Christmas list. Rules,
-- not AI, do the work: a template is rows an administrator edits.
--
--   * project_types: grouped (Festas e eventos, Casa, Família, Listas),
--     with their own words for the date and the people ("Data da mudança",
--     "Convidados"), a default date (Natal: 25 Dez), "Para quem", and
--     keywords for finding them.
--   * project_type_questions and project_answers: Sim/Não questions that
--     switch needs on or off ("Vai haver cerimónia religiosa?").
--   * needs gain a kind (book on NGUEZA, order, a task, done outside
--     NGUEZA), a quantity per person, a predecessor, a tip, "optional".
--   * lines gain the need they came from, a quantity, "para quem", and
--     the status 'skipped' ("Não preciso").
--   * project_type_lines() is the one computation of a template's lines,
--     shared by reconcile and the administrator's preview;
--     project_reconcile() adds the lines a project now calls for, never
--     twice and never one the owner skipped.
--
-- Additive for the build serving (57a), which keeps working: new tables
-- and columns, and three guards redefined with the same rules plus new
-- ones (a project keeps its template; the 60-line cap counts the lines a
-- person works on, not "Não preciso"). Projects made before this
-- migration are given a baseline (needs_seen_at), so reconcile never
-- brings back a line their owner removed or renamed. Projects stay
-- private: answers are the owner's only, with no administrator clause.
--
-- Apply it just before merging 57b, and load the 57b seed after the
-- deploy. Until then the 57a build would offer the new groups and copy
-- question-gated and optional needs into new projects.
-- =====================================================================

-- ---- 1. templates in groups, with their own words ---------------------------
alter table project_types
  add column parent_id     uuid references project_types(id) on delete restrict,
  add column is_group      boolean not null default false,
  add column date_label    text check (char_length(date_label) between 2 and 40),
  add column people_label  text check (char_length(people_label) between 2 and 40),
  add column asks_for_whom boolean not null default false,
  add column default_month smallint check (default_month between 1 and 12),
  add column default_day   smallint check (default_day between 1 and 31),
  add column keywords      text check (char_length(keywords) <= 500),
  add constraint project_types_group_is_root check (not (is_group and parent_id is not null)),
  add constraint project_types_default_date check ((default_month is null) = (default_day is null)),
  -- A day the month has (29 Fev: 28 Fev in other years, lib/project-math.ts).
  add constraint project_types_default_day check (
    default_day <= case when default_month = 2 then 29 when default_month in (4, 6, 9, 11) then 30 else 31 end);

comment on column project_types.date_label is
  'What the date means for this template ("Data do casamento", "Prazo"). Null: no date asked.';
comment on column project_types.people_label is
  'What the number of people means ("Convidados"). Null: not asked.';

-- The 8 event templates keep their meaning.
update project_types set date_label = 'Data do evento', people_label = 'Convidados'
 where date_label is null and not is_group;

-- A template sits under a group; a group holds templates, never needs or
-- projects. Invoker: only administrators write here (RLS).
-- Whether any project uses this template. Administrators cannot read
-- projects (they are private), so the guard asks through this; it answers
-- only an administrator, and only yes or no.
create or replace function project_type_in_use(p_type uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select is_admin() and exists (select 1 from projects where project_type_id = p_type);
$$;
revoke execute on function project_type_in_use(uuid) from public, anon;
grant execute on function project_type_in_use(uuid) to authenticated, service_role;

create or replace function project_types_guard()
returns trigger language plpgsql as $$
begin
  if new.parent_id is not null and not exists (
       select 1 from project_types g where g.id = new.parent_id and g.is_group) then
    raise exception 'a template sits under a group'
      using errcode = 'check_violation', constraint = 'project_types_parent_group';
  end if;
  if new.is_group and exists (select 1 from project_type_needs n where n.project_type_id = new.id) then
    raise exception 'a group holds templates, not needs'
      using errcode = 'check_violation', constraint = 'project_types_group_needs';
  end if;
  if new.is_group and tg_op = 'UPDATE' and not old.is_group then
    -- A project being created from this template holds this lock (shared)
    -- until it commits; waiting here means the check below sees it.
    perform pg_advisory_xact_lock(hashtextextended('project_types:' || new.id::text, 0));
  end if;
  if new.is_group and tg_op = 'UPDATE' and not old.is_group
     and (project_type_in_use(new.id)
          -- service_role, the seed, a console: they read projects directly.
          or (not acting_as_end_user() and exists (select 1 from projects p where p.project_type_id = new.id))) then
    raise exception 'a group holds templates, not projects'
      using errcode = 'check_violation', constraint = 'project_types_group_projects';
  end if;
  return new;
end $$;

create trigger project_types_guard
  before insert or update on project_types
  for each row execute function project_types_guard();

-- A project keeps its owner (0054) and now its template: its lines, answers
-- and "Não preciso" are that template's, and a group never holds one.
create or replace function projects_guard()
returns trigger language plpgsql as $$
begin
  if new.owner_id is distinct from old.owner_id or new.created_at is distinct from old.created_at then
    raise exception 'a project keeps its owner'
      using errcode = 'insufficient_privilege';
  end if;
  if new.project_type_id is distinct from old.project_type_id then
    raise exception 'a project keeps its template'
      using errcode = 'check_violation', constraint = 'projects_keep_template';
  end if;
  return new;
end $$;

-- A new project's template is offered and is not a group, read after
-- taking the template's lock: an administrator turning it into a group at
-- the same moment either waits for this project or is waited for and seen.
-- (The insert policy below says the same, from the statement's snapshot.)
create or replace function projects_template_open()
returns trigger language plpgsql as $$
begin
  perform pg_advisory_xact_lock_shared(hashtextextended('project_types:' || new.project_type_id::text, 0));
  if not exists (select 1 from project_types t
                  where t.id = new.project_type_id and t.is_active and not t.is_group) then
    raise exception 'a project is made from a template that is offered'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger projects_template_open
  before insert on projects
  for each row execute function projects_template_open();

-- A new project needs a template (not a group) that is still offered.
drop policy projects_owner_insert on projects;
create policy projects_owner_insert on projects
  for insert with check (
    owner_id = auth.uid()
    and exists (select 1 from project_types t
                 where t.id = projects.project_type_id and t.is_active and not t.is_group)
  );

-- ---- 2. questions and answers ---------------------------------------------
create table project_type_questions (
  id              uuid primary key default gen_random_uuid(),
  project_type_id uuid not null references project_types(id) on delete cascade,
  prompt          text not null check (char_length(prompt) between 5 and 140),
  sort_order      integer not null default 0,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  unique (project_type_id, prompt),
  unique (project_type_id, id)
);

alter table project_type_questions enable row level security;

create policy project_type_questions_read on project_type_questions
  for select using (
    is_admin() or (
      is_active and exists (select 1 from project_types t
                             where t.id = project_type_questions.project_type_id and t.is_active)
    )
  );
create policy project_type_questions_admin_write on project_type_questions
  for all using (is_admin()) with check (is_admin());
revoke insert, update, delete on project_type_questions from anon;

create table project_answers (
  project_id  uuid not null references projects(id) on delete cascade,
  question_id uuid not null references project_type_questions(id) on delete cascade,
  answer      boolean not null,
  answered_at timestamptz not null default now(),
  primary key (project_id, question_id)
);

alter table project_answers enable row level security;

-- The owner's, and nobody else's: no administrator clause (plan §3).
create policy project_answers_owner on project_answers
  for all using (
    exists (select 1 from projects p where p.id = project_answers.project_id and p.owner_id = auth.uid())
  ) with check (
    exists (select 1 from projects p where p.id = project_answers.project_id and p.owner_id = auth.uid())
  );
revoke all on project_answers from anon;

-- An answer is to a question of the project's own template.
create or replace function project_answers_guard()
returns trigger language plpgsql as $$
begin
  if not exists (select 1 from project_type_questions q join projects p on p.project_type_id = q.project_type_id
                  where q.id = new.question_id and p.id = new.project_id) then
    raise exception 'that question is not about this project'
      using errcode = 'check_violation', constraint = 'project_answers_own_question';
  end if;
  return new;
end $$;

create trigger project_answers_guard
  before insert or update on project_answers
  for each row execute function project_answers_guard();

-- ---- 3. needs: kind, quantity, order, tip, optional, gated ------------------
alter table project_type_needs
  add column kind text not null default 'task' check (kind in ('book', 'order', 'task', 'offline')),
  add column qty_milli_per_person integer check (qty_milli_per_person between 0 and 1000000),
  add column predecessor_id uuid references project_type_needs(id) on delete set null,
  add column tip text check (char_length(tip) <= 280),
  add column is_optional boolean not null default false,
  add column question_id uuid references project_type_questions(id) on delete restrict,
  add column when_answer boolean,
  add constraint project_type_needs_gate check ((question_id is null) = (when_answer is null)),
  add constraint project_type_needs_not_own_predecessor check (predecessor_id <> id);

comment on column project_type_needs.kind is
  'book: a service or space on NGUEZA; order: something bought (slice 64); task: done by the '
  'person; offline: arranged outside NGUEZA.';
comment on column project_type_needs.qty_milli_per_person is
  'Quantity per person in thousandths (100 = one per ten people), rounded up. Integers only.';

-- Existing needs: those pointing at a category are booked on NGUEZA.
update project_type_needs set kind = 'book' where category_id is not null;

-- A need belongs to a template (not a group); its predecessor and its
-- question belong to the same template; at most 40 active needs a
-- template, so a project made from it always fits the 60-line cap
-- (reconcile adds only active needs; retired ones stay retired).
create or replace function project_type_needs_guard()
returns trigger language plpgsql as $$
begin
  if exists (select 1 from project_types t where t.id = new.project_type_id and t.is_group) then
    raise exception 'a group holds templates, not needs'
      using errcode = 'check_violation', constraint = 'project_types_group_needs';
  end if;
  if new.predecessor_id is not null and not exists (
       select 1 from project_type_needs n where n.id = new.predecessor_id and n.project_type_id = new.project_type_id) then
    raise exception 'a need follows a need of the same template'
      using errcode = 'check_violation', constraint = 'project_type_needs_predecessor';
  end if;
  if new.question_id is not null and not exists (
       select 1 from project_type_questions q where q.id = new.question_id and q.project_type_id = new.project_type_id) then
    raise exception 'a need depends on a question of the same template'
      using errcode = 'check_violation', constraint = 'project_type_needs_question';
  end if;
  if new.is_active and (tg_op = 'INSERT' or not old.is_active or new.project_type_id is distinct from old.project_type_id) then
    perform pg_advisory_xact_lock(hashtextextended('project_type_needs:' || new.project_type_id::text, 0));
  end if;
  if new.is_active and (tg_op = 'INSERT' or not old.is_active or new.project_type_id is distinct from old.project_type_id)
     and (select count(*) from project_type_needs
           where project_type_id = new.project_type_id and is_active and id <> new.id) >= 40 then
    raise exception 'a template holds at most 40 active needs'
      using errcode = 'check_violation', constraint = 'project_type_needs_limit';
  end if;
  return new;
end $$;

create trigger project_type_needs_guard
  before insert or update on project_type_needs
  for each row execute function project_type_needs_guard();

-- ---- 4. lines: the need they came from, quantity, para quem, skipped --------
alter table project_items
  add column need_id  uuid references project_type_needs(id) on delete set null,
  add column quantity integer check (quantity between 1 and 100000),
  add column for_whom text check (char_length(btrim(for_whom)) between 1 and 60);

alter table project_items drop constraint project_items_status_check;
alter table project_items add constraint project_items_status_check
  check (status in ('todo', 'doing', 'done', 'skipped'));

comment on column project_items.for_whom is
  'Who the line is for ("Para quem"). The owner''s only; never sent to an assistant (plan §3).';

-- Existing lines find their need by template and name: the one join the
-- old code used (and got wrong after a rename). One line per need: if a
-- person added a line with the same name, the oldest is the template's.
update project_items i
   set need_id = m.need_id
  from (
    select distinct on (i2.project_id, n.id) i2.id as item_id, n.id as need_id
      from project_items i2
      join projects p on p.id = i2.project_id
      join project_type_needs n on n.project_type_id = p.project_type_id and n.name = i2.name
     order by i2.project_id, n.id, i2.created_at, i2.id
  ) m
 where i.id = m.item_id;

create unique index project_items_need_once on project_items (project_id, need_id) where need_id is not null;
create index project_items_need_idx on project_items (need_id) where need_id is not null;

-- The 60-line cap counts the lines a person works on, not "Não preciso":
-- skipping a line frees its place, and bringing it back ("Afinal preciso")
-- needs one. Only a template's line can be skipped, its need is one of
-- the project's template, and a project holds at most 100 rows
-- (project_items_rows).
-- Otherwise as 0054.
-- The rows that count toward a project's 100: all but "Não preciso" lines
-- of needs that are no longer offered. Those stay (a person's decision is
-- kept) but cannot fill a project as an administrator retires and replaces
-- needs; a project holds at most 40 offered needs' lines, so 60 working
-- lines always fit. Invoker: a client sees offered needs only, which is
-- exactly the distinction.
create or replace function project_items_rows(p_project uuid)
returns bigint language sql stable as $$
  select count(*) from project_items i
   where i.project_id = p_project
     and not (i.status = 'skipped' and i.need_id is not null
              and not exists (select 1 from project_type_needs n where n.id = i.need_id and n.is_active));
$$;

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

  -- A line's need is one of its project's template (the cascade that
  -- nulls it when a need is deleted changes nothing else).
  if new.need_id is not null and (tg_op = 'INSERT' or new.need_id is distinct from old.need_id)
     and not exists (select 1 from project_type_needs n join projects p on p.project_type_id = n.project_type_id
                      where n.id = new.need_id and p.id = new.project_id) then
    raise exception 'a line''s need is one of its template'
      using errcode = 'check_violation', constraint = 'project_items_need_template';
  end if;

  if new.status = 'skipped' and new.need_id is null
     and (tg_op = 'INSERT' or old.status <> 'skipped') then
    raise exception 'only a template line can be skipped'
      using errcode = 'check_violation', constraint = 'project_items_skip_template_only';
  end if;

  if tg_op = 'INSERT' or (old.status = 'skipped' and new.status <> 'skipped') then
    perform pg_advisory_xact_lock(hashtextextended('project_items:' || new.project_id::text, 0));
    -- 60 lines to work on, and at most 100 rows whatever their status, so
    -- "Não preciso" can never make a project grow without end.
    if (new.status <> 'skipped' and (select count(*) from project_items
         where project_id = new.project_id and status <> 'skipped') >= 60)
       or (tg_op = 'INSERT' and project_items_rows(new.project_id) >= 100) then
      raise exception 'line limit reached for this project'
        using errcode = 'check_violation', constraint = 'project_items_limit';
    end if;
  end if;
  return new;
end $$;

-- Projects made by the builds before 57b: a person could delete a
-- template line or rename it, and neither left a trace, so reconcile would
-- bring those lines back. Such a project takes only the needs created
-- after it was (those it was never given): its baseline is its creation.
-- A baseline rather than "Não preciso" rows, which those builds do not
-- know and would show.
--
-- The default covers any project made by a build that does not know the
-- column: 57a while it still serves after this migration, or after a
-- rollback. 57b passes null: its "Não preciso" lines record removals.
alter table projects add column needs_seen_at timestamptz default now();
comment on column projects.needs_seen_at is
  'Reconcile adds only needs created after this. Null (57b passes it): all of them.';
update projects set needs_seen_at = created_at;

-- ---- 5. one computation of a template's lines --------------------------------
-- What a template gives for these answers, people, date and budget. Used by
-- reconcile and by the administrator's preview, so the two cannot differ.
-- Integer arithmetic only: estimate = budget x share / 10000 (bigint),
-- quantity = ceil(people x milli / 1000), at most 100000 (the line's own
-- bound), due = date - weeks.
-- A need behind a question applies only when that question was answered
-- the way it asks; unanswered leaves it out. Invoker: clients see active
-- rows only, administrators preview retired ones too.
create or replace function project_type_lines(p_type uuid, p_answers jsonb, p_people integer,
                                              p_date date, p_budget bigint)
returns table (need_id uuid, name text, kind text, category_id uuid, quantity integer,
               estimate_minor bigint, due_date date, sort_order integer, tip text,
               is_optional boolean, predecessor_id uuid)
language sql stable as $$
  select n.id, n.name, n.kind, n.category_id,
         case when n.qty_milli_per_person is null or p_people is null then null
              else least(100000, greatest(1, (p_people::bigint * n.qty_milli_per_person + 999) / 1000))::integer end,
         case when p_budget is null or n.budget_share_bp = 0 then null
              -- floor(b x s / 10000) without b x s, which can pass bigint
              else (p_budget / 10000) * n.budget_share_bp + (p_budget % 10000) * n.budget_share_bp / 10000 end,
         case when p_date is null then null else p_date - n.weeks_before * 7 end,
         n.sort_order, n.tip, n.is_optional, n.predecessor_id
    from project_type_needs n
   where n.project_type_id = p_type
     and n.is_active
     and (n.question_id is null
          or (p_answers ? n.question_id::text and (p_answers ->> n.question_id::text)::boolean = n.when_answer))
   order by n.sort_order, n.name;
$$;

-- Adds the lines this project now calls for, as its owner. Never twice (one
-- line per need), never one the owner marked "Não preciso" (that line still
-- exists), never an optional one (those are offered, not added). A line
-- whose need no longer applies is left alone: the page flags it.
--
-- A project made by an older build takes only needs created since it was
-- (projects.needs_seen_at): its owner's removals and renames stay.
--
-- Best effort: it adds only what fits under the 60-line cap, in the
-- template's order, so a full project can still be edited. It never fails
-- the save it runs in on account of the cap.
create or replace function project_reconcile(p_project uuid)
returns integer language plpgsql as $$
declare
  v_type uuid; v_people integer; v_date date; v_budget bigint; v_answers jsonb; v_added integer;
  v_room integer; v_seen timestamptz;
begin
  select p.project_type_id, p.people_count, p.target_date, p.budget_minor, p.needs_seen_at
    into v_type, v_people, v_date, v_budget, v_seen
    from projects p where p.id = p_project;
  if v_type is null then
    return 0;                                 -- not the caller's, or gone
  end if;
  select coalesce(jsonb_object_agg(a.question_id::text, a.answer), '{}'::jsonb) into v_answers
    from project_answers a where a.project_id = p_project;

  -- The guard's own lock: the room counted here is still there at insert.
  perform pg_advisory_xact_lock(hashtextextended('project_items:' || p_project::text, 0));
  select greatest(0, least(60 - count(*) filter (where status <> 'skipped'), 100 - project_items_rows(p_project)))::integer
    into v_room
    from project_items where project_id = p_project;

  insert into project_items (project_id, need_id, name, category_id, quantity, estimate_minor, due_date, sort_order)
  select p_project, l.need_id, l.name, l.category_id, l.quantity, l.estimate_minor, l.due_date, l.sort_order
    from project_type_lines(v_type, v_answers, v_people, v_date, v_budget) l
   where not l.is_optional
     and not exists (select 1 from project_items i where i.project_id = p_project and i.need_id = l.need_id)
     and (v_seen is null
          or exists (select 1 from project_type_needs n where n.id = l.need_id and n.created_at > v_seen))
   order by l.sort_order, l.name
   limit v_room
  on conflict (project_id, need_id) where need_id is not null do nothing;
  get diagnostics v_added = row_count;
  return v_added;
end $$;

revoke execute on function project_type_lines(uuid, jsonb, integer, date, bigint) from public, anon;
revoke execute on function project_items_rows(uuid) from public, anon;
revoke execute on function project_reconcile(uuid) from public, anon;
grant execute on function project_type_lines(uuid, jsonb, integer, date, bigint) to authenticated, service_role;
grant execute on function project_reconcile(uuid) to authenticated, service_role;
grant execute on function project_items_rows(uuid) to authenticated, service_role;
