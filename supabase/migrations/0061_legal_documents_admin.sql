-- =====================================================================
-- 0061 — legal documents written and published by administrators
--        (slice 41b)
--
-- Apply BEFORE the slice-41b build is deployed. The build before it
-- never reads the new columns and inserts nothing into legal_documents;
-- recordAcceptance() keeps working unchanged. The 41b build reads title
-- and body, so it needs this first.
--
-- The texts are written by people (CLAUDE.md: never automate legal
-- text). This is the machinery that holds them:
--
--   * legal_documents rows become published versions WITH their text:
--     title, body (a small Markdown subset rendered on the server by
--     lib/legal-markdown.ts) and who published. Six kinds, up from three.
--     The 'provisorio-2026-11' rows from 0042 have no text and stay valid:
--     a page whose version in force has no body says it is being prepared.
--   * The table is insert-only for every application role, the service
--     role included. A published version is what people accepted; nothing
--     may rewrite or remove it. Only migrations (the table owner) can.
--   * Who published is not public: visitors and users read every column
--     but published_by. Administrators find the publisher in audit_log.
--   * Two versions of one kind never share an effective instant, so
--     "the version in force" is never a coin toss. A version, scheduled
--     or not, cannot be withdrawn; only a later one replaces it.
--   * legal_drafts: one working draft per kind, written by administrators
--     whose session passed a second factor (aal2), the same factor
--     publishing needs. Every change to a draft's text is in audit_log.
--   * publish_legal_document(): the only way a version is published. It
--     requires an administrator with an aal2 session and the fingerprint
--     of the draft the administrator reviewed: a draft changed since the
--     review is refused, not published. It refuses an empty draft, one
--     still carrying a placeholder such as [DENOMINAÇÃO SOCIAL], a date
--     in the past or more than a year ahead, and writes audit_log. The
--     direct admin insert policy from 0042 is dropped, so the checks
--     cannot be walked around.
--   * Registering a business while Condições para Fornecedores are in
--     force needs that version accepted first (supplier_signup), checked
--     by a trigger on providers, so PostgREST cannot skip it.
--
-- Nothing is published here. seed/reference/04_legal_drafts.sql loads the
-- drafted texts as drafts; an administrator publishes after review.
-- =====================================================================

-- ---- 1. legal_documents: six kinds, with their text ------------------------
alter table legal_documents drop constraint legal_documents_kind_check;
alter table legal_documents add constraint legal_documents_kind_check
  check (kind in ('terms', 'privacy', 'cancellation', 'supplier_terms', 'cookies', 'content_rules'));

alter table legal_documents
  add column title        text check (title is null or char_length(btrim(title)) between 1 and 120),
  add column body         text check (body is null or char_length(btrim(body)) between 1 and 200000),
  -- ON DELETE SET NULL: who published is worth keeping, but not at the
  -- price of making an administrator impossible to erase (as audit_log).
  add column published_by uuid references profiles(id) on delete set null;

-- A version has both a title and a text, or (the 0042 placeholders) neither.
alter table legal_documents add constraint legal_documents_text_complete
  check ((title is null) = (body is null));

comment on column legal_documents.body is
  'The published text, in the Markdown subset lib/legal-markdown.ts parses. '
  'Null only on the 0042 placeholder versions, published before texts existed.';

-- Publishing goes through publish_legal_document() and nothing else.
drop policy legal_documents_admin_insert on legal_documents;
revoke insert, update, delete, truncate on legal_documents from anon, authenticated, service_role;

-- Every column is public except who published: an administrator's
-- profile id is not a visitor's business (as providers.owner_id, 0058).
-- A column grant, not a policy: RLS filters rows, not columns.
revoke select on legal_documents from anon, authenticated;
grant select (id, kind, version, published_at, url, title, body) on legal_documents to anon, authenticated;

-- One version per kind per instant. Two versions taking effect at the
-- same moment would leave "the one in force" to the planner's mood; the
-- 0042 rows are one per kind, so this holds on every database.
alter table legal_documents add constraint legal_documents_kind_effective_key unique (kind, published_at);

/** Each kind's latest published version in force. title and body appended
 *  (create or replace keeps the existing columns and their order). */
create or replace view legal_current as
  select distinct on (kind) id, kind, version, published_at, url, title, body
    from legal_documents
   where published_at <= now()
   order by kind, published_at desc, id desc;
