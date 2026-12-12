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
  $, window: { Fingerprint: sdk }, API_BASE: '', getAuthToken: () => token,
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
