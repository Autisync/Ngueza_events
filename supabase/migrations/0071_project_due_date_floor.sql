-- =====================================================================
-- 0071 — launch UX truths (slice 43c)
--
-- Three facts the screens could not tell truthfully before:
--   1. a projecto never starts overdue (C1), below;
--   2. a search that finds nothing only because the spaces are taken that
--      day can say so and offer the nearest free days (V1);
--   3. how many days a quote request collects offers, for the visitor's
--      explainer (V1), from the same place the column default reads.
-- Alongside 1, project_items.due_date_by_hand records which line dates
-- the owner chose, so re-dating by the rule leaves them alone.
--
-- ---- 1. a projecto never starts overdue ---------------------------------
--
-- Until now a line's "reservar até" was the projecto's date minus the
-- need's lead time (0056 project_type_lines: p_date - weeks_before * 7),
-- with no floor. A wedding created 39 days before its date has needs with
-- leads of 6 to 12 months, so 10 of its 12 lines were born «Atrasado».
--
-- One rule, in one function, used by every path that dates a line:
--
--   * When the time left is enough for the longest lead, nothing changes:
--     due = date - lead.
--   * When it is not, every lead is compressed in proportion into the
--     days from tomorrow to the date:
--        window = date - (today + 1)
--        due    = date - ceil(lead_days * window / longest_days)
--     The order of the leads is kept, the longest falls due tomorrow and
--     a lead of 0 stays on the date itself.
--
-- Tomorrow, not today: a line due today is overdue the next morning, so a
-- projecto created on day 0 would show «Atrasado» on day 1. With the floor
-- at day 1 nothing is overdue on day 0 or day 1, and a line left undone
-- past its compressed date still becomes «Atrasado» like any other.
--
-- A date already past, or today, puts every line on the date itself.
-- =====================================================================

create or replace function project_due_date(p_date date, p_weeks integer, p_longest_weeks integer, p_from date)
returns date language sql immutable as $$
  select case
    when p_date is null or p_weeks is null then null
    -- No day to count from: the plain lead time.
    when p_from is null then p_date - p_weeks * 7
    -- Nothing to compress against, or the longest lead still falls due
    -- tomorrow or later: the plain lead time, but never before tomorrow
    -- (or the date itself when that is sooner). Only a lead longer than the
    -- longest given (an optional idea) can meet that floor here.
    when p_longest_weeks is null or p_longest_weeks <= 0 or p_date - p_longest_weeks * 7 >= p_from + 1
      then greatest(p_date - p_weeks * 7, least(p_from + 1, p_date))
    -- Compressed into [least(tomorrow, date), date]. Integer ceil; the
    -- window is shorter than the longest lead here (under 728 days), so
    -- the product stays far inside integer. least(): a line whose own
    -- lead exceeds the longest given never lands before the floor.
    else p_date - ((least(p_weeks, p_longest_weeks) * 7 * greatest(0, p_date - least(p_from + 1, p_date))
                    + p_longest_weeks * 7 - 1) / (p_longest_weeks * 7))
  end
$$;

comment on function project_due_date(date, integer, integer, date) is
  'A projecto line''s due date (slice 43c): date - lead, compressed in proportion when the longest lead '
  'does not fit between tomorrow (p_from + 1) and the date. Never before tomorrow while the date is ahead.';

revoke execute on function project_due_date(date, integer, integer, date) from public, anon;
grant execute on function project_due_date(date, integer, integer, date) to authenticated, service_role;

-- 0056's computation of a template's lines, now dated through the rule
-- above from today in Luanda. Same signature and result, so reconcile,
-- the administrator's preview and their grants are unchanged. The longest
-- lead is the longest of the lines every projecto gets (optional ideas
-- left out, so an idea with a long lead does not squeeze the plan); an
-- idea longer than that never falls due before tomorrow.
create or replace function project_type_lines(p_type uuid, p_answers jsonb, p_people integer,
                                              p_date date, p_budget bigint)
returns table (need_id uuid, name text, kind text, category_id uuid, quantity integer,
               estimate_minor bigint, due_date date, sort_order integer, tip text,
               is_optional boolean, predecessor_id uuid)
language sql stable as $$
  with l as (
    select n.*,
           coalesce(max(n.weeks_before) filter (where not n.is_optional) over (),
                    max(n.weeks_before) over ()) as longest
      from project_type_needs n
     where n.project_type_id = p_type
       and n.is_active
       and (n.question_id is null
            or (p_answers ? n.question_id::text and (p_answers ->> n.question_id::text)::boolean = n.when_answer))
  )
  select l.id, l.name, l.kind, l.category_id,
         case when l.qty_milli_per_person is null or p_people is null then null
              else least(100000, greatest(1, (p_people::bigint * l.qty_milli_per_person + 999) / 1000))::integer end,
         case when p_budget is null or l.budget_share_bp = 0 then null
              -- floor(b x s / 10000) without b x s, which can pass bigint
              else (p_budget / 10000) * l.budget_share_bp + (p_budget % 10000) * l.budget_share_bp / 10000 end,
         project_due_date(p_date, l.weeks_before, l.longest, (now() at time zone 'Africa/Luanda')::date),
         l.sort_order, l.tip, l.is_optional, l.predecessor_id
    from l
   order by l.sort_order, l.name;
