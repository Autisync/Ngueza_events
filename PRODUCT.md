# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Two groups, both in Luanda, Angola:

- **Clients** — people who need a service: an event (wedding, corporate function, birthday), a repair at home, a hairdresser, lessons, a move. They search by category, zone, and date.
- **Parceiros** (suppliers; «parceiro» is the word in every user-facing string, slice 43b) — venues and service providers of every kind (salões, DJs, fotógrafos, canalizadores, explicadores, cabeleireiros, etc.) registering their business, managing verification documents, pricing, spaces, and bookings.

Binding constraint: most users are on mobile, on mobile data they pay for. This isn't a soft preference — it's a hard product requirement (180KB route JS budget, LCP under 2.5s on throttled 3G, CI fails the build on either). Every design decision is weighed against that budget before anything else.

## Product Purpose

NGUEZA answers one question truthfully: *"Salão de festas em Talatona disponível para dia 15 de Dezembro?"* — a place, a date, a capacity, a price, and an honest answer about availability. Events were the first vertical; the owner opened the marketplace to every service (plan §7, 17 Dec 2026: every vertical bookable and marketed at launch), which the architecture allowed without a rewrite because categories and locations are administered database rows, not hardcoded enums. Copy speaks for every service and still reads naturally for an event: «do salão de festas ao canalizador».

Success looks like: a client finds a real, verified, available option without a wasted trip; a parceiro gets discovered and booked without a commission cut. «Sem comissão» on bookings is permanent (owner decision, 17 Dec 2026); NGUEZA's revenue is a parceiro subscription, so copy never says «0%» or anything a parceiro could read as «free forever».

## Positioning

**True free dates and prices.** A client knows what is free, on which day and at what price, before leaving home. This is the main reason to choose NGUEZA over WhatsApp or Facebook (owner decision, 1 Jan 2027). The database backs the claim: an exclusion constraint refuses a second booking for the same space and time. Verified parceiros, no commission and paying the parceiro directly support it; they do not lead.

## Operating Context

- A client asks for a date; the parceiro accepts or rejects it before a deadline, and an unanswered request expires.
- The client pays the parceiro directly and uploads proof. NGUEZA never receives or moves the money.
- Administrators check parceiros' documents by hand before a profile becomes visible.
- **Open question:** how parceiros keep their bookings today (WhatsApp, paper diary, spreadsheet) is not known. Check with real parceiros before a design relies on it.

## Evidence on Hand

As of 1 Jan 2027 there are no real parceiros, parceiro photographs or client reviews to show (confirmed by the owner). Designs must not invent any, nor testimonials or usage figures.

- The example catalogue (`seed/examples/`) is labelled «Exemplo» and cannot be booked.
- The people and category pictures are generated illustrations of a trade. They never stand for a parceiro (slice 85).

## Brand Personality

**Trustworthy, direct, local.**

- Truthful over persuasive — availability, verification status, and pricing are claims the product can back up with data (a verified badge means an admin actually checked; "sob consulta" pricing is disclosed, not hidden behind a fake number).
- Direct — pt-PT/Angola copy that says what's true plainly, no hype language, no invented urgency.
- Local — this is built for Luanda specifically (municípios as real taxonomy, AOA/Kwanza formatting, `Africa/Luanda` timestamps), not a generic template with the city name swapped in.

No specific anti-reference flagged yet — if one comes up (a competitor or pattern to explicitly avoid), add it here.

## Anti-references

None specified yet. Avoid the generic SaaS-marketplace look by default: no invented urgency ("only 2 left!"), no unverifiable trust badges, no stock-photo hero treatment standing in for real supplier photography.

## Product Principles

1. **Never claim more than the data backs up.** A "Verificado" badge, a price, an availability slot — each is only shown because the database can prove it, not because it looks more finished. RLS and the exclusion constraint that prevents double-booking exist so the UI is never allowed to lie by accident.
2. **The budget is a design constraint, not an engineering afterthought.** 180KB JS and a 2.5s LCP ceiling shape every choice — this is why tonight's admin sidebar and form reveals are CSS-only (checkbox-driven), not JavaScript components.
3. **Progressive enhancement, always.** Every interactive pattern (the waitlist's "Outro" reveal, the admin sidebar, form submission) works with JavaScript disabled first, then gets enhanced. Mobile users on unreliable connections are the default case, not the edge case.
4. **One visual language across every surface.** Admin, provider panel, client account, and booking pages share one card/pill/button/motion system (established across slices 26-27) rather than each screen inventing its own — consistency reads as competence to a returning user.
5. **Categories and locations are data, not code.** Anything that would hardcode a category or a município is a shortcut against the product's own reason for existing — the same discipline should extend to how the UI presents them (admin-editable, never a fixed enum-shaped dropdown baked into a component).

## Accessibility & Inclusion

No formal WCAG conformance target set. Keep the current baseline: reduced-motion alternatives on every decorative animation (already implemented via `prefers-reduced-motion` guards), semantic HTML, keyboard-reachable forms, and functional parity with JavaScript disabled. Revisit if a formal target becomes a requirement.
