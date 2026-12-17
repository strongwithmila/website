// Tests for the Tally intake webhook. Run with: npm test
// Synthetic data only: every name, answer and address below is made up. No real emails are sent
// and no real storage is used (Brevo and Vercel Blob are replaced by fakes).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  buildIntakeConfirmation,
  findPreferredName,
  findRespondentEmail,
  handleTallyIntake,
  submissionKey,
  verifyTallySignature,
  type IntakeConfig,
  type SentStore,
} from '../src/lib/tally-intake.ts';
import type { SendResult } from '../src/lib/enquiry.ts';

const SECRET = 'test-signing-secret-not-real';
const API_KEY = 'test-brevo-key-not-real';
const EMAIL_FIELD = '5306776c-970f-4b96-8e34-1c01ba8f3f78';
const RESPONDENT = 'synthetic.client@example.test';
const SENSITIVE = 'SYNTHETIC-HEALTH-ANSWER: irregular cycle, knee pain';

const config = (overrides: Partial<IntakeConfig> = {}): IntakeConfig => ({
  enabled: true,
  signingSecret: SECRET,
  apiKey: API_KEY,
  formId: 'yPbN4W',
  emailFieldId: EMAIL_FIELD,
  nameField: { label: 'Preferred name' },
  templateId: 4,
  senderName: 'Mila | Coaching',
  senderEmail: 'coaching@example.test',
  replyToEmail: 'coaching@example.test',
  ...overrides,
});

const payload = (overrides: { formId?: string; submissionId?: string; emailKey?: string; email?: string; eventType?: string; preferredName?: string | null } = {}) => ({
  eventId: '00000000-0000-4000-8000-000000000001',
  eventType: overrides.eventType ?? 'FORM_RESPONSE',
  createdAt: '2026-12-17T12:00:00.000Z',
  data: {
    responseId: overrides.submissionId ?? 'synth01',
    submissionId: overrides.submissionId ?? 'synth01',
    respondentId: 'synthR1',
    formId: overrides.formId ?? 'yPbN4W',
    formName: 'Strong with Mila — Client Intake Form',
    createdAt: '2026-12-17T12:00:00.000Z',
    fields: [
      { key: 'question_aaa111', label: 'Full legal name', type: 'INPUT_TEXT', value: 'Synthetic Client' },
      ...(overrides.preferredName === null
        ? []
        : [{ key: 'question_ppp000', label: 'Preferred name', type: 'INPUT_TEXT', value: overrides.preferredName ?? 'Synthname' }]),
      { key: overrides.emailKey ?? `question_${EMAIL_FIELD}`, label: 'Email', type: 'INPUT_EMAIL', value: overrides.email ?? RESPONDENT },
      { key: 'question_bbb222', label: 'Health notes', type: 'TEXTAREA', value: SENSITIVE },
      { key: 'question_ccc333', label: 'Emergency contact email', type: 'INPUT_EMAIL', value: 'other.person@example.test' },
    ],
  },
});

const signature = (body: string, secret = SECRET) => createHmac('sha256', secret).update(body).digest('base64');

const request = (body: unknown, opts: { signature?: string | null } = {}) => {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const sig = opts.signature === undefined ? signature(raw) : opts.signature;
  if (sig !== null) headers['Tally-Signature'] = sig;
  return new Request('https://strongwithmila.test/api/webhooks/tally/intake', { method: 'POST', headers, body: raw });
};

function fakeSend(...results: SendResult[]) {
  const calls: Array<Record<string, any>> = [];
  const send = async (_key: string, p: Record<string, unknown>) => {
    calls.push(p);
    return results.shift() ?? { ok: true as const };
  };
  return { send, calls };
}

function memoryStore(): SentStore & { keys: Set<string> } {
  const keys = new Set<string>();
  return { keys, has: async (k) => keys.has(k), mark: async (k) => void keys.add(k) };
}

const run = async (req: Request, opts: { send?: ReturnType<typeof fakeSend>; store?: SentStore | null; cfg?: IntakeConfig } = {}) => {
  const logs: string[] = [];
  const fake = opts.send ?? fakeSend();
  const res = await handleTallyIntake(req, {
    config: opts.cfg ?? config(),
    send: fake.send,
    store: opts.store === null ? undefined : (opts.store ?? memoryStore()),
    log: (m) => logs.push(m),
  });
  return { res, logs, calls: fake.calls, body: await res.clone().json() };
};

// --- Happy path ------------------------------------------------------------------------------

