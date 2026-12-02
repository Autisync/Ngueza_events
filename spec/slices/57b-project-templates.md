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

0056 is additive. Apply it after 0054, before or after the 57a deploy
(`./scripts/apply-migrations-from.sh 0056 0056`). Then load the seed
(`psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction -f
seed/reference/03_project_types.sql`), and merge.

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
- [x] Gates pass: typecheck, lint (0 errors), unit 184, integration 351, `db:test`; `spec/schema.sql` in sync.
