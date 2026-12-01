const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BrowserStore, validateSettings } = require('../src/store.cjs');
const { printOptions, PRINT_DEFAULTS } = require('../src/browser-options.cjs');
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'still-options-'));
  t.after(() => { for (const name of ['preferences.json', 'history.json']) { const file = path.join(directory, name); if (fs.existsSync(file)) fs.unlinkSync(file); } fs.rmdirSync(directory); });
  return new BrowserStore(directory, {});
}
test('history searches legacy titles, URLs, heading words and repeated search queries without duplicate suggestions', t => {
  const store = fixture(t);
  const root = store.addHistory('https://example.test/catalog', 'Каталог электроники');
  store.updateHistoryHeadings(root, 'Солнечные панели');
  store.addHistory('https://www.google.com/search?q=orbital+mechanics', 'Google');
  store.addHistory('https://www.google.com/search?q=orbital+mechanics', 'Google again', { branchId: 'other' });
  assert.equal(store.addressSuggestions('солнечные example')[0].url, 'https://example.test/catalog');
  assert.equal(store.addressSuggestions('электроники')[0].title, 'Каталог электроники');
  assert.equal(store.addressSuggestions('orbital').length, 1);
  assert.equal(store.addressSuggestions('orbital')[0].value, 'orbital mechanics');
  const reopened = new BrowserStore(store.directory, {});
  assert.equal(reopened.addressSuggestions('панели').length, 1);
});
test('deleting an ancestor leaves descendants available and history searches retain surviving ancestry', t => {
  const store = fixture(t);
  const root = store.addHistory('https://example.test/root', 'Root');
  const child = store.addHistory('https://example.test/child', 'Child', { parentId: root, branchId: 'child' });
  const grandchild = store.addHistory('https://example.test/final', 'Target', { parentId: child, branchId: 'child' });
  assert.equal(store.historyTree('Target').length, 3);
  store.removeHistory(child);
  assert.deepEqual(store.historyTree('Target').map(row => row.id), [grandchild]);
  assert.ok(store.listHistory().some(row => row.id === root));
  store.clearHistory('all'); assert.equal(store.addressSuggestions().length, 0);
});
test('appearance, zoom and print settings reject invalid state and map to interactive print options', () => {
  for (const input of [{ uiScale: 200 }, { uiFont: 'a\nb' }, { siteZoom: { 'javascript:alert(1)': 100 } }, { siteZoom: { 'https://example.test': 999 } }, { printing: { scale: 0 } }, { passwordSavePrompt: 'yes' }]) assert.throws(() => validateSettings(input));
  const native = printOptions({ ...PRINT_DEFAULTS, margins: 'minimum', duplex: 'longEdge' });
  assert.equal(native.silent, false); assert.equal(native.margins.marginType, 'printableArea'); assert.equal(native.duplexMode, 'longEdge');
  assert.deepEqual(printOptions({ ...PRINT_DEFAULTS, margins: 'none' }, true).margins, { top: 0, bottom: 0, left: 0, right: 0 });
});
