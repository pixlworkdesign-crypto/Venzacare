/* Venza Care staff hub — small page helpers (everything works without them) */
(function () {
  'use strict';

  // Ask before destructive actions: <form data-confirm="Are you sure?">
  document.addEventListener('submit', function (e) {
    var by = e.submitter && e.submitter.getAttribute('data-confirm');
    var msg = by || (e.target.getAttribute && e.target.getAttribute('data-confirm'));
    if (msg && !window.confirm(msg)) e.preventDefault();
  });

  // A checkbox that shows or hides a section: <input type="checkbox" data-reveal="sectionId">
  document.querySelectorAll('[data-reveal]').forEach(function (box) {
    var target = document.getElementById(box.getAttribute('data-reveal'));
    if (!target) return;
    var sync = function () { target.hidden = !box.checked; };
    box.addEventListener('change', sync);
    sync();
  });

  // Copy buttons: <button data-copy="#inputId">
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-copy]');
    if (!btn) return;
    var input = document.querySelector(btn.getAttribute('data-copy'));
    if (!input) return;
    input.select();
    var done = function () { var t = btn.textContent; btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = t; }, 1600); };
    if (navigator.clipboard) navigator.clipboard.writeText(input.value).then(done, function () { document.execCommand('copy'); done(); });
    else { document.execCommand('copy'); done(); }
  });

  // "+ New post" / "+ Invite" buttons open their <details> panel.
  // The panel stays hidden until its button is clicked, so it isn't shown twice.
  document.querySelectorAll('[data-open]').forEach(function (a) {
    var panel = document.getElementById(a.getAttribute('data-open'));
    if (panel) panel.classList.add('is-toggled');
    a.addEventListener('click', function (e) {
      var d = document.getElementById(a.getAttribute('data-open'));
      if (!d) return;
      e.preventDefault();
      d.open = true;
      d.scrollIntoView({ behavior: 'smooth', block: 'start' });
      var first = d.querySelector('input, textarea, select');
      if (first) first.focus({ preventScroll: true });
    });
  });
  if (location.hash) { var target = document.querySelector('details' + location.hash); if (target) target.open = true; }

  // Whole company / specific homes: only show the home ticks when relevant.
  document.querySelectorAll('[data-scope]').forEach(function (group) {
    var homes = group.parentElement.querySelector('[data-homes]');
    if (!homes) return;
    function sync() {
      var some = group.querySelector('input[value="some"]');
      homes.hidden = !(some && some.checked);
    }
    group.addEventListener('change', sync);
    sync();
  });

  // Access level picker fills in the per-area choices.
  var preset = document.getElementById('preset');
  if (preset && preset.dataset.presets) {
    var presets = JSON.parse(preset.dataset.presets);
    preset.addEventListener('change', function () {
      var p = presets[preset.value];
      if (!p) return;
      Object.keys(p).forEach(function (area) {
        var r = document.querySelector('input[name="perm_' + area + '"][value="' + p[area] + '"]');
        if (r) r.checked = true;
      });
    });
  }

  // Type-the-name-to-confirm: enable the button only when it matches.
  var match = document.querySelector('[data-match]');
  var go = document.querySelector('[data-enable-on-match]');
  if (match && go) {
    var want = match.getAttribute('data-match').trim().toLowerCase();
    var check = function () { go.disabled = match.value.trim().toLowerCase() !== want; };
    match.addEventListener('input', check);
    check();
  }

  // Phone layout: the menu button opens and closes the side menu.
  var toggle = document.querySelector('.hub-menu');
  if (toggle) {
    toggle.addEventListener('click', function () {
      var open = document.body.classList.toggle('hub-nav-open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  // Tables that stack into cards on phones: each value gets its column name.
  document.querySelectorAll('table.table--stack').forEach(function (t) {
    var heads = Array.prototype.map.call(t.querySelectorAll('thead th'), function (th) { return th.textContent.trim(); });
    if (!heads.length) return;
    t.querySelectorAll('tbody tr').forEach(function (tr) {
      var i = 0;
      Array.prototype.forEach.call(tr.children, function (td) {
        if (heads[i] && !td.hasAttribute('data-label') && !td.hasAttribute('colspan')) td.setAttribute('data-label', heads[i]);
        i += td.colSpan || 1;
      });
    });
  });

  // Wide tables scroll sideways on phones; let keyboard users scroll them too.
  document.querySelectorAll('.table-wrap').forEach(function (t) {
    if (t.scrollWidth > t.clientWidth) { t.tabIndex = 0; t.setAttribute('role', 'region'); t.setAttribute('aria-label', 'Table (scrolls sideways)'); }
  });
})();

/* Home form: add another blank review row. */
(function () {
  var btn = document.querySelector('[data-add-review]');
  var list = document.querySelector('.quotes');
  if (!btn || !list) return;
  btn.hidden = false;
  btn.addEventListener('click', function () {
    var rows = list.querySelectorAll('.quote-row');
    var last = rows[rows.length - 1];
    var n = 0;
    rows.forEach(function (r) { var t = r.querySelector('textarea'); var k = t && +t.name.split('_')[1]; if (k >= n) n = k + 1; });
    var row = last.cloneNode(true);
    row.querySelectorAll('[name]').forEach(function (el) {
      el.name = el.name.replace(/_\d+$/, '_' + n);
      if (el.type === 'checkbox') el.checked = true;
      else if (el.tagName === 'SELECT') el.selectedIndex = 0;
      else el.value = '';
    });
    var ta = row.querySelector('textarea');
    ta.setAttribute('aria-label', 'Review ' + (n + 1));
    ta.placeholder = 'The family’s words, e.g. The staff always make us feel welcome.';
    list.appendChild(row);
    ta.focus();
  });
})();
