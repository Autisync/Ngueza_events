#!/usr/bin/env bash
# =====================================================================
# Which migrations are in a database. READ-ONLY: it only looks for one
# object each migration creates, and names the first one missing.
#
#   set -a; source .env.local; set +a
#   ./scripts/live-migration-status.sh
# =====================================================================
set -uo pipefail
URL="${MIGRATION_DATABASE_URL:?MIGRATION_DATABASE_URL must be set }"

if ! psql "$URL" -Atc 'select 1' >/dev/null 2>&1; then
  echo "✗ Não foi possível ligar à base de dados."
  echo "  Confirme no painel do Supabase que o projecto está activo (não 'Paused')"
  echo "  e que MIGRATION_DATABASE_URL usa o pooler (aws-1-eu-west-1.pooler.supabase.com:5432)."
  psql "$URL" -Atc 'select 1' 2>&1 | tail -2 | sed 's/^/  /'
  if [ -n "${DATABASE_URL:-}" ] && [ "$DATABASE_URL" != "$URL" ] && psql "$DATABASE_URL" -Atc 'select 1' >/dev/null 2>&1; then
    echo
    echo "  DATABASE_URL (pooler, porta 6543) responde. As migrações correm uma a uma numa"
    echo "  única transacção, por isso podem usar essa ligação:"
    echo '    MIGRATION_DATABASE_URL="$DATABASE_URL" ./scripts/live-migration-status.sh'
  fi
  exit 2
fi

