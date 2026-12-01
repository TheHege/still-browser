const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { fillPassword, captureAttempt, restoreAttempt } = require('../src/browser-features.cjs');
const { BrowserStore } = require('../src/store.cjs');

async function run(api, { until, passed, delay }) {
  const previous = structuredClone(api.store.settings);
  const previousHistory = structuredClone(api.store.history);
  const createdTabs = [], passwordIDs = [], attemptIDs = [];
  let hits = 0, lastHeaders = null;
  const server = http.createServer((request, response) => {
    if (request.url.startsWith('/still-ad-test.js')) { hits++; response.end('ad'); return; }
    if (request.url.startsWith('/headers')) { lastHeaders = request.headers; response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(request.headers)); return; }
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'nonce-feature'; connect-src 'self'; frame-src http://localhost:*; worker-src blob:");
    response.end(`<!doctype html><html><head><title>Still local fixture</title></head><body><form id="login"><input type="email" autocomplete="username" name="username"><input type="password" name="password"><button>Sign in</button></form><form id="quiz"><div class="question"><label><input type="radio" name="question_1" value="a" checked>Visible answer A</label><label><input type="radio" name="question_1" value="b">Answer B</label><input type="text" name="question_2" value="local-test-answer"></div><button>Submit</button></form><script nonce="feature">window.submitted=false;document.querySelector('#quiz').onsubmit=e=>{e.preventDefault();window.submitted=true};</script></body></html>`);
  });
  await new Promise(resolve => server.listen(0, resolve));
  const port = server.address().port, base = 'http://127.0.0.1:' + port;
  const loaded = async tab => until(() => tab.view.webContents.executeJavaScript("document.readyState==='complete' && !!document.querySelector('#login')"), 'feature fixture loaded');
  const create = (url, privateMode = false) => { const tab = privateMode ? api.createPrivateTab(url) : api.createTab(url); createdTabs.push(tab.id); return tab; };
  const managementReady = async tab => until(() => tab.view.webContents.executeJavaScript("typeof settingsAPI === 'object' && document.querySelector('#version')?.textContent.length > 0"), 'management ready');
  try {
    assert.throws(() => api.store.updateSettings({ startupURL: 'javascript:alert(1)' }));
    api.store.updateSettings({ startup: 'custom', startupURL: base + '/feature?startup', searchEngine: 'duckduckgo' });
    assert.equal(api.store.startupURL(), base + '/feature?startup');
    const reopened = new BrowserStore(api.store.directory, api.store.crypto);
    assert.equal(reopened.settings.searchEngine, 'duckduckgo');
    passed('Startup and search settings persist; unsafe startup URLs are rejected');

    const normal = create(base + '/feature?ordinary=' + randomUUID()); await loaded(normal);
    await until(() => api.store.listHistory().some(row => row.url === normal.view.webContents.getURL()), 'normal history recorded');
    const privateURL = base + '/feature?private=' + randomUUID();
    const privateTab = create(privateURL, true); await loaded(privateTab);
    assert.equal(api.store.listHistory().some(row => row.url === privateURL), false);
    api.closeTab(privateTab.id); await api.waitPrivateCleanup();
    assert.equal(api.store.listHistory().some(row => row.url === privateURL), false);
    passed('Ordinary HTTP visits appear in history; incognito visits never do');

    api.attachView(normal);
    const settings = api.openManagement('settings'); createdTabs.push(settings.id); await managementReady(settings);
    const reply = await settings.view.webContents.executeJavaScript("settingsAPI.request('bootstrap')");
    assert.equal(reply.ok, true);
    assert.equal(settings.view.webContents.session, api.managementSession);
    assert.equal(await normal.view.webContents.executeJavaScript('typeof settingsAPI'), 'undefined');
    assert.equal(await settings.view.webContents.executeJavaScript('typeof require'), 'undefined');
    passed('Settings run in a separate sandboxed session; ordinary websites have no management bridge');

    assert.equal(await api.store.encryptionAvailable(), true);
    const secret = 'Still-test-' + randomUUID();
    const id = await api.store.savePassword({ origin: base, username: 'still-local-test', password: secret }); passwordIDs.push(id);
    assert.equal((await api.store.password(id)).password, secret);
    assert.equal(fs.readFileSync(api.store.file('vault.json'), 'utf8').includes(secret), false);
    assert.equal(fs.readFileSync(api.store.file('vault.json'), 'utf8').includes('still-local-test'), false);
    assert.equal(Object.hasOwn((await api.store.listPasswords()).find(row => row.id === id), 'password'), false);
    const disabled = new BrowserStore(path.join(api.store.directory, 'encryption-unavailable-test'), { isAsyncEncryptionAvailable: async () => false });
    await assert.rejects(() => disabled.savePassword({ origin: base, username: 'fake', password: 'fake' }));
    assert.equal(fs.existsSync(disabled.file('vault.json')), false);
    passed('Passwords round-trip through real OS encryption and are never written as plaintext; no insecure fallback exists');

    api.attachView(normal);
    const authorizedFixture = { ...api.featureAPI, auth: { verify: async () => true } };
    await fillPassword(authorizedFixture, id);
    assert.equal(await normal.view.webContents.executeJavaScript("document.querySelector('input[type=password]').value"), secret);
    const unrelatedID = await api.store.savePassword({ origin: 'https://unrelated.invalid', username: 'fake', password: secret }); passwordIDs.push(unrelatedID);
    await assert.rejects(() => fillPassword(authorizedFixture, unrelatedID));
    assert.equal(await normal.view.webContents.executeJavaScript('window.submitted'), false);
    passed('Explicit password fill is origin-bound and never submits the form');
    await require('./password-auth.cjs').run(api, { settings, normal, id, secret, until, passed, delay });

    const attemptID = await captureAttempt(api.featureAPI); attemptIDs.push(attemptID);
    const saved = await api.store.attempt(attemptID);
    assert.ok(saved.fields.length >= 3);
    assert.equal(fs.readFileSync(api.store.file('vault.json'), 'utf8').includes('local-test-answer'), false);
    assert.equal(saved.fields.some(field => field.type === 'password'), false);
    api.attachView(normal);
    await normal.view.webContents.executeJavaScript("document.querySelector('[name=question_2]').value='changed'; document.querySelector('[name=question_1][value=b]').checked=true");
    assert.ok(await restoreAttempt(api.featureAPI, saved) >= 3);
    assert.equal(await normal.view.webContents.executeJavaScript("document.querySelector('[name=question_2]').value"), 'local-test-answer');
    assert.equal(await normal.view.webContents.executeJavaScript('window.submitted'), false);
    passed('Visible quiz fields can be saved encrypted and explicitly restored without collecting password fields or submitting');

    api.store.updateSettings({ privacyProfile: 'protected', customFilters: '/still-ad-test.js' }); api.network.rebuild();
    await normal.view.webContents.reload(); await delay(300); await loaded(normal);
    const denied = await normal.view.webContents.executeJavaScript("fetch('/still-ad-test.js').then(()=>false,()=>true)");
    assert.equal(denied, true); assert.equal(hits, 0);
    await normal.view.webContents.executeJavaScript("fetch('/headers').then(r=>r.json())");
    assert.equal(lastHeaders.dnt, '1'); assert.equal(lastHeaders['sec-gpc'], '1'); assert.equal(lastHeaders.referer, undefined);
    const guards = await normal.view.webContents.executeJavaScript(`(() => { let rtc=false, canvas=false;try{new RTCPeerConnection()}catch{rtc=true}try{document.createElement('canvas').toDataURL()}catch{canvas=true}return {rtc,canvas,cpu:navigator.hardwareConcurrency,gpc:navigator.globalPrivacyControl} })()`);
    assert.deepEqual(guards, { rtc: true, canvas: true, cpu: 4, gpc: true });
    passed('Protection blocks a real network request, trims outgoing headers and restricts canvas/WebRTC/hardware APIs');
    api.store.updateSettings({ exceptions: ['127.0.0.1'] });
    assert.equal(await normal.view.webContents.executeJavaScript("fetch('/still-ad-test.js').then(()=>true,()=>false)"), true); assert.equal(hits, 1);
    passed('Per-site exceptions restore network access without disabling protection globally');

    const passkeyTab = create('http://localhost:' + port + '/feature'); await loaded(passkeyTab);
    const wc = passkeyTab.view.webContents;
    wc.debugger.attach('1.3');
    try {
      await wc.debugger.sendCommand('WebAuthn.enable');
      await wc.debugger.sendCommand('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
      const result = await wc.executeJavaScript(`(async()=>{const key=await navigator.credentials.create({publicKey:{challenge:crypto.getRandomValues(new Uint8Array(32)),rp:{id:'localhost',name:'Still local test'},user:{id:new Uint8Array([1,2,3]),name:'Still local test',displayName:'Still local test'},pubKeyCredParams:[{type:'public-key',alg:-7}],authenticatorSelection:{residentKey:'required',userVerification:'required'},timeout:6000}});const signed=await navigator.credentials.get({publicKey:{challenge:crypto.getRandomValues(new Uint8Array(32)),rpId:'localhost',allowCredentials:[{type:'public-key',id:key.rawId}],userVerification:'required',timeout:6000}});return {created:key.type,signed:signed.type,origin:JSON.parse(new TextDecoder().decode(signed.response.clientDataJSON)).origin}})()`, true);
      assert.equal(result.created, 'public-key'); assert.equal(result.signed, 'public-key'); assert.equal(result.origin, 'http://localhost:' + port);
      passed('Real WebAuthn registration and authentication work with a virtual test authenticator, without touching Windows Hello keys');
    } finally { if (wc.debugger.isAttached()) wc.debugger.detach(); }
    api.store.updateSettings({ passkeys: false });
    wc.reload(); await delay(300); await loaded(passkeyTab);
    assert.equal(await wc.executeJavaScript("navigator.credentials.get({publicKey:{challenge:new Uint8Array(32)}}).then(()=>false,error=>error.name==='NotAllowedError')"), true);
    passed('The passkey setting rejects new WebAuthn calls when explicitly disabled');

    await settings.view.webContents.loadURL('still://settings/'); await managementReady(settings); api.attachView(settings);
    api.win.focus(); await delay(400);
    fs.writeFileSync(path.join(api.testOutput || path.join(__dirname, '..', 'test-results'), 'settings.png'), (await settings.view.webContents.capturePage()).toPNG());
  } finally {
    for (const id of createdTabs.reverse()) if (api.pages.has(id)) api.closeTab(id);
    await api.waitPrivateCleanup();
    for (const id of passwordIDs) await api.store.removePassword(id);
    for (const id of attemptIDs) await api.store.removeAttempt(id);
    api.store.updateSettings(previous); api.network.rebuild();
    api.store.history = previousHistory; api.store.saveHistory();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
}
module.exports = { run };
