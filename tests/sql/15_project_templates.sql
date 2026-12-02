-- =====================================================================
-- Templates for any goal (0056, slice 57b).
--
--   * answers are the owner's only (no administrator clause);
--   * a group takes no project and holds no needs;
--   * a need's predecessor and question belong to its own template;
--   * an answer is to a question of the project's own template;
--   * reconcile adds each need once, never one marked "Não preciso",
--     never an optional one, and only what the answers call for.
--
-- Runs seedless, as the real anon and authenticated roles.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91570000-0000-0000-0000-0000000000a1', 'ana@g57b.ao',   'client');
select tests_user('91570000-0000-0000-0000-0000000000a2', 'bento@g57b.ao', 'client');
select tests_user('91570000-0000-0000-0000-0000000000a9', 'admin@g57b.ao', 'admin');

create or replace function pg_temp.refusal(p_sql text) returns text language plpgsql as $$
declare v_state text; v_name text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_name = constraint_name;
  return v_state || ':' || coalesce(nullif(v_name, ''), '-');
end $$;

insert into project_types (id, slug, name, is_group) values
  ('92570000-0000-0000-0000-0000000000b0', 't-g57b-grupo', 'Grupo', true);
insert into project_types (id, slug, name, parent_id, date_label, people_label) values
  ('92570000-0000-0000-0000-0000000000b1', 't-g57b-festa', 'Festa', '92570000-0000-0000-0000-0000000000b0', 'Data', 'Convidados'),
  ('92570000-0000-0000-0000-0000000000b2', 't-g57b-outra', 'Outra', '92570000-0000-0000-0000-0000000000b0', null, null);
insert into project_type_questions (id, project_type_id, prompt) values
  ('93570000-0000-0000-0000-0000000000c1', '92570000-0000-0000-0000-0000000000b1', 'Vai haver música ao vivo?'),
  ('93570000-0000-0000-0000-0000000000c2', '92570000-0000-0000-0000-0000000000b2', 'Pergunta de outro modelo?');
insert into project_type_needs (id, project_type_id, name, budget_share_bp, weeks_before, sort_order, kind,
                                qty_milli_per_person, is_optional, question_id, when_answer) values
  ('94570000-0000-0000-0000-0000000000d1', '92570000-0000-0000-0000-0000000000b1', 'Local',  6000, 10, 10, 'book', null, false, null, null),
  ('94570000-0000-0000-0000-0000000000d2', '92570000-0000-0000-0000-0000000000b1', 'Cadeiras', 4000, 2, 20, 'task', 1000, false, null, null),
  ('94570000-0000-0000-0000-0000000000d3', '92570000-0000-0000-0000-0000000000b1', 'Banda', 0, 8, 30, 'book', null, false,
   '93570000-0000-0000-0000-0000000000c1', true),
  ('94570000-0000-0000-0000-0000000000d4', '92570000-0000-0000-0000-0000000000b1', 'Lembranças', 0, 2, 40, 'order', null, true, null, null);

-- ---- 1. the shape of templates ---------------------------------------------
do $$
begin
  if pg_temp.refusal($q$insert into project_type_needs (project_type_id, name) values ('92570000-0000-0000-0000-0000000000b0', 'X')$q$)
     <> '23514:project_types_group_needs' then
    raise exception 'FAIL: a group was given a need';
  end if;
  if pg_temp.refusal($q$update project_type_needs set question_id = '93570000-0000-0000-0000-0000000000c2', when_answer = true
                         where id = '94570000-0000-0000-0000-0000000000d1'$q$) <> '23514:project_type_needs_question' then
    raise exception 'FAIL: a need hung on another template''s question';
  end if;
  if pg_temp.refusal($q$insert into project_types (slug, name, parent_id) values ('t-g57b-x', 'X', '92570000-0000-0000-0000-0000000000b1')$q$)
     <> '23514:project_types_parent_group' then
    raise exception 'FAIL: a template was put under a template';
  end if;
  raise notice 'PASS: groups hold templates, not needs; a need''s question is of its own template';
