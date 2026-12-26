import { getRedis } from './_security.js';

const KEEP_SECONDS = 30 * 24 * 60 * 60;
const KEY_PREFIX = 'undelivered:';
const SAVE_TIMEOUT_MS = 8_000;

// Keeps a request whose email to Derek was not accepted, so it can still be answered.
// Needs the Redis database from .env.example; returns false when nothing was saved.
export async function saveUndelivered(fields, meta) {
  const redis = getRedis();
  if (!redis) return false;

  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(reject, SAVE_TIMEOUT_MS, { name: 'timeout' });
  });
  try {
    const saving = redis.set(
      `${KEY_PREFIX}${meta.reference}`,
      { reference: meta.reference, submittedAt: meta.submittedAt, ...fields },
      { ex: KEEP_SECONDS },
    );
    await Promise.race([saving, timeout]);
    return true;
  } catch (error) {
    console.error('Undelivered request not saved:', { reference: meta.reference, name: error?.name });
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function countUndelivered(redis) {
  let cursor = '0';
  let count = 0;
  do {
    const [next, keys] = await redis.scan(cursor, { match: `${KEY_PREFIX}*`, count: 200 });
    cursor = String(next);
    count += keys.length;
  } while (cursor !== '0');
  return count;
}
