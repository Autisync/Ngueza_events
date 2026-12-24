-- =====================================================================
-- A projecto never starts overdue (0071, slice 43c).
--
--   * project_due_date: the plain lead time when the longest lead fits,
--     otherwise every lead compressed into [tomorrow, date], in order,
--     across month and year ends (the cases of tests/unit/project-math);
--   * a wedding created 39 days before its date, through reconcile as its
--     owner: nothing due before day 1, so nothing «Atrasado» on day 0 or
--     day 1; the longest lead falls due on day 1; the order of the dates
--     follows the order of the leads; a line left undone is overdue on
--     day 2 like any other; an optional idea longer than every required
--     line never falls due before tomorrow either;
--   * only signed-in people and the server may call the function.
--
-- Runs seedless, as the real anon and authenticated roles.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91710000-0000-0000-0000-0000000000a1', 'ana@g43c.ao', 'client');

-- ---- 1. the rule ------------------------------------------------------------
do $$
declare r record;
begin
  for r in select * from (values
    -- date, weeks, longest, today, expected
    ('2027-01-28'::date, 52, 52, '2026-12-20'::date, '2026-12-21'::date),  -- 39 days, over a year end
    ('2027-01-28', 26, 52, '2026-12-20', '2027-01-09'),
    ('2027-01-28', 12, 52, '2026-12-20', '2027-01-19'),
    ('2027-01-28',  8, 52, '2026-12-20', '2027-01-22'),
    ('2027-01-28',  4, 52, '2026-12-20', '2027-01-25'),
    ('2027-01-28',  1, 52, '2026-12-20', '2027-01-27'),
    ('2027-01-28',  0, 52, '2026-12-20', '2027-01-28'),
    ('2028-02-29', 52, 52, '2028-01-31', '2028-02-01'),                    -- a leap day
    ('2028-02-29', 26, 52, '2028-01-31', '2028-02-15'),
    ('2027-03-01',  4,  8, '2027-02-27', '2027-02-28'),                    -- no 29 Feb in 2027
    ('2031-12-15', 26, 26, '2031-06-01', '2031-06-16'),                    -- fits: unchanged
    ('2031-12-15', 26, 26, '2031-06-15', '2031-06-16'),                    -- exactly fits
    ('2027-01-10', 12, 12, '2027-01-10', '2027-01-10'),                    -- today
    ('2027-01-11', 12, 12, '2027-01-10', '2027-01-11'),                    -- tomorrow
    ('2027-01-01', 12, 12, '2027-01-10', '2027-01-01'),                    -- past
    ('2027-01-28',104, 52, '2026-12-20', '2026-12-21'),                    -- longer than the longest
    ('2028-06-01',104, 52, '2026-12-20', '2026-12-21'),                    -- longer, nothing compressed
    ('2027-01-28',  4,  0, '2026-12-20', '2026-12-31'),                    -- longest 0: plain when it fits
    ('2027-01-28',  8,  0, '2027-01-10', '2027-01-11'),                    -- longest 0: never before tomorrow
    ('2027-01-01',  4,  0, '2027-01-10', '2027-01-01')                     -- longest 0, past: the date
  ) as t(d, w, l, f, expected)
  loop
    if project_due_date(r.d, r.w, r.l, r.f) is distinct from r.expected then
      raise exception 'FAIL: project_due_date(%, %, %, %) = %, expected %',
        r.d, r.w, r.l, r.f, project_due_date(r.d, r.w, r.l, r.f), r.expected;
    end if;
  end loop;
  if project_due_date(null, 4, 8, '2027-01-01') is not null then
    raise exception 'FAIL: a projecto with no date got a due date';
  end if;
  if project_due_date('2031-12-15', 26, null, null) <> '2031-06-16' then
    raise exception 'FAIL: without a day to count from the plain lead time was not kept';
  end if;
  -- While the date is ahead, nothing ever falls due before tomorrow,
  -- whatever the lead and the longest lead (compressed or not).
  if exists (select 1 from generate_series(0, 120) w, generate_series(0, 60) l, generate_series(2, 900, 7) ahead
              where project_due_date('2026-12-20'::date + ahead, w, l, '2026-12-20') < '2026-12-21') then
    raise exception 'FAIL: a line fell due before tomorrow while the date was ahead';
  end if;
  raise notice 'PASS: due dates keep their lead when it fits and are compressed from tomorrow when it does not';
end $$;

-- ---- 2. a wedding 39 days away ------------------------------------------------
insert into project_types (id, slug, name, date_label, people_label) values
  ('92710000-0000-0000-0000-0000000000b1', 't-g43c-casamento', 'Casamento', 'Data do casamento', 'Convidados');
