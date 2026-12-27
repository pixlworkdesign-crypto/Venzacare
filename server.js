/* =============================================================
   Venza Care UK — Express server (public site + admin backoffice)
   ============================================================= */

require('./env'); // local .env (development); real environment variables win
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const db = require('./db');
const content = require('./content');
const { GENERAL_FAQS, faqJsonLd, homeJsonLd } = content;
const storage = require('./storage');
const mountHub = require('./hub/routes');
const formguard = require('./formguard');
const visits = require('./visits');
const mailer = require('./mailer');
const analytics = require('./analytics');

const app = express();
// On Vercel the visitor's address arrives in X-Forwarded-For (set by Vercel's
// edge), so sign-in limits count per visitor rather than per proxy.
if (process.env.VERCEL) app.set('trust proxy', true);
// No page of this site may be shown inside another website's frame
// (stops "clickjacking" of hub buttons), and browsers mustn't guess file types.
app.disable('x-powered-by'); // don't advertise the server software
/* Breadcrumbs for search engines, taken from the trail shown on the page
   (<div class="crumbs">Home › Find a home › Albany Lodge</div>), so the two
   always match. Public pages only. */
const decodeHtml = (t) => String(t).replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
function addBreadcrumbLd(html, base, here) {
  const m = html.match(/<div class="crumbs"[^>]*>([\s\S]*?)<\/div>/);
  if (!m || !base || html.includes('"BreadcrumbList"')) return html;
  const items = [];
  const re = /<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let a; let rest = m[1];
  while ((a = re.exec(m[1]))) items.push({ name: decodeHtml(a[2]), url: a[1].startsWith('http') ? a[1] : base + a[1] });
  rest = decodeHtml(m[1].replace(re, '').replace(/›/g, ' ')).trim();
  if (rest) items.push({ name: rest, url: here });
  if (items.length < 2) return html;
  const ld = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.name, item: it.url })) };
  const tag = '<script type="application/ld+json">' + JSON.stringify(ld).replace(/</g, '\\u003c') + '</script>';
  return html.includes('</head>') ? html.replace('</head>', '  ' + tag + '\n</head>') : html;
}
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/admin')) return next();
  const render = res.render.bind(res);
  res.render = function (view, opts, cb) {
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    if (cb) return render(view, opts, cb);
    render(view, opts, (err, html) => {
      if (err) return req.next(err);
      if (res.statusCode === 200) html = addBreadcrumbLd(html, res.locals.baseUrl, res.locals.canonical);
      res.send(html);
    });
  };
  next();
});
/* /About-Us and other capitalised copies of a page move to the one lowercase
   address. Files, photos, the hub and the API keep their exact addresses
   (sign-in links and uploads can contain capitals). */
const CASE_EXEMPT = /^\/(admin|api|images|guides|fonts|css|js|uploads|staff-photo|team-photo|manager-photo)(\/|$)/i;
app.use((req, res, next) => {
  if ((req.method === 'GET' || req.method === 'HEAD') && /[A-Z]/.test(req.path) && !req.path.includes('.') && !CASE_EXEMPT.test(req.path)) {
    const q = req.originalUrl.indexOf('?');
    return res.redirect(301, req.path.toLowerCase() + (q > -1 ? req.originalUrl.slice(q) : ''));
  }
  next();
});
app.use((req, res, next) => {
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Content-Security-Policy', "frame-ancestors 'self'");
  res.set('X-Content-Type-Options', 'nosniff');
  // Other sites only learn which site a visitor came from, never the page.
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Browsers that have seen the site over HTTPS always use HTTPS for a year.
  if (req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https') {
    res.set('Strict-Transport-Security', 'max-age=31536000');
  }
  next();
});
const PORT = process.env.PORT || 3000;
const IS_PROD = !!(process.env.VERCEL || process.env.NODE_ENV === 'production');

/* The admin credentials and session secret MUST come from the environment in
   production. This repository is public, so a hardcoded fallback would be a
   published password — refuse to start rather than run with a known one. */
// Values pasted into a hosting dashboard often pick up a stray space or line
// break, which silently makes the password "wrong" — so trim them.
const env = (k) => (process.env[k] || '').trim();
const ADMIN_USER = env('ADMIN_USER') || 'admin';
const ADMIN_PASS = env('ADMIN_PASS') || (IS_PROD ? '' : 'venza2026');
const SESSION_SECRET = env('SESSION_SECRET') || (IS_PROD ? '' : 'venza-dev-secret-change-me');

/* The staff hub needs SESSION_SECRET to sign sign-in cookies. Without it in
   production the hub is sealed shut (the public site stays up — it's the
   shop window). ADMIN_PASS is only the emergency login: without it,
   people still sign in with their own accounts. */
const HUB_SEALED = IS_PROD && !SESSION_SECRET;
const MISSING_ADMIN_VARS = [!SESSION_SECRET && 'SESSION_SECRET'].filter(Boolean);
const DEPLOY_ENV = process.env.VERCEL_ENV || (process.env.VERCEL ? 'unknown' : 'local');
/* Made-up sample reviews (sample-reviews.json) are for the homepage design
   preview only: shown on Vercel preview deployments and local copies, never
   on the live site — nor on any deployment we can't identify. */
const SAMPLE_REVIEWS_ALLOWED = DEPLOY_ENV === 'preview' || (DEPLOY_ENV === 'local' && process.env.NODE_ENV !== 'production');
// What families say on the homepage: genuine reviews staff have approved,
// or, where those don't exist yet and samples are allowed, the samples
// (marked as such). Otherwise none, and the section is left out.
function familyReviews(homes) {
  const real = [];
  homes.forEach((h) => content.approvedTestimonials(h).forEach((t) => real.push({
    quote: t.quote,
    attribution: [t.name || 'A family member', t.by ? '(' + t.by + ')' : ''].filter(Boolean).join(' '),
    home: h.name,
    isPlaceholder: false,
  })));
  if (real.length) return real.slice(0, 6);
  if (!SAMPLE_REVIEWS_ALLOWED) return [];
  return require('./sample-reviews.json').reviews.filter((r) => r && r.isPlaceholder === true).slice(0, 3);
}
/* Say exactly what's missing, and which Vercel environment this deployment is
   — variables scoped to "Production" are invisible to Preview deployments,
   which is the usual reason sign-in is off on a *.vercel.app link. */
function adminSetupHint() {
  const missing = MISSING_ADMIN_VARS.join(' and ');
  const where = DEPLOY_ENV === 'preview'
    ? ` This is a Preview deployment: in Vercel → Settings → Environment Variables, edit ${missing} and tick "Preview" as well as "Production" — or sign in on your main (production) web address instead.`
    : DEPLOY_ENV === 'production'
      ? ` This is the Production deployment: check ${missing} is set for "Production" in this Vercel project and not blank, then redeploy.`
      : ` Set ${missing} in the hosting environment, then redeploy.`;
  return `Sign-in is switched off because ${missing} is not set on this deployment.` + where;
}
if (HUB_SEALED) {
  console.error(
    '\n  STAFF HUB DISABLED: SESSION_SECRET is not set.\n' +
    '  The public site is running, but nobody can sign in to /admin.\n' +
    '  Set it in Vercel → Settings → Environment Variables, then redeploy.\n'
  );
}

/* Wrap an async route so a rejected promise becomes a normal Express error
   instead of an unhandled rejection that hangs the request. */
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* ---------- View engine ---------- */
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
// Helpers every template can use (CQC labels, FAQ copy…)
Object.assign(app.locals, content);

/* ---------- Middleware ---------- */
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

/* Public forms: every value becomes a trimmed plain string of sensible length.
   A field sent twice, or as an object, can't reach the database or the hub as
   a list (that used to break the staff Enquiries page), and a field of only
   spaces counts as empty. Hub forms (/admin) and JSON APIs keep their shape. */
const LONG_FIELDS = new Set(['message', 'notes', 'needs', 'summary', 'details', 'reason']);
function cleanPublicBody(body) {
  const out = {};
  for (const [k, v] of Object.entries(body || {})) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    let x = Array.isArray(v) ? v.find((y) => typeof y === 'string' && y.trim()) : v;
    x = typeof x === 'string' ? x : (typeof x === 'number' || typeof x === 'boolean') ? String(x) : '';
    out[k] = x.replace(/\u0000/g, '').trim().slice(0, LONG_FIELDS.has(k) ? 4000 : 300);
  }
  return out;
}
app.use((req, res, next) => {
  if (req.method === 'POST' && !req.path.startsWith('/admin') && !req.path.startsWith('/api/') && req.body && typeof req.body === 'object') req.body = cleanPublicBody(req.body);
  next();
});
const isEmail = (v) => /^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i.test(String(v || ''));
const isPhone = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 10 && d.length <= 13 && /^[\d\s()+-]+$/.test(String(v)); };
// Pictures rarely change (uploads get new names), so browsers may keep them
// for a week. CSS, scripts and fonts are linked as /css/x.css?v=<content hash>
// (see asset() below): those exact versions can be kept for a year, because a
// change gives a new address. Without ?v they're re-checked each time.
const assetHashes = new Map();
function asset(url) {
  if (!assetHashes.has(url) || !IS_PROD) {
    let v = '';
    try { v = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'public', url))).digest('hex').slice(0, 10); } catch (e) { /* missing file: plain link */ }
    assetHashes.set(url, v ? url + '?v=' + v : url);
  }
  return assetHashes.get(url);
}
app.locals.asset = asset;
const staticOpts = {
  setHeaders(res) {
    if (res.req && res.req.query && res.req.query.v) res.set('Cache-Control', 'public, max-age=31536000, immutable');
  },
};
/* Smaller copies of the site's own photos, e.g. /img/800/albany/01.webp, made
   on first request and cached (here and by the hosting's edge), so phones
   don't download desktop-sized pictures. Uploaded photos stored elsewhere
   are used as they are. */
