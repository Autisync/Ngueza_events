# Email on ngueza.co.ao — the owner's checklist

**Who does this:** the owner, or whoever holds the DNS and the Resend,
Supabase and Vercel accounts. Nothing here is automated, and no code
changes DNS or a secret (CLAUDE.md, "Never automate").

**Why:** until slice 43b the code sent from `reservas@ngueza.com`, a
domain with no MX and no SPF or DKIM for our sender, so booking emails
were likely to land in spam or vanish. Every address in the code is now
on **ngueza.co.ao**, the domain the site, the legal texts and the
Cloudflare setup already use. This page makes that domain able to send
and receive.

## The addresses

| Address | What it is | Needs a mailbox? |
|---|---|---|
| `no-reply@ngueza.co.ao` | The sender of every booking, account and report email (`EMAIL_FROM_TRANSACTIONAL`, default `NGUEZA <no-reply@ngueza.co.ao>`) | Not a mailbox, but **make it an alias that forwards to `suporte@`**: people do answer a booking email, and without the alias their reply bounces. |
| `novidades@ngueza.co.ao` | The sender of the newsletter (`EMAIL_FROM_MARKETING`). Kept apart from booking mail on purpose: an unsubscribe must never stop a booking email (`lib/email.ts`). | No. |
| `suporte@ngueza.co.ao` | Where people write to the team: named in the upload fallbacks, in the suspension email, on the waitlist page; the Reply-To of suspension notices once slice 35b (PR #85) is merged (`SUPPORT_EMAIL`) | **Yes**, read by a named person |
| `privacidade@ngueza.co.ao` | Data and legal requests, named in every legal text | **Yes**, read by a named person |
| `dmarc@ngueza.co.ao` (suggested) | Receives the daily DMARC reports (machine-written XML) | An alias that forwards to someone technical is enough |

## 1. Mailboxes: choose the mail host first

Receiving mail at `suporte@` and `privacidade@` needs a mail host:
Google Workspace, Microsoft 365, Zoho Mail, or the mailboxes that come
with the `.co.ao` hosting. Resend only **sends**; it does not receive.

Create the two mailboxes (and the `no-reply@` and `dmarc@` aliases) there. The host's
setup page then gives you its **MX** records and its **SPF include**;
you need both in step 2.

## 2. DNS records for ngueza.co.ao

Add these where the DNS of `ngueza.co.ao` is managed (the registrar's
panel or Cloudflare, whichever answers for the domain today). **Do not
touch the existing records for the website** (`www`, the apex pointing at
Vercel, `img.` for photos).

### 2a. Sending through Resend

In **Resend → Domains → Add domain**, enter `ngueza.co.ao`. Pick the
region closest to Angola, **eu-west-1 (Ireland)**. Resend then shows a
table of records. **Copy each one exactly from that screen** (name, type,
value, priority); the values contain a key generated for this domain, so
they cannot be written here in advance. At the time of writing they are:

| Type | Name (host) | Value | What it does |
|---|---|---|---|
| TXT | `resend._domainkey` | `p=MIGfMA0G…` (the long key Resend shows) | **DKIM**: signs every email as ngueza.co.ao |
| MX | `send` | `feedback-smtp.eu-west-1.amazonses.com`, priority `10` | Bounces come back to Resend (the Return-Path) |
| TXT | `send` | `v=spf1 include:amazonses.com ~all` | **SPF** for the Return-Path domain `send.ngueza.co.ao` |

If Resend shows DKIM as one or more **CNAME** records instead of a TXT,
add exactly those; Resend changes the format from time to time, and its
screen is what it will check against.

Some DNS panels add the domain to the name by themselves: type `send`,
not `send.ngueza.co.ao`, if the panel shows `.ngueza.co.ao` after the
field. On Cloudflare, records of type TXT and MX are never proxied.

### 2b. Receiving at suporte@ and privacidade@

From the mail host chosen in step 1:

| Type | Name | Value |
|---|---|---|
| MX | `@` (the domain itself) | The host's MX records, with their priorities. Examples only: Google Workspace `smtp.google.com` priority 1; Zoho `mx.zoho.eu` 10, `mx2.zoho.eu` 20, `mx3.zoho.eu` 50; Microsoft 365 `<tenant>.mail.protection.outlook.com` 0 |
| TXT | `@` | SPF for the mail host, e.g. `v=spf1 include:_spf.google.com ~all` (Google) or `v=spf1 include:zoho.eu ~all` (Zoho) |

**One SPF record per name.** If `@` already has a `v=spf1` TXT, add the
include to it rather than creating a second one. Resend does not need to
be in the domain's own SPF: it sends with `send.ngueza.co.ao` as the
Return-Path, which has its own SPF from 2a. Add the mail host's DKIM too,
if it offers one, so mail people send from `suporte@` is signed as well.

### 2c. DMARC, in two steps

| When | Type | Name | Value |
|---|---|---|---|
| First, with the records above | TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:dmarc@ngueza.co.ao; fo=1` |
| After 2 to 4 weeks of clean reports | TXT | `_dmarc` (replace the value) | `v=DMARC1; p=quarantine; pct=100; rua=mailto:dmarc@ngueza.co.ao; fo=1` |

`p=none` only asks receivers to report; nothing is blocked. Read the
reports (any free DMARC report viewer makes the XML readable): every
legitimate source, Resend and the mail host, should show **DKIM pass**
and **SPF pass**. Only then move to `p=quarantine`, which tells receivers
to put unauthenticated mail claiming to be from ngueza.co.ao in spam.
That protects clients from someone forging a NGUEZA payment email.
`p=reject` can follow months later; it is not needed for launch.

## 3. Verify the domain in Resend

1. **Resend → Domains → ngueza.co.ao → Verify DNS records.** DNS can
   take minutes to a few hours to be visible (up to 72 hours on some
   `.ao` setups). Retry until every row is green and the domain shows
   **Verified**.
2. **Resend → API Keys → Create API key**: permission **Sending access**,
   domain **ngueza.co.ao** only. Create **two** keys, one for the app
   (Vercel) and one for Supabase Auth (step 4), so either can be revoked
   alone. Copy each once; Resend does not show it again. Never paste a
   key into chat, an issue or a commit.

## 4. Point Supabase Auth's emails at Resend

Supabase sends the sign-up confirmation and password reset emails itself.
Its built-in mailer allows only a few emails an hour, only to addresses
of the project's team, and lands in spam: real sign-ups need this step.

1. **Supabase → Project → Authentication → Emails → SMTP Settings**
   (older dashboards: Project Settings → Authentication → SMTP Settings).
   Turn on **Enable custom SMTP** and fill in:

   | Field | Value |
   |---|---|
   | Sender email | `no-reply@ngueza.co.ao` |
   | Sender name | `NGUEZA` |
   | Host | `smtp.resend.com` |
   | Port | `465` |
   | Username | `resend` (the word itself) |
   | Password | The Resend key made for Supabase in step 3 |
   | Minimum interval between emails | leave the default |

   Save.
2. **Authentication → Rate Limits → Rate limit for sending emails**: with
   custom SMTP this becomes editable. Raise it from the default to what
   launch needs (100 an hour is a reasonable start) and watch Resend's
   usage page in the first weeks.
3. **Authentication → URL Configuration**: Site URL
   `https://www.ngueza.co.ao`, and the same origin under Redirect URLs.
4. **Authentication → Email Templates**: the defaults are in English.
   Their pt-PT wording is for a person to write and approve, like every
   user-facing legal or account text; the subject and body of "Confirm
   signup", "Reset password" and "Change email address" are the three
   that matter at launch.
5. Test: create an account at `/criar-conta` with a real address you can
   read. The email must arrive in the inbox, from `NGUEZA
   <no-reply@ngueza.co.ao>`. In Gmail, "Show original" must say **SPF:
   PASS**, **DKIM: PASS** with domain `ngueza.co.ao`, and **DMARC: PASS**.

## 5. Environment variables on Vercel

**Vercel → Project → Settings → Environment Variables**, Production (and
Preview, if previews should send real mail):

| Variable | Value | Note |
|---|---|---|
| `RESEND_API_KEY` | The app's Resend key from step 3 | Server only. Without it the app writes mail to a local file instead of sending. |
| `EMAIL_FROM_TRANSACTIONAL` | Leave **unset** (the default is `NGUEZA <no-reply@ngueza.co.ao>`), or set exactly that | **If it is set today to an `@ngueza.com` address, delete it or change it**: a set variable overrides the default. |
| `EMAIL_FROM_MARKETING` | Leave unset (default `NGUEZA <novidades@ngueza.co.ao>`) | Same warning. |
| `SUPPORT_EMAIL` | Leave unset (default `suporte@ngueza.co.ao`) | Arrives with slice 35b (PR #85). |
| `SMTP_HOST` and the other `SMTP_*` | **Leave unset** | When `SMTP_HOST` is set, the app sends through SMTP instead of Resend's API (`lib/email.ts`). |
| `NEXT_PUBLIC_SITE_URL` | `https://www.ngueza.co.ao` | The links inside every email. |

Redeploy after changing them (Vercel applies variables at build).

## 6. Check it works

1. Sign up for the waitlist at `/lista-de-espera` with a real address:
   the confirmation email arrives from `NGUEZA <novidades@ngueza.co.ao>`.
2. Ask for a booking, as a client, on a listing you control (not an
   example profile: those take no bookings): the emails arrive from
   `NGUEZA <no-reply@ngueza.co.ao>`.
3. Reply to one of them: the reply goes to `no-reply@`, and the alias
   from section 1 forwards it to `suporte@`, where it must arrive. If it
   bounces instead, the alias is missing: add it at the mail host before
   launch. (Once PR #85 is merged, suspension notices also set
   `suporte@` as their reply address; doing the same for every email is a
   small follow-up in `lib/email.ts`.)
4. Write to `suporte@ngueza.co.ao` and `privacidade@ngueza.co.ao` from an
   outside address: both arrive.
5. Resend → Emails shows each send as **Delivered**. A **Bounced** or
   **Complained** row needs a look.

## If something goes wrong

- **Resend will not verify:** a typo in a name is the usual cause (the
  panel added `.ngueza.co.ao` twice). Look the record up from a terminal:
  `dig +short TXT resend._domainkey.ngueza.co.ao`, `dig +short MX send.ngueza.co.ao`.
- **Mail goes to spam after verification:** check DMARC is not at
  `p=quarantine` while a source still fails (step 2c), and that nothing
  still sends as `@ngueza.com` (an old `EMAIL_FROM_*` value on Vercel).
- **Supabase emails stop:** the Resend key for Supabase was revoked or
  the rate limit reached; Supabase → Logs → Auth shows the SMTP error.
- **To go back:** turn custom SMTP off in Supabase and remove
  `RESEND_API_KEY` on Vercel. The DNS records can stay; they do no harm.
