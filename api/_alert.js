import { randomUUID } from 'node:crypto';
import { waitUntil } from '@vercel/functions';

// Tells the site's maintainer at once that something broke. The alerts are in Romanian,
// the maintainer's language, and hold a request's reference but no traveler details.

// Resend's shared test sender. It needs no verified domain but only delivers to the Resend
// account's own address, so it still works when Resend refuses flywithderek.com.
const EMAIL_FROM = 'Alerte Fly with Derek <onboarding@resend.dev>';
// Previews share the Resend account with the live site, so their alerts are kept apart.
const environment = process.env.VERCEL_ENV || 'local';
const TIMEOUT_MS = 5_000;
// A short outage often takes the email to Derek and the alert about it down together.
const RETRY_AFTER_MS = [0, 20_000, 60_000];

const MESSAGES = {
  'request-saved': ({ reference }) => ({
    subject: `Cerere netrimisă lui Derek: ${reference}`,
    lines: [
      'Resend n-a confirmat e-mailul către Derek, deci cererea trebuie să i-o trimiți tu.',
      'E salvată 30 de zile: Vercel > derek-monti > Storage > baza de date > Browser, filtrul undelivered:*.',
      'Ia-le pe toate de acolo, pot fi mai multe.',
    ],
  }),
  'request-lost': ({ reference }) => ({
    subject: `Cerere netrimisă și nesalvată: ${reference}`,
    lines: [
      'Resend n-a confirmat e-mailul către Derek, iar salvarea în baza de date n-a mers.',
      'Caută erorile din ultima oră în Resend > Logs, pot fi mai multe cereri. Ce nu e acolo nu se mai poate recupera.',
    ],
  }),
  confirmation: ({ reference }) => ({
    subject: `Clientul n-a primit confirmarea: ${reference}`,
    lines: ['E-mailul către Derek a plecat. A picat doar confirmarea către client.'],
  }),
  'human-check': () => ({
    subject: 'Verificarea anti-robot dă eroare',
    lines: [
      'Cloudflare Turnstile a dat eroare, deci cel puțin o cerere a fost respinsă.',
      'Încearcă formularul. Dacă te respinge și pe tine, verifică TURNSTILE_SECRET în Vercel.',
    ],
  }),
  crash: () => ({
    subject: 'Formularul a dat eroare',
    lines: [
      'Codul din /api/quote s-a oprit cu o eroare, iar cererea clientului poate fi pierdută.',
      'Detalii: Vercel > derek-monti > Logs.',
    ],
  }),
  test: () => ({
    subject: 'Test, nu s-a stricat nimic',
    lines: ['Resend a refuzat un e-mail de probă, iar alerta a ajuns la tine. Derek n-a primit nimic.'],
  }),
};

function describeReason(reason) {
  const name = String(reason?.name || 'unknown').slice(0, 60);
  if (name === 'timeout') {
    return 'Motiv: Resend n-a răspuns în 10 secunde. Vezi întâi în Resend > Emails dacă a plecat totuși.';
  }
  const status = reason.statusCode ? ` (${reason.statusCode})` : '';
  let hint = '';
  if (/quota/.test(name)) hint = ' Limita de e-mailuri Resend e atinsă, comună cu radusca.dev.';
  else if (/api_key/.test(name)) hint = ' Verifică RESEND_API_KEY în Vercel.';
  else if (reason.statusCode === 403) hint = ' Vezi dacă flywithderek.com mai e Verified în Resend > Domains.';
  return `Motiv: ${name}${status}.${hint}`;
}

function buildMessage(kind, details) {
  const { subject, lines } = MESSAGES[kind](details);
  const footer = 'Dacă se repetă în aceeași oră, nu mai primești altă alertă de acest fel.';
  const place = environment === 'production' ? '' : ` ${environment}`;
  return {
    subject: `[ALERTĂ flywithderek.com${place}] ${subject}`,
    text: [...lines, ...(kind === 'test' ? [] : [describeReason(details.reason), '', footer])].join('\n'),
  };
}

function post(url, body, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'flywithderek-alert', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

// Resend keeps one email per key for 24 hours, so instances of this function that fail in
// the same hour do not each send one. A different text under a used key gets this error.
const ALREADY_SENT = 'invalid_idempotent_request';

async function sendByEmail({ subject, text }, dedupeKey) {
  const to = process.env.QUOTE_ALERT_EMAIL?.trim();
  if (!to) return 'not set';
  const response = await post(
    'https://api.resend.com/emails',
    { from: EMAIL_FROM, to: [to], subject, text },
    {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Idempotency-Key': `alert/flywithderek.com/${environment}/${dedupeKey}`,
    },
  );
  if (response.ok) return 'sent';
  const { name } = await response.json();
  return name === ALREADY_SENT ? 'sent' : 'failed';
}

async function sendByTelegram({ subject, text }) {
  const token = process.env.ALERT_TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.ALERT_TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId) return 'not set';
  const response = await post(`https://api.telegram.org/bot${token}/sendMessage`, {
    chat_id: chatId,
    text: `${subject}\n\n${text}`,
  });
  return response.ok ? 'sent' : 'failed';
}

// Telegram does not depend on Resend, so it covers a bad key, a used-up quota or an outage.
const CHANNELS = { email: sendByEmail, telegram: sendByTelegram };
const alertedHours = new Map();
// Part of the key, because Resend may also remember an attempt that it refused.
let failedAttempts = 0;

async function deliver(kind, details) {
  const hour = new Date().toISOString().slice(0, 13);
  if (alertedHours.get(kind) === hour) return;
  alertedHours.set(kind, hour);

  const message = buildMessage(kind, details);
  const outcome = {};
  for (const delay of RETRY_AFTER_MS) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    for (const [name, send] of Object.entries(CHANNELS)) {
      outcome[name] = await send(message, `${kind}/${hour}/${failedAttempts}`).catch(() => 'failed');
      if (outcome[name] === 'sent') return;
    }
    if (!Object.values(outcome).includes('failed')) break; // no channel is set
    failedAttempts += 1;
  }
  alertedHours.delete(kind);
  console.error('Alert not sent:', { kind, ...outcome });
}

// Runs after the response, so the visitor never waits for it, and never throws.
export function alertMaintainer(kind, details = {}) {
  waitUntil(
    deliver(kind, details).catch((error) => console.error('Alert not sent:', { kind, name: error?.name })),
  );
}

// Sends a test alert through every channel that is set and says what each one answered.
export async function testAlert() {
  const message = buildMessage('test', {});
  const key = `test/${randomUUID()}`;
  const outcome = {};
  for (const [name, send] of Object.entries(CHANNELS)) {
    outcome[name] = await send(message, key).catch(() => 'failed');
  }
  return outcome;
}
