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
