import { generateRegistrationOptions, generateAuthenticationOptions,
  verifyRegistrationResponse, verifyAuthenticationResponse } from '@simplewebauthn/server';

/*
 * Luit Club — Cloudflare Worker + D1 + KV backend + Static Assets
 * Hardened production backend preserving CORS, public API contracts, SEO, and
 * password and passkey sign-in.
 */

const SESSION_COOKIE = 'luit_session';
const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // <= 4h server-side expiry
const PAGE_SIZE = 50;
const POSTS_PAGE_SIZE = 6;
const MAX_BODY = 64 * 1024;
const MAX_REG_BODY = 16 * 1024;
const MAX_IMAGE = 5 * 1024 * 1024;

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 8;
const REG_IP_WINDOW_MS = 60 * 60 * 1000;
const REG_IP_MAX = 10;
const REG_EMAIL_WINDOW_MS = 24 * 60 * 60 * 1000;
const REG_EMAIL_MAX = 3;
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const PBKDF2_ITERATIONS = 100000; // Cloudflare Workers Web Crypto ceiling

const GENDERS = ['Male', 'Female', 'Non-binary', 'Prefer not to say'];
const ALLOWED_ORIGIN = 'https://luitclub.github.io';

const CSP_PUBLIC = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com",
  "connect-src 'self' https://luit-club.gahorimangho.workers.dev https://challenges.cloudflare.com",
  "img-src 'self' data: https://luit-club.gahorimangho.workers.dev",
  "style-src 'self'",
  "font-src 'self'",
  "frame-src https://challenges.cloudflare.com",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

const CSP_ADMIN = [
  "default-src 'self'",
  "script-src 'self'",
  "connect-src 'self' https://luit-club.gahorimangho.workers.dev",
  "img-src 'self' data: https://luit-club.gahorimangho.workers.dev",
  "style-src 'self'",
  "font-src 'self'",
  "frame-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^[+\d\s()-]{7,25}$/;
const INSTAGRAM_RE = /^@?[A-Za-z0-9._]{1,30}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ALLOWED_REG_KEYS = new Set([
  'full_name',
  'email',
  'age',
  'gender',
  'phone',
  'emergency_contact',
  'instagram_handle',
  'consent',
  'marketing_consent',
  'guardian_name',
  'guardian_phone',
  'guardian_consent',
  'website',
  'request_id',
  'cf_turnstile_response',
  'cf-turnstile-response',
]);

const BREACHED_PASSWORDS = new Set([
  'password123456',
  '12345678901234',
  '123456789012345',
  '1234567890123456',
  'qwertyuiop1234',
  'qwerty12345678',
  'luit-sunday-run-2026',
  'luitsundayrun2026',
  'luitclubdibrugarh',
  'dibrugarh5krun',
  'adminpassword1',
  'administrator1',
  'letmein1234567',
  'welcome1234567',
  'changeme123456',
  'correcthorsebatterystaple',
  'aaaaaaaaaaaaaaaa',
  '00000000000000',
  '11111111111111',
  '98765432109876',
]);

let schemaInitialized = false;

function now() {
  return Date.now();
}

function newId() {
  return crypto.randomUUID();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
}

function bytesToHex(u8) {
  return Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return bytesToHex(new Uint8Array(digest));
}

async function pepperInputBytes(password, pepper) {
  const pwBytes = new TextEncoder().encode(password);
  if (!pepper) return pwBytes;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pepper),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, pwBytes);
  return new Uint8Array(sig);
}

async function derivePbkdf2Hex(inputBytes, saltHex, iterations = PBKDF2_ITERATIONS) {
  const saltBytes = hexToBytes(saltHex);
  if (!saltBytes) throw new Error('Invalid salt.');
  const key = await crypto.subtle.importKey('raw', inputBytes, 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    key,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

async function hashPassword(password, env, existingSaltHex = null) {
  const salt = existingSaltHex || bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const pepper = typeof env?.PASSWORD_PEPPER === 'string' && env.PASSWORD_PEPPER ? env.PASSWORD_PEPPER : '';
  const inputBytes = await pepperInputBytes(password, pepper);
  const derivedHex = await derivePbkdf2Hex(inputBytes, salt, PBKDF2_ITERATIONS);
  const tag = pepper ? `v2$${PBKDF2_ITERATIONS}$${derivedHex}` : `v1$${PBKDF2_ITERATIONS}$${derivedHex}`;
  return { salt, hash: tag };
}

async function verifyPassword(password, salt, storedHash, env) {
  if (!password || !salt || typeof storedHash !== 'string' || !storedHash) return { ok: false, needsUpgrade: false };
  const pepper = typeof env?.PASSWORD_PEPPER === 'string' && env.PASSWORD_PEPPER ? env.PASSWORD_PEPPER : '';

  if (storedHash.startsWith('v2$')) {
    const parts = storedHash.split('$');
    const iters = Math.min(PBKDF2_ITERATIONS, Math.max(10000, Number(parts[1]) || PBKDF2_ITERATIONS));
    const expectedHex = parts[2] || '';
    if (!pepper || !expectedHex) return { ok: false, needsUpgrade: false };
    const inputBytes = await pepperInputBytes(password, pepper);
    const actualHex = await derivePbkdf2Hex(inputBytes, salt, iters);
    return { ok: timingSafeEqualHex(actualHex, expectedHex), needsUpgrade: false };
  }

  if (storedHash.startsWith('v1$')) {
    const parts = storedHash.split('$');
    const iters = Math.min(PBKDF2_ITERATIONS, Math.max(10000, Number(parts[1]) || PBKDF2_ITERATIONS));
    const expectedHex = parts[2] || '';
    const actualHex = await derivePbkdf2Hex(new TextEncoder().encode(password), salt, iters);
    const ok = timingSafeEqualHex(actualHex, expectedHex);
    return { ok, needsUpgrade: ok && Boolean(pepper) };
  }

  // Legacy plain 64-char hex PBKDF2 hash
  const actualHex = await derivePbkdf2Hex(new TextEncoder().encode(password), salt, PBKDF2_ITERATIONS);
  const ok = timingSafeEqualHex(actualHex, storedHash);
  return { ok, needsUpgrade: ok };
}

function isWeakOrBreachedPassword(password, currentPassword = '') {
  if (typeof password !== 'string' || password.length < 14 || password.length > 128) return true;
  if (currentPassword && timingSafeEqualHex(password, currentPassword)) return true;
  const normalized = password.toLowerCase().trim();
  const compact = normalized.replace(/[\s._-]+/g, '');
  if (BREACHED_PASSWORDS.has(normalized) || BREACHED_PASSWORDS.has(compact)) return true;
  const uniqueChars = new Set(password).size;
  if (uniqueChars < 5) return true;
  if (/^(.)\1+$/.test(password)) return true;
  if (/(01234567|12345678|23456789|98765432|abcdefgh|qwertyui)/i.test(compact)) return true;
  if (/^(password|admin|luitclub|dibrugarh)[!@#$%0-9]*$/i.test(compact)) return true;
  return false;
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin');
  if (origin !== ALLOWED_ORIGIN) return {};
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Passkey-Device',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(request, status, data, extraHeaders = {}, headOnly = false) {
  return new Response(headOnly ? null : JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(request),
      ...extraHeaders,
    },
  });
}

async function readJson(request, maxBytes = MAX_BODY) {
  const lenHeader = Number(request.headers.get('Content-Length') || 0);
  if (lenHeader > maxBytes) {
    throw Object.assign(new Error('Request is too large.'), { status: 413 });
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw Object.assign(new Error('Request is too large.'), { status: 413 });
  }
  if (!text.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw Object.assign(new Error('Invalid JSON body.'), { status: 400 });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('Invalid JSON payload.'), { status: 400 });
  }
  return parsed;
}

async function ensureSchema(env) {
  if (schemaInitialized || !env.DB) return;
  try {
    await env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, count INTEGER NOT NULL)'
    ).run();
    await env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS login_attempts (ip TEXT PRIMARY KEY, first_at INTEGER NOT NULL, count INTEGER NOT NULL)'
    ).run();

    await env.DB.prepare('CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, origin TEXT, public_key BLOB, counter INTEGER)').run();
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS passkey_requests (id TEXT PRIMARY KEY, action TEXT, origin TEXT, owner TEXT, challenge TEXT, expiry INTEGER)').run();

    const colsInfo = await env.DB.prepare('PRAGMA table_info(registrations)').all();
    const existingCols = new Set((colsInfo?.results || []).map((c) => c.name));
    const neededCols = [
      ['guardian_name', "TEXT DEFAULT ''"],
      ['guardian_phone', "TEXT DEFAULT ''"],
      ['guardian_consent', 'INTEGER DEFAULT 0'],
      ['marketing_consent', 'INTEGER DEFAULT 0'],
    ];
    for (const [colName, colDef] of neededCols) {
      if (!existingCols.has(colName)) {
        await env.DB.prepare(`ALTER TABLE registrations ADD COLUMN ${colName} ${colDef}`).run();
      }
    }
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_reg_email_created ON registrations(email, created_at)').run();
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_reg_request_id ON registrations(request_id)').run();
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_reg_created ON registrations(created_at)').run();
    schemaInitialized = true;
  } catch (err) {
    console.warn('Schema init warning:', err?.message || 'unknown');
  }
}

