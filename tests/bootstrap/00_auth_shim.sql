-- =====================================================================
-- Test-only shim.
--
-- In production Supabase supplies the `auth` schema, `auth.users` and
-- `auth.uid()`. CI runs against plain Postgres for speed, so this
-- recreates the minimum needed to exercise RLS.
--
-- NEVER applied to a real environment. Lives outside supabase/migrations
-- for exactly that reason.
-- =====================================================================

create schema if not exists auth;

-- Mirrors the columns 0016's triggers read. Not the whole GoTrue schema,
-- only the parts this system depends on.
create table if not exists auth.users (
  id                 uuid primary key,
  email              text,
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb not null default '{}',
  raw_app_meta_data  jsonb not null default '{}'
);
-- Read by the administrators' user list (0060, slice 40c). GoTrue sets it
-- on every sign-in; same name and type as on live.
alter table auth.users add column if not exists last_sign_in_at timestamptz;

-- Mirrors the parts of GoTrue's session tables that slice 40b reads and
-- deletes (0059): same names, same types, same cascade from a session to
-- its refresh tokens. On live these exist already and belong to Supabase
-- Auth; no migration creates them.
do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                  where n.nspname = 'auth' and t.typname = 'aal_level') then
    create type auth.aal_level as enum ('aal1', 'aal2', 'aal3');
  end if;
end $$;

create table if not exists auth.sessions (
  id           uuid primary key,
  user_id      uuid not null references auth.users (id) on delete cascade,
  created_at   timestamptz,
  updated_at   timestamptz,
  factor_id    uuid,
  aal          auth.aal_level,
  not_after    timestamptz,
  refreshed_at timestamp without time zone,
  user_agent   text,
  ip           inet,
  tag          text
);
create index if not exists sessions_user_id_idx on auth.sessions (user_id);

create table if not exists auth.refresh_tokens (
  instance_id uuid,
  id          bigserial primary key,
  token       varchar(255),
  user_id     varchar(255),
  revoked     boolean,
  created_at  timestamptz,
  updated_at  timestamptz,
  parent      varchar(255),
  session_id  uuid references auth.sessions (id) on delete cascade
);

-- Mirrors Supabase: reads the subject from the request's JWT claims.
-- The inner nullif matters: logged out, the setting is '' and a bare
-- ''::jsonb throws. Anonymous access is the most-exercised RLS path, so
-- it has to return null cleanly rather than error.
create or replace function auth.uid()
returns uuid language sql stable as $$
  select nullif(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub',
    ''
  )::uuid;
$$;

-- Test helpers: become a user, or become anonymous.
create or replace function tests_login_as(p_user uuid)
returns void language sql as $$
  select set_config('request.jwt.claims',
                    json_build_object('sub', p_user)::text, true);
$$;

-- Become a user with an assurance level, as Supabase's tokens carry one:
-- 'aal2' once the session passed a second factor (slice 41b).
create or replace function tests_login_as_aal(p_user uuid, p_aal text)
returns void language sql as $$
  select set_config('request.jwt.claims',
                    json_build_object('sub', p_user, 'aal', p_aal)::text, true);
$$;

create or replace function tests_logout()
returns void language sql as $$
  select set_config('request.jwt.claims', '', true);
$$;

-- Become a user on one of their sessions: the claims Supabase puts in an
-- access token, and lib/db.ts asRole() forwards (slice 40b).
create or replace function tests_login_on(p_user uuid, p_session uuid)
returns void language sql as $$
  select set_config('request.jwt.claims',
                    json_build_object('sub', p_user, 'session_id', p_session, 'aal', 'aal1')::text, true);
$$;

-- The same on a session whose assurance level is p_aal: 'aal2' once it has
-- passed a second factor, which admin_set_role() requires (slice 40c).
create or replace function tests_login_on(p_user uuid, p_session uuid, p_aal text)
returns void language sql as $$
  select set_config('request.jwt.claims',
                    json_build_object('sub', p_user, 'session_id', p_session, 'aal', p_aal)::text, true);
$$;

-- A GoTrue session and one refresh token for it, started p_age ago.
create or replace function tests_session(
  p_id uuid, p_user uuid, p_age interval default interval '0',
  p_user_agent text default null, p_ip inet default null
) returns uuid language plpgsql as $$
begin
  insert into auth.sessions (id, user_id, created_at, updated_at, aal, user_agent, ip)
  values (p_id, p_user, now() - p_age, now() - p_age, 'aal1', p_user_agent, p_ip);
  insert into auth.refresh_tokens (token, user_id, revoked, created_at, session_id)
  values (md5(p_id::text), p_user::text, false, now() - p_age, p_id);
  return p_id;
end $$;

