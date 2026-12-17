import { defineConfig, envField } from 'astro/config';
import vercel from '@astrojs/vercel';

// SITE_URL: the site's domain (used for canonical URL and social tags). Defaults to the
// official domain, strongwithmila.com. Set SITE_URL only to override it (e.g. a preview).
// BASE_PATH: the sub-folder the site lives in, e.g. '/my-portfolio' on GitHub Pages.
export default defineConfig({
  site: process.env.SITE_URL || 'https://strongwithmila.com',
  base: process.env.BASE_PATH || '/',
  // Short links. strongwithmila.com/book forwards to the Zoho Calendar booking page.
  // To change where it goes, replace the destination URL and redeploy.
  // 302 (temporary) on purpose: browsers don't remember it, so a new Zoho link takes effect at once.
  redirects: {
    '/book': {
      status: 302,
      destination:
        'https://calendar.zoho.eu/zc/view/slot-booking/0801123e76f0588d9cc535df1bbf5e8300007f882915d33d5d4132cc142050e76307c21018f8bce312a51244d25bf48a8306b1047a5d18eb757a660987ae7e09e25d',
    },
  },
  // Pages stay static; only /api/enquiry and /api/webhooks/tally/intake run as server functions.
  adapter: vercel(),
  // Private settings for sending enquiry emails, set in Vercel (Settings → Environments).
  // Read on the server only, never sent to the browser.
  env: {
    schema: {
      BREVO_API_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),
      ENQUIRY_TO_EMAIL: envField.string({ context: 'server', access: 'secret', optional: true }),
      ENQUIRY_FROM_EMAIL: envField.string({ context: 'server', access: 'secret', optional: true }),
      // Tally Client Intake Form webhook (src/pages/api/webhooks/tally/intake.ts)
      TALLY_INTAKE_SIGNING_SECRET: envField.string({ context: 'server', access: 'secret', optional: true }),
      // Duplicate protection (private Blob store). Vercel adds BLOB_STORE_ID when the store is
      // connected and authenticates with OIDC; BLOB_READ_WRITE_TOKEN is only for older connections.
      BLOB_STORE_ID: envField.string({ context: 'server', access: 'secret', optional: true }),
      BLOB_READ_WRITE_TOKEN: envField.string({ context: 'server', access: 'secret', optional: true }),
    },
  },
});
