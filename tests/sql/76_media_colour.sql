-- =====================================================================
-- A photograph's dominant colour (0076, slice 79), per role.
--
--   * the column holds a lowercase #rrggbb or nothing, whoever writes it:
--     the owner, an administrator, the superuser (it is painted into a
--     style attribute on public pages);
--   * the owner writes it on their own photographs, at insert and after;
--     another parceiro writes it on none, and adds no photograph to a
--     listing that is not theirs;
--   * a visitor reads it exactly where the photograph is public: a public
--     listing's visible photograph, not an unpublished listing's, not a
--     hidden one; and writes it nowhere;
--   * the constraint is validated, and RLS on media is what it was.
--
-- Seedless, as the real roles, one transaction rolled back.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91760000-0000-0000-0000-0000000000c1', 'dona@g79.ao',  'provider');
select tests_user('91760000-0000-0000-0000-0000000000c2', 'outro@g79.ao', 'provider');
select tests_user('91760000-0000-0000-0000-0000000000c9', 'admin@g79.ao', 'admin');

do $$
declare
  v_pub uuid := tests_provider('91760000-0000-0000-0000-0000000000c1', 'venue', 'g79');
  v_unp uuid := tests_provider('91760000-0000-0000-0000-0000000000c1', 'service', 'g79u', false);
  v_oth uuid := tests_provider('91760000-0000-0000-0000-0000000000c2', 'venue', 'g79o');
begin
  perform set_config('tests.g79_pub', v_pub::text, false);
  perform set_config('tests.g79_unp', v_unp::text, false);
  perform set_config('tests.g79_oth', v_oth::text, false);
end $$;

-- ---- 1. the shape, for everyone ------------------------------------------------
do $$
declare
  v_pub uuid := current_setting('tests.g79_pub')::uuid;
  v_bad text;
begin
  if not exists (select 1 from pg_constraint where conname = 'media_dominant_colour_hex'
                  and conrelid = 'public.media'::regclass and contype = 'c' and convalidated) then
    raise exception 'FAIL: media_dominant_colour_hex is missing or not validated';
  end if;
  if (select data_type from information_schema.columns
       where table_schema = 'public' and table_name = 'media' and column_name = 'dominant_colour') <> 'text' then
    raise exception 'FAIL: media.dominant_colour should be text';
  end if;
  foreach v_bad in array array['#1266B5', '#fff', 'red', '#12345g', '#1266b5;', ' #1266b5', '#1266b5ff',
                                'url(x)', '#1266b5;background:url(//x)', ''] loop
    begin
      insert into media (provider_id, kind, external_id, dominant_colour)
      values (v_pub, 'image', v_pub || '/bad', v_bad);
      raise exception 'FAIL: the superuser stored the colour %', quote_literal(v_bad);
    exception when check_violation then
      if sqlerrm not like '%media_dominant_colour_hex%' then raise; end if;
    end;
  end loop;
  raise notice 'PASS: only a lowercase #rrggbb (or nothing) is ever stored, even by the superuser';
end $$;

-- ---- 2. the owner ----------------------------------------------------------------
set local role authenticated;
select tests_login_as('91760000-0000-0000-0000-0000000000c1');
do $$
declare
  v_pub uuid := current_setting('tests.g79_pub')::uuid;
  v_unp uuid := current_setting('tests.g79_unp')::uuid;
  v_id uuid;
begin
  insert into media (provider_id, kind, external_id, dominant_colour)
  values (v_pub, 'image', v_pub || '/a', '#0b4f8f') returning id into v_id;
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub || '/b');
  insert into media (provider_id, kind, external_id, dominant_colour)
  values (v_unp, 'image', v_unp || '/c', '#7fb5e8');
  insert into media (provider_id, kind, external_id, dominant_colour)
  values (v_pub, 'image', v_pub || '/hidden', '#ff6600');

  if (select dominant_colour from media where id = v_id) is distinct from '#0b4f8f' then
    raise exception 'FAIL: the owner does not read back their photograph''s colour';
  end if;
  if (select dominant_colour from media where external_id = v_pub || '/b') is not null then
    raise exception 'FAIL: a photograph sent without a colour should have none';
  end if;

  update media set dominant_colour = '#062b4d' where id = v_id;
  if (select dominant_colour from media where id = v_id) is distinct from '#062b4d' then
    raise exception 'FAIL: the owner could not change their photograph''s colour';
  end if;

  begin
    update media set dominant_colour = 'navy' where id = v_id;
    raise exception 'FAIL: the owner stored a named colour';
  exception when check_violation then null;
  end;
  begin
    insert into media (provider_id, kind, external_id, dominant_colour)
    values (v_pub, 'image', v_pub || '/x', '#FFFFFF');
    raise exception 'FAIL: the owner stored an uppercase colour';
  exception when check_violation then null;
  end;
  raise notice 'PASS: the owner writes and reads the colour of their own photographs, in the one shape';