# No apostrophe in a comment inside this block: the bash 3.2 that macOS ships
# reads it as an opening quote and refuses the whole script.
STATUS="$(psql "$URL" -At -v ON_ERROR_STOP=1 <<'SQL'
with fn(name) as (select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'),
col(t, c) as (select table_name, column_name from information_schema.columns where table_schema = 'public')
select n || '  ' || case when ok then 'aplicada' else 'EM FALTA' end from (values
  ('0001', exists (select 1 from pg_extension where extname = 'btree_gist')),
  ('0002', to_regclass('public.profiles') is not null),
  ('0003', to_regclass('public.categories') is not null),
  ('0004', to_regclass('public.providers') is not null),
  ('0005', exists (select 1 from fn where name = 'owns_provider')),
  ('0006', to_regclass('public.bookings') is not null),
  ('0007', to_regclass('public.reviews') is not null),
  ('0008', to_regclass('public.payments') is not null),
  ('0009', to_regclass('public.newsletter_subscribers') is not null),
  ('0010', to_regclass('public.events') is not null),
  ('0011', exists (select 1 from fn where name = 'profiles_guard_role')),
  ('0012', exists (select 1 from pg_roles where rolname = 'service_role')),
  ('0013', exists (select 1 from fn where name = 'reject_update')),
  ('0014', exists (select 1 from fn where name = 'resource_is_free')),
  ('0015', exists (select 1 from pg_constraint where conname = 'profiles_id_fkey')),
  ('0016', exists (select 1 from fn where name = 'handle_new_auth_user')),
  ('0017', to_regclass('public.provider_documents') is not null),
  ('0018', to_regclass('public.audit_log') is not null),
  ('0019', to_regclass('public.notification_outbox') is not null),
  ('0020', exists (select 1 from fn where name = 'categories_guard_parent')),
  ('0021', exists (select 1 from fn where name = 'bookings_guard_actor')),
  ('0022', exists (select 1 from fn where name = 'reviews_guard_reply')),
  ('0023', exists (select 1 from fn where name = 'review_display_name')),
  ('0024', exists (select 1 from fn where name = 'admin_provider_health')),
  ('0025', to_regclass('public.payment_documents') is not null),
  ('0026', exists (select 1 from fn where name = 'compute_refund_pct')),
  ('0027', to_regclass('public.quote_requests') is not null),
  ('0028', exists (select 1 from pg_proc where proname = 'quote_request_open_and_matches' and prosrc ilike '%services sv%')),
  ('0029', exists (select 1 from fn where name = 'quote_offers_guard_transitions')),
  ('0030', to_regclass('public.quote_offers_one_accepted_per_request') is not null),
  ('0031', exists (select 1 from fn where name = 'provider_is_public')),
  ('0032', exists (select 1 from fn where name = 'media_promote_cover')),
  ('0033', exists (select 1 from fn where name = 'bookings_guard_unavailable')),
  ('0034', exists (select 1 from fn where name = 'booking_client_contact')),
  ('0035', exists (select 1 from col where t = 'bookings' and c = 'deposit_minor')),
  ('0036', to_regclass('public.rate_limit_hits') is not null),
  ('0037', to_regclass('public.job_runs') is not null),
  ('0038', to_regclass('public.support_requests') is not null),
  ('0039', to_regclass('public.platform_switches') is not null),
  ('0040', to_regclass('public.admin_notes') is not null),
  ('0041', exists (select 1 from col where t = 'providers' and c = 'is_demo')),
  ('0042', to_regclass('public.legal_documents') is not null),
  ('0043', to_regclass('public.amenities') is not null),
  ('0044', to_regclass('public.document_kinds') is not null),
  ('0045', exists (select 1 from col where t = 'bookings' and c = 'cancellation_reason')),
  -- 0054 renames these tables; either name means 0046 is in.
  ('0046', coalesce(to_regclass('public.projects'), to_regclass('public.event_plans')) is not null),
  ('0047', exists (select 1 from fn where name = 'providers_guard_behaviour')),
  ('0048', exists (select 1 from pg_class v join pg_namespace vn on vn.oid = v.relnamespace
                    where vn.nspname = 'public' and v.relname = 'newsletter_sendable'
                      and 'security_invoker=true' = any (v.reloptions))),
  ('0049', to_regclass('public.category_links') is not null),
  ('0050', to_regclass('public.price_units') is not null),
  ('0051', to_regclass('public.provider_service_areas') is not null),
  ('0052', not has_column_privilege('authenticated', 'public.providers', 'address_line', 'select')),
  ('0053', exists (select 1 from col where t = 'services' and c = 'fulfilment_model')),
  ('0054', to_regclass('public.projects') is not null),
  ('0055', to_regclass('public.projects') is not null and to_regclass('public.event_plans') is null),
  ('0056', to_regclass('public.project_type_questions') is not null),
  ('0057', exists (select 1 from fn where name = 'provider_private')
          and exists (select 1 from fn where name = 'provider_ids_by_email')),
  -- All five: a partial revoke by hand must not read as applied.
  ('0058', not exists (select 1 from unnest(array['owner_id', 'email', 'social', 'verified_by', 'rejection_reason']) c
                        where has_column_privilege('authenticated', 'public.providers', c, 'select'))),
  -- The table, the check the new build calls on every request, and the
  -- trigger that ends sessions on a role change or suspension.
  ('0059', to_regclass('public.session_activity') is not null
          and exists (select 1 from fn where name = 'session_check')
          and exists (select 1 from fn where name = 'sweep_ended_sessions')
          and exists (select 1 from pg_trigger where tgname = 'profiles_end_sessions')
          and exists (select 1 from pg_trigger where tgname = 'profiles_guard_account')),
  -- The three functions the slice-40c screens call, the trigger that
  -- keeps admin_set_role() the only way to or from admin (and guards the
  -- status of administrators), and the INSERT/DELETE grants it took away.
  ('0060', exists (select 1 from fn where name = 'admin_users')
          and exists (select 1 from fn where name = 'admin_user')
          and exists (select 1 from fn where name = 'admin_set_role')
          and exists (select 1 from pg_trigger where tgname = 'profiles_guard_admin_role')
          and not has_table_privilege('authenticated', 'public.profiles', 'delete')
          and to_regclass('public.reviews_author_idx') is not null),
  -- The drafts table, the publish function in its reviewed form (it takes
  -- the draft fingerprint) and the supplier-terms trigger (slice 41b).
  ('0061', to_regclass('public.legal_drafts') is not null
          and to_regprocedure('public.publish_legal_document(text, text, text, timestamptz)') is not null
          and exists (select 1 from pg_trigger where tgname = 'providers_require_supplier_terms')),
  -- Every part, so a partial revoke by hand does not read as applied: no
  -- relation truncatable by a session role, none updatable or deletable
  -- by anon, no sequence setval-able by either, the consent ledger closed
  -- to both, and no new table born truncatable. The default ACL checked is
  -- those of the connecting role in schema public: the migration runner (postgres
  -- on live), whose entry 0062 changed. On a plain Postgres without
  -- the Supabase defaults this reads as applied before 0062 runs, because
  -- there is nothing to remove.
  ('0062', not exists (select 1 from pg_class c join pg_namespace s on s.oid = c.relnamespace
                        cross join unnest(array['anon', 'authenticated']) r
                        where s.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
                          and has_table_privilege(r, c.oid, 'truncate'))
          and not exists (select 1 from pg_class c join pg_namespace s on s.oid = c.relnamespace
                           where s.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
                             and (has_table_privilege('anon', c.oid, 'update')
                                  or has_table_privilege('anon', c.oid, 'delete')
                                  or has_any_column_privilege('anon', c.oid, 'update')))
          and not exists (select 1 from pg_class c join pg_namespace s on s.oid = c.relnamespace
                           cross join unnest(array['anon', 'authenticated']) r
                           where s.nspname = 'public' and c.relkind = 'S'
                             and has_sequence_privilege(r, c.oid, 'update'))
          and not has_table_privilege('anon', 'public.newsletter_consent_events', 'insert')
          and not has_table_privilege('authenticated', 'public.newsletter_consent_events', 'insert')
          and not exists (select 1 from pg_default_acl d cross join aclexplode(d.defaclacl) a
                           where d.defaclrole = current_user::regrole
                             and d.defaclnamespace = 'public'::regnamespace
                             and d.defaclobjtype = 'r'
                             and a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated'))
                             and a.privilege_type = 'TRUNCATE')),
  -- Every part: the door for accounts exists, the open insert policy is gone,
  -- neither session role can insert into reports, the pending table exists,
  -- and old reports can be told from verified ones (reporter_verified).
  -- to_regprocedure, not to_regclass, before has_table_privilege, so a
  -- database without 0063 reads EM FALTA instead of erroring.
  ('0063', to_regprocedure('public.file_report(text, uuid, text, text)') is not null
          and to_regclass('public.report_confirmations') is not null
          and exists (select 1 from information_schema.columns where table_schema = 'public'
                         and table_name = 'reports' and column_name = 'reporter_verified')
          and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'reports'
                                                       and policyname = 'reports_insert_any')
          and not has_table_privilege('anon', 'public.reports', 'insert')
          and not has_table_privilege('authenticated', 'public.reports', 'insert')),
  -- The visitor-report function takes the IP (8 arguments) and the
  -- 7-argument one is gone. to_regprocedure, so a database without it
  -- reads EM FALTA instead of erroring.
  ('0064', to_regprocedure('public.request_report_confirmation(text, text, uuid, text, text, text, integer, text)') is not null
          and to_regprocedure('public.request_report_confirmation(text, text, uuid, text, text, text, integer)') is null),
  -- Every part the slice-41c build and the database rely on: the 18+
  -- table, what an account lacks, the write the screen makes, and the trigger on
  -- each write it guards. Apply only AFTER the slice-41c deploy.
  ('0065', to_regclass('public.age_confirmations') is not null
          and to_regprocedure('public.signup_requirements_missing(uuid)') is not null
          and to_regprocedure('public.accept_signup_terms(uuid[], boolean)') is not null
          and (select count(*) from pg_trigger where not tgisinternal and tgname in (
                 'bookings_require_signup_acceptance', 'quote_requests_require_signup_acceptance',
                 'quote_offers_require_signup_acceptance', 'reviews_require_signup_acceptance',
                 'reports_require_signup_acceptance', 'providers_require_signup_acceptance')) = 6),
  -- Every part: the record of hides, the decision and restore functions
  -- the new build calls, the review guard, the offer guard, the public
  -- photograph helper, the reviews policy that ties a published review to
  -- a public supplier (owns_provider in it) and the one that needs a booking.
  ('0066', to_regclass('public.content_hides') is not null
          and to_regprocedure('public.resolve_report(uuid, text, boolean, text)') is not null
          and to_regprocedure('public.restore_content(uuid, text)') is not null
          and to_regprocedure('public.media_is_public(uuid)') is not null
          and not has_function_privilege('anon', 'public.content_is_hidden(text, uuid)', 'execute')
          and exists (select 1 from pg_trigger where tgname = 'reviews_guard_moderation')
          and exists (select 1 from pg_trigger where tgname = 'quote_offers_accept_public_only')
          and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'reviews'
                                                  and policyname = 'reviews_author_insert'
                                                  and with_check ilike '%booking_id IS NOT NULL%')
          and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'reviews'
                                                  and policyname = 'reviews_public_read'
                                                  and qual ilike '%provider_is_public%')),
  -- Every part (slice 35b): the reason column and the trigger that emails
  -- a suspension, the purge the daily job calls, the settings table, and
  -- the link from a help request to a dispute with the trigger that opens it.
  ('0067', exists (select 1 from col where t = 'profiles' and c = 'suspension_reason')
          and exists (select 1 from pg_trigger where tgname = 'audit_log_notify_account')
          and exists (select 1 from fn where name = 'purge_unsubscribed_newsletter')
          and to_regclass('public.platform_settings') is not null
          and exists (select 1 from col where t = 'support_requests' and c = 'refund_attestation_id')
          and exists (select 1 from pg_trigger where tgname = 'refund_attestations_open_help')),
  -- The requirements table, the three derived providers columns, the
  -- function the checklist calls and the refresh the job runs (slice 54a).
  ('0068', to_regclass('public.document_requirements') is not null
          and (select count(*) from col where t = 'providers'
                 and c in ('documents_complete', 'documents_grace', 'verified_badge')) = 3
          and to_regprocedure('public.provider_required_document_kinds(uuid)') is not null
          and to_regprocedure('public.refresh_expired_documents()') is not null),
  -- Every part (slice 47b): the settings, the flags table, the public
  -- rate, the trigger that raises a flag, and the no-show guard.
  ('0069', exists (select 1 from col where t = 'platform_settings' and c = 'cancellation_public_min_bookings')
          and to_regclass('public.provider_cancellation_flags') is not null
          and to_regprocedure('public.provider_cancellation_rate(uuid)') is not null
          and exists (select 1 from pg_trigger where tgname = 'booking_events_cancellation_flag')
          and exists (select 1 from pg_trigger where tgname = 'bookings_02_guard_no_show')),
  -- Every part (slice 72): launch day, the plans, the subscriptions, the
  -- function the dashboard of each parceiro reads, and the guard on the
  -- registration its free months count from; and what the per-account
  -- rule of 24 December 2026 added to the same file (the first
  -- business of an account, its index, the team list, the audit of an owner move and
  -- of a deletion), so a database holding an earlier draft of 0070 reads
  -- EM FALTA, not aplicada.
  ('0070', exists (select 1 from col where t = 'platform_settings' and c = 'launch_on')
          and to_regclass('public.subscription_plans') is not null
          and to_regclass('public.provider_subscriptions') is not null
          and to_regprocedure('public.subscription_state(uuid)') is not null
          and exists (select 1 from pg_trigger where tgname = 'providers_guard_registered_at')
          and to_regprocedure('public.parceiro_joined_at(uuid)') is not null
          and to_regclass('public.providers_owner_created_at_idx') is not null
          and to_regprocedure('public.subscription_page(text, timestamp with time zone, uuid, integer)') is not null
          and (select count(*) from pg_trigger where not tgisinternal
                  and tgname in ('providers_owner_audit', 'providers_audit_delete')) = 2),
  -- The dating rule, the hand-dated flag, the free days and the quote
  -- window, down to the column default that reads it (slice 43c). The
  -- re-dating of open lines runs once, inside the migration.
  ('0071', to_regprocedure('public.project_due_date(date, integer, integer, date)') is not null
           and to_regprocedure('public.next_free_days(uuid[], date, integer)') is not null
           and to_regprocedure('public.quote_request_days()') is not null
           and exists (select 1 from information_schema.columns where table_schema = 'public'
                        and table_name = 'project_items' and column_name = 'due_date_by_hand')
           and exists (select 1 from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
                        where d.adrelid = 'public.quote_requests'::regclass and a.attname = 'expires_at'
                          and pg_get_expr(d.adbin, d.adrelid) like '%quote_request_days%')),
  -- The one function the trust block of the profile reads (slice 75).
  ('0073', to_regprocedure('public.provider_trust_facts(uuid)') is not null),
  -- The photograph colour column and the check that keeps it a
  -- #rrggbb, validated (slice 79). Apply BEFORE the slice-79 deploy.
  ('0076', exists (select 1 from col where t = 'media' and c = 'dominant_colour')
           and exists (select 1 from pg_constraint where conname = 'media_dominant_colour_hex'
                        and conrelid = 'public.media'::regclass and convalidated)),
  -- Every part (slice 59a): the five terms on services, both tables, the
  -- switch row (and so its widened key check), the helper and the guard
  -- that read it, the caps on both tables, and the audit of the terms.
  -- Also the fixes of the review: the lock saving a week takes before its
  -- DELETE, and the time-off cap counted only when a row joins those to
  -- come (an earlier draft of 0077 lacks both).
  ('0077', (select count(*) from col where t = 'services'
              and c in ('duration_minutes', 'buffer_minutes', 'notice_minutes', 'slot_step_minutes', 'service_place')) = 5
           and to_regclass('public.provider_working_hours') is not null
           and to_regclass('public.provider_time_off') is not null
           and exists (select 1 from platform_switches where key = 'home_visits_open')
           and to_regprocedure('public.home_visits_open()') is not null
           and exists (select 1 from pg_trigger where tgname = 'services_guard_home_visits')
           and exists (select 1 from pg_trigger where tgname = 'provider_working_hours_guard')
           and exists (select 1 from pg_trigger where tgname = 'provider_time_off_guard')
           and to_regprocedure('public.provider_working_hours_lock(uuid)') is not null
           and coalesce(pg_get_functiondef(to_regprocedure('public.provider_time_off_guard()'))
                        like '%old.ends_at <= now()%', false)
           and exists (select 1 from pg_constraint where conname = 'provider_working_hours_no_overlap')
           and exists (select 1 from pg_trigger t where t.tgname = 'services_audit'
                        and t.tgrelid = 'public.services'::regclass
                        and encode(t.tgargs, 'escape') like '%duration_minutes%')),
  -- Every part (slice 59b): the two shape columns on bookings, the request
  -- trigger and its definer helper, the one pool count both the capacity
  -- trigger and the answer to visitors use (and the trigger calling it), the
  -- expiry cap at the start, and the three public functions. The gate
  -- of the review too: both writer helpers ask appointment_rules_readable, so an
  -- earlier draft of 0078 reads EM FALTA.
  ('0078', (select count(*) from col where t = 'bookings' and c in ('appointment', 'buffer_minutes')) = 2
           and exists (select 1 from pg_trigger where tgname = 'bookings_01_guard_appointment_request')
           and to_regprocedure('public.appointment_rules_readable(uuid, boolean)') is not null
           and coalesce(pg_get_functiondef(to_regprocedure('public.appointment_refusal(uuid, timestamp with time zone, timestamp with time zone)'))
                        like '%appointment_rules_readable%', false)
           and coalesce(pg_get_functiondef(to_regprocedure('public.booking_appointment_terms(uuid, uuid)'))
                        like '%appointment_rules_readable%', false)
           and to_regprocedure('public.capacity_pool_count(uuid, uuid, timestamp with time zone, timestamp with time zone, uuid)') is not null
           and coalesce(pg_get_functiondef(to_regprocedure('public.bookings_enforce_concurrency()'))
                        like '%capacity_pool_count%', false)
           and coalesce(pg_get_functiondef(to_regprocedure('public.bookings_guard_transition()'))
                        like '%new.appointment%', false)
           and to_regprocedure('public.service_is_free(uuid, timestamp with time zone)') is not null
           and to_regprocedure('public.service_free_slots(uuid, date)') is not null
           and to_regprocedure('public.service_free_days(uuid, date, integer)') is not null),
  -- Every part (slice 59c): the table with RLS, its guard, the request
  -- trigger that refuses home services only while the switch is off (an
  -- earlier draft refused them always), the address rule at commit, the
  -- read for the parceiro, the purge with its retention, and the erasure on
  -- account deletion. With the caller check and profile lock of the review (an
  -- earlier draft had neither).
  ('0079', to_regclass('public.booking_addresses') is not null
           and coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.booking_addresses')), false)
           and exists (select 1 from pg_trigger where tgname = 'booking_addresses_guard')
           and exists (select 1 from pg_trigger where tgname = 'booking_addresses_00_caller')
           and coalesce(pg_get_functiondef(to_regprocedure('public.booking_addresses_guard()'))
                        like '%for share%', false)
           and exists (select 1 from pg_trigger where tgname = 'bookings_address_required' and tgdeferrable and tginitdeferred)
           and coalesce(pg_get_functiondef(to_regprocedure('public.bookings_guard_appointment_request()'))
                        like '%home_visits_open()%', false)
           and to_regprocedure('public.booking_service_address(uuid)') is not null
           and to_regprocedure('public.purge_booking_addresses()') is not null
           and to_regprocedure('public.booking_address_retention()') is not null
           and exists (select 1 from pg_trigger where tgname = 'profiles_erase_booking_addresses')),
  -- Every part (slice 59d): the three default columns on categories, the
  -- reference to price_units, the inherited answer, and the audit of the
  -- defaults.
  ('0080', (select count(*) from col where t = 'categories'
              and c in ('default_service_place', 'default_duration_minutes', 'default_price_unit')) = 3
           and exists (select 1 from pg_constraint where conname = 'categories_default_price_unit_fkey')
           and to_regprocedure('public.category_offering_defaults(uuid)') is not null
           and exists (select 1 from pg_trigger t where t.tgname = 'categories_audit'
                        and t.tgrelid = 'public.categories'::regclass
                        and encode(t.tgargs, 'escape') like '%default_price_unit%')),
  -- Every part of the security pass (slice e11): the new-listing guard,
  -- the block, prefix and rate rules, the review and offer policies, the
  -- help-request and event writes taken from visitors, the suspended-
  -- account policies, the aal2 flag, and pg_temp last on every definer
  -- function. Apply only AFTER the slice e11 deploy.
  ('0081', exists (select 1 from pg_trigger where tgname = 'providers_00_guard_admin_columns')
           and exists (select 1 from pg_constraint where conname = 'bookings_block_has_no_client')
           and exists (select 1 from pg_constraint where conname = 'payment_documents_key_in_booking_prefix')
           and exists (select 1 from pg_constraint where conname = 'provider_documents_key_in_provider_prefix')
           and exists (select 1 from pg_trigger where tgname = 'quote_requests_rate_limit')
           and exists (select 1 from pg_trigger where tgname = 'legal_acceptances_set_accepted_at')
           and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'reviews'
                                                   and policyname = 'reviews_author_insert'
                                                   and with_check ilike '%booking_reviewable%')
           and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'quote_offers'
                                                   and policyname = 'quote_offers_supplier_insert'
                                                   and with_check ilike '%submitted%')
           and not exists (select 1 from pg_policies where schemaname = 'public' and policyname in
                             ('support_requests_insert', 'events_public_insert'))
           and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'events'
                                                   and policyname = 'events_own_booking_request'
                                                   and with_check ilike '%booking_request_event_ok%')
           and to_regclass('public.events_one_booking_request') is not null
           and not has_column_privilege('authenticated', 'public.events', 'created_at', 'INSERT')
           and not has_column_privilege('anon', 'public.newsletter_subscribers', 'confirm_token', 'INSERT')
           and exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'bookings_active_account_insert')
           and exists (select 1 from col where t = 'platform_settings' and c = 'admin_requires_aal2')
           and not exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
                            where s.nspname = 'public' and p.prosecdef
                              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c
                                               where c ~ '^search_path=.*pg_temp'))),
  -- Reports are decided only through resolve_report(): the direct-write
  -- policy is gone and session roles hold no UPDATE or DELETE on reports
  -- (follow-up to slice 58c). Apply only AFTER the slice-58c deploy.
  ('0082', not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'reports'
                                                  and policyname = 'reports_admin_write')
           and not has_table_privilege('authenticated', 'public.reports', 'update')
           and not has_table_privilege('authenticated', 'public.reports', 'delete')
           and not has_table_privilege('anon', 'public.reports', 'update')
           and not has_table_privilege('anon', 'public.reports', 'delete')),
  -- The bounded nearest free days of a search that found nothing only
  -- because of the date (slice 78), with pg_temp in its search_path and
  -- callable by visitors.
  ('0083', exists (select 1 from pg_proc
                    where oid = to_regprocedure('public.nearest_free_days(uuid[], date)')
                      and prosecdef
                      and array_to_string(proconfig, ',') like '%pg_temp%')
           and has_function_privilege('anon', 'public.nearest_free_days(uuid[], date)', 'execute')),
  -- How many people opened the page of a parceiro and how many asked (slice 92),
  -- for the owner or an administrator: signed-in callers only. The oid form
  -- answers null, not an error, while the function does not exist.
  ('0084', exists (select 1 from pg_proc
                    where oid = to_regprocedure('public.provider_attention(uuid, integer)')
                      and prosecdef
                      and array_to_string(proconfig, ',') like '%pg_temp%')
           and coalesce(has_function_privilege('authenticated',
                          to_regprocedure('public.provider_attention(uuid, integer)'), 'execute'), false)
           and not coalesce(has_function_privilege('anon',
                          to_regprocedure('public.provider_attention(uuid, integer)'), 'execute'), false))
) as m(n, ok) order by n;
SQL
)" || exit 2

