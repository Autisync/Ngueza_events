# Slice 57b — templates for any goal

**Status:** done.
**Part of:** the marketplace pivot (`spec/pivot/plan.md` §3, slice 57,
second half). 57a renamed the planner to Projects; 57c adds the typed-goal
intake (rules, no AI) and its drafts.

**Changes for clients:**
- **Picking a template.** "Novo projecto" opens on templates grouped as
  Festas e eventos, Casa, Família and Listas. Beyond the events there are:
  - Renovar uma divisão;
  - Mudança de casa;
  - Regresso às aulas;
  - Lista de Natal;
  - Lista de desejos.
- **In the template's own words.** Each asks in its own terms ("Data da
  mudança", "Prazo", "Crianças"), and the Lista de Natal starts on 25
  December.
- **Questions.** A few Sim/Não questions add only what the project needs.
  Answering later adds what the new answers call for.
- **Never removed for you.** A line that no longer applies is flagged
  "Já não se aplica", not removed.
- **"Não preciso".** It keeps a suggested line out for good. "Afinal
  preciso" brings it back.
- **"Para quem".** Templates such as the Lista de Natal group the lines by
  person, each with its subtotal.
- **How each line is done.** Each line says whether it is booked on NGUEZA,
  bought ("em breve"), a task, or arranged outside NGUEZA. It can carry a
  quantity (one invitation per guest) and a tip.

## What changes (0056, additive)

**`project_types`**
- New columns: `parent_id`, `is_group`, `date_label`, `people_label`,
  `asks_for_whom`, `default_month`/`default_day` and `keywords`.
- A group holds templates. It never holds needs or projects: the guard
  `project_types_guard` and the insert policy enforce this.

**`project_type_questions`**
- Admin-written.
- Public while active.

**`project_answers`**
- The owner's only, with no administrator clause.
- An answer must be to a question of the project's own template.

**`project_type_needs`**
- New columns: `kind` (book, order, task, offline), `qty_milli_per_person`,
  `predecessor_id`, `tip` and `is_optional`.
- A need can hang on a question (`question_id` + `when_answer`), which must
  belong to its own template.
- A template holds at most 40 needs, so a project made from it always fits
  the 60-line cap.

**`project_items`**
- New columns: `need_id` (backfilled by template and name, oldest line
  first), `quantity` and `for_whom`.
- New status: `skipped`.
- At most one line per need (`project_items_need_once`).

**`project_type_lines()`**
- The one computation of a template's lines.
- Integer arithmetic only: estimate = budget × share in bigint, quantity
  rounded up from thousandths per person, deadline = date minus the lead
  time.
- `project_reconcile()` and the administrator's "Pré-visualizar" both use
  it, so they cannot differ.

**`project_reconcile()`**
- Adds the lines a project now calls for.
- Never adds a line twice, never one marked "Não preciso", and never an
  optional one ("ideia").
- Runs as the owner, so it does nothing for anyone else's project.
- It runs when a project is created, when answers are saved, and when the
  details are saved. An administrator's new need therefore reaches existing
  projects the next time their owner saves them; nothing is ever taken away.

**The old name-join bug is fixed.** Giving a dateless project its date used
to fill deadlines by matching line names, so a renamed line was missed. It
now matches by `need_id`.

**Admin (`/admin/modelos`)**
- Each template has its group, labels, fixed date, keywords and "para
  quem".
- Questions are edited in place.
- Each need has its kind, quantity, "only if" question, predecessor, tip and
  "idea" flag.
- **Pré-visualizar** is a GET form that runs the same computation and writes
  nothing.

**Seeds (`03_project_types.sql`)**
- 4 groups and 5 new templates, so 13 templates in all.
- The wedding's two questions (religious ceremony, guest transport) and the
  renovation's three (plumbing, wiring, flooring), with the renovation's
  steps in order.
- Re-runnable: updates fill only what is still empty.
- Needs that hang on a question carry no budget share, so a template's
  shares add up to 100 % whatever the answers.

## Rollout (a person, on live)

0056 is additive for the 57a build. The 57b seed is not: 57a would offer
its groups as templates (and fail on them) and copy its question-gated and
optional needs into new projects. So:

1. 57a is merged and deployed, and 0055 is applied.
2. Apply **0056** just before merging:
   `./scripts/apply-migrations-from.sh 0056 0056`.
3. Merge. Vercel deploys 57b.
4. Load the seed:
   `psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction -f seed/reference/03_project_types.sql`.

`tests/migration-0056.sh` (run by `db:test`) rehearses this on a database
with projects.

Once 0056 is in, a rollback to 57a shows "Não preciso" lines as ordinary
ones (`docs/runbooks.md`). Roll forward instead.

## Review

**First round.** Three reviewers (database, the computation, app and
rollout), with a skeptic on each finding. They confirmed 17 findings, which
come down to 9 problems:
- **Old projects.** Lines that owners deleted or renamed before 57b would
  have come back on the first save.
- **The rollout window.** The 57a build would double lines and offer the
  new groups.
- **The cap.** Reconcile at 60 lines would fail the person's own save.
- **Quantities** were unbounded.
- **"Previsto"** counted "Não preciso" lines.
- **Impossible fixed dates** (31-04) were accepted.
- **Groups** could hold projects.
- **A fresh database** gave every event need the kind 'task'.
- **Admin errors** blamed the name.

**Second round.** A check of each fix, with skeptics, confirmed 15 more.
The main ones:
- Adopting lines by name could turn a person's own line into a template
  line.