test('a signed submission from the intake form sends Brevo template 4 to the respondent only', async () => {
  const store = memoryStore();
  const { res, calls } = await run(request(payload()), { store });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    templateId: 4,
    sender: { name: 'Mila | Coaching', email: 'coaching@example.test' },
    replyTo: { email: 'coaching@example.test', name: 'Mila | Coaching' },
    to: [{ email: RESPONDENT, contactPixelTrackingConsent: false, removeTrackingPixel: true }],
    tags: ['intake-confirmation'],
    params: { FIRSTNAME: 'Synthname' },
  });
  assert.ok(store.keys.has(submissionKey('yPbN4W', 'synth01')), 'submission recorded');
});

test('only the preferred name reaches Brevo: no other answers, full name or other addresses', async () => {
  const { calls } = await run(request(payload()));
  assert.deepEqual(Object.keys(calls[0].params), ['FIRSTNAME']);
  const sent = JSON.stringify(calls);
  for (const s of [SENSITIVE, 'Synthetic Client', 'other.person@example.test', 'synth01', 'listIds']) {
    assert.ok(!sent.includes(s), `leaked to Brevo: ${s}`);
  }
});

test('nothing sensitive is logged or returned, on success or failure', async () => {
  for (const send of [fakeSend(), fakeSend({ ok: false, status: 500, reason: 'Server error' })]) {
    const { logs, body } = await run(request(payload()), { send });
    const all = logs.join('\n') + JSON.stringify(body);
    for (const s of [SENSITIVE, RESPONDENT, 'Synthetic Client', 'Synthname', API_KEY, SECRET, 'synth01']) {
      assert.ok(!all.includes(s), `leaked: ${s}`);
    }
  }
});

// --- Signature -------------------------------------------------------------------------------

test('missing, wrong or tampered signatures are refused with 401 and send nothing', async () => {
  const raw = JSON.stringify(payload());
  for (const sig of [null, '', 'not-base64!!', signature(raw, 'wrong-secret'), signature(raw + ' ')]) {
    const { res, calls } = await run(request(raw, { signature: sig }));
    assert.equal(res.status, 401);
    assert.equal(calls.length, 0);
  }
  // Body changed after signing
  const tampered = raw.replace(RESPONDENT, 'attacker@example.test');
  const { res } = await run(request(tampered, { signature: signature(raw) }));
  assert.equal(res.status, 401);
});

test('signature check accepts Tally’s JSON.stringify form even if the body has extra whitespace', () => {
  const p = payload();
  const pretty = JSON.stringify(p, null, 2);
  assert.equal(verifyTallySignature(pretty, signature(JSON.stringify(p)), SECRET), true);
  assert.equal(verifyTallySignature(pretty, signature(pretty), SECRET), true);
});

test('without a signing secret configured the webhook refuses with 503', async () => {
  const { res, calls, logs } = await run(request(payload()), { cfg: config({ signingSecret: undefined }) });
  assert.equal(res.status, 503);
  assert.equal(calls.length, 0);
  assert.match(logs[0], /TALLY_INTAKE_SIGNING_SECRET is missing/);
});

// --- Form, event and email checks ------------------------------------------------------------

test('a correctly signed submission from another form is ignored (200, so Tally does not retry)', async () => {
  const { res, calls, body } = await run(request(payload({ formId: 'OtherF1' })));
  assert.equal(res.status, 200);
  assert.equal(body.ignored, 'form');
  assert.equal(calls.length, 0);
});

test('other event types are ignored', async () => {
  const { res, calls } = await run(request(payload({ eventType: 'SOMETHING_ELSE' })));
  assert.equal(res.status, 200);
  assert.equal(calls.length, 0);
});

test('a missing or invalid respondent email sends nothing and logs only field keys', async () => {
  for (const p of [payload({ email: 'not-an-email' }), payload({ email: '' }), payload({ emailKey: 'question_zzz999' })]) {
    const { res, calls, logs } = await run(request(p));
    assert.equal(res.status, 200);
    assert.equal(calls.length, 0);
    assert.match(logs[0], /no valid email/);
    assert.ok(!logs[0].includes('other.person@example.test'));
  }
});