echo "$STATUS"
FIRST="$(echo "$STATUS" | awk '/EM FALTA/ { print $1; exit }')"

# 0059 reads AND deletes Supabase's auth.sessions. It refuses to apply
# without both privileges; say so before anyone tries.
if echo "$STATUS" | grep -q '^0059  EM FALTA'; then
  PRIV="$(psql "$URL" -Atc "select to_regclass('auth.sessions') is not null
                                and has_table_privilege(current_user, 'auth.sessions', 'SELECT')
                                and has_table_privilege(current_user, 'auth.sessions', 'DELETE')" 2>/dev/null)"
  echo
  if [ "$PRIV" = "t" ]; then
    echo "0059: este utilizador pode ler e apagar auth.sessions, como a migração exige."
  else
    echo "⚠ 0059: este utilizador NÃO pode ler e apagar auth.sessions. A migração recusa-se a"
    echo "  aplicar assim. Use a ligação do utilizador postgres, ou envie esta mensagem para análise."
  fi
fi
# 0060 reads Supabase's auth.users.last_sign_in_at, and refuses to apply
# without that privilege.
if echo "$STATUS" | grep -q '^0060  EM FALTA'; then
  PRIV="$(psql "$URL" -Atc "select to_regclass('auth.users') is not null
                                and has_column_privilege(current_user, 'auth.users', 'last_sign_in_at', 'SELECT')" 2>/dev/null)"
  echo
  if [ "$PRIV" = "t" ]; then
    echo "0060: este utilizador pode ler auth.users.last_sign_in_at, como a migração exige."
  else
    echo "⚠ 0060: este utilizador NÃO pode ler auth.users.last_sign_in_at. A migração recusa-se a"
    echo "  aplicar assim. Use a ligação do utilizador postgres, ou envie esta mensagem para análise."
  fi
