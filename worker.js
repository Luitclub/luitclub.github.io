/*
 * Luit Club — Cloudflare Worker + D1 + KV backend + Static Assets
 * Mirrors server.js endpoints with D1 SQLite persistence and KV image uploads.
 */

const SESSION_COOKIE = 'luit_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const PAGE_SIZE = 50;
const POSTS_PAGE_SIZE = 6;
const MAX_BODY = 64 * 1024;
const MAX_IMAGE = 5 * 1024 * 1024;

const GENDERS = ['Male', 'Female', 'Non-binary', 'Prefer not to say'];
const ALLOWED_ORIGIN = 'https://luitclub.github.io';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^[+\d\s()-]{7,25}$/;
const INSTAGRAM_RE = /^@?[A-Za-z0-9._]{1,30}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function now() {
  return Date.now();
}

function newId() {
  return crypto.randomUUID();
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
}

function bytesToHex(u8) {
  return Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function hashPassword(password, saltHex) {
  const saltBytes = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const salt = saltHex || bytesToHex(saltBytes);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' },
    key,
    256
  );
  return { salt, hash: bytesToHex(new Uint8Array(bits)) };
}

async function verifyPassword(password, salt, expectedHash) {
  if (!salt || !expectedHash) return false;
  const { hash } = await hashPassword(password, salt);
  if (hash.length !== expectedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < hash.length; i += 1) {
    diff |= hash.charCodeAt(i) ^ expectedHash.charCodeAt(i);
  }
  return diff === 0;
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin');
  if (origin !== ALLOWED_ORIGIN) return {};
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(request, status, data, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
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

async function readJson(request) {
  const lenHeader = Number(request.headers.get('Content-Length') || 0);
  if (lenHeader > MAX_BODY) {
    throw Object.assign(new Error('Request is too large.'), { status: 413 });
  }
  const text = await request.text();
  if (text.length > MAX_BODY) {
    throw Object.assign(new Error('Request is too large.'), { status: 413 });
  }
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('Invalid JSON body.'), { status: 400 });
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
  if (!token) return null;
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

function validateRegistration(input) {
  const errors = {};
  const full_name = cleanText(input.full_name, 100);
  const email = cleanText(input.email, 254).toLowerCase();
  const age = Number(input.age);
  const gender = typeof input.gender === 'string' ? input.gender : '';
  const phone = cleanText(input.phone, 25);
  const emergency_contact = cleanText(input.emergency_contact, 25);
  const instagram_handle = cleanText(input.instagram_handle, 31);

  if (full_name.length < 2) errors.full_name = 'Enter your full name.';
  else if (/[<>]/.test(full_name)) errors.full_name = 'Enter a valid name.';
  if (!EMAIL_RE.test(email)) errors.email = 'Enter a valid email address.';
  if (!Number.isInteger(age) || age < 5 || age > 100) errors.age = 'Age must be between 5 and 100.';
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
    request_id: typeof input.request_id === 'string' && UUID_RE.test(input.request_id) ? input.request_id : newId(),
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
  if (image_url && !/^(\/images\/|\/uploads\/|https?:\/\/)/.test(image_url)) {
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
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  return /[",\n\r]/.test(str) ? `"${str.replaceAll('"', '""')}"` : str;
}

async function handleApi(request, env, url) {
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method;

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        Allow: 'GET, POST, PATCH, DELETE, OPTIONS',
        ...corsHeaders(request),
      },
    });
  }

  /* Public */
  if (pathname === '/api/posts' && method === 'GET') {
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const countRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM posts WHERE status = 'published'").first();
    const total = Number(countRow?.cnt || 0);
    const pages = Math.max(1, Math.ceil(total / POSTS_PAGE_SIZE));
    const offset = (page - 1) * POSTS_PAGE_SIZE;
    const { results } = await env.DB.prepare(
      `SELECT id, title, body, image_url, image_alt, status, created_at, updated_at, published_at, version
       FROM posts WHERE status = 'published'
       ORDER BY COALESCE(published_at, created_at, 0) DESC
       LIMIT ? OFFSET ?`
    )
      .bind(POSTS_PAGE_SIZE, offset)
      .all();
    return jsonResponse(request, 200, { rows: results || [], total, page, pages });
  }

  if (pathname === '/api/registrations' && method === 'POST') {
    const body = await readJson(request);
    const data = validateRegistration(body);
    const cutoff = now() - 7 * 86400000;

    const dup = await env.DB.prepare(
      'SELECT id FROM registrations WHERE email = ? AND created_at > ? LIMIT 1'
    )
      .bind(data.email, cutoff)
      .first();
    if (dup) {
      throw Object.assign(
        new Error('This email is already registered for this Sunday. See you at the start line.'),
        { status: 409 }
      );
    }

    const existing = await env.DB.prepare('SELECT * FROM registrations WHERE request_id = ? LIMIT 1')
      .bind(data.request_id)
      .first();
    if (existing) return jsonResponse(request, 200, publicRegistration(existing));

    const reg = { id: newId(), ...data, created_at: now() };
    await env.DB.prepare(
      `INSERT INTO registrations
       (id, full_name, email, age, gender, phone, emergency_contact, instagram_handle, consent, request_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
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
        reg.request_id,
        reg.created_at
      )
      .run();
    return jsonResponse(request, 201, publicRegistration(reg));
  }

  /* Session */
  if (pathname === '/api/admin/session' && method === 'GET') {
    const session = await getSession(request, env);
    if (!session) return jsonResponse(request, 401, { error: 'Please sign in to continue.' });
    return jsonResponse(request, 200, { signedIn: true });
  }

  if (pathname === '/api/admin/login' && method === 'POST') {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const attempt = await env.DB.prepare('SELECT first_at, count FROM login_attempts WHERE ip = ?').bind(ip).first();
    const t = now();
    if (attempt && t - attempt.first_at <= 15 * 60 * 1000 && attempt.count >= 8) {
      return jsonResponse(request, 429, { error: 'Too many attempts. Please wait a few minutes and try again.' });
    }

    const body = await readJson(request);
    const password = typeof body.password === 'string' ? body.password : '';
    const settings = await env.DB.prepare('SELECT salt, hash FROM settings WHERE id = 1').first();
    const ok =
      password.length > 0 &&
      password.length <= 128 &&
      settings &&
      (await verifyPassword(password, settings.salt, settings.hash));

    if (!ok) {
      if (!attempt || t - attempt.first_at > 15 * 60 * 1000) {
        await env.DB.prepare(
          'INSERT INTO login_attempts (ip, first_at, count) VALUES (?, ?, 1) ON CONFLICT(ip) DO UPDATE SET first_at = excluded.first_at, count = 1'
        )
          .bind(ip, t)
          .run();
      } else {
        await env.DB.prepare('UPDATE login_attempts SET count = count + 1 WHERE ip = ?').bind(ip).run();
      }
      return jsonResponse(request, 401, { error: 'That password is not right. Please try again.' });
    }

    await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run();
    await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(t).run();
    const token = await createSession(env);
    const origin = request.headers.get('Origin');
    const payload = origin === ALLOWED_ORIGIN ? { signedIn: true, token } : { signedIn: true };
    return jsonResponse(request, 200, payload, {
      'Set-Cookie': sessionCookieHeader(token, Math.floor(SESSION_TTL_MS / 1000)),
    });
  }

  if (pathname === '/api/admin/logout' && method === 'POST') {
    const token = getTokenFromRequest(request);
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return jsonResponse(request, 200, { signedOut: true }, { 'Set-Cookie': sessionCookieHeader('', 0) });
  }

  /* Protected admin routes */
  const auth = await requireAdmin(request, env);
  if (auth.error) return auth.error;
  const { session } = auth;

  if (pathname === '/api/admin/password' && method === 'POST') {
    const body = await readJson(request);
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const settings = await env.DB.prepare('SELECT salt, hash FROM settings WHERE id = 1').first();
    if (!settings || !(await verifyPassword(currentPassword, settings.salt, settings.hash))) {
      return jsonResponse(request, 400, { error: 'Your current password is not right.' });
    }
    if (newPassword.length < 14) {
      return jsonResponse(request, 400, { error: 'Use at least 14 characters for the new password.' });
    }
    if (newPassword.length > 128) {
      return jsonResponse(request, 400, { error: 'Use 128 characters or fewer.' });
    }
    const { salt, hash } = await hashPassword(newPassword);
    await env.DB.prepare('UPDATE settings SET salt = ?, hash = ?, password_updated_at = ? WHERE id = 1')
      .bind(salt, hash, now())
      .run();
    await env.DB.prepare('DELETE FROM sessions WHERE token != ?').bind(session.token).run();
    return jsonResponse(request, 200, { updated: true });
  }

  if (pathname === '/api/admin/registrations' && method === 'GET') {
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
      `SELECT id, full_name, email, age, gender, phone, emergency_contact, instagram_handle, created_at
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
      `SELECT full_name, email, age, gender, phone, emergency_contact, instagram_handle, created_at
       FROM registrations ${whereSql} ORDER BY created_at DESC`
    )
      .bind(...params)
      .all();

    const header = ['Full name', 'Email', 'Age', 'Gender', 'Phone', 'Emergency phone', 'Instagram', 'Registered at'];
    const lines = [header.join(',')];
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
    const body = await readJson(request);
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
    const body = await readJson(request);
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
    const body = await readJson(request);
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
    const type = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[type];
    if (!ext) return jsonResponse(request, 415, { error: 'Choose a JPG, PNG or WebP photo.' });
    const raw = await request.arrayBuffer();
    if (!raw.byteLength) return jsonResponse(request, 400, { error: 'The photo was empty.' });
    if (raw.byteLength > MAX_IMAGE) return jsonResponse(request, 413, { error: 'Choose a photo smaller than 5 MB.' });
    const name = `${newId()}.${ext}`;
    await env.UPLOADS.put(name, raw, { metadata: { contentType: type } });
    return jsonResponse(request, 201, { image_url: `/uploads/${name}` });
  }

  return jsonResponse(request, 404, { error: 'Not found.' });
}

