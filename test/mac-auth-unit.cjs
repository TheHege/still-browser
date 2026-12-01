const test = require('node:test');
const assert = require('node:assert/strict');
const { MacAuthenticator, createAuthenticator } = require('../src/device-auth.cjs');
const { platformInfo } = require('../src/platform.cjs');
const windowProvider = () => ({ isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, focus() {} });
test('macOS requests native UserPresence even when no Touch ID sensor is reported', async () => {
  let requests = 0;
  const auth = new MacAuthenticator(windowProvider, { canPromptTouchID: () => false, promptTouchID: async reason => { assert.equal(reason, 'Still test'); requests++; } });
  assert.equal((await auth.status()).available, true);
  assert.equal(await auth.verify('Still test'), true);
  assert.equal(await auth.verify('Still test'), true);
  assert.equal(requests, 2);
});
test('macOS cancellation, missing API, hidden windows and native failures never grant access', async () => {
  await assert.rejects(() => new MacAuthenticator(windowProvider, {}).verify('Still test'));
  await assert.rejects(() => new MacAuthenticator(windowProvider, { promptTouchID: async () => { throw new Error('cancel'); } }).verify('Still test'));
  await assert.rejects(() => new MacAuthenticator(() => ({ ...windowProvider(), isVisible: () => false }), { promptTouchID: async () => {} }).verify('Still test'));
  let finish;
  const auth = new MacAuthenticator(windowProvider, { promptTouchID: () => new Promise(resolve => { finish = resolve; }) });
  const first = auth.verify('Still test');
  await assert.rejects(() => auth.verify('Still test'));
  auth.cancel(); finish(); await assert.rejects(() => first);
  assert.equal(auth.pending, null);
});
test('platform selection keeps macOS features distinct and unknown platforms locked', async () => {
  assert.ok(createAuthenticator(windowProvider, {}, 'darwin') instanceof MacAuthenticator);
  await assert.rejects(() => createAuthenticator(windowProvider, {}, 'unknown').verify('Still test'));
  const mac = platformInfo('darwin'); assert.equal(mac.mac, true); assert.equal(mac.storageName, 'Связка ключей macOS'); assert.equal(mac.shortcutLabel, '⌘⌥S');
  assert.equal(platformInfo('win32').mac, false);
});
