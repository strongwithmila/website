# Roadmap

## Phase 1 — public landing page (in progress)

- [x] Single page following the FigJam flow: hero → resonance → method → package → fit →
      about → cycle-aware → (founding CTA) → FAQ → enquiry → footer
- [x] Enquiry with Instagram / email alternatives, error and success states
- [x] Mobile-first, keyboard accessible, reduced-motion support
- [x] Placeholder privacy and imprint pages

### Launch checklist (blocking)

- [ ] Confirm offer name, price, onsite location, response time (`TODO(Mila)` in `src/content/site.ts`)
- [x] Contact email: hello@strongwithmila.com (17 Dec 2026)
- [x] Add real photo with alt text
- [ ] Approve or edit About copy
- [ ] Replace typographic wordmark with the official logo file
- [x] Choose form service (Brevo via a Vercel function)
- [ ] Sign Brevo and Vercel DPAs; test a real submission on the live site
- [x] Enquiry confirmation email live and tested (17 Dec 2026)
- [ ] Review the Tally intake webhook, then follow docs/TALLY-INTAKE-WEBHOOK.md (Blob store, signing secret, deploy, connect Tally, synthetic test)
- [ ] Confirm the Vercel plan: the free Hobby plan is for personal/non-commercial use only
- [ ] Mention the intake confirmation email and the Tally webhook in the privacy policy (EN + DE)
- [ ] Optional: tick Preview for the Brevo settings in Vercel so preview copies can send test enquiries
- [ ] Mention the confirmation email in the privacy policy (EN + DE)
- [x] Choose host (Vercel)
- [x] Connect custom domain (strongwithmila.com)
- [ ] Add sitemap
- [ ] Write Impressum and Datenschutzerklärung; professional legal review
- [ ] Decide enquiry retention period
- [ ] Final visual QA on real phones (iOS Safari, Android Chrome)
- [ ] Limit the Brevo API key to sending only
- [ ] Decide the logo tagline and confirm the Train photo is acceptable
- [ ] Decide whether the repository stays public

## Phase 2 — after launch (ideas, not commitments)

- ~~Social share image (og:image)~~ done 2026-11-02
- Privacy-friendly analytics only if needed (cookie-free, EU-hosted)
- Optional booking link (Calendly/TidyCal) after fit-check flow is proven
- German version, human-reviewed
- ~~Testimonials section, only with real, consented quotes~~ done 2026-11-02 (carousel 2026-11-06)