test('the email field is found by its plain ID, question_ID or a key ending in the ID', () => {
  const fields = (key: string) => [{ key, type: 'INPUT_EMAIL', value: RESPONDENT }];
  assert.equal(findRespondentEmail(fields(EMAIL_FIELD), EMAIL_FIELD), RESPONDENT);
  assert.equal(findRespondentEmail(fields(`question_${EMAIL_FIELD}`), EMAIL_FIELD), RESPONDENT);
  assert.equal(findRespondentEmail(fields(`question_ab12Cd_${EMAIL_FIELD}`), EMAIL_FIELD), RESPONDENT);
  assert.equal(findRespondentEmail(fields('question_ab12Cd'), 'ab12Cd'), RESPONDENT);
  // Never falls back to another email question (e.g. an emergency contact)
  assert.equal(findRespondentEmail(fields('question_other'), EMAIL_FIELD), null);
});

test('a signed body that is not JSON is refused', async () => {
  const { res, calls } = await run(request('{oops'));
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
});

test('oversized requests are refused before anything else', async () => {
  const big = JSON.stringify({ ...payload(), padding: 'x'.repeat(600 * 1024) });
  const { res, calls } = await run(request(big));
  assert.equal(res.status, 413);
  assert.equal(calls.length, 0);
});

// --- Duplicates and retries ------------------------------------------------------------------

test('the same submission delivered twice (e.g. a Tally retry) sends only one email', async () => {
  const store = memoryStore();
  const send = fakeSend();
  const first = await run(request(payload()), { store, send });
  const second = await run(request(payload()), { store, send });
  assert.equal(first.res.status, 200);
  assert.equal(second.res.status, 200);
  assert.equal(second.body.duplicate, true);
  assert.equal(send.calls.length, 1);
});

test('different submissions each get their confirmation', async () => {
  const store = memoryStore();
  const send = fakeSend();
  await run(request(payload({ submissionId: 'synth01' })), { store, send });
  await run(request(payload({ submissionId: 'synth02' })), { store, send });
  assert.equal(send.calls.length, 2);
});

test('a Brevo failure returns 502 so Tally retries, and the retry then sends it', async () => {
  const store = memoryStore();
  const send = fakeSend({ ok: false, status: 400, reason: 'Template not active' });
  const failed = await run(request(payload()), { store, send });
  assert.equal(failed.res.status, 502);
  assert.match(failed.logs.join('\n'), /could not send the intake confirmation \(template 4, submission [0-9a-f]{8}, status 400\)/);
  assert.equal(store.keys.size, 0, 'a failed send is not recorded');
  const retry = await run(request(payload()), { store, send });
  assert.equal(retry.res.status, 200);
  assert.equal(send.calls.length, 2);
  assert.equal(store.keys.size, 1);
});

test('a Brevo call that throws is treated as a failure, not a crash', async () => {
  const logs: string[] = [];
  const res = await handleTallyIntake(request(payload()), {
    config: config(),
    send: async () => {
      throw new Error('boom');
    },
    store: memoryStore(),
    log: (m) => logs.push(m),
  });
  assert.equal(res.status, 502);
});

test('if the duplicate check is unavailable, nothing is sent and Tally is asked to retry', async () => {
  const send = fakeSend();
  const broken: SentStore = {
    has: async () => {
      throw Object.assign(new Error('down'), { name: 'BlobServiceNotAvailable' });
    },
    mark: async () => {},
  };
  const { res, logs } = await run(request(payload()), { store: broken, send });
  assert.equal(res.status, 503);
  assert.equal(send.calls.length, 0);
  assert.match(logs[0], /duplicate check failed \(BlobServiceNotAvailable\)/);
});

test('if recording fails after a successful send, Tally still gets 200 so it does not resend', async () => {
  const store: SentStore = {
    has: async () => false,
    mark: async () => {
      throw new Error('write failed');
    },
  };
  const { res, calls, logs } = await run(request(payload()), { store });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  assert.match(logs[0], /could not be recorded/);
});

test('without the Blob store or Brevo key configured, nothing is sent and Tally retries', async () => {
  assert.equal((await run(request(payload()), { store: null })).res.status, 503);
  assert.equal((await run(request(payload()), { cfg: config({ apiKey: undefined }) })).res.status, 503);
});

test('switching it off in site.ts answers 200 without sending', async () => {
  const { res, calls } = await run(request(payload()), { cfg: config({ enabled: false }) });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 0);
});

test('duplicate key is a hash: it reveals neither the form nor the submission ID', () => {
  const key = submissionKey('yPbN4W', 'synth01');
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.notEqual(key, submissionKey('yPbN4W', 'synth02'));
  assert.ok(!buildIntakeConfirmation(RESPONDENT, config()).tags.join('').includes('synth'));
});

// --- Preferred name ---------------------------------------------------------------------------