async function handleUploads(request, env, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405 });
  }
  const name = pathname.slice('/uploads/'.length);
  if (!/^[0-9a-f-]{36}\.(jpg|png|webp)$/i.test(name)) {
    return new Response('Not found', { status: 404 });
  }
  const { value, metadata } = await env.UPLOADS.getWithMetadata(name, 'arrayBuffer');
  if (!value) return new Response('Not found', { status: 404 });
  return new Response(request.method === 'HEAD' ? null : value, {
    status: 200,
    headers: {
      'Content-Type': metadata?.contentType || 'application/octet-stream',
      'Cache-Control': 'public, max-age=604800',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (pathname.startsWith('/api/')) {
        return await handleApi(request, env, url);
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
      if (pathname === '/sitemap.xml' && (request.method === 'GET' || request.method === 'HEAD')) {
        const origin = url.origin;
        const xml = [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
          '  <url>',
          `    <loc>${origin}/</loc>`,
          '    <lastmod>2026-12-03</lastmod>',
          '    <changefreq>weekly</changefreq>',
          '    <priority>1.0</priority>',
          '  </url>',
          '  <url>',
          `    <loc>${origin}/register</loc>`,
          '    <lastmod>2026-12-03</lastmod>',
          '    <changefreq>weekly</changefreq>',
          '    <priority>0.8</priority>',
          '  </url>',
          '</urlset>',
          '',
        ].join('\n');
        return new Response(request.method === 'HEAD' ? null : xml, {
          status: 200,
          headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        });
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
          },
        });
      }
      const assetRes = await env.ASSETS.fetch(request);
      const headers = new Headers(assetRes.headers);
      headers.set('X-Frame-Options', 'SAMEORIGIN');
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
      headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
      return new Response(assetRes.body, {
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