const IMG_WIDTHS = [480, 800, 1200, 1600];
const imgCache = new Map();
app.get(/^\/img\/(\d+)\/(.+)$/, wrap(async (req, res) => {
  const w = parseInt(req.params[0], 10);
  const rel = decodeURIComponent(req.params[1]);
  const root = path.join(__dirname, 'public', 'images');
  const file = path.resolve(root, rel);
  if (!IMG_WIDTHS.includes(w) || !file.startsWith(root + path.sep) || !/\.(jpe?g|png|webp)$/i.test(file) || !fs.existsSync(file)) return res.status(404).end();
  const key = w + '|' + rel;
  let buf = imgCache.get(key);
  if (!buf) {
    let sharp = null;
    try { sharp = require('sharp'); } catch (e) { sharp = null; }
    if (!sharp) return res.redirect('/images/' + rel);
    buf = await sharp(file).rotate().resize({ width: w, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
    if (imgCache.size > 200) imgCache.clear();
    imgCache.set(key, buf);
  }
  res.set('Cache-Control', 'public, max-age=604800, s-maxage=2592000');
  res.type('image/webp').send(buf);
}));
/* Pictures for link previews (Facebook, WhatsApp, Outlook…) as 1200px JPEGs,
   because some apps don't show WebP. Only pictures the site itself uses:
   /og/home/<id>.jpg is that home's main photo, /og/site/<key>.jpg one of the
   site images. A photo stored online (uploads) is fetched from where it's kept. */
const ogCache = new Map();
async function photoBuffer(src) {
  const local = /^\/images\/([^?#]+)$/.exec(String(src || ''));
  if (local) {
    const root = path.join(__dirname, 'public', 'images');
    const file = path.resolve(root, decodeURIComponent(local[1]));
    return file.startsWith(root + path.sep) && fs.existsSync(file) ? fs.readFileSync(file) : null;
  }
  if (!/^https:\/\//.test(String(src || ''))) return null;
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(src, { signal: ctrl.signal });
    if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.length <= 15 * 1024 * 1024 ? buf : null;
  } catch (e) { return null; } finally { clearTimeout(t); }
}
async function sendOg(res, src) {
  let buf = ogCache.get(src);
  if (!buf) {
    const raw = await photoBuffer(src);
    if (!raw) return res.status(404).end();
    let sharp = null;
    try { sharp = require('sharp'); } catch (e) { sharp = null; }
    if (!sharp) return res.redirect(src);
    buf = await sharp(raw).rotate().resize({ width: 1200, withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
    if (ogCache.size > 100) ogCache.clear();
    ogCache.set(src, buf);
  }
  res.set('Cache-Control', 'public, max-age=86400, s-maxage=604800');
  res.type('image/jpeg').send(buf);
}
app.get('/og/home/:id.jpg', wrap(async (req, res) => {
  const h = (await db.homes()).find((x) => x.id === req.params.id); // live homes only
  if (!h || !h.photo) return res.status(404).end();
  return sendOg(res, content.photoSrc(h.photo));
}));
app.get('/og/site/:key.jpg', wrap(async (req, res) => {
  const SITE = await db.settings();
  if (!content.SITE_IMAGES.some((x) => x.key === req.params.key)) return res.status(404).end();
  return sendOg(res, content.siteImage(SITE, req.params.key));
}));
// The /img address for one of our own pictures, or the picture unchanged.
app.locals.sized = (src, w) => {
  const m = /^\/images\/([^?#]+\.(?:jpe?g|png|webp))$/i.exec(String(src || ''));
  return m && IMG_WIDTHS.includes(w) ? '/img/' + w + '/' + m[1] : src;
};
app.use('/images', express.static(path.join(__dirname, 'public', 'images'), { maxAge: '7d' }));
app.use('/guides', express.static(path.join(__dirname, 'public', 'guides'), { maxAge: '7d' }));
app.use('/fonts', express.static(path.join(__dirname, 'public', 'fonts'), { maxAge: '365d', immutable: true }));
app.use(express.static(path.join(__dirname, 'public'), staticOpts));
// Visitor stats (no cookies) — see analytics.js.
app.use(analytics.track());
app.post('/api/stats/search', (req, res) => { analytics.search(req.body && req.body.q).catch(() => {}); res.status(204).end(); });

// Constant-time string comparison, so response timing leaks nothing.
function sameText(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/* The public address of the site, for canonical links, the sitemap and
   social cards. Set SITE_URL in production; otherwise use the request host. */
/* Vercel gives every deployment its own address (project-abc123xyz-team…)
   and every branch a preview address (project-git-branch-team…). Both are
   usually behind Vercel's login and never change to newer versions, so
   they must not be used for links people are sent. */
function isOneOffVercelHost(host) {
  return /^[a-z0-9-]+-(git-[a-z0-9-]+|[a-z0-9]{9})-[a-z0-9-]+\.vercel\.app$/i.test(String(host || ''));
}

// SITE_URL as set, tidied: "https://" added if missing, trailing "/" removed.
function configuredSiteUrl() {
  let v = env('SITE_URL').replace(/\/+$/, '');
  if (v && !/^https?:\/\//i.test(v)) v = 'https://' + v;
  return v;
}
function siteUrlProblem() {
  const v = configuredSiteUrl();
  if (!v) return null;
  let host = '';
  try { host = new URL(v).host; } catch (e) { return 'SITE_URL (' + v + ') isn’t a valid web address, so it’s being ignored.'; }
  if (isOneOffVercelHost(host)) {
    return 'SITE_URL is set to ' + host + ', which is a single Vercel deployment or preview (behind Vercel’s login), so it’s being ignored. Set it to your main address, e.g. https://venzacare.vercel.app, and redeploy.';
  }
  return null;
}

function siteUrl(req) {
  if (configuredSiteUrl() && !siteUrlProblem()) return configuredSiteUrl();
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = String(req.get('host') || '');
  return (proto === 'http' ? 'http' : 'https') + '://' + (/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host) ? host : 'localhost');
}
/* The address to put in emailed sign-in links. Without SITE_URL, the request's
   own host is only trusted where the hosting checks it (Vercel, or a local
   copy); elsewhere a forged Host header could point the link at another site,
   so null is returned and the link isn't emailed. */
function trustedSiteUrl(req) {
  if (configuredSiteUrl() && !siteUrlProblem()) return configuredSiteUrl();
  if (process.env.VERCEL || !IS_PROD) return siteUrl(req);
  return null;
}

// Tell the enquiries inbox about a new submission (only if email is set up).
// When it's about a particular home that has its own email address, that
// home gets a copy too.
function alert(req, res, subject, rows, replyTo, path, to, home) {
  if (!mailer.configured()) return;
  const inbox = to || res.locals.SITE.email;
  const msg = {
    subject, heading: subject, rows, replyTo: isEmail(replyTo) ? replyTo : undefined,
    link: { label: 'Open the staff hub', url: siteUrl(req) + (path || '/admin/enquiries') },
  };
  mailer.alertInbox(inbox, msg);
  const homeMail = home && home.details && String(home.details.email || '').trim();
  if (isEmail(homeMail) && homeMail.toLowerCase() !== String(inbox || '').toLowerCase()) mailer.send(Object.assign({ to: homeMail }, msg, { lines: rows.filter((r) => r[1]).map((r) => r[0] + ': ' + r[1]), button: msg.link })).catch(() => {});
}

const lower = (s) => (s || '').toLowerCase();
// "a, b and c"
const andList = (a) => (a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : a.join(''));

// Shared locals available to every view
app.use(wrap(async (req, res, next) => {
  res.locals.SITE = await db.settings();
  // The chat assistant only shows once it has a key to answer with.
  res.locals.chatOn = !!process.env.ANTHROPIC_API_KEY;
  // Public forms call formTokenFn() for their hidden anti-bot field.
  res.locals.formTokenFn = () => formguard.issue(req, res);
  // Region filters list the regions the homes are actually in.
  const liveHomes = await db.homes();
  res.locals.homeRegions = [...new Set(liveHomes.map((h) => h.region).filter(Boolean))].sort();
  // Where the live homes are, for wording around the site ("in Nottinghamshire and West Midlands").
  const areas = [...new Set(liveHomes.map((h) => h.region || h.town).filter(Boolean))].sort();
  const towns = [...new Set(liveHomes.map((h) => h.town).filter(Boolean))];
  res.locals.homeAreas = areas;
  res.locals.areaText = andList(areas);
  res.locals.townText = andList(towns);
  // For search descriptions: towns when there are a few, otherwise regions.
  res.locals.placeText = towns.length <= 4 ? res.locals.townText : res.locals.areaText;
  const ex = liveHomes.find((h) => h.town);
  res.locals.searchExample = ex ? 'e.g. ' + ex.town + (ex.postcode ? ' or ' + ex.postcode.split(' ')[0] : '') : 'Town or postcode';
  // …and the "Type of care" filters list the care the homes actually offer.
  res.locals.homeCareTypes = content.careTypeNames(res.locals.SITE).filter((c) => liveHomes.some((h) => (h.careTypes || []).includes(c)));
  // The "Our team" page shows only if an admin hasn't hidden it and someone has been added.
  res.locals.hasTeam = false; // Our team page switched off (views/our-team.ejs is kept)
  res.locals.year = new Date().getFullYear();
  res.locals.currentPath = req.path;
  res.locals.title = '';
  res.locals.description = '';
  res.locals.baseUrl = siteUrl(req);
  mailer.setBrand({ name: res.locals.SITE.name || 'Venza Care UK', phone: res.locals.SITE.phone || '', url: trustedSiteUrl(req) || '' });
  res.locals.canonical = res.locals.baseUrl + (req.path === '/' ? '/' : req.path.replace(/\/$/, ''));
  res.locals.jsonLd = null;
  next();
}));

/* ---------- CV uploads ---------- */
// Files are held in memory just long enough to hand them to storage.js, which
// puts them in a private bucket. They are deliberately NOT served statically:
// CVs are personal data and are only reachable via /admin/applications/:id/cv.
const ALLOWED = ['.pdf', '.doc', '.docx', '.rtf', '.txt', '.odt'];
const CV_MAX_MB = 4;
const upload = multer({
  storage: multer.memoryStorage(),
  // Vercel refuses request bodies over 4.5 MB, so CVs stay under 4 MB.
  limits: { fileSize: CV_MAX_MB * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED.includes(ext)) req.fileRejected = true; // told to the applicant, never silently dropped
    cb(null, ALLOWED.includes(ext));
  },
});

/* =============================================================
   PUBLIC SITE
   ============================================================= */

// Homepage
app.get('/', wrap(async (req, res) => {
  const openJobs = await db.openJobs();
  const liveHomes = await db.homes();
  // Search results show what and where, not just the company name.
  const where = res.locals.areaText ? 'Care homes in ' + res.locals.areaText : '';
  res.render('index', Object.assign(finderFilters(res.locals.SITE, liveHomes), {
    title: where && (where + ' · ' + res.locals.SITE.name).length <= 65 ? where : 'Care homes',
    heroPhoto: '/images/home-carer.webp',
    jsonLd: content.orgJsonLd(res.locals.SITE, res.locals.baseUrl),
    familyReviews: familyReviews(liveHomes),
    description: 'Venza Care UK care homes' + (res.locals.placeText ? ' in ' + res.locals.placeText : '') + ': residential, nursing, dementia, respite and end-of-life care. Arrange a visit.',
    homes: await db.homes(),
    jobs: openJobs.filter((j) => j.featured).slice(0, 3),
    openCount: openJobs.length,
    stats: await db.siteStats(),
  }));
}));

// A linked team member's directory photo. Staff photos sit in private
// storage, so this hands out only those of people on the Our team page.
// A home team member's directory photo: only for staff shown on the website
// who agreed to their photo being shown.
app.get('/staff-photo/:id', wrap(async (req, res) => {
  const user = await db.records.get('users', req.params.id);
  if (!user || !user.showOnWebsite || !user.photoKey || !user.photoConsent || user.status !== 'active') return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=300');
  const url = await storage.downloadUrl(user.photoKey, 3600);
  if (url) return res.redirect(url);
  const local = storage.localPath(user.photoKey);
  if (!local) return res.status(404).end();
  res.sendFile(local);
}));

app.get('/team-photo/:id', wrap(async (req, res) => {
  const member = res.locals.hasTeam && (await db.records.get('team', req.params.id));
  const user = member && member.userId && (await db.records.get('users', member.userId));
  if (!user || !user.photoKey || !user.photoConsent) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=300');
  const url = await storage.downloadUrl(user.photoKey, 3600);
  if (url) return res.redirect(url);
  const local = storage.localPath(user.photoKey);
  if (!local) return res.status(404).end();
  res.sendFile(local);
}));

// Our care
app.get('/our-team', wrap(async (req, res, next) => {
  if (!res.locals.hasTeam) return next(); // hidden → page not found
  res.render('our-team', {
    title: 'Our team',
    description: 'Meet the people behind Venza Care UK — the managers, nurses and carers who look after our residents.',
    team: await db.teamMembers(),
  });
}));

app.get('/about-us', (req, res) => {
  res.render('about-us', {
    title: 'About us',
    description: 'About Venza Care UK: care homes where people are known, not just cared for. Residential, nursing, dementia, respite and end-of-life care.',
  });
});

// Each guide's size, for the download links ("PDF, 64 KB").
const guideKB = (pdf) => { try { return Math.max(1, Math.round(fs.statSync(path.join(__dirname, 'public', pdf)).size / 1024)); } catch (e) { return 0; } };
app.get('/help-and-advice', (req, res) => {
  res.render('help-and-advice', {
    guideKB,
    title: 'Help & advice',
    description: 'Help with choosing a care home: CQC ratings, answers to common questions and free guides for families.',
  });
});

app.get('/our-care', wrap(async (req, res) => {
  res.render('our-care', {
    title: 'Our care',
    description: 'Residential, nursing, dementia, respite and end-of-life care at Venza Care UK homes' + (res.locals.areaText ? ' in ' + res.locals.areaText : '') + ', and where each is offered.',
    homes: await db.homes(),
  });
}));

// The old fees page is gone; send old links somewhere useful.
app.get('/fees-and-funding', (req, res) => res.redirect(302, '/help-and-advice'));

// CQC ratings (Regulation 20A: every location's rating, one click from the menu)
app.get('/cqc-ratings', wrap(async (req, res) => {
  res.render('cqc-ratings', {
    title: 'CQC ratings',
    description: 'The latest Care Quality Commission rating for every Venza Care UK home, with links to the full inspection reports.',
    homes: await db.homes(),
  });
}));

// FAQs + moving-in checklist
app.get('/faqs', (req, res) => {
  res.render('faqs', {
    title: 'Questions families ask',
    description: 'Answers to the questions families ask most about Venza Care UK homes — visiting, moving in, what to bring, dementia care and more.',
    faqs: content.faqsOf(res.locals.SITE),
    jsonLd: faqJsonLd(content.faqsOf(res.locals.SITE)),
  });
});

/* "More filters" on the home finder: specialist care and facilities that at
   least one live home offers (so a filter never leads to no homes at all). */
function finderFilters(SITE, liveHomes) {
  const offered = (names) => names.filter((n) => liveHomes.some((h) => (h.specialisms || []).concat(content.homeFacilityNames(h)).includes(n)));
  const filterSpecialist = offered([...new Set(content.specialistCareOf(SITE).concat(...liveHomes.map((h) => h.specialisms || [])))]);
  const filterFacilities = content.FACILITY_GROUPS.map((g) => ({ group: g.name, items: offered(content.facilitiesOf(SITE).filter((f) => f.group === g.name).map((f) => f.name)) })).filter((g) => g.items.length);
  return { filterSpecialist, filterFacilities };
}

// Find a home (directory + filters)
app.get('/care-homes', wrap(async (req, res) => {
  const q = (req.query.q || '').toString();
  const region = (req.query.region || '').toString();
  const careType = (req.query.careType || '').toString();
  const need = [].concat(req.query.need || []).map(String).filter(Boolean);
  const liveHomes = await db.homes();
  const { filterSpecialist, filterFacilities } = finderFilters(res.locals.SITE, liveHomes);
  res.render('care-homes', {
    need, filterSpecialist, filterFacilities,
    title: 'Find a care home',
    description: 'Find a Venza Care UK care home near you. Search by town or postcode, filter by type of care, and compare homes on a map.',
    // Every home is rendered and the non-matches hidden, so "Clear" in the
    // browser can bring them back without a reload.
    homes: await db.homes(),
    shownIds: (await db.filterHomes({ q, region, careType })).filter((h) => need.every((n) => (h.specialisms || []).concat(content.homeFacilityNames(h)).includes(n))).map((h) => h.id),
    q,
    region,
    careType,
  });
}));

// Individual home
// Compare up to three homes side by side (?h=id1,id2,id3)
app.get('/compare', wrap(async (req, res) => {
  // The picker form sends ?h=a&h=b; tidy that into one shareable ?h=a,b address.
  if (Array.isArray(req.query.h)) {
    const list = req.query.h.map(String).filter(Boolean);
    return res.redirect(302, list.length ? '/compare?h=' + list.map(encodeURIComponent).join(',') : '/compare?clear=1');
  }
  const all = await db.homes();
  // Up to three different published homes, in the order chosen. Anything else
  // in the address (unknown or repeated ids) is dropped.
  let ids = String(req.query.h || '').split(',').map((x) => x.trim()).filter((id) => all.some((h) => h.id === id));
  ids = [...new Set(ids)].slice(0, 3);
  const picked = await Promise.all(ids.map((id) => withManager(all.find((h) => h.id === id))));
  res.render('compare', {
    title: 'Compare our care homes',
    description: 'Compare Venza Care UK homes side by side — CQC ratings, types of care, specialist care and facilities.',
    all, picked,
  });
}));

/* QR codes are drawn here on the server (no third-party QR service sees the
   address). Only two kinds are made: a home's own page, and "tel:" for a
   phone number — so this can't be used as a general QR generator. */
const qrcode = require('qrcode-generator');
function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount(), m = 4, size = n + m * 2;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += 'M' + (c + m) + ' ' + (r + m) + 'h1v1h-1z';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size + '" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="' + size + '" height="' + size + '" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
}
function sendQr(res, text) {
  res.set('Content-Type', 'image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(qrSvg(text));
}
app.get('/qr/tel.svg', (req, res) => {
  const n = String(req.query.n || '').replace(/[^\d+]/g, '');
  if (n.length < 5 || n.length > 16) return res.status(400).end();
  sendQr(res, 'tel:' + n);
});
app.get('/care-homes/:id/qr.svg', wrap(async (req, res) => {
  const home = await db.home(req.params.id);
  if (!home) return notFound(res);
  sendQr(res, res.locals.baseUrl + '/care-homes/' + home.id);
}));

// A one-page printable brochure for a home (print or save as PDF from the browser).
app.get('/care-homes/:id/brochure', wrap(async (req, res) => {
  const found = await db.home(req.params.id);
  if (!found) return notFound(res);
  const home = await withManager(found);
  const pageUrl = res.locals.baseUrl + '/care-homes/' + home.id;
  res.render('brochure', { home, pageUrl, qr: qrSvg(pageUrl) });
}));

app.get('/care-homes/:id', wrap(async (req, res) => {
  const home = await db.home(req.params.id);
  if (!home) return notFound(res);
  const extra = {};
  if (req.query.sent === 'visit') extra.visitSent = true;
  if (req.query.booked) {
    const booked = await bookedView(req, res, home, String(req.query.booked).slice(0, 60));
    if (booked) extra.booked = booked;
  }
  if (Object.keys(extra).length) res.set('X-Robots-Tag', 'noindex');
  res.render('home', await homeLocals(req, res, home, extra));
}));

// The visit as a calendar file (linked from the confirmation and its email).
app.get('/care-homes/:id/visit.ics', wrap(async (req, res) => {
  const home = await db.home(req.params.id);
  const id = String(req.query.b || '').slice(0, 60);
  const p = home && id ? await db.records.get('enquiry_progress', id) : null;
  if (!p || !p.online || !String(p.claimId || '').startsWith(home.id + '|') || !p.visitAt) return notFound(res);
  const [date, time] = String(p.visitAt).split('T');
  res.set('X-Robots-Tag', 'noindex');
  res.set('Content-Type', 'text/calendar; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="visit-' + home.id + '.ics"');
  res.send(visits.calendarFile(home, date, time.slice(0, 5), res.locals.SITE.name));
}));

/* The "you're booked in" panel, rebuilt from the booking record. The id in
   the address is the enquiry's random id, so it can't be guessed, and it
   stops working once the visit has passed. */
async function bookedView(req, res, home, enquiryId) {
  const p = await db.records.get('enquiry_progress', enquiryId);
  if (!p || !p.online || !p.claimId || !String(p.claimId).startsWith(home.id + '|') || !p.visitAt) return null;
  if (new Date(p.visitAt) < Date.now() - 864e5) return null; // the visit has been and gone
  const [date, time] = String(p.visitAt).split('T');
  const SITE = res.locals.SITE;
  const phoneHome = (home.details && home.details.phone) || SITE.phone;
  const directions = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(home.name + ', ' + content.homeAddress(home));
  const mgr = (await withManager(home)).details.managerName;
  return {
    when: visits.whenLabel(date, time), name: p.bookedName || '',
    ics: '/care-homes/' + encodeURIComponent(home.id) + '/visit.ics?b=' + encodeURIComponent(enquiryId),
    directions, phone: phoneHome, meetText: mgr ? 'You’ll be shown round by ' + mgr.split(/\s+/)[0] + '.' : '',
  };
}

/* The home manager comes from the staff directory: their current name, and
   their directory photo only if they agreed to it being shown publicly. */
async function withManager(home) {
  const d = home.details || {};
  if (!d.managerId) return home;
  const u = await db.records.get('users', d.managerId);
  return Object.assign({}, home, { details: Object.assign({}, d, {
    managerName: u ? u.name : '',
    managerPhoto: u && u.photoKey && u.photoConsent ? '/manager-photo/' + home.id : '',
  }) });
}

app.get('/manager-photo/:id', wrap(async (req, res) => {
  const home = await db.home(req.params.id);
  const id = home && home.details && home.details.managerId;
  const user = id && (await db.records.get('users', id));
  if (!user || !user.photoKey || !user.photoConsent) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=300');
  const url = await storage.downloadUrl(user.photoKey, 3600);
  if (url) return res.redirect(url);
  const local = storage.localPath(user.photoKey);
  if (!local) return res.status(404).end();
  res.sendFile(local);
}));

// "Meet the team" on a home's page: staff at that home that an admin has
// chosen to show, the manager first-named elsewhere so left out here.
async function homeTeam(home) {
  const users = await db.records.list('users');
  return users.filter((u) => u.showOnWebsite && u.status === 'active' && Array.isArray(u.homes) && u.homes.includes(home.id) && u.id !== (home.details || {}).managerId)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((u) => ({ name: u.name, title: u.title || '', photo: u.photoKey && u.photoConsent ? '/staff-photo/' + u.id : '',
      department: u.department || '', startYear: u.startYear || null, loveLine: u.loveLine || '' }));
}

/* Everything the Meet the team page (and its preview on the home page)
   needs. Until real staff at the home are switched on in the staff hub,
   the sample team from team-sample.js is used and marked as a template. */
const teamSample = require('./team-sample');
const deptKey = (d) => String(d || '').toLowerCase().replace(/ care$/, '').replace(/[^a-z]/g, '') || 'care';
async function teamData(home, SITE) {
  const d = home.details || {};
  const real = await homeTeam(home);
  const template = real.length === 0;
  const members = (template ? teamSample.team.map((m) => Object.assign({ photo: '' }, m)) : real)
    .map((m) => Object.assign({}, m, { deptKey: m.department ? deptKey(m.department) : '' }));
  const realManager = !!d.managerName;
  const mgrName = realManager ? d.managerName : teamSample.manager.name;
  const first = mgrName.split(/\s+/)[0];
  const manager = {
    name: mgrName, first,
    title: realManager ? 'Home Manager' : teamSample.manager.title,
    photo: realManager ? d.managerPhoto || '' : '',
    chips: realManager ? [] : teamSample.manager.chips,
    letter: (realManager && d.managerBio ? d.managerBio : teamSample.letter(home.name, first)).split(/\n\s*\n|\r?\n/).map((p) => p.trim()).filter(Boolean),
    exampleLetter: !(realManager && d.managerBio),
    example: !realManager,
  };
  const depts = [];
  members.forEach((m) => { if (m.department && !depts.some((x) => x.name === m.department)) depts.push({ name: m.department, key: m.deptKey, n: 0 }); });
  depts.forEach((x) => { x.n = members.filter((m) => m.department === x.name).length; });
  return {
    template, members, manager, depts,
    total: members.length + 1,
    nursing: (home.careTypes || []).includes('Nursing Care'),
    booking: !!visits.settingsFor(home).enabled,
    jobs: (await db.jobsForHome(home.id)).length,
    values: (content.textOf(SITE).teamValues || []),
    phone: d.phone || SITE.phone,
  };
}

// The old Meet the team chooser page was removed; send old links to Find a home.
app.get('/meet-the-team', (req, res) => res.redirect(301, '/care-homes'));

// Meet the team page switched off (views/team.ejs is kept): the home page shows the manager.
app.get('/care-homes/:id/team', (req, res) => res.redirect(301, '/care-homes/' + encodeURIComponent(req.params.id)));

async function homeLocals(req, res, home, extra) {
  home = await withManager(home);
  const SITE = res.locals.SITE;
  return Object.assign({
    title: home.name + ' care home, ' + home.town,
    description: `${home.name}: a ${home.beds ? home.beds + '-bed ' : ''}care home in ${home.town}${(home.careTypes || []).length ? ' offering ' + andList(home.careTypes.map((c) => lower(c).replace(/ care$/, ''))) + ' care' : ''}. Photos, CQC rating and visits.`,
    home,
    jobs: await db.jobsForHome(home.id),
    jsonLd: homeJsonLd(home, SITE, res.locals.baseUrl),
    homeTeam: await homeTeam(home),
    team: await teamData(home, SITE),
    visitSent: false,
    visitForm: {},
    visitError: null,
    slots: await visits.openSlots(home),
    booked: null,
    bookForm: {},
    bookError: null,
  }, extra || {});
}

// Book a visit to a specific home
const VISIT_TIMES = ['Any time', 'Morning', 'Afternoon', 'Evening (after 5pm)', 'Weekend'];
app.post('/care-homes/:id/visit', wrap(async (req, res) => {
  const home = await db.home(req.params.id);
  if (!home) return notFound(res);
  const f = req.body || {};
  const name = (f.name || '').trim();
  const phone = (f.phone || '').trim();
  const email = (f.email || '').trim();
  const guard = await formCheck(req, res, 'visit', f);
  if (guard === 'bot') return res.redirect(303, '/care-homes/' + home.id + '?sent=visit#visit');
  if (guard) return res.status(400).render('home', await homeLocals(req, res, home, { visitForm: f, visitError: guard }));
  const today = visits.ukStamp().slice(0, 10);
  const yearOn = new Date(Date.parse(today) + 366 * 864e5).toISOString().slice(0, 10);
  const visitError = !name || (!phone && !email) ? 'Please give us your name and a phone number or email so we can confirm your visit.'
    : email && !isEmail(email) ? 'That email address doesn’t look right.'
    : phone && !isPhone(phone) ? 'That phone number doesn’t look right.'
    : f.date && (!/^\d{4}-\d{2}-\d{2}$/.test(f.date) || f.date < today || f.date > yearOn) ? 'Please choose a day from today onwards.'
    : '';
  if (visitError) return res.status(400).render('home', await homeLocals(req, res, home, { visitForm: f, visitError }));
  const time = VISIT_TIMES.includes(f.time) ? f.time : 'Any time';
  const day = f.date ? visits.dayLabel(f.date) : '';
  const when = [day, time === 'Any time' && day ? '' : time].filter(Boolean).join(', ') || 'Any time';
  await db.addMessage({
    kind: 'visit',
    name,
    email,
    phone,
    subject: 'Visit request — ' + home.name,
    bestTime: when,
    home: home.name,
    message:
      `Would like to visit ${home.name}. Preferred: ${when}.` +
      (f.careType ? ` Care needed: ${f.careType}.` : '') +
      (f.notes ? ` Notes: ${String(f.notes).slice(0, 2000)}` : ''),
  });
  alert(req, res, 'Visit request — ' + home.name, [['Name', name], ['Phone', phone], ['Email', email], ['Preferred', when], ['Care needed', f.careType], ['Notes', f.notes ? 'Written in the form — read it in the staff hub' : '']], email, null, null, home);
  res.redirect(303, '/care-homes/' + home.id + '?sent=visit#visit');
}));

// Book a visit instantly: the family picks a free slot and it's confirmed.
app.post('/care-homes/:id/book', wrap(async (req, res) => {
  const home = await db.home(req.params.id);
  if (!home) return notFound(res);
  const f = req.body || {};
  const name = String(f.name || '').trim().slice(0, 120);
  const phone = String(f.phone || '').trim().slice(0, 40);
  const email = String(f.email || '').trim().slice(0, 200);
  const [date, time] = String(f.slot || '').split('|');
  const again = (msg) => homeLocals(req, res, home, { bookForm: f, bookError: msg }).then((l) => res.render('home', l));

  const guard = await formCheck(req, res, 'book', f);
  if (guard === 'bot') return res.redirect(303, '/care-homes/' + home.id + '#visit');
  if (guard) return again(guard);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !/^\d{2}:\d{2}$/.test(time || '')) return again('Pick a day and a time for your visit.');
  if (!name || (!phone && !email)) return again('Please give us your name and a phone number or email, so we can reach you if anything changes.');
  if (email && !isEmail(email)) return again('That email address doesn’t look right.');
  if (!isPhone(phone) && phone) return again('That phone number doesn’t look right.');
  // Limits on online bookings, so nobody can fill a home's diary or use the
  // confirmation email to message strangers.
  if (email && await overLimit('book-email:' + email.toLowerCase(), 2, 24 * 60 * 60 * 1000)) return again('There are already visits booked with that email address. To book another, please call us on ' + ((home.details && home.details.phone) || res.locals.SITE.phone) + '.');
  if (await overLimit('book-home:' + home.id + ':' + visits.ukStamp().slice(0, 10), 25, 24 * 60 * 60 * 1000)) return again('Online booking for ' + home.name + ' is busy today. Please call us on ' + ((home.details && home.details.phone) || res.locals.SITE.phone) + ' to arrange your visit.');
  if (!(await visits.isOffered(home, date, time))) return again('Sorry — that time has just been taken. Please pick another.');
  const claimId = await visits.claim(home, date, time, { name });
  if (!claimId) return again('Sorry — that time has just been taken. Please pick another.');

  const when = visits.whenLabel(date, time);
  const msg = await db.addMessage({
    kind: 'visit', name, email, phone,
    subject: 'Visit booked online — ' + home.name,
    bestTime: when,
    home: home.name,
    message: `Booked a visit to ${home.name} on ${when}.` +
      (f.careType ? ` Care needed: ${String(f.careType).slice(0, 60)}.` : '') +
      (f.notes ? ` Notes: ${String(f.notes).slice(0, 2000)}` : ''),
  });
  await db.records.put('visit_slots', claimId, { homeId: home.id, date, time, name, enquiryId: msg.id });
  await db.records.put('enquiry_progress', msg.id, {
    stage: 'Visit booked', visitAt: date + 'T' + time, claimId, online: true, bookedName: name,
    note: 'Booked online by the family for ' + when + '.',
    updatedAt: new Date().toISOString(), updatedBy: 'Family (online)',
  });

  // Emails (only if email is set up): the family, and staff who cover this home.
  const SITE = res.locals.SITE;
  const phoneHome = (home.details && home.details.phone) || SITE.phone;
  const directions = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(home.name + ', ' + content.homeAddress(home));
  // "You'll be shown round by …" only when the home has a real manager set.
  const mgr = (await withManager(home)).details.managerName;
  const meetText = mgr ? 'You’ll be shown round by ' + mgr.split(/\s+/)[0] + '.' : '';
  if (email) {
    mailer.send({
      to: email,
      subject: 'Your visit to ' + home.name + ' — ' + when,
      heading: 'Your visit is booked',
      replyTo: (home.details && home.details.email) || SITE.email,
      lines: ['Hi ' + name.split(' ')[0] + ',', 'You’re booked to visit ' + home.name + ', ' + content.homeAddress(home) + ' on ' + when + '.', 'If you need to change the time, call us on ' + phoneHome + '.', 'Add it to your calendar: ' + res.locals.baseUrl + '/care-homes/' + encodeURIComponent(home.id) + '/visit.ics?b=' + encodeURIComponent(msg.id)],
      button: { label: 'Get directions', url: directions },
      ...(meetText ? { link: { text: meetText, label: 'About ' + mgr.split(/\s+/)[0], url: res.locals.baseUrl + '/care-homes/' + home.id + '#manager' } } : {}),
    }).catch(() => {});
  }
  alert(req, res, 'Visit booked online — ' + home.name + ', ' + when, [['Name', name], ['Phone', phone], ['Email', email], ['Care needed', f.careType], ['Notes', f.notes ? 'Written in the form — read it in the staff hub' : '']], email, '/admin/enquiries?tab=progress', null, home);
  if (mailer.configured()) {
    const hubAuth = require('./hub/auth'), access = require('./hub/access');
    const staff = (await hubAuth.allUsers()).filter((u) => u.status === 'active' && u.email && access.can(u, 'enquiries', 'view') && access.covers(u, home.id));
    mailer.sendMany(staff.map((u) => u.email), {
      subject: 'New visit booked: ' + name + ' — ' + when,
      heading: 'New visit booked online',
      lines: [name + ' has booked to visit ' + home.name + ' on ' + when + '.', [phone, email].filter(Boolean).join(' · ')],
      button: { label: 'Open enquiries', url: siteUrl(req) + '/admin/enquiries?tab=progress' },
    }).catch(() => {});
  }

  // Show the confirmation on its own address, so a refresh doesn't book again.
  res.redirect(303, '/care-homes/' + home.id + '?booked=' + encodeURIComponent(msg.id) + '#visit');
}));

// Careers (filterable jobs board)
app.get('/careers', wrap(async (req, res) => {
  const q = (req.query.q || '').toString().trim().toLowerCase();
  const service = (req.query.service || '').toString();
  const location = (req.query.location || '').toString();

  const allOpen = await db.openJobs();
  let jobs = allOpen;
  if (q) {
    jobs = jobs.filter(
      (j) =>
        j.title.toLowerCase().includes(q) ||
        j.summary.toLowerCase().includes(q) ||
        (j.service || '').toLowerCase().includes(q)
    );
  }
  if (service) jobs = jobs.filter((j) => j.service === service);
  if (location) jobs = jobs.filter((j) => j.location === location);

  const services = [...new Set(allOpen.map((j) => j.service).filter(Boolean))].sort();

  res.render('careers', {
    title: 'Careers',
    description: 'Care jobs at Venza Care UK homes' + (res.locals.placeText ? ' in ' + res.locals.placeText : '') + ' — carers, nurses, chefs and managers. See open roles and apply online.',
    jobs,
    services,
    locations: await db.jobLocations(),
    anyOpen: allOpen.length > 0,
    openCount: allOpen.length,
    // The homes' own photos, for the top of the page.
    homePhotos: (await db.homes()).filter((h) => h.photo).slice(0, 4).map((h) => ({ name: h.name, town: h.town, photo: h.photo })),
    q: req.query.q || '',
    service,
    location,
  });
}));

// Careers contact — questions for the recruitment team, and "register your interest"
app.get('/careers/contact', wrap(async (req, res) => {
  res.render('careers-contact', {
    title: 'Contact our recruitment team',
    description: 'Questions about working at Venza Care UK, or no suitable vacancy right now? Contact our recruitment team or register your interest.',
    homes: await db.homes(),
    form: { topic: req.query.topic === 'interest' ? 'Register my interest' : '' },
    sent: req.query.sent === '1', error: null,
  });
}));

app.post('/careers/contact', wrap(async (req, res) => {
  const f = req.body || {};
  const homes = await db.homes();
  const guard = await formCheck(req, res, 'careers', f);
  if (guard === 'bot') return res.redirect(303, '/careers/contact?sent=1');
  if (guard) return res.status(400).render('careers-contact', { title: 'Contact our recruitment team', homes, form: f, sent: false, error: guard });
  const name = (f.name || '').trim();
  const email = (f.email || '').trim();
  const message = (f.message || '').trim();
  const missing = [];
  if (!name) missing.push('your name');
  if (!isEmail(email)) missing.push(email ? 'a valid email address' : 'your email address');
  if (f.phone && !isPhone(f.phone)) missing.push('a valid phone number (or leave it blank)');
  if (!message) missing.push('a short message');
  if (missing.length) {
    return res.status(400).render('careers-contact', {
      title: 'Contact our recruitment team', homes, form: f, sent: false,
      error: missingText(missing),
    });
  }
  f.home = (homes.find((h) => h.name === f.home) || {}).name || '';
  f.topic = CAREERS_TOPICS.includes(f.topic) ? f.topic : 'General question';
  await db.addMessage({
    kind: 'enquiry',
    name,
    email,
    phone: (f.phone || '').trim(),
    subject: 'Careers: ' + (f.topic || 'General question'),
    home: f.home || '',
    message: (f.role ? `Role of interest: ${String(f.role).slice(0, 120)}. ` : '') + message.slice(0, 4000),
  });
  alert(req, res, 'Careers question: ' + (f.topic || 'General question'), [['Name', name], ['Email', email], ['Phone', f.phone], ['Role', f.role], ['Home', f.home], ['Message', message]], email, '/admin/applications', res.locals.SITE.hrEmail);
  res.redirect(303, '/careers/contact?sent=1');
}));

// Single job + application form
app.get('/careers/:id', wrap(async (req, res) => {
  const job = await db.job(req.params.id);
  if (!job || job.status !== 'open') return notFound(res);
  res.render('job', {
    title: job.title,
    description: `${job.title} — ${job.location}, ${job.employmentType}${job.salary ? ', ' + job.salary : ''}. ${job.summary}`,
    jsonLd: jobJsonLd(job, res.locals.SITE, await db.home(job.homeId)),
    job, form: {}, error: null,
  });
}));

// Submit application
// The CV upload, with a too-large file reported on the form rather than
// as a bare error page.
function cvUpload(req, res, next) {
  upload.single('cv')(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') { req.fileTooBig = true; return next(); }
    next(err);
  });
}

app.post('/careers/:id/apply', cvUpload, wrap(async (req, res) => {
  const job = await db.job(req.params.id);
  if (!job || job.status !== 'open') return notFound(res);

  // The CV upload reads the form itself, so it's tidied here rather than by the
  // shared public-form step.
  req.body = cleanPublicBody(req.body);
  const { name, email, phone, rightToWork, message } = req.body;
  const again = (error) => res.status(400).render('job', { title: job.title, job, form: req.body, error });
  const guard = await formCheck(req, res, 'apply', req.body);
  if (guard === 'bot') return appliedRedirect(res, job);
  if (guard) return again(guard);
  if (req.fileTooBig) return again('Your CV is larger than ' + CV_MAX_MB + ' MB. Please attach a smaller file (saving it as a PDF usually helps), or send your application without it.');
  if (req.fileRejected) return again('We can’t accept that type of file for a CV. Please attach a PDF, Word (.doc or .docx), RTF, ODT or text file.');
  const missing = [];
  if (!name) missing.push('your name');
  if (!isEmail(email)) missing.push(email ? 'a valid email address' : 'your email address');
  if (phone && !isPhone(phone)) missing.push('a valid phone number (or leave it blank)');
  if (missing.length) return again(missingText(missing));

  const cv = await storage.saveCv(req.file);

  await db.addApplication({
    jobId: job.id,
    jobTitle: job.title,
    name,
    email,
    phone,
    rightToWork,
    message,
    cvFilename: cv.filename,
    cvPath: cv.key,
  });
  alert(req, res, 'New application: ' + job.title, [['Name', name], ['Email', email], ['Phone', phone], ['Right to work', rightToWork], ['CV', cv.filename ? 'Uploaded — open it in the staff hub' : 'None'], ['Message', message]], email, '/admin/applications?job=' + encodeURIComponent(job.id), res.locals.SITE.hrEmail);

  appliedRedirect(res, job);
}));

// Confirmation on its own address, so a refresh doesn't send the application
// again. Only someone who has just applied sees it; anyone else goes to the job.
function appliedRedirect(res, job) {
  res.cookie('vc_applied', job.id, { httpOnly: true, sameSite: 'lax', secure: IS_PROD, maxAge: 30 * 60 * 1000, path: '/careers' });
  res.redirect(303, '/careers/' + encodeURIComponent(job.id) + '/applied');
}
app.get('/careers/:id/applied', wrap(async (req, res) => {
  const job = await db.job(req.params.id);
  if (!job) return notFound(res);
  const m = String(req.headers.cookie || '').match(/(?:^|;\s*)vc_applied=([^;]+)/);
  if (!m || decodeURIComponent(m[1]) !== job.id) return res.redirect('/careers/' + encodeURIComponent(job.id));
  res.set('X-Robots-Tag', 'noindex');
  res.render('apply-success', { title: 'Application received', job });
}));

// Contact
async function contactLocals(extra) {
  return Object.assign(
    { title: 'Contact us', description: 'Contact Venza Care UK: call us, send a message or ask for a callback about care at any of our homes.', sent: false, form: {}, callbackSent: false, cbForm: {}, error: '', errorFields: [], cbError: '', homes: await db.homes() },
    extra
  );
}

app.get('/contact', wrap(async (req, res) => {
  // "Enquire" from a home or the compare page starts the message for them.
  const about = (await db.homes()).find((h) => h.name === String(req.query.home || ''));
  const done = { sent: req.query.sent === 'message', callbackSent: req.query.sent === 'callback' };
  res.render('contact', await contactLocals(Object.assign(done, about ? { form: { home: about.name, message: 'I’d like to find out more about ' + about.name + '.' } } : {})));
}));

/* ---------- Public form protection ----------
   Every public form carries a signed token (it must come from our page, and
   not be sent within 3 seconds of the page opening) and a hidden field bots
   fill in. Submissions are also counted in the database, so limits hold on
   every server. Counts are keyed by a one-way fingerprint, never an address. */
async function overLimit(key, max, windowMs) {
  const id = 'rl-' + formguard.fingerprint(key);
  const now = Date.now();
  let rec = null;
  try { rec = await db.records.get('rate_limits', id); } catch (e) { /* treat as empty */ }
  const next = !rec || now - rec.first > windowMs ? { count: 1, first: now } : { count: rec.count + 1, first: rec.first };
  try { await db.records.put('rate_limits', id, next); } catch (e) { /* fall back to memory below */ }
  return next.count > max || !formguard.allow(key, max * 2, windowMs);
}
// Returns '' when the form can go ahead, 'bot' for a quiet fake "thanks",
// or a message to show the person.
async function formCheck(req, res, kind, f) {
  if (f.website) return 'bot';
  const guard = formguard.check(req, f._form);
  if (guard === 'too-fast') return 'That was sent a little too quickly for us to be sure it came from a person. Please wait a few seconds and press Send again.';
  if (guard === 'expired') return 'This page was open for a long time, so for security we couldn’t send it. Please check the details and send again.';
  if (guard) return 'We couldn’t check this form came from our website — this can happen if cookies are blocked. Please try again, or call us on ' + res.locals.SITE.phone + '.';
  if (await overLimit(kind + ':' + formguard.ipKey(req), 8, 60 * 60 * 1000)) return 'We’ve had several messages from here in the last hour. Please call us on ' + res.locals.SITE.phone + ' instead.';
  return '';
}

const CAREERS_TOPICS = ['General question', 'Register my interest', 'A job I applied for', 'Training & qualifications', 'Visa sponsorship'];
const CONTACT_SUBJECTS = ['General enquiry', 'Arranging care', 'Arrange a visit', 'Careers'];
const CALL_TIMES = ['Any time', 'Morning (8am–12pm)', 'Afternoon (12–5pm)', 'Evening (5–8pm)'];
// "Please add your name and a valid email address."
function missingText(list) {
  return 'Please add ' + (list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1] : list[0]) + '.';
}

app.post('/contact', wrap(async (req, res) => {
  const f = req.body;
  const subject = CONTACT_SUBJECTS.includes(f.subject) ? f.subject : 'General enquiry';
  const guard = await formCheck(req, res, 'contact', f);
  if (guard === 'bot') return res.redirect(303, '/contact?sent=message#message-sent');
  if (guard) return res.status(400).render('contact', await contactLocals({ form: Object.assign({}, f, { subject }), error: guard }));
  const missing = [];
  if (!f.name) missing.push('your name');
  if (!isEmail(f.email)) missing.push(f.email ? 'a valid email address' : 'your email address');
  if (f.phone && !isPhone(f.phone)) missing.push('a valid phone number (or leave it blank)');
  if (!f.message) missing.push('a message');
  if (missing.length) {
    res.status(400);
    return res.render('contact', await contactLocals({ form: Object.assign({}, f, { subject }), error: missingText(missing), errorFields: missing }));
  }
  // Only a real home's name is kept, so the enquiry reaches that home's staff.
  const home = (await db.homes()).find((h) => h.name === f.home);
  await db.addMessage({ name: f.name, email: f.email, phone: f.phone, subject, message: f.message, home: home ? home.name : '' });
  alert(req, res, 'New enquiry: ' + subject + (home ? ' — ' + home.name : ''), [['Name', f.name], ['Email', f.email], ['Phone', f.phone], ['Home', home ? home.name : 'Not chosen'], ['Message', 'Written in the form — read it in the staff hub']], f.email,
    subject === 'Careers' ? '/admin/enquiries' : null, subject === 'Careers' ? res.locals.SITE.hrEmail : null, subject === 'Careers' ? null : home);
  res.redirect(303, '/contact?sent=message#message-sent');
}));

// Request a callback
app.post('/callback', wrap(async (req, res) => {
  const f = req.body;
  const time = CALL_TIMES.includes(f.time) ? f.time : 'Any time';
  const homeRec = (await db.homes()).find((h) => h.name === f.home);
  const home = homeRec ? homeRec.name : '';
  const guard = await formCheck(req, res, 'callback', f);
  if (guard === 'bot') return res.redirect(303, '/contact?sent=callback#callback-sent');
  if (guard) return res.status(400).render('contact', await contactLocals({ cbForm: { name: f.name, phone: f.phone, time, home }, cbError: guard }));
  const missing = [];
  if (!f.name) missing.push('your name');
  if (!isPhone(f.phone)) missing.push(f.phone ? 'a valid phone number' : 'your phone number');
  if (missing.length) {
    res.status(400);
    return res.render('contact', await contactLocals({ cbForm: { name: f.name, phone: f.phone, time, home }, cbError: missingText(missing) }));
  }
  await db.addMessage({
    kind: 'callback',
    name: f.name,
    phone: f.phone,
    subject: 'Callback request',
    bestTime: time,
    home,
    message: `Please call me back. Best time: ${time}.` + (home ? ` Home of interest: ${home}.` : ''),
  });
  alert(req, res, 'Callback request: ' + f.name, [['Name', f.name], ['Phone', f.phone], ['Best time', time], ['Home', home || 'Not chosen']], null, null, null, homeRec);
  res.redirect(303, '/contact?sent=callback#callback-sent');
}));

/* For professionals: discharge teams, social workers, CHC teams and case
   managers referring someone in. Referrals land in the enquiries list as a
   message with the subject "Professional referral", so no new table is
   needed. Only initials and age are asked for — no names or NHS numbers. */
/* ---------- Professional referrals ----------
   Kept in the staff hub (hub record collection "referrals", nothing to
   migrate), with only a short "you have a new referral" email to
   REFERRAL_EMAIL. Nothing about the person is emailed or logged. */
const referrals = require('./referrals');

async function professionalsLocals(req, res, extra) {
  const homes = await db.homes();
  const specialisms = [...new Set(homes.flatMap((h) => h.specialisms || []))].sort();
  return Object.assign({
    title: 'For professionals',
    description: 'Refer someone to a Venza Care UK home. For hospital discharge teams, social workers, CHC teams and case managers.',
    homes, specialisms, R: referrals.OPTIONS,
    sent: null, error: null, errors: {}, form: {},
    formToken: formguard.issue(req, res),
  }, extra || {});
}

app.get('/professionals', wrap(async (req, res) => {
  const ref = /^REF-[A-Z0-9]{6}$/.test(String(req.query.sent || '')) ? String(req.query.sent) : '';
  res.render('professionals', await professionalsLocals(req, res, ref ? { sent: { ref, duplicate: req.query.dup === '1' } } : {}));
}));

app.post('/professionals/refer', wrap(async (req, res) => {
  const f = req.body || {};
  const locals = await professionalsLocals(req, res);
  const again = (extra) => { res.status(extra.status || 400); return res.render('professionals', Object.assign(locals, extra)); };

  // Bots: a filled-in hidden field gets a quiet "thanks" with nothing stored.
  if (f.website) return res.redirect(303, '/professionals?sent=1#refer');
  const guard = formguard.check(req, f._form);
  if (guard) {
    return again({ form: referrals.clean(f, locals, res.locals.SITE).form, error: guard === 'expired'
      ? 'This page was open for a long time, so for security we couldn’t send it. Please check the details and press Send again.'
      : guard === 'too-fast'
        ? 'That was sent a little too quickly for us to be sure it came from a person. Please wait a few seconds and press Send again.'
        : 'We couldn’t check this form came from our website — this can happen if cookies are blocked. Please press Send again, or call us on ' + res.locals.SITE.phone + '.' });
  }
  const ip = formguard.ipKey(req);
  if (!formguard.allow('ref:' + ip, 20, 60 * 60 * 1000) || (await referrals.recentFrom(ip, 60 * 60 * 1000)) >= 5) {
    return again({ status: 429, form: referrals.clean(f, locals, res.locals.SITE).form, error: 'We’ve had several referrals from here in the last hour. Please call us instead, or try again later.' });
  }

  const { form, errors } = referrals.clean(f, locals, res.locals.SITE);
  if (Object.keys(errors).length) {
    return again({ form, errors, error: 'Please correct the ' + (Object.keys(errors).length === 1 ? 'highlighted field' : Object.keys(errors).length + ' highlighted fields') + ' below.' });
  }

  let saved;
  try {
    saved = await referrals.save(form, { ip, homes: locals.homes });
  } catch (err) {
    console.error('[referral] could not be saved:', err.message); // no form content in logs
    return again({ status: 500, form, error: 'Sorry, something went wrong and your referral wasn’t sent. Please try again, or call us on ' + res.locals.SITE.phone + '.' });
  }
  if (!saved.duplicate) referrals.notify(saved.record, siteUrl(req));
  // Post/redirect/get, so refreshing the page can't send it twice.
  res.redirect(303, '/professionals?sent=' + encodeURIComponent(saved.record.ref) + (saved.duplicate ? '&dup=1' : '') + '#referDone');
}));

/* Google for Jobs listing for a vacancy. Salary is only included when it can
   be read as numbers, so nothing misleading is published. */
// "£12.50 – £13.20 an hour" → {min, max, unit}; "£25,000 plus £2,000 bonus" →
// just 25,000 (anything after plus/bonus/+ is extra pay, not the range).
function salaryRange(text) {
  const t = String(text || '').replace(/,/g, '').split(/\bplus\b|\bbonus\b|\+|\bwith\b|\binc(?:luding)?\b|\bOTE\b/i)[0];
  const num = (m, k) => parseFloat(m) * (k ? 1000 : 1);
  const range = t.match(/£?\s*(\d+(?:\.\d+)?)\s*(k)?\s*(?:-|–|—|to)\s*£?\s*(\d+(?:\.\d+)?)\s*(k)?/i);
  let min, max;
  if (range) { min = num(range[1], range[2]); max = num(range[3], range[4] || range[2]); }
  else {
    const one = t.match(/£?\s*(\d+(?:\.\d+)?)\s*(k)?/i);
    if (!one) return null;
    min = max = num(one[1], one[2]);
  }
  if (!(min > 0) || !(max >= min)) return null;
  const unit = /hour|\bph\b|p\/h|hourly/i.test(text) ? 'HOUR' : /week/i.test(text) ? 'WEEK' : /month/i.test(text) ? 'MONTH' : /day|shift/i.test(text) ? 'DAY' : 'YEAR';
  return { min, max, unit };
}
function jobJsonLd(job, SITE, home) {
  const day = (v) => { const d = v ? new Date(v) : null; return d && !isNaN(d) ? d.toISOString().slice(0, 10) : ''; };
  const data = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: job.title,
    description: [job.description, ...(job.responsibilities || []), ...(job.requirements || [])].join('\n'),
    employmentType: /part/i.test(job.employmentType) ? 'PART_TIME' : /full/i.test(job.employmentType) ? 'FULL_TIME' : 'OTHER',
    hiringOrganization: { '@type': 'Organization', name: SITE.name },
    jobLocation: {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        addressLocality: home ? home.town : job.location,
        postalCode: home ? home.postcode : undefined,
        addressCountry: 'GB',
      },
    },
  };
  // The real posting date only — never "today", which made old jobs look new.
  const posted = day(job.postedAt) || day(job.updatedAt);
  if (posted) data.datePosted = posted;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(job.closingDate || ''))) data.validThrough = job.closingDate + 'T23:59:59';
  const pay = salaryRange(job.salary);
  if (pay) {
    data.baseSalary = {
      '@type': 'MonetaryAmount',
      currency: 'GBP',
      value: pay.min === pay.max
        ? { '@type': 'QuantitativeValue', value: pay.min, unitText: pay.unit }
        : { '@type': 'QuantitativeValue', minValue: pay.min, maxValue: pay.max, unitText: pay.unit },
    };
  }
  return data;
}

// Friendly addresses for the staff hub
app.get(['/staff', '/hub'], (req, res) => res.redirect('/admin'));

/* ---------- SEO plumbing ---------- */
app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(
    'User-agent: *\nDisallow: /admin\nDisallow: /api/\n\nSitemap: ' + siteUrl(req) + '/sitemap.xml\n'
  );
});

