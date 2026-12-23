/* =============================================================
   Venza Care UK — professional referrals
   -------------------------------------------------------------
   Validation, storage and the notification email for the
   For professionals referral form. Stored as staff hub records
   (collection "referrals"), so no database migration is needed.

   Privacy: the form asks professionals NOT to include names, NHS
   numbers or clinical history. The notification email carries
   only a reference, urgency and a link to the staff hub (which
   needs a sign-in); nothing from the form is written to the logs.
   ============================================================= */
const crypto = require('crypto');
const db = require('./db');
const mailer = require('./mailer');
const formguard = require('./formguard');

const STATUSES = ['New', 'Contacted', 'In progress', 'Completed', 'Not going ahead'];
const OPTIONS = {
  urgency: ['Urgent — ready for discharge now', 'Within a week', 'Within a month', 'Planning ahead'],
  contact: ['Phone', 'Email', 'Either'],
  location: ['In hospital', 'At home', 'In another care home', 'Other'],
  funding: ['NHS Continuing Healthcare', 'Local authority', 'Self-funded', 'Not sure yet'],
};
const COLLECTION = 'referrals';

// Plain text only: trimmed, control characters removed, length-limited.
const text = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+\n/g, '\n').trim().slice(0, n);
const one = (v, n) => text(v, n).replace(/\s+/g, ' ');
const list = (v) => [].concat(v || []).map((x) => one(x, 80)).filter(Boolean);
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[A-Za-z]{2,}$/;
// Personal webmail is allowed (some agencies use it), but checked for shape.
const PHONE = /^\+?[\d\s()-]{10,20}$/;
// Things that look like an NHS number (10 digits, often 3-3-4).
const NHS_LIKE = /\b\d{3}[\s-]?\d{3}[\s-]?\d{4}\b/;

/* Read and check the posted form. Returns { form, errors } where errors maps
   field name → message (empty when the form is fine). */
function clean(f, locals, SITE) {
  const careNames = require('./content').careTypeNames(SITE);
  const homeIds = locals.homes.map((h) => h.id);
  const regions = [...new Set(locals.homes.map((h) => h.region).filter(Boolean))];
  const pick = (v, allowed) => (allowed.includes(v) ? v : '');
  const form = {
    name: one(f.name, 120), jobTitle: one(f.jobTitle, 120), organisation: one(f.organisation, 160),
    email: one(f.email, 200).toLowerCase(), phone: one(f.phone, 40),
    contact: pick(one(f.contact, 20), OPTIONS.contact),
    home: pick(one(f.home, 80), homeIds), region: pick(one(f.region, 80), regions),
    care: list(f.care).filter((c) => careNames.includes(c)),
    needs: list(f.needs).filter((s) => locals.specialisms.includes(s)),
    urgency: pick(one(f.urgency, 60), OPTIONS.urgency),
    location: pick(one(f.location, 40), OPTIONS.location),
    funding: pick(one(f.funding, 40), OPTIONS.funding),
    enquiry: text(f.enquiry, 2000),
    privacy: f.privacy === 'yes', aware: f.aware === 'yes',
  };
  const errors = {};
  if (form.name.length < 2) errors.name = 'Enter your name.';
  if (form.jobTitle.length < 2) errors.jobTitle = 'Enter your job title.';
  if (form.organisation.length < 2) errors.organisation = 'Enter your organisation.';
  if (!EMAIL.test(form.email)) errors.email = 'Enter a work email address, like name@nhs.net.';
  if (!PHONE.test(form.phone)) errors.phone = 'Enter a phone number we can reach you on, including the area code.';
  if (!form.contact) errors.contact = 'Choose how you’d like us to contact you.';
  if (!form.urgency) errors.urgency = 'Choose how soon a place is needed.';
  if (form.enquiry.length < 10) errors.enquiry = 'Tell us briefly about the care needed (at least 10 characters).';
  else if (NHS_LIKE.test(form.enquiry)) errors.enquiry = 'This looks like it may include an NHS number. Please remove it — we’ll ask for identifying details securely when we call you.';
  if (!form.privacy) errors.privacy = 'Confirm you’ve read how we handle referrals.';
  if (!form.aware) errors.aware = 'Confirm the person, or someone acting for them, knows about this referral.';
  return { form, errors };
}

function newRef() {
  return 'REF-' + crypto.randomBytes(5).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, '').padEnd(6, '7').slice(0, 6);
}

async function all() {
  const rows = await db.records.list(COLLECTION);
  return rows.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

// How many referrals came from this (fingerprinted) address recently.
async function recentFrom(ip, ms) {
  const since = Date.now() - ms;
  return (await db.records.list(COLLECTION)).filter((r) => r.ipKey === ip && new Date(r.createdAt).getTime() > since).length;
}

/* Store a referral. The same person sending the same referral again within a
   day is recognised as a duplicate and not stored twice. */
async function save(form, { ip, homes }) {
  const fp = formguard.fingerprint([form.email, form.home, form.region, form.urgency, form.enquiry.toLowerCase().replace(/\s+/g, ' ')].join('|'));
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const existing = (await db.records.list(COLLECTION)).find((r) => r.fingerprint === fp && new Date(r.createdAt).getTime() > dayAgo);
  if (existing) return { record: existing, duplicate: true };
  const home = homes.find((h) => h.id === form.home);
  const record = Object.assign({}, form, {
    ref: newRef(),
    homeName: home ? home.name : '',
    status: 'New', notes: [],
    fingerprint: fp, ipKey: ip,
    createdAt: new Date().toISOString(),
  });
  delete record.privacy; delete record.aware;
  record.acknowledged = { privacy: true, personAware: true };
  record.id = record.ref.toLowerCase();
  await db.records.put(COLLECTION, record.id, record);
  return { record, duplicate: false };
}

/* The notification email: a reference and a link, nothing about the person.
   Goes only to REFERRAL_EMAIL — if that isn't set, nothing is sent and the
   staff hub shows a warning instead. Best effort: never fails the form. */
function recipient() {
  const to = (process.env.REFERRAL_EMAIL || '').trim();
  return EMAIL.test(to) ? to : '';
}
function notify(record, base) {
  const to = recipient();
  if (!to || !mailer.configured()) {
    if (!to) console.warn('[referral] REFERRAL_EMAIL is not set, so no notification email was sent for a new referral.');
    return Promise.resolve(false);
  }
  return mailer.send({
    to,
    subject: 'New professional referral ' + record.ref + (/^Urgent/.test(record.urgency) ? ' (urgent)' : ''),
    heading: 'New professional referral',
    lines: [
      'Reference: ' + record.ref,
      'How soon: ' + record.urgency,
      'Received: ' + new Date(record.createdAt).toLocaleString('en-GB', { timeZone: 'Europe/London' }),
      'The details are in the staff hub. For privacy they are not included in this email.',
    ],
    button: { label: 'Open the referral', url: base + '/admin/referrals/' + record.id },
  }).catch(() => false);
}

module.exports = { STATUSES, OPTIONS, COLLECTION, clean, save, all, recentFrom, notify, recipient };
