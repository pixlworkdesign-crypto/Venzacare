/* =============================================================
   Staff hub — every /admin page
   -------------------------------------------------------------
   Sign-in, the people & access screens, homes, enquiries, jobs,
   applications, the noticeboard, documents, certificates, the
   staff directory and the activity log.

   Every route checks two things on the server, whatever the page
   shows: the person's level for the area (none / view / edit),
   and whether they cover the home the thing belongs to.
   ============================================================= */

const path = require('path');
const multer = require('multer');
const db = require('../db');
const storage = require('../storage');
const mailer = require('../mailer');
const visits = require('../visits');
const { DEFAULT_TEXT, textOf, faqsOf, whatToBringOf, SITE_IMAGES, FACILITY_GROUPS, careTypesOf, careTypeNames, specialistCareOf, facilitiesOf, facilityNames, homeFacilityNames, homeAddress } = require('../content');
const auth = require('./auth');
const analytics = require('../analytics');
const referrals = require('../referrals');
const access = require('./access');

const { AREAS, PRESETS, PRESET_NAMES, MANAGER_PRESETS, LEVEL_WORDS, RANK, BUILTIN_OWNER, can, covers, isCustom, homesLabel } = access;

const CQC_OPTIONS = ['Outstanding', 'Good', 'Requires improvement', 'Inadequate', 'Registered'];
const STEPS = ['New', 'Called', 'Visit booked', 'Visited', 'Moved in'];
const NEXT_STEP = { New: 'Called', Called: 'Visit booked', 'Visit booked': 'Visited', Visited: 'Moved in' };
const PREV_STEP = { Called: 'New', Visited: 'Visit booked', 'Moved in': 'Visited' };
const STEP_WORDS = { New: 'Needs a call', Called: 'Called', 'Visit booked': 'Visit booked', Visited: 'Visited', 'Moved in': 'Moved in', 'Not going ahead': 'Not going ahead' };
const DOC_FOLDERS = ['Policies', 'Staff handbook', 'Forms', 'Training', 'Managers'];
const DOC_TYPES = ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.txt', '.rtf', '.jpg', '.jpeg', '.png'];
const CERT_TYPES = ['.pdf', '.jpg', '.jpeg', '.png', '.heic', '.webp', '.doc', '.docx'];

// One way of writing dates across the hub, always in UK time: "5 Mar 2026"
// and "5 Mar 2026, 14:30".
const ukDate = (v) => { const d = new Date(v); return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' }); };
const ukDateTime = (v) => { const d = new Date(v); return isNaN(d) ? '' : ukDate(d) + ', ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }); };
const text = (v, max) => String(v == null ? '' : v).trim().slice(0, max || 500);
// A typed-in address (one line or several) as a single line: "Flat 2, 12 Victoria Road".
const addressLine = (v) => text(String(v == null ? '' : v).split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean).join(', '), 200);
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || ''));
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'home';

function uploader(types) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      const ok = types.includes(path.extname(file.originalname).toLowerCase());
      // Remembered so the reply can say the file wasn't accepted.
      if (!ok) (req.rejectedFiles = req.rejectedFiles || []).push(String(file.originalname).slice(0, 80));
      cb(null, ok);
    },
  });
}
const docUpload = uploader(DOC_TYPES);
const certUpload = uploader(CERT_TYPES);
const csvUpload = uploader(['.csv', '.txt']);
const photoUpload = uploader(['.jpg', '.jpeg', '.png', '.webp', '.avif']).fields([
  { name: 'photoFile', maxCount: 1 },
  { name: 'galleryFiles', maxCount: 20 },
]);
const siteImageUpload = uploader(['.jpg', '.jpeg', '.png', '.webp', '.avif']).fields(SITE_IMAGES.map((s) => ({ name: 'img_' + s.key, maxCount: 1 })));

/* Map position from a UK postcode (postcodes.io, free, no key). Best effort. */
async function geocode(postcode) {
  const pc = String(postcode || '').replace(/\s+/g, '');
  if (!pc) return null;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 4000);
    const r = await fetch('https://api.postcodes.io/postcodes/' + encodeURIComponent(pc), { signal: ctl.signal });
    clearTimeout(t);
    const d = r.ok ? await r.json() : null;
    if (!d || !d.result) return null;
    // Region for the Find a home filter: the county, or London, or the wider region.
    const x = d.result;
    const region = x.region === 'London' ? 'London' : x.admin_county || x.region || '';
    return { lat: x.latitude, lng: x.longitude, region };
  } catch (e) { return null; }
}

/* A CSV file as rows of cells. Handles quoted cells with commas, quotes
   ("") and line breaks inside them, as Excel and Google Sheets save them. */
function parseCsv(src) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