grant select on legal_current to anon, authenticated;

-- ---- 2. acceptance at supplier registration --------------------------------
alter table legal_acceptances drop constraint legal_acceptances_context_check;
alter table legal_acceptances add constraint legal_acceptances_context_check
  check (context in ('signup', 'booking', 'supplier_signup'));

-- ---- 3. the session's assurance level ---------------------------------------
-- Supabase Auth puts 'aal' in every access token: 'aal2' once the session
-- has passed a second factor. PostgREST copies the verified claims into
-- request.jwt.claims; the app's own connection (lib/db.ts) sets the same
-- setting from the token it verified. Absent means aal1.
create or replace function session_aal()
returns text language sql stable set search_path = public as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal', 'aal1');
$$;

comment on function session_aal() is
  'The calling session''s authenticator assurance level from its JWT claims: aal1 or aal2.';

-- ---- 4. drafts ---------------------------------------------------------------
create table legal_drafts (
  kind        text primary key
                check (kind in ('terms', 'privacy', 'cancellation', 'supplier_terms', 'cookies', 'content_rules')),
  -- For audit_log, whose target_id is a uuid.
  id          uuid not null unique default gen_random_uuid(),
  title       text not null default '' check (char_length(title) <= 120),
  body        text not null default '' check (char_length(body) <= 200000),
  updated_by  uuid references profiles(id) on delete set null,
  updated_at  timestamptz not null default now()
);

comment on table legal_drafts is
  'One working draft per legal document kind. Administrators with an aal2 session write it; '
  'publish_legal_document() copies it into legal_documents.';

alter table legal_drafts enable row level security;
-- Reading needs an administrator; writing needs the second factor too.
-- A draft becomes a published text, and publishing needs aal2: without
-- this, a stolen password alone could change what the next publication
-- says. The USING half lets an aal1 update find the row, so the WITH
-- CHECK half refuses it loudly instead of matching nothing.
create policy legal_drafts_admin_read   on legal_drafts for select using (is_admin());
create policy legal_drafts_admin_insert on legal_drafts for insert
  with check (is_admin() and session_aal() = 'aal2');
create policy legal_drafts_admin_update on legal_drafts for update
  using (is_admin()) with check (is_admin() and session_aal() = 'aal2');
-- No delete policy: a draft is emptied, not removed.
revoke all on legal_drafts from anon;
revoke delete, truncate on legal_drafts from authenticated;

-- Who saved last, and when, come from the session, not from the form.
-- An update that leaves the text alone changes neither, with one
-- exception: ON DELETE SET NULL detaching an erased administrator. The
-- id never changes: audit_log refers to it.
create or replace function legal_drafts_stamp()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    new.id := old.id;
    if new.title is not distinct from old.title and new.body is not distinct from old.body then
      new.updated_by := case when new.updated_by is null then null else old.updated_by end;
      new.updated_at := old.updated_at;
      return new;
    end if;
  end if;
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end $$;

create trigger legal_drafts_stamp
  before insert or update on legal_drafts
  for each row execute function legal_drafts_stamp();

-- The fingerprint of a draft's text. The review step shows the text and
-- carries this; publish_legal_document() publishes only while the draft
-- still has the fingerprint the administrator reviewed.
create or replace function legal_draft_fingerprint(p_title text, p_body text)
returns text language sql immutable set search_path = public as $$
  select md5(coalesce(p_title, '') || E'\n' || coalesce(p_body, ''));
$$;

-- ---- 5. audit targets --------------------------------------------------------
-- Other slices extend this list too. Rebuild it from whatever the database
-- holds now plus 'legal_document' and 'legal_draft', so applying
-- migrations in either order never drops a type another one added. The
-- values are read from the constraint's text (Postgres prints an IN list
-- as ARRAY['provider'::text, ...]) and written back as an IN list, so the
-- next migration can do the same.
do $$
declare
  v_types text[];
