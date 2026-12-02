-- =====================================================================
-- 0055 — the planner's old names go (slice 57a, contract)
--
-- Apply AFTER the slice-57 build is deployed. 0054 renamed the planner to
-- Projects and left views under the old names for the build that was
-- still serving; nothing reads them now.
--
-- Once this is in, a Vercel rollback to a build from before slice 57
-- breaks the planner and every client's /conta (docs/runbooks.md): roll
-- forward instead.
-- =====================================================================

drop view event_plan_items, event_plans, event_type_needs, event_types;
