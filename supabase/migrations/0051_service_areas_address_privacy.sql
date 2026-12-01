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
--    The three columns are no longer granted to anon or authenticated.
--    provider_address() returns them to whoever the setting allows, plus
--    the owner and administrators. A column revoke under a table-level
--    grant is a no-op in Postgres, so authenticated loses the table-level
--    SELECT and gets every other column back by name.
--    tests/sql/13_service_areas.sql fails if a column added to providers
--    later is not granted (or is granted when it should not be).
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

-- Is this supplier located in, or working in, this zone? A zone and an
-- area match when either contains the other: a supplier serving "Luanda"
-- matches a search for Talatona, and one serving Talatona matches a
-- search for Luanda. INVOKER, so a visitor's search reads only public
-- suppliers' areas, and the DEFINER matching functions read all of them.
create or replace function provider_serves_zone(p_provider_id uuid, p_location_id uuid, p_zone uuid)
returns boolean language sql stable as $$
  select p_zone is null
      or p_location_id in (select id from location_descendants(p_zone))
      or exists (
           select 1 from provider_service_areas a
            where a.provider_id = p_provider_id
              and (a.location_id in (select id from location_descendants(p_zone))
                   or p_zone in (select id from location_descendants(a.location_id))));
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
    and provider_serves_zone(p.id, p.location_id, new.location_id)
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
-- Every supplier so far is a venue with public premises, so existing rows
-- keep showing their address. New registrations choose (lib/onboarding.ts
-- defaults: venue public, anything else after_booking).
alter table providers add column address_visibility text not null default 'public'
  check (address_visibility in ('public', 'after_booking', 'area_only'));

comment on column providers.address_visibility is
  'public: premises open to the public. after_booking: shown to the client of an '
  'accepted booking. area_only: never shown; the profile names the areas served. '
  'The street is read only through provider_address().';

revoke select (address_line, lat, lng) on providers from anon;
grant select (address_visibility) on providers to anon;

revoke select on providers from authenticated;
grant select (
  id, owner_id, supplier_type, concurrency_limit, slug, name, description,
  category_id, location_id, phone, whatsapp, email, website, social,
  verification_status, verified_at, verified_by, rejection_reason,
  years_active_declared, is_published, published_at, created_at, updated_at,
  submitted_at, is_demo, address_visibility
) on providers to authenticated;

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
  'the owner and administrators. The only way anon and authenticated read them.';