begin
  select array_agg(distinct m[1]) into v_types
    from pg_constraint c,
         regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') as m
   where c.conname = 'audit_log_target_type_check' and c.conrelid = 'public.audit_log'::regclass;
  if v_types is null or cardinality(v_types) < 8 then
    raise exception 'could not read audit_log_target_type_check (found %)', v_types;
  end if;
  v_types := array_remove(array_remove(v_types, 'legal_document'), 'legal_draft')
             || array['legal_document', 'legal_draft'];
  alter table audit_log drop constraint audit_log_target_type_check;
  execute format('alter table audit_log add constraint audit_log_target_type_check check (target_type in (%s))',
                 (select string_agg(quote_literal(t), ', ' order by t) from unnest(v_types) t));
end $$;

-- Every change to a draft's text, by whom, as fingerprints and lengths
-- (the text itself would make audit_log a second copy of every draft).
-- DEFINER because nothing but triggers and definer functions write
-- audit_log (0018).
create or replace function legal_drafts_audit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.title is not distinct from old.title and new.body is not distinct from old.body then
    return null;
  end if;
  insert into audit_log (actor_id, target_type, target_id, before, after, note)
  values (
    auth.uid(), 'legal_draft', new.id,
    case when tg_op = 'UPDATE'
      then jsonb_build_object('kind', old.kind, 'title', old.title,
                              'fingerprint', legal_draft_fingerprint(old.title, old.body),
                              'body_length', char_length(old.body))
      else '{}'::jsonb end,
    jsonb_build_object('kind', new.kind, 'title', new.title,
                       'fingerprint', legal_draft_fingerprint(new.title, new.body),
                       'body_length', char_length(new.body)),
    'draft saved'
  );
  return null;
end $$;

create trigger legal_drafts_audit
  after insert or update on legal_drafts
  for each row execute function legal_drafts_audit();

-- ---- 6. placeholders ---------------------------------------------------------
-- An opening bracket followed by at least two capitals: [NIF], [PRAZO: …],
-- [DENOMINAÇÃO SOCIAL]. Markdown links ([Termos](/termos)) and code such as
-- a[0] do not match. The same pattern as lib/legal-markdown.ts.
create or replace function legal_placeholders(p_text text)
returns text[] language sql immutable set search_path = public as $$
  select coalesce(array_agg(distinct m[1] order by m[1]), '{}')
    from regexp_matches(coalesce(p_text, ''), '(\[[A-ZÀ-Ý]{2,}[^]\n]*\])', 'g') as m;
$$;

