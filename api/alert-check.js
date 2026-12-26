import { ensureEnv } from './_loadEnv.js';
import { testAlert } from './_alert.js';
import { sanitizeLogError, sendEmail } from './_mail.js';

// Proves that a refused email ends in an alert, without writing to Derek or to a traveler.
// It answers only on the deployment's own address, which Vercel keeps behind the login.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!process.env.VERCEL_URL || req.headers.host !== process.env.VERCEL_URL) {
    return res.status(404).json({ error: 'Not found' });
  }
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  ensureEnv();
  const to = process.env.QUOTE_ALERT_EMAIL?.trim();
  if (!to) return res.status(503).json({ error: 'QUOTE_ALERT_EMAIL is not set' });

  // This sender's domain is not verified, so Resend refuses the message. If it ever were
  // accepted, it would only reach the maintainer.
  const refusal = await sendEmail({
    from: 'Alert check <test@alert-check.flywithderek.com>',
    to: [to],
    subject: '[TEST] Alert check, please ignore',
    text: 'Test message of the failure alerts.',
  });
  if (!refusal) return res.status(503).json({ refused: false });

  return res.status(200).json({ refused: true, reason: sanitizeLogError(refusal), alert: await testAlert() });
}
