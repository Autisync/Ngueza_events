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