-- ---------------------------------------------------------------------
-- Create an identity the way production does: an auth user first, then
-- the profile that points at it (0015). plpgsql defers name resolution,
-- so this can reference `profiles` before the migrations create it.
-- ---------------------------------------------------------------------
-- The role goes in raw_app_meta_data, which is exactly how production
-- assigns one: only the service role can write it, so a user cannot
-- register themselves as an administrator. The 0016 trigger then creates
-- the profile, so these fixtures exercise the real provisioning path
-- rather than a parallel one that could drift from it.
--
-- p_accepted (slice 41c, 0065): an ordinary account has accepted the terms
-- and privacy versions in force and stated it is 18 or over, as the email
-- sign-up records. Pass false for an account that has not, such as one
-- created with Google before its first visit to /aceitar-termos. Skipped on
-- a database built only up to a migration before 0065 (tests/migration-*.sh).
drop function if exists tests_user(uuid, text, text);
create or replace function tests_user(
  p_id uuid, p_email text, p_role text default 'client', p_accepted boolean default true
) returns uuid language plpgsql as $$
begin
  insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  values (p_id, p_email, now(), jsonb_build_object('app_role', p_role))
  on conflict (id) do nothing;
  if p_accepted and to_regclass('public.age_confirmations') is not null then
    insert into legal_acceptances (profile_id, document_id, context)
    select p_id, c.id, 'signup' from legal_current c
     where c.kind in ('terms', 'privacy')
       and not exists (select 1 from legal_acceptances a where a.profile_id = p_id and a.document_id = c.id);
    insert into age_confirmations (profile_id) values (p_id) on conflict do nothing;
  end if;
  return p_id;
end $$;

-- ---------------------------------------------------------------------
-- A listing of one kind, with everything it needs to exist: an owner's
-- category and location (created once per tag), the provider, and for a
-- venue its one space. New SQL tests build fixtures through this, so the
-- day the venue/service switch moves from the provider to the offering
-- (the marketplace pivot) it changes here, not in every test file.
--
--   select tests_provider('<owner uuid>', 'venue',   'x1');
--   select tests_provider('<owner uuid>', 'service', 'x2', false);  -- unpublished
--
-- Returns the provider id. Run it as the superuser, before `set role`.
-- ---------------------------------------------------------------------
create or replace function tests_provider(
  p_owner uuid, p_kind text, p_tag text, p_public boolean default true
) returns uuid language plpgsql as $$
declare
  v_category uuid;
  v_location uuid;
  v_provider uuid;
begin
  insert into categories (slug, name, default_supplier_type)
  values ('t-' || p_tag || '-' || p_kind, 'Categoria ' || p_tag || ' (' || p_kind || ')', p_kind)
  on conflict (slug) do update set name = excluded.name
  returning id into v_category;

  select id into v_location from locations where slug = 't-' || p_tag || '-zona';
  if v_location is null then
    insert into locations (level, slug, name)
    values ('province', 't-' || p_tag || '-zona', 'Zona ' || p_tag)
    returning id into v_location;
  end if;

  insert into providers (owner_id, supplier_type, slug, name, category_id, location_id,
                         verification_status, is_published)
  values (p_owner, p_kind, 't-' || p_tag || '-' || p_kind, 'Fornecedor ' || p_tag, v_category, v_location,
          case when p_public then 'verified' else 'pending' end, p_public)
  returning id into v_provider;

  if p_kind = 'venue' then
    insert into resources (provider_id, name, capacity) values (v_provider, 'Espaço', 100);
  end if;
  return v_provider;
end $$;

-- ---------------------------------------------------------------------
-- Real Supabase already grants the service role access to the auth
-- schema. Locally the shim owns it, so grant the same thing — otherwise
-- tests that provision identities fail with "permission denied for
-- schema auth", which looks like an RLS problem and is not one.
--
-- Real Supabase also grants anon and authenticated USAGE on schema auth
-- and EXECUTE on auth.uid() (confirmed directly against a live project:
-- has_function_privilege('authenticated', 'auth.uid()', 'execute') is
-- true there). Most RLS policies never notice a missing grant here
-- because is_admin()/owns_provider() are SECURITY DEFINER and so call
-- auth.uid() as their owner — but a plain, non-definer trigger function
-- calling auth.uid() directly runs as the invoking role, and needs the
-- grant itself. reviews_guard_reply() (0011/0022) is exactly that shape,
-- and its auth.uid() call went unexercised by any test until slice 11,
-- when it failed locally with "permission denied for schema auth" —
-- not a real bug, but this shim not matching what production actually
-- grants, on a path nothing had walked before.
--
-- The roles come from migration 0012, so this runs after migrations.
-- ---------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant usage on schema auth to service_role;
    grant select, insert, update, delete on auth.users to service_role;
    -- Test fixtures only: integration tests create sessions as the
    -- service role. The app itself reaches them through 0059's functions.
    grant select, insert, update, delete on auth.sessions, auth.refresh_tokens to service_role;
    grant usage, select on sequence auth.refresh_tokens_id_seq to service_role;
  end if;
  if exists (select 1 from pg_roles where rolname in ('anon', 'authenticated')) then
    grant usage on schema auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
  end if;
end $$;
