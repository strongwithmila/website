// Enquiry form logic, kept apart from the Astro route so it can be tested on its own
// (see tests/enquiry.test.ts). The route in src/pages/api/enquiry.ts only passes in the
// private settings and the goal list.
//
// What happens on each submission:
// 1. Refuse other websites and senders who post too often (rate limit).
// 2. Drop spam (hidden "company" field) and re-check the details.
// 3. Email the enquiry to Mila through Brevo. If that fails, the visitor sees an error and can retry.
// 4. Only then send the visitor one confirmation email from a Brevo template. It carries no
//    enquiry answers. If it fails, the enquiry still counts as received: the visitor sees the
//    normal thank-you message and is not asked to send it again.
//
// Nothing is stored or logged apart from short-lived counters in memory, keyed by a one-way hash.

import { createHash } from 'node:crypto';

const BREVO_SEND_URL = 'https://api.brevo.com/v3/smtp/email';

export interface EnquiryConfig {
  apiKey?: string;
  toEmail?: string;
  fromEmail?: string;
  goals: readonly string[];
  confirmation: ConfirmationConfig;
}

export interface ConfirmationConfig {
  enabled: boolean;
  templateId: number;
  senderName: string;
  senderEmail: string;
  replyToEmail: string;
}

export interface Enquiry {
  name: string;
  email: string;
  goal: string;
  message: string;
}

export type SendResult = { ok: true } | { ok: false; status?: number; reason: string };
export type SendEmail = (apiKey: string, payload: Record<string, unknown>) => Promise<SendResult>;

export interface EnquiryDeps {
  config: EnquiryConfig;
  send?: SendEmail;
  limits?: EnquiryLimits;
  log?: (msg: string) => void;
}

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

/** One-way hash so counters never hold a readable IP or email address. */
const hashKey = (s: string) => createHash('sha256').update(s.toLowerCase()).digest('hex');

// ---------------------------------------------------------------------------
// Validation: the same checks as the form in the browser
// ---------------------------------------------------------------------------

export function validateEnquiry(data: Record<string, unknown>, goals: readonly string[]): Enquiry | null {
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  const email = typeof data.email === 'string' ? data.email.trim() : '';
  const goal = typeof data.goal === 'string' ? data.goal : '';
  const message = typeof data.message === 'string' ? data.message.trim() : '';
  const valid =
    name.length > 0 &&
    name.length <= 80 &&
    isEmail(email) &&
    email.length <= 120 &&
    goals.includes(goal) &&
    message.length <= 1500 &&
    data.consent === true;
  return valid ? { name, email, goal, message } : null;
}

// ---------------------------------------------------------------------------
// Email payloads
// ---------------------------------------------------------------------------

/** The internal notification to Mila (unchanged from before the confirmation email was added). */
export function buildNotification(e: Enquiry, toEmail: string, fromEmail: string) {
  const lines = [
    `Name: ${e.name}`,
    `Email: ${e.email}`,
    `Would most like help with: ${e.goal}`,
    '',
    e.message ? `Message:\n${e.message}` : 'No message added.',
    '',
    'The sender agreed to the privacy policy so you can reply to this enquiry.',
    'Reply to this email to answer them directly.',
  ];
  return {
    sender: { name: 'Strong with Mila website', email: fromEmail },
    to: [{ email: toEmail }],
    replyTo: { email: e.email, name: e.name },
    subject: `New coaching enquiry from ${e.name}`,
    textContent: lines.join('\n'),
    htmlContent: `<div style="font-family:sans-serif;line-height:1.6">${lines
      .map((l) => (l ? escapeHtml(l).replace(/\n/g, '<br>') : '<br>'))
      .join('<br>')}</div>`,
  };
}

/**
 * The confirmation to the visitor. Content, subject and design come from the Brevo template.
 * Only the recipient address is sent: no name, goal, message or other answers, and no params.
 * A transactional send does not add the visitor to any Brevo list or newsletter.
 */
export function buildConfirmation(visitorEmail: string, c: ConfirmationConfig) {
  return {
    templateId: c.templateId,
    sender: { name: c.senderName, email: c.senderEmail },
    replyTo: { email: c.replyToEmail, name: c.senderName },
    to: [{ email: visitorEmail }],
  };
}

// ---------------------------------------------------------------------------
// Sending through Brevo's transactional API (server only; the key never reaches the browser)
// ---------------------------------------------------------------------------

export function createBrevoSender(options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {}): SendEmail {
  const doFetch = options.fetchImpl ?? fetch;
  return async (apiKey, payload) => {
    const res = await doFetch(BREVO_SEND_URL, {
      method: 'POST',
      headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: options.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined,
    }).catch(() => null);
    if (res?.ok) return { ok: true };
    // Brevo's reason (e.g. unverified sender, blocked IP) contains no visitor details
    const reason = res ? await res.json().then((b) => b?.message ?? '', () => '') : 'network error or timeout';
    return { ok: false, status: res?.status, reason };
  };
}

