/* =============================================================
   Venza Care UK — banner illustrations
   -------------------------------------------------------------
   Builds the family of architectural line drawings used on the
   public pages (muted turquoise and mint, British residential
   buildings, trees and garden details). Same drawing language as
   the homepage street scene, different subject per page.

   Run:  node scripts/illustrations.js
   Writes public/images/illustrations/<name>.svg (committed, so
   nothing is generated at request time).
   ============================================================= */
const fs = require('fs');
const path = require('path');

const C = {
  ink: '#194959', sky: '#d7efef', hill: '#b9dfd9', leaf: '#83c8c2', leaf2: '#b4dccb', leaf3: '#a6d7d0',
  wall: '#fffdf6', wall2: '#f6efe3', trim: '#fffef9', glass: '#96c8ce', roof: '#427782', door: '#215365', hedge: '#6a9f95', bloom: '#e9b8a8',
};

// A small seeded random generator so the drawings are identical on every run.
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const f = (n) => Math.round(n * 10) / 10;

function tree(x, y, scale, seed, tone) {
  const r = rng(seed); const fill = tone || C.leaf; let s = '';
  s += `<g transform="translate(${x} ${y}) scale(${scale})"><g stroke="none">`;
  for (let i = 0; i < 55; i++) {
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 44;
    s += `<circle cx="${f(Math.cos(a) * d * 0.9)}" cy="${f(-118 + Math.sin(a) * d * 1.35)}" r="${f(4 + r() * 9)}" fill="${fill}"/>`;
  }
  s += '</g><path d="M0 0Q5 -70 -5 -164M2 -36Q-23 -80 -34 -89M2 -62L32 -121M1 -97L-27 -136M-1 -123L14 -157" fill="none" stroke-width="1.6"/>';
  for (let i = 0; i < 16; i++) {
    const tx = f(-40 + r() * 80), ty = f(-170 + r() * 110);
    s += `<path d="M${tx} ${ty}l3 -4l3 3l4 -5" fill="none" stroke-width="0.8"/>`;
  }
  return s + '</g>';
}

function windowAt(x, y, w, h) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${C.glass}"/>` +
    `<path d="M${x} ${f(y + h / 2)}h${w}M${f(x + w / 2)} ${y}v${h}" fill="none" stroke-width="1"/>` +
    `<rect x="${x - 3}" y="${y + h}" width="${w + 6}" height="3" fill="${C.trim}"/>`;
}

/* A house: w wide, storeys high (each 49 units), roof 'hip' or 'gable',
   chimneys, a door position, optional porch. Drawn with its base at (x, y). */
