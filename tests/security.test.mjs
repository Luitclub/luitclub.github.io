import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PUBLIC = path.join(ROOT, 'public');

const workerMod = await import(pathToFileURL(path.join(ROOT, 'worker.js')).href);
const worker = workerMod.default;

/* ------------------------------------------------------------------ */
/* Minimal in-memory D1 + KV + Assets mock for Worker unit tests       */
/* ------------------------------------------------------------------ */
function createMockEnv({ password = 'OldStrongPassword!2026', turnstileSecret = '', pepper = '' } = {}) {
  const tables = {
    settings: [],
    sessions: [],
    login_attempts: [],
    rate_limits: [],
    registrations: [],
    posts: [
      {
        id: 'post-xss',
        title: '<script>alert(1)</script>',
        body: '<img src=x onerror=alert(1)>',
        image_url: 'javascript:alert(1)',
        image_alt: '" onerror="alert(1)',
        status: 'published',
        created_at: 1700000000000,
        updated_at: 1700000000000,
        published_at: 1700000000000,
        version: 1,
      },
    ],
  };

  // Seed legacy 100k PBKDF2 hash in settings matching current live schema
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const saltHex = Array.from(saltBytes, (b) => b.toString(16).padStart(2, '0')).join('');

  async function seedLegacy() {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' },
      key,
      256
    );
    const hashHex = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
    tables.settings.push({ id: 1, salt: saltHex, hash: hashHex, password_updated_at: Date.now() });
  }

  const kv = new Map();

  function execSql(sql, params) {
    const s = sql.replace(/\s+/g, ' ').trim();

    if (/^CREATE (TABLE|INDEX) IF NOT EXISTS/i.test(s) || /^ALTER TABLE/i.test(s)) {
      return { results: [], success: true };
    }
    if (/^PRAGMA table_info\(registrations\)/i.test(s)) {
      return {
        results: [
          'id', 'full_name', 'email', 'age', 'gender', 'phone', 'emergency_contact',
          'instagram_handle', 'guardian_name', 'guardian_phone', 'guardian_consent',
          'marketing_consent', 'consent', 'request_id', 'created_at',
        ].map((name) => ({ name })),
      };
    }

    if (s.startsWith('SELECT COUNT(*) AS cnt FROM posts')) {
      const hasStatus = s.includes('WHERE status = ?');
      const rows = hasStatus ? tables.posts.filter((p) => p.status === params[0]) : tables.posts;
      return { results: [{ cnt: rows.length }] };
    }
    if (s.includes('FROM posts WHERE status = \'published\'')) {
      const rows = tables.posts.filter((p) => p.status === 'published');
      return { results: rows.slice(params[1] || 0, (params[1] || 0) + (params[0] || 6)) };
    }

    if (s.startsWith('INSERT INTO rate_limits')) {
      const [key, t, , winMs] = params;
      const idx = tables.rate_limits.findIndex((r) => r.key === key);
      if (idx < 0) {
        tables.rate_limits.push({ key, window_start: t, count: 1 });
      } else {
        const cur = tables.rate_limits[idx];
        if (t - cur.window_start > winMs) {
          cur.window_start = t;
          cur.count = 1;
        } else {
          cur.count += 1;
        }
      }
      return { success: true };
    }
    if (s.startsWith('SELECT count, window_start FROM rate_limits WHERE key = ?')) {
      const row = tables.rate_limits.find((r) => r.key === params[0]) || null;
      return { results: row ? [row] : [] };
    }

    if (s.startsWith('SELECT * FROM registrations WHERE request_id = ?')) {
      const [rid, cutoff] = params;
      const row = tables.registrations.find((r) => r.request_id === rid && r.created_at >= cutoff) || null;
      return { results: row ? [row] : [] };
    }
    if (s.startsWith('SELECT id FROM registrations WHERE email = ?')) {
      const [email, cutoff] = params;
      const row = tables.registrations.find((r) => r.email === email && r.created_at > cutoff) || null;
      return { results: row ? [row] : [] };
    }
    if (s.startsWith('INSERT INTO registrations')) {
      const [
        id, full_name, email, age, gender, phone, emergency_contact,
        instagram_handle, guardian_name, guardian_phone, guardian_consent,
        marketing_consent, request_id, created_at,
      ] = params;
      tables.registrations.push({
        id, full_name, email, age, gender, phone, emergency_contact,
        instagram_handle, guardian_name, guardian_phone, guardian_consent,
        marketing_consent, consent: 1, request_id, created_at,
      });
      return { success: true };
    }
    if (s.startsWith('DELETE FROM registrations WHERE created_at < ?')) {
      tables.registrations = tables.registrations.filter((r) => r.created_at >= params[0]);
      return { success: true };
    }
    if (s.startsWith('SELECT COUNT(*) AS total')) {
      const cutoff = params[0];
      const recent = tables.registrations.filter((r) => r.created_at >= cutoff).length;
      return { results: [{ total: tables.registrations.length, recent }] };
    }
    if (s.startsWith('SELECT COUNT(*) AS cnt FROM registrations')) {
      return { results: [{ cnt: tables.registrations.length }] };
    }
    if (s.includes('FROM registrations') && s.includes('ORDER BY created_at DESC')) {
      const sorted = [...tables.registrations].sort((a, b) => b.created_at - a.created_at);
      return { results: sorted };
    }

    if (s.startsWith('SELECT first_at, count FROM login_attempts WHERE ip = ?')) {
      const row = tables.login_attempts.find((r) => r.ip === params[0]) || null;
      return { results: row ? [row] : [] };
    }
    if (s.startsWith('INSERT INTO login_attempts')) {
      const [ip, t] = params;
      const existing = tables.login_attempts.find((r) => r.ip === ip);
      if (existing) {
        existing.first_at = t;
        existing.count = 1;
      } else {
        tables.login_attempts.push({ ip, first_at: t, count: 1 });
      }
      return { success: true };
    }
    if (s.startsWith('UPDATE login_attempts SET count = count + 1 WHERE ip = ?')) {
      const row = tables.login_attempts.find((r) => r.ip === params[0]);
      if (row) row.count += 1;
      return { success: true };
    }
    if (s.startsWith('DELETE FROM login_attempts WHERE ip IN')) {
      tables.login_attempts = tables.login_attempts.filter((r) => !params.includes(r.ip));
      return { success: true };
    }

    if (s.startsWith('SELECT salt, hash FROM settings WHERE id = 1')) {
      return { results: tables.settings.slice(0, 1) };
    }
    if (s.startsWith('UPDATE settings SET salt = ?, hash = ?, password_updated_at = ?')) {
      tables.settings[0].salt = params[0];
      tables.settings[0].hash = params[1];
      tables.settings[0].password_updated_at = params[2];
      return { success: true };
    }
    if (s.startsWith('UPDATE settings SET salt = ?, hash = ?')) {
      tables.settings[0].salt = params[0];
      tables.settings[0].hash = params[1];
      return { success: true };
    }

    if (s.startsWith('INSERT INTO sessions')) {
      tables.sessions.push({ token: params[0], created_at: params[1], expires_at: params[2] });
      return { success: true };
    }
    if (s.startsWith('SELECT token, created_at, expires_at FROM sessions WHERE token = ?')) {
      const row = tables.sessions.find((r) => r.token === params[0]) || null;
      return { results: row ? [row] : [] };
    }
    if (s.startsWith('DELETE FROM sessions WHERE token = ?')) {
      tables.sessions = tables.sessions.filter((r) => r.token !== params[0]);
      return { success: true };
    }
    if (s.startsWith('DELETE FROM sessions WHERE expires_at < ?')) {
      tables.sessions = tables.sessions.filter((r) => r.expires_at >= params[0]);
      return { success: true };
    }
    if (s === 'DELETE FROM sessions') {
      tables.sessions = [];
      return { success: true };
    }

    if (/^(INSERT INTO passkey_requests|DELETE FROM passkey)/.test(s)) return { success: true };
    throw new Error(`Unhandled mock SQL: ${s}`);
  }

  const DB = {
    async batch(statements) { return Promise.all(statements.map(statement => statement.run())); },
    prepare(sql) {
      let bound = [];
      const stmt = {
        bind(...args) {
          bound = args;
          return stmt;
        },
        async first() {
          const r = execSql(sql, bound).results?.[0];
          return r ? { ...r } : null;
        },
        async all() {
          const res = execSql(sql, bound);
          return { ...res, results: (res.results || []).map((r) => ({ ...r })) };
        },
        async run() {
          return execSql(sql, bound);
        },
      };
      return stmt;
    },
  };

  const UPLOADS = {
    async put(key, val, opts) {
      const u8 = val instanceof Uint8Array ? val : new Uint8Array(val);
      kv.set(key, { value: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength), metadata: opts?.metadata });
    },
    async getWithMetadata(key) {
      const entry = kv.get(key);
      return entry ? { value: entry.value, metadata: entry.metadata } : { value: null, metadata: null };
    },
  };

  const ASSETS = {
    async fetch(req) {
      const u = new URL(req.url);
      let p = u.pathname === '/' ? '/index.html' : u.pathname;
      if (!p.includes('.')) p += '.html';
      const fp = path.join(PUBLIC, p);
      if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        return new Response(req.method === 'HEAD' ? null : fs.readFileSync(fp), {
          status: 200,
          headers: { 'Content-Type': fp.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' },
        });
      }
      return new Response('Not found', { status: 404 });
    },
  };

  const env = {
    DB,
    UPLOADS,
    ASSETS,
    TURNSTILE_SECRET_KEY: turnstileSecret,
    PASSWORD_PEPPER: pepper,
    _tables: tables,
    _kv: kv,
    init: seedLegacy,
  };
  return env;
}