end $$;

-- ---- 2. a project, its answers, and reconcile -------------------------------
set role authenticated;
select tests_login_as('91570000-0000-0000-0000-0000000000a1');
do $$
declare v_id uuid; v_n int;
begin
  if pg_temp.refusal($q$insert into projects (project_type_id, title) values ('92570000-0000-0000-0000-0000000000b0', 'Grupo')$q$)
     <> '42501:-' then
    raise exception 'FAIL: a project was made from a group';
  end if;
  -- As the 57b build makes it: no baseline (the default is for older builds).
  insert into projects (project_type_id, title, people_count, budget_minor, needs_seen_at)
  values ('92570000-0000-0000-0000-0000000000b1', 'A minha festa', 30, 100000, null) returning id into v_id;
  perform set_config('tests.g57b', v_id::text, true);
  select project_reconcile(v_id) into v_n;
  if v_n <> 2 then raise exception 'FAIL: reconcile added % lines, expected 2 (no band unanswered, no idea)', v_n; end if;
  if (select quantity from project_items where project_id = v_id and name = 'Cadeiras') <> 30 then
    raise exception 'FAIL: one chair per guest did not come to 30';
  end if;
  if (select estimate_minor from project_items where project_id = v_id and name = 'Local') <> 60000 then
    raise exception 'FAIL: 60 %% of 100000 cêntimos is not 60000';
  end if;
  select project_reconcile(v_id) into v_n;
  if v_n <> 0 then raise exception 'FAIL: reconcile twice added % more', v_n; end if;

  insert into project_answers (project_id, question_id, answer) values (v_id, '93570000-0000-0000-0000-0000000000c1', true);
  select project_reconcile(v_id) into v_n;
  if v_n <> 1 then raise exception 'FAIL: answering Sim added % lines, expected the band', v_n; end if;

  if pg_temp.refusal(format($q$insert into project_answers (project_id, question_id, answer)
                               values (%L, '93570000-0000-0000-0000-0000000000c2', true)$q$, v_id))
     <> '23514:project_answers_own_question' then
    raise exception 'FAIL: a project answered another template''s question';
  end if;

  update project_items set status = 'skipped' where project_id = v_id and name = 'Local';
  select project_reconcile(v_id) into v_n;
  if v_n <> 0 or (select count(*) from project_items where project_id = v_id and name = 'Local') <> 1 then
    raise exception 'FAIL: a line marked Não preciso came back';
  end if;
  raise notice 'PASS: reconcile adds each line once, as the answers say, never a skipped or optional one';
end $$;

-- ---- 3. answers are the owner's alone ---------------------------------------
select tests_login_as('91570000-0000-0000-0000-0000000000a2');
do $$
begin
  if exists (select 1 from project_answers) then raise exception 'FAIL: another client reads someone''s answers'; end if;
  if pg_temp.refusal(format($q$insert into project_answers (project_id, question_id, answer)
                               values (%L, '93570000-0000-0000-0000-0000000000c1', false)$q$, current_setting('tests.g57b')))
     = 'ok' then   -- refused by RLS, or first by the guard (it cannot see the project)
    raise exception 'FAIL: another client answered someone''s question';
  end if;
  if project_reconcile(current_setting('tests.g57b')::uuid) <> 0 then
    raise exception 'FAIL: another client reconciled someone''s project';
  end if;
end $$;
select tests_login_as('91570000-0000-0000-0000-0000000000a9');
do $$
begin
  if exists (select 1 from project_answers) then raise exception 'FAIL: an administrator reads clients'' answers'; end if;
  raise notice 'PASS: answers are their owner''s only: not another client''s, not an administrator''s';
end $$;
reset role;

set role anon;
select tests_logout();
do $$
begin
  if pg_temp.refusal('select 1 from project_answers') not like '42501%' then
    raise exception 'FAIL: a visitor reads answers';
  end if;
  raise notice 'PASS: visitors read no answers';
