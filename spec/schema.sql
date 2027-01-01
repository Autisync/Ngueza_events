-- ===================================================================
-- GENERATED — do not edit. Run: npm run schema:dump
-- Source of truth is supabase/migrations/*.sql
-- ===================================================================

-- ─────────────── 0001_extensions.sql ───────────────
-- =====================================================================
-- 0001 — extensions and shared helpers
--
-- Authorization helpers live in 0005, after the tables they read.
-- =====================================================================

create extension if not exists pgcrypto;    -- gen_random_uuid()
create extension if not exists btree_gist;  -- exclusion constraints over (uuid, tstzrange)
create extension if not exists citext;      -- case-insensitive email
create extension if not exists unaccent;    -- Portuguese-friendly slugs and search
create extension if not exists pg_trgm;     -- fuzzy name search

-- ---------------------------------------------------------------------
-- updated_at maintenance
-- ---------------------------------------------------------------------
create or replace function set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------------
-- slugify('Salão de Festas Talatona') -> 'salao-de-festas-talatona'
-- Not immutable (unaccent is not); never use this in an index expression.
-- ---------------------------------------------------------------------
create or replace function slugify(txt text)
returns text language sql stable as $$
  select trim(both '-' from
    regexp_replace(
      regexp_replace(lower(unaccent(coalesce(txt, ''))), '[^a-z0-9]+', '-', 'g'),
      '-{2,}', '-', 'g'
    )
  );
$$;

-- ─────────────── 0002_identity.sql ───────────────
-- =====================================================================
-- 0002 — identity (§12, §13, §36)
-- =====================================================================

create table profiles (
  id             uuid primary key,                 -- mirrors auth.users.id
  role           text not null default 'client'
                   check (role in ('client', 'provider', 'admin')),
  full_name      text,
  email          citext not null unique,
  phone          text,
  email_verified boolean not null default false,
  phone_verified boolean not null default false,   -- §25: a verified phone is a trust signal
  locale         text not null default 'pt-AO',
  status         text not null default 'active'
                   check (status in ('active', 'suspended', 'deleted')),
  -- §37: account deletion is a state, not a DELETE. Bookings and audit
  -- records must survive it; personal fields are cleared on transition.
  deleted_at     timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index profiles_role_idx   on profiles (role) where status = 'active';
create index profiles_status_idx on profiles (status);

create trigger profiles_updated_at
  before update on profiles
  for each row execute function set_updated_at();

comment on table profiles is
  'One row per authenticated user. Role gates everything; see RLS in 0010.';

-- ─────────────── 0003_taxonomy.sql ───────────────
-- =====================================================================
-- 0003 — categories and locations (§6, §43, §44)
--
-- Both are self-referencing trees managed by administrators at runtime.
-- Neither may ever become an enum or a TypeScript union. This is the
-- decision that lets NGUEZA expand from events into general services
-- without a rewrite.
-- =====================================================================

create table categories (
  id           uuid primary key default gen_random_uuid(),
  parent_id    uuid references categories(id) on delete restrict,
  slug         text not null unique,
  name         text not null,                     -- pt-AO, user-facing
  description  text,
  icon         text,
  -- Which supplier type this category implies when a provider registers.
  -- 'either' lets an administrator create ambiguous categories deliberately.
  default_supplier_type text not null default 'service'
                 check (default_supplier_type in ('venue', 'service', 'either')),
  sort_order   integer not null default 0,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint categories_not_own_parent check (id <> parent_id)
);

create index categories_parent_idx on categories (parent_id);
create index categories_active_idx on categories (is_active, sort_order);

create trigger categories_updated_at
  before update on categories
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------
-- Província → Município → Distrito/Bairro (§43)
--
-- Same table, distinguished by `level`, so adding a fourth level or a
-- second country is data rather than a migration.
-- ---------------------------------------------------------------------
create table locations (
  id          uuid primary key default gen_random_uuid(),
  parent_id   uuid references locations(id) on delete restrict,
  level       text not null
                check (level in ('country', 'province', 'municipality', 'district')),
  slug        text not null,
  name        text not null,
  -- Plain lat/lng rather than PostGIS: the MVP needs a map pin, not
  -- proximity search. When "perto de mim" ships, add PostGIS and a
  -- geography column alongside these.
  lat         numeric(9, 6),
  lng         numeric(9, 6),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint locations_not_own_parent check (id <> parent_id),
  unique (parent_id, slug)
);

create index locations_parent_idx on locations (parent_id);
create index locations_level_idx  on locations (level) where is_active;

create trigger locations_updated_at
  before update on locations
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------
-- Ancestry helper. Used by search: "everything in Luanda" must include
-- every município and bairro beneath it.
-- ---------------------------------------------------------------------
create or replace function location_descendants(root uuid)
returns table (id uuid) language sql stable as $$
  with recursive tree as (
    select l.id from locations l where l.id = root
    union all
    select l.id from locations l join tree t on l.parent_id = t.id
  )
  select id from tree;
$$;

create or replace function category_descendants(root uuid)
returns table (id uuid) language sql stable as $$
  with recursive tree as (
    select c.id from categories c where c.id = root
    union all
    select c.id from categories c join tree t on c.parent_id = t.id
  )
  select id from tree;
$$;

-- ─────────────── 0004_providers.sql ───────────────
-- =====================================================================
-- 0004 — providers, resources, services, media (§7, §8, §25, §40)
-- =====================================================================

create table providers (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references profiles(id) on delete restrict,

  -- -----------------------------------------------------------------
  -- The supplier type discriminator.
  --
  -- 'venue'   — date-exclusive. A salão booked on 15 December cannot be
  --             booked again on 15 December. Enforced by the exclusion
  --             constraint in 0005. Requires at least one resource.
  -- 'service' — mobile or time-sliced. A maquilhadora can serve three
  --             clients in a day. Enforced by a concurrency trigger.
  --
  -- Modelling both as one calendar was the single most expensive
  -- mistake available in this schema. It is cheap here and a migration
  -- plus a re-onboarding campaign later.
  -- -----------------------------------------------------------------
  supplier_type text not null check (supplier_type in ('venue', 'service')),

  -- How many overlapping bookings a 'service' provider will accept.
  -- Ignored for venues, whose exclusivity comes from the constraint.
  concurrency_limit integer not null default 1
                      check (concurrency_limit >= 1),

  slug          text not null unique,
  name          text not null,
  description   text,
  category_id   uuid not null references categories(id) on delete restrict,
  location_id   uuid not null references locations(id) on delete restrict,
  address_line  text,
  lat           numeric(9, 6),
  lng           numeric(9, 6),

  phone         text,
  whatsapp      text,
  email         citext,
  website       text,
  social        jsonb not null default '{}',

  -- §25: verification is a state machine, initially part-manual.
  verification_status text not null default 'unverified'
                        check (verification_status in
                          ('unverified', 'pending', 'verified', 'rejected', 'suspended')),
  verified_at   timestamptz,
  verified_by   uuid references profiles(id),
  rejection_reason text,

  -- Declared, supplier-provided, explicitly unverified (part 07 of the
  -- adjustments memo). Displayed separately from verified evidence so
  -- the profile is not blank before the first real review exists.
  years_active_declared integer check (years_active_declared >= 0),

  is_published  boolean not null default false,
  published_at  timestamptz,

  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index providers_category_idx on providers (category_id) where is_published;
create index providers_location_idx on providers (location_id) where is_published;
create index providers_owner_idx    on providers (owner_id);
create index providers_status_idx   on providers (verification_status);
create index providers_name_trgm    on providers using gin (name gin_trgm_ops);

create trigger providers_updated_at
  before update on providers
  for each row execute function set_updated_at();

-- A provider may only be published once verified (§25).
create or replace function providers_guard_publish()
returns trigger language plpgsql as $$
begin
  if new.is_published and new.verification_status <> 'verified' then
    raise exception 'provider % cannot be published while % ', new.id, new.verification_status
      using errcode = 'check_violation';
  end if;
  if new.is_published and old.is_published is distinct from true then
    new.published_at = now();
  end if;
  return new;
end $$;

create trigger providers_guard_publish
  before insert or update on providers
  for each row execute function providers_guard_publish();

-- ---------------------------------------------------------------------
-- Bookable spaces. A casa de festas with two salões has two rows here,
-- each with its own calendar. Venues need at least one; services none.
-- ---------------------------------------------------------------------
create table resources (
  id           uuid primary key default gen_random_uuid(),
  provider_id  uuid not null references providers(id) on delete cascade,
  name         text not null,                    -- 'Salão Principal'
  capacity     integer check (capacity > 0),     -- §16 comparison, §5 search
  is_active    boolean not null default true,
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index resources_provider_idx on resources (provider_id) where is_active;

create trigger resources_updated_at
  before update on resources
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------
-- Services and prices (§7, §16)
--
-- Price is a spectrum, not a single number. Many event suppliers in this
-- market price by negotiation; forcing one public figure produces either
-- a refusal to list or a defensive anchor. Suppliers with concrete
-- pricing are ranked higher instead — transparency is made profitable
-- rather than mandatory.
-- ---------------------------------------------------------------------
create table services (
  id             uuid primary key default gen_random_uuid(),
  provider_id    uuid not null references providers(id) on delete cascade,
  category_id    uuid not null references categories(id) on delete restrict,
  name           text not null,
  description    text,

  price_mode     text not null default 'on_request'
                   check (price_mode in ('exact', 'from', 'range', 'on_request')),
  -- Kwanza in cêntimos. Money is an integer, always. Never a float.
  price_minor     bigint check (price_minor >= 0),
  price_max_minor bigint check (price_max_minor >= 0),
  price_unit      text not null default 'event'
                   check (price_unit in ('event', 'hour', 'day', 'person')),
  currency        text not null default 'AOA',

  min_capacity   integer check (min_capacity > 0),
  max_capacity   integer check (max_capacity > 0),

  is_active      boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  constraint services_price_shape check (
    case price_mode
      when 'exact'      then price_minor is not null and price_max_minor is null
      when 'from'       then price_minor is not null and price_max_minor is null
      when 'range'      then price_minor is not null and price_max_minor is not null
                             and price_max_minor >= price_minor
      when 'on_request' then price_minor is null and price_max_minor is null
    end
  ),
  constraint services_capacity_shape check (
    max_capacity is null or min_capacity is null or max_capacity >= min_capacity
  )
);

create index services_provider_idx on services (provider_id) where is_active;
create index services_category_idx on services (category_id) where is_active;
create index services_price_idx    on services (price_minor) where is_active and price_minor is not null;

create trigger services_updated_at
  before update on services
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------
-- Media (§8, §40)
--
-- The file never touches the app server. Browser uploads to a signed
-- Cloudflare URL; this table stores the id and nothing heavier.
-- ---------------------------------------------------------------------
create table media (
  id            uuid primary key default gen_random_uuid(),
  provider_id   uuid not null references providers(id) on delete cascade,
  kind          text not null check (kind in ('image', 'video')),
  external_id   text not null,                   -- Cloudflare Images / Stream id
  event_type    text,                            -- 'casamento', 'aniversario', ... (§8)
  alt_text      text,
  sort_order    integer not null default 0,
  is_cover      boolean not null default false,
  created_at    timestamptz not null default now(),
  unique (provider_id, external_id)
);

create index media_provider_idx on media (provider_id, sort_order);

-- §40: video storage escalates fast. Capped at 2 per provider for v1;
-- lift the cap once real demand is measured.
create or replace function media_cap_videos()
returns trigger language plpgsql as $$
begin
  if new.kind = 'video' and (
    select count(*) from media
    where provider_id = new.provider_id and kind = 'video' and id <> new.id
  ) >= 2 then
    raise exception 'video limit reached for provider %', new.provider_id
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger media_cap_videos
  before insert or update on media
  for each row execute function media_cap_videos();

-- One cover image per provider.
create unique index media_one_cover_idx
  on media (provider_id) where is_cover;

-- ─────────────── 0005_authz_helpers.sql ───────────────
-- =====================================================================
-- 0005 — authorization helpers
--
-- Defined after profiles (0002) and providers (0004) because SQL-language
-- function bodies are validated at creation time — unlike plpgsql, they
-- cannot forward-reference a table.
--
-- SECURITY DEFINER on purpose: these are called from RLS policies on the
-- very tables they read. Without it, evaluating a policy on profiles
-- would re-enter the policy on profiles and recurse.
-- =====================================================================

create or replace function current_role_name()
returns text language sql stable security definer set search_path = public as $$
  select role from profiles where id = auth.uid();
$$;

create or replace function is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'admin' from profiles where id = auth.uid()), false);
$$;

-- Is the current user the owner of this provider?
create or replace function owns_provider(p_provider_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from providers
    where id = p_provider_id and owner_id = auth.uid()
  );
$$;

-- ─────────────── 0006_bookings.sql ───────────────
-- =====================================================================
-- 0005 — bookings, the exclusion constraint, and the audit trail
--        (§9, §10, §26, §27, §29, §38)
--
-- This is the most important file in the schema. Two things must be
-- structurally impossible, not merely handled carefully in application
-- code:
--
--   1. Two confirmed bookings for the same venue at the same time (§27).
--   2. A pending request blocking a date forever (§26).
--
-- The first is an exclusion constraint. The second is an expiry deadline
-- written on every state change.
-- =====================================================================

create table bookings (
  id             uuid primary key default gen_random_uuid(),
  provider_id    uuid not null references providers(id) on delete restrict,

  -- Null only for status = 'blocked': the supplier accepted a walk-in
  -- in person and is blocking the date manually (§27). Modelling that as
  -- a booking rather than a separate table means the exclusion
  -- constraint covers platform and off-platform bookings identically.
  client_id      uuid references profiles(id) on delete restrict,

  -- Required for venues, forbidden for services. Enforced below.
  resource_id    uuid references resources(id) on delete restrict,
  service_id     uuid references services(id) on delete restrict,

  status         text not null default 'requested' check (status in (
                   'requested', 'accepted', 'awaiting_payment', 'confirmed',
                   'completed', 'expired', 'rejected',
                   'cancelled_client', 'cancelled_provider', 'no_show',
                   'blocked'
                 )),

  starts_at      timestamptz not null,
  ends_at        timestamptz not null,

  party_size     integer check (party_size > 0),
  notes          text,

  total_minor    bigint check (total_minor >= 0),   -- cêntimos, never a float
  currency       text not null default 'AOA',

  -- §29: the policy in force when the client booked. Snapshotted so a
  -- supplier changing terms in March cannot retroactively alter a
  -- January booking.
  policy_snapshot jsonb,

  -- Set by trigger from the provider's supplier_type. Do not write it
  -- from application code.
  blocks_calendar boolean not null default false,

  -- §26: when this booking loses its hold. Set by trigger on every
  -- state change; null in terminal states.
  expires_at     timestamptz,

  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  constraint bookings_time_order check (ends_at > starts_at),
  constraint bookings_client_required check (
    status = 'blocked' or client_id is not null
  )
);

create index bookings_provider_idx on bookings (provider_id, starts_at);
create index bookings_client_idx   on bookings (client_id, starts_at desc)
  where client_id is not null;
create index bookings_resource_idx on bookings (resource_id, starts_at)
  where resource_id is not null;
create index bookings_expiry_idx   on bookings (expires_at)
  where expires_at is not null;

create trigger bookings_updated_at
  before update on bookings
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------
-- Which statuses hold a slot.
--
-- 'awaiting_payment' is included deliberately: without it two clients
-- can both reach payment for the same date and one necessarily loses
-- after paying. It is safe to include because it carries a 24h expiry,
-- which is exactly what §26 asks for.
-- ---------------------------------------------------------------------
create or replace function booking_occupying_statuses()
returns text[] language sql immutable as $$
  select array['awaiting_payment', 'confirmed', 'blocked']::text[];
$$;

-- =====================================================================
-- THE constraint (§27).
--
-- Two overlapping holds on one resource cannot both exist. Checking
-- "is this slot free?" in application code and then inserting is a race:
-- two requests read free, both insert. Postgres refuses the second one
-- regardless of timing or code path.
--
-- Application code must catch SQLSTATE 23P01 and report the clash.
-- =====================================================================
alter table bookings add constraint bookings_no_double_booking
  exclude using gist (
    resource_id with =,
    tstzrange(starts_at, ends_at) with &&
  ) where (
    blocks_calendar
    and resource_id is not null
    and status in ('awaiting_payment', 'confirmed', 'blocked')
  );

-- ---------------------------------------------------------------------
-- Derive blocks_calendar, and enforce the venue/service shape.
-- ---------------------------------------------------------------------
create or replace function bookings_set_shape()
returns trigger language plpgsql as $$
declare
  v_type text;
  v_resource_provider uuid;
begin
  select supplier_type into v_type from providers where id = new.provider_id;
  if v_type is null then
    raise exception 'unknown provider %', new.provider_id using errcode = 'foreign_key_violation';
  end if;

  new.blocks_calendar := (v_type = 'venue');

  if new.blocks_calendar and new.resource_id is null then
    raise exception 'venue booking requires a resource_id (provider %)', new.provider_id
      using errcode = 'check_violation';
  end if;

  if not new.blocks_calendar and new.resource_id is not null then
    raise exception 'service booking must not carry a resource_id (provider %)', new.provider_id
      using errcode = 'check_violation';
  end if;

  if new.resource_id is not null then
    select provider_id into v_resource_provider from resources where id = new.resource_id;
    if v_resource_provider is distinct from new.provider_id then
      raise exception 'resource % does not belong to provider %', new.resource_id, new.provider_id
        using errcode = 'check_violation';
    end if;
  end if;

  return new;
end $$;

create trigger bookings_set_shape
  before insert or update on bookings
  for each row execute function bookings_set_shape();

-- ---------------------------------------------------------------------
-- Service concurrency (the other half of the venue/service split).
--
-- An exclusion constraint cannot express "at most N overlapping", so
-- this serialises per provider with an advisory lock and counts. Raises
-- 23P01 so callers handle both supplier types through one code path.
-- ---------------------------------------------------------------------
create or replace function bookings_enforce_concurrency()
returns trigger language plpgsql as $$
declare
  v_limit integer;
  v_count integer;
begin
  if new.blocks_calendar then
    return new;                                   -- venues use the constraint
  end if;
  if not (new.status = any (booking_occupying_statuses())) then
    return new;
  end if;

  select concurrency_limit into v_limit from providers where id = new.provider_id;

  perform pg_advisory_xact_lock(hashtextextended(new.provider_id::text, 0));

  select count(*) into v_count
    from bookings
   where provider_id = new.provider_id
     and id <> new.id
     and status = any (booking_occupying_statuses())
     and tstzrange(starts_at, ends_at) && tstzrange(new.starts_at, new.ends_at);

  if v_count >= v_limit then
    raise exception 'provider % is at capacity (% concurrent) for that window',
      new.provider_id, v_limit
      using errcode = '23P01';
  end if;

  return new;
end $$;

create trigger bookings_enforce_concurrency
  before insert or update on bookings
  for each row execute function bookings_enforce_concurrency();

-- ---------------------------------------------------------------------
-- The state machine (§26). Full table in spec/states.md.
-- ---------------------------------------------------------------------
create or replace function booking_can_transition(from_status text, to_status text)
returns boolean language sql immutable as $$
  select (from_status, to_status) in (
    ('requested',        'accepted'),
    ('requested',        'rejected'),
    ('requested',        'expired'),
    ('requested',        'cancelled_client'),
    ('accepted',         'awaiting_payment'),
    ('accepted',         'confirmed'),           -- flows with no payment step
    ('accepted',         'expired'),
    ('accepted',         'cancelled_client'),
    ('accepted',         'cancelled_provider'),
    ('awaiting_payment', 'confirmed'),
    ('awaiting_payment', 'expired'),
    ('awaiting_payment', 'cancelled_client'),
    ('awaiting_payment', 'cancelled_provider'),
    ('confirmed',        'completed'),
    ('confirmed',        'cancelled_client'),
    ('confirmed',        'cancelled_provider'),
    ('confirmed',        'no_show'),
    ('blocked',          'cancelled_provider')
  );
$$;

-- How long each pending state holds the slot.
create or replace function booking_hold_window(p_status text)
returns interval language sql immutable as $$
  select case p_status
    when 'requested'        then interval '48 hours'   -- supplier must answer
    when 'accepted'         then interval '48 hours'   -- client must proceed
    when 'awaiting_payment' then interval '24 hours'   -- client must pay
    else null
  end;
$$;

create or replace function bookings_guard_transition()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    if not booking_can_transition(old.status, new.status) then
      raise exception 'illegal booking transition % -> %', old.status, new.status
        using errcode = 'check_violation';
    end if;
  end if;

  new.expires_at := case
    when tg_op = 'INSERT' or new.status is distinct from old.status
      then now() + booking_hold_window(new.status)
    else new.expires_at
  end;

  return new;
end $$;

-- Runs after bookings_set_shape so blocks_calendar is already derived.
create trigger bookings_guard_transition
  before insert or update on bookings
  for each row execute function bookings_guard_transition();

-- =====================================================================
-- Audit trail (§38). Append-only. Every state change is recorded with
-- who did it and when — this is what makes complaints resolvable.
-- =====================================================================
create table booking_events (
  id           bigint generated always as identity primary key,
  booking_id   uuid not null references bookings(id) on delete cascade,
  from_status  text,
  to_status    text not null,
  actor_id     uuid references profiles(id),      -- null when a job did it
  payload      jsonb not null default '{}',
  created_at   timestamptz not null default now()
);

create index booking_events_booking_idx on booking_events (booking_id, created_at);

-- SECURITY DEFINER: booking_events has RLS enabled and no INSERT policy.
-- The audit trail is written by this trigger and by nothing else.
create or replace function bookings_write_event()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into booking_events (booking_id, from_status, to_status, actor_id)
    values (
      new.id,
      case when tg_op = 'UPDATE' then old.status else null end,
      new.status,
      auth.uid()
    );
  end if;
  return null;
end $$;

create trigger bookings_write_event
  after insert or update on bookings
  for each row execute function bookings_write_event();

-- booking_events is append-only: no updates, no deletes, ever.
--
-- A consequence worth stating: this also makes bookings undeletable,
-- because the cascade from bookings would have to delete audit rows.
-- That is intended. Bookings reach a terminal state; they are never
-- removed, and the trail of who changed what survives (§38). Account
-- deletion under §37 is a status change on profiles, not a DELETE.
create or replace function reject_mutation()
returns trigger language plpgsql as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = 'check_violation';
end $$;

create trigger booking_events_append_only
  before update or delete on booking_events
  for each row execute function reject_mutation();

-- =====================================================================
-- Expiry job (§26). Run every 5 minutes. Returns how many it released.
-- =====================================================================
create or replace function expire_stale_bookings()
returns integer language plpgsql as $$
declare
  v_count integer;
begin
  with expired as (
    update bookings
       set status = 'expired'
     where expires_at is not null
       and expires_at < now()
       and status in ('requested', 'accepted', 'awaiting_payment')
    returning 1
  )
  select count(*) into v_count from expired;
  return v_count;
end $$;

comment on function expire_stale_bookings is
  'Releases dates held by unanswered or unpaid bookings. Scheduled every 5 minutes.';

-- ─────────────── 0007_reviews_reports.sql ───────────────
-- =====================================================================
-- 0006 — reviews and moderation (§14, §30, §31)
-- =====================================================================

create table reviews (
  id           uuid primary key default gen_random_uuid(),
  provider_id  uuid not null references providers(id) on delete cascade,
  author_id    uuid not null references profiles(id) on delete restrict,

  -- §30: the "Avaliação de Reserva Verificada" seal. A review carrying a
  -- completed booking is verified; one without it is not, and the two are
  -- displayed distinguishably. Nullable now so other review types can be
  -- allowed later without a migration.
  booking_id   uuid unique references bookings(id) on delete set null,
  is_verified  boolean not null default false,

  -- §14 sub-scores, 1..5
  rating_overall     smallint not null check (rating_overall between 1 and 5),
  rating_quality     smallint check (rating_quality between 1 and 5),
  rating_service     smallint check (rating_service between 1 and 5),
  rating_punctuality smallint check (rating_punctuality between 1 and 5),
  rating_cleanliness smallint check (rating_cleanliness between 1 and 5),
  rating_value       smallint check (rating_value between 1 and 5),

  comment      text,
  provider_reply      text,                       -- §30: right of reply
  provider_replied_at timestamptz,

  status       text not null default 'published'
                 check (status in ('published', 'hidden', 'removed')),

  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index reviews_provider_idx on reviews (provider_id, created_at desc)
  where status = 'published';
create unique index reviews_one_per_booking_idx on reviews (booking_id)
  where booking_id is not null;

create trigger reviews_updated_at
  before update on reviews
  for each row execute function set_updated_at();

-- A review is verified only if its booking actually completed, and only
-- if the author is the client who booked. Derived, never asserted by
-- application code.
create or replace function reviews_derive_verified()
returns trigger language plpgsql as $$
declare
  v_ok boolean;
begin
  if new.booking_id is null then
    new.is_verified := false;
    return new;
  end if;

  select (b.status = 'completed'
          and b.client_id = new.author_id
          and b.provider_id = new.provider_id)
    into v_ok
    from bookings b where b.id = new.booking_id;

  new.is_verified := coalesce(v_ok, false);
  return new;
end $$;

create trigger reviews_derive_verified
  before insert or update on reviews
  for each row execute function reviews_derive_verified();

-- ---------------------------------------------------------------------
-- Reports / denúncias (§30, §31)
-- ---------------------------------------------------------------------
create table reports (
  id           uuid primary key default gen_random_uuid(),
  reporter_id  uuid references profiles(id) on delete set null,
  target_type  text not null check (target_type in ('provider', 'review', 'media', 'booking')),
  target_id    uuid not null,
  reason       text not null check (reason in
                 ('fake_listing', 'misleading_photos', 'fake_review',
                  'no_show', 'offensive', 'wrong_info', 'other')),
  detail       text,
  status       text not null default 'open'
                 check (status in ('open', 'reviewing', 'upheld', 'dismissed')),
  resolved_by  uuid references profiles(id),
  resolved_at  timestamptz,
  resolution_note text,
  created_at   timestamptz not null default now()
);

create index reports_open_idx   on reports (status, created_at) where status in ('open', 'reviewing');
create index reports_target_idx on reports (target_type, target_id);

-- ─────────────── 0008_payments.sql ───────────────
-- =====================================================================
-- 0007 — payments and policies (§11, §28, §29)
--
-- v1 ships ONE adapter: 'manual_proof'. The client pays the supplier
-- directly and uploads proof; NGUEZA never receives, holds or forwards
-- money. Every model where it would (§28 B/C) requires a legal opinion
-- and a licensed partner first.
--
-- The table shape is provider-agnostic so those adapters drop in later
-- without a migration.
-- =====================================================================

create table cancellation_policies (
  id             uuid primary key default gen_random_uuid(),
  provider_id    uuid references providers(id) on delete cascade,  -- null = platform default
  name           text not null,
  -- Refund percentage by days before the event, most generous first:
  -- [{"days_before": 30, "refund_pct": 100}, {"days_before": 7, "refund_pct": 50}]
  tiers          jsonb not null default '[]',
  notes          text,
  is_active      boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index cancellation_policies_provider_idx on cancellation_policies (provider_id)
  where is_active;

create trigger cancellation_policies_updated_at
  before update on cancellation_policies
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------
create table payments (
  id            uuid primary key default gen_random_uuid(),
  booking_id    uuid not null references bookings(id) on delete restrict,

  provider_key  text not null default 'manual_proof'
                  check (provider_key in
                    ('manual_proof', 'multicaixa_reference', 'bank_transfer', 'card')),
  reference     text,                              -- the payment reference, when there is one

  amount_minor  bigint not null check (amount_minor >= 0),   -- cêntimos, never a float
  currency      text not null default 'AOA',

  status        text not null default 'pending'
                  check (status in ('pending', 'submitted', 'confirmed', 'failed', 'refunded')),

  proof_media_id uuid references media(id) on delete set null,  -- manual_proof only
  confirmed_by  uuid references profiles(id),      -- who accepted the proof
  confirmed_at  timestamptz,

  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index payments_booking_idx on payments (booking_id);
create index payments_status_idx  on payments (status) where status in ('pending', 'submitted');

create trigger payments_updated_at
  before update on payments
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------
-- Webhook log. Every external provider retries deliveries, sometimes for
-- days. The unique constraint makes a replay a no-op rather than a
-- second state transition.
-- ---------------------------------------------------------------------
create table payment_events (
  id                uuid primary key default gen_random_uuid(),
  provider_key      text not null,
  provider_event_id text not null,
  payment_id        uuid references payments(id) on delete set null,
  payload           jsonb not null,
  received_at       timestamptz not null default now(),
  unique (provider_key, provider_event_id)
);

create table refunds (
  id            uuid primary key default gen_random_uuid(),
  payment_id    uuid not null references payments(id) on delete restrict,
  amount_minor  bigint not null check (amount_minor >= 0),
  reason        text,
  status        text not null default 'pending'
                  check (status in ('pending', 'processed', 'failed')),
  processed_by  uuid references profiles(id),
  processed_at  timestamptz,
  created_at    timestamptz not null default now()
);

create index refunds_payment_idx on refunds (payment_id);

-- ─────────────── 0009_newsletter.sql ───────────────
-- =====================================================================
-- 0008 — newsletter and waitlist (§37)
--
-- Not a marketing checkbox. The waitlist runs during the build, before
-- the platform exists, and turns weeks of building in silence into an
-- audience plus evidence of which categories and municipalities people
-- actually want — which directs supplier recruitment.
--
-- Marketing consent is a different legal basis from booking data, so it
-- is recorded as an audit trail rather than a boolean.
-- =====================================================================

create table newsletter_subscribers (
  id              uuid primary key default gen_random_uuid(),
  email           citext not null unique,
  profile_id      uuid references profiles(id) on delete set null,  -- null for waitlist

  audience        text not null default 'client'
                    check (audience in ('client', 'provider')),

  status          text not null default 'pending'
                    check (status in ('pending', 'confirmed', 'unsubscribed', 'bounced', 'complained')),

  -- {"categories": [uuid], "locations": [uuid]} — drives the "New in
  -- Talatona" digest and, before launch, tells recruitment where demand is.
  interests       jsonb not null default '{}',

  source          text check (source in
                    ('waitlist', 'footer', 'zero_result', 'signup', 'booking', 'import')),
  source_detail   text,                            -- e.g. the query that returned nothing

  locale          text not null default 'pt-AO',

  -- Double opt-in and one-click unsubscribe. Signed, single-purpose.
  confirm_token     text unique,
  unsubscribe_token text not null unique default encode(gen_random_bytes(24), 'hex'),

  confirmed_at    timestamptz,
  unsubscribed_at timestamptz,
  last_sent_at    timestamptz,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  -- Nothing is sent to an unconfirmed address.
  constraint newsletter_confirmed_shape check (
    (status = 'confirmed') = (confirmed_at is not null)
  )
);

create index newsletter_status_idx   on newsletter_subscribers (status);
create index newsletter_audience_idx on newsletter_subscribers (audience, status);
create index newsletter_source_idx   on newsletter_subscribers (source, created_at);
create index newsletter_interests_idx on newsletter_subscribers using gin (interests);

create trigger newsletter_subscribers_updated_at
  before update on newsletter_subscribers
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------
-- The consent trail. A boolean proves nothing later; this records what
-- was shown, when, and from where — which is what §37 actually needs.
-- Append-only.
-- ---------------------------------------------------------------------
create table newsletter_consent_events (
  id            bigint generated always as identity primary key,
  subscriber_id uuid not null references newsletter_subscribers(id) on delete cascade,
  action        text not null check (action in
                  ('subscribed', 'confirmed', 'unsubscribed', 'resubscribed',
                   'bounced', 'complained')),
  consent_text  text,                              -- the exact wording presented
  source_url    text,
  ip            inet,
  user_agent    text,
  created_at    timestamptz not null default now()
);

create index newsletter_consent_subscriber_idx
  on newsletter_consent_events (subscriber_id, created_at);

create trigger newsletter_consent_append_only
  before update or delete on newsletter_consent_events
  for each row execute function reject_mutation();

-- ---------------------------------------------------------------------
-- The sendable audience. Marketing mail joins against this view and
-- never against the table, so an unconfirmed or unsubscribed address
-- cannot be reached by accident.
--
-- Transactional booking mail does NOT consult this at all — it travels
-- on a separate sending identity with its own suppression list. A
-- marketing unsubscribe must never stop a booking confirmation.
-- ---------------------------------------------------------------------
create view newsletter_sendable as
  select id, email, audience, interests, locale, last_sent_at
    from newsletter_subscribers
   where status = 'confirmed';

comment on view newsletter_sendable is
  'Marketing sends read from here only. Transactional mail is separate.';

-- ─────────────── 0010_analytics_and_health.sql ───────────────
-- =====================================================================
-- 0009 — event tracking and supplier health (§32, §48, §49)
--
-- Nine of the phase-two decisions are gated on numbers that come from
-- this table. None of it can be backfilled, which is why it ships in v1
-- rather than alongside the dashboard that reads it.
-- =====================================================================

create table events (
  id           bigint generated always as identity primary key,
  name         text not null check (name in (
                 'search_performed',
                 'provider_viewed',
                 'phone_revealed',        -- §32 leakage numerator
                 'whatsapp_clicked',      -- §32 leakage numerator
                 'booking_requested',
                 'payment_proof_uploaded',
                 'newsletter_subscribed',
                 'zero_result'
               )),
  session_id   text,
  profile_id   uuid references profiles(id) on delete set null,
  provider_id  uuid references providers(id) on delete set null,
  -- Query, filters, result_count, device class, connection type, referrer.
  props        jsonb not null default '{}',
  created_at   timestamptz not null default now()
);

create index events_name_time_idx on events (name, created_at desc);
create index events_provider_idx  on events (provider_id, created_at desc)
  where provider_id is not null;
create index events_props_idx     on events using gin (props);

-- =====================================================================
-- Supplier health (adjustments memo, part 08).
--
-- A supplier who receives no leads stops maintaining their calendar; a
-- stale calendar gives a wrong availability answer; a wrong answer costs
-- a client permanently. Health feeds ranking and triggers the monthly
-- digest, which is the only nudge that reliably works.
--
-- A view is fine at MVP volume. Make it materialised, refreshed hourly,
-- once providers pass a few thousand.
-- =====================================================================
create view provider_health as
select
  p.id as provider_id,
  p.name,
  p.verification_status,
  p.is_published,

  -- Requests answered, and how fast.
  count(*) filter (
    where b.status not in ('requested', 'blocked')
  )::int as answered_count,
  count(*) filter (where b.status = 'expired')::int as expired_count,
  count(*) filter (where b.status = 'completed')::int as completed_count,

  round(
    100.0 * count(*) filter (where b.status = 'expired')
    / nullif(count(*) filter (where b.status <> 'blocked'), 0)
  , 1) as expiry_rate_pct,

  avg(
    extract(epoch from (be.created_at - b.created_at)) / 3600.0
  ) filter (where be.to_status = 'accepted') as median_response_hours,

  -- Is the calendar being maintained at all?
  max(b.updated_at)  as last_booking_activity,
  greatest(p.updated_at, max(b.updated_at)) as last_activity_at,

  (greatest(p.updated_at, coalesce(max(b.updated_at), p.updated_at))
     < now() - interval '30 days') as is_stale

from providers p
left join bookings b       on b.provider_id = p.id
left join booking_events be on be.booking_id = b.id and be.to_status = 'accepted'
group by p.id;

comment on view provider_health is
  'Ranking input and digest trigger. Stale suppliers are demoted from date-filtered search, never deleted.';

-- ─────────────── 0011_rls.sql ───────────────
-- =====================================================================
-- 0010 — row-level security (§36)
--
-- Tenant isolation lives here, not in application code. A table without
-- policies is an incomplete slice. Every policy below has a matching
-- assertion in tests/sql/ — security stops being a code-review opinion
-- and becomes a failing build.
-- =====================================================================

alter table profiles                 enable row level security;
alter table categories               enable row level security;
alter table locations                enable row level security;
alter table providers                enable row level security;
alter table resources                enable row level security;
alter table services                 enable row level security;
alter table media                    enable row level security;
alter table bookings                 enable row level security;
alter table booking_events           enable row level security;
alter table reviews                  enable row level security;
alter table reports                  enable row level security;
alter table cancellation_policies    enable row level security;
alter table payments                 enable row level security;
alter table payment_events           enable row level security;
alter table refunds                  enable row level security;
alter table newsletter_subscribers   enable row level security;
alter table newsletter_consent_events enable row level security;
alter table events                   enable row level security;

-- ---------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------
create policy profiles_self_read on profiles
  for select using (id = auth.uid() or is_admin());

create policy profiles_self_update on profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

create policy profiles_admin_all on profiles
  for all using (is_admin()) with check (is_admin());

-- Role escalation must not be self-service.
create or replace function profiles_guard_role()
returns trigger language plpgsql as $$
begin
  if new.role is distinct from old.role and not is_admin() then
    raise exception 'only an administrator may change a role'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger profiles_guard_role
  before update on profiles
  for each row execute function profiles_guard_role();

-- ---------------------------------------------------------------------
-- taxonomy — world-readable, admin-writable (§44)
-- ---------------------------------------------------------------------
create policy categories_public_read on categories
  for select using (is_active or is_admin());
create policy categories_admin_write on categories
  for all using (is_admin()) with check (is_admin());

create policy locations_public_read on locations
  for select using (is_active or is_admin());
create policy locations_admin_write on locations
  for all using (is_admin()) with check (is_admin());

-- ---------------------------------------------------------------------
-- providers — anonymous visitors see published, verified suppliers only
-- ---------------------------------------------------------------------
create policy providers_public_read on providers
  for select using (
    (is_published and verification_status = 'verified')
    or owner_id = auth.uid()
    or is_admin()
  );

create policy providers_owner_insert on providers
  for insert with check (owner_id = auth.uid());

create policy providers_owner_update on providers
  for update using (owner_id = auth.uid() or is_admin())
  with check (owner_id = auth.uid() or is_admin());

create policy providers_admin_delete on providers
  for delete using (is_admin());

-- Verification state is an administrator's decision (§25), never the
-- supplier's own.
create or replace function providers_guard_verification()
returns trigger language plpgsql as $$
begin
  if new.verification_status is distinct from old.verification_status
     and not is_admin() then
    raise exception 'only an administrator may change verification_status'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger providers_guard_verification
  before update on providers
  for each row execute function providers_guard_verification();

-- ---------------------------------------------------------------------
-- provider-owned content
-- ---------------------------------------------------------------------
create policy resources_public_read on resources
  for select using (
    is_active and exists (
      select 1 from providers p
      where p.id = resources.provider_id
        and p.is_published and p.verification_status = 'verified'
    )
    or owns_provider(resources.provider_id) or is_admin()
  );
create policy resources_owner_write on resources
  for all using (owns_provider(provider_id) or is_admin())
  with check (owns_provider(provider_id) or is_admin());

create policy services_public_read on services
  for select using (
    is_active and exists (
      select 1 from providers p
      where p.id = services.provider_id
        and p.is_published and p.verification_status = 'verified'
    )
    or owns_provider(services.provider_id) or is_admin()
  );
create policy services_owner_write on services
  for all using (owns_provider(provider_id) or is_admin())
  with check (owns_provider(provider_id) or is_admin());

create policy media_public_read on media
  for select using (
    exists (
      select 1 from providers p
      where p.id = media.provider_id
        and p.is_published and p.verification_status = 'verified'
    )
    or owns_provider(media.provider_id) or is_admin()
  );
create policy media_owner_write on media
  for all using (owns_provider(provider_id) or is_admin())
  with check (owns_provider(provider_id) or is_admin());

-- ---------------------------------------------------------------------
-- bookings — visible to the two parties and to administrators, nobody else
-- ---------------------------------------------------------------------
create policy bookings_party_read on bookings
  for select using (
    client_id = auth.uid() or owns_provider(provider_id) or is_admin()
  );

create policy bookings_client_insert on bookings
  for insert with check (
    (client_id = auth.uid() and status = 'requested')
    or (owns_provider(provider_id) and status = 'blocked')   -- §27 manual block
    or is_admin()
  );

create policy bookings_party_update on bookings
  for update using (
    client_id = auth.uid() or owns_provider(provider_id) or is_admin()
  ) with check (
    client_id = auth.uid() or owns_provider(provider_id) or is_admin()
  );

-- Bookings are never deleted; they reach a terminal state. No DELETE policy.

create policy booking_events_party_read on booking_events
  for select using (
    exists (
      select 1 from bookings b
      where b.id = booking_events.booking_id
        and (b.client_id = auth.uid() or owns_provider(b.provider_id) or is_admin())
    )
  );
-- No INSERT policy: the audit trail is written by a SECURITY DEFINER
-- trigger and by nothing else.

-- ---------------------------------------------------------------------
-- reviews and reports
-- ---------------------------------------------------------------------
create policy reviews_public_read on reviews
  for select using (status = 'published' or author_id = auth.uid() or is_admin());

create policy reviews_author_insert on reviews
  for insert with check (author_id = auth.uid());

create policy reviews_author_update on reviews
  for update using (author_id = auth.uid() or is_admin())
  with check (author_id = auth.uid() or is_admin());

-- A supplier may write only their own reply, never the rating or comment.
create or replace function reviews_guard_reply()
returns trigger language plpgsql as $$
begin
  if owns_provider(new.provider_id) and not is_admin()
     and new.author_id is distinct from auth.uid() then
    if new.rating_overall is distinct from old.rating_overall
       or new.comment is distinct from old.comment
       or new.status is distinct from old.status then
      raise exception 'a supplier may only add a reply to a review'
        using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;

create trigger reviews_guard_reply
  before update on reviews
  for each row execute function reviews_guard_reply();

create policy reports_insert_any on reports
  for insert with check (true);                    -- §30: anyone may report
create policy reports_admin_read on reports
  for select using (is_admin() or reporter_id = auth.uid());
create policy reports_admin_write on reports
  for update using (is_admin()) with check (is_admin());

-- ---------------------------------------------------------------------
-- money — read-only to the parties, written server-side only
-- ---------------------------------------------------------------------
create policy policies_public_read on cancellation_policies
  for select using (is_active or owns_provider(provider_id) or is_admin());
create policy policies_owner_write on cancellation_policies
  for all using (owns_provider(provider_id) or is_admin())
  with check (owns_provider(provider_id) or is_admin());

create policy payments_party_read on payments
  for select using (
    exists (
      select 1 from bookings b
      where b.id = payments.booking_id
        and (b.client_id = auth.uid() or owns_provider(b.provider_id) or is_admin())
    )
  );
create policy payments_admin_write on payments
  for all using (is_admin()) with check (is_admin());

create policy refunds_admin_all on refunds
  for all using (is_admin()) with check (is_admin());

-- payment_events has no policy at all: webhooks are handled server-side
-- with the service role. Nothing reachable from a browser touches it.

-- ---------------------------------------------------------------------
-- newsletter — anyone may subscribe, nobody may read the list
-- ---------------------------------------------------------------------
create policy newsletter_public_subscribe on newsletter_subscribers
  for insert with check (status = 'pending');

create policy newsletter_admin_read on newsletter_subscribers
  for select using (is_admin() or profile_id = auth.uid());

create policy newsletter_admin_write on newsletter_subscribers
  for update using (is_admin()) with check (is_admin());
-- Confirm and unsubscribe run server-side against a signed token, not
-- through a browser session — so no token-based policy is needed here.

create policy newsletter_consent_admin_read on newsletter_consent_events
  for select using (is_admin());
create policy newsletter_consent_insert on newsletter_consent_events
  for insert with check (true);

-- ---------------------------------------------------------------------
-- analytics — write-only from the browser, readable by administrators
-- ---------------------------------------------------------------------
create policy events_public_insert on events
  for insert with check (true);
create policy events_admin_read on events
  for select using (is_admin());

-- ─────────────── 0012_app_roles.sql ───────────────
-- =====================================================================
-- 0012 — application roles
--
-- Row-level security only protects anything if the application connects
-- as a restricted role. A server route holding a superuser connection
-- bypasses every policy in 0011 silently.
--
-- These mirror the roles Supabase provides (anon / authenticated /
-- service_role), created here so local and CI environments behave
-- identically to production. Broad table grants are correct in this
-- model: RLS does the gating, GRANT only opens the door to the policy.
-- =====================================================================

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end $$;

grant usage on schema public to anon, authenticated, service_role;

-- anon: can read public content, and can write only where a policy says
-- so — joining the waitlist and emitting analytics events. Every other
-- insert is refused by RLS because auth.uid() is null.
grant select, insert on all tables in schema public to anon;

-- authenticated: full DML surface, gated entirely by RLS.
grant select, insert, update, delete on all tables in schema public to authenticated;

-- service_role has BYPASSRLS, which skips policies but NOT grant checks.
-- Without these it cannot read its own tables.
grant all on all tables in schema public to service_role;

grant usage, select on all sequences in schema public to anon, authenticated;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to anon, authenticated, service_role;

alter default privileges in schema public
  grant select, insert on tables to anon;
alter default privileges in schema public
  grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public
  grant all on tables to service_role;
alter default privileges in schema public
  grant execute on functions to anon, authenticated, service_role;

-- The audit trail is never writable through a session role; only the
-- SECURITY DEFINER trigger writes it.
revoke insert, update, delete on booking_events from anon, authenticated;

-- Webhooks are handled server-side with the service role only.
revoke all on payment_events from anon, authenticated;

-- ─────────────── 0013_consent_erasure.sql ───────────────
-- =====================================================================
-- 0013 — consent records must survive rewriting, but not erasure
--
-- 0009 made newsletter_consent_events reject both UPDATE and DELETE,
-- reusing the same guard as booking_events. That was too strong, and it
-- surfaced as a cascade from newsletter_subscribers being refused.
--
-- The two trails protect different things:
--
--   booking_events        — evidence for disputes and money. Immutable
--                           against everyone, which also makes bookings
--                           undeletable. Intended (§38).
--
--   newsletter_consent_events — proof that consent was given, for as long
--                           as the data is held. §37 requires a real
--                           erasure path; when the person is erased, the
--                           proof of their consent goes with them. Keeping
--                           it would be holding personal data about
--                           someone who asked to be forgotten.
--
-- So: consent records can never be rewritten, and can only disappear by
-- cascade when the subscriber is erased — an operation available to the
-- service role alone, never through a browser session.
-- =====================================================================

create or replace function reject_update()
returns trigger language plpgsql as $$
begin
  raise exception '% cannot be modified', tg_table_name using errcode = 'check_violation';
end $$;

drop trigger if exists newsletter_consent_append_only on newsletter_consent_events;

create trigger newsletter_consent_no_rewrite
  before update on newsletter_consent_events
  for each row execute function reject_update();

-- Deletion is possible only for the service role, and only as a cascade
-- from erasing the subscriber.
revoke delete on newsletter_consent_events from anon, authenticated;
revoke delete on newsletter_subscribers   from anon, authenticated;

-- ─────────────── 0014_public_availability.sql ───────────────
-- =====================================================================
-- 0014 — public availability, without exposing bookings
--
-- §9 requires that a client can see immediately whether a date is free.
-- But bookings are private: who booked what, when, and for how much is
-- visible only to the two parties and an administrator (0011).
--
-- Those two requirements collide in search. Computing availability with
-- an inline `not exists (select ... from bookings)` as an anonymous
-- visitor silently returns TRUE for every date, because RLS hides the
-- very rows the check depends on — so every venue looks free and the
-- calendar lies. No error, no warning; just wrong answers.
--
-- The fix is to expose exactly one bit through a SECURITY DEFINER
-- function. A visitor learns "free" or "not free" and nothing else — no
-- client, no price, no reason. That is precisely what a public
-- availability calendar must reveal anyway.
-- =====================================================================

create or replace function resource_is_free(
  p_resource_id uuid,
  p_from        timestamptz,
  p_to          timestamptz
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not exists (
    select 1
      from bookings b
     where b.resource_id = p_resource_id
       and b.status = any (booking_occupying_statuses())
       and tstzrange(b.starts_at, b.ends_at) && tstzrange(p_from, p_to)
  );
$$;

comment on function resource_is_free is
  'Public availability for one bookable space. Returns a boolean only — '
  'booking details stay private. Used by search and the profile calendar.';

grant execute on function resource_is_free(uuid, timestamptz, timestamptz)
  to anon, authenticated;

-- ─────────────── 0015_profiles_auth_link.sql ───────────────
-- =====================================================================
-- 0015 — tie profiles to Supabase Auth
--
-- profiles.id carries the auth.users id. Adding the real foreign key
-- means an identity cannot exist in one place and not the other.
--
-- ON DELETE RESTRICT, deliberately. §37 requires an erasure path, and
-- 0002 already answers it: account deletion is a status change plus
-- clearing the personal fields, never a DELETE — because bookings,
-- payments and the audit trail have to survive it (§38). RESTRICT makes
-- that policy the only possible one, rather than a convention someone
-- can forget at 2am with a support ticket open.
--
-- Guarded so it is a no-op anywhere auth.users does not exist.
-- =====================================================================

do $$
begin
  if to_regclass('auth.users') is null then
    raise notice 'auth.users absent — skipping the profiles FK';
    return;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'profiles_id_fkey'
  ) then
    alter table profiles
      add constraint profiles_id_fkey
      foreign key (id) references auth.users(id) on delete restrict;
  end if;
end $$;

-- ─────────────── 0016_auth_profile_provisioning.sql ───────────────
-- =====================================================================
-- 0016 — a profile for every identity (§12, §13)
--
-- Supabase Auth owns auth.users. This system reads profiles, and 0015
-- ties the two together. Creating the profile in application code after
-- signup would leave a window — and a failure mode — where an identity
-- exists with nothing to authorise against. A trigger closes it.
-- =====================================================================

create or replace function handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
begin
  -- IMPORTANT: raw_APP_meta_data, never raw_USER_meta_data.
  --
  -- A user chooses raw_user_meta_data at signup — it is whatever they put
  -- in the `data` field. Reading a role from it would let anyone register
  -- as an administrator. raw_app_meta_data can only be written by the
  -- service role or the admin API, so it is safe to trust.
  v_role := coalesce(new.raw_app_meta_data ->> 'app_role', 'client');
  if v_role not in ('client', 'provider', 'admin') then
    v_role := 'client';
  end if;

  insert into profiles (id, email, full_name, role, email_verified)
  values (
    new.id,
    new.email,
    nullif(new.raw_user_meta_data ->> 'full_name', ''),
    v_role,
    new.email_confirmed_at is not null
  )
  on conflict (id) do nothing;

  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_auth_user();

-- ---------------------------------------------------------------------
-- Keep profiles.email_verified in step with Supabase's confirmation, so
-- the trust signals on a supplier page (§25) reflect reality.
-- ---------------------------------------------------------------------
create or replace function handle_auth_user_updated()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update profiles
     set email          = coalesce(new.email, email),
         email_verified = new.email_confirmed_at is not null
   where id = new.id;
  return new;
end $$;

drop trigger if exists on_auth_user_updated on auth.users;
create trigger on_auth_user_updated
  after update of email, email_confirmed_at on auth.users
  for each row execute function handle_auth_user_updated();

-- ─────────────── 0017_provider_documents.sql ───────────────
-- =====================================================================
-- 0017 — verification documents, and an honest role guard (§13, §25)
-- =====================================================================

-- ---------------------------------------------------------------------
-- Identity documents (§25).
--
-- These are the most sensitive rows in the system: an identity card, a
-- NIF, commercial registration. Three rules follow from that and are
-- enforced rather than assumed:
--
--   1. They live in a SEPARATE, PRIVATE bucket — never the public media
--      bucket, which is anonymously readable so that photographs load.
--   2. No public SELECT policy exists at all. Not "only when published" —
--      none. The owner and administrators, nobody else.
--   3. The file never touches the application server, same as media.
-- ---------------------------------------------------------------------
create table provider_documents (
  id            uuid primary key default gen_random_uuid(),
  provider_id   uuid not null references providers(id) on delete cascade,

  kind          text not null check (kind in (
                  'identity',                 -- bilhete de identidade / passaporte
                  'nif',                      -- número de identificação fiscal
                  'commercial_registration',  -- certidão comercial
                  'proof_of_address',
                  'other'
                )),

  external_id   text not null,                -- key in the private bucket
  original_filename text,
  content_type  text,
  byte_size     bigint check (byte_size > 0),

  status        text not null default 'submitted'
                  check (status in ('submitted', 'accepted', 'rejected')),
  reviewed_by   uuid references profiles(id),
  reviewed_at   timestamptz,
  review_note   text,

  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  unique (provider_id, external_id)
);

create index provider_documents_provider_idx on provider_documents (provider_id);
create index provider_documents_queue_idx on provider_documents (status, created_at)
  where status = 'submitted';

create trigger provider_documents_updated_at
  before update on provider_documents
  for each row execute function set_updated_at();

alter table provider_documents enable row level security;

-- Owner and administrators. There is deliberately no public policy.
create policy provider_documents_owner_read on provider_documents
  for select using (owns_provider(provider_id) or is_admin());

create policy provider_documents_owner_insert on provider_documents
  for insert with check (owns_provider(provider_id) and status = 'submitted');

-- A supplier may withdraw a document they submitted; they may not mark
-- their own paperwork accepted.
create policy provider_documents_owner_delete on provider_documents
  for delete using ((owns_provider(provider_id) and status = 'submitted') or is_admin());

create policy provider_documents_admin_update on provider_documents
  for update using (is_admin()) with check (is_admin());

comment on table provider_documents is
  'Identity paperwork for §25 verification. Private bucket, no public policy, ever.';

-- ---------------------------------------------------------------------
-- The role guard, rewritten to say what is actually true.
--
-- "Only an administrator may change a role" was too strong: it also
-- blocked the one legitimate self-service transition, a client becoming
-- a supplier by registering a business. Keeping the absolute rule would
-- have meant working around it with a service-role escape hatch, which is
-- how guards quietly stop guarding anything.
--
-- Becoming a 'provider' grants NO extra access. Every provider-owned
-- policy keys off owns_provider(), never off this column, and
-- verification (§25) stays an administrator's decision. The role is a
-- label for navigation and for the supplier digest audience.
-- ---------------------------------------------------------------------
create or replace function profiles_guard_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.role is not distinct from old.role then
    return new;
  end if;

  if is_admin() then
    return new;
  end if;

  if old.role = 'client'
     and new.role = 'provider'
     and exists (select 1 from providers where owner_id = new.id) then
    return new;
  end if;

  raise exception 'role % -> % is not self-service', old.role, new.role
    using errcode = 'insufficient_privilege';
end $$;

-- ---------------------------------------------------------------------
-- The verification guard, made precise for the same reason as the role
-- guard above.
--
-- "Only an administrator may change verification_status" also blocked a
-- supplier from *asking* to be reviewed, which is not an administrative
-- act — it is the supplier saying "my paperwork is in". The decision
-- itself stays with an administrator (§25).
--
-- Allowed for an owner:  unverified -> pending
-- Allowed for an admin:  anything
-- Everything else:       refused, including the obvious
--                        pending -> verified by the supplier.
-- ---------------------------------------------------------------------
create or replace function providers_guard_verification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.verification_status is not distinct from old.verification_status then
    return new;
  end if;

  if is_admin() then
    return new;
  end if;

  if old.verification_status = 'unverified'
     and new.verification_status = 'pending'
     and owns_provider(new.id) then
    return new;
  end if;

  raise exception 'verification % -> % is an administrator''s decision',
    old.verification_status, new.verification_status
    using errcode = 'insufficient_privilege';
end $$;

-- ─────────────── 0018_audit_log.sql ───────────────
-- =====================================================================
-- 0018 — the audit trail §38 actually asked for
--
-- booking_events covers bookings. §38 also names "when a supplier changed
-- a price" and "when an account was suspended", and neither was recorded
-- anywhere. Slice 12 makes that urgent: an administrator is about to
-- start making decisions on identity documents and suspending accounts,
-- and those are precisely the actions that get disputed later.
--
-- Written by triggers rather than by application code, for the same
-- reason booking_events is: a call site can be forgotten, and the one
-- that gets forgotten is the one somebody later needs.
-- =====================================================================

create table audit_log (
  id          bigint generated always as identity primary key,
  -- ON DELETE SET NULL, deliberately. §38 wants to know who did a thing;
  -- §37 requires that a person can be erased. Those collide for anyone
  -- who ever acted. Setting null keeps WHAT changed and WHEN — the part
  -- that resolves a dispute — while letting the person go. Without this
  -- the reference would make everyone who ever touched anything
  -- permanently undeletable, which is a stricter promise than §37 allows.
  actor_id    uuid references profiles(id) on delete set null,
  target_type text not null check (target_type in
                ('provider', 'document', 'profile', 'service', 'report')),
  target_id   uuid not null,
  before      jsonb not null default '{}',
  after       jsonb not null default '{}',
  note        text,
  created_at  timestamptz not null default now()
);

create index audit_log_target_idx on audit_log (target_type, target_id, created_at desc);
create index audit_log_actor_idx  on audit_log (actor_id, created_at desc)
  where actor_id is not null;
create index audit_log_time_idx   on audit_log (created_at desc);

alter table audit_log enable row level security;

-- Administrators read it. Nothing writes it but the trigger below.
create policy audit_log_admin_read on audit_log
  for select using (is_admin());

revoke insert, update, delete on audit_log from anon, authenticated;

-- Append-only, with one precise exception.
--
-- A blanket ban on UPDATE also blocks the ON DELETE SET NULL above,
-- because detaching an erased actor IS an update — so erasing a person
-- would fail with "audit_log is append-only", which reads like a bug and
-- is really two requirements colliding.
--
-- So: nothing may be rewritten, and nothing may be deleted, except
-- setting actor_id to null while every other column stays identical.
-- That is exactly what §37 erasure needs and nothing more.
create or replace function audit_log_guard()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'audit_log is append-only' using errcode = 'check_violation';
  end if;

  if new.actor_id is null
     and old.actor_id is not null
     and (to_jsonb(new) - 'actor_id') = (to_jsonb(old) - 'actor_id') then
    return new;
  end if;

  raise exception 'audit_log cannot be rewritten' using errcode = 'check_violation';
end $$;

create trigger audit_log_append_only
  before update or delete on audit_log
  for each row execute function audit_log_guard();

-- ---------------------------------------------------------------------
-- Records only the columns it is told to watch, and only when they
-- actually change. Dumping whole rows would put identity-document keys
-- and personal data into a table many administrators can read.
-- ---------------------------------------------------------------------
create or replace function audit_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target text := tg_argv[0];
  v_col    text;
  v_old    jsonb := to_jsonb(old);
  v_new    jsonb := to_jsonb(new);
  v_before jsonb := '{}';
  v_after  jsonb := '{}';
begin
  for i in 1 .. (array_length(tg_argv, 1) - 1) loop
    v_col := tg_argv[i];
    if v_old -> v_col is distinct from v_new -> v_col then
      v_before := v_before || jsonb_build_object(v_col, v_old -> v_col);
      v_after  := v_after  || jsonb_build_object(v_col, v_new -> v_col);
    end if;
  end loop;

  if v_after = '{}'::jsonb then
    return null;
  end if;

  insert into audit_log (actor_id, target_type, target_id, before, after)
  values (auth.uid(), v_target, new.id, v_before, v_after);
  return null;
end $$;

-- §25 decisions, and whether a listing is visible at all.
create trigger providers_audit
  after update on providers
  for each row execute function audit_changes(
    'provider', 'verification_status', 'is_published', 'rejection_reason');

-- §38: "when a supplier changed a certain price".
create trigger services_audit
  after update on services
  for each row execute function audit_changes(
    'service', 'price_mode', 'price_minor', 'price_max_minor', 'is_active');

-- §38: "when an account was suspended".
create trigger profiles_audit
  after update on profiles
  for each row execute function audit_changes('profile', 'status', 'role');

-- Who accepted or rejected which document.
create trigger provider_documents_audit
  after update on provider_documents
  for each row execute function audit_changes('document', 'status', 'review_note');

comment on table audit_log is
  'Append-only. Written by triggers only, so a forgotten call site cannot leave a gap.';

-- ---------------------------------------------------------------------
-- The same reasoning applied to the other "who decided this" columns.
-- They were written without an ON DELETE clause, which defaults to NO
-- ACTION and quietly pins the profile forever.
-- ---------------------------------------------------------------------
alter table providers          drop constraint if exists providers_verified_by_fkey;
alter table providers          add  constraint providers_verified_by_fkey
  foreign key (verified_by) references profiles(id) on delete set null;

alter table provider_documents drop constraint if exists provider_documents_reviewed_by_fkey;
alter table provider_documents add  constraint provider_documents_reviewed_by_fkey
  foreign key (reviewed_by) references profiles(id) on delete set null;

alter table reports            drop constraint if exists reports_resolved_by_fkey;
alter table reports            add  constraint reports_resolved_by_fkey
  foreign key (resolved_by) references profiles(id) on delete set null;

alter table booking_events     drop constraint if exists booking_events_actor_id_fkey;
alter table booking_events     add  constraint booking_events_actor_id_fkey
  foreign key (actor_id) references profiles(id) on delete set null;

alter table refunds            drop constraint if exists refunds_processed_by_fkey;
alter table refunds            add  constraint refunds_processed_by_fkey
  foreign key (processed_by) references profiles(id) on delete set null;

alter table payments           drop constraint if exists payments_confirmed_by_fkey;
alter table payments           add  constraint payments_confirmed_by_fkey
  foreign key (confirmed_by) references profiles(id) on delete set null;

-- ─────────────── 0019_notification_outbox.sql ───────────────
-- =====================================================================
-- 0019 — the notification outbox (§17)
--
-- booking_events and audit_log both record what happened. Neither one
-- reaches a person: a supplier who gets verified, rejected or suspended
-- finds out only if they happen to open their dashboard, and a client
-- whose request was accepted has no idea until they check back.
--
-- Triggers cannot send email. A trigger runs inside the database's own
-- transaction — an HTTP call from in there either blocks the transaction
-- on network latency, or sends the email and then the transaction rolls
-- back and the thing it describes never happened. So a trigger only
-- ENQUEUES: it writes a row saying what to send and to whom. A scheduled
-- job (POST /api/cron/notify, alongside the existing expiry job) sends
-- it afterwards, outside any database transaction. This is the outbox
-- pattern, and it is the only safe way to get a side effect out of a
-- trigger.
-- =====================================================================

create table notification_outbox (
  id           bigint generated always as identity primary key,
  kind         text not null check (kind in (
                 'booking_requested', 'booking_accepted', 'booking_awaiting_payment',
                 'booking_confirmed', 'booking_confirmed_provider', 'booking_rejected',
                 'booking_expired', 'booking_cancelled_client', 'booking_cancelled_provider',
                 'booking_completed', 'booking_no_show',
                 'provider_verified', 'provider_rejected', 'provider_suspended',
                 'provider_reinstated'
               )),

  -- Snapshotted at enqueue time, not joined at send time. By the time the
  -- job runs, the person's email may have changed or their account may
  -- have been erased (§37) — the notification should still describe the
  -- event as it was, to the address that was correct when it happened.
  to_email     citext not null,
  recipient_id uuid references profiles(id) on delete set null,
  context      jsonb not null default '{}',

  -- Where this came from. No foreign key: source_table names one of two
  -- different tables (booking_events, audit_log), the same polymorphic
  -- shape reports.target_type/target_id already uses in this schema.
  source_table text not null,
  source_id    bigint not null,

  status       text not null default 'pending'
                 check (status in ('pending', 'sending', 'sent', 'failed')),
  attempts     int not null default 0,
  last_error   text,
  created_at   timestamptz not null default now(),
  sent_at      timestamptz,

  -- The guard against double-sending. A retried trigger, or the same
  -- transition somehow firing twice, produces the same (source, kind)
  -- pair — the second insert is a silent no-op via ON CONFLICT below.
  unique (source_table, source_id, kind)
);

create index notification_outbox_pending_idx on notification_outbox (created_at)
  where status = 'pending';
create index notification_outbox_recipient_idx on notification_outbox (recipient_id, created_at desc)
  where recipient_id is not null;

alter table notification_outbox enable row level security;

-- Administrators can see what was sent, for support — "did the supplier
-- actually get the email?". Nothing else has a policy: not even the
-- recipient, who has no reason to read their own delivery metadata back.
-- No INSERT/UPDATE/DELETE policy exists for anon or authenticated at
-- all, so both are refused regardless of the broad default grant —
-- enqueueing and sending both run as service_role, which bypasses RLS.
create policy notification_outbox_admin_read on notification_outbox
  for select using (is_admin());

revoke insert, update, delete on notification_outbox from anon, authenticated;

-- ---------------------------------------------------------------------
-- Booking transitions → notification_outbox (§10, §17)
--
-- Whom to notify follows one rule: tell the party who did NOT just act.
-- A client who cancels already knows they cancelled; the supplier does
-- not, until this fires. 'confirmed' is the one case both parties need
-- telling, since either side can be the one who triggered it (a payment
-- webhook, an admin, or the supplier accepting straight through).
-- ---------------------------------------------------------------------
create or replace function enqueue_booking_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking      bookings%rowtype;
  v_provider     providers%rowtype;
  v_owner_email  citext;
  v_client_email citext;
  v_kind         text;
  v_to           citext;
  v_recipient    uuid;
  v_context      jsonb;
begin
  select * into v_booking  from bookings  where id = new.booking_id;
  select * into v_provider from providers where id = v_booking.provider_id;
  select email into v_owner_email from profiles where id = v_provider.owner_id;
  if v_booking.client_id is not null then
    select email into v_client_email from profiles where id = v_booking.client_id;
  end if;

  v_context := jsonb_build_object(
    'booking_id',    v_booking.id,
    'provider_id',   v_provider.id,
    'provider_name', v_provider.name,
    'provider_slug', v_provider.slug,
    'starts_at',     v_booking.starts_at,
    'ends_at',       v_booking.ends_at,
    'from_status',   new.from_status
  );

  if new.to_status = 'confirmed' then
    -- Two recipients, two rows, so each can be retried and marked sent
    -- independently — one failing must not silently swallow the other.
    if v_client_email is not null then
      insert into notification_outbox
        (kind, to_email, recipient_id, context, source_table, source_id)
      values
        ('booking_confirmed', v_client_email, v_booking.client_id, v_context,
         'booking_events', new.id)
      on conflict (source_table, source_id, kind) do nothing;
    end if;
    if v_owner_email is not null then
      insert into notification_outbox
        (kind, to_email, recipient_id, context, source_table, source_id)
      values
        ('booking_confirmed_provider', v_owner_email, v_provider.owner_id, v_context,
         'booking_events', new.id)
      on conflict (source_table, source_id, kind) do nothing;
    end if;
    return null;
  end if;

  case new.to_status
    when 'requested'           then v_kind := 'booking_requested';          v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    when 'accepted'             then v_kind := 'booking_accepted';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'awaiting_payment'     then v_kind := 'booking_awaiting_payment';   v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'rejected'             then v_kind := 'booking_rejected';          v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'expired'              then v_kind := 'booking_expired';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'cancelled_client'     then v_kind := 'booking_cancelled_client';  v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    when 'cancelled_provider'   then v_kind := 'booking_cancelled_provider';v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'completed'            then v_kind := 'booking_completed';         v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'no_show'              then v_kind := 'booking_no_show';           v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    else return null; -- 'blocked': the supplier's own action, nobody to tell
  end case;

  if v_to is null then
    return null; -- e.g. a manually-blocked booking has no client to notify
  end if;

  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  values (v_kind, v_to, v_recipient, v_context, 'booking_events', new.id)
  on conflict (source_table, source_id, kind) do nothing;

  return null;
end $$;

create trigger booking_events_notify
  after insert on booking_events
  for each row execute function enqueue_booking_notification();

-- ---------------------------------------------------------------------
-- Provider verification decisions → notification_outbox (§25, §17)
--
-- Rides on audit_log rather than watching providers directly: audit_log
-- already fires only when verification_status actually changed, and
-- already carries before/after — re-deriving that here would be a
-- second, and probably diverging, definition of "did this change".
-- ---------------------------------------------------------------------
create or replace function enqueue_provider_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner_id     uuid;
  v_owner_email  citext;
  v_provider_name text;
  v_provider_slug text;
  v_new_status   text := new.after  ->> 'verification_status';
  v_old_status   text := new.before ->> 'verification_status';
  v_kind         text;
begin
  if new.target_type <> 'provider' or v_new_status is null then
    return null;
  end if;

  select owner_id, name, slug into v_owner_id, v_provider_name, v_provider_slug
    from providers where id = new.target_id;
  if v_owner_id is null then
    return null;
  end if;
  select email into v_owner_email from profiles where id = v_owner_id;
  if v_owner_email is null then
    return null; -- the owner's account was erased since; nobody to tell
  end if;

  v_kind := case
    when v_new_status = 'verified'  and v_old_status = 'suspended' then 'provider_reinstated'
    when v_new_status = 'verified'  then 'provider_verified'
    when v_new_status = 'rejected'  then 'provider_rejected'
    when v_new_status = 'suspended' then 'provider_suspended'
    else null -- 'pending': the supplier already knows, they just submitted
  end;
  if v_kind is null then
    return null;
  end if;

  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  values (
    v_kind, v_owner_email, v_owner_id,
    jsonb_build_object(
      'provider_id', new.target_id, 'provider_name', v_provider_name,
      'provider_slug', v_provider_slug, 'reason', new.after ->> 'rejection_reason'
    ),
    'audit_log', new.id
  )
  on conflict (source_table, source_id, kind) do nothing;

  return null;
end $$;

create trigger audit_log_notify
  after insert on audit_log
  for each row execute function enqueue_provider_notification();

-- ─────────────── 0020_taxonomy_guards.sql ───────────────
-- =====================================================================
-- 0020 — cycle prevention for categories and locations (§44, §43)
--
-- Building admin CRUD for these trees (slice 03) surfaced a real gap:
-- reparenting a category under one of its own descendants was accepted
-- silently, producing a genuine cycle. category_descendants() and
-- location_descendants() are recursive CTEs with no depth guard, so a
-- cycle does not error — it hangs. Confirmed directly: reparenting
-- "Eventos" under its own child "Salões de festas" succeeded, and the
-- very next call to category_descendants() never returned.
--
-- category_not_own_parent (0003) only catches the one-level case, id =
-- parent_id. A three-level cycle sails straight through it. This closes
-- the general case: a node may never be reparented under itself or any
-- of its own descendants.
--
-- lib/search.ts calls category_descendants() and location_descendants()
-- on every search — a cycle here is not a data-quality nuisance, it is
-- a way to take the search page down.
-- =====================================================================

create or replace function categories_guard_parent()
returns trigger language plpgsql as $$
begin
  if new.parent_id is null or new.parent_id is not distinct from old.parent_id then
    return new;
  end if;
  if new.parent_id in (select id from category_descendants(old.id)) then
    raise exception 'category % cannot be reparented under its own descendant %',
      old.id, new.parent_id
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger categories_guard_parent
  before update on categories
  for each row execute function categories_guard_parent();

create or replace function locations_guard_parent()
returns trigger language plpgsql as $$
begin
  if new.parent_id is null or new.parent_id is not distinct from old.parent_id then
    return new;
  end if;
  if new.parent_id in (select id from location_descendants(old.id)) then
    raise exception 'location % cannot be reparented under its own descendant %',
      old.id, new.parent_id
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger locations_guard_parent
  before update on locations
  for each row execute function locations_guard_parent();

-- ─────────────── 0021_bookings_guard_actor.sql ───────────────
-- =====================================================================
-- 0021 — who may drive which booking transition (§10, §26)
--
-- Building the booking screens (slice 08) meant, for the first time,
-- writing "Accept" and "Reject" buttons for a supplier — and testing
-- what stops a CLIENT from calling the same underlying transition. The
-- answer was nothing. bookings_party_update (0011) only checks that the
-- actor is A PARTY to the booking — client_id = auth.uid() OR
-- owns_provider(provider_id) — never which transition that specific
-- party is allowed to make. Confirmed directly, as the real
-- `authenticated` role rather than a superuser connection (which
-- bypasses RLS regardless of role and gave a false negative on the first
-- attempt): a client could set their own booking straight to 'accepted'
-- and then 'confirmed', with zero supplier action.
--
-- bookings_guard_transition (0006) already enforces the state GRAPH —
-- that requested -> confirmed directly is illegal. It has never enforced
-- who may walk a legal edge. This is that second, missing check, and it
-- is spec/states.md's "Who may trigger what" table turned into code
-- rather than only documentation an application layer could ignore.
-- =====================================================================

create or replace function bookings_guard_actor()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status is not distinct from old.status then
    return new;                              -- not a transition, nothing to check
  end if;

  if auth.uid() is null then
    return new;                              -- service_role: the expiry job, a future
                                              -- payment webhook. Never reachable from a
                                              -- browser (lib/db.ts's asSystem is not).
  end if;

  -- 'expired' is JOB ONLY per spec/states.md — deliberately with no
  -- admin exception. A person deciding a date is free again is a
  -- cancellation, which is attributable to whoever made it; 'expired'
  -- means specifically that nobody acted in time.
  if new.status = 'expired' then
    raise exception 'expired is set only by the scheduled job, never a person'
      using errcode = 'insufficient_privilege';
  end if;

  if is_admin() then
    return new;                              -- admin may drive every other transition
  end if;

  if new.status in ('accepted', 'rejected', 'awaiting_payment', 'confirmed',
                     'completed', 'no_show', 'cancelled_provider')
     and owns_provider(old.provider_id) then
    return new;
  end if;

  if new.status = 'cancelled_client' and old.client_id = auth.uid() then
    return new;
  end if;

  raise exception 'booking transition to % is not this actor''s to make', new.status
    using errcode = 'insufficient_privilege';
end $$;

-- Postgres fires same-timing triggers on one table in NAME order, and
-- 'bookings_guard_actor' sorts BEFORE 'bookings_guard_transition' and
-- 'bookings_set_shape' — this runs first, not after them. That is
-- exactly the ordering mistake that made bookings_enforce_concurrency
-- read blocks_calendar before bookings_set_shape had set it (0006).
-- Checked deliberately here: this trigger reads only OLD.provider_id and
-- OLD.client_id, which no earlier-or-later trigger in the chain ever
-- rewrites, and NEW.status, which is exactly what the caller supplied —
-- so firing order genuinely does not matter for this one. It would if
-- this ever needed a value another BEFORE trigger derives.
create trigger bookings_guard_actor
  before update on bookings
  for each row execute function bookings_guard_actor();

-- ─────────────── 0022_reviews_supplier_reply.sql ───────────────
-- =====================================================================
-- 0022 — a supplier could never actually reply to a review (§30)
-- =====================================================================
--
-- reviews_guard_reply() (0011) exists to let a supplier touch only the
-- reply columns on someone else's review. Written while building slice 11
-- (reviews), the whole branch turned out to be dead code: RLS has exactly
-- one UPDATE policy on reviews, reviews_author_update, and its USING
-- clause is `author_id = auth.uid() or is_admin()`. A supplier who is
-- neither the author nor an admin never satisfies that clause, so
-- Postgres filters the row out of the UPDATE's target set before
-- reviews_guard_reply's trigger body ever runs — and does it silently:
--
--   set local role authenticated;
--   -- (JWT claims set to the supplier's own uid)
--   update reviews set provider_reply = '...' where id = '...';
--   -- UPDATE 0.  No exception. No RLS-violation error either.
--
-- "An empty result is not the same as no constraint" (CLAUDE.md) — this
-- is that trap on the write side. `INSERT ... RETURNING` and `ON
-- CONFLICT` fail loudly with a misleading RLS error when a role has no
-- SELECT policy; an UPDATE whose row USING clause excludes the target
-- just silently affects nothing, which every naive call site reads as
-- success unless it checks the row count.
--
-- The fix is a second, permissive UPDATE policy scoped to ownership.
-- Permissive policies OR: a supplier passes through this one, the
-- original review author still passes through reviews_author_update,
-- and an admin passes through either. reviews_guard_reply is still what
-- stops a supplier from rewriting the rating or comment once they can
-- reach the row at all — but its own column list was incomplete too,
-- checking only rating_overall/comment/status. That would have let a
-- supplier who reached this policy also move a review to a different
-- provider they own, edit any of the five sub-scores, or unset
-- is_verified. Replaced with the full column list.

create policy reviews_supplier_reply on reviews
  for update using (owns_provider(provider_id))
  with check (owns_provider(provider_id));

create or replace function reviews_guard_reply()
returns trigger language plpgsql as $$
begin
  if owns_provider(new.provider_id) and not is_admin()
     and new.author_id is distinct from auth.uid() then
    if new.id                 is distinct from old.id
       or new.provider_id     is distinct from old.provider_id
       or new.author_id       is distinct from old.author_id
       or new.booking_id      is distinct from old.booking_id
       or new.is_verified     is distinct from old.is_verified
       or new.rating_overall     is distinct from old.rating_overall
       or new.rating_quality     is distinct from old.rating_quality
       or new.rating_service     is distinct from old.rating_service
       or new.rating_punctuality is distinct from old.rating_punctuality
       or new.rating_cleanliness is distinct from old.rating_cleanliness
       or new.rating_value       is distinct from old.rating_value
       or new.comment          is distinct from old.comment
       or new.status           is distinct from old.status
       or new.created_at       is distinct from old.created_at
    then
      raise exception 'a supplier may only add a reply to a review'
        using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;

-- ─────────────── 0023_review_display_name.sql ───────────────
-- =====================================================================
-- 0023 — a public-safe name for a review's author (§14, §30)
-- =====================================================================
--
-- profiles has exactly two read policies: a person reading their own row,
-- and an administrator (0011). There is no public-read policy at all — on
-- purpose, the same reasoning CLAUDE.md gives for availability: an anon
-- visitor reading `providers` and joining straight to `profiles` for a
-- review's author would just get NULL, which reads as "reviews have no
-- author" rather than as the missing grant it actually is.
--
-- The fix is the same shape as resource_is_free(): a SECURITY DEFINER
-- function that returns only the narrow, public-safe fact — first name
-- plus a last-initial, e.g. "Ana C." — never the row itself, so nothing
-- about profiles' RLS boundary widens to give reviews a byline.
create or replace function review_display_name(p_author_id uuid)
returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v_name  text;
  v_parts text[];
begin
  select full_name into v_name from profiles where id = p_author_id;
  if v_name is null or btrim(v_name) = '' then
    return 'Cliente NGUEZA';
  end if;
  v_parts := regexp_split_to_array(btrim(v_name), '\s+');
  if array_length(v_parts, 1) = 1 then
    return v_parts[1];
  end if;
  return v_parts[1] || ' ' || left(v_parts[array_length(v_parts, 1)], 1) || '.';
end $$;

-- No explicit grant needed: 0012's `alter default privileges ... grant
-- execute on functions to anon, authenticated, service_role` already
-- covers anything the migration role creates from here on.

-- ─────────────── 0024_provider_health_admin_only.sql ───────────────
-- =====================================================================
-- 0024 — provider_health was readable by anyone, including anon (§48)
-- =====================================================================
--
-- Found while building slice 14 (the admin metrics dashboard) and
-- verified before writing a single line of dashboard code: provider_health
-- (0010) is a plain view with no `security_invoker`, so — per Postgres's
-- default for views — it runs with the privileges of its OWNER (the
-- migration role) against bookings and booking_events, not the querying
-- role's. Both of those tables have real RLS policies scoping who may see
-- a booking; the view ignores every one of them.
--
--   set local role anon;
--   select set_config('request.jwt.claims', '', true);
--   select count(*) from provider_health;
--   -- 6 rows. Every supplier's answered/expired/completed counts,
--   -- response time and staleness flag, to a visitor who isn't even
--   -- signed in.
--
-- This one was already live: 0010 shipped in an earlier slice, so this is
-- a real exposure on the deployed project until this migration lands,
-- not a caught-before-shipping gap like 0021's and 0022's. Deployed and
-- verified immediately for that reason, ahead of the rest of slice 14.
--
-- The fix is not `security_invoker = true` — that would make the view
-- correctly RLS-scoped per caller, but a non-admin's "correct" view of
-- provider_health is still nobody's business: this is aggregate business
-- performance data across every supplier, exactly the kind of derived
-- fact CLAUDE.md says to gate behind a SECURITY DEFINER function that
-- returns only what the caller may know — here, "nothing at all, unless
-- you are an administrator" rather than a per-row filter.
revoke select on provider_health from anon, authenticated;

create or replace function admin_provider_health()
returns setof provider_health
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then
    raise exception 'provider_health is administrator-only'
      using errcode = 'insufficient_privilege';
  end if;
  return query select * from provider_health;
end $$;

-- ─────────────── 0025_payment_documents.sql ───────────────
-- =====================================================================
-- 0025 — proof-of-payment storage, and a schema mistake fixed first
-- =====================================================================
--
-- Found while scaffolding slice 16's upload screen, before writing it:
-- payments.proof_media_id (0008) referenced `media` — the PUBLIC,
-- provider-owned photo gallery table. media_public_read (0011) makes any
-- row belonging to a published, verified provider readable by anyone,
-- signed in or not. A payment proof is a bank-transfer screenshot or a
-- mobile-money receipt — routinely showing an account number, a name, an
-- amount — and has no business anywhere near that table, let alone that
-- policy. Confirmed nothing had ever written to the column before fixing
-- it: no application code references `payments` at all yet.
--
-- The fix is payment_documents — the same shape as provider_documents
-- (0017), booking-scoped instead of provider-scoped, same private bucket
-- (documentStore() in lib/media.ts already exists for exactly this), no
-- public policy, ever.

alter table payments drop column proof_media_id;

create table payment_documents (
  id                uuid primary key default gen_random_uuid(),
  booking_id        uuid not null references bookings(id) on delete cascade,
  uploaded_by       uuid not null references profiles(id) on delete restrict,

  external_id       text not null,             -- key in the PRIVATE documents bucket
  original_filename text,
  content_type      text,
  byte_size         bigint check (byte_size > 0),

  created_at        timestamptz not null default now()
);

create index payment_documents_booking_idx on payment_documents (booking_id);

alter table payments add column proof_document_id uuid references payment_documents(id) on delete set null;

alter table payment_documents enable row level security;

-- The client who booked, the supplier they paid directly (§28 Model A —
-- NGUEZA is never a party to the money itself, but the supplier who
-- received it is), and administrators. Same three parties
-- bookings_party_read already recognises for the booking itself.
create policy payment_documents_party_read on payment_documents
  for select using (
    exists (
      select 1 from bookings b
      where b.id = payment_documents.booking_id
        and (b.client_id = auth.uid() or owns_provider(b.provider_id) or is_admin())
    )
  );

-- Only the client, only their own booking, only while it is actually
-- awaiting payment — not a booking that never reached that state, and
-- not one that already moved past it.
create policy payment_documents_client_insert on payment_documents
  for insert with check (
    uploaded_by = auth.uid()
    and exists (
      select 1 from bookings b
      where b.id = payment_documents.booking_id
        and b.client_id = auth.uid()
        and b.status = 'awaiting_payment'
    )
  );

comment on table payment_documents is
  'Proof-of-payment uploads for the manual_proof adapter (§28, §29). Private bucket, no public policy, ever.';

-- payments itself (0011) has exactly one write policy, admin-only —
-- correct for confirming or rejecting a submission, but nothing ever
-- granted the client submitting one in the first place. The same
-- booking-state gate as above, plus: only the one adapter v1 ships,
-- only landing as 'submitted' (never self-confirmed), and only with the
-- proof actually attached — "manual proof" without the proof is just a
-- claim.
create policy payments_client_submit on payments
  for insert with check (
    provider_key = 'manual_proof'
    and status = 'submitted'
    and proof_document_id is not null
    and confirmed_by is null
    and confirmed_at is null
    and exists (
      select 1 from bookings b
      where b.id = payments.booking_id
        and b.client_id = auth.uid()
        and b.status = 'awaiting_payment'
    )
  );

-- ─────────────── 0026_cancellation_policy_engine.sql ───────────────
-- =====================================================================
-- 0026 — the cancellation & refund policy engine (Phase Two, slice 19)
-- =====================================================================
--
-- cancellation_policies (0008) always had the shape — tiers, provider_id
-- nullable for a platform default — and requestBooking() has snapshotted
-- whichever policy applied into every booking since the very first
-- slice. What never existed: anything that actually reads a snapshot
-- back and says what it means, and any way for a supplier to set their
-- own tiers instead of the platform default. This migration is the
-- database half of both.
--
-- "Bounded per supplier" is read literally: a supplier may set their
-- own tiers, but not an arbitrary policy. The bound is structural and
-- mathematical only — 1 to 5 tiers, percentages 0-100, and more notice
-- before the event may never earn a *worse* refund than less notice —
-- never a specific minimum a supplier must offer. That number would be
-- a business or legal call this file has no standing to invent, the
-- same reasoning CLAUDE.md's Never Automate list applies to money and
-- legal text.

-- ---------------------------------------------------------------------
-- The bound.
-- ---------------------------------------------------------------------
create or replace function cancellation_tiers_valid(tiers jsonb)
returns boolean
language sql immutable as $$
  select
    jsonb_typeof(tiers) = 'array'
    and jsonb_array_length(tiers) between 1 and 5
    -- every tier is well-formed and in range
    and not exists (
      select 1 from jsonb_array_elements(tiers) t
       where (t->>'days_before') !~ '^\d+(\.\d+)?$'
          or (t->>'refund_pct')  !~ '^\d+(\.\d+)?$'
          or (t->>'days_before')::numeric not between 0 and 365
          or (t->>'refund_pct')::numeric  not between 0 and 100
    )
    -- monotonic: a tier requiring MORE notice never pays a WORSE refund
    -- than a tier requiring less — the one bound this file asserts.
    and not exists (
      select 1
        from jsonb_array_elements(tiers) a, jsonb_array_elements(tiers) b
       where (a->>'days_before')::numeric > (b->>'days_before')::numeric
         and (a->>'refund_pct')::numeric  < (b->>'refund_pct')::numeric
    )
$$;

alter table cancellation_policies
  add constraint cancellation_policies_tiers_bounded
  check (cancellation_tiers_valid(tiers));

-- ---------------------------------------------------------------------
-- At most one active custom policy per supplier. Not enforced before —
-- requestBooking()'s own snapshot query (0006) picks one with a bare
-- `limit 1` and no deterministic order among duplicates, so two active
-- rows for the same provider was a live footgun even though nothing
-- had ever created a second one yet. NULL provider_id (the platform
-- default) is deliberately excluded: Postgres does not treat NULLs as
-- equal for uniqueness, so this could never have caught that case
-- anyway, and the platform default is seeded once, never through this
-- migration's new application code.
-- ---------------------------------------------------------------------
create unique index cancellation_policies_one_active_per_provider
  on cancellation_policies (provider_id)
  where is_active and provider_id is not null;

-- ---------------------------------------------------------------------
-- The engine. Pure function of its inputs — no row lookup, no side
-- effect, safe to call from anywhere including a report that never
-- touches lib/cancellation-policy.ts. Given a booking's own frozen
-- policy_snapshot rather than a live policy row, so editing a policy
-- later can never retroactively change what an already-booked client
-- was promised.
-- ---------------------------------------------------------------------
create or replace function compute_refund_pct(
  p_tiers jsonb, p_starts_at timestamptz, p_decided_at timestamptz
)
returns int
language sql stable as $$
  select coalesce(
    (select (t->>'refund_pct')::int
       from jsonb_array_elements(p_tiers) t
      where extract(epoch from (p_starts_at - p_decided_at)) / 86400.0
              >= (t->>'days_before')::numeric
      order by (t->>'days_before')::numeric desc
      limit 1),
    0
  )
$$;

comment on function compute_refund_pct is
  'The refund tier actually earned, given real notice — never a percentage looked up from a live policy that could have since changed.';

-- ─────────────── 0027_quote_requests.sql ───────────────
-- =====================================================================
-- 0027 — quote requests: price inquiries that fan out to matching
-- suppliers as a request for quotation (slice 20)
--
-- A client describes what they need once; every verified, published
-- supplier whose own category and location fall within the request's
-- chosen trees is notified and may respond with a priced offer. NGUEZA
-- brokers neither the conversation nor the payment — same as booking
-- contact today (§28). See spec/slices/20-quote-requests.md.
-- =====================================================================

create table quote_requests (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references profiles(id) on delete restrict,
  category_id  uuid not null references categories(id) on delete restrict,
  location_id  uuid not null references locations(id) on delete restrict,
  event_date   date,
  capacity     integer check (capacity > 0),
  description  text not null check (char_length(description) between 10 and 2000),
  status       text not null default 'open'
                 check (status in ('open', 'closed', 'expired')),
  created_at   timestamptz not null default now(),
  -- Two weeks to collect offers — long enough to compare a few, short
  -- enough that a supplier reading it can trust the need is still live.
  expires_at   timestamptz not null default (now() + interval '14 days'),
  closed_at    timestamptz
);

create index quote_requests_client_idx on quote_requests (client_id, created_at desc);
create index quote_requests_open_idx   on quote_requests (category_id, location_id)
  where status = 'open';

alter table quote_requests enable row level security;

create table quote_offers (
  id                uuid primary key default gen_random_uuid(),
  quote_request_id  uuid not null references quote_requests(id) on delete cascade,
  provider_id       uuid not null references providers(id) on delete restrict,
  price_minor       bigint not null check (price_minor > 0),
  message           text check (char_length(message) <= 1000),
  status            text not null default 'submitted'
                      check (status in ('submitted', 'withdrawn')),
  created_at        timestamptz not null default now()
);

create index quote_offers_request_idx  on quote_offers (quote_request_id, created_at);
create index quote_offers_provider_idx on quote_offers (provider_id, created_at desc);

-- At most one *live* offer per supplier per request — withdraw and
-- re-offer is allowed (a supplier changing their mind about price),
-- two simultaneously standing offers from the same supplier is not.
create unique index quote_offers_one_live_per_provider
  on quote_offers (quote_request_id, provider_id) where status = 'submitted';

alter table quote_offers enable row level security;

-- ---------------------------------------------------------------------
-- quote_requests and quote_offers each need to read the other in their
-- own RLS policies (does this supplier's offer exist? is this request
-- still open?). A plain correlated subquery across the two would
-- re-evaluate the OTHER table's RLS policies, which read back into this
-- one — Postgres detects that as infinite recursion, not a slow query.
-- SECURITY DEFINER breaks the cycle the same way owns_provider() (0005)
-- already does for providers: called FROM a policy, it reads as its
-- owner rather than re-entering RLS on the table it queries.
-- ---------------------------------------------------------------------
create or replace function owns_quote_request(p_quote_request_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from quote_requests where id = p_quote_request_id and client_id = auth.uid()
  );
$$;

create or replace function has_offered_on_quote_request(p_quote_request_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from quote_offers qo
     where qo.quote_request_id = p_quote_request_id and owns_provider(qo.provider_id)
  );
$$;

-- Is this quote request open, and does this provider match it (verified,
-- published, category and location within its trees)? Used both by the
-- offer-insert check below and reused as-is for offers, so "matches" is
-- defined in exactly one place.
create or replace function quote_request_open_and_matches(p_quote_request_id uuid, p_provider_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from quote_requests qr, providers p
     where qr.id = p_quote_request_id
       and p.id = p_provider_id
       and qr.status = 'open'
       and p.is_published and p.verification_status = 'verified'
       and p.category_id in (select id from category_descendants(qr.category_id))
       and p.location_id in (select id from location_descendants(qr.location_id))
  );
$$;

-- ---------------------------------------------------------------------
-- RLS — quote_requests
--
-- The matching bar is exactly what /procurar already holds suppliers
-- to (lib/search.ts): verified, published, and their own category/
-- location fall within the request's chosen trees via the same
-- category_descendants/location_descendants helpers (0003) search uses.
-- A supplier who already offered keeps visibility even after the
-- request closes or their own provider falls out of match — that offer
-- is their own record, not a live search result.
-- ---------------------------------------------------------------------
create policy quote_requests_owner_read on quote_requests
  for select using (client_id = auth.uid() or is_admin());

create policy quote_requests_matching_supplier_read on quote_requests
  for select using (
    has_offered_on_quote_request(id)
    or (
      status = 'open'
      and exists (
        select 1 from providers p
         where p.owner_id = auth.uid()
           and p.is_published and p.verification_status = 'verified'
           and p.category_id in (select id from category_descendants(quote_requests.category_id))
           and p.location_id in (select id from location_descendants(quote_requests.location_id))
      )
    )
  );

create policy quote_requests_owner_insert on quote_requests
  for insert with check (client_id = auth.uid());

create policy quote_requests_owner_update on quote_requests
  for update using (client_id = auth.uid() or is_admin())
  with check (client_id = auth.uid() or is_admin());

-- A request is immutable except for closing it — suppliers who already
-- read and offered on it are relying on what they read. Mirrors
-- profiles_guard_role / providers_guard_verification (0011).
create or replace function quote_requests_guard_immutable()
returns trigger language plpgsql as $$
begin
  if is_admin() then
    return new;
  end if;
  if (
    new.client_id   is distinct from old.client_id or
    new.category_id is distinct from old.category_id or
    new.location_id is distinct from old.location_id or
    new.event_date  is distinct from old.event_date or
    new.capacity    is distinct from old.capacity or
    new.description is distinct from old.description or
    new.created_at  is distinct from old.created_at or
    new.expires_at  is distinct from old.expires_at or
    (old.status = 'closed' and new.status is distinct from old.status)
  ) then
    raise exception 'a quote request may only be closed, not edited'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger quote_requests_guard_immutable
  before update on quote_requests
  for each row execute function quote_requests_guard_immutable();

-- ---------------------------------------------------------------------
-- RLS — quote_offers
-- ---------------------------------------------------------------------
create policy quote_offers_supplier_read on quote_offers
  for select using (owns_provider(provider_id));

create policy quote_offers_requester_read on quote_offers
  for select using (owns_quote_request(quote_request_id));

create policy quote_offers_admin_read on quote_offers
  for select using (is_admin());

create policy quote_offers_supplier_insert on quote_offers
  for insert with check (
    owns_provider(provider_id)
    and quote_request_open_and_matches(quote_request_id, provider_id)
  );

create policy quote_offers_supplier_withdraw on quote_offers
  for update using (owns_provider(provider_id))
  with check (owns_provider(provider_id));

create or replace function quote_offers_guard_withdraw_only()
returns trigger language plpgsql as $$
begin
  if is_admin() then
    return new;
  end if;
  if (
    new.quote_request_id is distinct from old.quote_request_id or
    new.provider_id      is distinct from old.provider_id or
    new.price_minor      is distinct from old.price_minor or
    new.message           is distinct from old.message or
    new.created_at        is distinct from old.created_at or
    new.status <> 'withdrawn' or old.status <> 'submitted'
  ) then
    raise exception 'an offer may only be withdrawn, not edited'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger quote_offers_guard_withdraw_only
  before update on quote_offers
  for each row execute function quote_offers_guard_withdraw_only();

-- ---------------------------------------------------------------------
-- notification_outbox (0019) — extended for fan-out and in-app reads
-- ---------------------------------------------------------------------

-- 0019's source_id is bigint, sized for booking_events/audit_log's
-- identity columns. quote_requests/quote_offers use uuid ids like every
-- other domain entity in this schema — widen to text rather than force
-- either side to a different id type. source_id is never read back
-- anywhere in lib/notifications.ts, only compared for the idempotency
-- key below, so this is a safe, silent-to-callers change.
alter table notification_outbox alter column source_id type text using source_id::text;

-- 0019's unique constraint, (source_table, source_id, kind), assumed
-- exactly one recipient per triggering row. A quote request fans out to
-- many matching suppliers at once, so the constraint needs recipient_id
-- to still do its job: de-duplicating a retried trigger, not collapsing
-- distinct recipients into one row.
alter table notification_outbox drop constraint notification_outbox_source_table_source_id_kind_key;
alter table notification_outbox add constraint notification_outbox_source_kind_recipient_key
  unique (source_table, source_id, kind, recipient_id);

alter table notification_outbox drop constraint notification_outbox_kind_check;
alter table notification_outbox add constraint notification_outbox_kind_check
  check (kind in (
    'booking_requested', 'booking_accepted', 'booking_awaiting_payment',
    'booking_confirmed', 'booking_confirmed_provider', 'booking_rejected',
    'booking_expired', 'booking_cancelled_client', 'booking_cancelled_provider',
    'booking_completed', 'booking_no_show',
    'provider_verified', 'provider_rejected', 'provider_suspended', 'provider_reinstated',
    'quote_request_new', 'quote_offer_received'
  ));

-- Widening the constraint above means 0019's two trigger functions'
-- own ON CONFLICT targets (source_table, source_id, kind) no longer
-- name an existing constraint at all — ON CONFLICT must match one
-- exactly, and a 3-column target does not match a 4-column unique
-- index. Re-declared here with recipient_id added to each target;
-- everything else is byte-for-byte 0019's bodies. Never edit 0019
-- itself — this is a new statement in a new file, same as any other
-- function evolving behavior in this schema.
create or replace function enqueue_booking_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking      bookings%rowtype;
  v_provider     providers%rowtype;
  v_owner_email  citext;
  v_client_email citext;
  v_kind         text;
  v_to           citext;
  v_recipient    uuid;
  v_context      jsonb;
begin
  select * into v_booking  from bookings  where id = new.booking_id;
  select * into v_provider from providers where id = v_booking.provider_id;
  select email into v_owner_email from profiles where id = v_provider.owner_id;
  if v_booking.client_id is not null then
    select email into v_client_email from profiles where id = v_booking.client_id;
  end if;

  v_context := jsonb_build_object(
    'booking_id',    v_booking.id,
    'provider_id',   v_provider.id,
    'provider_name', v_provider.name,
    'provider_slug', v_provider.slug,
    'starts_at',     v_booking.starts_at,
    'ends_at',       v_booking.ends_at,
    'from_status',   new.from_status
  );

  if new.to_status = 'confirmed' then
    if v_client_email is not null then
      insert into notification_outbox
        (kind, to_email, recipient_id, context, source_table, source_id)
      values
        ('booking_confirmed', v_client_email, v_booking.client_id, v_context,
         'booking_events', new.id)
      on conflict (source_table, source_id, kind, recipient_id) do nothing;
    end if;
    if v_owner_email is not null then
      insert into notification_outbox
        (kind, to_email, recipient_id, context, source_table, source_id)
      values
        ('booking_confirmed_provider', v_owner_email, v_provider.owner_id, v_context,
         'booking_events', new.id)
      on conflict (source_table, source_id, kind, recipient_id) do nothing;
    end if;
    return null;
  end if;

  case new.to_status
    when 'requested'           then v_kind := 'booking_requested';          v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    when 'accepted'             then v_kind := 'booking_accepted';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'awaiting_payment'     then v_kind := 'booking_awaiting_payment';   v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'rejected'             then v_kind := 'booking_rejected';          v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'expired'              then v_kind := 'booking_expired';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'cancelled_client'     then v_kind := 'booking_cancelled_client';  v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    when 'cancelled_provider'   then v_kind := 'booking_cancelled_provider';v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'completed'            then v_kind := 'booking_completed';         v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'no_show'              then v_kind := 'booking_no_show';           v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    else return null; -- 'blocked': the supplier's own action, nobody to tell
  end case;

  if v_to is null then
    return null; -- e.g. a manually-blocked booking has no client to notify
  end if;

  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  values (v_kind, v_to, v_recipient, v_context, 'booking_events', new.id)
  on conflict (source_table, source_id, kind, recipient_id) do nothing;

  return null;
end $$;

create or replace function enqueue_provider_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner_id     uuid;
  v_owner_email  citext;
  v_provider_name text;
  v_provider_slug text;
  v_new_status   text := new.after  ->> 'verification_status';
  v_old_status   text := new.before ->> 'verification_status';
  v_kind         text;
begin
  if new.target_type <> 'provider' or v_new_status is null then
    return null;
  end if;

  select owner_id, name, slug into v_owner_id, v_provider_name, v_provider_slug
    from providers where id = new.target_id;
  if v_owner_id is null then
    return null;
  end if;
  select email into v_owner_email from profiles where id = v_owner_id;
  if v_owner_email is null then
    return null; -- the owner's account was erased since; nobody to tell
  end if;

  v_kind := case
    when v_new_status = 'verified'  and v_old_status = 'suspended' then 'provider_reinstated'
    when v_new_status = 'verified'  then 'provider_verified'
    when v_new_status = 'rejected'  then 'provider_rejected'
    when v_new_status = 'suspended' then 'provider_suspended'
    else null -- 'pending': the supplier already knows, they just submitted
  end;
  if v_kind is null then
    return null;
  end if;

  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  values (
    v_kind, v_owner_email, v_owner_id,
    jsonb_build_object(
      'provider_id', new.target_id, 'provider_name', v_provider_name,
      'provider_slug', v_provider_slug, 'reason', new.after ->> 'rejection_reason'
    ),
    'audit_log', new.id
  )
  on conflict (source_table, source_id, kind, recipient_id) do nothing;

  return null;
end $$;

-- Previously admin-only ("the recipient... has no reason to read their
-- own delivery metadata back" — true until this slice gave them one: an
-- in-webapp notification list). read_at is nullable and starts unset.
alter table notification_outbox add column read_at timestamptz;

create policy notification_outbox_recipient_read on notification_outbox
  for select using (recipient_id = auth.uid());

create policy notification_outbox_recipient_mark_read on notification_outbox
  for update using (recipient_id = auth.uid())
  with check (recipient_id = auth.uid());

-- 0019 revoked UPDATE on this table from authenticated entirely (only
-- service_role sent notifications, nothing else touched the row). This
-- slice is the first thing besides service_role that legitimately
-- updates a row here, so the grant that revoke took away has to come
-- back — RLS alone does not restore a table-level privilege.
grant update on notification_outbox to authenticated;

-- claimAndSend (lib/notifications.ts) updates status/attempts/sent_at
-- as service_role, which bypasses RLS but NOT triggers — current_user
-- is checked directly rather than is_admin()/auth.uid(), which are both
-- meaningless under service_role (no JWT claims are set for it).
--
-- profiles.id -> recipient_id is ON DELETE SET NULL (erasure, §37).
-- Postgres runs that foreign-key action's own UPDATE as the table
-- OWNER, not as whatever role issued the DELETE — verified directly:
-- current_user inside this trigger reads as the owner during that
-- cascade, never 'service_role', in every environment, not only this
-- one. current_user can't tell that case apart from an arbitrary
-- UPDATE, so it is allowed by shape instead: recipient_id changing,
-- and only to null, and nothing else about the row. RLS's own with
-- check (recipient_id = auth.uid()) independently refuses a client
-- trying to exploit this path — a null recipient_id never equals
-- their own auth.uid().
create or replace function notification_outbox_guard_read_only()
returns trigger language plpgsql as $$
declare
  v_rest_unchanged boolean;
begin
  if current_user = 'service_role' or is_admin() then
    return new;
  end if;

  v_rest_unchanged := (
    new.kind         is not distinct from old.kind and
    new.to_email      is not distinct from old.to_email and
    new.context       is not distinct from old.context and
    new.source_table  is not distinct from old.source_table and
    new.source_id     is not distinct from old.source_id and
    new.status        is not distinct from old.status and
    new.attempts      is not distinct from old.attempts and
    new.last_error    is not distinct from old.last_error and
    new.created_at    is not distinct from old.created_at and
    new.sent_at       is not distinct from old.sent_at
  );

  if v_rest_unchanged and new.recipient_id is not distinct from old.recipient_id then
    return new; -- a recipient marking read_at, nothing else
  end if;
  if v_rest_unchanged and old.recipient_id is not null and new.recipient_id is null then
    return new; -- the ON DELETE SET NULL erasure cascade, see above
  end if;

  raise exception 'a recipient may only mark their own notification read'
    using errcode = 'insufficient_privilege';
end $$;

create trigger notification_outbox_guard_read_only
  before update on notification_outbox
  for each row execute function notification_outbox_guard_read_only();

-- ---------------------------------------------------------------------
-- Fan-out: a new open request notifies every matching, verified,
-- published provider owner. Capped at 50 matches — the same "a batch
-- has a ceiling" idiom claimAndSend's own default limit already uses
-- (lib/notifications.ts) — so one broad request (a whole province, a
-- shallow category) cannot enqueue an unbounded burst of email. See
-- spec/slices/20-quote-requests.md for why this cap, not a digest, is
-- the v1 answer.
-- ---------------------------------------------------------------------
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
    and p.category_id in (select id from category_descendants(new.category_id))
    and p.location_id in (select id from location_descendants(new.location_id))
  order by p.created_at
  limit 50
  on conflict (source_table, source_id, kind, recipient_id) do nothing;
  return null;
end $$;

create trigger quote_requests_notify
  after insert on quote_requests
  for each row execute function enqueue_quote_request_notification();

-- ---------------------------------------------------------------------
-- An offer notifies the requester who posted the request.
-- ---------------------------------------------------------------------
create or replace function enqueue_quote_offer_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id    uuid;
  v_client_email citext;
  v_provider_name text;
  v_provider_slug text;
begin
  select qr.client_id, pf.email into v_client_id, v_client_email
    from quote_requests qr join profiles pf on pf.id = qr.client_id
   where qr.id = new.quote_request_id;
  select name, slug into v_provider_name, v_provider_slug
    from providers where id = new.provider_id;

  if v_client_email is null then
    return null; -- the requester's account was erased since; nobody to tell
  end if;

  insert into notification_outbox
    (kind, to_email, recipient_id, context, source_table, source_id)
  values (
    'quote_offer_received', v_client_email, v_client_id,
    jsonb_build_object(
      'quote_request_id', new.quote_request_id,
      'offer_id', new.id,
      'provider_name', v_provider_name,
      'provider_slug', v_provider_slug,
      'price_minor', new.price_minor,
      'message', new.message
    ),
    'quote_offers', new.id::text
  )
  on conflict (source_table, source_id, kind, recipient_id) do nothing;
  return null;
end $$;

create trigger quote_offers_notify
  after insert on quote_offers
  for each row execute function enqueue_quote_offer_notification();

-- ─────────────── 0028_multi_category_matching.sql ───────────────
-- =====================================================================
-- 0028 — a provider matches through any service's category, not only
-- its own (slice 22: multi-category discoverability)
--
-- services.category_id has always been settable independently per
-- service (see the add-service form, lib/onboarding.ts) — a business
-- registered as 'djs' could already list a 'fotografia' service. Search
-- (lib/search.ts) and quote-request matching (0027) both only ever
-- checked providers.category_id, so that second service was invisible
-- to anyone searching or requesting quotes for photography. This
-- migration widens both to match through EITHER the provider's own
-- category or any active service's — no schema change, since the data
-- to match on already existed.
-- =====================================================================

create or replace function quote_request_open_and_matches(p_quote_request_id uuid, p_provider_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from quote_requests qr, providers p
     where qr.id = p_quote_request_id
       and p.id = p_provider_id
       and qr.status = 'open'
       and p.is_published and p.verification_status = 'verified'
       and p.location_id in (select id from location_descendants(qr.location_id))
       and (
         p.category_id in (select id from category_descendants(qr.category_id))
         or exists (
           select 1 from services sv
            where sv.provider_id = p.id and sv.is_active
              and sv.category_id in (select id from category_descendants(qr.category_id))
         )
       )
  );
$$;

drop policy quote_requests_matching_supplier_read on quote_requests;

create policy quote_requests_matching_supplier_read on quote_requests
  for select using (
    has_offered_on_quote_request(id)
    or (
      status = 'open'
      and exists (
        select 1 from providers p
         where p.owner_id = auth.uid()
           and p.is_published and p.verification_status = 'verified'
           and p.location_id in (select id from location_descendants(quote_requests.location_id))
           and (
             p.category_id in (select id from category_descendants(quote_requests.category_id))
             or exists (
               select 1 from services sv
                where sv.provider_id = p.id and sv.is_active
                  and sv.category_id in (select id from category_descendants(quote_requests.category_id))
             )
           )
      )
    )
  );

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
    and p.location_id in (select id from location_descendants(new.location_id))
    and (
      p.category_id in (select id from category_descendants(new.category_id))
      or exists (
        select 1 from services sv
         where sv.provider_id = p.id and sv.is_active
           and sv.category_id in (select id from category_descendants(new.category_id))
      )
    )
  order by p.created_at
  limit 50
  on conflict (source_table, source_id, kind, recipient_id) do nothing;
  return null;
end $$;

-- ─────────────── 0029_quote_offer_accept.sql ───────────────
-- =====================================================================
-- 0029 — a client can accept a quote offer (slice 20 follow-up)
--
-- The connection the Gap Analysis flagged as missing: quote_offers had
-- no path from "here's a price" to "I'm taking it" — a client accepting
-- had to go click through to the supplier's normal profile and book
-- separately, at whatever price happened to be live there, not the
-- quoted one. This adds the one missing status transition.
--
-- Deliberately does NOT auto-create a booking. A quote request captures
-- category/location/date, never which specific resource (a multi-room
-- venue) or service the offer was for — bookings.resource_id/service_id
-- need a real choice this table was never designed to make for the
-- client. Accepting records the decision and closes the request; the
-- client still completes the booking through the existing, already-
-- correct flow on the supplier's own page, now with the agreed price
-- as context rather than a guess.
-- =====================================================================

alter table quote_offers drop constraint quote_offers_status_check;
alter table quote_offers add constraint quote_offers_status_check
  check (status in ('submitted', 'withdrawn', 'accepted'));

-- The requester may update any offer on their own request — the trigger
-- below is what actually limits *what* that update may do. Permissive
-- policies combine with OR, so this sits alongside
-- quote_offers_supplier_withdraw (0027) without touching it.
create policy quote_offers_requester_decide on quote_offers
  for update using (owns_quote_request(quote_request_id))
  with check (owns_quote_request(quote_request_id));

-- Replaces 0027's quote_offers_guard_withdraw_only with one that knows
-- about two actors instead of one: a supplier may still only withdraw
-- their own live offer, and now a requester may accept or decline a
-- live offer on their own request — in a single statement, so accepting
-- offer A and declining B/C on the same request is one UPDATE, not
-- three round trips with their own race condition between them.
drop trigger quote_offers_guard_withdraw_only on quote_offers;
drop function quote_offers_guard_withdraw_only();

create or replace function quote_offers_guard_transitions()
returns trigger language plpgsql as $$
begin
  if is_admin() then
    return new;
  end if;

  if (
    new.quote_request_id is distinct from old.quote_request_id or
    new.provider_id      is distinct from old.provider_id or
    new.price_minor      is distinct from old.price_minor or
    new.message           is distinct from old.message or
    new.created_at        is distinct from old.created_at
  ) then
    raise exception 'an offer''s own terms may not be edited'
      using errcode = 'insufficient_privilege';
  end if;

  if owns_provider(old.provider_id) then
    if old.status = 'submitted' and new.status = 'withdrawn' then
      return new;
    end if;
    raise exception 'an offer may only be withdrawn, not edited'
      using errcode = 'insufficient_privilege';
  end if;

  if owns_quote_request(old.quote_request_id) then
    if old.status = 'submitted' and new.status in ('accepted', 'withdrawn') then
      return new;
    end if;
    raise exception 'a requester may only accept or decline a live offer'
      using errcode = 'insufficient_privilege';
  end if;

  raise exception 'not permitted' using errcode = 'insufficient_privilege';
end $$;

create trigger quote_offers_guard_transitions
  before update on quote_offers
  for each row execute function quote_offers_guard_transitions();

-- ─────────────── 0030_quote_lifecycle.sql ───────────────
-- =====================================================================
-- 0030 — the quote lifecycle, finished
--
-- Found in the competitive review (bugs B25, B26, B45):
--
-- 1. Losing offers were marked 'withdrawn' when the client accepted
--    another one, so a supplier who lost looked as if they had pulled
--    out themselves. They are now 'declined'.
-- 2. The winning supplier was never told. A quote_offer_accepted
--    notification now goes to them.
-- 3. Quote requests never expired: 'expired' and expires_at existed but
--    nothing ever set them. expire_stale_quote_requests() does, called
--    from the existing /api/cron/expire sweep, and the matching function
--    stops treating a past-expiry request as open even if the job lags.
-- 4. At most one accepted offer per request, enforced by the database.
-- =====================================================================

-- ---- 1. 'declined' --------------------------------------------------
alter table quote_offers drop constraint quote_offers_status_check;
alter table quote_offers add constraint quote_offers_status_check
  check (status in ('submitted', 'withdrawn', 'accepted', 'declined'));

-- Offers that lost to an accepted offer before this migration were
-- written as 'withdrawn' by the requester's accept. Re-label them: the
-- accepted sibling on the same request is the evidence.
update quote_offers lost
   set status = 'declined'
 where lost.status = 'withdrawn'
   and exists (
     select 1 from quote_offers won
      where won.quote_request_id = lost.quote_request_id
        and won.status = 'accepted'
   );

create or replace function quote_offers_guard_transitions()
returns trigger language plpgsql as $$
begin
  if is_admin() then
    return new;
  end if;

  if (
    new.quote_request_id is distinct from old.quote_request_id or
    new.provider_id      is distinct from old.provider_id or
    new.price_minor      is distinct from old.price_minor or
    new.message           is distinct from old.message or
    new.created_at        is distinct from old.created_at
  ) then
    raise exception 'an offer''s own terms may not be edited'
      using errcode = 'insufficient_privilege';
  end if;

  if owns_provider(old.provider_id) then
    if old.status = 'submitted' and new.status = 'withdrawn' then
      return new;
    end if;
    raise exception 'an offer may only be withdrawn, not edited'
      using errcode = 'insufficient_privilege';
  end if;

  if owns_quote_request(old.quote_request_id) then
    if old.status = 'submitted' and new.status in ('accepted', 'declined') then
      return new;
    end if;
    raise exception 'a requester may only accept or decline a live offer'
      using errcode = 'insufficient_privilege';
  end if;

  raise exception 'not permitted' using errcode = 'insufficient_privilege';
end $$;

-- ---- 4. one winner per request ------------------------------------------
create unique index quote_offers_one_accepted_per_request
  on quote_offers (quote_request_id) where status = 'accepted';

-- ---- 3. expiry -------------------------------------------------------------
create or replace function quote_request_open_and_matches(p_quote_request_id uuid, p_provider_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from quote_requests qr, providers p
     where qr.id = p_quote_request_id
       and p.id = p_provider_id
       and qr.status = 'open'
       and qr.expires_at > now()
       and (qr.event_date is null or qr.event_date >= (now() at time zone 'Africa/Luanda')::date)
       and p.is_published and p.verification_status = 'verified'
       and p.location_id in (select id from location_descendants(qr.location_id))
       and (
         p.category_id in (select id from category_descendants(qr.category_id))
         or exists (
           select 1 from services sv
            where sv.provider_id = p.id and sv.is_active
              and sv.category_id in (select id from category_descendants(qr.category_id))
         )
       )
  );
$$;

-- Called by the cron sweep as service_role. Closes requests past their
-- own expiry, and requests whose event date has already gone by.
create or replace function expire_stale_quote_requests()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_count integer;
begin
  update quote_requests
     set status = 'expired'
   where status = 'open'
     and (
       expires_at < now()
       or (event_date is not null and event_date < (now() at time zone 'Africa/Luanda')::date)
     );
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function expire_stale_quote_requests() from public;
grant execute on function expire_stale_quote_requests() to service_role;

-- ---- 2. tell the winner ---------------------------------------------------
alter table notification_outbox drop constraint notification_outbox_kind_check;
alter table notification_outbox add constraint notification_outbox_kind_check
  check (kind in (
    'booking_requested', 'booking_accepted', 'booking_awaiting_payment',
    'booking_confirmed', 'booking_confirmed_provider', 'booking_rejected',
    'booking_expired', 'booking_cancelled_client', 'booking_cancelled_provider',
    'booking_completed', 'booking_no_show',
    'provider_verified', 'provider_rejected', 'provider_suspended', 'provider_reinstated',
    'quote_request_new', 'quote_offer_received',
    -- new in 0030 and 0031
    'quote_offer_accepted', 'booking_payment_submitted', 'booking_released_provider'
  ));

create or replace function enqueue_quote_offer_accepted_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner_id    uuid;
  v_owner_email citext;
  v_provider    providers%rowtype;
  v_request     quote_requests%rowtype;
begin
  if not (old.status = 'submitted' and new.status = 'accepted') then
    return null;
  end if;

  select * into v_provider from providers where id = new.provider_id;
  select * into v_request  from quote_requests where id = new.quote_request_id;
  select p.id, p.email into v_owner_id, v_owner_email
    from profiles p where p.id = v_provider.owner_id;
  if v_owner_email is null then
    return null;
  end if;

  insert into notification_outbox
    (kind, to_email, recipient_id, context, source_table, source_id)
  values (
    'quote_offer_accepted', v_owner_email, v_owner_id,
    jsonb_build_object(
      'quote_request_id', new.quote_request_id,
      'offer_id', new.id,
      'provider_id', v_provider.id,
      'provider_name', v_provider.name,
      'provider_slug', v_provider.slug,
      'price_minor', new.price_minor,
      'event_date', v_request.event_date,
      'category_name', (select name from categories where id = v_request.category_id),
      'location_name', (select name from locations where id = v_request.location_id)
    ),
    'quote_offers', new.id::text
  )
  on conflict (source_table, source_id, kind, recipient_id) do nothing;
  return null;
end $$;

create trigger quote_offers_notify_accepted
  after update of status on quote_offers
  for each row execute function enqueue_quote_offer_accepted_notification();

-- ─────────────── 0031_booking_review_integrity.sql ───────────────
-- =====================================================================
-- 0031 — integrity fixes from the competitive review
--
-- Every change here closes a path where one party could make the record
-- say something untrue, or where the system silently did the wrong
-- thing. Bug numbers refer to the review's verified bug list.
--
--  B13  bookings_set_shape fired LAST (triggers fire in name order), so
--       bookings_enforce_concurrency saw blocks_calendar = false on every
--       venue INSERT and ran the service capacity check on venues.
--  B14  Booking parties could rewrite dates, provider, price or the
--       frozen policy_snapshot with a plain UPDATE (the actor guard only
--       looked at status). Inserts trusted a client-supplied snapshot.
--  B8   A supplier could book their own listing, mark it completed at
--       once, and leave themselves a 'Reserva verificada' review.
--  B9   Reviews could name someone else's booking (and so block that
--       client's real review), authors could rewrite any column, and
--       unverified reviews counted in public averages (handled in app).
--  B10  Nothing ever moved confirmed bookings to completed.
--  B6   Uploading proof of payment did not pause the 24h payment
--       window, so a client who had paid could lose the date.
--  B11  Suspending an owner left their listings public and bookable.
--  B12  A rejected supplier could never resubmit.
--  B28  anon could read every providers column, including email,
--       owner_id and rejection_reason.
--  B29  The no-show notice went to the supplier who set it.
--  B44  The supplier was never told a held date was released.
--  B32  The verification queue's "submitted" clock was updated_at.
--  B33  Payment and report decisions were unaudited.
--  B35  Outbox rows could stay in 'sending' forever.
--  B43  provider_health's "median" was a mean over acceptances only.
--
-- Nothing here moves money or decides a dispute: a paid-but-silent
-- booking is held and flagged, never refunded or confirmed by the system.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------

-- Is this provider visible and bookable by the public: published,
-- verified, and owned by an active account? SECURITY DEFINER so policies
-- can call it without re-entering RLS on profiles.
create or replace function provider_is_public(p_provider_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from providers p join profiles pr on pr.id = p.owner_id
     where p.id = p_provider_id
       and p.is_published and p.verification_status = 'verified'
       and pr.status = 'active'
  );
$$;

-- Is a person acting directly through the API (PostgREST or asUser), as
-- opposed to a SECURITY DEFINER function or the service role? Column
-- guards below apply only to the former.
create or replace function acting_as_end_user()
returns boolean language sql stable as $$
  select current_user in ('authenticated', 'anon') and auth.uid() is not null;
$$;

-- ---------------------------------------------------------------------
-- B13 — shape first
-- ---------------------------------------------------------------------
drop trigger bookings_set_shape on bookings;
create trigger bookings_00_set_shape
  before insert or update on bookings
  for each row execute function bookings_set_shape();

-- Belt and braces: the concurrency check derives the type itself rather
-- than trusting a column another trigger sets.
create or replace function bookings_enforce_concurrency()
returns trigger language plpgsql as $$
declare
  v_limit integer;
  v_count integer;
  v_type  text;
begin
  select supplier_type, concurrency_limit into v_type, v_limit
    from providers where id = new.provider_id;
  if v_type = 'venue' then
    return new;                                   -- venues use the constraint
  end if;
  if not (new.status = any (booking_occupying_statuses())) then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(new.provider_id::text, 0));

  select count(*) into v_count
    from bookings
   where provider_id = new.provider_id
     and id <> new.id
     and status = any (booking_occupying_statuses())
     and tstzrange(starts_at, ends_at) && tstzrange(new.starts_at, new.ends_at);

  if v_count >= v_limit then
    raise exception 'provider % is at capacity (% concurrent) for that window',
      new.provider_id, v_limit
      using errcode = '23P01';
  end if;

  return new;
end $$;

-- ---------------------------------------------------------------------
-- B14 — a booking's terms are frozen once written
-- ---------------------------------------------------------------------
create or replace function bookings_guard_columns()
returns trigger language plpgsql as $$
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;

  if new.provider_id     is distinct from old.provider_id
     or new.client_id    is distinct from old.client_id
     or new.resource_id  is distinct from old.resource_id
     or new.service_id   is distinct from old.service_id
     or new.starts_at    is distinct from old.starts_at
     or new.ends_at      is distinct from old.ends_at
     or new.party_size   is distinct from old.party_size
     or new.total_minor  is distinct from old.total_minor
     or new.currency     is distinct from old.currency
     or new.policy_snapshot is distinct from old.policy_snapshot
     or new.created_at   is distinct from old.created_at
     or (new.expires_at is distinct from old.expires_at and new.status is not distinct from old.status)
  then
    raise exception 'a booking''s terms may not be edited, only moved through its states'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger bookings_01_guard_columns
  before update on bookings
  for each row execute function bookings_guard_columns();

-- On INSERT by an end user, the cancellation terms and any total come
-- from the database, never from the request.
-- Deliberately NOT security definer: acting_as_end_user() reads
-- current_user, which a definer function would replace with its owner.
create or replace function bookings_set_terms()
returns trigger language plpgsql set search_path = public as $$
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;
  new.total_minor := null;
  new.currency := 'AOA';
  if new.status = 'requested' then
    new.policy_snapshot := (
      select to_jsonb(cp) from cancellation_policies cp
       where cp.is_active
         and (cp.provider_id = new.provider_id or cp.provider_id is null)
       order by cp.provider_id nulls last
       limit 1
    );
  else
    new.policy_snapshot := null;               -- a manual block has no client terms
  end if;
  return new;
end $$;

create trigger bookings_01_set_terms
  before insert on bookings
  for each row execute function bookings_set_terms();

-- ---------------------------------------------------------------------
-- B8 + B11 — who may request a booking, and for when
-- ---------------------------------------------------------------------
drop policy bookings_client_insert on bookings;
create policy bookings_client_insert on bookings
  for insert with check (
    (
      client_id = auth.uid()
      and status = 'requested'
      and starts_at > now()
      and not owns_provider(provider_id)        -- no booking your own listing
      and provider_is_public(provider_id)       -- published, verified, active owner
    )
    or (owns_provider(provider_id) and status = 'blocked')   -- §27 manual block
    or is_admin()
  );

-- 'completed' only once the event has actually ended. The supplier could
-- previously complete a booking for next year the moment it confirmed.
create or replace function bookings_guard_completion()
returns trigger language plpgsql as $$
begin
  if new.status = 'completed' and old.status is distinct from 'completed'
     and acting_as_end_user() and not is_admin()
     and now() < old.ends_at then
    raise exception 'a booking can only be completed after it ends'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger bookings_02_guard_completion
  before update on bookings
  for each row execute function bookings_guard_completion();

-- ---------------------------------------------------------------------
-- B10 — the completion sweep spec/states.md always described
-- ---------------------------------------------------------------------
create or replace function complete_past_bookings()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_count integer;
begin
  -- A day's grace after the end, so a supplier can still record a
  -- no-show before the sweep closes the booking.
  update bookings
     set status = 'completed'
   where status = 'confirmed'
     and ends_at < now() - interval '24 hours';
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function complete_past_bookings() from public;
grant execute on function complete_past_bookings() to service_role;

-- ---------------------------------------------------------------------
-- B6 — proof of payment holds the date
-- ---------------------------------------------------------------------
-- How long a submitted proof holds a date while the supplier checks that
-- the money arrived. A human decision with a sensible default; NGUEZA
-- should confirm the number. Nothing is ever confirmed automatically.
create or replace function payment_proof_hold_window()
returns interval language sql immutable as $$ select interval '72 hours' $$;

create or replace function payments_hold_booking()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status <> 'submitted' then
    return null;
  end if;
  update bookings
     set expires_at = greatest(coalesce(expires_at, now()), now() + payment_proof_hold_window())
   where id = new.booking_id and status = 'awaiting_payment';
  return null;
end $$;

create trigger payments_hold_booking
  after insert on payments
  for each row execute function payments_hold_booking();

-- And the sweep itself never releases a date with a proof still under
-- review, even if the hold above lapsed.
create or replace function expire_stale_bookings()
returns integer language plpgsql as $$
declare
  v_count integer;
begin
  with expired as (
    update bookings b
       set status = 'expired'
     where b.expires_at is not null
       and b.expires_at < now()
       and b.status in ('requested', 'accepted', 'awaiting_payment')
       and not (
         b.status = 'awaiting_payment'
         and exists (select 1 from payments p where p.booking_id = b.id and p.status = 'submitted')
       )
    returning 1
  )
  select count(*) into v_count from expired;
  return v_count;
end $$;

-- Tell the supplier a proof arrived.
create or replace function enqueue_payment_submitted_notification()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_booking  bookings%rowtype;
  v_provider providers%rowtype;
  v_email    citext;
begin
  if new.status <> 'submitted' then
    return null;
  end if;
  select * into v_booking  from bookings  where id = new.booking_id;
  select * into v_provider from providers where id = v_booking.provider_id;
  select email into v_email from profiles where id = v_provider.owner_id;
  if v_email is null then
    return null;
  end if;
  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  values (
    'booking_payment_submitted', v_email, v_provider.owner_id,
    jsonb_build_object(
      'booking_id', v_booking.id, 'provider_id', v_provider.id,
      'provider_name', v_provider.name, 'provider_slug', v_provider.slug,
      'starts_at', v_booking.starts_at, 'ends_at', v_booking.ends_at
    ),
    'payments', new.id::text
  )
  on conflict (source_table, source_id, kind, recipient_id) do nothing;
  return null;
end $$;

create trigger payments_notify_submitted
  after insert on payments
  for each row execute function enqueue_payment_submitted_notification();

-- ---------------------------------------------------------------------
-- B9 + B8 — reviews
-- ---------------------------------------------------------------------
create or replace function booking_is_authors(p_booking_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from bookings where id = p_booking_id and client_id = auth.uid());
$$;

drop policy reviews_author_insert on reviews;
create policy reviews_author_insert on reviews
  for insert with check (
    author_id = auth.uid()
    and (booking_id is null or booking_is_authors(booking_id))
    and not owns_provider(provider_id)
  );

-- Verified also means the author is not the business itself.
create or replace function reviews_derive_verified()
returns trigger language plpgsql as $$
declare
  v_ok boolean;
begin
  if new.booking_id is null then
    new.is_verified := false;
    return new;
  end if;

  select (b.status = 'completed'
          and b.client_id = new.author_id
          and b.provider_id = new.provider_id
          and p.owner_id is distinct from new.author_id)
    into v_ok
    from bookings b join providers p on p.id = b.provider_id
   where b.id = new.booking_id;

  new.is_verified := coalesce(v_ok, false);
  return new;
end $$;

-- An author may edit their own words and stars, nothing else: not the
-- moderation status, not the booking it hangs on, not the reply.
create or replace function reviews_guard_author()
returns trigger language plpgsql as $$
begin
  if acting_as_end_user() and not is_admin()
     and old.author_id = auth.uid() and not owns_provider(old.provider_id) then
    if new.provider_id        is distinct from old.provider_id
       or new.author_id       is distinct from old.author_id
       or new.booking_id      is distinct from old.booking_id
       or new.status          is distinct from old.status
       or new.provider_reply  is distinct from old.provider_reply
       or new.provider_replied_at is distinct from old.provider_replied_at
       or new.created_at      is distinct from old.created_at
    then
      raise exception 'a review''s author may only edit its rating and comment'
        using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;

create trigger reviews_guard_author
  before update on reviews
  for each row execute function reviews_guard_author();

-- ---------------------------------------------------------------------
-- B11 — a suspended owner's listings leave public view
-- ---------------------------------------------------------------------
drop policy providers_public_read on providers;
create policy providers_public_read on providers
  for select using (
    provider_is_public(id)
    or owner_id = auth.uid()
    or is_admin()
  );

-- ---------------------------------------------------------------------
-- B28 — the public sees display columns only
-- ---------------------------------------------------------------------
revoke select on providers from anon;
grant select (
  id, supplier_type, slug, name, description, category_id, location_id,
  address_line, lat, lng, phone, whatsapp, website,
  verification_status, verified_at, years_active_declared,
  is_published, published_at, created_at, updated_at
) on providers to anon;

-- ---------------------------------------------------------------------
-- B12 + B32 — resubmission, and a real submission clock
-- ---------------------------------------------------------------------
alter table providers add column submitted_at timestamptz;

update providers set submitted_at = updated_at where verification_status = 'pending';

create or replace function providers_guard_verification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.verification_status is not distinct from old.verification_status then
    return new;
  end if;

  if new.verification_status = 'pending' then
    new.submitted_at := now();
  end if;

  if is_admin() then
    return new;
  end if;

  -- Re-queuing after a rejection is the supplier's to do; the decision
  -- itself stays with an administrator. Suspended stays an admin matter.
  if old.verification_status in ('unverified', 'rejected')
     and new.verification_status = 'pending'
     and owns_provider(new.id) then
    return new;
  end if;

  raise exception 'verification % -> % is an administrator''s decision',
    old.verification_status, new.verification_status
    using errcode = 'insufficient_privilege';
end $$;

-- ---------------------------------------------------------------------
-- B33 — payment and report decisions are audited
-- ---------------------------------------------------------------------
alter table audit_log drop constraint audit_log_target_type_check;
alter table audit_log add constraint audit_log_target_type_check
  check (target_type in ('provider', 'document', 'profile', 'service', 'report', 'payment'));

create trigger payments_audit
  after update on payments
  for each row execute function audit_changes('payment', 'status', 'confirmed_by', 'confirmed_at');

create trigger reports_audit
  after update on reports
  for each row execute function audit_changes('report', 'status', 'resolved_by', 'resolution_note');

-- ---------------------------------------------------------------------
-- B35 — outbox rows can be reclaimed
-- ---------------------------------------------------------------------
alter table notification_outbox add column claimed_at timestamptz;

-- ---------------------------------------------------------------------
-- B29 + B44 — the right person hears about no-shows and released dates
-- ---------------------------------------------------------------------
create or replace function enqueue_booking_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking      bookings%rowtype;
  v_provider     providers%rowtype;
  v_owner_email  citext;
  v_client_email citext;
  v_kind         text;
  v_to           citext;
  v_recipient    uuid;
  v_context      jsonb;
begin
  select * into v_booking  from bookings  where id = new.booking_id;
  select * into v_provider from providers where id = v_booking.provider_id;
  select email into v_owner_email from profiles where id = v_provider.owner_id;
  if v_booking.client_id is not null then
    select email into v_client_email from profiles where id = v_booking.client_id;
  end if;

  v_context := jsonb_build_object(
    'booking_id',    v_booking.id,
    'provider_id',   v_provider.id,
    'provider_name', v_provider.name,
    'provider_slug', v_provider.slug,
    'starts_at',     v_booking.starts_at,
    'ends_at',       v_booking.ends_at,
    'from_status',   new.from_status
  );

  if new.to_status = 'confirmed' then
    if v_client_email is not null then
      insert into notification_outbox
        (kind, to_email, recipient_id, context, source_table, source_id)
      values
        ('booking_confirmed', v_client_email, v_booking.client_id, v_context,
         'booking_events', new.id)
      on conflict (source_table, source_id, kind, recipient_id) do nothing;
    end if;
    if v_owner_email is not null then
      insert into notification_outbox
        (kind, to_email, recipient_id, context, source_table, source_id)
      values
        ('booking_confirmed_provider', v_owner_email, v_provider.owner_id, v_context,
         'booking_events', new.id)
      on conflict (source_table, source_id, kind, recipient_id) do nothing;
    end if;
    return null;
  end if;

  -- A date the supplier had already accepted was released because the
  -- client did not proceed: the supplier needs to know it is free again.
  if new.to_status = 'expired' and new.from_status in ('accepted', 'awaiting_payment')
     and v_owner_email is not null then
    insert into notification_outbox
      (kind, to_email, recipient_id, context, source_table, source_id)
    values
      ('booking_released_provider', v_owner_email, v_provider.owner_id, v_context,
       'booking_events', new.id)
    on conflict (source_table, source_id, kind, recipient_id) do nothing;
  end if;

  case new.to_status
    when 'requested'           then v_kind := 'booking_requested';          v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    when 'accepted'             then v_kind := 'booking_accepted';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'awaiting_payment'     then v_kind := 'booking_awaiting_payment';   v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'rejected'             then v_kind := 'booking_rejected';          v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'expired'              then v_kind := 'booking_expired';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'cancelled_client'     then v_kind := 'booking_cancelled_client';  v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    when 'cancelled_provider'   then v_kind := 'booking_cancelled_provider';v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'completed'            then v_kind := 'booking_completed';         v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'no_show'              then v_kind := 'booking_no_show';           v_to := v_client_email; v_recipient := v_booking.client_id;
    else return null; -- 'blocked': the supplier's own action, nobody to tell
  end case;

  if v_to is null then
    return null; -- e.g. a manually-blocked booking has no client to notify
  end if;

  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  values (v_kind, v_to, v_recipient, v_context, 'booking_events', new.id)
  on conflict (source_table, source_id, kind, recipient_id) do nothing;

  return null;
end $$;

-- ---------------------------------------------------------------------
-- B43 — provider_health measures what its columns say
-- ---------------------------------------------------------------------
create or replace view provider_health as
with responses as (
  -- The supplier's first answer to each request, accept or reject.
  select be.booking_id, min(be.created_at) as answered_at
    from booking_events be
   where be.from_status = 'requested' and be.to_status in ('accepted', 'rejected')
   group by be.booking_id
)
select
  p.id as provider_id,
  p.name,
  p.verification_status,
  p.is_published,

  count(r.booking_id)::int as answered_count,
  count(*) filter (where b.status = 'expired')::int as expired_count,
  count(*) filter (where b.status = 'completed')::int as completed_count,

  -- Requests the SUPPLIER let lapse, over requests received.
  round(
    100.0 * count(*) filter (
      where b.status = 'expired'
        and exists (select 1 from booking_events x
                     where x.booking_id = b.id and x.from_status = 'requested' and x.to_status = 'expired')
    )
    / nullif(count(*) filter (where b.status <> 'blocked'), 0)
  , 1) as expiry_rate_pct,

  (percentile_cont(0.5) within group (
     order by extract(epoch from (r.answered_at - b.created_at)) / 3600.0
   ) filter (where r.answered_at is not null))::numeric as median_response_hours,

  max(b.updated_at)  as last_booking_activity,
  greatest(p.updated_at, max(b.updated_at)) as last_activity_at,

  (greatest(p.updated_at, coalesce(max(b.updated_at), p.updated_at))
     < now() - interval '30 days') as is_stale

from providers p
left join bookings b  on b.provider_id = p.id
left join responses r on r.booking_id = b.id
group by p.id;

revoke select on provider_health from anon, authenticated;

-- ---------------------------------------------------------------------
-- B30 — phone numbers stored as E.164
--
-- lib/safe.ts normalizePhone() now does this on every save. This applies
-- the same rule to rows already written, so the WhatsApp button stops
-- opening chats in Pakistan for "923 456 789". A value the rule cannot
-- read is left exactly as it was, for the supplier to correct.
-- ---------------------------------------------------------------------
create or replace function normalize_phone_e164(p_raw text)
returns text language plpgsql immutable as $$
declare
  v_digits text := regexp_replace(coalesce(p_raw, ''), '\D', '', 'g');
  v_plus   boolean := coalesce(p_raw, '') ~ '^\s*\+';
begin
  if v_digits = '' then
    return p_raw;
  end if;
  if not v_plus and v_digits like '00%' then
    v_digits := substr(v_digits, 3);
  elsif not v_plus and length(v_digits) = 9 then
    v_digits := '244' || v_digits;
  elsif not v_plus and not (length(v_digits) = 12 and v_digits like '244%') then
    return p_raw;
  end if;
  if v_digits like '244%' and length(v_digits) <> 12 then
    return p_raw;
  end if;
  if length(v_digits) < 8 or length(v_digits) > 15 then
    return p_raw;
  end if;
  return '+' || v_digits;
end $$;

update providers
   set phone = normalize_phone_e164(phone),
       whatsapp = normalize_phone_e164(whatsapp)
 where (phone is not null and phone is distinct from normalize_phone_e164(phone))
    or (whatsapp is not null and whatsapp is distinct from normalize_phone_e164(whatsapp));

-- ─────────────── 0032_media_manager.sql ───────────────
-- =====================================================================
-- 0032 — the supplier photo manager (slice 27)
--
-- The media table has existed since 0004, but nothing let a supplier put
-- a row in it: every listing showed a grey placeholder. Slice 27 adds the
-- upload screen. This migration makes the table safe to hand to end users:
--
-- 1. An object key belongs to the provider it is filed under. The upload
--    route issues keys as "<provider_id>/<uuid>"; the database now refuses
--    a row that points at another provider's object, so a tampered client
--    cannot claim somebody else's photograph.
-- 2. At most 30 photographs per provider, counted under a per-provider
--    lock so two simultaneous uploads cannot both squeeze past the cap.
-- 3. A listing with photographs always has exactly one cover: the first
--    upload becomes the cover, and removing the cover promotes the next.
-- 4. New uploads go to the end of the order, not to sort_order 0.
-- 5. Which object a row points at, and whose it is, never change.
-- 6. The public sees photographs only of a listing the public may see —
--    the same provider_is_public() test bookings use since 0031, so a
--    suspended owner's photographs disappear with the listing.
-- =====================================================================

-- ---- 1. the object key is the provider's own --------------------------
-- NOT VALID: enforced for every new row, without failing the migration on
-- a row an administrator inserted by hand before this rule existed.
alter table media add constraint media_external_id_in_provider_prefix
  check (starts_with(external_id, provider_id::text || '/')) not valid;

alter table media add constraint media_alt_text_length
  check (alt_text is null or char_length(alt_text) <= 200) not valid;

-- A video is never the listing's cover; the cards and hero render images.
alter table media add constraint media_cover_is_image
  check (not (is_cover and kind <> 'image')) not valid;

-- ---- 2, 3, 4. on insert ------------------------------------------------
create or replace function media_before_insert()
returns trigger language plpgsql as $$
begin
  -- Serialise inserts for one provider: the count below, the cover choice
  -- and the next sort_order all read the provider's other rows.
  perform pg_advisory_xact_lock(hashtextextended('media:' || new.provider_id::text, 0));

  if new.kind = 'image' and (
    select count(*) from media where provider_id = new.provider_id and kind = 'image'
  ) >= 30 then
    raise exception 'photo limit reached for provider %', new.provider_id
      using errcode = 'check_violation', constraint = 'media_photo_limit';
  end if;

  if new.kind = 'image' and not exists (
    select 1 from media where provider_id = new.provider_id and is_cover
  ) then
    new.is_cover := true;
  end if;

  if new.sort_order = 0 then
    new.sort_order := coalesce(
      (select max(sort_order) from media where provider_id = new.provider_id), 0
    ) + 1;
  end if;

  return new;
end $$;

create trigger media_00_before_insert
  before insert on media
  for each row execute function media_before_insert();

-- ---- 3. removing the cover promotes the next photograph ----------------
create or replace function media_promote_cover()
returns trigger language plpgsql as $$
begin
  if old.is_cover then
    update media set is_cover = true
     where id = (
       select id from media
        where provider_id = old.provider_id and kind = 'image'
        order by sort_order, created_at, id
        limit 1
     );
  end if;
  return null;
end $$;

create trigger media_promote_cover
  after delete on media
  for each row execute function media_promote_cover();

-- ---- 5. identity columns are fixed --------------------------------------
create or replace function media_guard_identity()
returns trigger language plpgsql as $$
begin
  if new.provider_id is distinct from old.provider_id
     or new.external_id is distinct from old.external_id
     or new.kind        is distinct from old.kind
     or new.created_at  is distinct from old.created_at then
    raise exception 'a photograph''s object, owner and kind may not be changed'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger media_guard_identity
  before update on media
  for each row execute function media_guard_identity();

-- ---- 6. public read follows the listing ---------------------------------
drop policy media_public_read on media;
create policy media_public_read on media
  for select using (
    provider_is_public(provider_id) or owns_provider(provider_id) or is_admin()
  );

-- ─────────────── 0033_release_competing_requests.sql ───────────────
-- =====================================================================
-- 0033 — release competing requests honestly (slice 28, review C009)
--
-- A pending request does not hold a date (spec/states.md). So a supplier
-- could accept two clients for the same salão and the same day, and both
-- saw "Aceite — aguarda pagamento" until one of them paid. The other then
-- sat on a dead booking until it expired 48 hours later, told only that
-- "nobody acted in time" — which was false; somebody else got the date.
--
-- 1. A new terminal state, 'unavailable' ("Data indisponível"): the date
--    was taken by another booking. Not 'expired' (nobody failed to act),
--    not 'rejected' or 'cancelled_provider' (the supplier did nothing to
--    this client, and those count against them in provider_health).
-- 2. The moment a booking starts holding a venue's space (awaiting_payment,
--    confirmed or blocked), every overlapping requested/accepted booking
--    on that space moves to 'unavailable', in the same transaction.
-- 3. 'unavailable' is set by the database only: no person, admin
--    included, can set it directly — the same rule as 'expired'. Judged
--    by an invoker-rights trigger, because bookings_guard_actor is
--    SECURITY DEFINER and cannot see who is really acting.
-- 4. Accepting a request for a date that is already held fails with the
--    same 23P01 as the exclusion constraint, instead of creating a second
--    "aceite" that can never be confirmed.
-- 5. The client is told, with a link to the same search on the same date.
--
-- Venues only. A service supplier's capacity is a count of overlapping
-- holds (bookings_enforce_concurrency), so one more hold does not make a
-- given competing request impossible; the supplier still gets 23P01 if
-- they try to exceed it.
-- =====================================================================

-- ---- 1. the state ------------------------------------------------------
alter table bookings drop constraint bookings_status_check;
alter table bookings add constraint bookings_status_check check (status in (
  'requested', 'accepted', 'awaiting_payment', 'confirmed',
  'completed', 'expired', 'rejected',
  'cancelled_client', 'cancelled_provider', 'no_show',
  'blocked', 'unavailable'
));

create or replace function booking_can_transition(from_status text, to_status text)
returns boolean language sql immutable as $$
  select (from_status, to_status) in (
    ('requested',        'accepted'),
    ('requested',        'rejected'),
    ('requested',        'expired'),
    ('requested',        'cancelled_client'),
    ('requested',        'unavailable'),
    ('accepted',         'awaiting_payment'),
    ('accepted',         'confirmed'),           -- flows with no payment step
    ('accepted',         'expired'),
    ('accepted',         'cancelled_client'),
    ('accepted',         'cancelled_provider'),
    ('accepted',         'unavailable'),
    ('awaiting_payment', 'confirmed'),
    ('awaiting_payment', 'expired'),
    ('awaiting_payment', 'cancelled_client'),
    ('awaiting_payment', 'cancelled_provider'),
    ('confirmed',        'completed'),
    ('confirmed',        'cancelled_client'),
    ('confirmed',        'cancelled_provider'),
    ('confirmed',        'no_show'),
    ('blocked',          'cancelled_provider')
  );
$$;

-- ---- 3. only the database sets it --------------------------------------
create or replace function bookings_guard_actor()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  -- 'unavailable' is judged by bookings_guard_unavailable below, not
  -- here: this function is SECURITY DEFINER, so current_user inside it is
  -- always its owner and it cannot tell a person from the database.
  if new.status = 'unavailable' then
    return new;
  end if;

  if auth.uid() is null then
    return new;                              -- service_role: the expiry job
  end if;

  if new.status = 'expired' then
    raise exception 'expired is set only by the scheduled job, never a person'
      using errcode = 'insufficient_privilege';
  end if;

  if is_admin() then
    return new;
  end if;

  if new.status in ('accepted', 'rejected', 'awaiting_payment', 'confirmed',
                     'completed', 'no_show', 'cancelled_provider')
     and owns_provider(old.provider_id) then
    return new;
  end if;

  if new.status = 'cancelled_client' and old.client_id = auth.uid() then
    return new;
  end if;

  raise exception 'booking transition to % is not this actor''s to make', new.status
    using errcode = 'insufficient_privilege';
end $$;

-- 'unavailable' is derived, never decided: only bookings_release_competitors
-- writes it. SECURITY INVOKER on purpose — a trigger fires as the
-- current_user of the statement that caused it, so inside the release
-- function's UPDATE that is the function's owner (acting_as_end_user() is
-- false), and for anything a person sends it is authenticated/anon. A
-- person — admin included — who wants a request gone rejects or cancels
-- it, attributably.
create or replace function bookings_guard_unavailable()
returns trigger language plpgsql as $$
begin
  if new.status = 'unavailable' and old.status is distinct from 'unavailable'
     and acting_as_end_user() then
    raise exception 'unavailable is set only by the database, never a person'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger bookings_guard_unavailable
  before update of status on bookings
  for each row execute function bookings_guard_unavailable();

-- ---- 2. release the competitors ---------------------------------------
create or replace function bookings_release_competitors()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.resource_id is null
     or not new.blocks_calendar
     or new.status not in ('awaiting_payment', 'confirmed', 'blocked') then
    return null;
  end if;
  -- Only on the transition INTO a hold; confirmed after awaiting_payment
  -- already released everything when the hold began.
  if tg_op = 'UPDATE' and old.status in ('awaiting_payment', 'confirmed', 'blocked') then
    return null;
  end if;

  -- SKIP LOCKED: a competing row locked right now is being changed by
  -- another transaction — most likely its own confirmation racing this
  -- one. Waiting for it would deadlock (each side waits on the other's
  -- row); skipping it leaves the exclusion constraint to decide that
  -- race, exactly as before 0033, and the loser is released or expires.
  update bookings
     set status = 'unavailable'
   where id in (
     select id from bookings
      where resource_id = new.resource_id
        and id <> new.id
        and status in ('requested', 'accepted')
        and tstzrange(starts_at, ends_at) && tstzrange(new.starts_at, new.ends_at)
      for update skip locked
   );

  return null;
end $$;

create trigger bookings_release_competitors
  after insert or update of status on bookings
  for each row execute function bookings_release_competitors();

-- ---- 4. no new "aceite" for a held date --------------------------------
create or replace function bookings_guard_held_date()
returns trigger language plpgsql as $$
begin
  if new.status = 'accepted' and old.status = 'requested'
     and new.resource_id is not null
     and not resource_is_free(new.resource_id, new.starts_at, new.ends_at) then
    raise exception 'that date is already held for this space'
      using errcode = 'exclusion_violation';
  end if;
  return new;
end $$;

create trigger bookings_guard_held_date
  before update of status on bookings
  for each row execute function bookings_guard_held_date();

-- ---- 5. tell the client -------------------------------------------------
alter table notification_outbox drop constraint notification_outbox_kind_check;
alter table notification_outbox add constraint notification_outbox_kind_check
  check (kind in (
    'booking_requested', 'booking_accepted', 'booking_awaiting_payment',
    'booking_confirmed', 'booking_confirmed_provider', 'booking_rejected',
    'booking_expired', 'booking_cancelled_client', 'booking_cancelled_provider',
    'booking_completed', 'booking_no_show',
    'provider_verified', 'provider_rejected', 'provider_suspended', 'provider_reinstated',
    'quote_request_new', 'quote_offer_received',
    'quote_offer_accepted', 'booking_payment_submitted', 'booking_released_provider',
    -- new in 0033
    'booking_unavailable'
  ));

-- Redefined from 0031 with two changes: the 'unavailable' case, and the
-- provider's category and location in the context for the search link.
create or replace function enqueue_booking_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking      bookings%rowtype;
  v_provider     providers%rowtype;
  v_owner_email  citext;
  v_client_email citext;
  v_kind         text;
  v_to           citext;
  v_recipient    uuid;
  v_context      jsonb;
begin
  select * into v_booking  from bookings  where id = new.booking_id;
  select * into v_provider from providers where id = v_booking.provider_id;
  select email into v_owner_email from profiles where id = v_provider.owner_id;
  if v_booking.client_id is not null then
    select email into v_client_email from profiles where id = v_booking.client_id;
  end if;

  v_context := jsonb_build_object(
    'booking_id',    v_booking.id,
    'provider_id',   v_provider.id,
    'provider_name', v_provider.name,
    'provider_slug', v_provider.slug,
    'starts_at',     v_booking.starts_at,
    'ends_at',       v_booking.ends_at,
    'from_status',   new.from_status,
    -- So a client told their date is gone can be sent straight to the
    -- same search with that date (0033).
    'category_id',   v_provider.category_id,
    'location_id',   v_provider.location_id
  );

  if new.to_status = 'confirmed' then
    if v_client_email is not null then
      insert into notification_outbox
        (kind, to_email, recipient_id, context, source_table, source_id)
      values
        ('booking_confirmed', v_client_email, v_booking.client_id, v_context,
         'booking_events', new.id)
      on conflict (source_table, source_id, kind, recipient_id) do nothing;
    end if;
    if v_owner_email is not null then
      insert into notification_outbox
        (kind, to_email, recipient_id, context, source_table, source_id)
      values
        ('booking_confirmed_provider', v_owner_email, v_provider.owner_id, v_context,
         'booking_events', new.id)
      on conflict (source_table, source_id, kind, recipient_id) do nothing;
    end if;
    return null;
  end if;

  -- A date the supplier had already accepted was released because the
  -- client did not proceed: the supplier needs to know it is free again.
  if new.to_status = 'expired' and new.from_status in ('accepted', 'awaiting_payment')
     and v_owner_email is not null then
    insert into notification_outbox
      (kind, to_email, recipient_id, context, source_table, source_id)
    values
      ('booking_released_provider', v_owner_email, v_provider.owner_id, v_context,
       'booking_events', new.id)
    on conflict (source_table, source_id, kind, recipient_id) do nothing;
  end if;

  case new.to_status
    when 'requested'           then v_kind := 'booking_requested';          v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    when 'accepted'             then v_kind := 'booking_accepted';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'awaiting_payment'     then v_kind := 'booking_awaiting_payment';   v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'rejected'             then v_kind := 'booking_rejected';          v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'expired'              then v_kind := 'booking_expired';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'cancelled_client'     then v_kind := 'booking_cancelled_client';  v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    when 'cancelled_provider'   then v_kind := 'booking_cancelled_provider';v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'completed'            then v_kind := 'booking_completed';         v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'no_show'              then v_kind := 'booking_no_show';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'unavailable'          then v_kind := 'booking_unavailable';       v_to := v_client_email; v_recipient := v_booking.client_id;
    else return null; -- 'blocked': the supplier's own action, nobody to tell
  end case;

  if v_to is null then
    return null; -- e.g. a manually-blocked booking has no client to notify
  end if;

  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  values (v_kind, v_to, v_recipient, v_context, 'booking_events', new.id)
  on conflict (source_table, source_id, kind, recipient_id) do nothing;

  return null;
end $$;

-- ─────────────── 0034_booking_contacts.sql ───────────────
-- =====================================================================
-- 0034 — the two sides of a booking can reach each other (slice 30)
--
-- profiles_self_read lets a person read only their own profile. That is
-- right for a stranger, and it also meant a supplier's booking screen
-- showed "Cliente" and nothing else — no name, no email, no phone — even
-- for a confirmed booking. The supplier had no way to call the person who
-- was about to hold a wedding in their salão.
--
-- The policy stays as it is. The supplier learns only what this function
-- returns, about only their own bookings (CLAUDE.md: "expose the derived
-- fact through a SECURITY DEFINER function that returns only what [they]
-- may know"):
--
--   - the client's name, always — enough to recognise a request;
--   - email and phone once the supplier has accepted, at any point, this
--     booking. Before that, a stream of requests is not a contact list to
--     harvest; after it, the two of them have business to arrange.
--
-- The client's phone is what the booking form now collects (slice 30).
-- =====================================================================

create or replace function booking_client_contact(p_booking_id uuid)
returns table (full_name text, email citext, phone text, contact_shared boolean)
language sql
stable
security definer
set search_path = public
as $$
  select pr.full_name,
         case when shared then pr.email end,
         case when shared then pr.phone end,
         shared
    from bookings b
    join profiles pr on pr.id = b.client_id
    cross join lateral (
      select exists (
        select 1 from booking_events be
         where be.booking_id = b.id
           and be.to_status in ('accepted', 'awaiting_payment', 'confirmed')
      ) as shared
    ) s
   where b.id = p_booking_id
     and (owns_provider(b.provider_id) or is_admin());
$$;

comment on function booking_client_contact is
  'The client of one booking, as its supplier may see them: the name always, '
  'email and phone once the supplier has accepted. Nothing for anyone else.';

-- Supabase's default privileges grant EXECUTE on new public functions to
-- anon as well as public; revoking from public alone leaves anon able to
-- call it. It would return nothing (owns_provider is false), but a visitor
-- has no business calling it at all.
revoke all on function booking_client_contact(uuid) from public;
revoke all on function booking_client_contact(uuid) from anon;
grant execute on function booking_client_contact(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Job-only functions were callable by anyone.
--
-- 0030 and 0031 wrote "revoke all ... from public; grant ... to
-- service_role" for the two sweeps the cron job runs. Supabase's default
-- privileges grant EXECUTE on new functions in public to anon and
-- authenticated explicitly, so revoking from PUBLIC removed nothing: any
-- visitor could call them through the API. They only do what the job
-- does, early — no escalation — but a job's lever is not a public one.
-- tests/sql/06_function_grants.sql now fails the build if a SECURITY
-- DEFINER function is callable by anon without being on its allowlist.
-- ---------------------------------------------------------------------
revoke execute on function complete_past_bookings()      from anon, authenticated;
revoke execute on function expire_stale_quote_requests() from anon, authenticated;

-- ─────────────── 0035_payment_terms.sql ───────────────
-- =====================================================================
-- 0035 — payment terms on the booking (slice 31, review R019 + R020)
--
-- A booking moved to awaiting_payment with no amount, no deposit and no
-- way to pay: the client's email said "contacte o fornecedor", the
-- supplier's screen showed no payments at all, and the supplier pressed
-- "Confirmar pagamento recebido" without seeing the proof the client had
-- uploaded. total_minor existed (0006) but nothing ever set it.
--
-- 1. deposit_minor (the sinal) and payment_instructions join total_minor.
--    Money is bigint cêntimos, never a float.
-- 2. The SUPPLIER writes all three exactly once: on the transition that
--    asks for payment (accepted -> awaiting_payment), or accepted ->
--    confirmed for a booking with no payment step. Before that there are
--    no terms; after it they are frozen like every other term (0031). The
--    client never writes them.
-- 3. Asking for payment requires a total — "aguarda pagamento" of what?
-- 4. The awaiting-payment email carries the amounts and instructions.
--
-- NGUEZA still never receives, holds or moves money (slice 16). These
-- columns record what two parties agreed; nothing here pays anyone.
-- =====================================================================

-- ---- 1. columns ---------------------------------------------------------
alter table bookings add column deposit_minor bigint check (deposit_minor >= 0);
alter table bookings add column payment_instructions text
  check (payment_instructions is null or char_length(payment_instructions) <= 500);
alter table bookings add constraint bookings_deposit_within_total
  check (deposit_minor is null or (total_minor is not null and deposit_minor <= total_minor));

-- ---- 2. who may write them, and when ----------------------------------
create or replace function bookings_guard_columns()
returns trigger language plpgsql as $$
declare
  v_setting_terms boolean;
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;

  -- The one moment terms may be written: the supplier asking for payment
  -- (or confirming a booking that has no payment step).
  v_setting_terms := old.status = 'accepted'
    and new.status in ('awaiting_payment', 'confirmed')
    and owns_provider(old.provider_id);

  if new.provider_id     is distinct from old.provider_id
     or new.client_id    is distinct from old.client_id
     or new.resource_id  is distinct from old.resource_id
     or new.service_id   is distinct from old.service_id
     or new.starts_at    is distinct from old.starts_at
     or new.ends_at      is distinct from old.ends_at
     or new.party_size   is distinct from old.party_size
     or new.currency     is distinct from old.currency
     or new.policy_snapshot is distinct from old.policy_snapshot
     or new.created_at   is distinct from old.created_at
     or (new.expires_at is distinct from old.expires_at and new.status is not distinct from old.status)
     or (not v_setting_terms and (
           new.total_minor          is distinct from old.total_minor
        or new.deposit_minor        is distinct from old.deposit_minor
        or new.payment_instructions is distinct from old.payment_instructions))
  then
    raise exception 'a booking''s terms may not be edited, only moved through its states'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

-- ---- 3. no "aguarda pagamento" without an amount ------------------------
create or replace function bookings_require_total()
returns trigger language plpgsql as $$
begin
  if new.status = 'awaiting_payment' and old.status is distinct from 'awaiting_payment'
     and new.total_minor is null then
    raise exception 'asking for payment needs the agreed total'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger bookings_require_total
  before update of status on bookings
  for each row execute function bookings_require_total();

-- 0031's insert-time rule still holds: a client's request carries no
-- total, deposit or instructions of its own.
create or replace function bookings_set_terms()
returns trigger language plpgsql set search_path = public as $$
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;
  new.total_minor := null;
  new.deposit_minor := null;
  new.payment_instructions := null;
  new.currency := 'AOA';
  if new.status = 'requested' then
    new.policy_snapshot := (
      select to_jsonb(cp) from cancellation_policies cp
       where cp.is_active
         and (cp.provider_id = new.provider_id or cp.provider_id is null)
       order by cp.provider_id nulls last
       limit 1
    );
  else
    new.policy_snapshot := null;               -- a manual block has no client terms
  end if;
  return new;
end $$;

-- ---- 4. the email says how much and how --------------------------------
-- Redefined from 0033 with the three terms added to the context.
create or replace function enqueue_booking_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking      bookings%rowtype;
  v_provider     providers%rowtype;
  v_owner_email  citext;
  v_client_email citext;
  v_kind         text;
  v_to           citext;
  v_recipient    uuid;
  v_context      jsonb;
begin
  select * into v_booking  from bookings  where id = new.booking_id;
  select * into v_provider from providers where id = v_booking.provider_id;
  select email into v_owner_email from profiles where id = v_provider.owner_id;
  if v_booking.client_id is not null then
    select email into v_client_email from profiles where id = v_booking.client_id;
  end if;

  v_context := jsonb_build_object(
    'booking_id',    v_booking.id,
    'provider_id',   v_provider.id,
    'provider_name', v_provider.name,
    'provider_slug', v_provider.slug,
    'starts_at',     v_booking.starts_at,
    'ends_at',       v_booking.ends_at,
    'from_status',   new.from_status,
    -- So a client told their date is gone can be sent straight to the
    -- same search with that date (0033).
    'category_id',   v_provider.category_id,
    'location_id',   v_provider.location_id,
    -- The terms the supplier set when asking for payment (0035), so the
    -- "aguarda o seu pagamento" email says how much and how.
    'total_minor',   v_booking.total_minor,
    'deposit_minor', v_booking.deposit_minor,
    'payment_instructions', v_booking.payment_instructions
  );

  if new.to_status = 'confirmed' then
    if v_client_email is not null then
      insert into notification_outbox
        (kind, to_email, recipient_id, context, source_table, source_id)
      values
        ('booking_confirmed', v_client_email, v_booking.client_id, v_context,
         'booking_events', new.id)
      on conflict (source_table, source_id, kind, recipient_id) do nothing;
    end if;
    if v_owner_email is not null then
      insert into notification_outbox
        (kind, to_email, recipient_id, context, source_table, source_id)
      values
        ('booking_confirmed_provider', v_owner_email, v_provider.owner_id, v_context,
         'booking_events', new.id)
      on conflict (source_table, source_id, kind, recipient_id) do nothing;
    end if;
    return null;
  end if;

  -- A date the supplier had already accepted was released because the
  -- client did not proceed: the supplier needs to know it is free again.
  if new.to_status = 'expired' and new.from_status in ('accepted', 'awaiting_payment')
     and v_owner_email is not null then
    insert into notification_outbox
      (kind, to_email, recipient_id, context, source_table, source_id)
    values
      ('booking_released_provider', v_owner_email, v_provider.owner_id, v_context,
       'booking_events', new.id)
    on conflict (source_table, source_id, kind, recipient_id) do nothing;
  end if;

  case new.to_status
    when 'requested'           then v_kind := 'booking_requested';          v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    when 'accepted'             then v_kind := 'booking_accepted';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'awaiting_payment'     then v_kind := 'booking_awaiting_payment';   v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'rejected'             then v_kind := 'booking_rejected';          v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'expired'              then v_kind := 'booking_expired';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'cancelled_client'     then v_kind := 'booking_cancelled_client';  v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    when 'cancelled_provider'   then v_kind := 'booking_cancelled_provider';v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'completed'            then v_kind := 'booking_completed';         v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'no_show'              then v_kind := 'booking_no_show';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'unavailable'          then v_kind := 'booking_unavailable';       v_to := v_client_email; v_recipient := v_booking.client_id;
    else return null; -- 'blocked': the supplier's own action, nobody to tell
  end case;

  if v_to is null then
    return null; -- e.g. a manually-blocked booking has no client to notify
  end if;

  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  values (v_kind, v_to, v_recipient, v_context, 'booking_events', new.id)
  on conflict (source_table, source_id, kind, recipient_id) do nothing;

  return null;
end $$;

-- ─────────────── 0036_rate_limits.sql ───────────────
-- =====================================================================
-- 0036 — rate limits for the forms anyone can submit (slice 33, C001)
--
-- Sign-in, sign-up, password reset and the waitlist had no limit of
-- their own. Supabase Auth's per-IP limit does not help: every request
-- reaches it from the app server's IP, so one person hammering sign-in
-- locked out everyone — seen live as "Demasiadas tentativas" after two
-- real sign-ups (README, Blocked).
--
-- A fixed-window counter, keyed by bucket ("signin:ip") and a key the
-- application has already hashed (never a raw IP or email). Only the
-- server calls it, as service_role; nobody else can read or write it.
-- Windows older than a day are pruned by the cron sweep.
-- =====================================================================

create table rate_limit_hits (
  bucket        text not null check (char_length(bucket) <= 40),
  key           text not null check (char_length(key) <= 128),
  window_start  timestamptz not null,
  hits          integer not null default 0,
  primary key (bucket, key, window_start)
);

-- RLS on, and deliberately no policy: anon and authenticated may do
-- nothing at all here. The server's service_role bypasses RLS.
alter table rate_limit_hits enable row level security;
revoke all on rate_limit_hits from anon, authenticated;

/** Counts one hit and says whether it is still within the limit. */
create or replace function rate_limit_hit(
  p_bucket text, p_key text, p_limit integer, p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_window timestamptz := to_timestamp(
    floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  v_hits integer;
begin
  insert into rate_limit_hits (bucket, key, window_start, hits)
  values (p_bucket, p_key, v_window, 1)
  on conflict (bucket, key, window_start) do update set hits = rate_limit_hits.hits + 1
  returning hits into v_hits;
  return v_hits <= p_limit;
end $$;

create or replace function prune_rate_limits()
returns integer language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  delete from rate_limit_hits where window_start < now() - interval '1 day';
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- Supabase grants new functions to anon and authenticated explicitly, so
-- revoking from public alone is not enough (see 0034).
revoke all on function rate_limit_hit(text, text, integer, integer) from public, anon, authenticated;
revoke all on function prune_rate_limits() from public, anon, authenticated;
grant execute on function rate_limit_hit(text, text, integer, integer) to service_role;
grant execute on function prune_rate_limits() to service_role;

-- ─────────────── 0037_job_runs.sql ───────────────
-- =====================================================================
-- 0037 — heartbeats for the scheduled jobs (slice 34, review R070)
--
-- Two jobs keep the marketplace honest, driven by a cron container on the
-- Portainer host (deploy/cron): /api/cron/expire every 5 minutes releases
-- dates nobody paid for, completes past bookings and expires quotes;
-- /api/cron/notify every 2 minutes sends every email the system queues.
-- If that container stopped, dates stayed held and no email went out —
-- and nothing anywhere would have said so.
--
-- Every run is now recorded here. job_health() turns the log into a
-- verdict that /api/saude serves to an external uptime monitor, and the
-- admin dashboard shows to a person.
-- =====================================================================

create table job_runs (
  id           bigint generated always as identity primary key,
  job          text not null check (job in ('expire', 'notify')),
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  ok           boolean,
  summary      jsonb not null default '{}',
  error        text check (error is null or char_length(error) <= 2000)
);

create index job_runs_job_idx on job_runs (job, started_at desc);

alter table job_runs enable row level security;
-- Administrators read it; only the service role (the cron routes) writes.
create policy job_runs_admin_read on job_runs for select using (is_admin());
revoke insert, update, delete on job_runs from anon, authenticated;

/**
 * One row per check, healthy or not. Thresholds are three missed ticks:
 * expire runs every 5 minutes (stale after 15), notify every 2 (after 10).
 * The outbox check catches the case where the job runs but cannot send —
 * SMTP down, say — which the heartbeat alone would call healthy.
 */
create or replace function job_health()
returns table (check_name text, healthy boolean, detail text, last_ok_at timestamptz)
language sql stable security definer set search_path = public as $$
  with last_ok as (
    select job, max(finished_at) as at from job_runs where ok group by job
  ), expected(job, stale_after) as (
    values ('expire', interval '15 minutes'), ('notify', interval '10 minutes')
  )
  select e.job,
         coalesce(l.at > now() - e.stale_after, false),
         case when l.at is null then 'nunca correu com sucesso'
              else 'último sucesso há ' || floor(extract(epoch from (now() - l.at)) / 60)::text || ' min' end,
         l.at
    from expected e left join last_ok l on l.job = e.job
  union all
  select 'outbox',
         not exists (select 1 from notification_outbox
                      where status in ('pending', 'sending') and created_at < now() - interval '15 minutes')
         and (select count(*) from notification_outbox
               where status = 'failed' and created_at > now() - interval '1 hour') < 5,
         (select count(*) from notification_outbox where status in ('pending', 'sending'))::text
           || ' por enviar, '
           || (select count(*) from notification_outbox
                where status = 'failed' and created_at > now() - interval '1 hour')::text
           || ' falhados na última hora',
         null
  order by 1;
$$;

-- The health endpoint calls it as the service role; admins read it on
-- their dashboard through the same server code. Nobody calls it directly.
revoke all on function job_health() from public, anon, authenticated;
grant execute on function job_health() to service_role;

create or replace function prune_job_runs()
returns integer language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  delete from job_runs where started_at < now() - interval '30 days';
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke all on function prune_job_runs() from public, anon, authenticated;
grant execute on function prune_job_runs() to service_role;

-- ─────────────── 0038_support_requests.sql ───────────────
-- =====================================================================
-- 0038 — a way to ask for help (slice 35, review C006)
--
-- There was nowhere to ask NGUEZA for anything: a client whose supplier
-- went silent, a supplier who could not upload paperwork, someone who
-- had been asked to pay into a stranger's account. Email addresses were
-- buried in copy. support_requests is the inbox; every administrator is
-- emailed when one arrives.
-- =====================================================================

create table support_requests (
  id            uuid primary key default gen_random_uuid(),
  profile_id    uuid references profiles(id) on delete set null,
  email         citext not null check (char_length(email) <= 254),
  topic         text not null check (topic in
                  ('reserva', 'pagamento', 'conta', 'fornecedor', 'fraude', 'outro')),
  booking_ref   text check (booking_ref is null or booking_ref ~ '^[0-9A-Fa-f]{8}$'),
  message       text not null check (char_length(message) between 10 and 4000),
  status        text not null default 'open' check (status in ('open', 'resolved')),
  created_at    timestamptz not null default now(),
  resolved_at   timestamptz,
  resolved_by   uuid references profiles(id)
);

create index support_requests_open_idx on support_requests (created_at) where status = 'open';

alter table support_requests enable row level security;

-- Anyone may write one — a person locked out of their account most of
-- all — but only as themselves (or as nobody, signed out), and only open.
-- No RETURNING from the app: anon has no SELECT here (CLAUDE.md).
create policy support_requests_insert on support_requests
  for insert to anon, authenticated with check (
    status = 'open' and resolved_at is null and resolved_by is null
    and (profile_id is null or profile_id = auth.uid())
  );
create policy support_requests_own_read on support_requests
  for select using (profile_id = auth.uid() or is_admin());
create policy support_requests_admin_update on support_requests
  for update using (is_admin()) with check (is_admin());

-- ---- tell the team ---------------------------------------------------
alter table notification_outbox drop constraint notification_outbox_kind_check;
alter table notification_outbox add constraint notification_outbox_kind_check
  check (kind in (
    'booking_requested', 'booking_accepted', 'booking_awaiting_payment',
    'booking_confirmed', 'booking_confirmed_provider', 'booking_rejected',
    'booking_expired', 'booking_cancelled_client', 'booking_cancelled_provider',
    'booking_completed', 'booking_no_show',
    'provider_verified', 'provider_rejected', 'provider_suspended', 'provider_reinstated',
    'quote_request_new', 'quote_offer_received',
    'quote_offer_accepted', 'booking_payment_submitted', 'booking_released_provider',
    'booking_unavailable',
    -- new in 0038
    'support_request_new'
  ));

create or replace function enqueue_support_request_notification()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  select 'support_request_new', p.email, p.id,
         jsonb_build_object(
           'support_request_id', new.id, 'topic', new.topic, 'email', new.email,
           'booking_ref', new.booking_ref, 'message', left(new.message, 600)),
         'support_requests', ('x' || substr(md5(new.id::text), 1, 15))::bit(60)::bigint
    from profiles p
   where p.role = 'admin' and p.status = 'active'
  on conflict (source_table, source_id, kind, recipient_id) do nothing;
  return null;
end $$;

create trigger support_requests_notify
  after insert on support_requests
  for each row execute function enqueue_support_request_notification();

-- ─────────────── 0039_platform_switches.sql ───────────────
-- =====================================================================
-- 0039 — kill switches (slice 37, review C004)
--
-- In an incident — a scam wave, a payment dispute spreading, a bug that
-- double-books — the team needs to stop the bleeding in seconds, not in
-- a deploy. Two switches, flipped from /admin:
--
--   bookings_paused  no new booking requests. Enforced HERE, on insert,
--                    so a form left open in a tab cannot slip one in.
--                    Existing bookings keep moving through their states.
--   signups_paused   no new accounts (the sign-up action checks it).
--
-- Both carry a message shown to the public while on. Every flip is in
-- the audit trail, attributed to the administrator who made it.
-- =====================================================================

create table platform_switches (
  id          uuid primary key default gen_random_uuid(),
  key         text not null unique check (key in ('bookings_paused', 'signups_paused')),
  is_on       boolean not null default false,
  message     text check (message is null or char_length(message) <= 300),
  updated_at  timestamptz not null default now()
);

insert into platform_switches (key) values ('bookings_paused'), ('signups_paused');

alter table platform_switches enable row level security;
-- The public reads them: the site shows the notice to everyone.
create policy platform_switches_public_read on platform_switches for select using (true);
create policy platform_switches_admin_update on platform_switches
  for update using (is_admin()) with check (is_admin());
grant select on platform_switches to anon, authenticated;
revoke insert, delete on platform_switches from anon, authenticated;

create trigger platform_switches_updated_at
  before update on platform_switches
  for each row execute function set_updated_at();

alter table audit_log drop constraint audit_log_target_type_check;
alter table audit_log add constraint audit_log_target_type_check
  check (target_type in ('provider', 'document', 'profile', 'service', 'report', 'payment', 'switch'));

create trigger platform_switches_audit
  after update on platform_switches
  for each row execute function audit_changes('switch', 'is_on', 'message');

-- ---- enforcement: no new requests while paused ------------------------
create or replace function bookings_guard_paused()
returns trigger language plpgsql as $$
begin
  if new.status = 'requested'
     and exists (select 1 from platform_switches where key = 'bookings_paused' and is_on) then
    raise exception 'new bookings are paused'
      using errcode = 'object_not_in_prerequisite_state';   -- 55000
  end if;
  return new;
end $$;

-- A supplier's manual block ('blocked') is not a request and still works:
-- it is how they keep their calendar true during the pause.
create trigger bookings_guard_paused
  before insert on bookings
  for each row execute function bookings_guard_paused();

-- ─────────────── 0040_admin_notes.sql ───────────────
-- =====================================================================
-- 0040 — internal notes for the support console (slice 38, review R040)
--
-- Support across a team needs memory: "called the client on Tuesday,
-- supplier says the transfer never arrived". Notes hang on a booking, a
-- supplier or a person, are written and read by administrators only, and
-- are append-only — a note is a record of what someone knew at the time.
-- =====================================================================

create table admin_notes (
  id           uuid primary key default gen_random_uuid(),
  target_type  text not null check (target_type in ('booking', 'provider', 'profile')),
  target_id    uuid not null,
  author_id    uuid references profiles(id) on delete set null,
  body         text not null check (char_length(body) between 1 and 4000),
  created_at   timestamptz not null default now()
);

create index admin_notes_target_idx on admin_notes (target_type, target_id, created_at desc);

alter table admin_notes enable row level security;
create policy admin_notes_admin_read on admin_notes for select using (is_admin());
create policy admin_notes_admin_insert on admin_notes
  for insert with check (is_admin() and author_id = auth.uid());
-- No update or delete policy, for anyone: notes are append-only.
revoke update, delete on admin_notes from anon, authenticated;

-- ─────────────── 0041_example_profiles.sql ───────────────
-- =====================================================================
-- 0041 — example profiles (slice 39)
--
-- NGUEZA asked for dummy suppliers so the marketplace does not look empty
-- while recruitment fills it. Unlabelled, they would mislead: a client
-- could request a salão that does not exist and wait for an answer that
-- never comes. So an example profile is:
--
--   - flagged (providers.is_demo) and shown as "Perfil de exemplo";
--   - never bookable — the database refuses the request;
--   - never matched to a quote request;
--   - removable in one go (scripts/remove-example-catalogue.sql).
--
-- The catalogue itself is seed/demo/10_example_catalogue.sql.
-- =====================================================================

alter table providers add column is_demo boolean not null default false;

-- The public reads it: cards and pages label example profiles.
grant select (is_demo) on providers to anon;

create or replace function bookings_guard_demo()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'requested'
     and exists (select 1 from providers where id = new.provider_id and is_demo) then
    raise exception 'example profiles cannot be booked'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger bookings_guard_demo
  before insert on bookings
  for each row execute function bookings_guard_demo();

-- Redefined from 0030 with one line: examples never match a request.
create or replace function quote_request_open_and_matches(p_quote_request_id uuid, p_provider_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from quote_requests qr, providers p
     where qr.id = p_quote_request_id
       and p.id = p_provider_id
       and qr.status = 'open'
       and qr.expires_at > now()
       and (qr.event_date is null or qr.event_date >= (now() at time zone 'Africa/Luanda')::date)
       and p.is_published and p.verification_status = 'verified'
       and not p.is_demo                         -- 0041: an example cannot quote
       and p.location_id in (select id from location_descendants(qr.location_id))
       and (
         p.category_id in (select id from category_descendants(qr.category_id))
         or exists (
           select 1 from services sv
            where sv.provider_id = p.id and sv.is_active
              and sv.category_id in (select id from category_descendants(qr.category_id))
         )
       )
  );
$$;

-- ─────────────── 0042_legal_acceptance.sql ───────────────
-- =====================================================================
-- 0042 — legal hooks: versioned documents, recorded acceptance, and an
-- acknowledgement of every booking request (slice 41, review R066/C007)
--
-- The legal TEXT is NGUEZA's, with counsel (CLAUDE.md: never automate legal
-- text). This is the machinery any version of it needs: which version of
-- which document was in force, and who accepted which version, when, in
-- what context. A new version is a new row; nothing is ever edited, so the
-- record of what someone agreed to cannot drift.
-- =====================================================================

create table legal_documents (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('terms', 'privacy', 'cancellation')),
  version       text not null check (char_length(version) between 1 and 40),
  published_at  timestamptz not null default now(),
  url           text not null check (url like '/%'),
  unique (kind, version)
);

-- The documents in force today are the placeholders slice 15 published.
insert into legal_documents (kind, version, url) values
  ('terms',        'provisorio-2026-11', '/termos'),
  ('privacy',      'provisorio-2026-11', '/privacidade'),
  ('cancellation', 'provisorio-2026-11', '/cancelamento');

alter table legal_documents enable row level security;
create policy legal_documents_public_read on legal_documents for select using (true);
create policy legal_documents_admin_insert on legal_documents for insert with check (is_admin());
grant select on legal_documents to anon, authenticated;
revoke update, delete on legal_documents from anon, authenticated;

/** The version of each kind in force now: the latest published. */
create view legal_current as
  select distinct on (kind) id, kind, version, published_at, url
    from legal_documents
   where published_at <= now()
   order by kind, published_at desc;
grant select on legal_current to anon, authenticated;

create table legal_acceptances (
  id           uuid primary key default gen_random_uuid(),
  profile_id   uuid not null references profiles(id) on delete cascade,
  document_id  uuid not null references legal_documents(id),
  context      text not null check (context in ('signup', 'booking')),
  booking_id   uuid references bookings(id) on delete set null,
  accepted_at  timestamptz not null default now()
);

create index legal_acceptances_profile_idx on legal_acceptances (profile_id, accepted_at desc);

alter table legal_acceptances enable row level security;
create policy legal_acceptances_own_read on legal_acceptances
  for select using (profile_id = auth.uid() or is_admin());
-- A person records only their own acceptance, and only of a version that
-- is in force — not a future draft, not one already replaced.
create policy legal_acceptances_own_insert on legal_acceptances
  for insert with check (
    profile_id = auth.uid()
    and document_id in (select id from legal_current)
  );
revoke update, delete on legal_acceptances from anon, authenticated;

-- ---- the client's acknowledgement of a request -----------------------
alter table notification_outbox drop constraint notification_outbox_kind_check;
alter table notification_outbox add constraint notification_outbox_kind_check
  check (kind in (
    'booking_requested', 'booking_accepted', 'booking_awaiting_payment',
    'booking_confirmed', 'booking_confirmed_provider', 'booking_rejected',
    'booking_expired', 'booking_cancelled_client', 'booking_cancelled_provider',
    'booking_completed', 'booking_no_show',
    'provider_verified', 'provider_rejected', 'provider_suspended', 'provider_reinstated',
    'quote_request_new', 'quote_offer_received',
    'quote_offer_accepted', 'booking_payment_submitted', 'booking_released_provider',
    'booking_unavailable',
    'support_request_new',
    -- new in 0042
    'booking_requested_client'
  ));

-- Redefined from 0035 with one addition: 'booking_requested_client'.
create or replace function enqueue_booking_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking      bookings%rowtype;
  v_provider     providers%rowtype;
  v_owner_email  citext;
  v_client_email citext;
  v_kind         text;
  v_to           citext;
  v_recipient    uuid;
  v_context      jsonb;
begin
  select * into v_booking  from bookings  where id = new.booking_id;
  select * into v_provider from providers where id = v_booking.provider_id;
  select email into v_owner_email from profiles where id = v_provider.owner_id;
  if v_booking.client_id is not null then
    select email into v_client_email from profiles where id = v_booking.client_id;
  end if;

  v_context := jsonb_build_object(
    'booking_id',    v_booking.id,
    'provider_id',   v_provider.id,
    'provider_name', v_provider.name,
    'provider_slug', v_provider.slug,
    'starts_at',     v_booking.starts_at,
    'ends_at',       v_booking.ends_at,
    'from_status',   new.from_status,
    -- So a client told their date is gone can be sent straight to the
    -- same search with that date (0033).
    'category_id',   v_provider.category_id,
    'location_id',   v_provider.location_id,
    -- The terms the supplier set when asking for payment (0035), so the
    -- "aguarda o seu pagamento" email says how much and how.
    'total_minor',   v_booking.total_minor,
    'deposit_minor', v_booking.deposit_minor,
    'payment_instructions', v_booking.payment_instructions
  );

  if new.to_status = 'confirmed' then
    if v_client_email is not null then
      insert into notification_outbox
        (kind, to_email, recipient_id, context, source_table, source_id)
      values
        ('booking_confirmed', v_client_email, v_booking.client_id, v_context,
         'booking_events', new.id)
      on conflict (source_table, source_id, kind, recipient_id) do nothing;
    end if;
    if v_owner_email is not null then
      insert into notification_outbox
        (kind, to_email, recipient_id, context, source_table, source_id)
      values
        ('booking_confirmed_provider', v_owner_email, v_provider.owner_id, v_context,
         'booking_events', new.id)
      on conflict (source_table, source_id, kind, recipient_id) do nothing;
    end if;
    return null;
  end if;

  -- The client's own acknowledgement that the request went through (0042):
  -- before this, only the supplier heard about a new request.
  if new.to_status = 'requested' and v_client_email is not null then
    insert into notification_outbox
      (kind, to_email, recipient_id, context, source_table, source_id)
    values
      ('booking_requested_client', v_client_email, v_booking.client_id, v_context,
       'booking_events', new.id)
    on conflict (source_table, source_id, kind, recipient_id) do nothing;
  end if;

  -- A date the supplier had already accepted was released because the
  -- client did not proceed: the supplier needs to know it is free again.
  if new.to_status = 'expired' and new.from_status in ('accepted', 'awaiting_payment')
     and v_owner_email is not null then
    insert into notification_outbox
      (kind, to_email, recipient_id, context, source_table, source_id)
    values
      ('booking_released_provider', v_owner_email, v_provider.owner_id, v_context,
       'booking_events', new.id)
    on conflict (source_table, source_id, kind, recipient_id) do nothing;
  end if;

  case new.to_status
    when 'requested'           then v_kind := 'booking_requested';          v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    when 'accepted'             then v_kind := 'booking_accepted';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'awaiting_payment'     then v_kind := 'booking_awaiting_payment';   v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'rejected'             then v_kind := 'booking_rejected';          v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'expired'              then v_kind := 'booking_expired';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'cancelled_client'     then v_kind := 'booking_cancelled_client';  v_to := v_owner_email;  v_recipient := v_provider.owner_id;
    when 'cancelled_provider'   then v_kind := 'booking_cancelled_provider';v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'completed'            then v_kind := 'booking_completed';         v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'no_show'              then v_kind := 'booking_no_show';           v_to := v_client_email; v_recipient := v_booking.client_id;
    when 'unavailable'          then v_kind := 'booking_unavailable';       v_to := v_client_email; v_recipient := v_booking.client_id;
    else return null; -- 'blocked': the supplier's own action, nobody to tell
  end case;

  if v_to is null then
    return null; -- e.g. a manually-blocked booking has no client to notify
  end if;

  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  values (v_kind, v_to, v_recipient, v_context, 'booking_events', new.id)
  on conflict (source_table, source_id, kind, recipient_id) do nothing;

  return null;
end $$;

-- ─────────────── 0043_amenities.sql ───────────────
-- =====================================================================
-- 0043 — amenities per space (slice 45, review R001)
--
-- What Luanda clients actually filter venues on: gerador, coberto or ao
-- ar livre, estacionamento, ar condicionado. Rows, not an enum: the list
-- is managed by administrators at runtime, like categories and locations,
-- because a cleaning or transport marketplace would need different ones.
--
-- Amenities hang on a space (resources), not on the provider: a quinta's
-- jardim is "ao ar livre" and its salão is "coberto, ar condicionado".
-- =====================================================================

create table amenities (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name        text not null check (char_length(name) between 2 and 60),   -- pt-AO
  sort_order  integer not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);

create table resource_amenities (
  resource_id uuid not null references resources(id) on delete cascade,
  amenity_id  uuid not null references amenities(id) on delete restrict,
  created_at  timestamptz not null default now(),
  primary key (resource_id, amenity_id)
);

-- Search asks "which spaces have this amenity", the other way round.
create index resource_amenities_amenity_idx on resource_amenities (amenity_id, resource_id);

alter table amenities          enable row level security;
alter table resource_amenities enable row level security;

-- Anyone may read the active list (it is a filter); admins see retired ones.
create policy amenities_public_read on amenities
  for select using (is_active or is_admin());
create policy amenities_admin_write on amenities
  for all using (is_admin()) with check (is_admin());

-- A space's amenities are public exactly when the space's provider is
-- (provider_is_public, 0031), and visible to its owner and to admins.
create policy resource_amenities_read on resource_amenities
  for select using (
    exists (
      select 1 from resources r
       where r.id = resource_amenities.resource_id
         and (provider_is_public(r.provider_id) or owns_provider(r.provider_id) or is_admin())
    )
  );
-- Only the owner (or an admin) ticks and unticks; and only active amenities
-- can be ticked, so a retired one cannot creep back onto a listing.
create policy resource_amenities_owner_insert on resource_amenities
  for insert with check (
    exists (select 1 from resources r
             where r.id = resource_amenities.resource_id
               and (owns_provider(r.provider_id) or is_admin()))
    and exists (select 1 from amenities a where a.id = resource_amenities.amenity_id and a.is_active)
  );
create policy resource_amenities_owner_delete on resource_amenities
  for delete using (
    exists (select 1 from resources r
             where r.id = resource_amenities.resource_id
               and (owns_provider(r.provider_id) or is_admin()))
  );
-- Nothing to update: a row is a fact or it is absent.
revoke update on resource_amenities from anon, authenticated;
-- Visitors never write either table.
revoke insert, update, delete on amenities, resource_amenities from anon;

-- The starting list. Administrators add, rename, reorder and retire from
-- /admin/comodidades; on conflict keeps a re-run harmless.
insert into amenities (slug, name, sort_order) values
  ('gerador',           'Gerador',                    10),
  ('ar-condicionado',   'Ar condicionado',            20),
  ('coberto',           'Coberto',                    30),
  ('ao-ar-livre',       'Ao ar livre',                40),
  ('estacionamento',    'Estacionamento',             50),
  ('cozinha',           'Cozinha',                    60),
  ('catering-externo',  'Catering externo permitido', 70),
  ('som-e-luz',         'Som e luz',                  80),
  ('acessivel',         'Acesso para cadeira de rodas', 90)
on conflict (slug) do nothing;

-- ─────────────── 0044_document_checklist.sql ───────────────
-- =====================================================================
-- 0044 — the verification document checklist (slice 46, review R035)
--
-- Before this, a supplier chose a document "type" from a fixed list and
-- nobody — supplier or reviewer — could see what was still missing, and a
-- supplier could be verified, and published, with no accepted paperwork
-- at all.
--
-- 1. Document kinds become rows, each saying which supplier type needs
--    it. Which papers NGUEZA asks for is policy and changes without a
--    deploy, like categories.
-- 2. Verifying requires at least one accepted document. A structural
--    floor, not the decision: the decision stays with a person (§25).
-- =====================================================================

create table document_kinds (
  slug          text primary key check (slug ~ '^[a-z0-9]+(_[a-z0-9]+)*$'),
  name          text not null check (char_length(name) between 2 and 80),   -- pt-AO
  hint          text check (char_length(hint) <= 300),                      -- what counts
  -- Who must provide it: every supplier, only venues, only service
  -- suppliers, or nobody (optional, accepted if sent).
  required_for  text not null default 'none'
                  check (required_for in ('all', 'venue', 'service', 'none')),
  sort_order    integer not null default 0,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now()
);

alter table document_kinds enable row level security;
create policy document_kinds_read on document_kinds for select using (is_active or is_admin());
create policy document_kinds_admin_write on document_kinds
  for all using (is_admin()) with check (is_admin());
revoke insert, update, delete on document_kinds from anon;

-- The existing five keep their slugs (rows already reference them); two
-- are renamed to what Angolan paperwork is actually called, and the
-- venue-only proof of the right to use the space is new.
insert into document_kinds (slug, name, hint, required_for, sort_order) values
  ('identity', 'Documento de identificação do responsável',
   'Bilhete de identidade ou passaporte, dentro da validade, com a fotografia legível.', 'all', 10),
  ('nif', 'NIF',
   'Cartão ou declaração com o número de identificação fiscal do negócio ou do responsável.', 'all', 20),
  ('commercial_registration', 'Alvará ou certidão comercial',
   'Alvará comercial ou certidão do registo comercial em nome do negócio.', 'venue', 30),
  ('space_rights', 'Prova do direito de uso do espaço',
   'Escritura, contrato de arrendamento ou autorização do proprietário para eventos.', 'venue', 40),
  ('proof_of_address', 'Comprovativo de morada', null, 'none', 50),
  ('other', 'Outro documento', null, 'none', 90)
on conflict (slug) do nothing;

alter table provider_documents drop constraint provider_documents_kind_check;
alter table provider_documents
  add constraint provider_documents_kind_fkey
  foreign key (kind) references document_kinds (slug) on update cascade;

-- ---------------------------------------------------------------------
-- The verification guard, once more: everything 0031 allowed, plus a
-- floor under 'verified'. Reinstating a suspended supplier is exempt —
-- they were verified before, possibly before this rule existed.
-- ---------------------------------------------------------------------
create or replace function providers_guard_verification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.verification_status is not distinct from old.verification_status then
    return new;
  end if;

  if new.verification_status = 'pending' then
    new.submitted_at := now();
  end if;

  if is_admin() then
    -- Only an administrator can verify at all; this is the floor under
    -- that decision, so it lives on their path.
    if new.verification_status = 'verified'
       and old.verification_status <> 'suspended'
       and not exists (select 1 from provider_documents d
                        where d.provider_id = new.id and d.status = 'accepted') then
      raise exception 'a supplier cannot be verified without an accepted document'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  -- Re-queuing after a rejection is the supplier's to do; the decision
  -- itself stays with an administrator. Suspended stays an admin matter.
  if old.verification_status in ('unverified', 'rejected')
     and new.verification_status = 'pending'
     and owns_provider(new.id) then
    return new;
  end if;

  raise exception 'verification % -> % is an administrator''s decision',
    old.verification_status, new.verification_status
    using errcode = 'insufficient_privilege';
end $$;

-- ─────────────── 0045_cancellation_and_refunds.sql ───────────────
-- =====================================================================
-- 0045 — a supplier's cancellation, and what happened to the money
--        (slice 47, review R013)
--
-- NGUEZA never holds or moves money. When a supplier cancels a booking
-- the client paid for, the refund happens between them. Until now nothing
-- recorded either side of it: no reason for the cancellation, and the
-- `refunds` table (0008), shaped for a platform that pays out, unused.
--
-- 1. bookings.cancellation_reason — said once, in the same update that
--    cancels, never edited afterwards. Required when a supplier cancels a
--    real booking (not when they unblock their own date).
-- 2. refund_attestations — the supplier states "devolvi X Kz, por este
--    meio, com esta referência"; the client answers "recebi" or "não
--    recebi". Statements by the two parties, recorded as they made them.
--    Who was at fault and what refund was owed are NOT decided here: that
--    rule is NGUEZA's, with counsel.
-- =====================================================================

-- ---- 1. the reason ---------------------------------------------------
alter table bookings add column cancellation_reason text
  check (cancellation_reason is null or char_length(cancellation_reason) between 3 and 500);
alter table bookings add constraint bookings_reason_only_when_cancelled
  check (cancellation_reason is null or status in ('cancelled_client', 'cancelled_provider'));

-- INVOKER, so acting_as_end_user() sees the real caller (see 0033).
create or replace function bookings_guard_cancellation_reason()
returns trigger language plpgsql as $$
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;
  if new.cancellation_reason is distinct from old.cancellation_reason
     and not (new.status is distinct from old.status
              and new.status in ('cancelled_client', 'cancelled_provider')) then
    raise exception 'a cancellation reason is given when cancelling, and not edited afterwards'
      using errcode = 'insufficient_privilege';
  end if;
  if new.status = 'cancelled_provider' and old.status is distinct from 'cancelled_provider'
     and old.status <> 'blocked'
     and coalesce(btrim(new.cancellation_reason), '') = '' then
    raise exception 'a supplier cancelling a booking must say why'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger bookings_guard_cancellation_reason
  before update on bookings
  for each row execute function bookings_guard_cancellation_reason();

-- ---- 2. refund attestations -----------------------------------------
create table refund_attestations (
  id              bigint generated always as identity primary key,
  booking_id      uuid not null references bookings(id) on delete restrict,
  amount_minor    bigint not null check (amount_minor > 0),
  method          text not null check (method in ('transferencia', 'multicaixa_express', 'numerario', 'outro')),
  reference       text check (reference is null or char_length(reference) <= 120),
  sent_by         uuid not null default auth.uid() references profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  -- The client's answer, once.
  client_response text check (client_response in ('received', 'disputed')),
  client_note     text check (client_note is null or char_length(client_note) <= 1000),
  responded_at    timestamptz,
  constraint refund_attestations_response_complete
    check ((client_response is null) = (responded_at is null))
);

create index refund_attestations_booking_idx on refund_attestations (booking_id, created_at);

alter table refund_attestations enable row level security;

-- Both parties to the booking, and administrators.
create policy refund_attestations_read on refund_attestations
  for select using (
    is_admin() or exists (
      select 1 from bookings b
       where b.id = refund_attestations.booking_id
         and (b.client_id = auth.uid() or owns_provider(b.provider_id))
    )
  );
-- The supplier states a refund, on a cancelled booking of theirs, as
-- themselves, unanswered.
create policy refund_attestations_supplier_insert on refund_attestations
  for insert with check (
    sent_by = auth.uid()
    and client_response is null
    and exists (
      select 1 from bookings b
       where b.id = refund_attestations.booking_id
         and owns_provider(b.provider_id)
         and b.status in ('cancelled_client', 'cancelled_provider')
    )
  );
-- The client answers. What they may change is narrowed by the trigger.
create policy refund_attestations_client_answer on refund_attestations
  for update using (
    exists (select 1 from bookings b
             where b.id = refund_attestations.booking_id and b.client_id = auth.uid())
  ) with check (
    exists (select 1 from bookings b
             where b.id = refund_attestations.booking_id and b.client_id = auth.uid())
  );
-- A statement is a record: nobody deletes one.
revoke delete on refund_attestations from anon, authenticated;
revoke insert, update on refund_attestations from anon;

create or replace function refund_attestations_guard()
returns trigger language plpgsql as $$
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;
  if old.client_response is not null then
    raise exception 'the client has already answered this refund'
      using errcode = 'insufficient_privilege';
  end if;
  if new.booking_id   is distinct from old.booking_id
     or new.amount_minor is distinct from old.amount_minor
     or new.method       is distinct from old.method
     or new.reference    is distinct from old.reference
     or new.sent_by      is distinct from old.sent_by
     or new.created_at   is distinct from old.created_at
     or new.client_response is null then
    raise exception 'only the client''s answer may be recorded'
      using errcode = 'insufficient_privilege';
  end if;
  new.responded_at := now();
  return new;
end $$;

create trigger refund_attestations_guard
  before update on refund_attestations
  for each row execute function refund_attestations_guard();

-- ---- 3. telling the other side ---------------------------------------
alter table notification_outbox drop constraint notification_outbox_kind_check;
alter table notification_outbox add constraint notification_outbox_kind_check
  check (kind in (
    'booking_requested', 'booking_accepted', 'booking_awaiting_payment',
    'booking_confirmed', 'booking_confirmed_provider', 'booking_rejected',
    'booking_expired', 'booking_cancelled_client', 'booking_cancelled_provider',
    'booking_completed', 'booking_no_show',
    'provider_verified', 'provider_rejected', 'provider_suspended', 'provider_reinstated',
    'quote_request_new', 'quote_offer_received',
    'quote_offer_accepted', 'booking_payment_submitted', 'booking_released_provider',
    'booking_unavailable',
    'support_request_new',
    'booking_requested_client',
    -- new in 0045
    'refund_sent', 'refund_disputed'
  ));

-- SECURITY DEFINER: reads the other party's email, which neither side
-- can select, and writes the outbox, which only service_role can.
create or replace function refund_attestations_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_kind text;
begin
  if tg_op = 'INSERT' then
    v_kind := 'refund_sent';
  elsif new.client_response = 'disputed' and old.client_response is null then
    v_kind := 'refund_disputed';
  else
    return null;
  end if;

  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  select v_kind, r.email, r.id,
         jsonb_build_object(
           'booking_id', b.id, 'provider_id', p.id, 'provider_name', p.name, 'provider_slug', p.slug,
           'starts_at', b.starts_at, 'ends_at', b.ends_at,
           'amount_minor', new.amount_minor, 'method', new.method, 'reference', new.reference,
           'client_note', new.client_note),
         'refund_attestations', new.id
    from bookings b
    join providers p on p.id = b.provider_id
    join profiles r on r.id = case when v_kind = 'refund_sent' then b.client_id else p.owner_id end
   where b.id = new.booking_id and r.email is not null
  on conflict (source_table, source_id, kind, recipient_id) do nothing;
  return null;
end $$;

revoke execute on function refund_attestations_notify() from public, anon, authenticated;

create trigger refund_attestations_notify
  after insert or update of client_response on refund_attestations
  for each row execute function refund_attestations_notify();

-- ─────────────── 0046_event_planner.sql ───────────────
-- =====================================================================
-- 0046 — the event planner (slice 50)
--
-- A client plans an event in NGUEZA: what kind of event, when, for how
-- many people, with what budget, and the list of what it needs (a place,
-- food, music, photographs), each with an estimate and what it actually
-- cost. NGUEZA moves no money: "actual cost" is what the client says.
--
-- Event types, and the needs each one suggests, are rows that
-- administrators manage at runtime. This is the same rule as categories
-- (CLAUDE.md), and for the same reason: a cleaning or tutoring
-- marketplace plans different things. The starting lists are reference
-- data (seed/reference/01_event_types.sql), loaded after the taxonomy so
-- their category links resolve.
--
-- A plan is private to the person who made it. Not even an administrator
-- reads it: nothing in running the platform needs a client's budget.
-- =====================================================================

-- ---- 1. what kinds of event there are, and what each usually needs ----
create table event_types (
  id           uuid primary key default gen_random_uuid(),
  slug         text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name         text not null check (char_length(name) between 2 and 60),        -- pt-AO
  description  text check (description is null or char_length(description) <= 200),
  sort_order   integer not null default 0,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now()
);

create table event_type_needs (
  id               uuid primary key default gen_random_uuid(),
  event_type_id    uuid not null references event_types(id) on delete cascade,
  name             text not null check (char_length(name) between 2 and 80),     -- pt-AO
  -- Where to find it on NGUEZA. Optional: a wedding dress is a need, not
  -- a category we list.
  category_id      uuid references categories(id) on delete set null,
  -- The typical share of the budget, in basis points (3000 = 30 %).
  -- Integers, so a suggested estimate is integer arithmetic on cêntimos.
  budget_share_bp  integer not null default 0 check (budget_share_bp between 0 and 10000),
  -- How long before the date it should be booked.
  weeks_before     integer not null default 0 check (weeks_before between 0 and 104),
  sort_order       integer not null default 0,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  unique (event_type_id, name)
);

create index event_type_needs_type_idx on event_type_needs (event_type_id, sort_order);

-- ---- 2. a client's plan, and its lines ---------------------------------
create table event_plans (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null default auth.uid() references profiles(id) on delete cascade,
  event_type_id  uuid not null references event_types(id) on delete restrict,
  title          text not null check (char_length(btrim(title)) between 2 and 120),
  event_date     date,
  guest_count    integer check (guest_count between 1 and 100000),
  location_id    uuid references locations(id) on delete set null,
  budget_minor   bigint check (budget_minor >= 0),          -- cêntimos, never a float
  notes          text check (notes is null or char_length(notes) <= 2000),
  archived_at    timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index event_plans_owner_idx on event_plans (owner_id, event_date);

create table event_plan_items (
  id              uuid primary key default gen_random_uuid(),
  plan_id         uuid not null references event_plans(id) on delete cascade,
  name            text not null check (char_length(btrim(name)) between 2 and 80),
  category_id     uuid references categories(id) on delete set null,
  -- A personal checklist, not a governed state machine: any step to any.
  status          text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  estimate_minor  bigint check (estimate_minor >= 0),
  actual_minor    bigint check (actual_minor >= 0),
  due_date        date,
  booking_id      uuid references bookings(id) on delete set null,
  notes           text check (notes is null or char_length(notes) <= 500),
  sort_order      integer not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index event_plan_items_plan_idx on event_plan_items (plan_id, sort_order);
create index event_plan_items_booking_idx on event_plan_items (booking_id) where booking_id is not null;

create trigger event_plans_updated_at
  before update on event_plans
  for each row execute function set_updated_at();
create trigger event_plan_items_updated_at
  before update on event_plan_items
  for each row execute function set_updated_at();

-- ---- 3. guards ---------------------------------------------------------
-- INVOKER throughout: each one reads only what the caller can already see.

-- A plan keeps its owner. RLS refuses handing it to someone else; this
-- also covers a service-role connection.
create or replace function event_plans_guard()
returns trigger language plpgsql as $$
begin
  if new.owner_id is distinct from old.owner_id or new.created_at is distinct from old.created_at then
    raise exception 'a plan keeps its owner'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger event_plans_guard
  before update on event_plans
  for each row execute function event_plans_guard();

-- At most 30 active plans per person. Generous for anyone planning, and a
-- ceiling for a script.
create or replace function event_plans_cap()
returns trigger language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('event_plans:' || new.owner_id::text, 0));
  if (select count(*) from event_plans
       where owner_id = new.owner_id and archived_at is null) >= 30 then
    raise exception 'active plan limit reached'
      using errcode = 'check_violation', constraint = 'event_plans_limit';
  end if;
  return new;
end $$;

create trigger event_plans_00_cap
  before insert on event_plans
  for each row execute function event_plans_cap();

-- A line stays in its plan, links only its owner's own bookings, and a
-- plan holds at most 60 lines.
create or replace function event_plan_items_guard()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.plan_id is distinct from old.plan_id then
    raise exception 'a line stays in its plan'
      using errcode = 'insufficient_privilege';
  end if;

  if new.booking_id is not null
     and (tg_op = 'INSERT' or new.booking_id is distinct from old.booking_id) then
    if not exists (
      select 1 from bookings b
        join event_plans p on p.id = new.plan_id
       where b.id = new.booking_id and b.client_id = p.owner_id
    ) then
      raise exception 'a plan links only its owner''s own bookings'
        using errcode = 'check_violation', constraint = 'event_plan_items_own_booking';
    end if;
  end if;

  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('event_plan_items:' || new.plan_id::text, 0));
    if (select count(*) from event_plan_items where plan_id = new.plan_id) >= 60 then
      raise exception 'line limit reached for this plan'
        using errcode = 'check_violation', constraint = 'event_plan_items_limit';
    end if;
  end if;
  return new;
end $$;

create trigger event_plan_items_guard
  before insert or update on event_plan_items
  for each row execute function event_plan_items_guard();

-- ---- 4. row-level security ----------------------------------------------
alter table event_types      enable row level security;
alter table event_type_needs enable row level security;
alter table event_plans      enable row level security;
alter table event_plan_items enable row level security;

-- The lists are public while active (the "new plan" form reads them);
-- administrators see retired rows too, and are the only writers.
create policy event_types_read on event_types
  for select using (is_active or is_admin());
create policy event_types_admin_write on event_types
  for all using (is_admin()) with check (is_admin());

create policy event_type_needs_read on event_type_needs
  for select using (
    is_admin() or (
      is_active and exists (select 1 from event_types t
                             where t.id = event_type_needs.event_type_id and t.is_active)
    )
  );
create policy event_type_needs_admin_write on event_type_needs
  for all using (is_admin()) with check (is_admin());

-- A plan is its owner's, and nobody else's: no admin clause, on purpose.
create policy event_plans_owner_read on event_plans
  for select using (owner_id = auth.uid());
-- A new plan needs a type that is still offered; an old one keeps working
-- after its type is retired, hence a separate insert policy.
create policy event_plans_owner_insert on event_plans
  for insert with check (
    owner_id = auth.uid()
    and exists (select 1 from event_types t where t.id = event_plans.event_type_id and t.is_active)
  );
create policy event_plans_owner_update on event_plans
  for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());
-- Plans are archived, never deleted (no delete policy).
revoke delete on event_plans from anon, authenticated;

create policy event_plan_items_owner on event_plan_items
  for all using (
    exists (select 1 from event_plans p
             where p.id = event_plan_items.plan_id and p.owner_id = auth.uid())
  ) with check (
    exists (select 1 from event_plans p
             where p.id = event_plan_items.plan_id and p.owner_id = auth.uid())
  );

-- Visitors write nothing here, and read no plan at all.
revoke insert, update, delete on event_types, event_type_needs from anon;
revoke all on event_plans, event_plan_items from anon;

-- ─────────────── 0047_provider_column_guards.sql ───────────────
-- =====================================================================
-- 0047 — a supplier cannot rewrite how their own listing behaves
--        (slice 51, first step of the marketplace pivot)
--
-- `providers_owner_insert` and `providers_owner_update` (0011) check only
-- who owns the row, and 0012 grants UPDATE on every column. So an owner
-- could, with one PostgREST call the app never makes:
--
--   * flip `supplier_type` venue -> service, after which their bookings
--     stop blocking the calendar (`bookings_set_shape` reads this column)
--     and the same room can be confirmed twice;
--   * raise `concurrency_limit`, the ceiling the concurrency trigger
--     enforces;
--   * set or clear `is_demo`, the flag that keeps example listings
--     unbookable (0041);
--   * move a venue into a service category (or the reverse) while the
--     frozen `supplier_type` keeps the old behaviour.
--
-- Only `verification_status` had a guard. This adds the rest, before the
-- pivot gives these columns more to decide.
--
-- A trigger, not a column REVOKE: with a table-level UPDATE grant in
-- place, revoking one column is a no-op in Postgres.
--
-- INVOKER on purpose, so acting_as_end_user() sees the real caller (see
-- 0031/0033). Administrators, the service role and migrations pass.
-- =====================================================================

create or replace function providers_guard_behaviour()
returns trigger language plpgsql as $$
declare
  v_default text;
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.supplier_type is distinct from old.supplier_type
       or new.concurrency_limit is distinct from old.concurrency_limit
       or new.is_demo is distinct from old.is_demo then
      raise exception 'how a listing behaves (type, concurrency, example flag) is not the supplier''s to change'
        using errcode = 'insufficient_privilege';
    end if;
    if new.category_id is not distinct from old.category_id then
      return new;
    end if;
  else
    if new.is_demo or new.concurrency_limit <> 1 then
      raise exception 'a new listing starts as a real one, with the default concurrency'
        using errcode = 'insufficient_privilege';
    end if;
  end if;

  -- A new listing, or a change of category: the category decides the mode.
  -- Read under the caller's own RLS, so a retired category (invisible to
  -- them) is refused the same way the registration form refuses it.
  select default_supplier_type into v_default from categories where id = new.category_id;
  if v_default is null then
    raise exception 'unknown or inactive category'
      using errcode = 'check_violation', constraint = 'providers_category_active';
  end if;
  if v_default <> 'either' and v_default <> new.supplier_type then
    raise exception 'category % is for % listings, this one is a %', new.category_id, v_default, new.supplier_type
      using errcode = 'check_violation', constraint = 'providers_category_matches_mode';
  end if;
  return new;
end $$;

create trigger providers_guard_behaviour
  before insert or update on providers
  for each row execute function providers_guard_behaviour();

-- ─────────────── 0048_newsletter_sendable_private.sql ───────────────
-- =====================================================================
-- 0048 — the marketing list is not readable by visitors
--
-- `newsletter_sendable` (0009) is a plain view, so it runs with its
-- owner's rights and skips the RLS on `newsletter_subscribers`. 0012 then
-- granted SELECT on "all tables" to anon and authenticated, which
-- included this view. Anyone holding the public anon key could read the
-- email, audience and interests of every confirmed subscriber through
-- PostgREST, while the table itself returned nothing to them.
--
-- The same mistake on `provider_health` was closed in 0024 and 0031.
--
-- Both steps, so either one alone still holds:
--   * security_invoker: the view applies the caller's RLS, and
--     newsletter_subscribers has no SELECT policy for anon or for
--     non-admin users;
--   * revoke: visitors and signed-in users cannot read it at all. The
--     only reader is the sender, which runs as the service role.
--
-- tests/sql/10_catalog_rules.sql now refuses any view that anon or
-- authenticated can read unless it is security_invoker or named there as
-- public on purpose.
-- =====================================================================

alter view newsletter_sendable set (security_invoker = true);
revoke all on newsletter_sendable from anon, authenticated;

-- ─────────────── 0049_taxonomy_verticals.sql ───────────────
-- =====================================================================
-- 0049 — taxonomy for more than events (slice 52)
--
-- The pivot opens NGUEZA to every kind of service. The tree was built
-- for that (categories are rows), but four things assumed one vertical:
--
--   1. "Pickable" was `parent_id is not null`, copied in five places. With
--      more than one root that offers grouping headings and hides nothing
--      under an inactive root. -> `is_assignable` and two views,
--      `category_paths` (every effectively active node, with its root and
--      a sort path) and `assignable_categories`.
--   2. A make-up artist belongs under Eventos and under Beleza. Moving the
--      row would drop them from every Eventos search and quote (0028).
--      -> `category_links`, read by one function, `category_scope()`,
--      which search, quote matching and the supplier read policy now all
--      use.
--   3. Nothing below the app refused a root, a retired category or a
--      heading as a listing's category: 0047 checked only that the row
--      itself was visible, services had no check at all, and a client
--      could open a quote request on any id. -> guards on providers,
--      services and quote_requests, all through `assignable_categories`
--      or `category_paths`.
--   4. Switching a whole vertical on is a business decision with no
--      record. -> categories are audited.
--
-- Data written here reaches only databases that already hold the rows
-- (live). A fresh database runs migrations before seeds, so the trigger
-- in step 1 is what marks `eventos` as a heading there.
-- =====================================================================

-- ---- 1. assignable or a heading --------------------------------------
alter table categories add column is_assignable boolean not null default true;

comment on column categories.is_assignable is
  'Whether a supplier, a service or a client request may use this category. '
  'False for vertical headings such as Eventos. A root becomes a heading '
  'automatically when it gets its first child (categories_root_heading).';

-- Today: the only root with children is `eventos`.
update categories c set is_assignable = false
 where c.parent_id is null
   and exists (select 1 from categories k where k.parent_id = c.id);

-- A root that gains a child is a vertical heading from then on. Only
-- roots: an intermediate node ("Limpeza" over "Limpeza industrial") can
-- reasonably keep listings of its own, and an administrator decides that
-- on the edit form.
create or replace function categories_root_heading()
returns trigger language plpgsql as $$
begin
  if new.parent_id is not null then
    update categories set is_assignable = false
     where id = new.parent_id and parent_id is null and is_assignable;
  end if;
  return null;
end $$;

-- Only when the parent really changes. `update of parent_id` alone fires
-- whenever the column is in the SET list, and the admin edit form always
-- sends it: renaming a child would quietly undo an administrator who made
-- its root pickable on purpose.
create trigger categories_root_heading
  after insert on categories
  for each row execute function categories_root_heading();

create trigger categories_root_heading_moved
  after update of parent_id on categories
  for each row when (old.parent_id is distinct from new.parent_id)
  execute function categories_root_heading();

-- Icon keys name a drawing in app/CategoryIcon.tsx. Lower-case words and
-- hyphens only, so a key can never carry markup into the page.
alter table categories add constraint categories_icon_key
  check (icon is null or icon ~ '^[a-z][a-z0-9-]{0,39}$');

-- ---- 2. every node a visitor may see, with its vertical ---------------
-- `is_active` is checked on every step down from an active root, so a
-- leaf under a retired root is not here, even though RLS alone (which
-- looks only at the row's own flag) would show it. The explicit filter
-- also makes administrators see what visitors see.
--
-- security_invoker: the view applies the caller's RLS. A plain view runs
-- as its owner and bypasses it (0048, 0024).
create view category_paths with (security_invoker = true) as
with recursive t as (
  select c.id, c.parent_id, c.slug, c.name, c.icon,
         c.default_supplier_type, c.is_assignable, c.sort_order,
         c.id as root_id, c.slug as root_slug, c.name as root_name,
         c.sort_order as root_sort, 0 as depth,
         array[c.sort_order] as sort_path, array[c.name] as name_path,
         c.icon as resolved_icon
    from categories c
   where c.parent_id is null and c.is_active
  union all
  select c.id, c.parent_id, c.slug, c.name, c.icon,
         c.default_supplier_type, c.is_assignable, c.sort_order,
         t.root_id, t.root_slug, t.root_name, t.root_sort, t.depth + 1,
         t.sort_path || c.sort_order, t.name_path || c.name,
         coalesce(c.icon, t.resolved_icon)
    from categories c
    join t on c.parent_id = t.id
   where c.is_active and t.depth < 8       -- 0020 forbids cycles; this is a belt
)
select id, parent_id, slug, name, icon, resolved_icon, default_supplier_type,
       is_assignable, sort_order, root_id, root_slug, root_name, root_sort,
       depth, sort_path, name_path
  from t;

comment on view category_paths is
  'Every category whose whole ancestry is active, with its root (vertical), '
  'depth and a sort path. Order by root_sort, root_name, sort_path, name_path.';

create view assignable_categories with (security_invoker = true) as
  select * from category_paths where is_assignable;

comment on view assignable_categories is
  'What a supplier, a service or a request may pick. The one definition; '
  'pickers and guards read it instead of "parent_id is not null".';

revoke insert, update, delete on category_paths, assignable_categories from anon, authenticated;

-- ---- 3. cross-listing --------------------------------------------------
create table category_links (
  category_id   uuid not null references categories(id) on delete cascade,
  also_under_id uuid not null references categories(id) on delete cascade,
  created_at    timestamptz not null default now(),
  primary key (category_id, also_under_id),
  constraint category_links_not_self check (category_id <> also_under_id)
);

create index category_links_also_under_idx on category_links (also_under_id, category_id);

comment on table category_links is
  'Lists a category under a second parent as well as its own: maquilhagem '
  'stays under Eventos and also appears under Beleza. Read by category_scope().';

alter table category_links enable row level security;

-- A link is as visible as both of its ends (evaluated under the caller's
-- RLS on categories), so a retired vertical hides its links too.
create policy category_links_public_read on category_links
  for select using (
    exists (select 1 from categories c where c.id = category_links.category_id)
    and exists (select 1 from categories c where c.id = category_links.also_under_id)
  );

create policy category_links_admin_write on category_links
  for all using (is_admin()) with check (is_admin());

revoke insert, update, delete on category_links from anon;

-- A link that adds nothing, or that would put a category under its own
-- subtree. Both would duplicate results; the second reads as a loop.
create or replace function category_links_guard()
returns trigger language plpgsql as $$
begin
  if new.also_under_id in (select id from category_descendants(new.category_id))
     or new.category_id in (select id from category_descendants(new.also_under_id)) then
    raise exception 'category % is already in the tree of %', new.category_id, new.also_under_id
      using errcode = 'check_violation', constraint = 'category_links_redundant';
  end if;
  return new;
end $$;

create trigger category_links_guard
  before insert or update on category_links
  for each row execute function category_links_guard();

-- ---- 4. what a category covers: its subtree, plus what is linked in ---
-- `category_descendants` stays parent-only: the 0020 cycle guard depends
-- on that meaning. This is the one definition of "everything a search,
-- a quote request or a supply count on X should include".
--
-- UNION, not UNION ALL: it stops on any loop the links might form, the
-- hang 0020 was written about. Active nodes only, so SECURITY DEFINER
-- callers (quote matching) and RLS callers (search) agree.
create or replace function category_scope(root uuid)
returns table (id uuid) language sql stable rows 50 as $$
  with recursive tree(id) as (
    select c.id from categories c where c.id = root and c.is_active
    union
    select e.child_id
      from tree t
      join (
        select c.parent_id, c.id as child_id
          from categories c
         where c.is_active and c.parent_id is not null
        union all
        select l.also_under_id, l.category_id
          from category_links l
          join categories c on c.id = l.category_id and c.is_active
      ) e on e.parent_id = t.id
  )
  select id from tree;
$$;

comment on function category_scope(uuid) is
  'The category, its active descendants, and every active category linked '
  'under any of them (category_links), followed transitively.';

-- The icon a category shows: its own, or its nearest ancestor's. Parent
-- links only: a cross-listed leaf keeps the look of its home vertical.
create or replace function category_icon(p_id uuid)
returns text language sql stable as $$
  with recursive up as (
    select c.id, c.parent_id, c.icon, 0 as d from categories c where c.id = p_id
    union all
    select c.id, c.parent_id, c.icon, up.d + 1
      from categories c join up on c.id = up.parent_id
     where up.d < 8
  )
  select icon from up where icon is not null order by d limit 1;
$$;

-- ---- 5. matching reads the scope ---------------------------------------
-- Redefined from 0041 (keeps `not p.is_demo`); only the two category
-- lines change.
create or replace function quote_request_open_and_matches(p_quote_request_id uuid, p_provider_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from quote_requests qr, providers p
     where qr.id = p_quote_request_id
       and p.id = p_provider_id
       and qr.status = 'open'
       and qr.expires_at > now()
       and (qr.event_date is null or qr.event_date >= (now() at time zone 'Africa/Luanda')::date)
       and p.is_published and p.verification_status = 'verified'
       and not p.is_demo
       and p.location_id in (select id from location_descendants(qr.location_id))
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

-- Redefined from 0028; only the two category lines change.
drop policy quote_requests_matching_supplier_read on quote_requests;

create policy quote_requests_matching_supplier_read on quote_requests
  for select using (
    has_offered_on_quote_request(id)
    or (
      status = 'open'
      and exists (
        select 1 from providers p
         where p.owner_id = auth.uid()
           and p.is_published and p.verification_status = 'verified'
           and p.location_id in (select id from location_descendants(quote_requests.location_id))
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

-- Redefined from 0028: the scope, and examples are never told about a
-- request (0041 already keeps them from answering one).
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
    and p.location_id in (select id from location_descendants(new.location_id))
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

-- ---- 6. guards: only an assignable category -----------------------------
-- Redefined from 0047. One change: a new listing, or a change of
-- category, must name an assignable category (not a heading, not under a
-- retired vertical), read under the caller's RLS. The error keeps 0047's
-- name, so lib/onboarding.ts maps it as before.
create or replace function providers_guard_behaviour()
returns trigger language plpgsql as $$
declare
  v_default text;
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.supplier_type is distinct from old.supplier_type
       or new.concurrency_limit is distinct from old.concurrency_limit
       or new.is_demo is distinct from old.is_demo then
      raise exception 'how a listing behaves (type, concurrency, example flag) is not the supplier''s to change'
        using errcode = 'insufficient_privilege';
    end if;
    if new.category_id is not distinct from old.category_id then
      return new;
    end if;
  else
    if new.is_demo or new.concurrency_limit <> 1 then
      raise exception 'a new listing starts as a real one, with the default concurrency'
        using errcode = 'insufficient_privilege';
    end if;
  end if;

  select default_supplier_type into v_default
    from assignable_categories where id = new.category_id;
  if v_default is null then
    raise exception 'category % cannot be chosen (unknown, retired, or a heading)', new.category_id
      using errcode = 'check_violation', constraint = 'providers_category_active';
  end if;
  if v_default <> 'either' and v_default <> new.supplier_type then
    raise exception 'category % is for % listings, this one is a %', new.category_id, v_default, new.supplier_type
      using errcode = 'check_violation', constraint = 'providers_category_matches_mode';
  end if;
  return new;
end $$;

-- Services had no category check at all: an owner could file one under a
-- retired vertical and have it surface the day the vertical opened. An
-- unchanged category passes, so a service whose category was retired
-- later can still be edited.
create or replace function services_guard_category()
returns trigger language plpgsql as $$
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.category_id is not distinct from old.category_id then
    return new;
  end if;
  if not exists (select 1 from assignable_categories where id = new.category_id) then
    raise exception 'category % cannot be chosen for a service', new.category_id
      using errcode = 'check_violation', constraint = 'services_category_active';
  end if;
  return new;
end $$;

create trigger services_guard_category
  before insert or update of category_id on services
  for each row execute function services_guard_category();

-- A request may name any category a visitor can see, a vertical
-- included ("anything in Casa e Reparações"), but not a retired one.
-- category_id is frozen after insert (0027), so insert is enough.
create or replace function quote_requests_guard_category()
returns trigger language plpgsql as $$
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;
  if not exists (select 1 from category_paths where id = new.category_id) then
    raise exception 'category % is not open for requests', new.category_id
      using errcode = 'check_violation', constraint = 'quote_requests_category_active';
  end if;
  return new;
end $$;

create trigger quote_requests_guard_category
  before insert on quote_requests
  for each row execute function quote_requests_guard_category();

-- ---- 7. switching a vertical on is recorded ----------------------------
alter table audit_log drop constraint audit_log_target_type_check;
alter table audit_log add constraint audit_log_target_type_check
  check (target_type in ('provider', 'document', 'profile', 'service', 'report', 'payment', 'switch', 'category'));

create trigger categories_audit
  after update on categories
  for each row execute function audit_changes('category', 'is_active', 'is_assignable', 'parent_id',
                                              'default_supplier_type', 'slug', 'name');

-- A category created active is opened at the moment it is created, and a
-- link changes what a vertical covers. audit_changes() compares OLD with
-- NEW, so creation and links need their own rows.
create or replace function audit_category_created()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into audit_log (actor_id, target_type, target_id, before, after)
  values (auth.uid(), 'category', new.id, '{}'::jsonb,
          jsonb_build_object('created', true, 'is_active', new.is_active, 'is_assignable', new.is_assignable,
                             'parent_id', new.parent_id, 'slug', new.slug, 'name', new.name));
  return null;
end $$;

create trigger categories_audit_created
  after insert on categories
  for each row execute function audit_category_created();

create or replace function audit_category_link()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into audit_log (actor_id, target_type, target_id, before, after)
    values (auth.uid(), 'category', new.category_id, '{}'::jsonb,
            jsonb_build_object('also_under_id', new.also_under_id));
  else
    insert into audit_log (actor_id, target_type, target_id, before, after)
    values (auth.uid(), 'category', old.category_id,
            jsonb_build_object('also_under_id', old.also_under_id), '{}'::jsonb);
  end if;
  return null;
end $$;

create trigger category_links_audit
  after insert or delete on category_links
  for each row execute function audit_category_link();

-- Trigger functions only; nobody calls them directly.
revoke execute on function audit_category_created(), audit_category_link() from public, anon, authenticated;

-- ─────────────── 0050_price_units.sql ───────────────
-- =====================================================================
-- 0050 — price units are rows (slice 53)
--
-- What a price is "per" was a CHECK on services.price_unit (0004) with
-- four values, event / hour / day / person, and three copies of their
-- Portuguese labels in the app. A plumber's visita, a tutor's aula, a
-- cleaner's m², a driver's km are not among them, and adding one meant
-- a deploy. Now:
--
--   * price_units: one row per unit, with its singular and plural label
--     (pt-AO) and whether it counts people (the planner multiplies a
--     per-person price by the guest count).
--   * services.price_unit references it. The slugs are unchanged, so every
--     existing service, cursor and test keeps working.
--   * a supplier may pick only an active unit. A unit retired later stays
--     on the services that use it, and its label stays readable.
--
-- The rows are inserted here, not in seed/reference: the foreign key
-- needs them to exist before it can be added, on live and on a fresh
-- database alike. Units beyond the original four start retired; an
-- administrator switches each on at /admin/unidades with its vertical.
-- =====================================================================

create table price_units (
  slug          text primary key check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 40),
  label         text not null check (char_length(label) between 1 and 40),    -- "evento", "m²"
  plural        text not null check (char_length(plural) between 1 and 40),   -- "eventos"
  counts_people boolean not null default false,
  sort_order    integer not null default 0,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now()
);

comment on table price_units is
  'What a service price is per (evento, hora, m²…). Rows managed by administrators; '
  'services.price_unit references the slug. Labels are pt-AO, singular and plural.';
comment on column price_units.counts_people is
  'A price per person: the planner multiplies it by the guest count.';

insert into price_units (slug, label, plural, counts_people, sort_order, is_active) values
  ('event',   'evento',  'eventos',  false, 10, true),
  ('day',     'dia',     'dias',     false, 20, true),
  ('hour',    'hora',    'horas',    false, 30, true),
  ('person',  'pessoa',  'pessoas',  true,  40, true),
  ('servico', 'serviço', 'serviços', false, 50, false),
  ('visita',  'visita',  'visitas',  false, 60, false),
  ('aula',    'aula',    'aulas',    false, 70, false),
  ('noite',   'noite',   'noites',   false, 80, false),
  ('mes',     'mês',     'meses',    false, 90, false),
  ('m2',      'm²',      'm²',       false, 100, false),
  ('km',      'km',      'km',       false, 110, false),
  ('unidade', 'unidade', 'unidades', false, 120, false),
  ('kg',      'kg',      'kg',       false, 130, false),
  ('litro',   'litro',   'litros',   false, 140, false),
  ('caixa',   'caixa',   'caixas',   false, 150, false)
on conflict (slug) do nothing;

alter table price_units enable row level security;

-- Every row is readable, retired ones included: a label is public, and a
-- service priced in a retired unit must still say what it is per. (The
-- categories policy hides retired rows, and every public page that
-- joined them lost the listing; slice 52.) Pickers filter is_active.
create policy price_units_public_read on price_units
  for select using (true);
create policy price_units_admin_write on price_units
  for all using (is_admin()) with check (is_admin());

revoke insert, update, delete on price_units from anon;

-- ---- services.price_unit: from a CHECK to a reference --------------------
-- Every existing value is one of the four rows above (the CHECK held them
-- to that), so the key validates against live data as it is.
alter table services drop constraint services_price_unit_check;
alter table services add constraint services_price_unit_fkey
  foreign key (price_unit) references price_units (slug) on update cascade;

-- A supplier picks an active unit. An unchanged unit passes, so a service
-- priced in a unit retired later can still be edited. Administrators, the
-- service role and migrations pass (acting_as_end_user, 0031).
create or replace function services_guard_price_unit()
returns trigger language plpgsql as $$
begin
  if not acting_as_end_user() then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.price_unit is not distinct from old.price_unit then
    return new;
  end if;
  -- A unit that is not a row at all is refused for every person, admins
  -- included, with the same error the app already explains; the foreign
  -- key would otherwise answer an administrator with a bare 23503.
  if not exists (select 1 from price_units where slug = new.price_unit) then
    raise exception 'price unit % does not exist', new.price_unit
      using errcode = 'check_violation', constraint = 'services_price_unit_active';
  end if;
  if is_admin() then
    return new;
  end if;
  if not exists (select 1 from price_units where slug = new.price_unit and is_active) then
    raise exception 'price unit % is not offered', new.price_unit
      using errcode = 'check_violation', constraint = 'services_price_unit_active';
  end if;
  return new;
end $$;

create trigger services_guard_price_unit
  before insert or update of price_unit on services
  for each row execute function services_guard_price_unit();

-- ---- what a price is per is part of the price -----------------------------
-- "180 000 Kz por evento" changed to "por pessoa" is a 200x price for a
-- 200-guest party, yet services_audit (0018) watched only the amount and
-- the mode. Recreated with price_unit.
drop trigger services_audit on services;
create trigger services_audit
  after update on services
  for each row execute function audit_changes('service', 'price_mode', 'price_minor', 'price_max_minor',
                                              'price_unit', 'is_active');

-- ─────────────── 0051_service_areas_address_privacy.sql ───────────────
-- =====================================================================
-- 0051 — where a supplier works, and whose street is shown (slice 55)
--
-- 1. Service areas. A supplier was a single point (providers.location_id).
--    A plumber in Viana works in Cacuaco and Belas too; a DJ goes anywhere
--    in Luanda. provider_service_areas lists the areas served, and one
--    function, provider_serves_zone(), decides "is this supplier in or
--    working in this zone" for search, quote matching (function, policy
--    and notification) alike. Changing one without the others would have
--    them disagree about who serves where.
--
-- 2. Address privacy. The street, latitude and longitude of every
--    published supplier were readable by anyone: by visitors through the
--    0031 column grant, and by every signed-in user through the
--    table-wide SELECT. A home-based plumber or make-up artist would
--    publish their home. providers.address_visibility says who may see it:
--
--      public         premises open to the public (every venue so far)
--      after_booking  the client of an accepted booking, and nobody else
--      area_only      never shown; the profile names the areas served
--
--    provider_address() returns the street to whoever the setting allows,
--    plus the owner and administrators.
--
-- Expand, then contract. Everything here is additive: the build live is
-- running today keeps working with it, so a person applies it BEFORE the
-- slice-55 build deploys (that build calls provider_address()). 0052 then
-- closes the three columns to anon and authenticated, AFTER the deploy;
-- the old build reads them directly and breaks once 0052 is in.
-- =====================================================================

-- ---- 1. service areas --------------------------------------------------
create table provider_service_areas (
  provider_id uuid not null references providers(id) on delete cascade,
  location_id uuid not null references locations(id) on delete restrict,
  created_at  timestamptz not null default now(),
  primary key (provider_id, location_id)
);

-- Matching asks "who serves this zone", the other way round.
create index provider_service_areas_location_idx on provider_service_areas (location_id, provider_id);

comment on table provider_service_areas is
  'Areas a supplier works in, besides where it is (providers.location_id). '
  'Read by provider_serves_zone() for search and quote matching.';

alter table provider_service_areas enable row level security;

-- Public exactly when the supplier is (provider_is_public, 0031), and to
-- its owner and administrators.
create policy provider_service_areas_read on provider_service_areas
  for select using (
    provider_is_public(provider_id) or owns_provider(provider_id) or is_admin()
  );
create policy provider_service_areas_owner_write on provider_service_areas
  for all using (owns_provider(provider_id) or is_admin())
  with check (owns_provider(provider_id) or is_admin());

revoke insert, update, delete on provider_service_areas from anon;

-- A location and every location above it, itself first. The walk up the
-- tree that location_descendants (0003) walks down.
create or replace function location_ancestors(node uuid)
returns table (id uuid) language sql stable rows 5 as $$
  with recursive up as (
    select l.id, l.parent_id, 0 as d from locations l where l.id = node
    union all
    select l.id, l.parent_id, up.d + 1 from locations l join up on l.id = up.parent_id
     where up.d < 10                       -- 0020 forbids cycles; this is a belt
  )
  select id from up;
$$;

-- Is this supplier located in, or working in, this zone? A zone and an
-- area match when either contains the other: a supplier serving "Luanda"
-- matches a search for Talatona (the area is an ancestor of the zone), and
-- one serving Talatona matches a search for Luanda (a descendant). INVOKER,
-- so a visitor reads only public suppliers' areas and the DEFINER matching
-- functions read all of them.
--
-- For one supplier at a time: the quote function and the read policy.
-- Search and the fan-out, which look at every supplier, write the same
-- rule as a set (one pass, provider_service_areas_location_idx) instead
-- of calling this once per row.
create or replace function provider_serves_zone(p_provider_id uuid, p_location_id uuid, p_zone uuid)
returns boolean language sql stable as $$
  select p_zone is null
      or p_location_id in (select id from location_descendants(p_zone))
      or exists (
           select 1 from provider_service_areas a
            where a.provider_id = p_provider_id
              and (a.location_id in (select id from location_descendants(p_zone))
                   or a.location_id in (select id from location_ancestors(p_zone))));
$$;

-- Redefined from 0049 (scope and is_demo kept); only the location line changes.
create or replace function quote_request_open_and_matches(p_quote_request_id uuid, p_provider_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from quote_requests qr, providers p
     where qr.id = p_quote_request_id
       and p.id = p_provider_id
       and qr.status = 'open'
       and qr.expires_at > now()
       and (qr.event_date is null or qr.event_date >= (now() at time zone 'Africa/Luanda')::date)
       and p.is_published and p.verification_status = 'verified'
       and not p.is_demo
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

-- Redefined from 0049; only the location line changes.
drop policy quote_requests_matching_supplier_read on quote_requests;

create policy quote_requests_matching_supplier_read on quote_requests
  for select using (
    has_offered_on_quote_request(id)
    or (
      status = 'open'
      and exists (
        select 1 from providers p
         where p.owner_id = auth.uid()
           and p.is_published and p.verification_status = 'verified'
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

-- Redefined from 0049; only the location line changes.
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

-- ---- 2. who sees the street -------------------------------------------
alter table providers add column address_visibility text not null default 'public'
  check (address_visibility in ('public', 'after_booking', 'area_only'));

-- Existing rows get the rule new registrations get (lib/onboarding.ts):
-- premises (a venue) public, anyone else after_booking. A DJ or make-up
-- artist registered before this slice typed their home into the address
-- field; it stops being published the moment this applies.
update providers set address_visibility = 'after_booking' where supplier_type <> 'venue';

comment on column providers.address_visibility is
  'public: premises open to the public. after_booking: shown to the client of an '
  'accepted booking. area_only: never shown; the profile names the areas served. '
  'The street is read only through provider_address().';

grant select (address_visibility) on providers to anon;

-- The street of one supplier, to whoever may see it; no row otherwise.
-- "Accepted" means the supplier said yes and the booking still stands:
-- accepted, awaiting payment, confirmed or completed.
create or replace function provider_address(p_provider_id uuid)
returns table (address_line text, lat numeric, lng numeric)
language sql stable security definer set search_path = public as $$
  select p.address_line, p.lat, p.lng
    from providers p
   where p.id = p_provider_id
     and (
       is_admin()
       or p.owner_id = auth.uid()
       or (p.address_visibility = 'public' and provider_is_public(p.id))
       or (p.address_visibility = 'after_booking'
           and auth.uid() is not null
           and exists (select 1 from bookings b
                        where b.provider_id = p.id and b.client_id = auth.uid()
                          and b.status in ('accepted', 'awaiting_payment', 'confirmed', 'completed')))
     );
$$;

comment on function provider_address(uuid) is
  'A supplier''s street and coordinates, by providers.address_visibility, plus '
  'the owner and administrators. After 0052, the only way anon and authenticated read them.';

-- ─────────────── 0052_close_address_columns.sql ───────────────
-- =====================================================================
-- 0052 — the street is read only through provider_address() (slice 55)
--
-- Apply AFTER the slice-55 build is deployed. That build reads the street
-- through provider_address() (0051); the build before it selects
-- providers.address_line / lat / lng (and `p.*`) directly, and would fail
-- on every supplier page, booking, painel and admin review once this is
-- in. So: 0051, deploy, then this. Rolling the deploy back afterwards
-- needs this undone first (see docs/runbooks.md).
--
-- Before this, the street, latitude and longitude of every published
-- supplier were readable by anyone: by visitors through the 0031 column
-- grant, and by every signed-in user through the table-wide SELECT, so
-- any account could list every supplier's street through PostgREST.
--
-- A column revoke under a table-level grant is a no-op in Postgres, so
-- authenticated loses the table-level SELECT and gets every other column
-- back by name. tests/sql/13_service_areas.sql fails if a column added to
-- providers later is left out of this grant.
-- =====================================================================

revoke select (address_line, lat, lng) on providers from anon;

revoke select on providers from authenticated;
grant select (
  id, owner_id, supplier_type, concurrency_limit, slug, name, description,
  category_id, location_id, phone, whatsapp, email, website, social,
  verification_status, verified_at, verified_by, rejection_reason,
  years_active_declared, is_published, published_at, created_at, updated_at,
  submitted_at, is_demo, address_visibility
) on providers to authenticated;

-- ─────────────── 0053_fulfilment_model.sql ───────────────
-- =====================================================================
-- 0053 — each offering decides how it is booked (slice 56)
--
-- Until now the SUPPLIER decided: providers.supplier_type 'venue' meant
-- every booking takes the whole date of a space (the exclusion constraint
-- bookings_no_double_booking), 'service' meant time windows that may
-- overlap up to providers.concurrency_limit (bookings_enforce_concurrency).
-- A salão that also sells photography, a cleaner with two teams, a tutor,
-- a plumber who quotes first: one switch per supplier cannot say that.
--
-- services.fulfilment_model now says it per offering:
--
--   exclusive_slot  the whole slot of a space; the exclusion constraint
--   capacity_slot   time windows, at most N at once. With its own
--                   services.concurrency_limit it is a pool of its own;
--                   without one it shares the supplier's limit with the
--                   supplier's other such offerings
--   on_request      agreed case by case (quotes); a booking on it holds
--                   nothing and counts against no capacity
--
-- What does not change:
--   * a booking with no service (every booking the app makes today, every
--     'blocked' date, every test fixture) behaves exactly as before: the
--     supplier's type decides. tests/sql/01_constraint.sql and
--     tests/concurrency.sh are unchanged and must stay green;
--   * providers.supplier_type stays, frozen for suppliers (0047), as the
--     fallback and for the readers that still use it;
--   * existing services take their supplier's behaviour (venue ->
--     exclusive_slot, service -> capacity_slot), so no live booking changes
--     shape. Re-categorising a service is a decision for an administrator,
--     not for this migration (scripts/audit-provider-columns.sql §4).
--
-- Order (the plan's rule: backfill BEFORE the booking triggers switch):
--   1. columns, nullable; 2. backfill; 3. NOT NULL; 4. default and guard
--   triggers on services; 5. the resolver; 6. the booking triggers.
--
-- Expand-only: the build running today never sends a service_id and never
-- writes these columns, so it keeps working with this applied. A person
-- applies it to live (CLAUDE.md), before the slice-56 build deploys.
-- =====================================================================

set local lock_timeout = '5s';

-- ---- 1-3. the columns, backfilled from the supplier ----------------------
alter table services
  add column fulfilment_model text
    check (fulfilment_model in ('exclusive_slot', 'capacity_slot', 'on_request')),
  add column concurrency_limit integer check (concurrency_limit >= 1);

comment on column services.fulfilment_model is
  'How a booking of this offering behaves. exclusive_slot: the whole slot of a space '
  '(bookings_no_double_booking). capacity_slot: overlapping windows up to the capacity. '
  'on_request: agreed case by case; holds nothing. Set by an administrator.';
comment on column services.concurrency_limit is
  'capacity_slot only: bookings of this offering at once, as a pool of its own. Null: it '
  'shares the supplier''s concurrency_limit with the supplier''s other offerings without one.';

-- Not an edit by anyone: keep each service's real updated_at.
alter table services disable trigger services_updated_at;
update services s
   set fulfilment_model = case p.supplier_type when 'venue' then 'exclusive_slot' else 'capacity_slot' end
  from providers p
 where p.id = s.provider_id and s.fulfilment_model is null;
alter table services enable trigger services_updated_at;

alter table services alter column fulfilment_model set not null;

-- ---- 4. who sets them ----------------------------------------------------
-- A new service takes its supplier's behaviour unless the writer says
-- otherwise: the app, the seeds and today's build insert without the
-- column. Named to sort first among the BEFORE triggers on services.
create or replace function services_00_set_fulfilment()
returns trigger language plpgsql as $$
begin
  if new.fulfilment_model is null then
    select case p.supplier_type when 'venue' then 'exclusive_slot' else 'capacity_slot' end
      into new.fulfilment_model
      from providers p where p.id = new.provider_id;
  end if;
  return new;
end $$;

create trigger services_00_set_fulfilment
  before insert on services
  for each row execute function services_00_set_fulfilment();

-- How an offering is booked is not the supplier's to change: a service set
-- to on_request, or to 999 at once, would escape the double-booking rules,
-- the same hole 0047 closed on providers. A trigger, not a column REVOKE:
-- under the table-level grant a column revoke is a no-op.
create or replace function services_guard_fulfilment()
returns trigger language plpgsql as $$
declare
  v_default text;
begin
  if not acting_as_end_user() then
    return new;
  end if;
  -- Even an administrator cannot change how an offering is booked while
  -- bookings of it are open: they were made under the old rule, and the
  -- capacity check would judge them by the new one (a capacity booking
  -- whose offering became "whole date" holds no space and would escape
  -- every limit). Retire the offering and create another instead.
  if tg_op = 'UPDATE' and new.fulfilment_model is distinct from old.fulfilment_model
     and exists (select 1 from bookings b
                  where b.service_id = new.id
                    and b.status in ('requested', 'accepted', 'awaiting_payment', 'confirmed', 'blocked')
                    and b.ends_at > now()) then
    raise exception 'offering % has open bookings; its booking model cannot change', new.id
      using errcode = 'check_violation', constraint = 'services_fulfilment_in_use';
  end if;
  if is_admin() then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.fulfilment_model is distinct from old.fulfilment_model
       or new.concurrency_limit is distinct from old.concurrency_limit then
      raise exception 'how an offering is booked is not the supplier''s to change'
        using errcode = 'insufficient_privilege';
    end if;
    -- Moving an offering to another business the same person owns would
    -- carry its model there: a time-slot service on a venue lets clients
    -- book the salão without taking the space.
    if new.provider_id is distinct from old.provider_id then
      raise exception 'an offering stays with the business it was created for'
        using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;
  select case p.supplier_type when 'venue' then 'exclusive_slot' else 'capacity_slot' end
    into v_default from providers p where p.id = new.provider_id;
  if new.fulfilment_model is distinct from v_default or new.concurrency_limit is not null then
    raise exception 'a new offering starts with its supplier''s booking behaviour'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger services_guard_fulfilment
  before insert or update on services
  for each row execute function services_guard_fulfilment();

-- Recorded, like the price (0050): it decides whether a date is taken.
drop trigger services_audit on services;
create trigger services_audit
  after update on services
  for each row execute function audit_changes('service', 'price_mode', 'price_minor', 'price_max_minor',
                                              'price_unit', 'is_active', 'fulfilment_model',
                                              'concurrency_limit');

-- ---- 5. one resolver for both booking triggers -----------------------------
-- How a booking of this provider (and offering, if named) behaves, and its
-- capacity. Both triggers call it, so they cannot disagree (0031 kept two
-- copies "belt and braces"; this is one source instead).
--
-- SECURITY DEFINER: a client's RLS must not hide an inactive service or a
-- row of another supplier and make the booking fall back silently. Not
-- callable by visitors (tests/sql/06_function_grants.sql); signed-in users
-- need it because the shape trigger runs as them.
create or replace function booking_fulfilment(p_provider uuid, p_service uuid,
                                              out model text, out capacity integer)
language plpgsql stable security definer set search_path = public as $$
begin
  if p_service is null then
    select case p.supplier_type when 'venue' then 'exclusive_slot' else 'capacity_slot' end,
           p.concurrency_limit
      into model, capacity
      from providers p where p.id = p_provider;
    return;
  end if;
  select s.fulfilment_model, coalesce(s.concurrency_limit, p.concurrency_limit)
    into model, capacity
    from services s join providers p on p.id = s.provider_id
   where s.id = p_service and s.provider_id = p_provider;
  if not found then
    raise exception 'service % does not belong to provider %', p_service, p_provider
      using errcode = 'check_violation', constraint = 'bookings_service_provider';
  end if;
end $$;

revoke all on function booking_fulfilment(uuid, uuid) from public, anon;
grant execute on function booking_fulfilment(uuid, uuid) to authenticated, service_role;

-- ---- 6. the booking triggers read it -------------------------------------
-- Redefined from 0006. Same trigger (bookings_00_set_shape, first in line),
-- same errors, now each with a constraint name the app maps.
--
-- On an UPDATE that keeps the provider, the offering and the space, the
-- shape stays as it was: an administrator changing a service's model later
-- must not re-shape bookings already made (a held date that stops blocking,
-- or a sweep that fails on a booking that no longer "fits").
create or replace function bookings_set_shape()
returns trigger language plpgsql as $$
declare
  v_model text;
  v_resource_provider uuid;
begin
  if tg_op = 'UPDATE'
     and new.provider_id is not distinct from old.provider_id
     and new.service_id is not distinct from old.service_id
     and new.resource_id is not distinct from old.resource_id then
    new.blocks_calendar := old.blocks_calendar;
    return new;
  end if;

  if not exists (select 1 from providers where id = new.provider_id) then
    raise exception 'unknown provider %', new.provider_id using errcode = 'foreign_key_violation';
  end if;

  select model into v_model from booking_fulfilment(new.provider_id, new.service_id);
  new.blocks_calendar := (v_model = 'exclusive_slot');

  -- A client names an offering the supplier still sells. Read under the
  -- client's RLS, which shows only active services of public suppliers.
  if tg_op = 'INSERT' and new.service_id is not null and acting_as_end_user() and not is_admin()
     and not exists (select 1 from services where id = new.service_id and is_active) then
    raise exception 'service % is not offered', new.service_id
      using errcode = 'check_violation', constraint = 'bookings_service_inactive';
  end if;

  if new.blocks_calendar and new.resource_id is null then
    raise exception 'a booking of the whole date needs a space (provider %)', new.provider_id
      using errcode = 'check_violation', constraint = 'bookings_resource_required';
  end if;

  if not new.blocks_calendar and new.resource_id is not null then
    raise exception 'only a booking of the whole date takes a space (provider %)', new.provider_id
      using errcode = 'check_violation', constraint = 'bookings_resource_forbidden';
  end if;

  if new.resource_id is not null then
    select provider_id into v_resource_provider from resources where id = new.resource_id;
    if v_resource_provider is distinct from new.provider_id then
      raise exception 'resource % does not belong to provider %', new.resource_id, new.provider_id
        using errcode = 'check_violation', constraint = 'bookings_resource_provider';
    end if;
  end if;

  return new;
end $$;

-- Redefined from 0031. Now SECURITY DEFINER: the count must see every
-- booking, whoever is writing (today only suppliers and administrators
-- write an occupying status, so RLS happened to show them all; a later
-- definer path for clients would not have).
--
-- capacity_slot only, in two kinds of pool, each counted symmetrically
-- (every member counts exactly the other members of its own pool):
--
--   * an offering with its own concurrency_limit ("três equipas") is a
--     pool of its own;
--   * everything else, bookings with no service and capacity offerings
--     without a limit of their own, shares the supplier's pool, at the
--     supplier's concurrency_limit. A one-person DJ with two services
--     still does one booking at a time.
--
-- Whole-date bookings (blocks_calendar) and on_request offerings are in no
-- pool. The advisory lock stays per supplier, as tests/concurrency.sh
-- measures.
--
-- Checked when a booking starts to hold (enters an occupying status) or
-- moves (new window, service or supplier). A booking that already holds is
-- not re-judged by a later, unrelated update (a proof of payment, a
-- confirmation), nor by a limit an administrator lowered afterwards.
create or replace function bookings_enforce_concurrency()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_model text;
  v_limit integer;
  v_count integer;
  v_own   uuid;                         -- the offering, when it is a pool of its own
begin
  if not (new.status = any (booking_occupying_statuses())) then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and old.status = any (booking_occupying_statuses())
     and new.starts_at = old.starts_at and new.ends_at = old.ends_at
     and new.provider_id = old.provider_id
     and new.service_id is not distinct from old.service_id
     and new.resource_id is not distinct from old.resource_id
     and new.blocks_calendar = old.blocks_calendar then
    return new;                         -- already holds its place, the same way
  end if;
  if new.blocks_calendar then
    return new;                         -- whole date: the exclusion constraint decides
  end if;

  select model, capacity into v_model, v_limit from booking_fulfilment(new.provider_id, new.service_id);
  if v_model <> 'capacity_slot' then
    return new;                         -- on_request: holds nothing
  end if;
  if new.service_id is not null then
    select s.id into v_own from services s where s.id = new.service_id and s.concurrency_limit is not null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(new.provider_id::text, 0));

  select count(*) into v_count
    from bookings b
   where b.provider_id = new.provider_id
     and b.id <> new.id
     and not b.blocks_calendar
     and b.status = any (booking_occupying_statuses())
     and tstzrange(b.starts_at, b.ends_at) && tstzrange(new.starts_at, new.ends_at)
     and case
           when v_own is not null then b.service_id = v_own
           else b.service_id is null
                or exists (select 1 from services s
                            where s.id = b.service_id and s.fulfilment_model = 'capacity_slot'
                              and s.concurrency_limit is null)
         end;

  if v_count >= v_limit then
    raise exception 'at capacity (% at once) for that window', v_limit
      using errcode = '23P01', constraint = 'bookings_service_capacity';
  end if;

  return new;
end $$;

-- Redefined from 0033 with a constraint name, so "that space is held"
-- and "that time is full" read differently to the person who hit them.
create or replace function bookings_guard_held_date()
returns trigger language plpgsql as $$
begin
  if new.status = 'accepted' and old.status = 'requested'
     and new.resource_id is not null
     and not resource_is_free(new.resource_id, new.starts_at, new.ends_at) then
    raise exception 'that date is already held for this space'
      using errcode = 'exclusion_violation', constraint = 'bookings_held_date';
  end if;
  return new;
end $$;

-- ─────────────── 0054_projects_rename.sql ───────────────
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

-- ─────────────── 0055_projects_drop_old_names.sql ───────────────
-- =====================================================================
-- 0055 — the planner's old names go (slice 57a, contract)
--
-- Apply AFTER the slice-57 build is deployed. 0054 renamed the planner to
-- Projects and left views under the old names for the build that was
-- still serving; nothing reads them now.
--
-- Once this is in, a Vercel rollback to a build from before slice 57
-- breaks the planner and every client's /conta (docs/runbooks.md): roll
-- forward instead.
-- =====================================================================

drop view event_plan_items, event_plans, event_type_needs, event_types;

-- ─────────────── 0056_project_templates.sql ───────────────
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

-- ─────────────── 0057_provider_private_read.sql ───────────────
-- =====================================================================
-- 0057 — a supplier's private fields, read through provider_private()
--        (slice 55b)
--
-- 0052 gave authenticated a column-level SELECT on providers that still
-- names owner_id, email, social, verified_by and rejection_reason, and
-- providers_public_read lets a signed-in user read every published row.
-- So any account could list, through PostgREST, who owns each published
-- supplier, its contact email, its social links, which administrator
-- verified it and why it was once rejected. Visitors never could (0031).
--
-- Expand, then contract. Everything here is additive: the build live is
-- running today keeps working with it, so a person applies it BEFORE the
-- slice-55b build deploys (that build calls provider_private() and
-- owned_provider_ids()). 0058 then closes the five columns to
-- authenticated, AFTER the deploy; the old build reads them directly and
-- breaks once 0058 is in.
--
-- 1. provider_private(id): the five fields, to the owner and to
--    administrators; no row for anyone else.
-- 2. owned_provider_ids(): the caller's own suppliers, as a set. "Mine"
--    without reading owner_id: the painel and the quote read policy
--    filter by it. owns_provider(p.id) as a filter would call a function
--    per published supplier (a full scan; ~800 ms at 100k suppliers),
--    where this is an index lookup on providers_owner_idx plus a
--    primary-key join.
-- 3. quote_requests_matching_supplier_read read providers.owner_id in a
--    subquery. A policy's subquery on another table is checked with the
--    caller's privileges, so after 0058 every signed-in read of
--    quote_requests would fail with "permission denied for table
--    providers". It now asks owned_provider_ids().
-- 4. reviews_derive_verified() (INVOKER, a trigger on reviews) compared
--    providers.owner_id with the author, as the author. It becomes
--    SECURITY DEFINER: it only derives a boolean for the row being written.
-- 5. provider_ids_by_email(pattern): the admin console's search by a
--    supplier's email, as one scan. Asking provider_private(p.id) per row
--    instead took ~9 s per search at 100k suppliers; this, ~0.8 s.
-- =====================================================================

-- ---- 1. the five private fields --------------------------------------------
create or replace function provider_private(p_provider_id uuid)
returns table (owner_id uuid, email citext, social jsonb, verified_by uuid, rejection_reason text)
language sql stable security definer set search_path = public as $$
  select p.owner_id, p.email, p.social, p.verified_by, p.rejection_reason
    from providers p
   where p.id = p_provider_id
     and (owns_provider(p.id) or is_admin());
$$;

comment on function provider_private(uuid) is
  'A supplier''s owner, email, social links, verifier and rejection reason, to the '
  'owner and to administrators; no row otherwise. After 0058, the only way '
  'authenticated reads them.';

revoke all on function provider_private(uuid) from public, anon;
grant execute on function provider_private(uuid) to authenticated, service_role;

-- ---- 2. the caller's own suppliers ------------------------------------------
create or replace function owned_provider_ids()
returns setof uuid
language sql stable security definer set search_path = public rows 3 as $$
  select p.id from providers p where p.owner_id = auth.uid();
$$;

comment on function owned_provider_ids() is
  'The ids of the suppliers the caller owns. Filter with `p.id in (select '
  'owned_provider_ids())`, not owns_provider(p.id), which scans every row.';

-- The quote read policy calls it, so anon must be able to execute it (as
-- with owns_provider); for a visitor it returns nothing.
revoke all on function owned_provider_ids() from public;
grant execute on function owned_provider_ids() to anon, authenticated, service_role;

-- ---- 3. the quote read policy, without owner_id -----------------------------
-- Redefined from 0051; only the ownership line changes.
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

-- ---- 4. a verified review, decided without the caller's column rights -----
-- Redefined from 0031; the body is unchanged.
create or replace function reviews_derive_verified()
returns trigger language plpgsql
security definer set search_path = public as $$
declare
  v_ok boolean;
begin
  if new.booking_id is null then
    new.is_verified := false;
    return new;
  end if;

  select (b.status = 'completed'
          and b.client_id = new.author_id
          and b.provider_id = new.provider_id
          and p.owner_id is distinct from new.author_id)
    into v_ok
    from bookings b join providers p on p.id = b.provider_id
   where b.id = new.booking_id;

  new.is_verified := coalesce(v_ok, false);
  return new;
end $$;

-- ---- 5. the console's search by supplier email ------------------------------
-- Administrators only: for anyone else it returns nothing. One scan of
-- providers, where `exists (select 1 from provider_private(p.id) ...)` in the
-- console's query would call a function for every supplier the name and
-- phone do not match: measured locally at 100k suppliers, ~9.2 s per search
-- against ~0.8 s with this (the same as no email search at all).
create or replace function provider_ids_by_email(p_pattern text)
returns setof uuid
language sql stable security definer set search_path = public as $$
  select p.id from providers p
   where is_admin()
     and p.email ilike p_pattern;
$$;

comment on function provider_ids_by_email(text) is
  'Ids of the suppliers whose email matches an ILIKE pattern, to administrators; '
  'nothing otherwise. The admin console''s search (lib/console.ts).';

revoke all on function provider_ids_by_email(text) from public, anon;
grant execute on function provider_ids_by_email(text) to authenticated, service_role;

-- ─────────────── 0058_provider_private_columns.sql ───────────────
-- =====================================================================
-- 0058 — a supplier's private fields are read only through
--        provider_private() (slice 55b)
--
-- Apply AFTER the slice-55b build is deployed. That build reads these
-- five columns through provider_private() and finds "my suppliers"
-- through owned_provider_ids() (0057); the build before it selects
-- providers.owner_id and rejection_reason directly (the painel, the admin
-- review page and queue, photo and document uploads, service areas) and
-- would fail on all of them once this is in. So: 0057, deploy, then this.
-- Rolling the deploy back afterwards needs this undone first (see
-- docs/runbooks.md).
--
-- Before this, every signed-in user could read owner_id, email, social,
-- verified_by and rejection_reason of every published supplier through
-- PostgREST: 0052 made authenticated's SELECT column-level but kept these
-- five in the list. Visitors never had them (0031).
--
-- authenticated has held no table-level SELECT on providers since 0052,
-- and inherits from no role that does, so a column revoke takes effect
-- here (tests/sql/16_provider_private_columns.sql checks both). It keeps
-- INSERT and UPDATE on these columns: registering sets owner_id, and an
-- administrator's decision sets verified_by and rejection_reason.
-- RLS policies on providers itself may still name owner_id; Postgres
-- checks column privileges only on what the query names.
-- =====================================================================

revoke select (owner_id, email, social, verified_by, rejection_reason) on providers from authenticated;

-- ─────────────── 0059_sessions.sql ───────────────
-- =====================================================================
-- 0059 — sessions: see and end your devices, time limits, sign-out on
--        sensitive changes (slice 40b)
--
-- Supabase Auth keeps one row per signed-in device in auth.sessions, and
-- deleting that row kills its refresh tokens (refresh_tokens.session_id
-- cascades). Until now the app never looked at it: an access token was
-- trusted for its whole hour, and a session lived as long as its refresh
-- token kept being used. This migration lets the app
--
--   1. confirm, on every signed-in request, that the token's session still
--      exists and is inside its time limits (session_check), and end it
--      when it is not;
--   2. record app-side activity, because the idle limit cannot use
--      auth.sessions.refreshed_at: the app refreshes a token BEFORE it
--      checks the session (proxy.ts), so a refresh would always look like
--      fresh activity (session_activity);
--   3. let a person list and end their own sessions, and nobody else's
--      (my_sessions, end_my_session, end_my_other_sessions);
--   4. let an administrator list and end anyone's, recorded in audit_log
--      (admin_user_sessions, admin_end_user_sessions; the screen is slice
--      40c);
--   5. end every session of an account whose role changes, or which is
--      suspended or deleted (profiles_end_sessions);
--   6. end sessions past their limits even when the app never sees them,
--      from the scheduled job (sweep_ended_sessions);
--   7. keep a suspension in force: only an administrator or a server path
--      changes an account's status or verified flags
--      (profiles_guard_account), and a suspended administrator is no
--      longer is_admin().
--
-- Limits (owner's decision, slice 40b): a regular account is signed out
-- after 14 days without activity and 30 days after signing in; an
-- administrator after 30 minutes and 12 hours. session_policy() is where
-- the database keeps those numbers; lib/session-policy.ts keeps the same
-- ones for the screens, and tests/integration/sessions.test.ts fails if
-- they disagree.
--
-- Additive for the running build, with two deliberate tightenings it
-- does not rely on: a user can no longer change their own status or
-- verified flags, and is_admin() also requires an active account. Apply
-- it BEFORE the slice-40b build deploys, which calls these functions.
--
-- auth.sessions belongs to Supabase Auth; nothing here creates or alters
-- it. The functions below are SECURITY DEFINER and owned by postgres,
-- which reads and deletes it on live.
-- =====================================================================

-- ---- 0. pre-flight --------------------------------------------------------
-- Everything below reads AND deletes auth.sessions. The backfill only
-- reads it, so without this check a role lacking DELETE would apply the
-- migration cleanly and then fail later: session_check() on every idle
-- session, and every suspension or role change through the trigger.
do $$
begin
  if not (has_table_privilege(current_user, 'auth.sessions', 'SELECT')
          and has_table_privilege(current_user, 'auth.sessions', 'DELETE')) then
    raise exception '0059 needs SELECT and DELETE on auth.sessions for %, which owns its functions', current_user
      using errcode = 'insufficient_privilege';
  end if;
end $$;

-- ---- 1. the limits ----------------------------------------------------------
create or replace function session_policy(p_is_admin boolean)
returns table (idle_seconds integer, absolute_seconds integer, touch_every_seconds integer)
language sql immutable set search_path = public as $$
  select case when p_is_admin then 30 * 60        else 14 * 24 * 60 * 60 end,
         case when p_is_admin then 12 * 60 * 60   else 30 * 24 * 60 * 60 end,
         60;
$$;

comment on function session_policy(boolean) is
  'Session limits in seconds: idle, absolute, and how often activity is written. '
  'Mirrored by lib/session-policy.ts; tests/integration/sessions.test.ts checks they agree.';

revoke all on function session_policy(boolean) from public, anon;
grant execute on function session_policy(boolean) to authenticated, service_role;

-- The one place a session is judged against the limits, used by
-- session_check() (one request), sessions_of() (the list) and
-- sweep_ended_sessions() (the scheduled sweep), so the three never drift:
-- 'expired' past Supabase's own not_after or the absolute limit, 'idle'
-- with no activity for longer than the idle limit, else 'ok'. p_seen is
-- the last app activity (session_activity), null when there is none.
create or replace function session_state(
  p_created timestamptz, p_not_after timestamptz, p_seen timestamptz, p_is_admin boolean
) returns text
language sql stable set search_path = public as $$
  select case
    -- Supabase always sets created_at; without it no limit can be judged,
    -- so fail closed.
    when p_created is null then 'expired'
    when p_not_after is not null and now() >= p_not_after then 'expired'
    when now() - p_created > make_interval(secs => pol.absolute_seconds) then 'expired'
    when now() - greatest(p_created, p_seen) > make_interval(secs => pol.idle_seconds) then 'idle'
    else 'ok'
  end
  from session_policy(coalesce(p_is_admin, false)) pol;
$$;

revoke all on function session_state(timestamptz, timestamptz, timestamptz, boolean) from public, anon, authenticated;
grant execute on function session_state(timestamptz, timestamptz, timestamptz, boolean) to service_role;

-- The session the caller's access token belongs to. Supabase puts it in
-- the JWT as session_id; lib/db.ts asRole() forwards it in the claims.
create or replace function current_session_id()
returns uuid language sql stable set search_path = public as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id', '')::uuid;
$$;

revoke all on function current_session_id() from public, anon;
grant execute on function current_session_id() to authenticated, service_role;

-- ---- 2. activity ------------------------------------------------------------
-- One row per session, written at most once a minute by session_check().
-- No foreign key to auth.sessions: that table is Supabase's, and a
-- reference from here would need a privilege on it that is not ours to
-- rely on. Rows of sessions that ended elsewhere (Supabase's own logout)
-- are swept by session_check() and by the functions that end sessions.
create table session_activity (
  session_id   uuid primary key,
  user_id      uuid not null references profiles (id) on delete cascade,
  last_seen_at timestamptz not null default now()
);

create index session_activity_user_idx on session_activity (user_id);

comment on table session_activity is
  'When each auth session was last used in the app, for the idle limit (0059). '
  'Written only by session_check(); the owner may read their own rows.';

alter table session_activity enable row level security;

create policy session_activity_owner_read on session_activity
  for select using (user_id = (select auth.uid()));

revoke all on session_activity from anon;
revoke insert, update, delete, truncate on session_activity from authenticated;

-- Sessions that exist today have no activity yet. Without this, every one
-- older than the idle limit would end the moment the new build checks it,
-- however recently it was used. Until now a token refresh was the only
-- sign of use, so that is what each session starts from.
insert into session_activity (session_id, user_id, last_seen_at)
select s.id, s.user_id,
       greatest(s.created_at, s.updated_at, s.refreshed_at at time zone 'UTC')
  from auth.sessions s
  join profiles p on p.id = s.user_id
 where s.created_at is not null
on conflict (session_id) do nothing;

-- ---- 3. is this session still good? -----------------------------------------
-- Called once per signed-in request (lib/auth.ts currentUser, memoised per
-- request). Answers 'ok', or why not:
--   'missing'  no such session for the caller: ended, signed out, or not theirs;
--   'expired'  past Supabase's own not_after, or the absolute limit;
--   'idle'     no activity for longer than the idle limit.
-- An expired or idle session is deleted here, which also kills its refresh
-- tokens, so the next refresh fails too. Someone else's session is never
-- touched: it is simply 'missing' to the caller.
create or replace function session_check(p_session_id uuid)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  v_uid     uuid := auth.uid();
  v_created timestamptz;
  v_not_after timestamptz;
  v_seen    timestamptz;
  v_is_admin boolean;
  v_pol     record;
  v_verdict text;
begin
  if v_uid is null or p_session_id is null then
    return 'missing';
  end if;

  select s.created_at, s.not_after into v_created, v_not_after
    from auth.sessions s
   where s.id = p_session_id and s.user_id = v_uid;
  if not found then
    delete from session_activity where session_id = p_session_id and user_id = v_uid;
    return 'missing';
  end if;

  v_is_admin := coalesce((select role = 'admin' from profiles where id = v_uid), false);
  select a.last_seen_at into v_seen from session_activity a where a.session_id = p_session_id;
  select * into v_pol from session_policy(v_is_admin);
  v_verdict := session_state(v_created, v_not_after, v_seen, v_is_admin);

  if v_verdict <> 'ok' then
    delete from auth.sessions where id = p_session_id and user_id = v_uid;
    delete from session_activity where session_id = p_session_id;
    return v_verdict;
  end if;

  -- At most one write per session per touch_every_seconds: a page with
  -- many requests must not turn every one into a row update.
  if v_seen is null or now() - v_seen >= make_interval(secs => v_pol.touch_every_seconds) then
    -- An auth user without a profile yet (0015 creates it) has nothing to
    -- record against; the check itself still answers.
    insert into session_activity (session_id, user_id, last_seen_at)
    select p_session_id, v_uid, now()
     where exists (select 1 from profiles where id = v_uid)
    on conflict (session_id) do update set last_seen_at = excluded.last_seen_at
      where session_activity.last_seen_at < excluded.last_seen_at
                                            - make_interval(secs => v_pol.touch_every_seconds);
    -- Sweep this person's rows for sessions Supabase ended on its own.
    delete from session_activity a
     where a.user_id = v_uid
       and not exists (select 1 from auth.sessions s where s.id = a.session_id);
  end if;
  return 'ok';
end $$;

comment on function session_check(uuid) is
  'Whether the caller''s session is alive and inside its limits: ok, missing, expired or idle. '
  'Ends it when not, and records activity at most once a minute (0059).';

revoke all on function session_check(uuid) from public, anon;
grant execute on function session_check(uuid) to authenticated, service_role;

-- ---- 4. listing sessions ----------------------------------------------------
-- The live sessions of one account, newest activity first. Sessions past
-- their limits are left out: they end the next time they are used.
-- Internal: callable by no end-user role; my_sessions() and
-- admin_user_sessions() decide whose rows a caller may see.
create or replace function sessions_of(p_user uuid)
returns table (id uuid, created_at timestamptz, last_active_at timestamptz,
               user_agent text, ip text, aal text, is_current boolean)
language sql stable security definer set search_path = public as $$
  with adm as (
    select coalesce((select role = 'admin' from profiles where id = p_user), false) as is_admin
  ), s as (
    select s.id, s.created_at, s.not_after, s.user_agent, host(s.ip) as ip, s.aal::text as aal,
           a.last_seen_at,
           greatest(s.created_at, a.last_seen_at) as last_active_at
      from auth.sessions s
      left join session_activity a on a.session_id = s.id
     where s.user_id = p_user and s.created_at is not null
  )
  select s.id, s.created_at, s.last_active_at, s.user_agent, s.ip, s.aal,
         coalesce(s.id = current_session_id(), false)
    from s, adm
   where session_state(s.created_at, s.not_after, s.last_seen_at, adm.is_admin) = 'ok'
   order by s.last_active_at desc, s.id desc
   -- Bounded: thirty days of sign-ins cannot make an unbounded page.
   limit 100;
$$;

revoke all on function sessions_of(uuid) from public, anon, authenticated;
grant execute on function sessions_of(uuid) to service_role;

create or replace function my_sessions()
returns table (id uuid, created_at timestamptz, last_active_at timestamptz,
               user_agent text, ip text, aal text, is_current boolean)
language sql stable security definer set search_path = public as $$
  select * from sessions_of(auth.uid()) where auth.uid() is not null;
$$;

comment on function my_sessions() is
  'The caller''s own live sessions, with device, address and activity; is_current marks '
  'the one their token belongs to (0059).';

revoke all on function my_sessions() from public, anon;
grant execute on function my_sessions() to authenticated, service_role;

-- ---- 5. ending your own -----------------------------------------------------
create or replace function end_my_session(p_session_id uuid)
returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_n   integer;
begin
  if v_uid is null then
    return false;
  end if;
  delete from auth.sessions where id = p_session_id and user_id = v_uid;
  get diagnostics v_n = row_count;
  delete from session_activity where session_id = p_session_id and user_id = v_uid;
  return v_n > 0;
end $$;

comment on function end_my_session(uuid) is
  'Ends one of the caller''s own sessions; false when it is not theirs or already over (0059).';

revoke all on function end_my_session(uuid) from public, anon;
grant execute on function end_my_session(uuid) to authenticated, service_role;

-- Every session of the caller but p_current: "end all other sessions", and
-- what a password change does. Returns how many ended.
create or replace function end_my_other_sessions(p_current uuid)
returns integer
language plpgsql volatile security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_n   integer;
begin
  if v_uid is null then
    return 0;
  end if;
  -- Without a current session "others" would be all of them; ending this
  -- device too must be asked for explicitly.
  if p_current is null then
    raise exception 'end_my_other_sessions needs the current session id'
      using errcode = 'invalid_parameter_value';
  end if;
  delete from auth.sessions where user_id = v_uid and id <> p_current;
  get diagnostics v_n = row_count;
  delete from session_activity where user_id = v_uid and session_id <> p_current;
  return v_n;
end $$;

comment on function end_my_other_sessions(uuid) is
  'Ends every session of the caller except p_current; returns how many (0059).';

revoke all on function end_my_other_sessions(uuid) from public, anon;
grant execute on function end_my_other_sessions(uuid) to authenticated, service_role;

-- ---- 6. administrators ------------------------------------------------------
create or replace function admin_user_sessions(p_user uuid)
returns table (id uuid, created_at timestamptz, last_active_at timestamptz,
               user_agent text, ip text, aal text, is_current boolean)
language plpgsql volatile security definer set search_path = public as $$
begin
  if not is_admin() then
    raise exception 'only an administrator may list another account''s sessions'
      using errcode = 'insufficient_privilege';
  end if;
  -- The rows hold another person's addresses and devices: looking is
  -- recorded too, not only ending. An administrator's own list is not.
  if p_user is distinct from auth.uid() then
    insert into audit_log (actor_id, target_type, target_id, note)
    values (auth.uid(), 'profile', p_user, 'sessions_viewed');
  end if;
  return query select * from sessions_of(p_user);
end $$;

comment on function admin_user_sessions(uuid) is
  'Any account''s live sessions, to administrators, recorded in audit_log; raises 42501 '
  'for anyone else (0059).';

revoke all on function admin_user_sessions(uuid) from public, anon;
grant execute on function admin_user_sessions(uuid) to authenticated, service_role;

create or replace function admin_end_user_sessions(p_user uuid)
returns integer
language plpgsql volatile security definer set search_path = public as $$
declare
  v_n integer;
begin
  if not is_admin() then
    raise exception 'only an administrator may end another account''s sessions'
      using errcode = 'insufficient_privilege';
  end if;
  delete from auth.sessions where user_id = p_user;
  get diagnostics v_n = row_count;
  delete from session_activity where user_id = p_user;

  -- Recorded even when there was nothing to end: the decision is what a
  -- dispute asks about.
  insert into audit_log (actor_id, target_type, target_id, before, after, note)
  values (auth.uid(), 'profile', p_user,
          jsonb_build_object('sessions', v_n), jsonb_build_object('sessions', 0),
          'sessions_ended');
  return v_n;
end $$;

comment on function admin_end_user_sessions(uuid) is
  'Ends every session of an account, to administrators; writes audit_log; returns how many (0059).';

revoke all on function admin_end_user_sessions(uuid) from public, anon;
grant execute on function admin_end_user_sessions(uuid) to authenticated, service_role;

-- ---- 7. the sweep -------------------------------------------------------------
-- session_check() judges a session only when the app sees it. A session
-- used only against Supabase's own API (a stolen refresh token, say)
-- never reaches the app, so nothing would ever end it: refreshing keeps
-- it alive, and its access tokens work through the API. The scheduled job
-- (/api/cron/expire, every five minutes) ends every session past its
-- limits, which kills its refresh tokens; what is left is the lifetime of
-- an access token already issued (spec/slices/40b-sessions.md). Rows of
-- sessions that ended elsewhere go too. Returns how many sessions ended.
create or replace function sweep_ended_sessions()
returns integer
language plpgsql volatile security definer set search_path = public as $$
declare
  v_n integer;
begin
  delete from auth.sessions s
   using auth.sessions d
   left join profiles p on p.id = d.user_id
   left join session_activity a on a.session_id = d.id
   where s.id = d.id
     and session_state(d.created_at, d.not_after, a.last_seen_at, p.role = 'admin') <> 'ok';
  get diagnostics v_n = row_count;

  delete from session_activity a
   where not exists (select 1 from auth.sessions s where s.id = a.session_id);
  return v_n;
end $$;

comment on function sweep_ended_sessions() is
  'Ends every session past its limits, for the scheduled job; returns how many (0059).';

revoke all on function sweep_ended_sessions() from public, anon, authenticated;
grant execute on function sweep_ended_sessions() to service_role;

-- ---- 8. sensitive changes end every session ---------------------------------
-- A role change, or a suspension or deletion, takes effect on the next
-- request rather than at the next refresh: every session of the account
-- ends. One exception: a client who registers a business becomes a
-- 'provider' themselves (0017's guard, lib/onboarding.ts). That grants no
-- access (RLS keys off owns_provider) and happens mid-onboarding, where
-- signing them out would lose the form they are on.
create or replace function profiles_end_sessions()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.status is distinct from old.status and new.status in ('suspended', 'deleted'))
     or (new.role is distinct from old.role
         and not (old.role = 'client' and new.role = 'provider' and auth.uid() is not distinct from new.id))
  then
    delete from auth.sessions where user_id = new.id;
    delete from session_activity where user_id = new.id;
  end if;
  return null;
end $$;

revoke all on function profiles_end_sessions() from public, anon, authenticated;

create trigger profiles_end_sessions
  after update of role, status on profiles
  for each row execute function profiles_end_sessions();


-- ---- 9. an account's standing is an administrator's to change ---------------
-- Ending every session on a suspension means nothing if the person can
-- sign in again and set their own status back: profiles_self_update lets
-- a user update their row, and the column grants cover every column. Only
-- an administrator, or a server path (service role, or a definer function
-- such as 0016's email sync), may change the account's status, its
-- verified flags, or when it was deleted. Not SECURITY DEFINER on
-- purpose: current_user must be the role that issued the UPDATE.
create or replace function profiles_guard_account()
returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') and not is_admin()
     and (new.status         is distinct from old.status
       or new.email_verified is distinct from old.email_verified
       or new.phone_verified is distinct from old.phone_verified
       or new.deleted_at     is distinct from old.deleted_at) then
    raise exception 'only an administrator may change an account''s status or verification'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

revoke all on function profiles_guard_account() from public, anon, authenticated;

create trigger profiles_guard_account
  before update on profiles
  for each row execute function profiles_guard_account();

-- A suspended or deleted administrator is not an administrator: their
-- sessions ended with the suspension, and signing in again must not
-- bring the powers back.
create or replace function is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'admin' and status = 'active' from profiles where id = auth.uid()), false);
$$;

-- ─────────────── 0060_admin_users_roles.sql ───────────────
-- =====================================================================
-- 0060 — administrators see every account, and assign and remove the
--        administrator role with guards (slice 40c)
--
-- Until now an administrator could find a person only through the support
-- console's search, and the only way to make someone an administrator was
-- scripts/bootstrap-admin.sh or a hand-written UPDATE. This migration
--
--   1. lists every account for administrators, with when each last signed
--      in, which lives in Supabase's auth.users (admin_users), searchable
--      and filtered, keyset-paginated on (created_at desc, id desc);
--   2. gives one account's facts on one call: profile, last sign-in, the
--      suppliers it owns (a column no signed-in role reads since 0058),
--      and how many bookings and reviews it has (admin_user);
--   3. changes a role to or from 'admin' through one function and nowhere
--      else (admin_set_role), which refuses:
--        - a caller who is not an administrator, or whose session has not
--          passed a second factor (aal2, from the token's claims);
--        - a change of the caller's own role;
--        - anything but client|provider -> admin, admin -> client, and
--          admin -> provider for someone who owns a supplier;
--        - making a suspended or deleted account an administrator;
--        - leaving no active administrator, under row locks, so two
--          administrators demoting each other at the same moment cannot
--          both succeed;
--      The change is recorded in audit_log by profiles_audit (0018), with
--      the caller as actor, and ends every session of the account
--      (profiles_end_sessions, 0059);
--   4. closes the other ways a signed-in user could take or give the
--      administrator's powers, which profiles_admin_all
--      (`for all using (is_admin())`) left open to any administrator,
--      second factor or not:
--        - a role change to or from 'admin' by a direct UPDATE
--          (profiles_guard_admin_role);
--        - an administrator's account suspended, deleted or reactivated
--          by a direct UPDATE: since 0059 a suspended administrator is no
--          administrator, so this is a role change in all but name. It
--          now needs an aal2 session, never the caller's own account, and
--          never the last active administrator, under a lock (the same
--          trigger);
--        - DELETE then INSERT of a profile with the role wanted: nobody
--          signed in inserts or deletes a profile any more (0016's
--          definer trigger creates them; §37 deletion is a status). The
--          grants go, TRUNCATE with them.
--      A server path (the service role) and the migration owner are not
--      end users: for them nothing changes, and 0017's
--      profiles_guard_role still holds them as before.
--
-- Additive for the running build: nothing it calls changes. The
-- tightenings (4) refuse only what no screen does: the app has never
-- changed a role to or from 'admin', nor inserted or deleted a profile
-- as a signed-in user; suspending an administrator's account from the
-- supplier page ('Conta do responsável') now needs an aal2 session.
-- Apply it after 0059 and before the slice-40c build deploys, which
-- calls these functions.
--
-- auth.users belongs to Supabase Auth; nothing here creates or alters it.
-- The functions below are SECURITY DEFINER and owned by postgres, which
-- reads it on live.
-- =====================================================================

-- ---- 0. pre-flight --------------------------------------------------------
do $$
begin
  if not has_column_privilege(current_user, 'auth.users', 'last_sign_in_at', 'SELECT') then
    raise exception '0060 needs SELECT on auth.users.last_sign_in_at for %, which owns its functions', current_user
      using errcode = 'insufficient_privilege';
  end if;
end $$;

-- ---- 1. indexes for the list ------------------------------------------------
-- The keyset the list pages on, and substring search on email and name.
-- At 100k+ accounts '%ana%' must not scan the table.
create index if not exists profiles_created_keyset_idx on profiles (created_at desc, id desc);
create index if not exists profiles_email_trgm on profiles using gin (lower(email::text) gin_trgm_ops);
create index if not exists profiles_name_trgm  on profiles using gin (lower(full_name) gin_trgm_ops);
-- admin_user() counts an account's reviews on every view of its page,
-- and a profile's deletion checks the foreign key; neither should scan
-- reviews.
create index if not exists reviews_author_idx on reviews (author_id);

-- ---- 2. the list ------------------------------------------------------------
-- Every account, newest first, to administrators; raises 42501 for anyone
-- else. p_q matches email or name (substring, case-insensitive), or, when
-- it looks like a phone number, the digits of the phone; under two
-- characters it is ignored. The next page starts after (p_after_created,
-- p_after_id), the last row of this one: keyset, never OFFSET.
create or replace function admin_users(
  p_q             text        default null,
  p_role          text        default null,
  p_status        text        default null,
  p_after_created timestamptz default null,
  p_after_id      uuid        default null,
  p_limit         integer     default 50
) returns table (id uuid, email text, full_name text, phone text, role text, status text,
                 created_at timestamptz, last_sign_in_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
declare
  v_q      text := nullif(btrim(coalesce(p_q, '')), '');
  v_like   text;
  v_digits text;
  v_limit  integer := least(greatest(coalesce(p_limit, 50), 1), 100);
begin
  if not is_admin() then
    raise exception 'only an administrator may list accounts'
      using errcode = 'insufficient_privilege';
  end if;
  if (p_after_created is null) <> (p_after_id is null) then
    raise exception 'admin_users: a page starts after a created_at AND an id, or neither'
      using errcode = 'invalid_parameter_value';
  end if;

  if v_q is not null and char_length(v_q) >= 2 then
    v_q := left(v_q, 120);
    v_like := '%' || replace(replace(replace(lower(v_q), '\', '\\'), '%', '\%'), '_', '\_') || '%';
    if v_q ~ '^[+0-9 ().-]+$' then
      v_digits := regexp_replace(v_q, '\D', '', 'g');
      if char_length(v_digits) < 2 then v_digits := null; end if;
    end if;
  end if;

  return query
  select p.id, p.email::text, p.full_name, p.phone, p.role, p.status, p.created_at, u.last_sign_in_at
    from profiles p
    left join auth.users u on u.id = p.id
   where (v_like is null
          or lower(p.email::text) like v_like
          or lower(p.full_name) like v_like
          or (v_digits is not null
              and regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '%' || v_digits || '%'))
     and (p_role is null or p.role = p_role)
     and (p_status is null or p.status = p_status)
     and (p_after_created is null or (p.created_at, p.id) < (p_after_created, p_after_id))
   order by p.created_at desc, p.id desc
   limit v_limit;
end $$;

comment on function admin_users(text, text, text, timestamptz, uuid, integer) is
  'Every account with its last sign-in, to administrators: search, role and status filters, '
  'keyset pages on (created_at desc, id desc); raises 42501 for anyone else (0060).';

revoke all on function admin_users(text, text, text, timestamptz, uuid, integer) from public, anon;
grant execute on function admin_users(text, text, text, timestamptz, uuid, integer) to authenticated, service_role;

-- ---- 3. one account -----------------------------------------------------------
-- No row when there is no such account. suppliers: up to 50 of the
-- suppliers it owns, oldest first, as [{id, name, slug,
-- verification_status}]; suppliers_owned counts them all.
create or replace function admin_user(p_user uuid)
returns table (id uuid, email text, full_name text, phone text, role text, status text,
               email_verified boolean, phone_verified boolean,
               created_at timestamptz, deleted_at timestamptz, last_sign_in_at timestamptz,
               bookings_as_client bigint, suppliers_owned bigint, reviews_written bigint,
               suppliers jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then
    raise exception 'only an administrator may read an account'
      using errcode = 'insufficient_privilege';
  end if;

  return query
  select p.id, p.email::text, p.full_name, p.phone, p.role, p.status,
         p.email_verified, p.phone_verified, p.created_at, p.deleted_at, u.last_sign_in_at,
         (select count(*) from bookings b where b.client_id = p.id),
         (select count(*) from providers v where v.owner_id = p.id),
         (select count(*) from reviews r where r.author_id = p.id),
         coalesce((select jsonb_agg(jsonb_build_object(
                            'id', v.id, 'name', v.name, 'slug', v.slug,
                            'verification_status', v.verification_status)
                          order by v.created_at, v.id)
                     from (select * from providers v0 where v0.owner_id = p.id
                            order by v0.created_at, v0.id limit 50) v),
                  '[]'::jsonb)
    from profiles p
    left join auth.users u on u.id = p.id
   where p.id = p_user;
end $$;

comment on function admin_user(uuid) is
  'One account for the administrator''s user page: profile, last sign-in, counts and the '
  'suppliers it owns; raises 42501 for anyone else (0060).';

revoke all on function admin_user(uuid) from public, anon;
grant execute on function admin_user(uuid) to authenticated, service_role;

-- ---- 4. assigning and removing the administrator role -----------------------
-- Every refusal names itself in the error's constraint field, so the
-- screen can say why (lib/admin-users.ts):
--   42501 admin_set_role_admin       the caller is not an active administrator
--   42501 admin_set_role_aal2        the caller's session has not passed a second factor
--   22023 admin_set_role_role        p_role is not a role
--   P0002 admin_set_role_target      no such account
--   23514 admin_set_role_unchanged   the account already has that role
--   23514 admin_set_role_self        the caller's own role
--   23514 admin_set_role_transition  not a change to or from 'admin'
--   23514 admin_set_role_inactive    making a suspended or deleted account an administrator
--   23514 admin_set_role_no_supplier admin -> provider for someone who owns no supplier
--   23514 admin_set_role_last_admin  it would leave no active administrator
create or replace function admin_set_role(p_target uuid, p_role text)
returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  v_caller uuid := auth.uid();
  v_aal    text := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal';
  v_old    text;
  v_status text;
  v_admins integer;
begin
  if not is_admin() then
    raise exception 'only an administrator may change who is an administrator'
      using errcode = 'insufficient_privilege', constraint = 'admin_set_role_admin';
  end if;
  if v_aal is distinct from 'aal2' then
    raise exception 'changing a role needs a session that has passed a second factor (aal2)'
      using errcode = 'insufficient_privilege', constraint = 'admin_set_role_aal2';
  end if;
  if p_role is null or p_role not in ('client', 'provider', 'admin') then
    raise exception 'unknown role %', p_role
      using errcode = 'invalid_parameter_value', constraint = 'admin_set_role_role';
  end if;

  -- Why no interleaving leaves zero active administrators. Every active
  -- administrator's row, and the target's, is held FOR UPDATE until this
  -- commits, in id order. Anything else that takes an administrator's
  -- powers away writes one of those rows, so it either committed before
  -- (and the statements below, each on a fresh READ COMMITTED snapshot,
  -- see it) or waits for this one to commit:
  --   - another admin_set_role() locks the same rows: two administrators
  --     demoting each other, the second waits, then is_admin() below
  --     finds it is no longer one (admin_set_role_admin);
  --   - a suspension by a signed-in administrator (an UPDATE of status,
  --     profiles_guard_admin_role below) holds the row it updates;
  --   - a server path (service role, migration owner) suspending the
  --     caller holds the caller's row: waited out here, then refused.
  -- The UPDATE at the end also takes FOR KEY SHARE on the caller's row
  -- through audit_log.actor_id's foreign key (profiles_audit, 0018).
  -- That lock is not part of this argument, which holds without it.
  -- The last-administrator count below is a backstop: with self-demotion
  -- refused and the caller re-checked under the locks, the caller is an
  -- active administrator who stays one. It is reached only if one of the
  -- steps above is ever weakened.
  perform 1 from profiles pr
   where (pr.role = 'admin' and pr.status = 'active') or pr.id = p_target
   order by pr.id for update;

  if not is_admin() then
    raise exception 'only an administrator may change who is an administrator'
      using errcode = 'insufficient_privilege', constraint = 'admin_set_role_admin';
  end if;

  select pr.role, pr.status into v_old, v_status from profiles pr where pr.id = p_target;
  if not found then
    raise exception 'no account %', p_target
      using errcode = 'no_data_found', constraint = 'admin_set_role_target';
  end if;
  if v_old = p_role then
    raise exception 'the account is already %', p_role
      using errcode = 'check_violation', constraint = 'admin_set_role_unchanged';
  end if;
  if p_target = v_caller then
    raise exception 'an administrator cannot change their own role'
      using errcode = 'check_violation', constraint = 'admin_set_role_self';
  end if;

  if p_role = 'admin' then
    if v_status <> 'active' then
      raise exception 'a % account cannot be made an administrator', v_status
        using errcode = 'check_violation', constraint = 'admin_set_role_inactive';
    end if;
  elsif v_old = 'admin' then
    if p_role = 'provider' and not exists (select 1 from providers v where v.owner_id = p_target) then
      raise exception 'an administrator who owns no supplier becomes a client, not a provider'
        using errcode = 'check_violation', constraint = 'admin_set_role_no_supplier';
    end if;
    if v_status = 'active' then
      select count(*) into v_admins from profiles pr where pr.role = 'admin' and pr.status = 'active';
      if v_admins <= 1 then
        raise exception 'that would leave no active administrator'
          using errcode = 'check_violation', constraint = 'admin_set_role_last_admin';
      end if;
    end if;
  else
    raise exception 'role % -> % is not an administrator change', v_old, p_role
      using errcode = 'check_violation', constraint = 'admin_set_role_transition';
  end if;

  -- profiles_audit (0018) records it with the caller as actor;
  -- profiles_end_sessions (0059) signs the account out everywhere.
  update profiles set role = p_role where profiles.id = p_target;
end $$;

comment on function admin_set_role(uuid, text) is
  'Makes an account an administrator, or stops it being one, with guards: caller an admin on an '
  'aal2 session, not their own role, never the last active admin (row locks). Audited by '
  'profiles_audit; ends the account''s sessions (0060).';

revoke all on function admin_set_role(uuid, text) from public, anon;
grant execute on function admin_set_role(uuid, text) to authenticated, service_role;

-- ---- 5. nobody steps around it ------------------------------------------------
-- profiles_admin_all lets an administrator UPDATE any profile, and
-- profiles_guard_role (0017) lets an administrator change any role, so
-- without this a plain UPDATE would skip every guard above. For a
-- signed-in user (current_user authenticated or anon; a definer
-- function's UPDATE runs as its owner and is not one):
--   (a) a role change to or from 'admin' goes only through
--       admin_set_role();
--   (b) an administrator's account leaving 'active' (suspended,
--       deleted), or coming back to it, is the administrator's powers
--       taken or given (is_admin() wants status 'active', 0059). It
--       needs what admin_set_role() needs: an aal2 session, not the
--       caller's own account, and never the last active administrator.
--       Two administrators suspending each other at the same moment each
--       hold the other's row (the UPDATE locked it before this trigger
--       ran), so they serialise on an advisory lock instead, and the
--       second finds it is no longer an administrator. Against
--       admin_set_role(), which locks every active administrator's row,
--       the row each holds is enough (see there). A deadlock between two
--       multi-row UPDATEs of administrators is possible and aborts one
--       of them; no interleaving leaves zero.
--       Not covered: a server path suspending the caller at the same
--       moment. Server paths are trusted, and none suspends anyone.
-- Not SECURITY DEFINER on purpose: current_user must be the role that
-- issued the UPDATE (as in 0059's profiles_guard_account), and the reads
-- below run under RLS as the administrator, who reads every profile.
-- 0059's profiles_guard_account fires first (triggers fire in name
-- order) and has already refused a non-administrator's status change.
-- Refusals name a constraint, as admin_set_role's do (lib/admin.ts):
--   42501 admin_status_aal2        the caller's session has not passed a second factor
--   23514 admin_status_self        the caller's own account
--   42501 admin_status_admin       the caller stopped being an administrator meanwhile
--   23514 admin_status_last_admin  it would leave no active administrator (backstop)
create or replace function profiles_guard_admin_role()
returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if new.role is distinct from old.role and (old.role = 'admin' or new.role = 'admin') then
    raise exception 'role % -> % goes through admin_set_role()', old.role, new.role
      using errcode = 'insufficient_privilege';
  end if;

  -- From here, old.role = 'admin' means new.role = 'admin' too.
  if old.role = 'admin' and (old.status = 'active') is distinct from (new.status = 'active') then
    if (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal') is distinct from 'aal2' then
      raise exception 'an administrator''s account is suspended or reactivated only on an aal2 session'
        using errcode = 'insufficient_privilege', constraint = 'admin_status_aal2';
    end if;
    if old.id = auth.uid() then
      raise exception 'an administrator cannot suspend or delete their own account'
        using errcode = 'check_violation', constraint = 'admin_status_self';
    end if;

    perform pg_advisory_xact_lock(hashtext('ngueza.admin_status'));

    if not is_admin() then
      raise exception 'only an administrator may suspend or reactivate an administrator'
        using errcode = 'insufficient_privilege', constraint = 'admin_status_admin';
    end if;
    if new.status <> 'active'
       and not exists (select 1 from profiles p
                        where p.role = 'admin' and p.status = 'active' and p.id <> old.id) then
      raise exception 'that would leave no active administrator'
        using errcode = 'check_violation', constraint = 'admin_status_last_admin';
    end if;
  end if;
  return new;
end $$;

revoke all on function profiles_guard_admin_role() from public, anon, authenticated;

create trigger profiles_guard_admin_role
  before update of role, status on profiles
  for each row execute function profiles_guard_admin_role();

-- ---- 6. ...nor by deleting and re-inserting a profile -----------------------------
-- With INSERT and DELETE granted (0012) and profiles_admin_all, an
-- administrator could delete any profile, their own and every other
-- administrator's included, and insert it again with role 'admin': no
-- trigger above fires on either, nothing reaches audit_log, and the
-- delete cascades through the account's rows. Profiles are created by
-- 0016's definer trigger on auth.users and deleted by Supabase Auth (as
-- its own role) or the service role; no signed-in path writes them any
-- other way. TRUNCATE skips RLS altogether.
revoke insert, delete, truncate on profiles from authenticated, anon;

-- ─────────────── 0061_legal_documents_admin.sql ───────────────
-- =====================================================================
-- 0061 — legal documents written and published by administrators
--        (slice 41b)
--
-- Apply BEFORE the slice-41b build is deployed. The build before it
-- never reads the new columns and inserts nothing into legal_documents;
-- recordAcceptance() keeps working unchanged. The 41b build reads title
-- and body, so it needs this first.
--
-- The texts are written by people (CLAUDE.md: never automate legal
-- text). This is the machinery that holds them:
--
--   * legal_documents rows become published versions WITH their text:
--     title, body (a small Markdown subset rendered on the server by
--     lib/legal-markdown.ts) and who published. Six kinds, up from three.
--     The 'provisorio-2026-11' rows from 0042 have no text and stay valid:
--     a page whose version in force has no body says it is being prepared.
--   * The table is insert-only for every application role, the service
--     role included. A published version is what people accepted; nothing
--     may rewrite or remove it. Only migrations (the table owner) can.
--   * Who published is not public: visitors and users read every column
--     but published_by. Administrators find the publisher in audit_log.
--   * Two versions of one kind never share an effective instant, so
--     "the version in force" is never a coin toss. A version, scheduled
--     or not, cannot be withdrawn; only a later one replaces it.
--   * legal_drafts: one working draft per kind, written by administrators
--     whose session passed a second factor (aal2), the same factor
--     publishing needs. Every change to a draft's text is in audit_log.
--   * publish_legal_document(): the only way a version is published. It
--     requires an administrator with an aal2 session and the fingerprint
--     of the draft the administrator reviewed: a draft changed since the
--     review is refused, not published. It refuses an empty draft, one
--     still carrying a placeholder such as [DENOMINAÇÃO SOCIAL], a date
--     in the past or more than a year ahead, and writes audit_log. The
--     direct admin insert policy from 0042 is dropped, so the checks
--     cannot be walked around.
--   * Registering a business while Condições para Fornecedores are in
--     force needs that version accepted first (supplier_signup), checked
--     by a trigger on providers, so PostgREST cannot skip it.
--
-- Nothing is published here. seed/reference/04_legal_drafts.sql loads the
-- drafted texts as drafts; an administrator publishes after review.
-- =====================================================================

-- ---- 1. legal_documents: six kinds, with their text ------------------------
alter table legal_documents drop constraint legal_documents_kind_check;
alter table legal_documents add constraint legal_documents_kind_check
  check (kind in ('terms', 'privacy', 'cancellation', 'supplier_terms', 'cookies', 'content_rules'));

alter table legal_documents
  add column title        text check (title is null or char_length(btrim(title)) between 1 and 120),
  add column body         text check (body is null or char_length(btrim(body)) between 1 and 200000),
  -- ON DELETE SET NULL: who published is worth keeping, but not at the
  -- price of making an administrator impossible to erase (as audit_log).
  add column published_by uuid references profiles(id) on delete set null;

-- A version has both a title and a text, or (the 0042 placeholders) neither.
alter table legal_documents add constraint legal_documents_text_complete
  check ((title is null) = (body is null));

comment on column legal_documents.body is
  'The published text, in the Markdown subset lib/legal-markdown.ts parses. '
  'Null only on the 0042 placeholder versions, published before texts existed.';

-- Publishing goes through publish_legal_document() and nothing else.
drop policy legal_documents_admin_insert on legal_documents;
revoke insert, update, delete, truncate on legal_documents from anon, authenticated, service_role;

-- Every column is public except who published: an administrator's
-- profile id is not a visitor's business (as providers.owner_id, 0058).
-- A column grant, not a policy: RLS filters rows, not columns.
revoke select on legal_documents from anon, authenticated;
grant select (id, kind, version, published_at, url, title, body) on legal_documents to anon, authenticated;

-- One version per kind per instant. Two versions taking effect at the
-- same moment would leave "the one in force" to the planner's mood; the
-- 0042 rows are one per kind, so this holds on every database.
alter table legal_documents add constraint legal_documents_kind_effective_key unique (kind, published_at);

/** Each kind's latest published version in force. title and body appended
 *  (create or replace keeps the existing columns and their order). */
create or replace view legal_current as
  select distinct on (kind) id, kind, version, published_at, url, title, body
    from legal_documents
   where published_at <= now()
   order by kind, published_at desc, id desc;
grant select on legal_current to anon, authenticated;

-- ---- 2. acceptance at supplier registration --------------------------------
alter table legal_acceptances drop constraint legal_acceptances_context_check;
alter table legal_acceptances add constraint legal_acceptances_context_check
  check (context in ('signup', 'booking', 'supplier_signup'));

-- ---- 3. the session's assurance level ---------------------------------------
-- Supabase Auth puts 'aal' in every access token: 'aal2' once the session
-- has passed a second factor. PostgREST copies the verified claims into
-- request.jwt.claims; the app's own connection (lib/db.ts) sets the same
-- setting from the token it verified. Absent means aal1.
create or replace function session_aal()
returns text language sql stable set search_path = public as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal', 'aal1');
$$;

comment on function session_aal() is
  'The calling session''s authenticator assurance level from its JWT claims: aal1 or aal2.';

-- ---- 4. drafts ---------------------------------------------------------------
create table legal_drafts (
  kind        text primary key
                check (kind in ('terms', 'privacy', 'cancellation', 'supplier_terms', 'cookies', 'content_rules')),
  -- For audit_log, whose target_id is a uuid.
  id          uuid not null unique default gen_random_uuid(),
  title       text not null default '' check (char_length(title) <= 120),
  body        text not null default '' check (char_length(body) <= 200000),
  updated_by  uuid references profiles(id) on delete set null,
  updated_at  timestamptz not null default now()
);

comment on table legal_drafts is
  'One working draft per legal document kind. Administrators with an aal2 session write it; '
  'publish_legal_document() copies it into legal_documents.';

alter table legal_drafts enable row level security;
-- Reading needs an administrator; writing needs the second factor too.
-- A draft becomes a published text, and publishing needs aal2: without
-- this, a stolen password alone could change what the next publication
-- says. The USING half lets an aal1 update find the row, so the WITH
-- CHECK half refuses it loudly instead of matching nothing.
create policy legal_drafts_admin_read   on legal_drafts for select using (is_admin());
create policy legal_drafts_admin_insert on legal_drafts for insert
  with check (is_admin() and session_aal() = 'aal2');
create policy legal_drafts_admin_update on legal_drafts for update
  using (is_admin()) with check (is_admin() and session_aal() = 'aal2');
-- No delete policy: a draft is emptied, not removed.
revoke all on legal_drafts from anon;
revoke delete, truncate on legal_drafts from authenticated;

-- Who saved last, and when, come from the session, not from the form.
-- An update that leaves the text alone changes neither, with one
-- exception: ON DELETE SET NULL detaching an erased administrator. The
-- id never changes: audit_log refers to it.
create or replace function legal_drafts_stamp()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    new.id := old.id;
    if new.title is not distinct from old.title and new.body is not distinct from old.body then
      new.updated_by := case when new.updated_by is null then null else old.updated_by end;
      new.updated_at := old.updated_at;
      return new;
    end if;
  end if;
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end $$;

create trigger legal_drafts_stamp
  before insert or update on legal_drafts
  for each row execute function legal_drafts_stamp();

-- The fingerprint of a draft's text. The review step shows the text and
-- carries this; publish_legal_document() publishes only while the draft
-- still has the fingerprint the administrator reviewed.
create or replace function legal_draft_fingerprint(p_title text, p_body text)
returns text language sql immutable set search_path = public as $$
  select md5(coalesce(p_title, '') || E'\n' || coalesce(p_body, ''));
$$;

-- ---- 5. audit targets --------------------------------------------------------
-- Other slices extend this list too. Rebuild it from whatever the database
-- holds now plus 'legal_document' and 'legal_draft', so applying
-- migrations in either order never drops a type another one added. The
-- values are read from the constraint's text (Postgres prints an IN list
-- as ARRAY['provider'::text, ...]) and written back as an IN list, so the
-- next migration can do the same.
do $$
declare
  v_types text[];
begin
  select array_agg(distinct m[1]) into v_types
    from pg_constraint c,
         regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') as m
   where c.conname = 'audit_log_target_type_check' and c.conrelid = 'public.audit_log'::regclass;
  if v_types is null or cardinality(v_types) < 8 then
    raise exception 'could not read audit_log_target_type_check (found %)', v_types;
  end if;
  v_types := array_remove(array_remove(v_types, 'legal_document'), 'legal_draft')
             || array['legal_document', 'legal_draft'];
  alter table audit_log drop constraint audit_log_target_type_check;
  execute format('alter table audit_log add constraint audit_log_target_type_check check (target_type in (%s))',
                 (select string_agg(quote_literal(t), ', ' order by t) from unnest(v_types) t));
end $$;

-- Every change to a draft's text, by whom, as fingerprints and lengths
-- (the text itself would make audit_log a second copy of every draft).
-- DEFINER because nothing but triggers and definer functions write
-- audit_log (0018).
create or replace function legal_drafts_audit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.title is not distinct from old.title and new.body is not distinct from old.body then
    return null;
  end if;
  insert into audit_log (actor_id, target_type, target_id, before, after, note)
  values (
    auth.uid(), 'legal_draft', new.id,
    case when tg_op = 'UPDATE'
      then jsonb_build_object('kind', old.kind, 'title', old.title,
                              'fingerprint', legal_draft_fingerprint(old.title, old.body),
                              'body_length', char_length(old.body))
      else '{}'::jsonb end,
    jsonb_build_object('kind', new.kind, 'title', new.title,
                       'fingerprint', legal_draft_fingerprint(new.title, new.body),
                       'body_length', char_length(new.body)),
    'draft saved'
  );
  return null;
end $$;

create trigger legal_drafts_audit
  after insert or update on legal_drafts
  for each row execute function legal_drafts_audit();

-- ---- 6. placeholders ---------------------------------------------------------
-- An opening bracket followed by at least two capitals: [NIF], [PRAZO: …],
-- [DENOMINAÇÃO SOCIAL]. Markdown links ([Termos](/termos)) and code such as
-- a[0] do not match. The same pattern as lib/legal-markdown.ts.
create or replace function legal_placeholders(p_text text)
returns text[] language sql immutable set search_path = public as $$
  select coalesce(array_agg(distinct m[1] order by m[1]), '{}')
    from regexp_matches(coalesce(p_text, ''), '(\[[A-ZÀ-Ý]{2,}[^]\n]*\])', 'g') as m;
$$;

-- ---- 7. publishing -----------------------------------------------------------
create or replace function publish_legal_document(
  p_kind text, p_version text, p_draft_fingerprint text, p_effective_at timestamptz default now()
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_draft        legal_drafts%rowtype;
  v_placeholders text[];
  v_effective    timestamptz := coalesce(p_effective_at, now());
  v_version      text := btrim(coalesce(p_version, ''));
  v_id           uuid;
begin
  if not is_admin() then
    raise exception 'only an administrator may publish a legal document'
      using errcode = 'insufficient_privilege';
  end if;
  if session_aal() <> 'aal2' then
    raise exception 'publishing a legal document needs a session verified with a second factor'
      using errcode = 'insufficient_privilege', constraint = 'legal_publish_needs_aal2';
  end if;
  if char_length(v_version) not between 1 and 40 then
    raise exception 'a version label has 1 to 40 characters'
      using errcode = 'check_violation', constraint = 'legal_publish_version';
  end if;
  -- A version cannot claim to have been in force before it existed. A
  -- minute's grace covers the form's "now".
  if v_effective < now() - interval '1 minute' then
    raise exception 'a legal document cannot take effect in the past'
      using errcode = 'check_violation', constraint = 'legal_publish_backdated';
  end if;
  -- Nor be scheduled out of reach: a version cannot be withdrawn, so a
  -- mistyped year (or 'infinity') would hold its label for ever.
  if not isfinite(v_effective) or v_effective > now() + interval '1 year' then
    raise exception 'a legal document takes effect within a year'
      using errcode = 'check_violation', constraint = 'legal_publish_too_far';
  end if;

  -- Locked, so no save slips in between these checks and the copy.
  select * into v_draft from legal_drafts where kind = p_kind for update;
  if not found or btrim(v_draft.title) = '' or btrim(v_draft.body) = '' then
    raise exception 'the % draft is empty', p_kind
      using errcode = 'check_violation', constraint = 'legal_publish_empty';
  end if;
  -- What is published is what the administrator reviewed, or nothing.
  if p_draft_fingerprint is distinct from legal_draft_fingerprint(v_draft.title, v_draft.body) then
    raise exception 'the % draft changed since it was reviewed', p_kind
      using errcode = 'check_violation', constraint = 'legal_publish_draft_changed';
  end if;

  v_placeholders := legal_placeholders(v_draft.title || E'\n' || v_draft.body);
  if cardinality(v_placeholders) > 0 then
    raise exception 'the % draft still has placeholders: %', p_kind, array_to_string(v_placeholders, ', ')
      using errcode = 'check_violation', constraint = 'legal_publish_placeholder';
  end if;

  -- Two versions of one kind never take effect at the same instant
  -- (legal_documents_kind_effective_key backs this up under a race).
  v_effective := greatest(v_effective, now());
  if exists (select 1 from legal_documents where kind = p_kind and published_at = v_effective) then
    raise exception 'a % version already takes effect at %', p_kind, v_effective
      using errcode = 'check_violation', constraint = 'legal_publish_same_instant';
  end if;

  insert into legal_documents (kind, version, published_at, url, title, body, published_by)
  values (
    p_kind, v_version, v_effective,
    case p_kind
      when 'terms'          then '/termos'
      when 'privacy'        then '/privacidade'
      when 'cancellation'   then '/cancelamento'
      when 'supplier_terms' then '/condicoes-fornecedores'
      when 'cookies'        then '/cookies'
      when 'content_rules'  then '/regras-de-conteudo'
    end,
    btrim(v_draft.title), v_draft.body, auth.uid()
  )
  returning id into v_id;

  -- The text itself stays in legal_documents; the trail records which
  -- version, when it takes effect, and a fingerprint of what was published.
  insert into audit_log (actor_id, target_type, target_id, before, after, note)
  values (auth.uid(), 'legal_document', v_id, '{}'::jsonb,
          jsonb_build_object('created', true, 'kind', p_kind, 'version', v_version,
                             'effective_at', v_effective,
                             'title', btrim(v_draft.title),
                             'draft_fingerprint', p_draft_fingerprint,
                             'body_md5', md5(v_draft.body), 'body_length', char_length(v_draft.body)),
          'published');
  return v_id;
end $$;

comment on function publish_legal_document(text, text, text, timestamptz) is
  'Publishes the draft of one kind as a new, immutable legal_documents version taking effect at '
  'p_effective_at (now, or later within a year). Administrators with an aal2 session only. Refuses '
  'a draft whose legal_draft_fingerprint() is not p_draft_fingerprint (changed since review), an '
  'empty draft, one with a [PLACEHOLDER], and a second version at the same instant. Writes audit_log.';

revoke all on function publish_legal_document(text, text, text, timestamptz) from public, anon;
grant execute on function publish_legal_document(text, text, text, timestamptz) to authenticated;

-- Trigger functions; nobody calls them directly.
revoke all on function legal_drafts_stamp() from public, anon, authenticated;
revoke all on function legal_drafts_audit() from public, anon, authenticated;

-- ---- 8. registering a business needs the supplier terms in force -----------
-- lib/onboarding.ts records the acceptance and then inserts the business,
-- in one transaction. This holds the rule for every other way in, such as
-- a direct PostgREST insert: while a supplier_terms version is in force,
-- whoever registers a business must have accepted that version at
-- supplier registration. Administrators acting for themselves too; the
-- service role and migrations pass (acting_as_end_user(), 0031).
-- INVOKER: the person reads their own acceptances under RLS.
create or replace function providers_require_supplier_terms()
returns trigger language plpgsql set search_path = public as $$
declare
  v_doc uuid;
begin
  if not acting_as_end_user() then
    return new;
  end if;
  select id into v_doc from legal_current where kind = 'supplier_terms';
  if v_doc is null then
    return new;
  end if;
  if not exists (select 1 from legal_acceptances
                  where profile_id = new.owner_id and document_id = v_doc and context = 'supplier_signup') then
    raise exception 'registering a business needs the supplier terms in force accepted first'
      using errcode = 'check_violation', constraint = 'providers_supplier_terms_accepted';
  end if;
  return new;
end $$;

create trigger providers_require_supplier_terms
  before insert on providers
  for each row execute function providers_require_supplier_terms();

revoke all on function providers_require_supplier_terms() from public, anon, authenticated;

-- ─────────────── 0062_table_grants.sql ───────────────
-- =====================================================================
-- 0062 — table grants match intent (slice 55c)
--
-- Supabase sets default privileges in schema public, for role postgres
-- (our migration runner) and for supabase_admin: every table is born with
-- arwdDxtm (SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER,
-- MAINTAIN) for anon, authenticated and service_role, and every sequence
-- with rwU for anon and authenticated. 0012's narrower defaults sit on
-- top of that and remove nothing. Checked read-only on live, 8 Dec 2026:
-- anon could TRUNCATE 43 tables and UPDATE 24, authenticated could
-- TRUNCATE 46.
--
-- TRUNCATE skips row-level security. Nothing reaches it through PostgREST
-- today, but grants are the second wall, and they should say what 0012
-- meant: visitors read and insert, signed-in users read and write under
-- RLS, and nobody but the owner and service_role empties a table.
--
-- Every sweeping statement here is "on all tables/sequences in schema
-- public", never a list, so it is right whatever tables exist when it
-- runs. "All tables" includes views, materialized views and partitioned
-- and foreign tables.
--
-- service_role and the owner keep everything. authenticated keeps SELECT,
-- INSERT, UPDATE and DELETE as they are (RLS and the column grants from
-- 0052 and 0058 govern those), with two narrow exceptions, both writes no
-- user path makes:
--   * views that run as their owner (no security_invoker: legal_current,
--     provider_health today) lose INSERT, UPDATE and DELETE for anon and
--     authenticated. Such a view skips the base table's RLS, so if it were
--     ever auto-updatable a signed-in user could write through it
--     unchecked (section 2b);
--   * newsletter_consent_events, the consent ledger, loses INSERT for anon
--     and authenticated, and its "with check (true)" insert policy goes.
--     Only lib/newsletter.ts writes it, as service_role (section 2c).
--
-- Nothing run as anon or authenticated needs what is removed (checked
-- for slice 55c, see spec/slices/55c-table-grants.md):
--   * no LOCK TABLE runs as anon. lib/taxonomy.ts takes SHARE mode as an
--     administrator (authenticated), which needs UPDATE, DELETE, TRUNCATE
--     or MAINTAIN; authenticated keeps table-level UPDATE and DELETE on
--     providers, services and quote_requests;
--   * no materialized view exists, so nothing refreshes one;
--   * no session role creates a trigger or a foreign key. Foreign-key
--     checks run as the table owner and need no REFERENCES from the caller;
--   * no anon path updates, deletes, locks rows (FOR UPDATE / FOR SHARE)
--     or uses ON CONFLICT DO UPDATE. The three anon writes are INSERTs
--     into events, newsletter_subscribers and support_requests, and their
--     triggers only set updated_at on the new row or are SECURITY DEFINER.
--
-- Reversible by re-granting in a new migration, but only the table and
-- privilege a broken path needs: the spec explains why a sweeping
-- "grant ... on all tables" would give more than existed before 0062.
-- =====================================================================

-- ---- 1. nobody but the owner and service_role empties, references, ----
--         triggers or maintains a table
revoke truncate, references, trigger on all tables in schema public from anon, authenticated;

-- MAINTAIN exists from Postgres 17 (live and CI run 17).
do $$
begin
  if current_setting('server_version_num')::int >= 170000 then
    execute 'revoke maintain on all tables in schema public from anon, authenticated';
  end if;
end $$;

-- ---- 2. visitors read and insert only (0012's intent) -----------------
-- No exceptions. Every UPDATE or DELETE policy in public is either for
-- authenticated or for PUBLIC with a condition anon can never meet
-- (auth.uid(), is_admin(), owns_provider(), owns_quote_request(), or an
-- owner check on a parent row), and no asVisitor path updates or deletes.
-- tests/sql/20_table_grants.sql keeps that allowlist, empty.
revoke update, delete on all tables in schema public from anon;

-- ---- 2b. nobody writes through a view that runs as its owner ----------
-- Such a view reads and writes the base table with the owner's rights, so
-- the caller's RLS never applies. None is meant to be written; the
-- security_invoker views (written, where written, under the caller's RLS)
-- keep their grants. Every such view in public is found here, whatever
-- exists when this runs. tests/sql/20_table_grants.sql holds new ones to
-- the same rule, because a new view is still born with the default ACL's
-- writes (a default ACL cannot tell a view from a table).
do $$
declare v regclass;
begin
  for v in
    select c.oid::regclass
      from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'v'
       and not exists (select 1 from unnest(coalesce(c.reloptions, '{}')) o
                        where lower(o) in ('security_invoker=true', 'security_invoker=on',
                                           'security_invoker=1', 'security_invoker=yes'))
  loop
    execute format('revoke insert, update, delete on %s from anon, authenticated', v);
  end loop;
end $$;

-- ---- 2c. the consent ledger is written by the server only -------------
-- 0011 let anyone insert into newsletter_consent_events ("with check
-- (true)"), so a visitor could forge a consent record. lib/newsletter.ts
-- recordConsent() writes it as service_role, which bypasses RLS and keeps
-- its grants; no visitor or user path writes it.
revoke insert on newsletter_consent_events from anon, authenticated;
drop policy if exists newsletter_consent_insert on newsletter_consent_events;

-- ---- 3. sequences: no setval for session roles ------------------------
-- UPDATE on a sequence allows setval(). USAGE (nextval, which identity and
-- serial defaults call) and SELECT stay.
revoke update on all sequences in schema public from anon, authenticated;

-- ---- 4. tables created from now on are born correct -------------------
-- A default ACL revoke only subtracts from the entry of the role it names
-- (here the current role, the migration runner: postgres on live), in
-- schema public. That is where Supabase's grant to anon and authenticated
-- sits, so the subtraction leaves anon=ar and authenticated=arwd for new
-- tables. tests/sql/20_table_grants.sql creates a table after every
-- migration and checks what it is born with.
alter default privileges in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;
alter default privileges in schema public
  revoke update, delete on tables from anon;
alter default privileges in schema public
  revoke update on sequences from anon, authenticated;

do $$
begin
  if current_setting('server_version_num')::int >= 170000 then
    execute 'alter default privileges in schema public revoke maintain on tables from anon, authenticated';
  end if;
end $$;

-- supabase_admin's own default entry matters only for tables supabase_admin
-- itself creates in public; our migrations never do. On live the runner
-- (postgres) is not a member of supabase_admin, so this is refused there
-- and only noted. Locally there is no such role.
do $$
begin
  alter default privileges for role supabase_admin in schema public
    revoke truncate, references, trigger on tables from anon, authenticated;
  alter default privileges for role supabase_admin in schema public
    revoke update, delete on tables from anon;
  alter default privileges for role supabase_admin in schema public
    revoke update on sequences from anon, authenticated;
  if current_setting('server_version_num')::int >= 170000 then
    execute 'alter default privileges for role supabase_admin in schema public revoke maintain on tables from anon, authenticated';
  end if;
exception
  when insufficient_privilege then
    raise notice '0062: supabase_admin''s default privileges left as they are (the migration role is not a member of supabase_admin)';
  when undefined_object then
    raise notice '0062: no supabase_admin role here; nothing to change for it';
end $$;

-- ─────────────── 0063_reports.sql ───────────────
-- =====================================================================
-- 0063 — reports: verified accounts file directly, visitors confirm by
-- email; nobody chooses who the reporter is (slice 58)
--
-- 0011 gave reports the policy reports_insert_any, "for insert with check
-- (true)". Anyone, visitor or signed-in, could insert a report with ANY
-- reporter_id, and the admin queue (lib/admin.ts reportQueue) shows that
-- account's email as the reporter: one person could put another's name on
-- a denúncia. Nothing in the app inserts a report today (checked for
-- slice 58), so closing the direct insert breaks no screen.
--
-- From here on there are exactly two ways into reports, both functions:
--   * file_report(), for a signed-in account whose email is verified. It
--     sets reporter_id = auth.uid() itself, checks the target is one the
--     caller may report and refuses a second open report of the same
--     target by the same person;
--   * a visitor gives an email address. request_report_confirmation()
--     holds the report in report_confirmations (service_role only) and the
--     server mails a link; confirm_report() turns it into a report with
--     reporter_email set when the link is used. Both are service_role
--     only: the server is the visitor's only door.
--
-- Retention (spec/slices/58-reports.md): a pending report lives for the
-- hours the server passes (24) and is deleted at expiry; a visitor's email
-- on a report is cleared a number of days (90) after the report is
-- resolved. purge_report_data() does both, from the scheduled job. The
-- numbers live in lib/report-labels.ts (REPORT_RULES) and are passed in.
--
-- Limits: file_report() counts each account's reports itself (5 an hour,
-- 20 a day, mirrored in REPORT_RULES), because a signed-in user can call
-- it straight through PostgREST with their own JWT and skip anything the
-- server counts. request_report_confirmation() counts each mailbox (3 an
-- hour, 10 a day, also in REPORT_RULES) in the same call that holds the
-- report, so a spent allowance costs the same work as a fresh one. The
-- per-IP limit is the server's (lib/rate-limit.ts).
--
-- What a visitor is told never depends on whether that email already
-- reported the target: request_report_confirmation() holds every report
-- and the server mails every link (within the mailbox's allowance, which
-- never shows either). Only whoever opens the link learns it was a
-- duplicate. Otherwise the form would be a yes/no oracle a supplier could
-- feed its clients' addresses to (slice 58 review).
--
-- An account report names its reporter by profiles.email, so that column
-- must be the address the person signs in with: from here a user can no
-- longer rewrite it (profiles_guard_account), and any rewritten before is
-- put back from auth.users (section 0, slice 58 review).
--
-- Apply BEFORE the deploy. The build running today inserts no report, and
-- its admin queue reads and resolves as before (tests/migration-0063.sh);
-- the new build calls file_report() and reads reporter_email, which only
-- exist from here.
-- =====================================================================

-- ---- 0. the account a report names is the account that signed in --------
-- file_report() names the reporter by profiles.email, and the admin queue
-- shows that address as a verified reporter. Until here a signed-in user
-- could rewrite their own profiles.email (profiles_self_update, and the
-- column grant) to any address, an NGUEZA staff address included, and then
-- report "as" that address. The real address lives in auth.users and is
-- copied by 0016's handle_auth_user_updated(), a SECURITY DEFINER trigger
-- that this guard lets through (current_user is then its owner). So the
-- email joins status and the verified flags as something only an
-- administrator or a server path may change.
create or replace function profiles_guard_account()
returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') and not is_admin()
     and (new.status         is distinct from old.status
       or new.email          is distinct from old.email
       or new.email_verified is distinct from old.email_verified
       or new.phone_verified is distinct from old.phone_verified
       or new.deleted_at     is distinct from old.deleted_at) then
    raise exception 'only an administrator may change an account''s email, status or verification'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

revoke all on function profiles_guard_account() from public, anon, authenticated;

-- An address rewritten before 0063 goes back to the one the person signs
-- in with (scripts/live-migration-status.sh counts them first, read-only).
-- No audit row: profiles_audit watches status and role only.
--
-- Two steps, because profiles_email_key is checked row by row: if B moved
-- its profile email away and D then took B's real address, one UPDATE
-- would restore B onto an address D still holds and abort 0063. So every
-- drifted row first moves to an address nobody can hold (the .invalid
-- top-level domain is reserved, and the id makes it unique), and only
-- then takes its auth address. Both in this migration's transaction.
update profiles p
   set email = p.id::text || '@restore.invalid'
  from auth.users u
 where u.id = p.id and u.email is not null and p.email is distinct from u.email;
update profiles p
   set email = u.email
  from auth.users u
 where u.id = p.id and u.email is not null and p.email is distinct from u.email;

-- ---- 1. who reported ----------------------------------------------------
-- An account (reporter_id) or a confirmed email (reporter_email), never
-- both. Both null: an old anonymous row, or an account since deleted
-- (on delete set null), or an email cleared after retention.
alter table reports add column reporter_email citext;
alter table reports add constraint reports_one_reporter
  check (reporter_id is null or reporter_email is null);
-- A bare address only: no display name, comment, list or quoting
-- ("x<a@b.c>", "(c)a@b.c", "a,b@c.d"), which a mailer would parse into a
-- different mailbox than the string the limits and the duplicate check
-- see. Same pattern as lib/report-labels.ts REPORT_EMAIL and as
-- report_confirmations below.
alter table reports add constraint reports_reporter_email_shape
  check (reporter_email is null or (char_length(reporter_email) between 3 and 254
         and reporter_email ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'));
-- The form allows 1000 characters of detail, and both functions below
-- refuse more. Not a table constraint: Postgres checks a constraint on
-- every UPDATE, even a NOT VALID one, so a longer detail written before
-- 0063 (the open insert allowed any length) would make that report
-- impossible to resolve.

-- Whether the database established who reported. True only for a row
-- written by file_report() (the session's account) or confirm_report()
-- (an email whose owner opened the link). Every row from before 0063 is
-- false: reports_insert_any let anyone write any reporter_id, so the
-- account on an old row may not be the person who reported. The admin
-- queue says so.
alter table reports add column reporter_verified boolean not null default false;
comment on column reports.reporter_verified is
  'True when the reporter was established by file_report() or confirm_report() (slice 58). False '
  'for rows from before 0063, whose reporter_id anyone could choose.';

comment on column reports.reporter_email is
  'A visitor''s confirmed email (slice 58). Admins only (reports_admin_read). Cleared by '
  'purge_report_data() a retention period after the report is resolved.';

-- One OPEN report per reporter per target. A resolved one does not count:
-- the same person may report the same thing again later. Nor does a row
-- from before 0063 (reporter_verified false): anyone could have written it
-- in this account's name, and it must not answer "duplicate" to the
-- account's own report. That is also why 0063 needs no pre-flight over
-- old duplicates: none of them is in this index.
create unique index reports_one_open_per_account
  on reports (reporter_id, target_type, target_id)
  where status in ('open', 'reviewing') and reporter_id is not null and reporter_verified;
-- citext: the same address in any case is the same reporter.
create unique index reports_one_open_per_email
  on reports (reporter_email, target_type, target_id)
  where status in ('open', 'reviewing') and reporter_email is not null;
-- The retention sweep's lookup.
create index reports_email_retention_idx
  on reports (resolved_at) where reporter_email is not null;

-- ---- 2. nobody inserts directly -------------------------------------------
drop policy if exists reports_insert_any on reports;
revoke insert on reports from anon, authenticated;

-- ---- 3. a visitor's report, waiting for its email to be confirmed ---------
create table report_confirmations (
  id           uuid primary key default gen_random_uuid(),
  -- sha256 of the token mailed to the visitor, hex. The token itself is
  -- never stored: a leaked table confirms nothing.
  token_hash   text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  email        citext not null
                 check (char_length(email) between 3 and 254
                        and email ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  -- A visitor may report what the public sees; a booking only by its parties.
  target_type  text not null check (target_type in ('provider', 'review', 'media')),
  target_id    uuid not null,
  reason       text not null check (reason in
                 ('fake_listing', 'misleading_photos', 'fake_review',
                  'no_show', 'offensive', 'wrong_info', 'other')),
  detail       text check (detail is null or char_length(detail) <= 1000),
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  confirmed_at timestamptz,
  report_id    uuid references reports(id) on delete set null,
  constraint report_confirmations_window
    check (expires_at > created_at and expires_at <= created_at + interval '7 days')
);

create index report_confirmations_expiry_idx on report_confirmations (expires_at);

comment on table report_confirmations is
  'A visitor''s report waiting for its email to be confirmed (slice 58). service_role only: '
  'RLS on, no policy, no grant to anon or authenticated. Deleted at expires_at by purge_report_data().';

alter table report_confirmations enable row level security;
-- No policy on purpose (tests/sql/10_catalog_rules.sql names it), and no
-- grant either: what a table is born with after 0062 still lets anon and
-- authenticated insert, which RLS alone would then have to refuse.
revoke all on report_confirmations from anon, authenticated;

-- ---- 4. what may be reported, by whom --------------------------------------
-- p_reporter null: a visitor. Public things only: a published supplier, a
-- published review of one, a photo of one. A booking only by its client or
-- the owner of its supplier. Not SECURITY DEFINER and callable by no
-- session role: it runs inside the functions below, as their owner.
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
      select 1 from media m where m.id = p_target_id and provider_is_public(m.provider_id))
    when 'booking' then p_reporter is not null and exists (
      select 1 from bookings b
       where b.id = p_target_id
         and (b.client_id = p_reporter
              or exists (select 1 from providers p where p.id = b.provider_id and p.owner_id = p_reporter)))
    else false
  end;
$$;

revoke all on function report_target_ok(text, uuid, uuid) from public, anon, authenticated;

-- One mailbox, however it is spelt: lower case, without a +tag, and for
-- Gmail without dots (Gmail delivers all of those to the same inbox).
-- confirm_report() uses it so one person cannot hold several open reports
-- of one target under variants of one address, and
-- request_report_confirmation() keys the per-mailbox limit on it.
-- Callable by no session role, like report_target_ok().
create or replace function report_email_key(p_email text)
returns text
language sql
immutable
strict
set search_path = pg_catalog
as $$
  select case when s.domain in ('gmail.com', 'googlemail.com')
              then replace(s.local, '.', '') || '@gmail.com'
              else s.local || '@' || s.domain end
    from (select split_part(split_part(lower(btrim(p_email)), '@', 1), '+', 1) as local,
                 split_part(lower(btrim(p_email)), '@', 2) as domain) s;
$$;

revoke all on function report_email_key(text) from public, anon, authenticated;

-- ---- 5. an account files a report ------------------------------------------
-- Returns 'filed'; 'duplicate' when this person already has an open
-- report of this target; 'limited' once the account has reported 5 times
-- this hour or 20 today (REPORT_RULES.accountPerHour / accountPerDay;
-- every call that gets this far counts, a duplicate included). Refusals
-- are named (constraint = ...) so the server can say which:
-- report_needs_account, report_needs_verified_email,
-- report_target_invalid, report_detail_too_long, report_reason_invalid.
--
-- The limit is here, not only in the server, because authenticated can
-- call this function directly. Bucket names and key hashing are
-- lib/rate-limit.ts's (sha256 of bucket, a zero byte, the key), so both
-- sides would count in the same rate_limit_hits rows.
create or replace function file_report(
  p_target_type text, p_target_id uuid, p_reason text, p_detail text default null
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_profile  profiles%rowtype;
  -- A browser sends a textarea's line breaks as CRLF; count each as one.
  v_detail   text := nullif(btrim(replace(coalesce(p_detail, ''), E'\r\n', E'\n')), '');
  v_id       uuid;
begin
  if v_uid is null then
    raise exception 'sign in to report'
      using errcode = 'insufficient_privilege', constraint = 'report_needs_account';
  end if;
  select * into v_profile from profiles where id = v_uid;
  if not found or v_profile.status <> 'active' then
    raise exception 'only an active account may report'
      using errcode = 'insufficient_privilege', constraint = 'report_needs_account';
  end if;
  if not v_profile.email_verified then
    raise exception 'confirm your email before reporting'
      using errcode = 'insufficient_privilege', constraint = 'report_needs_verified_email';
  end if;
  if p_reason is null or p_reason not in ('fake_listing', 'misleading_photos', 'fake_review',
                                          'no_show', 'offensive', 'wrong_info', 'other') then
    raise exception 'unknown reason %', p_reason
      using errcode = 'check_violation', constraint = 'report_reason_invalid';
  end if;
  if char_length(coalesce(v_detail, '')) > 1000 then
    raise exception 'a report''s detail has at most 1000 characters'
      using errcode = 'check_violation', constraint = 'report_detail_too_long';
  end if;
  if p_target_id is null or not report_target_ok(p_target_type, p_target_id, v_uid) then
    raise exception 'nothing to report here'
      using errcode = 'check_violation', constraint = 'report_target_invalid';
  end if;

  if not rate_limit_hit('report:account:h',
           encode(sha256(convert_to('report:account:h', 'UTF8') || '\x00'::bytea || convert_to(v_uid::text, 'UTF8')), 'hex'),
           5, 3600)
     or not rate_limit_hit('report:account:d',
           encode(sha256(convert_to('report:account:d', 'UTF8') || '\x00'::bytea || convert_to(v_uid::text, 'UTF8')), 'hex'),
           20, 86400) then
    return 'limited';
  end if;

  insert into reports (reporter_id, reporter_verified, target_type, target_id, reason, detail)
  values (v_uid, true, p_target_type, p_target_id, p_reason, v_detail)
  on conflict (reporter_id, target_type, target_id)
     where status in ('open', 'reviewing') and reporter_id is not null and reporter_verified
  do nothing
  returning id into v_id;

  return case when v_id is null then 'duplicate' else 'filed' end;
end $$;

comment on function file_report(text, uuid, text, text) is
  'The only way a signed-in account files a report (slice 58). reporter_id is auth.uid(); the '
  'account must be active with a verified email; the target must be reportable by it '
  '(report_target_ok). Returns filed; duplicate when its own report of the target is still open; '
  'limited past 5 an hour or 20 a day.';

revoke all on function file_report(text, uuid, text, text) from public, anon;
grant execute on function file_report(text, uuid, text, text) to authenticated;

-- ---- 6. a visitor's report waits for its email ------------------------------
-- The server generates the token and passes only its hash. outcome is
-- 'pending', always: whether or not this email already has an open report
-- of the target (confirm_report() tells the duplicate to whoever opens the
-- link), and whether or not its mailbox is past its allowance. send_mail
-- says whether the server mails the link: false past 3 attempts this hour
-- or 10 today for this mailbox, however spelt (report_email_key;
-- REPORT_RULES.mailboxPerHour / mailboxPerDay).
--
-- Both cases do the same work here, the count and the insert, so neither
-- the answer nor how long it takes tells a prober that an address used
-- the form (slice 58 verification). Past the allowance the report is held
-- like any other, but its link is never mailed, so nobody can confirm it,
-- and the sweep deletes it at its expiry like every pending report.
-- Bucket names and key hashing are lib/rate-limit.ts's. Refusals as
-- file_report's, checked before anything is counted.
create or replace function request_report_confirmation(
  p_email text, p_target_type text, p_target_id uuid, p_reason text, p_detail text,
  p_token_hash text, p_valid_hours integer,
  out outcome text, out send_mail boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email  citext := lower(btrim(coalesce(p_email, '')));
  v_detail text := nullif(btrim(replace(coalesce(p_detail, ''), E'\r\n', E'\n')), '');
  v_key    text;
  v_hour   boolean;
  v_day    boolean;
begin
  if p_reason is null or p_reason not in ('fake_listing', 'misleading_photos', 'fake_review',
                                          'no_show', 'offensive', 'wrong_info', 'other') then
    raise exception 'unknown reason %', p_reason
      using errcode = 'check_violation', constraint = 'report_reason_invalid';
  end if;
  if char_length(coalesce(v_detail, '')) > 1000 then
    raise exception 'a report''s detail has at most 1000 characters'
      using errcode = 'check_violation', constraint = 'report_detail_too_long';
  end if;
  if p_target_type not in ('provider', 'review', 'media')
     or p_target_id is null or not report_target_ok(p_target_type, p_target_id, null) then
    raise exception 'nothing a visitor can report here'
      using errcode = 'check_violation', constraint = 'report_target_invalid';
  end if;

  -- Both windows are counted on every call, as lib/rate-limit.ts allowAll
  -- does: an attempt refused by one still uses up the other.
  v_key  := coalesce(report_email_key(v_email::text), '');
  v_hour := rate_limit_hit('report:email:h',
              encode(sha256(convert_to('report:email:h', 'UTF8') || '\x00'::bytea || convert_to(v_key, 'UTF8')), 'hex'),
              3, 3600);
  v_day  := rate_limit_hit('report:email:d',
              encode(sha256(convert_to('report:email:d', 'UTF8') || '\x00'::bytea || convert_to(v_key, 'UTF8')), 'hex'),
              10, 86400);

  insert into report_confirmations (token_hash, email, target_type, target_id, reason, detail, expires_at)
  values (p_token_hash, v_email, p_target_type, p_target_id, p_reason, v_detail,
          now() + make_interval(hours => p_valid_hours));
  outcome   := 'pending';
  send_mail := v_hour and v_day;
end $$;

comment on function request_report_confirmation(text, text, uuid, text, text, text, integer) is
  'A visitor''s report, held until its email is confirmed (slice 58). service_role only. outcome is '
  'pending whether or not the email already reported the target (confirm_report says so) and whether '
  'or not its mailbox is past 3 an hour / 10 a day; send_mail is false past that, and the server then '
  'mails nothing. Same work either way.';

revoke all on function request_report_confirmation(text, text, uuid, text, text, text, integer)
  from public, anon, authenticated;
grant execute on function request_report_confirmation(text, text, uuid, text, text, text, integer)
  to service_role;

-- ---- 7. the link is used --------------------------------------------------
-- Returns 'confirmed', 'duplicate' (the same mailbox, however spelt,
-- already has an open report of the target), 'expired', 'gone' (the
-- target is no longer public) or 'unknown'. A second click while the link
-- is valid repeats the first answer and writes nothing. The row stays
-- until its expiry, then the sweep deletes it, confirmed or not (it holds
-- the email); a press after that says 'unknown', like any spent link.
create or replace function confirm_report(p_token_hash text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row report_confirmations%rowtype;
  v_id  uuid;
  v_key text;
begin
  select * into v_row from report_confirmations where token_hash = p_token_hash for update;
  if not found then
    return 'unknown';
  end if;
  if v_row.confirmed_at is not null then
    return case when v_row.report_id is null then 'duplicate' else 'confirmed' end;
  end if;
  if v_row.expires_at <= now() then
    return 'expired';
  end if;
  if not report_target_ok(v_row.target_type, v_row.target_id, null) then
    return 'gone';
  end if;

  -- Two links for one target under variants of one mailbox, confirmed at
  -- once, must not both pass the check below: serialise on the pair.
  v_key := report_email_key(v_row.email::text);
  perform pg_advisory_xact_lock(
    hashtextextended('report_confirm:' || v_key || ':' || v_row.target_type || ':' || v_row.target_id::text, 0));
  if exists (select 1 from reports r
              where r.target_type = v_row.target_type and r.target_id = v_row.target_id
                and r.status in ('open', 'reviewing') and r.reporter_email is not null
                and report_email_key(r.reporter_email::text) = v_key) then
    update report_confirmations set confirmed_at = now(), report_id = null where id = v_row.id;
    return 'duplicate';
  end if;

  -- reports_one_open_per_email stays the backstop for the exact address.
  insert into reports (reporter_email, reporter_verified, target_type, target_id, reason, detail)
  values (v_row.email, true, v_row.target_type, v_row.target_id, v_row.reason, v_row.detail)
  on conflict (reporter_email, target_type, target_id)
     where status in ('open', 'reviewing') and reporter_email is not null
  do nothing
  returning id into v_id;

  update report_confirmations set confirmed_at = now(), report_id = v_id where id = v_row.id;
  return case when v_id is null then 'duplicate' else 'confirmed' end;
end $$;

comment on function confirm_report(text) is
  'Turns a confirmed visitor report into a report with reporter_email (slice 58). service_role only. '
  'Idempotent while the link is valid: a second call with the same token repeats the first answer '
  'and writes nothing. After expires_at the sweep deletes the row and the answer is unknown.';

revoke all on function confirm_report(text) from public, anon, authenticated;
grant execute on function confirm_report(text) to service_role;

-- ---- 8. retention ------------------------------------------------------------
create or replace function purge_report_data(p_email_retention_days integer)
returns table (pending_deleted integer, emails_cleared integer)
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_email_retention_days is null or p_email_retention_days < 1 then
    raise exception 'a retention period of at least one day'
      using errcode = 'check_violation';
  end if;
  delete from report_confirmations where expires_at <= now();
  get diagnostics pending_deleted = row_count;
  -- Not an audited column (reports_audit watches status, resolved_by and
  -- resolution_note), so this writes no audit row.
  update reports set reporter_email = null
   where reporter_email is not null
     and status in ('upheld', 'dismissed')
     and resolved_at < now() - make_interval(days => p_email_retention_days);
  get diagnostics emails_cleared = row_count;
  return next;
end $$;

comment on function purge_report_data(integer) is
  'Scheduled job (slice 58): deletes expired pending visitor reports and clears visitor emails on '
  'reports resolved more than p_email_retention_days ago. service_role only.';

revoke all on function purge_report_data(integer) from public, anon, authenticated;
grant execute on function purge_report_data(integer) to service_role;

-- ─────────────── 0064_report_mail_ip_limit.sql ───────────────
-- =====================================================================
-- 0064 — a visitor report's confirmation mails, counted per IP
-- (slice 58b)
--
-- 0063 caps the confirmation mail one MAILBOX receives (3 an hour, 10 a
-- day, every attempt counted), and the server caps the ATTEMPTS one IP
-- makes (report:ip:h / :d, 10 an hour, 40 a day, lib/rate-limit.ts). An
-- IP could still have the form send up to 10 mails an hour, 40 a day, to
-- as many different addresses as it typed: the form as a mail cannon
-- that spends NGUEZA's sending reputation, from ngueza.co.ao, on
-- addresses that never asked for anything.
--
-- From here request_report_confirmation() also holds a per-IP allowance
-- of mails ACTUALLY SENT: 3 an hour, 10 a day (REPORT_RULES.mailPerIpHour
-- / mailPerIpDay; LIMITS.reportMailIpHour / reportMailIpDay). Only a call
-- that answers send_mail = true counts; an attempt whose mailbox is spent,
-- or whose IP has already had its mails, costs that IP nothing. It is in
-- the database, next to the mailbox allowance and in the same call, for
-- the reasons 0063 gives for that one: the decision to mail is one place,
-- and a spent allowance costs the same work as a fresh one.
--
-- Same work, so the same time: whatever the mailbox's and the IP's state,
-- the call runs the same statements. Both IP windows are created if new
-- (hits 0), locked, read, and then both updated, by one or by zero. So the
-- visitor's answer ('pending', always) and how long it takes still tell
-- nobody whether a mail went, and the server still mails after the
-- response (lib/reports.ts, after()).
--
-- The key is the IP the server reads (lib/rate-limit.ts clientIp), hashed
-- as lib/rate-limit.ts hashes every key: sha256 of the bucket, a zero
-- byte and the trimmed, lower-cased value. The table never holds the raw
-- address. A missing IP is NOT a free pass: it is the key 'unknown', one
-- allowance shared by every request that arrives without one. On Vercel
-- the edge always sets x-real-ip, so that is a misrouted request (or a
-- local dev server); sharing one small allowance means stripping the
-- header buys an attacker nothing, at worst stops mail for others in the
-- same state, and never sends more.
--
-- Two windows must agree before either counts, so the check and the count
-- are one locked step, not rate_limit_hit() twice: counting the hour and
-- then finding the day spent would charge the hour for a mail never sent.
-- Locks are taken in one order (mailbox hour, mailbox day, IP hour, IP
-- day), so two calls never wait on each other in a circle.
--
-- The new parameter comes last, with a default: the build running today
-- calls the function with 7 arguments, which still resolve here (its
-- requests then share the 'unknown' allowance until the deploy). Apply
-- BEFORE the deploy; the new build passes the IP and needs the 8th
-- parameter. tests/migration-0064.sh rehearses both.
-- =====================================================================

drop function request_report_confirmation(text, text, uuid, text, text, text, integer);

create function request_report_confirmation(
  p_email text, p_target_type text, p_target_id uuid, p_reason text, p_detail text,
  p_token_hash text, p_valid_hours integer, p_ip text default null,
  out outcome text, out send_mail boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email   citext := lower(btrim(coalesce(p_email, '')));
  v_detail  text := nullif(btrim(replace(coalesce(p_detail, ''), E'\r\n', E'\n')), '');
  v_key     text;
  v_hour    boolean;
  v_day     boolean;
  -- The per-IP allowance of mails sent (REPORT_RULES.mailPerIpHour /
  -- mailPerIpDay). Bucket names are LIMITS.reportMailIpHour / Day's.
  v_ip      text := coalesce(nullif(lower(btrim(p_ip)), ''), 'unknown');
  v_ip_hkey text;
  v_ip_dkey text;
  v_ip_hwin timestamptz := to_timestamp(floor(extract(epoch from now()) / 3600) * 3600);
  v_ip_dwin timestamptz := to_timestamp(floor(extract(epoch from now()) / 86400) * 86400);
  v_ip_hits_h integer;
  v_ip_hits_d integer;
begin
  if p_reason is null or p_reason not in ('fake_listing', 'misleading_photos', 'fake_review',
                                          'no_show', 'offensive', 'wrong_info', 'other') then
    raise exception 'unknown reason %', p_reason
      using errcode = 'check_violation', constraint = 'report_reason_invalid';
  end if;
  if char_length(coalesce(v_detail, '')) > 1000 then
    raise exception 'a report''s detail has at most 1000 characters'
      using errcode = 'check_violation', constraint = 'report_detail_too_long';
  end if;
  if p_target_type not in ('provider', 'review', 'media')
     or p_target_id is null or not report_target_ok(p_target_type, p_target_id, null) then
    raise exception 'nothing a visitor can report here'
      using errcode = 'check_violation', constraint = 'report_target_invalid';
  end if;

  -- The mailbox, as 0063: both windows counted on every call, as
  -- lib/rate-limit.ts allowAll does.
  v_key  := coalesce(report_email_key(v_email::text), '');
  v_hour := rate_limit_hit('report:email:h',
              encode(sha256(convert_to('report:email:h', 'UTF8') || '\x00'::bytea || convert_to(v_key, 'UTF8')), 'hex'),
              3, 3600);
  v_day  := rate_limit_hit('report:email:d',
              encode(sha256(convert_to('report:email:d', 'UTF8') || '\x00'::bytea || convert_to(v_key, 'UTF8')), 'hex'),
              10, 86400);

  -- The IP: mails sent, not attempts. Create both windows if new, lock
  -- them, decide, then count one into both only if the mail goes. Every
  -- statement runs whatever the outcome.
  v_ip_hkey := encode(sha256(convert_to('report:mailip:h', 'UTF8') || '\x00'::bytea || convert_to(v_ip, 'UTF8')), 'hex');
  v_ip_dkey := encode(sha256(convert_to('report:mailip:d', 'UTF8') || '\x00'::bytea || convert_to(v_ip, 'UTF8')), 'hex');
  insert into rate_limit_hits (bucket, key, window_start, hits)
  values ('report:mailip:h', v_ip_hkey, v_ip_hwin, 0),
         ('report:mailip:d', v_ip_dkey, v_ip_dwin, 0)
  on conflict (bucket, key, window_start) do nothing;
  select hits into v_ip_hits_h from rate_limit_hits
   where bucket = 'report:mailip:h' and key = v_ip_hkey and window_start = v_ip_hwin
     for update;
  select hits into v_ip_hits_d from rate_limit_hits
   where bucket = 'report:mailip:d' and key = v_ip_dkey and window_start = v_ip_dwin
     for update;

  send_mail := v_hour and v_day and v_ip_hits_h < 3 and v_ip_hits_d < 10;

  update rate_limit_hits set hits = hits + send_mail::integer
   where (bucket, key, window_start) in (('report:mailip:h', v_ip_hkey, v_ip_hwin),
                                         ('report:mailip:d', v_ip_dkey, v_ip_dwin));

  insert into report_confirmations (token_hash, email, target_type, target_id, reason, detail, expires_at)
  values (p_token_hash, v_email, p_target_type, p_target_id, p_reason, v_detail,
          now() + make_interval(hours => p_valid_hours));
  outcome := 'pending';
end $$;

comment on function request_report_confirmation(text, text, uuid, text, text, text, integer, text) is
  'A visitor''s report, held until its email is confirmed (slices 58, 58b). service_role only. outcome '
  'is pending whether or not the email already reported the target (confirm_report says so) and '
  'whether or not a mail goes. send_mail is false past 3 attempts an hour / 10 a day for the mailbox, '
  'or past 3 mails sent an hour / 10 a day for the IP (p_ip; null or blank shares the key unknown); '
  'only a call that answers true counts toward the IP. Same work either way.';

revoke all on function request_report_confirmation(text, text, uuid, text, text, text, integer, text)
  from public, anon, authenticated;
grant execute on function request_report_confirmation(text, text, uuid, text, text, text, integer, text)
  to service_role;

-- ─────────────── 0065_signup_acceptance.sql ───────────────
-- =====================================================================
-- 0065 — every account accepts the terms and states it is 18 or over,
-- whichever way it was created (slice 41c)
--
-- Until here only the email sign-up form recorded acceptance (0042,
-- lib/legal.ts recordSignupAcceptance) and asked for the 18+ statement, and
-- the statement itself was recorded nowhere: the checkbox carried it, the
-- database kept only the terms and privacy rows. An account created with
-- Google skipped both. Owner decision (17 December 2026): after the first
-- sign-in, a one-time screen that cannot be skipped asks for both, and
-- records them exactly as the email form does.
--
-- What this adds:
--   1. age_confirmations: one row per account that stated it is 18 or
--      over, and when. Written by the server at email sign-up and by
--      accept_signup_terms(); no session role inserts, changes or removes
--      a row.
--   2. signup_requirements_missing(profile): what an account still lacks,
--      of 'terms', 'privacy' and 'age'. A kind with no version in force is
--      not required. Any version counts: the screen is one-time, and a
--      new version does not by itself ask everyone again.
--   3. accept_signup_terms(documents, adult): the screen's one write. It
--      records, for the caller only, the missing kinds at the versions the
--      screen showed (refused if one is no longer in force) and the 18+
--      statement, in one transaction.
--   4. require_signup_acceptance(): a BEFORE INSERT trigger on the writes
--      that commit an account to someone else: bookings, quote requests,
--      quote offers, reviews, reports and supplier registration. A signed-in
--      user can reach these through PostgREST with the public anon key and
--      their own token, skipping the app entirely; without this the screen
--      could be skipped with curl.
--
-- Administrators are exempt everywhere (the screen, the trigger): they are
-- NGUEZA's staff accounts, created by scripts/bootstrap-admin.sh or
-- promoted in /admin/utilizadores, and the console must not stop behind a
-- marketplace screen during an incident. A demoted administrator is an
-- ordinary account again and sees the screen.
--
-- No backfill. Every existing account without these records sees the
-- screen once on its next visit, email sign-ups included: the 18+
-- statement was never recorded, and a record cannot be invented from the
-- date the checkbox text changed.
--
-- Apply AFTER the deploy. Once applied, no account may book, ask for
-- quotes, review, report or register a business until it has stated it
-- is 18 or over, and no account has yet (the statement was never
-- recorded): the build running today has no screen, so its people would
-- meet an error page. The slice-41c build works on a database without
-- 0065 (lib/legal.ts acceptanceSchemaReady: until it is applied, nobody
-- is asked, as today) and sends each account to the screen from the
-- first request after it is.
-- =====================================================================

-- ---- 1. the 18+ statement --------------------------------------------------
create table age_confirmations (
  profile_id    uuid primary key references profiles(id) on delete cascade,
  confirmed_at  timestamptz not null default now()
);

comment on table age_confirmations is
  'Accounts that stated they are 18 or over, and when (slice 41c). Server-written only.';

alter table age_confirmations enable row level security;
create policy age_confirmations_own_read on age_confirmations
  for select using (profile_id = auth.uid() or is_admin());

-- Read only, for the person and administrators. Nobody but the server
-- writes: accept_signup_terms() (SECURITY DEFINER) and the email sign-up
-- (service_role).
revoke all on age_confirmations from anon, authenticated;
grant select on age_confirmations to authenticated;

-- ---- 2. what an account still lacks ----------------------------------------
-- INVOKER on purpose: as a signed-in user it sees only that user's rows
-- (RLS), so asking about someone else answers "everything", never a fact
-- about them. The server (service_role) and the trigger below ask about
-- the account acting.
create or replace function signup_requirements_missing(p_profile uuid)
returns text[] language sql stable set search_path = public as $$
  select coalesce(array_agg(m.k order by m.ord), '{}')
    from (
      select r.k, r.ord
        from unnest(array['terms', 'privacy']) with ordinality as r(k, ord)
       where exists (select 1 from legal_current c where c.kind = r.k)
         and not exists (
           select 1 from legal_acceptances a join legal_documents d on d.id = a.document_id
            where a.profile_id = p_profile and d.kind = r.k)
      union all
      select 'age', 3
       where not exists (select 1 from age_confirmations g where g.profile_id = p_profile)
    ) m;
$$;

comment on function signup_requirements_missing(uuid) is
  'Of terms, privacy and age, what this account has not yet accepted or stated (slice 41c).';

revoke all on function signup_requirements_missing(uuid) from public, anon;
grant execute on function signup_requirements_missing(uuid) to authenticated, service_role;

-- ---- 3. the screen's write -------------------------------------------------
-- p_documents: the ids of the versions the screen linked to. A kind still
-- missing must be accepted at the version in force now, and that version
-- must be one the screen showed: if a new version took effect in between,
-- the person is asked again rather than recorded against a text they were
-- not shown (signup_acceptance_stale). p_adult must be true while the 18+
-- statement is missing (signup_acceptance_age). Returns what is still
-- missing afterwards: '{}'.
create or replace function accept_signup_terms(p_documents uuid[], p_adult boolean)
returns text[] language plpgsql security definer set search_path = public as $$
declare
  v_uid     uuid := auth.uid();
  v_missing text[];
  v_kind    text;
  v_doc     uuid;
begin
  if v_uid is null then
    raise exception 'sign in first' using errcode = 'insufficient_privilege';
  end if;
  -- One at a time per account: a double press records once.
  perform 1 from profiles where id = v_uid and status = 'active' for update;
  if not found then
    raise exception 'this account is not active' using errcode = 'insufficient_privilege';
  end if;

  v_missing := signup_requirements_missing(v_uid);

  if 'age' = any(v_missing) and p_adult is not true then
    raise exception 'the 18+ statement is required'
      using errcode = 'check_violation', constraint = 'signup_acceptance_age';
  end if;

  foreach v_kind in array v_missing loop
    continue when v_kind = 'age';
    select id into v_doc from legal_current where kind = v_kind;
    if v_doc is null or not (v_doc = any(coalesce(p_documents, '{}'))) then
      raise exception 'the % version in force is not the one shown', v_kind
        using errcode = 'check_violation', constraint = 'signup_acceptance_stale';
    end if;
    insert into legal_acceptances (profile_id, document_id, context)
    values (v_uid, v_doc, 'signup');
  end loop;

  if 'age' = any(v_missing) then
    insert into age_confirmations (profile_id) values (v_uid) on conflict (profile_id) do nothing;
  end if;

  return signup_requirements_missing(v_uid);
end $$;

comment on function accept_signup_terms(uuid[], boolean) is
  'Records the caller''s acceptance of the terms and privacy versions shown and the 18+ statement (slice 41c).';

revoke all on function accept_signup_terms(uuid[], boolean) from public, anon;
grant execute on function accept_signup_terms(uuid[], boolean) to authenticated;

-- ---- 4. the database refuses key writes until then ------------------------
-- The account acting is auth.uid(): a signed-in session writing directly,
-- or through a SECURITY DEFINER function it called (file_report() inserts
-- reports as the function's owner, with the caller's auth.uid()). Visitors
-- (no auth.uid()), the server (service_role) and migrations pass, as do
-- administrators. INVOKER, so is_admin() and auth.uid() are the caller's.
--
-- INSERT only. Each of these creates a commitment towards someone else. A
-- state change to something that already exists (a supplier answering a
-- booking made before this slice) stays possible, so nothing in flight is
-- stranded; the app sends that account to the screen first anyway.
create or replace function require_signup_acceptance()
returns trigger language plpgsql set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or current_user = 'service_role' or is_admin() then
    return new;
  end if;
  if cardinality(signup_requirements_missing(v_uid)) > 0 then
    raise exception 'accept the terms and confirm you are 18 or over first'
      using errcode = 'check_violation', constraint = 'signup_acceptance_required';
  end if;
  return new;
end $$;

revoke all on function require_signup_acceptance() from public, anon, authenticated;

create trigger bookings_require_signup_acceptance
  before insert on bookings for each row execute function require_signup_acceptance();
create trigger quote_requests_require_signup_acceptance
  before insert on quote_requests for each row execute function require_signup_acceptance();
create trigger quote_offers_require_signup_acceptance
  before insert on quote_offers for each row execute function require_signup_acceptance();
create trigger reviews_require_signup_acceptance
  before insert on reviews for each row execute function require_signup_acceptance();
create trigger reports_require_signup_acceptance
  before insert on reports for each row execute function require_signup_acceptance();
create trigger providers_require_signup_acceptance
  before insert on providers for each row execute function require_signup_acceptance();

-- ─────────────── 0066_moderation_hide.sql ───────────────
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
--                bookings already made go on, their parties still reading
--                the supplier's name on them (provider_is_counterparty).
--                An offer it made stays on the client's request but cannot
--                be accepted while the listing is not public (7 below). Suspension, which already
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
           -- Any quoted value, not only [a-z_]: a kind with a digit or a
           -- hyphen added by another slice must survive too.
           select m[1] as v from regexp_matches(v_def, '''([^'']+)''', 'g') m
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
-- visitors, written by nobody but the functions below. Only the columns
-- an owner is told: not who hid or restored it (an administrator's
-- profile id), not the report it came from. Administrators read those
-- through the audit log.
revoke all on content_hides from anon, authenticated;
grant select (id, target_type, target_id, provider_id, reason, hidden_at, restored_at)
  on content_hides to authenticated;

-- ---- 2. is it hidden? ----------------------------------------------------
-- SECURITY DEFINER because it reads content_hides whoever asks. It is
-- callable only by the definer functions and triggers of this migration
-- (and service_role), never by a session role: "was this id hidden by
-- NGUEZA after a report?" is not something a visitor or a competitor may
-- ask of an id they recorded. The public question is media_is_public()
-- below, which answers only "can the public see this photograph?".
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
grant execute on function content_is_hidden(text, uuid) to service_role;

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
-- visitor. Every booking and offer counts, whatever its state: «As minhas
-- reservas» and «Pedidos» list the cancelled, expired and declined ones
-- too, by the supplier's name, and an inner join drops the row without
-- it. What such a client reads is what they read when they booked.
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
-- SECURITY DEFINER for the same reason as resource_is_free: RLS asks it on
-- behalf of visitors, who read no content_hides row (a "not exists" over
-- the table as anon would answer "not hidden" for everything). It answers
-- one public fact: false for a hidden photograph, a photograph of a
-- listing that is not public, and an id that does not exist alike, so it
-- tells nobody which of the three it was.
create or replace function media_is_public(p_media_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from media m
     where m.id = p_media_id
       and provider_is_public(m.provider_id)
       and not exists (select 1 from content_hides h
                        where h.target_type = 'media' and h.target_id = m.id
                          and h.restored_at is null)
  );
$$;

-- anon too: media_public_read asks it for visitors.
revoke all on function media_is_public(uuid) from public, anon, authenticated;
grant execute on function media_is_public(uuid) to anon, authenticated, service_role;

drop policy media_public_read on media;
create policy media_public_read on media
  for select using (
    media_is_public(id) or owns_provider(provider_id) or is_admin()
  );

-- A hidden photograph cannot be made the cover again: the cover is what
-- search shows, and a hidden one would leave the listing without one.
-- SECURITY DEFINER: it asks content_is_hidden(), which no session role
-- may call; it reads nothing back to the caller.
create or replace function media_guard_hidden_cover()
returns trigger
language plpgsql
security definer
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
-- the next VISIBLE one. SECURITY DEFINER now, to ask content_is_hidden();
-- it only ever touches the deleted photograph's own supplier's photos.
create or replace function media_promote_cover()
returns trigger
language plpgsql
security definer
set search_path = public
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

revoke all on function media_promote_cover() from public, anon, authenticated;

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
--
-- While a review is hidden its words and stars are frozen too, for every
-- session role. reviews_guard_author lets an author edit them whatever
-- the status; on a hidden review that would let «Repor» publish text
-- nobody reviewed, and lose what was reported and hidden.
create or replace function reviews_guard_moderation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.status is distinct from old.status
       and (new.status = 'hidden' or old.status = 'hidden') then
      raise exception 'a review is hidden and restored only through a report''s decision'
        using errcode = 'insufficient_privilege', constraint = 'reviews_hidden_by_moderation';
    end if;
    if old.status = 'hidden' and (
         new.comment            is distinct from old.comment
      or new.rating_overall     is distinct from old.rating_overall
      or new.rating_quality     is distinct from old.rating_quality
      or new.rating_service     is distinct from old.rating_service
      or new.rating_punctuality is distinct from old.rating_punctuality
      or new.rating_cleanliness is distinct from old.rating_cleanliness
      or new.rating_value       is distinct from old.rating_value) then
      raise exception 'a hidden review cannot be edited'
        using errcode = 'insufficient_privilege', constraint = 'reviews_hidden_frozen';
    end if;
  end if;
  return new;
end $$;

revoke all on function reviews_guard_moderation() from public, anon, authenticated;

create trigger reviews_guard_moderation
  before update on reviews
  for each row execute function reviews_guard_moderation();

-- ---- 5b. a review hangs on the author's own booking ----------------------
-- reviews_author_insert (0031) still accepted booking_id IS NULL, which
-- nothing in the app ever writes (lib/reviews.ts offers the form only
-- from a client's own completed booking). Through the API it let anyone
-- signed in post an unverified review of any supplier, and let the author
-- of a hidden review post its text again at once, defeating the hide. A
-- review now needs the author's own booking; booking_id is unique, so
-- one review per booking, and a hidden one cannot be posted twice.
drop policy reviews_author_insert on reviews;
create policy reviews_author_insert on reviews
  for insert with check (
    author_id = auth.uid()
    and booking_id is not null and booking_is_authors(booking_id)
    and not owns_provider(provider_id)
  );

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
-- and can make no new offer; an offer it already made can no longer be
-- accepted (below) until the listing is back.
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
           -- The caller owns p, so content_hides_read gives them its row:
           -- no need for content_is_hidden(), which they may not call.
           and not exists (select 1 from content_hides h
                            where h.target_type = 'provider' and h.target_id = p.id
                              and h.restored_at is null)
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

-- An offer is accepted only from a listing the public can see. Since
-- provider_is_counterparty() (3 above) the client reads the supplier row
-- of every offer on their request, so acceptOffer's join on providers no
-- longer drops an offer from a hidden, suspended or unpublished listing.
-- Accepting one would close the request and decline every competing
-- offer, then send the client to a page that 404s, where
-- bookings_client_insert refuses the booking (provider_is_public). The
-- database refuses it here instead, for every path (a direct PostgREST
-- update included). The offer stays 'submitted': the client may still
-- decline it, or accept it once the listing is back.
--
-- insufficient_privilege, as the transition guard's refusals: the build
-- deployed while 0066 is applied answers it as «Não foi possível aceitar
-- essa proposta», as it did when RLS dropped such an offer; the new build
-- reads the constraint name and says why.
create or replace function quote_offers_accept_public_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status = 'accepted' and old.status is distinct from 'accepted'
     and not provider_is_public(new.provider_id) then
    raise exception 'an offer from a listing that is not public cannot be accepted'
      using errcode = 'insufficient_privilege', constraint = 'quote_offer_provider_not_public';
  end if;
  return new;
end $$;

revoke all on function quote_offers_accept_public_only() from public, anon, authenticated;

create trigger quote_offers_accept_public_only
  before update of status on quote_offers
  for each row execute function quote_offers_accept_public_only();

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
  -- What a review said when it was hidden, kept in the audit row: the
  -- evidence of what was reported, whatever happens to the review later.
  v_snapshot   jsonb;
begin
  -- Lock the target row, so a hide and a concurrent edit or delete of the
  -- same photograph or review serialise.
  case p_target_type
    when 'provider' then
      select p.id, p.owner_id into v_provider, v_owner from providers p where p.id = p_target_id for update;
    when 'review' then
      select r.provider_id, r.author_id, r.booking_id,
             jsonb_build_object('status', r.status, 'rating_overall', r.rating_overall, 'comment', r.comment)
        into v_provider, v_owner, v_booking, v_snapshot
        from reviews r where r.id = p_target_id for update;
    when 'media' then
      -- Two administrators hiding two photographs of one supplier at once
      -- (the cover, and the one that would replace it) must not each
      -- choose a cover the other is hiding. Hides of one supplier's
      -- photographs take turns on the supplier row (NO KEY UPDATE: it
      -- does not block bookings and other rows that reference it), and
      -- each statement after the wait sees the other's committed hide.
      select m.provider_id into v_provider from media m where m.id = p_target_id;
      if v_provider is not null then
        perform 1 from providers p where p.id = v_provider for no key update;
      end if;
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
          jsonb_build_object('hidden', false) || coalesce(v_snapshot, '{}'::jsonb),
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
-- Returns 'dismissed', 'kept', 'hidden', 'already_hidden' (upheld, hide
-- or keep; the target is hidden by another decision), 'gone' (upheld; the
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
    -- Keep, but another decision (or another administrator, between the
    -- queue being drawn and this submit) has hidden it: say so, rather
    -- than "it stays visible".
    if content_is_hidden(v_report.target_type, v_report.target_id) then
      return 'already_hidden';
    end if;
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
-- deleted since stays deleted; a photograph likewise, and then nobody is
-- told it is "visible again": the record is closed and nothing else.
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
  v_exists boolean;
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
    v_exists := v_owner is not null;
  else
    select p.owner_id into v_owner from providers p where p.id = v_hide.provider_id;
    v_exists := case v_hide.target_type
                  when 'media' then exists (select 1 from media m where m.id = v_hide.target_id)
                  else v_owner is not null end;
  end if;

  insert into audit_log (actor_id, target_type, target_id, before, after, note)
  values (auth.uid(), v_hide.target_type, v_hide.target_id,
          jsonb_build_object('hidden', true),
          jsonb_build_object('hidden', false, 'hide_id', v_hide.id, 'target_exists', v_exists),
          v_note);

  select p.name, p.slug into v_name, v_slug from providers p where p.id = v_hide.provider_id;
  select pr.email into v_email from profiles pr where pr.id = v_owner;
  if v_exists and v_email is not null then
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

-- ─────────────── 0067_ops_notices_and_jobs.sql ───────────────
-- =====================================================================
-- 0067 — operational notices and jobs (slice 35b)
--
-- Three gaps the owner closed on 17 December 2026:
--
-- A. A suspended account was told nothing. A supplier's listing already
--    gets `provider_suspended` (0019), but suspending the account behind
--    it (profiles.status, from /admin) sent no email, carried no reason
--    and gave no way to appeal. Now an administrator gives a reason the
--    person will read, and the outbox sends exactly one email on
--    suspension (the reason, and how to appeal) and one on reinstatement.
--
-- B. Nothing deleted the newsletter rows of people who left. A row
--    unsubscribed more than 30 days ago is now deleted by a daily job,
--    with its consent trail (cascade, as 0013 allows). The job has its
--    own heartbeat in job_runs/job_health() like the other two.
--
-- C. A client who said "não recebi" to a supplier's refund statement
--    (refund_attestations.client_response = 'disputed', 0045) reached
--    the supplier only. Now the dispute opens a help request for the
--    team, once, linked to the statement, with a deadline to answer
--    taken from an administrator-editable setting (48 hours by default).
--
-- No amount of money and no refund behaviour changes here: refund
-- statements are read, never written.
-- =====================================================================

-- Several slices widen the same CHECK lists (the outbox's kinds, the
-- audit trail's targets). Rebuild each from what the database holds now
-- plus what this migration adds, so applying the neighbouring migrations
-- in any order never drops a value another one added (the pattern of
-- 0061, section 5). Postgres prints an IN list as ARRAY['a'::text, ...];
-- it is read back from there and written as an IN list again.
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

-- =====================================================================
-- A. Suspension notices
-- =====================================================================

-- ---- A1. the reason the person reads ---------------------------------
-- Written by an administrator in the same UPDATE that suspends, and
-- cleared when the account stops being suspended. It is shown to the
-- person (the email, and their own profile row), so it is never an
-- internal note: those stay in admin_notes (0040), which nothing here
-- reads.
alter table profiles add column suspension_reason text
  check (suspension_reason is null or char_length(suspension_reason) between 3 and 1000);

comment on column profiles.suspension_reason is
  'Why the account is suspended, in words the person reads (the suspension email). Null unless status = suspended.';

-- A separate trigger, not another branch of profiles_guard_account():
-- other slices re-create that function, and a re-creation here would
-- silently undo theirs (or theirs this). INVOKER, so current_user is the
-- real caller (the same test profiles_guard_account makes).
create or replace function profiles_suspension_reason()
returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE'
     and current_user in ('authenticated', 'anon') and not is_admin()
     and new.suspension_reason is distinct from old.suspension_reason then
    raise exception 'only an administrator may give a suspension reason'
      using errcode = 'insufficient_privilege';
  end if;
  -- The reason is what the person was emailed when they were suspended
  -- (the outbox sends only on the change of status). Rewriting it while
  -- the account stays suspended would send nothing, yet the console
  -- would show the new text as the one sent; so from a session it is
  -- fixed until the suspension ends. To say something else, reinstate
  -- and suspend again, which emails the new reason.
  if tg_op = 'UPDATE'
     and current_user in ('authenticated', 'anon')
     and old.status = 'suspended' and new.status = 'suspended'
     and new.suspension_reason is distinct from old.suspension_reason then
    raise exception 'a suspension reason is fixed once emailed; reinstate and suspend again to change it'
      using errcode = 'check_violation', constraint = 'suspension_reason_fixed';
  end if;
  -- A reason belongs to a suspension. Reinstating, erasing or creating
  -- an account clears it, whoever does it, so it is never shown later.
  if new.status <> 'suspended' then
    new.suspension_reason := null;
  end if;
  return new;
end $$;

revoke all on function profiles_suspension_reason() from public, anon, authenticated;

create trigger profiles_suspension_reason
  before insert or update on profiles
  for each row execute function profiles_suspension_reason();

-- An erased account stays erased. Nothing in a session brings a
-- 'deleted' account back, administrators included: profiles_guard_account
-- (0059) lets an administrator set any status, and a hand-made form post
-- could set 'active' on an erased row whose deleted_at stays set (and
-- whose data may already be gone). A server path (service role, a
-- migration) can still correct a mistake by hand. The constraint name
-- reaches lib/admin as the refusal 'deleted'.
create or replace function profiles_guard_erased()
returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon')
     and old.status = 'deleted' and new.status is distinct from 'deleted' then
    raise exception 'an erased account cannot be reactivated or suspended'
      using errcode = 'check_violation', constraint = 'admin_status_deleted';
  end if;
  return new;
end $$;

revoke all on function profiles_guard_erased() from public, anon, authenticated;

create trigger profiles_guard_erased
  before update of status on profiles
  for each row execute function profiles_guard_erased();

-- The audit trail records the reason with the change of status, under
-- the administrator's name (0018 watched status and role only).
drop trigger profiles_audit on profiles;
create trigger profiles_audit
  after update on profiles
  for each row execute function audit_changes('profile', 'status', 'role', 'suspension_reason');

-- ---- A2. the two emails ---------------------------------------------
select pg_temp.widen_in_check('public.notification_outbox', 'notification_outbox_kind_check', 'kind',
                              array['account_suspended', 'account_reinstated']);

-- Rides on audit_log, as the supplier notices do (0019): the audit row
-- exists only when status actually changed, so a second click or a
-- replayed form, which changes nothing, writes no audit row and sends
-- nothing. The audit row's id is the outbox's idempotency key
-- (source_table, source_id, kind, recipient_id), so a retried trigger
-- cannot enqueue twice either. The context holds the reason and the
-- person's name, nothing else: no administrator, no note.
create or replace function enqueue_account_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old  text := new.before ->> 'status';
  v_new  text := new.after  ->> 'status';
  v_kind text;
begin
  if new.target_type <> 'profile' or v_new is null then
    return null;
  end if;
  v_kind := case
    when v_new = 'suspended' and v_old = 'active'    then 'account_suspended'
    when v_new = 'active'    and v_old = 'suspended' then 'account_reinstated'
    else null  -- 'deleted' is erasure (§37): nobody to write to
  end;
  if v_kind is null then
    return null;
  end if;

  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  select v_kind, p.email, p.id,
         jsonb_build_object(
           'profile_id', p.id,
           'full_name',  p.full_name,
           'reason',     case when v_kind = 'account_suspended' then new.after ->> 'suspension_reason' end),
         'audit_log', new.id
    from profiles p
   where p.id = new.target_id and p.email is not null
  on conflict (source_table, source_id, kind, recipient_id) do nothing;
  return null;
end $$;

revoke all on function enqueue_account_notification() from public, anon, authenticated;

create trigger audit_log_notify_account
  after insert on audit_log
  for each row execute function enqueue_account_notification();

-- =====================================================================
-- B. Newsletter retention and the daily job
-- =====================================================================

-- ---- B1. the purge ----------------------------------------------------
-- Rows unsubscribed more than 30 days ago go, and their consent events
-- with them (on delete cascade; 0013 allows exactly that). Safe to run
-- twice, at once, or on an empty table: a second run finds nothing older
-- than 30 days left. A row an administrator marked unsubscribed without
-- a time counts from its last change.
--
-- Until then an unsubscribed address cannot be put back on the list:
-- subscribe() leaves an existing row as it is and sends nothing, and
-- confirm() moves only a pending row (lib/newsletter.ts). After the
-- purge the address is unknown again; signing it up starts a fresh
-- double opt-in, and nothing is sent to it but that one confirmation.
create or replace function purge_unsubscribed_newsletter()
returns integer
language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  delete from newsletter_subscribers
   where status = 'unsubscribed'
     and coalesce(unsubscribed_at, updated_at) < now() - interval '30 days';
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function purge_unsubscribed_newsletter() from public, anon, authenticated;
grant execute on function purge_unsubscribed_newsletter() to service_role;

-- ---- B2. a third job, with its heartbeat ------------------------------
select pg_temp.widen_in_check('public.job_runs', 'job_runs_job_check', 'job', array['daily']);

-- 0037's function with one more expected job. 'daily' runs once a day
-- (/api/cron/daily) and is stale after 49 hours: two missed runs, and an
-- hour's slack for a slow one. Past two hours the detail reads in hours,
-- not "último sucesso há 1500 min".
create or replace function job_health()
returns table (check_name text, healthy boolean, detail text, last_ok_at timestamptz)
language sql stable security definer set search_path = public as $$
  with last_ok as (
    select job, max(finished_at) as at from job_runs where ok group by job
  ), expected(job, stale_after) as (
    values ('expire', interval '15 minutes'), ('notify', interval '10 minutes'),
           ('daily', interval '49 hours')
  )
  select e.job,
         coalesce(l.at > now() - e.stale_after, false),
         case when l.at is null then 'nunca correu com sucesso'
              when l.at > now() - interval '2 hours'
                then 'último sucesso há ' || floor(extract(epoch from (now() - l.at)) / 60)::text || ' min'
              else 'último sucesso há ' || floor(extract(epoch from (now() - l.at)) / 3600)::text || ' h' end,
         l.at
    from expected e left join last_ok l on l.job = e.job
  union all
  select 'outbox',
         not exists (select 1 from notification_outbox
                      where status in ('pending', 'sending') and created_at < now() - interval '15 minutes')
         and (select count(*) from notification_outbox
               where status = 'failed' and created_at > now() - interval '1 hour') < 5,
         (select count(*) from notification_outbox where status in ('pending', 'sending'))::text
           || ' por enviar, '
           || (select count(*) from notification_outbox
                where status = 'failed' and created_at > now() - interval '1 hour')::text
           || ' falhados na última hora',
         null
  order by 1;
$$;

revoke all on function job_health() from public, anon, authenticated;
grant execute on function job_health() to service_role;

-- =====================================================================
-- C. A client's dispute opens a help request
-- =====================================================================

-- ---- C1. settings an administrator changes at runtime -----------------
-- One row, typed columns (never key/value text), each with its own CHECK.
-- Today it holds one value: how long the team has to answer a help
-- request opened by a dispute. Changing it applies to disputes opened
-- after the change; a request keeps the deadline it was given.
create table platform_settings (
  id                     uuid primary key default gen_random_uuid(),
  singleton              boolean not null default true unique check (singleton),
  dispute_response_hours integer not null default 48
                           check (dispute_response_hours between 1 and 720),
  updated_at             timestamptz not null default now()
);

insert into platform_settings default values;

alter table platform_settings enable row level security;
create policy platform_settings_admin_read on platform_settings
  for select using (is_admin());
create policy platform_settings_admin_update on platform_settings
  for update using (is_admin()) with check (is_admin());

-- Grants match intent (0062): visitors nothing; signed-in users read and
-- change the one value under RLS (administrators only); nobody adds or
-- removes the row.
revoke all on platform_settings from anon;
revoke insert, update, delete on platform_settings from authenticated;
grant update (dispute_response_hours) on platform_settings to authenticated;

create trigger platform_settings_updated_at
  before update on platform_settings
  for each row execute function set_updated_at();

select pg_temp.widen_in_check('public.audit_log', 'audit_log_target_type_check', 'target_type',
                              array['setting']);

create trigger platform_settings_audit
  after update on platform_settings
  for each row execute function audit_changes('setting', 'dispute_response_hours');

-- ---- C2. a help request can belong to a dispute -----------------------
-- One column, one direction: the help request names the refund statement
-- it was opened for, and the statement finds its request by that column
-- (unique, so there is one). A second column on refund_attestations
-- pointing back would be a copy that could disagree with this one.
alter table support_requests
  add column refund_attestation_id bigint references refund_attestations(id) on delete restrict,
  add column respond_by timestamptz;

alter table support_requests
  add constraint support_requests_one_per_dispute unique (refund_attestation_id),
  add constraint support_requests_dispute_has_deadline
    check (refund_attestation_id is null or respond_by is not null);

create index support_requests_respond_by_idx on support_requests (respond_by)
  where status = 'open' and respond_by is not null;

-- Only the database links a request to a dispute or sets its deadline.
-- Without this a client could file a request naming the statement first
-- and take its one slot.
drop policy support_requests_insert on support_requests;
create policy support_requests_insert on support_requests
  for insert to anon, authenticated with check (
    status = 'open' and resolved_at is null and resolved_by is null
    and refund_attestation_id is null and respond_by is null
    and (profile_id is null or profile_id = auth.uid())
  );

-- The link never changes, for anyone: the request and the dispute stay
-- each other's.
create or replace function support_requests_guard_dispute()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.refund_attestation_id is distinct from old.refund_attestation_id then
    raise exception 'a help request''s dispute cannot be changed'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

revoke all on function support_requests_guard_dispute() from public, anon, authenticated;

create trigger support_requests_guard_dispute
  before update on support_requests
  for each row execute function support_requests_guard_dispute();

-- ---- C3. the request itself --------------------------------------------
-- The words of a dispute's help request. Plain text: the team reads the
-- amounts, the method and both parties on the booking's console page,
-- where lib/money formats them (no currency arithmetic or formatting in
-- SQL). Called only from the SECURITY DEFINER code below, so it reads as
-- that code's owner; nobody else may call it.
create or replace function dispute_help_message(p_attestation bigint, p_preamble text)
returns text language sql stable set search_path = public as $$
  select left(
           coalesce(p_preamble || E'\n\n', '')
           || 'O cliente diz que não recebeu a devolução que ' || p.name
           || ' registou na reserva ' || upper(left(b.id::text, 8)) || '.'
           || case when nullif(btrim(ra.client_note), '') is not null
                   then E'\n\nNota do cliente:\n' || btrim(ra.client_note) else '' end,
           4000)
    from refund_attestations ra
    join bookings b  on b.id = ra.booking_id
    join providers p on p.id = b.provider_id
   where ra.id = p_attestation;
$$;

revoke all on function dispute_help_message(bigint, text) from public, anon, authenticated;

-- Opens the request in the same transaction as the client's answer.
-- SECURITY DEFINER: it reads the client's address and the setting, which
-- the client cannot, and writes a request the insert policy refuses to
-- them. ON CONFLICT on the unique link makes it one request per dispute
-- even if the answer were written twice; the 0045 guard already lets a
-- client answer only once, and row locking serialises two at once.
create or replace function open_dispute_help_request()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_hours integer;
begin
  if new.client_response is distinct from 'disputed' or old.client_response = 'disputed' then
    return null;
  end if;
  select dispute_response_hours into v_hours from platform_settings;

  insert into support_requests
    (profile_id, email, topic, booking_ref, message, refund_attestation_id, respond_by)
  select b.client_id, c.email, 'pagamento', upper(left(b.id::text, 8)),
         dispute_help_message(new.id, 'Aberto automaticamente por uma disputa de devolução.'),
         new.id, now() + make_interval(hours => coalesce(v_hours, 48))
    from bookings b
    join profiles c on c.id = b.client_id
   where b.id = new.booking_id
  on conflict (refund_attestation_id) do nothing;
  return null;
end $$;

revoke all on function open_dispute_help_request() from public, anon, authenticated;

create trigger refund_attestations_open_help
  after update of client_response on refund_attestations
  for each row execute function open_dispute_help_request();

-- The team's email for a new request (0038) now carries the deadline, so
-- it can be triaged from the inbox. Otherwise 0038's body unchanged.
create or replace function enqueue_support_request_notification()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into notification_outbox (kind, to_email, recipient_id, context, source_table, source_id)
  select 'support_request_new', p.email, p.id,
         jsonb_build_object(
           'support_request_id', new.id, 'topic', new.topic, 'email', new.email,
           'booking_ref', new.booking_ref, 'message', left(new.message, 600),
           'respond_by', new.respond_by, 'dispute', new.refund_attestation_id is not null),
         'support_requests', ('x' || substr(md5(new.id::text), 1, 15))::bit(60)::bigint
    from profiles p
   where p.role = 'admin' and p.status = 'active'
  on conflict (source_table, source_id, kind, recipient_id) do nothing;
  return null;
end $$;

-- ---- C4. disputes from before 0067 --------------------------------------
-- Every dispute already recorded gets its request now, once, with a
-- deadline counted from today (scripts/live-migration-status.sh counts
-- them first, read-only). The team is emailed for each, as for a new one.
insert into support_requests
  (profile_id, email, topic, booking_ref, message, refund_attestation_id, respond_by)
select b.client_id, c.email, 'pagamento', upper(left(b.id::text, 8)),
       dispute_help_message(ra.id,
         'Aberto ao activar os pedidos automáticos, para uma disputa registada a '
         || to_char(ra.responded_at at time zone 'Africa/Luanda', 'DD/MM/YYYY') || '.'),
       ra.id, now() + make_interval(hours => (select dispute_response_hours from platform_settings))
  from refund_attestations ra
  join bookings b on b.id = ra.booking_id
  join profiles c on c.id = b.client_id
 where ra.client_response = 'disputed'
on conflict (refund_attestation_id) do nothing;

-- ─────────────── 0068_document_requirements.sql ───────────────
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

-- ─────────────── 0069_cancellation_record.sql ───────────────
-- =====================================================================
-- 0069 — a parceiro's cancellations, recorded and shown (slice 47b)
--
-- Owner decision, 17 December 2026: a parceiro who cancels a confirmed
-- booking pays no money penalty. Instead:
--
--   * the cancellation is on the record. It already is: every change of
--     status is a booking_events row (0005), with who made it. Nothing is
--     copied; everything below is derived from that trail;
--   * repeated cancellations flag the parceiro for an administrator to
--     review: when the cancellations that count, inside a window, reach a
--     threshold (both administrator settings, 2 in 90 days by default),
--     once per crossing;
--   * the parceiro sees its own rate on its dashboard, and clients see it
--     on the public profile only once the parceiro has a minimum number
--     of confirmed bookings (a setting, 10 by default).
--
-- WHAT COUNTS, in one place (provider_counted_cancellations): a
-- booking_events row that moved a real booking (one with a client) from
-- 'confirmed' to 'cancelled_provider', made by the parceiro's own
-- account (the provider's owner). So these do not count:
--   * a client's cancellation ('cancelled_client');
--   * an administrator's cancellation, for fraud or otherwise (the actor
--     is the administrator), and anything the server did as service_role
--     (no actor);
--   * expiries ('expired', set only by the job), rejections, the release
--     of competing requests ('unavailable');
--   * a cancellation before confirmation (accepted or awaiting payment):
--     the client had not yet been promised the date;
--   * the parceiro unblocking its own manual block (no client).
-- And no way around it: a confirmed booking cannot be marked 'no_show'
-- by the parceiro before it starts (section 2).
--
-- The public learns two whole numbers and nothing else, through a
-- SECURITY DEFINER function: a visitor can read no booking or event, so
-- anything computed as anon would answer "no cancellations" for everyone
-- (CLAUDE.md, "an empty result is not the same as no constraint").
-- =====================================================================

-- ---- 1. settings an administrator changes at runtime -------------------
-- Columns on 0067's one-row table, each with its own CHECK. A change
-- applies from the next cancellation; a flag keeps the threshold and the
-- window it was raised under.
alter table platform_settings
  add column cancellation_flag_threshold integer not null default 2
    check (cancellation_flag_threshold between 2 and 50),
  add column cancellation_flag_window_days integer not null default 90
    check (cancellation_flag_window_days between 7 and 730),
  add column cancellation_public_min_bookings integer not null default 10
    check (cancellation_public_min_bookings between 1 and 1000);

-- Under RLS (0067): only administrators match the row.
grant update (cancellation_flag_threshold, cancellation_flag_window_days, cancellation_public_min_bookings)
  on platform_settings to authenticated;

-- Its own audit trigger rather than a re-creation of 0067's: a neighbour
-- adding its own setting re-creates nothing of ours, and we nothing of
-- theirs.
create trigger platform_settings_audit_cancellations
  after update on platform_settings
  for each row execute function audit_changes('setting',
    'cancellation_flag_threshold', 'cancellation_flag_window_days', 'cancellation_public_min_bookings');

-- ---- 2. no other way out of a confirmed booking ---------------------------
-- A parceiro could leave a confirmed booking without it ever counting:
-- mark it 'no_show' («Cliente não compareceu») before the date. That
-- frees the date (no_show is not in bookings_no_double_booking), adds a
-- confirmed booking to the denominator and raises no flag. The screen
-- only offers it once the booking has started; now the database says so
-- too, as bookings_guard_completion (0031) does for 'completed'. An
-- administrator and the server (service_role) may still record it.
-- A no-show from before 0069 stays as it is
-- (scripts/live-migration-status.sh counts them, read-only).
create or replace function bookings_guard_no_show()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.status = 'no_show' and old.status is distinct from 'no_show'
     and acting_as_end_user() and not is_admin()
     and now() < old.starts_at then
    raise exception 'a no-show can only be recorded once the booking has started'
      using errcode = 'check_violation', constraint = 'bookings_no_show_after_start';
  end if;
  return new;
end $$;

revoke all on function bookings_guard_no_show() from public, anon, authenticated;

create trigger bookings_02_guard_no_show
  before update on bookings
  for each row execute function bookings_guard_no_show();

-- ---- 3. what counts --------------------------------------------------------
-- The only definition of a counted cancellation. Plain (not SECURITY
-- DEFINER) and callable by no session role: it runs inside the functions
-- below, as their owner.
create or replace function provider_counted_cancellations(p_provider uuid)
returns table (event_id bigint, booking_id uuid, cancelled_at timestamptz)
language sql stable set search_path = public as $$
  select e.id, e.booking_id, e.created_at
    from bookings b
    join providers p       on p.id = b.provider_id
    join booking_events e  on e.booking_id = b.id
   where b.provider_id = p_provider
     and b.client_id is not null
     and e.from_status = 'confirmed'
     and e.to_status   = 'cancelled_provider'
     and e.actor_id    = p.owner_id
$$;

-- Counted cancellations, and the real bookings that were ever confirmed
-- (the denominator: a booking cancelled after confirmation is one of
-- them; one inserted already completed, as the demo seed does, too).
create or replace function provider_cancellation_tally(p_provider uuid)
returns table (cancellations integer, bookings integer)
language sql stable set search_path = public as $$
  select (select count(*)::int from provider_counted_cancellations(p_provider)),
         (select count(distinct e.booking_id)::int
            from bookings b
            join booking_events e on e.booking_id = b.id
           where b.provider_id = p_provider
             and b.client_id is not null
             and e.to_status in ('confirmed', 'completed'))
$$;

revoke all on function provider_counted_cancellations(uuid) from public, anon, authenticated;
revoke all on function provider_cancellation_tally(uuid) from public, anon, authenticated;

-- ---- 4. what the public may know ------------------------------------------
-- Two numbers, for a parceiro a visitor can see, once it has the minimum
-- number of confirmed bookings; otherwise no row at all, so "not shown"
-- never reads as "never cancels".
create or replace function provider_cancellation_rate(p_provider uuid)
returns table (cancellations integer, bookings integer)
language sql stable security definer set search_path = public as $$
  select t.cancellations, t.bookings
    from platform_settings s
    cross join lateral provider_cancellation_tally(p_provider) t
   where provider_is_public(p_provider)
     and t.bookings >= s.cancellation_public_min_bookings
$$;

revoke all on function provider_cancellation_rate(uuid) from public;
grant execute on function provider_cancellation_rate(uuid) to anon, authenticated, service_role;

-- ---- 5. what the parceiro (and an administrator) sees ----------------------
-- Its own numbers, whether or not clients see them yet, and from when.
-- The settings are read here as the function's owner: a parceiro cannot
-- read platform_settings itself.
create or replace function provider_cancellation_summary(p_provider uuid)
returns table (cancellations integer, bookings integer, recent_cancellations integer,
               window_days integer, public_min_bookings integer, shown_publicly boolean)
language sql stable security definer set search_path = public as $$
  select t.cancellations, t.bookings,
         (select count(*)::int from provider_counted_cancellations(p_provider) c
           where c.cancelled_at > now() - make_interval(days => s.cancellation_flag_window_days)),
         s.cancellation_flag_window_days, s.cancellation_public_min_bookings,
         provider_is_public(p_provider) and t.bookings >= s.cancellation_public_min_bookings
    from platform_settings s
    cross join lateral provider_cancellation_tally(p_provider) t
   where owns_provider(p_provider) or is_admin()
$$;

revoke all on function provider_cancellation_summary(uuid) from public, anon;
grant execute on function provider_cancellation_summary(uuid) to authenticated, service_role;

-- ---- 6. the flag -------------------------------------------------------------
-- One row per crossing. A crossing is the moment the counted
-- cancellations inside the window that no earlier flag covers reach the
-- threshold; the row names them (cancellation_event_ids), so the next
-- flag needs as many new ones again. booking_event_id, the cancellation
-- that crossed, is unique: the same event never raises two.
create table provider_cancellation_flags (
  id                     bigint generated always as identity primary key,
  provider_id            uuid not null references providers(id) on delete cascade,
  booking_event_id       bigint not null references booking_events(id),
  cancellation_event_ids bigint[] not null check (cardinality(cancellation_event_ids) >= 1),
  threshold              integer not null,
  window_days            integer not null,
  status                 text not null default 'open' check (status in ('open', 'reviewed')),
  review_note            text check (review_note is null or char_length(review_note) <= 1000),
  reviewed_by            uuid references profiles(id) on delete set null,
  reviewed_at            timestamptz,
  created_at             timestamptz not null default now(),
  constraint provider_cancellation_flags_one_per_event unique (booking_event_id),
  constraint provider_cancellation_flags_review_complete
    check ((status = 'reviewed') = (reviewed_at is not null))
);

create index provider_cancellation_flags_open_idx on provider_cancellation_flags (created_at, id)
  where status = 'open';
create index provider_cancellation_flags_provider_idx on provider_cancellation_flags (provider_id);

alter table provider_cancellation_flags enable row level security;

-- Administrators only. The parceiro sees its numbers (section 5), not the
-- team's queue.
create policy provider_cancellation_flags_admin_read on provider_cancellation_flags
  for select using (is_admin());
create policy provider_cancellation_flags_admin_review on provider_cancellation_flags
  for update using (is_admin()) with check (is_admin());

-- Grants match intent (0062): visitors nothing; signed-in accounts read
-- and record a review under RLS (administrators); only the trigger below
-- raises a flag, and nobody removes one.
revoke all on provider_cancellation_flags from anon;
revoke insert, update, delete on provider_cancellation_flags from authenticated;
grant select on provider_cancellation_flags to authenticated;
grant update (status, review_note) on provider_cancellation_flags to authenticated;

-- A review is recorded once, by whoever makes it, and changes nothing
-- else. INVOKER, so auth.uid() is the administrator.
create or replace function provider_cancellation_flags_review()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.status = 'reviewed' then
    raise exception 'this flag has already been reviewed'
      using errcode = 'check_violation', constraint = 'cancellation_flag_reviewed';
  end if;
  if new.provider_id is distinct from old.provider_id
     or new.booking_event_id is distinct from old.booking_event_id
     or new.cancellation_event_ids is distinct from old.cancellation_event_ids
     or new.threshold is distinct from old.threshold
     or new.window_days is distinct from old.window_days
     or new.created_at is distinct from old.created_at
     or new.status is distinct from 'reviewed' then
    raise exception 'only a review may be recorded on a cancellation flag'
      using errcode = 'insufficient_privilege';
  end if;
  new.reviewed_by := auth.uid();
  new.reviewed_at := now();
  return new;
end $$;

revoke all on function provider_cancellation_flags_review() from public, anon, authenticated;

create trigger provider_cancellation_flags_review
  before update on provider_cancellation_flags
  for each row execute function provider_cancellation_flags_review();

-- Raised in the same transaction as the cancellation. SECURITY DEFINER:
-- it reads every event of the parceiro's bookings and the settings, and
-- writes a table no session role may insert into.
--
-- Two cancellations by one parceiro at once must not each count only
-- itself and both stay under the threshold, so the count runs under an
-- advisory lock per provider. The second waits for the first to commit,
-- and its count (a new statement, so a new snapshot under READ
-- COMMITTED) then sees it.
create or replace function raise_cancellation_flag()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_provider  uuid;
  v_threshold integer;
  v_window    integer;
  v_ids       bigint[];
begin
  select b.provider_id into v_provider from bookings b where b.id = new.booking_id;
  if v_provider is null
     or not exists (select 1 from provider_counted_cancellations(v_provider) c where c.event_id = new.id) then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('provider_cancellation_flags:' || v_provider::text, 0));

  select cancellation_flag_threshold, cancellation_flag_window_days
    into v_threshold, v_window
    from platform_settings;
  v_threshold := coalesce(v_threshold, 2);
  v_window := coalesce(v_window, 90);

  select array_agg(c.event_id order by c.event_id) into v_ids
    from provider_counted_cancellations(v_provider) c
   where c.cancelled_at > now() - make_interval(days => v_window)
     and not exists (select 1 from provider_cancellation_flags f
                      where f.provider_id = v_provider
                        and c.event_id = any (f.cancellation_event_ids));

  if coalesce(cardinality(v_ids), 0) >= v_threshold then
    insert into provider_cancellation_flags
      (provider_id, booking_event_id, cancellation_event_ids, threshold, window_days)
    values (v_provider, new.id, v_ids, v_threshold, v_window)
    on conflict (booking_event_id) do nothing;
  end if;
  return null;
end $$;

revoke all on function raise_cancellation_flag() from public, anon, authenticated;

create trigger booking_events_cancellation_flag
  after insert on booking_events
  for each row
  when (new.from_status = 'confirmed' and new.to_status = 'cancelled_provider')
  execute function raise_cancellation_flag();

-- ---- 7. cancellations from before 0069 ---------------------------------------
-- A parceiro already over the threshold inside the window gets one flag
-- now, covering those cancellations, raised at the latest of them
-- (scripts/live-migration-status.sh counts them first, read-only).
insert into provider_cancellation_flags
  (provider_id, booking_event_id, cancellation_event_ids, threshold, window_days)
select x.provider_id, x.ids[cardinality(x.ids)], x.ids,
       s.cancellation_flag_threshold, s.cancellation_flag_window_days
  from platform_settings s
  cross join lateral (
    select p.id as provider_id, array_agg(c.event_id order by c.event_id) as ids
      from providers p
      cross join lateral provider_counted_cancellations(p.id) c
     where c.cancelled_at > now() - make_interval(days => s.cancellation_flag_window_days)
     group by p.id
  ) x
 where cardinality(x.ids) >= s.cancellation_flag_threshold
on conflict (booking_event_id) do nothing;

-- ─────────────── 0070_subscription_free_period.sql ───────────────
-- =====================================================================
-- 0070 — parceiro subscriptions and the launch free period (slice 72)
--
-- Owner decisions of 17 December 2026: NGUEZA never takes a commission
-- on a booking; it earns from parceiro subscriptions. At launch every
-- parceiro lists free for three months counted from launch day; one
-- that registers after launch day gets three months from its own
-- registration. Launch day is an administrator's setting, unset until
-- the owner sets it.
--
-- Owner decision of 24 December 2026: «their own sign-up» is the
-- parceiro's ACCOUNT, not each business. Every business one account owns
-- shares one free period, counted from the later of launch day and the
-- day that account registered its first business. A second business
-- opened later does not restart it. The subscription itself (plan, paid
-- period) stays per business.
--
-- This migration records and computes. It charges nobody, issues no
-- invoice, and hides nothing:
--
--   A. platform_settings.launch_on: launch day, set once by an
--      administrator; moving it afterwards needs a written reason and is
--      in the audit trail. It is never cleared once set.
--   B. subscription_plans: rows an administrator manages (name, price
--      per period in cêntimos, period, active). No plan is charged here.
--   C. provider_subscriptions: which plan a parceiro is on, and
--      active_until, which nothing in this slice writes (a billing slice,
--      with a human in the loop, decides how it is set).
--   D. A business's registration (providers.created_at), the earliest
--      of which is when its account joined as a parceiro, is no longer a
--      session role's to set or move; moving a business to another
--      account (owner_id) and deleting one, which can change an account's
--      first day, are in the audit trail.
--   E. The free period and the status, computed in the database:
--      parceiro_joined_at() is when an account registered its first
--      business; subscription_free_period() and subscription_status() are
--      pure; subscription_state() gives a parceiro (or an administrator)
--      the answer for one business, through the settings row RLS hides
--      from the parceiro and the owner column 0058 closed to it;
--      subscription_page() gives an administrator a page of every
--      business's, by the same functions.
--
-- 'lapsed' is a computed word only. Nothing reads it to hide a listing,
-- refuse a booking or send an email: what an unpaid listing loses is a
-- later decision, with a human in the loop.
-- =====================================================================

-- Widens a CHECK's IN list from what the database holds now, so the
-- neighbouring migrations can land in any order (0061 §5, 0067).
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

select pg_temp.widen_in_check('public.audit_log', 'audit_log_target_type_check', 'target_type',
                              array['setting', 'subscription', 'subscription_plan']);

-- =====================================================================
-- A. Launch day
-- =====================================================================

-- A date, read as a day in Luanda. The bounds catch a typed year
-- (2207, 2062), not a policy: the owner may set it after the fact.
-- launch_change_reason is the reason given for the last move of a date
-- already set; the audit trail keeps every one.
alter table platform_settings
  add column launch_on date
    constraint platform_settings_launch_on_range
    check (launch_on between date '2026-01-01' and date '2040-12-31'),
  add column launch_change_reason text
    constraint platform_settings_launch_change_reason_length
    check (launch_change_reason is null
           or char_length(btrim(launch_change_reason)) between 10 and 500);

grant update (launch_on, launch_change_reason) on platform_settings to authenticated;

-- Setting launch day the first time needs nothing more. Once set:
--   * it is never cleared (every parceiro's free period hangs on it);
--   * moving it needs a reason written in the same UPDATE, different
--     from the last one, so a move is never a slip of the date field;
--   * a reason with no move changes nothing (it is put back).
create function platform_settings_guard_launch()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.launch_on is not distinct from old.launch_on then
    new.launch_change_reason := old.launch_change_reason;
    return new;
  end if;
  if old.launch_on is null then
    return new;
  end if;
  if new.launch_on is null then
    raise exception 'launch day cannot be cleared once set'
      using errcode = 'check_violation', constraint = 'platform_settings_launch_stays_set';
  end if;
  if new.launch_change_reason is null
     or btrim(new.launch_change_reason) = ''
     or new.launch_change_reason is not distinct from old.launch_change_reason then
    raise exception 'moving launch day needs a new reason'
      using errcode = 'check_violation', constraint = 'platform_settings_launch_change_reason';
  end if;
  return new;
end $$;

revoke all on function platform_settings_guard_launch() from public, anon, authenticated;

create trigger platform_settings_guard_launch
  before update on platform_settings
  for each row execute function platform_settings_guard_launch();

-- Its own trigger, beside 0067's (which audits dispute_response_hours):
-- the first setting and every move, under the administrator's name,
-- with the reason.
create trigger platform_settings_launch_audit
  after update on platform_settings
  for each row execute function audit_changes('setting', 'launch_on', 'launch_change_reason');

-- =====================================================================
-- B. Subscription plans
-- =====================================================================

-- Rows, not code: an administrator adds, renames, reprices and retires
-- plans at runtime. The period is a number of months from a closed set
-- (a mechanic, like a status), not a catalogue. No plan is deleted: a
-- parceiro may be on it. Retiring (is_active = false) keeps it out of
-- the choices.
create table subscription_plans (
  id            uuid primary key default gen_random_uuid(),
  name          text not null
                  check (char_length(btrim(name)) between 2 and 60),
  price_minor   bigint not null
                  check (price_minor between 0 and 100000000000),
  period_months smallint not null
                  check (period_months in (1, 3, 6, 12)),
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create unique index subscription_plans_name_key on subscription_plans (lower(btrim(name)));

alter table subscription_plans enable row level security;
create policy subscription_plans_admin_read on subscription_plans
  for select using (is_admin());
create policy subscription_plans_admin_insert on subscription_plans
  for insert with check (is_admin());
create policy subscription_plans_admin_update on subscription_plans
  for update using (is_admin()) with check (is_admin());

-- Grants match intent (0062): visitors nothing; signed-in users read,
-- add and change the four editable columns under RLS (administrators);
-- nobody deletes.
revoke all on subscription_plans from anon, authenticated;
grant select on subscription_plans to authenticated;
grant insert (name, price_minor, period_months, is_active) on subscription_plans to authenticated;
grant update (name, price_minor, period_months, is_active) on subscription_plans to authenticated;
grant all on subscription_plans to service_role;

create trigger subscription_plans_updated_at
  before update on subscription_plans
  for each row execute function set_updated_at();

-- Creation too: OLD is null on insert, so every column is "changed".
create trigger subscription_plans_audit
  after insert or update on subscription_plans
  for each row execute function audit_changes(
    'subscription_plan', 'name', 'price_minor', 'period_months', 'is_active');

-- =====================================================================
-- C. A parceiro's subscription
-- =====================================================================

-- A row exists once an administrator puts a business on a plan; a
-- business without one is on no plan, and its free period is computed
-- all the same (E). active_until is the end of a paid period: nothing
-- in this slice writes it (no session role holds UPDATE on it).
create table provider_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  provider_id  uuid not null unique references providers(id) on delete cascade,
  plan_id      uuid references subscription_plans(id) on delete restrict,
  active_until timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index provider_subscriptions_plan_idx on provider_subscriptions (plan_id)
  where plan_id is not null;

-- subscription_page()'s 'active' filter starts from the paid periods that
-- still run, never from every business.
create index provider_subscriptions_active_until_idx on provider_subscriptions (active_until)
  where active_until is not null;

alter table provider_subscriptions enable row level security;
create policy provider_subscriptions_read on provider_subscriptions
  for select using (is_admin() or owns_provider(provider_id));
create policy provider_subscriptions_admin_insert on provider_subscriptions
  for insert with check (is_admin());
create policy provider_subscriptions_admin_update on provider_subscriptions
  for update using (is_admin()) with check (is_admin());

revoke all on provider_subscriptions from anon, authenticated;
grant select on provider_subscriptions to authenticated;
grant insert (provider_id, plan_id) on provider_subscriptions to authenticated;
grant update (plan_id) on provider_subscriptions to authenticated;
grant all on provider_subscriptions to service_role;

create trigger provider_subscriptions_updated_at
  before update on provider_subscriptions
  for each row execute function set_updated_at();

-- A retired plan is out of the choices: a business already on it stays,
-- but nobody is moved onto it. SECURITY DEFINER so the plan is read
-- whoever writes: as a parceiro (whom RLS hides plans from) every plan
-- would look retired, and that word would hide the real refusal (RLS).
--
-- BEFORE ROW triggers run before RLS's WITH CHECK. For anyone RLS
-- refuses (every signed-in user but an administrator), this check steps
-- aside, so they get the RLS refusal and never learn from the wording
-- whether a uuid is an active plan's. The 'role' setting, unlike
-- current_user, still names the session role inside a definer function.
create function provider_subscriptions_plan_active()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('role', true), '') in ('authenticated', 'anon') and not is_admin() then
    return new;
  end if;
  if new.plan_id is not null
     and (tg_op = 'INSERT' or new.plan_id is distinct from old.plan_id)
     and not exists (select 1 from subscription_plans where id = new.plan_id and is_active) then
    raise exception 'plan % is retired', new.plan_id
      using errcode = 'check_violation', constraint = 'provider_subscriptions_plan_active';
  end if;
  return new;
end $$;

revoke all on function provider_subscriptions_plan_active() from public, anon, authenticated;

create trigger provider_subscriptions_plan_active
  before insert or update on provider_subscriptions
  for each row execute function provider_subscriptions_plan_active();

create trigger provider_subscriptions_audit
  after insert or update on provider_subscriptions
  for each row execute function audit_changes('subscription', 'plan_id', 'active_until');

-- =====================================================================
-- D. Registration, which the free period counts from
-- =====================================================================

-- providers.created_at is the day a business registered, and from here
-- on the earliest one among an account's businesses is what that
-- account's free months are counted from (E). Session roles held
-- INSERT and UPDATE on it (table-wide grants, which a column REVOKE
-- cannot narrow), so a parceiro could have moved its first business's
-- registration to 2099 and with it its account's free period. No session role sets or moves it
-- now, an administrator included: on INSERT it is the moment of the
-- insert, whatever was sent; an UPDATE that changes it is refused.
-- Server paths (service role, migrations, seeds) still can, on purpose:
-- a correction is a human decision with a written trail. INVOKER, so
-- current_user is the role that issued the statement.
create function providers_guard_registered_at()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
  elsif new.created_at is distinct from old.created_at then
    raise exception 'a business''s registration date is not changed through the API'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

revoke all on function providers_guard_registered_at() from public, anon, authenticated;

create trigger providers_guard_registered_at
  before insert or update of created_at on providers
  for each row execute function providers_guard_registered_at();

-- The team's list of every business pages newest first by keyset on
-- (created_at, id): without this every page sorts the whole table.
create index providers_created_at_id_idx on providers (created_at desc, id desc);

-- Two more acts move an account's first day, so they leave a written
-- trail too (decision 11 asks one of a correction). Neither has a
-- screen; both are open to an administrator's session (0058 keeps
-- UPDATE on owner_id, under providers_owner_update's is_admin() check;
-- providers_admin_delete) and to server paths:
--   * moving a business to another account (owner_id): the business
--     takes that account's free period, and its registration joins that
--     account's businesses;
--   * deleting a business: its registration stops counting, so deleting
--     an account's first one moves the account's first day later.
-- providers_audit (0018) watches neither. Each is recorded under whoever
-- did it (null for a server path): the move as before and after
-- owner_id, the deletion as what the row held (owner, name,
-- registration) with an empty after, the removal convention
-- AuditChanges reads (slice 52).
create trigger providers_owner_audit
  after update of owner_id on providers
  for each row execute function audit_changes('provider', 'owner_id');

create function providers_audit_delete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into audit_log (actor_id, target_type, target_id, before, after)
  values (auth.uid(), 'provider', old.id,
          jsonb_build_object('owner_id', old.owner_id, 'name', old.name, 'created_at', old.created_at),
          '{}'::jsonb);
  return null;
end $$;

revoke all on function providers_audit_delete() from public, anon, authenticated;

create trigger providers_audit_delete
  after delete on providers
  for each row execute function providers_audit_delete();

-- =====================================================================
-- E. The free period and the status
-- =====================================================================

-- When an account joined as a parceiro: the registration of the first
-- business it owns (owner decision of 24 December 2026). Not the
-- profile's creation: a client account may become a parceiro years
-- later, and its months start then.
--
-- Every business the account owns counts, whatever its state:
-- unpublished, pending, rejected, suspended, or hidden by moderation.
-- Every such row survives, so its date keeps counting. A parceiro cannot
-- delete a business (only an administrator can, providers_admin_delete),
-- so it cannot delete its first business and open another to restart
-- its months. A business an administrator does delete stops counting;
-- that is the administrator's decision, and it is in the audit trail (D).
--
-- Ownership as it stands: owner_id is not null, and the profile behind
-- it is never deleted while it owns a business (on delete restrict;
-- erasing an account keeps the row, status 'deleted'), so every business
-- has an account to count from, an erased one included. If an
-- administrator moves a business to another account (owner_id; there is
-- no screen for it), it takes that account's free period, and its
-- registration joins that account's businesses; the move is in the
-- audit trail (D).
--
-- Not a session role's: it would tell a signed-in user which businesses
-- share an owner, which 0058 closed to them. subscription_state() calls
-- it as its definer. min() over providers_owner_created_at_idx is one
-- index probe, never a scan of the owner's rows or of the table.
create function parceiro_joined_at(p_owner_id uuid)
returns timestamptz language sql stable parallel safe set search_path = public as $$
  select min(created_at) from providers where owner_id = p_owner_id
$$;

create index providers_owner_created_at_idx on providers (owner_id, created_at);

-- Three months from the later of launch day and the day the account
-- joined (parceiro_joined_at; both days in Luanda), through the end of
-- that day. free_last_day is the last free day, as people read it
-- («Gratuito até 15 de março de 2027»); free_until is the instant it
-- ends (midnight in Luanda after it). Both null while launch day is
-- unset: the period has not started. 30 November + 3 months is 28
-- February (Postgres clamps to the month's end).
create function subscription_free_period(
  p_joined_at timestamptz, p_launch_on date,
  out free_until timestamptz, out free_last_day date)
language sql immutable parallel safe set search_path = public as $$
  select ((x.d + 1)::timestamp at time zone 'Africa/Luanda'), x.d
    from (select (greatest(p_launch_on, (p_joined_at at time zone 'Africa/Luanda')::date)
                  + interval '3 months')::date as d) x
   where p_launch_on is not null
$$;

-- free_period while the free period runs or has not started; after it,
-- active while a paid period runs (active_until, written by nothing
-- yet), lapsed otherwise. A word, with no effect on any listing.
create function subscription_status(p_free_until timestamptz, p_active_until timestamptz, p_at timestamptz)
returns text language sql immutable parallel safe set search_path = public as $$
  select case
           when p_free_until is null or p_at < p_free_until then 'free_period'
           when p_active_until is not null and p_at < p_active_until then 'active'
           else 'lapsed'
         end
$$;

-- One business's state, for its owner or an administrator; no row for
-- anyone else. The free period is its account's (parceiro_since, the
-- Luanda day the account registered its first business, is the same
-- for every business it owns); the plan and the paid period are this
-- business's own. SECURITY DEFINER because launch day sits in
-- platform_settings, which RLS hides from a parceiro: computed as the
-- parceiro, every period would read "not started" (CLAUDE.md, "an empty
-- result is not the same as no constraint"). It also reads owner_id,
-- which a session role cannot.
create function subscription_state(p_provider_id uuid)
returns table (
  status         text,
  launch_on      date,
  parceiro_since date,
  free_until     timestamptz,
  free_last_day  date,
  plan_name      text,
  active_until   timestamptz
)
language sql stable security definer rows 1 set search_path = public as $$
  select subscription_status(f.free_until, s.active_until, now()),
         ps.launch_on, (j.joined_at at time zone 'Africa/Luanda')::date,
         f.free_until, f.free_last_day, sp.name, s.active_until
    from providers p
   cross join platform_settings ps
   -- Never null: p itself is one of its owner's businesses. The coalesce
   -- only keeps a period from silently becoming launch day's alone.
   cross join lateral (select coalesce(parceiro_joined_at(p.owner_id), p.created_at) as joined_at) j
    left join provider_subscriptions s on s.provider_id = p.id
    left join subscription_plans sp on sp.id = s.plan_id
   cross join lateral subscription_free_period(j.joined_at, ps.launch_on) f
   where p.id = p_provider_id
     and (p.owner_id = auth.uid() or is_admin())
$$;

-- Every business's state, for the team's list: newest first, a page at a
-- time (keyset on registration, never OFFSET), optionally one status.
-- No row for anyone but an administrator. The same rule as
-- subscription_state() (parceiro_joined_at, subscription_free_period,
-- subscription_status), computed in one statement per chunk instead of
-- a definer call per business; a definer for the same reasons.
--
-- A status filter must not mean computing every business's state (the
-- system is sized for 100k+ businesses). So:
--   * 'active' and 'lapsed' are empty while launch day's own period
--     runs (or launch day is unset): no period can have ended, and that
--     needs no row read;
--   * 'active' starts from the paid periods that still run
--     (provider_subscriptions_active_until_idx), never from every
--     business;
--   * 'free_period', once launch day's period has ended, reads only
--     businesses registered in the last four months. A business still
--     free then is free because its account joined less than three
--     months and a day ago (launch day's own period is over), and a
--     business is never registered before its account joined;
--   * otherwise it walks providers_created_at_id_idx newest first in
--     chunks, each a LIMIT query, and stops when the page is full. One
--     filtered query would leave the planner to guess how rare a status
--     is, and it guesses a sort of the whole table.
-- What is left is a 'lapsed' page while most businesses are still free,
-- which reads the recent registrations before the first lapsed one: at
-- most four months of them.
create function subscription_page(
  p_status text, p_after_at timestamptz, p_after_id uuid, p_limit integer)
returns table (
  provider_id    uuid,
  name           text,
  registered_at  timestamptz,
  status         text,
  parceiro_since date,
  free_last_day  date,
  plan_name      text
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_launch date;
  v_floor  timestamptz;
  v_limit  integer := least(greatest(coalesce(p_limit, 0), 0), 201);
  v_count  integer := 0;
  v_chunk  integer;
  v_seen   integer;
  v_at     timestamptz := p_after_at;
  v_id     uuid := p_after_id;
  r        record;
begin
  if not is_admin() or v_limit = 0 then
    return;
  end if;
  if p_status is not null and p_status not in ('free_period', 'active', 'lapsed') then
    raise exception 'unknown subscription status %', p_status using errcode = 'invalid_parameter_value';
  end if;
  -- No cursor: start above every registration.
  if v_at is null or v_id is null then
    v_at := 'infinity';
    v_id := 'ffffffff-ffff-ffff-ffff-ffffffffffff';
  end if;
  select ps.launch_on into v_launch from platform_settings ps;

  -- The earliest any free period can end: launch day's own, which every
  -- account's is at least (greatest() ignores the null).
  if now() < coalesce((select f.free_until from subscription_free_period(null, v_launch) f), 'infinity') then
    if p_status in ('active', 'lapsed') then
      return;
    end if;
  elsif p_status = 'free_period' then
    v_floor := now() - interval '4 months';
  end if;
  v_floor := coalesce(v_floor, '-infinity');

  -- Each query below first picks its businesses with plain columns (a
  -- MATERIALIZED CTE, which the planner cannot fold into the rest), and
  -- only then computes their state: computed first, the state of every
  -- business would be worked out before the join or the sort.
  if p_status = 'active' then
    return query
      -- Starts from running paid periods (partial index on active_until).
      -- LIMIT 1 (the id is the primary key, so it changes nothing) stops the
      -- planner pulling the lateral up into a join that reads every business:
      -- each paid period stays one lookup by key.
      with paid as materialized (
        select p.id, p.name, p.created_at, p.owner_id, s.plan_id, s.active_until
          from provider_subscriptions s
         cross join lateral (select q.id, q.name, q.created_at, q.owner_id
                               from providers q where q.id = s.provider_id limit 1) p
         where s.active_until > now()
           and (p.created_at, p.id) < (v_at, v_id))
      select c.id, c.name, c.created_at, x.status,
             (j.joined_at at time zone 'Africa/Luanda')::date, f.free_last_day, sp.name
        from paid c
       cross join lateral (select coalesce(parceiro_joined_at(c.owner_id), c.created_at) as joined_at) j
        left join subscription_plans sp on sp.id = c.plan_id
       cross join lateral subscription_free_period(j.joined_at, v_launch) f
       cross join lateral (select subscription_status(f.free_until, c.active_until, now()) as status) x
       where x.status = 'active'
       order by c.created_at desc, c.id desc
       limit v_limit;
    return;
  end if;

  -- Unfiltered, every row read is shown: one chunk of the page's size.
  v_chunk := case when p_status is null then v_limit else 200 end;
  <<chunks>>
  loop
    v_seen := 0;
    for r in
      with chunk as materialized (
        select p.id, p.name, p.created_at, p.owner_id
          from providers p
         -- Bounds, not ORs: a cached generic plan keeps them index
         -- conditions (an OR would leave only a filter, read row by row).
         where (p.created_at, p.id) < (v_at, v_id)
           and p.created_at >= v_floor
         order by p.created_at desc, p.id desc
         limit v_chunk)
      select c.id, c.name, c.created_at, j.joined_at, f.free_last_day, sp.name as plan_name,
             subscription_status(f.free_until, s.active_until, now()) as status
        from chunk c
       cross join lateral (select coalesce(parceiro_joined_at(c.owner_id), c.created_at) as joined_at) j
        left join provider_subscriptions s on s.provider_id = c.id
        left join subscription_plans sp on sp.id = s.plan_id
       cross join lateral subscription_free_period(j.joined_at, v_launch) f
       order by c.created_at desc, c.id desc
    loop
      v_seen := v_seen + 1;
      v_at := r.created_at;
      v_id := r.id;
      continue when p_status is not null and r.status is distinct from p_status;
      provider_id    := r.id;
      name           := r.name;
      registered_at  := r.created_at;
      status         := r.status;
      parceiro_since := (r.joined_at at time zone 'Africa/Luanda')::date;
      free_last_day  := r.free_last_day;
      plan_name      := r.plan_name;
      return next;
      v_count := v_count + 1;
      exit chunks when v_count >= v_limit;
    end loop;
    exit when v_seen < v_chunk;
  end loop;
end $$;

revoke all on function parceiro_joined_at(uuid) from public, anon, authenticated;
revoke all on function subscription_free_period(timestamptz, date) from public, anon;
revoke all on function subscription_status(timestamptz, timestamptz, timestamptz) from public, anon;
revoke all on function subscription_state(uuid) from public, anon;
revoke all on function subscription_page(text, timestamptz, uuid, integer) from public, anon;
grant execute on function parceiro_joined_at(uuid) to service_role;
grant execute on function subscription_free_period(timestamptz, date) to authenticated, service_role;
grant execute on function subscription_status(timestamptz, timestamptz, timestamptz) to authenticated, service_role;
grant execute on function subscription_state(uuid) to authenticated, service_role;
grant execute on function subscription_page(text, timestamptz, uuid, integer) to authenticated, service_role;

comment on table subscription_plans is
  'Parceiro subscription plans (slice 72). Administrator-managed rows; nothing charges them yet.';
comment on table provider_subscriptions is
  'Which plan a business is on (slice 72). active_until is written by no session role.';
comment on column platform_settings.launch_on is
  'Launch day, a day in Luanda. Starts every parceiro account''s three free months (slice 72).';

-- ─────────────── 0071_project_due_date_floor.sql ───────────────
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

-- ─────────────── 0073_provider_trust_facts.sql ───────────────
-- =====================================================================
-- 0073 — what a visitor may know about how a parceiro works (slice 75)
--
-- The parceiro profile's trust block (visitor UX plan §4.5, stage V4)
-- says two facts drawn from behaviour, never popularity:
--
--   * «Responde normalmente em cerca de 3 horas»: how long the parceiro
--     takes to answer a booking request;
--   * «12 reservas concluídas na NGUEZA»: bookings that actually happened.
--
-- A visitor reads no booking and no booking event (RLS), so either number
-- computed as anon would be zero for everyone, and "0 reservas" reads as
-- a fact about the parceiro (CLAUDE.md, "an empty result is not the same
-- as no constraint"). This SECURITY DEFINER function returns only the two
-- derived numbers, and only for a parceiro the public may see.
--
-- THE SAMPLE RULE (plan §2.2): a number from fewer than 3 cases is not
-- shown at all, here, in the database, so no page can show a weak number
-- by mistake. Below it the column is null; the page then says nothing.
-- The page applies the same 3 to the average of reviews, which visitors
-- may read anyway (lib/profile-labels.ts, TRUST_MIN_SAMPLE).
--
-- WHAT COUNTS
--
--   Completed bookings: status 'completed' (set by the job once the event
--   has ended, 0031) with a client. A manual block has no client.
--
--   Response time: over the requests of the last 365 days that reached a
--   decision about the parceiro's answer:
--     * answered: the first move out of 'requested' to 'accepted' or
--       'rejected' (a rejection is an answer too), timed from the request;
--     * lapsed: 'requested' to 'expired' (the parceiro let the 48 hours
--       run out). It counts as never answered, an infinite time.
--   Not counted: requests still open, cancelled by the client before an
--   answer, or released as 'unavailable' because another booking took the
--   date. None of those says anything about the parceiro.
--   The figure is the median (percentile_cont) in whole hours, rounded
--   up. Lapsed requests sort last as +infinity, so when half or more of
--   the requests lapsed the median is not finite and nothing is shown:
--   «responde normalmente» must not be said of a parceiro who mostly does
--   not. (percentile_cont between a finite time and infinity is infinity;
--   between two infinities it is NaN, which sorts above infinity in
--   Postgres. Both fail `< 'infinity'`.)
--
-- Append-only, no data change, safe on live data: one new function, no
-- table touched. The build that reads it treats a missing function as
-- "nothing to show" (42883), so deploy order does not matter.
-- =====================================================================

create or replace function provider_trust_facts(p_provider uuid)
returns table (completed_bookings integer, response_hours integer)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with completed as (
    select count(*)::int as n
      from bookings b
     where b.provider_id = p_provider
       and b.client_id is not null
       and b.status = 'completed'
  ), decided as (
    select case
             when a.answered_at is not null
               then extract(epoch from (a.answered_at - b.created_at))::float8 / 3600.0
             else 'infinity'::float8
           end as hours
      from bookings b
      cross join lateral (
        select min(e.created_at) filter (where e.to_status in ('accepted', 'rejected')) as answered_at,
               bool_or(e.to_status = 'expired') as lapsed
          from booking_events e
         where e.booking_id = b.id and e.from_status = 'requested'
      ) a
     where b.provider_id = p_provider
       and b.client_id is not null
       and b.created_at > now() - interval '365 days'
       and (a.answered_at is not null or a.lapsed)
  ), response as (
    select count(*)::int as n,
           percentile_cont(0.5) within group (order by hours) as median
      from decided
  )
  select case when c.n >= 3 then c.n end,
         case when r.n >= 3 and r.median < 'infinity'::float8
              then greatest(ceil(r.median), 1)::int end
    from completed c cross join response r
   where provider_is_public(p_provider)
$$;

comment on function provider_trust_facts(uuid) is
  'Slice 75: completed bookings and the median hours to answer a request, each null under 3 cases, '
  'for a parceiro the public may see (provider_is_public); no row otherwise. Numbers only, never bookings.';

revoke all on function provider_trust_facts(uuid) from public;
grant execute on function provider_trust_facts(uuid) to anon, authenticated, service_role;

-- ─────────────── 0076_media_dominant_colour.sql ───────────────
-- =====================================================================
-- 0076 — a photograph's dominant colour (slice 79, plan §3.5, V7)
--
-- Pages paint a photograph's main colour where it will appear, before
-- the image itself arrives, so a gallery on a slow phone shows the shape
-- of what is coming instead of an empty box.
--
-- The colour is worked out in the parceiro's browser at upload, from the
-- same canvas PhotoUpload already redraws every photograph through (to
-- strip EXIF and scale it down). The application server never touches a
-- pixel: it receives seven characters beside the object key it already
-- receives, and stores them (CLAUDE.md, "never process or store images on
-- the app server").
--
-- One nullable column, no default:
--
--   * Photographs uploaded before this, and any upload whose browser
--     could not decode the file, have none. Pages fall back to the
--     no-photo ground, --cor-fundo-suave (--azul-100), as they do today.
--   * Adding a nullable column with no default rewrites nothing; the
--     check reads existing rows once (all null) under the ALTER's lock,
--     on a table of at most 30 rows per parceiro.
--   * The previous build names its columns on every insert and select of
--     media (lib/photos.ts, lib/search.ts, lib/provider.ts, lib/home.ts,
--     seed/examples/photos/photos.sql), so it keeps working unchanged
--     with the column present. Apply BEFORE the slice-79 deploy: that
--     build writes and reads the column.
--
-- The check is a wall, not a formality: the value is written into a
-- `style` attribute on public pages (as a CSS custom property), so
-- nothing but a lowercase #rrggbb may ever be stored, whoever writes it.
-- lib/photo-colour.ts applies the same rule before the insert and again
-- before the render.
--
-- Row-level security is unchanged: the column follows its media row.
-- media_owner_write lets a parceiro write it on their own photographs
-- only; media_public_read shows it exactly where the photograph itself
-- is shown. No grant changes: media has table-level grants (0062), so
-- the new column inherits them.
-- =====================================================================

set local lock_timeout = '5s';

alter table media
  add column dominant_colour text
    constraint media_dominant_colour_hex check (dominant_colour ~ '^#[0-9a-f]{6}$');

comment on column media.dominant_colour is
  'The photograph''s most common colour as #rrggbb, computed in the uploader''s browser '
  '(app/painel/[providerId]/fotos/PhotoUpload.tsx). Painted behind the image while it loads. '
  'Null for photographs uploaded before 0076 or when the browser could not decode the file.';

-- ─────────────── 0077_appointment_schedules.sql ───────────────
-- =====================================================================
-- 0077 — opening hours, time off and appointment terms (slice 59a)
--
-- The first of slice 59's four migrations (spec/slices/59-appointments-
-- and-home-services.md, D2–D4). Parceiros describe *when* and *how* they
-- work; nothing here changes how a booking is made yet. Slice 59b (0078)
-- reads all of it at request time.
--
--   1. Five appointment terms on each offering (services): its duration,
--      the time it needs after each booking, the notice it asks, the grid
--      its start times sit on and where the work happens. The parceiro sets
--      them; duration, buffer and place are audited.
--   2. A switch, home_visits_open, off: while it is off a parceiro cannot
--      make an offering «em casa do cliente». The Privacidade update a
--      person writes comes first (spec, "Rollout" 4).
--   3. provider_working_hours: weekly intervals in Luanda time, for the
--      parceiro or for one offering. Public for public parceiros.
--   4. provider_time_off: dated periods off, for the parceiro or one
--      offering. Private to the owner and administrators.
--
-- SAFE BEFORE ITS DEPLOY. Every new column is nullable or defaulted and
-- the two tables start empty. Today's build never writes any of it, and
-- no trigger on bookings changes. The one thing today's build will see is
-- a third row in platform_switches: its admin page lists it under its key
-- with a button its action refuses (it accepts the two old keys only), so
-- flipping it waits for the 59a deploy. tests/migration-0077.sh rehearses
-- this on a database with services and bookings.
-- =====================================================================

-- ---- 1. appointment terms on the offering (D2) ----------------------------
-- An offering is an appointment offering exactly when it is capacity_slot
-- and has a duration. Nothing is backfilled: a duration for a live service
-- would be invented. Constant defaults, so adding the columns rewrites
-- nothing and fires no trigger: updated_at stays as it was.
alter table services
  add column duration_minutes integer
    constraint services_duration_minutes
      check (duration_minutes between 5 and 720 and duration_minutes % 5 = 0),
  add column buffer_minutes integer not null default 0
    constraint services_buffer_minutes
      check (buffer_minutes between 0 and 240 and buffer_minutes % 5 = 0),
  add column notice_minutes integer not null default 60
    constraint services_notice_minutes
      check (notice_minutes between 0 and 10080),
  add column slot_step_minutes integer not null default 30
    constraint services_slot_step_minutes
      check (slot_step_minutes in (10, 15, 20, 30, 60)),
  -- A closed mechanic, like fulfilment_model, not a category: a CHECK is
  -- right here (CLAUDE.md forbids enums for categories and locations).
  -- Null means "not stated", which is every existing service.
  add column service_place text
    constraint services_service_place
      check (service_place in ('at_provider', 'at_client', 'remote'));

comment on column services.duration_minutes is
  'Minutes one appointment lasts. With fulfilment_model capacity_slot, makes the offering an appointment offering (0078 derives ends_at from it). Null: booked as a free window, as before 0077.';
comment on column services.buffer_minutes is
  'Minutes after each appointment (travel, cleaning up). Counts against capacity (0078), not against opening hours.';
comment on column services.notice_minutes is
  'How far ahead a client must ask, in minutes (0078 refuses a start inside it).';
comment on column services.slot_step_minutes is
  'The grid of start times offered to clients. Not enforced on a request; 0078 enforces 5-minute starts only.';
comment on column services.service_place is
  'Where the work happens: at_provider, at_client (needs platform_switches.home_visits_open to be set by a parceiro) or remote. Null: not stated.';

-- A duration changes how many bookings fit, as a price unit changes what a
-- price means (0050); the place decides whether a client's address is
-- asked for (0079). Notice and step shape only what is offered.
drop trigger services_audit on services;
create trigger services_audit
  after update on services
  for each row execute function audit_changes('service', 'price_mode', 'price_minor', 'price_max_minor',
                                              'price_unit', 'is_active', 'fulfilment_model',
                                              'concurrency_limit', 'duration_minutes',
                                              'buffer_minutes', 'service_place');

-- ---- 2. the home-visits switch -------------------------------------------
-- A row of 0039's table, so an administrator flips it from /admin and
-- every flip is audited there. Unlike the other two, «on» ALLOWS
-- something: parceiros may offer services at the client's home.
alter table platform_switches drop constraint platform_switches_key_check;
alter table platform_switches add constraint platform_switches_key_check
  check (key in ('bookings_paused', 'signups_paused', 'home_visits_open'));

insert into platform_switches (key) values ('home_visits_open') on conflict (key) do nothing;

-- Whether home visits are open. SECURITY DEFINER so the answer never
-- depends on what the writer may read: the table is public today, but a
-- trigger must not start passing everything the day a policy narrows. The
-- services trigger runs as the writer, so signed-in users need it; a
-- visitor writes no service and gets nothing.
create or replace function home_visits_open()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select is_on from platform_switches where key = 'home_visits_open'), false);
$$;

revoke all on function home_visits_open() from public, anon;
grant execute on function home_visits_open() to authenticated, service_role;

-- A parceiro cannot make an offering «em casa do cliente» while the switch
-- is off. Only the move INTO at_client is judged: an offering already at
-- the client's home (set while the switch was on, or by an administrator)
-- keeps saving its price and name after the switch goes off; 0079 is what
-- refuses its requests then. Administrators, the service role and
-- migrations are exempt (acting_as_end_user(), 0031). INVOKER, so
-- acting_as_end_user() sees the real caller.
create or replace function services_guard_home_visits()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.service_place is distinct from 'at_client'
     or (tg_op = 'UPDATE' and old.service_place is not distinct from 'at_client') then
    return new;
  end if;
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;
  if not home_visits_open() then
    raise exception 'services at the client''s home are not open yet'
      using errcode = 'check_violation', constraint = 'services_home_visits_closed';
  end if;
  return new;
end $$;

revoke all on function services_guard_home_visits() from public, anon, authenticated;

create trigger services_guard_home_visits
  before insert or update of service_place on services
  for each row execute function services_guard_home_visits();

-- ---- 3. opening hours (D3) -------------------------------------------------
-- Weekly intervals, read in Africa/Luanda (0078 takes the weekday and the
-- local time of a start with "at time zone 'Africa/Luanda'"; nothing
-- assumes +01:00). Rows with service_id null are the parceiro's hours; an
-- offering with rows of its own uses only those.
--
-- opens < closes on one day: an interval past midnight is two rows, and no
-- appointment crosses midnight. closes may be 24:00, the end of the day.
-- Five-minute marks, the grain of a booking's start (0078).
create table provider_working_hours (
  id          uuid primary key default gen_random_uuid(),
  provider_id uuid not null references providers (id) on delete cascade,
  service_id  uuid references services (id) on delete cascade,
  weekday     smallint not null
    constraint provider_working_hours_weekday check (weekday between 1 and 7),  -- ISO: 1 = Monday
  opens       time not null,
  closes      time not null,
  created_at  timestamptz not null default now(),
  constraint provider_working_hours_order check (opens < closes),
  constraint provider_working_hours_minute check (
    extract(second from opens) = 0 and extract(second from closes) = 0
    and extract(minute from opens)::int % 5 = 0 and extract(minute from closes)::int % 5 = 0),
  -- No two intervals of one scope overlap. The coalesce is deliberate: in
  -- an exclusion constraint "=" never matches NULLs, so without it two
  -- rows of the parceiro's own hours (service_id null) would never clash.
  -- [) ranges: 08:00–12:00 and 12:00–18:00 touch but do not overlap.
  constraint provider_working_hours_no_overlap exclude using gist (
    provider_id with =,
    (coalesce(service_id, '00000000-0000-0000-0000-000000000000'::uuid)) with =,
    weekday with =,
    int4range((extract(epoch from opens) / 60)::int, (extract(epoch from closes) / 60)::int) with &&
  )
);

create index provider_working_hours_service_idx on provider_working_hours (service_id)
  where service_id is not null;

comment on table provider_working_hours is
  'Weekly opening intervals in Africa/Luanda time (slice 59a). service_id null: the parceiro''s hours; otherwise that offering''s own, which replace the parceiro''s for it. At most 3 per day per scope. Public for public parceiros.';

-- The per-parceiro lock every write of opening hours takes, held to the
-- end of the transaction. The guard below takes it before it counts; a
-- save that replaces a week (lib/schedule.ts saveWeek) takes it before
-- its DELETE, so two saves of one week run one after the other and the
-- second's DELETE, a later statement under READ COMMITTED, sees and
-- removes what the first committed. Without it both weeks would stay.
-- INVOKER and returns nothing: it only makes the caller wait.
create or replace function provider_working_hours_lock(p_provider uuid)
returns void
language sql
set search_path = public, pg_temp
as $$
  select pg_advisory_xact_lock(hashtextextended('provider_working_hours:' || p_provider::text, 0))
$$;

revoke all on function provider_working_hours_lock(uuid) from public, anon;
grant execute on function provider_working_hours_lock(uuid) to authenticated, service_role;

-- An offering's hours belong to its own parceiro, and a scope holds at
-- most 3 intervals a day (21 rows a scope at most). INVOKER: only the
-- owner and administrators write here (RLS), and both read every row of
-- the parceiro, so the count is whole. The advisory lock, per parceiro,
-- makes two concurrent saves count after one another; under READ
-- COMMITTED the count, a later statement, sees what the first committed.
create or replace function provider_working_hours_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform provider_working_hours_lock(new.provider_id);
  if new.service_id is not null
     and not exists (select 1 from services s where s.id = new.service_id and s.provider_id = new.provider_id) then
    raise exception 'an offering''s hours belong to its own parceiro'
      using errcode = 'check_violation', constraint = 'provider_working_hours_service';
  end if;
  if (select count(*) from provider_working_hours h
       where h.provider_id = new.provider_id
         and h.service_id is not distinct from new.service_id
         and h.weekday = new.weekday
         and h.id <> new.id) >= 3 then
    raise exception 'at most 3 intervals a day'
      using errcode = 'check_violation', constraint = 'provider_working_hours_per_day';
  end if;
  return new;
end $$;

revoke all on function provider_working_hours_guard() from public, anon, authenticated;

create trigger provider_working_hours_guard
  before insert or update on provider_working_hours
  for each row execute function provider_working_hours_guard();

alter table provider_working_hours enable row level security;

-- The profile shows «Horário» (59b), so anyone reads a public parceiro's
-- hours. Owners and administrators read and write every row.
create policy provider_working_hours_read on provider_working_hours
  for select using (provider_is_public(provider_id) or owns_provider(provider_id) or is_admin());
create policy provider_working_hours_owner_write on provider_working_hours
  for all using (owns_provider(provider_id) or is_admin())
  with check (owns_provider(provider_id) or is_admin());

revoke all on provider_working_hours from anon, authenticated;
grant select on provider_working_hours to anon;
grant select, insert, update, delete on provider_working_hours to authenticated;
grant all on provider_working_hours to service_role;

-- ---- 4. time off (D4) ------------------------------------------------------
-- When the parceiro, or one offering, takes no new requests. Its own table
-- and not blocked bookings: a blocked booking takes one unit of capacity,
-- and «estou de férias» closes all of them. Private: visitors learn only
-- that a time is not offered (0078), never the period or its note.
create table provider_time_off (
  id          uuid primary key default gen_random_uuid(),
  provider_id uuid not null references providers (id) on delete cascade,
  service_id  uuid references services (id) on delete cascade,
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  note        text constraint provider_time_off_note check (char_length(note) <= 300),
  created_at  timestamptz not null default now(),
  constraint provider_time_off_order check (ends_at > starts_at),
  constraint provider_time_off_length check (ends_at - starts_at <= interval '366 days')
);

-- The painel's keyset list, (starts_at, id) per parceiro, and the read
-- 0078 makes at request time.
create index provider_time_off_provider_idx on provider_time_off (provider_id, starts_at, id);
create index provider_time_off_service_idx on provider_time_off (service_id) where service_id is not null;

comment on table provider_time_off is
  'Dated periods off (slice 59a). service_id null closes the whole parceiro; otherwise that offering only. Owner and administrators only; at most 200 future rows per parceiro. Never cancels a booking.';

-- An offering's time off belongs to its own parceiro; a new period (or one
-- moved) must end in the future; at most 200 periods still to end per
-- parceiro, counted when a row joins them. The same lock-then-count as the hours, per parceiro.
create or replace function provider_time_off_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('provider_time_off:' || new.provider_id::text, 0));
  if new.service_id is not null
     and not exists (select 1 from services s where s.id = new.service_id and s.provider_id = new.provider_id) then
    raise exception 'an offering''s time off belongs to its own parceiro'
      using errcode = 'check_violation', constraint = 'provider_time_off_service';
  end if;
  if (tg_op = 'INSERT' or new.starts_at is distinct from old.starts_at or new.ends_at is distinct from old.ends_at)
     and new.ends_at <= now() then
    raise exception 'time off must end in the future'
      using errcode = 'check_violation', constraint = 'provider_time_off_past';
  end if;
  -- Counted only when the row becomes one still to come: a new period, a
  -- past one moved to end in the future, or one moved to another parceiro.
  -- Editing the note of a past period adds nothing to come.
  if new.ends_at > now()
     and (tg_op = 'INSERT' or old.ends_at <= now() or new.provider_id is distinct from old.provider_id)
     and (select count(*) from provider_time_off t
           where t.provider_id = new.provider_id and t.ends_at > now() and t.id <> new.id) >= 200 then
    raise exception 'at most 200 periods of time off still to come'
      using errcode = 'check_violation', constraint = 'provider_time_off_limit';
  end if;
  return new;
end $$;

revoke all on function provider_time_off_guard() from public, anon, authenticated;

create trigger provider_time_off_guard
  before insert or update on provider_time_off
  for each row execute function provider_time_off_guard();

alter table provider_time_off enable row level security;

create policy provider_time_off_owner on provider_time_off
  for all using (owns_provider(provider_id) or is_admin())
  with check (owns_provider(provider_id) or is_admin());

revoke all on provider_time_off from anon, authenticated;
grant select, insert, update, delete on provider_time_off to authenticated;
grant all on provider_time_off to service_role;

-- ---- a suspended or erased account writes nothing, here too ------------
-- 0081 (section 11) gives every RLS table that exists when it runs a
-- RESTRICTIVE *_active_account_{insert,update,delete} policy. A fresh
-- database applies 0077 before 0081, and 0081 then covers these two tables
-- itself. Live applies 0077 after 0081 (slice 59a merged late), so there
-- nothing would cover them: apply 0081's exact rule to the tables this
-- migration creates, only once account_is_active() exists, and only where
-- the policy is not already there. tests/migration-live-order.sh proves
-- both orders end in the same schema.
do $$
declare
  v_tab text;
  v_cmd text;
  v_rel text;
  v_pol text;
begin
  if to_regprocedure('public.account_is_active()') is null then
    return;
  end if;
  foreach v_tab in array array['provider_time_off', 'provider_working_hours'] loop
    v_rel := format('public.%I', v_tab);
    foreach v_cmd in array array['insert', 'update', 'delete'] loop
      v_pol := v_tab || '_active_account_' || v_cmd;
      if (has_table_privilege('authenticated', v_rel, v_cmd)
          or (v_cmd <> 'delete' and has_any_column_privilege('authenticated', v_rel, v_cmd)))
         and not exists (select 1 from pg_policies
                          where schemaname = 'public' and tablename = v_tab and policyname = v_pol) then
        execute format('create policy %I on %s as restrictive for %s to authenticated %s',
          v_pol, v_rel, v_cmd,
          case v_cmd
            when 'insert' then 'with check (account_is_active())'
            when 'update' then 'using (account_is_active()) with check (account_is_active())'
            else 'using (account_is_active())'
          end);
      end if;
    end loop;
  end loop;
end $$;

-- ─────────────── 0078_appointment_bookings.sql ───────────────
-- =====================================================================
-- 0078 — clients book a time (slice 59b)
--
-- The second of slice 59's four migrations (spec/slices/59-appointments-
-- and-home-services.md, D1, D5, D6). 0077 let parceiros describe when and
-- how they work; this makes a booking of an appointment offering obey it.
--
-- An appointment offering is a capacity_slot service with a duration
-- (0077). For a booking of one:
--
--   1. its shape is the offering's (D6). bookings_set_shape derives
--      ends_at = starts_at + duration and copies the offering's buffer onto
--      the booking; the client sends only a start. Two new columns,
--      bookings.appointment and bookings.buffer_minutes, carry the shape,
--      frozen like blocks_calendar;
--   2. a client's request is refused, each under its own name, before the
--      notice period (bookings_notice), outside the opening hours of its
--      Luanda day (bookings_outside_hours), over time off
--      (bookings_time_off) or off a five-minute mark (bookings_minute).
--      Until 0079 gives home services an address, every client request
--      for an «em casa do cliente» offering is refused
--      (bookings_address_required);
--   3. a hold occupies [starts_at, ends_at + buffer): the capacity rule of
--      0053, counted by one function both the trigger and the visitors'
--      answer use (capacity_pool_ranges / capacity_pool_count);
--   4. a pending request answers before its start: requested and accepted
--      expire no later than starts_at (awaiting_payment keeps its 24 h);
--   5. visitors may ask three things, and learn only the answer:
--      service_is_free, service_free_slots, service_free_days (D5).
--
-- THE RLS TRAP (CLAUDE.md, "An empty result is not the same as no
-- constraint"). A client cannot read time off (0077), so a check run as
-- the client would find none and pass every request. The request trigger
-- stays INVOKER, so acting_as_end_user() sees the real caller, and asks a
-- SECURITY DEFINER helper, appointment_refusal(), for the answer.
-- tests/sql/78_appointment_bookings.sql asserts a client request over
-- time off IS refused.
--
-- SAFE BEFORE ITS DEPLOY.
--   * The request trigger acts only on client bookings that name an
--     offering; the 59a build never sends service_id. Every existing
--     service has no duration, so no booking it makes is an appointment.
--   * The new columns default to false / 0 (constant defaults: no rewrite,
--     no trigger fired, updated_at unchanged).
--   * With buffer 0, which every existing booking has, the capacity count
--     is the same window as before; the pool logic is 0053's, moved.
--   * Expiry changes only for appointments, which do not exist yet.
--   * The functions are new.
-- tests/migration-0078.sh rehearses it with the 59a build's writes.
-- =====================================================================

set local lock_timeout = '5s';

-- ---- 1. the shape columns (D6) ---------------------------------------------
alter table bookings
  add column appointment boolean not null default false,
  add column buffer_minutes integer not null default 0
    constraint bookings_buffer_minutes check (buffer_minutes between 0 and 240);

comment on column bookings.appointment is
  'A booking of an appointment offering (capacity_slot with a duration, 0077): its end is derived from the duration, and its request obeys opening hours, time off and notice. Set by bookings_set_shape from the offering; never by a writer.';
comment on column bookings.buffer_minutes is
  'Minutes after the booking that also count against capacity (the offering''s buffer when it was made; 0 for an occupied-time block). Set by bookings_set_shape; never by a writer.';

-- ---- 2. what an offering makes of a booking ---------------------------------
-- Who may read an offering's appointment rules through the two writer's
-- helpers below. They are granted to authenticated, because the triggers
-- run as the writer, so any signed-in account can also call them over RPC.
-- A stranger must learn from them only what it could learn by asking: the
-- rules of an active offering of a public parceiro (and, with
-- p_appointment, only of an appointment offering). The owner and
-- administrators read their own; a context with no signed-in user (the
-- service role, migrations, jobs; anon reaches the helpers only through
-- the gated public functions of section 7) is trusted, as
-- acting_as_end_user() already treats it in the triggers. Every writer the
-- triggers judge passes: a client's INSERT names an active offering of a
-- public parceiro, or is refused anyway (the insert policy,
-- bookings_service_inactive). Slice 59b review.
create or replace function appointment_rules_readable(p_service uuid, p_appointment boolean)
returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is null
      or is_admin()
      or exists (select 1 from services s
                  where s.id = p_service
                    and (owns_provider(s.provider_id)
                         or (s.is_active
                             and provider_is_public(s.provider_id)
                             and (not p_appointment
                                  or (s.fulfilment_model = 'capacity_slot' and s.duration_minutes is not null)))))
$$;

revoke all on function appointment_rules_readable(uuid, boolean) from public, anon, authenticated, service_role;

-- Whether a booking of this offering is an appointment, how long it lasts,
-- the buffer after it and where the work happens. SECURITY DEFINER for the
-- reason booking_fulfilment (0053) is: the shape trigger runs as the
-- writer, whose RLS must not hide the offering. Not callable by visitors;
-- signed-in users need it because the triggers run as them. An offering of
-- another parceiro answers "not an appointment" (bookings_set_shape has
-- already refused it through booking_fulfilment), and so does one the
-- caller may not read (appointment_rules_readable): a hidden parceiro's or
-- a retired offering, asked by a stranger.
create or replace function booking_appointment_terms(p_provider uuid, p_service uuid,
                                                     out appointment boolean, out duration integer,
                                                     out buffer integer, out place text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  appointment := false;
  duration := null;
  buffer := 0;
  place := null;
  if p_service is null or not appointment_rules_readable(p_service, false) then
    return;
  end if;
  select s.fulfilment_model = 'capacity_slot' and s.duration_minutes is not null,
         s.duration_minutes, s.buffer_minutes, s.service_place
    into appointment, duration, buffer, place
    from services s
   where s.id = p_service and s.provider_id = p_provider;
  if not found then
    appointment := false; duration := null; buffer := 0; place := null;
    return;
  end if;
  if not appointment then
    duration := null;
    buffer := 0;
  end if;
end $$;

revoke all on function booking_appointment_terms(uuid, uuid) from public, anon;
grant execute on function booking_appointment_terms(uuid, uuid) to authenticated, service_role;

-- Redefined from 0053. Same trigger (bookings_00_set_shape, first in
-- line). New: appointment and buffer_minutes come from the offering, kept
-- on an UPDATE that keeps the provider, offering and space (a later edit
-- of the offering never re-shapes a booking), and a new non-blocked
-- booking of an appointment offering gets its end from the duration,
-- whatever the writer sent. An occupied-time block (status blocked) keeps
-- the window the parceiro gave and carries no buffer: it says exactly
-- which time is taken.
create or replace function bookings_set_shape()
returns trigger language plpgsql as $$
declare
  v_model text;
  v_resource_provider uuid;
  v_appointment boolean;
  v_duration integer;
  v_buffer integer;
begin
  if tg_op = 'UPDATE'
     and new.provider_id is not distinct from old.provider_id
     and new.service_id is not distinct from old.service_id
     and new.resource_id is not distinct from old.resource_id then
    new.blocks_calendar := old.blocks_calendar;
    new.appointment := old.appointment;
    new.buffer_minutes := old.buffer_minutes;
    return new;
  end if;

  if not exists (select 1 from providers where id = new.provider_id) then
    raise exception 'unknown provider %', new.provider_id using errcode = 'foreign_key_violation';
  end if;

  select model into v_model from booking_fulfilment(new.provider_id, new.service_id);
  new.blocks_calendar := (v_model = 'exclusive_slot');

  select appointment, duration, buffer into v_appointment, v_duration, v_buffer
    from booking_appointment_terms(new.provider_id, new.service_id);
  new.appointment := v_appointment;
  new.buffer_minutes := case when v_appointment and new.status <> 'blocked' then v_buffer else 0 end;
  if tg_op = 'INSERT' and v_appointment and new.status <> 'blocked' then
    new.ends_at := new.starts_at + make_interval(mins => v_duration);
  end if;

  -- A client names an offering the supplier still sells. Read under the
  -- client's RLS, which shows only active services of public suppliers.
  if tg_op = 'INSERT' and new.service_id is not null and acting_as_end_user() and not is_admin()
     and not exists (select 1 from services where id = new.service_id and is_active) then
    raise exception 'service % is not offered', new.service_id
      using errcode = 'check_violation', constraint = 'bookings_service_inactive';
  end if;

  if new.blocks_calendar and new.resource_id is null then
    raise exception 'a booking of the whole date needs a space (provider %)', new.provider_id
      using errcode = 'check_violation', constraint = 'bookings_resource_required';
  end if;

  if not new.blocks_calendar and new.resource_id is not null then
    raise exception 'only a booking of the whole date takes a space (provider %)', new.provider_id
      using errcode = 'check_violation', constraint = 'bookings_resource_forbidden';
  end if;

  if new.resource_id is not null then
    select provider_id into v_resource_provider from resources where id = new.resource_id;
    if v_resource_provider is distinct from new.provider_id then
      raise exception 'resource % does not belong to provider %', new.resource_id, new.provider_id
        using errcode = 'check_violation', constraint = 'bookings_resource_provider';
    end if;
  end if;

  return new;
end $$;

-- ---- 3. what a request may ask for (D1, layer 1) ---------------------------
-- The name of the rule a request of this offering for [p_starts_at,
-- p_ends_at) breaks, or null. Read in Africa/Luanda ("at time zone"; no
-- +01:00 is assumed anywhere):
--
--   bookings_minute         the start is not on a five-minute mark;
--   bookings_notice         the start is inside the offering's notice;
--   bookings_outside_hours  the window does not lie inside one opening
--                           interval of its Luanda day: the offering's own
--                           hours if it has any, else the parceiro's; none
--                           at all refuses every time. The window may end
--                           at midnight (an interval closing 24:00), never
--                           after it;
--   bookings_time_off       the window overlaps time off of the parceiro
--                           or of this offering.
--
-- SECURITY DEFINER: time off is private (0077), and a client's RLS would
-- hide it (the trap named at the top). Granted to signed-in users because
-- the INVOKER trigger below calls it as the writer, never to visitors; it
-- returns only a rule's name for an offering and a window, which a signed-
-- in client learns anyway by asking, and only for an offering it could ask
-- for: for anything else (a hidden parceiro, a retired or legacy offering)
-- a stranger gets null (appointment_rules_readable). The buffer counts
-- against capacity, not against hours: the last client may end at closing
-- time.
create or replace function appointment_refusal(p_service uuid, p_starts_at timestamptz, p_ends_at timestamptz)
returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_provider uuid;
  v_notice integer;
  v_local_start timestamp := p_starts_at at time zone 'Africa/Luanda';
  v_local_end timestamp := p_ends_at at time zone 'Africa/Luanda';
  v_day date;
  v_from integer;
  v_to integer;
  v_own boolean;
begin
  select s.provider_id, s.notice_minutes into v_provider, v_notice from services s where s.id = p_service;
  if not found or p_starts_at is null or p_ends_at is null
     or not appointment_rules_readable(p_service, true) then
    return null;
  end if;

  if date_trunc('minute', v_local_start) <> v_local_start
     or extract(minute from v_local_start)::int % 5 <> 0 then
    return 'bookings_minute';
  end if;

  if p_starts_at < now() + make_interval(mins => v_notice) then
    return 'bookings_notice';
  end if;

  v_day := v_local_start::date;
  v_from := (extract(epoch from v_local_start::time) / 60)::int;
  v_to := case
            when v_local_end::date = v_day then (extract(epoch from v_local_end::time) / 60)::int
            when v_local_end = (v_day + 1)::timestamp then 1440
            else null                       -- crosses midnight: no interval holds it
          end;
  v_own := exists (select 1 from provider_working_hours h where h.service_id = p_service);
  if v_to is null or not exists (
       select 1 from provider_working_hours h
        where h.provider_id = v_provider
          and (case when v_own then h.service_id = p_service else h.service_id is null end)
          and h.weekday = extract(isodow from v_day)::int
          and (extract(epoch from h.opens) / 60)::int <= v_from
          and (extract(epoch from h.closes) / 60)::int >= v_to) then
    return 'bookings_outside_hours';
  end if;

  if exists (select 1 from provider_time_off t
              where t.provider_id = v_provider
                and (t.service_id is null or t.service_id = p_service)
                and tstzrange(t.starts_at, t.ends_at) && tstzrange(p_starts_at, p_ends_at)) then
    return 'bookings_time_off';
  end if;

  return null;
end $$;

revoke all on function appointment_refusal(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function appointment_refusal(uuid, timestamptz, timestamptz) to authenticated, service_role;

-- A client's request (status requested, inserted by the client) naming an
-- offering. INVOKER, so acting_as_end_user() sees the real caller (0031,
-- 0033). Administrators, the service role and migrations are exempt; so
-- is every parceiro's own occupied-time block (status blocked: walk-ins
-- happen at any hour). Only an INSERT is judged: a client cannot change a
-- booking's times or offering (bookings_guard_columns), so an UPDATE that
-- keeps them is never re-judged, and editing hours later leaves existing
-- bookings alone. Named to run right after bookings_00_set_shape (triggers
-- fire in name order), which has derived the end.
create or replace function bookings_guard_appointment_request()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_refusal text;
  v_place text;
begin
  if new.service_id is null or new.status <> 'requested' then
    return new;
  end if;
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;
  -- Until 0079 gives home services an address, no client may ask for one
  -- (spec, "Rollout": the 59b build shows «em breve — peça um orçamento»).
  select place into v_place from booking_appointment_terms(new.provider_id, new.service_id);
  if v_place = 'at_client' then
    raise exception 'a home service needs the client''s address, which is not open yet'
      using errcode = 'check_violation', constraint = 'bookings_address_required';
  end if;
  if not new.appointment then
    return new;
  end if;
  v_refusal := appointment_refusal(new.service_id, new.starts_at, new.ends_at);
  if v_refusal is not null then
    raise exception 'that time cannot be requested (%)', v_refusal
      using errcode = 'check_violation', constraint = v_refusal;
  end if;
  return new;
end $$;

revoke all on function bookings_guard_appointment_request() from public, anon, authenticated;

create trigger bookings_01_guard_appointment_request
  before insert on bookings
  for each row execute function bookings_guard_appointment_request();

-- ---- 4. one count for the pool (D1 layer 2, D5) -----------------------------
-- The bookings that hold capacity in the pool of this offering (or of the
-- parceiro, p_service null) and whose occupied time [starts_at, ends_at +
-- buffer) overlaps [p_from, p_to). The pools are 0053's: an offering with
-- its own concurrency_limit is a pool of its own; everything else in
-- capacity_slot (bookings with no offering, offerings without a limit of
-- their own) shares the parceiro's. Whole-date bookings and on_request
-- offerings are in no pool.
--
-- The one definition both bookings_enforce_concurrency (what may be held)
-- and the visitors' functions (what is shown free) count with, so the two
-- cannot drift: the slice-56 resolver pattern applied a second time.
-- SECURITY DEFINER and callable by no session role: definer callers run
-- it as its owner.
create or replace function capacity_pool_ranges(p_provider uuid, p_service uuid,
                                                p_from timestamptz, p_to timestamptz, p_exclude uuid)
returns table (booking_id uuid, occupied tstzrange)
language sql stable security definer set search_path = public, pg_temp as $$
  with own as (
    select s.id from services s
     where p_service is not null and s.id = p_service and s.provider_id = p_provider
       and s.concurrency_limit is not null
  )
  select b.id, tstzrange(b.starts_at, b.ends_at + make_interval(mins => b.buffer_minutes))
    from bookings b
   where b.provider_id = p_provider
     and b.id is distinct from p_exclude
     and not b.blocks_calendar
     and b.status = any (booking_occupying_statuses())
     and b.starts_at < p_to
     and tstzrange(b.starts_at, b.ends_at + make_interval(mins => b.buffer_minutes)) && tstzrange(p_from, p_to)
     and case
           when exists (select 1 from own) then b.service_id = (select id from own)
           else b.service_id is null
                or exists (select 1 from services s
                            where s.id = b.service_id and s.fulfilment_model = 'capacity_slot'
                              and s.concurrency_limit is null)
         end
$$;

create or replace function capacity_pool_count(p_provider uuid, p_service uuid,
                                               p_from timestamptz, p_to timestamptz, p_exclude uuid)
returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from capacity_pool_ranges(p_provider, p_service, p_from, p_to, p_exclude)
$$;

revoke all on function capacity_pool_ranges(uuid, uuid, timestamptz, timestamptz, uuid)
  from public, anon, authenticated, service_role;
revoke all on function capacity_pool_count(uuid, uuid, timestamptz, timestamptz, uuid)
  from public, anon, authenticated, service_role;

-- Redefined from 0053. The same rule, the same lock, the same 23P01 under
-- bookings_service_capacity; the count is capacity_pool_count's, over the
-- occupied time [starts_at, ends_at + buffer). With buffer 0, every
-- existing booking's case, the window is exactly the old one.
create or replace function bookings_enforce_concurrency()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_model text;
  v_limit integer;
begin
  if not (new.status = any (booking_occupying_statuses())) then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and old.status = any (booking_occupying_statuses())
     and new.starts_at = old.starts_at and new.ends_at = old.ends_at
     and new.buffer_minutes = old.buffer_minutes
     and new.provider_id = old.provider_id
     and new.service_id is not distinct from old.service_id
     and new.resource_id is not distinct from old.resource_id
     and new.blocks_calendar = old.blocks_calendar then
    return new;                         -- already holds its place, the same way
  end if;
  if new.blocks_calendar then
    return new;                         -- whole date: the exclusion constraint decides
  end if;

  select model, capacity into v_model, v_limit from booking_fulfilment(new.provider_id, new.service_id);
  if v_model <> 'capacity_slot' then
    return new;                         -- on_request: holds nothing
  end if;

  perform pg_advisory_xact_lock(hashtextextended(new.provider_id::text, 0));

  if capacity_pool_count(new.provider_id, new.service_id, new.starts_at,
                         new.ends_at + make_interval(mins => new.buffer_minutes), new.id) >= v_limit then
    raise exception 'at capacity (% at once) for that window', v_limit
      using errcode = '23P01', constraint = 'bookings_service_capacity';
  end if;

  return new;
end $$;

-- ---- 5. a pending request answers before its start (D6) --------------------
-- Redefined from 0021. For an appointment, requested and accepted expire no
-- later than the start: a request made at 09:00 for 15:00 must not stay
-- «Pedido» until the day after tomorrow. awaiting_payment keeps its 24 h
-- (home services are often paid after the work). Everything else, venue
-- holds included, is unchanged.
create or replace function bookings_guard_transition()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    if not booking_can_transition(old.status, new.status) then
      raise exception 'illegal booking transition % -> %', old.status, new.status
        using errcode = 'check_violation';
    end if;
  end if;

  if tg_op = 'INSERT' or new.status is distinct from old.status then
    new.expires_at := now() + booking_hold_window(new.status);
    if new.appointment and new.status in ('requested', 'accepted') then
      new.expires_at := least(new.expires_at, greatest(now(), new.starts_at));
    end if;
  end if;

  return new;
end $$;

-- ---- 6. the shape is not a writer's to edit ---------------------------------
-- Redefined from 0035 with the two shape columns (bookings_set_shape keeps
-- them anyway; this names the refusal for an end user who tries).
create or replace function bookings_guard_columns()
returns trigger language plpgsql as $$
declare
  v_setting_terms boolean;
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;

  -- The one moment terms may be written: the supplier asking for payment
  -- (or confirming a booking that has no payment step).
  v_setting_terms := old.status = 'accepted'
    and new.status in ('awaiting_payment', 'confirmed')
    and owns_provider(old.provider_id);

  if new.provider_id     is distinct from old.provider_id
     or new.client_id    is distinct from old.client_id
     or new.resource_id  is distinct from old.resource_id
     or new.service_id   is distinct from old.service_id
     or new.starts_at    is distinct from old.starts_at
     or new.ends_at      is distinct from old.ends_at
     or new.party_size   is distinct from old.party_size
     or new.currency     is distinct from old.currency
     or new.policy_snapshot is distinct from old.policy_snapshot
     or new.created_at   is distinct from old.created_at
     or new.appointment  is distinct from old.appointment
     or new.buffer_minutes is distinct from old.buffer_minutes
     or (new.expires_at is distinct from old.expires_at and new.status is not distinct from old.status)
     or (not v_setting_terms and (
           new.total_minor          is distinct from old.total_minor
        or new.deposit_minor        is distinct from old.deposit_minor
        or new.payment_instructions is distinct from old.payment_instructions))
  then
    raise exception 'a booking''s terms may not be edited, only moved through its states'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

-- ---- 7. what visitors may know (D5) -----------------------------------------
-- How far ahead free times are shown and asked about: today + 60 Luanda
-- days (an owner default, spec "What the owner and the lawyer must add").
create or replace function appointment_horizon_days()
returns integer language sql immutable as $$ select 60 $$;

-- The appointment offering behind a visitor's question: active, an
-- appointment (capacity_slot with a duration), of a public parceiro. No
-- row for anything else, so every public function answers alike for an
-- unknown, retired, non-appointment or hidden offering. With the pool's
-- limit, read the way bookings_enforce_concurrency reads it.
create or replace function appointment_offering(p_service uuid)
returns table (provider_id uuid, duration integer, buffer integer, notice integer, step integer, capacity integer)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.provider_id, s.duration_minutes, s.buffer_minutes, s.notice_minutes, s.slot_step_minutes,
         (select f.capacity from booking_fulfilment(s.provider_id, s.id) f)
    from services s
   where s.id = p_service
     and s.is_active
     and s.fulfilment_model = 'capacity_slot'
     and s.duration_minutes is not null
     and provider_is_public(s.provider_id)
$$;

revoke all on function appointment_offering(uuid) from public, anon, authenticated, service_role;

-- Whether a request for that start would pass every request rule (D1
-- layer 1) AND a hold would fit the pool now. Any start from now + notice
-- up to the horizon's last Luanda day. False, never an error, for
-- anything else: a visitor cannot tell "full" from "closed" from "time off".
create or replace function service_is_free(p_service uuid, p_starts_at timestamptz)
returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  o record;
  v_ends timestamptz;
begin
  select * into o from appointment_offering(p_service);
  if not found or p_starts_at is null
     or (p_starts_at at time zone 'Africa/Luanda')::date
        > (now() at time zone 'Africa/Luanda')::date + appointment_horizon_days() then
    return false;
  end if;
  v_ends := p_starts_at + make_interval(mins => o.duration);
  if appointment_refusal(p_service, p_starts_at, v_ends) is not null then
    return false;
  end if;
  return capacity_pool_count(o.provider_id, p_service, p_starts_at,
                             v_ends + make_interval(mins => o.buffer), null) < o.capacity;
end $$;

-- The free starts between two Luanda days, set-based: candidate starts on
-- the offering's step grid inside each opening interval (its own hours, or
-- the parceiro's), minus those inside the notice, those overlapping time
-- off, and those whose occupied time meets as many pool bookings as the
-- pool takes. One pass over the pool's bookings for the whole span, not
-- one service_is_free per slot. Every candidate it keeps passes
-- service_is_free (tests/sql/78_appointment_bookings.sql checks it).
-- Internal: the two public functions below bound it.
create or replace function appointment_free_starts(p_service uuid, p_from date, p_to date)
returns setof timestamptz
language sql stable security definer set search_path = public, pg_temp as $$
  with o as materialized (select * from appointment_offering(p_service)),
  span as (
    select (p_from::timestamp at time zone 'Africa/Luanda') as lo,
           ((p_to + 2)::timestamp at time zone 'Africa/Luanda') as hi
  ),
  own as (select exists (select 1 from provider_working_hours h where h.service_id = p_service) as has),
  intervals as (
    select d::date as day,
           (extract(epoch from h.opens) / 60)::int as opens,
           (extract(epoch from h.closes) / 60)::int as closes
      from o, own, generate_series(p_from, p_to, interval '1 day') d, provider_working_hours h
     where h.provider_id = o.provider_id
       and (case when own.has then h.service_id = p_service else h.service_id is null end)
       and h.weekday = extract(isodow from d)::int
  ),
  candidates as materialized (
    select c.day, c.starts_at,
           tstzrange(c.starts_at, c.starts_at + make_interval(mins => o.duration)) as window,
           tstzrange(c.starts_at, c.starts_at + make_interval(mins => o.duration + o.buffer)) as occupied
      from o, lateral (
        select i.day, ((i.day + make_interval(mins => m))::timestamp at time zone 'Africa/Luanda') as starts_at
          from intervals i, generate_series(i.opens, i.closes - o.duration, o.step) m
      ) c
     where c.starts_at >= now() + make_interval(mins => o.notice)
  ),
  time_off as materialized (
    select tstzrange(t.starts_at, t.ends_at) as period
      from o, span, provider_time_off t
     where t.provider_id = o.provider_id
       and (t.service_id is null or t.service_id = p_service)
       and t.starts_at < span.hi and t.ends_at > span.lo
  ),
  -- The pool's bookings for the span, once, under each Luanda day they
  -- touch, so each candidate meets only those of its own day, plus those
  -- that begin the next day (its buffer may run past midnight): each
  -- booking is counted once.
  pool as materialized (
    select r.occupied, d::date as day, (lower(r.occupied) at time zone 'Africa/Luanda')::date as first_day
      from o, span, capacity_pool_ranges(o.provider_id, p_service, span.lo, span.hi, null) r,
           generate_series((lower(r.occupied) at time zone 'Africa/Luanda')::date,
                           (upper(r.occupied) at time zone 'Africa/Luanda')::date, interval '1 day') d
  )
  select c.starts_at
    from candidates c cross join o
   where not exists (select 1 from time_off t where t.period && c.window)
     and (select count(*) from pool p
           where (p.day = c.day or (p.day = c.day + 1 and p.first_day = c.day + 1))
             and p.occupied && c.occupied) < o.capacity
   order by c.starts_at
$$;

revoke all on function appointment_free_starts(uuid, date, date) from public, anon, authenticated, service_role;

-- The free start times of one Luanda day, from today to the horizon; at
-- most 96 (a 15-minute grid over a whole day; a 10-minute one is cut).
create or replace function service_free_slots(p_service uuid, p_day date)
returns setof timestamptz
language sql stable security definer set search_path = public, pg_temp as $$
  select s from appointment_free_starts(p_service, p_day, p_day) s
   where p_day between (now() at time zone 'Africa/Luanda')::date
                   and (now() at time zone 'Africa/Luanda')::date + appointment_horizon_days()
   order by s
   limit 96
$$;

-- The days of [p_from, p_from + p_days) with at least one free start; at
-- most 35 days asked at once (a month grid), never before today nor past
-- the horizon. Nothing for p_days outside 1..35.
create or replace function service_free_days(p_service uuid, p_from date, p_days integer)
returns setof date
language sql stable security definer set search_path = public, pg_temp as $$
  with b as (
    select greatest(p_from, (now() at time zone 'Africa/Luanda')::date) as first,
           least(p_from + p_days - 1,
                 (now() at time zone 'Africa/Luanda')::date + appointment_horizon_days()) as last
     where p_days between 1 and 35
  )
  select distinct (s at time zone 'Africa/Luanda')::date
    from b, appointment_free_starts(p_service, b.first, b.last) s
   where b.first <= b.last
   order by 1
$$;

revoke all on function service_is_free(uuid, timestamptz) from public;
revoke all on function service_free_slots(uuid, date) from public;
revoke all on function service_free_days(uuid, date, integer) from public;
grant execute on function service_is_free(uuid, timestamptz) to anon, authenticated, service_role;
grant execute on function service_free_slots(uuid, date) to anon, authenticated, service_role;
grant execute on function service_free_days(uuid, date, integer) to anon, authenticated, service_role;

-- ─────────────── 0079_booking_addresses.sql ───────────────
-- =====================================================================
-- 0079 — home services: the client's address (slice 59c)
--
-- The third of slice 59's four migrations (spec/slices/59-appointments-
-- and-home-services.md, D9, the address parts of D7 and D11). A cleaner,
-- a plumber or an at-home hairdresser needs the client's street. That
-- street is personal data, and bookings are never deleted (booking_events
-- is append-only, §38), so it does not go on the booking row:
--
--   1. booking_addresses: one row per «em casa do cliente» booking, written
--      once by the client in the same transaction as the request, in a
--      município the parceiro serves (provider_serves_zone, slice 55);
--   2. a request for a home service without one is refused at commit
--      (bookings_address_required, now a deferred constraint trigger);
--      while platform_switches.home_visits_open is off every such request
--      is still refused, at once, under the same name (59b's rule);
--   3. the client reads their own row; the parceiro only through
--      booking_service_address(): the município always, the street from
--      acceptance until 7 days after the service, never after a refusal
--      or a cancellation; administrators always;
--   4. erased: purge_booking_addresses() deletes a row 30 days
--      (booking_address_retention()) after the service, or after the
--      booking was refused, expired or cancelled, unless a help request
--      about it is open; and an account set to 'deleted' loses its rows
--      at once. The booking, its events and its money records stay.
--
-- Never copied elsewhere: no audit trigger on the table, and nothing that
-- writes notifications, emails or booking_events reads it (they may name
-- the município, never the street).
--
-- SAFE BEFORE ITS DEPLOY.
--   * The 59b build never offers a home service (its form says «em breve
--     — peça um orçamento»), and its free-window «Serviço» select leaves
--     home services out; a hand-made request for one is refused as before
--     while home_visits_open is off, which it is on live until the
--     Privacidade update is published (spec, "Rollout" 4).
--   * The request trigger changes only for «em casa do cliente» offerings;
--     every other request is judged exactly as in 0078.
--   * The new table starts empty; the functions are new.
-- tests/migration-0079.sh rehearses it with the 59b build's writes.
-- =====================================================================

set local lock_timeout = '5s';

-- ---- 1. how long an address is kept ----------------------------------------
-- One number, read by the purge and quoted by the Privacidade text the
-- lawyer writes (owner decision: 30 days; the owner may change it here).
create or replace function booking_address_retention()
returns interval language sql immutable set search_path = public, pg_temp as $$
  select interval '30 days'
$$;

revoke all on function booking_address_retention() from public, anon;
grant execute on function booking_address_retention() to authenticated, service_role;

-- ---- 2. the table (D9) -------------------------------------------------------
create table booking_addresses (
  booking_id      uuid primary key references bookings(id) on delete cascade,
  client_id       uuid not null references profiles(id) on delete cascade,
  location_id     uuid not null references locations(id) on delete restrict,
  address_line    text not null
                    constraint booking_addresses_address_line
                    check (char_length(btrim(address_line)) between 5 and 300),
  reference_point text
                    constraint booking_addresses_reference_point
                    check (reference_point is null or char_length(reference_point) <= 200),
  access_notes    text
                    constraint booking_addresses_access_notes
                    check (access_notes is null or char_length(access_notes) <= 500),
  created_at      timestamptz not null default now()
);

-- Account erasure deletes by client.
create index booking_addresses_client_idx on booking_addresses (client_id);

comment on table booking_addresses is
  'The client''s address for one «em casa do cliente» booking (0079, slice 59c). Written once by the client with the request; '
  'the parceiro reads it only through booking_service_address(). Deleted by purge_booking_addresses() and on account erasure; never copied.';
comment on column booking_addresses.location_id is
  'The município (locations.level = municipality), one the parceiro serves (provider_serves_zone).';
comment on column booking_addresses.reference_point is
  '«Ponto de referência»: how addresses work in Luanda.';

-- Who may write, asked first and as the caller (review of 59c). Postgres
-- runs BEFORE ROW triggers before it checks the insert policy, so the
-- definer guard below would otherwise answer anyone signed in, with a
-- different refusal at each step, about a booking RLS hides from them:
-- whether it exists, who its client is, whether it is a home service,
-- which municípios its parceiro serves. A signed-in caller gets one
-- answer, the policy's own, unless the address is in their own name for a
-- booking they can see as its client. INVOKER, so acting_as_end_user()
-- sees the real caller and the bookings read is under their RLS: it learns
-- nothing they could not read. The service role and migrations are
-- exempt; administrators have no insert policy, so RLS refuses them.
create or replace function booking_addresses_check_caller()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if not acting_as_end_user() then
    return new;
  end if;
  if new.client_id is distinct from auth.uid()
     or not exists (select 1 from bookings b
                     where b.id = new.booking_id and b.client_id = auth.uid()) then
    raise exception 'new row violates row-level security policy for table "booking_addresses"'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

revoke all on function booking_addresses_check_caller() from public, anon, authenticated;

-- Fires before the guard (triggers fire in name order).
create trigger booking_addresses_00_caller
  before insert on booking_addresses
  for each row execute function booking_addresses_check_caller();

-- What an address must be, checked as its owner so the client's RLS
-- cannot hide what it is checked against (the parceiro's areas, the
-- offering): the booking's own client; an account that is not deleted; a
-- booking of an «em casa do cliente» offering; an active município; one
-- the parceiro serves, by the slice-55 rule search and quotes use (either
-- side may contain the other).
--
-- The client's profile is read FOR SHARE (review of 59c). Account erasure
-- (profiles_erase_booking_addresses, below) deletes by client under its own
-- snapshot, so without a lock an address from a request still in flight
-- would commit after the erasure and stay on a deleted account until the
-- purge. FOR SHARE conflicts with the erasure's update of status: if the
-- erasure comes first, this waits for it, then reads 'deleted' and
-- refuses; if this comes first, the erasure waits for the request to
-- commit, and its delete (a new statement, a new snapshot) sees the
-- address and takes it.
create or replace function booking_addresses_guard()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_client uuid;
  v_provider uuid;
  v_provider_location uuid;
  v_place text;
  v_status text;
begin
  select pr.status into v_status from profiles pr where pr.id = new.client_id for share;
  if v_status = 'deleted' then
    raise exception 'a deleted account gives no address'
      using errcode = 'insufficient_privilege';
  end if;
  select b.client_id, b.provider_id, p.location_id, s.service_place
    into v_client, v_provider, v_provider_location, v_place
    from bookings b
    join providers p on p.id = b.provider_id
    left join services s on s.id = b.service_id
   where b.id = new.booking_id;
  if not found then
    raise exception 'unknown booking %', new.booking_id using errcode = 'foreign_key_violation';
  end if;
  if v_client is distinct from new.client_id then
    raise exception 'an address belongs to the booking''s client'
      using errcode = 'check_violation', constraint = 'booking_addresses_client';
  end if;
  if v_place is distinct from 'at_client' then
    raise exception 'only a home service takes the client''s address'
      using errcode = 'check_violation', constraint = 'booking_addresses_home_only';
  end if;
  if not exists (select 1 from locations l
                  where l.id = new.location_id and l.is_active and l.level = 'municipality') then
    raise exception 'an address names an active município'
      using errcode = 'check_violation', constraint = 'booking_addresses_location';
  end if;
  if not provider_serves_zone(v_provider, v_provider_location, new.location_id) then
    raise exception 'the parceiro does not serve that município'
      using errcode = 'check_violation', constraint = 'booking_address_outside_area';
  end if;
  new.created_at := now();
  return new;
end $$;

revoke all on function booking_addresses_guard() from public, anon, authenticated;

create trigger booking_addresses_guard
  before insert on booking_addresses
  for each row execute function booking_addresses_guard();

alter table booking_addresses enable row level security;

-- The client reads their own. Nobody else has a SELECT policy: the
-- parceiro and administrators read through booking_service_address().
create policy booking_addresses_client_read on booking_addresses
  for select to authenticated using (client_id = auth.uid());

-- Written once, by the client, for their own request, in the transaction
-- that made it: created_at is the transaction's now() only for a booking
-- inserted by this very transaction. A client who got the street wrong
-- cancels and asks again (the address is part of what the parceiro
-- accepted). No UPDATE or DELETE for any session role.
create policy booking_addresses_client_insert on booking_addresses
  for insert to authenticated with check (
    client_id = auth.uid()
    and exists (select 1 from bookings b
                 where b.id = booking_id
                   and b.client_id = auth.uid()
                   and b.status = 'requested'
                   and b.created_at = now())
  );

revoke all on booking_addresses from anon, authenticated;
grant select, insert on booking_addresses to authenticated;
grant all on booking_addresses to service_role;

-- ---- 3. a home service is asked for with an address ---------------------------
-- Redefined from 0078. One change: an «em casa do cliente» offering is
-- refused at once only while home_visits_open is off (the message says it
-- is not open yet). While it is on, the request goes on to the appointment
-- rules, and bookings_address_required (below) asks for the address at
-- commit. Everything else is 0078's.
create or replace function bookings_guard_appointment_request()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_refusal text;
  v_place text;
begin
  if new.service_id is null or new.status <> 'requested' then
    return new;
  end if;
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;
  select place into v_place from booking_appointment_terms(new.provider_id, new.service_id);
  if v_place = 'at_client' and not home_visits_open() then
    raise exception 'home services are not open yet (ainda não disponível)'
      using errcode = 'check_violation', constraint = 'bookings_address_required';
  end if;
  if not new.appointment then
    return new;
  end if;
  v_refusal := appointment_refusal(new.service_id, new.starts_at, new.ends_at);
  if v_refusal is not null then
    raise exception 'that time cannot be requested (%)', v_refusal
      using errcode = 'check_violation', constraint = v_refusal;
  end if;
  return new;
end $$;

revoke all on function bookings_guard_appointment_request() from public, anon, authenticated;

-- At commit: a client's request naming an «em casa do cliente» offering
-- has its address. INVOKER, so acting_as_end_user() sees the real caller,
-- as the request trigger does; the client reads their own address under
-- RLS (the guard made its client_id the booking's, and the insert policy
-- made the booking's the caller). Administrators, the service role and
-- migrations are exempt, as they are from every request rule. Deferred,
-- because the booking must exist before its address can reference it:
-- lib/booking.ts requestBooking inserts both in one transaction.
create or replace function bookings_require_address()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_place text;
begin
  if new.service_id is null or new.status <> 'requested' or new.client_id is null then
    return null;
  end if;
  if not acting_as_end_user() or is_admin() then
    return null;
  end if;
  select place into v_place from booking_appointment_terms(new.provider_id, new.service_id);
  if v_place is distinct from 'at_client' then
    return null;
  end if;
  if not exists (select 1 from booking_addresses a where a.booking_id = new.id) then
    raise exception 'a home service needs the client''s address'
      using errcode = 'check_violation', constraint = 'bookings_address_required';
  end if;
  return null;
end $$;

revoke all on function bookings_require_address() from public, anon, authenticated;

create constraint trigger bookings_address_required
  after insert on bookings
  deferrable initially deferred
  for each row execute function bookings_require_address();

-- ---- 4. who reads it ------------------------------------------------------------
-- The parceiro of the booking: the município always (whether it is in
-- their area is what a request asks them to decide); the street, reference
-- point and access notes while the booking is accepted, awaiting payment or
-- confirmed, and for 7 days after its end once completed or a no-show (to
-- find the door for a late dispute). Never after a refusal, an expiry,
-- "unavailable" or a cancellation. Stricter than booking_client_contact
-- (0034), which stays shared after any acceptance: an address is a door,
-- not a phone number. Administrators get everything, for help requests and
-- disputes. Anyone else, the booking's client included (they read their
-- own row), gets no row. Not callable by visitors.
create or replace function booking_service_address(p_booking uuid)
returns table (location_name text, address_line text, reference_point text, access_notes text, shared boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select l.name,
         case when x.shared then a.address_line end,
         case when x.shared then a.reference_point end,
         case when x.shared then a.access_notes end,
         x.shared
    from bookings b
    join booking_addresses a on a.booking_id = b.id
    join locations l on l.id = a.location_id
   cross join lateral (
     select is_admin()
            or b.status in ('accepted', 'awaiting_payment', 'confirmed')
            or (b.status in ('completed', 'no_show') and now() < b.ends_at + interval '7 days') as shared
   ) x
   where b.id = p_booking
     and (is_admin() or owns_provider(b.provider_id))
$$;

revoke all on function booking_service_address(uuid) from public, anon, service_role;
grant execute on function booking_service_address(uuid) to authenticated;

-- ---- 5. erased ---------------------------------------------------------------------
-- Retention, for the daily cron (/api/cron/daily, which records the count
-- in its job_runs row). An address goes booking_address_retention() after
-- the booking's end, or after it reached rejected, expired, unavailable or
-- a cancellation (the time of that event in booking_events), whichever
-- comes first. An open help request naming the booking (its reference,
-- the first 8 characters of the id, lib/booking-labels.ts bookingRef)
-- postpones it until the request is resolved. Returns how many it deleted.
create or replace function purge_booking_addresses()
returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_count integer;
begin
  delete from booking_addresses a
   using bookings b
   where b.id = a.booking_id
     and least(
           b.ends_at,
           case when b.status in ('rejected', 'expired', 'unavailable', 'cancelled_client', 'cancelled_provider') then
             coalesce((select max(e.created_at) from booking_events e
                        where e.booking_id = b.id and e.to_status = b.status), b.updated_at)
           end
         ) + booking_address_retention() < now()
     and not exists (select 1 from support_requests sr
                      where sr.status = 'open'
                        and lower(sr.booking_ref) = left(b.id::text, 8));
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function purge_booking_addresses() from public, anon, authenticated;
grant execute on function purge_booking_addresses() to service_role;

-- Account erasure (§37): an account set to 'deleted' loses every address
-- it gave. The bookings, their events and money records stay.
create or replace function profiles_erase_booking_addresses()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from booking_addresses where client_id = new.id;
  return null;
end $$;

revoke all on function profiles_erase_booking_addresses() from public, anon, authenticated;

create trigger profiles_erase_booking_addresses
  after update of status on profiles
  for each row
  when (new.status = 'deleted' and old.status is distinct from 'deleted')
  execute function profiles_erase_booking_addresses();

-- ---- a suspended or erased account writes nothing, here too ------------
-- 0081 (section 11) gives every RLS table that exists when it runs a
-- RESTRICTIVE *_active_account_{insert,update,delete} policy. A fresh
-- database applies 0079 before 0081, and 0081 then covers booking_addresses
-- itself. Live applies 0079 after 0081 (slice 59c merged late), so there
-- nothing would cover it: apply 0081's exact rule to the table this
-- migration creates, only once account_is_active() exists, and only where
-- the policy is not already there. tests/migration-live-order.sh proves
-- both orders end in the same schema.
do $$
declare
  v_tab text;
  v_cmd text;
  v_rel text;
  v_pol text;
begin
  if to_regprocedure('public.account_is_active()') is null then
    return;
  end if;
  foreach v_tab in array array['booking_addresses'] loop
    v_rel := format('public.%I', v_tab);
    foreach v_cmd in array array['insert', 'update', 'delete'] loop
      v_pol := v_tab || '_active_account_' || v_cmd;
      if (has_table_privilege('authenticated', v_rel, v_cmd)
          or (v_cmd <> 'delete' and has_any_column_privilege('authenticated', v_rel, v_cmd)))
         and not exists (select 1 from pg_policies
                          where schemaname = 'public' and tablename = v_tab and policyname = v_pol) then
        execute format('create policy %I on %s as restrictive for %s to authenticated %s',
          v_pol, v_rel, v_cmd,
          case v_cmd
            when 'insert' then 'with check (account_is_active())'
            when 'update' then 'using (account_is_active()) with check (account_is_active())'
            else 'using (account_is_active())'
          end);
      end if;
    end loop;
  end loop;
end $$;

-- ─────────────── 0080_category_offering_defaults.sql ───────────────
-- =====================================================================
-- 0080 — offering defaults per category (slice 59d)
--
-- The last of slice 59's four migrations (spec/slices/59-appointments-
-- and-home-services.md, D10). A new offering should start with the place,
-- the duration and the price unit its trade usually has: «Limpeza: em
-- casa do cliente, 3 h, por serviço», «Barbeiro: no espaço do parceiro,
-- 30 min», «Línguas: 60 min, por aula». Those are facts about a category,
-- so they are rows an administrator edits at /admin/categorias, not code:
--
--   1. categories gains three nullable columns, default_service_place,
--      default_duration_minutes and default_price_unit (a reference to
--      price_units), with the same checks as the services columns they
--      pre-fill (0077, 0050);
--   2. category_offering_defaults(category): each of the three from the
--      category itself or its nearest ancestor that has one, column by
--      column. INVOKER, so a visitor reads what RLS lets them read (an
--      inactive ancestor is not inherited from);
--   3. the three columns are audited, like the rest of a category (0049).
--
-- Only administrators write them (categories_admin_write, 0011). Values
-- for a fresh database are in seed/reference/05_category_offering_
-- defaults.sql, which sets only nulls; on live a person runs it once or
-- an administrator sets the values by hand.
--
-- Nothing here opens a category: no is_active is read or written.
-- Opening a vertical stays an administrator's audited toggle (slice 52).
--
-- SAFE BEFORE ITS DEPLOY. Three nullable columns with no default (a
-- catalogue change, no rewrite) and a new function. The 59c build never
-- reads them: category_paths has a fixed column list, and the one
-- `select cat.*` (the admin tree) maps the columns it knows and ignores
-- the rest. The audit trigger is recreated with the same arguments plus
-- three. tests/migration-0080.sh rehearses it on a database with the
-- reference seed.
-- =====================================================================

set local lock_timeout = '5s';

-- ---- 1. the columns -----------------------------------------------------
alter table categories
  add column default_service_place    text,
  add column default_duration_minutes integer,
  add column default_price_unit       text;

-- The same closed mechanic as services.service_place (0077): a CHECK, not a
-- taxonomy (CLAUDE.md forbids enums for categories and locations only).
alter table categories add constraint categories_default_service_place
  check (default_service_place is null or default_service_place in ('at_provider', 'at_client', 'remote'));

-- The same rule as services.duration_minutes (0077), so a default can
-- always be saved on the offering it pre-fills.
alter table categories add constraint categories_default_duration_minutes
  check (default_duration_minutes is null
         or (default_duration_minutes between 5 and 720 and default_duration_minutes % 5 = 0));

-- A unit that exists; whether it is offered (is_active) is the readiness
-- warning's question at /admin/categorias, not a refusal here: a unit
-- retired later must not make the category unsaveable.
alter table categories add constraint categories_default_price_unit_fkey
  foreign key (default_price_unit) references price_units (slug) on update cascade;

comment on column categories.default_service_place is
  'Where a new offering in this category happens by default: at_provider, at_client or remote. '
  'Null: inherit from the parent (category_offering_defaults). Slice 59d.';
comment on column categories.default_duration_minutes is
  'Default duration of a new offering in this category, in minutes (5–720, multiple of 5). '
  'Null: inherit from the parent. Slice 59d.';
comment on column categories.default_price_unit is
  'Default price unit (price_units.slug) of a new offering in this category. '
  'Null: inherit from the parent. Slice 59d.';

-- ---- 2. the inherited answer ----------------------------------------------
-- Parent links only, like category_icon (0049): a cross-listed leaf keeps
-- the defaults of its home vertical. Each column independently: Línguas
-- may set only its unit and take its duration from Aulas e Explicações.
-- One row always, nulls where nothing in the chain has a value (an unknown
-- or invisible category included), so callers never branch on "no row".
-- The depth bound is a belt: 0020 forbids cycles.
create or replace function category_offering_defaults(p_category uuid)
returns table (service_place text, duration_minutes integer, price_unit text)
language sql stable set search_path = public, pg_temp as $$
  with recursive up as (
    select c.id, c.parent_id, c.default_service_place, c.default_duration_minutes,
           c.default_price_unit, 0 as d
      from categories c where c.id = p_category
    union all
    select c.id, c.parent_id, c.default_service_place, c.default_duration_minutes,
           c.default_price_unit, up.d + 1
      from categories c join up on c.id = up.parent_id
     where up.d < 8
  )
  select (select default_service_place from up where default_service_place is not null order by d limit 1),
         (select default_duration_minutes from up where default_duration_minutes is not null order by d limit 1),
         (select default_price_unit from up where default_price_unit is not null order by d limit 1);
$$;

comment on function category_offering_defaults(uuid) is
  'The place, duration and price unit a new offering in this category starts with: each from the '
  'category or its nearest ancestor that has one. INVOKER: reads categories under the caller''s RLS.';

-- INVOKER, so granting it to visitors grants nothing RLS does not: the
-- painel and the public may both read a category's defaults.
revoke all on function category_offering_defaults(uuid) from public;
grant execute on function category_offering_defaults(uuid) to anon, authenticated, service_role;

-- ---- 3. audited -----------------------------------------------------------
-- Recreated from 0049 with the three new columns: a default decides what
-- every new offering in the category starts as.
drop trigger categories_audit on categories;
create trigger categories_audit
  after update on categories
  for each row execute function audit_changes('category', 'is_active', 'is_assignable', 'parent_id',
                                              'default_supplier_type', 'slug', 'name',
                                              'default_service_place', 'default_duration_minutes',
                                              'default_price_unit');

-- ─────────────── 0081_security_pass.sql ───────────────
-- =====================================================================
-- 0081 — the security pass (slice e11)
--
-- The fixes the internal security review of December 2026 found and
-- confirmed in the database. Each section names its finding; the slice
-- file (spec/slices/e11-security-pass.md) holds the proof, the severity
-- and what verification refuted. tests/sql/27_security_pass.sql asserts
-- every one of them per role, and fails on a database without this file.
--
-- The app never calls Supabase's Data API (PostgREST): every query goes
-- through lib/db.ts. But RLS is the boundary this project chose
-- (CLAUDE.md), the anon key is publishable, and a database must refuse
-- what the app would never ask. So each rule below holds for a session
-- role reaching the table directly.
--
--   1. a new listing starts unverified and unpublished; verified_at and
--      verified_by are an administrator's to write (high);
--   2. a manual block names no client (high);
--   3. a review needs the author's own COMPLETED booking AT that
--      business, and cannot carry a reply (medium);
--   4. an offer starts 'submitted' (medium);
--   5. a legal acceptance is timed by the database and names only the
--      person's own booking (low);
--   6. help requests are written by the server only (medium);
--   7. quote requests: 10 an hour and 30 a day per account (medium);
--   8. newsletter: a visitor no longer chooses the tokens or the account;
--      confirmation tokens are kept as sha256 digests (medium, low);
--   9. events: a visitor writes none; an account only its own
--      'booking_requested', naming its own booking, once (low);
--  10. object keys of payment proofs and verification papers carry their
--      booking's or business's prefix (low, medium);
--  11. a suspended or erased account writes nothing (medium);
--  12. administrators can be required to hold an aal2 session in the
--      database itself (medium; off until the owner turns it on);
--  13. definer functions answer only what the caller may know:
--      resource_is_free, booking_fulfilment, review_display_name,
--      quote_request_open_and_matches (low);
--  14. function grants: scheduled and admin jobs not callable by
--      visitors (low);
--  15. every SECURITY DEFINER function searches pg_temp last (low).
--
-- ROLLOUT: apply AFTER the slice e11 deploy. Sections 6, 8 and 9 take
-- away writes the previous build made as a visitor (help requests,
-- newsletter sign-ups with an app-chosen token, analytics events) and
-- section 8 hashes stored confirmation tokens, which only the e11 build
-- looks up. The e11 build works on a database with or without this file
-- (tests/migration-0081.sh proves both).
-- =====================================================================

-- ---- 0. helpers -------------------------------------------------------
-- Inside a SECURITY DEFINER function current_user is the owner, so
-- acting_as_end_user() cannot tell who called. The role GUC can: it is
-- what PostgREST and lib/db.ts asRole() set with SET LOCAL ROLE, and a
-- definer function does not change it.
create or replace function session_role_is_end_user()
returns boolean language sql stable
set search_path = public, pg_temp as $$
  select coalesce(nullif(current_setting('role', true), ''), 'none') in ('anon', 'authenticated');
$$;
comment on function session_role_is_end_user() is
  'True when the session runs as anon or authenticated (SET ROLE), also inside a SECURITY DEFINER function.';

-- ---- 1. a new listing starts unverified and unpublished ----------------
-- providers_guard_verification runs BEFORE UPDATE only, and
-- providers_guard_publish checks only that published implies verified, so
-- an INSERT could arrive 'verified', published, with any verified_by.
-- Named 00 so it sees the row as the caller wrote it, before
-- providers_guard_publish fills published_at and
-- providers_guard_verification fills submitted_at.
create or replace function providers_guard_admin_columns()
returns trigger language plpgsql
set search_path = public, pg_temp as $$
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.verification_status is distinct from 'unverified'
       or new.verified_at is not null or new.verified_by is not null
       or new.rejection_reason is not null or new.submitted_at is not null
       or new.is_published or new.published_at is not null then
      raise exception 'a new listing starts unverified and unpublished; verifying it is an administrator''s decision'
        using errcode = 'insufficient_privilege', constraint = 'providers_new_listing_unverified';
    end if;
    return new;
  end if;
  -- An owner clears a rejection's reason when it asks again
  -- (lib/onboarding.ts); nothing else of the decision is theirs.
  if new.verified_at is distinct from old.verified_at
     or new.verified_by is distinct from old.verified_by
     or (new.rejection_reason is distinct from old.rejection_reason and new.rejection_reason is not null) then
    raise exception 'who verified a listing, and when, is an administrator''s to record'
      using errcode = 'insufficient_privilege', constraint = 'providers_verification_record';
  end if;
  return new;
end $$;

create trigger providers_00_guard_admin_columns
  before insert or update on providers
  for each row execute function providers_guard_admin_columns();

-- ---- 2. a manual block names no client --------------------------------
-- bookings_client_required forces a client on every row but a block, and
-- nothing forced the reverse: a parceiro could block a date "for" any
-- profile, which put the row in that person's bookings, answered their
-- name through booking_client_contact(), and let the definer triggers mail
-- them text the parceiro wrote (cancellation, refund attestation).
drop policy bookings_client_insert on bookings;
create policy bookings_client_insert on bookings for insert
  with check (
    (client_id = auth.uid() and status = 'requested' and starts_at > now()
       and not owns_provider(provider_id) and provider_is_public(provider_id))
    or (owns_provider(provider_id) and status = 'blocked' and client_id is null)
    or is_admin()
  );

-- And for everyone, administrators and the server included. NOT VALID: a
-- block written before this file is left as it is; every new row and
-- every update is checked. client_id cannot change on update
-- (bookings_guard_columns).
alter table bookings add constraint bookings_block_has_no_client
  check (status <> 'blocked' or client_id is null) not valid;

-- ---- 3. a review: own completed booking at that business, no reply -----
create or replace function booking_reviewable(p_booking_id uuid, p_provider_id uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select exists (
    select 1 from bookings
     where id = p_booking_id and client_id = auth.uid()
       and provider_id = p_provider_id and status = 'completed'
  );
$$;
comment on function booking_reviewable(uuid, uuid) is
  'Whether the caller may review p_provider_id on p_booking_id: their own booking, at that business, completed.';
revoke all on function booking_reviewable(uuid, uuid) from public, anon, authenticated;
grant execute on function booking_reviewable(uuid, uuid) to authenticated;

-- booking_is_authors and "booking_id IS NOT NULL" stay in the text:
-- scripts/live-migration-status.sh recognises 0066 by the latter.
drop policy reviews_author_insert on reviews;
create policy reviews_author_insert on reviews for insert
  with check (
    author_id = auth.uid()
    and booking_id is not null
    and booking_is_authors(booking_id)
    and booking_reviewable(booking_id, provider_id)
    and not owns_provider(provider_id)
    and provider_reply is null and provider_replied_at is null
    and status = 'published'
  );

-- ---- 4. an offer starts 'submitted' ------------------------------------
-- Both guard triggers run BEFORE UPDATE only, so an offer could be born
-- 'accepted': the «Proposta aceite» price the client never accepted, and
-- quote_offers_one_accepted_per_request then refused every real one.
drop policy quote_offers_supplier_insert on quote_offers;
create policy quote_offers_supplier_insert on quote_offers for insert
  with check (
    owns_provider(provider_id)
    and quote_request_open_and_matches(quote_request_id, provider_id)
    and status = 'submitted'
  );

-- ---- 5. a legal acceptance: timed by the database, own booking only ----
drop policy legal_acceptances_own_insert on legal_acceptances;
create policy legal_acceptances_own_insert on legal_acceptances for insert
  with check (
    profile_id = auth.uid()
    and document_id in (select id from legal_current)
    and (booking_id is null or booking_is_authors(booking_id))
  );

create or replace function legal_acceptances_set_accepted_at()
returns trigger language plpgsql
set search_path = public, pg_temp as $$
begin
  -- The evidence of when a person accepted is the database's clock, never
  -- a value the person sent.
  if acting_as_end_user() then
    new.accepted_at := now();
  end if;
  return new;
end $$;

create trigger legal_acceptances_set_accepted_at
  before insert on legal_acceptances
  for each row execute function legal_acceptances_set_accepted_at();

-- ---- 6. help requests are written by the server ------------------------
-- The form's limit (5 an hour per IP) lived only in the server action,
-- while anon could insert directly and every row mailed every active
-- administrator (a SECURITY DEFINER trigger). lib/support.ts now writes
-- as service_role after the action counted the visitor's IP; a session
-- role writes nothing.
drop policy support_requests_insert on support_requests;
revoke insert on support_requests from anon, authenticated;

-- ---- 7. quote requests: a limit per account ----------------------------
-- Each request mails up to 50 matching parceiros the requester's own
-- text, and nothing limited how many an account posts. 10 an hour and 30
-- a day, counted in rate_limit_hits with the hashing lib/rate-limit.ts
-- uses (buckets quote:account:h and quote:account:d). A refused insert
-- rolls its own count back, so only requests that went through count.
create or replace function quote_request_rate_ok()
returns boolean language plpgsql volatile security definer
set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return true;
  end if;
  return rate_limit_hit('quote:account:h',
           encode(sha256(convert_to('quote:account:h', 'UTF8') || '\x00'::bytea || convert_to(v_uid::text, 'UTF8')), 'hex'),
           10, 3600)
     and rate_limit_hit('quote:account:d',
           encode(sha256(convert_to('quote:account:d', 'UTF8') || '\x00'::bytea || convert_to(v_uid::text, 'UTF8')), 'hex'),
           30, 86400);
end $$;
comment on function quote_request_rate_ok() is
  'Counts one quote request for the caller; false past 10 an hour or 30 a day. Called by quote_requests_rate_limit.';
revoke all on function quote_request_rate_ok() from public, anon, authenticated;
grant execute on function quote_request_rate_ok() to authenticated;

create or replace function quote_requests_rate_limit()
returns trigger language plpgsql
set search_path = public, pg_temp as $$
begin
  if acting_as_end_user() and not is_admin() and not quote_request_rate_ok() then
    raise exception 'too many quote requests from this account; try again later'
      using errcode = 'check_violation', constraint = 'quote_requests_rate_limited';
  end if;
  return new;
end $$;

create trigger quote_requests_rate_limit
  before insert on quote_requests
  for each row execute function quote_requests_rate_limit();

-- ---- 8. newsletter: the visitor chooses neither tokens nor account -----
-- With INSERT on every column, a visitor could sign up someone else's
-- address with a confirmation token of their own choosing, then confirm
-- it without the owner ever seeing the mail, and attach it to another
-- person's profile. Now a session role writes only what the form asks;
-- lib/newsletter.ts sets the token as service_role and mails it.
revoke insert on newsletter_subscribers from anon, authenticated;
grant insert (email, audience, status, interests, source, source_detail, locale)
  on newsletter_subscribers to anon, authenticated;

-- Confirmation tokens at rest become their sha256 (hex, 64 characters);
-- the e11 build hashes what it is handed before looking it up. A token of
-- the previous build is 48 hex characters, so a row is hashed once and
-- only once.
update newsletter_subscribers
   set confirm_token = encode(sha256(convert_to(confirm_token, 'UTF8')), 'hex')
 where confirm_token is not null and char_length(confirm_token) <> 64;

-- ---- 9. events: no visitor writes; an account, its own booking request --
-- events_public_insert was WITH CHECK (true) for anon: anyone could add
-- contact reveals (the §32 leakage numerator) by the thousand. The e11
-- build writes visitors' events as service_role, after the contact route
-- checked origin and rate; the one event an account writes is its booking
-- request, in the booking's own transaction (lib/booking.ts).
drop policy events_public_insert on events;
revoke insert on events from anon;

-- The booking request is the §32 denominator, so it must be as hard to
-- forge as the numerator: the event names its booking (props.booking_id),
-- which must be the account's own request at the business the event
-- names, and a booking has at most one such event. Invoker rights: the
-- account reads its own bookings under RLS, in the booking's transaction.
create or replace function booking_request_event_ok(p_props jsonb, p_provider uuid)
returns boolean language plpgsql stable
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if jsonb_typeof(p_props -> 'booking_id') is distinct from 'string'
     or (p_props ->> 'booking_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  v_id := (p_props ->> 'booking_id')::uuid;
  return exists (
    select 1 from bookings b
     where b.id = v_id
       and b.client_id = auth.uid()
       and b.provider_id = p_provider
       and b.status <> 'blocked');
end $$;
revoke all on function booking_request_event_ok(jsonb, uuid) from public, anon;
grant execute on function booking_request_event_ok(jsonb, uuid) to authenticated;

create unique index events_one_booking_request on events ((props ->> 'booking_id'))
  where name = 'booking_requested' and props ? 'booking_id';

create policy events_own_booking_request on events for insert to authenticated
  with check (name = 'booking_requested'
              and profile_id = auth.uid()
              and booking_request_event_ok(props, provider_id));

-- And the clock is the database's: an account cannot date its event into
-- another day or month of the admin counts.
revoke insert on events from authenticated;
grant insert (name, session_id, profile_id, provider_id, props) on events to authenticated;

-- ---- 10. object keys carry their owner's prefix -------------------------
-- The route handlers checked the prefix; the tables did not. A proof row
-- pointing at another business's identity papers got a signed read URL
-- from GET /api/reservas/comprovativo; a verification row pointing at a
-- foreign key had the object deleted by withdrawDocument(). NOT VALID, as
-- 0032 did for media: every new row is checked, old ones are left.
alter table payment_documents add constraint payment_documents_key_in_booking_prefix
  check (starts_with(external_id, booking_id::text || '/')) not valid;
alter table provider_documents add constraint provider_documents_key_in_provider_prefix
  check (starts_with(external_id, provider_id::text || '/')) not valid;

-- ---- 11. a suspended or erased account writes nothing --------------------
-- Suspension lived in lib/auth.ts alone; nothing in the database read
-- profiles.status, and a suspended person who signed in again could keep
-- writing. A RESTRICTIVE policy is ANDed with every permissive one, so
-- each command authenticated may run on a table now also needs an active
-- account. Reads are untouched (the app shows a suspended person nothing
-- anyway). Not on profiles (the person's own row, and the suspension
-- notice) nor notification_outbox (marking a notice read).
create or replace function account_is_active()
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select not exists (select 1 from profiles where id = auth.uid() and status <> 'active');
$$;
comment on function account_is_active() is
  'False when the calling account is suspended or erased; true without a session. Used by the *_active_account_* policies.';
revoke all on function account_is_active() from public, anon, authenticated;
grant execute on function account_is_active() to authenticated;

do $$
declare
  r record;
  v_cmd text;
  v_rel text;
begin
  for r in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity
       and c.relname not in ('profiles', 'notification_outbox')
     order by c.relname
  loop
    v_rel := format('public.%I', r.relname);
    foreach v_cmd in array array['insert', 'update', 'delete'] loop
      if has_table_privilege('authenticated', v_rel, v_cmd)
         or (v_cmd <> 'delete' and has_any_column_privilege('authenticated', v_rel, v_cmd)) then
        execute format('create policy %I on %s as restrictive for %s to authenticated %s',
          r.relname || '_active_account_' || v_cmd, v_rel, v_cmd,
          case v_cmd
            when 'insert' then 'with check (account_is_active())'
            when 'update' then 'using (account_is_active()) with check (account_is_active())'
            else 'using (account_is_active())'
          end);
      end if;
    end loop;
  end loop;
end $$;

-- ---- 12. administrators on an aal2 session, in the database --------------
-- The second factor was enforced by the app alone, behind
-- ADMIN_REQUIRE_MFA=1; is_admin() never looked. With the flag on, an
-- administrator's aal1 session is an ordinary account to every policy and
-- function that asks is_admin(), whatever the app or a second client does.
-- Off by default so no database locks its administrators out; the owner
-- turns it on (spec/slices/e11-security-pass.md) once every administrator
-- has enrolled. No session role may change it: on, an aal1 administrator
-- is no administrator; off, only the owner's SQL turns it on.
alter table platform_settings
  add column admin_requires_aal2 boolean not null default false;

create or replace function is_admin()
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select coalesce((select role = 'admin' and status = 'active' from profiles where id = auth.uid()), false)
     and (session_aal() = 'aal2'
          or not coalesce((select admin_requires_aal2 from platform_settings limit 1), false));
$$;

-- ---- 13. definer functions answer only what the caller may know ---------
-- resource_is_free: the booked and free dates of any space, unpublished
-- and inactive ones included. Now, for a session role, only of a space
-- that is active at a public business, or that the caller owns or
-- administers; otherwise null (unknown). Triggers and the server (no
-- session role) get the whole answer, as before.
create or replace function resource_is_free(p_resource_id uuid, p_from timestamptz, p_to timestamptz)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select case
    when session_role_is_end_user()
         and not exists (select 1 from resources r
                          where r.id = p_resource_id
                            and ((r.is_active and provider_is_public(r.provider_id))
                                 or owns_provider(r.provider_id) or is_admin()))
      then null
    else not exists (
      select 1
        from bookings b
       where b.resource_id = p_resource_id
         and b.status = any (booking_occupying_statuses())
         and tstzrange(b.starts_at, b.ends_at) && tstzrange(p_from, p_to)
    )
  end;
$$;

-- booking_fulfilment: the model and limit of any business, and an
-- ownership oracle for service ids. Now only of a business the caller may
-- see (public, their own, one they booked or were offered by, or any for
-- an administrator); otherwise 'unknown provider', as bookings_set_shape
-- says for a business the caller cannot see.
create or replace function booking_fulfilment(p_provider uuid, p_service uuid, out model text, out capacity integer)
returns record language plpgsql stable security definer
set search_path = public, pg_temp as $$
begin
  if session_role_is_end_user()
     and not (provider_is_public(p_provider) or owns_provider(p_provider)
              or provider_is_counterparty(p_provider) or is_admin()) then
    raise exception 'unknown provider %', p_provider using errcode = 'foreign_key_violation';
  end if;
  if p_service is null then
    select case p.supplier_type when 'venue' then 'exclusive_slot' else 'capacity_slot' end,
           p.concurrency_limit
      into model, capacity
      from providers p where p.id = p_provider;
    return;
  end if;
  select s.fulfilment_model, coalesce(s.concurrency_limit, p.concurrency_limit)
    into model, capacity
    from services s join providers p on p.id = s.provider_id
   where s.id = p_service and s.provider_id = p_provider;
  if not found then
    raise exception 'service % does not belong to provider %', p_service, p_provider
      using errcode = 'check_violation', constraint = 'bookings_service_provider';
  end if;
end $$;

-- review_display_name: 'First L.' of any profile id. Now only of someone
-- who wrote a published review (or to the author, or an administrator).
create or replace function review_display_name(p_author_id uuid)
returns text language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare
  v_name  text;
  v_parts text[];
begin
  if not (exists (select 1 from reviews where author_id = p_author_id and status = 'published')
          -- coalesce: without a session auth.uid() is null, and a null
          -- here would skip the refusal (not null is null, not true).
          or coalesce(p_author_id = auth.uid(), false) or is_admin()) then
    return 'Cliente NGUEZA';
  end if;
  select full_name into v_name from profiles where id = p_author_id;
  if v_name is null or btrim(v_name) = '' then
    return 'Cliente NGUEZA';
  end if;
  v_parts := regexp_split_to_array(btrim(v_name), '\s+');
  if array_length(v_parts, 1) = 1 then
    return v_parts[1];
  end if;
  return v_parts[1] || ' ' || left(v_parts[array_length(v_parts, 1)], 1) || '.';
end $$;

-- quote_request_open_and_matches: whether any client's request is open
-- and matches a business, to anyone. Now to that business's owner or an
-- administrator (the offer policy and the parceiro's inbox), and to no
-- visitor at all.
create or replace function quote_request_open_and_matches(p_quote_request_id uuid, p_provider_id uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select (not session_role_is_end_user() or owns_provider(p_provider_id) or is_admin())
    and exists (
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
revoke execute on function quote_request_open_and_matches(uuid, uuid) from public, anon;

-- ---- 14. scheduled and admin jobs are not for visitors --------------------
-- The cron routes run expire_stale_bookings() as service_role; the
-- analytics page calls admin_provider_health() as the administrator
-- (authenticated), which checks is_admin() itself.
revoke execute on function expire_stale_bookings() from public, anon, authenticated;
revoke execute on function admin_provider_health() from public, anon;

-- ---- 15. every SECURITY DEFINER function searches pg_temp last -------------
-- Without pg_temp in search_path, Postgres looks in the session's
-- temporary schema FIRST for tables: a session that could create a temp
-- table named profiles would make is_admin() say true. Last, so nothing
-- here is replaced by a temporary object. Runs at the end of this file,
-- after every function above was (re)created.
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prosecdef
       and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c
                        where c ~ '^search_path=.*pg_temp')
  loop
    execute format('alter function %s set search_path = public, pg_temp', f.sig);
  end loop;
end $$;

-- ─────────────── 0082_drop_reports_admin_write.sql ───────────────
-- =====================================================================
-- 0082 — administrators decide reports only through resolve_report()
--        (follow-up to slices 58 and 58c)
--
-- 0011 gave reports the policy reports_admin_write, "for update using
-- (is_admin())": an administrator could rewrite any column of any report
-- with a plain UPDATE. 0066 made resolve_report() (SECURITY DEFINER) the
-- way a report is decided, because only it enforces the choice to hide
-- or keep, writes the hide record and tells the owner. The direct UPDATE
-- stayed only for the build deployed while 0066 was applied
-- (spec/slices/58c-moderation-hide.md, Rollout step 4). That build is
-- gone: lib/moderation.ts decideReport() calls resolve_report(), and
-- nothing in app/ or lib/ writes reports any other way
-- (spec/slices/58d-reports-admin-write.md lists every path).
--
-- What still changes a report, all SECURITY DEFINER and owned by the
-- migration role, which RLS does not bind (no table here forces RLS):
--   * file_report(), confirm_report()  — insert (0063)
--   * resolve_report()                  — uphold or dismiss (0066)
--   * purge_report_data()               — the daily job, service_role (0063)
-- restore_content() and hide_content() change content_hides, not reports.
--
-- So this drops the policy, and the table-level UPDATE and DELETE that
-- Supabase's platform defaults gave authenticated: with no UPDATE or
-- DELETE policy left on reports they let no row through, and revoking
-- them makes a direct write fail loudly (42501, permission denied)
-- instead of silently changing nothing. anon lost both in 0062;
-- repeating it here is harmless. service_role and the owner keep
-- everything. No session path locks a report (FOR UPDATE / FOR SHARE),
-- which would also need UPDATE.
--
-- Apply AFTER the slice-58c deploy (any build from main since 0066).
-- Idempotent: running it twice changes nothing the second time.
-- Reversible by a new migration that re-creates the policy and grant.
-- tests/migration-0082.sh rehearses it against the deployed build's paths.
-- =====================================================================

drop policy if exists reports_admin_write on reports;

revoke update, delete on reports from anon, authenticated;

-- ─────────────── 0083_nearest_free_days.sql ───────────────
-- =====================================================================
-- 0083 — the nearest free days, bounded (slice 78, V3 «truthful search»)
--
-- When a dated search finds nothing only because every matching space is
-- taken that day, /procurar offers the nearest days on which one of them
-- is free. Slice 43c (0071) did that through next_free_days: up to 7 days
-- over the next 120. The visitor plan (spec/ux/visitors.md §5 V3) bounds
-- the answer to 3 days within 60 days of the date asked for:
--
--   * a day four months later is not "near"; offering it as a button
--     reads like a promise the search cannot keep;
--   * the bound is also the cost bound. A SECURITY DEFINER function is
--     never inlined, so a caller filtering next_free_days to 60 days
--     still pays for the 121 days it scans when fewer than 3 are free.
--     Here the scan itself stops at 60 days: at most 60 days x 50 spaces
--     resource_is_free probes, each one index lookup on bookings.
--
-- Like resource_is_free (0014) and next_free_days (0071), it returns only
-- what the public calendar already shows: days, never bookings. A visitor
-- reads no booking row (RLS), so "is the next day free" cannot be worked
-- out in the page: not exists over bookings would answer every day.
--
-- The rules, all inside the function so no caller can widen them:
--   * days strictly after p_day, never before today in Africa/Luanda, and
--     never later than p_day + 60;
--   * at most 3 days, in order;
--   * a day is free when ANY of the given spaces is free on it, the
--     whole day, 00:00 to 23:59:59 in Luanda, the way search reads a date;
--   * only active spaces of venues the public may see
--     (provider_is_public: published, verified, the owner's account
--     active, not hidden by moderation, and whatever later rules that
--     function adds), at most the first 50 ids given.
--
-- next_free_days (0071) stays: the build before this one calls it, and
-- dropping it here would break that build between this migration and the
-- deploy. No code calls it once this slice is live; a later migration can
-- drop it then (spec/slices/78-truthful-search.md, owner actions).
-- =====================================================================

create or replace function nearest_free_days(p_resource_ids uuid[], p_day date)
returns setof date
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with bounds as (
    select greatest(p_day + 1, (now() at time zone 'Africa/Luanda')::date) as first_day,
           p_day + 60                                                     as last_day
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
    from bounds, generate_series(bounds.first_day, bounds.last_day, interval '1 day') as day
   where p_day is not null
     and exists (
       select 1 from spaces s
        where resource_is_free(s.id,
                               (day::date + time '00:00') at time zone 'Africa/Luanda',
                               (day::date + time '23:59:59') at time zone 'Africa/Luanda'))
   order by day
   limit 3;
$$;

comment on function nearest_free_days(uuid[], date) is
  'Slice 78: up to 3 whole days (Africa/Luanda) after p_day and within 60 days of it, never before today, '
  'on which any of the given spaces of public venues (provider_is_public) is free. Days only, never bookings.';

revoke execute on function nearest_free_days(uuid[], date) from public;
grant execute on function nearest_free_days(uuid[], date) to anon, authenticated, service_role;

-- ─────────────── 0084_provider_attention.sql ───────────────
-- =====================================================================
-- 0084 — how many people opened a parceiro's page, and how many asked
-- (slice 92, the parceiro's first screen)
--
-- `events` is read by administrators only (0010, 0081), and stays so: its
-- rows carry sessions and search props. A parceiro may know two whole
-- numbers about their own page over the same days, so their dashboard can
-- say «42 pessoas viram a sua página, 6 pediram»:
--
--   * viewers:  distinct browsing sessions that opened the public page. A
--     view with no session cannot be told from another and is left out, so
--     the number is never larger than the truth.
--   * requests: bookings clients asked for. Dates the parceiro blocked
--     themselves are not requests.
--
-- Whole days back from now, 1 to 90. Only the owner or an administrator
-- gets a row; anyone else gets none, the same answer as for a business that
-- does not exist.
-- =====================================================================

create or replace function provider_attention(p_provider_id uuid, p_days integer default 30)
returns table (viewers integer, requests integer)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with span as (select now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 90)) as since)
  select (select count(distinct e.session_id) from events e, span
           where e.provider_id = p_provider_id and e.name = 'provider_viewed'
             and e.session_id is not null and e.created_at >= span.since)::int,
         (select count(*) from bookings b, span
           where b.provider_id = p_provider_id and b.status <> 'blocked' and b.client_id is not null
             and b.created_at >= span.since)::int
   where owns_provider(p_provider_id) or is_admin();
$$;

comment on function provider_attention is
  'Distinct sessions that opened a parceiro''s page and bookings asked for, '
  'over the last p_days (1-90). Only for the owner or an administrator.';

revoke all on function provider_attention(uuid, integer) from public, anon;
grant execute on function provider_attention(uuid, integer) to authenticated;