async function purgeExpiredData(env) {
  const cutoff = now() - RETENTION_MS;
  await env.DB.prepare('DELETE FROM registrations WHERE created_at < ?').bind(cutoff).run();
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now()).run();
}

async function hitRateLimit(env, key, windowMs) {
  const t = now();
  await env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT(key) DO UPDATE SET
       window_start = CASE WHEN ? - rate_limits.window_start > ? THEN ? ELSE rate_limits.window_start END,
       count = CASE WHEN ? - rate_limits.window_start > ? THEN 1 ELSE rate_limits.count + 1 END`
  )
    .bind(key, t, t, windowMs, t, t, windowMs)
    .run();
  const row = await env.DB.prepare('SELECT count, window_start FROM rate_limits WHERE key = ?').bind(key).first();
  return Number(row?.count || 1);
}

function emitSecurityAlert(env, ctx, details) {
  const payload = {
    source: 'luit-club-worker',
    timestamp: new Date().toISOString(),
    ...details,
  };
  console.warn(JSON.stringify(payload));
  if (typeof env.SECURITY_ALERT_WEBHOOK === 'string' && env.SECURITY_ALERT_WEBHOOK.startsWith('https://')) {
    const req = fetch(env.SECURITY_ALERT_WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: `[Luit Club Security] ${payload.event} (scope=${payload.scope}, attempts=${payload.attempts})`,
        ...payload,
      }),
    }).catch(() => {});
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(req);
  }
}

function parseCookies(request) {
  const header = request.headers.get('Cookie') || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    try {
      out[key] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      out[key] = part.slice(idx + 1).trim();
    }
  }
  return out;
}

function getTokenFromRequest(request) {
  const auth = request.headers.get('Authorization') || '';
  if (auth.startsWith('Bearer ')) {
    const bearer = auth.slice(7).trim();
    if (bearer) return bearer;
  }
  return parseCookies(request)[SESSION_COOKIE] || '';
}

async function createSession(env) {
  const token = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const t = now();
  const expiresAt = t + SESSION_TTL_MS;
  await env.DB.prepare('INSERT INTO sessions (token, created_at, expires_at) VALUES (?, ?, ?)')
    .bind(token, t, expiresAt)
    .run();
  return token;
}

async function getSession(request, env) {
  const token = getTokenFromRequest(request);
  if (!token || !/^[0-9a-f]{64}$/i.test(token)) return null;
  const row = await env.DB.prepare('SELECT token, created_at, expires_at FROM sessions WHERE token = ?')
    .bind(token)
    .first();
  if (!row) return null;
  if (row.expires_at < now()) {
    await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  return row;
}

function sessionCookieHeader(token, maxAgeSec) {
  return `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`;
}

async function requireAdmin(request, env) {
  const session = await getSession(request, env);
  if (!session) {
    return { error: jsonResponse(request, 401, { error: 'Please sign in to continue.' }) };
  }
  return { session };
}

async function verifyTurnstile(request, env, token, requestId) {
  const secret = typeof env.TURNSTILE_SECRET_KEY === 'string' ? env.TURNSTILE_SECRET_KEY.trim() : '';
  if (!secret) return true; // Progressive rollout until Cloudflare secret + Site Key are added
  if (typeof token !== 'string' || !token.trim() || token.length > 2048) {
    throw Object.assign(new Error('Please complete the verification check and try again.'), { status: 400 });
  }
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const body = new URLSearchParams({
    secret,
    response: token.trim(),
  });
  if (ip) body.set('remoteip', ip);
  if (requestId) body.set('idempotency_key', requestId);

  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const outcome = await res.json().catch(() => ({ success: false }));
  if (!outcome?.success) {
    throw Object.assign(new Error('Verification failed. Please reload the check and try again.'), { status: 400 });
  }
  if (
    outcome.hostname &&
    outcome.hostname !== 'example.com' &&
    outcome.hostname !== 'luitclub.github.io' &&
    outcome.hostname !== 'luit-club.gahorimangho.workers.dev'
  ) {
    throw Object.assign(new Error('Verification failed for this origin.'), { status: 400 });
  }
  return true;
}

function validateRegistration(input) {
  const unknownKeys = Object.keys(input).filter((k) => !ALLOWED_REG_KEYS.has(k));
  if (unknownKeys.length) {
    throw Object.assign(new Error('Unexpected registration field provided.'), { status: 400 });
  }

  const errors = {};
  const full_name = cleanText(input.full_name, 100);
  const email = cleanText(input.email, 254).toLowerCase();
  const rawAge = typeof input.age === 'number' ? input.age : cleanText(String(input.age ?? ''), 10);
  const age = rawAge === '' ? NaN : Number(rawAge);
  const gender = typeof input.gender === 'string' ? input.gender : '';
  const phone = cleanText(input.phone, 25);
  const emergency_contact = cleanText(input.emergency_contact, 25);
  const instagram_handle = cleanText(input.instagram_handle, 31);
  const guardian_name = cleanText(input.guardian_name, 100);
  const guardian_phone = cleanText(input.guardian_phone, 25);
  const guardian_consent = input.guardian_consent === true;
  const marketing_consent = input.marketing_consent === true;
  const turnstileToken =
    typeof input.cf_turnstile_response === 'string'
      ? input.cf_turnstile_response
      : typeof input['cf-turnstile-response'] === 'string'
        ? input['cf-turnstile-response']
        : '';

  if (full_name.length < 2) errors.full_name = 'Enter your full name.';
  else if (/[<>]/.test(full_name)) errors.full_name = 'Enter a valid name.';
  if (!EMAIL_RE.test(email) || email.includes('..')) errors.email = 'Enter a valid email address.';

  if (!Number.isInteger(age) || age < 1 || age > 100) {
    errors.age = 'Enter a valid age.';
  } else if (age < 13) {
    errors.age =
      'Runners must be at least 13 years old to register online. Under-13 participants can attend on Sunday with a parent or guardian.';
  } else if (age < 18) {
    if (guardian_name.length < 2 || /[<>]/.test(guardian_name)) {
      errors.guardian_name = 'Enter your parent or guardian’s full name.';
    }
    if (!PHONE_RE.test(guardian_phone)) {
      errors.guardian_phone = 'Enter a valid parent or guardian phone number.';
    }
    if (!guardian_consent) {
      errors.guardian_consent = 'Parent or guardian consent is required for runners under 18.';
    }
  }

  if (!GENDERS.includes(gender)) errors.gender = 'Please select a gender option.';
  if (phone && !PHONE_RE.test(phone)) errors.phone = 'Enter a valid phone number.';
  if (emergency_contact && !PHONE_RE.test(emergency_contact)) {
    errors.emergency_contact = 'Enter a valid phone number.';
  }
  if (instagram_handle && !INSTAGRAM_RE.test(instagram_handle)) {
    errors.instagram_handle = 'Enter a valid Instagram handle.';
  }
  if (input.consent !== true) errors.consent = 'Please confirm your consent to register.';
  if (input.website) errors.website = 'Registration could not be saved.';

  let request_id;
  if (input.request_id !== undefined && input.request_id !== null && input.request_id !== '') {
    if (typeof input.request_id !== 'string' || !UUID_RE.test(input.request_id)) {
      errors.request_id = 'Invalid request reference.';
    } else {
      request_id = input.request_id;
    }
  } else {
    request_id = newId();
  }

  const firstError = Object.values(errors)[0];
  if (firstError) throw Object.assign(new Error(firstError), { status: 400, errors });

  return {
    full_name,
    email,
    age,
    gender,
    phone,
    emergency_contact,
    instagram_handle,
    guardian_name: age < 18 ? guardian_name : '',
    guardian_phone: age < 18 ? guardian_phone : '',
    guardian_consent: age < 18 && guardian_consent ? 1 : 0,
    marketing_consent: marketing_consent ? 1 : 0,
    request_id,
    turnstileToken,
  };
}

function publicRegistration(reg) {
  return {
    id: reg.id,
    full_name: reg.full_name,
    email: reg.email,
    age: reg.age,
    gender: reg.gender,
    phone: reg.phone,
    emergency_contact: reg.emergency_contact,
    instagram_handle: reg.instagram_handle,
    guardian_name: reg.guardian_name || '',
    guardian_phone: reg.guardian_phone || '',
    guardian_consent: Boolean(reg.guardian_consent),
    marketing_consent: Boolean(reg.marketing_consent),
    created_at: reg.created_at,
  };
}

function validatePost(input, existing) {
  const title = cleanText(input.title, 120);
  const body = cleanText(input.body, 8000);
  const image_url = typeof input.image_url === 'string' ? input.image_url.trim().slice(0, 500) : '';
  const image_alt = cleanText(input.image_alt, 200);
  const status = input.status === 'published' ? 'published' : 'draft';

  if (title.length < 2) throw Object.assign(new Error('Add a title for this post.'), { status: 400 });
  if (body.length > 8000) throw Object.assign(new Error('Post text is too long.'), { status: 400 });
  if (image_url && !/^(\/images\/|\/uploads\/|https:\/\/)/.test(image_url)) {
    throw Object.assign(new Error('Choose a valid cover image.'), { status: 400 });
  }
  if (image_url && /\.\.|[\u0000-\u0020\u007f]/.test(image_url)) {
    throw Object.assign(new Error('Choose a valid cover image.'), { status: 400 });
  }
  if (existing && Number(input.version) !== existing.version) {
    throw Object.assign(new Error('This post changed in another session. Refresh and try again.'), { status: 409 });
  }

  return { title, body, image_url, image_alt, status };
}

function escapeLike(str) {
  return str.replace(/[\\%_]/g, '\\$&');
}

function buildRegistrationWhere(search, gender) {
  const clauses = [];
  const params = [];
  if (search) {
    const pattern = `%${escapeLike(search)}%`;
    clauses.push("(LOWER(full_name) LIKE ? ESCAPE '\\' OR LOWER(email) LIKE ? ESCAPE '\\' OR LOWER(phone) LIKE ? ESCAPE '\\')");
    params.push(pattern, pattern, pattern);
  }
  if (GENDERS.includes(gender)) {
    clauses.push('gender = ?');
    params.push(gender);
  }
  return {
    whereSql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

function csvEscape(value) {
  let str = value == null ? '' : String(value);
  if (/^[\u0009\u000d=+\-@]/.test(str)) {
    str = `'${str}`;
  } else if (/^[ ]+[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replaceAll('"', '""')}"`;
}

