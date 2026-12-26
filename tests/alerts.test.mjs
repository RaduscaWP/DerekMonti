import assert from 'node:assert/strict';
import test from 'node:test';
import alertCheck from '../api/alert-check.js';
import quoteHandler from '../api/quote.js';

const HOUR = 60 * 60 * 1000;
const REQUEST_CONTEXT = Symbol.for('@vercel/request-context');
const request = {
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
  phone: '+1 555 0100',
  contactPreference: 'email',
  notes: 'Window seat',
  privacyAcknowledged: true,
};
const TRAVELER_DETAILS = /ada@example\.com|Ada|555 0100|Window seat|New York|London/;
const accepted = { status: 200, body: { id: 'email-id' } };
const refused = {
  status: 403,
  body: { statusCode: 403, name: 'validation_error', message: 'Refused for ada@example.com.' },
};
const isAlert = (message) => message.from.includes('@resend.dev');
// What Resend does while flywithderek.com is not verified: only its own test sender works.
const domainRefused = (message) => (isAlert(message) ? accepted : refused);
const database = { KV_REST_API_URL: 'https://redis.test', KV_REST_API_TOKEN: 'token' };
const telegram = { ALERT_TELEGRAM_BOT_TOKEN: 'bot-token', ALERT_TELEGRAM_CHAT_ID: '42' };

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

let hoursPassed = 0;

// The site with every outside service replaced. Each test runs in an hour of its own,
// because the alert module sends one alert per kind and hour.
function site(t, { env = {}, resend = () => accepted, saves = true, turnstile, telegramStatus = 200 } = {}) {
  const settings = {
    RESEND_API_KEY: 're_test',
    QUOTE_ALERT_EMAIL: 'maintainer@example.org',
    MAIL_FROM_ADDRESS: undefined,
    TURNSTILE_SECRET: undefined,
    UPSTASH_REDIS_REST_URL: undefined,
    UPSTASH_REDIS_REST_TOKEN: undefined,
    KV_REST_API_URL: undefined,
    KV_REST_API_TOKEN: undefined,
    ALERT_TELEGRAM_BOT_TOKEN: undefined,
    ALERT_TELEGRAM_CHAT_ID: undefined,
    VERCEL_URL: 'derek-monti-abc.vercel.app',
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
  hoursPassed += 2;
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2029-01-01T00:10:00Z') + hoursPassed * HOUR });

  const background = [];
  globalThis[REQUEST_CONTEXT] = { get: () => ({ waitUntil: (promise) => background.push(promise) }) };
  t.after(() => delete globalThis[REQUEST_CONTEXT]);

  const sent = [];
  const telegrams = [];
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = String(input);
    if (url.startsWith('https://redis.test')) {
      return saves ? Response.json({ result: 'OK' }) : Response.json({ error: 'ERR refused' }, { status: 400 });
    }
    if (url.startsWith('https://challenges.cloudflare.com')) return Response.json(turnstile);
    if (url.startsWith('https://api.telegram.org')) {
      telegrams.push({ url, ...JSON.parse(options.body) });
      return Response.json({}, { status: telegramStatus });
    }
    assert.equal(url, 'https://api.resend.com/emails');
    const message = JSON.parse(options.body);
    sent.push({ ...message, key: new Headers(options.headers).get('Idempotency-Key') });
    const { status, body } = await resend(message);
    return Response.json(body, { status });
  });
  const logged = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});

  const invoke = async (handler, req) => {
    const response = {
      statusCode: 200,
      setHeader() {},
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.payload = payload;
        return this;
      },
    };
    await handler({ headers: {}, socket: { remoteAddress: '127.0.0.1' }, ...req }, response);
    return response;
  };
  return {
    submit: (fields = {}, prepare = (body) => body) =>
      invoke(quoteHandler, {
        method: 'POST',
        body: prepare({ ...request, formStartedAt: Date.now() - 2_000, ...fields }),
      }),
    check: (host, method = 'GET') => invoke(alertCheck, { method, headers: { host } }),
    settle: () => Promise.all(background),
    sent,
    telegrams,
    alerts: () => sent.filter(isAlert),
    log: () => JSON.stringify(logged.mock.calls.map((call) => call.arguments)),
  };
}

test('a delivered request sends no alert', async (t) => {
  const s = site(t);
  assert.equal((await s.submit()).statusCode, 200);
  await s.settle();
  assert.equal(s.alerts().length, 0);
  assert.equal(s.sent.length, 2);
});

