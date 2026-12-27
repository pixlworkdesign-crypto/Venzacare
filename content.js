/* =============================================================
   Venza Care UK — shared page content and structured data
   -------------------------------------------------------------
   FAQ copy lives here (not in the templates) because it is used
   twice: rendered on the page, and emitted as schema.org
   FAQPage data so search engines can show it.
   ============================================================= */

/* ---------- CQC ratings ---------- */
const CQC_RATINGS = ['Outstanding', 'Good', 'Requires improvement', 'Inadequate'];

// A home's rating as it must be shown: the real rating whatever it is, or
// "not yet rated" for a newly registered home.
function cqcLabel(home) {
  return CQC_RATINGS.includes(home.cqc) ? home.cqc : 'Not yet rated';
}
function cqcClass(home) {
  return ({ Outstanding: 'is-outstanding', Good: 'is-good', 'Requires improvement': 'is-ri', Inadequate: 'is-inadequate' })[home.cqc] || 'is-unrated';
}
function cqcReportUrl(home) {
  const id = home.details && home.details.cqcLocationId;
  return id ? 'https://www.cqc.org.uk/location/' + encodeURIComponent(id) : 'https://www.cqc.org.uk/search/all?query=' + encodeURIComponent([home.name, home.postcode].filter(Boolean).join(' '));
}

/* The date of a home's latest CQC report. New entries are stored as
   2026-03-12; older ones may be typed text such as "12 March 2026". */
