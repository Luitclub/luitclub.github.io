import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import worker from '../worker.js';

const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE registrations(email,created_at,request_id); CREATE TABLE sessions(token,created_at,expires_at)');
const DB = { prepare(sql) {
  const stmt = db.prepare(sql);
  let args = [];
  return {
    bind(...values) { args = values; return this; },
    first: () => stmt.get(...args),
    all: () => ({ results: stmt.all(...args) }),
    run: () => ({ meta: stmt.run(...args) }),
  };
} };
const origin = 'https://luitclub.github.io';
const token = 'a'.repeat(64);
async function post(path, data = {}, bearer = '', site = origin, device = '') {
  return worker.fetch(new Request('https://luit-club.gahorimangho.workers.dev/api/fingerprint/' + path, {
    method: 'POST', headers: { Origin: site, 'X-Passkey-Device': device, Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', ...data }),
  }), { DB });
}
assert.equal((await post('register/start')).status, 403);
assert.equal((await post('login/start', {}, '', 'https://example.org')).status, 403);
db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(token, Date.now(), Date.now()+60000);
assert.equal((await post('register/start', {}, token)).status, 403);
db.prepare("INSERT INTO passkey_requests VALUES (?, 'password', '', '', '', ?)").run(token, Date.now()+60000);

// Simulate an ES256 authenticator with none attestation and user verification.
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const { x, y } = publicKey.export({ format: 'jwk' });
const hex = s => Buffer.from(s, 'hex');
const encode = b => b.toString('base64url');
const hash = b => createHash('sha256').update(b).digest();
const id = randomBytes(32);
const base = { id: encode(id), rawId: encode(id), type: 'public-key', clientExtensionResults: {} };
const rp = hash(new URL(origin).hostname);
const client = (type, options) => Buffer.from(JSON.stringify({ type, challenge: options.challenge, origin }));
const standard = await (await post('register/start', {}, token)).json();
assert.equal(standard.options.authenticatorSelection.residentKey, 'required');
const reg = await (await post('register/start', {}, token, origin, 'create')).json();
assert.equal(reg.options.authenticatorSelection.residentKey, 'discouraged');
assert.equal(reg.options.authenticatorSelection.userVerification, 'required');
const authData = Buffer.concat([rp, hex('4500000000'), Buffer.alloc(16), hex('0020'), id,
  hex('a5010203262001215820'), Buffer.from(x,'base64url'), hex('225820'), Buffer.from(y,'base64url')]);
const attestation = Buffer.concat([hex('a363666d74646e6f6e656761747453746d74a068617574684461746158'), Buffer.of(authData.length), authData]);
const enrolled = await post('register/finish', { challengeId: reg.challengeId, response: { ...base, response: {
  clientDataJSON: encode(client('webauthn.create', reg.options)), attestationObject: encode(attestation), transports: ['internal'],
} } }, token);
assert.equal(enrolled.status, 200);
const { credentialId } = await enrolled.json();
assert.equal(credentialId, encode(id));
const login = await (await post('login/start', {}, '', origin, credentialId)).json();
assert.equal(login.options.allowCredentials[0].id, credentialId);
const json = client('webauthn.get', login.options);
const auth = Buffer.concat([rp, hex('0500000001')]);
const assertion = { challengeId: login.challengeId, response: { ...base, response: {
  clientDataJSON: encode(json), authenticatorData: encode(auth),
  signature: encode(sign('sha256', Buffer.concat([auth, hash(json)]), privateKey)),
} } };
const signed = await post('login/finish', assertion);
assert.equal(signed.status, 200);
assert.match((await signed.json()).token, /^[a-f0-9]{64}$/);
assert.equal((await post('login/finish', assertion)).status, 401);
console.log('Passkey tests passed');
