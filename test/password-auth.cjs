const assert = require('node:assert/strict');
const { installManagement } = require('../src/browser-features.cjs');
async function run(api, { settings, normal, id, secret, until, passed, delay }) {
  let handler, passwordReads = 0, copies = 0, verifications = 0;
  const originalRead = api.store.password;
  const fakeClipboard = { writeText: value => { assert.equal(value, secret); copies++; }, readText: () => '', clear: () => {} };
  const fixture = { ...api.featureAPI, auth: { verify: async () => { verifications++; throw new Error('Test: user cancelled'); } } };
  installManagement(fixture, { handle: (name, callback) => { assert.equal(name, 'still:settings'); handler = callback; } }, fakeClipboard);
  try {
    api.attachView(settings);
    await settings.view.webContents.loadURL('still://passwords/');
    await until(() => settings.view.webContents.executeJavaScript("document.querySelectorAll('#password-list .secret').length>0"), 'password manager rendered');
    const event = { sender: settings.view.webContents, senderFrame: settings.view.webContents.mainFrame };
    api.store.password = async (...args) => { passwordReads++; return originalRead.apply(api.store, args); };
    await normal.view.webContents.executeJavaScript("document.querySelector('input[type=password]').value='before-verification'");
    for (const action of ['reveal-password', 'copy-password', 'fill-password']) {
      const reply = await handler(event, action, id); assert.equal(reply.ok, false); assert.equal(JSON.stringify(reply).includes(secret), false);
    }
    assert.equal(passwordReads, 0); assert.equal(copies, 0); assert.equal(verifications, 3);
    assert.equal(await normal.view.webContents.executeJavaScript("document.querySelector('input[type=password]').value"), 'before-verification');
    fixture.auth.verify = async () => false;
    assert.equal((await handler(event, 'reveal-password', id)).ok, false); assert.equal(passwordReads, 0);
    passed('Cancel, unavailable or non-affirmative authentication releases no password, clipboard write or page fill');

    fixture.auth.verify = async () => { verifications++; return true; };
    const before = verifications;
    for (let n = 0; n < 2; n++) { const result = await handler(event, 'reveal-password', id); assert.equal(result.ok, true); assert.equal(result.data, secret); }
    assert.equal(verifications - before, 2);
    assert.equal((await handler(event, 'copy-password', id)).ok, true); assert.equal(copies, 1);
    assert.equal((await handler(event, 'fill-password', id)).ok, true);
    assert.equal(await normal.view.webContents.executeJavaScript("document.querySelector('input[type=password]').value"), secret);
    assert.equal(await normal.view.webContents.executeJavaScript('window.submitted'), false);
    passed('Every reveal, copy and fill independently requires authentication; no shared unlock or automatic submission exists');

    api.attachView(settings);
    let finishVerification;
    fixture.auth.verify = () => new Promise(resolve => { finishVerification = resolve; });
    const pending = handler(event, 'reveal-password', id);
    await until(() => Boolean(finishVerification), 'verification is pending');
    const reads = passwordReads;
    api.attachView(normal); finishVerification(true);
    const stale = await pending;
    assert.equal(stale.ok, false); assert.equal(passwordReads, reads); assert.equal(JSON.stringify(stale).includes(secret), false);
    passed('A completed authentication cannot release a password after switching away from the requesting tab');

    api.attachView(settings);
    await settings.view.webContents.executeJavaScript("document.querySelector('#password-list .secret').textContent='fake-visible-secret'; window.dispatchEvent(new Event('blur'))");
    assert.equal(await settings.view.webContents.executeJavaScript("document.querySelector('#password-list .secret').textContent"), '••••••••');
    await settings.view.webContents.executeJavaScript("document.querySelector('#password-list .secret').textContent='fake-visible-secret'");
    api.attachView(normal);
    await until(() => settings.view.webContents.executeJavaScript("document.querySelector('#password-list .secret').textContent==='••••••••'"), 'tab switch masks visible secret');
    passed('Visible password text is removed on real tab changes and window focus loss');

    const status = await api.featureAPI.auth.status();
    assert.equal(typeof status.available, 'boolean'); assert.equal(typeof status.detail, 'string');
    passed('Native Windows Hello availability is checked by the compiled helper without requesting a PIN or reading the vault', status);
  } finally { api.store.password = originalRead; api.attachView(normal); }
}
module.exports = { run };
