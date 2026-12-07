const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PRINT_DEFAULTS, ZOOM_STEPS, validatePrinting, searchQuery, suggestHistory } = require('./browser-options.cjs');

const STANDARD = { focusProtection: false, visibilityProtection: false, adBlock: false, dnt: false, gpc: false, thirdPartyCookies: false, referrer: 'full', blockWebRTC: false, protectCanvas: false, reduceHardware: false };
const BALANCED = { ...STANDARD, focusProtection: true, visibilityProtection: true, dnt: true, gpc: true, referrer: 'origin' };
const PROTECTED = { ...BALANCED, adBlock: true, thirdPartyCookies: true, referrer: 'none', blockWebRTC: true, protectCanvas: true, reduceHardware: true };
const DEFAULTS = { language: 'ru', startup: 'home', startupURL: 'https://www.google.com/', searchEngine: 'google', zoom: 100, uiFont: 'Segoe UI', uiScale: 100, siteZoom: {}, printing: PRINT_DEFAULTS, historyView: 'list', historyEnabled: true, historyDays: 90, passwordManager: true, passwordSavePrompt: true, passwordNeverOrigins: [], passkeys: true, privacyProfile: 'balanced', privacy: BALANCED, exceptions: [], customFilters: '' };
const PRESETS = { standard: STANDARD, balanced: BALANCED, protected: PROTECTED };

function atomicJSON(file, data) {
  const tmp = file + '.tmp-' + randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function readJSON(file, fallback) {
  if (!fs.existsSync(file)) return structuredClone(fallback);
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw new Error('Не удалось прочитать ' + path.basename(file) + '. Файл сохранён без изменений.'); }
}
function webOrigin(input) {
  const url = new URL(String(input));
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Нужен адрес сайта http:// или https:// без логина в адресе.');
  return url.origin;
}
function validateSettings(input, previous = DEFAULTS) {
  const result = { ...structuredClone(previous) };
  for (const key of ['historyEnabled', 'passwordManager', 'passwordSavePrompt', 'passkeys']) if (key in input) { if (typeof input[key] !== 'boolean') throw new Error('Некорректный параметр ' + key); result[key] = input[key]; }
  for (const [key, choices] of Object.entries({ language: ['ru', 'en'], historyView: ['list', 'tree'], startup: ['home', 'blank', 'custom'], searchEngine: ['google', 'duckduckgo', 'bing'], privacyProfile: ['standard', 'balanced', 'protected', 'custom'] })) {
    if (key in input) { if (!choices.includes(input[key])) throw new Error('Некорректный параметр ' + key); result[key] = input[key]; }
  }
  for (const [key, min, max] of [['zoom', 50, 200], ['uiScale', 80, 150], ['historyDays', 1, 365]]) if (key in input) {
    if (!Number.isInteger(input[key]) || input[key] < min || input[key] > max) throw new Error('Некорректный параметр ' + key);
    result[key] = input[key];
  }
  if ('startupURL' in input) { webOrigin(input.startupURL); result.startupURL = new URL(input.startupURL).href; }
  if ('uiFont' in input) { if (typeof input.uiFont !== 'string' || !input.uiFont.trim() || input.uiFont.length > 150 || /[\x00-\x1f]/.test(input.uiFont)) throw new Error('Некорректное имя шрифта'); result.uiFont = input.uiFont.trim(); }
  if ('printing' in input) result.printing = validatePrinting(input.printing, result.printing);
  if ('siteZoom' in input) {
    if (!input.siteZoom || typeof input.siteZoom !== 'object' || Array.isArray(input.siteZoom) || Object.keys(input.siteZoom).length > 500) throw new Error('Некорректный список масштабов сайтов');
    result.siteZoom = {};
    for (const [url, value] of Object.entries(input.siteZoom)) { if (!ZOOM_STEPS.includes(value)) throw new Error('Некорректный масштаб сайта'); result.siteZoom[webOrigin(url)] = value; }
  }
  if ('passwordNeverOrigins' in input) { if (!Array.isArray(input.passwordNeverOrigins) || input.passwordNeverOrigins.length > 200) throw new Error('Слишком много исключений паролей'); result.passwordNeverOrigins = [...new Set(input.passwordNeverOrigins.map(webOrigin))]; }
  if (input.privacyProfile && PRESETS[input.privacyProfile]) result.privacy = structuredClone(PRESETS[input.privacyProfile]);
  if ('privacy' in input) {
    if (!input.privacy || typeof input.privacy !== 'object') throw new Error('Некорректные настройки защиты');
    for (const key of Object.keys(STANDARD)) if (key in input.privacy) {
      const value = input.privacy[key];
      if (key === 'referrer' ? !['full', 'origin', 'none'].includes(value) : typeof value !== 'boolean') throw new Error('Некорректный параметр ' + key);
      result.privacy[key] = value;
    }
  }
  if ('exceptions' in input) {
    if (!Array.isArray(input.exceptions) || input.exceptions.length > 100) throw new Error('Не более 100 исключений');
    result.exceptions = [...new Set(input.exceptions.map(value => {
      const text = String(value).trim().toLowerCase();
      if (!/^[a-z0-9.-]+$/.test(text) || text.length > 253 || text.includes('..')) throw new Error('В исключении нужен только домен');
      return text;
    }).filter(Boolean))];
  }
  if ('customFilters' in input) { if (typeof input.customFilters !== 'string' || input.customFilters.length > 50000) throw new Error('Список фильтров слишком большой'); result.customFilters = input.customFilters; }
  return result;
}