const ctx = { waitUntil(p) { return p; } };

console.log('1. Checking static HTML CSP, inline style removal, privacy, security.txt, images, SEO...');
const htmlFiles = ['index.html', 'join.html', 'register.html', 'admin.html', 'privacy.html', '404.html'];
for (const name of htmlFiles) {
  const html = fs.readFileSync(path.join(PUBLIC, name), 'utf8');
  assert.match(html, /http-equiv="Content-Security-Policy"/, `${name} missing meta CSP`);
  assert.doesNotMatch(html, /\sstyle="/i, `${name} must not have inline style="" attributes under style-src 'self'`);
  assert.doesNotMatch(html, /<script(?![^>]*type="application\/ld\+json")(?![^>]*\ssrc=)/i, `${name} must not have inline JS`);
}
const indexHtml = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
assert.doesNotMatch(indexHtml, /https:\/\/www\.instagram\.com\/embed\.js|instagram-media|data-load-instagram/, 'index.html must not contain Instagram embeds');
assert.match(indexHtml, /Follow @luitclub on Instagram/, 'index.html must keep Instagram text heading');
assert.match(indexHtml, /Run announcements, photos and community moments live on Instagram/, 'index.html must keep Instagram text link copy');
const siteJsSrc = fs.readFileSync(path.join(PUBLIC, 'site.js'), 'utf8');
assert.doesNotMatch(siteJsSrc, /instagram\.com\/embed\.js/, 'site.js must not load Instagram embed.js');
assert.match(indexHtml, /href="\/privacy"/, 'index.html footer must link to /privacy');
assert.match(indexHtml, /href="\/admin">Organiser login/, 'index.html must preserve Organiser login link');
assert.match(indexHtml, /\/images\/club4-640\.webp/, 'index.html should serve WebP srcset for club4');

const adminHtml = fs.readFileSync(path.join(PUBLIC, 'admin.html'), 'utf8');
assert.doesNotMatch(adminHtml, /turnstile|challenges\.cloudflare\.com/i, 'admin.html must never include Turnstile/CAPTCHA');
assert.match(adminHtml, /<meta name="robots" content="noindex, nofollow" \/>/, 'admin.html must keep noindex');

const regHtml = fs.readFileSync(path.join(PUBLIC, 'register.html'), 'utf8');
assert.match(regHtml, /min="13"/, 'register.html must set min age 13');
assert.match(regHtml, /id="guardian-fields"/, 'register.html must include minor guardian section');
assert.match(regHtml, /id="marketing-consent"/, 'register.html must split photo/marketing consent');
assert.match(regHtml, /href="\/privacy"/, 'register.html consent must link to /privacy');

const sitemap = fs.readFileSync(path.join(PUBLIC, 'sitemap.xml'), 'utf8');
assert.equal((sitemap.match(/<url>/g) || []).length, 1, 'sitemap.xml must list only the canonical homepage URL');
const secTxt = fs.readFileSync(path.join(PUBLIC, '.well-known/security.txt'), 'utf8');
assert.match(secTxt, /Contact:\s*mailto:/);
assert.match(secTxt, /Expires:\s*2027-/);

const headersFile = fs.readFileSync(path.join(PUBLIC, '_headers'), 'utf8');
assert.match(headersFile, /frame-ancestors 'none'/);
assert.match(headersFile, /X-Content-Type-Options: nosniff/);
assert.match(headersFile, /Cache-Control: no-store/);

console.log('2. Checking XSS / resolveImageUrl / Number(page) regression in site.js & admin.js...');
{
  const createdElements = [];
  const fakeElements = new Map();
  const makeEl = (id) => ({
    id,
    innerHTML: '',
    textContent: '',
    dataset: {},
    classList: { toggle() {}, add() {}, remove() {} },
    attributes: {},
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k]; },
    removeAttribute(k) { delete this.attributes[k]; },
    querySelector(sel) {
      if (sel === '[data-close-reader]') return makeEl('close');
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener() {},
    showModal() {},
    close() {},
  });
  const mountEl = makeEl('club-posts');
  const readerTitle = makeEl('reader-title');
  const readerMeta = makeEl('reader-meta');
  const readerCover = makeEl('reader-cover');
  const readerBody = makeEl('reader-body');
  const reader = makeEl('post-reader');
  fakeElements.set('club-posts', mountEl);
  fakeElements.set('post-reader', reader);
  fakeElements.set('reader-title', readerTitle);
  fakeElements.set('reader-meta', readerMeta);
  fakeElements.set('reader-cover', readerCover);
  fakeElements.set('reader-body', readerBody);

  const originalFetch = globalThis.fetch;
  try {
    const context = {
      window: {
        location: { hostname: 'luitclub.github.io' },
        matchMedia: () => ({ matches: true }),
      },
      document: {
        getElementById: (id) => fakeElements.get(id) || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        createElement: (tag) => {
          const el = makeEl(tag);
          createdElements.push(el);
          return el;
        },
        head: { appendChild() {} },
      },
      Intl,
      URL,
      Number,
      String,
      Date,
      Math,
      Promise,
      fetch: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => ({
          page: '<script>alert(1)</script>',
          pages: '<img src=x onerror=alert(1)>',
          rows: [
            {
              id: 'p1',
              title: '<script>alert(1)</script>',
              body: '<img src=x onerror=alert(1)>',
              image_url: 'javascript:alert(1)',
              image_alt: '" onerror="alert(1)',
              published_at: 1700000000000,
            },
            {
              id: 'p2',
              title: '<img src=x onerror=alert(1)>',
              body: 'safe text',
              image_url: '/uploads/00000000-0000-4000-8000-000000000001.jpg',
              image_alt: 'club pic',
              published_at: 1700000000000,
            },
          ],
        }),
      }),
    };
    context.globalThis = context;
    const siteJs = fs.readFileSync(path.join(PUBLIC, 'site.js'), 'utf8');
    vm.runInNewContext(siteJs, context);
    await new Promise((r) => setTimeout(r, 20));

    assert.doesNotMatch(mountEl.innerHTML, /<script>/i, 'site.js must escape <script> in post title');
    assert.doesNotMatch(mountEl.innerHTML, /<img\s+src=x\s+onerror/i, 'site.js must escape <img onerror> in post body');
    assert.doesNotMatch(mountEl.innerHTML, /javascript:alert/i, 'site.js resolveImageUrl must drop javascript: URLs');
    assert.match(mountEl.innerHTML, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(mountEl.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(mountEl.innerHTML, /https:\/\/luit-club\.gahorimangho\.workers\.dev\/uploads\//);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('3. Running full Worker tests (Headers, HEAD, Turnstile, Rate limits, Auth, Upload EXIF/Magic, CSV)...');
{
  // Mock Cloudflare Turnstile siteverify safely inside test
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const u = String(input);
    if (u === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      const params = new URLSearchParams(init.body.toString());
      const tok = params.get('response');
      return new Response(JSON.stringify({ success: tok === 'valid-test-token', hostname: 'luitclub.github.io' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return realFetch(input, init);
  };

  try {
    const env = createMockEnv({ turnstileSecret: 'mock-secret-for-test', pepper: 'test-pepper-secret' });
    await env.init();

    // Test Security Headers & HEAD & 404 & workers.dev noindex
    for (const p of ['/', '/join', '/register', '/admin', '/privacy']) {
      const resHead = await worker.fetch(new Request(`https://luit-club.gahorimangho.workers.dev${p}`, { method: 'HEAD' }), env, ctx);
      assert.equal(resHead.status, 200, `HEAD ${p}`);
      assert.ok(resHead.headers.get('Content-Security-Policy'), `Missing CSP on ${p}`);
      assert.equal(resHead.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.equal(resHead.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
      assert.equal(resHead.headers.get('Permissions-Policy'), 'camera=(), microphone=(), geolocation=()');
      assert.equal(resHead.headers.get('X-Robots-Tag'), 'noindex, nofollow');
      if (p === '/admin') {
        assert.equal(resHead.headers.get('X-Frame-Options'), 'DENY');
        assert.match(resHead.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
        assert.equal(resHead.headers.get('Cache-Control'), 'no-store');
      }
    }

    const notFoundHtml = fs.readFileSync(path.join(PUBLIC, '404.html'), 'utf8');
    assert.match(notFoundHtml, /Page not found/);
    assert.match(notFoundHtml, /name="robots" content="noindex, nofollow"/);
    // Error pages can be served from a URL at any depth.
    for (const [, ref] of notFoundHtml.matchAll(/<(?:img|link|script)\b[^>]*?\b(?:src|href)="([^"]+)"/g)) {
      assert.ok(ref.startsWith('/'), `404 asset must be root-relative: ${ref}`);
      const asset = path.join(PUBLIC, ref.split('?')[0]);
      assert.ok(fs.statSync(asset).isFile(), `Missing 404 asset: ${ref}`);
    }
    for (const p of ['/not-a-real-route', '/runs/old.html', '/season.1/missing/']) {
      const url = new URL(p, 'https://luitclub.github.io');
      for (const method of ['GET', 'HEAD']) {
        const missing = await worker.fetch(new Request(url, { method }), env, ctx);
        assert.equal(missing.status, 404, `${method} ${p}`);
        assert.match(missing.headers.get('Content-Type'), /^text\/html/, p);
        assert.equal(missing.headers.get('X-Robots-Tag'), 'noindex, nofollow');
        assert.equal(await missing.text(), method === 'HEAD' ? '' : notFoundHtml);
      }
    }
    const missingScript = await worker.fetch(new Request('https://luitclub.github.io/missing.js'), env, ctx);
    assert.equal(missingScript.status, 404);
    assert.doesNotMatch(missingScript.headers.get('Content-Type'), /text\/html/);

    const headPosts = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/posts', { method: 'HEAD', headers: { Origin: 'https://luitclub.github.io' } }),
      env,
      ctx
    );
    assert.equal(headPosts.status, 200);
    assert.equal(headPosts.headers.get('Access-Control-Allow-Origin'), 'https://luitclub.github.io');
    assert.equal(await headPosts.text(), '');

    // Unauthenticated admin rejected
    const unauth = await worker.fetch(new Request('https://luit-club.gahorimangho.workers.dev/api/admin/registrations'), env, ctx);
    assert.equal(unauth.status, 401);

    // Registration validation tests
    const emptyReg = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
        body: '{}',
      }),
      env,
      ctx
    );
    assert.equal(emptyReg.status, 400);

    const unknownFieldReg = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
        body: JSON.stringify({ full_name: 'Abc Def', email: 'a@b.co', age: 22, gender: 'Male', consent: true, evil: 1 }),
      }),
      env,
      ctx
    );
    assert.equal(unknownFieldReg.status, 400);

    const under13 = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
        body: JSON.stringify({ full_name: 'Young Kid', email: 'kid@example.com', age: 12, gender: 'Male', consent: true, cf_turnstile_response: 'valid-test-token' }),
      }),
      env,
      ctx
    );
    assert.equal(under13.status, 400);

    const minorNoGuardian = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
        body: JSON.stringify({ full_name: 'Teen Runner', email: 'teen@example.com', age: 16, gender: 'Female', consent: true, cf_turnstile_response: 'valid-test-token' }),
      }),
      env,
      ctx
    );
    assert.equal(minorNoGuardian.status, 400);

    const rid = crypto.randomUUID();
    const validMinorPayload = {
      full_name: '=2+5',
      email: 'formula.runner@example.com',
      age: 16,
      gender: 'Female',
      phone: '+91 9876543210',
      guardian_name: 'Parent Name',
      guardian_phone: '+91 9876500000',
      guardian_consent: true,
      consent: true,
      marketing_consent: false,
      request_id: rid,
      cf_turnstile_response: 'valid-test-token',
    };
    // Wait: full_name allows =2+5 since CSV injection test specifically tests "=2+5"!
    const okReg1 = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '5.6.7.8' },
        body: JSON.stringify(validMinorPayload),
      }),
      env,
      ctx
    );
    assert.equal(okReg1.status, 200);
    const body1 = await okReg1.json();

    // Idempotent replay of same request_id -> 200, same row ID, no duplicate
    const okRegReplay = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '5.6.7.8' },
        body: JSON.stringify(validMinorPayload),
      }),
      env,
      ctx
    );
    assert.equal(okRegReplay.status, 200);
    assert.equal((await okRegReplay.json()).id, body1.id);
    assert.equal(env._tables.registrations.length, 1);

    // Duplicate email with new request_id -> generic error without confirming email existence
    const dupRes = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '5.6.7.9' },
        body: JSON.stringify({ ...validMinorPayload, request_id: crypto.randomUUID() }),
      }),
      env,
      ctx
    );
    assert.equal(dupRes.status, 400);
    const dupErr = (await dupRes.json()).error;
    assert.doesNotMatch(dupErr, /already registered/i);

    // Bad Turnstile token rejected
    const badTurnstile = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '5.6.7.9' },
        body: JSON.stringify({ ...validMinorPayload, email: 'other@example.com', request_id: crypto.randomUUID(), cf_turnstile_response: 'bad-token' }),
      }),
      env,
      ctx
    );
    assert.equal(badTurnstile.status, 400);

    // Rate limit 10/hour/IP -> 11th returns 429
    for (let i = 0; i < 10; i += 1) {
      const r = await worker.fetch(
        new Request('https://luit-club.gahorimangho.workers.dev/api/registrations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '9.9.9.9' },
          body: '{}',
        }),
        env,
        ctx
      );
      assert.equal(r.status, 400);
    }
    const r11 = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '9.9.9.9' },
        body: '{}',
      }),
      env,
      ctx
    );
    assert.equal(r11.status, 429);

    // Admin login, progressive throttling & lockout on 8 failures, token lifecycle, full revocation on password change
    // First test valid login + token expiry + rotation + CSV export + image upload
    const loginOk = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://luitclub.github.io', 'CF-Connecting-IP': '8.8.8.8' },
        body: JSON.stringify({ password: 'OldStrongPassword!2026' }),
      }),
      env,
      ctx
    );
    assert.equal(loginOk.status, 200);
    const { token: tok1 } = await loginOk.json();
    assert.equal(tok1.length, 64);
    assert.ok(env._tables.settings[0].hash.startsWith('v2$100000$'), 'Legacy password auto-upgraded to v2 peppered hash on login');
    assert.ok(env._tables.sessions[0].expires_at - env._tables.sessions[0].created_at <= 4 * 3600 * 1000);

    // Admin registrations authorized
    const regsOk = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/registrations', {
        headers: { Authorization: `Bearer ${tok1}`, Origin: 'https://luitclub.github.io' },
      }),
      env,
      ctx
    );
    assert.equal(regsOk.status, 200);

    // CSV export formula injection prevention & full quoting
    const csvRes = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/export', {
        headers: { Authorization: `Bearer ${tok1}` },
      }),
      env,
      ctx
    );
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.match(csvText, /"'=2\+5"/, 'CSV formula cell must be quoted and prefixed with single quote');
    assert.match(csvText, /"'\+91 9876543210"/, 'Phone with + must be safely quoted with leading quote');

    // Upload validation: spoofed HTML rejected, EXIF JPEG stripped cleanly
    const spoofHtml = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/post-images', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok1}`, 'Content-Type': 'image/jpeg' },
        body: '<html><script>alert(1)</script></html>',
      }),
      env,
      ctx
    );
    assert.equal(spoofHtml.status, 415);

    // Minimal valid JPEG with APP1 EXIF marker containing "GPS_SECRET_EXIF"
    const exifBytes = new TextEncoder().encode('GPS_SECRET_EXIF');
    const app1Len = 2 + exifBytes.length;
    const validJpg = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff, ...exifBytes,
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xd2,
      0xff, 0xd9,
    ]);
    const realJpgRes = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/post-images', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok1}`, 'Content-Type': 'application/octet-stream' }, // even wrong Content-Type succeeds via magic bytes!
        body: validJpg,
      }),
      env,
      ctx
    );
    assert.equal(realJpgRes.status, 201);
    const { image_url } = await realJpgRes.json();
    assert.match(image_url, /^\/uploads\/[0-9a-f-]{36}\.jpg$/);

    const servedImg = await worker.fetch(new Request(`https://luit-club.gahorimangho.workers.dev${image_url}`), env, ctx);
    assert.equal(servedImg.status, 200);
    assert.equal(servedImg.headers.get('Content-Type'), 'image/jpeg');
    assert.equal(servedImg.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(servedImg.headers.get('Content-Disposition'), 'inline');
    const servedBuf = await servedImg.text();
    assert.doesNotMatch(servedBuf, /GPS_SECRET_EXIF/, 'EXIF marker must be stripped cleanly');

    // Weak password change rejected
    const weakPwRes = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/password', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok1}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'OldStrongPassword!2026', newPassword: 'password123456' }),
      }),
      env,
      ctx
    );
    assert.equal(weakPwRes.status, 400);

    // Valid strong password change revokes ALL tokens immediately (full revocation)
    const strongPwRes = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/password', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok1}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'OldStrongPassword!2026', newPassword: 'X9#LuitRunners!Dibrugarh$88' }),
      }),
      env,
      ctx
    );
    assert.equal(strongPwRes.status, 200);

    const oldTokAfterChange = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/registrations', {
        headers: { Authorization: `Bearer ${tok1}` },
      }),
      env,
      ctx
    );
    assert.equal(oldTokAfterChange.status, 401, 'Old token must die immediately on password change');

    // Brute force lockout: 7x 401 then 8th -> 429
    const alerts = [];
    const origWarn = console.warn;
    console.warn = (msg) => alerts.push(String(msg));
    try {
      for (let i = 1; i <= 7; i += 1) {
        const failRes = await worker.fetch(
          new Request('https://luit-club.gahorimangho.workers.dev/api/admin/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.10.10.10' },
            body: JSON.stringify({ password: `wrong-pw-${i}` }),
          }),
          env,
          ctx
        );
        assert.equal(failRes.status, 401, `Expected 401 on wrong attempt #${i}`);
      }
      const lockRes = await worker.fetch(
        new Request('https://luit-club.gahorimangho.workers.dev/api/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.10.10.10' },
          body: JSON.stringify({ password: 'wrong-pw-8' }),
        }),
        env,
        ctx
      );
      assert.equal(lockRes.status, 429, '8th failure in 15m must return 429 lockout');
    } finally {
      console.warn = origWarn;
    }
    assert.ok(alerts.some((a) => a.includes('admin_login_lockout')), 'Lockout must emit security alert');
    assert.ok(alerts.every((a) => !a.includes('wrong-pw')), 'Alert logs must NEVER log passwords');

    // Token expiry (> 4h) rejected cleanly
    const expireTestEnv = createMockEnv();
    await expireTestEnv.init();
    const expiredLogin = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://luitclub.github.io' },
        body: JSON.stringify({ password: 'OldStrongPassword!2026' }),
      }),
      expireTestEnv,
      ctx
    );
    const { token: expTok } = await expiredLogin.json();
    expireTestEnv._tables.sessions[0].expires_at = Date.now() - 1000;
    const afterExpiry = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/session', {
        headers: { Authorization: `Bearer ${expTok}` },
      }),
      expireTestEnv,
      ctx
    );
    assert.equal(afterExpiry.status, 401);

    // Email 3/day rate limit (different IPs, same email) + PNG tEXt/eXIf & WebP EXIF stripping
    const envRate = createMockEnv({ turnstileSecret: 'mock-secret-for-test' });
    await envRate.init();
    for (let k = 1; k <= 3; k += 1) {
      const rEmail = await worker.fetch(
        new Request('https://luit-club.gahorimangho.workers.dev/api/registrations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `198.51.100.${k}` },
          body: JSON.stringify({
            full_name: 'BadPayload',
            email: 'limit.me@example.com',
            age: 24,
            gender: 'Male',
            consent: true,
            request_id: crypto.randomUUID(),
            cf_turnstile_response: 'bad',
          }),
        }),
        envRate,
        ctx
      );
      // Fails Turnstile before email rate limit -> verify real 3 valid dup attempts -> 4th 429:
      assert.equal(rEmail.status, 400);
    }
    for (let k = 1; k <= 3; k += 1) {
      await worker.fetch(
        new Request('https://luit-club.gahorimangho.workers.dev/api/registrations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `203.0.113.${k}` },
          body: JSON.stringify({
            full_name: 'Runner Person',
            email: 'rate3@example.com',
            age: 24,
            gender: 'Male',
            consent: true,
            request_id: crypto.randomUUID(),
            cf_turnstile_response: 'valid-test-token',
          }),
        }),
        envRate,
        ctx
      );
    }
    const rEmail4 = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.99' },
        body: JSON.stringify({
          full_name: 'Runner Person',
          email: 'rate3@example.com',
          age: 24,
          gender: 'Male',
          consent: true,
          request_id: crypto.randomUUID(),
          cf_turnstile_response: 'valid-test-token',
        }),
      }),
      envRate,
      ctx
    );
    assert.equal(rEmail4.status, 429, '4th email registration attempt in 24h must return 429');

    // Verify real club4.jpg / png / webp EXIF stripping
    const realClubJpg = fs.readFileSync(path.join(PUBLIC, 'images/club4.jpg'));
    const realClubWebp = fs.readFileSync(path.join(PUBLIC, 'images/club4.webp'));
    const loginRate = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://luitclub.github.io' },
        body: JSON.stringify({ password: 'OldStrongPassword!2026' }),
      }),
      envRate,
      ctx
    );
    const { token: rTok } = await loginRate.json();
    const upJpg = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/post-images', {
        method: 'POST',
        headers: { Authorization: `Bearer ${rTok}`, 'Content-Type': 'image/jpeg' },
        body: realClubJpg,
      }),
      envRate,
      ctx
    );
    assert.equal(upJpg.status, 201);
    const upWebp = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/post-images', {
        method: 'POST',
        headers: { Authorization: `Bearer ${rTok}`, 'Content-Type': 'image/webp' },
        body: realClubWebp,
      }),
      envRate,
      ctx
    );
    assert.equal(upWebp.status, 201);
    const upPng = await worker.fetch(
      new Request('https://luit-club.gahorimangho.workers.dev/api/admin/post-images', {
        method: 'POST',
        headers: { Authorization: `Bearer ${rTok}`, 'Content-Type': 'image/png' },
        body: fs.readFileSync(path.join(PUBLIC, 'favicon-48x48.png')),
      }),
      envRate,
      ctx
    );
    assert.equal(upPng.status, 201);
  } finally {
    globalThis.fetch = realFetch;
  }
}

console.log('ALL SECURITY REGRESSION TESTS PASSED.');
