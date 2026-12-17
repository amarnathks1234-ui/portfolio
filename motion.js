/* =====================================================================
   motion.js — scroll choreography and interaction
   Dependency-free. Works with the existing markup; it never changes
   copy, only wraps words in spans so they can be revealed.

   - Headline word-mask reveals (hero + section titles)
   - About paragraph: words brighten as you read down the page
   - Scroll-linked depth: hero recedes, titles and project labels drift
   - 3D card tilt on desktop pointers (services, projects, approach)
   - Skills: cards sit on stepped planes that reveal depth on hover
   - Touch devices: cards curve gently with scroll instead of tilt
   - Navigation: sliding indicator + working mobile menu
   Everything is skipped or reduced under prefers-reduced-motion.
   ===================================================================== */
(function () {
  'use strict';

  var ac = new AbortController();
  var sig = { signal: ac.signal };
  var mqReduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  var mqFine = window.matchMedia('(hover: hover) and (pointer: fine)');
  var mqMobile = window.matchMedia('(max-width: 768px)');
  var reduced = mqReduce.matches;
  var observers = [];

  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function on(target, type, fn, opts) {
    var o = opts || {}; o.signal = ac.signal;
    target.addEventListener(type, fn, o);
  }
  function observe(opts, cb) {
    if (!('IntersectionObserver' in window)) return null;
    var io = new IntersectionObserver(cb, opts);
    observers.push(io);
    return io;
  }

  /* ---------- text helpers ---------- */
  function eachText(el, fn) {
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(function (n) { if (n.nodeValue.trim()) fn(n); });
  }

  // Wrap each word in a mask (.w) holding the moving part (.wi)
  function splitWords(el) {
    var idx = 0;
    eachText(el, function (node) {
      var frag = document.createDocumentFragment();
      node.nodeValue.split(/(\s+)/).forEach(function (tok) {
        if (!tok) return;
        if (/^\s+$/.test(tok)) { frag.appendChild(document.createTextNode(tok)); return; }
        var w = document.createElement('span'); w.className = 'w';
        var wi = document.createElement('span'); wi.className = 'wi';
        wi.textContent = tok; wi.style.setProperty('--wi', idx++);
        w.appendChild(wi); frag.appendChild(w);
      });
      node.parentNode.replaceChild(frag, node);
    });
    el.setAttribute('data-split', '');
  }

  // Wrap each word in a span carrying its index (used for the reading-progress effect)
  function wrapWords(el) {
    var idx = 0;
    eachText(el, function (node) {
      var frag = document.createDocumentFragment();
      node.nodeValue.split(/(\s+)/).forEach(function (tok) {
        if (!tok) return;
        if (/^\s+$/.test(tok)) { frag.appendChild(document.createTextNode(tok)); return; }
        var s = document.createElement('span'); s.className = 'sw';
        s.textContent = tok; s.style.setProperty('--i', idx++);
        frag.appendChild(s);
      });
      node.parentNode.replaceChild(frag, node);
    });
    el.style.setProperty('--n', idx);
  }

  /* ---------- 1. headlines ---------- */
  var heroTitles = $$('.hero-title');
  var sectionTitles = $$('.section-title, .contact-left h2');

  if (!reduced) {
    heroTitles.forEach(splitWords);
    sectionTitles.forEach(splitWords);

    var revealHero = function () {
      heroTitles.forEach(function (h) {
        h.style.setProperty('--base', '260ms');
        h.classList.add('words-in');
      });
    };
    var fontsReady = (document.fonts && document.fonts.ready) ? Promise.race([
      document.fonts.ready,
      new Promise(function (r) { setTimeout(r, 1200); })
    ]) : Promise.resolve();
    fontsReady.then(function () { requestAnimationFrame(revealHero); });

    var titleIO = observe({ threshold: 0.4 }, function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        en.target.style.setProperty('--base', '120ms');
        en.target.classList.add('words-in');
        titleIO.unobserve(en.target);
      });
    });
    if (titleIO) sectionTitles.forEach(function (t) { titleIO.observe(t); });
    else sectionTitles.forEach(function (t) { t.classList.add('words-in'); });
  }

  /* ---------- 2. About: reading progress ---------- */
  var about = $('.about-desc');
  if (about && !reduced) wrapWords(about);

  /* ---------- 3. scroll-linked depth (one batched rAF) ---------- */
  var home = $('#home');
  var parallaxEls = [];
  $$('.section-header').forEach(function (el) { parallaxEls.push({ el: el, k: 0.07 }); });
  $$('.project-thumb-label').forEach(function (el) { parallaxEls.push({ el: el, k: 0.14 }); });
  $$('.project-thumb-label').forEach(function (el) { el.style.willChange = 'transform'; });

  var curveCards = [];
  function setupCurve() {
    curveCards = [];
    $$('.service-card, .skill-card, .project-card, .approach-card').forEach(function (c) {
      var want = !mqFine.matches && !reduced;
      c.classList.toggle('curve', want);
      if (want) curveCards.push(c);
      else { c.style.removeProperty('--rx'); c.classList.remove('curving'); }
    });
  }
  setupCurve();

  var ticking = false, lastHp = -1, lastP = -1;
  function frame() {
    ticking = false;
    var vh = window.innerHeight, sy = window.scrollY;
    var heroH = home ? home.offsetHeight : 1;

    // reads
    var aRect = (about && !reduced) ? about.getBoundingClientRect() : null;
    var pr = [];
    var i, r, cy;
    if (!reduced) {
      for (i = 0; i < parallaxEls.length; i++) {
        r = parallaxEls[i].el.getBoundingClientRect();
        pr.push(r.bottom > -200 && r.top < vh + 200 ? ((r.top + r.height / 2) - vh / 2) : null);
      }
    }
    var cr = [];
    for (i = 0; i < curveCards.length; i++) {
      r = curveCards[i].getBoundingClientRect();
      cr.push(r.bottom > -100 && r.top < vh + 100 ? ((r.top + r.height / 2) - vh / 2) / (vh / 2) : null);
    }

    // writes
    var hp = clamp(sy / (heroH * 0.8), 0, 1);
    if (home && Math.abs(hp - lastHp) > 0.001) { home.style.setProperty('--hp', hp.toFixed(4)); lastHp = hp; }
    if (aRect) {
      var p = clamp((vh * 0.88 - aRect.top) / (vh * 0.33 + aRect.height), 0, 1);
      if (Math.abs(p - lastP) > 0.002) { about.style.setProperty('--p', p.toFixed(4)); lastP = p; }
    }
    for (i = 0; i < pr.length; i++) {
      if (pr[i] === null) continue;
      parallaxEls[i].el.style.transform = 'translate3d(0,' + clamp(-pr[i] * parallaxEls[i].k, -48, 48).toFixed(1) + 'px,0)';
    }
    for (i = 0; i < cr.length; i++) {
      if (cr[i] === null) continue;
      // flat (and crisp) through the reading zone; tips back only near the viewport edges
      var a = Math.abs(cr[i]), e = a > 0.55 ? (a - 0.55) / 0.65 : 0;
      if (e > 0) {
        curveCards[i].style.setProperty('--rx', (Math.sign(cr[i]) * clamp(e, 0, 1) * 6).toFixed(2) + 'deg');
        curveCards[i].classList.add('curving');
      } else if (curveCards[i].classList.contains('curving')) {
        curveCards[i].classList.remove('curving');
        curveCards[i].style.removeProperty('--rx');
      }
    }
  }
  function onScroll() { if (!ticking) { ticking = true; requestAnimationFrame(frame); } }
  on(window, 'scroll', onScroll, { passive: true });
  on(window, 'resize', onScroll, { passive: true });
  frame();

  /* ---------- 4. card tilt (fine pointers only) ---------- */
  function makeTilt(card, max) {
    var tx = 0, ty = 0, cx = 0, cy = 0, hv = 0, th = 0, raf = 0, rect = null, dirty = true;
    card.classList.add('tilt');

    function reset() {
      ['--rx', '--ry', '--h', '--sx'].forEach(function (p) { card.style.removeProperty(p); });
      card.classList.remove('is-live');
    }
    function loop() {
      raf = 0;
      cx += (tx - cx) * 0.16; cy += (ty - cy) * 0.16; hv += (th - hv) * 0.14;
      card.style.setProperty('--rx', (-cy * max).toFixed(2) + 'deg');
      card.style.setProperty('--ry', (cx * max).toFixed(2) + 'deg');
      card.style.setProperty('--h', hv.toFixed(3));
      card.style.setProperty('--sx', (-cx * 14).toFixed(1));
      var busy = Math.abs(tx - cx) > 0.002 || Math.abs(ty - cy) > 0.002 || Math.abs(th - hv) > 0.002;
      if (busy) raf = requestAnimationFrame(loop);
      else if (th === 0) reset();
    }
    function kick() { if (!raf) raf = requestAnimationFrame(loop); }

    on(card, 'pointerenter', function (e) {
      if (e.pointerType === 'touch') return;
      rect = card.getBoundingClientRect(); dirty = false;
      th = 1; card.classList.add('is-live'); kick();
    });
    on(card, 'pointermove', function (e) {
      if (e.pointerType === 'touch') return;
      if (dirty || !rect) { rect = card.getBoundingClientRect(); dirty = false; }
      tx = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
      ty = clamp(((e.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
      kick();
    });
    on(card, 'pointerleave', function () { tx = 0; ty = 0; th = 0; kick(); });
    on(window, 'scroll', function () { dirty = true; }, { passive: true });
  }

  function makeSkillsDepth(grid) {
    var gx = 0, gy = 0, ga = 0, tgx = 0, tgy = 0, tga = 0, raf = 0, rect = null;
    function reset() { ['--gx', '--gy', '--ga'].forEach(function (p) { grid.style.removeProperty(p); }); grid.classList.remove('is-live'); }
    function loop() {
      raf = 0;
      gx += (tgx - gx) * 0.1; gy += (tgy - gy) * 0.1; ga += (tga - ga) * 0.09;
      grid.style.setProperty('--gx', gx.toFixed(2));
      grid.style.setProperty('--gy', gy.toFixed(2));
      grid.style.setProperty('--ga', ga.toFixed(3));
      var busy = Math.abs(tgx - gx) > 0.02 || Math.abs(tgy - gy) > 0.02 || Math.abs(tga - ga) > 0.003;
      if (busy) raf = requestAnimationFrame(loop);
      else if (tga === 0) reset();
    }
    function kick() { if (!raf) raf = requestAnimationFrame(loop); }
    on(grid, 'pointerenter', function (e) { if (e.pointerType === 'touch') return; rect = grid.getBoundingClientRect(); tga = 1; grid.classList.add('is-live'); kick(); });
    on(grid, 'pointermove', function (e) {
      if (e.pointerType === 'touch') return;
      if (!rect) rect = grid.getBoundingClientRect();
      tgy = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1) * 6;
      tgx = -clamp(((e.clientY - rect.top) / rect.height) * 2 - 1, -1, 1) * 4;
      kick();
    });
    on(grid, 'pointerleave', function () { tgx = 0; tgy = 0; tga = 0; rect = null; kick(); });
  }

  if (mqFine.matches && !reduced) {
    $$('.service-card').forEach(function (c) { makeTilt(c, 7); });
    $$('.project-card').forEach(function (c) { makeTilt(c, 5.5); });
    $$('.approach-card').forEach(function (c) { makeTilt(c, 5); });
    var sg = $('.skills-grid');
    if (sg) makeSkillsDepth(sg);
  }

  /* ---------- 5. navigation ---------- */
  var nav = $('#navbar');
  var links = $('.nav-links');

  if (links && !reduced) {
    var ind = document.createElement('li');
    ind.className = 'nav-ind'; ind.setAttribute('aria-hidden', 'true'); ind.setAttribute('role', 'presentation');
    links.appendChild(ind);
    links.classList.add('has-ind');
    var hovering = false;
    var place = function (a) {
      if (!a || !a.offsetWidth) return;
      ind.style.setProperty('--x', a.offsetLeft + 'px');
      ind.style.setProperty('--w', a.offsetWidth + 'px');
    };
    var current = function () { return $('a.active', links); };
    var sync = function () {
      var a = current();
      links.classList.toggle('idle', !a);   // no active link (e.g. Contact): hide the indicator
      if (a) place(a);
    };
    sync();
    requestAnimationFrame(function () { links.classList.add('animate'); });
    on(links, 'pointerover', function (e) {
      var a = e.target.closest && e.target.closest('a');
      if (a) { hovering = true; place(a); }
    });
    on(links, 'pointerover', function (e) { if (e.target.closest && e.target.closest('a')) links.classList.remove('idle'); });
    on(links, 'pointerleave', function () { hovering = false; sync(); });
    on(links, 'focusin', function (e) { var a = e.target.closest && e.target.closest('a'); if (a) { links.classList.remove('idle'); place(a); } });
    on(links, 'focusout', function () { if (!hovering) sync(); });
    var mo = new MutationObserver(function () { if (!hovering) sync(); });
    mo.observe(links, { attributes: true, subtree: true, attributeFilter: ['class'] });
    observers.push(mo);
    if ('ResizeObserver' in window) {
      var ro = new ResizeObserver(function () { if (!hovering) sync(); });
      ro.observe(links); observers.push(ro);
    }
    on(window, 'resize', function () { if (!hovering) sync(); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (!hovering) sync(); });
  }

  var toggle = $('#navToggle');
  var menu = $('#navMenu');
  if (nav && toggle && menu) {
    var isOpen = function () { return nav.classList.contains('open'); };
    var setOpen = function (o) {
      nav.classList.toggle('open', o);
      toggle.setAttribute('aria-expanded', o ? 'true' : 'false');
    };
    on(toggle, 'click', function () { setOpen(!isOpen()); });
    on(menu, 'click', function (e) { if (e.target.closest && e.target.closest('a')) setOpen(false); });
    on(document, 'keydown', function (e) { if (e.key === 'Escape' && isOpen()) { setOpen(false); toggle.focus(); } });
    on(document, 'pointerdown', function (e) { if (isOpen() && !nav.contains(e.target)) setOpen(false); });
    var onMq = function () { if (!mqMobile.matches) setOpen(false); };
    if (mqMobile.addEventListener) mqMobile.addEventListener('change', onMq, sig);
  }

  /* ---------- 6. input mode / motion preference changes ---------- */
  function onInputChange() { setupCurve(); onScroll(); }
  if (mqFine.addEventListener) mqFine.addEventListener('change', onInputChange, sig);

  /* ---------- teardown ---------- */
  on(window, 'pagehide', function (e) {
    if (e.persisted) return;
    observers.forEach(function (o) { o.disconnect(); });
    ac.abort();
  }, { once: true });
})();
