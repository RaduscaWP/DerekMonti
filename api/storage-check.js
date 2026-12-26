import { randomUUID } from 'node:crypto';
import { ensureEnv } from './_loadEnv.js';
import { checkRateLimit, getRedis } from './_security.js';
import { countUndelivered } from './_undelivered.js';

// Tells whether requests can be saved when the email to Derek fails, and how many are
// saved now. It returns no reference and no traveler details.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  ensureEnv();
  const redis = getRedis();
  if (!redis) return res.status(503).json({ storage: 'not connected' });
  if (!(await checkRateLimit(req, { key: 'storage-check' }))) {
    return res.status(429).json({ error: 'Too many requests. Please try again in a few minutes.' });
  }

  const key = `storage-check:${randomUUID()}`;
  try {
    await redis.set(key, 'saved', { ex: 60 });
    const readBack = await redis.get(key);
    if (readBack !== 'saved') return res.status(503).json({ storage: 'not saving' });
    return res.status(200).json({ storage: 'ok', undelivered: await countUndelivered(redis) });
  } catch (error) {
    console.error('Storage check failed:', { name: error?.name });
    return res.status(503).json({ storage: 'not saving' });
  }
}
