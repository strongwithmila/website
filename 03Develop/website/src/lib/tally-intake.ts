// Tally Client Intake Form → confirmation email (Brevo template 4).
// The route src/pages/api/webhooks/tally/intake.ts passes in the settings; tests in
// tests/tally-intake.test.ts. Setup steps: docs/TALLY-INTAKE-WEBHOOK.md.
//
// The intake form holds health, nutrition and cycle answers. This code therefore:
// - never stores or logs the payload, and never logs the respondent's email address;
// - reads only the form ID, submission ID, the email field and the preferred-name field, then
//   drops the rest;
// - sends Brevo only the recipient address, the template ID and the preferred name (as
//   params.FIRSTNAME, Mila's decision of 17 Dec 2026). No other answers.
// - stores only a one-way hash of the submission ID, which Vercel Blob deletes after 30 days.
//
// Flow for each webhook call (Tally waits at most 10 seconds and retries a failed call after
// 5 min, 30 min, 1 h, 6 h and 1 day):
// 1. Check the Tally-Signature (HMAC-SHA256 of the body with the signing secret). Wrong → 401.
// 2. Ignore other events, other forms and submissions without a valid email (200, nothing sent:
//    a retry would not change the result).
// 3. Already confirmed this submission? → 200, nothing sent.
// 4. Send the Brevo template. Failure → 502, so Tally tries again later.
// 5. Remember the submission (hash only) so retries and repeats do not send a second email.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { SendEmail } from './enquiry';

export interface IntakeConfig {
  /** false: answer Tally without sending (switch in site.ts). */
  enabled?: boolean;
  signingSecret?: string;
  apiKey?: string;
  formId: string;
  /** The email question's key or ID, as Tally shows it (e.g. "question_ab12Cd" or its ID). */
  emailFieldId: string;
  /** The preferred-name question, found by its label (or key/ID if given). Omit to send no name. */
  nameField?: { label?: string; id?: string };
  templateId: number;
  senderName: string;
  senderEmail: string;
  replyToEmail: string;
}

/** Remembers which submissions were already confirmed. Implemented with Vercel Blob in the route. */
export interface SentStore {
  has(key: string): Promise<boolean>;
  mark(key: string): Promise<void>;
}

export interface IntakeDeps {
  config: IntakeConfig;
  send: SendEmail;
  store?: SentStore;
  log?: (msg: string) => void;
}

/** Tally payloads are small; anything far larger is not a genuine submission. */
const MAX_BODY_BYTES = 512 * 1024;

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const isEmail = (s: string) => s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

/** Hash used as the duplicate-protection key: says nothing about the person or the answers. */
export const submissionKey = (formId: string, submissionId: string) =>
  createHash('sha256').update(`tally:${formId}:${submissionId}`).digest('hex');

// ---------------------------------------------------------------------------
// Signature
// ---------------------------------------------------------------------------

const sign = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest();

/**
 * Tally sends base64(HMAC-SHA256(payload, signing secret)) in the Tally-Signature header.
 * Tally's own example signs JSON.stringify(payload), which is also the raw body Tally sends;
 * both forms are checked so either way of computing it is accepted. Compared in constant time.
 */
export function verifyTallySignature(rawBody: string, header: string | null, secret: string): boolean {
  if (!header) return false;
  let given: Buffer;
  try {
    given = Buffer.from(header.trim(), 'base64');
  } catch {
    return false;
  }
  if (given.length !== 32) return false;
  const candidates = [rawBody];
  try {
    const reserialized = JSON.stringify(JSON.parse(rawBody));
    if (reserialized !== rawBody) candidates.push(reserialized);
  } catch {
    // Not JSON: only the raw body can match
  }
  return candidates.some((c) => timingSafeEqual(sign(secret, c), given));
}

// ---------------------------------------------------------------------------
// Reading the payload (only the three values needed)
// ---------------------------------------------------------------------------

interface TallyField {
  key?: unknown;
  label?: unknown;
  type?: unknown;
  value?: unknown;
}

/** Tally keys look like "question_ab12Cd" or "question_ab12Cd_<uuid>"; accept the ID in any of these forms. */
const fieldMatches = (key: string, id: string) =>
  key === id || key === `question_${id}` || key.endsWith(`_${id}`);

export function findRespondentEmail(fields: unknown, emailFieldId: string): string | null {
  if (!Array.isArray(fields)) return null;
  const field = (fields as TallyField[]).find((f) => typeof f?.key === 'string' && fieldMatches(f.key, emailFieldId));
  const value = typeof field?.value === 'string' ? field.value.trim() : '';
  return isEmail(value) ? value : null;
}

/** Compare question labels without case, punctuation or extra spaces ("Preferred name?" = "preferred name"). */
const normalise = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The respondent's preferred name, from the question with that label (or key/ID). Trimmed, at most
 * 60 characters, and stripped of characters that could be read as markup in the email template.
 */
