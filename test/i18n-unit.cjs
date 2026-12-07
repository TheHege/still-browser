const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateSettings, DEFAULTS } = require('../src/store.cjs');
const { translate, menu } = require('../src/ui/i18n.js');

test('language defaults preserve old profiles and reject invalid settings', () => {
  assert.equal(validateSettings({}).language, 'ru');
  assert.equal(validateSettings({ language: 'en' }).language, 'en');
  assert.equal(validateSettings({ zoom: 125 }, { ...DEFAULTS, language: 'en' }).language, 'en');
  for (const language of ['de', '', null, {}, 1]) assert.throws(() => validateSettings({ language }));
});

test('native menu translation preserves callbacks, IDs and source templates', () => {
  const click = () => {};
  const source = [{ label: 'Настройки', id: 'settings', click, submenu: [{ label: 'История' }] }];
  const translated = menu(source, 'en');
  assert.equal(translated[0].label, 'Settings');
  assert.equal(translated[0].submenu[0].label, 'History');
  assert.equal(translated[0].id, 'settings');
  assert.equal(translated[0].click, click);
  assert.equal(source[0].label, 'Настройки');
  assert.equal(translate('Settings', 'ru'), 'Настройки');
  assert.equal(translate('My website 123', 'en'), 'My website 123');
});