app.get('/sitemap.xml', wrap(async (req, res) => {
  const base = siteUrl(req);
  // [path, last changed] — a date only where we actually know it.
  const day = (v) => { const d = v ? new Date(v) : null; return d && !isNaN(d) ? d.toISOString().slice(0, 10) : ''; };
  const legal = day(new Date(LEGAL_UPDATED + ' 12:00 UTC'));
  const entries = ['/', '/about-us', '/our-care', '/help-and-advice', ...(res.locals.hasTeam ? ['/our-team'] : []), '/care-homes', '/compare', '/cqc-ratings', '/faqs', '/professionals', '/careers', '/careers/contact', '/contact']
    .map((p) => [p, '']).concat([['/privacy', legal], ['/cookies', legal], ['/accessibility', legal]]);
  (await db.homes()).forEach((h) => entries.push(['/care-homes/' + h.id, day(h.updatedAt)]));
  (await db.openJobs()).forEach((j) => entries.push(['/careers/' + j.id, day(j.updatedAt) || day(j.postedAt)]));
  const esc = (u) => u.replace(/&/g, '&amp;');
  res.type('application/xml').send(
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      entries.map(([p, d]) => '  <url><loc>' + esc(base + p) + '</loc>' + (d ? '<lastmod>' + d + '</lastmod>' : '') + '</url>').join('\n') +
      '\n</urlset>\n'
  );
}));

