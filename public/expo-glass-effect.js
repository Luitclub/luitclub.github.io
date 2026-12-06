'use strict';

/*
 * Luit Club — expo-glass-effect Web Adapter
 * Mirrors Expo's expo-glass-effect API and behavior on the web:
 *   - GlassView styles: 'regular' | 'clear' | 'none' (+ animated config { style, animate, animationDuration })
 *   - tintColor (--expo-glass-tint), isInteractive, colorScheme ('auto' | 'light' | 'dark')
 *   - GlassContainer proximity coupling via spacing threshold (UIGlassContainerEffect behavior)
 *   - isLiquidGlassAvailable() & isGlassEffectAPIAvailable()
 *   - Adaptive scroll shimmer, brand collapse & mobile action dock minimization
 */
(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const reduceTransparency = window.matchMedia('(prefers-reduced-transparency: reduce)');
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');

  const GLASS_VIEW_SELECTOR = '.apple-glass, .expo-glass-view, [data-glass-effect]';
  const INTERACTIVE_SELECTOR = '.apple-glass-interactive, [data-glass-interactive="true"]';
  const CONTAINER_SELECTOR = '.apple-glass-container, [data-glass-container]';
  const DEFAULT_CONTAINER_SPACING = 48;

  let activeEl = null;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let pointerRaf = 0;
  let touchGlowTimer = 0;

  function supportsBackdropFilter() {
    if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return false;
    return CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)');
  }

  function isGlassEffectAPIAvailable() {
    return typeof window !== 'undefined' && typeof document !== 'undefined' && typeof CSS !== 'undefined';
  }

  function isLiquidGlassAvailable() {
    return isGlassEffectAPIAvailable() && supportsBackdropFilter() && !reduceTransparency.matches;
  }

  function clamp(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

  function rectEdgeDistance(a, b) {
    const dx = Math.max(0, b.left - a.right, a.left - b.right);
    const dy = Math.max(0, b.top - a.bottom, a.top - b.bottom);
    return Math.hypot(dx, dy);
  }

  function applyTintColor(el, color) {
    if (!el) return;
    const value = typeof color === 'string' ? color.trim() : '';
    if (!value || value === 'none' || value === 'transparent') {
      el.removeAttribute('data-glass-tint');
      el.style.removeProperty('--expo-glass-tint');
      return;
    }
    el.setAttribute('data-glass-tint', value);
    el.style.setProperty('--expo-glass-tint', value);
  }

  function setStyle(el, styleOrConfig) {
    if (!el) return;
    let nextStyle = 'regular';
    let animate = false;
    let animationDuration = 0.35;

    if (typeof styleOrConfig === 'string') {
      nextStyle = styleOrConfig;
    } else if (styleOrConfig && typeof styleOrConfig === 'object') {
      nextStyle = styleOrConfig.style || 'regular';
      animate = Boolean(styleOrConfig.animate);
      if (typeof styleOrConfig.animationDuration === 'number' && styleOrConfig.animationDuration > 0) {
        animationDuration = styleOrConfig.animationDuration;
      }
    }

    if (nextStyle !== 'regular' && nextStyle !== 'clear' && nextStyle !== 'none') {
      nextStyle = 'regular';
    }

    if (animate && !reduceMotion.matches) {
      el.setAttribute('data-glass-animate', 'true');
      el.style.setProperty('--expo-glass-duration', `${animationDuration}s`);
    } else {
      el.removeAttribute('data-glass-animate');
      el.style.removeProperty('--expo-glass-duration');
    }

    el.setAttribute('data-glass-style', nextStyle);
    el.classList.toggle('apple-glass-clear', nextStyle === 'clear');
    el.classList.toggle('expo-glass-none', nextStyle === 'none');
  }

  function setInteractive(el, enabled) {
    if (!el) return;
    const isOn = Boolean(enabled);
    el.setAttribute('data-glass-interactive', isOn ? 'true' : 'false');
    el.classList.toggle('apple-glass-interactive', isOn);
  }

  function setColorScheme(el, scheme) {
    if (!el) return;
    const normalized = scheme === 'light' || scheme === 'dark' ? scheme : 'auto';
    if (normalized === 'auto') {
      el.removeAttribute('data-glass-scheme');
    } else {
      el.setAttribute('data-glass-scheme', normalized);
    }
  }

  function hydrateGlassNode(el) {
    if (!(el instanceof Element)) return;
    if (el.hasAttribute('data-glass-tint')) {
      applyTintColor(el, el.getAttribute('data-glass-tint'));
    }
    if (!el.hasAttribute('data-glass-style') && el.classList.contains('apple-glass')) {
      el.setAttribute('data-glass-style', el.classList.contains('apple-glass-clear') ? 'clear' : 'regular');
    }
    if (el.getAttribute('data-glass-interactive') === 'true' && !el.classList.contains('apple-glass-interactive')) {
      el.classList.add('apple-glass-interactive');
    }
  }

  function hydrateAllGlass(root = document) {
    if (!(root instanceof Document || root instanceof Element)) return;
    if (root instanceof Element && root.matches(GLASS_VIEW_SELECTOR)) {
      hydrateGlassNode(root);
    }
    for (const el of root.querySelectorAll(GLASS_VIEW_SELECTOR)) {
      hydrateGlassNode(el);
    }
  }

  function applyLightProps(el, x, y, proximity = 1) {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const relX = ((x - rect.left) / rect.width) * 100;
    const relY = ((y - rect.top) / rect.height) * 100;
    const dx = x - (rect.left + rect.width * 0.5);
    const dy = y - (rect.top + rect.height * 0.5);
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
    el.style.setProperty('--lg-x', `${clamp(relX, 0, 100).toFixed(1)}%`);
    el.style.setProperty('--lg-y', `${clamp(relY, 0, 100).toFixed(1)}%`);
    el.style.setProperty('--lg-angle', `${deg.toFixed(1)}deg`);
    el.style.setProperty('--lg-proximity', clamp(proximity, 0, 1).toFixed(3));
  }

  function clearLightProps(el) {
    if (!el) return;
    el.classList.remove('is-glass-neighbor');
    el.style.removeProperty('--lg-x');
    el.style.removeProperty('--lg-y');
    el.style.removeProperty('--lg-angle');
    el.style.removeProperty('--lg-proximity');
  }

  function containerSpacingOf(container) {
    if (!container) return DEFAULT_CONTAINER_SPACING;
    const raw = Number(container.getAttribute('data-glass-spacing'));
    return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_CONTAINER_SPACING;
  }

  function updateInteractiveLight() {
    pointerRaf = 0;
    if (!activeEl || reduceMotion.matches || reduceTransparency.matches) return;
    applyLightProps(activeEl, lastPointerX, lastPointerY, 1);

    const group = activeEl.closest(CONTAINER_SELECTOR);
    if (!group) return;

    const spacing = containerSpacingOf(group);
    const activeRect = activeEl.getBoundingClientRect();
    const reach = Math.max(spacing * 2.5, 16);

    for (const peer of group.querySelectorAll(GLASS_VIEW_SELECTOR)) {
      if (peer === activeEl) continue;
      if (peer.getAttribute('data-glass-style') === 'none' || peer.classList.contains('expo-glass-none')) {
        clearLightProps(peer);
        continue;
      }
      const peerRect = peer.getBoundingClientRect();
      if (!peerRect.width || !peerRect.height) continue;
      const edgeGap = rectEdgeDistance(activeRect, peerRect);
      if (spacing <= 0 || edgeGap > reach) {
        clearLightProps(peer);
        continue;
      }
      const proximity = clamp(1 - edgeGap / reach, 0, 1);
      peer.classList.toggle('is-glass-neighbor', proximity > 0.08);
      applyLightProps(peer, lastPointerX, lastPointerY, proximity);
    }
  }

  function clearContainerPeers(el) {
    const group = el?.closest(CONTAINER_SELECTOR);
    if (group) {
      for (const peer of group.querySelectorAll(GLASS_VIEW_SELECTOR)) clearLightProps(peer);
    } else {
      clearLightProps(el);
    }
  }

  hydrateAllGlass(document);

  if ('MutationObserver' in window && document.body) {
    const mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node instanceof Element) hydrateAllGlass(node);
        }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  if (finePointer.matches) {
    document.addEventListener(
      'pointermove',
      (event) => {
        if (reduceMotion.matches || reduceTransparency.matches) return;
        const target = event.target instanceof Element ? event.target.closest(INTERACTIVE_SELECTOR) : null;
        if (activeEl && activeEl !== target) {
          if (activeEl.closest(CONTAINER_SELECTOR) !== target?.closest(CONTAINER_SELECTOR)) {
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

  /* Interactive glass touch illumination & spring compression (UIGlassEffect.isInteractive) */
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (event.pointerType === 'mouse' || reduceMotion.matches || reduceTransparency.matches) return;
      const target = event.target instanceof Element ? event.target.closest(INTERACTIVE_SELECTOR) : null;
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
  let lastDir = 0;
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

  window.ExpoGlassEffect = {
    isLiquidGlassAvailable,
    isGlassEffectAPIAvailable,
    setStyle,
    setTintColor: applyTintColor,
    setInteractive,
    setColorScheme,
    applyGlassView(el, options = {}) {
      if (!el) return;
      el.classList.add('apple-glass', 'expo-glass-view');
      el.setAttribute('data-glass-effect', '');
      if (options.glassEffectStyle !== undefined) setStyle(el, options.glassEffectStyle);
      if (options.tintColor !== undefined) applyTintColor(el, options.tintColor);
      if (options.isInteractive !== undefined) setInteractive(el, options.isInteractive);
      if (options.colorScheme !== undefined) setColorScheme(el, options.colorScheme);
    },
    attachContainer(el, options = {}) {
      if (!el) return;
      el.classList.add('apple-glass-container', 'expo-glass-container');
      el.setAttribute('data-glass-container', '');
      if (typeof options.spacing === 'number') {
        el.setAttribute('data-glass-spacing', String(options.spacing));
      }
      hydrateAllGlass(el);
    },
  };
})();