test('the preferred name is found by its label, ignoring case and punctuation', () => {
  const fields = (label: string) => [{ key: 'question_x1', label, type: 'INPUT_TEXT', value: 'Synthname' }];
  for (const label of ['Preferred name', 'preferred name', 'Preferred name?', '  Preferred  Name * ']) {
    assert.equal(findPreferredName(fields(label), { label: 'Preferred name' }), 'Synthname', label);
  }
  assert.equal(findPreferredName(fields('Full legal name'), { label: 'Preferred name' }), null);
  assert.equal(findPreferredName(fields('Preferred name'), undefined), null);
  // A key or ID works too
  assert.equal(findPreferredName(fields('Anything'), { id: 'x1' }), 'Synthname');
});

test('the preferred name is tidied before it goes to Brevo', () => {
  const name = (value: string) => findPreferredName([{ key: 'k', label: 'Preferred name', type: 'INPUT_TEXT', value }], { label: 'Preferred name' });
  assert.equal(name('  Synth   Name  '), 'Synth Name');
  assert.equal(name('<b>Synth</b>{{x}}'), 'bSynth/bx');
  assert.equal(name('Zoë-Ann'), 'Zoë-Ann');
  assert.equal(name('x'.repeat(100))!.length, 60);
  assert.equal(name('   '), null);
});

test('without a preferred name the email is still sent, with no params', async () => {
  for (const p of [payload({ preferredName: null }), payload({ preferredName: '' })]) {
    const { res, calls, logs } = await run(request(p));
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1);
    assert.ok(!('params' in calls[0]));
    assert.match(logs.join('\n'), /default greeting/);
  }
});

// --- Blob store authentication (OIDC) ----------------------------------------------------------

import { BlobNotFoundError } from '@vercel/blob';
import { createBlobSentStore, resolveBlobAuth, type BlobApi } from '../src/lib/blob-sent-store.ts';

test('Blob auth prefers OIDC (store ID + per-request token) and needs no static token', () => {
  const req = (h: Record<string, string> = {}) => new Request('https://x.test', { headers: h });
  assert.deepEqual(resolveBlobAuth({ storeId: 'store_synth' }, req({ 'x-vercel-oidc-token': 'oidc.synth.jwt' })), {
    storeId: 'store_synth',
    oidcToken: 'oidc.synth.jwt',
  });
  // Header missing: the SDK finds the token itself
  assert.deepEqual(resolveBlobAuth({ storeId: 'store_synth' }, req()), { storeId: 'store_synth' });
  // OIDC wins over an old static token
  assert.deepEqual(resolveBlobAuth({ storeId: 'store_synth', readWriteToken: 'vercel_blob_rw_synth' }, req()), { storeId: 'store_synth' });
  assert.deepEqual(resolveBlobAuth({ readWriteToken: 'vercel_blob_rw_synth' }), { token: 'vercel_blob_rw_synth' });
  assert.equal(resolveBlobAuth({}), null);
});

test('the Blob store passes OIDC credentials and writes private, self-deleting markers', async () => {
  const calls: Array<{ fn: string; path: string; opts: any }> = [];
  let exists = false;
  const api = {
    head: async (path: string, opts: any) => {
      calls.push({ fn: 'head', path, opts });
      if (!exists) throw new BlobNotFoundError();
      return {} as any;
    },
    put: async (path: string, _body: unknown, opts: any) => {
      calls.push({ fn: 'put', path, opts });
      exists = true;
      return {} as any;
    },
  } as unknown as BlobApi;
  const store = createBlobSentStore({ storeId: 'store_synth', oidcToken: 'oidc.synth.jwt' }, api);
  const key = 'a'.repeat(64);
  assert.equal(await store.has(key), false);
  await store.mark(key);
  assert.equal(await store.has(key), true);
  const put = calls.find((c) => c.fn === 'put')!;
  assert.equal(put.path, `tally-intake-sent/${key}`);
  assert.equal(put.opts.storeId, 'store_synth');
  assert.equal(put.opts.oidcToken, 'oidc.synth.jwt');
  assert.equal(put.opts.token, undefined);
  assert.equal(put.opts.access, 'private');
  assert.equal(put.opts.ttlDays, 30);
  assert.equal(calls[0].opts.storeId, 'store_synth');
});

test('Blob errors other than "not found" are passed on (so Tally retries instead of risking a duplicate)', async () => {
  const api = {
    head: async () => {
      throw new Error('service unavailable');
    },
    put: async () => ({}) as any,
  } as unknown as BlobApi;
  await assert.rejects(createBlobSentStore({ storeId: 'store_synth' }, api).has('b'.repeat(64)), /service unavailable/);
});
