import { DEREK_AVATAR, DEREK_PHONE, WHATSAPP_BASE, escape, formatDateShort } from './_emailTemplate.js';
import { getCabinLabel, getFlexibilityLabel, normalizeContactPreference } from '../src/utils/quoteRequest.js';

// The email a traveler gets after sending the quote form. Anyone can type someone else's
// address in the form, so it leaves out the notes and the client-supplied title, and shows
// a name or a place only when it looks like one, without links or phone numbers. The form
// must not become a way to mail strangers a message of the sender's choice.

const CONTACT_PHRASES = {
  email: 'by email',
  phone: 'by phone',
  whatsapp: 'on WhatsApp',
};
const FIRST_NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M}'’-]{0,29}$/u;

// Letters and ordinary punctuation only, and no dot followed by a domain-like ending.
const PLACE_RE = /^(?!.*\.\p{L}{2})[\p{L}\p{M}\s.,'’()/–-]{2,50}$/u;

function place(value) {
  const text = String(value || '').trim();
  return PLACE_RE.test(text) ? text : '(as in your request)';
}

function greeting(fullName) {
  const firstName = String(fullName || '').trim().split(/\s+/)[0];
  return FIRST_NAME_RE.test(firstName) ? `Got it, ${firstName}.` : 'Got it.';
}

// The trip as [label, value] pairs, shared by the HTML and the plain-text version.
function tripRows(fields) {
  const rows = [];
  if (fields.tripType === 'multi_city') {
    fields.legs.forEach((leg, index) => {
      rows.push([`Flight ${index + 1}`, `${place(leg.from)} to ${place(leg.to)}, ${formatDateShort(leg.departure)}`]);
    });
  } else {
    rows.push(['Route', `${place(fields.from)} to ${place(fields.to)}`], ['Departure', formatDateShort(fields.departure)]);
    if (fields.tripType === 'round_trip') rows.push(['Return', formatDateShort(fields.returnDate)]);
  }
  rows.push(
    ['Travelers', String(fields.travelers)],
    ['Cabin', getCabinLabel(fields.cabin)],
    ['Flexibility', getFlexibilityLabel(fields.flexibility)],
  );
  return rows;
}

function buildContent(fields, meta) {
  const channel = CONTACT_PHRASES[normalizeContactPreference(fields.contactPreference)];
  const whatsappText = `Hi Derek, I sent a flight request, reference ${meta.reference}`;
  return {
    greeting: greeting(fields.fullName),
    intro: `Thank you, your flight request reached me. I will go through the trip myself and get back to you ${channel}.`,
    rows: tripRows(fields),
    change: 'Something to change or add? Reply to this email or message me on WhatsApp.',
    whatsappUrl: `${WHATSAPP_BASE}?text=${encodeURIComponent(whatsappText)}`,
    disclaimer: 'A request is not a booking and does not hold any seat or fare.',
    ignore: 'You receive this email because this address was entered on flywithderek.com. If that was not you, you can ignore it.',
  };
}

export function renderConfirmationSubject(meta) {
  return `I received your flight request (${meta.reference})`;
}

export function renderConfirmationText(fields, meta) {
  const content = buildContent(fields, meta);
  return [
    content.greeting,
    '',
    content.intro,
    '',
    `Your reference: ${meta.reference}`,
    ...content.rows.map(([label, value]) => `${label}: ${value}`),
    '',
    content.change,
    `WhatsApp: ${content.whatsappUrl}`,
    `Phone: ${DEREK_PHONE}`,
    '',
    'Derek Monti',
    'Personal flight advisor',
    '',
    content.disclaimer,
    content.ignore,
  ].join('\n');
}

export function renderConfirmationHtml(fields, meta) {
  const content = buildContent(fields, meta);
  const rows = content.rows
    .map(
      ([label, value]) => `
                  <tr>
                    <td valign="top" width="110" style="padding:12px 12px 12px 0;border-top:1px solid #E6E9EE;font:400 14px/1.45 Arial,sans-serif;color:#5B6779;">${escape(label)}</td>
                    <td valign="top" style="padding:12px 0;border-top:1px solid #E6E9EE;font:700 14px/1.45 Arial,sans-serif;color:#0B1929;word-break:break-word;">${escape(value)}</td>
                  </tr>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="x-apple-disable-message-reformatting">
    <title>${escape(renderConfirmationSubject(meta))}</title>
  </head>
  <body style="margin:0;padding:0;background:#F5F5F7;">
    <div style="display:none;max-height:0;overflow:hidden;">Your reference is ${escape(meta.reference)}. Here is the trip I will be looking at.</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#F5F5F7;">
      <tr>
        <td align="center" style="padding:28px 12px;">
          <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;border-collapse:separate;background:#FFFFFF;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="background:#0B1929;padding:22px 28px;font:400 20px/1.2 Arial,sans-serif;color:#FFFFFF;">Fly with <strong>Derek</strong></td>
            </tr>
            <tr>
              <td style="padding:32px 28px 8px;">
                <h1 style="margin:0 0 12px;font:700 28px/1.2 Arial,sans-serif;color:#0B1929;">${escape(content.greeting)}</h1>
                <p style="margin:0;font:400 16px/1.6 Arial,sans-serif;color:#36435A;">${escape(content.intro)}</p>
              </td>
            </tr>
            <tr>
              <td style="padding:20px 28px 8px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                  <tr>
                    <td valign="top" width="110" style="padding:0 12px 12px 0;font:400 14px/1.45 Arial,sans-serif;color:#5B6779;">Reference</td>
                    <td valign="top" style="padding:0 0 12px;font:700 14px/1.45 Arial,sans-serif;color:#8A194F;">${escape(meta.reference)}</td>
                  </tr>${rows}
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 28px 32px;">
                <p style="margin:0 0 20px;font:400 16px/1.6 Arial,sans-serif;color:#36435A;">${escape(content.change)}</p>
                <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:separate;">
                  <tr>
                    <td bgcolor="#8A194F" style="background:#8A194F;border-radius:999px;padding:14px 26px;">
                      <a href="${escape(content.whatsappUrl)}" style="display:inline-block;font:700 15px/1.2 Arial,sans-serif;color:#FFFFFF;text-decoration:none;">Message me on WhatsApp</a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:20px 28px 24px;border-top:1px solid #E6E9EE;">
                <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                  <tr>
                    <td width="56" valign="middle" style="padding-right:14px;">
                      <img src="${DEREK_AVATAR}" width="56" height="56" alt="" style="display:block;width:56px;height:56px;border-radius:28px;">
                    </td>
                    <td valign="middle" style="font:400 14px/1.5 Arial,sans-serif;color:#5B6779;">
                      <strong style="font-size:16px;color:#0B1929;">Derek Monti</strong><br>
                      Personal flight advisor<br>
                      ${escape(DEREK_PHONE)}
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
          <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;border-collapse:collapse;">
            <tr>
              <td style="padding:16px 28px 0;font:400 12px/1.6 Arial,sans-serif;color:#5B6779;">
                ${escape(content.disclaimer)}<br>${escape(content.ignore)}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
