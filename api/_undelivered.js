import { getRedis } from './_security.js';

const KEEP_SECONDS = 30 * 24 * 60 * 60;

// Keeps a request whose email to Derek was not accepted, so it can still be answered.
// Needs the Redis database from .env.example; returns false when nothing was saved.
export async function saveUndelivered(fields, meta) {
  const redis = getRedis();
  if (!redis) return false;
  try {
    await redis.set(
      `undelivered:${meta.reference}`,
      { reference: meta.reference, submittedAt: meta.submittedAt, ...fields },
      { ex: KEEP_SECONDS },
    );
    return true;
  } catch (error) {
    console.error('Undelivered request not saved:', { reference: meta.reference, name: error?.name });
    return false;
  }
}
