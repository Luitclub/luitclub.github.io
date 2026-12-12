'use strict';

/* Luit Club — organiser dashboard */

(function () {
  const root = document.getElementById('admin-root');
  if (!root) return;

  const state = {
    signedIn: false,
    tab: 'registrations',
    page: 1,
    pages: 1,
    search: '',
    gender: 'all',
    registrations: null,
    posts: null,
    postStatus: 'all',
    editingPost: null,
    coverImage: '',
    deletingRegistration: null,
    deletingPost: null,
    uploadBusy: false,
  };

  const API_BASE =
    window.location.hostname === 'luitclub.github.io'
      ? 'https://luit-club.gahorimangho.workers.dev'
      : '';
  const TOKEN_KEY = 'luit_admin_token';

  function getAuthToken() {
    if (!API_BASE) return '';
    try {
      return sessionStorage.getItem(TOKEN_KEY) || '';
    } catch {
      return '';
    }
  }

  function setAuthToken(token) {
    if (!API_BASE) return;
    try {
      if (token) sessionStorage.setItem(TOKEN_KEY, token);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch {}
  }

  function apiFetch(path, init = {}) {
    const headers = new Headers(init.headers || {});
    const token = getAuthToken();
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    return fetch(`${API_BASE}${path}`, { ...init, headers });
  }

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

  const $ = (id) => document.getElementById(id);

  const dateFormat = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  function formatDate(ms) {
    if (!ms) return 'Original club post';
    try {
      return dateFormat.format(new Date(ms));
    } catch {
      return '—';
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

  function debounce(fn, delay) {
    let timer;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delay);
    };
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */

  async function boot() {
    try {
      const res = await apiFetch('/api/admin/session', { cache: 'no-store' });
      if (res.ok) {
        state.signedIn = true;
        renderDashboard();
      } else {
        renderLogin();
      }
    } catch {
      renderLogin('Sign-in is temporarily unavailable. Please refresh.');
    }
  }

  async function passwordLogin(input) {
    const res = await apiFetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: input.value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Sign-in failed.');
    if (data.token) setAuthToken(data.token);
  }

  async function wireFingerprint(registering) {
    const id = registering ? 'fingerprint-add' : 'fingerprint-login';
    const button = $(id);
    const wrapper = $(id + '-wrap');
    const sdk = window.Fingerprint;
    if (!button) return;
    const status = $(registering ? 'passkey-status' : 'login-error');
    const report = message => {
      status.textContent = message;
      status.hidden = false;
    };
    if (!sdk || !await sdk.isFingerprintAvailable()) {
      if (registering) report('Passkeys are unavailable here. Open this page directly in Chrome or Safari with a device screen lock enabled.');
      return;
    }
    const form = $('passkey-confirm');
    if (registering) {
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const input = $('passkey-password');
        const submit = form.querySelector('button');
        if (submit.disabled) return;
        submit.disabled = true;
        try {
          await passwordLogin(input);
          form.hidden = true;
          button.disabled = false;
          report('Password confirmed. Tap Add fingerprint / passkey again.');
          button.focus();
        } catch (err) {
          report(err.message);
        } finally {
          input.value = '';
          submit.disabled = false;
        }
      });
    }
    const deviceKey = 'luit_passkey_id';
    let compatibility = false;
    wrapper.hidden = false;
    button.addEventListener('click', async () => {
      button.disabled = true;
      report('Waiting for your device…');
      const token = getAuthToken();
      const options = {
        endpointUrl: API_BASE + '/api/fingerprint',
        headers: token ? { Authorization: 'Bearer ' + token } : {},
      };
      try {
        if (registering) {
          if (compatibility) options.headers['X-Passkey-Device'] = 'create';
          const result = await sdk.registerFingerprint('admin', options);
          try {
            if (compatibility && result?.credentialId) localStorage.setItem(deviceKey, result.credentialId);
            else localStorage.removeItem(deviceKey);
          } catch {
            if (compatibility) {
              report('Credential created, but this browser cannot remember its ID. Keep your password available.');
              return;
            }
          }
          report('Passkey added. You can still sign in with your password.');
          button.textContent = 'Passkey added';
          wrapper.hidden = true;
        } else {
          try {
            const id = localStorage.getItem(deviceKey);
            if (id) options.headers['X-Passkey-Device'] = id;
          } catch {}
          const result = await sdk.loginWithFingerprint('admin', options);
          if (result.token) setAuthToken(result.token);
          state.signedIn = true;
          renderDashboard();
        }
      } catch (err) {
        const providerError = /credential manager/i.test(err.message) ||
          err.cause?.code === 'ERROR_AUTHENTICATOR_GENERAL_ERROR' ||
          err.cause?.name === 'UnknownError' || err.name === 'UnknownError';
        if (registering && providerError && !compatibility) {
          compatibility = true;
          button.textContent = 'Retry with device lock';
          report('Chrome could not save a passkey. Tap Retry with device lock to try another setup method on this browser.');
        } else if (providerError) {
          report('Your credential manager could not finish. Check your screen lock and preferred passkey provider in device settings, or use your password.');
        } else if (registering && err.statusCode === 403) {
          report('For security, confirm your password to continue.');
          form.hidden = false;
          $('passkey-password').focus();
        } else {
          report(err.message || 'Passkey verification failed. Please try again.');
        }
      } finally {
        button.disabled = registering && !form.hidden;
      }
    });
  }

  function renderLogin(message = '') {
    state.signedIn = false;
    root.innerHTML = '';
    root.appendChild($('tpl-login').content.cloneNode(true));
    wireFingerprint(false);
    const form = $('login-form');
    const input = $('admin-password');
    const error = $('login-error');
    const button = $('login-button');

    if (message) {
      error.textContent = message;
      error.hidden = false;
    }

    document.querySelectorAll('[data-toggle-password]').forEach((toggle) => {
      toggle.addEventListener('click', () => {
        const target = $(toggle.dataset.togglePassword);
        const show = target.type === 'password';
        target.type = show ? 'text' : 'password';
        toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      });
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      error.hidden = true;
      button.disabled = true;
      button.innerHTML = '<span class="spinner" aria-hidden="true"></span> Signing in…';
      try {
        await passwordLogin(input);
        state.signedIn = true;
        input.value = '';
        renderDashboard();
      } catch (err) {
        error.textContent = err instanceof Error ? err.message : 'Sign-in failed.';
        error.hidden = false;
        input.select();
        button.disabled = false;
        button.innerHTML = `Open dashboard
          <svg xmlns="http://www.w3.org/2000/svg" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 7h10v10"/><path d="M7 17 17 7"/></svg>`;
      }
    });

    input.focus();
  }

  function renderDashboard() {
    root.innerHTML = '';
    root.appendChild($('tpl-dashboard').content.cloneNode(true));
    wireDashboard();
    loadRegistrations();
    loadPosts();
  }

  function handleExpired() {
    setAuthToken('');
    state.signedIn = false;
    state.registrations = null;
    state.posts = null;
    renderLogin('Your session has expired. Please sign in again.');
  }

  /* ------------------------------------------------------------------ */
  /* Dashboard chrome                                                    */
  /* ------------------------------------------------------------------ */

  function wireDashboard() {
    wireFingerprint(true);
    $('tab-registrations').addEventListener('click', () => selectTab('registrations'));
    $('tab-posts').addEventListener('click', () => selectTab('posts'));

    $('logout-button').addEventListener('click', async () => {
      const button = $('logout-button');
      button.disabled = true;
      try {
        await apiFetch('/api/admin/logout', { method: 'POST' });
        setAuthToken('');
        state.signedIn = false;
        renderLogin();
      } catch {
        button.disabled = false;
        showStatus('Could not sign out. Please try again.');
      }
    });

    $('open-password').addEventListener('click', () => {
      $('password-form').reset();
      $('password-error').hidden = true;
      openDialog('password-dialog');
    });

    document.querySelectorAll('[data-close-dialog]').forEach((button) => {
      button.addEventListener('click', () => closeDialog(button.dataset.closeDialog));
    });

    document.querySelectorAll('dialog').forEach((dialog) => {
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog) dialog.close();
      });
    });

    $('password-form').addEventListener('submit', changePassword);

    /* Registrations */
    $('search-input').addEventListener(
      'input',
      debounce((event) => {
        state.search = event.target.value.trim();
        state.page = 1;
        loadRegistrations();
      }, 260)
    );

    $('gender-filter').addEventListener('change', (event) => {
      state.gender = event.target.value;
      state.page = 1;
      loadRegistrations();
    });

    $('refresh-registrations').addEventListener('click', () => loadRegistrations(true));
    $('export-button').addEventListener('click', exportCsv);
    $('prev-page').addEventListener('click', () => {
      if (state.page > 1) {
        state.page -= 1;
        loadRegistrations();
      }
    });
    $('next-page').addEventListener('click', () => {
      if (state.page < state.pages) {
        state.page += 1;
        loadRegistrations();
      }
    });

    $('registrations-body').addEventListener('click', (event) => {
      const button = event.target.closest('[data-delete-registration]');
      if (!button) return;
      const reg = (state.registrations?.rows || []).find((r) => r.id === button.dataset.deleteRegistration);
      if (reg) askDeleteRegistration(reg);
    });

    $('confirm-delete').addEventListener('click', deleteRegistration);

    /* Posts */
    $('new-post').addEventListener('click', () => openPostEditor(null));
    $('refresh-posts').addEventListener('click', () => loadPosts(true));
    $('post-status-filter').addEventListener('change', (event) => {
      state.postStatus = event.target.value;
      loadPosts();
    });

    $('post-list').addEventListener('click', (event) => {
      const edit = event.target.closest('[data-edit-post]');
      if (edit) {
        const post = (state.posts?.rows || []).find((p) => p.id === edit.dataset.editPost);
        if (post) openPostEditor(post);
        return;
      }
      const preview = event.target.closest('[data-preview-post]');
      if (preview) {
        const post = (state.posts?.rows || []).find((p) => p.id === preview.dataset.previewPost);
        if (post) previewPost(post);
        return;
      }
      const remove = event.target.closest('[data-remove-post]');
      if (remove) {
        const post = (state.posts?.rows || []).find((p) => p.id === remove.dataset.removePost);
        if (post) askRemovePost(post);
        return;
      }
      const restore = event.target.closest('[data-restore-post]');
      if (restore) {
        const post = (state.posts?.rows || []).find((p) => p.id === restore.dataset.restorePost);
        if (post) restorePost(post);
      }
    });

    $('post-form').addEventListener('submit', savePost);
    $('upload-photo').addEventListener('click', () => $('post-photo').click());
    $('post-photo').addEventListener('change', uploadPhoto);
    $('club-photo').addEventListener('change', (event) => {
      if (!event.target.value) return;
      state.coverImage = event.target.value;
      renderCoverPreview();
      event.target.value = '';
    });
    $('confirm-delete-post').addEventListener('click', removePost);
  }

  function selectTab(tab) {
    state.tab = tab;
    const isReg = tab === 'registrations';
    $('tab-registrations').setAttribute('aria-selected', String(isReg));
    $('tab-posts').setAttribute('aria-selected', String(!isReg));
    $('panel-registrations').hidden = !isReg;
    $('panel-posts').hidden = isReg;
  }

  function showStatus(message) {
    const el = $('dashboard-status');
    if (!el) return;
    el.textContent = message;
    el.hidden = !message;
    if (message) {
      clearTimeout(showStatus.timer);
      showStatus.timer = setTimeout(() => {
        el.hidden = true;
      }, 6000);
    }
  }

  function openDialog(id) {
    const dialog = $(id);
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  function closeDialog(id) {
    const dialog = $(id);
    if (!dialog) return;
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  /* ------------------------------------------------------------------ */
  /* Password                                                            */
  /* ------------------------------------------------------------------ */

  async function changePassword(event) {
    event.preventDefault();
    const error = $('password-error');
    const button = $('password-submit');
    error.hidden = true;

    const current = $('current-password').value;
    const next = $('new-password').value;
    const confirm = $('confirm-password').value;

    if (next !== confirm) {
      error.textContent = 'The new passwords do not match.';
      error.hidden = false;
      return;
    }
    if (next.length < 14) {
      error.textContent = 'Use at least 14 characters for the new password.';
      error.hidden = false;
      return;
    }

    button.disabled = true;
    button.textContent = 'Updating…';
    try {
      const res = await apiFetch('/api/admin/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not update your password.');
      closeDialog('password-dialog');
      showStatus('Password updated. Other admin sessions have been signed out.');
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : 'Could not update your password.';
      error.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = 'Update password';
    }
  }

  /* ------------------------------------------------------------------ */
  /* Registrations                                                       */
  /* ------------------------------------------------------------------ */

  function registrationParams() {
    const params = new URLSearchParams();
    params.set('page', String(state.page));
    if (state.search) params.set('search', state.search);
    if (state.gender !== 'all') params.set('gender', state.gender);
    return params;
  }

  async function loadRegistrations(spin = false) {
    const error = $('registrations-error');
    const loading = $('registrations-loading');
    const card = $('registrations-card');
    const refresh = $('refresh-registrations');
    error.hidden = true;
    card.setAttribute('aria-busy', 'true');
    if (spin) refresh.querySelector('svg').style.animation = 'spin 0.8s linear infinite';
    if (!state.registrations) loading.hidden = false;

    try {
      const res = await apiFetch(`/api/admin/registrations?${registrationParams()}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) return handleExpired();
      if (!res.ok) throw new Error(data.error || 'Could not load registrations.');
      state.registrations = data;
      state.page = Math.max(1, Math.trunc(Number(data.page)) || 1);
      state.pages = Math.max(1, Math.trunc(Number(data.pages)) || 1);
      renderRegistrations();
    } catch (err) {
      error.innerHTML = `${escapeHtml(err.message || 'Could not load registrations.')} <button class="underline" type="button" id="retry-registrations">Retry</button>`;
      error.hidden = false;
      const retry = $('retry-registrations');
      if (retry) retry.addEventListener('click', () => loadRegistrations());
    } finally {
      refresh.querySelector('svg').style.animation = '';
      card.setAttribute('aria-busy', 'false');
      loading.hidden = true;
    }
  }

  function renderRegistrations() {
    const data = state.registrations;
    if (!data) return;

    $('stat-total').textContent = Number(data.total || 0).toLocaleString('en-IN');
    $('stat-recent').textContent = Number(data.recent || 0).toLocaleString('en-IN');

    const body = $('registrations-body');
    const wrap = $('registrations-table-wrap');
    const empty = $('registrations-empty');
    const footer = $('registrations-footer');
    const hasFilters = Boolean(state.search) || state.gender !== 'all';

    if (!data.rows.length) {
      body.innerHTML = '';
      wrap.hidden = true;
      footer.hidden = true;
      empty.hidden = false;
      $('registrations-empty-title').textContent = hasFilters ? 'No runners match.' : 'No registrations yet.';
      $('registrations-empty-copy').textContent = hasFilters
        ? 'Try a different search or gender filter.'
        : 'When runners sign up for the Sunday 5K, they will appear here.';
      return;
    }

    empty.hidden = true;
    wrap.hidden = false;
    footer.hidden = false;

    body.innerHTML = data.rows
      .map(
        (reg) => `
        <tr>
          <td>
            <div class="runner-name">${escapeHtml(reg.full_name)}</div>
            <div class="runner-email">${escapeHtml(reg.email)}</div>
            <button type="button" class="registration-delete" data-delete-registration="${escapeHtml(reg.id)}" aria-label="Delete registration for ${escapeHtml(reg.full_name)} (${escapeHtml(reg.email)})">
              <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
              Delete
            </button>
          </td>
          <td><span>${escapeHtml(reg.age)}</span><div class="runner-email">${escapeHtml(reg.gender)}</div></td>
          <td class="table-muted">${escapeHtml(reg.phone || '—')}</td>
          <td class="table-muted">${escapeHtml(reg.emergency_contact || '—')}</td>
          <td class="table-muted">${escapeHtml(reg.instagram_handle || '—')}</td>
          <td class="table-muted">${escapeHtml(formatDate(reg.created_at))}</td>
        </tr>`
      )
      .join('');

    const page = Math.max(1, Math.trunc(Number(data.page)) || 1);
    const pages = Math.max(1, Math.trunc(Number(data.pages)) || 1);
    const matched = Math.max(0, Math.trunc(Number(data.matched)) || 0);
    $('registrations-count').textContent = `${(page - 1) * 50 + 1}–${Math.min(
      page * 50,
      matched
    )} of ${matched} registrations`;
    $('page-label').textContent = `${page} / ${pages}`;
    $('prev-page').disabled = page <= 1;
    $('next-page').disabled = page >= pages;
    $('prev-page').style.opacity = page <= 1 ? '0.35' : '';
    $('next-page').style.opacity = page >= pages ? '0.35' : '';
  }

  async function exportCsv() {
    const button = $('export-button');
    if (button.disabled) return;
    button.disabled = true;
    const original = button.innerHTML;
    button.innerHTML = '<span class="spinner" aria-hidden="true"></span> Exporting…';
    try {
      const res = await apiFetch(`/api/admin/export?${registrationParams()}`, { cache: 'no-store' });
      if (res.status === 401) return handleExpired();
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Export failed.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `luit-5k-registrations-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showStatus('Registrations exported.');
    } catch (err) {
      showStatus(err instanceof Error ? err.message : 'Could not export. Please try again.');
    } finally {
      button.disabled = false;
      button.innerHTML = original;
    }
  }

  function askDeleteRegistration(reg) {
    state.deletingRegistration = reg;
    $('delete-runner-name').textContent = reg.full_name;
    $('delete-runner-email').textContent = reg.email;
    $('delete-error').hidden = true;
    openDialog('delete-registration-dialog');
  }

  async function deleteRegistration() {
    const reg = state.deletingRegistration;
    if (!reg) return;
    const button = $('confirm-delete');
    const error = $('delete-error');
    button.disabled = true;
    button.textContent = 'Deleting…';
    error.hidden = true;
    try {
      const res = await apiFetch(`/api/admin/registrations/${reg.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) return handleExpired();
      if (!res.ok) throw new Error(data.error || 'Could not delete this registration.');
      closeDialog('delete-registration-dialog');
      state.deletingRegistration = null;
      showStatus(`${reg.full_name} was removed from the list.`);
      loadRegistrations();
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : 'Could not delete this registration.';
      error.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = 'Delete registration';
    }
  }

  /* ------------------------------------------------------------------ */
  /* Posts                                                               */
  /* ------------------------------------------------------------------ */

  async function loadPosts(spin = false) {
    const error = $('posts-error');
    const list = $('post-list');
    const refresh = $('refresh-posts');
    error.hidden = true;
    list.setAttribute('aria-busy', 'true');
    if (spin) refresh.querySelector('svg').style.animation = 'spin 0.8s linear infinite';
    if (!state.posts) {
      list.innerHTML = `<div class="post-list-loading" role="status" aria-label="Loading posts">
        <div class="animate-pulse rounded-md bg-accent post-row-skeleton"></div>
        <div class="animate-pulse rounded-md bg-accent post-row-skeleton"></div>
        <div class="animate-pulse rounded-md bg-accent post-row-skeleton"></div>
      </div>`;
    }

    try {
      const res = await apiFetch(`/api/admin/posts?status=${encodeURIComponent(state.postStatus)}&page=1`, {
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) return handleExpired();
      if (!res.ok) throw new Error(data.error || 'Could not load posts.');
      state.posts = data;
      renderPosts();
    } catch (err) {
      error.innerHTML = `${escapeHtml(err.message || 'Could not load posts.')} <button class="underline" type="button" id="retry-posts">Retry</button>`;
      error.hidden = false;
      const retry = error.querySelector('#retry-posts');
      if (retry) retry.addEventListener('click', () => loadPosts());
    } finally {
      refresh.querySelector('svg').style.animation = '';
      list.setAttribute('aria-busy', 'false');
    }
  }

  function renderPosts() {
    const data = state.posts;
    const list = $('post-list');
    if (!data) return;

    if (!data.rows.length) {
      list.innerHTML = `<div class="empty-state">
        <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>
        <h3>${state.postStatus === 'all' ? 'Your next story starts here.' : 'No posts in this view.'}</h3>
        <p>${state.postStatus === 'removed' ? 'Posts you remove will be kept here.' : 'Share a photo and a few words from Sunday.'}</p>
      </div>`;
      return;
    }

    list.innerHTML = data.rows
      .map((post) => {
        const statusLabel = post.status === 'draft' ? 'Draft' : post.status === 'published' ? 'Published' : 'Removed';
        const safeCover = resolveImageUrl(post.image_url);
        const cover = safeCover
          ? `<img class="post-admin-cover" src="${escapeHtml(safeCover)}" alt="" loading="lazy" />`
          : `<span class="post-cover-placeholder post-admin-cover" aria-hidden="true"></span>`;
        const actions =
          post.status === 'removed'
            ? `<button class="button outline" type="button" data-restore-post="${escapeHtml(post.id)}">
                 <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
                 Restore draft
               </button>`
            : `<button class="button outline" type="button" data-edit-post="${escapeHtml(post.id)}">
                 <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/></svg>
                 Edit
               </button>
               <button class="icon-button" type="button" data-preview-post="${escapeHtml(post.id)}" aria-label="Preview ${escapeHtml(post.title)}">
                 <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
               </button>
               <button class="icon-button" type="button" data-remove-post="${escapeHtml(post.id)}" aria-label="Remove ${escapeHtml(post.title)}">
                 <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
               </button>`;

        return `<article class="post-admin-row">
          ${cover}
          <div class="post-admin-copy">
            <span class="post-status status-${escapeHtml(post.status)}">${statusLabel}</span>
            <h3>${escapeHtml(post.title)}</h3>
            <p>${post.updated_at ? `Updated ${escapeHtml(formatDate(post.updated_at))}` : 'Original club post'}</p>
          </div>
          <div class="post-row-actions">${actions}</div>
        </article>`;
      })
      .join('');
  }

  function renderCoverPreview() {
    const preview = $('post-cover-preview');
    if (!preview) return;
    const safeCover = resolveImageUrl(state.coverImage);
    if (safeCover) {
      preview.innerHTML = `<img src="${escapeHtml(safeCover)}" alt="Selected cover photo" />
        <button class="icon-button" type="button" id="clear-cover" aria-label="Remove cover photo">
          <svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>`;
      $('clear-cover').addEventListener('click', () => {
        state.coverImage = '';
        renderCoverPreview();
      });
    } else {
      preview.innerHTML = `<span class="post-cover-placeholder">
        <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>
      </span>`;
    }
  }

  function openPostEditor(post) {
    state.editingPost = post || null;
    state.coverImage = post?.image_url || '';
    const form = $('post-form');
    form.reset();
    $('post-title').value = post?.title || '';
    $('post-body').value = post?.body || '';
    $('post-image-alt').value = post?.image_alt || '';
    $('post-status').value = post?.status === 'draft' ? 'draft' : 'published';
    $('post-form-error').hidden = true;
    $('post-editor-title').textContent = post ? 'Edit post' : 'New post';
    $('post-submit').textContent = post ? 'Save changes' : 'Publish post';
    renderCoverPreview();
    openDialog('post-editor');
    setTimeout(() => $('post-title').focus(), 60);
  }

  async function uploadPhoto(event) {
    const file = event.target.files?.[0];
    const hint = $('photo-hint');
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      hint.textContent = 'Choose a JPG, PNG or WebP photo.';
      hint.style.color = 'var(--error)';
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      hint.textContent = 'Choose a photo smaller than 5 MB.';
      hint.style.color = 'var(--error)';
      return;
    }

    const button = $('upload-photo');
    button.disabled = true;
    button.textContent = 'Uploading…';
    hint.textContent = 'JPG, PNG or WebP up to 5 MB.';
    hint.style.color = '';
    try {
      const res = await apiFetch('/api/admin/post-images', {
        method: 'POST',
        headers: { 'Content-Type': file.type },
        body: file,
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) return handleExpired();
      if (!res.ok) throw new Error(data.error || 'Could not upload this photo.');
      state.coverImage = data.image_url;
      renderCoverPreview();
    } catch (err) {
      hint.textContent = err instanceof Error ? err.message : 'Could not upload this photo.';
      hint.style.color = 'var(--error)';
    } finally {
      button.disabled = false;
      button.textContent = 'Upload photo';
      event.target.value = '';
    }
  }

  async function savePost(event) {
    event.preventDefault();
    const error = $('post-form-error');
    const button = $('post-submit');
    error.hidden = true;

    const payload = {
      title: $('post-title').value.trim(),
      body: $('post-body').value,
      image_url: state.coverImage,
      image_alt: $('post-image-alt').value.trim(),
      status: $('post-status').value,
    };

    if (payload.title.length < 2) {
      error.textContent = 'Add a title for this post.';
      error.hidden = false;
      return;
    }

    const editing = state.editingPost;
    if (editing) payload.version = editing.version;

    button.disabled = true;
    button.textContent = editing ? 'Saving…' : 'Publishing…';
    try {
      const res = await apiFetch(editing ? `/api/admin/posts/${editing.id}` : '/api/admin/posts', {
        method: editing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) return handleExpired();
      if (!res.ok) throw new Error(data.error || 'Could not save this post.');
      closeDialog('post-editor');
      showPostNotice(payload.status === 'published' ? 'Post published. It is now visible on the website.' : 'Draft saved.');
      loadPosts();
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : 'Could not save this post.';
      error.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = editing ? 'Save changes' : 'Publish post';
    }
  }

  function showPostNotice(message) {
    const el = $('post-notice');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(showPostNotice.timer);
    showPostNotice.timer = setTimeout(() => {
      el.hidden = true;
    }, 7000);
  }

  function previewPost(post) {
    const dialog = document.createElement('dialog');
    dialog.className = 'luit-dialog post-reader';
    dialog.innerHTML = `<div class="reader-head">
      <div><h2></h2><p class="reader-meta"></p></div>
      <button class="icon-button reader-close" type="button" aria-label="Close preview">
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
      </button>
    </div>
    <div class="post-cover-preview"></div>
    <div class="post-body"></div>`;
    dialog.querySelector('h2').textContent = post.title;
    dialog.querySelector('.reader-meta').textContent = `${formatDate(post.updated_at)} · Preview`;
    dialog.querySelector('.post-body').textContent = post.body || '';
    const safeCover = resolveImageUrl(post.image_url);
    if (safeCover) {
      dialog.querySelector('.post-cover-preview').innerHTML = `<img class="post-reader-cover" src="${escapeHtml(safeCover)}" alt="${escapeHtml(post.image_alt || post.title)}" />`;
    } else {
      dialog.querySelector('.post-cover-preview').remove();
    }
    dialog.querySelector('.reader-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => dialog.remove());
    document.body.appendChild(dialog);
    dialog.showModal();
  }

  function askRemovePost(post) {
    state.deletingPost = post;
    $('delete-post-name').textContent = post.title;
    $('delete-post-meta').textContent = `${post.status === 'published' ? 'Published' : 'Draft'} · ${formatDate(post.updated_at)}`;
    $('delete-post-error').hidden = true;
    openDialog('delete-post-dialog');
  }

  async function removePost() {
    const post = state.deletingPost;
    if (!post) return;
    const button = $('confirm-delete-post');
    const error = $('delete-post-error');
    button.disabled = true;
    button.textContent = 'Removing…';
    error.hidden = true;
    try {
      const res = await apiFetch(`/api/admin/posts/${post.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: post.version }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) return handleExpired();
      if (!res.ok) throw new Error(data.error || 'Could not remove this post.');
      closeDialog('delete-post-dialog');
      state.deletingPost = null;
      showPostNotice('Post removed from the website. You can restore it from Removed.');
      loadPosts();
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : 'Could not remove this post.';
      error.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = 'Remove post';
    }
  }

  async function restorePost(post) {
    showPostNotice('');
    try {
      const res = await apiFetch(`/api/admin/posts/${post.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...post, status: 'draft' }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) return handleExpired();
      if (!res.ok) throw new Error(data.error || 'Could not restore this post.');
      showPostNotice('Post restored as a draft. Edit it when you are ready to publish.');
      loadPosts();
    } catch (err) {
      showPostNotice(err instanceof Error ? err.message : 'Could not restore this post.');
    }
  }

  boot();
})();