export function findPreferredName(fields: unknown, nameField: IntakeConfig['nameField']): string | null {
  if (!Array.isArray(fields) || !nameField || (!nameField.label && !nameField.id)) return null;
  const field = (fields as TallyField[]).find((f) => {
    if (nameField.id && typeof f?.key === 'string' && fieldMatches(f.key, nameField.id)) return true;
    return !!nameField.label && typeof f?.label === 'string' && normalise(f.label) === normalise(nameField.label);
  });
  if (typeof field?.value !== 'string') return null;
  // Remove control characters and anything markup-like, then tidy spaces
  const clean = field.value.replace(/[\u0000-\u001f\u007f<>{}\[\]"\\]/g, '').replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, 60).trim() : null;
}

/** Field keys and types only (never labels or answers), to help find the right email field. */
const describeFields = (fields: unknown) =>
  Array.isArray(fields)
    ? (fields as TallyField[])
        .filter((f) => f?.type === 'INPUT_EMAIL')
        .map((f) => String(f.key))
        .join(', ') || 'none'
    : 'none';

// ---------------------------------------------------------------------------
// Brevo payload
// ---------------------------------------------------------------------------

/**
 * Only the recipient address, the template and, if given, the preferred name as params.FIRSTNAME.
 * No other answers. A transactional send does not subscribe anyone to a list. The two tracking flags ask Brevo not to track this
 * recipient where the account supports it (removeTrackingPixel: Enterprise plans only;
 * contactPixelTrackingConsent: only if per-contact tracking consent is switched on). Both are
 * accepted and ignored otherwise.
 */
export function buildIntakeConfirmation(email: string, c: IntakeConfig, firstName?: string | null) {
  return {
    templateId: c.templateId,
    sender: { name: c.senderName, email: c.senderEmail },
    replyTo: { email: c.replyToEmail, name: c.senderName },
    to: [{ email, contactPixelTrackingConsent: false, removeTrackingPixel: true }],
    tags: ['intake-confirmation'],
    ...(firstName ? { params: { FIRSTNAME: firstName } } : {}),
  };
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export async function handleTallyIntake(request: Request, deps: IntakeDeps): Promise<Response> {
  const { config, send } = deps;
  const log = deps.log ?? ((msg: string) => console.error(msg));

  if (!config.signingSecret) {
    log('Intake webhook is not configured: TALLY_INTAKE_SIGNING_SECRET is missing in Vercel.');
    return json(503, { ok: false });
  }

  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_BYTES) {
    log('Intake webhook refused: request too large.');
    return json(413, { ok: false });
  }
  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody) > MAX_BODY_BYTES) {
    log('Intake webhook refused: request too large.');
    return json(413, { ok: false });
  }

  if (!verifyTallySignature(rawBody, request.headers.get('tally-signature'), config.signingSecret)) {
    log('Intake webhook refused: missing or invalid Tally signature.');
    return json(401, { ok: false });
  }

  let payload: { eventType?: unknown; data?: { formId?: unknown; submissionId?: unknown; responseId?: unknown; fields?: unknown } };
  try {
    payload = JSON.parse(rawBody);
  } catch {
    log('Intake webhook refused: signed body is not valid JSON.');
    return json(400, { ok: false });
  }

  // From here on, permanent problems answer 200 so Tally does not retry something that cannot succeed.
  if (payload?.eventType !== 'FORM_RESPONSE') {
    log('Intake webhook ignored: not a form response event.');
    return json(200, { ok: true, ignored: 'event' });
  }
  const data = payload.data ?? {};
  if (data.formId !== config.formId) {
    log('Intake webhook ignored: submission from another form.');
    return json(200, { ok: true, ignored: 'form' });
  }
  const submissionId =
    typeof data.submissionId === 'string' && data.submissionId
      ? data.submissionId
      : typeof data.responseId === 'string' && data.responseId
        ? data.responseId
        : '';
  if (!submissionId || submissionId.length > 100) {
    log('Intake webhook ignored: no submission ID.');
    return json(200, { ok: true, ignored: 'submission' });
  }
  const email = findRespondentEmail(data.fields, config.emailFieldId);
  if (!email) {
    log(
      `Intake webhook ignored: no valid email in field "${config.emailFieldId}". Email fields in this form: ${describeFields(data.fields)}.`,
    );
    return json(200, { ok: true, ignored: 'email' });
  }
  const firstName = findPreferredName(data.fields, config.nameField);
  if (!firstName && config.nameField) {
    log(`Intake confirmation will use the template's default greeting: no answer found for "${config.nameField.label ?? config.nameField.id}".`);
  }
  // Drop the answers as early as possible
  data.fields = undefined;

  if (config.enabled === false) {
    log('Intake confirmation switched off in site.ts; nothing sent.');
    return json(200, { ok: true, ignored: 'disabled' });
  }

  if (!config.apiKey) {
    log('Intake confirmation not sent: BREVO_API_KEY is missing in Vercel.');
    return json(503, { ok: false });
  }
  if (!deps.store) {
    log('Intake confirmation not sent: duplicate protection is not configured (BLOB_STORE_ID missing: connect the Blob store).');
    return json(503, { ok: false });
  }

  const key = submissionKey(config.formId, submissionId);
  const ref = key.slice(0, 8); // short, non-identifying reference for the logs

  try {
    if (await deps.store.has(key)) {
      log(`Intake confirmation already sent for submission ${ref}; nothing to do.`);
      return json(200, { ok: true, duplicate: true });
    }
  } catch (err) {
    // Without the check a retry could send a second email; let Tally try again later instead
    log(`Intake confirmation postponed: duplicate check failed (${err instanceof Error ? err.name : 'error'}).`);
    return json(503, { ok: false });
  }

  const sent = await send(config.apiKey, buildIntakeConfirmation(email, config, firstName)).catch(
    () => ({ ok: false as const, reason: 'unexpected error' }),
  );
  if (!sent.ok) {
    log(
      `Brevo could not send the intake confirmation (template ${config.templateId}, submission ${ref}, status ${(sent as { status?: number }).status ?? '-'}): ${sent.reason}. Tally will retry.`,
    );
    return json(502, { ok: false });
  }

  try {
    await deps.store.mark(key);
  } catch (err) {
    // The email went out; answer 200 so Tally does not resend. Only a later retry could duplicate.
    log(`Intake confirmation sent for ${ref}, but it could not be recorded (${err instanceof Error ? err.name : 'error'}).`);
  }
  return json(200, { ok: true });
}