end $$;
reset role;

-- ---- 4. review fixes: the cap, adoption, the baseline, bounds, a template kept ----
-- Reconcile never fails a save on the cap; "Não preciso" frees a place;
-- only a template line can be skipped; a line without a need but with a
-- need's name is adopted, not doubled; a project made before 0056 takes
-- only needs created since; quantities stay within the line's bound.
set role authenticated;
select tests_login_as('91570000-0000-0000-0000-0000000000a1');
do $$
declare v_id uuid := current_setting('tests.g57b')::uuid; v_n int; v_other uuid;
begin
  -- Fill the project to 60 lines a person works on.
  insert into project_items (project_id, name, sort_order)
  select v_id, 'Linha ' || g, 500 + g
    from generate_series(1, 60 - (select count(*) from project_items where project_id = v_id and status <> 'skipped')) g;
  if pg_temp.refusal(format($q$insert into project_items (project_id, name) values (%L, 'Uma a mais')$q$, v_id))
     <> '23514:project_items_limit' then
    raise exception 'FAIL: a 61st line was accepted';
  end if;
  -- Skipped lines do not count, but bringing one back needs a place.
  if pg_temp.refusal(format($q$update project_items set status = 'todo' where project_id = %L and name = 'Local'$q$, v_id))
     <> '23514:project_items_limit' then
    raise exception 'FAIL: "Afinal preciso" went past 60 lines';
  end if;
  if pg_temp.refusal(format($q$insert into project_items (project_id, name, status) values (%L, 'Minha', 'skipped')$q$, v_id))
     <> '23514:project_items_skip_template_only' then
    raise exception 'FAIL: a line the person added was marked Não preciso';
  end if;
  perform set_config('tests.g57b_other', '', true);
end $$;
reset role;

-- An administrator adds a need while the project is full (and one to
-- another template).
insert into project_types (id, slug, name, parent_id) values
  ('92570000-0000-0000-0000-0000000000b3', 't-g57b-terceira', 'Terceira', '92570000-0000-0000-0000-0000000000b0');
insert into project_type_needs (id, project_type_id, name, budget_share_bp, weeks_before, sort_order)
values ('94570000-0000-0000-0000-0000000000d5', '92570000-0000-0000-0000-0000000000b1', 'Segurança', 0, 1, 50),
       ('94570000-0000-0000-0000-0000000000d6', '92570000-0000-0000-0000-0000000000b3', 'Da outra', 0, 1, 10);