function house(x, y, o) {
  const w = o.w, st = o.storeys || 2, H = st * 49 + 7, roofH = o.roofH || 40, sc = o.scale || 1;
  const wall = o.wall || C.wall; const r = rng(o.seed || 7); let s = `<g transform="translate(${x} ${y}) scale(${sc})">`;
  (o.chimneys || []).forEach((cx) => { s += `<rect x="${cx}" y="${-H - roofH - 18}" width="14" height="${roofH}" fill="${C.trim}"/><rect x="${cx - 3}" y="${-H - roofH - 21}" width="20" height="5" fill="${C.trim}"/>`; });
  if (o.roof === 'gable') {
    s += `<path d="M-6 ${-H}L${w / 2} ${-H - roofH * 1.5}L${w + 6} ${-H}Z" fill="${C.roof}" stroke-width="1"/>`;
    for (let k = 1; k < 9; k++) { const yy = -H - (roofH * 1.5 * k) / 9, half = (w / 2 + 6) * (1 - k / 9); s += `<path d="M${f(w / 2 - half)} ${f(yy)}h${f(half * 2)}" fill="none" stroke-width="0.6"/>`; }
  } else {
    s += `<path d="M-6 ${-H}L20 ${-H - roofH}H${w - 20}L${w + 6} ${-H}Z" fill="${C.roof}" stroke-width="1"/>`;
    for (let k = 1; k < 11; k++) { const yy = -H - (roofH * k) / 11, ins = 20 * (k / 11) + -6 * (1 - k / 11); s += `<path d="M${f(ins)} ${f(yy)}H${f(w - ins)}" fill="none" stroke-width="0.6"/>`; }
  }
  s += `<rect x="0" y="${-H}" width="${w}" height="${H}" fill="${wall}"/><rect x="-4" y="${-H - 2}" width="${w + 8}" height="5" fill="${C.trim}"/>`;
  const cols = Math.max(2, Math.floor((w - 10) / 46)), gap = (w - cols * 20) / (cols + 1);
  const doorCol = o.door == null ? Math.floor(cols / 2) : o.door;
  for (let c = 0; c < cols; c++) {
    const wx = f(gap + c * (20 + gap));
    for (let k = 0; k < st; k++) {
      const wy = -H + 13 + k * 49;
      if (k === st - 1 && c === doorCol) {
        s += `<rect x="${f(wx - 3)}" y="-44" width="26" height="44" fill="${C.door}"/><rect x="${f(wx - 7)}" y="-47" width="34" height="4" fill="${C.trim}"/><rect x="${f(wx + 1)}" y="-41" width="18" height="7" fill="#aededd"/>`;
        if (o.porch) s += `<path d="M${f(wx - 12)} -47L${f(wx + 10)} -64L${f(wx + 32)} -47Z" fill="${C.roof}" stroke-width="1"/>`;
      } else s += windowAt(wx, wy, 20, 32);
    }
  }
  for (let i = 0; i < Math.round(w / 6); i++) s += `<path d="M${f(r() * (w - 6))} ${f(-H + 4 + r() * (H - 8))}h5" fill="none" stroke-width="0.3"/>`;
  s += `<rect x="0" y="${-H}" width="${w}" height="${H}" fill="none" stroke-width="1.2"/>`;
  return s + '</g>';
}

function hedge(x0, x1, y, h) {
  let d = `M${x0} ${y}`; for (let x = x0; x < x1; x += 22) d += `q6 ${-h} 11 ${-h * 0.4}t11 ${h * 0.4}`;
  return `<path d="${d}V${y + 4}H${x0}Z" fill="${C.hedge}" stroke="none"/>`;
}
function ground(y) {
  return `<path d="M30 ${y}H700M60 ${y + 5}H690" fill="none" stroke-width="1"/><path d="M130 ${y + 15}H330M180 ${y + 30}H280M410 ${y + 10}H650M520 ${y + 22}H700" fill="none" stroke-width="0.9"/>`;
}
function birds(list) { return list.map(([x, y, s]) => `<path d="M${x} ${y}q${6 * s} ${-2 * s} ${10 * s} ${4 * s}q${4 * s} ${-6 * s} ${12 * s} ${-6 * s}" fill="none" stroke-width="1.2"/>`).join(''); }
function flowers(x0, x1, y, seed) {
  const r = rng(seed); let s = '';
  for (let x = x0; x < x1; x += 9 + r() * 8) {
    const h = 10 + r() * 16; s += `<path d="M${f(x)} ${y}q${f(-2 + r() * 4)} ${f(-h / 2)} 0 ${f(-h)}" fill="none" stroke-width="0.9"/><path d="M${f(x)} ${f(y - h / 2)}q-6 -2 -7 -7q6 1 7 7" fill="${C.leaf2}" stroke-width="0.6"/>`;
    s += `<circle cx="${f(x)}" cy="${f(y - h)}" r="${f(2.2 + r() * 1.5)}" fill="${r() > 0.5 ? C.bloom : C.trim}" stroke-width="0.6"/>`;
  }
  return s;
}
function bench(x, y) {
  return `<g transform="translate(${x} ${y})"><path d="M0 0v-14M40 0v-14M-3 -14h46M-1 -18h42M2 -22h36M2 -26h36M4 -26v8M36 -26v8" fill="none" stroke-width="1.4"/></g>`;
}
function lamp(x, y) {
  return `<g transform="translate(${x} ${y})"><path d="M0 0v-78M-5 0h10" fill="none" stroke-width="1.6"/><path d="M-7 -78h14l-3 -12h-8Z" fill="${C.trim}" stroke-width="1"/><path d="M-4 -92h8l-4 -5Z" fill="${C.roof}" stroke-width="0.8"/></g>`;
}
function fence(x0, x1, y) {
  let s = `<path d="M${x0} ${y - 12}H${x1}M${x0} ${y - 22}H${x1}" fill="none" stroke-width="1"/>`;
  for (let x = x0; x <= x1; x += 9) s += `<path d="M${x} ${y}v-28l2 -3l2 3v28" fill="${C.trim}" stroke-width="0.8"/>`;
  return s;
}
function conservatory(x, y, w) {
  let s = `<g transform="translate(${x} ${y})"><path d="M0 0V-46L${w / 2} -66L${w} -46V0Z" fill="#e7f4f2" stroke-width="1.2"/>`;
  for (let k = 1; k < 5; k++) s += `<path d="M${f((w * k) / 5)} 0V${f(-46 - (k <= 2.5 ? k : 5 - k) * 8)}" fill="none" stroke-width="0.8"/>`;
  return s + `<path d="M0 -24H${w}" fill="none" stroke-width="0.8"/></g>`;
}
function pot(x, y, seed) {
  return `<path d="M${x - 9} ${y}l-3 -18h24l-3 18Z" fill="${C.wall2}" stroke-width="1"/>` + flowers(x - 7, x + 8, y - 18, seed);
}

