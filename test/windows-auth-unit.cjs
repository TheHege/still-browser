const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { WindowsAuthenticator } = require('../src/windows-auth.cjs');
const fakeWindow = () => ({ isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, getNativeWindowHandle: () => Buffer.from('0100000000000000', 'hex'), focus: () => {} });
function launcher(reply, delayed = false) {
  return (_file, args, options, callback) => {
    assert.deepEqual(args, []); assert.equal(options.windowsHide, true); assert.equal(options.timeout, 120000);
    const child = { stdin: new PassThrough(), kill: () => callback(new Error('killed'), '') }; let text = '';
    child.stdin.on('data', part => { text += part; });
    child.stdin.on('finish', () => { const lines = text.trim().split('\n'); assert.equal(lines[0], 'verify'); assert.equal(lines[1].length, 64); assert.equal(lines[3], String(process.pid)); const response = { nonce: lines[1], ...reply }; if (!delayed) setImmediate(() => callback(null, JSON.stringify(response))); });
    return child;
  };
}
test('only an affirmative result bound to the exact helper invocation is accepted', async () => {
  const good = new WindowsAuthenticator(fakeWindow, launcher({ status: 'verified', code: 0 }));
  assert.equal(await good.verify('Still test'), true);
  for (const reply of [{ status: 'denied', code: 6 }, { status: 'unavailable', code: 2 }, { status: 'verified', code: 1 }, { status: 'error', code: 0 }, { nonce: 'unrelated', status: 'verified', code: 0 }, { status: 'verified', code: '0' }]) {
    await assert.rejects(() => new WindowsAuthenticator(fakeWindow, launcher(reply)).verify('Still test'));
  }
});
test('failed helpers and missing, hidden or minimized windows never grant access', async () => {
  const failure = (_f, _a, _o, callback) => { const child = { stdin: new PassThrough() }; setImmediate(() => callback(new Error('unavailable'), '')); return child; };
  await assert.rejects(() => new WindowsAuthenticator(fakeWindow, failure).verify('Still test'));
  for (const windowProvider of [() => null, () => ({ ...fakeWindow(), isVisible: () => false }), () => ({ ...fakeWindow(), isMinimized: () => true })]) await assert.rejects(() => new WindowsAuthenticator(windowProvider, launcher({ status: 'verified', code: 0 })).verify('Still test'));
});
test('parallel requests are refused and cancelling a pending request does not authorize it', async () => {
  const auth = new WindowsAuthenticator(fakeWindow, launcher({}, true));
  const pending = auth.verify('Still test');
  await assert.rejects(() => auth.verify('Still test'));
  auth.cancel(); await assert.rejects(() => pending);
  assert.equal(auth.pending, null);
});