fi
# 0063 puts back any profiles.email a user rewrote (it must be the address
# they sign in with, since the admin queue names a reporter by it). Count
# them first, read-only, so whoever applies it knows what will change.
if echo "$STATUS" | grep -q '^0063  EM FALTA'; then
  DRIFT="$(psql "$URL" -Atc "select count(*) from public.profiles p join auth.users u on u.id = p.id
                               where u.email is not null and p.email is distinct from u.email" 2>/dev/null)"
  # 0063 restores in two steps, so two drifted profiles holding each
  # other's address are fine. What still stops it: a drifted profile whose
  # sign-in address is held by a profile 0063 does not touch, or shared
  # with another drifted profile. 0063 then rolls back, changing nothing.
  COLLIDE="$(psql "$URL" -Atc "with drift as (
                                 select p.id, u.email::citext as target from public.profiles p
                                   join auth.users u on u.id = p.id
                                  where u.email is not null and p.email is distinct from u.email)
                               select count(*) from drift d
                                where exists (select 1 from public.profiles q
                                               where q.email = d.target and q.id <> d.id
                                                 and q.id not in (select id from drift))
                                   or exists (select 1 from drift e where e.target = d.target and e.id <> d.id)" 2>/dev/null)"
  echo
  if [ "$DRIFT" = "0" ]; then
    echo "0063: todos os emails de perfil coincidem com o email de entrada; a migração não altera nenhum."
  else
    echo "⚠ 0063: ${DRIFT:-?} perfil(is) têm um email diferente do email de entrada. A migração repõe o email"
    echo "  de entrada nesses perfis. Se quiser saber quais antes, pergunte a quem gere a base de dados."
  fi
  if [ "$COLLIDE" != "0" ]; then
    echo "⚠ 0063: ${COLLIDE:-?} desses perfis não pode(m) receber o email de entrada, porque outro perfil o tem."
    echo "  A migração recusar-se-ia a aplicar (sem alterar nada). Não aplique; envie esta mensagem para análise."
  fi
