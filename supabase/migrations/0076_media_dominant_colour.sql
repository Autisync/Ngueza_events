-- =====================================================================
-- 0076 — a photograph's dominant colour (slice 79, plan §3.5, V7)
--
-- Pages paint a photograph's main colour where it will appear, before
-- the image itself arrives, so a gallery on a slow phone shows the shape
-- of what is coming instead of an empty box.
--
-- The colour is worked out in the parceiro's browser at upload, from the
-- same canvas PhotoUpload already redraws every photograph through (to
-- strip EXIF and scale it down). The application server never touches a
-- pixel: it receives seven characters beside the object key it already
-- receives, and stores them (CLAUDE.md, "never process or store images on
-- the app server").
--
-- One nullable column, no default:
--
--   * Photographs uploaded before this, and any upload whose browser
--     could not decode the file, have none. Pages fall back to the
--     no-photo ground, --cor-fundo-suave (--azul-100), as they do today.
--   * Adding a nullable column with no default rewrites nothing; the
--     check reads existing rows once (all null) under the ALTER's lock,
--     on a table of at most 30 rows per parceiro.
--   * The previous build names its columns on every insert and select of
--     media (lib/photos.ts, lib/search.ts, lib/provider.ts, lib/home.ts,
--     seed/examples/photos/photos.sql), so it keeps working unchanged
--     with the column present. Apply BEFORE the slice-79 deploy: that
--     build writes and reads the column.
--
-- The check is a wall, not a formality: the value is written into a
-- `style` attribute on public pages (as a CSS custom property), so
-- nothing but a lowercase #rrggbb may ever be stored, whoever writes it.
-- lib/photo-colour.ts applies the same rule before the insert and again
-- before the render.
--
-- Row-level security is unchanged: the column follows its media row.
-- media_owner_write lets a parceiro write it on their own photographs
-- only; media_public_read shows it exactly where the photograph itself
-- is shown. No grant changes: media has table-level grants (0062), so
-- the new column inherits them.
-- =====================================================================

set local lock_timeout = '5s';

alter table media
  add column dominant_colour text
    constraint media_dominant_colour_hex check (dominant_colour ~ '^#[0-9a-f]{6}$');

comment on column media.dominant_colour is
  'The photograph''s most common colour as #rrggbb, computed in the uploader''s browser '
  '(app/painel/[providerId]/fotos/PhotoUpload.tsx). Painted behind the image while it loads. '
  'Null for photographs uploaded before 0076 or when the browser could not decode the file.';
