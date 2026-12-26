# Slice 58d — reports are decided only through resolve_report() (0082)

A follow-up to slice 58c (Rollout, step 4). Database only; no screen
changes.

## Why

0011 gave `reports` the policy `reports_admin_write` (`for update using
(is_admin())`): an administrator could rewrite any column of any report
with a plain UPDATE, skipping the choice to hide or keep, the hide record
and the owner's notification that `resolve_report()` (0066) enforces. It
stayed only for the build deployed while 0066 was applied. That build is
gone, so the wider door goes too.

## Every path that changes a report

Checked by grep over `app/` and `lib/` (no `update reports`, `delete from
reports` or `.from('reports')` anywhere) and by the integration tests:

| Path | Code | Database door |
|---|---|---|
| Uphold / dismiss (`/admin/denuncias`) | `doResolveReport` → `decideReport` (lib/moderation.ts) | `resolve_report()`, SECURITY DEFINER |
| Hide content (uphold with «Esconder») | the same call, `hide = true` | `resolve_report()` → `hide_content()`, both SECURITY DEFINER; writes `content_hides`, not `reports` beyond the decision |
| Restore (`/admin/denuncias/escondidos`) | `doRestoreContent` → `restoreContent` | `restore_content()`, SECURITY DEFINER; writes `content_hides` only |
| An account reports | `fileAccountReport` (lib/reports.ts) | `file_report()`, SECURITY DEFINER |
| A visitor confirms by email | `confirmVisitorReport`, as service_role | `confirm_report()`, SECURITY DEFINER |
| Daily retention | `purgeReportData`, as service_role | `purge_report_data()`, SECURITY DEFINER |

The admin queue and counts only read (`reports_admin_read` stays). No
session path locks a report row (`FOR UPDATE`/`FOR SHARE`), which would
need UPDATE. No table forces RLS, so the definer functions, owned by the
migration role, need no policy.

## What 0082 does

- `drop policy if exists reports_admin_write on reports`;
- `revoke update, delete on reports from anon, authenticated`: Supabase's
  platform defaults gave authenticated both (0062 kept them for every
  table). With no UPDATE or DELETE policy left they let no row through;
  revoking them makes a direct write fail with 42501 instead of silently
  changing nothing. service_role and the owner keep everything.

Idempotent. Reversible by a new migration re-creating the policy and the
grant.

## Acceptance

- [ ] `reports` has no UPDATE, DELETE or ALL policy; `reports_admin_read`
      stays.
- [ ] anon and authenticated hold no UPDATE or DELETE on `reports`;
      service_role holds both.
- [ ] An administrator's direct UPDATE, DELETE or row lock on a report is
      refused (42501) and changes nothing.
- [ ] As an administrator, `resolve_report()` dismisses, keeps and hides,
      and `restore_content()` restores; a decided report answers
      `already_decided`.
- [ ] A client still files and reads their own reports; the supplier and a
      visitor read none; nobody but an administrator decides one.
- [ ] `confirm_report()` and `purge_report_data()` still work as
      service_role.
- [ ] `tests/migration-0082.sh`: every report path of the deployed build
      answers the same before and after 0082; the old direct UPDATE is
      refused after it; 0082 applies twice.
- [ ] `scripts/live-migration-status.sh` reads `0082 aplicada` only with
      the policy gone and the grants revoked, and checks read-only that
      `resolve_report()` exists before 0082 is applied.

Tests: `tests/sql/82_reports_admin_write.sql`, `tests/migration-0082.sh`;
`tests/sql/21_reports.sql` now resolves through `resolve_report()` where
it used the direct UPDATE.

## Rollout

1. `./scripts/live-migration-status.sh` shows 0066 `aplicada` and the
   0082 check says `resolve_report()` exists.
2. The deployed build is from main after slice 58c (it decides reports
   with `resolve_report()`). No deploy is needed for 0082 itself.
3. `./scripts/apply-migrations-from.sh 0082 0082`; the status then shows
   `0082  aplicada`.
4. In `/admin/denuncias`, decide one report (dismiss) and see it leave
   the queue.