test('a refused advisor email alerts the maintainer with the reference and no traveler details', async (t) => {
  const s = site(t, { env: database, resend: domainRefused });
  assert.equal((await s.submit()).statusCode, 502);
  await s.settle();
  const [alert, ...others] = s.alerts();
  assert.equal(others.length, 0);
  assert.deepEqual(alert.to, ['maintainer@example.org']);
  const [reference] = s.sent[0].subject.match(/DM-[A-Z]{2}\d{4}/);
  assert.equal(alert.subject, `[ALERTĂ flywithderek.com local] Cerere netrimisă lui Derek: ${reference}`);
  assert.match(alert.text, /undelivered:\*/);
  assert.match(alert.text, /validation_error \(403\).*Domains/);
  assert.doesNotMatch(JSON.stringify(alert), TRAVELER_DETAILS);
});

test('an alert says when the request could not be saved either', async (t) => {
  const s = site(t, { env: database, saves: false, resend: domainRefused });
  await s.submit();
  await s.settle();
  assert.match(s.alerts()[0].subject, /netrimisă și nesalvată/);
});

test('the visitor gets the answer without waiting for the alert', async (t) => {
  let release;
  const held = new Promise((resolve) => {
    release = () => resolve(accepted);
  });
  const s = site(t, { env: database, resend: (message) => (isAlert(message) ? held : refused) });
  assert.equal((await s.submit()).statusCode, 502);
  assert.equal(s.alerts().length, 1);
  release();
  await s.settle();
});

test('many failures in one hour send one alert, and the next hour sends another', async (t) => {
  const s = site(t, { env: database, resend: domainRefused });
  await Promise.all(Array.from({ length: 5 }, () => s.submit()));
  await s.submit();
  await s.settle();
  assert.equal(s.alerts().length, 1);
  t.mock.timers.tick(HOUR);
  await s.submit();
  await s.settle();
  const keys = s.alerts().map((alert) => alert.key);
  assert.equal(keys.length, 2);
  assert.match(keys[0], /^alert\/flywithderek\.com\/local\/request-saved\/2029-01-\d\dT\d\d\/\d+$/);
  assert.notEqual(keys[0], keys[1]);
});

test('an alert that another instance already sent counts as sent', async (t) => {
  const repeated = { status: 409, body: { statusCode: 409, name: 'invalid_idempotent_request' } };
  const s = site(t, {
    env: { ...database, ...telegram },
    resend: (message) => (isAlert(message) ? repeated : refused),
  });
  await s.submit();
  await s.settle();
  assert.equal(s.telegrams.length, 0);
  assert.doesNotMatch(s.log(), /Alert not sent/);
});

test('an attempt that is still running elsewhere does not count as sent', async (t) => {
  const running = { status: 409, body: { statusCode: 409, name: 'concurrent_idempotent_requests' } };
  const s = site(t, {
    env: { ...database, ...telegram },
    resend: (message) => (isAlert(message) ? running : refused),
  });
  await s.submit();
  await s.settle();
  assert.equal(s.telegrams.length, 1);
});

test('an alert that fails in a short outage is tried again under a new key', async (t) => {
  let down = true;
  const outage = { status: 500, body: { statusCode: 500, name: 'application_error' } };
  const s = site(t, { env: database, resend: () => (down ? outage : accepted) });
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2029-07-01T00:00:00Z') });
  await s.submit();
  await flush();
  assert.equal(s.alerts().length, 1);
  down = false;
  t.mock.timers.tick(20_000);
  await s.settle();
  assert.equal(s.alerts().length, 2);
  assert.notEqual(s.alerts()[0].key, s.alerts()[1].key);
  assert.doesNotMatch(s.log(), /Alert not sent/);
});

test('Telegram takes over when Resend accepts nothing', async (t) => {
  const quota = { status: 429, body: { statusCode: 429, name: 'daily_quota_exceeded' } };
  const s = site(t, { env: { ...database, ...telegram }, resend: () => quota });
  assert.equal((await s.submit()).statusCode, 502);
  await s.submit();
  await s.settle();
  assert.equal(s.telegrams.length, 1);
  assert.equal(s.telegrams[0].chat_id, '42');
  assert.match(s.telegrams[0].text, /Cerere netrimisă lui Derek[\s\S]*daily_quota_exceeded \(429\)/);
  assert.doesNotMatch(JSON.stringify(s.telegrams), TRAVELER_DETAILS);
});