- "Não preciso" plus unlinking could grow a project without end.
- "Afinal preciso" at 60 lines failed silently.
- Huge budgets overflowed.
- The schema dump was stale.

**Where it ended.** All fixed and tested in
`tests/sql/15_project_templates.sql` §4, `tests/migration-0056.sh` and the
unit suite:
- **A baseline per project** (`needs_seen_at`). A project made by an older
  build takes only the needs created after it, so its owner's removals and
  renames stay. The column's default, now(), covers any project made by
  a build that does not know it: 57a during the rollout, or after a
  rollback. 57b passes null, since its "Não preciso" lines record
  removals. Lines are never adopted by name. Instead, a date given later
  fills a line with no need from the need of the same name, as before.
- **The cap.**
  - Reconcile adds only what fits, under the cap's lock, so it never
    fails a save.
  - 60 lines to work on; "Não preciso" lines do not count, and bringing
    one back needs a place, with a message when there is none.
  - At most 100 rows in all.
  - Only a template line can be skipped, and a line's need must be of its
    project's template.
  - The edit form offers "Não preciso" only on template lines.
- **Bounds.**
  - At most 1000 per person.
  - A line's quantity is capped at 100 000 in the one computation, so the
    preview and reconcile agree.
  - Estimates are computed without overflowing bigint, and a number past
    bigint is bad data, not a crash.
  - The preview takes 1 to 100 000 people and never errors.
- **"Previsto"** leaves out "Não preciso" lines, on the project page, on
  /conta and in the list. "Gasto" keeps them, since money spent was spent.
- **Fixed dates** must exist; 29-02 falls on 28-02 in other years.
- **Groups.** A project keeps its template. A template with projects
  cannot become a group, whoever asks (`project_type_in_use()` answers an
  administrator, who cannot read projects). Accepted: an administrator
  turning a template into a group in the same instant a client creates its
  first project.
- **A fresh database** gets kind 'book' for needs with a category, as live
  does.
- **The admin** names the rule that refused a save.

**Third round.** A check of the second round confirmed 4 more, all fixed:
- **Rollback safety.** A rollback after a migration that dropped the
  default would have doubled lines. 0057 is gone and the default stays.
- **Retired needs.** The 40-need cap counted retired needs, and the
  advice was to reuse one, which relabelled existing lines. The cap now
  counts active needs only.
- **A deadlock.** Saving details while adding a line could deadlock;
  `updatePlan` now locks the project `for no key update`.
- **A misleading message.** An amount past bigint showed the booking
  error; it now says to check the data.

**Fourth round.** A last check confirmed 3 more, all fixed:
- **Retire-and-replace.** Counting only active needs let an administrator
  who retires and replaces needs fill a project's 100 rows with "Não
  preciso" lines the owner cannot delete. Those lines of needs no longer
  offered no longer count (`project_items_rows`).
- **Two races.** Two needs added at once could pass the 40 cap; the
  template is locked first. A template could become a group while a
  client created its first project; both now take the template's advisory
  lock, and the client side re-reads the template after it
  (`projects_template_open`). Both orders were tried with two sessions.

**By hand at 390 px** (seeded database, mock sign-in), which found and
fixed:
- The template picker underlined every word and showed a radio on what is
  a link.
- Its preview listed a need that waits on a question.
- A fresh database's event templates asked no date and no guests (the
  labels, like the kind, are now in the seed).
- A redirect that changed only the #anchor left the project page showing
  the old state ("Marcar como tratado"). This predates 57b; the planner's
  actions now revalidate `/conta`.
- "Plano" remained in a few places, and "Afinal preciso" was red, the
  danger colour.
Checked:
- The picker, the wedding's questions (Sim adds the ceremony, Não flags
  it "Já não se aplica"), "Não preciso" taking its estimate out of
  "Previsto", and "Afinal preciso".
- The Lista de Natal on 25 Dez, grouped by person with subtotals.
- /admin/modelos, and its preview with an impossible date and a 23-digit
  budget.
- No horizontal scroll on any of them.

## Not in this slice

- **57c:** the typed goal read by rules ("quero remodelar a cozinha até
  Março com 1.500.000 Kz"), its drafts (`?rascunho=`), and `?exemplo=`.
- **Slice 58:** matching options to lines, "Próximo passo", quote handoff.
- **Slice 67:** product lines bought together, synonyms, and the "Ideias"
  panel with "Adicionar". Today the ideas appear only in the preview.

## Acceptance

- [x] Templates in groups; a group takes no project and holds no needs (`tests/sql/15_project_templates.sql`).
- [x] Questions switch needs on; answering later adds only what the answers call for; a line that no longer applies is flagged, never deleted.
- [x] Reconcile adds each need once, never a skipped or optional one, and runs as the owner only; answers are the owner's only.
- [x] Quantities per person and estimates are integer arithmetic; the preview gives the same lines as a created project.
- [x] "Não preciso" keeps a template line out for good; a line the person added is deleted.
- [x] Deadlines follow the need, not the line's name (the 0046-era bug).
- [x] "Para quem" groups lines by person with subtotals.
- [x] Projects made by older builds (before 0056, or by 57a during the rollout) never get back a line their owner removed or renamed (`tests/migration-0056.sh`).
- [x] Reconcile never fails a save on the 60-line cap; "Não preciso" lines do not count toward it, nor toward "Previsto"; a project holds at most 100 rows.
- [x] Gates pass: typecheck, lint (0 errors), unit 186, integration 351, `db:test`; `spec/schema.sql` in sync.
- [x] Screens checked by hand at 390 px against a seeded database (no end-to-end suite yet).