fi
# 0065 sends every account but administrators to a one-time screen, and
# makes the database refuse their bookings, quotes, reviews, reports and
# business registration until they pass it. Count them, read-only, and
# say it must wait for the deploy.
if echo "$STATUS" | grep -q '^0065  EM FALTA'; then
  COUNTS="$(psql "$URL" -Atc "select count(*) || ' ' || count(*) filter (where not exists (
                                 select 1 from public.legal_acceptances a join public.legal_documents d on d.id = a.document_id
                                  where a.profile_id = p.id and d.kind = 'terms'))
                               from public.profiles p where p.role <> 'admin' and p.status = 'active'" 2>/dev/null)"
  echo
  echo "0065: ${COUNTS%% *} conta(s) activa(s) verão o ecrã «Antes de continuar» uma vez; ${COUNTS##* } dela(s)"
  echo "  sem os Termos aceites (criadas com Google). Aplique só DEPOIS do deploy do slice 41c:"
  echo "  antes dele, essas contas não conseguiriam reservar nem pedir orçamentos."
fi
# 0067 opens a help request (and emails the team) for every refund dispute
# already recorded, and the first daily run after the deploy deletes the
# newsletter rows unsubscribed more than 30 days ago. Count both first,
# read-only, so whoever applies it knows what will happen.
if echo "$STATUS" | grep -q '^0067  EM FALTA'; then
  DISPUTES="$(psql "$URL" -Atc "select count(*) from public.refund_attestations where client_response = 'disputed'" 2>/dev/null)"
  PURGE="$(psql "$URL" -Atc "select count(*) from public.newsletter_subscribers
                              where status = 'unsubscribed'
                                and coalesce(unsubscribed_at, updated_at) < now() - interval '30 days'" 2>/dev/null)"
  SUSPENDED="$(psql "$URL" -Atc "select count(*) from public.profiles where status = 'suspended'" 2>/dev/null)"
  echo
  echo "0067: ${DISPUTES:-?} disputa(s) de devolução já registada(s) recebe(m) agora um pedido de ajuda,"
  echo "  com prazo de 48 horas a contar da migração; a equipa recebe um email por cada uma."
  echo "0067: a primeira execução diária depois do deploy apaga ${PURGE:-?} subscrição(ões) da newsletter"
  echo "  canceladas há mais de 30 dias (com o seu registo de consentimento)."
  echo "0067: ${SUSPENDED:-?} conta(s) já suspensa(s) não recebe(m) email nenhum; recebem um ao serem reactivadas."