// Is the database connected? Plain-English answers, no secrets.
// Public answer: just OK (200) or a problem (503), for uptime monitors.
// The setup details are only shown to someone signed in to the staff hub
// with access to all homes.
app.get('/api/health', wrap(async (req, res) => {
  const h = await db.health();
  const siteProblem = siteUrlProblem();
  if (siteProblem) h.problems.push(siteProblem);
  res.set('Cache-Control', 'no-store');
  let me = null;
  if (!HUB_SEALED) { try { me = await require('./hub/auth').currentUser(req, SESSION_SECRET); } catch (e) { me = null; } }
  if (!me || me.homes !== 'all') return res.status(h.ok ? 200 : 503).type('text/plain').send(h.ok ? 'OK' : 'Not OK');
  res.status(h.ok ? 200 : 503).json({
    ok: h.ok,
    database: h.backend === 'postgres' ? 'Supabase / Postgres' : 'local file (not persistent)',
    deployment: DEPLOY_ENV,
    linksUse: siteUrl(req) + (configuredSiteUrl() && !siteUrlProblem() ? '' : ' (the address this page was opened on — set SITE_URL to your main address)'),
    openedOn: req.get('host'),
    adminSignIn: HUB_SEALED ? 'disabled — SESSION_SECRET not set on this deployment' : 'enabled',
    emergencyLogin: ADMIN_PASS ? 'set' : 'not set (ADMIN_PASS)',
    email: require('./mailer').configured() ? 'set up' : 'not set up — invite and reset links are shown on screen instead',
    problems: h.problems,
  });
}));

