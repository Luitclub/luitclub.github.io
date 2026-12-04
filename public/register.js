'use strict';

/* Luit Club — Sunday 5K registration */

function initRegistration(root) {
  const form = root.querySelector('#registration-form');
  if (!form) return;

  const formSection = root.querySelector('#form-section');
  const layout = root.querySelector('.registration-layout');
  const success = root.querySelector('#success-wrap');
  const errorBox = root.querySelector('#form-error');
  const submitButton = root.querySelector('#submit-button');
  const consent = root.querySelector('#consent');
  const consentRow = root.querySelector('#consent-row');
  const marketingConsent = root.querySelector('#marketing-consent');
  const guardianBox = root.querySelector('#guardian-fields');
  const guardianConsent = root.querySelector('#guardian-consent');
  const guardianConsentRow = root.querySelector('#guardian-consent-row');
  const guardianConsentLabel = root.querySelector('#guardian-consent-label');
  const turnstileWrap = root.querySelector('#turnstile-widget');
  const successName = root.querySelector('#success-name');
  const ticketName = root.querySelector('#ticket-name');
  const video = root.querySelector('.registration-story video');

  const API_BASE =
    window.location.hostname === 'luitclub.github.io'
      ? 'https://luit-club.gahorimangho.workers.dev'
      : '';

  const fields = [
    'full_name',
    'email',
    'age',
    'gender',
    'phone',
    'emergency_contact',
    'instagram_handle',
    'guardian_name',
    'guardian_phone',
  ];

  const requestId =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
          const r = (Math.random() * 16) | 0;
          return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
        });

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (video && reduce.matches) video.removeAttribute('autoplay');

  /* Optional progressive Turnstile widget (loads only when sitekey is configured) */
  let turnstileToken = '';
  let turnstileWidgetId = null;
  const siteKeyMeta = document.querySelector('meta[name="turnstile-sitekey"]');
  const turnstileSiteKey = siteKeyMeta ? siteKeyMeta.content.trim() : '';

  function ensureTurnstileScript() {
    if (window.turnstile) return Promise.resolve();
    if (window.__luitTurnstilePromise) return window.__luitTurnstilePromise;
    window.__luitTurnstilePromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.defer = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Could not load verification widget.'));
      document.head.appendChild(s);
    });
    return window.__luitTurnstilePromise;
  }

  if (turnstileWrap && turnstileSiteKey) {
    turnstileWrap.hidden = false;
    ensureTurnstileScript()
      .then(() => {
        if (!window.turnstile || turnstileWidgetId !== null) return;
        turnstileWidgetId = window.turnstile.render(turnstileWrap, {
          sitekey: turnstileSiteKey,
          theme: 'dark',
          callback: (token) => {
            turnstileToken = token || '';
          },
          'expired-callback': () => {
            turnstileToken = '';
          },
          'error-callback': () => {
            turnstileToken = '';
          },
        });
      })
      .catch(() => {});
  }

  function isMinorAge() {
    const raw = form.elements.age.value.trim();
    if (!raw) return false;
    const age = Number(raw);
    return Number.isInteger(age) && age >= 13 && age < 18;
  }

  function updateGuardianUi() {
    if (!guardianBox) return;
    const minor = isMinorAge();
    guardianBox.hidden = !minor;
    const gNameInput = form.elements.guardian_name;
    const gPhoneInput = form.elements.guardian_phone;
    if (gNameInput) gNameInput.required = minor;
    if (gPhoneInput) gPhoneInput.required = minor;
    if (guardianConsent) guardianConsent.required = minor;

    if (guardianConsentLabel && gNameInput) {
      const gName = gNameInput.value.trim();
      guardianConsentLabel.textContent = gName
        ? `I confirm that my parent/guardian, ${gName}, consents to my participation in the Sunday 5K and emergency contact storage.`
        : 'I confirm that my parent/guardian consents to my participation in the Sunday 5K and emergency contact storage.';
    }
  }

  function setError(message) {
    errorBox.textContent = message;
    errorBox.hidden = !message;
  }

  function fieldError(name, message) {
    const input = form.elements[name];
    if (!input) return;
    let node = input.parentElement.querySelector('.field-error');
    if (!message) {
      if (node) node.remove();
      input.removeAttribute('aria-invalid');
      return;
    }
    if (!node) {
      node = document.createElement('span');
      node.className = 'field-error';
      node.id = `${name}-error`;
      input.parentElement.appendChild(node);
    }
    node.textContent = message;
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', `${name}-error`);
  }

  function clearErrors() {
    setError('');
    fields.forEach((name) => fieldError(name, ''));
    consentRow.classList.remove('invalid');
    if (guardianConsentRow) guardianConsentRow.classList.remove('invalid');
  }

  function validate() {
    clearErrors();
    const data = {};
    for (const name of fields) {
      data[name] = form.elements[name] ? form.elements[name].value.trim() : '';
    }
    const age = data.age === '' ? NaN : Number(data.age);
    const minor = Number.isInteger(age) && age >= 13 && age < 18;
    let firstInvalid = null;

    if (data.full_name.length < 2) {
      fieldError('full_name', 'Enter your full name.');
      firstInvalid ||= form.elements.full_name;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(data.email)) {
      fieldError('email', 'Enter a valid email address.');
      firstInvalid ||= form.elements.email;
    }
    if (!Number.isInteger(age) || age < 1 || age > 100) {
      fieldError('age', 'Enter a valid age.');
      firstInvalid ||= form.elements.age;
    } else if (age < 13) {
      fieldError(
        'age',
        'Runners must be at least 13 years old to register online. Under-13 participants can attend on Sunday with a parent or guardian.'
      );
      firstInvalid ||= form.elements.age;
    }
    if (!data.gender) {
      fieldError('gender', 'Please select a gender option.');
      firstInvalid ||= form.elements.gender;
    }
    if (data.phone && !/^[+\d\s()-]{7,25}$/.test(data.phone)) {
      fieldError('phone', 'Enter a valid phone number.');
      firstInvalid ||= form.elements.phone;
    }
    if (data.emergency_contact && !/^[+\d\s()-]{7,25}$/.test(data.emergency_contact)) {
      fieldError('emergency_contact', 'Enter a valid phone number.');
      firstInvalid ||= form.elements.emergency_contact;
    }
    if (data.instagram_handle && !/^@?[A-Za-z0-9._]{1,30}$/.test(data.instagram_handle)) {
      fieldError('instagram_handle', 'Enter a valid Instagram handle.');
      firstInvalid ||= form.elements.instagram_handle;
    }
    if (minor) {
      if (data.guardian_name.length < 2) {
        fieldError('guardian_name', 'Enter your parent or guardian’s full name.');
        firstInvalid ||= form.elements.guardian_name;
      }
      if (!/^[+\d\s()-]{7,25}$/.test(data.guardian_phone)) {
        fieldError('guardian_phone', 'Enter a valid parent or guardian phone number.');
        firstInvalid ||= form.elements.guardian_phone;
      }
      if (guardianConsent && !guardianConsent.checked) {
        if (guardianConsentRow) guardianConsentRow.classList.add('invalid');
        setError('Parent or guardian consent is required for runners under 18.');
        firstInvalid ||= guardianConsent;
      }
    }
    if (!consent.checked) {
      consentRow.classList.add('invalid');
      setError('Please confirm your consent to register.');
      firstInvalid ||= consent;
    }
    if (turnstileSiteKey && !turnstileToken) {
      setError('Please complete the verification check before registering.');
      firstInvalid ||= turnstileWrap || submitButton;
    }

    if (firstInvalid) {
      firstInvalid.focus({ preventScroll: true });
      firstInvalid.scrollIntoView({ block: 'center', behavior: reduce.matches ? 'auto' : 'smooth' });
      return null;
    }

    const payload = {
      full_name: data.full_name,
      email: data.email,
      age: String(age),
      gender: data.gender,
      phone: data.phone,
      emergency_contact: data.emergency_contact,
      instagram_handle: data.instagram_handle,
      consent: true,
      marketing_consent: Boolean(marketingConsent && marketingConsent.checked),
      website: form.elements.website.value,
      request_id: requestId,
    };

    if (minor) {
      payload.guardian_name = data.guardian_name;
      payload.guardian_phone = data.guardian_phone;
      payload.guardian_consent = true;
    }
    if (turnstileToken) {
      payload.cf_turnstile_response = turnstileToken;
    }

    return payload;
  }

  function setBusy(busy) {
    submitButton.disabled = busy;
    submitButton.innerHTML = busy
      ? '<span class="spinner" aria-hidden="true"></span> Saving your spot…'
      : `Count me in
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 7h10v10"/><path d="M7 17 17 7"/></svg>`;
  }

  function showSuccess(runner) {
    const firstName = String(runner.full_name || 'runner').split(/\s+/)[0];
    successName.textContent = firstName;
    ticketName.textContent = runner.full_name;
    formSection.hidden = true;
    if (layout) layout.hidden = true;
    success.hidden = false;
    if (root instanceof HTMLDialogElement) {
      root.querySelector('.registration-scroll').scrollTop = 0;
      success.tabIndex = -1;
      if (root.open) success.focus();
    } else window.scrollTo({ top: 0, behavior: 'auto' });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitButton.disabled) return;
    const payload = validate();
    if (!payload) return;

    setBusy(true);
    try {
      const res = await fetch(`${API_BASE}/api/registrations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Registration could not be saved. Please try again.');
      showSuccess(data);
    } catch (err) {
      if (window.turnstile && turnstileWidgetId !== null) {
        try {
          window.turnstile.reset(turnstileWidgetId);
          turnstileToken = '';
        } catch {}
      }
      setError(err instanceof Error ? err.message : 'Could not connect. Your details are still here; please try again.');
      errorBox.scrollIntoView({ block: 'center', behavior: reduce.matches ? 'auto' : 'smooth' });
    } finally {
      setBusy(false);
    }
  });

  form.addEventListener('input', (event) => {
    const name = event.target.name;
    if (name === 'age' || name === 'guardian_name') updateGuardianUi();
    if (fields.includes(name)) fieldError(name, '');
    if (errorBox.hidden === false && !consentRow.classList.contains('invalid')) setError('');
  });

  consent.addEventListener('change', () => {
    if (!consent.checked) return;
    consentRow.classList.remove('invalid');
    if (errorBox.textContent.startsWith('Please confirm your consent')) setError('');
  });

  if (guardianConsent) {
    guardianConsent.addEventListener('change', () => {
      if (!guardianConsent.checked) return;
      if (guardianConsentRow) guardianConsentRow.classList.remove('invalid');
      if (errorBox.textContent.startsWith('Parent or guardian consent')) setError('');
    });
  }

  updateGuardianUi();
}

initRegistration(document);

(() => {
  const dialog = document.getElementById('registration-popup');
  if (!dialog || typeof dialog.showModal !== 'function') return;
  const content = dialog.querySelector('.registration-scroll');
  const loading = content.querySelector('[role="status"]');
  let loaded = false;
  let pending = false;
  async function loadForm() {
    if (loaded || pending) return;
    pending = true;
    try {
      const response = await fetch('/register.html');
      if (!response.ok) throw Error();
      const template = document.createElement('template');
      template.innerHTML = await response.text();
      const form = template.content.querySelector('#form-section');
      const success = template.content.querySelector('#success-wrap');
      if (!form || !success) throw Error();
      content.replaceChildren(form, success);
      initRegistration(dialog);
      const backLink = dialog.querySelector('.back-link');
      if (backLink) {
        backLink.addEventListener('click', (event) => {
          event.preventDefault();
          dialog.close();
        });
      }
      loaded = true;
    } catch {
      loading.textContent = 'The form could not load.';
      content.querySelector('.registration-page-link').hidden = false;
    } finally {
      pending = false;
    }
  }
  for (const link of document.querySelectorAll('a[href="/register"]')) {
    if (dialog.contains(link)) continue;
    link.setAttribute('aria-haspopup', 'dialog');
    link.addEventListener('click', (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      dialog.showModal();
      loadForm();
    });
  }
  dialog.querySelector('[data-close-registration]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  });
})();