class BrowserStore {
  constructor(directory, cryptoProvider) {
    this.directory = directory; this.crypto = cryptoProvider;
    fs.mkdirSync(directory, { recursive: true });
    this.settings = validateSettings(readJSON(this.file('preferences.json'), DEFAULTS), DEFAULTS);
    this.history = readJSON(this.file('history.json'), []);
    this.vaultQueue = Promise.resolve();
    this.pruneHistory();
  }
  file(name) { return path.join(this.directory, name); }
  updateSettings(input) { this.settings = validateSettings(input, this.settings); atomicJSON(this.file('preferences.json'), this.settings); this.pruneHistory(); return this.settings; }
  startupURL() { return this.settings.startup === 'custom' ? this.settings.startupURL : this.settings.startup === 'blank' ? 'about:blank' : 'still://home/'; }
  privacyFor(url) {
    try { const host = new URL(url).hostname; if (this.settings.exceptions.some(domain => host === domain || host.endsWith('.' + domain))) return structuredClone(STANDARD); } catch {}
    return structuredClone(this.settings.privacy);
  }
  addHistory(url, title, context = {}) {
    if (!this.settings.historyEnabled || !/^https?:\/\//.test(url)) return null;
    const last = this.history[0];
    if (last?.url === url && (!context.branchId || last.branchId === context.branchId) && Date.now() - last.visitedAt < 1500) { last.title = String(title || url).slice(0, 500); this.saveHistory(); return last.id; }
    const record = { id: randomUUID(), url: String(url).slice(0, 12000), title: String(title || url).slice(0, 500), visitedAt: Date.now(), parentId: this.history.some(item => item.id === context.parentId) ? context.parentId : null, branchId: context.branchId || null, searchQuery: searchQuery(url), headings: '' };
    this.history.unshift(record); this.history = this.history.slice(0, 5000); this.saveHistory(); return record.id;
  }
  updateHistoryTitle(id, title) { const item = this.history.find(row => row.id === id); if (item) { item.title = String(title).slice(0, 500); this.saveHistory(); } }
  updateHistoryHeadings(id, headings) { const item = this.history.find(row => row.id === id); if (item && this.settings.historyEnabled) { item.headings = String(headings).slice(0, 1000); this.saveHistory(); } }
  saveHistory() { atomicJSON(this.file('history.json'), this.history); }
  pruneHistory() { const before = this.history.length; this.history = this.history.filter(row => Number.isFinite(row.visitedAt) && row.visitedAt >= Date.now() - this.settings.historyDays * 86400000); if (this.history.length !== before) this.saveHistory(); }
  listHistory(query = '') { this.pruneHistory(); const q = String(query).toLowerCase().slice(0, 300); return this.history.filter(row => (row.title + ' ' + row.url + ' ' + (row.headings || '')).toLowerCase().includes(q)).slice(0, 500); }
  historyTree(query = '') {
    this.pruneHistory();
    const byId = new Map(this.history.map(row => [row.id, row])), keep = new Set();
    for (const match of this.listHistory(query)) { for (let item = match, depth = 0; item && !keep.has(item.id) && depth < 500; item = byId.get(item.parentId), depth++) keep.add(item.id); }
    return this.history.filter(item => keep.has(item.id));
  }
  addressSuggestions(query = '') { this.pruneHistory(); return suggestHistory(this.history, query); }
  zoomFor(url) { try { return this.settings.siteZoom[new URL(url).origin] || this.settings.zoom; } catch { return this.settings.zoom; } }
  setSiteZoom(url, value) { const origin = webOrigin(url); if (!ZOOM_STEPS.includes(value)) throw new Error('Некорректный масштаб сайта'); const map = { ...this.settings.siteZoom }; if (value === this.settings.zoom) delete map[origin]; else map[origin] = value; this.updateSettings({ siteZoom: map }); }
  removeHistory(id) { this.history = this.history.filter(row => row.id !== id); this.saveHistory(); }
  clearHistory(period = 'all') { const hours = { hour: 1, day: 24, week: 168, all: Infinity }[period]; if (hours === undefined) throw new Error('Неизвестный период'); this.history = this.history.filter(row => row.visitedAt < Date.now() - hours * 3600000); this.saveHistory(); }
  async encryptionAvailable() { return Boolean(await this.crypto.isAsyncEncryptionAvailable()); }
  async readVault() {
    if (!await this.encryptionAvailable()) throw new Error('Системное шифрование недоступно. Сохранение открытым текстом отключено.');
    const data = readJSON(this.file('vault.json'), null);
    if (!data) return { passwords: [], attempts: [] };
    const { result } = await this.crypto.decryptStringAsync(Buffer.from(data.ciphertext, 'base64'));
    const vault = JSON.parse(result);
    if (!Array.isArray(vault.passwords) || !Array.isArray(vault.attempts)) throw new Error('Некорректный формат хранилища');
    return vault;
  }
  mutateVault(callback) {
    const operation = this.vaultQueue.then(async () => {
      const vault = await this.readVault();
      const result = await callback(vault);
      const encrypted = await this.crypto.encryptStringAsync(JSON.stringify(vault));
      atomicJSON(this.file('vault.json'), { version: 1, encryption: 'electron-safeStorage-async', ciphertext: encrypted.toString('base64') });
      return result;
    });
    this.vaultQueue = operation.catch(() => {}); return operation;
  }
  async listPasswords() { const vault = await this.readVault(); return vault.passwords.map(({ password, ...metadata }) => metadata); }
  async password(id) { return (await this.readVault()).passwords.find(item => item.id === id); }
  savePassword(input) {
    const origin = webOrigin(input.origin);
    if (typeof input.username !== 'string' || input.username.length > 1000 || typeof input.password !== 'string' || !input.password || input.password.length > 10000) throw new Error('Проверь логин и пароль');
    return this.mutateVault(vault => {
      const existing = input.id ? vault.passwords.find(item => item.id === input.id) : vault.passwords.find(item => item.origin === origin && item.username === input.username);
      const record = { id: existing?.id || randomUUID(), origin, username: input.username, password: input.password, updatedAt: Date.now() };
      vault.passwords = [record, ...vault.passwords.filter(item => item.id !== record.id)].slice(0, 2000);
      return record.id;
    });
  }
  removePassword(id) { return this.mutateVault(vault => { vault.passwords = vault.passwords.filter(item => item.id !== id); }); }
  async listAttempts() { return (await this.readVault()).attempts.map(({ fields, text, ...metadata }) => metadata); }
  async attempt(id) { return (await this.readVault()).attempts.find(item => item.id === id); }
  saveAttempt(input) {
    const origin = webOrigin(input.url);
    return this.mutateVault(vault => {
      const record = { id: randomUUID(), origin, url: String(input.url).slice(0, 12000), title: String(input.title).slice(0, 500), savedAt: Date.now(), text: String(input.text).slice(0, 40000), fields: (Array.isArray(input.fields) ? input.fields : []).slice(0, 300) };
      vault.attempts.unshift(record); vault.attempts = vault.attempts.slice(0, 100); return record.id;
    });
  }
  removeAttempt(id) { return this.mutateVault(vault => { vault.attempts = vault.attempts.filter(item => item.id !== id); }); }
}
module.exports = { BrowserStore, DEFAULTS, PRESETS, validateSettings, webOrigin };
