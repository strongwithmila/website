// Tests for the enquiry form's server logic. Run with: npm test
// Uses Node's built-in test runner; no real emails are sent (Brevo is replaced by a fake).
// All names and addresses below are made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConfirmation,
  createBrevoSender,
  createRateLimiter,
  handleEnquiry,
  type EnquiryConfig,
  type EnquiryLimits,
  type SendResult,
} from '../src/lib/enquiry.ts';

const GOALS = ['Build strength & confidence in the gym', 'Not sure yet, I’d like to talk'];
const API_KEY = 'test-key-not-real';

const config = (overrides: Partial<EnquiryConfig> = {}): EnquiryConfig => ({
  apiKey: API_KEY,
  toEmail: 'inbox@example.test',
  fromEmail: 'website@example.test',
  goals: GOALS,
  confirmation: {
    enabled: true,
    templateId: 1,
    senderName: 'Strong with Mila',
    senderEmail: 'hello@example.test',
    replyToEmail: 'hello@example.test',
  },
  ...overrides,
});

const validBody = {
  name: 'Test Visitor',
  email: 'visitor@example.test',
  goal: GOALS[0],
  message: 'A private message that must stay out of the confirmation.',
  consent: true,
  company: '',
};

const request = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('https://strongwithmila.test/api/enquiry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.7', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

/** A fake Brevo that records every send; results are taken in order (default: success). */
function fakeSend(...results: SendResult[]) {
  const calls: Array<{ apiKey: string; payload: Record<string, any> }> = [];
  const send = async (apiKey: string, payload: Record<string, unknown>) => {
    calls.push({ apiKey, payload });
    return results.shift() ?? { ok: true as const };
  };
  return { send, calls };
}

const freshLimits = (): EnquiryLimits => ({
  perIp: createRateLimiter(5, 600_000),
  confirmationPerRecipient: createRateLimiter(1, 3_600_000),
});

const run = (req: Request, send: ReturnType<typeof fakeSend>['send'], opts: { limits?: EnquiryLimits; cfg?: EnquiryConfig } = {}) => {
  const logs: string[] = [];
  const res = handleEnquiry(req, {
    config: opts.cfg ?? config(),
    send,
    limits: opts.limits ?? freshLimits(),
    log: (m) => logs.push(m),
  });
  return { res, logs };
};

test('a valid enquiry sends the notification to Mila first, then one confirmation to the visitor', async () => {
  const fake = fakeSend();
  const { res } = run(request(validBody), fake.send);
  const r = await res;
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(fake.calls.length, 2);

  const [notification, confirmation] = fake.calls.map((c) => c.payload);
  // Internal notification unchanged: to Mila's inbox, reply goes to the visitor, contains the answers
  assert.deepEqual(notification.to, [{ email: 'inbox@example.test' }]);
  assert.deepEqual(notification.sender, { name: 'Strong with Mila website', email: 'website@example.test' });
  assert.deepEqual(notification.replyTo, { email: 'visitor@example.test', name: 'Test Visitor' });
  assert.match(notification.textContent, /A private message/);

  // Confirmation: Brevo template 1, to the visitor only, from and reply-to Strong with Mila
  assert.deepEqual(confirmation, {
    templateId: 1,
    sender: { name: 'Strong with Mila', email: 'hello@example.test' },
    replyTo: { email: 'hello@example.test', name: 'Strong with Mila' },
    to: [{ email: 'visitor@example.test' }],
  });
});

test('the confirmation carries none of the enquiry answers', () => {
  const payload = JSON.stringify(buildConfirmation('visitor@example.test', config().confirmation));
  for (const secret of [validBody.name, validBody.goal, validBody.message]) assert.ok(!payload.includes(secret));
  assert.ok(!payload.includes('params'));
  assert.ok(!payload.includes('listIds'));
});

test('if the notification to Mila fails, the visitor gets an error and no confirmation is sent', async () => {
  const fake = fakeSend({ ok: false, status: 401, reason: 'Key not found' });
  const { res, logs } = run(request(validBody), fake.send);
  assert.equal((await res).status, 502);
  assert.equal(fake.calls.length, 1);
  assert.match(logs.join('\n'), /could not send the enquiry email/);
});

test('if only the confirmation fails, the enquiry still counts as received', async () => {
  const fake = fakeSend({ ok: true }, { ok: false, status: 400, reason: 'Template not active' });
  const { res, logs } = run(request(validBody), fake.send);
  const r = await res;
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  assert.match(logs.join('\n'), /could not send the confirmation email \(template 1, status 400\)/);
});

test('a confirmation that throws is caught and does not break the response', async () => {
  let n = 0;
  const send = async () => {
    if (n++ === 0) return { ok: true as const };
    throw new Error('boom');
  };
  const { res } = run(request(validBody), send);
  assert.equal((await res).status, 200);
});

test('logs never contain the visitor details or the API key', async () => {
  const fake = fakeSend({ ok: true }, { ok: false, status: 500, reason: 'Server error' });
  const { res, logs } = run(request(validBody), fake.send);
  const body = await (await res).text();
  const all = logs.join('\n') + body;
  for (const secret of [validBody.name, validBody.email, validBody.message, API_KEY, '203.0.113.7']) {
    assert.ok(!all.includes(secret), `leaked: ${secret}`);
  }
});

test('honeypot submissions get a fake success and send nothing', async () => {
  const fake = fakeSend();
  const { res } = run(request({ ...validBody, company: 'Spam Ltd' }), fake.send);
  assert.equal((await res).status, 200);
  assert.equal(fake.calls.length, 0);
});

test('invalid details are refused and send nothing', async () => {
  for (const bad of [
    { ...validBody, email: 'not-an-email' },
    { ...validBody, name: '' },
    { ...validBody, goal: 'Something else' },
    { ...validBody, consent: false },
    { ...validBody, message: 'x'.repeat(1501) },
  ]) {
    const fake = fakeSend();
    const { res } = run(request(bad), fake.send);
    assert.equal((await res).status, 400);
    assert.equal(fake.calls.length, 0);
  }
  const fake = fakeSend();
  assert.equal((await run(request('{not json'), fake.send).res).status, 400);
  assert.equal((await run(request('null'), fake.send).res).status, 400);
});

test('submissions from another website are refused', async () => {
  const fake = fakeSend();
  const { res } = run(request(validBody, { origin: 'https://evil.example', host: 'strongwithmila.test' }), fake.send);
  assert.equal((await res).status, 403);
  assert.equal(fake.calls.length, 0);
});

test('missing settings return 503 and name the setting, not its value', async () => {
  const fake = fakeSend();
  const { res, logs } = run(request(validBody), fake.send, { cfg: config({ apiKey: undefined }) });
  assert.equal((await res).status, 503);
  assert.equal(fake.calls.length, 0);
  assert.match(logs[0], /Missing in Vercel: BREVO_API_KEY\./);
});

test('one IP address is limited to 5 submissions in 10 minutes', async () => {
  const fake = fakeSend();
  const limits = freshLimits();
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++) {
    const body = { ...validBody, email: `visitor${i}@example.test` };
    statuses.push((await run(request(body), fake.send, { limits }).res).status);
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
  // Another address is not affected
  const other = await run(request(validBody, { 'x-forwarded-for': '198.51.100.2' }), fake.send, { limits }).res;
  assert.equal(other.status, 200);
});

test('the same email address gets at most one confirmation per hour', async () => {
  const fake = fakeSend();
  const limits = freshLimits();
  await run(request(validBody), fake.send, { limits }).res;
  const second = await run(request({ ...validBody, email: 'VISITOR@example.test' }, { 'x-forwarded-for': '198.51.100.9' }), fake.send, { limits }).res;
  assert.equal(second.status, 200);
  const confirmations = fake.calls.filter((c) => 'templateId' in c.payload);
  const notifications = fake.calls.filter((c) => !('templateId' in c.payload));
  assert.equal(notifications.length, 2, 'Mila still receives both enquiries');
  assert.equal(confirmations.length, 1, 'the visitor is not sent a second confirmation');
});

test('confirmation can be switched off without affecting the notification', async () => {
  const fake = fakeSend();
  const cfg = config();
  cfg.confirmation = { ...cfg.confirmation, enabled: false };
  const { res } = run(request(validBody), fake.send, { cfg });
  assert.equal((await res).status, 200);
  assert.equal(fake.calls.length, 1);
  assert.ok(!('templateId' in fake.calls[0].payload));
});

test('the rate limiter forgets attempts once the window has passed', () => {
  let now = 0;
  const limiter = createRateLimiter(1, 1000, () => now);
  assert.equal(limiter.allow('a'), true);
  assert.equal(limiter.allow('a'), false);
  now = 1000;
  assert.equal(limiter.allow('a'), true);
});

test('the Brevo sender posts to the transactional API with the key in a header only', async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen = { url, init };
    return new Response('{"messageId":"x"}', { status: 201 });
  }) as unknown as typeof fetch;
  const send = createBrevoSender({ fetchImpl, timeoutMs: 1000 });
  const result = await send(API_KEY, buildConfirmation('visitor@example.test', config().confirmation));
  assert.deepEqual(result, { ok: true });
  assert.equal(seen!.url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal((seen!.init.headers as Record<string, string>)['api-key'], API_KEY);
  assert.ok(!String(seen!.init.body).includes(API_KEY));
});

test('the Brevo sender reports Brevo’s reason and network failures', async () => {
  const refuse = (async () =>
    new Response('{"message":"Sender not valid"}', { status: 400 })) as unknown as typeof fetch;
  assert.deepEqual(await createBrevoSender({ fetchImpl: refuse })(API_KEY, {}), {
    ok: false,
    status: 400,
    reason: 'Sender not valid',
  });
  const offline = (async () => {
    throw new Error('offline');
  }) as unknown as typeof fetch;
  const r = await createBrevoSender({ fetchImpl: offline })(API_KEY, {});
  assert.equal(r.ok, false);
});
