# Slice 57a — the planner becomes Projects (rename)

**Status:** done.
**Part of:** the marketplace pivot (`spec/pivot/plan.md`, slice 57, first
half). 57b adds the new parts: templates with questions, need kinds,
reconcile, "Para quem", the rules intake and about 15 templates.
**Changes for clients:**
- "Os meus eventos" is now **"Os meus projectos"**, at `/conta/projectos`.
- Every old address redirects permanently: `/conta/eventos`, its pages, and
  `/admin/tipos-de-evento`, which becomes `/admin/modelos`.
- Plans, their lines, budgets and bookings are kept as they are.

## Why a separate slice

The plan renames the planner's tables rather than adding new ones (plan
§2), so that existing plans are kept. A rename is the riskiest kind of
change on a live database: the code serving at the moment a person applies
it still uses the old names. Doing it alone, with no new behaviour, keeps
that risk visible and testable.

## What changes

**0054: rename, data kept.**

| Was | Is |
|---|---|
| `event_types` | `project_types` |
| `event_type_needs` | `project_type_needs` |
| `event_plans` | `projects` |
| `event_plan_items` | `project_items` |
| `event_type_id`, `plan_id`, `event_date`, `guest_count` | `project_type_id`, `project_id`, `target_date`, `people_count` |

- **Old names renamed too.** Every constraint, index, trigger, policy and
  function carrying an old name is renamed.
- **Guards rewritten.** The three guard functions are rewritten, because
  their bodies were text naming the old tables. They keep the same rules: a
  project keeps its owner, a line its project, at most 30 active projects
  and 60 lines, and only the owner's own bookings linked.
- **New refusal labels.** The labels become `projects_limit`,
  `project_items_limit` and `project_items_own_booking`.

**0054: the old names stay, for one release, as views.**
- They cover the build serving while 0054 is applied.
- `security_invoker`, so the caller's row-level security applies. This is
  asserted in the migration: a plain view would show every client's plans
  to anyone signed in.
- Single-table and column-for-column, so they are automatically updatable,
  with the same grants as before.
- That build was made view-safe in #71 (slice 56). Its two queries now name
  every grouped column, because a view has no primary key to group by. Its
  error mapping accepts the new cap names.

**0055 drops the views**, after the slice-57 build is deployed.

**The app.**
- `lib/projects.ts` and `lib/project-math.ts` replace the old modules.
- The routes are `/conta/projectos` and `/admin/modelos`, with 308 redirects
  from the old addresses (`lib/redirects.ts`, which keeps the query string).
- The copy says "projecto" throughout the planner screens.

**Seeds.** The planner seed is now `seed/reference/03_project_types.sql`.
It loads after the verticals, so templates of other verticals (57b) find
their categories.

**CI.**
- A check forbids the old table names in app, lib, seed, tests and scripts.
  Migrations keep the history.
- A check forbids "projeto", following the owner's pre-AO90 choice.

**Status script.** It recognises 0046 under either name, so a renamed
database never reads as "0046 missing", which would invite re-running it.
It also knows 0054 and 0055.

## Tests

- **`tests/sql/08_projects.sql`.** The planner's SQL suite, with names
  substituted and every assertion unchanged. All pass, which proves the
  rewritten guards still enforce the caps and ownership. Added: no
  relation, constraint, trigger, policy or function keeps an old name.
- **`tests/migration-0054.sh`**, run by `db:test`. It builds a database to
  0053, writes plans the way the current build does, applies 0054, and
  checks:
  - every plan and line is kept, with the same ids, owners, dates and sizes;
  - through the old names, the current build reads, creates (owner
    defaulted) and edits as the owner;
  - another client sees nothing;
  - a visitor is refused;
  - 0055 removes the old names.
- **Integration and unit suites** are renamed with assertions unchanged.
  `tests/unit/redirects.test.ts` is new.

## Rollout (a person, on live): expand, deploy, contract

Apply one migration at a time, with both bounds, so a range never reaches
0055 early: `apply-migrations-from.sh NNNN NNNN`.

1. #71 (slice 56) is merged and deployed. It carries the view-safe planner
   queries. 0054 refuses to run without 0053, which ships with it.
2. Apply **0054** before merging this PR:
   `./scripts/apply-migrations-from.sh 0054 0054`. The serving build keeps
   working through the views. 0054 takes its four locks at once and gives
   up after 5 s rather than stall the site; if it does, run it again.
3. Merge. Vercel deploys.
4. Apply **0055**: `./scripts/apply-migrations-from.sh 0055 0055`.
5. Load the renamed seed only if it is needed. Live already has the 8
   types, and `on conflict do nothing` leaves them.

Once 0054 is in, roll Vercel back only to slice 56 or later: older builds
fail on the views. After 0055, roll back only to slice 57 or later. Roll
forward instead (`docs/runbooks.md`).

## Review

Two reviewers (migration on live, app and redirects), with a skeptic on
each finding. They confirmed five findings (two the same), all fixed:
- **CI.** The new old-names check tripped on the rename rehearsal, which
  must use the old names. It is now excluded, so the job's later checks
  run again.
- **Bounded commands.** The status script suggested an unbounded apply
  command, which would have run 0055 straight after 0054. It now suggests
  one migration at a time.
- **0054 needs 0053.** 0054 now refuses to run unless 0053 is in, and the
  runbook says which builds a rollback may go to.
- **Locks.** 0054 takes its locks together, in the serving build's order,
  with a 5 s limit.

## Acceptance

- [x] The four tables, their columns and every named object are renamed; no old name remains in the catalogue (`tests/sql/08_projects.sql`).
- [x] Every plan and line survives the rename with the same ids, owners and values (`tests/migration-0054.sh`).
- [x] The build serving during the rollout keeps working through security-invoker views, as owner only; visitors and other clients see nothing.
- [x] The planner's existing SQL, integration and unit assertions pass unchanged under the new names.
- [x] `/conta/projectos` and `/admin/modelos` serve the planner; old addresses redirect permanently, query kept.
- [x] CI refuses the old table names in code and the spelling "projeto".
- [x] Gates pass: typecheck, lint (0 errors), unit 182, integration 346, `db:test`; `spec/schema.sql` in sync.