$$;

-- ---- dates the owner set by hand -------------------------------------------
-- A line's date is the rule's until its owner changes it on the line's own
-- form (lib/projects.ts updatePlanItem sets this). Moving the projecto's
-- date re-dates only the rule's lines; a line dated by hand keeps its
-- distance to the date, as every line did before. «Prioritário» is only
-- for a date the rule brought forward, never one the owner chose.
alter table project_items
  add column due_date_by_hand boolean not null default false;

comment on column project_items.due_date_by_hand is
  'Slice 43c: the owner set this line''s due date themselves; re-dating by the rule leaves it alone.';

-- Until now every template line was dated date - weeks_before * 7 (0056),
-- and a change of date shifted it by the same days, which keeps that
-- equality. A template line whose date differs was set by hand (or its
-- need's lead was changed since by an administrator: kept as it is too,
-- the cautious reading).
update project_items i
   set due_date_by_hand = true
  from projects p, project_type_needs n
 where p.id = i.project_id
   and n.id = i.need_id
   and p.target_date is not null
   and i.due_date is not null
   and i.due_date <> p.target_date - n.weeks_before * 7;

-- ---- existing projectos ------------------------------------------------------
-- Open template lines (todo, doing) still on the old rule's date are
-- re-dated by the new rule, from the day each projecto was created: what
-- it would have been given. A date only ever moves later, never earlier.
-- Lines dated by hand (later or earlier), lines treated or marked "Não
-- preciso", lines the owner added (no need), and projectos with no date
-- are untouched. A projecto created only days before its date keeps
-- lines whose compressed date has since passed: those read «Atrasado»,
-- truthfully, from the day after they fell due.
with longest as (
  select i.project_id, max(n.weeks_before) as weeks
    from project_items i
    join project_type_needs n on n.id = i.need_id
   where i.status in ('todo', 'doing')
   group by i.project_id
), redated as (
  select i.id,
         project_due_date(p.target_date, n.weeks_before, l.weeks,
                          (p.created_at at time zone 'Africa/Luanda')::date) as due
    from project_items i
    join projects p on p.id = i.project_id
    join project_type_needs n on n.id = i.need_id
    join longest l on l.project_id = i.project_id
   where i.status in ('todo', 'doing')
     and p.target_date is not null
     and i.due_date is not null
     and not i.due_date_by_hand
)
update project_items i
   set due_date = r.due
  from redated r
 where r.id = i.id
   and r.due > i.due_date;

-- ---- 2. the nearest free days for spaces a search excluded -------------------
-- A visitor sees no booking rows (RLS), so "which of the next days is free"
-- cannot be computed from the page: not exists over bookings would answer
-- every day. Like resource_is_free (0014), this returns only what the
-- public calendar shows anyway: days, never bookings. Only active spaces of
-- venues the public may see (provider_is_public: published, verified, the
-- owner's account active, and whatever later rules that function adds)
-- count, at most 50 of them, over the next 120
-- days from p_from (never before today in Luanda), at most 7 days returned.
-- A day is whole, 00:00 to 23:59:59 in Luanda, the way search reads a date.
create or replace function next_free_days(p_resource_ids uuid[], p_from date, p_limit integer default 3)
returns setof date
language sql
stable
security definer
set search_path = public
as $$
  with start as (
    select greatest(coalesce(p_from, (now() at time zone 'Africa/Luanda')::date),
                    (now() at time zone 'Africa/Luanda')::date) as d
  ), spaces as (
    select r.id
      from resources r
      join providers p on p.id = r.provider_id
     where r.id = any ((coalesce(p_resource_ids, '{}'::uuid[]))[1:50])
       and r.is_active
       and p.supplier_type = 'venue'
       and provider_is_public(p.id)
  )
  select day::date
    from start, generate_series(start.d, start.d + 120, interval '1 day') as day
   where exists (
     select 1 from spaces s
      where resource_is_free(s.id,
                             (day::date + time '00:00') at time zone 'Africa/Luanda',
                             (day::date + time '23:59:59') at time zone 'Africa/Luanda'))
   order by day
   limit least(greatest(coalesce(p_limit, 3), 0), 7);
$$;

comment on function next_free_days(uuid[], date, integer) is
  'Slice 43c: the first free whole days (Africa/Luanda) from p_from for any of the given spaces of '
  'public venues (provider_is_public). Days only, never bookings; what the public calendar already shows.';

revoke execute on function next_free_days(uuid[], date, integer) from public;
grant execute on function next_free_days(uuid[], date, integer) to anon, authenticated, service_role;

-- ---- 3. how long a quote request collects offers, said once ------------------
-- The visitor's explainer on /pedir-orcamento says «recebe propostas
-- durante 14 dias». That figure is the column default from 0027; a page
-- literal would drift the day someone changes it. One function, read by
-- both the default and the page.
create or replace function quote_request_days()
returns integer
language sql
immutable
set search_path = public
as $$ select 14 $$;

comment on function quote_request_days() is
  'Slice 43c: the days a quote request stays open for offers; the default of quote_requests.expires_at.';

revoke execute on function quote_request_days() from public;
grant execute on function quote_request_days() to anon, authenticated, service_role;

alter table quote_requests
  alter column expires_at set default (now() + make_interval(days => quote_request_days()));