// Legal / policy pages
const LEGAL_UPDATED = '23 December 2026'; // change when the privacy, cookie or accessibility wording changes
const RETENTION_DAYS = process.env.RETENTION_DAYS === undefined ? 365 : parseInt(process.env.RETENTION_DAYS, 10) || 0;
app.get('/privacy', (req, res) => {
  res.render('privacy', { title: 'Privacy policy', description: 'How Venza Care UK collects, uses and protects personal information, how long we keep it, and your rights.', updated: LEGAL_UPDATED, retentionDays: RETENTION_DAYS, enquiryDays: db.enquiryRetentionDays() });
});
app.get('/cookies', (req, res) => {
  res.render('cookies', { title: 'Cookie policy', description: 'The few cookies and on-device settings the Venza Care UK website uses. No advertising or tracking cookies.', updated: LEGAL_UPDATED });
});
app.get('/accessibility', (req, res) => {
  res.render('accessibility', { title: 'Accessibility statement', description: 'How accessible the Venza Care UK website is, and how to ask for information in another format.', updated: LEGAL_UPDATED });
});

/* =============================================================
   AI ASSISTANT  (grounded in everything registered on the site)
   ============================================================= */

const CHAT_MODEL = process.env.CHAT_MODEL || 'claude-opus-4-8';
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';