insert into project_type_needs (project_type_id, name, weeks_before, sort_order, is_optional)
select '92710000-0000-0000-0000-0000000000b1', name, weeks, ord, optional
  from (values ('Local', 52, 1, false), ('Fotografia', 40, 2, false), ('Catering', 36, 3, false),
               ('Música', 30, 4, false), ('Vestido', 26, 5, false), ('Decoração', 20, 6, false),
               ('Convites', 16, 7, false), ('Bolo', 12, 8, false), ('Alianças', 8, 9, false),
               ('Transporte', 6, 10, false), ('Maquilhagem', 4, 11, false), ('Confirmar tudo', 0, 12, false),
               ('Lua de mel', 104, 13, true)) as n(name, weeks, ord, optional);

set role authenticated;
select tests_login_as('91710000-0000-0000-0000-0000000000a1');
do $$
declare
  v_id uuid;
  v_today date := (now() at time zone 'Africa/Luanda')::date;
  v_n int;
begin
  insert into projects (project_type_id, title, target_date, needs_seen_at)
  values ('92710000-0000-0000-0000-0000000000b1', 'O nosso casamento', v_today + 39, null) returning id into v_id;
  select project_reconcile(v_id) into v_n;
  if v_n <> 12 then raise exception 'FAIL: reconcile added % lines, expected 12', v_n; end if;

  -- Day 0 and day 1: «Atrasado» is a date before today (lib/project-math itemTiming).
  if exists (select 1 from project_items where project_id = v_id and due_date < v_today + 1) then
    raise exception 'FAIL: a new projecto has a line due before tomorrow: %',
      (select string_agg(name || ' ' || due_date, ', ') from project_items where project_id = v_id and due_date < v_today + 1);
  end if;
  if (select due_date from project_items where project_id = v_id and name = 'Local') <> v_today + 1 then
    raise exception 'FAIL: the longest lead is due %, expected tomorrow',
      (select due_date from project_items where project_id = v_id and name = 'Local');
  end if;
  if (select due_date from project_items where project_id = v_id and name = 'Confirmar tudo') <> v_today + 39 then
    raise exception 'FAIL: a lead of 0 moved off the date';
  end if;
  -- Order: a longer lead is never due after a shorter one.
  if exists (select 1 from project_items a join project_type_needs na on na.id = a.need_id,
                           project_items b join project_type_needs nb on nb.id = b.need_id
              where a.project_id = v_id and b.project_id = v_id
                and na.weeks_before > nb.weeks_before and a.due_date > b.due_date) then
    raise exception 'FAIL: the due dates do not follow the order of the lead times';
  end if;
  -- Day 2: the line due on day 1, still undone, is overdue like any other.
  if (select count(*) from project_items where project_id = v_id and status = 'todo' and due_date < v_today + 2) < 1 then
    raise exception 'FAIL: nothing became overdue once a compressed date passed';
  end if;

  -- An optional idea longer than every required line, on a date far enough
  -- for nothing to be compressed: its plain date is long past, so it is
  -- offered from tomorrow (the administrator's preview reads the same).
  if (select due_date from project_type_lines('92710000-0000-0000-0000-0000000000b1', '{}'::jsonb, null,
                                              v_today + 400, null) where name = 'Lua de mel') <> v_today + 1 then
    raise exception 'FAIL: a long optional idea fell due before tomorrow';
  end if;
  if (select due_date from project_type_lines('92710000-0000-0000-0000-0000000000b1', '{}'::jsonb, null,
                                              v_today + 400, null) where name = 'Local') <> v_today + 400 - 364 then
    raise exception 'FAIL: the longest required lead was moved although it fits';
  end if;

  -- Moving the date two weeks closer: the rule applies again, from today.
  -- (lib/projects.ts updatePlan runs the same statement; the integration
  -- test drives it through the app.)
  update projects set target_date = v_today + 25 where id = v_id;
  update project_items i
     set due_date = project_due_date(v_today + 25, n.weeks_before, 52, v_today)
    from project_type_needs n
   where n.id = i.need_id and i.project_id = v_id;
  if exists (select 1 from project_items where project_id = v_id and due_date < v_today + 1) then
    raise exception 'FAIL: re-dating put a line before tomorrow';
  end if;
  raise notice 'PASS: a wedding 39 days away starts with nothing overdue, the longest lead due tomorrow, in order';
end $$;
reset role;

-- ---- 3. who may call it ----------------------------------------------------------
do $$
begin
  if has_function_privilege('anon', 'project_due_date(date, integer, integer, date)', 'execute') then
    raise exception 'FAIL: a visitor may call project_due_date';
  end if;
  if not has_function_privilege('authenticated', 'project_due_date(date, integer, integer, date)', 'execute') then
    raise exception 'FAIL: a signed-in owner cannot date their own lines';
  end if;
  raise notice 'PASS: project_due_date is for signed-in people and the server only';
end $$;

rollback;
