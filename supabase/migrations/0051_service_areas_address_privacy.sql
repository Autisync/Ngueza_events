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
