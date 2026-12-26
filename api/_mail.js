import { Resend } from 'resend';

const SEND_TIMEOUT_MS = 10_000;

export function sanitizeLogError(error) {
  if (!error) return { category: 'email-service-error' };
  return {
    name: error.name,
    code: error.code,
    statusCode: error.statusCode,
  };
}

// Resolves to null when Resend accepted the message, otherwise to the reason it did not.
export async function sendEmail(message) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { name: 'missing_api_key' };

  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, SEND_TIMEOUT_MS, { error: { name: 'timeout' } });
  });
  try {
    const { data, error } = await Promise.race([new Resend(apiKey).emails.send(message), timeout]);
    return error || (data ? null : { name: 'empty_response' });
  } catch (error) {
    return error || { name: 'unknown_error' };
  } finally {
    clearTimeout(timer);
  }
}
