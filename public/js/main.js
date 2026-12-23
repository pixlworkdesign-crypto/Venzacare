/* Venza Care UK — public + admin interactions */
(function () {
  'use strict';

  /* ---------- Floating CTA: reveal after scrolling past the hero ---------- */
  var cta = document.querySelector('.mobile-cta');
  if (cta) {
    var syncCta = function () {
      if (window.scrollY > 320) cta.classList.remove('is-hidden');
      else cta.classList.add('is-hidden');
    };
    cta.classList.add('is-hidden');
    syncCta();
    window.addEventListener('scroll', syncCta, { passive: true });
  }

  /* ---------- Call handling: dial on mobile, transfer-to-phone on desktop ---------- */
  var callModal = document.getElementById('callModal');
  if (callModal) {
    var numEl = document.getElementById('callModalNum');
    var qrEl = document.getElementById('callModalQr');
    var copyBtn = document.getElementById('callModalCopy');
    var closeC = document.getElementById('callModalClose');
    var isTouch = window.matchMedia('(hover: none) and (pointer: coarse)').matches;

    var callOpener = null;
    function openCall(from) {
      var tel = (numEl.getAttribute('href') || '').replace('tel:', '');
      if (qrEl) qrEl.src = '/qr/tel.svg?n=' + encodeURIComponent(tel);
      callOpener = from || document.activeElement;
      callModal.classList.add('open');
      callModal.setAttribute('aria-hidden', 'false');
      // Keyboard users land inside the pop-up, and stay there until it closes.
      if (closeC) closeC.focus();
    }
    function closeCall() {
      callModal.classList.remove('open');
      callModal.setAttribute('aria-hidden', 'true');
      if (callOpener && document.contains(callOpener)) callOpener.focus();
      callOpener = null;
    }
    closeC && closeC.addEventListener('click', closeCall);
    callModal.addEventListener('click', function (e) { if (e.target === callModal) closeCall(); });
    document.addEventListener('keydown', function (e) {
      if (!callModal.classList.contains('open')) return;
      if (e.key === 'Escape') { closeCall(); return; }
      if (e.key !== 'Tab') return;
      var items = Array.prototype.filter.call(
        callModal.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'),
        function (el) { return el.offsetParent !== null; });
      if (!items.length) return;
      var first = items[0], last = items[items.length - 1];
      if (!callModal.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    copyBtn && copyBtn.addEventListener('click', function () {
      var t = (numEl.textContent || '').trim();
      if (navigator.clipboard) {
        navigator.clipboard.writeText(t).then(function () {
          copyBtn.textContent = 'Copied!';
          setTimeout(function () { copyBtn.textContent = 'Copy number'; }, 1500);
        });
      }
    });

    // On desktop (no touch), intercept phone links and offer to transfer to a phone.
    // On mobile, leave tel: links alone so they open the dialler.
    if (!isTouch) {
      document.querySelectorAll('a[href^="tel:"]').forEach(function (a) {
        if (a.closest('.call-modal')) return;
        a.addEventListener('click', function (e) { e.preventDefault(); openCall(a); });
      });
    }
  }

  /* ---------- Mobile navigation ---------- */
  var toggle = document.querySelector('.nav-toggle');
  var links = document.getElementById('navlinks');
  if (toggle && links) {
    var setMenu = function (open) {
      links.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      // The open menu covers the page: stop the page behind it scrolling,
      // and hide the floating call bar.
      document.documentElement.classList.toggle('menu-open', open);
    };
    toggle.addEventListener('click', function () {
      var open = !links.classList.contains('open');
      setMenu(open);
      // The links sit before the button in the page, so take keyboard users to them.
      if (open) { var first = links.querySelector('a'); if (first) first.focus(); }
    });
    // Escape closes the menu and puts focus back on the button.
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && links.classList.contains('open')) { setMenu(false); toggle.focus(); }
    });
    // Tabbing out of the open menu closes it.
    links.addEventListener('focusout', function (e) {
      if (links.classList.contains('open') && e.relatedTarget && !links.contains(e.relatedTarget) && e.relatedTarget !== toggle) setMenu(false);
    });
    // Back to a wide screen: the menu isn't a pop-out any more.
    window.addEventListener('resize', function () {
      if (links.classList.contains('open') && getComputedStyle(toggle).display === 'none') setMenu(false);
    });
  }

  /* ---------- AI chat assistant ---------- */
  var chatBtn = document.getElementById('venzaChatBtn');
  var chatPanel = document.getElementById('venzaChat');
  if (chatBtn && chatPanel) {
    var log = document.getElementById('venzaChatLog');
    var form = document.getElementById('venzaChatForm');
    var input = document.getElementById('venzaChatInput');
    var closeBtn = document.getElementById('venzaChatClose');
    var history = [];
    var greeted = false;
    var isFile = location.protocol === 'file:';

    function add(role, text) {
      var row = document.createElement('div');
      row.className = 'venza-msg venza-msg--' + role;
      row.textContent = text;
      log.appendChild(row);
      log.scrollTop = log.scrollHeight;
      return row;
    }

    function openChat() {
      chatPanel.classList.add('open');
      chatPanel.setAttribute('aria-hidden', 'false');
      chatBtn.setAttribute('aria-expanded', 'true');
      if (!greeted) {
        add('bot', "Hello! I'm the Venza Care assistant. Ask me about our homes, the types of care we offer, visiting or our current jobs.");
        greeted = true;
      }
      setTimeout(function () { input && input.focus(); }, 50);
    }
    function closeChat() {
      chatPanel.classList.remove('open');
      chatPanel.setAttribute('aria-hidden', 'true');
      chatBtn.setAttribute('aria-expanded', 'false');
    }
    chatBtn.addEventListener('click', function () {
      chatPanel.classList.contains('open') ? closeChat() : openChat();
    });
    closeBtn && closeBtn.addEventListener('click', closeChat);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && chatPanel.classList.contains('open')) closeChat();
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var text = (input.value || '').trim();
      if (!text) return;
      add('user', text);
      history.push({ role: 'user', content: text });
      input.value = '';

      if (isFile) {
        add('bot', 'The live assistant runs on the published website. This is a static preview, so I can’t answer here — but everything I’d use is on these pages.');
        return;
      }

      var typing = add('bot', '…');
      typing.classList.add('venza-msg--typing');

      fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: history }),
      })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (res) {
          typing.remove();
          var msg = res.d && (res.d.reply || res.d.error) || 'Sorry, something went wrong.';
          add('bot', msg);
          if (res.ok && res.d && res.d.reply) history.push({ role: 'assistant', content: res.d.reply });
        })
        .catch(function () {
          typing.remove();
          add('bot', 'Sorry, I could not reach the assistant. Please try again, or call us.');
        });
    });
  }

  /* ---------- Messages shown after sending a form ----------
     A thank-you or error that's already in the page when it loads isn't read
     out, and on a phone it can sit below the screen. Move focus to it, which
     brings it into view and has screen readers read it. */
  var landed = Array.prototype.filter.call(document.querySelectorAll('[data-focus-on-load]'), function (el) { return el.offsetParent !== null; })[0];
  if (landed) {
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setTimeout(function () {
      landed.focus({ preventScroll: true });
      landed.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
    }, 60);
  }

  /* ---------- Home page section tabs: fade the edge that has more ---------- */
  var tabList = document.querySelector('.home-tabs__list');
  if (tabList) {
    var syncFade = function () {
      var max = tabList.scrollWidth - tabList.clientWidth;
      tabList.classList.toggle('fade-l', tabList.scrollLeft > 4);
      tabList.classList.toggle('fade-r', max > 4 && tabList.scrollLeft < max - 4);
    };
    syncFade();
    tabList.addEventListener('scroll', syncFade, { passive: true });
    window.addEventListener('resize', syncFade);
  }

  /* ---------- Home gallery lightbox ---------- */
  var items = Array.prototype.slice.call(document.querySelectorAll('.gallery-item'));
  var lightbox = document.getElementById('lightbox');
  if (items.length && lightbox) {
    var img = lightbox.querySelector('.lightbox__img');
    var btnClose = lightbox.querySelector('.lightbox__close');
    var btnPrev = lightbox.querySelector('.lightbox__prev');
    var btnNext = lightbox.querySelector('.lightbox__next');
    var current = 0, opener = null;
    lightbox.setAttribute('role', 'dialog');
    lightbox.setAttribute('aria-modal', 'true');
    lightbox.setAttribute('aria-label', 'Photos');

    function show(i) {
      current = (i + items.length) % items.length;
      img.src = items[current].getAttribute('data-full');
      img.alt = (items[current].querySelector('img') || {}).alt || img.alt;
    }
    function open(i) {
      show(i);
      lightbox.classList.add('open');
      lightbox.setAttribute('aria-hidden', 'false');
      document.body.style.overflow = 'hidden';
      opener = document.activeElement;
      btnClose && btnClose.focus();
    }
    function close() {
      lightbox.classList.remove('open');
      lightbox.setAttribute('aria-hidden', 'true');
      document.body.style.overflow = '';
      if (opener && opener.focus) opener.focus();
    }

    items.forEach(function (el, i) {
      el.addEventListener('click', function () { open(i); });
    });
    // "See all N photos" (phones show only the first few) opens the viewer.
    document.querySelectorAll('[data-gallery-all]').forEach(function (b) {
      b.addEventListener('click', function () { open(0); });
    });
    btnClose && btnClose.addEventListener('click', close);
    btnPrev && btnPrev.addEventListener('click', function () { show(current - 1); });
    btnNext && btnNext.addEventListener('click', function () { show(current + 1); });
    lightbox.addEventListener('click', function (e) {
      if (e.target === lightbox) close();
    });
    document.addEventListener('keydown', function (e) {
      if (!lightbox.classList.contains('open')) return;
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowLeft') show(current - 1);
      if (e.key === 'ArrowRight') show(current + 1);
      // Keep Tab inside the viewer while it's open.
      if (e.key === 'Tab') {
        var f = [btnClose, btnPrev, btnNext].filter(function (b) { return b && b.offsetParent !== null; });
        if (!f.length) return;
        var i = f.indexOf(document.activeElement);
        e.preventDefault();
        f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
      }
    });
  }
})();

