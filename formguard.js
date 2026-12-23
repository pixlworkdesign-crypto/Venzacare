/* =============================================================
   Venza Care UK — protection for public forms
   -------------------------------------------------------------
   CSRF: a "double submit" token. The page sets a random value in
   a cookie and puts a signed copy (value + time + HMAC) in the
   form. A post is accepted only when both match, the signature is
   ours and the form is between 3 seconds and 6 hours old. The
   lower limit also stops bots that post instantly.

   Rate limits: counted in memory per server instance (a first
   line of defence) — callers also check stored submissions, which
   works across instances.
   ============================================================= */
const crypto = require('crypto');

// With no SESSION_SECRET (e.g. a preview), a key that stays the same across
// server instances of one deployment, so forms don't fail at random.
const SECRET = process.env.SESSION_SECRET || (process.env.VERCEL
  ? crypto.createHash('sha256').update('venza-form|' + (process.env.VERCEL_PROJECT_ID || '') + '|' + (process.env.VERCEL_GIT_COMMIT_SHA || '') + '|' + (process.env.VERCEL_URL || '')).digest('hex')
  : crypto.randomBytes(32).toString('hex'));
const COOKIE = 'vc_form';
const MIN_MS = 3000;
const MAX_MS = 6 * 60 * 60 * 1000;

const sign = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  const hit = raw.split(/;\s*/).find((c) => c.startsWith(name + '='));
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : '';
}

/* Call when rendering a form: returns the hidden-field value. */
function issue(req, res) {
  // One value per page view, even when the page has several forms.
  let nonce = req._formNonce || readCookie(req, COOKIE);
  if (!/^[A-Za-z0-9_-]{22,}$/.test(nonce)) {
    nonce = crypto.randomBytes(18).toString('base64url');
    res.cookie(COOKIE, nonce, {
      httpOnly: true, sameSite: 'lax', path: '/',
      secure: process.env.NODE_ENV === 'production' || !!process.env.VERCEL,
      maxAge: MAX_MS,
    });
  }
  req._formNonce = nonce;
  const ts = Date.now().toString(36);
  return nonce + '.' + ts + '.' + sign(nonce + '.' + ts);
}

/* Call on submit: '' if fine, otherwise the reason ('expired', 'too-fast', 'invalid'). */
function check(req, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return 'invalid';
  const [nonce, ts, mac] = parts;
  const expect = sign(nonce + '.' + ts);
  const a = Buffer.from(mac), b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return 'invalid';
  if (nonce !== readCookie(req, COOKIE)) return 'invalid';
  const age = Date.now() - parseInt(ts, 36);
  if (!(age >= 0)) return 'invalid';
  if (age < MIN_MS) return 'too-fast';
  if (age > MAX_MS) return 'expired';
  return '';
}

/* A one-way, keyed fingerprint of the visitor's address, so stored records
   can be rate-limited without keeping anyone's IP address. */
function ipKey(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  return sign('ip:' + ip).slice(0, 22);
}

/* Simple in-memory window counter: allow(key, max, windowMs). */
const hits = new Map();
function allow(key, max, windowMs) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) { hits.set(key, list); return false; }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
  return true;
}

module.exports = { issue, check, ipKey, allow, fingerprint: (s) => sign('fp:' + s).slice(0, 22) };
