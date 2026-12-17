# Tally intake form → confirmation email

When someone submits the **Strong with Mila — Client Intake Form** (Tally form `yPbN4W`), Tally calls
the website, and the website sends that person Brevo template **4** ("SWM | Client Intake
Confirmation") from **Mila | Coaching <coaching@strongwithmila.com>**.

- Endpoint: **`https://strongwithmila.com/api/webhooks/tally/intake`**
- Code: `src/lib/tally-intake.ts` (logic), `src/lib/blob-sent-store.ts` (duplicate protection),
  `src/pages/api/webhooks/tally/intake.ts` (route). Settings: `intakeConfirmation` in `src/content/site.ts`.
- Tests: `tests/tally-intake.test.ts` (`npm test`, synthetic data only).

## What it does with the data

| Data | What happens |
| --- | --- |
| Intake answers (health, nutrition, cycle…) | Read by nothing. Not stored, not logged, not sent anywhere. |
| Respondent's email address | Sent to Brevo as the recipient. Never logged. |
| Answer to "Preferred name" | Sent to Brevo as `params.FIRSTNAME` for the greeting (Mila's decision, 17 Dec 2026), so it also appears in Brevo's sending logs. Never logged here. Found by the question's wording; if it is reworded in Tally, update `intakeConfirmation.nameField.label` in `site.ts`. |
| Submission ID | Turned into a one-way hash and kept as an empty marker file in a private Vercel Blob store, deleted automatically after 30 days. Used only to avoid sending twice. |
| Logs (Vercel) | Only short status lines such as "Intake confirmation already sent for submission 3fa2c1d9". No addresses, no answers, no payload. Vercel does not record request bodies. |

Brevo receives one template parameter, `FIRSTNAME`. In template 4 the greeting must use
`{{ params.FIRSTNAME }}` (not `{{ contact.FIRSTNAME }}`: respondents are not Brevo contacts), ideally
with a fallback for an empty answer, e.g. `Hi {{ params.FIRSTNAME | default : "there" }},`.
Transactional sends do not add anyone to a list.

## How it reacts

| Situation | Answer to Tally | Email |
| --- | --- | --- |
| Missing or wrong signature | 401 | No |
| Another form, another event type, no valid email | 200 (no retry, it would not help) | No |
| Submission already confirmed (Tally retry, duplicate delivery) | 200 | No |
| Brevo refuses or does not answer within 6 s | 502 → Tally retries after 5 min, 30 min, 1 h, 6 h, 1 day | On retry |
| Duplicate-protection store unavailable | 503 → Tally retries | On retry |
| Signing secret, Brevo key or Blob store missing | 503 → Tally retries | After it is fixed |

Tally's 10-second limit: Brevo gets at most 6 s and each storage step 2.5 s, so a normal call takes
well under a second and a slow one still ends inside the limit.

## Setup (do these in order, after reviewing the code)

### 1. Brevo

1. **Senders, domains & dedicated IPs → Senders:** make sure `coaching@strongwithmila.com` is listed
   and verified (or that the strongwithmila.com domain is authenticated). Otherwise Brevo refuses the send.
2. **Transactional → Templates:** template 4 is **active**, greets with
   `{{ params.FIRSTNAME | default : "there" }}` and uses no other personalisation fields, and has
   as few links as possible (Brevo tracks link clicks in transactional emails and has no per-email
   off switch except on Enterprise plans).
3. Make sure the `coaching@` mailbox exists in Zoho Mail, because replies go there.

### 2. Vercel Blob store (duplicate protection, free on the current plan's allowance)

1. Vercel → **strong-website** → **Storage** → **Create** → **Blob**.
2. Access: **Private**. Region: **Frankfurt (fra1)**. Neither can be changed later.
3. Connect it to the **strong-website** project for **Production** (Preview too if you want to test
   previews). Vercel adds `BLOB_STORE_ID` to the project and authenticates with OIDC (a short-lived
   token per request), so there is no long-lived Blob token to look after. `BLOB_WEBHOOK_PUBLIC_KEY`,
   which Vercel also adds, is not used. Done 17 Dec 2026: store `swm-intake-deduplication`, Frankfurt, private.

### 3. Signing secret

1. Create a long random secret on your own computer, for example in Terminal:

   ```bash
   openssl rand -base64 32
   ```

2. Vercel → **strong-website** → **Settings → Environment Variables** → add
   `TALLY_INTAKE_SIGNING_SECRET` with that value, environment **Production**, and tick **Sensitive**.
3. Keep the same value for step 5. Do not email it, paste it into chats or commit it. If it ever
   leaks, create a new one and replace it in both Vercel and Tally.

### 4. Deploy

Merge the change into `main` (Vercel deploys it). Environment variable changes only apply to new
deployments, so deploy after steps 2–3, or click **Redeploy**.

### 5. Connect Tally

1. Tally → the intake form → **Integrations** → **Webhooks** → **Connect**.
2. Endpoint URL: `https://strongwithmila.com/api/webhooks/tally/intake`
3. Signing secret: the value from step 3.
4. No extra HTTP headers needed. Save.

### 6. Test with synthetic data

1. Fill in the form with made-up answers and an email address you can check.
2. Expect the confirmation email within a minute, greeting you with the preferred name you entered.
3. Tally → the webhook's events log (🕔 icon): the call shows **200**.
4. If no email arrives, check Vercel → **Logs** for a line starting with "Intake":
   - `no valid email in field "…". Email fields in this form: question_xxxx` → the email field ID is
     different in Tally's webhook. Put the listed key (e.g. `question_xxxx`) into
     `intakeConfirmation.emailFieldId` in `site.ts` and redeploy.
   - `Brevo could not send the intake confirmation … : <reason>` → fix the reason in Brevo; Tally retries.
   - `missing or invalid Tally signature` → the secret differs between Tally and Vercel.

Switch it off any time with `intakeConfirmation.enabled: false` in `site.ts` (and redeploy), or by
pausing the webhook in Tally.
