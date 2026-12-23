/* =============================================================
   Venza Care UK — outgoing email (optional)
   -------------------------------------------------------------
   Sends through Resend (resend.com) when RESEND_API_KEY and
   EMAIL_FROM are set. Without them every send is a no-op that
   returns false, and the staff hub shows invite / reset links on
   screen for a manager to pass on instead.
   ============================================================= */

const API_KEY = (process.env.RESEND_API_KEY || '').trim();
const FROM = (process.env.EMAIL_FROM || '').trim();
// Only for testing against a sandbox / mock mail API; leave unset in production.
const API = ((process.env.RESEND_API_BASE || '').trim() || 'https://api.resend.com').replace(/\/$/, '');

function configured() {
  return !!(API_KEY && FROM);
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Company name, phone and website for the foot of every email (set from the
// Company details on each request).
let BRAND = { name: 'Venza Care UK', phone: '', url: '' };
function setBrand(b) { BRAND = Object.assign({}, BRAND, b || {}); }

// A plain, readable layout: a heading, paragraphs, and an optional button.
function render({ heading, lines = [], button, link }) {
  const foot = [BRAND.name, BRAND.phone, BRAND.url ? BRAND.url.replace(/^https?:\/\//, '') : ''].filter(Boolean);
  const html =
    '<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#1f302c;line-height:1.5">' +
    '<h2 style="color:#0d4f5c;font-size:20px">' + escapeHtml(heading) + '</h2>' +
    lines.map((l) => '<p>' + escapeHtml(l) + '</p>').join('') +
    (button ? '<p><a href="' + escapeHtml(button.url) + '" style="display:inline-block;background:#16808f;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold">' + escapeHtml(button.label) + '</a></p><p style="font-size:13px;color:#5a6b66">Or copy this link: ' + escapeHtml(button.url) + '</p>' : '') +
    (link ? '<p>' + escapeHtml(link.text) + ' <a href="' + escapeHtml(link.url) + '" style="color:#16808f;font-weight:bold">' + escapeHtml(link.label) + '</a></p>' : '') +
    '<p style="font-size:13px;color:#5a6b66">' + escapeHtml(BRAND.name) +
    (BRAND.phone ? ' · <a href="tel:' + escapeHtml(BRAND.phone.replace(/[^\d+]/g, '')) + '" style="color:#5a6b66">' + escapeHtml(BRAND.phone) + '</a>' : '') +
    (BRAND.url ? ' · <a href="' + escapeHtml(BRAND.url) + '" style="color:#5a6b66">' + escapeHtml(BRAND.url.replace(/^https?:\/\//, '')) + '</a>' : '') + '</p></div>';
  const text = [heading, ...lines, button ? button.label + ': ' + button.url : '', link ? link.text + ' ' + link.label + ': ' + link.url : '', foot.join(' · ')].filter(Boolean).join('\n\n');
  return { html, text };
}

/* Send one email. Returns true if it was accepted for delivery. */
async function send({ to, subject, heading, lines, button, link, replyTo }) {
  if (!configured() || !to) return false;
  const body = render({ heading: heading || subject, lines, button, link });
  try {
    const r = await fetch(API + '/emails', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign(
        { from: FROM, to: [to], subject: String(subject || '').replace(/[\r\n]+/g, ' ').slice(0, 200), html: body.html, text: body.text },
        // An address the mail service would reject would stop the whole email.
        replyTo && /^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i.test(String(replyTo)) ? { reply_to: String(replyTo) } : {}
      )),
    });
    if (!r.ok) console.error('[mail] send failed', r.status, await r.text().catch(() => ''));
    return r.ok;
  } catch (err) {
    console.error('[mail] send failed:', err.message);
    return false;
  }
}

/* Send the same message to many people, one email each (so addresses are
   never shared), in batches of 100. Returns how many were accepted. */
async function sendMany(recipients, message) {
  if (!configured() || !recipients.length) return 0;
  const body = render(message);
  let sent = 0;
  for (let i = 0; i < recipients.length; i += 100) {
    const batch = recipients.slice(i, i + 100).map((to) => ({
      from: FROM, to: [to], subject: message.subject, html: body.html, text: body.text,
    }));
    try {
      const r = await fetch(API + '/emails/batch', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify(batch),
      });
      if (r.ok) sent += batch.length;
      else console.error('[mail] batch failed', r.status, await r.text().catch(() => ''));
    } catch (err) {
      console.error('[mail] batch failed:', err.message);
    }
  }
  return sent;
}

/* A short alert to the enquiries inbox when a family or applicant gets in
   touch. Reply-To is the sender, so replying in the inbox answers them.
   CVs are never attached — the link goes to the staff hub, which needs a
   sign-in. Best effort: a failed email never fails the form. */
function alertInbox(inbox, { subject, heading, rows, replyTo, link }) {
  const to = (process.env.ALERT_EMAIL || '').trim() || inbox;
  const when = new Date().toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const lines = (rows || []).concat([['Received', when]]).filter((r) => r[1]).map((r) => r[0] + ': ' + r[1]);
  return send({ to, subject, heading, lines, replyTo: replyTo || undefined, button: link }).catch(() => false);
}

module.exports = { configured, send, sendMany, alertInbox, setBrand };
