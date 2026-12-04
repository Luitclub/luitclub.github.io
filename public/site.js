'use strict';

/* Luit Club — public site behaviour */

(function () {
  const nav = document.getElementById('main-nav');
  const toggle = document.getElementById('menu-toggle');
  const video = document.getElementById('hero-video');

  /* Mobile navigation */
  if (toggle && nav) {
    toggle.addEventListener('click', () => {
      const open = nav.classList.toggle('is-open');
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
    });
    nav.addEventListener('click', (event) => {
      if (event.target.closest('a')) {
        nav.classList.remove('is-open');
        toggle.setAttribute('aria-expanded', 'false');
      }
    });
  }

  /* Respect reduced motion for the hero video */
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (video) {
    if (reduce.matches) video.removeAttribute('autoplay');
    else {
      const play = () => {
        video.play().catch(() => {});
      };
      play();
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) video.pause();
        else play();
      });
    }
  }

  /* Scroll reveal (reusable for dynamically loaded crew posts) */
  let revealObserver = null;
  function observeReveals(scope = document) {
    const nodes = [...scope.querySelectorAll('[data-reveal]')].filter(
      (el) => el.dataset.motion !== 'visible'
    );
    if (!nodes.length || !('IntersectionObserver' in window) || reduce.matches) return;
    if (!revealObserver) {
      revealObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            entry.target.dataset.motion = 'visible';
            revealObserver.unobserve(entry.target);
          }
        },
        { rootMargin: '0px 0px -8% 0px', threshold: 0.08 }
      );
    }
    for (const el of nodes) {
      el.dataset.motion = 'pending';
      revealObserver.observe(el);
    }
  }
  observeReveals(document);

  /* Active section indicator in floating nav */
  const navLinks = [...document.querySelectorAll('.main-nav a[href*="#"]')];
  if (navLinks.length && 'IntersectionObserver' in window) {
    const sections = navLinks
      .map((link) => {
        const hash = link.getAttribute('href').split('#')[1];
        return hash ? { link, el: document.getElementById(hash) } : null;
      })
      .filter((item) => item && item.el);

    if (sections.length) {
      const navObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            for (const item of sections) {
              item.link.classList.toggle('is-active', item.el === entry.target);
            }
          }
        },
        { rootMargin: '-35% 0px -50% 0px', threshold: 0 }
      );
      for (const item of sections) navObserver.observe(item.el);
    }
  }

  /* Stat count-up animation in #the-club */
  const factsGrid = document.querySelector('.club-facts');
  if (factsGrid && 'IntersectionObserver' in window && !reduce.matches) {
    const animateValue = (el, from, to, duration, formatter) => {
      const textNode = el && el.firstChild;
      if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return;
      const start = performance.now();
      const tick = (t) => {
        const p = Math.min(1, (t - start) / duration);
        const eased = 1 - Math.pow(1 - p, 3);
        textNode.textContent = formatter(from + (to - from) * eased);
        if (p < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };

    const factsObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          factsObserver.unobserve(factsGrid);
          const strongs = factsGrid.querySelectorAll('strong');
          if (strongs[0]) animateValue(strongs[0], 0, 5, 650, (v) => String(Math.round(v)));
          if (strongs[1]) {
            animateValue(strongs[1], 0, 30, 750, (v) => `05:${String(Math.round(v)).padStart(2, '0')}`);
          }
        }
      },
      { threshold: 0.25 }
    );
    factsObserver.observe(factsGrid);
  }

  /* Subtle pointer parallax on photos */
  if (!reduce.matches && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    document.querySelectorAll('.photo-motion:not(.photo-motion-detail)').forEach((photo) => {
      photo.addEventListener('pointermove', (event) => {
        const rect = photo.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width - 0.5;
        const y = (event.clientY - rect.top) / rect.height - 0.5;
        photo.style.setProperty('--photo-tilt-x', `${(-y * 5).toFixed(2)}deg`);
        photo.style.setProperty('--photo-tilt-y', `${(x * 5).toFixed(2)}deg`);
      });
      photo.addEventListener('pointerleave', () => {
        photo.style.removeProperty('--photo-tilt-x');
        photo.style.removeProperty('--photo-tilt-y');
      });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Club posts                                                          */
  /* ------------------------------------------------------------------ */

  const mount = document.getElementById('club-posts');
  if (!mount) return;

  const reader = document.getElementById('post-reader');
  const readerTitle = document.getElementById('reader-title');
  const readerMeta = document.getElementById('reader-meta');
  const readerCover = document.getElementById('reader-cover');
  const readerBody = document.getElementById('reader-body');
  const readerClose = reader.querySelector('[data-close-reader]');

  let page = 1;
  let loading = false;

  const dateFormat = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  function formatDate(ms) {
    if (!ms) return 'From the crew';
    try {
      return dateFormat.format(new Date(ms));
    } catch {
      return 'From the crew';
    }
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  const API_BASE =
    window.location.hostname === 'luitclub.github.io'
      ? 'https://luit-club.gahorimangho.workers.dev'
      : '';

  function resolveImageUrl(url) {
    if (typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (!trimmed || /[\u0000-\u0020\u007f]|\.\./.test(trimmed)) return '';
    if (trimmed.startsWith('/uploads/')) return `${API_BASE}${trimmed}`;
    if (trimmed.startsWith('/images/')) return trimmed;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:') return parsed.href;
    } catch {}
    return '';
  }

  function coverHtml(post, className) {
    const safeSrc = resolveImageUrl(post.image_url);
    if (!safeSrc) {
      return `<span class="post-cover-placeholder ${className}" aria-hidden="true">
        <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>
      </span>`;
    }
    return `<img class="${className}" src="${escapeHtml(safeSrc)}" alt="${escapeHtml(post.image_alt || post.title)}" loading="lazy" />`;
  }

  function openPost(post) {
    readerTitle.textContent = post.title;
    readerMeta.textContent = `${post.published_at ? formatDate(post.published_at) + ' · ' : ''}Luit Club · Dibrugarh`;
    readerCover.innerHTML = resolveImageUrl(post.image_url) ? coverHtml(post, 'post-reader-cover') : '';
    readerBody.textContent = post.body || '';
    if (typeof reader.showModal === 'function') reader.showModal();
    else reader.setAttribute('open', '');
  }

  function closePost() {
    if (typeof reader.close === 'function') reader.close();
    else reader.removeAttribute('open');
  }

  if (readerClose) readerClose.addEventListener('click', closePost);
  if (reader) {
    reader.addEventListener('click', (event) => {
      if (event.target === reader) closePost();
    });
  }

  function render(data) {
    if (!data.rows.length) {
      mount.innerHTML = `<div class="posts-empty"><h3>More from the crew, soon.</h3><p>Club stories and updates will appear here.</p></div>`;
      mount.setAttribute('aria-busy', 'false');
      return;
    }

    const cards = data.rows
      .map(
        (post, index) => `
        <article class="club-post" data-reveal data-reveal-delay="${index % 3}">
          <button type="button" class="post-card-button" data-post-id="${escapeHtml(post.id)}" aria-label="Read ${escapeHtml(post.title)}">
            <span class="photo-motion post-photo-motion">
              <span class="photo-motion-lens">${coverHtml(post, 'post-card-cover')}</span>
            </span>
            <span class="post-card-meta">${escapeHtml(formatDate(post.published_at))}</span>
            <span class="post-card-title">${escapeHtml(post.title)}</span>
            ${post.body ? `<span class="post-card-excerpt">${escapeHtml(post.body)}</span>` : ''}
            <span class="post-read-link">Read post
              <svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 7h10v10"/><path d="M7 17 17 7"/></svg>
            </span>
          </button>
        </article>`
      )
      .join('');

    const curPage = Math.max(1, Math.trunc(Number(data.page)) || 1);
    const totalPages = Math.max(1, Math.trunc(Number(data.pages)) || 1);

    const pagination =
      totalPages > 1
        ? `<div class="post-pagination">
            <a href="#the-crew" data-page="${curPage - 1}" ${curPage <= 1 ? 'class="pointer-events-none opacity-30" aria-disabled="true"' : ''} aria-label="Previous posts">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>
            </a>
            <span>${curPage} / ${totalPages}</span>
            <a href="#the-crew" data-page="${curPage + 1}" ${curPage >= totalPages ? 'class="pointer-events-none opacity-30" aria-disabled="true"' : ''} aria-label="More posts">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
            </a>
          </div>`
        : '';

    mount.innerHTML = `<div class="crew-grid">${cards}</div>${pagination}`;
    mount.setAttribute('aria-busy', 'false');
    mount._posts = data.rows;
    observeReveals(mount);

    mount.querySelectorAll('[data-post-id]').forEach((button) => {
      button.addEventListener('click', () => {
        const post = (mount._posts || []).find((item) => item.id === button.dataset.postId);
        if (post) openPost(post);
      });
    });

    mount.querySelectorAll('[data-page]').forEach((link) => {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        if (link.getAttribute('aria-disabled') === 'true') return;
        const next = Number(link.dataset.page);
        if (!Number.isFinite(next) || next < 1 || next === page) return;
        page = next;
        load();
      });
    });
  }

  const STATIC_POSTS = [
    {
      id: 'legacy-004',
      title: 'The Crew Showed Up',
      body: 'A run is always better with the crew.',
      image_url: '/images/crew-showed-up.jpg',
      image_alt: 'Luit Club runners together after a Sunday run',
      published_at: null,
    },
    {
      id: 'legacy-003',
      title: 'Rain or shine.',
      body: 'We show up.',
      image_url: '/images/rain-run.jpeg',
      image_alt: 'Luit Club runners together outdoors after a rainy Sunday run',
      published_at: null,
    },
    {
      id: 'legacy-002',
      title: 'Before the miles.',
      body: 'A moment to connect.',
      image_url: '/images/club2.jpg',
      image_alt: 'Luit Club crew warming up together',
      published_at: null,
    },
    {
      id: 'legacy-001',
      title: 'Better together.',
      body: 'Every single Sunday.',
      image_url: '/images/club3.jpg',
      image_alt: 'Runners meeting on a Dibrugarh street',
      published_at: null,
    },
  ];

  async function load() {
    if (loading) return;
    loading = true;
    mount.setAttribute('aria-busy', 'true');
    try {
      const res = await fetch(`${API_BASE}/api/posts?page=${page}`, { cache: 'no-store' });
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !ct.includes('application/json')) {
        // Static hosting fallback (e.g. GitHub Pages without Node backend)
        if (res.status === 404 || res.status === 405 || !ct.includes('application/json')) {
          render({ page: 1, pages: 1, total: STATIC_POSTS.length, rows: STATIC_POSTS });
          return;
        }
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load club posts.');
      render(data);
    } catch (err) {
      if (window.location.hostname.endsWith('.github.io')) {
        render({ page: 1, pages: 1, total: STATIC_POSTS.length, rows: STATIC_POSTS });
        return;
      }
      mount.innerHTML = `<p class="error-message" role="alert">${escapeHtml(err.message || 'Could not load club posts.')}
        <button class="text-link" type="button" id="retry-posts">Try again</button></p>`;
      mount.setAttribute('aria-busy', 'false');
      const retry = mount.querySelector('#retry-posts');
      if (retry) retry.addEventListener('click', load);
    } finally {
      loading = false;
    }
  }

  load();

  /* ------------------------------------------------------------------ */
  /* Click-to-load Instagram facade (zero third-party requests idle)   */
  /* ------------------------------------------------------------------ */
  let igScriptPromise = null;
  function ensureInstagramScript() {
    if (window.instgrm && window.instgrm.Embeds) return Promise.resolve();
    if (igScriptPromise) return igScriptPromise;
    igScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.async = true;
      script.src = 'https://www.instagram.com/embed.js';
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Could not load Instagram embed.'));
      document.head.appendChild(script);
    });
    return igScriptPromise;
  }

  document.querySelectorAll('[data-instagram-card]').forEach((card) => {
    const button = card.querySelector('[data-load-instagram]');
    const rawLink = card.getAttribute('data-instgrm-permalink') || '';
    if (!button || !rawLink) return;
    let safeLink = '';
    try {
      const parsed = new URL(rawLink);
      if (parsed.protocol === 'https:' && parsed.hostname === 'www.instagram.com') {
        safeLink = parsed.href;
      }
    } catch {}
    if (!safeLink) return;

    button.addEventListener('click', () => {
      button.disabled = true;
      button.textContent = 'Loading…';
      const quote = document.createElement('blockquote');
      quote.className = 'instagram-media';
      quote.setAttribute('data-instgrm-permalink', safeLink);
      quote.setAttribute('data-instgrm-version', '14');
      card.replaceWith(quote);
      ensureInstagramScript()
        .then(() => {
          if (window.instgrm && window.instgrm.Embeds && typeof window.instgrm.Embeds.process === 'function') {
            window.instgrm.Embeds.process();
          }
        })
        .catch(() => {});
    });
  });
})();
