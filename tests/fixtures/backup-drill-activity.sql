-- =====================================================================
-- Activity for the restore drill (slice 70a). Local and CI only.
--
-- The reference and demo seeds fill the catalogue but leave most of the
-- tables a working marketplace writes to empty: reviews, payments,
-- quotes, projects, reports, analytics. A backup is only proven for the
-- tables that held rows when it was taken, so this file puts a few rows
-- in each of those, on top of the demo seed, before the drill dumps it.
--
-- Chosen for what a restore can get wrong:
--   * trigger-derived values (reviews.is_verified) that must come back as
--     stored, not recomputed;
--   * append-only rows (booking_events) a trigger refuses to rewrite;
--   * identity columns (events, job_runs) whose sequences must resume
--     past the restored rows;
--   * money in cêntimos (bigint), citext, jsonb, nullable references.
--
-- Runs as the database owner, so RLS does not apply; the integrity
-- triggers do. Every id is fixed, so a second run fails loudly instead
-- of doubling the rows.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

-- A past booking at Salão Horizonte, walked through its states the way
-- the app does: bookings_write_event records each step in booking_events.
insert into bookings (id, provider_id, client_id, resource_id, status, starts_at, ends_at,
                      total_minor, deposit_minor)
values ('7d000000-0000-4000-8000-000000000001',
        '50000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000090',
        '60000000-0000-0000-0000-000000000001', 'requested',
        '2026-03-14 09:00+00', '2026-03-14 21:00+00', 85000000, 25000000);
update bookings set status = 'accepted'  where id = '7d000000-0000-4000-8000-000000000001';
update bookings set status = 'confirmed' where id = '7d000000-0000-4000-8000-000000000001';
update bookings set status = 'completed' where id = '7d000000-0000-4000-8000-000000000001';

-- A verified review of it, with the parceiro's reply.
insert into reviews (id, provider_id, author_id, booking_id, rating_overall, rating_service,
                     comment, provider_reply, provider_replied_at)
values ('7d000000-0000-4000-8000-000000000002',
        '50000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000090',
        '7d000000-0000-4000-8000-000000000001', 5, 4,
        'Sala impecável e equipa atenciosa.', 'Obrigado, Ana!', '2026-03-20 10:00+00');

-- Proof of an off-platform payment, and the administrator's decision.
insert into payment_documents (id, booking_id, uploaded_by, external_id, original_filename,
                               content_type, byte_size)
values ('7d000000-0000-4000-8000-000000000003', '7d000000-0000-4000-8000-000000000001',
        '40000000-0000-0000-0000-000000000090', '7d000000-0000-4000-8000-000000000001/comprovativo.pdf',
        'comprovativo.pdf', 'application/pdf', 182044);

insert into payments (id, booking_id, provider_key, reference, status, amount_minor, currency,
                      proof_document_id, confirmed_by, confirmed_at)
values ('7d000000-0000-4000-8000-000000000004', '7d000000-0000-4000-8000-000000000001',
        'manual_proof', 'TRF-2026-0314', 'confirmed', 25000000, 'AOA',
        '7d000000-0000-4000-8000-000000000003', '40000000-0000-0000-0000-000000000099',
        '2026-03-01 12:00+00');

-- A photo on the listing.
insert into media (id, provider_id, kind, external_id, alt_text, sort_order, is_cover)
values ('7d000000-0000-4000-8000-000000000005', '50000000-0000-0000-0000-000000000001',
        'image', '50000000-0000-0000-0000-000000000001/drill-1', 'Salão montado para casamento', 0, true);

-- An open quote request and an offer on it.
insert into quote_requests (id, client_id, category_id, location_id, event_date, capacity,
                            description)
values ('7d000000-0000-4000-8000-000000000006', '40000000-0000-0000-0000-000000000091',
        '20000000-0000-0000-0000-000000000010', '10000000-0000-0000-0000-000000000010',
        '2037-11-21', 150, 'Procuro salão para 150 pessoas, jantar de empresa.');

insert into quote_offers (id, quote_request_id, provider_id, price_minor, message)
values ('7d000000-0000-4000-8000-000000000007', '7d000000-0000-4000-8000-000000000006',
        '50000000-0000-0000-0000-000000000001', 120000000, 'Temos a data livre.');

-- A projecto with two lines, one tied to the booking.
insert into projects (id, owner_id, project_type_id, title, target_date, people_count,
                      location_id, budget_minor)
select '7d000000-0000-4000-8000-000000000008', '40000000-0000-0000-0000-000000000090',
       t.id, 'Casamento da Ana', '2037-12-15', 180,
       '10000000-0000-0000-0000-000000000010', 400000000
  from project_types t
 where t.is_active and not t.is_group
 order by t.slug
 limit 1;

insert into project_items (id, project_id, name, category_id, status, estimate_minor,
                           actual_minor, booking_id)
values ('7d000000-0000-4000-8000-000000000009', '7d000000-0000-4000-8000-000000000008',
        'Salão', '20000000-0000-0000-0000-000000000010', 'done', 90000000, 85000000,
        '7d000000-0000-4000-8000-000000000001'),
       ('7d000000-0000-4000-8000-00000000000a', '7d000000-0000-4000-8000-000000000008',
        'DJ', '20000000-0000-0000-0000-000000000020', 'todo', 15000000, null, null);

-- Where a parceiro works, beyond its own address.
insert into provider_service_areas (provider_id, location_id)
values ('50000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002');

-- A report on the listing, still open.
insert into reports (id, reporter_id, target_type, target_id, reason, detail)
values ('7d000000-0000-4000-8000-00000000000b', '40000000-0000-0000-0000-000000000091',
        'provider', '50000000-0000-0000-0000-000000000001', 'wrong_info',
        'O preço mostrado não é o praticado.');

-- A help request.
insert into support_requests (id, profile_id, email, topic, message)
values ('7d000000-0000-4000-8000-00000000000c', '40000000-0000-0000-0000-000000000091',
        'Joao.Cliente@Exemplo.ao', 'reserva', 'Não consigo ver a minha reserva no telemóvel.');

-- A plan and a parceiro on it (nothing is charged; slice 72).
insert into subscription_plans (id, name, price_minor, period_months)
values ('7d000000-0000-4000-8000-00000000000d', 'Mensal', 1500000, 1);

insert into provider_subscriptions (id, provider_id, plan_id, active_until)
values ('7d000000-0000-4000-8000-00000000000e', '50000000-0000-0000-0000-000000000001',
        '7d000000-0000-4000-8000-00000000000d', '2027-03-31 23:00+00');

-- Identity columns: analytics and scheduled-job history.
insert into events (name, session_id, profile_id, provider_id, props)
values ('search_performed', 'drill-session', null, null,
        '{"q": "salão talatona", "result_count": 4}'),
       ('provider_viewed', 'drill-session', '40000000-0000-0000-0000-000000000090',
        '50000000-0000-0000-0000-000000000001', '{}'),
       ('booking_requested', 'drill-session', '40000000-0000-0000-0000-000000000090',
        '50000000-0000-0000-0000-000000000001', '{"device": "mobile"}');

insert into job_runs (job, started_at, finished_at, ok, summary)
values ('expire', '2026-12-24 10:00+00', '2026-12-24 10:00:02+00', true, '{"expired": 1}'),
       ('notify', '2026-12-24 10:01+00', '2026-12-24 10:01:05+00', false, '{"sent": 0}');

commit;
