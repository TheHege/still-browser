const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { BrowserStore } = require('../src/store.cjs');
const { insertComposerDraft } = require('../src/desktop-features.cjs');
const { printOptions } = require('../src/browser-options.cjs');

async function run(api, { until, passed, delay }) {
  const previous = structuredClone(api.store.settings), history = structuredClone(api.store.history);
  const originalTabs = new Set(api.pages.keys()), savedPasswords = [];
  const server = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html><head><title>Atlas handbook</title></head><body><h1>Nebula engineering guide</h1><p>Visible local context for a test.</p><span hidden>invisible-canary</span><form id="login"><input id="user" autocomplete="username" name="username"><input id="secret" name="password" type="password"><button id="submit">Sign in</button></form><form id="composer"><textarea id="draft"></textarea><button>Send</button></form><script>window.sends=0;document.getElementById('login').onsubmit=e=>e.preventDefault();document.getElementById('composer').onsubmit=e=>{e.preventDefault();window.sends++}</script></body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const loaded = tab => until(() => tab.view.webContents.executeJavaScript("document.readyState==='complete' && !!document.getElementById('login')"), 'desktop fixture loaded');
  const shell = (name, value) => api.win.webContents.executeJavaScript(`still.command(${JSON.stringify(name)},${JSON.stringify(value)})`);
  const managementReady = tab => until(() => tab.view.webContents.executeJavaScript("!!document.getElementById('version')?.textContent"), 'desktop management ready');
  const click = async (wc, selector) => {
    const position = await wc.executeJavaScript(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
    wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...position }); wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...position }); await delay(80);
  };
  const type = async (wc, selector, value) => { api.win.focus(); wc.focus(); await click(wc, selector); await wc.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).focus()`); await wc.insertText(value); await delay(100); };
  const capture = async (wc, name) => { await delay(350); fs.writeFileSync(path.join(api.testOutput, name), (await wc.capturePage()).toPNG()); };
  try {
    api.store.updateSettings({ passwordManager: true, passwordSavePrompt: true, passwordNeverOrigins: [], historyEnabled: true, uiFont: 'Segoe UI', uiScale: 100, zoom: 100, siteZoom: {} });
    api.featureAPI.settingsChanged({ uiFont: 'Segoe UI', uiScale: 100, zoom: 100, siteZoom: {} });
    const root = api.createTab(base + '/root'); await loaded(root);
    await until(() => api.store.addressSuggestions('nebula').some(row => row.url === root.url), 'headings indexed');
    const rootVisit = root.historyId;
    await root.view.webContents.executeJavaScript(`window.open(${JSON.stringify(base + '/child')},'_blank');undefined`, true);
    const child = await until(() => [...api.pages.values()].find(tab => tab.parentId === root.id), 'history child tab'); await loaded(child);
    assert.equal(api.store.history.find(row => row.id === child.historyId).parentId, rootVisit);
    await child.view.webContents.loadURL(base + '/grandchild'); await loaded(child);
    const grandchildVisit = child.historyId;
    const tree = api.store.historyTree('grandchild');
    assert.ok(tree.some(row => row.id === rootVisit)); assert.ok(tree.some(row => row.id === grandchildVisit));
    const duplicate = api.createTab(base + '/grandchild', { parentId: child.id }); await loaded(duplicate);
    assert.notEqual(duplicate.historyId, child.historyId);
    assert.equal(api.store.history.find(row => row.id === duplicate.historyId).parentId, grandchildVisit);
    assert.equal(new BrowserStore(api.store.directory, api.store.crypto).history.find(row => row.id === duplicate.historyId).parentId, grandchildVisit);
    passed('History preserves same-tab and child-tab ancestry across reloads of the store, including identical URLs in different tabs');

    api.attachView(root); api.win.webContents.focus();
    api.store.addHistory('https://www.google.com/search?q=orbital+mechanics', 'Google results');
    api.store.addHistory('https://www.google.com/search?q=orbital+mechanics', 'Google again', { branchId: randomUUID() });
    assert.equal(api.store.addressSuggestions('orbital').length, 1);
    assert.equal(api.store.addressSuggestions('orbital')[0].kind, 'search');
    await api.win.webContents.executeJavaScript("document.getElementById('address').focus();document.getElementById('address').value='nebula';document.getElementById('address').dispatchEvent(new Event('input'))");
    await until(() => api.popup.visible && api.popup.mode === 'suggestions', 'address dropdown');
    await until(() => api.popup.view.webContents.executeJavaScript("document.querySelectorAll('.suggestion').length>0"), 'suggestion UI');
    assert.equal(api.win.contentView.children.at(-1), api.popup.view);
    assert.ok(api.popup.data.rows.every(row => row.title === 'Atlas handbook'));
    await capture(api.popup.view.webContents, 'address-suggestions.png');
    await shell('address-key', 'ArrowDown');
    const selectedURL = api.popup.data.rows[api.popup.data.selected].url;
    await shell('address-commit', 'nebula'); await loaded(root);
    assert.equal(root.view.webContents.getURL(), selectedURL);
    const privateTab = api.createPrivateTab(base + '/private'); await loaded(privateTab);
    const privateReply = await shell('address-suggest', { query: 'nebula', anchor: { x: 20, y: 60, width: 400, height: 39 } });
    assert.deepEqual(privateReply.data, []); assert.equal(api.popup.visible, false);
    assert.ok(!api.store.history.some(row => row.url.endsWith('/private')));
    api.closeTab(privateTab.id); await api.waitPrivateCleanup();
    passed('Address suggestions match page headings and recent searches, deduplicate results, support keyboard navigation and exclude incognito');

    const settings = api.openManagement('history'); await managementReady(settings);
    const manage = (name, payload) => settings.view.webContents.executeJavaScript(`settingsAPI.request(${JSON.stringify(name)},${JSON.stringify(payload)})`);
    assert.equal((await manage('save-settings', { uiFont: 'missing-font-' + randomUUID() })).ok, false);
    await settings.view.webContents.executeJavaScript("document.getElementById('history-view').value='tree';document.getElementById('history-view').dispatchEvent(new Event('change'))");
    await until(() => settings.view.webContents.executeJavaScript(`!!document.querySelector('[data-history-id="${grandchildVisit}"]')`), 'history tree UI');
    await settings.view.webContents.executeJavaScript(`document.querySelector('[data-history-id="${rootVisit}"] .branch-toggle').click()`);
    await until(() => settings.view.webContents.executeJavaScript(`!document.querySelector('[data-history-id="${grandchildVisit}"]')`), 'history branch collapses');
    await settings.view.webContents.executeJavaScript("document.getElementById('history-expand').click()");
    await until(() => settings.view.webContents.executeJavaScript(`!!document.querySelector('[data-history-id="${grandchildVisit}"]')`), 'history expands');
    await capture(settings.view.webContents, 'history-tree.png');
    passed('History tree renders persistent ancestry with working collapse and expand controls');

    api.attachView(root);
    const remoteFont = await root.view.webContents.executeJavaScript('getComputedStyle(document.body).fontFamily');
    const fonts = await api.desktop.listFonts(); assert.ok(fonts.includes('Segoe UI')); assert.ok(fonts.length > 10);
    const chosen = fonts.includes('Arial') ? 'Arial' : fonts[0];
    for (const scale of [125, 150]) {
      api.store.updateSettings({ uiFont: chosen, uiScale: scale }); api.featureAPI.settingsChanged({ uiFont: chosen, uiScale: scale });
      api.win.setContentSize(900, 830); await delay(300);
      assert.equal(root.view.getBounds().y, Math.round(112 * scale / 100));
      assert.equal(root.view.webContents.getZoomFactor(), 1);
      assert.equal(await root.view.webContents.executeJavaScript('getComputedStyle(document.body).fontFamily'), remoteFont);
      const ui = await api.win.webContents.executeJavaScript("({font:getComputedStyle(document.body).fontFamily,width:innerWidth,scroll:document.documentElement.scrollWidth,right:document.getElementById('browser-menu').getBoundingClientRect().right})");
      assert.ok(ui.font.includes(chosen)); assert.ok(ui.scroll <= ui.width); assert.ok(ui.right <= ui.width + 1, JSON.stringify(ui));
    }
    api.store.updateSettings({ uiFont: 'Segoe UI', uiScale: 100 }); api.featureAPI.settingsChanged({ uiFont: 'Segoe UI', uiScale: 100 }); api.win.setContentSize(1360, 830);
    await delay(250);
    api.desktop.changeZoom(root, 1); assert.equal(api.desktop.zoomFor(root), 110); assert.equal(api.desktop.zoomFor(child), 110);
    assert.equal(new BrowserStore(api.store.directory, api.store.crypto).zoomFor(base), 110);
    const privateZoom = api.createPrivateTab(base + '/private-zoom'); await loaded(privateZoom);
    api.desktop.changeZoom(privateZoom, 1); assert.equal(api.desktop.zoomFor(privateZoom), 125); assert.equal(api.store.zoomFor(base), 110); assert.ok(Math.abs(root.view.webContents.getZoomFactor() - 1.1) < 0.01);
    api.closeTab(privateZoom.id); await api.waitPrivateCleanup(); api.attachView(root);
    root.view.webContents.sendInputEvent({ type: 'keyDown', keyCode: '0', modifiers: ['control'] }); root.view.webContents.sendInputEvent({ type: 'keyUp', keyCode: '0', modifiers: ['control'] });
    await until(() => api.desktop.zoomFor(root) === 100, 'Ctrl0 resets site zoom');
    await shell('zoom-menu', { x: 800, y: 55, width: 40, height: 32 });
    await until(() => api.popup.view.webContents.executeJavaScript("document.querySelector('.zoom')!==null"), 'zoom popover');
    await api.popup.view.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(el=>el.textContent==='+').click()");
    await until(() => api.desktop.zoomFor(root) === 110, 'zoom button'); api.popup.close(); api.desktop.changeZoom(root, 0);
    passed('Installed Windows fonts and UI scaling leave websites unchanged; site zoom persists separately and private changes stay temporary');

    api.attachView(root); const wc = root.view.webContents; wc.focus();
    await wc.executeJavaScript("document.getElementById('secret').value='scripted-test';document.getElementById('login').requestSubmit()"); await delay(200);
    assert.equal(api.offers.publicOffer(root.id), null);
    await wc.executeJavaScript("document.getElementById('secret').value=''");
    const fakeSecret = 'local-fake-' + randomUUID();
    await type(wc, '#user', 'local-user'); await type(wc, '#secret', fakeSecret); await click(wc, '#submit');
    await until(() => api.offers.publicOffer(root.id), 'trusted form produces offer');
    assert.equal((await api.store.listPasswords()).filter(row => row.origin === base).length, 0);
    await shell('show-password-offer');
    await until(() => api.popup.view.webContents.executeJavaScript("!!document.querySelector('.primary')"), 'password offer UI');
    assert.equal(JSON.stringify(api.snapshot()).includes(fakeSecret), false);
    assert.equal(await api.popup.view.webContents.executeJavaScript(`document.body.textContent.includes(${JSON.stringify(fakeSecret)})`), false);
    await capture(api.popup.view.webContents, 'password-save-offer.png');
    await api.popup.view.webContents.executeJavaScript("document.querySelector('.primary').click()");
    const saved = await until(async () => (await api.store.listPasswords()).find(row => row.origin === base && row.username === 'local-user'), 'offer saved encrypted'); savedPasswords.push(saved.id);
    assert.equal((await api.store.password(saved.id)).password, fakeSecret);
    assert.equal(fs.readFileSync(api.store.file('vault.json'), 'utf8').includes(fakeSecret), false);
    wc.focus(); await type(wc, '#secret', 'x'); await click(wc, '#submit');
    const declined = await until(() => api.offers.publicOffer(root.id), 'second offer'); await api.offers.respond(declined.token, 'never');
    await type(wc, '#secret', 'y'); await click(wc, '#submit'); assert.equal(api.offers.publicOffer(root.id), null);
    passed('Password offers require real user input, expose no secret to browser UI, encrypt only after Save and honor Never for this site');

    api.store.updateSettings({ passwordNeverOrigins: [] });
    const privateForm = api.createPrivateTab(base + '/private-form'); await loaded(privateForm); privateForm.view.webContents.focus();
    await type(privateForm.view.webContents, '#user', 'private-user'); await type(privateForm.view.webContents, '#secret', 'private-fake'); await click(privateForm.view.webContents, '#submit');
    assert.equal(api.offers.publicOffer(privateForm.id), null); api.closeTab(privateForm.id); await api.waitPrivateCleanup();
    api.attachView(root);
    const context = await api.desktop.prepareContext(); assert.ok(context.text.includes('Visible local context')); assert.ok(!context.text.includes(fakeSecret)); assert.ok(!context.text.includes('invisible-canary')); assert.ok(!context.text.includes('local-user'));
    assert.equal(await wc.executeJavaScript('window.sends'), 0);
    await insertComposerDraft(wc, api.desktop.contextDraft().draft, base);
    assert.equal(await wc.executeJavaScript('window.sends'), 0);
    assert.ok(await wc.executeJavaScript("document.getElementById('draft').value.includes('Visible local context')"));
    await assert.rejects(() => insertComposerDraft(wc, 'overwrite', base), /черновик/);
    await assert.rejects(() => insertComposerDraft(wc, 'wrong origin'), /Gemini/);
    passed('Private forms produce no password offers; page context omits form fields and draft insertion never sends or overwrites a message');

    const pdf = await wc.printToPDF(printOptions({ ...api.store.settings.printing, landscape: true, margins: 'none', scale: 125 }, true));
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF'); fs.writeFileSync(path.join(api.testOutput, 'printing.pdf'), pdf);
    assert.equal(printOptions(api.store.settings.printing).silent, false); assert.equal(printOptions({ ...api.store.settings.printing, margins: 'minimum' }).margins.marginType, 'printableArea');
    passed('Page printing produces a real PDF with configured options; native printing always requests a user dialog');

    api.attachView(settings); await settings.view.webContents.loadURL('still://settings/'); await managementReady(settings); await delay(500); await capture(settings.view.webContents, 'desktop-settings.png');
  } finally {
    api.popup.close(); api.desktop.context = null;
    for (const tab of [...api.pages.values()]) if (!originalTabs.has(tab.id)) api.closeTab(tab.id);
    await api.waitPrivateCleanup();
    for (const id of savedPasswords) await api.store.removePassword(id);
    api.store.updateSettings(previous); api.featureAPI.settingsChanged({ ...previous });
    api.store.history = history; api.store.saveHistory();
    api.win.setContentSize(1360, 830);
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
}
module.exports = { run };
