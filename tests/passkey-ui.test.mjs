import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/admin.js', import.meta.url), 'utf8');
const elements = {};
const $ = id => elements[id] ??= {
  hidden: true, focus() {}, querySelector: () => $('submit'),
  addEventListener(event, handler) { this[event] = handler; },
};
let token = 'old';
const sdk = {
  isFingerprintAvailable: async () => true,
  async registerFingerprint(name, opts) {
    if (opts.headers.Authorization === 'Bearer old') throw Object.assign(new Error(), { statusCode: 403 });
    assert.equal(opts.headers.Authorization, 'Bearer fresh');
  },
};
const context = vm.createContext({
  $, localStorage: { removeItem() {}, setItem(key, value) { token = value; } }, window: { Fingerprint: sdk }, API_BASE: '', getAuthToken: () => token,
  setAuthToken: value => token = value,
  apiFetch: async () => Response.json({ token: 'fresh' }),
});
await vm.runInContext(source.slice(source.indexOf('  async function passwordLogin'), source.indexOf('  function renderLogin')) +
  'wireFingerprint(true)', context);
const button = $('fingerprint-add');
await button.click();
assert.equal($('passkey-confirm').hidden, false);
$('passkey-password').value = 'test';
await $('passkey-confirm').submit({ preventDefault() {} });
assert.equal($('passkey-password').value, '');
assert.equal(button.disabled, false);
await button.click();
assert.match($('passkey-status').textContent, /Passkey added/);
console.log('Passkey confirmation and retry passed');

sdk.registerFingerprint = async (_, options) => {
  if (options.headers['X-Passkey-Device'] === 'create') return { credentialId: 'device-id' };
  throw new Error('An unknown error occurred while talking to the credential manager.');
};
await vm.runInContext('wireFingerprint(true)', context);
await button.click();
assert.equal(button.textContent, 'Retry with device lock');
await button.click();
assert.equal(token, 'device-id');
console.log('Credential manager retry passed');