-- ---- 7. publishing -----------------------------------------------------------
create or replace function publish_legal_document(
  p_kind text, p_version text, p_draft_fingerprint text, p_effective_at timestamptz default now()
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_draft        legal_drafts%rowtype;
  v_placeholders text[];
  v_effective    timestamptz := coalesce(p_effective_at, now());
  v_version      text := btrim(coalesce(p_version, ''));
  v_id           uuid;
begin
  if not is_admin() then
    raise exception 'only an administrator may publish a legal document'
      using errcode = 'insufficient_privilege';
  end if;
  if session_aal() <> 'aal2' then
    raise exception 'publishing a legal document needs a session verified with a second factor'
      using errcode = 'insufficient_privilege', constraint = 'legal_publish_needs_aal2';
  end if;
  if char_length(v_version) not between 1 and 40 then
    raise exception 'a version label has 1 to 40 characters'
      using errcode = 'check_violation', constraint = 'legal_publish_version';
  end if;
  -- A version cannot claim to have been in force before it existed. A
  -- minute's grace covers the form's "now".
  if v_effective < now() - interval '1 minute' then
    raise exception 'a legal document cannot take effect in the past'
      using errcode = 'check_violation', constraint = 'legal_publish_backdated';
  end if;
  -- Nor be scheduled out of reach: a version cannot be withdrawn, so a
  -- mistyped year (or 'infinity') would hold its label for ever.
  if not isfinite(v_effective) or v_effective > now() + interval '1 year' then
    raise exception 'a legal document takes effect within a year'
      using errcode = 'check_violation', constraint = 'legal_publish_too_far';
  end if;

  -- Locked, so no save slips in between these checks and the copy.
  select * into v_draft from legal_drafts where kind = p_kind for update;
  if not found or btrim(v_draft.title) = '' or btrim(v_draft.body) = '' then
    raise exception 'the % draft is empty', p_kind
      using errcode = 'check_violation', constraint = 'legal_publish_empty';
  end if;
  -- What is published is what the administrator reviewed, or nothing.
  if p_draft_fingerprint is distinct from legal_draft_fingerprint(v_draft.title, v_draft.body) then
    raise exception 'the % draft changed since it was reviewed', p_kind
      using errcode = 'check_violation', constraint = 'legal_publish_draft_changed';
  end if;

  v_placeholders := legal_placeholders(v_draft.title || E'\n' || v_draft.body);
  if cardinality(v_placeholders) > 0 then
    raise exception 'the % draft still has placeholders: %', p_kind, array_to_string(v_placeholders, ', ')
      using errcode = 'check_violation', constraint = 'legal_publish_placeholder';
  end if;

  -- Two versions of one kind never take effect at the same instant
  -- (legal_documents_kind_effective_key backs this up under a race).
  v_effective := greatest(v_effective, now());
  if exists (select 1 from legal_documents where kind = p_kind and published_at = v_effective) then
    raise exception 'a % version already takes effect at %', p_kind, v_effective
      using errcode = 'check_violation', constraint = 'legal_publish_same_instant';
  end if;

  insert into legal_documents (kind, version, published_at, url, title, body, published_by)
  values (
    p_kind, v_version, v_effective,
    case p_kind
      when 'terms'          then '/termos'
      when 'privacy'        then '/privacidade'
      when 'cancellation'   then '/cancelamento'
      when 'supplier_terms' then '/condicoes-fornecedores'
      when 'cookies'        then '/cookies'
      when 'content_rules'  then '/regras-de-conteudo'
    end,
    btrim(v_draft.title), v_draft.body, auth.uid()
  )
  returning id into v_id;

  -- The text itself stays in legal_documents; the trail records which
  -- version, when it takes effect, and a fingerprint of what was published.
  insert into audit_log (actor_id, target_type, target_id, before, after, note)
  values (auth.uid(), 'legal_document', v_id, '{}'::jsonb,
          jsonb_build_object('created', true, 'kind', p_kind, 'version', v_version,
                             'effective_at', v_effective,
                             'title', btrim(v_draft.title),
                             'draft_fingerprint', p_draft_fingerprint,
                             'body_md5', md5(v_draft.body), 'body_length', char_length(v_draft.body)),
          'published');
  return v_id;
end $$;

comment on function publish_legal_document(text, text, text, timestamptz) is
  'Publishes the draft of one kind as a new, immutable legal_documents version taking effect at '
  'p_effective_at (now, or later within a year). Administrators with an aal2 session only. Refuses '
  'a draft whose legal_draft_fingerprint() is not p_draft_fingerprint (changed since review), an '
  'empty draft, one with a [PLACEHOLDER], and a second version at the same instant. Writes audit_log.';

revoke all on function publish_legal_document(text, text, text, timestamptz) from public, anon;
grant execute on function publish_legal_document(text, text, text, timestamptz) to authenticated;

-- Trigger functions; nobody calls them directly.
revoke all on function legal_drafts_stamp() from public, anon, authenticated;
revoke all on function legal_drafts_audit() from public, anon, authenticated;

-- ---- 8. registering a business needs the supplier terms in force -----------
-- lib/onboarding.ts records the acceptance and then inserts the business,
-- in one transaction. This holds the rule for every other way in, such as
-- a direct PostgREST insert: while a supplier_terms version is in force,
-- whoever registers a business must have accepted that version at
-- supplier registration. Administrators acting for themselves too; the
-- service role and migrations pass (acting_as_end_user(), 0031).
-- INVOKER: the person reads their own acceptances under RLS.
create or replace function providers_require_supplier_terms()
returns trigger language plpgsql set search_path = public as $$
declare
  v_doc uuid;
begin
  if not acting_as_end_user() then
    return new;
  end if;
  select id into v_doc from legal_current where kind = 'supplier_terms';
  if v_doc is null then
    return new;
  end if;
  if not exists (select 1 from legal_acceptances
                  where profile_id = new.owner_id and document_id = v_doc and context = 'supplier_signup') then
    raise exception 'registering a business needs the supplier terms in force accepted first'
      using errcode = 'check_violation', constraint = 'providers_supplier_terms_accepted';
  end if;
  return new;
end $$;

create trigger providers_require_supplier_terms
  before insert on providers
  for each row execute function providers_require_supplier_terms();

revoke all on function providers_require_supplier_terms() from public, anon, authenticated;