const open = (vb) => `<svg viewBox="${vb || '0 0 720 430'}" xmlns="http://www.w3.org/2000/svg" stroke="${C.ink}" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">`;
const sun = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${C.sky}" stroke="none"/>`;
const hill = (d) => `<path d="${d}" fill="${C.hill}" stroke="none"/>`;

const SCENES = {
  // Find a home: a village street of different homes with a lamp post.
  find: () => open() + sun(360, 215, 180) + hill('M10 340Q200 230 380 280T720 210V364H10Z') +
    tree(90, 352, 1.05, 11) + house(120, 352, { w: 150, storeys: 2, roof: 'gable', seed: 3, wall: C.wall2, chimneys: [30] }) +
    house(290, 356, { w: 210, storeys: 2, roof: 'hip', seed: 4, chimneys: [20, 170], porch: true }) +
    tree(530, 358, 1.25, 21, C.leaf3) + house(560, 356, { w: 120, storeys: 1, roof: 'gable', seed: 5, scale: 1.1 }) +
    lamp(275, 356) + hedge(100, 700, 358, 16) + birds([[430, 90, 1.2], [470, 110, 1], [400, 120, 0.8]]) + ground(362) + '</svg>',

  // Our care: a single home with a conservatory, bench and flower beds.
  care: () => open() + sun(330, 220, 175) + hill('M10 330Q260 250 420 290T720 250V364H10Z') +
    tree(110, 356, 1.2, 31) + house(170, 356, { w: 240, storeys: 2, roof: 'hip', seed: 8, chimneys: [30, 190], porch: true }) +
    conservatory(410, 356, 110) + tree(600, 358, 1.1, 33, C.leaf2) + bench(540, 360) + flowers(170, 400, 360, 9) +
    birds([[300, 80, 1], [335, 98, 0.8]]) + ground(364) + '</svg>',

  // Help & advice: a cottage behind a picket fence with a garden gate.
  advice: () => open() + sun(380, 230, 170) + hill('M10 320Q240 260 400 300T720 230V364H10Z') +
    tree(140, 352, 1.15, 41, C.leaf3) + house(230, 352, { w: 190, storeys: 2, roof: 'gable', seed: 12, wall: C.wall2, chimneys: [40], porch: true }) +
    tree(520, 356, 1.3, 43) + fence(150, 300, 366) + fence(350, 520, 366) + flowers(180, 280, 364, 13) + flowers(380, 500, 364, 14) +
    birds([[470, 80, 1]]) + ground(368) + '</svg>',

  // About us: a larger period house with two wings.
  about: () => open() + sun(360, 220, 185) + hill('M10 330Q230 240 400 280T720 220V364H10Z') +
    house(110, 356, { w: 130, storeys: 2, roof: 'hip', seed: 15, wall: C.wall2 }) +
    house(240, 356, { w: 240, storeys: 3, roof: 'hip', seed: 16, chimneys: [24, 200], porch: true }) +
    house(480, 356, { w: 130, storeys: 2, roof: 'hip', seed: 17, wall: C.wall2 }) +
    tree(80, 360, 1.0, 51) + tree(650, 360, 1.25, 53, C.leaf3) + hedge(60, 700, 360, 12) +
    birds([[360, 60, 1], [395, 74, 0.8]]) + ground(364) + '</svg>',

  // Careers: a modern single-storey care home with big windows and a path.
  careers: () => open() + sun(300, 230, 170) + hill('M10 330Q200 270 360 300T720 240V364H10Z') +
    tree(90, 356, 1.1, 61, C.leaf2) + house(140, 356, { w: 330, storeys: 1, roof: 'hip', seed: 19, scale: 1.15, porch: true }) +
    tree(560, 356, 1.2, 63) + bench(610, 362) + flowers(150, 520, 362, 21) + birds([[420, 100, 1], [450, 120, 0.8]]) + ground(366) + '</svg>',

  // Contact: a front door with a lamp, steps and planters.
  contact: () => open() + sun(380, 210, 170) + hill('M10 340Q260 270 420 300T720 260V364H10Z') +
    tree(140, 356, 1.25, 71, C.leaf3) + house(240, 356, { w: 200, storeys: 2, roof: 'gable', seed: 22, chimneys: [30, 150], porch: true }) +
    lamp(470, 358) + pot(225, 358, 23) + pot(455, 358, 24) + tree(600, 358, 1.05, 73) + birds([[520, 90, 1]]) + ground(362) + '</svg>',

  // For professionals: an accessible building with a ramp and handrail.
  professionals: () => open() + sun(360, 220, 175) + hill('M10 330Q230 260 400 290T720 240V364H10Z') +
    house(150, 352, { w: 280, storeys: 2, roof: 'hip', seed: 25, chimneys: [40, 220], porch: true }) +
    '<path d="M430 352L520 330H560V352Z" fill="#eef6f4" stroke-width="1"/><path d="M430 340L520 318H560" fill="none" stroke-width="1.4"/><path d="M450 335v12M490 326v14M530 318v14" fill="none" stroke-width="1"/>' +
    tree(100, 356, 1.05, 81, C.leaf2) + tree(620, 358, 1.2, 83) + hedge(130, 430, 356, 12) + birds([[300, 80, 1], [330, 96, 0.8]]) + ground(360) + '</svg>',

  // FAQs, CQC, legal and similar pages: two cottages behind a garden fence (a shorter banner).
  garden: () => open('0 70 720 330') + sun(380, 230, 150) + hill('M10 330Q240 270 400 300T720 250V364H10Z') +
    house(170, 356, { w: 150, storeys: 2, roof: 'gable', seed: 27, wall: C.wall2, chimneys: [24] }) +
    house(330, 356, { w: 150, storeys: 2, roof: 'gable', seed: 28, chimneys: [110], porch: true }) +
    tree(120, 358, 1.0, 91, C.leaf3) + tree(560, 360, 1.15, 93) + bench(600, 362) + fence(160, 490, 368) + flowers(180, 470, 366, 31) +
    birds([[430, 120, 1]]) + ground(368) + '</svg>',

  // Not-found page: a cottage at the end of a winding path, with a lamp post.
  gate: () => open('0 70 720 330') + sun(360, 230, 150) + hill('M10 330Q240 280 400 300T720 260V364H10Z') +
    house(270, 352, { w: 180, storeys: 2, roof: 'hip', seed: 29, chimneys: [30, 130], porch: true }) +
    '<path d="M352 352Q330 372 360 382T340 400M376 352Q360 372 392 382T380 400" fill="none" stroke-width="1"/>' +
    lamp(470, 356) + tree(170, 356, 1.1, 101) + tree(560, 358, 1.0, 103, C.leaf2) + flowers(280, 340, 356, 33) + flowers(390, 440, 356, 34) + ground(360) + '</svg>',
};

const out = path.join(__dirname, '..', 'public', 'images', 'illustrations');
fs.mkdirSync(out, { recursive: true });
for (const [name, make] of Object.entries(SCENES)) {
  fs.writeFileSync(path.join(out, name + '.svg'), make());
  console.log('wrote', name + '.svg');
}
