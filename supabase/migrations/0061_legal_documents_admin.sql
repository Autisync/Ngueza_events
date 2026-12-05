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
--   * legal_drafts: one working draft per kind, administrators only.
--   * publish_legal_document(): the only way a version is published. It
--     requires an administrator whose session passed a second factor
--     (aal2), refuses an empty draft or one still carrying a placeholder
--     such as [DENOMINAÇÃO SOCIAL], and writes audit_log. The direct
--     admin insert policy from 0042 is dropped, so the checks cannot be
--     walked around.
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

/** Each kind's latest published version in force. title and body appended
 *  (create or replace keeps the existing columns and their order). */
create or replace view legal_current as
  select distinct on (kind) id, kind, version, published_at, url, title, body
    from legal_documents
   where published_at <= now()
   order by kind, published_at desc;
grant select on legal_current to anon, authenticated;

-- ---- 2. acceptance at supplier registration --------------------------------
alter table legal_acceptances drop constraint legal_acceptances_context_check;
alter table legal_acceptances add constraint legal_acceptances_context_check
  check (context in ('signup', 'booking', 'supplier_signup'));

-- ---- 3. drafts ---------------------------------------------------------------
create table legal_drafts (
  kind        text primary key
                check (kind in ('terms', 'privacy', 'cancellation', 'supplier_terms', 'cookies', 'content_rules')),
  title       text not null default '' check (char_length(title) <= 120),
  body        text not null default '' check (char_length(body) <= 200000),
  updated_by  uuid references profiles(id) on delete set null,
  updated_at  timestamptz not null default now()
);

comment on table legal_drafts is
  'One working draft per legal document kind. Administrators only. Publishing copies it into '
  'legal_documents through publish_legal_document().';

alter table legal_drafts enable row level security;
create policy legal_drafts_admin_read   on legal_drafts for select using (is_admin());
create policy legal_drafts_admin_insert on legal_drafts for insert with check (is_admin());
create policy legal_drafts_admin_update on legal_drafts for update using (is_admin()) with check (is_admin());
-- No delete policy: a draft is emptied, not removed.
revoke all on legal_drafts from anon;
revoke delete, truncate on legal_drafts from authenticated;

-- Who saved last, and when, come from the session, not from the form.
-- An update that leaves the text alone changes neither, with one
-- exception: ON DELETE SET NULL detaching an erased administrator.
create or replace function legal_drafts_stamp()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.title is not distinct from old.title and new.body is not distinct from old.body then
    new.updated_by := case when new.updated_by is null then null else old.updated_by end;
    new.updated_at := old.updated_at;
    return new;
  end if;
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end $$;

create trigger legal_drafts_stamp
  before insert or update on legal_drafts
  for each row execute function legal_drafts_stamp();

-- ---- 4. audit target ---------------------------------------------------------
-- Other slices extend this list too. Rebuild it from whatever the database
-- holds now plus 'legal_document', so applying migrations in either order
-- never drops a type another one added. The values are read from the
-- constraint's text (Postgres prints an IN list as ARRAY['provider'::text,
-- ...]) and written back as an IN list, so the next migration can do the same.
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
  v_types := array_append(array_remove(v_types, 'legal_document'), 'legal_document');
  alter table audit_log drop constraint audit_log_target_type_check;
  execute format('alter table audit_log add constraint audit_log_target_type_check check (target_type in (%s))',
                 (select string_agg(quote_literal(t), ', ' order by t) from unnest(v_types) t));
end $$;

-- ---- 5. the session's assurance level ---------------------------------------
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
  p_kind text, p_version text, p_effective_at timestamptz default now()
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

  select * into v_draft from legal_drafts where kind = p_kind;
  if not found or btrim(v_draft.title) = '' or btrim(v_draft.body) = '' then
    raise exception 'the % draft is empty', p_kind
      using errcode = 'check_violation', constraint = 'legal_publish_empty';
  end if;

  v_placeholders := legal_placeholders(v_draft.title || E'\n' || v_draft.body);
  if cardinality(v_placeholders) > 0 then
    raise exception 'the % draft still has placeholders: %', p_kind, array_to_string(v_placeholders, ', ')
      using errcode = 'check_violation', constraint = 'legal_publish_placeholder';
  end if;

  insert into legal_documents (kind, version, published_at, url, title, body, published_by)
  values (
    p_kind, v_version, greatest(v_effective, now()),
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
                             'effective_at', greatest(v_effective, now()),
                             'title', btrim(v_draft.title),
                             'body_md5', md5(v_draft.body), 'body_length', char_length(v_draft.body)),
          'published');
  return v_id;
end $$;

comment on function publish_legal_document(text, text, timestamptz) is
  'Publishes the draft of one kind as a new, immutable legal_documents version taking effect at '
  'p_effective_at (now or later). Administrators with an aal2 session only; refuses an empty draft '
  'or one with a [PLACEHOLDER]. Writes audit_log.';

revoke all on function publish_legal_document(text, text, timestamptz) from public, anon;
grant execute on function publish_legal_document(text, text, timestamptz) to authenticated;

-- Helpers with no rights of their own (not SECURITY DEFINER); trigger only.
revoke all on function legal_drafts_stamp() from public, anon, authenticated;