// Compile a knowledge base from the site's own data (homes, jobs, care, contact)
async function buildKnowledge() {
  const S = await db.settings();
  const lines = [];
  lines.push(`# ${S.name} — website information`);
  lines.push(`Phone: ${S.phone} | Email: ${S.email} | Head office: ${S.address}`);
  lines.push(`Regions served: ${S.regions.join(', ')}.` + (S.phoneHours ? ` Phone lines open ${S.phoneHours}.` : ''));

  lines.push(`\n## Types of care we provide`);
  lines.push(`- Residential care: help with everyday things (washing, dressing, meals, medication) in a comfortable home, keeping independence.`);
  lines.push(`- Nursing care: 24-hour care from registered nurses for ongoing medical needs and long-term conditions.`);
  lines.push(`- Dementia care: specialist teams in calm, familiar surroundings for people living with dementia.`);
  lines.push(`- Respite & short stays: flexible short-term and convalescent care.`);
  lines.push(`- End-of-life care: gentle, dignified palliative care working with GPs and family.`);

  lines.push(`\n## Our care homes`);
  (await db.homes()).forEach((h) => {
    const cqc = 'CQC rating: ' + content.cqcLabel(h);
    const d = h.details || {};
    const avail = { available: 'rooms available now', limited: 'limited availability', waitlist: 'waiting list' }[d.availability];
    lines.push(
      `- ${h.name} (${h.town}, ${h.postcode}, ${h.region}): ${h.beds} beds, ${cqc}. ` +
        (avail ? `Availability: ${avail}${d.availabilityNote ? ' — ' + d.availabilityNote : ''}. ` : '') +
        (d.managerName ? `Home manager: ${d.managerName}. ` : '') +
        `Page: /care-homes/${h.id} — families can arrange a visit there` + (visits.settingsFor(h).enabled ? ', or book one online by picking a free time. ' : ' by calling or sending the form. ') +
        `Care types: ${h.careTypes.join(', ')}. ` +
        (h.specialisms && h.specialisms.length ? `Specialist care: ${h.specialisms.join(', ')}. ` : '') +
        h.blurb
    );
  });

  const jobs = await db.openJobs();
  lines.push(`\n## Current job vacancies (${jobs.length} open)`);
  if (jobs.length) {
    jobs.forEach((j) => {
      lines.push(
        `- ${j.title} — ${j.service}, ${j.location}, ${j.employmentType}` +
          (j.salary ? `, ${j.salary}` : '') + `. ${j.summary} Apply online at /careers/${j.id}.`
      );
    });
  } else {
    lines.push(`- No open vacancies right now; candidates can register interest via the contact page.`);
  }

  lines.push(`\n## How to get in touch / next steps`);
  lines.push(`- Find a home and filter by region/care type at /care-homes.`);
  lines.push(`- Fees: not published on the website — ask people to call ${S.phone}. CQC ratings: /cqc-ratings. Common questions: /faqs.`);
  lines.push(`- Arrange a visit or send an enquiry at /contact, or call ${S.phone}.`);
  lines.push(`- Browse and apply for jobs at /careers.`);
  return lines.join('\n');
}

