# Derek Monti Aviation

Premium Vite + React SPA for Derek Monti's business and first class advisory site.

## Local Development

```bash
npm install
npm run dev
```

## Vercel Environment

Set `RESEND_API_KEY` in Vercel as a Sensitive Environment Variable for Production and Preview.

Do not prefix this key with `VITE_`. Vite exposes `VITE_*` variables to the browser bundle, while `RESEND_API_KEY` is used only by the serverless `/api/quote` route.

### Quote request emails

`/api/quote` sends two emails through Resend: the request to Derek (`api/_emailTemplate.js`) and a confirmation to the traveler (`api/_confirmationTemplate.js`). Both go out from `quotes@flywithderek.com`, so `flywithderek.com` must be verified at resend.com/domains. The DNS of the domain is hosted by Vercel. Resend shows the exact records to add there; if the domain loses its verification, Resend refuses every email with a 403 `validation_error`.

- `MAIL_FROM_ADDRESS` (optional) replaces the sender. Its domain must also be verified in Resend.
- `QUOTE_ALERT_EMAIL` (optional) gets the failure alerts below. It must be the address of the Resend account itself.
- `ALERT_TELEGRAM_BOT_TOKEN` and `ALERT_TELEGRAM_CHAT_ID` (optional) send an alert through a Telegram bot when Resend does not take the alert email.

A change to these variables needs a new deployment.

When the email to Derek is refused, the visitor sees an error with the WhatsApp and email buttons, and the runtime log holds the request's reference. With Upstash Redis connected, the request is saved for 30 days under `undelivered:<reference>`, and the log line says `saved: true`. If Resend received the message, the full request also stays in Resend's Logs for as long as the plan keeps logs: filter by errors and look for the reference in the subject.

`GET /api/storage-check` shows whether saving works: it writes a value that expires after a minute, reads it back, and answers `{"storage":"ok","undelivered":0}`. `undelivered` is the number of requests saved now (each drops out after 30 days, or when it is deleted); no reference or traveler detail is returned. To read them, open the project in Vercel, then Storage, the database, and its data browser, and filter by `undelivered:*`.

### Failure alerts

`api/_alert.js` writes to the maintainer within seconds, in Romanian and with the reference only, when:

- the email to Derek is not accepted, with the place where the request is saved, or a warning that it is not saved
- the confirmation to the traveler is not accepted
- the server's check of the Turnstile answer fails for a reason that is not the visitor's
- the route crashes

The alert goes out from Resend's test sender, which works while `flywithderek.com` is refused. It is tried three times within about 90 seconds. It needs Resend itself: with a bad key, a used-up quota or a longer outage, only Telegram gets through. Each kind of problem sends one alert an hour, so an alert can stand for several requests.

An email that bounces after Resend accepted it is not seen here. The optional webhook on radusca.dev, which shares the Resend account, reports it once it is set up (RESEND-SETUP.md in that repository).

`GET /api/alert-check` has Resend refuse a test message and sends a test alert to the maintainer, never to Derek. It shows what each channel answered; whether the email is in the inbox has to be looked up there. It answers only on the deployment's own generated address, which is behind the Vercel login.

## Checks

```bash
npm run build
npm audit --audit-level=moderate
```
