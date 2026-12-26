import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { renderConfirmationHtml, renderConfirmationText } from '../api/_confirmationTemplate.js';
import { DEREK_AVATAR, renderTicketHtml } from '../api/_emailTemplate.js';
import quoteHandler from '../api/quote.js';
import { validateQuoteFields } from '../src/utils/quoteRequest.js';

const validRoundTrip = {
  tripType: 'round_trip',
  from: 'New York JFK',
  to: 'London LHR',
  departure: '2030-05-01',
  returnDate: '2030-05-10',
  legs: [],
  travelers: 2,
  cabin: 'business',
  flexibility: 'plus_minus_1',
  fullName: 'Ada Traveler',
  email: 'ada@example.com',
  phone: '',
  contactPreference: 'email',
  notes: '',
  privacyAcknowledged: true,
};

async function invokeQuoteApi(body, method = 'POST') {
  const response = {
    statusCode: 200,
    headers: {},
    payload: null,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
  await quoteHandler({ method, headers: {}, body, socket: { remoteAddress: '127.0.0.1' } }, response);
  return response;
}

test('accepts a complete round-trip request', () => {
  assert.deepEqual(validateQuoteFields(validRoundTrip, { today: '2030-01-01' }), {});
});

test('requires a return date and privacy acknowledgement', () => {
  const errors = validateQuoteFields(
    { ...validRoundTrip, returnDate: '', privacyAcknowledged: false },
    { today: '2030-01-01' },
  );
  assert.equal(errors.returnDate, 'Choose a valid return date.');
  assert.equal(errors.privacyAcknowledged, 'Confirm that you have read the Privacy Policy.');
});

test('accepts a two-leg multi-city request', () => {
  const errors = validateQuoteFields(
    {
      ...validRoundTrip,
      tripType: 'multi_city',
      from: '',
      to: '',
      departure: '',
      returnDate: '',
      legs: [
        { from: 'New York', to: 'London', departure: '2030-05-01' },
        { from: 'Paris', to: 'Rome', departure: '2030-05-06' },
      ],
    },
    { today: '2030-01-01' },
  );
  assert.deepEqual(errors, {});
});

test('rejects multi-city legs entered out of date order', () => {
  const errors = validateQuoteFields(
    {
      ...validRoundTrip,
      tripType: 'multi_city',
      legs: [
        { from: 'New York', to: 'London', departure: '2030-05-08' },
        { from: 'Paris', to: 'Rome', departure: '2030-05-06' },
      ],
    },
    { today: '2030-01-01' },
  );
  assert.equal(errors['legs.1.departure'], 'Flights must be entered in date order.');
});

test('requires a phone number only for phone or WhatsApp follow-up', () => {
  const errors = validateQuoteFields(
    { ...validRoundTrip, contactPreference: 'whatsapp', phone: '' },
    { today: '2030-01-01' },
  );
  assert.equal(errors.phone, 'Add a phone number for phone or WhatsApp contact.');
});

test('email template escapes free text and omits removed sales fields and ratings', () => {
  const html = renderTicketHtml(
    { ...validRoundTrip, notes: '<script>alert("x")</script>' },
    { reference: 'DM-TEST', submittedAt: '2030-01-01T00:00:00.000Z' },
  );
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /Guidance Package|Accrued Miles|Private Code|Selected Support|Trustpilot|4\.9\/5/i);
});

test('API returns field-level errors for an incomplete legacy-style payload', async () => {
  const response = await invokeQuoteApi({
    tripType: 'Round trip',
    from: 'New York',
    to: 'London',
    departure: '2030-05-01',
    returnDate: '2030-05-10',
    travelers: 1,
    cabin: 'Business',
    flexibility: 'exact',
    email: 'ada@example.com',
    contactPreference: 'email',
    formStartedAt: Date.now() - 2_000,
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.payload.fieldErrors.fullName, 'Enter your full name.');
  assert.equal(
    response.payload.fieldErrors.privacyAcknowledged,
    'Confirm that you have read the Privacy Policy.',
  );
});

test('API rejects fractional and mixed-text traveler counts', async () => {
  for (const travelers of ['2.5', '2abc']) {
    const response = await invokeQuoteApi({
      ...validRoundTrip,
      travelers,
      formStartedAt: Date.now() - 2_000,
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.payload.fieldErrors.travelers, 'Choose between 1 and 10 travelers.');
  }
});

test('API keeps the honeypot response non-revealing and does not attempt delivery', async () => {
  const response = await invokeQuoteApi({ companyWebsite: 'spam.example' });
  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.ok, true);
  assert.match(response.payload.reference, /^DM-/);
});

// Answers every call to Resend from `reply` and records what would have been sent.
async function submitWithResend(t, reply, { env = {}, fields = {} } = {}) {
  const sent = [];
  const stored = [];
  const settings = {
    RESEND_API_KEY: 're_test',
    MAIL_FROM_ADDRESS: undefined,
    QUOTE_ALERT_EMAIL: undefined,
    TURNSTILE_SECRET: undefined,
    UPSTASH_REDIS_REST_URL: undefined,
    UPSTASH_REDIS_REST_TOKEN: undefined,
    KV_REST_API_URL: undefined,
    KV_REST_API_TOKEN: undefined,
    ...env,
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  const apply = (values) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };

  apply(settings);
  t.after(() => apply(previous));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://redis.test')) {
      stored.push(options.body);
      const result = { result: 'OK' };
      return Response.json(String(url).endsWith('/pipeline') ? [result] : result);
    }
    assert.equal(String(url), 'https://api.resend.com/emails');
    const message = JSON.parse(options.body);
    sent.push(message);
    const { status, body } = reply(message);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
  const logged = t.mock.method(console, 'error', () => {});

  const response = await invokeQuoteApi({ ...validRoundTrip, ...fields, formStartedAt: Date.now() - 2_000 });
  return { response, sent, stored, log: JSON.stringify(logged.mock.calls.map((call) => call.arguments)) };
}

