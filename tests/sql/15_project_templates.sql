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
  insert into projects (project_type_id, title, people_count, budget_minor)
  values ('92570000-0000-0000-0000-0000000000b1', 'A minha festa', 30, 100000) returning id into v_id;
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

rollback;