function cqcDateIso(v) {
  const t = String(v || '').trim();
  if (!t) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  // Only a full date ("12 March 2026", "March 12, 2026"), never a guessed day.
  const m = t.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?,?\s+(\d{4})$/i) || t.match(/^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i);
  if (!m) return '';
  const day = /^\d/.test(m[1]) ? m[1] : m[2]; const mon = /^\d/.test(m[1]) ? m[2] : m[1];
  const ms = Date.parse(day + ' ' + mon + ' ' + m[3]);
  if (isNaN(ms)) return '';
  const d = new Date(ms);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function cqcDate(v) {
  const iso = cqcDateIso(v);
  if (!iso) return String(v || '').trim();
  return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/* A home's full postal address on one line: "12 Victoria Road, Worksop S80 2BJ". */
function homeAddress(home) {
  const street = (home.details && home.details.address) || '';
  return [street, home.town].filter(Boolean).join(', ') + (home.postcode ? ' ' + home.postcode : '');
}

/* ---------- Photos ----------
   A home photo is either a file bundled with the site ("albany/01.webp",
   served from /images/) or an uploaded one stored as a full URL. */
function photoSrc(p) {
  if (!p) return '';
  return /^(https?:)?\/\//.test(p) || p.startsWith('/') ? p : '/images/' + p;
}
// For sharing cards and structured data, which need an absolute address.
function photoAbs(p, base) {
  const src = photoSrc(p);
  return src && src.startsWith('/') && !src.startsWith('//') ? base + src : src;
}

/* ---------- Site images ----------
   The fixed pictures around the website. Admins can swap any of them in the
   staff hub (Site images); the choice is kept in site settings as
   SITE.images[key], and a blank means the original picture bundled here. */
const SITE_IMAGES = [
  { key: 'homePhoto', label: 'Homepage photo', where: 'The photo beside the main heading at the top of the homepage. Choose a bright, natural photo of people together; faces are kept in view on phones and computers.', file: 'home-welcome.webp' },
  { key: 'hero', label: 'Banner and sharing picture', where: 'The banner on Find a home and Compare homes. Also the picture shown when the website is shared on social media or in a message (each home’s page shares its own photo).', file: 'hero-home.jpg' },
  { key: 'about', label: 'About us', where: 'The banner and the photo beside the introduction on About us. Also the banner on FAQs, CQC ratings, the privacy and cookie pages, and any other page without its own banner.', file: 'about.webp' },
  { key: 'careResidential', label: 'Residential care', where: 'Our care page.', file: 'care-residential.webp' },
  { key: 'careNursing', label: 'Nursing care', where: 'Our care page.', file: 'care-nursing.webp' },
  { key: 'careDementia', label: 'Dementia care', where: 'Our care page.', file: 'care-dementia.webp' },
  { key: 'careRespite', label: 'Respite care', where: 'Our care page.', file: 'life.webp' },
  { key: 'carePalliative', label: 'End-of-life care', where: 'Our care page.', file: 'care-palliative.webp' },
  { key: 'careers', label: 'Careers sharing picture', where: 'The banner on every careers page: the careers home, each job and the careers contact page. Also the picture shown when one of those pages is shared.', file: 'careers.jpg' },
];

// The address of a site image: the uploaded replacement if there is one,
// otherwise the original.
function siteImage(SITE, key) {
  const slot = SITE_IMAGES.find((s) => s.key === key);
  const custom = SITE && SITE.images && SITE.images[key];
  return photoSrc(custom || (slot ? slot.file : ''));
}

/* ---------- Types of care ----------
   The main types of care, managed in the staff hub (Types of care) and kept
   in site settings as SITE.careTypes. Each has a description and picture
   for the Our care page; the picture is an uploaded URL or a Site images
   slot key. SITE.specialistCare is the list of extra conditions a home can
   tick (ABI, ARBD…). Blank settings mean these defaults. */
const DEFAULT_CARE_TYPES = [
  { name: 'Residential Care', image: 'careResidential', position: 'center 22%',
    description: 'For people who no longer manage easily at home, residential care offers help with everyday things — washing, dressing, meals and medication — in a comfortable home, with a team on hand day and night. You keep your own routines and as much independence as you like.' },
  { name: 'Nursing Care', image: 'careNursing', position: 'center 22%',
    description: 'When health needs go beyond day-to-day support, our registered nurses provide care around the clock — for long-term conditions, recovery after a hospital stay, and ongoing clinical needs — working closely with local GPs and community health teams.' },
  { name: 'Dementia Care', image: 'careDementia', position: 'center 22%',
    description: 'Our teams are experienced in caring for people living with dementia, in calm, familiar surroundings designed to feel safe. We take time to learn each resident\'s history and routines, so they are known and understood — including on the harder days.' },
  { name: 'Respite Care', image: 'careRespite', position: 'center',
    description: 'A short stay — to recover after a hospital visit, to give a family carer a break, or simply to try a home before deciding. Respite guests get exactly the same care, meals and activities as everyone else, for as long or short a stay as you need, subject to a room being free.' },
  { name: 'End-of-life Care', image: 'carePalliative', position: 'center',
    description: 'In someone\'s final months, our focus is comfort, dignity and choice. We work closely with your GP, district nurses and family to manage symptoms and make sure no one is alone.' },
];
const DEFAULT_SPECIALIST_CARE = [
  'Acquired brain injury (ABI)', 'Alcohol-related brain damage (ARBD)', 'Alcohol & substance misuse', 'Bariatric care',
  'Cancer care', 'Complex care', 'Convalescent care', 'COPD & pulmonary disease', 'Diabetes', 'Epilepsy',
  'Huntington’s disease', 'Learning disabilities', 'Mental health support', 'Motor neurone disease', 'Multiple sclerosis',
  'Parkinson’s disease', 'Physical disability', 'Stroke recovery', 'Visual & hearing impairment', 'Younger adults (18–65)',
];
function careTypesOf(SITE) {
  const list = (SITE && Array.isArray(SITE.careTypes) && SITE.careTypes.length) ? SITE.careTypes : DEFAULT_CARE_TYPES;
  // The original dementia text named one home; drop that sentence if it was saved.
  return list.map((c) => (c.description && c.description.includes('Fieldway in Mitcham')
    ? Object.assign({}, c, { description: c.description.replace(/\s*At Fieldway in Mitcham, a dedicated floor specialises in dementia care\./, '') })
    : c));
}
function careTypeNames(SITE) { return careTypesOf(SITE).map((c) => c.name); }
function specialistCareOf(SITE) {
  return (SITE && Array.isArray(SITE.specialistCare)) ? SITE.specialistCare : DEFAULT_SPECIALIST_CARE;
}
// A care type's picture: an uploaded one, a Site images slot, or none.
function careImage(SITE, c) {
  if (!c.image) return '';
  return SITE_IMAGES.some((s) => s.key === c.image) ? siteImage(SITE, c.image) : photoSrc(c.image);
}

/* ---------- Facilities ----------
   A site-wide list managed in the staff hub (Care & facilities), with each
   home ticking its own: details.facilities (names). A home that hasn't been
   set up yet shows the defaults. */
const FACILITY_GROUPS = [
  { name: 'Rooms', icon: 'M3 12h18v6M3 18v-8a1 1 0 0 1 1-1h7v5' },
  { name: 'Indoor spaces', icon: 'M3 10.5 12 4l9 6.5V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z' },
  { name: 'Outdoors', icon: 'M12 22V12M12 12c-4 0-6-3-6-6 3 0 6 2 6 6zm0 0c4 0 6-3 6-6-3 0-6 2-6 6zM5 22h14' },
  { name: 'Food & dining', icon: 'M3 12h18a9 9 0 0 1-18 0zM8 4v3M12 3v4M16 4v3' },
  { name: 'Daily life', icon: 'M9 18V6l12-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z' },
  { name: 'Health & wellbeing', icon: 'M12 21s-7-4.5-9.5-9A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 9.5 6c-2.5 4.5-9.5 9-9.5 9z' },
  { name: 'Building & accessibility', icon: 'M12 5a2 2 0 1 0 0-.01M9 9h6l-1 5h-4zM10 14l-2 7M14 14l2 7' },
  { name: 'Visiting', icon: 'M16 21v-2a4 4 0 0 0-8 0v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z' },
  { name: 'Other', icon: 'M20 6 9 17l-5-5' },
];
const DEFAULT_FACILITIES = [
  ['Rooms', ['En-suite rooms', 'Rooms with an en-suite wet room or shower', 'Rooms you can personalise with your own furniture', 'Ground-floor rooms', 'Double or companion rooms', 'TV point in every room', 'Phone line available in rooms', 'Nurse call system in every room']],
  ['Indoor spaces', ['Comfortable lounges', 'Quiet lounge or library', 'Dining room', 'Café or bistro', 'Hair salon', 'Cinema room', 'Sensory room', 'Activity and craft room', 'Private room for family visits']],
  ['Outdoors', ['Gardens', 'Secure garden', 'Wheelchair-accessible garden paths', 'Patio or terrace with seating', 'Raised flower beds for gardening', 'Sensory garden']],
  ['Food & dining', ['Freshly cooked meals made on site', 'Special diets catered for (e.g. diabetic, soft, puréed)', 'Cultural and religious diets catered for', 'Snacks and drinks available any time', 'Private dining for family occasions']],
  ['Daily life', ['Daily activities programme', 'Trips and outings', 'Exercise and movement classes', 'Visiting entertainers', 'Religious services and faith support', 'Pets welcome by arrangement', 'Minibus', 'Wi-Fi throughout']],
  ['Health & wellbeing', ['Regular GP visits', 'Physiotherapy', 'Chiropody', 'Dentist and optician visits', 'Assisted bathrooms with specialist baths', 'Hoists and specialist beds']],
  ['Building & accessibility', ['Lift to all floors', 'Wheelchair accessible throughout', 'Secure entry system', 'Dementia-friendly design and signage', 'Visitor parking']],
  ['Visiting', ['Open visiting — family welcome any time', 'Family welcome to join for meals']],
].flatMap(([group, names]) => names.map((name) => ({ name, group })));
// The five lines the site used before: kept working for anything saved with them.
const OLD_FACILITIES = {
  'Comfortable lounges & gardens': ['Comfortable lounges', 'Gardens'],
  'Freshly prepared meals, special diets catered for': ['Freshly cooked meals made on site', 'Special diets catered for (e.g. diabetic, soft, puréed)'],
  'Daily activities & outings': ['Daily activities programme', 'Trips and outings'],
  'En-suite rooms you can make your own': ['En-suite rooms', 'Rooms you can personalise with your own furniture'],
  'Open visiting — family welcome any time': ['Open visiting — family welcome any time'],
};
// What a home shows before anyone has ticked its facilities (the old five lines).
const DEFAULT_TICKED = [...new Set(Object.values(OLD_FACILITIES).flat())];
const upgradeNames = (names) => [...new Set(names.flatMap((n) => OLD_FACILITIES[n] || [n]))];

// The master list: [{ name, group }].
function facilitiesOf(SITE) {
  const saved = SITE && Array.isArray(SITE.facilities) ? SITE.facilities : null;
  if (!saved) return DEFAULT_FACILITIES;
  if (saved.every((x) => typeof x === 'string')) {
    // Saved before groups existed: the detailed list plus anything custom.
    const custom = saved.filter((x) => !OLD_FACILITIES[x]).map((name) => ({ name, group: 'Other' }));
    return DEFAULT_FACILITIES.concat(custom.filter((c) => !DEFAULT_FACILITIES.some((d) => d.name === c.name)));
  }
  return saved.filter((x) => x && x.name).map((x) => ({ name: x.name, group: FACILITY_GROUPS.some((g) => g.name === x.group) ? x.group : 'Other' }));
}
function facilityNames(SITE) { return facilitiesOf(SITE).map((f) => f.name); }
// The names a home has ticked (or the old defaults if it's never been set).
function homeFacilityNames(home) {
  const picked = home.details && home.details.facilities;
  return Array.isArray(picked) ? upgradeNames(picked) : DEFAULT_TICKED;
}
// A home's facilities grouped for its page: [{ group, icon, items: [names] }].
function homeFacilities(SITE, home) {
  const mine = homeFacilityNames(home);
  const all = facilitiesOf(SITE);
  return FACILITY_GROUPS.map((g) => ({ group: g.name, icon: g.icon, items: all.filter((f) => f.group === g.name && mine.includes(f.name)).map((f) => f.name) }))
    .filter((g) => g.items.length);
}
/* ---------- Reviews ----------
   A home's review score from a review site, only when staff have entered a
   real score and where it came from. Returns null otherwise, so nothing (not
   even a zero) is shown. CQC ratings are kept entirely separate from this. */
function reviewSummary(home) {
  const d = (home && home.details) || {};
  const score = parseFloat(String(d.reviewScore || '').replace(',', '.'));
  if (!(score > 0)) return null;
  const source = d.reviewSource || (d.carehomeUrl ? 'carehome.co.uk' : d.googleUrl ? 'Google' : '');
  if (!source) return null;
  const max = parseFloat(d.reviewMax) > 0 ? parseFloat(d.reviewMax) : (source === 'Google' ? 5 : 10);
  if (score > max) return null;
  const count = parseInt(String(d.reviewCount || '').replace(/[^\d]/g, ''), 10) || 0;
  const url = d.reviewUrl || (source === 'carehome.co.uk' ? d.carehomeUrl : source === 'Google' ? d.googleUrl : '') || '';
  return { score: String(Math.round(score * 10) / 10), max: String(max), count, source, url, updated: d.reviewUpdated || '' };
}
/* Family testimonials staff have approved for the website, leaving out any
   dated before Venza Care ran the home (details.operatorSince, "YYYY-MM"). */
function approvedTestimonials(home) {
  const d = (home && home.details) || {};
  const since = /^\d{4}-\d{2}/.test(d.operatorSince || '') ? d.operatorSince.slice(0, 7) : '';
  return (d.testimonials || []).filter((t) => t && t.quote && t.approved !== false && !(since && t.date && t.date.slice(0, 7) < since));
}

/* ---------- Website text ----------
   Homepage wording, FAQs and the moving-in checklist, editable in the staff
   hub (Website text) and kept in site settings. Blank settings mean these
   defaults. */
const DEFAULT_TEXT = {
  heroTitle: 'Care that feels like home.',
  heroLead: 'Choosing a care home is a big decision. Whether you’re looking for yourself or someone you love, we’re here to listen, answer your questions and help you find the right place.',
  homesTitle: '', // blank: "A warm welcome awaits you."
  homesLead: 'Each of our homes has its own character. Take a look around, explore the facilities and find somewhere that feels right for you.',
  aboutTitle: 'Care that starts with getting to know you',
  aboutText: 'Across our homes, people live the way they want to — a lie-in if they fancy one, a garden to potter in, a cup of tea made just how they like it. Our carers and nurses take time to learn the little things: a grandchild’s name, a favourite song, the routine that makes a day feel right.',
  teamValues: [
    { title: 'Kindness first', line: 'Every task starts with a smile and a hello.' },
    { title: 'Know the person', line: 'Life stories, routines and favourite songs — not just care notes.' },
    { title: 'Open doors', line: 'Families welcome, and questions always answered.' },
    { title: 'Always learning', line: 'Training for every role, from the kitchen to the care team.' },
  ],
  aboutPoints: ['A regular programme of activities and outings', 'Freshly prepared meals, with special diets catered for', 'Comfortable lounges and gardens to enjoy', 'Residential, nursing, dementia, respite and end-of-life care'],
};
function textOf(SITE) {
  const T = Object.assign({}, DEFAULT_TEXT, (SITE && SITE.text) || {});
  // Saved before the new tagline: the old headline or a blank line means "use the default".
  // Earlier default headlines (and a blank line) mean "use the current default".
  if (!T.heroTitle || ['The care home you’d choose for your own family', 'Better Care. Better Living.', 'Find a care home close to you'].includes(T.heroTitle)) T.heroTitle = DEFAULT_TEXT.heroTitle;
  if (!T.heroLead || ['High-quality care that supports independence, comfort and wellbeing.', 'Search by town or postcode, or tell us what kind of care you’re looking for.'].includes(T.heroLead)) T.heroLead = DEFAULT_TEXT.heroLead;
  if (!T.homesTitle || ['Find the right home', 'Homes with their own character'].includes(T.homesTitle)) T.homesTitle = 'A warm welcome awaits you.';
  if (!T.homesLead || T.homesLead === 'Every home offers residential, nursing and dementia care, so as needs change your loved one rarely has to move. CQC ratings are shown up front.') T.homesLead = DEFAULT_TEXT.homesLead;
  return T;
}
function faqsOf(SITE) { return SITE && Array.isArray(SITE.faqs) ? SITE.faqs : GENERAL_FAQS; }
function whatToBringOf(SITE) { return SITE && Array.isArray(SITE.whatToBring) ? SITE.whatToBring : WHAT_TO_BRING; }

/* ---------- FAQs ---------- */
const GENERAL_FAQS = [
  {
    q: 'Can we visit before deciding?',
    a: 'Please do. Call us, or use “Arrange a visit” on the home’s page, and tell us what day and time suits you. We’ll show you round and you can meet the team.',
  },
  {
    q: 'When can family visit?',
    a: 'Each home’s page shows its visiting hours. Please sign in when you arrive, and let the team know if you’d like to join for a meal.',
  },
  {
    q: 'How quickly can someone move in?',
    a: 'It depends on the care needed and on a room being free. We carry out a care-needs assessment first, so we’re sure we can meet the person’s needs. Call us and we’ll talk you through the timings.',
  },
  {
    q: 'Can my relative bring their own furniture?',
    a: 'Yes — photos, a favourite chair, pictures and bedding all help a room feel like home. Ask the home about larger furniture and pets.',
  },
  {
    q: 'What happens if care needs change?',
    a: 'Each home’s page shows the types of care it offers. Care plans are reviewed when needs change, and we involve the family.',
  },
  {
    q: 'Do residents keep their own GP?',
    a: 'Where the GP practice covers the home’s area, yes. Otherwise we help register with a local practice.',
  },
  {
    q: 'How do you care for people living with dementia?',
    a: 'We get to know each person’s life story, routines and what helps them feel calm. Each home’s page shows whether it offers dementia care.',
  },
  {
    q: 'Do you offer short stays?',
    a: 'Each home’s page shows whether it offers respite (short) stays. They can be a good way to try a home, or to give a family carer a break.',
  },
  {
    q: 'How do I raise a concern or complaint?',
    a: 'Speak to the home manager first — most things can be put right quickly. If you are not happy with the answer, write to our head office. You can also contact the Local Government and Social Care Ombudsman or the Care Quality Commission.',
  },
];

const WHAT_TO_BRING = [
  'Clothing for a week or two, labelled if possible',
  'Comfortable shoes and slippers with a good grip',
  'Toiletries, glasses, hearing aids, dentures — and their cases',
  'Current medication, in its original packaging',
  'Photographs, pictures, a favourite blanket or cushion',
  'A radio, tablet or music player, and chargers',
  'Contact details for family, GP and any other professionals',
  'A copy of any power of attorney or advance care plan',
];

/* ---------- schema.org ---------- */
function faqJsonLd(faqs) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  };
}