fi
# 0068: «Verificado» needs every required document. Nobody loses the
# badge when it is applied: parceiros verified (or suspended) without every
# required kind are put under grace, and keep it until an administrator
# applies the rule at /admin/documentos. Count them, read-only.
if echo "$STATUS" | grep -q '^0068  EM FALTA'; then
  COUNTS="$(psql "$URL" -Atc "select count(*) || ' ' || count(*) filter (where exists (
                                 select 1 from public.document_kinds k
                                  where k.is_active and (k.required_for = 'all' or k.required_for = p.supplier_type)
                                    and not exists (select 1 from public.provider_documents d
                                                     where d.provider_id = p.id and d.kind = k.slug
                                                       and d.status = 'accepted')))
                               from public.providers p
                              where p.verification_status in ('verified', 'suspended') and not p.is_demo" 2>/dev/null)"
  echo
  echo "0068: ${COUNTS##* } de ${COUNTS%% *} parceiro(s) verificado(s) ou suspenso(s) não têm todos os documentos"
  echo "  pedidos aceites. Ao aplicar, ficam em tolerância e mantêm «Verificado»; só o perdem quando"
  echo "  um administrador aplicar a regra em /admin/documentos. Aplique ANTES do deploy do slice 54a."
elif echo "$STATUS" | grep -q '^0068  aplicada'; then
  COUNTS="$(psql "$URL" -Atc "select count(*) filter (where documents_grace) || ' ' ||
                                     count(*) filter (where verification_status = 'verified'
                                                        and not documents_complete and not documents_grace)
                               from public.providers where not is_demo" 2>/dev/null)"
  echo
  echo "0068: ${COUNTS%% *} parceiro(s) em tolerância (mantêm «Verificado» sem todos os documentos);"
  echo "  ${COUNTS##* } verificado(s) sem o selo por falta de documentos."