test('an alert that no channel takes is logged without secrets, and the next failure tries again', async (t) => {
  const s = site(t, { env: { ...database, ...telegram }, resend: () => refused, telegramStatus: 401 });
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2029-08-01T00:00:00Z') });
  for (const attempts of [3, 6]) {
    await s.submit();
    for (const wait of [20_000, 60_000]) {
      await flush();
      t.mock.timers.tick(wait);
    }
    await s.settle();
    assert.equal(s.telegrams.length, attempts);
  }
  assert.match(s.log(), /"Alert not sent:",\{"kind":"request-saved","email":"failed","telegram":"failed"\}/);
  assert.doesNotMatch(s.log(), /bot-token|re_test/);
});

test('a refused confirmation alerts, and the request still succeeds', async (t) => {
  const s = site(t, { resend: (message) => (message.to[0] === request.email ? refused : accepted) });
  const response = await s.submit();
  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.confirmationSent, false);
  await s.settle();
  assert.match(s.alerts()[0].subject, /Clientul n-a primit confirmarea: DM-/);
  assert.doesNotMatch(JSON.stringify(s.alerts()), TRAVELER_DETAILS);
});

test('without a Resend key the request is saved and Telegram alerts', async (t) => {
  const s = site(t, { env: { ...database, ...telegram, RESEND_API_KEY: undefined }, resend: () => refused });
  assert.equal((await s.submit()).statusCode, 502);
  await s.settle();
  assert.match(s.log(), /"saved":true/);
  assert.match(s.telegrams[0].text, /missing_api_key.*RESEND_API_KEY/);
});

test('a silent Resend is given up after 10 seconds, saved and alerted', async (t) => {
  const s = site(t, { env: database, resend: (message) => (isAlert(message) ? accepted : new Promise(() => {})) });
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2029-06-01T00:00:00Z') });
  const pending = s.submit();
  await flush();
  t.mock.timers.tick(10_000);
  assert.equal((await pending).statusCode, 502);
  await s.settle();
  assert.match(s.alerts()[0].text, /n-a răspuns în 10 secunde/);
});

test('a crash in the route answers the visitor and alerts', async (t) => {
  const s = site(t);
  const response = await s.submit({}, (body) =>
    Object.defineProperty(body, 'fullName', {
      get() {
        throw new TypeError('broken');
      },
    }),
  );
  assert.equal(response.statusCode, 500);
  assert.match(response.payload.error, /contact Derek directly/);
  await s.settle();
  assert.match(s.alerts()[0].subject, /Formularul a dat eroare/);
  assert.match(s.log(), /TypeError.*_?quote\.js/);
});

test('a hand-made request with odd values is refused without an alert', async (t) => {
  const s = site(t);
  for (const field of ['fullName', 'travelers', 'formStartedAt', 'cabin']) {
    assert.equal((await s.submit({ [field]: { toString: 1 } })).statusCode, 400, field);
  }
  await s.settle();
  assert.equal(s.sent.length, 0);
});

test('a broken human check alerts, a visitor who fails it does not', async (t) => {
  const env = { TURNSTILE_SECRET: 'secret' };
  const answers = { 'invalid-input-secret': 1, 'invalid-input-response': 0, 'timeout-or-duplicate': 0 };
  for (const [code, alerts] of Object.entries(answers)) {
    await t.test(code, async (t2) => {
      const s = site(t2, { env, turnstile: { success: false, 'error-codes': [code] } });
      assert.equal((await s.submit({ turnstileToken: 'token' })).statusCode, 400);
      await s.settle();
      assert.equal(s.alerts().length, alerts);
    });
  }
});

test('the alert check proves a refusal and writes only to the maintainer', async (t) => {
  const s = site(t, { env: telegram, resend: domainRefused });
  assert.equal((await s.check('www.flywithderek.com')).statusCode, 404);
  assert.equal(s.sent.length, 0);
  assert.equal((await s.check('derek-monti-abc.vercel.app', 'POST')).statusCode, 405);

  const response = await s.check('derek-monti-abc.vercel.app');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.payload, {
    refused: true,
    reason: { name: 'validation_error', statusCode: 403, code: undefined },
    alert: { email: 'sent', telegram: 'sent' },
  });
  assert.ok(s.sent.every((message) => message.to.length === 1 && message.to[0] === 'maintainer@example.org'));
  assert.match(s.alerts()[0].subject, /Test, nu s-a stricat nimic/);
});

test('the alert check says when no address is set', async (t) => {
  const s = site(t, { env: { QUOTE_ALERT_EMAIL: undefined } });
  assert.equal((await s.check('derek-monti-abc.vercel.app')).statusCode, 503);
  assert.equal(s.sent.length, 0);
});