/* ------------------------------------------------------------------ */
/* Binary Image Verification & EXIF Stripping (JPEG / PNG / WebP)     */
/* ------------------------------------------------------------------ */

function detectImageMagic(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { contentType: 'image/jpeg', ext: 'jpg' };
  }
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { contentType: 'image/png', ext: 'png' };
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { contentType: 'image/webp', ext: 'webp' };
  }
  return null;
}

function stripJpegMetadata(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const chunks = [bytes.slice(0, 2)];
  let i = 2;
  let seenSos = false;
  let seenSof = false;

  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    while (i < bytes.length && bytes[i] === 0xff) i += 1;
    if (i >= bytes.length) return null;
    const marker = bytes[i];
    i += 1;

    if (marker === 0xd9) {
      chunks.push(new Uint8Array([0xff, 0xd9]));
      break;
    }
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      chunks.push(new Uint8Array([0xff, marker]));
      continue;
    }
    if (marker === 0xda) {
      if (!seenSof) return null;
      seenSos = true;
      chunks.push(new Uint8Array([0xff, marker]));
      chunks.push(bytes.slice(i));
      break;
    }
    if (i + 2 > bytes.length) return null;
    const segLen = (bytes[i] << 8) | bytes[i + 1];
    if (segLen < 2 || i + segLen > bytes.length) return null;

    if ((marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      seenSof = true;
    }

    const dropMarker = marker === 0xfe || marker === 0xe1 || (marker >= 0xe3 && marker <= 0xef);
    if (!dropMarker) {
      chunks.push(new Uint8Array([0xff, marker]));
      chunks.push(bytes.slice(i, i + segLen));
    }
    i += segLen;
  }

  if (!seenSos || !seenSof) return null;
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function stripPngMetadata(bytes) {
  if (bytes.length < 33) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [bytes.slice(0, 8)];
  let pos = 8;
  let seenIhdr = false;
  let seenIdat = false;
  let seenIend = false;
  const dropTypes = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME', 'pCAL', 'sCAL']);

  while (pos + 12 <= bytes.length) {
    const len = view.getUint32(pos, false);
    const end = pos + 12 + len;
    if (end > bytes.length) return null;
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    if (!/^[A-Za-z]{4}$/.test(type)) return null;
    if (!seenIhdr) {
      if (type !== 'IHDR' || len !== 13) return null;
      seenIhdr = true;
    }
    if (type === 'IDAT') seenIdat = true;
    if (!dropTypes.has(type)) {
      chunks.push(bytes.slice(pos, end));
    }
    pos = end;
    if (type === 'IEND') {
      seenIend = true;
      break;
    }
  }

  if (!seenIhdr || !seenIdat || !seenIend) return null;
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function stripWebpMetadata(bytes) {
  if (bytes.length < 20) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffSize = view.getUint32(4, true);
  if (riffSize + 8 > bytes.length + 1) return null;
  const endLimit = Math.min(bytes.length, riffSize + 8);
  const chunks = [];
  let pos = 12;
  let seenFrame = false;

  while (pos + 8 <= endLimit) {
    const type = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
    const size = view.getUint32(pos + 4, true);
    const padded = size + (size % 2);
    const next = pos + 8 + padded;
    if (next > bytes.length) return null;

    if (type === 'VP8 ' || type === 'VP8L' || type === 'VP8X' || type === 'ANMF') {
      seenFrame = true;
    }
    if (type !== 'EXIF' && type !== 'XMP ') {
      const slice = bytes.slice(pos, next);
      if (type === 'VP8X' && size >= 1) {
        // Clear EXIF (0x08) and XMP (0x04) metadata flags in VP8X header
        slice[8] &= ~(0x08 | 0x04);
      }
      chunks.push(slice);
    }
    pos = next;
  }

  if (!seenFrame) return null;
  const bodyLen = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(12 + bodyLen);
  out.set(bytes.slice(0, 12), 0);
  new DataView(out.buffer).setUint32(4, 4 + bodyLen, true);
  let off = 12;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function validateAndStripImage(rawBuffer) {
  const bytes = new Uint8Array(rawBuffer);
  const magic = detectImageMagic(bytes);
  if (!magic) return null;
  let cleaned = null;
  if (magic.contentType === 'image/jpeg') cleaned = stripJpegMetadata(bytes);
  else if (magic.contentType === 'image/png') cleaned = stripPngMetadata(bytes);
  else if (magic.contentType === 'image/webp') cleaned = stripWebpMetadata(bytes);
  if (!cleaned || !cleaned.byteLength) return null;
  return { ...magic, bytes: cleaned };
}

/* ------------------------------------------------------------------ */
/* Admin Brute-Force Tracking                                         */
/* ------------------------------------------------------------------ */

async function recordFailureKey(env, key, t) {
  const row = await env.DB.prepare('SELECT first_at, count FROM login_attempts WHERE ip = ?').bind(key).first();
  if (!row || t - row.first_at > LOGIN_WINDOW_MS) {
    await env.DB.prepare(
      'INSERT INTO login_attempts (ip, first_at, count) VALUES (?, ?, 1) ON CONFLICT(ip) DO UPDATE SET first_at = excluded.first_at, count = 1'
    )
      .bind(key, t)
      .run();
    return 1;
  }
  const prevCount = Number(row.count);
  await env.DB.prepare('UPDATE login_attempts SET count = count + 1 WHERE ip = ?').bind(key).run();
  return prevCount + 1;
}

async function isLockedKey(env, key, t) {
  const row = await env.DB.prepare('SELECT first_at, count FROM login_attempts WHERE ip = ?').bind(key).first();
  if (!row || t - row.first_at > LOGIN_WINDOW_MS) return { locked: false, count: 0 };
  return { locked: row.count >= LOGIN_MAX_FAILURES, count: Number(row.count) };
}

/* ------------------------------------------------------------------ */
/* API Router                                                         */
/* ------------------------------------------------------------------ */

async function signIn(request, env, passwordLogin) {
  const t = now();
  const oldToken = getTokenFromRequest(request);
  if (oldToken) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(oldToken).run();
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(t).run();

  const token = await createSession(env);
  if (passwordLogin) {
    await env.DB.prepare("INSERT INTO passkey_requests VALUES (?, 'password', '', '', '', ?)")
      .bind(token, t + 300000).run();
  }
  const origin = request.headers.get('Origin');
  const payload = origin === ALLOWED_ORIGIN ? { verified: true, signedIn: true, token } : { verified: true, signedIn: true };
  return jsonResponse(request, 200, payload, {
    'Set-Cookie': sessionCookieHeader(token, Math.floor(SESSION_TTL_MS / 1000)),
  });
}

async function fingerprint(request, env, action, phase) {
  const origin = request.headers.get('Origin');
  const fail = (status = 401, error = 'Passkey verification failed. Please use your password.') =>
    jsonResponse(request, status, { error });
  if (origin !== ALLOWED_ORIGIN && origin !== 'https://luit-club.gahorimangho.workers.dev') return fail(403);
  const rpID = new URL(origin).hostname;
  const ip = await sha256Hex(request.headers.get('CF-Connecting-IP') || 'unknown');
  if (await hitRateLimit(env, 'passkey:' + ip, 60000) > 30) return fail(429, 'Please wait a minute and retry.');
  const db = env.DB;
  const registering = action === 'register';
  let owner = '';
  if (registering) {
    const session = await getSession(request, env);
    if (!session || session.created_at < now() - 300000 ||
        !await db.prepare("SELECT id FROM passkey_requests WHERE id = ? AND action = 'password' AND expiry > ?")
          .bind(session.token, now()).first()) {
      return fail(403, 'Sign out and sign in with your password before adding a passkey.');
    }
    owner = session.token;
  }
  const body = await readJson(request, 65536);
  if (body.username !== 'admin') return fail(400);
  if (phase === 'start') {
    await db.prepare('DELETE FROM passkey_requests WHERE expiry <= ?').bind(now()).run();
    // A device credential may need its public ID supplied on subsequent logins.
    // The browser's hint never replaces signature, origin or verification checks.
    const device = request.headers.get('X-Passkey-Device');
    const compatibility = registering && device === 'create';
    const allowCredentials = device && /^[A-Za-z0-9_-]{1,1400}$/.test(device)
      ? [{ id: device, transports: ['internal'] }] : undefined;
    const options = registering
      ? await generateRegistrationOptions({
          rpID, rpName: 'Luit Club', userName: 'admin', userID: new TextEncoder().encode('luit-organiser'),
          userDisplayName: 'Luit Club organiser',
          supportedAlgorithmIDs: [-7, -257],
          authenticatorSelection: {
            authenticatorAttachment: 'platform', userVerification: 'required',
            residentKey: compatibility ? 'discouraged' : 'required',
          },
          excludeCredentials: (await db.prepare('SELECT id FROM passkeys WHERE origin = ?').bind(origin).all()).results,
        })
      : await generateAuthenticationOptions({ rpID, userVerification: 'required', allowCredentials });
    const challengeId = crypto.randomUUID();
    await db.prepare('INSERT INTO passkey_requests VALUES (?, ?, ?, ?, ?, ?)')
      .bind(challengeId, action, origin, owner, options.challenge, now() + 120000).run();
    return jsonResponse(request, 200, { options, challengeId });
  }
  const { response, challengeId } = body;
  if (typeof challengeId !== 'string' || typeof response?.id !== 'string') return fail(400);
  const pending = await db.prepare(`DELETE FROM passkey_requests WHERE id = ? AND action = ?
    AND origin = ? AND owner = ? AND expiry > ? RETURNING challenge`)
    .bind(challengeId, action, origin, owner, now()).first();
  if (!pending) return fail();
  const checks = { response, expectedOrigin: origin, expectedRPID: rpID,
    expectedChallenge: pending.challenge, requireUserVerification: true };
  if (registering) {
    const result = await verifyRegistrationResponse(checks).catch(() => null);
    if (!result?.verified) return fail();
    const { id, publicKey, counter } = result.registrationInfo.credential;
    const saved = await db.prepare(`INSERT OR IGNORE INTO passkeys SELECT ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM sessions WHERE token = ? AND expires_at > ?)`)
      .bind(id, origin, publicKey, counter, owner, now()).run();
    return saved.meta.changes ? jsonResponse(request, 200, { verified: true, credentialId: id }) : fail();
  }
  const key = await db.prepare('SELECT * FROM passkeys WHERE id = ? AND origin = ?').bind(response.id, origin).first();
  if (!key) return fail();
  const result = await verifyAuthenticationResponse({ ...checks,
    credential: { id: key.id, publicKey: new Uint8Array(key.public_key), counter: key.counter },
  }).catch(() => null);
  if (!result?.verified) return fail();
  const updated = await db.prepare('UPDATE passkeys SET counter = ? WHERE id = ? AND counter = ?')
    .bind(result.authenticationInfo.newCounter, key.id, key.counter).run();
  if (!updated.meta.changes) return fail();
  return signIn(request, env, false);
}

async function handleApi(request, env, url, ctx) {
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method;

  await ensureSchema(env);

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        Allow: 'GET, HEAD, POST, PATCH, DELETE, OPTIONS',
        ...corsHeaders(request),
      },
    });
  }

  /* Public posts (GET and HEAD behave identically) */
  if (pathname === '/api/posts' && (method === 'GET' || method === 'HEAD')) {
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const countRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM posts WHERE status = 'published'").first();
    const total = Number(countRow?.cnt || 0);
    const pages = Math.max(1, Math.ceil(total / POSTS_PAGE_SIZE));
    const offset = (page - 1) * POSTS_PAGE_SIZE;
    const { results } =
      method === 'HEAD'
        ? { results: [] }
        : await env.DB.prepare(
            `SELECT id, title, body, image_url, image_alt, status, created_at, updated_at, published_at, version
             FROM posts WHERE status = 'published'
             ORDER BY COALESCE(published_at, created_at, 0) DESC
             LIMIT ? OFFSET ?`
          )
            .bind(POSTS_PAGE_SIZE, offset)
            .all();
    return jsonResponse(request, 200, { rows: results || [], total, page, pages }, {}, method === 'HEAD');
  }

  /* Public registration (rate-limited, Turnstile-verified, 16KB capped, strict allowlist, 24h idempotent) */
  if (pathname === '/api/registrations' && method === 'POST') {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const ipHash = await sha256Hex(ip);
    const ipCount = await hitRateLimit(env, `reg_ip:${ipHash}`, REG_IP_WINDOW_MS);
    if (ipCount > REG_IP_MAX) {
      return jsonResponse(
        request,
        429,
        { error: 'Too many registration attempts. Please try again later.' },
        { 'Retry-After': '3600' }
      );
    }

    const body = await readJson(request, MAX_REG_BODY);
    const data = validateRegistration(body);

    const idempCutoff = now() - 24 * 60 * 60 * 1000;
    const existing = await env.DB.prepare(
      'SELECT * FROM registrations WHERE request_id = ? AND created_at >= ? LIMIT 1'
    )
      .bind(data.request_id, idempCutoff)
      .first();
    if (existing) {
      return jsonResponse(request, 200, publicRegistration(existing));
    }

    await verifyTurnstile(request, env, data.turnstileToken, data.request_id);

    const emailHash = await sha256Hex(data.email);
    const emailCount = await hitRateLimit(env, `reg_email:${emailHash}`, REG_EMAIL_WINDOW_MS);
    if (emailCount > REG_EMAIL_MAX) {
      return jsonResponse(
        request,
        429,
        { error: 'Too many registration attempts. Please try again later.' },
        { 'Retry-After': '3600' }
      );
    }

    const dupCutoff = now() - 7 * 86400000;
    const dup = await env.DB.prepare(
      'SELECT id FROM registrations WHERE email = ? AND created_at > ? LIMIT 1'
    )
      .bind(data.email, dupCutoff)
      .first();
    if (dup) {
      return jsonResponse(request, 400, {
        error: 'Registration could not be completed. Please review your details or message @luitclub.',
      });
    }

    const reg = {
      id: newId(),
      full_name: data.full_name,
      email: data.email,
      age: data.age,
      gender: data.gender,
      phone: data.phone,
      emergency_contact: data.emergency_contact,
      instagram_handle: data.instagram_handle,
      guardian_name: data.guardian_name,
      guardian_phone: data.guardian_phone,
      guardian_consent: data.guardian_consent,
      marketing_consent: data.marketing_consent,
      request_id: data.request_id,
      created_at: now(),
    };
    await env.DB.prepare(
      `INSERT INTO registrations
       (id, full_name, email, age, gender, phone, emergency_contact, instagram_handle, guardian_name, guardian_phone, guardian_consent, marketing_consent, consent, request_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    )
      .bind(
        reg.id,
        reg.full_name,
        reg.email,
        reg.age,
        reg.gender,
        reg.phone,
        reg.emergency_contact,
        reg.instagram_handle,
        reg.guardian_name,
        reg.guardian_phone,
        reg.guardian_consent,
        reg.marketing_consent,
        reg.request_id,
        reg.created_at
      )
      .run();

    const cleanupPromise = purgeExpiredData(env).catch(() => {});
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(cleanupPromise);

    return jsonResponse(request, 200, publicRegistration(reg));
  }

  const route = pathname.match(/^\/api\/fingerprint\/(register|login)\/(start|finish)$/);
  if (route && method === 'POST') return fingerprint(request, env, route[1], route[2]);

  /* Admin session check */
  if (pathname === '/api/admin/session' && method === 'GET') {
    const session = await getSession(request, env);
    if (!session) return jsonResponse(request, 401, { error: 'Please sign in to continue.' });
    return jsonResponse(request, 200, { signedIn: true });
  }

  /* Admin login — NO Turnstile/CAPTCHA/2FA; server-side progressive delay + lockout + rotation */
  if (pathname === '/api/admin/login' && method === 'POST') {
    const rawIp = request.headers.get('CF-Connecting-IP') || 'unknown';
    const ipKey = `ip:${await sha256Hex(rawIp)}`;
    const acctKey = 'acct:admin';
    const t = now();

    const ipState = await isLockedKey(env, ipKey, t);
    const acctState = await isLockedKey(env, acctKey, t);
    if (ipState.locked || acctState.locked) {
      emitSecurityAlert(env, ctx, {
        event: 'admin_login_locked_attempt',
        scope: ipState.locked ? 'ip' : 'account',
        attempts: Math.max(ipState.count, acctState.count),
      });
      return jsonResponse(
        request,
        429,
        { error: 'Too many sign-in attempts. Please wait 15 minutes and try again.' },
        { 'Retry-After': '900' }
      );
    }

    const prevFailures = Math.max(ipState.count, acctState.count);
    if (prevFailures >= 3) {
      const delayMs = Math.min(2500, 350 * Math.pow(2, prevFailures - 3));
      await sleep(delayMs);
    }

    const body = await readJson(request, 4096);
    const password = typeof body.password === 'string' ? body.password : '';
    const settings = await env.DB.prepare('SELECT salt, hash FROM settings WHERE id = 1').first();
    const verification =
      password.length > 0 && password.length <= 128 && settings
        ? await verifyPassword(password, settings.salt, settings.hash, env)
        : { ok: false, needsUpgrade: false };

    if (!verification.ok) {
      const newIpCount = await recordFailureKey(env, ipKey, t);
      const newAcctCount = await recordFailureKey(env, acctKey, t);
      const peak = Math.max(newIpCount, newAcctCount);
      if (peak === 4 || peak >= LOGIN_MAX_FAILURES) {
        emitSecurityAlert(env, ctx, {
          event: peak >= LOGIN_MAX_FAILURES ? 'admin_login_lockout' : 'admin_login_repeated_failures',
          scope: newIpCount >= newAcctCount ? 'ip' : 'account',
          attempts: peak,
        });
      }
      if (peak >= LOGIN_MAX_FAILURES) {
        return jsonResponse(
          request,
          429,
          { error: 'Too many sign-in attempts. Please wait 15 minutes and try again.' },
          { 'Retry-After': '900' }
        );
      }
      return jsonResponse(request, 401, { error: 'Sign-in failed. Please check your password and try again.' });
    }

    if (verification.needsUpgrade) {
      const upgraded = await hashPassword(password, env);
      await env.DB.prepare('UPDATE settings SET salt = ?, hash = ? WHERE id = 1')
        .bind(upgraded.salt, upgraded.hash)
        .run();
    }

    await env.DB.prepare('DELETE FROM login_attempts WHERE ip IN (?, ?)').bind(ipKey, acctKey).run();
    return signIn(request, env, true);
  }

  if (pathname === '/api/admin/logout' && method === 'POST') {
    const token = getTokenFromRequest(request);
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return jsonResponse(request, 200, { signedOut: true }, { 'Set-Cookie': sessionCookieHeader('', 0) });
  }

  /* Protected admin routes */
  const auth = await requireAdmin(request, env);
  if (auth.error) return auth.error;

  if (pathname === '/api/admin/password' && method === 'POST') {
    const body = await readJson(request, 4096);
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const settings = await env.DB.prepare('SELECT salt, hash FROM settings WHERE id = 1').first();
    const currentCheck = settings
      ? await verifyPassword(currentPassword, settings.salt, settings.hash, env)
      : { ok: false };
    if (!currentCheck.ok) {
      return jsonResponse(request, 400, { error: 'Current password verification failed.' });
    }
    if (newPassword.length < 14) {
      return jsonResponse(request, 400, { error: 'Use at least 14 characters for the new password.' });
    }
    if (newPassword.length > 128) {
      return jsonResponse(request, 400, { error: 'Use 128 characters or fewer.' });
    }
    if (isWeakOrBreachedPassword(newPassword, currentPassword)) {
      return jsonResponse(request, 400, {
        error: 'Choose a stronger password that is not common, repetitive, or previously breached.',
      });
    }

    const { salt, hash } = await hashPassword(newPassword, env);
    // Change the password and revoke every sign-in method atomically.
    await env.DB.batch([
      env.DB.prepare('UPDATE settings SET salt = ?, hash = ?, password_updated_at = ? WHERE id = 1')
        .bind(salt, hash, now()),
      env.DB.prepare('DELETE FROM sessions'),
      env.DB.prepare('DELETE FROM passkeys'),
      env.DB.prepare('DELETE FROM passkey_requests'),
    ]);
    return jsonResponse(
      request,
      200,
      { updated: true },
      { 'Set-Cookie': sessionCookieHeader('', 0) }
    );
  }

  if (pathname === '/api/admin/registrations' && method === 'GET') {
    const cleanupPromise = purgeExpiredData(env).catch(() => {});
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(cleanupPromise);

    const search = (url.searchParams.get('search') || '').trim().toLowerCase();
    const gender = url.searchParams.get('gender') || 'all';
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const cutoff = now() - 7 * 86400000;

    const { whereSql, params } = buildRegistrationWhere(search, gender);
    const totals = await env.DB.prepare(
      'SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS recent FROM registrations'
    )
      .bind(cutoff)
      .first();

    const matchedRow = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM registrations ${whereSql}`)
      .bind(...params)
      .first();
    const matched = Number(matchedRow?.cnt || 0);
    const pages = Math.max(1, Math.ceil(matched / PAGE_SIZE));
    const offset = (page - 1) * PAGE_SIZE;

    const { results } = await env.DB.prepare(
      `SELECT id, full_name, email, age, gender, phone, emergency_contact, instagram_handle, guardian_name, guardian_phone, guardian_consent, marketing_consent, created_at
       FROM registrations ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`
    )
      .bind(...params, PAGE_SIZE, offset)
      .all();

    return jsonResponse(request, 200, {
      rows: results || [],
      total: Number(totals?.total || 0),
      recent: Number(totals?.recent || 0),
      matched,
      page,
      pages,
    });
  }

  const regMatch = pathname.match(/^\/api\/admin\/registrations\/([0-9a-f-]{36})$/i);
  if (regMatch && method === 'DELETE') {
    const id = regMatch[1];
    const existing = await env.DB.prepare('SELECT id FROM registrations WHERE id = ?').bind(id).first();
    if (!existing) return jsonResponse(request, 404, { error: 'That registration no longer exists.' });
    await env.DB.prepare('DELETE FROM registrations WHERE id = ?').bind(id).run();
    return jsonResponse(request, 200, { deleted: id });
  }

  if (pathname === '/api/admin/export' && method === 'GET') {
    const search = (url.searchParams.get('search') || '').trim().toLowerCase();
    const gender = url.searchParams.get('gender') || 'all';
    const { whereSql, params } = buildRegistrationWhere(search, gender);
    const { results } = await env.DB.prepare(
      `SELECT full_name, email, age, gender, phone, emergency_contact, instagram_handle, guardian_name, guardian_phone, marketing_consent, created_at
       FROM registrations ${whereSql} ORDER BY created_at DESC`
    )
      .bind(...params)
      .all();

    const header = [
      'Full name',
      'Email',
      'Age',
      'Gender',
      'Phone',
      'Emergency phone',
      'Instagram',
      'Guardian name',
      'Guardian phone',
      'Marketing opt-in',
      'Registered at',
    ];
    const lines = [header.map(csvEscape).join(',')];
    for (const r of results || []) {
      lines.push(
        [
          r.full_name,
          r.email,
          r.age,
          r.gender,
          r.phone,
          r.emergency_contact,
          r.instagram_handle,
          r.guardian_name || '',
          r.guardian_phone || '',
          r.marketing_consent ? 'Yes' : 'No',
          new Date(r.created_at).toISOString(),
        ]
          .map(csvEscape)
          .join(',')
      );
    }
    const stamp = new Date().toISOString().slice(0, 10);
    return new Response(`\uFEFF${lines.join('\r\n')}\r\n`, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="luit-5k-registrations-${stamp}.csv"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...corsHeaders(request),
      },
    });
  }

  if (pathname === '/api/admin/posts' && method === 'GET') {
    const status = url.searchParams.get('status') || 'all';
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const validFilter = ['published', 'draft', 'removed'].includes(status);
    const whereSql = validFilter ? 'WHERE status = ?' : '';
    const params = validFilter ? [status] : [];

    const countRow = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM posts ${whereSql}`).bind(...params).first();
    const total = Number(countRow?.cnt || 0);
    const pages = Math.max(1, Math.ceil(total / POSTS_PAGE_SIZE));
    const offset = (page - 1) * POSTS_PAGE_SIZE;

    const { results } = await env.DB.prepare(
      `SELECT id, title, body, image_url, image_alt, status, created_at, updated_at, published_at, version
       FROM posts ${whereSql} ORDER BY COALESCE(updated_at, created_at, 0) DESC LIMIT ? OFFSET ?`
    )
      .bind(...params, POSTS_PAGE_SIZE, offset)
      .all();

    return jsonResponse(request, 200, { rows: results || [], total, page, pages });
  }

  if (pathname === '/api/admin/posts' && method === 'POST') {
    const body = await readJson(request, MAX_BODY);
    const data = validatePost(body);
    const t = now();
    const post = {
      id: newId(),
      ...data,
      created_at: t,
      updated_at: t,
      published_at: data.status === 'published' ? t : null,
      version: 1,
    };
    await env.DB.prepare(
      `INSERT INTO posts (id, title, body, image_url, image_alt, status, created_at, updated_at, published_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        post.id,
        post.title,
        post.body,
        post.image_url,
        post.image_alt,
        post.status,
        post.created_at,
        post.updated_at,
        post.published_at,
        post.version
      )
      .run();
    return jsonResponse(request, 201, post);
  }

  const postMatch = pathname.match(/^\/api\/admin\/posts\/([\w-]{1,64})$/);
  if (postMatch && method === 'PATCH') {
    const id = postMatch[1];
    const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
    if (!post) return jsonResponse(request, 404, { error: 'That post no longer exists.' });
    const body = await readJson(request, MAX_BODY);
    const data = validatePost(body, post);
    const t = now();
    const nextPub = data.status === 'published' && !post.published_at ? t : post.published_at;
    const nextVersion = post.version + 1;
    await env.DB.prepare(
      `UPDATE posts SET title = ?, body = ?, image_url = ?, image_alt = ?, status = ?, updated_at = ?, published_at = ?, version = ?
       WHERE id = ?`
    )
      .bind(data.title, data.body, data.image_url, data.image_alt, data.status, t, nextPub, nextVersion, id)
      .run();
    return jsonResponse(request, 200, {
      ...post,
      ...data,
      updated_at: t,
      published_at: nextPub,
      version: nextVersion,
    });
  }

  if (postMatch && method === 'DELETE') {
    const id = postMatch[1];
    const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
    if (!post) return jsonResponse(request, 404, { error: 'That post no longer exists.' });
    const body = await readJson(request, 4096);
    if (body.version != null && Number(body.version) !== post.version) {
      return jsonResponse(request, 409, { error: 'This post changed in another session. Refresh and try again.' });
    }
    const t = now();
    await env.DB.prepare('UPDATE posts SET status = ?, updated_at = ?, version = ? WHERE id = ?')
      .bind('removed', t, post.version + 1, id)
      .run();
    return jsonResponse(request, 200, { removed: id });
  }

  if (pathname === '/api/admin/post-images' && method === 'POST') {
    const lenHeader = Number(request.headers.get('Content-Length') || 0);
    if (lenHeader > MAX_IMAGE) {
      return jsonResponse(request, 413, { error: 'Choose a photo smaller than 5 MB.' });
    }
    const raw = await request.arrayBuffer();
    if (!raw.byteLength) return jsonResponse(request, 400, { error: 'The photo was empty.' });
    if (raw.byteLength > MAX_IMAGE) return jsonResponse(request, 413, { error: 'Choose a photo smaller than 5 MB.' });

    const processed = validateAndStripImage(raw);
    if (!processed) {
      return jsonResponse(request, 415, { error: 'Choose a valid JPG, PNG or WebP photo.' });
    }

    const name = `${newId()}.${processed.ext}`;
    await env.UPLOADS.put(name, processed.bytes, { metadata: { contentType: processed.contentType } });
    return jsonResponse(request, 201, { image_url: `/uploads/${name}` });
  }

  return jsonResponse(request, 404, { error: 'Not found.' });
}

