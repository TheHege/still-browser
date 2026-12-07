const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { BrowserStore } = require('../src/store.cjs');

async function run(api, { until, passed, delay }) {
  const previous = structuredClone(api.store.settings), initial = new Set(api.pages.keys());
  const shell = api.win.webContents;
  const change = language => { api.store.updateSettings({ language }); api.featureAPI.settingsChanged({ language }); };
  try {
    const settings = api.createTab('still://settings/#general'), wc = settings.view.webContents;
    await until(() => wc.executeJavaScript("!!document.getElementById('language')?.onchange"), 'language settings ready');
    // Use the actual settings control, then verify persistence and already-open UI surfaces.
    await wc.executeJavaScript("document.getElementById('language').value='en'; document.getElementById('language').dispatchEvent(new Event('change')); undefined");
    await until(() => api.store.settings.language === 'en', 'English setting saved');
    await until(() => wc.executeJavaScript("document.documentElement.lang === 'en' && document.getElementById('page-title').textContent === 'General'"), 'settings switch to English');
    assert.equal(new BrowserStore(api.store.directory, api.store.crypto).settings.language, 'en');
    await until(() => shell.executeJavaScript("document.getElementById('new-tab').title === 'New tab · Ctrl+T'"), 'existing toolbar switches language');
    const home = api.createTab('still://home/');
    await until(() => home.view.webContents.executeJavaScript("document.documentElement.lang === 'en' && document.getElementById('query')?.placeholder === 'Website address or search'"), 'new page starts in English');
    api.ai.openProvider('local');
    const chat = api.ai.api.side().view.webContents;
    try { await until(() => chat.executeJavaScript("document.getElementById('input')?.placeholder === 'Ask the local model…'"), 'AI uses selected language'); }
    catch (error) { console.error('AI_LOCALE_DIAGNOSTIC', await chat.executeJavaScript("JSON.stringify({url:location.href,language:document.documentElement.lang,placeholder:document.getElementById('input')?.placeholder,bridge:window.stillLocale?.language,runtime:typeof StillI18n,scripts:[...document.scripts].map(s=>s.src)})")); throw error; }
    await chat.executeJavaScript("document.getElementById('input').value='Настройки'; document.getElementById('input').dispatchEvent(new Event('input')); undefined");
    change('ru');
    await until(() => chat.executeJavaScript("document.documentElement.lang === 'ru' && document.getElementById('input')?.placeholder === 'Спроси локальную модель…'"), 'AI switches back without reload');
    assert.equal(await chat.executeJavaScript("document.getElementById('input').value"), 'Настройки');
    api.closeSide();
    passed('Language switches live across settings, toolbar and AI, persists on disk, and preserves composer text');

    // Force a website-like tab title identical to a UI label; it must remain untouched.
    const named = api.createTab('about:blank');
    await until(() => !named.view.webContents.isLoadingMainFrame(), 'website title fixture loaded');
    named.title = 'Настройки'; api.attachView(named);
    await until(() => shell.executeJavaScript("[...document.querySelectorAll('#tabs .title')].some(n=>n.textContent==='Настройки')"), 'tab title rendered');
    change('en');
    await delay(100);
    assert.equal(await shell.executeJavaScript("[...document.querySelectorAll('#tabs .title')].some(n=>n.textContent==='Настройки')"), true);
    passed('Website tab titles are excluded from interface translation');

    for (let index = 0; index < 14; index++) api.createTab('about:blank');
    api.win.focus(); shell.focus();
    await until(() => shell.executeJavaScript("document.getElementById('tabs').scrollWidth > document.getElementById('tabs').clientWidth"), 'overflowing tab strip');
    await shell.executeJavaScript("document.getElementById('tabs').scrollLeft=0");
    const point = await shell.executeJavaScript("(()=>{const r=document.getElementById('tabs').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()");
    shell.sendInputEvent({ type: 'mouseWheel', ...point, deltaY: -180, deltaX: 0, canScroll: true });
    await until(() => shell.executeJavaScript("document.getElementById('tabs').scrollLeft > 0"), 'wheel scrolls strip');
    const scroll = await shell.executeJavaScript("document.getElementById('tabs').scrollLeft");
    api.attachView([...api.pages.values()].at(-1));
    await delay(100);
    // Background closing must not select the clicked tab or trigger autoscroll.
    await shell.executeJavaScript("document.getElementById('tabs').scrollLeft=0");
    const selected = api.snapshot().activeId;
    const targetIndex = api.snapshot().tabs.findIndex(tab => !initial.has(tab.id) && tab.id !== selected && tab.id !== settings.id);
    const closed = api.snapshot().tabs[targetIndex].id;
    const target = await shell.executeJavaScript(`(()=>{const n=document.querySelectorAll('#tabs .tab')[${targetIndex}];n.scrollIntoView({inline:'nearest'});const r=n.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
    shell.sendInputEvent({ type: 'mouseDown', button: 'middle', clickCount: 1, x: target.x, y: target.y });
    shell.sendInputEvent({ type: 'mouseUp', button: 'middle', clickCount: 1, x: target.x, y: target.y });
    await until(() => !api.pages.has(closed), 'middle click closes background tab');
    assert.equal(api.snapshot().activeId, selected);
    assert.ok(scroll > 0);
    passed('Real wheel events scroll overflowing tabs and middle-click closes a background tab without selecting it');
    if (!process.argv.includes('--ui-language-test')) {
      api.attachView(settings); settings.view.webContents.focus(); await delay(500);
      // Diagnostic artifact only: Windows may not expose a capture surface for a test window.
      try { fs.writeFileSync(path.join(api.testOutput, 'settings-english.png'), (await wc.capturePage()).toPNG()); }
      catch (error) { console.warn('English settings screenshot unavailable:', error.message); }
    }
  } finally {
    api.store.updateSettings(previous); api.featureAPI.settingsChanged({ language: previous.language });
    for (const tab of [...api.pages.values()]) if (!initial.has(tab.id)) api.closeTab(tab.id);
  }
}
module.exports = { run };
