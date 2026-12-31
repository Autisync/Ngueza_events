# Slice 87: Softer shadows, band ends, pages for long lists, calmer buttons

Feedback from the team after slices 85 and 86: shadows read as a dark line
under each card; the blue page-head bands stop on a hard edge; long lists
run on with no pages; some buttons are oversized for their text.

## What changes

1. **Shadows.** `--elev-1` and `--elev-2` are three stacked faint shadows
   (close, mid, far). Two new tokens: `--elev-sobe` (a row or card under the
   pointer) and `--elev-botao` (a filled button under the pointer). The
   hand-typed `rgba()` hover shadows in the signed-in modules use them.
2. **Band ends.** `--ceu-banda` is the page-head sky with its last 48 px
   dissolving into the white page; bands that use it keep `--fim-banda` of
   room under their text, so white text never stands on the fade.
   `--ceu-aberto` ends in white. The home «Como funciona» band fades in.
3. **Pages.** `app/ui/paginate.ts` + `app/ui/Pager.tsx`: `?pagina=N`, links
   only, no JavaScript. On: past bookings (/reservas), a parceiro's bookings
   and reviews, notifications, admin parceiros, admin registo (two lists,
   two parameters), admin lista de espera. Work queues that carry a form per
   row (pagamentos, apoio, documentos) stay whole, and so does /procurar,
   which already loads more by cursor.
4. **Buttons.** `--alvo-botao` 48 → 44 px (still the 44 px tap target),
   buttons on `--raio-sm` (12 px), the home search button 56 → 48 px at body size,
   signed-in buttons 44 px with tighter padding. An empty state's lone
   button is no longer stretched across a phone.
5. **Transitions.** Every hand-typed `0.15s ease` / `0.1s ease` is now
   `--duracao-1` on `--ease-out`; filled buttons ease their shadow in.

## Not in this slice

Numbered pages on /procurar and /admin/utilizadores (both are keyset lists).
