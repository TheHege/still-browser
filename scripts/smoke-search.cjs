const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { BrowserSearch } = require('../src/ai/browser-search.cjs');
const { WebSearch } = require('../src/ai/web-search.cjs');
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const browser = new BrowserSearch(), web = new WebSearch(() => ({ internetEnabled: true, searchProvider: 'google' }), undefined, (provider, query, signal) => browser.results(provider, query, signal));
  try {
    const result = await web.search('Три типа общения (диалог и еще 2)'); const report = { query: result.query, provider: result.provider, warning: result.warning, sources: result.sources.map(({ title, url, location }) => ({ title, url, location })) };
    assert.ok(result.sources.some(source => /диалог|общен/i.test(source.title)), result.warning); fs.mkdirSync(path.resolve(__dirname, '../test-results'), { recursive: true }); fs.writeFileSync(path.resolve(__dirname, '../test-results/google-public-smoke.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report)); console.log('STILL_GOOGLE_SEARCH_PASS');
  } catch (error) { console.error(error.stack); process.exitCode = 1; } finally { web.cancel(); browser.dispose(); app.exit(process.exitCode || 0); }
});