// ---------------------------------------------------------------------------
// Rate limiting (in memory, per server instance)
// ---------------------------------------------------------------------------

/**
 * Counts events per key in a sliding window. Best effort: Vercel may run several instances, each
 * with its own memory, and memory is cleared when an instance stops. It still stops a single
 * sender from hammering the form or using it to send many confirmation emails to someone.
 */
export function createRateLimiter(limit: number, windowMs: number, now: () => number = Date.now) {
  const hits = new Map<string, number[]>();
  return {
    /** Records an attempt and returns false if the key is over the limit. */
    allow(key: string): boolean {
      const t = now();
      const k = hashKey(key);
      const recent = (hits.get(k) ?? []).filter((at) => t - at < windowMs);
      if (recent.length >= limit) {
        hits.set(k, recent);
        return false;
      }
      recent.push(t);
      hits.set(k, recent);
      // Keep memory small: drop keys with no recent attempts
      if (hits.size > 5000) for (const [key2, times] of hits) if (times.every((at) => t - at >= windowMs)) hits.delete(key2);
      return true;
    },
  };
}

export interface EnquiryLimits {
  /** Submissions per visitor IP address. */
  perIp: ReturnType<typeof createRateLimiter>;
  /** Confirmation emails per recipient address, so nobody gets several in a row. */
  confirmationPerRecipient: ReturnType<typeof createRateLimiter>;
}

export const createDefaultLimits = (): EnquiryLimits => ({
  perIp: createRateLimiter(5, 10 * 60 * 1000), // 5 submissions per 10 minutes
  confirmationPerRecipient: createRateLimiter(1, 60 * 60 * 1000), // 1 confirmation per hour
});

/** The visitor's IP as Vercel passes it (first address in x-forwarded-for). */
function clientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || request.headers.get('x-real-ip') || 'unknown';
}

// ---------------------------------------------------------------------------
// The request handler
// ---------------------------------------------------------------------------

export async function handleEnquiry(request: Request, deps: EnquiryDeps): Promise<Response> {
  const { config } = deps;
  const send = deps.send ?? createBrevoSender();
  const limits = deps.limits ?? createDefaultLimits();
  const log = deps.log ?? ((msg: string) => console.error(msg));

  // Only accept submissions from this website. Vercel passes the visited address in
  // x-forwarded-host, which can differ from the internal request URL.
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? new URL(request.url).host;
  if (origin && new URL(origin).host !== host) {
    log('Enquiry refused: sent from another website.');
    return json(403, { ok: false });
  }

  if (!limits.perIp.allow(clientIp(request))) {
    log('Enquiry refused: too many submissions from one address.');
    return json(429, { ok: false, error: 'rate_limited' });
  }

  let data: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
    data = parsed as Record<string, unknown>;
  } catch {
    log('Enquiry refused: the request was not valid JSON.');
    return json(400, { ok: false, error: 'invalid' });
  }

  // Spam bots fill in the hidden field; pretend it worked and send nothing
  if (typeof data.company === 'string' && data.company.trim()) return json(200, { ok: true });

  const enquiry = validateEnquiry(data, config.goals);
  if (!enquiry) {
    log('Enquiry refused: the details did not pass the checks.');
    return json(400, { ok: false, error: 'invalid' });
  }

  const { apiKey, toEmail, fromEmail } = config;
  if (!apiKey || !toEmail || !fromEmail) {
    // Names only, never the values
    const missing = Object.entries({ BREVO_API_KEY: apiKey, ENQUIRY_TO_EMAIL: toEmail, ENQUIRY_FROM_EMAIL: fromEmail })
      .filter(([, value]) => !value)
      .map(([key]) => key);
    log(`Enquiry email is not configured. Missing in Vercel: ${missing.join(', ')}.`);
    return json(503, { ok: false });
  }

  // 1. Internal notification to Mila. If this fails, the enquiry is not received: tell the visitor.
  const notified = await send(apiKey, buildNotification(enquiry, toEmail, fromEmail));
  if (!notified.ok) {
    log(`Brevo could not send the enquiry email (status ${notified.status ?? '-'}): ${notified.reason}`);
    return json(502, { ok: false });
  }

  // 2. Confirmation to the visitor. The enquiry is already safely with Mila, so a failure here is
  //    only logged and the visitor still gets a success response (no reason to send it again).
  const c = config.confirmation;
  if (c.enabled) {
    if (!limits.confirmationPerRecipient.allow(enquiry.email)) {
      log('Confirmation email skipped: one was already sent to this address within the hour.');
    } else {
      const confirmed = await send(apiKey, buildConfirmation(enquiry.email, c)).catch(
        (): SendResult => ({ ok: false, reason: 'unexpected error' }),
      );
      if (!confirmed.ok) {
        log(
          `Enquiry received, but Brevo could not send the confirmation email (template ${c.templateId}, status ${confirmed.status ?? '-'}): ${confirmed.reason}`,
        );
      }
    }
  }

  return json(200, { ok: true });
}