/* ---------- Instant visit booking: pick a day, then a time ---------- */
(function () {
  var form = document.getElementById('bookForm');
  if (!form) return;
  var dayBar = form.querySelector('.book-days');
  var chips = Array.prototype.slice.call(form.querySelectorAll('.book-day'));
  var groups = Array.prototype.slice.call(form.querySelectorAll('.book-times'));
  if (!dayBar || !chips.length) return;
  dayBar.hidden = false; // without JavaScript every day's times are simply listed
  form.classList.add('is-enhanced');

  function show(date, clear) {
    chips.forEach(function (c) {
      var on = c.getAttribute('data-day') === date;
      c.classList.toggle('is-on', on);
      c.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    groups.forEach(function (g) {
      var on = g.getAttribute('data-times') === date;
      g.hidden = !on;
      if (!on && clear) g.querySelectorAll('input').forEach(function (i) { i.checked = false; });
    });
  }
  chips.forEach(function (c) {
    c.addEventListener('click', function () { show(c.getAttribute('data-day'), true); });
  });
  var start = form.querySelector('.book-day.is-on') || chips[0];
  show(start.getAttribute('data-day'), false);

  form.addEventListener('submit', function () {
    var btn = document.getElementById('bookBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Booking…'; }
  });
})();

/* ---------- Compare homes ----------
   Up to three homes, remembered in this browser (if storage is allowed) and
   shown in a small bar while you browse. The compare page's address holds the
   same list, so it can be shared. */
(function () {
  'use strict';
  var KEY = 'venzaCompare', MAX = 3;
  function load() { try { var v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v.filter(function (x) { return x && x.id; }).slice(0, MAX) : []; } catch (e) { return []; } }
  function save(list) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) {} }
  var list = load();

  // On the compare page the address wins: it's what's on screen.
  var page = document.querySelector('[data-compare-page]');
  if (page) {
    if (/[?&]clear=1/.test(location.search)) { list = []; save(list); return; }
    var onPage = page.getAttribute('data-compare-page');
    if (!onPage && list.length && !/[?&]h=/.test(location.search)) { location.replace('/compare?h=' + list.map(function (x) { return encodeURIComponent(x.id); }).join(',')); return; }
    var names = {};
    document.querySelectorAll('.cmp-names th > a:first-child').forEach(function (a) { names[a.getAttribute('href').split('/').pop()] = a.textContent.trim(); });
    list = onPage ? onPage.split(',').map(function (id) { return { id: id, name: names[id] || id }; }) : [];
    save(list);
    return;
  }

  var buttons = Array.prototype.slice.call(document.querySelectorAll('[data-compare]'));
  if (!buttons.length) return;

  var tray = document.createElement('div');
  tray.className = 'compare-tray'; tray.setAttribute('role', 'region'); tray.setAttribute('aria-label', 'Homes to compare');
  tray.innerHTML = '<div class="compare-tray__in"><p class="compare-tray__label"></p><ul class="compare-tray__chips"></ul><div class="compare-tray__btns"><button type="button" class="compare-tray__clear">Clear</button><a class="btn btn--sm compare-tray__go" href="/compare">Compare</a></div></div><p class="sr-only" role="status" aria-live="polite"></p>';
  document.body.appendChild(tray);
  var live = tray.querySelector('[role="status"]');
  var x = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  function esc(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

  function has(id) { return list.some(function (x) { return x.id === id; }); }
  function remove(id) { var it = list.filter(function (x) { return x.id === id; })[0]; list = list.filter(function (x) { return x.id !== id; }); save(list); render(); if (it) live.textContent = it.name + ' removed from compare.'; }
  function render() {
    buttons.forEach(function (b) {
      var on = has(b.getAttribute('data-compare'));
      b.hidden = false;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.firstChild.nodeValue = on ? 'Added to compare' : 'Compare';
    });
    tray.hidden = !list.length;
    document.body.classList.toggle('has-compare-tray', !!list.length);
    tray.querySelector('.compare-tray__label').textContent = list.length + ' of ' + MAX + ' homes';
    var chips = list.map(function (h) { return '<li>' + esc(h.name) + '<button type="button" data-remove="' + esc(h.id) + '" aria-label="Remove ' + esc(h.name) + '">' + x + '</button></li>'; });
    if (list.length < MAX) chips.push('<li class="compare-tray__slot" aria-hidden="true">' + (list.length < 2 ? 'Add another home' : 'Add one more (optional)') + '</li>');
    tray.querySelector('.compare-tray__chips').innerHTML = chips.join('');
    var go = tray.querySelector('.compare-tray__go');
    go.href = '/compare?h=' + list.map(function (x) { return encodeURIComponent(x.id); }).join(',');
    go.textContent = list.length > 1 ? 'Compare ' + list.length + ' homes' : 'Compare';
  }
  tray.addEventListener('click', function (e) { var r = e.target.closest('[data-remove]'); if (r) remove(r.getAttribute('data-remove')); });
  buttons.forEach(function (b) {
    b.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      var id = b.getAttribute('data-compare'), name = b.getAttribute('data-compare-name');
      if (has(id)) { remove(id); return; }
      if (list.length >= MAX) { live.textContent = 'You can compare up to ' + MAX + ' homes. Remove one first.'; tray.classList.add('is-full'); setTimeout(function () { tray.classList.remove('is-full'); }, 2000); return; }
      list.push({ id: id, name: name }); live.textContent = name + ' added to compare. ' + list.length + ' of ' + MAX + ' chosen.';
      save(list); render();
    });
  });
  tray.querySelector('.compare-tray__clear').addEventListener('click', function () { list = []; save(list); render(); live.textContent = 'Compare list cleared.'; });
  render();
})();

/* Gallery photos below the first few load as they come near the screen. */
(function () {
  var lazy = Array.prototype.slice.call(document.querySelectorAll('.gallery-item[data-bg]'));
  if (!lazy.length) return;
  var show = function (el) { el.style.backgroundImage = "url('" + el.getAttribute('data-bg') + "')"; el.removeAttribute('data-bg'); };
  if (!('IntersectionObserver' in window)) { lazy.forEach(show); return; }
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) { show(e.target); io.unobserve(e.target); } });
  }, { rootMargin: '400px 0px' });
  lazy.forEach(function (el) { io.observe(el); });
  // Printing shows every photo.
  window.addEventListener('beforeprint', function () { lazy.forEach(function (el) { if (el.hasAttribute('data-bg')) show(el); }); });
})();
