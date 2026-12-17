import type { APIRoute } from 'astro';
import { BREVO_API_KEY, TALLY_INTAKE_SIGNING_SECRET, BLOB_STORE_ID, BLOB_READ_WRITE_TOKEN } from 'astro:env/server';
import { intakeConfirmation } from '../../../../content/site';
import { createBrevoSender } from '../../../../lib/enquiry';
import { createBlobSentStore, resolveBlobAuth } from '../../../../lib/blob-sent-store';
import { handleTallyIntake } from '../../../../lib/tally-intake';

// Webhook for the Tally Client Intake Form: sends the respondent the Brevo confirmation
// (template 4). All logic and privacy rules are in src/lib/tally-intake.ts.
// Setup: docs/TALLY-INTAKE-WEBHOOK.md.
export const prerender = false;

// Brevo gets 6 seconds so the whole call stays well inside Tally's 10-second limit
const send = createBrevoSender({ timeoutMs: 6_000 });

export const POST: APIRoute = ({ request }) => {
  // OIDC: Vercel's per-request token + BLOB_STORE_ID (static BLOB_READ_WRITE_TOKEN only as fallback)
  const blobAuth = resolveBlobAuth({ storeId: BLOB_STORE_ID, readWriteToken: BLOB_READ_WRITE_TOKEN }, request);
  return handleTallyIntake(request, {
    config: {
      ...intakeConfirmation,
      signingSecret: TALLY_INTAKE_SIGNING_SECRET,
      apiKey: BREVO_API_KEY,
    },
    send,
    store: blobAuth ? createBlobSentStore(blobAuth) : undefined,
  });
};
