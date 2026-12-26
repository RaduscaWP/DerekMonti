import assert from 'node:assert/strict';
import test from 'node:test';
import storageCheck from '../api/storage-check.js';
import { saveUndelivered } from '../api/_undelivered.js';

const REDIS_ENV = ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN'];

async function check(method = 'GET', remoteAddress = '127.0.0.1') {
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
  await storageCheck({ method, headers: {}, socket: { remoteAddress } }, response);
  return response;
}

// Speaks the parts of Upstash's REST protocol that the site uses.
function mockRedis(t, { failOn } = {}) {
  const data = new Map();
  const run = ([name, key, ...rest]) => {
    if (name === failOn) return { error: 'ERR refused' };
    if (name === 'set') return data.set(key, { value: rest[0], seconds: rest[2] }), { result: 'OK' };
    if (name === 'get') return { result: data.get(key)?.value ?? null };
    if (name === 'pexpire') return { result: 1 };
    if (name === 'incr') {
      const next = Number(data.get(key)?.value ?? 0) + 1;
      data.set(key, { value: String(next) });
      return { result: next };
    }
    if (name === 'scan') {
      // One key per page, so the count has to follow the cursor.
      const keys = [...data.keys()];
      const index = Number(key);
      const page = keys.slice(index, index + 1).filter((entry) => entry.startsWith(rest[1].replace('*', '')));
      return { result: [index + 1 < keys.length ? String(index + 1) : '0', page] };
    }
    throw new Error(`Unexpected command: ${name}`);
  };
  const encode = (value) => {
    if (Array.isArray(value)) return value.map(encode);
    return typeof value === 'string' && value !== 'OK' ? Buffer.from(value).toString('base64') : value;
  };
  const answer = (command) => {
    const { result, error } = run(command.map((part, index) => (index ? part : String(part).toLowerCase())));
    return error ? { error } : { result: encode(result) };
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(String(url).startsWith('https://redis.test'));
    const body = JSON.parse(options.body);
    return Response.json(String(url).endsWith('/pipeline') ? body.map(answer) : answer(body));
  });
  return data;
}

for (const name of REDIS_ENV) delete process.env[name];

test('storage check says when no database is connected', async () => {
  const response = await check();
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.payload, { storage: 'not connected' });
});

test('storage check saves, reads back and counts waiting requests without any detail', async (t) => {
  process.env.KV_REST_API_URL = 'https://redis.test';
  process.env.KV_REST_API_TOKEN = 'token';
  const data = mockRedis(t);
  await saveUndelivered({ fullName: 'Ada Traveler', email: 'ada@example.com' }, { reference: 'DM-AB1234' });
  await saveUndelivered({ fullName: 'Ada Traveler', email: 'ada@example.com' }, { reference: 'DM-CD5678' });

  const response = await check();
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.payload, { storage: 'ok', undelivered: 2 });
  assert.equal(response.headers['Cache-Control'], 'no-store');
  const [, probe] = [...data].find(([key]) => key.startsWith('storage-check:'));
  assert.equal(probe.seconds, 60);
});

test('storage check reports a database that refuses to save', async (t) => {
  mockRedis(t, { failOn: 'set' });
  const logged = t.mock.method(console, 'error', () => {});
  const response = await check();
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.payload, { storage: 'not saving' });
  assert.equal(logged.mock.calls.length, 1);
});

test('storage check is limited per address and answers only GET', async (t) => {
  mockRedis(t);
  const codes = [];
  for (let index = 0; index < 9; index += 1) codes.push((await check('GET', '127.0.0.2')).statusCode);
  assert.deepEqual(codes, [...Array(8).fill(200), 429]);
  assert.equal((await check('POST')).statusCode, 405);
});