fi
# 0069 raises one flag, at once, for every parceiro already over the
# threshold (2 cancellations of confirmed bookings, by the parceiro, in
# 90 days). Count them first, read-only.
if echo "$STATUS" | grep -q '^0069  EM FALTA'; then
  FLAGS="$(psql "$URL" -Atc "select count(*) from (
      select b.provider_id from public.booking_events e
        join public.bookings b on b.id = e.booking_id
        join public.providers p on p.id = b.provider_id
       where b.client_id is not null and e.from_status = 'confirmed' and e.to_status = 'cancelled_provider'
         and e.actor_id = p.owner_id and e.created_at > now() - interval '90 days'
       group by b.provider_id having count(*) >= 2) x" 2>/dev/null)"
  echo
  echo "0069: ${FLAGS:-?} parceiro(s) com 2 ou mais cancelamentos de reservas confirmadas nos últimos 90 dias"
  echo "  aparece(m) logo em Cancelamentos, na consola, para revisão. Não há email nem penalização."
  # From 0069 a parceiro cannot mark a booking 'no_show' before it starts.
  # Earlier ones stay as they are; count them, read-only.
  EARLY="$(psql "$URL" -Atc "select count(*) from public.booking_events e
      join public.bookings b on b.id = e.booking_id
      join public.providers p on p.id = b.provider_id
     where e.to_status = 'no_show' and e.actor_id = p.owner_id and e.created_at < b.starts_at" 2>/dev/null)"
  echo "0069: ${EARLY:-?} reserva(s) marcada(s) «Cliente não compareceu» pelo parceiro antes da data;"
  echo "  ficam como estão (não contam como cancelamento). A partir da 0069 isso é recusado."