set role authenticated;
select tests_login_as('91570000-0000-0000-0000-0000000000a1');
do $$
declare v_id uuid := current_setting('tests.g57b')::uuid; v_n int;
begin
  update projects set title = 'A minha festa grande' where id = v_id;
  select project_reconcile(v_id) into v_n;          -- must not raise
  if v_n <> 0 then raise exception 'FAIL: reconcile went past the cap (added %)', v_n; end if;
  delete from project_items where project_id = v_id and name = 'Linha 1';
  select project_reconcile(v_id) into v_n;
  if v_n <> 1 or not exists (select 1 from project_items where project_id = v_id and name = 'Segurança') then
    raise exception 'FAIL: reconcile did not use the place freed (added %)', v_n;
  end if;
  raise notice 'PASS: the 60-line cap counts working lines; reconcile adds what fits and never fails the save';

  -- A line's need is one of its own template's; "Não preciso" cannot make
  -- a project grow without end (skip, unlink, repeat).
  if pg_temp.refusal(format($q$insert into project_items (project_id, need_id, name, status)
                               values (%L, '94570000-0000-0000-0000-0000000000d6', 'Alheia', 'skipped')$q$, v_id))
     <> '23514:project_items_need_template' then
    raise exception 'FAIL: a line took a need of another template';
  end if;
  for i in 1..60 loop
    v_n := 0;
    begin
      insert into project_items (project_id, need_id, name, status)
      values (v_id, '94570000-0000-0000-0000-0000000000d4', 'Repetida', 'skipped');
      update project_items set need_id = null where project_id = v_id and name = 'Repetida' and need_id is not null;
    exception when check_violation then
      exit;
    end;
  end loop;
  if (select count(*) from project_items where project_id = v_id) > 100 then
    raise exception 'FAIL: a project grew past 100 rows';
  end if;
  raise notice 'PASS: a line''s need is of its own template; a project holds at most 100 rows';

  -- A project from before 0056 (its baseline later than every need here).
  -- (Its baseline in the future stands for needs all older than it.)
  insert into projects (project_type_id, title, needs_seen_at)
  values ('92570000-0000-0000-0000-0000000000b1', 'Antiga', now() + interval '1 hour')
  returning id into v_id;
  insert into project_items (project_id, name, sort_order) values (v_id, 'Salão da tia', 10);  -- 'Local', renamed
  select project_reconcile(v_id) into v_n;
  if v_n <> 0 then raise exception 'FAIL: an old project got back % lines its owner removed or renamed', v_n; end if;
  perform set_config('tests.g57b_old', v_id::text, true);

  -- A build that does not know the column (57a, or after a rollback) gets
  -- the default baseline: its own copied lines are never doubled.
  declare v_57a uuid;
  begin
    insert into projects (project_type_id, title) values ('92570000-0000-0000-0000-0000000000b1', 'De 57a')
    returning id into v_57a;
    insert into project_items (project_id, name) values (v_57a, 'Local');
    if (select needs_seen_at from projects where id = v_57a) is null or project_reconcile(v_57a) <> 0 then
      raise exception 'FAIL: a project made without the column took no baseline, or got lines doubled';
    end if;
  end;

  if pg_temp.refusal(format($q$update projects set project_type_id = '92570000-0000-0000-0000-0000000000b2' where id = %L$q$, v_id))
     <> '23514:projects_keep_template' then
    raise exception 'FAIL: a project changed template';
  end if;
  insert into projects (project_type_id, title) values ('92570000-0000-0000-0000-0000000000b2', 'Na outra');
end $$;
reset role;

insert into project_type_needs (project_type_id, name, budget_share_bp, weeks_before, sort_order, created_at)
values ('92570000-0000-0000-0000-0000000000b1', 'Nova depois', 0, 1, 60, now() + interval '2 hours');

set role authenticated;
select tests_login_as('91570000-0000-0000-0000-0000000000a1');
do $$
declare v_n int;
begin
  select project_reconcile(current_setting('tests.g57b_old')::uuid) into v_n;
  if v_n <> 1 then raise exception 'FAIL: an old project did not get the need created since (added %)', v_n; end if;
  raise notice 'PASS: a project from before 0056 takes only needs created since; a project keeps its template';
end $$;

select tests_login_as('91570000-0000-0000-0000-0000000000a9');
do $$
begin
  if pg_temp.refusal($q$update project_types set is_group = true, parent_id = null
                         where id = '92570000-0000-0000-0000-0000000000b2'$q$) <> '23514:project_types_group_projects' then
    raise exception 'FAIL: a template with projects became a group';
  end if;
  if pg_temp.refusal($q$update project_types set default_month = 4, default_day = 31
                         where id = '92570000-0000-0000-0000-0000000000b2'$q$) <> '23514:project_types_default_day' then
    raise exception 'FAIL: 31 April was accepted as a fixed date';
  end if;
  if pg_temp.refusal($q$update project_types set default_month = 2, default_day = 29
                         where id = '92570000-0000-0000-0000-0000000000b2'$q$) <> 'ok' then
    raise exception 'FAIL: 29 February was refused';
  end if;
  if project_type_in_use('92570000-0000-0000-0000-0000000000b2') is not true then
    raise exception 'FAIL: an administrator was not told the template is in use';
  end if;
  if pg_temp.refusal($q$update project_type_needs set qty_milli_per_person = 1000001
                         where id = '94570000-0000-0000-0000-0000000000d2'$q$) not like '23514%' then
    raise exception 'FAIL: more than 1000 a person was accepted';
  end if;
  update project_type_needs set qty_milli_per_person = 1000000 where id = '94570000-0000-0000-0000-0000000000d2';
  if (select quantity from project_type_lines('92570000-0000-0000-0000-0000000000b1', '{}', 100000, null, null)
       where name = 'Cadeiras') <> 100000 then
    raise exception 'FAIL: a quantity went past the line''s bound of 100000';
  end if;
  raise notice 'PASS: a template with projects stays a template; fixed dates exist; quantities stay in bounds';
