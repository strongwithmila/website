import type { APIRoute } from 'astro';
import { BREVO_API_KEY, TALLY_INTAKE_SIGNING_SECRET, BLOB_READ_WRITE_TOKEN } from 'astro:env/server';
import { intakeConfirmation } from '../../../../content/site';
import { createBrevoSender } from '../../../../lib/enquiry';
import { createBlobSentStore } from '../../../../lib/blob-sent-store';
import { handleTallyIntake } from '../../../../lib/tally-intake';

// Webhook for the Tally Client Intake Form: sends the respondent the Brevo confirmation
// (template 4). All logic and privacy rules are in src/lib/tally-intake.ts.
// Setup: docs/TALLY-INTAKE-WEBHOOK.md.
export const prerender = false;

// Brevo gets 6 seconds so the whole call stays well inside Tally's 10-second limit
const send = createBrevoSender({ timeoutMs: 6_000 });

export const POST: APIRoute = ({ request }) =>
  handleTallyIntake(request, {
    config: {
      ...intakeConfirmation,
      signingSecret: TALLY_INTAKE_SIGNING_SECRET,
      apiKey: BREVO_API_KEY,
    },
    send,
    store: BLOB_READ_WRITE_TOKEN ? createBlobSentStore(BLOB_READ_WRITE_TOKEN) : undefined,
  });