function orgJsonLd(SITE, base) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: SITE.name,
    legalName: SITE.legalName || undefined,
    url: base + '/',
    logo: base + '/images/logo.png',
    telephone: SITE.phone,
    email: SITE.email,
    address: splitAddress(SITE.address, SITE.name, SITE.legalName),
  };
}

/* "Venza Care UK Ltd, 1 Croydon Gateway, Croydon CR0 2AB" → street, town and
   postcode as separate fields. The company name at the start is left out.
   Anything that can't be read that way is passed on whole, as before. */
function splitAddress(address, ...names) {
  const whole = { '@type': 'PostalAddress', streetAddress: address || undefined, addressCountry: 'GB' };
  const text = String(address || '').replace(/\s+/g, ' ').trim();
  const pc = text.match(/,?\s*([A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})\s*$/i);
  if (!pc) return whole;
  let parts = text.slice(0, pc.index).split(',').map((x) => x.trim()).filter(Boolean);
  const own = names.filter(Boolean).map((n) => n.toLowerCase());
  parts = parts.filter((x, i) => !(i === 0 && (own.includes(x.toLowerCase()) || /\b(ltd|limited|plc|llp)\.?$/i.test(x))));
  if (parts.length < 2) return whole;
  return {
    '@type': 'PostalAddress',
    streetAddress: parts.slice(0, -1).join(', '),
    addressLocality: parts[parts.length - 1],
    postalCode: pc[1].toUpperCase(),
    addressCountry: 'GB',
  };
}