fi
# 0082 takes away the direct UPDATE of a report; from then on only
# resolve_report() (0066) decides one. Check, read-only, that it exists,
# and count the open reports the queue will still decide through it.
if echo "$STATUS" | grep -q '^0082  EM FALTA'; then
  READY="$(psql "$URL" -Atc "select (to_regprocedure('public.resolve_report(uuid, text, boolean, text)') is not null)::text
                                || ' ' || (select count(*) from public.reports where status in ('open', 'reviewing'))" 2>/dev/null)"
  echo
  if [ -z "$READY" ]; then
    echo "⚠ 0082: não foi possível verificar resolve_report() (a consulta falhou: ligação ou permissão)."
    echo "  Não aplique ainda; volte a correr este script."
  elif [ "${READY%% *}" = "true" ]; then
    echo "0082: resolve_report() existe; ${READY##* } denúncia(s) aberta(s) continuam a ser decididas por ela."
    echo "  Aplique só DEPOIS do deploy do slice 58c (a consola decide denúncias com resolve_report)."
  else
    echo "⚠ 0082: resolve_report() não existe (falta a 0066). Não aplique: sem ela, a consola"
    echo "  deixaria de poder decidir denúncias. Aplique a 0066 e faça o deploy primeiro."
  fi
fi
echo
if [ -z "$FIRST" ]; then
  echo "✓ Todas aplicadas."
  exit 0
fi
# A migration found after the first missing one means the database was
# changed by hand; applying in order would then fail. Stop and look.
#
# Except a migration that reached main after higher-numbered ones were
# already live (its slice was written first and merged later): 0076
# (slice 79) lands after 0081 and 0082, and 0077 to 0080 (slices 59a to
# 59d) after 0083. Missing one of these with later ones applied is
# expected; it is applied alone, like any other.
LATE=" 0076 0077 0078 0079 0080 "
if echo "$STATUS" | awk -v f="$FIRST" '$1 > f && /aplicada/ { found = 1 } END { exit !found }'; then
  case "$LATE" in
    *" $FIRST "*)
      echo "A $FIRST chegou depois de migrações com número maior, já aplicadas. É esperado:"
      echo "  aplique só a $FIRST (o comando está abaixo)." ;;
    *)
      echo "⚠ Há migrações aplicadas depois de $FIRST, que está em falta. Não aplique nada;"
      echo "  envie esta lista para análise."
      exit 3 ;;
  esac
fi
echo "A primeira em falta é $FIRST. Para aplicar só essa:"
echo "  ./scripts/apply-migrations-from.sh $FIRST $FIRST   (com o mesmo MIGRATION_DATABASE_URL)"
echo "Uma de cada vez: algumas (0052, 0055, 0058, 0065, 0081, 0082) só se aplicam depois de um deploy. Veja o PR da migração."