async function handleUploads(request, env, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405 });
  }
  const name = pathname.slice('/uploads/'.length);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/i.test(name)) {
    return new Response('Not found', { status: 404 });
  }
  const { value, metadata } = await env.UPLOADS.getWithMetadata(name, 'arrayBuffer');
  if (!value) return new Response('Not found', { status: 404 });
  const magic = detectImageMagic(new Uint8Array(value));
  const contentType = magic?.contentType || metadata?.contentType;
  if (!contentType || !/^image\/(jpeg|png|webp)$/.test(contentType)) {
    return new Response('Not found', { status: 404 });
  }
  return new Response(request.method === 'HEAD' ? null : value, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': 'inline',
      'Cache-Control': 'public, max-age=604800',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    },
  });
}

function applySecurityHeaders(headers, pathname, url) {
  const isAdmin = pathname === '/admin' || pathname.startsWith('/admin.');
  const isNoindexPublic =
    pathname === '/join' || pathname.startsWith('/join.') ||
    pathname === '/register' || pathname.startsWith('/register.');
  headers.set('Content-Security-Policy', isAdmin ? CSP_ADMIN : CSP_PUBLIC);
  headers.set('X-Frame-Options', isAdmin ? 'DENY' : 'SAMEORIGIN');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (isAdmin) {
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Robots-Tag', 'noindex, nofollow');
  } else if (url.hostname.endsWith('.workers.dev')) {
    headers.set('X-Robots-Tag', 'noindex, nofollow');
  } else if (isNoindexPublic) {
    headers.set('X-Robots-Tag', 'noindex, follow');
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (pathname.startsWith('/api/')) {
        return await handleApi(request, env, url, ctx);
      }
      if (pathname.startsWith('/uploads/')) {
        return await handleUploads(request, env, pathname);
      }
      if (pathname === '/google2b6eb4a37f994dd9.html' && (request.method === 'GET' || request.method === 'HEAD')) {
        return new Response(
          request.method === 'HEAD' ? null : 'google-site-verification: google2b6eb4a37f994dd9.html',
          { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      }
      if (pathname === '/robots.txt' && (request.method === 'GET' || request.method === 'HEAD')) {
        const txt = [
          'User-agent: *',
          'Allow: /',
          'Disallow: /admin',
          'Disallow: /api/',
          '',
          `Sitemap: ${url.origin}/sitemap.xml`,
          '',
        ].join('\n');
        return new Response(request.method === 'HEAD' ? null : txt, {
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      const assetRes = await env.ASSETS.fetch(request);
      const missingPage = assetRes.status === 404 &&
        (request.method === 'GET' || request.method === 'HEAD') &&
        (!/\.[^/]*$/.test(pathname) || /\.html?$/i.test(pathname) || request.headers.get('Accept')?.includes('text/html'));

      // Cloudflare's 404-page handler may already have supplied the custom HTML.
      let content = assetRes;
      if (missingPage && !assetRes.headers.get('Content-Type')?.startsWith('text/html')) {
        const fallback = await env.ASSETS.fetch(new Request(new URL('/404.html', url), { method: request.method }));
        if (fallback.ok) {
          assetRes.body?.cancel?.();
          content = fallback;
        } else {
          fallback.body?.cancel?.();
        }
      }

      const headers = new Headers(content.headers);
      applySecurityHeaders(headers, pathname, url);
      if (missingPage) headers.set('X-Robots-Tag', 'noindex, nofollow');
      if (request.method === 'HEAD') content.body?.cancel?.();
      return new Response(request.method === 'HEAD' ? null : content.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      });
    } catch (err) {
      const status = err?.status || 500;
      const msg = status >= 500 ? 'Something went wrong. Please try again.' : err.message;
      return jsonResponse(request, status, { error: msg });
    }
  },
};