// Limits, so the paid assistant can't be run up by scripts: only from our own
// pages, a short history, and a cap per visitor and per day for the whole site.
const CHAT_PER_HOUR = 20, CHAT_PER_DAY_SITE = 1500;
app.post('/api/chat', async (req, res) => {
  try {
    const SITE = await db.settings();
    if (!ANTHROPIC_API_KEY) return res.status(404).json({ error: 'Not available.' });
    const site = req.get('sec-fetch-site'), origin = req.get('origin');
    const sameSite = site ? site === 'same-origin' : (!origin || origin === siteUrl(req) || origin === (req.protocol + '://' + req.get('host')));
    if (!sameSite) return res.status(403).json({ error: 'Not allowed.' });
    const busy = `Sorry, the assistant is busy just now. Please call us on ${SITE.phone} or use the contact page.`;
    if (await overLimit('chat:' + formguard.ipKey(req), CHAT_PER_HOUR, 60 * 60 * 1000)) return res.status(429).json({ reply: busy });
    if (await overLimit('chat-site:' + visits.ukStamp().slice(0, 10), CHAT_PER_DAY_SITE, 24 * 60 * 60 * 1000)) return res.status(429).json({ reply: busy });

    const incoming = Array.isArray(req.body && req.body.messages) ? req.body.messages : [];
    // sanitise to {role, content} text turns, cap history length
    const history = incoming
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content.slice(0, 1000) }));

    if (!history.length || history[history.length - 1].role !== 'user') {
      return res.status(400).json({ error: 'Please include a user message.' });
    }

    const system =
      `You are the friendly online assistant for ${SITE.name}, a UK care-home group. ` +
      `Answer questions ONLY using the information below, which is everything published on this website. ` +
      `If the answer isn't in this information, say you don't have that detail and invite the person to call ${SITE.phone} or use the contact page — do not guess or invent homes, prices, names or facts. ` +
      `Be warm, concise and reassuring (families researching care are often anxious). Use British English. ` +
      `When relevant, point people to the right page (e.g. /care-homes, /careers, /contact).\n\n` +
      (await buildKnowledge());

    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: CHAT_MODEL,
        max_tokens: 600,
        system,
        messages: history,
      }),
    });

    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      console.error('Anthropic API error', r.status, detail);
      return res.status(502).json({
        error: 'The assistant is unavailable right now. Please try again, or call us.',
      });
    }

    const data = await r.json();
    if (data.stop_reason === 'refusal') {
      return res.json({
        reply: `I'm not able to help with that one. For anything about our care or homes, call ${SITE.phone} and our team will be glad to help.`,
      });
    }
    const reply = (data.content || [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();

    res.json({ reply: reply || "Sorry, I didn't catch that — could you rephrase?" });
  } catch (err) {
    console.error('Chat error:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

/* =============================================================
   STAFF HUB  (/admin — see hub/routes.js)
   ============================================================= */
mountHub(app, {
  wrap,
  siteUrl,
  overLimit,
  ipKey: formguard.ipKey,
  trustedSiteUrl,
  isOneOffVercelHost,
  sameText,
  config: { ADMIN_USER, ADMIN_PASS, SESSION_SECRET, IS_PROD, SEALED: HUB_SEALED, sealedHint: adminSetupHint },
});

/* =============================================================
   404 + errors
   ============================================================= */
function notFound(res) {
  // A missing page isn't the main copy of anything, so no canonical link,
  // and search engines are told not to list it.
  res.status(404).render('404', { title: 'Page not found', canonical: '', noindex: true });
}

app.use((req, res) => notFound(res));

// Multer / upload errors
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).send('Upload error: ' + err.message + ' (the limit is 10 MB for documents). Please go back and choose a smaller file.');
  }
  console.error(err);
  // The staff hub's table is missing — usually an existing Supabase database
  // that hasn't had the latest sql/schema.sql run. Say so instead of a bare 500.
  if (req.path.startsWith('/admin') && /relation .* does not exist/i.test(err.message || '')) {
    return res.status(503).render('admin/login', {
      error: 'The staff hub’s database tables haven’t been created yet. Open Supabase → SQL editor, paste in the whole of sql/schema.sql from the repository and press Run. It’s safe to run again.',
      showDemo: false, notice: null, identifier: '',
    });
  }
  res.status(500).send('Something went wrong.');
});

// Local dev / Render: run a listening server. On Vercel the app is exported
// below and invoked as a serverless function, so we must NOT call listen there.
if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`\n  Venza Care UK running:`);
    console.log(`  → Public site:  http://localhost:${PORT}`);
    console.log(`  → Staff hub:    http://localhost:${PORT}/admin/login  (emergency login: ${ADMIN_USER} / ${ADMIN_PASS})\n`);
  });
}

module.exports = app;