end $$;
reset role;

-- A team decision hides one photograph (0066): the row is written as
-- resolve_report() writes it, here directly, as the superuser.
insert into content_hides (target_type, target_id, provider_id, reason)
select 'media', m.id, m.provider_id, 'misleading_photos'
  from media m where m.external_id = current_setting('tests.g79_pub') || '/hidden';

-- ---- 3. another parceiro ---------------------------------------------------------
set local role authenticated;
select tests_login_as('91760000-0000-0000-0000-0000000000c2');
do $$
declare
  v_pub uuid := current_setting('tests.g79_pub')::uuid;
  v_n int;
begin
  update media set dominant_colour = '#000000' where provider_id = v_pub;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL: another parceiro recoloured % photographs', v_n; end if;
  begin
    insert into media (provider_id, kind, external_id, dominant_colour)
    values (v_pub, 'image', v_pub || '/intruso', '#000000');
    raise exception 'FAIL: another parceiro added a photograph to a listing not theirs';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: another parceiro writes no colour and adds no photograph to a listing not theirs';
end $$;
reset role;

-- ---- 4. a visitor ----------------------------------------------------------------
set local role anon;
select tests_logout();
do $$
declare
  v_pub uuid := current_setting('tests.g79_pub')::uuid;
  v_got text;
begin
  select string_agg(coalesce(dominant_colour, 'null'), ',' order by external_id) into v_got
    from media where provider_id = v_pub;
  -- /a and /b; not the hidden one.
  if v_got is distinct from '#062b4d,null' then
    raise exception 'FAIL: a visitor should read the public photographs'' colours (#062b4d,null), got %', v_got;
  end if;
  if exists (select 1 from media where dominant_colour in ('#7fb5e8', '#ff6600')) then
    raise exception 'FAIL: a visitor reads the colour of an unpublished listing''s or a hidden photograph';
  end if;
  begin
    update media set dominant_colour = '#000000' where provider_id = v_pub;
    raise exception 'FAIL: a visitor could update media';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a visitor reads the colour where the photograph is public, and writes none';
end $$;
reset role;

-- ---- 5. an administrator -----------------------------------------------------------
set local role authenticated;
select tests_login_as('91760000-0000-0000-0000-0000000000c9');
do $$
declare v_oth uuid := current_setting('tests.g79_oth')::uuid;
begin
  insert into media (provider_id, kind, external_id, dominant_colour)
  values (v_oth, 'image', v_oth || '/adm', '#cfe3f6');
  begin
    update media set dominant_colour = 'rgb(0,0,0)' where provider_id = v_oth;
    raise exception 'FAIL: an administrator stored a colour function';
  exception when check_violation then null;
  end;
  raise notice 'PASS: an administrator is held to the same shape';
end $$;
reset role;

-- ---- 6. RLS on media is unchanged by 0076 -----------------------------------------
-- 0076 adds no policy and changes none. The permissive pair that decides who
-- reads and writes a photograph is still exactly media_owner_write and
-- media_public_read; other migrations may add restrictive policies (0081's
-- media_active_account_* for suspended accounts), so those are not counted
-- here. No policy on media mentions the colour, so it follows its row.
do $$
begin
  if (select string_agg(policyname, ',' order by policyname) from pg_policies
       where schemaname = 'public' and tablename = 'media' and permissive = 'PERMISSIVE')
     is distinct from 'media_owner_write,media_public_read' then
    raise exception 'FAIL: media''s permissive policies changed';
  end if;
  if exists (select 1 from pg_policies
              where schemaname = 'public' and tablename = 'media'
                and (coalesce(qual, '') || coalesce(with_check, '')) ilike '%dominant_colour%') then
    raise exception 'FAIL: a policy on media reads the colour';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.media'::regclass) then
    raise exception 'FAIL: RLS is off on media';
  end if;
  raise notice 'PASS: media keeps its two permissive policies and RLS; none reads the colour';
end $$;

rollback;
