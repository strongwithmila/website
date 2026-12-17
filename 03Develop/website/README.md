# Strong with Mila — website v1

A single-page landing site for English-speaking women in Berlin. Built from
`00Context/Strong With Mila Website Design.pdf` and the FigJam flow
"Website visitor → enquiry flow — v1".

**Stack:** [Astro](https://astro.build) (static HTML, almost no JavaScript), TypeScript,
plain CSS with brand tokens, self-hosted fonts (no Google Fonts requests, no cookies, no trackers).

## Run it

```bash
npm install
npm run dev        # http://localhost:4321
npm run build      # type check + production build into dist/
npm test           # enquiry form server tests (no real emails sent)
npm run preview    # serve the built site
```

## Editing content (for Mila)

Almost everything you'd want to change lives in **one file: `src/content/site.ts`**.

| Want to change… | Look for |
| --- | --- |
| Offer name, price, location, what's included | `offer` |
| Turn the founding-client offer on/off | `founding.enabled` |
| Button wording | `cta` |
| About text, photo, credentials | `about` (put the photo in `public/images/`) |
| FAQ | `faq` |
| Email / Instagram | `contact` |
| Enquiry confirmation email on/off, Brevo template, sender | `enquiryConfirmation` |
| Tally intake confirmation email on/off, form, template, sender | `intakeConfirmation` |
| Page title & Google description | `seo` |

Every `TODO(Mila)` comment marks something unconfirmed. Search for it before launch.

## Enquiry form

Fields: name, email, broad goal, optional message, consent. No health data is collected.

The form opens in a pop-up and sends to the site's own server function, `src/pages/api/enquiry.ts`
(logic in `src/lib/enquiry.ts`, tests in `tests/enquiry.test.ts`). On each submission it:

1. Refuses other websites and more than 5 submissions per visitor in 10 minutes.
2. Drops spam (hidden "company" field) and re-checks the details.
3. Emails the enquiry to Mila through **Brevo** (EU email service). Reply-to is the visitor, so Mila
   can just press Reply. If this fails, the visitor sees an error and can try again.
4. Sends the visitor **one confirmation email** from Brevo template 1 ("SWM | Website Enquiry
   Confirmation"), from and reply-to hello@strongwithmila.com. Only the visitor's address is sent to
   Brevo for it: no name, answers or message. It does not add anyone to a list or newsletter. At most
   one per address per hour. If it fails, the enquiry still counts as received: the visitor sees the
   normal thank-you message and the reason is written to the Vercel log. Edit the email itself in
   Brevo → Transactional → Templates; switch it off with `enquiryConfirmation.enabled` in `site.ts`.

Nothing is stored or logged apart from short-lived counters in memory (one-way hashes, no readable IP
or email). The counters are per server instance, so the limits are a best-effort spam guard.

Setup (done in Vercel → Settings → Environment Variables, for **Production only**; previews show the
form error until these are also ticked for Preview):

| Variable | What it is |
| --- | --- |
| `BREVO_API_KEY` | Brevo API key (Secret). Replace it in Brevo → Settings → SMTP & API if it leaks. |
| `ENQUIRY_TO_EMAIL` | Where enquiries arrive |
| `ENQUIRY_FROM_EMAIL` | Sender address verified in Brevo |

- The function region is set to Frankfurt (fra1) in Vercel → Settings → Functions.
- Locally there is no Brevo key, so sending shows the error message. That is expected.
- `PUBLIC_FORM_ENDPOINT` can point the form somewhere else; set it to an empty value to fall back
  to opening a pre-filled email.
- Privacy policy must name Vercel and Brevo as processors and state how long enquiries are kept.

## Tally intake confirmation

The Tally Client Intake Form calls `/api/webhooks/tally/intake`, which sends the respondent Brevo
template 4. It checks Tally's signature, reads only the email address and preferred name (sent as the
greeting), never stores or logs the other intake answers, and uses a private Vercel Blob store (hashed submission IDs, deleted after 30 days) so each
submission is confirmed once. Setup, privacy details and testing: `docs/TALLY-INTAKE-WEBHOOK.md`.

Extra Vercel settings: `TALLY_INTAKE_SIGNING_SECRET` (Sensitive) and `BLOB_STORE_ID` (added
automatically when the Blob store is connected; access uses Vercel's OIDC, no static token).

## Privacy policy

- `/privacy` shows the English policy; the **Deutsch** button (or a link to `/privacy#de`) shows the
  German Datenschutzerklärung. Edit the texts in `src/policies/en.md` and `src/policies/de.md`, and
  always change both together.
- In `site.ts`: `privacy.effectiveDate` is the date shown at the top, and `privacy.reviewed: true`
  removes the "draft awaiting legal review" notice.
- `analytics.enabled` only switches the Google Analytics wording in both policies on or off. It does
  not install Analytics. Turn it on together with a cookie consent banner, a "Cookie settings" footer
  link and the Analytics script that loads only after consent.

## Before going live

See `docs/ROADMAP.md` → "Launch checklist". In short: confirm offer/price/location, add real
photo + logo, write and legally review Impressum and
Datenschutzerklärung. (Domain strongwithmila.com is already the default.)

## Structure

```
src/content/site.ts     all editable copy and settings
src/components/         one file per page section
src/layouts/            page shell (SEO tags) and legal-page shell
src/pages/              index, privacy, imprint
src/policies/           privacy policy texts (en.md, de.md)
src/styles/global.css   design tokens and base styles
```
