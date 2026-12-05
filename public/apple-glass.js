'use strict';

/*
 * Luit Club — Frost Veil Liquid Glass behaviour (charles-liquid-glass)
 * Measures element shorter side (--side) for proportional Frost Veil optics,
 * tracks desktop cursor specular rim lighting & mobile dock minimization.
 */
(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const reduceTransparency = window.matchMedia('(prefers-reduced-transparency: reduce)');
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');

  const interactiveSelector = '.apple-glass-interactive';
  const frostSurfaceSelector = '.liquid-frost, .apple-glass-sheet, .register-frost-page > .success-wrap, .run-visual figcaption.apple-glass-badge';
  let activeEl = null;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let pointerRaf = 0;

  let touchGlowTimer = 0;

  function syncFrostSide(el) {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const shorter = Math.min(rect.width, rect.height);
    if (shorter >= 48) {
      el.style.setProperty('--side', `${shorter.toFixed(1)}px`);
    }
  }

  const frostSurfaces = [...document.querySelectorAll(frostSurfaceSelector)];
  for (const el of frostSurfaces) syncFrostSide(el);
  if ('ResizeObserver' in window && frostSurfaces.length) {
    const surfaceObserver = new ResizeObserver((entries) => {
      for (const entry of entries) syncFrostSide(entry.target);
    });
    for (const el of frostSurfaces) surfaceObserver.observe(el);
  }

  function applyLightProps(el, x, y) {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const relX = ((x - rect.left) / rect.width) * 100;
    const relY = ((y - rect.top) / rect.height) * 100;
    const dx = x - (rect.left + rect.width * 0.5);
    const dy = y - (rect.top + rect.height * 0.5);
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
    el.style.setProperty('--lg-x', `${Math.max(0, Math.min(100, relX)).toFixed(1)}%`);
    el.style.setProperty('--lg-y', `${Math.max(0, Math.min(100, relY)).toFixed(1)}%`);
    el.style.setProperty('--lg-angle', `${deg.toFixed(1)}deg`);
  }

  function clearLightProps(el) {
    if (!el) return;
    el.style.removeProperty('--lg-x');
    el.style.removeProperty('--lg-y');
    el.style.removeProperty('--lg-angle');
  }

  function updateInteractiveLight() {
    pointerRaf = 0;
    if (!activeEl || reduceMotion.matches || reduceTransparency.matches) return;
    applyLightProps(activeEl, lastPointerX, lastPointerY);
    const group = activeEl.closest('.apple-glass-container');
    if (group) {
      for (const peer of group.querySelectorAll(interactiveSelector)) {
        if (peer !== activeEl) applyLightProps(peer, lastPointerX, lastPointerY);
      }
    }
  }

  function clearContainerPeers(el) {
    const group = el?.closest('.apple-glass-container');
    if (group) {
      for (const peer of group.querySelectorAll(interactiveSelector)) clearLightProps(peer);
    } else {
      clearLightProps(el);
    }
  }

  if (finePointer.matches) {
    document.addEventListener(
      'pointermove',
      (event) => {
        if (reduceMotion.matches || reduceTransparency.matches) return;
        const target = event.target instanceof Element ? event.target.closest(interactiveSelector) : null;
        if (activeEl && activeEl !== target) {
          if (activeEl.closest('.apple-glass-container') !== target?.closest('.apple-glass-container')) {
            clearContainerPeers(activeEl);
          } else {
            clearLightProps(activeEl);
          }
        }
        activeEl = target;
        if (!activeEl) return;
        lastPointerX = event.clientX;
        lastPointerY = event.clientY;
        if (!pointerRaf) pointerRaf = requestAnimationFrame(updateInteractiveLight);
      },
      { passive: true }
    );

    document.addEventListener(
      'pointerleave',
      () => {
        if (!activeEl) return;
        clearContainerPeers(activeEl);
        activeEl = null;
      },
      { passive: true }
    );
  }

  /* Touch illumination & release bounce for mobile (.interactive() on touch) */
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (event.pointerType === 'mouse' || reduceMotion.matches || reduceTransparency.matches) return;
      const target = event.target instanceof Element ? event.target.closest(interactiveSelector) : null;
      if (!target) return;
      clearTimeout(touchGlowTimer);
      activeEl = target;
      lastPointerX = event.clientX;
      lastPointerY = event.clientY;
      updateInteractiveLight();
      target.classList.add('is-touched');
      touchGlowTimer = setTimeout(() => {
        target.classList.remove('is-touched');
        clearContainerPeers(target);
        if (activeEl === target) activeEl = null;
      }, 360);
    },
    { passive: true }
  );

  /* Scroll-reactive rim shimmer, brand wordmark collapse, & mobile dock minimize */
  const mobileDock = document.querySelector('.mobile-register');
  const brand = document.querySelector('.site-header .brand.apple-glass');
  const wordmark = brand ? brand.querySelector('.brand-wordmark') : null;
  const menuToggle = document.getElementById('menu-toggle');
  const hero = document.querySelector('.hero, .registration-story');
  const rootStyle = document.documentElement.style;
  let lastY = window.scrollY || 0;
  let scrollAnchorY = lastY;
  let lastDir = 0; // 1 = down, -1 = up
  let maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  let heroHeight = hero ? Math.max(hero.offsetHeight, 1) : window.innerHeight;

  function updateScrollBounds() {
    maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    heroHeight = hero ? Math.max(hero.offsetHeight, 1) : window.innerHeight;
  }

  function measureWordmark() {
    if (!brand || !wordmark) return;
    const wasCompact = brand.classList.contains('is-compact');
    if (wasCompact) brand.classList.remove('is-compact');
    const width = Math.ceil(wordmark.scrollWidth);
    if (width > 0) brand.style.setProperty('--wordmark-w', `${width}px`);
    if (wasCompact) brand.classList.add('is-compact');
  }

  if (brand && wordmark) {
    measureWordmark();
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(measureWordmark).catch(() => {});
    }
    window.addEventListener(
      'resize',
      () => {
        measureWordmark();
        updateScrollBounds();
      },
      { passive: true }
    );
    setTimeout(() => {
      measureWordmark();
      brand.classList.add('is-scroll-ready');
    }, 1550);
  } else {
    window.addEventListener('resize', updateScrollBounds, { passive: true });
  }
  window.addEventListener('load', updateScrollBounds, { passive: true });
  if ('ResizeObserver' in window && document.body) {
    new ResizeObserver(updateScrollBounds).observe(document.body);
  }

  if (menuToggle && brand) {
    menuToggle.addEventListener('click', () => {
      brand.classList.add('is-scroll-ready');
      brand.classList.remove('is-compact');
    });
  }

  function handleScroll() {
    const y = window.scrollY || 0;
    const delta = y - lastY;
    if (delta > 0 && lastDir !== 1) {
      scrollAnchorY = lastY;
      lastDir = 1;
    } else if (delta < 0 && lastDir !== -1) {
      scrollAnchorY = lastY;
      lastDir = -1;
    }

    if (!reduceMotion.matches && !reduceTransparency.matches) {
      const shimmerDeg = 121 + Math.sin(y * 0.0045) * 28;
      rootStyle.setProperty('--lg-scroll-angle', `${shimmerDeg.toFixed(1)}deg`);
    }

    if (!reduceMotion.matches) {
      const heroProgress = Math.max(0, Math.min(1, y / heroHeight));
      rootStyle.setProperty('--hero-scroll', heroProgress.toFixed(4));
      const scrollRatio = maxScroll > 0 ? Math.max(0, Math.min(1, y / maxScroll)) : 0;
      rootStyle.setProperty('--scroll-progress', scrollRatio.toFixed(4));
    }

    const nearTop = y < 72;
    const nearBottom = maxScroll > 0 && y > maxScroll - 140;
    const menuOpen = Boolean(document.querySelector('.main-nav.is-open'));
    const dialogOpen = Boolean(document.querySelector('dialog[open]'));
    const scrolledDownEnough = delta >= 0 && y - scrollAnchorY >= 16 && y > 100;
    const scrolledUpEnough = delta < 0 && scrollAnchorY - y >= 12;

    if (mobileDock) {
      if (reduceMotion.matches || nearTop || nearBottom || menuOpen || dialogOpen || scrolledUpEnough) {
        mobileDock.classList.remove('is-minimized');
      } else if (scrolledDownEnough) {
        mobileDock.classList.add('is-minimized');
      }
    }

    if (brand && wordmark) {
      if (reduceMotion.matches || nearTop || nearBottom || menuOpen || dialogOpen || scrolledUpEnough) {
        brand.classList.remove('is-compact');
      } else if (scrolledDownEnough) {
        if (!brand.classList.contains('is-scroll-ready')) {
          measureWordmark();
          brand.classList.add('is-scroll-ready');
        }
        brand.classList.add('is-compact');
      }
    }

    lastY = y;
  }

  window.addEventListener('scroll', handleScroll, { passive: true });
})();
