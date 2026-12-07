const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { normalizeAddress, allowedNavigation } = require('../src/navigation.cjs');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, label, timeout = 12000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try { const result = await predicate(); if (result) return result; } catch (error) { lastError = error; }
    await delay(75);
  }
  throw new Error('Timeout: ' + label + (lastError ? ': ' + lastError.message : ''));
}
const stateScript = `({
  focused: document.hasFocus(), hidden: document.hidden, visibility: document.visibilityState,
  initial: window.initialSignals, events: window.observedEvents || [],
  fieldFocusCount: window.fieldFocusCount, fieldBlurCount: window.fieldBlurCount,
  node: typeof process, require: typeof require, privilegedBridge: typeof window.still,
  origin: location.origin, url: location.href
})`;
const read = tab => tab.view.webContents.executeJavaScript(stateScript);
async function ready(tab) {
  await until(async () => Boolean((await read(tab)).initial), 'diagnostic scripts ready');
}

async function run(api) {
  const results = [];
  const passed = (name, details) => { results.push({ name, passed: true, ...(details ? { details } : {}) }); console.log('PASS: ' + name); };
  if (process.argv.includes('--ui-language-test')) { await require('./ui-language.cjs').run(api, { until, passed, delay }); return; }
  if (process.argv.includes('--model-catalog-test')) { await require('./model-catalog-integration.cjs').run(api, { until, passed, delay }); return; }
  const out = api.testOutput || path.resolve(__dirname, '..', 'test-results');
  fs.mkdirSync(out, { recursive: true });

  assert.equal(normalizeAddress('example.com'), 'https://example.com/');
  assert.equal(normalizeAddress('localhost:8080/test'), 'http://localhost:8080/test');
  for (const address of ['javascript:alert(1)', 'file:///C:/Windows/win.ini', 'data:text/html,test']) {
    assert.throws(() => normalizeAddress(address)); assert.equal(allowedNavigation(address), false);
  }
  passed('Address bar rejects script and local-file schemes');

  const normal = api.createTab('still://check/', { enabled: false });
  await ready(normal);
  api.win.focus(); normal.view.webContents.focus();
  await until(async () => (await read(normal)).focused, 'normal document gains real focus');
  api.win.webContents.focus();
  await until(async () => {
    const state = await read(normal);
    return !state.focused && state.events.includes('window.blur');
  }, 'normal document reports address-bar focus loss');
  passed('Control mode reports real window focus loss');

  const shielded = api.createTab('still://check/', { enabled: true });
  await ready(shielded);
  await until(() => shielded.applied === true, 'preload acknowledgement');
  const initial = await read(shielded);
  assert.deepEqual(initial.initial, { focused: true, hidden: false, visibility: 'visible' });
  assert.equal(initial.node, 'undefined'); assert.equal(initial.require, 'undefined'); assert.equal(initial.privilegedBridge, 'undefined');
  passed('Policy runs before page scripts; remote page has no Node or privileged bridge');

  await until(async () => (await read(normal)).hidden, 'background control document becomes hidden');
  assert.equal((await read(normal)).visibility, 'hidden');
  passed('Control mode reports genuine background visibility');

  api.win.webContents.focus(); await delay(200);
  let protectedState = await read(shielded);
  assert.equal(protectedState.focused, true);
  assert.equal(protectedState.events.includes('window.blur'), false);
  api.attachView(normal); await delay(250);
  protectedState = await read(shielded);
  assert.equal(protectedState.hidden, false); assert.equal(protectedState.visibility, 'visible');
  assert.equal(protectedState.events.some(event => event.includes('visibilitychange')), false);
  passed('Protected mode suppresses native focus and visibility events during tab switching');

  api.attachView(shielded);
  await delay(150);
  assert.equal((await read(shielded)).events.includes('window.focus'), false);
  await until(() => shielded.view.webContents.mainFrame.frames.length === 2, 'both child frames created');
  const frames = shielded.view.webContents.mainFrame.frames;
  const frameStates = [];
  for (const frame of frames) {
    await until(async () => Boolean(await frame.executeJavaScript('window.initialSignals')), 'child page scripts ready');
    const state = await frame.executeJavaScript(stateScript);
    assert.deepEqual(state.initial, { focused: true, hidden: false, visibility: 'visible' });
    assert.equal(state.node, 'undefined'); assert.equal(state.require, 'undefined');
    frameStates.push({ origin: state.origin, initial: state.initial });
  }
  assert.equal(new Set(frameStates.map(frame => frame.origin)).size, 2);
  assert.ok(shielded.frameReports.length >= 3);
  assert.ok(shielded.frameReports.every(frame => frame.sandboxed === true && frame.isolated === true));
  passed('Policy is installed before scripts in same-origin and cross-origin child frames', frameStates);

  await shielded.view.webContents.executeJavaScript("(() => { const frame=document.createElement('iframe'); frame.title='Dynamic diagnostic frame'; frame.src='still://frame/?dynamic=1'; document.body.append(frame); })()");
  const dynamic = await until(() => shielded.view.webContents.mainFrame.frames.find(frame => frame.url.includes('dynamic=1')), 'dynamic frame created');
  await until(async () => Boolean(await dynamic.executeJavaScript('window.initialSignals')), 'dynamic frame preload');
  assert.deepEqual((await dynamic.executeJavaScript(stateScript)).initial, { focused: true, hidden: false, visibility: 'visible' });
  passed('Newly inserted frames receive the policy before their page scripts; paired focus/blur events stay suppressed');
  await shielded.view.webContents.executeJavaScript("document.querySelector('iframe[title=\"Dynamic diagnostic frame\"]').remove()");

  await shielded.view.webContents.executeJavaScript("document.getElementById('worker-check').click()");
  const workerResult = await until(async () => { try { return JSON.parse(await shielded.view.webContents.executeJavaScript("document.getElementById('worker-result').textContent")); } catch { return null; } }, 'local worker probe');
  assert.equal(typeof workerResult.page.cpu, 'number'); assert.equal(typeof workerResult.worker.cpu, 'number');
  passed('Diagnostics compare real Worker and page hardware signals locally without hiding discrepancies');

  api.win.focus();
  shielded.view.webContents.focus();
  await shielded.view.webContents.executeJavaScript("document.getElementById('field-one').focus()");
  await delay(100);
  await shielded.view.webContents.insertText('a');
  await until(async () => (await shielded.view.webContents.executeJavaScript("document.getElementById('field-one').value")) === 'a', 'keyboard character arrives in first field');
  await shielded.view.webContents.executeJavaScript("document.getElementById('field-two').focus()");
  const inputState = await read(shielded);
  assert.ok(inputState.fieldFocusCount >= 2); assert.ok(inputState.fieldBlurCount >= 1);
  assert.equal(await shielded.view.webContents.executeJavaScript("document.getElementById('field-one').value"), 'a');
  passed('Real keyboard input and input-level focus/blur events remain functional');

  const previousSize = api.pages.size;
  await shielded.view.webContents.executeJavaScript("window.open('still://check/', '_blank'); undefined", true);
  await until(() => api.pages.size === previousSize + 1, 'popup opens as a managed tab');
  const popup = api.getActive(); await ready(popup);
  assert.equal(popup.view.webContents.session, api.browsingSession);
  assert.equal((await read(popup)).node, 'undefined');
  passed('New windows become sandboxed tabs in the same browser session');

  // Exercise actual HTTP origins as well as the internal diagnostic protocol.
  const http = require('node:http');
  let port;
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'nonce-still-test'; frame-src 'self' http://localhost:${port}; object-src 'none'`);
    const isFrame = request.url.startsWith('/frame');
    response.end(`<!doctype html><html><head><script nonce="still-test">window.initialSignals={focused:document.hasFocus(),hidden:document.hidden,visibility:document.visibilityState};window.observedEvents=[];window.addEventListener('blur',()=>window.observedEvents.push('window.blur'));</script></head><body>HTTP check${isFrame ? '' : `<iframe src="/frame"></iframe><iframe src="http://localhost:${port}/frame"></iframe>`}</body></html>`);
  });
  await new Promise(resolve => server.listen(0, resolve));
  port = server.address().port;
  let httpTab;
  try {
    httpTab = api.createTab(`http://127.0.0.1:${port}/`, { enabled: true });
    await ready(httpTab);
    assert.deepEqual((await read(httpTab)).initial, { focused: true, hidden: false, visibility: 'visible' });
    await until(() => httpTab.view.webContents.mainFrame.frames.length === 2, 'HTTP child frames');
    const origins = [];
    for (const frame of httpTab.view.webContents.mainFrame.frames) {
      await until(async () => Boolean(await frame.executeJavaScript('window.initialSignals')), 'HTTP frame preload');
      const state = await frame.executeJavaScript(stateScript);
      assert.deepEqual(state.initial, { focused: true, hidden: false, visibility: 'visible' });
      assert.equal(state.node, 'undefined'); assert.equal(state.require, 'undefined');
      origins.push(state.origin);
    }
    assert.equal(new Set(origins).size, 2);
    passed('Protected mode works on HTTP pages and cross-site HTTP frames under a strict CSP', origins);
    await require('./privacy.cjs').run(api, `http://127.0.0.1:${port}`, httpTab, { ready, until, read, passed, delay });
  } finally {
    if (httpTab) api.closeTab(httpTab.id);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }

  api.attachView(popup);
  const popupId = popup.id;
  await popup.view.webContents.executeJavaScript('window.close(); undefined', true).catch(() => {});
  await until(() => !api.pages.has(popupId), 'script-closed popup is removed from the tab list');
  passed('Script-closed windows are removed cleanly');

  const reply = await api.win.webContents.executeJavaScript("window.still.command('navigate', 'javascript:alert(1)')");
  assert.equal(reply.ok, false);
  passed('Toolbar IPC rejects executable address input');

  await require('./tray.cjs').run(api, { until, ready, passed, delay });
  await require('./features.cjs').run(api, { until, passed, delay });
  await require('./tab-tree.cjs').run(api, { until, ready, passed, delay });
  await require('./desktop-features.cjs').run(api, { until, passed, delay });
  await require('./ui-language.cjs').run(api, { until, passed, delay });
  await require('./music-integration.cjs').run(api, { until, passed, delay });
  await require('./model-catalog-integration.cjs').run(api, { until, passed, delay });
  await require('./ai-integration.cjs').run(api, { until, passed, delay });

  api.attachView(shielded);
  api.openSide('still://frame/');
  api.win.focus();
  await delay(400);
  const screenshotWarnings = [];
  try {
    fs.writeFileSync(path.join(out, 'browser-shell.png'), (await api.win.capturePage()).toPNG());
  } catch (error) { screenshotWarnings.push('shell: ' + error.message); }
  try {
    const screenshot = await shielded.view.webContents.capturePage();
    fs.writeFileSync(path.join(out, 'diagnostics.png'), screenshot.toPNG());
  } catch (error) { screenshotWarnings.push('diagnostics: ' + error.message); }
  api.closeSide();
  await shielded.view.webContents.loadURL('still://home/');
  await delay(300);
  try {
    fs.writeFileSync(path.join(out, 'home.png'), (await shielded.view.webContents.capturePage()).toPNG());
  } catch (error) { screenshotWarnings.push('home: ' + error.message); }
  const report = { timestamp: new Date().toISOString(), electron: process.versions.electron, chromium: process.versions.chrome, results, screenshotWarnings };
  fs.writeFileSync(path.join(out, 'integration.json'), JSON.stringify(report, null, 2));
  for (const warning of screenshotWarnings) console.warn('Screenshot warning: ' + warning);
}

module.exports = { run };