module.exports = function mountHub(app, deps) {
  const { wrap, siteUrl, config } = deps;
  const careNames = (res) => careTypeNames(res.locals.SITE);
  const { ADMIN_USER, ADMIN_PASS, SESSION_SECRET, SEALED, sealedHint } = config;

  // Hub pages hold families' and staff's personal details: never keep a copy
  // in the browser (so Back after signing out shows nothing) or anywhere else.
  app.use('/admin', (req, res, next) => {
    res.set('Cache-Control', 'no-store, private');
    res.set('Pragma', 'no-cache');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });

  /* Hub forms only accept posts sent from the hub itself. The session cookie
     is already withheld from other sites' forms (SameSite), and this checks
     what the browser says about where the form came from as well. Requests
     with neither header (not from a browser page) are left to the session. */
  app.use('/admin', (req, res, next) => {
    if (req.method !== 'POST') return next();
    const site = String(req.headers['sec-fetch-site'] || '');
    if (site === 'same-origin') return next();
    if (site === 'cross-site') return res.status(403).send('This form has to be sent from the staff hub itself.');
    const from = String(req.headers.origin && req.headers.origin !== 'null' ? req.headers.origin : req.headers.referer || '');
    if (!from) return next();
    let host = '';
    try { host = new URL(from).host; } catch (e) { host = ''; }
    const ok = new Set([String(req.get('host') || '')]);
    try { ok.add(new URL(siteUrl(req)).host); } catch (e) { /* no SITE_URL */ }
    if (host && ok.has(host)) return next();
    return res.status(403).send('This form has to be sent from the staff hub itself.');
  });

  // When a file was turned away for its type, add that to the message shown
  // after the form, so a "Saved" or "Uploaded" never hides it.
  app.use('/admin', (req, res, next) => {
    const redirect = res.redirect.bind(res);
    res.redirect = function (a, b) {
      const status = typeof a === 'number' ? a : null;
      let url = status ? b : a;
      if (req.rejectedFiles && req.rejectedFiles.length && typeof url === 'string' && !/done=Nothing%20was%20uploaded/.test(url)) {
        const note = (req.rejectedFiles.length === 1 ? '“' + req.rejectedFiles[0] + '” wasn’t accepted' : req.rejectedFiles.length + ' files weren’t accepted') + ' — that type of file can’t be uploaded here.';
        const m = url.match(/([?&])done=([^&#]*)/);
        url = m ? url.replace(m[0], m[1] + 'done=' + encodeURIComponent(decodeURIComponent(m[2]) + ' But please check: ' + note))
          : url + (url.includes('?') ? '&' : '?') + 'done=' + encodeURIComponent('Please check: ' + note);
      }
      // Sign the message, so only messages the hub itself wrote are shown
      // (a link can't make a fake one appear, e.g. "call this number").
      if (typeof url === 'string') {
        const m2 = url.match(/([?&])done=([^&#]*)/);
        if (m2 && !/[?&]ds=/.test(url)) {
          let msg = ''; try { msg = decodeURIComponent(m2[2]); } catch (e) { msg = ''; }
          url = url.replace(m2[0], m2[0] + '&ds=' + flashSig(msg));
        }
      }
      return status ? redirect(status, url) : redirect(url);
    };
    next();
  });
  function flashSig(msg) {
    return require('crypto').createHmac('sha256', String(SESSION_SECRET || '')).update('flash|' + String(msg)).digest('base64url').slice(0, 16);
  }
  // The ?done= message to show, or '' if it didn't come from the hub.
  function flashOf(req) {
    const msg = typeof req.query.done === 'string' ? req.query.done : '';
    if (!msg || !SESSION_SECRET) return '';
    const a = Buffer.from(String(req.query.ds || '')); const b = Buffer.from(flashSig(msg));
    return a.length === b.length && require('crypto').timingSafeEqual(a, b) ? msg.slice(0, 600) : '';
  }

  /* ---------- Shared helpers ---------- */
  async function log(actor, textLine) {
    await db.records.put('activity', db.uid('act'), {
      at: new Date().toISOString(),
      actorId: actor ? actor.id : '',
      actorName: actor ? actor.name : 'System',
      text: textLine,
    });
  }

  // A record's date as YYYY-MM-DD, whether it's stored as text (file storage)
  // or comes back from Postgres as a Date.
  function dayOf(v) {
    const d = v instanceof Date ? v : new Date(v);
    return isNaN(d) ? String(v || '').slice(0, 10) : d.toISOString().slice(0, 10);
  }

  // A UK-style phone number: digits with optional spaces, brackets, dashes
  // and a leading +, and 10–13 digits in all.
  function okPhone(v) {
    const digits = String(v || '').replace(/\D/g, '');
    return /^\+?[\d\s()-]+$/.test(String(v || '').trim()) && digits.length >= 10 && digits.length <= 13;
  }

  function deny(res, message) {
    res.status(403).render('hub/denied', { title: 'Not available', message: message || 'Your access doesn’t include this page. Ask an admin if you need it.' });
  }

  // Middleware: must be signed in (and, optionally, have a level for an area).
  function need(area, level) {
    return wrap(async (req, res, next) => {
      if (SEALED) return res.status(503).render('admin/login', { error: sealedHint(), showDemo: false, notice: null, identifier: '' });
      const me = await auth.currentUser(req, SESSION_SECRET);
      if (!me) return res.redirect('/admin/login?next=' + encodeURIComponent(req.originalUrl));
      req.me = me;
      retentionSweep(me); // at most once a day; never blocks the page
      await shellLocals(req, res);
      if (area && !(Array.isArray(area) ? area.some((a) => can(me, a, level)) : can(me, area, level))) return deny(res);
      next();
    });
  }

  async function shellLocals(req, res) {
    const me = req.me;
    const [posts, reads] = await Promise.all([visiblePosts(me), db.records.list('post_reads')]);
    const readSet = new Set(reads.filter((r) => r.userId === me.id).map((r) => r.postId));
    let newEnquiries = 0;
    if (can(me, 'enquiries', 'view')) {
      newEnquiries = (await enquiryList(me)).filter((e) => e.stage === 'New').length;
    }
    let newReferrals = 0;
    if (can(me, 'referrals', 'view')) newReferrals = (await referralList(me)).filter((r) => r.status === 'New').length;
    let newApplications = 0;
    if (can(me, 'applications', 'view')) {
      const ids = new Set((await db.jobs()).filter((j) => covers(me, j.homeId)).map((j) => j.id));
      newApplications = (await db.applications()).filter((a) => ids.has(a.jobId) && (a.status || 'new') === 'new').length;
    }
    Object.assign(res.locals, {
      me,
      hubCan: (a, l) => can(me, a, l),
      navCounts: {
        noticeboard: posts.filter((p) => p.mustRead && !readSet.has(p.id)).length,
        enquiries: newEnquiries,
        recruitment: newApplications,
        referrals: newReferrals,
      },
      homesLabel: (u) => homesLabel(u, res.locals.hubHomes),
      hubHomes: await db.allHomes(),
      AREAS, PRESETS, PRESET_NAMES, LEVEL_WORDS, STEP_WORDS, STEPS,
      hubDate: ukDate, hubDateTime: ukDateTime,
      visitWhen: (v) => (String(v).length > 10 ? visits.whenLabel(v.slice(0, 10), v.slice(11, 16)) : visits.dayLabel(v)),
      mailOn: mailer.configured(),
      flash: flashOf(req),
    });
  }

  function back(res, url, message) {
    res.redirect(url + (url.includes('?') ? '&' : '?') + 'done=' + encodeURIComponent(message));
  }

  // Can `viewer` see things belonging to `person`? (same home, or company-wide)
  function coversPerson(viewer, person) {
    if (viewer.homes === 'all') return true;
    if (person.homes === 'all') return false;
    return (person.homes || []).some((h) => covers(viewer, h));
  }

  const homeIdByName = async (name) => {
    const h = (await db.allHomes()).find((x) => x.name === name);
    return h ? h.id : '';
  };

  /* ---------- Sign in / out ---------- */
  app.get('/admin/login', wrap(async (req, res) => {
    if (SEALED) return res.status(503).render('admin/login', { error: sealedHint(), showDemo: false, notice: null, identifier: '' });
    if (await auth.currentUser(req, SESSION_SECRET)) return res.redirect('/admin');
    res.render('admin/login', {
      error: null, identifier: '',
      notice: flashOf(req) || null,
      showDemo: !config.IS_PROD,
    });
  }));

  app.post('/admin/login', wrap(async (req, res) => {
    if (SEALED) return res.status(503).render('admin/login', { error: sealedHint(), showDemo: false, notice: null, identifier: '' });
    const identifier = text(req.body.identifier || req.body.username, 200);
    const password = String(req.body.password || '');
    const fail = (msg) => res.status(401).render('admin/login', { error: msg, identifier, notice: null, showDemo: !config.IS_PROD });

    if (await auth.isLockedOut(req, identifier)) return fail('Too many wrong attempts. Wait 15 minutes, or ask a manager to send you a new sign-in link.');

    // Emergency login from the hosting settings (off when ADMIN_PASS is unset).
    if (ADMIN_PASS && identifier.toLowerCase() === ADMIN_USER.toLowerCase() && deps.sameText(password, ADMIN_PASS)) {
      await auth.clearFailures(req, identifier);
      auth.setSessionCookie(res, SESSION_SECRET, BUILTIN_OWNER);
      return res.redirect(safeNext(req.query.next));
    }

    const user = await auth.findByEmail(identifier);
    // Check a password even when there's no such account, so the reply takes
    // the same time either way and can't be used to find out who works here.
    const good = await auth.verifyPassword(password, (user && user.passwordHash) || auth.DUMMY_HASH);
    if (user && user.passwordHash && good) {
      if (user.status === 'paused') return fail('Your account is paused. Speak to your manager if you think this is a mistake.');
      await auth.clearFailures(req, identifier);
      user.lastActive = new Date().toISOString();
      await auth.saveUser(user);
      auth.setSessionCookie(res, SESSION_SECRET, user);
      return res.redirect(safeNext(req.query.next));
    }
    await auth.recordFailure(req, identifier);
    if (await auth.isLockedOut(req, identifier)) {
      await log(null, 'Sign-in locked for 15 minutes after 5 wrong passwords for “' + identifier.slice(0, 120) + '”');
    }
    fail('That email and password don’t match. Check for typos, or use “Forgotten your password?”. New here? Use the link in your invite.');
  }));

  function safeNext(n) {
    n = String(n || '');
    return /^\/admin(\/|$|\?)/.test(n) ? n : '/admin';
  }

  app.post('/admin/logout', wrap(async (req, res) => {
    await auth.endSession(req);
    auth.clearSessionCookie(res);
    res.redirect('/admin/login?done=' + encodeURIComponent('You’ve signed out.'));
  }));

  /* ---------- Invite & reset links ---------- */
  /* A person can hold several live links of a kind at once, so sending a
     new one doesn't break one already passed on. They all stop working
     once a password is set. (Older accounts may still have the single
     xTokenHash / xExpires pair.) */
  function liveLinks(u, kind) {
    const now = new Date();
    const list = (u[kind + 'Links'] || []).slice();
    if (u[kind + 'TokenHash']) list.push({ hash: u[kind + 'TokenHash'], expires: u[kind + 'Expires'] });
    return list.filter((l) => l.hash && l.expires && new Date(l.expires) > now);
  }

  async function userByToken(kind, token) {
    const h = auth.hashToken(token);
    return (await auth.allUsers()).find((x) => liveLinks(x, kind).some((l) => l.hash === h)) || null;
  }

  /* Links are built from SITE_URL, or else the address the page was opened
     on. A *.vercel.app deployment or preview address is usually behind
     Vercel's own login, so a link built from it asks people to sign in to
     Vercel. Say so, instead of leaving it to be discovered. */
  function linkWarning(req) {
    let host = '';
    try { host = new URL(siteUrl(req)).host; } catch (e) { return null; }
    return deps.isOneOffVercelHost(host) ? host : null;
  }

  // Who sent a link, as the email should name them.
  function sender(req, by) {
    const company = siteOf(req).name || 'Venza Care';
    return by.builtin ? company : by.name + ' at ' + company;
  }
  const siteOf = (req) => (req.res && req.res.locals && req.res.locals.SITE) || {};
  function inviteLine(req, user, by) {
    const where = user.homes === 'all' ? 'all our homes' : homesLabel(user, (req.res && req.res.locals.hubHomes) || []);
    const role = user.title || user.preset;
    return (by ? sender(req, by) + ' has invited you' : 'You’ve been invited') + ' to the Venza Care staff hub as ' + role + ' for ' + where + '.';
  }

  async function issueLink(req, user, kind, by) {
    const token = auth.newToken();
    const link = { hash: auth.hashToken(token), expires: new Date(Date.now() + (kind === 'invite' ? 7 : 1) * 86400000).toISOString() };
    user[kind + 'Links'] = liveLinks(user, kind).concat(link).slice(-5); // keep the latest five
    delete user[kind + 'TokenHash']; delete user[kind + 'Expires'];
    await auth.saveUser(user);
    const trusted = deps.trustedSiteUrl(req);
    const url = (trusted || siteUrl(req)) + '/admin/' + kind + '/' + token;
    const emailed = trusted && await mailer.send({
      to: user.email,
      subject: kind === 'invite' ? 'You’re invited to the Venza Care staff hub' : 'Reset your Venza Care staff hub password',
      heading: kind === 'invite' ? 'Welcome to the Venza Care staff hub' : 'Reset your password',
      lines: kind === 'invite'
        ? ['Hi ' + user.name.split(' ')[0] + ',', inviteLine(req, user, by), 'Use the button below to set your password. The link works for 7 days.']
        : ['Hi ' + user.name.split(' ')[0] + ',',
          by ? sender(req, by) + ' sent you this link to choose a new password for the Venza Care staff hub. It works for 24 hours.'
            : 'Use the button below to choose a new password. The link works for 24 hours. If you didn’t ask for this, you can ignore this email.'],
      button: { label: kind === 'invite' ? 'Set my password' : 'Choose a new password', url },
    });
    return { url, emailed: !!emailed };
  }

  async function alreadySignedIn(req) {
    return !SEALED && !!(await auth.currentUser(req, SESSION_SECRET));
  }

  for (const kind of ['invite', 'reset']) {
    app.get('/admin/' + kind + '/:token', wrap(async (req, res) => {
      const user = await userByToken(kind, req.params.token);
      if (!user && await alreadySignedIn(req)) return res.redirect('/admin?done=' + encodeURIComponent('Your password is already set and you’re signed in.'));
      res.render('hub/set-password', { title: 'Set your password', kind, user, error: user ? null : 'This link has expired or has already been used. Ask your manager to send a new one.' });
    }));
    app.post('/admin/' + kind + '/:token', wrap(async (req, res) => {
      const user = await userByToken(kind, req.params.token);
      // A second press of Save lands here after the first one already used
      // the link and signed them in, so just carry on into the hub.
      if (!user && await alreadySignedIn(req)) return res.redirect('/admin?done=' + encodeURIComponent('Your password is set and you’re signed in.'));
      if (!user) return res.render('hub/set-password', { title: 'Set your password', kind, user: null, error: 'This link has expired or has already been used. Ask your manager to send a new one.' });
      const pw = String(req.body.password || '');
      const problem = auth.passwordProblem(pw, user) || (pw !== String(req.body.confirm || '') ? 'The two passwords don’t match.' : null);
      if (problem) return res.render('hub/set-password', { title: 'Set your password', kind, user, error: problem });
      user.passwordHash = await auth.hashPassword(pw);
      delete user.inviteTokenHash; delete user.inviteExpires; delete user.resetTokenHash; delete user.resetExpires;
      delete user.inviteLinks; delete user.resetLinks;
      if (user.status === 'invited') user.status = 'active';
      user.sessionVersion = (user.sessionVersion || 0) + 1; // signs out any other devices
      user.lastActive = new Date().toISOString();
      await auth.saveUser(user);
      await log(user, kind === 'invite' ? user.name + ' accepted their invite' : user.name + ' reset their password');
      if (user.status !== 'active') return res.redirect('/admin/login?done=' + encodeURIComponent('Password saved. Your account is paused, so you can’t sign in yet.'));
      auth.setSessionCookie(res, SESSION_SECRET, user);
      res.redirect('/admin?done=' + encodeURIComponent('Welcome, ' + user.name.split(' ')[0] + '! Your password is set.'));
    }));
  }

  app.get('/admin/forgot', (req, res) => {
    res.render('hub/forgot', { title: 'Forgotten password', sent: false, mailOn: mailer.configured() });
  });
  app.post('/admin/forgot', wrap(async (req, res) => {
    const user = await auth.findByEmail(text(req.body.email, 200));
    // At most 10 requests an hour from one place, and 3 emails an hour (5 a
    // day) to one person, so nobody can flood a colleague's inbox. The reply
    // is the same either way.
    const busy = await deps.overLimit('forgot:' + deps.ipKey(req), 10, 60 * 60 * 1000);
    if (!busy && user && user.status === 'active' && mailer.configured() && deps.trustedSiteUrl(req)) {
      const hourOk = !(await deps.overLimit('forgot-user-h:' + user.id, 3, 60 * 60 * 1000));
      const dayOk = !(await deps.overLimit('forgot-user-d:' + user.id, 5, 24 * 60 * 60 * 1000));
      if (hourOk && dayOk) await issueLink(req, user, 'reset');
    }
    // Same answer whether or not the email exists, so it can't be used to check who works here.
    res.render('hub/forgot', { title: 'Forgotten password', sent: true, mailOn: mailer.configured() });
  }));

  /* ---------- Overview ---------- */
  app.get('/admin', need(), wrap(async (req, res) => {
    const me = req.me;
    const posts = await visiblePosts(me);
    const reads = new Set((await db.records.list('post_reads')).filter((r) => r.userId === me.id).map((r) => r.postId));
    const certs = await visibleCertificates(me);
    const due = certs.filter((c) => ['expired', 'soon'].includes(certState(c).key));
    const users = can(me, 'people', 'view') ? await auth.allUsers() : [];
    res.render('hub/overview', {
      title: 'Overview',
      unread: posts.filter((p) => p.mustRead && !reads.has(p.id)),
      pinned: posts.filter((p) => p.pinned).slice(0, 3),
      due,
      waiting: can(me, 'enquiries', 'view') ? (await enquiryList(me)).filter((e) => e.stage === 'New') : null,
      upcoming: can(me, 'enquiries', 'view')
        ? (await enquiryList(me))
          .filter((e) => e.stage === 'Visit booked' && e.visitAt && e.visitAt.slice(0, 10) >= visits.ukStamp().slice(0, 10))
          .sort((a, b) => (a.visitAt < b.visitAt ? -1 : 1))
          .slice(0, 8)
          .map((e) => Object.assign(e, { whenText: e.visitAt.length > 10 ? visits.whenLabel(e.visitAt.slice(0, 10), e.visitAt.slice(11, 16)) : visits.dayLabel(e.visitAt) }))
        : null,
      pendingInvites: users.filter((u) => u.status === 'invited' && coversPerson(me, u)).length,
      noRealOwner: me.builtin && !users.some((u) => u.preset === 'Site administrator' && u.status === 'active'),
      health: can(me, 'people', 'edit') ? await db.health() : null,
      // Visitor figures are for the whole website, so only whole-company users see them.
      stats: can(me, 'activity', 'view') && me.homes === 'all' ? await visitorStats(req.query.days) : null,
    });
  }));

  /* ---------- Homes ---------- */
  app.get('/admin/homes', need(['homes', 'availability'], 'view'), wrap(async (req, res) => {
    const list = (await db.allHomes()).filter((h) => covers(req.me, h.id));
    res.render('admin/homes', { title: 'Homes', homes: list });
  }));

  /* ---------- Our team ----------
     The people on the public Our team page. Like site images, only people
     with "Website photos" access (Site administrators and Admins) can see or change it. */
  const teamUpload = uploader(['.jpg', '.jpeg', '.png', '.webp', '.avif']).single('photoFile');

  // The Our team page is switched off; its hub page is no longer in the menu.
  // Site-wide pictures and the company Our team page affect every home, so
  // they need whole-company access as well as "Website photos".
  const wholeCompany = (req, res, next) => (req.me && req.me.homes === 'all') ? next()
    : deny(res, 'This changes the whole website, so it’s only open to people with access to all homes.');
  // The Our team list now lives elsewhere; keep any saved message on the way.
  app.get('/admin/team', need('photos', 'edit'), (req, res) => res.redirect('/admin' + (req.query.done ? '?done=' + encodeURIComponent(text(req.query.done, 300)) : '')));

  // Put someone from the staff directory on the page, at the end.
  app.post('/admin/team/from-directory', need('photos', 'edit'), wholeCompany, wrap(async (req, res) => {
    const user = await auth.getUser(text(req.body.userId, 80));
    if (!user || user.builtin || user.status === 'invited') return back(res, '/admin/team', 'Choose someone from the list.');
    const team = await db.teamMembers();
    if (team.some((m) => m.userId === user.id)) return back(res, '/admin/team', user.name + ' is already on the page.');
    const order = team.reduce((n, m) => Math.max(n, m.order || 0), 0) + 1;
    await db.records.put('team', db.uid('team'), { userId: user.id, name: user.name, role: text(user.title, 100), bio: '', order, photo: '' });
    await log(req.me, req.me.name + ' added ' + user.name + ' to the Our team page');
    back(res, '/admin/team', 'Added ' + user.name + '.');
  }));

  // Move someone one place up or down; renumbers everyone 1, 2, 3…
  app.post('/admin/team/:id/move', need('photos', 'edit'), wholeCompany, wrap(async (req, res) => {
    const team = await db.teamMembers();
    const i = team.findIndex((m) => m.id === req.params.id);
    const j = i + (req.body.dir === 'up' ? -1 : 1);
    if (i > -1 && j > -1 && j < team.length) [team[i], team[j]] = [team[j], team[i]];
    for (let n = 0; n < team.length; n++) {
      if (team[n].order === n + 1) continue;
      const rec = await db.records.get('team', team[n].id);
      if (rec) await db.records.put('team', rec.id, Object.assign(rec, { order: n + 1 }));
    }
    res.redirect('/admin/team');
  }));

  // Show or hide the whole Our team page (and its menu and footer links).
  // Home teams: which staff appear in "Meet the team" on their home's page.
  // One choice per person; they show on every home they work at.
  app.post('/admin/team/home-staff', need('photos', 'edit'), wrap(async (req, res) => {
    const on = new Set([].concat(req.body.show || []));
    let changed = 0;
    for (const u of await auth.allUsers()) {
      // Only people at homes this person covers can be changed here.
      if (u.status === 'invited' || u.homes === 'all' || !coversPerson(req.me, u)) continue;
      const want = on.has(u.id);
      if (!!u.showOnWebsite !== want) { u.showOnWebsite = want; await auth.saveUser(u); changed++; }
    }
    if (changed) await log(req.me, req.me.name + ' changed who appears in Meet the team on the home pages');
    back(res, '/admin/team#home-teams', 'Saved. The home pages show the change straight away.');
  }));

  app.post('/admin/team/visibility', need('photos', 'edit'), wholeCompany, wrap(async (req, res) => {
    const show = req.body.show === '1';
    await db.saveSettings({ teamHidden: !show });
    await log(req.me, req.me.name + (show ? ' made the Our team page visible on the website' : ' hid the Our team page from the website'));
    back(res, '/admin/team', show ? 'The Our team page is now on the website.' : 'The Our team page is now hidden from the website.');
  }));

  app.get('/admin/team/new', need('photos', 'edit'), wholeCompany, wrap(async (req, res) => {
    res.render('admin/team-form', { title: 'Add a team member', member: { order: (await db.teamMembers()).reduce((n, m) => Math.max(n, m.order || 0), 0) + 1 }, mode: 'new' });
  }));

  app.get('/admin/team/:id/edit', need('photos', 'edit'), wholeCompany, wrap(async (req, res) => {
    const member = await db.records.get('team', req.params.id);
    if (!member) return res.redirect('/admin/team');
    const linked = member.userId ? await auth.getUser(member.userId) : null;
    if (member.userId && !linked) return res.redirect('/admin/team');
    if (linked) Object.assign(member, { name: linked.name, staffPhoto: linked.photoKey && linked.photoConsent ? '/admin/staff-photo/' + linked.id : '' });
    res.render('admin/team-form', { title: 'Edit ' + member.name, member, mode: 'edit' });
  }));

  // One handler for add (no id) and edit (id).
  async function saveTeamMember(req, res) {
    const f = req.body;
    const existing = req.params.id ? await db.records.get('team', req.params.id) : null;
    if (req.params.id && !existing) return res.redirect('/admin/team');
    const formUrl = existing ? '/admin/team/' + existing.id + '/edit' : '/admin/team/new';
    const linked = existing && existing.userId ? await auth.getUser(existing.userId) : null;
    const name = linked ? linked.name : text(f.name, 80);
    if (!name) return back(res, formUrl, 'Give the team member a name.');
    let photo = existing ? existing.photo || '' : '';
    if (f.removePhoto) photo = '';
    if (req.file) {
      try { photo = await storage.savePhoto(req.file); } catch (err) { return back(res, formUrl, err.message); }
    }
    const member = {
      ...(existing && existing.userId ? { userId: existing.userId } : {}),
      name,
      role: text(f.role, 100),
      bio: text(f.bio, 600),
      order: parseInt(f.order, 10) || 0,
      photo,
    };
    const id = existing ? existing.id : db.uid('team');
    await db.records.put('team', id, member);
    await log(req.me, req.me.name + (existing ? ' updated ' : ' added ') + name + ' on the Our team page');
    back(res, '/admin/team', (existing ? 'Saved ' : 'Added ') + name + '. The Our team page shows the change straight away.');
  }
  app.post('/admin/team', need('photos', 'edit'), wholeCompany, teamUpload, wrap(saveTeamMember));
  app.post('/admin/team/:id', need('photos', 'edit'), wholeCompany, teamUpload, wrap(saveTeamMember));

  app.post('/admin/team/:id/delete', need('photos', 'edit'), wholeCompany, wrap(async (req, res) => {
    const member = await db.records.get('team', req.params.id);
    if (member) {
      await db.records.remove('team', member.id);
      await log(req.me, req.me.name + ' removed ' + member.name + ' from the Our team page');
    }
    back(res, '/admin/team', member ? 'Removed ' + member.name + ' from the Our team page.' : 'Already removed.');
  }));

  /* ---------- Types of care ----------
     The main types of care (name, Our care description and picture, order)
     and the specialist care list. Renaming a type renames it on every home;
     removing one takes it off every home. Whole-company home editors only. */
  const careUpload = uploader(['.jpg', '.jpeg', '.png', '.webp', '.avif']).any();
  const needCare = [need('homes', 'edit'), (req, res, next) => (req.me.homes === 'all' ? next() : deny(res, 'Only people who cover the whole company can change the types of care.'))];

  app.get('/admin/care-types', ...needCare, (req, res) => {
    res.render('admin/care-types', { title: 'Care & facilities', types: careTypesOf(res.locals.SITE), specialist: specialistCareOf(res.locals.SITE), facilities: facilitiesOf(res.locals.SITE) });
  });

  app.post('/admin/care-types', ...needCare, careUpload, wrap(async (req, res) => {
    const f = req.body;
    const old = careTypesOf(res.locals.SITE);
    const file = (field) => (req.files || []).find((x) => x.fieldname === field);
    const renames = {}, removed = [];
    const newName = text(f.name_new, 60);
    let types = [];
    try {
      for (let i = 0; i < old.length; i++) {
        const prev = old.find((c) => c.name === f['orig_' + i]);
        if (!prev) continue;
        if (f.remove === String(i)) { removed.push(prev.name); continue; }
        const name = text(f['name_' + i], 60) || prev.name;
        if (name !== prev.name) renames[prev.name] = name;
        const upload = file('img_' + i);
        types.push({ name, description: text(f['desc_' + i], 1200), image: upload ? await storage.savePhoto(upload) : prev.image || '', position: prev.position || '' });
      }
      if (newName) {
        const upload = file('img_new');
        types.push({ name: newName, description: text(f.desc_new, 1200), image: upload ? await storage.savePhoto(upload) : '', position: 'center' });
      }
    } catch (err) {
      return back(res, '/admin/care-types', err.message);
    }
    const seen = new Set();
    for (const c of types) {
      if (seen.has(c.name.toLowerCase())) return back(res, '/admin/care-types', '“' + c.name + '” is listed twice.');
      seen.add(c.name.toLowerCase());
    }
    if (!types.length) return back(res, '/admin/care-types', 'Keep at least one type of care.');
    const [mi, dir] = String(f.move || '').split(':');
    const i = parseInt(mi, 10), j = i + (dir === 'up' ? -1 : 1);
    if (f.move && types[i] && types[j]) [types[i], types[j]] = [types[j], types[i]];

    const specialistCare = [...new Set(String(f.specialist || '').split(/\r?\n/).map((s) => text(s, 60)).filter(Boolean))];

    // Facilities: rows of name (+ orig for renames); a cleared name removes the row.
    const rows = (prefix, max) => {
      const out = [], ren = {};
      for (let n = 0; n < 200 && (f[prefix + n] !== undefined || f[prefix + 'orig_' + n] !== undefined); n++) {
        const name = text(f[prefix + n], max), orig = text(f[prefix + 'orig_' + n], max);
        if (!name) continue;
        if (orig && orig !== name) ren[orig] = name;
        out.push({ n, name });
      }
      return { out, ren };
    };
    const fac = rows('fac_', 80);
    const groupNames = FACILITY_GROUPS.map((g) => g.name);
    const facilities = [];
    for (const r of fac.out) if (!facilities.some((x) => x.name === r.name)) facilities.push({ name: r.name, group: groupNames.includes(f['facgroup_' + r.n]) ? f['facgroup_' + r.n] : 'Other' });
    const facNames = facilities.map((x) => x.name);

    // Carry renames and removals through to every home.
    for (const h of await db.allHomes()) {
      const d = h.details || {};
      const careTypes = (h.careTypes || []).filter((c) => !removed.includes(c)).map((c) => renames[c] || c);
      const homeFac = Array.isArray(d.facilities) ? homeFacilityNames(h).map((x) => fac.ren[x] || x).filter((x) => facNames.includes(x)) : d.facilities;
      const next = Object.assign({}, h, { careTypes, details: Object.assign({}, d, { facilities: homeFac }) });
      if (JSON.stringify(next) !== JSON.stringify(h)) await db.saveHome(next);
    }
    await db.saveSettings({ careTypes: types, specialistCare, facilities });
    const what = [].concat(
      Object.entries(renames).map(([a, b]) => 'renamed ' + a + ' to ' + b),
      removed.map((r) => 'removed ' + r),
      newName ? ['added ' + newName] : []
    );
    await log(req.me, req.me.name + ' updated care & facilities' + (what.length ? ' — ' + what.join(', ') : ''));
    back(res, '/admin/care-types', f.move ? 'Order saved.' : 'Saved. The website shows the change within 30 seconds.');
  }));

  /* ---------- Website text ----------
     Homepage wording, the FAQs and the moving-in checklist.
     Whole-company home editors (same as Care & facilities). */
  app.get('/admin/website-text', ...needCare, (req, res) => {
    const SITE = res.locals.SITE;
    res.render('admin/website-text', { title: 'Website text', T: textOf(SITE), faqs: faqsOf(SITE), bring: whatToBringOf(SITE) });
  });
  app.post('/admin/website-text', ...needCare, wrap(async (req, res) => {
    const f = req.body;
    const lines = (v, max) => String(v || '').split(/\r?\n/).map((x) => text(x, max)).filter(Boolean);
    const qa = (prefix) => {
      const out = [];
      for (let n = 0; n < 100 && f[prefix + 'q_' + n] !== undefined; n++) {
        const q = text(f[prefix + 'q_' + n], 200), a = text(f[prefix + 'a_' + n], 2000);
        if (q && a) out.push({ q, a });
      }
      return out;
    };
    const T = {
      heroTitle: text(f.heroTitle, 120) || DEFAULT_TEXT.heroTitle,
      homesTitle: text(f.homesTitle, 120),
      aboutTitle: text(f.aboutTitle, 120) || DEFAULT_TEXT.aboutTitle,
      aboutText: text(f.aboutText, 1200),
      aboutPoints: lines(f.aboutPoints, 120).slice(0, 8),
    };
    await db.saveSettings({ text: T, faqs: qa('faq'), whatToBring: lines(f.bring, 160).slice(0, 40) });
    await log(req.me, req.me.name + ' updated the website text');
    back(res, '/admin/website-text', 'Saved. The website shows the change within 30 seconds.');
  }));

  /* ---------- Company details ----------
     The name, phone, email and address shown on every public page, in the
     legal pages and in search-engine data. Site administrators only. */
  const needCompany = [need(), (req, res, next) => (req.me.builtin || req.me.preset === 'Site administrator' ? next() : deny(res, 'Only site administrators can change the company details.'))];
  app.get('/admin/company', ...needCompany, (req, res) => {
    res.render('admin/company', { title: 'Company details', error: null, form: res.locals.SITE });
  });
  app.post('/admin/company', ...needCompany, wrap(async (req, res) => {
    const f = req.body;
    const email = (v) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text(v, 120)) ? text(v, 120) : '');
    const next = {
      name: text(f.name, 80),
      legalName: text(f.legalName, 120),
      phone: text(f.phone, 30),
      phoneHours: text(f.phoneHours, 60),
      email: email(f.email),
      hrEmail: email(f.hrEmail),
      address: addressLine(f.address),
      companyNumber: text(f.companyNumber, 20).replace(/\s/g, ''),
      icoNumber: text(f.icoNumber, 20).replace(/\s/g, ''),
    };
    const problem = !next.name ? 'Enter the company name.' : !next.phone ? 'Enter a phone number.' : !okPhone(next.phone) ? 'That phone number doesn’t look right. Use digits, spaces and + only, e.g. 0800 470 1925.' : !next.email ? 'Enter a valid email address.' : !next.address ? 'Enter the address.' : '';
    if (problem) return res.render('admin/company', { title: 'Company details', error: problem, form: Object.assign({}, res.locals.SITE, f) });
    await db.saveSettings(next);
    await log(req.me, req.me.name + ' updated the company details');
    back(res, '/admin/company', 'Saved. The website shows the change within 30 seconds.');
  }));

  /* ---------- Site images ----------
     The fixed pictures on the public pages (homepage banner, Our care…).
     Only people with "Website photos" access (Site administrators and Admins) can
     see or change them. */
  app.get('/admin/images', need('photos', 'edit'), wholeCompany, (req, res) => {
    res.render('admin/images', { title: 'Site images', slots: SITE_IMAGES.filter((s) => !/^care[A-Z]/.test(s.key)), canEdit: true });
  });

  app.post('/admin/images', need('photos', 'edit'), wholeCompany, siteImageUpload, wrap(async (req, res) => {
    const files = req.files || {};
    const reset = new Set([].concat(req.body.reset || []));
    const images = Object.assign({}, res.locals.SITE.images);
    const changed = [];
    try {
      for (const slot of SITE_IMAGES) {
        const file = (files['img_' + slot.key] || [])[0];
        if (file) {
          images[slot.key] = await storage.savePhoto(file);
          changed.push(slot.label);
        } else if (reset.has(slot.key) && images[slot.key]) {
          delete images[slot.key];
          changed.push(slot.label + ' (back to the original)');
        }
      }
    } catch (err) {
      return back(res, '/admin/images', err.message);
    }
    if (!changed.length) return back(res, '/admin/images', 'Nothing changed — choose a new picture first.');
    await db.saveSettings({ images });
    await log(req.me, req.me.name + ' changed site images — ' + changed.join(', '));
    back(res, '/admin/images', 'Saved. The website shows the new pictures within 30 seconds.');
  }));

  // Add a home and Edit a home share one page (admin/home-form).
  async function homeFormLocals(req, res, home, isNew) {
    return {
      title: isNew ? 'Add a home' : 'Edit ' + home.name, home, isNew, careTypes: careNames(res), specialistCare: specialistCareOf(res.locals.SITE),
      facilityList: facilitiesOf(res.locals.SITE), error: null,
      visitSettings: visits.settingsFor(home), DAY_NAMES: visits.DAY_NAMES, timeLabel: visits.timeLabel,
      jobCount: isNew ? 0 : (await db.jobs()).filter((j) => j.homeId === home.id).length,
      canHomes: can(req.me, 'homes', 'edit'), canPhotos: can(req.me, 'homes', 'edit') && can(req.me, 'photos', 'edit'), canAvail: can(req.me, 'availability', 'edit'),
      seeAvail: can(req.me, 'availability', 'view'),
      staff: (await auth.allUsers()).filter((u) => u.status !== 'invited').sort((a, b) => a.name.localeCompare(b.name)),
    };
  }
  const blankHome = (res) => ({
    id: '', name: '', town: '', postcode: '', region: '', lat: null, lng: null, beds: null, cqc: 'Registered',
    careTypes: careNames(res), specialisms: [], blurb: '', dementiaNote: '', photo: '', gallery: [],
    details: Object.assign({}, db.EMPTY_DETAILS, { archived: true }),
  });

  app.get('/admin/homes/new', need('homes', 'edit'), wrap(async (req, res) => {
    if (req.me.homes !== 'all') return deny(res, 'Only people who cover the whole company can add a home.');
    res.render('admin/home-form', await homeFormLocals(req, res, blankHome(res), true));
  }));

  // A new home is created as a draft, then the rest of the form is saved
  // exactly as an edit would be.
  app.post('/admin/homes/new', need('homes', 'edit'), photoUpload, wrap(async (req, res) => {
    if (req.me.homes !== 'all') return deny(res, 'Only people who cover the whole company can add a home.');
    const f = req.body;
    const name = text(f.name, 80);
    const existing = await db.allHomes();
    const clash = name && existing.find((h) => h.name.trim().toLowerCase() === name.toLowerCase());
    if (!name || !text(f.town) || clash) {
      const home = Object.assign(blankHome(res), { name, town: text(f.town, 60), postcode: text(f.postcode, 12), blurb: text(f.blurb, 600) });
      home.details.address = addressLine(f.address);
      const error = clash ? 'There’s already a home called ' + clash.name + (clash.details && clash.details.archived ? ' (it’s a draft)' : '') + '. Use a different name, or edit that home instead.' : 'Give the home a name and a town.';
      return res.render('admin/home-form', Object.assign(await homeFormLocals(req, res, home, true), { error }));
    }
    let id = slug(name);
    while (existing.some((h) => h.id === id)) id = slug(name) + '-' + Math.random().toString(36).slice(2, 5);
    await db.saveHome(Object.assign(blankHome(res), { id, name, town: text(f.town, 60), careTypes: [], sortOrder: existing.length }));
    await log(req.me, req.me.name + ' added ' + name + ' as a draft');
    req.params.id = id;
    req.newHome = true;
    return saveHomeForm(req, res);
  }));

  /* ---------- Import homes from a spreadsheet ----------
     One row per home, with a header row naming the columns (the same names
     as the Add a home form). Every home is added as a draft, so nothing
     shows on the website until someone makes it live. A home whose name and
     postcode are already in the hub is skipped, so the same file can be
     uploaded twice safely. */
  const IMPORT_COLUMNS = {
    name: ['home name', 'name'], phone: ['phone'], email: ['email'], blurb: ['short description', 'description'],
    address: ['address'], town: ['town'], postcode: ['postcode'], beds: ['beds', 'number of beds'],
    careTypes: ['types of care', 'care types'], specialisms: ['specialist care'], facilities: ['facilities'],
    cqc: ['cqc rating', 'overall rating'], cqcRatedOn: ['date of latest report'], cqcLocationId: ['cqc location id'],
    carehomeUrl: ['carehome.co.uk link'], reviewScore: ['score'], reviewCount: ['reviews', 'number of reviews'],
    googleUrl: ['google maps link'], visitingHours: ['visiting hours'], parking: ['parking and travel', 'parking'],
  };
  const needImport = [need('homes', 'edit'), (req, res, next) => (req.me.homes === 'all' ? next() : deny(res, 'Only people who cover the whole company can import homes.'))];

  app.get('/admin/homes/import', ...needImport, (req, res) => {
    res.render('admin/home-import', { title: 'Import homes', results: null });
  });

  app.post('/admin/homes/import', ...needImport, csvUpload.single('file'), wrap(async (req, res) => {
    const rows = parseCsv(req.file ? req.file.buffer.toString('utf8').replace(/^﻿/, '') : '');
    if (rows.length < 2) return back(res, '/admin/homes/import', 'Choose a CSV file with a header row and at least one home.');
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const col = {};
    for (const [key, names] of Object.entries(IMPORT_COLUMNS)) col[key] = header.findIndex((h) => names.includes(h));
    if (col.name < 0 || col.town < 0) return back(res, '/admin/homes/import', 'The file needs “Home name” and “Town” columns.');

    const SITE = res.locals.SITE;
    const careList = careNames(res), specList = specialistCareOf(SITE), facList = facilityNames(SITE);
    const existing = await db.allHomes();
    const results = [];
    for (const cells of rows.slice(1, 201)) {
      const get = (key, max) => (col[key] >= 0 ? text(cells[col[key]], max) : '');
      const list = (key) => get(key, 4000).split(/\s*[;|]\s*/).filter(Boolean);
      const pick = (key, allowed, dropped) => list(key).filter((x) => {
        const ok = allowed.includes(x);
        if (!ok) dropped.push(x);
        return ok;
      });
      const name = get('name', 80), town = get('town', 60), postcode = get('postcode', 12).toUpperCase();
      if (!name && !town) continue; // blank row
      const row = { name: name || '(no name)', town };
      if (!name || !town) { results.push(Object.assign(row, { error: 'Needs a name and a town' })); continue; }
      const same = existing.find((h) => h.name.toLowerCase() === name.toLowerCase() && String(h.postcode || '').replace(/\s/g, '') === postcode.replace(/\s/g, ''));
      if (same) { results.push(Object.assign(row, { skipped: true, id: same.id })); continue; }
      // Two homes with the same name would confuse families and the hub.
      const clash = existing.find((h) => h.name.trim().toLowerCase() === name.toLowerCase());
      if (clash) { results.push(Object.assign(row, { error: 'Another home is already called ' + clash.name + '. Give this one a different name.' })); continue; }

      const dropped = [];
      const rating = get('cqc', 40).toLowerCase();
      const cqc = CQC_OPTIONS.find((o) => o.toLowerCase() === rating) || 'Registered';
      const carehomeUrl = get('carehomeUrl', 300), googleUrl = get('googleUrl', 400), email = get('email', 120);
      let id = slug(name);
      while (existing.some((h) => h.id === id)) id = slug(name) + '-' + Math.random().toString(36).slice(2, 5);
      const pt = postcode ? await geocode(postcode) : null;
      const home = Object.assign(blankHome(res), {
        id, name, town, postcode, sortOrder: existing.length,
        region: (pt && pt.region) || '', lat: pt ? pt.lat : null, lng: pt ? pt.lng : null,
        blurb: get('blurb', 600), beds: parseInt(get('beds', 6), 10) || null, cqc,
        careTypes: pick('careTypes', careList, dropped),
        specialisms: pick('specialisms', specList, dropped),
      });
      Object.assign(home.details, {
        phone: get('phone', 40), email: isEmail(email) ? email : '',
        address: addressLine(get('address', 200)),
        cqcLocationId: get('cqcLocationId', 30).replace(/[^0-9A-Za-z-]/g, ''), cqcRatedOn: get('cqcRatedOn', 40),
        carehomeUrl: /^https:\/\/(www\.)?carehome\.co\.uk\//.test(carehomeUrl) ? carehomeUrl : '',
        googleUrl: /^https:\/\/((www\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|g\.page)\//.test(googleUrl) ? googleUrl : '',
        reviewScore: get('reviewScore', 6), reviewCount: get('reviewCount', 8),
        visitingHours: get('visitingHours', 120), parking: get('parking', 400),
        facilities: pick('facilities', facList, dropped),
      });
      await db.saveHome(home);
      existing.push(home);
      results.push(Object.assign(row, { ok: true, id, noPin: !pt, dropped }));
    }
    const added = results.filter((r) => r.ok).length;
    if (added) await log(req.me, req.me.name + ' imported ' + added + ' home' + (added === 1 ? '' : 's') + ' as drafts from a spreadsheet');
    res.render('admin/home-import', { title: 'Import homes', results });
  }));

  app.get('/admin/homes/:id/edit', need(['homes', 'availability'], 'view'), wrap(async (req, res) => {
    const home = await db.anyHome(req.params.id);
    if (!home || !covers(req.me, home.id)) return res.redirect('/admin/homes');
    res.render('admin/home-form', await homeFormLocals(req, res, home, false));
  }));

  app.post('/admin/homes/:id', need(['homes', 'availability'], 'edit'), photoUpload, wrap(saveHomeForm));
  async function saveHomeForm(req, res) {
    const home = await db.anyHome(req.params.id);
    if (!home || !covers(req.me, home.id)) return res.redirect('/admin/homes');
    const me = req.me, f = req.body;
    const details = Object.assign({}, home.details);
    const next = Object.assign({}, home);
    const changed = [];
    let pinWarning = '';
    // Entries that don't look right keep their old value and are listed
    // after saving, instead of being quietly blanked.
    const problems = [];
    const checked = (key, label, value, ok) => {
      if (!value || ok(value)) return value;
      problems.push(label);
      return home.details[key] || '';
    };
    const visitTimesChecked = (raw) => {
      const words = String(raw || '').split(/[,;\s]+/).filter(Boolean);
      const bad = words.filter((w) => !parseTimes(w).length);
      if (bad.length) problems.push('Visit start times (“' + bad.slice(0, 3).join('”, “') + '” not understood — use times like 10am, 2pm or 14:30)');
      return bad.length ? ((home.details.visits || {}).times || []) : parseTimes(raw);
    };

    if (can(me, 'availability', 'edit')) {
      details.availability = ['available', 'limited', 'waitlist'].includes(f.availability) ? f.availability : '';
      details.availabilityNote = text(f.availabilityNote, 200);
      if (details.availability !== home.details.availability || details.availabilityNote !== home.details.availabilityNote) changed.push('availability');
    }
    if (can(me, 'homes', 'edit')) {
      Object.assign(details, {
        phone: checked('phone', 'Home phone', text(f.phone, 40), okPhone),
        email: checked('email', 'Home email', text(f.email, 120), (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)),
        visitingHours: text(f.visitingHours, 120),
        address: addressLine(f.address),
        cqcLocationId: text(f.cqcLocationId, 30).replace(/[^0-9A-Za-z-]/g, ''),
        // A picked date, or the old typed text if nothing new was picked.
        cqcRatedOn: /^\d{4}-\d{2}-\d{2}$/.test(text(f.cqcRatedOn, 10)) ? text(f.cqcRatedOn, 10) : text(f.cqcRatedOnOld, 40),
        managerBio: text(f.managerBio, 800),
        carehomeUrl: checked('carehomeUrl', 'carehome.co.uk link (it must start https://www.carehome.co.uk/)', text(f.carehomeUrl, 300), (v) => /^https:\/\/(www\.)?carehome\.co\.uk\//.test(v)),
        googleUrl: checked('googleUrl', 'Google reviews link (it must be a Google Maps link starting https://)', text(f.googleUrl, 400), (v) => /^https:\/\/((www\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|g\.page)\//.test(v)),
        testimonials: Object.keys(f).filter((k) => /^tq_\d+$/.test(k)).sort((a, b) => a.slice(3) - b.slice(3))
          .map((k) => {
            const n = k.slice(3);
            return {
              quote: text(f[k], 600), by: text(f['tby_' + n], 80), name: text(f['tname_' + n], 40),
              stars: Math.max(0, Math.min(5, parseInt(f['tstars_' + n], 10) || 0)) || '',
              date: /^\d{4}-\d{2}$/.test(f['tdate_' + n]) ? f['tdate_' + n] : '',
              approved: !!f['tappr_' + n],
            };
          }).filter((t) => t.quote).slice(0, 20),
        reviewScore: text(f.reviewScore, 6),
        reviewCount: text(f.reviewCount, 8),
        reviewSource: text(f.reviewSource, 60),
        reviewMax: checked('reviewMax', 'Review score “out of”', text(f.reviewMax, 5), (v) => /^\d{1,3}(\.\d)?$/.test(v)),
        reviewUrl: checked('reviewUrl', 'Reviews link (it must start https://)', text(f.reviewUrl, 400), (v) => /^https:\/\/[^\s<>"]+$/.test(v)),
        reviewUpdated: /^\d{4}-\d{2}(-\d{2})?$/.test(f.reviewUpdated || '') ? f.reviewUpdated : '',
        operatorSince: /^\d{4}-\d{2}$/.test(f.operatorSince || '') ? f.operatorSince : '',
        parking: text(f.parking, 400),
        facilities: f.facilitiesSection ? [].concat(f.facilities || []).filter((x) => facilityNames(res.locals.SITE).includes(x)) : home.details.facilities,
        visits: {
          enabled: !!f.visitsEnabled,
          days: [].concat(f.visitDays || []).map(Number).filter((d) => d >= 0 && d <= 6),
          times: visitTimesChecked(f.visitTimes),
          perSlot: parseInt(f.visitPerSlot, 10) || 1,
          noticeHours: parseInt(f.visitNotice, 10) || 0,
          weeksAhead: parseInt(f.visitWeeks, 10) || 3,
          closedDates: String(f.visitClosed || '').split(/[\s,]+/).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
        },
      });
      // Anything typed under "Other specialist care" joins the master list, so it
      // becomes a tick box on every home.
      const specList = specialistCareOf(res.locals.SITE);
      const otherSpecialist = String(f.specialismsOther || '').split(/[,\n]/).map((x) => text(x, 60)).filter(Boolean)
        .map((x) => specList.find((s) => s.toLowerCase() === x.toLowerCase()) || x);
      const newSpec = otherSpecialist.filter((x) => !specList.some((s) => s.toLowerCase() === x.toLowerCase()));
      if (newSpec.length) await db.saveSettings({ specialistCare: specList.concat(newSpec) });
      const careTypes = [].concat(f.careTypes || []).filter((c) => careNames(res).includes(c));
      const cqc = CQC_OPTIONS.includes(f.cqc) ? f.cqc : home.cqc;

      // Map pin: worked out from the postcode whenever it changes (or is missing).
      const postcode = text(f.postcode, 12).toUpperCase() || home.postcode;
      let lat = home.lat, lng = home.lng, region = home.region;
      if (postcode !== home.postcode || lat == null || lng == null || !region) {
        const pt = await geocode(postcode);
        if (pt) { lat = pt.lat; lng = pt.lng; region = pt.region || region; } else if (postcode !== home.postcode) pinWarning = ' We couldn’t find that postcode, so the map pin and region haven’t changed — check it’s right.';
      }

      // Photos: a new main photo replaces the old one; ticked gallery photos
      // are kept and new uploads are added after them.
      let photo = home.photo, gallery = home.gallery || [];
      if (f.photosSection && can(me, 'photos', 'edit')) {
        const files = req.files || {};
        try {
          if (files.photoFile && files.photoFile[0]) photo = await storage.savePhoto(files.photoFile[0]);
          const keep = new Set([].concat(f.keepGallery || []));
          // Each kept photo can carry a position number; lower numbers go first.
          const pos = (g, i) => { const n = parseInt(f['galleryPos_' + i], 10); return Number.isFinite(n) ? n : i + 1; };
          gallery = gallery.map((g, i) => ({ g, p: pos(g, i), i })).filter((x) => keep.has(x.g))
            .sort((a, b) => a.p - b.p || a.i - b.i).map((x) => x.g);
          for (const file of files.galleryFiles || []) gallery.push(await storage.savePhoto(file));
        } catch (err) {
          return back(res, '/admin/homes/' + home.id + '/edit', err.message);
        }
        if (photo !== home.photo || gallery.join('|') !== (home.gallery || []).join('|')) changed.push('photos');
      }
      // Manager: picked from the staff directory. Their name is copied here for
      // lists and searches; the public page reads name and photo live from
      // the directory. "keep" leaves a manager typed in before this existed.
      if (f.managerId !== 'keep') {
        const manager = f.managerId ? await auth.getUser(text(f.managerId, 80)) : null;
        const ok = manager && !manager.builtin && manager.status !== 'invited';
        Object.assign(details, { managerId: ok ? manager.id : '', managerName: ok ? manager.name : '', managerPhoto: '' });
      }
      if (details.managerId !== (home.details.managerId || '') || details.managerName !== home.details.managerName) changed.push('manager');
      if (cqc !== home.cqc) changed.push('CQC rating (now ' + (cqc === 'Registered' ? 'not yet rated' : cqc) + ')');
      Object.assign(next, {
        name: await uniqueName(text(f.name, 80), home, problems),
        blurb: text(f.blurb, 600) || home.blurb,
        beds: parseInt(f.beds, 10) || home.beds,
        cqc,
        careTypes: careTypes.length ? careTypes : home.careTypes,
        town: text(f.town, 60) || home.town,
        postcode,
        region,
        lat, lng,
        specialisms: [...new Set([].concat(f.specialisms || []).filter((s) => specialistCareOf(res.locals.SITE).includes(s))
          .concat(otherSpecialist))].slice(0, 40),
        photo, gallery,
      });
      changed.push('details');
    }
    next.details = details;
    // A review score that can't be shown on the website.
    if (can(me, 'homes', 'edit') && text(f.reviewScore, 6)) {
      const score = parseFloat(String(f.reviewScore).replace(',', '.'));
      const source = details.reviewSource || (details.carehomeUrl ? 'carehome.co.uk' : details.googleUrl ? 'Google' : '');
      const max = parseFloat(details.reviewMax) > 0 ? parseFloat(details.reviewMax) : (source === 'Google' ? 5 : 10);
      if (!(score > 0)) problems.push('Review score (it must be a number, e.g. 9.6)');
      else if (score > max) problems.push('Review score (' + score + ' is more than the maximum of ' + max + ', so it won’t show)');
      else if (!source) problems.push('Review score (add where it’s from, or a carehome.co.uk or Google link, so it can show)');
    }
    await db.saveHome(next);
    if (!req.newHome) await log(me, me.name + ' updated ' + home.name + ' — ' + [...new Set(changed)].join(', '));
    if (req.newHome) return back(res, '/admin/homes/' + home.id + '/edit', next.name + ' added as a draft.' + pinWarning);
    if (problems.length) return back(res, '/admin/homes/' + home.id + '/edit', 'Saved ' + home.name + ', but please check: ' + problems.join('; ') + '.' + pinWarning);
    back(res, '/admin/homes', 'Saved ' + home.name + '. The website shows the change within 30 seconds.' + pinWarning);
  }

  /* "10, 11:30, 2pm, 14.00" → ['10:00', '11:30', '14:00'] */
  // Keeps a home's old name if the new one is already used by another home.
  async function uniqueName(name, home, problems) {
    if (!name || name.toLowerCase() === home.name.toLowerCase()) return name || home.name;
    const clash = (await db.allHomes()).find((h) => h.id !== home.id && h.name.trim().toLowerCase() === name.toLowerCase());
    if (!clash) return name;
    problems.push('Name (another home is already called ' + clash.name + ', so the name hasn’t changed)');
    return home.name;
  }

  function parseTimes(raw) {
    const out = new Set();
    String(raw || '').split(/[,;\s]+/).forEach((t) => {
      const m = t.trim().toLowerCase().match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/);
      if (!m) return;
      let h = parseInt(m[1], 10);
      const min = parseInt(m[2] || '0', 10);
      if (m[3] === 'pm' && h < 12) h += 12;
      if (m[3] === 'am' && h === 12) h = 0;
      if (h > 23 || min > 59) return;
      out.add(String(h).padStart(2, '0') + ':' + String(min).padStart(2, '0'));
    });
    return [...out].sort();
  }

  app.post('/admin/homes/:id/delete', need('homes', 'edit'), wrap(async (req, res) => {
    const home = await db.anyHome(req.params.id);
    if (!home || req.me.homes !== 'all') return res.redirect('/admin/homes');
    if (!home.details.archived) return back(res, '/admin/homes/' + home.id + '/edit', 'Make the home a draft before deleting it');
    const attached = (await db.jobs()).filter((j) => j.homeId === home.id).length;
    if (attached) return back(res, '/admin/homes/' + home.id + '/edit', home.name + ' still has ' + attached + ' job(s) attached');
    if (text(req.body.confirm, 120).toLowerCase() !== home.name.toLowerCase()) return back(res, '/admin/homes/' + home.id + '/edit', 'Type the home’s name exactly to delete it');
    await db.removeHome(home.id);
    await log(req.me, req.me.name + ' deleted the home ' + home.name);
    back(res, '/admin/homes', 'Deleted ' + home.name);
  }));

  // Change the order homes appear in on the website (whole-company editors).
  app.post('/admin/homes/:id/move', need('homes', 'edit'), wrap(async (req, res) => {
    if (req.me.homes !== 'all') return deny(res, 'Only people with access to all homes can change the order.');
    const list = (await db.allHomes()).slice();
    const i = list.findIndex((h) => h.id === req.params.id);
    if (i < 0) return res.redirect('/admin/homes');
    const j = req.body.dir === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= list.length) return back(res, '/admin/homes', 'Order unchanged');
    [list[i], list[j]] = [list[j], list[i]];
    // Number them all, so the order holds even where old homes shared a number.
    for (let k = 0; k < list.length; k++) {
      if (list[k].sortOrder !== k) await db.saveHome(Object.assign({}, list[k], { sortOrder: k }));
    }
    await log(req.me, req.me.name + ' moved ' + list[j].name + (req.body.dir === 'up' ? ' up' : ' down') + ' the list of homes');
    res.redirect(303, '/admin/homes?done=' + encodeURIComponent('Moved ' + list[j].name + '. The website shows homes in this order.') + '#tile-' + list[j].id);
  }));

  const missingList = (l) => (l.length > 1 ? l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1] : l[0]);
  for (const [action, archived] of [['archive', true], ['restore', false]]) {
    app.post('/admin/homes/:id/' + action, need('homes', 'edit'), wrap(async (req, res) => {
      const home = await db.anyHome(req.params.id);
      if (!home || !covers(req.me, home.id)) return res.redirect('/admin/homes');
      const to = req.body.back === 'edit' ? '/admin/homes/' + home.id + '/edit' : '/admin/homes';
      // A home only goes live once families have something to see.
      if (!archived) {
        const missing = [];
        if (!String(home.blurb || '').trim()) missing.push('a short description');
        if (!home.photo && !(home.gallery || []).length) missing.push('a photo');
        if (!(home.careTypes || []).length) missing.push('the types of care it offers');
        if (missing.length) return back(res, '/admin/homes/' + home.id + '/edit', 'Please check: ' + home.name + ' can’t go live yet. Add ' + missingList(missing) + ' first.');
      }
      await db.saveHome(Object.assign({}, home, { details: Object.assign({}, home.details, { archived }) }));
      await log(req.me, req.me.name + (archived ? ' archived ' + home.name + ' (hidden from the website)' : ' made ' + home.name + ' live on the website'));
      back(res, to, archived ? home.name + ' is now a draft.' : home.name + ' is live on the website.');
    }));
  }

  /* ---------- Enquiries ---------- */
  const isCareers = (m) => /^Careers:/i.test(m.subject || '');

  async function enquiryList(me) {
    const [msgs, progress, homes] = await Promise.all([db.messages(), db.records.list('enquiry_progress'), db.allHomes()]);
    const byId = new Map(progress.map((p) => [p.id, p]));
    return msgs.filter((m) => !isCareers(m)).map((m) => {
      const p = byId.get(m.id) || {};
      // A home staff chose when booking a visit wins over the name on the form.
      const home = (p.homeId && homes.find((h) => h.id === p.homeId)) || homes.find((h) => h.name === m.home);
      return Object.assign({}, m, {
        home: home ? home.name : m.home,
        homeId: home ? home.id : '',
        stage: p.stage || 'New',
        note: p.note || '',
        visitAt: p.visitAt || '',
        online: !!p.online,
        claimId: p.claimId || '',
        stageUpdatedAt: p.updatedAt || '',
      });
    }).filter((e) => covers(me, e.homeId));
  }
  const enqGroup = (e) => (e.stage === 'New' ? 'todo' : ['Moved in', 'Not going ahead'].includes(e.stage) ? 'done' : 'progress');

  /* ---------- Professional referrals ----------
     From the For professionals form. Someone sees a referral if they cover
     the home it names, or a home in the region it names; referrals with
     neither are for people who cover the whole company. */
  async function referralList(me) {
    const [list, homes] = await Promise.all([referrals.all(), db.allHomes()]);
    return list.filter((r) => {
      if (me.homes === 'all') return true;
      if (r.home) return covers(me, r.home);
      if (r.region) return homes.some((h) => h.region === r.region && covers(me, h.id));
      return false;
    });
  }
  const refGroup = (r) => (['Completed', 'Not going ahead'].includes(r.status) ? 'done' : r.status === 'New' ? 'new' : 'progress');

  app.get('/admin/referrals', need('referrals', 'view'), wrap(async (req, res) => {
    const tab = ['new', 'progress', 'done'].includes(req.query.tab) ? req.query.tab : 'new';
    const all = await referralList(req.me);
    const counts = { new: 0, progress: 0, done: 0 };
    all.forEach((r) => counts[refGroup(r)]++);
    res.render('hub/referrals', {
      title: 'Professional referrals', tab, counts, one: null,
      list: all.filter((r) => refGroup(r) === tab),
      canEdit: can(req.me, 'referrals', 'edit'), STATUSES: referrals.STATUSES,
      emailWarning: !referrals.recipient() ? 'REFERRAL_EMAIL isn’t set in the hosting settings, so nobody is emailed when a referral arrives. Referrals are still saved here.' : !mailer.configured() ? 'Email isn’t set up (RESEND_API_KEY and EMAIL_FROM), so nobody is emailed when a referral arrives. Referrals are still saved here.' : '',
    });
  }));

  app.get('/admin/referrals/:id', need('referrals', 'view'), wrap(async (req, res) => {
    const r = (await referralList(req.me)).find((x) => x.id === req.params.id);
    if (!r) return back(res, '/admin/referrals', 'That referral isn’t there, or isn’t one you can see');
    res.render('hub/referrals', {
      title: 'Referral ' + r.ref, one: r, tab: refGroup(r), counts: null, list: [],
      canEdit: can(req.me, 'referrals', 'edit'), STATUSES: referrals.STATUSES, emailWarning: '',
    });
  }));

  app.post('/admin/referrals/:id/status', need('referrals', 'edit'), wrap(async (req, res) => {
    const r = (await referralList(req.me)).find((x) => x.id === req.params.id);
    if (!r) return res.redirect('/admin/referrals');
    const status = referrals.STATUSES.includes(req.body.status) ? req.body.status : r.status;
    const note = text(req.body.note, 1000);
    const notes = (r.notes || []).concat(note || status !== r.status ? [{ at: new Date().toISOString(), by: req.me.name, status, text: note }] : []);
    await db.records.put(referrals.COLLECTION, r.id, Object.assign({}, r, { status, notes, updatedAt: new Date().toISOString(), updatedBy: req.me.name }));
    if (status !== r.status) await log(req.me, req.me.name + ' marked referral ' + r.ref + ' as “' + status + '”');
    back(res, '/admin/referrals/' + r.id, status !== r.status ? r.ref + ': ' + status : 'Saved');
  }));

  app.get('/admin/messages', (req, res) => res.redirect('/admin/enquiries'));

  const ENQ_PAGE = 25;
  app.get('/admin/enquiries', need('enquiries', 'view'), wrap(async (req, res) => {
    const tab = ['todo', 'progress', 'done'].includes(req.query.tab) ? req.query.tab : 'todo';
    const q = text(req.query.q, 80);
    const homeId = text(req.query.home, 80);
    const homes = (await db.allHomes()).filter((h) => covers(req.me, h.id));
    const home = homes.find((h) => h.id === homeId);
    // Search by name, email, phone or what they wrote; and/or one home.
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const digits = q.replace(/\D/g, '');
    const all = (await enquiryList(req.me)).filter((e) => {
      if (home && e.homeId !== home.id) return false;
      if (!words.length) return true;
      const hay = [e.name, e.email, e.subject, e.message, e.note, e.home].join(' ').toLowerCase();
      return words.every((w) => hay.includes(w)) || (digits.length >= 4 && String(e.phone || '').replace(/\D/g, '').includes(digits));
    });
    const counts = { todo: 0, progress: 0, done: 0 };
    all.forEach((e) => counts[enqGroup(e)]++);
    const inTab = all.filter((e) => enqGroup(e) === tab);
    const pages = Math.max(1, Math.ceil(inTab.length / ENQ_PAGE));
    const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
    res.render('hub/enquiries', {
      title: 'Enquiries',
      tab, counts, q, homeId: home ? home.id : '', homes, page, pages, total: inTab.length,
      list: inTab.slice((page - 1) * ENQ_PAGE, page * ENQ_PAGE),
      canEdit: can(req.me, 'enquiries', 'edit'),
      NEXT_STEP, PREV_STEP,
      dayMs: 86400000,
    });
  }));

  async function saveProgress(me, e, patch) {
    const prev = await db.records.get('enquiry_progress', e.id) || {};
    await db.records.put('enquiry_progress', e.id, Object.assign({ stage: 'New', note: '' }, prev, patch, { updatedAt: new Date().toISOString(), updatedBy: me.name }));
  }

  app.post('/admin/enquiries/:id/step', need('enquiries', 'edit'), wrap(async (req, res) => {
    const e = (await enquiryList(req.me)).find((x) => x.id === req.params.id);
    if (!e) return res.redirect('/admin/enquiries');
    const action = req.body.action;
    let stage = e.stage;
    if (action === 'next' && NEXT_STEP[e.stage]) stage = NEXT_STEP[e.stage];
    else if (action === 'back' && PREV_STEP[e.stage]) stage = PREV_STEP[e.stage] === 'Visit booked' && !e.visitAt ? 'Called' : PREV_STEP[e.stage];
    else if (action === 'stop') stage = 'Not going ahead';
    else if (action === 'reopen') stage = 'New';
    else if (action === 'cancelvisit' && e.stage === 'Visit booked') stage = 'Called';
    if (stage === 'Visit booked' && action !== 'back') return res.redirect('/admin/enquiries/' + e.id + '/book');
    // Undoing "I've called them" also removes the automatic "Called by …" note.
    const keptNote = action === 'back' && /^Called by [^.]+\.$/.test(e.note || '') ? '' : e.note;
    const note = text(req.body.note, 500) || (stage === 'Called' && action === 'next' ? 'Called by ' + req.me.name + '.' : keptNote);
    // Back to the list they were working on, not wherever the family moved to.
    const fromTab = ['todo', 'progress', 'done'].includes(req.body.tab) ? req.body.tab : enqGroup(e);
    const tabWords = { todo: 'Need a call', progress: 'In progress', done: 'Finished' };
    const moved = (st) => (enqGroup({ stage: st }) !== fromTab ? ' — now under ' + tabWords[enqGroup({ stage: st })] + '.' : '');
    const patch = { stage, note };
    // Cancelling or reopening frees the visit slot for someone else.
    if (e.claimId && (stage === 'Not going ahead' || stage === 'New' || action === 'cancelvisit')) {
      await visits.release(e.claimId);
      patch.claimId = '';
    }
    if (action === 'cancelvisit') {
      patch.visitAt = '';
      patch.note = text(req.body.note, 500) || 'Visit cancelled by ' + req.me.name + '.';
      await saveProgress(req.me, e, patch);
      await log(req.me, req.me.name + ' cancelled the visit for ' + e.name);
      return back(res, '/admin/enquiries?tab=' + fromTab, e.name + ': visit cancelled. The time is free again — call them to rearrange.');
    }
    await saveProgress(req.me, e, patch);
    await log(req.me, req.me.name + ' moved ' + e.name + ' from “' + STEP_WORDS[e.stage] + '” to “' + STEP_WORDS[stage] + '”');
    back(res, '/admin/enquiries?tab=' + fromTab, e.name + ': ' + (action === 'back' ? 'back to “' + STEP_WORDS[stage] + '”' : STEP_WORDS[stage]) + moved(stage));
  }));

  app.post('/admin/enquiries/:id/note', need('enquiries', 'edit'), wrap(async (req, res) => {
    const e = (await enquiryList(req.me)).find((x) => x.id === req.params.id);
    if (!e) return res.redirect('/admin/enquiries');
    await saveProgress(req.me, e, { note: text(req.body.note, 500) });
    back(res, '/admin/enquiries?tab=' + enqGroup(e), 'Note saved');
  }));

  app.get('/admin/enquiries/:id/book', need('enquiries', 'edit'), wrap(async (req, res) => {
    const e = (await enquiryList(req.me)).find((x) => x.id === req.params.id);
    if (!e) return res.redirect('/admin/enquiries');
    res.render('hub/book-visit', await bookLocals(req, e, null));
  }));

  // The booking form needs the homes this person can book at, for enquiries
  // that didn't name one.
  async function bookLocals(req, e, error, form) {
    const homes = (await db.allHomes()).filter((h) => covers(req.me, h.id));
    const [d, t] = String(e.visitAt || '').split('T');
    return { title: e.stage === 'Visit booked' ? 'Change visit' : 'Arrange a visit', e, error, homes, form: form || { date: d || '', time: t || '', homeId: e.homeId } };
  }

  app.post('/admin/enquiries/:id/book', need('enquiries', 'edit'), wrap(async (req, res) => {
    const e = (await enquiryList(req.me)).find((x) => x.id === req.params.id);
    if (!e) return res.redirect('/admin/enquiries');
    const date = text(req.body.date, 10), time = text(req.body.time, 5);
    const form = { date, time, homeId: text(req.body.homeId, 80) || e.homeId };
    const again = async (msg, askOdd) => res.status(400).render('hub/book-visit', Object.assign(await bookLocals(req, e, msg, form), { askOdd: !!askOdd }));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return again('Pick the day of the visit.');
    const today = visits.ukStamp().slice(0, 10);
    if (date < today) return again('That day has already passed. Pick today or a later day.');
    if (date > new Date(Date.parse(today) + 366 * 864e5).toISOString().slice(0, 10)) return again('That’s more than a year away. Check the year.');
    const home = form.homeId && covers(req.me, form.homeId) ? await db.anyHome(form.homeId) : null;
    if (!home) return again('Choose which home they’re visiting.');
    const hasTime = /^\d{2}:\d{2}$/.test(time);
    if (hasTime && date === today && date + 'T' + time < visits.ukStamp().slice(0, 16)) return again('That time today has already passed.');
    // Unusual hours need a tick, so a slip like 3am instead of 3pm is caught.
    const hour = hasTime ? parseInt(time, 10) : 12;
    if ((hour < 8 || hour >= 20) && !req.body.oddHours) return again('That’s outside usual visiting hours (8am–8pm). If it’s right, tick “Book it at this time anyway”.', true);
    const when = hasTime ? visits.whenLabel(date, time) : visits.dayLabel(date);
    const changing = e.stage === 'Visit booked';
    // Take the slot so online bookings can't clash with it (staff can still
    // overbook on purpose — it's noted if the slot was already full).
    if (e.claimId) await visits.release(e.claimId);
    const claimId = hasTime ? await visits.claim(home, date, time, { name: e.name, enquiryId: e.id }) : null;
    const full = hasTime && !claimId;
    await saveProgress(req.me, e, {
      stage: 'Visit booked', visitAt: date + (hasTime ? 'T' + time : ''), claimId: claimId || '', homeId: home.id,
      note: (changing ? 'Visit moved to ' : 'Visit booked for ') + when + ' by ' + req.me.name + '.' + (full ? ' (That time was already fully booked.)' : ''),
    });
    let emailed = false;
    if (req.body.confirm && e.email) {
      const SITE = res.locals.SITE;
      const homePhone = (home.details && home.details.phone) || SITE.phone;
      const homeEmail = (home.details && home.details.email) || SITE.email;
      const address = homeAddress(home);
      emailed = await mailer.send({
        to: e.email,
        replyTo: homeEmail || undefined,
        subject: (changing ? 'Your visit has moved: ' : 'Your visit to ') + home.name + ' — ' + when,
        heading: changing ? 'Your visit has a new time' : 'Your visit is booked',
        lines: ['Hi ' + e.name.split(' ')[0] + ',', (changing ? 'Your visit to ' + home.name + ' is now on ' : 'You’re booked to visit ' + home.name + ' on ') + when + '.', 'Address: ' + address + '.', 'If you need to change the time, reply to this email or call ' + homePhone + '.'],
        button: { label: 'Get directions', url: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(home.name + ', ' + address) },
      });
    }
    await log(req.me, req.me.name + (changing ? ' moved the visit for ' : ' booked a visit for ') + e.name + ' (' + home.name + ', ' + when + ')');
    back(res, '/admin/enquiries?tab=progress', (changing ? 'Visit moved to ' : 'Visit booked for ') + when + (emailed ? '. Confirmation emailed.' : '.') + (full ? ' Please check: that time was already fully booked online.' : ''));
  }));

  /* ---------- Jobs & applications ---------- */
  const jobInScope = (me, job) => covers(me, job.homeId);

  // Jobs and applications share one "Recruitment" tab; open whichever part they can see.
  app.get('/admin/recruitment', need(['jobs', 'applications'], 'view'), (req, res) => {
    res.redirect(can(req.me, 'applications', 'view') ? '/admin/applications' : '/admin/jobs');
  });

  app.get('/admin/jobs', need('jobs', 'view'), wrap(async (req, res) => {
    const jobs = (await db.jobs()).filter((j) => jobInScope(req.me, j));
    const canApps = can(req.me, 'applications', 'view');
    const counts = {};
    if (canApps) {
      (await db.applications()).forEach((a) => {
        const c = counts[a.jobId] || (counts[a.jobId] = { total: 0, fresh: 0 });
        c.total++;
        if ((a.status || 'new') === 'new') c.fresh++;
      });
    }
    res.render('admin/dashboard', { title: 'Jobs', recruitTab: 'jobs', jobs, counts, canEdit: can(req.me, 'jobs', 'edit'), canApps });
  }));

  function jobHomes(me, homes) { return homes.filter((h) => covers(me, h.id)); }

  app.get('/admin/jobs/new', need('jobs', 'edit'), wrap(async (req, res) => {
    res.render('admin/job-form', { title: 'Post a job', mode: 'new', job: {}, homes: jobHomes(req.me, await db.allHomes()), allowNoHome: req.me.homes === 'all' });
  }));

  async function jobBody(req) {
    const b = Object.assign({}, req.body);
    const home = b.homeId ? await db.anyHome(b.homeId) : null;
    if (!home || !covers(req.me, home.id)) b.homeId = req.me.homes === 'all' ? '' : null;
    if (b.homeId === null) return null;
    if (home && !text(b.location)) b.location = home.town;
    return b;
  }
  // What a job must have before it can go on the website.
  function jobProblem(b) {
    const missing = [];
    if (!text(b.title)) missing.push('a job title');
    if (!text(b.summary)) missing.push('a one-line summary');
    if (!text(b.description)) missing.push('a description of the role');
    return missing.length ? 'Please add ' + (missing.length > 1 ? missing.slice(0, -1).join(', ') + ' and ' + missing[missing.length - 1] : missing[0]) + '.' : null;
  }
  // The form again, with what they typed and the problem at the top.
  async function jobAgain(req, res, mode, job, error) {
    const lines = (v) => String(v || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const shown = Object.assign({}, job, req.body, { responsibilities: lines(req.body.responsibilities), requirements: lines(req.body.requirements) });
    res.status(400).render('admin/job-form', { title: mode === 'edit' ? 'Edit vacancy' : 'Post a job', mode, job: shown, error, homes: jobHomes(req.me, await db.allHomes()), allowNoHome: req.me.homes === 'all' });
  }

  app.post('/admin/jobs', need('jobs', 'edit'), wrap(async (req, res) => {
    const b = await jobBody(req);
    if (!b) return deny(res, 'Choose one of your homes for this job.');
    const problem = jobProblem(b);
    if (problem) return jobAgain(req, res, 'new', {}, problem);
    const job = await db.createJob(b);
    await log(req.me, req.me.name + ' posted the job “' + job.title + '”');
    back(res, '/admin/jobs', 'Job posted');
  }));

  async function scopedJob(req) {
    const job = await db.job(req.params.id);
    return job && jobInScope(req.me, job) ? job : null;
  }

  app.get('/admin/jobs/:id/edit', need('jobs', 'edit'), wrap(async (req, res) => {
    const job = await scopedJob(req);
    if (!job) return res.redirect('/admin/jobs');
    const applicationCount = can(req.me, 'applications', 'view') ? (await db.applications(job.id)).length : null;
    res.render('admin/job-form', { title: 'Edit vacancy', mode: 'edit', job, applicationCount, homes: jobHomes(req.me, await db.allHomes()), allowNoHome: req.me.homes === 'all' });
  }));

  app.post('/admin/jobs/:id', need('jobs', 'edit'), wrap(async (req, res) => {
    const job = await scopedJob(req);
    if (!job) return res.redirect('/admin/jobs');
    const b = await jobBody(req);
    if (!b) return deny(res, 'Choose one of your homes for this job.');
    const problem = jobProblem(b);
    if (problem) return jobAgain(req, res, 'edit', job, problem);
    await db.updateJob(job.id, b);
    await log(req.me, req.me.name + ' edited the job “' + job.title + '”');
    back(res, '/admin/jobs', 'Job saved');
  }));

  app.post('/admin/jobs/:id/toggle', need('jobs', 'edit'), wrap(async (req, res) => {
    const job = await scopedJob(req);
    if (!job) return res.redirect('/admin/jobs');
    // Read before toggling: the file database changes the same object.
    const wasOpen = job.status === 'open', title = job.title;
    await db.toggleJob(job.id);
    await log(req.me, req.me.name + (wasOpen ? ' closed' : ' reopened') + ' the job “' + title + '”');
    back(res, '/admin/jobs', wasOpen ? title + ' is closed and no longer on the website.' : title + ' is open again and back on the website.');
  }));

  app.post('/admin/jobs/:id/delete', need('jobs', 'edit'), wrap(async (req, res) => {
    const job = await scopedJob(req);
    if (!job) return res.redirect('/admin/jobs');
    // Deleting a job would take its applications with it, including people
    // who were hired, so it's only allowed once it has none.
    const apps = (await db.applications(job.id)).length;
    if (apps) return back(res, '/admin/jobs', 'Please check: ' + job.title + ' has ' + apps + ' application' + (apps === 1 ? '' : 's') + ', so it can’t be deleted. Close it instead: it comes off the website and the applications are kept.');
    await db.deleteJob(job.id);
    await log(req.me, req.me.name + ' deleted the job “' + job.title + '”');
    back(res, '/admin/jobs', 'Deleted ' + job.title + '.');
  }));

  app.get('/admin/applications', need('applications', 'view'), wrap(async (req, res) => {
    const jobId = text(req.query.job, 80);
    const jobs = (await db.jobs()).filter((j) => jobInScope(req.me, j));
    const ids = new Set(jobs.map((j) => j.id));
    const status = text(req.query.status, 20);
    const inScope = (await db.applications(jobId)).filter((a) => ids.has(a.jobId));
    const apps = status ? inScope.filter((a) => (a.status || 'new') === status) : inScope;
    // Messages sent through the careers "Contact HR" form.
    const recruitMsgs = (await db.messages()).filter((m) => isCareers(m) && covers(req.me, (res.locals.hubHomes.find((h) => h.name === m.home) || {}).id));
    res.render('admin/applications', {
      title: 'Applications', recruitTab: 'applications', applications: apps, jobs, jobId, recruitMsgs, status,
      STATUSES: db.APPLICATION_STATUSES, canEdit: can(req.me, 'applications', 'edit'),
      statusCounts: db.APPLICATION_STATUSES.reduce((m, x) => (m[x.value] = inScope.filter((a) => (a.status || 'new') === x.value).length, m), {}),
    });
  }));

  app.post('/admin/applications/:id', need('applications', 'edit'), wrap(async (req, res) => {
    const application = (await db.applications()).find((a) => a.id === req.params.id);
    const job = application && (await db.job(application.jobId));
    if (!application || !job || !jobInScope(req.me, job)) return deny(res, 'That application isn’t available to you.');
    const updated = await db.updateApplication(application.id, { status: req.body.status, notes: req.body.notes });
    const label = (db.APPLICATION_STATUSES.find((x) => x.value === updated.status) || {}).label || updated.status;
    if (updated.status !== application.status) await log(req.me, req.me.name + ' moved ' + application.name + '’s application for ' + application.jobTitle + ' to “' + label + '”');
    const q = new URLSearchParams({ job: text(req.body.job, 80), status: text(req.body.filter, 20) }).toString();
    back(res, '/admin/applications?' + q, 'Saved ' + application.name);
  }));

  app.get('/admin/applications/:id/cv', need('applications', 'view'), wrap(async (req, res) => {
    const application = (await db.applications()).find((a) => a.id === req.params.id);
    const job = application && (await db.job(application.jobId));
    if (!application || !application.cvPath || !job || !jobInScope(req.me, job)) return deny(res, 'That CV isn’t available to you.');
    await sendFile(res, application.cvPath, application.cvFilename || 'cv');
  }));

  async function sendFile(res, key, filename) {
    const signed = await storage.downloadUrl(key);
    if (signed) return res.redirect(signed);
    const local = storage.localPath(key);
    if (!local) return res.status(404).render('hub/denied', { title: 'File missing', message: 'That file couldn’t be found. It may have been removed.' });
    res.download(local, filename);
  }

  /* ---------- Noticeboard ---------- */
  function postVisible(post, user) {
    if (['Site administrator', 'Admin'].includes(user.preset)) return true;
    const a = post.audience || { type: 'all' };
    if (a.type === 'homes') return user.homes === 'all' || (a.homes || []).some((h) => covers(user, h));
    if (a.type === 'roles') return (a.roles || []).includes(user.preset);
    return true;
  }
  function postLive(post) {
    return !post.expiresOn || new Date(post.expiresOn + 'T23:59:59') >= new Date();
  }
  async function visiblePosts(user) {
    const editor = can(user, 'noticeboard', 'edit');
    return (await db.records.list('posts'))
      .filter((p) => postVisible(p, user) && (editor || postLive(p)))
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || new Date(b.createdAt) - new Date(a.createdAt));
  }
  // Posts written with the emergency login are signed with the company name.
  const signedAs = (me, SITE) => me.builtin ? ((SITE && SITE.name) || 'Venza Care') : me.name;
  const shownAuthor = (p, SITE) => p.authorId === BUILTIN_OWNER.id ? ((SITE && SITE.name) || 'Venza Care') : p.authorName;
  const canChangePost = (me, p) => me.homes === 'all' || p.authorId === me.id;
  function audienceLabel(a, homes) {
    if (!a || a.type === 'all') return 'Everyone';
    if (a.type === 'homes') return (a.homes || []).map((id) => (homes.find((h) => h.id === id) || { name: id }).name).join(', ');
    return (a.roles || []).join(', ');
  }

  app.get('/admin/noticeboard', need(), wrap(async (req, res) => {
    const me = req.me;
    const [posts, reads, users] = await Promise.all([visiblePosts(me), db.records.list('post_reads'), auth.allUsers()]);
    const active = users.filter((u) => u.status === 'active');
    const view = posts.map((p) => {
      const audience = active.filter((u) => postVisible(p, u));
      const readers = new Set(reads.filter((r) => r.postId === p.id).map((r) => r.userId));
      return Object.assign({}, p, {
        audienceText: audienceLabel(p.audience, res.locals.hubHomes),
        total: audience.length,
        seen: audience.filter((u) => readers.has(u.id)).length,
        notSeen: audience.filter((u) => !readers.has(u.id)).map((u) => u.name),
        mine: readers.has(me.id),
        live: postLive(p),
        author: shownAuthor(p, res.locals.SITE),
        canChange: canChangePost(me, p),
      });
    });
    const myHomes = res.locals.hubHomes.filter((h) => !h.details.archived && covers(me, h.id));
    res.render('hub/noticeboard', { title: 'Noticeboard', posts: view, canPost: can(me, 'noticeboard', 'edit'), myHomes, companyWide: me.homes === 'all' });
  }));

  app.post('/admin/noticeboard', need('noticeboard', 'edit'), wrap(async (req, res) => {
    const me = req.me, f = req.body;
    const title = text(f.title, 140), body = text(f.body, 5000);
    if (!title || !body) return back(res, '/admin/noticeboard', 'Add a title and a message');
    let audience = { type: 'all' };
    const aud = String(f.audience || 'all');
    if (aud.startsWith('home:')) audience = { type: 'homes', homes: [aud.slice(5)] };
    else if (aud.startsWith('role:') && PRESETS[aud.slice(5)]) audience = { type: 'roles', roles: [aud.slice(5)] };
    // People who don't cover the whole company can only post to their own homes.
    if (me.homes !== 'all' && (audience.type !== 'homes' || !covers(me, audience.homes[0]))) {
      audience = { type: 'homes', homes: me.homes.slice() };
    }
    const id = db.uid('post');
    const post = {
      title, body, audience,
      authorId: me.id, authorName: signedAs(me, res.locals.SITE),
      pinned: !!f.pinned, mustRead: !!f.mustRead,
      expiresOn: /^\d{4}-\d{2}-\d{2}$/.test(f.expiresOn || '') ? f.expiresOn : '',
    };
    await db.records.put('posts', id, post);
    await db.records.put('post_reads', id + ':' + me.id, { postId: id, userId: me.id, at: new Date().toISOString() });
    let emailed = 0;
    if (f.email && mailer.configured()) {
      const to = (await auth.allUsers()).filter((u) => u.status === 'active' && u.email && u.id !== me.id && postVisible(post, u)).map((u) => u.email);
      emailed = await mailer.sendMany(to, {
        subject: (post.mustRead ? 'Please read: ' : '') + title,
        heading: title,
        lines: body.split(/\n+/).concat(['— ' + signedAs(me, res.locals.SITE)]),
        button: { label: 'Open the noticeboard', url: siteUrl(req) + '/admin/noticeboard' },
      });
    }
    await log(me, me.name + ' posted “' + title + '” to ' + audienceLabel(audience, res.locals.hubHomes));
    back(res, '/admin/noticeboard', 'Posted' + (emailed ? ' and emailed to ' + emailed + (emailed === 1 ? ' person' : ' people') : ''));
  }));

  // Fix a post in place. Nobody is emailed again and read ticks are kept.
  app.post('/admin/noticeboard/:id/edit', need('noticeboard', 'edit'), wrap(async (req, res) => {
    const post = await db.records.get('posts', req.params.id);
    if (!post || !postVisible(post, req.me)) return res.redirect('/admin/noticeboard');
    if (!canChangePost(req.me, post)) return deny(res, 'You can only change posts you wrote.');
    const title = text(req.body.title, 140), body = text(req.body.body, 5000);
    if (!title || !body) return back(res, '/admin/noticeboard', 'Please check: a post needs a title and a message. Nothing was changed.');
    const expiresOn = /^\d{4}-\d{2}-\d{2}$/.test(req.body.expiresOn || '') ? req.body.expiresOn : '';
    await db.records.put('posts', post.id, Object.assign({}, post, { title, body, expiresOn, editedAt: new Date().toISOString(), editedBy: req.me.name }));
    await log(req.me, req.me.name + ' edited the post “' + title + '”');
    back(res, '/admin/noticeboard', 'Post updated. Nobody was emailed again.');
  }));

  app.post('/admin/noticeboard/:id/read', need(), wrap(async (req, res) => {
    const post = await db.records.get('posts', req.params.id);
    if (post && postVisible(post, req.me)) {
      await db.records.put('post_reads', post.id + ':' + req.me.id, { postId: post.id, userId: req.me.id, at: new Date().toISOString() });
    }
    back(res, '/admin/noticeboard', 'Marked as read');
  }));

  app.post('/admin/noticeboard/:id/pin', need('noticeboard', 'edit'), wrap(async (req, res) => {
    const post = await db.records.get('posts', req.params.id);
    if (!post || !postVisible(post, req.me)) return res.redirect('/admin/noticeboard');
    post.pinned = !post.pinned;
    await db.records.put('posts', post.id, post);
    back(res, '/admin/noticeboard', post.pinned ? 'Pinned to the top' : 'Unpinned');
  }));

  app.post('/admin/noticeboard/:id/delete', need('noticeboard', 'edit'), wrap(async (req, res) => {
    const post = await db.records.get('posts', req.params.id);
    if (!post || !postVisible(post, req.me)) return res.redirect('/admin/noticeboard');
    if (!canChangePost(req.me, post)) return deny(res, 'You can only remove posts you wrote.');
    await db.records.remove('posts', post.id);
    for (const r of (await db.records.list('post_reads')).filter((x) => x.postId === post.id)) await db.records.remove('post_reads', r.id);
    await log(req.me, req.me.name + ' removed the post “' + post.title + '”');
    back(res, '/admin/noticeboard', 'Post removed');
  }));

  /* ---------- Documents ---------- */
  function docVisible(doc, user) {
    return doc.visibleTo !== 'managers' || MANAGER_PRESETS.includes(user.preset) || can(user, 'documents', 'edit');
  }

  app.get('/admin/documents', need(), wrap(async (req, res) => {
    const me = req.me;
    const tab = req.query.tab === 'certificates' ? 'certificates' : 'shared';
    const docs = (await db.records.list('documents')).filter((d) => docVisible(d, me)).sort((a, b) => a.name.localeCompare(b.name));
    const certs = (await visibleCertificates(me)).map((c) => Object.assign({}, c, { state: certState(c) }))
      .sort((a, b) => (a.expiresOn || '9999') < (b.expiresOn || '9999') ? -1 : 1);
    const users = await auth.allUsers();
    const uploadFor = can(me, 'certificates', 'edit') ? users.filter((u) => u.id !== me.id && coversPerson(me, u)) : [];
    res.render('hub/documents', {
      title: 'Documents', tab, docs, certs, folders: DOC_FOLDERS,
      canEdit: can(me, 'documents', 'edit'), seeOthers: can(me, 'certificates', 'view'), canEditCerts: can(me, 'certificates', 'edit'),
      people: new Map(users.map((u) => [u.id, u])), uploadFor, docTypes: DOC_TYPES.join(','), certTypes: CERT_TYPES.join(','),
    });
  }));

  app.post('/admin/documents', need('documents', 'edit'), docUpload.single('file'), wrap(async (req, res) => {
    if (!req.file) return back(res, '/admin/documents', req.rejectedFiles ? 'Nothing was uploaded. Use PDF, Word, Excel, PowerPoint, text or an image (JPEG or PNG), up to 10 MB.' : 'Choose a file to upload (PDF, Word, Excel, PowerPoint or an image, up to 10 MB)');
    const saved = await storage.saveFile('documents', req.file);
    const name = text(req.body.name, 140) || req.file.originalname.replace(/\.[^.]+$/, '');
    const id = db.uid('doc');
    await db.records.put('documents', id, {
      name,
      folder: DOC_FOLDERS.includes(req.body.folder) ? req.body.folder : DOC_FOLDERS[0],
      visibleTo: req.body.visibleTo === 'managers' ? 'managers' : 'everyone',
      versions: [{ version: 1, key: saved.key, filename: saved.filename, uploadedBy: req.me.name, at: new Date().toISOString() }],
    });
    await log(req.me, req.me.name + ' uploaded “' + name + '”');
    back(res, '/admin/documents', 'Uploaded “' + name + '”');
  }));

  app.post('/admin/documents/:id/replace', need('documents', 'edit'), docUpload.single('file'), wrap(async (req, res) => {
    const doc = await db.records.get('documents', req.params.id);
    if (!doc) return res.redirect('/admin/documents');
    if (!req.file) return back(res, '/admin/documents', 'Choose the new file to upload');
    const saved = await storage.saveFile('documents', req.file);
    const version = (doc.versions[doc.versions.length - 1] || { version: 0 }).version + 1;
    doc.versions.push({ version, key: saved.key, filename: saved.filename, uploadedBy: req.me.name, at: new Date().toISOString() });
    await db.records.put('documents', doc.id, doc);
    await log(req.me, req.me.name + ' replaced “' + doc.name + '” (version ' + version + ')');
    back(res, '/admin/documents', 'Version ' + version + ' of “' + doc.name + '” uploaded. Earlier versions are kept.');
  }));

  // Rename, move or re-share a document without losing its versions.
  app.post('/admin/documents/:id/details', need('documents', 'edit'), wrap(async (req, res) => {
    const doc = await db.records.get('documents', req.params.id);
    if (!doc) return res.redirect('/admin/documents');
    const name = text(req.body.name, 140);
    if (!name) return back(res, '/admin/documents', 'Please check: a document needs a name. Nothing was changed.');
    const folder = DOC_FOLDERS.includes(req.body.folder) ? req.body.folder : doc.folder;
    const visibleTo = req.body.visibleTo === 'managers' ? 'managers' : 'everyone';
    const was = doc.name;
    await db.records.put('documents', doc.id, Object.assign({}, doc, { name, folder, visibleTo }));
    await log(req.me, req.me.name + ' changed the details of “' + was + '”' + (was !== name ? ' (now “' + name + '”)' : ''));
    back(res, '/admin/documents', 'Saved “' + name + '”');
  }));

  app.post('/admin/documents/:id/delete', need('documents', 'edit'), wrap(async (req, res) => {
    const doc = await db.records.get('documents', req.params.id);
    if (!doc) return res.redirect('/admin/documents');
    for (const v of doc.versions || []) await storage.removeFile(v.key);
    await db.records.remove('documents', doc.id);
    await log(req.me, req.me.name + ' deleted the document “' + doc.name + '”');
    back(res, '/admin/documents', 'Deleted “' + doc.name + '”');
  }));

  app.get('/admin/documents/:id/file', need(), wrap(async (req, res) => {
    const doc = await db.records.get('documents', req.params.id);
    if (!doc || !docVisible(doc, req.me)) return deny(res, 'That document isn’t shared with you.');
    const wanted = parseInt(req.query.v, 10);
    const v = (wanted && doc.versions.find((x) => x.version === wanted)) || doc.versions[doc.versions.length - 1];
    if (!v) return deny(res, 'That document has no file.');
    await sendFile(res, v.key, v.filename);
  }));

  /* ---------- Training certificates ---------- */
  function certState(c) {
    if (!c.expiresOn) return { key: 'none', text: 'No expiry' };
    const days = Math.ceil((new Date(c.expiresOn + 'T23:59:59') - new Date()) / 86400000);
    if (days < 0) return { key: 'expired', text: 'Expired' };
    if (days <= 30) return { key: 'soon', text: 'Renew within ' + days + ' day' + (days === 1 ? '' : 's') };
    return { key: 'ok', text: 'Valid' };
  }
  async function visibleCertificates(me) {
    const [certs, users] = await Promise.all([db.records.list('certificates'), auth.allUsers()]);
    const byId = new Map(users.map((u) => [u.id, u]));
    return certs.filter((c) => {
      if (c.userId === me.id) return true;
      if (!can(me, 'certificates', 'view')) return false;
      const owner = byId.get(c.userId);
      return owner && coversPerson(me, owner);
    });
  }

  app.post('/admin/certificates', need(), certUpload.single('file'), wrap(async (req, res) => {
    const me = req.me;
    // Come back to the person's page when the upload started there.
    const to = /^[A-Za-z0-9_-]{3,60}$/.test(req.body.back || '') ? '/admin/people/' + req.body.back + '#certs' : '/admin/documents?tab=certificates';
    if (me.builtin && (!req.body.userId || req.body.userId === me.id)) return back(res, to, 'Choose whose certificate this is');
    let forId = me.id;
    if (req.body.userId && req.body.userId !== me.id) {
      const target = await auth.getUser(req.body.userId);
      if (!target || !can(me, 'certificates', 'edit') || !coversPerson(me, target)) return deny(res, 'You can only upload certificates for people in your homes.');
      forId = target.id;
    }
    if (!req.file) return back(res, to, 'Please check: choose a photo or PDF of the certificate. Nothing was uploaded.');
    const name = text(req.body.name, 120);
    if (!name) return back(res, to, 'Please check: say which certificate this is. Nothing was uploaded.');
    const saved = await storage.saveFile('certificates', req.file);
    const owner = await auth.getUser(forId);
    await db.records.put('certificates', db.uid('cert'), {
      userId: forId, name,
      expiresOn: /^\d{4}-\d{2}-\d{2}$/.test(req.body.expiresOn || '') ? req.body.expiresOn : '',
      key: saved.key, filename: saved.filename, uploadedBy: me.name,
    });
    await log(me, me.name + ' uploaded the certificate “' + name + '”' + (forId !== me.id ? ' for ' + owner.name : ''));
    back(res, to, 'Certificate added' + (forId !== me.id ? ' for ' + owner.name : ''));
  }));

  async function scopedCert(req) {
    const c = await db.records.get('certificates', req.params.id);
    if (!c) return null;
    const visible = await visibleCertificates(req.me);
    return visible.some((x) => x.id === c.id) ? c : null;
  }

  app.get('/admin/certificates/:id/file', need(), wrap(async (req, res) => {
    const c = await scopedCert(req);
    if (!c) return deny(res, 'That certificate isn’t available to you.');
    await sendFile(res, c.key, c.filename);
  }));

  app.post('/admin/certificates/:id/delete', need(), wrap(async (req, res) => {
    const c = await scopedCert(req);
    if (!c || (c.userId !== req.me.id && !can(req.me, 'certificates', 'edit'))) return deny(res, 'You can’t remove that certificate.');
    await storage.removeFile(c.key);
    await db.records.remove('certificates', c.id);
    await log(req.me, req.me.name + ' removed the certificate “' + c.name + '”');
    back(res, '/admin/documents?tab=certificates', 'Certificate removed');
  }));

  /* ---------- Staff directory ---------- */
  app.get('/admin/directory', need(), wrap(async (req, res) => {
    // A phone number shows to everyone only if its owner chose that; managers
    // for the person's homes (and the person) always see it.
    const me = req.me;
    const managerFor = (u) => (MANAGER_PRESETS.includes(me.preset) || me.builtin || can(me, 'people', 'view')) && coversPerson(me, u);
    const dirEntry = (u) => (u.id === me.id || u.phoneInDirectory || managerFor(u)) ? u : Object.assign({}, u, { phone: '' });
    const users = (await auth.allUsers()).filter((u) => u.status !== 'invited').sort((a, b) => a.name.localeCompare(b.name));
    const homes = res.locals.hubHomes.filter((h) => !h.details.archived);
    const filter = text(req.query.home, 60) || 'everyone';
    const groups = [{ key: 'all', label: 'Head office' }].concat(homes.map((h) => ({ key: h.id, label: h.name })))
      .filter((g) => filter === 'everyone' || filter === g.key)
      .map((g) => Object.assign(g, { people: users.filter((u) => (g.key === 'all' ? u.homes === 'all' : u.homes !== 'all' && u.homes.includes(g.key))).map(dirEntry) }))
      .filter((g) => g.people.length);
    res.render('hub/directory', { title: 'Staff directory', groups, homes, filter });
  }));

  /* ---------- Staff photos ----------
     A person's photo for the directory. Kept in PRIVATE storage (like CVs),
     so it's only ever served to someone signed in to the hub. Staff upload
     their own from My account and must tick the consent box first; the
     consent is stored with the photo. Admins can only remove one. */
  const staffPhotoUpload = uploader(['.jpg', '.jpeg', '.png', '.webp']).single('photoFile');
  const STAFF_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const PHOTO_CONSENT = 'I agree that this photo will be visible to everyone signed in to the staff hub and, depending on my role, may also be shown on the public Venza Care website.';

  app.get('/admin/staff-photo/:id', need(), wrap(async (req, res) => {
    const person = await auth.getUser(req.params.id);
    if (!person || !person.photoKey) return res.status(404).end();
    const url = await storage.downloadUrl(person.photoKey, 3600);
    if (url) return res.redirect(url);
    const local = storage.localPath(person.photoKey);
    if (!local) return res.status(404).end();
    res.set('Cache-Control', 'private, max-age=300');
    res.sendFile(local);
  }));

  app.post('/admin/people/:id/photo/remove', need('photos', 'edit'), wrap(async (req, res) => {
    const p = await personOr404(req, res);
    if (!p) return;
    const person = await auth.getUser(p.id);
    if (person.photoKey) {
      await storage.removeFile(person.photoKey);
      person.photoKey = '';
      delete person.photoConsent;
      await auth.saveUser(person);
      await log(req.me, req.me.name + ' removed ' + p.name + '’s photo');
    }
    back(res, '/admin/people/' + p.id, 'Photo removed.');
  }));

  app.post('/admin/account/photo', need(), staffPhotoUpload, wrap(async (req, res) => {
    if (req.me.builtin) return back(res, '/admin/account', 'The emergency login can’t have a photo');
    const me = await auth.getUser(req.me.id);
    const oldKey = me.photoKey || '';
    if (req.body.removePhoto) {
      me.photoKey = '';
      delete me.photoConsent;
    } else {
      if (!req.file) return back(res, '/admin/account', 'Choose a photo first.');
      if (req.body.consent !== '1') return back(res, '/admin/account', 'Tick the box to agree before uploading your photo.');
      if (!STAFF_PHOTO_TYPES.includes(req.file.mimetype)) return back(res, '/admin/account', 'Photos must be JPEG, PNG or WebP images.');
      me.photoKey = (await storage.saveFile('staff-photos', await storage.optimiseImage(req.file, 800))).key;
      me.photoConsent = { at: new Date().toISOString(), text: PHOTO_CONSENT };
    }
    await auth.saveUser(me);
    if (oldKey && oldKey !== me.photoKey) await storage.removeFile(oldKey);
    await log(me, me.name + (me.photoKey ? ' uploaded their photo and agreed to it being shown' : ' removed their photo'));
    back(res, '/admin/account', me.photoKey ? 'Photo saved.' : 'Photo removed.');
  }));

  /* ---------- My account ---------- */
  app.get('/admin/account', need(), (req, res) => {
    res.render('hub/account', { title: 'My account', error: null, PHOTO_CONSENT });
  });
  app.post('/admin/account', need(), wrap(async (req, res) => {
    if (req.me.builtin) return back(res, '/admin/account', 'The emergency login can’t be edited');
    const me = await auth.getUser(req.me.id);
    me.phone = text(req.body.phone, 40);
    me.phoneInDirectory = req.body.phoneInDirectory === '1';
    if (me.preset !== 'Carer / staff') me.title = text(req.body.title, 80) || me.title;
    await auth.saveUser(me);
    back(res, '/admin/account', 'Saved');
  }));
  app.post('/admin/account/password', need(), wrap(async (req, res) => {
    if (req.me.builtin) return back(res, '/admin/account', 'Change the emergency password in your hosting settings (ADMIN_PASS)');
    const me = await auth.getUser(req.me.id);
    const ok = await auth.verifyPassword(String(req.body.current || ''), me.passwordHash);
    const pw = String(req.body.password || '');
    const problem = !ok ? 'Your current password isn’t right.' : auth.passwordProblem(pw, me) || (pw !== String(req.body.confirm || '') ? 'The two new passwords don’t match.' : null);
    if (problem) return res.render('hub/account', { title: 'My account', error: problem, PHOTO_CONSENT });
    me.passwordHash = await auth.hashPassword(pw);
    me.sessionVersion = (me.sessionVersion || 0) + 1;
    // Any reset or invite links still out there stop working.
    delete me.inviteTokenHash; delete me.inviteExpires; delete me.resetTokenHash; delete me.resetExpires;
    delete me.inviteLinks; delete me.resetLinks;
    await auth.saveUser(me);
    auth.setSessionCookie(res, SESSION_SECRET, me);
    await log(me, me.name + ' changed their password');
    back(res, '/admin/account', 'Password changed. Any other devices have been signed out.');
  }));

  /* ---------- People & access ---------- */
  /* Rules that stop anyone locking the business out.
     Site administrator accounts are locked: only another site administrator
     (or the emergency login, if it's switched on) can change, pause, delete
     or reset one, so an Admin can never lock them out. */
  async function protection(me, target) {
    if (target.id === me.id) return 'You can’t change, pause or delete your own account. Ask another admin.';
    if (target.preset === 'Site administrator' && !me.builtin && me.preset !== 'Site administrator') {
      return 'Site administrator accounts are locked — only another site administrator can change, pause or delete one.';
    }
    return reachProblem(me, target);
  }
  // Only site administrators can make someone a site administrator.
  const canGrantOwner = (me) => me.builtin || me.preset === 'Site administrator';

  /* Nobody can hand out more than they have: each area's level must be no
     higher than the editor's own, and the homes must be ones they cover. */
  function grantProblem(me, homes, perms) {
    if (homes === 'all' && me.homes !== 'all') return 'Only people who cover the whole company can give whole-company access.';
    if (homes !== 'all' && homes.some((h) => !covers(me, h))) return 'You can only give access to homes you cover yourself.';
    const over = AREAS.filter((a) => RANK[perms[a.key] || 'none'] > RANK[(me.perms && me.perms[a.key]) || 'none']);
    if (over.length) return 'You can’t give more access than you have yourself (' + over.map((a) => a.label).join(', ') + ').';
    return null;
  }
  // …and can only change, pause or delete people within their own reach.
  function reachProblem(me, p) {
    if (!coversPerson(me, p)) return p.name + ' works at homes you don’t cover, so only someone who covers them can change their account.';
    const over = AREAS.filter((a) => RANK[(p.perms && p.perms[a.key]) || 'none'] > RANK[(me.perms && me.perms[a.key]) || 'none']);
    if (over.length) return p.name + ' has more access than you in some areas, so only someone with at least their access can change their account.';
    return null;
  }

  function parseHomes(f, homes) {
    if (f.scope === 'all') return 'all';
    const valid = new Set(homes.map((h) => h.id));
    return [].concat(f.homes || []).filter((h) => valid.has(h));
  }

  app.get('/admin/people', need('people', 'view'), wrap(async (req, res) => {
    const users = (await auth.allUsers()).sort((a, b) => ({ active: 0, invited: 1, paused: 2 }[a.status] - { active: 0, invited: 1, paused: 2 }[b.status]) || a.name.localeCompare(b.name));
    res.render('hub/people', { title: 'People & access', users, canEdit: can(req.me, 'people', 'edit'), isCustom, error: null, form: {}, grantOwner: canGrantOwner(req.me) });
  }));

  async function createPerson(req, { name, email, preset, homes, title }) {
    const user = {
      id: db.uid('user'), name, email: email.toLowerCase(), preset,
      title: title || { 'Site administrator': 'Site administrator', Admin: 'Admin', 'Home manager': 'Home manager', 'Recruitment / HR': 'HR adviser', Reception: 'Receptionist', 'Carer / staff': 'Care assistant' }[preset],
      perms: Object.assign({}, PRESETS[preset]), homes, status: 'invited', sessionVersion: 0, phone: '',
    };
    await auth.saveUser(user);
    const link = await issueLink(req, user, 'invite', req.me);
    return { user, link };
  }

  app.post('/admin/people/invite', need('people', 'edit'), wrap(async (req, res) => {
    const f = req.body;
    const homes = parseHomes(f, res.locals.hubHomes);
    const name = text(f.name, 80), email = text(f.email, 200);
    const preset = PRESETS[f.preset] ? f.preset : 'Carer / staff';
    const users = await auth.allUsers();
    let error = null;
    if (preset === 'Site administrator' && !canGrantOwner(req.me)) error = 'Only a site administrator can invite another site administrator.';
    else if (!name) error = 'Add their full name.';
    else if (!isEmail(email)) error = 'That email address doesn’t look right.';
    else if (users.some((u) => u.email.toLowerCase() === email.toLowerCase())) error = 'Someone with that email already has an account.';
    else if (homes !== 'all' && !homes.length) error = 'Choose at least one home, or Whole company.';
    else error = grantProblem(req.me, homes, PRESETS[preset]);
    if (error) return res.render('hub/people', { title: 'People & access', users, canEdit: true, isCustom, error, form: f, grantOwner: canGrantOwner(req.me) });
    const { user, link } = await createPerson(req, { name, email, preset, homes, title: text(f.title, 80) });
    await log(req.me, req.me.name + ' invited ' + name + ' (' + preset + ', ' + homesLabel(user, res.locals.hubHomes) + ')');
    res.render('hub/link-issued', { title: 'Invite created', person: user, link, kind: 'invite', linkWarning: linkWarning(req) });
  }));

  app.get('/admin/people/bulk', need('people', 'edit'), (req, res) => {
    res.render('hub/bulk', { title: 'Invite from a spreadsheet', results: null, csv: '' });
  });

  app.post('/admin/people/bulk', need('people', 'edit'), csvUpload.single('file'), wrap(async (req, res) => {
    const csv = req.file ? req.file.buffer.toString('utf8') : String(req.body.csv || '');
    const homes = res.locals.hubHomes;
    const users = await auth.allUsers();
    const taken = new Set(users.map((u) => u.email.toLowerCase()));
    const results = [];
    const lines = csv.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 500);
    for (const line of lines) {
      const cells = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ''));
      if (/^name$/i.test(cells[0])) continue; // header row
      const [name, email, homeName, level] = cells;
      const row = { name, email, ok: false };
      const home = (homeName || '').toLowerCase();
      const scope = !home || /head office|whole company|all/.test(home) ? 'all' : (homes.find((h) => h.name.toLowerCase() === home) || {}).id;
      const preset = PRESET_NAMES.find((p) => p.toLowerCase() === String(level || '').toLowerCase()) || 'Carer / staff';
      if (!name) row.error = 'No name';
      else if (!isEmail(email)) row.error = 'Email doesn’t look right';
      else if (taken.has(email.toLowerCase())) row.error = 'Already has an account';
      else if (!scope) row.error = 'Home “' + homeName + '” not found';
      else if (preset === 'Site administrator') row.error = 'Site administrators must be invited one at a time';
      else row.error = grantProblem(req.me, scope === 'all' ? 'all' : [scope], PRESETS[preset]) || undefined;
      if (!row.error) {
        const { user, link } = await createPerson(req, { name, email, preset, homes: scope === 'all' ? 'all' : [scope] });
        taken.add(email.toLowerCase());
        Object.assign(row, { ok: true, link, preset, where: homesLabel(user, homes) });
      }
      results.push(row);
    }
    const n = results.filter((r) => r.ok).length;
    if (n) await log(req.me, req.me.name + ' invited ' + n + (n === 1 ? ' person' : ' people') + ' from a spreadsheet');
    res.render('hub/bulk', { title: 'Invite from a spreadsheet', results, csv: '' });
  }));

  async function personOr404(req, res) {
    const p = await auth.getUser(req.params.id);
    if (!p || p.builtin) { res.redirect('/admin/people'); return null; }
    return p;
  }

  app.get('/admin/people/:id', need('people', 'view'), wrap(async (req, res) => {
    const p = await personOr404(req, res);
    if (!p) return;
    const certs = (await db.records.list('certificates')).filter((c) => c.userId === p.id);
    res.render('hub/person', {
      title: p.name, p, certs, isCustom: isCustom(p),
      canEdit: can(req.me, 'people', 'edit'),
      protect: await protection(req.me, p),
      grantOwner: canGrantOwner(req.me),
      canPhoto: can(req.me, 'photos', 'edit'),
      canAddCert: can(req.me, 'certificates', 'edit') && coversPerson(req.me, p) && p.id !== req.me.id,
      certTypes: CERT_TYPES.join(','),
    });
  }));

  app.post('/admin/people/:id/access', need('people', 'edit'), wrap(async (req, res) => {
    const p = await personOr404(req, res);
    if (!p) return;
    const f = req.body;
    const blocked = await protection(req.me, p);
    if (blocked) return back(res, '/admin/people/' + p.id, blocked);
    const preset = PRESETS[f.preset] ? f.preset : p.preset;
    if (preset === 'Site administrator' && p.preset !== 'Site administrator' && !canGrantOwner(req.me)) return back(res, '/admin/people/' + p.id, 'Only a site administrator can make someone a site administrator');
    const homes = parseHomes(f, res.locals.hubHomes);
    if (homes !== 'all' && !homes.length) return back(res, '/admin/people/' + p.id, 'Choose at least one home, or Whole company');
    const perms = {};
    AREAS.forEach((a) => { perms[a.key] = a.levels.includes(f['perm_' + a.key]) ? f['perm_' + a.key] : PRESETS[preset][a.key]; });

    const tooMuch = grantProblem(req.me, homes, perms);
    if (tooMuch) return back(res, '/admin/people/' + p.id, tooMuch);
    const changes = [];
    if (preset !== p.preset) changes.push('access level ' + p.preset + ' → ' + preset);
    if (JSON.stringify(homes) !== JSON.stringify(p.homes)) changes.push('homes → ' + homesLabel({ homes }, res.locals.hubHomes));
    AREAS.forEach((a) => { if (perms[a.key] !== p.perms[a.key]) changes.push(a.label + ' ' + LEVEL_WORDS[p.perms[a.key]] + ' → ' + LEVEL_WORDS[perms[a.key]]); });
    const title = text(f.title, 80);
    if (title && title !== p.title) changes.push('job title → ' + title);
    Object.assign(p, { preset, homes, perms, title: title || p.title });
    await auth.saveUser(p);
    if (changes.length) await log(req.me, req.me.name + ' changed ' + p.name + ': ' + changes.join('; '));
    back(res, '/admin/people/' + p.id, changes.length ? 'Saved ' + p.name + '’s access' : 'No changes');
  }));

  app.post('/admin/people/:id/pause', need('people', 'edit'), wrap(async (req, res) => {
    const p = await personOr404(req, res);
    if (!p) return;
    const blocked = await protection(req.me, p);
    if (blocked) return back(res, '/admin/people/' + p.id, blocked);
    p.pausedFrom = p.status;
    p.status = 'paused';
    p.sessionVersion = (p.sessionVersion || 0) + 1;
    delete p.resetTokenHash; delete p.resetExpires; delete p.resetLinks;
    await auth.saveUser(p);
    await log(req.me, req.me.name + ' paused ' + p.name + '’s account');
    back(res, '/admin/people/' + p.id, p.name + ' is paused and has been signed out');
  }));

  app.post('/admin/people/:id/unpause', need('people', 'edit'), wrap(async (req, res) => {
    const p = await personOr404(req, res);
    if (!p) return;
    const blocked = await protection(req.me, p);
    if (blocked) return back(res, '/admin/people/' + p.id, blocked);
    p.status = p.passwordHash ? 'active' : 'invited';
    delete p.pausedFrom;
    await auth.saveUser(p);
    await log(req.me, req.me.name + ' unpaused ' + p.name + '’s account');
    back(res, '/admin/people/' + p.id, p.status === 'active' ? p.name + ' can sign in again' : p.name + ' is unpaused — they still need to accept their invite');
  }));

  app.post('/admin/people/:id/link', need('people', 'edit'), wrap(async (req, res) => {
    const p = await personOr404(req, res);
    if (!p) return;
    if (p.id === req.me.id) return back(res, '/admin/people/' + p.id, 'Use “My account” to change your own password');
    const blocked = await protection(req.me, p);
    if (blocked) return back(res, '/admin/people/' + p.id, blocked);
    const kind = p.passwordHash ? 'reset' : 'invite';
    const link = await issueLink(req, p, kind, req.me);
    await log(req.me, req.me.name + (kind === 'invite' ? ' sent a new invite link to ' : ' sent a password reset link to ') + p.name);
    res.render('hub/link-issued', { title: kind === 'invite' ? 'New invite link' : 'Password reset link', person: p, link, kind, linkWarning: linkWarning(req) });
  }));

  app.get('/admin/people/:id/delete', need('people', 'edit'), wrap(async (req, res) => {
    const p = await personOr404(req, res);
    if (!p) return;
    const blocked = await protection(req.me, p);
    if (blocked) return back(res, '/admin/people/' + p.id, blocked);
    const certs = (await db.records.list('certificates')).filter((c) => c.userId === p.id);
    res.render('hub/delete-person', { title: 'Delete ' + p.name, p, certs, error: null });
  }));

  app.post('/admin/people/:id/delete', need('people', 'edit'), wrap(async (req, res) => {
    const p = await personOr404(req, res);
    if (!p) return;
    const blocked = await protection(req.me, p);
    if (blocked) return back(res, '/admin/people/' + p.id, blocked);
    const certs = (await db.records.list('certificates')).filter((c) => c.userId === p.id);
    if (text(req.body.confirm, 120).toLowerCase() !== p.name.toLowerCase()) {
      return res.render('hub/delete-person', { title: 'Delete ' + p.name, p, certs, error: 'Type their name exactly as shown to confirm.' });
    }
    for (const c of certs) { await storage.removeFile(c.key); await db.records.remove('certificates', c.id); }
    if (p.photoKey) await storage.removeFile(p.photoKey);
    for (const r of (await db.records.list('post_reads')).filter((x) => x.userId === p.id)) await db.records.remove('post_reads', r.id);
    await db.records.remove('users', p.id);
    for (const m of (await db.records.list('team')).filter((x) => x.userId === p.id)) await db.records.remove('team', m.id);
    await log(req.me, req.me.name + ' deleted ' + p.name + '’s account' + (certs.length ? ' and ' + certs.length + ' certificate' + (certs.length > 1 ? 's' : '') : ''));
    back(res, '/admin/people', 'Deleted ' + p.name + '’s account');
  }));

  /* ---------- Data requests (UK GDPR) ----------
     Find everything held about a family member or applicant, download it
     for a subject access request, or delete it — CVs included. Job
     applications are also cleared out automatically after RETENTION_DAYS
     (365 by default; 0 switches it off). */
  const RETENTION_DAYS = process.env.RETENTION_DAYS === undefined ? 365 : parseInt(process.env.RETENTION_DAYS, 10) || 0;
  // Enquiries, callbacks, visit requests and referrals:
  // 183 days (six months) by default; ENQUIRY_RETENTION_DAYS changes it, 0 switches it off.
  const ENQUIRY_DAYS = db.enquiryRetentionDays();
  let lastSweep = 0;

  async function clearOld(actor) {
    let n = 0;
    if (RETENTION_DAYS) {
      const removed = await db.expireApplications(RETENTION_DAYS);
      for (const key of removed.cvPaths) await storage.removeFile(key);
      if (removed.count) await log(actor, (actor ? actor.name : 'Automatic clear-out') + ' removed ' + removed.count + ' job application(s) older than ' + RETENTION_DAYS + ' days');
      n += removed.count;
    }
    if (ENQUIRY_DAYS) {
      const gone = await db.expireMessages(ENQUIRY_DAYS);
      for (const id of gone.claimIds) await visits.release(id);
      if (gone.count) await log(actor, (actor ? actor.name : 'Automatic clear-out') + ' removed ' + gone.count + ' enquiry, visit or referral record(s) older than ' + ENQUIRY_DAYS + ' days');
      n += gone.count;
    }
    return n;
  }
  function retentionSweep(actor) {
    if ((!RETENTION_DAYS && !ENQUIRY_DAYS) || Date.now() - lastSweep < 86400000) return;
    lastSweep = Date.now();
    clearOld(null).catch((err) => console.error('[retention] sweep failed:', err.message));
  }

  function personQuery(src) {
    return { email: text(src.email, 200), phone: text(src.phone, 40) };
  }

  app.get('/admin/data', need('privacy', 'view'), wrap(async (req, res) => {
    const query = personQuery(req.query);
    const searched = !!(query.email || query.phone);
    const found = searched ? await db.findPersonData(query) : null;
    res.render('hub/data', { title: 'Data requests', query, found, searched, retentionDays: RETENTION_DAYS, enquiryDays: ENQUIRY_DAYS, canEdit: can(req.me, 'privacy', 'edit') });
  }));

  app.get('/admin/data/export', need('privacy', 'view'), wrap(async (req, res) => {
    const query = personQuery(req.query);
    if (!query.email && !query.phone) return res.redirect('/admin/data');
    const found = await db.findPersonData(query);
    await log(req.me, req.me.name + ' downloaded the personal data held for ' + (query.email || query.phone));
    const who = (query.email || query.phone).replace(/[^a-z0-9.@-]/gi, '_');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="venza-data-' + who + '.json"');
    res.send(JSON.stringify({
      searchedFor: query, exportedAt: new Date().toISOString(), exportedBy: req.me.name,
      jobApplications: found.applications.map((a) => Object.assign({}, a, { cvPath: undefined, cv: a.cvFilename ? a.cvFilename + ' (download separately from the staff hub)' : '' })),
      enquiriesAndVisits: found.messages,
      enquiryProgress: found.progress,
      professionalReferrals: (found.referrals || []).map((r) => Object.assign({}, r, { fingerprint: undefined, ipKey: undefined })),
    }, null, 2));
  }));

  app.post('/admin/data/delete', need('privacy', 'edit'), wrap(async (req, res) => {
    const query = personQuery(req.body);
    if (!query.email && !query.phone) return res.redirect('/admin/data');
    if (text(req.body.confirm, 20).toLowerCase() !== 'delete') {
      return back(res, '/admin/data?email=' + encodeURIComponent(query.email) + '&phone=' + encodeURIComponent(query.phone), 'Type DELETE to confirm');
    }
    const removed = await db.deletePersonData(query);
    for (const key of removed.cvPaths) await storage.removeFile(key);
    for (const id of removed.claimIds) await visits.release(id);
    await log(req.me, req.me.name + ' deleted the personal data held for ' + (query.email || query.phone) + ' — ' + removed.applications + ' application(s), ' + removed.messages + ' enquiry, visit or referral record(s)');
    back(res, '/admin/data', 'Deleted ' + (removed.applications + removed.messages) + ' record(s). Nothing about that person remains.');
  }));

  app.post('/admin/data/sweep', need('privacy', 'edit'), wrap(async (req, res) => {
    if (!RETENTION_DAYS && !ENQUIRY_DAYS) return res.redirect('/admin/data');
    const n = await clearOld(req.me);
    lastSweep = Date.now();
    back(res, '/admin/data', n ? 'Removed ' + n + ' old record(s).' : 'Nothing was old enough to remove.');
  }));

  /* ---------- Activity log ---------- */
  // CSV with a header row; every cell quoted (and formula-safe for Excel).
  const csv = (rows) => '\ufeff' + rows.map((r) => r.map((v) => {
    let s = String(v == null ? '' : v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }).join(',')).join('\r\n');
  const sendCsv = (res, name, rows) => {
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="' + name + '"');
    res.send(csv(rows));
  };

  /* ---------- Visitor stats ----------
     Counted by analytics.js without cookies, shown on the Overview to
     anyone with Activity log access. Enquiries and booked visits come
     from the enquiries themselves. */
  async function visitorStats(daysParam) {
    const days = [7, 30, 90].includes(+daysParam) ? +daysParam : 30;
    const s = await analytics.summary(days);
    const enq = (await enquiryList({ homes: 'all' })).filter((e) => String(e.createdAt).slice(0, 10) >= s.start);
    const homes = (await db.allHomes()).map((h) => ({
      id: h.id, name: h.name, town: h.town, views: s.homes[h.id] || 0,
      enquiries: enq.filter((e) => e.homeId === h.id).length,
      visits: enq.filter((e) => e.homeId === h.id && (e.kind === 'visit' || e.online)).length,
    })).sort((a, b) => b.views - a.views || b.enquiries - a.enquiries || a.name.localeCompare(b.name));
    const top = (obj, n) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n);
    analytics.tidy().catch(() => {});
    return { s, enquiries: enq.length, homes, top };
  }

  app.get('/admin/visitor-stats', need('activity', 'view'), (req, res) => {
    res.redirect('/admin' + (req.query.days ? '?days=' + encodeURIComponent(req.query.days) : '') + '#stats');
  });

  app.get('/admin/activity', need('activity', 'view'), wrap(async (req, res) => {
    // Log lines aren't tied to a home and can name families, so only
    // people who cover every home may read them.
    if (req.me.homes !== 'all') return deny(res, 'The activity log covers every home, so it’s only open to people with access to all homes.');
    const all = (await db.records.list('activity')).sort((a, b) => new Date(b.at) - new Date(a.at));
    const people = [...new Map(all.filter((e) => e.actorName).map((e) => [e.actorId || e.actorName, e.actorName])).entries()]
      .map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    const homes = res.locals.hubHomes;
    const f = { person: text(req.query.person, 80), home: text(req.query.home, 80), q: text(req.query.q, 80), from: text(req.query.from, 10), to: text(req.query.to, 10) };
    const home = homes.find((h) => h.id === f.home);
    const entries = all.filter((e) =>
      (!f.person || (e.actorId || e.actorName) === f.person) &&
      (!home || (e.text || '').toLowerCase().includes(home.name.toLowerCase())) &&
      (!f.q || (e.text || '').toLowerCase().includes(f.q.toLowerCase())) &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(f.from) || dayOf(e.at) >= f.from) &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(f.to) || dayOf(e.at) <= f.to));
    if (req.query.format === 'csv') {
      return sendCsv(res, 'activity-log.csv', [['When', 'Who', 'What']].concat(entries.map((e) => [ukDateTime(e.at), e.actorName, e.text])));
    }
    res.render('hub/activity', { title: 'Activity log', entries: entries.slice(0, 500), total: entries.length, people, homes, f });
  }));

  // Enquiries for a date range as a spreadsheet, for monthly reporting.
  app.get('/admin/enquiries.csv', need('enquiries', 'view'), wrap(async (req, res) => {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : '';
    const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : '';
    const list = (await enquiryList(req.me))
      .filter((e) => { const d = dayOf(e.createdAt); return (!from || d >= from) && (!to || d <= to); })
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    const kind = { visit: 'Visit request', callback: 'Call back', enquiry: 'Message' };
    const rows = [['Received', 'Name', 'Phone', 'Email', 'Home', 'Type', 'Subject', 'Message', 'Best time', 'Stage', 'Visit', 'Booked online', 'Note', 'Last updated']]
      .concat(list.map((e) => [
        ukDateTime(e.createdAt), e.name, e.phone, e.email, e.home, e.subject === 'Professional referral' ? 'Professional referral' : kind[e.kind] || 'Message', e.subject, e.message, e.bestTime,
        STEP_WORDS[e.stage] || e.stage, e.visitAt ? (e.visitAt.length > 10 ? ukDateTime(e.visitAt) : ukDate(e.visitAt + 'T12:00')) : '', e.online ? 'Yes' : '', e.note,
        e.stageUpdatedAt ? ukDateTime(e.stageUpdatedAt) : '',
      ]));
    await log(req.me, req.me.name + ' downloaded ' + list.length + ' enquir' + (list.length === 1 ? 'y' : 'ies') + (from || to ? ' (' + (from || '…') + ' to ' + (to || '…') + ')' : ''));
    sendCsv(res, 'enquiries' + (from ? '-' + from : '') + (to ? '-to-' + to : '') + '.csv', rows);
  }));

  /* ---------- Certificate reminders (daily, optional) ----------
     Point a daily scheduler (Vercel Cron, or any uptime service) at
     /api/cron/certificates with "Authorization: Bearer <CRON_SECRET>".
     Each certificate is reminded about once at 30 days and once when it
     expires; managers covering that person's home get the email. */
  app.get('/api/cron/certificates', wrap(async (req, res) => {
    const secret = (process.env.CRON_SECRET || '').trim();
    if (!secret || req.headers.authorization !== 'Bearer ' + secret) return res.status(401).json({ error: 'Not authorised' });
    if (!mailer.configured()) return res.json({ sent: 0, note: 'Email is not set up (RESEND_API_KEY, EMAIL_FROM).' });
    const [certs, users] = await Promise.all([db.records.list('certificates'), auth.allUsers()]);
    const active = users.filter((u) => u.status === 'active');
    let sent = 0;
    for (const c of certs) {
      const st = certState(c).key;
      const stage = st === 'expired' ? 'expired' : st === 'soon' ? 'soon' : null;
      if (!stage || c['reminded_' + stage]) continue;
      const owner = users.find((u) => u.id === c.userId);
      if (!owner) continue;
      const managers = active.filter((u) => u.id !== owner.id && can(u, 'certificates', 'view') && coversPerson(u, owner) && u.email);
      const to = [owner.email].concat(managers.map((m) => m.email)).filter(Boolean);
      sent += await mailer.sendMany(to, {
        subject: (stage === 'expired' ? 'Expired: ' : 'Renew soon: ') + c.name + ' — ' + owner.name,
        heading: stage === 'expired' ? 'A training certificate has expired' : 'A training certificate needs renewing',
        lines: [owner.name + '’s “' + c.name + '” ' + (stage === 'expired' ? 'expired on ' : 'expires on ') + new Date(c.expiresOn).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) + '.', 'Once it’s renewed, upload the new certificate in the staff hub.'],
        button: { label: 'Open certificates', url: siteUrl(req) + '/admin/documents?tab=certificates' },
      });
      c['reminded_' + stage] = new Date().toISOString();
      await db.records.put('certificates', c.id, c);
    }
    res.json({ sent });
  }));

  return { certState };
};