end $$;

reset role;
set role service_role;
do $$
begin
  if pg_temp.refusal($q$update project_types set is_group = true, parent_id = null
                         where id = '92570000-0000-0000-0000-0000000000b2'$q$) <> '23514:project_types_group_projects' then
    raise exception 'FAIL: service_role turned a template with projects into a group';
  end if;
  raise notice 'PASS: a template with projects stays a template for service_role too';
end $$;
reset role;
set role authenticated;
reset role;

-- Retire-and-replace: "Não preciso" lines of needs no longer offered do not
-- fill a project's 100 rows.
insert into project_types (id, slug, name, parent_id) values
  ('92570000-0000-0000-0000-0000000000b4', 't-g57b-ciclo', 'Ciclo', '92570000-0000-0000-0000-0000000000b0');
insert into project_type_needs (project_type_id, name, sort_order)
select '92570000-0000-0000-0000-0000000000b4', 'Velha ' || g, g from generate_series(1, 40) g;
set role authenticated;
select tests_login_as('91570000-0000-0000-0000-0000000000a1');
do $$
declare v_id uuid;
begin
  insert into projects (project_type_id, title, needs_seen_at)
  values ('92570000-0000-0000-0000-0000000000b4', 'Ciclo', null) returning id into v_id;
  perform project_reconcile(v_id);
  update project_items set status = 'skipped' where project_id = v_id and need_id is not null;
  perform set_config('tests.g57b_cycle', v_id::text, true);
end $$;
reset role;
update project_type_needs set is_active = false where project_type_id = '92570000-0000-0000-0000-0000000000b4';
insert into project_type_needs (project_type_id, name, sort_order)
select '92570000-0000-0000-0000-0000000000b4', 'Nova ' || g, g from generate_series(1, 40) g;
update project_type_needs set is_active = false where project_type_id = '92570000-0000-0000-0000-0000000000b4' and name like 'Nova %';
insert into project_type_needs (project_type_id, name, sort_order)
select '92570000-0000-0000-0000-0000000000b4', 'Terceira ' || g, g from generate_series(1, 40) g;
do $$
begin
  if pg_temp.refusal($q$insert into project_type_needs (project_type_id, name) values ('92570000-0000-0000-0000-0000000000b4', 'A 41.ª')$q$)
     <> '23514:project_type_needs_limit' then
    raise exception 'FAIL: a template took a 41st offered need';
  end if;
end $$;
set role authenticated;
select tests_login_as('91570000-0000-0000-0000-0000000000a1');
do $$
declare v_id uuid := current_setting('tests.g57b_cycle')::uuid; v_n int;
begin
  select project_reconcile(v_id) into v_n;
  if v_n <> 40 then raise exception 'FAIL: after a retire-and-replace the new needs did not all arrive (%)', v_n; end if;
  insert into project_items (project_id, name) values (v_id, 'A minha linha');
  raise notice 'PASS: retired needs'' "Não preciso" lines do not fill a project; at most 40 offered needs';
end $$;

select tests_login_as('91570000-0000-0000-0000-0000000000a1');
do $$
begin
  if project_type_in_use('92570000-0000-0000-0000-0000000000b2') then
    raise exception 'FAIL: a client learnt whether a template is in use';
  end if;
end $$;
reset role;

rollback;
