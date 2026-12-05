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