function homeJsonLd(home, SITE, base) {
  const d = home.details || {};
  const data = {
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    '@id': base + '/care-homes/' + home.id,
    name: home.name,
    description: home.blurb,
    url: base + '/care-homes/' + home.id,
    telephone: d.phone || SITE.phone,
    email: d.email || undefined,
    image: home.photo ? photoAbs(home.photo, base) : undefined,
    address: {
      '@type': 'PostalAddress',
      streetAddress: d.address || undefined,
      addressLocality: home.town,
      postalCode: home.postcode,
      addressRegion: home.region,
      addressCountry: 'GB',
    },
    parentOrganization: { '@type': 'Organization', name: SITE.name, url: base + '/' },
    sameAs: [d.googleUrl, d.carehomeUrl].filter(Boolean).length ? [d.googleUrl, d.carehomeUrl].filter(Boolean) : undefined,
  };
  if (typeof home.lat === 'number' && typeof home.lng === 'number') {
    data.geo = { '@type': 'GeoCoordinates', latitude: home.lat, longitude: home.lng };
  }
  return data;
}

// JSON for a <script type="application/ld+json"> block. Escapes "<" so a
// value containing "</script>" can't break out of the tag.
function ldScript(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c');
}

module.exports = {
  CQC_RATINGS, cqcLabel, cqcClass, cqcReportUrl, cqcDateIso, cqcDate, homeAddress,
  photoSrc, photoAbs, SITE_IMAGES, siteImage,
  DEFAULT_CARE_TYPES, DEFAULT_SPECIALIST_CARE, careTypesOf, careTypeNames, specialistCareOf, careImage,
  reviewSummary, approvedTestimonials,
  FACILITY_GROUPS, facilitiesOf, facilityNames, homeFacilityNames, homeFacilities,
  GENERAL_FAQS, WHAT_TO_BRING, DEFAULT_TEXT, textOf, faqsOf, whatToBringOf,
  faqJsonLd, orgJsonLd, homeJsonLd, ldScript,
};
