'use strict';

/*
 * Luit Club — Apple Liquid Glass behaviour
 * Specular rim lighting for floating navigation controls and scroll-adaptive
 * minimization for the mobile bottom action dock (.tabBarMinimizeBehavior).
 */
(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const reduceTransparency = window.matchMedia('(prefers-reduced-transparency: reduce)');
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');

  const interactiveSelector = '.apple-glass-interactive';
  let activeEl = null;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let pointerRaf = 0;

  function updateInteractiveLight() {
    pointerRaf = 0;
    if (!activeEl || reduceMotion.matches || reduceTransparency.matches) return;
    const rect = activeEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const relX = ((lastPointerX - rect.left) / rect.width) * 100;
    const relY = ((lastPointerY - rect.top) / rect.height) * 100;
    const dx = lastPointerX - (rect.left + rect.width * 0.5);
    const dy = lastPointerY - (rect.top + rect.height * 0.5);
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
    activeEl.style.setProperty('--lg-x', `${Math.max(0, Math.min(100, relX)).toFixed(1)}%`);
    activeEl.style.setProperty('--lg-y', `${Math.max(0, Math.min(100, relY)).toFixed(1)}%`);
    activeEl.style.setProperty('--lg-angle', `${deg.toFixed(1)}deg`);
  }

  if (finePointer.matches) {
    document.addEventListener(
      'pointermove',
      (event) => {
        if (reduceMotion.matches || reduceTransparency.matches) return;
        const target = event.target instanceof Element ? event.target.closest(interactiveSelector) : null;
        if (activeEl && activeEl !== target) {
          activeEl.style.removeProperty('--lg-x');
          activeEl.style.removeProperty('--lg-y');
          activeEl.style.removeProperty('--lg-angle');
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
        activeEl.style.removeProperty('--lg-x');
        activeEl.style.removeProperty('--lg-y');
        activeEl.style.removeProperty('--lg-angle');
        activeEl = null;
      },
      { passive: true }
    );
  }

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
      const shimmerDeg = 135 + Math.sin(y * 0.0045) * 28;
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
