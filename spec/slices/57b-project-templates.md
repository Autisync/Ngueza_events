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

Between steps 2 and 3, a project the 57a build creates has lines with no
need. Reconcile adopts them by name, so they are not doubled. A template
line deleted in those minutes may come back on the next save.

Once 0056 is in, a rollback to 57a shows "Não preciso" lines as ordinary
ones (`docs/runbooks.md`). Roll forward instead.

## Review

Three reviewers (database, the computation, app and rollout), with a
skeptic on each finding. They confirmed 17 findings, which come down to 9
problems. All are fixed and tested in `tests/sql/15_project_templates.sql`
§4 and the unit suite:
- **Old projects.** Lines that owners deleted or renamed before 0056 would
  have come back on the first save. Projects made before 0056 now carry a
  baseline (`needs_seen_at`) and take only needs created since.
- **The rollout window.** Lines the 57a build made after 0056 have no need.
  Reconcile adopts them by name instead of doubling them, and the seed
  loads after the deploy.
- **The cap.** Reconcile at 60 lines would fail the person's own save. It
  now adds only what fits, under the cap's lock. "Não preciso" lines no
  longer count toward the 60; bringing one back needs a place. Only a
  template line can be skipped, so skipped lines stay bounded.
- **Quantities.** At most 1000 per person, and a line's quantity is capped
  at 100 000 in the one computation, so the preview and reconcile agree.
  The preview takes 1 to 100 000 people, like the client's form.
- **"Previsto"** leaves out "Não preciso" lines, on the project page, on
  /conta and in the list. "Gasto" keeps them, since money spent was spent.
- **Fixed dates** must exist (no 31-04); 29-02 falls on 28-02 in other
  years.
- **Groups.** A project keeps its template, and a template with projects
  cannot become a group. `project_type_in_use()` answers this for an
  administrator, who cannot read projects.
- **A fresh database** gets kind 'book' for needs with a category, as live
  does.
- **The admin** names the rule that refused a save (40 needs, another
  template's question, and the others) instead of "check the name".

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
- [x] Projects made before 0056 never get back a line their owner removed or renamed; lines made without a need are adopted, not doubled.
- [x] Reconcile never fails a save on the 60-line cap; "Não preciso" lines do not count toward it, nor toward "Previsto".
- [x] Gates pass: typecheck, lint (0 errors), unit 186, integration 351, `db:test`; `spec/schema.sql` in sync.