const accepted = () => ({ status: 200, body: { id: 'email-id' } });
const refused = () => ({
  status: 403,
  body: { statusCode: 403, name: 'validation_error', message: 'Refused for ada@example.com.' },
});

test('API sends the advisor and traveler emails from the site domain', async (t) => {
  const { response, sent } = await submitWithResend(t, accepted);
  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.confirmationSent, true);
  assert.deepEqual(sent.map((message) => message.to), [['Derek@travelbusinessclass.com'], ['ada@example.com']]);
  assert.deepEqual(sent.map((message) => message.reply_to), ['ada@example.com', 'Derek@travelbusinessclass.com']);
  for (const message of sent) assert.equal(message.from, 'Derek Monti <quotes@flywithderek.com>');
});

test('API ignores a blank sender override', async (t) => {
  const { sent } = await submitWithResend(t, accepted, { env: { MAIL_FROM_ADDRESS: '  ' } });
  assert.equal(sent[0].from, 'Derek Monti <quotes@flywithderek.com>');
});

test('API sends the traveler a confirmation, not the advisor notice', async (t) => {
  const { response, sent } = await submitWithResend(t, accepted);
  const [notice, confirmation] = sent;
  assert.equal(confirmation.subject, `I received your flight request (${response.payload.reference})`);
  for (const body of [confirmation.html, confirmation.text]) {
    assert.match(body, /Got it, Ada\./);
    assert.match(body, /get back to you by email/);
    assert.match(body, /New York JFK to London LHR/);
    assert.match(body, /Fri, May 10, 2030/);
    assert.ok(body.includes(response.payload.reference));
  }
  assert.notEqual(confirmation.html, notice.html);
});

test('API keeps the form from mailing free text to a third party', async (t) => {
  const { sent } = await submitWithResend(t, accepted, {
    fields: {
      requestTitle: 'Your card was declined',
      notes: 'Pay at evil.example',
      fullName: 'evil.example/pay Now',
      from: 'Refund at evil.example',
      to: 'Call +1 555 0100 now',
    },
  });
  assert.match(sent[0].text, /Your card was declined[\s\S]*Pay at evil\.example/);
  assert.doesNotMatch(JSON.stringify(sent[1]), /card was declined|evil\.example|555 0100/);
  assert.match(sent[1].text, /^Got it\.\n/);
});

test('traveler confirmation lists every flight and keeps real place names', () => {
  const fields = {
    ...validRoundTrip,
    tripType: 'multi_city',
    legs: [
      { from: "Chișinău (RMO)", to: 'St. Louis, MO', departure: '2030-05-01' },
      { from: 'Paris', to: '<b>Rome</b>', departure: '2030-05-06' },
    ],
  };
  const text = renderConfirmationText(fields, { reference: 'DM-TEST' });
  assert.match(text, /Flight 1: Chișinău \(RMO\) to St\. Louis, MO, Wed, May 1, 2030/);
  assert.match(text, /Flight 2: Paris to \(as in your request\), Mon, May 6, 2030/);
  assert.doesNotMatch(renderConfirmationHtml(fields, { reference: 'DM-TEST' }), /<b>Rome/);
});

test('emails use a portrait that the site serves', () => {
  assert.ok(existsSync(new URL(`../public${new URL(DEREK_AVATAR).pathname}`, import.meta.url)));
});

test('API reports a refused advisor email and logs only the reference', async (t) => {
  const { response, sent, log } = await submitWithResend(t, refused);
  assert.equal(response.statusCode, 502);
  assert.equal(sent.length, 1);
  assert.match(log, /DM-[A-Z]{2}\d{4}/);
  assert.doesNotMatch(log, /ada@example\.com|Ada Traveler/);
});

test('API saves a request whose advisor email was refused', async (t) => {
  const env = { KV_REST_API_URL: 'https://redis.test', KV_REST_API_TOKEN: 'token' };
  const failed = await submitWithResend(t, refused, { env });
  assert.equal(failed.response.statusCode, 502);
  assert.equal(failed.stored.length, 1);
  const [reference] = failed.sent[0].subject.match(/DM-[A-Z]{2}\d{4}/);
  assert.ok(failed.stored[0].includes(`undelivered:${reference}`));
  assert.match(failed.stored[0], /ada@example\.com/);
  assert.match(failed.stored[0], /2592000/);
  assert.match(failed.log, /"saved":true/);
});

test('API saves nothing when the advisor email is accepted', async (t) => {
  const env = { KV_REST_API_URL: 'https://redis.test', KV_REST_API_TOKEN: 'token' };
  const { response, stored } = await submitWithResend(t, accepted, { env });
  assert.equal(response.statusCode, 200);
  assert.equal(stored.length, 0);
});

test('API alerts the maintainer without traveler details when the advisor email is refused', async (t) => {
  const { response, sent } = await submitWithResend(
    t,
    (message) => (message.from.includes('@resend.dev') ? accepted() : refused()),
    { env: { QUOTE_ALERT_EMAIL: 'owner@example.com' } },
  );
  assert.equal(response.statusCode, 502);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].to, ['owner@example.com']);
  const [reference] = sent[0].subject.match(/DM-[A-Z]{2}\d{4}/);
  assert.ok(sent[1].subject.includes(reference));
  assert.doesNotMatch(JSON.stringify(sent[1]), /ada@example\.com|Ada Traveler|New York|London/);
});
