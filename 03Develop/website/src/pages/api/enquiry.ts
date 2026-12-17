import type { APIRoute } from 'astro';
import { BREVO_API_KEY, ENQUIRY_TO_EMAIL, ENQUIRY_FROM_EMAIL } from 'astro:env/server';
import { enquiry, enquiryConfirmation } from '../../content/site';
import { createBrevoSender, createDefaultLimits, handleEnquiry } from '../../lib/enquiry';

// Runs on Vercel as a server function (not built into a static page).
export const prerender = false;

// Receives the enquiry form, emails it to Mila through Brevo (EU email service), then sends the
// visitor one confirmation email from a Brevo template. All logic is in src/lib/enquiry.ts.
// Nothing is stored or logged: the enquiry only exists in Mila's inbox.

// Created once per server instance so the rate-limit counters last between requests
const send = createBrevoSender({ timeoutMs: 10_000 });
const limits = createDefaultLimits();

export const POST: APIRoute = ({ request }) =>
  handleEnquiry(request, {
    config: {
      apiKey: BREVO_API_KEY,
      toEmail: ENQUIRY_TO_EMAIL,
      fromEmail: ENQUIRY_FROM_EMAIL,
      goals: enquiry.goals,
      confirmation: enquiryConfirmation,
    },
    send,
    limits,
  });
