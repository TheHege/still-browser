const { clipboard, dialog } = require('electron');
const { readProtectedPassword } = require('./password-access.cjs');
const MANAGEMENT = ['settings', 'history', 'passwords', 'attempts'];
function isManagementURL(value) { try { const url = new URL(value); return url.protocol === 'still:' && MANAGEMENT.includes(url.hostname) && url.pathname === '/'; } catch { return false; } }
function currentWebTab(api) {
  const tab = api.lastWebTab();
  if (!tab || !api.pages.has(tab.id) || !/^https?:\/\//.test(tab.view.webContents.getURL())) throw new Error('Сначала открой нужный сайт в обычной вкладке.');
  return tab;
}
async function fillPassword(api, id, validate = () => {}) {
  const tab = currentWebTab(api);
  if (tab.privateContext) throw new Error('Заполнение паролей в инкогнито отключено.');
  const url = new URL(tab.view.webContents.getURL());
  const metadata = (await api.store.listPasswords()).find(item => item.id === id);
  if (!metadata || url.origin !== metadata.origin || (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('Пароль заполняется только на исходном HTTPS-сайте.');
  const record = await readProtectedPassword(api, id, 'заполнить', () => {
    validate();
    if (currentWebTab(api) !== tab || tab.view.webContents.getURL() !== url.href) throw new Error('Страница изменилась во время проверки. Повтори действие.');
  });
  const filled = await tab.view.webContents.executeJavaScript(`(${function (credential) {
    if (location.origin !== credential.origin) return false;
    const visible = element => element.getClientRects().length > 0;
    const password = [...document.querySelectorAll('input[type=password]')].find(visible);
    if (!password) return false;
    const form = password.form || document;
    const username = [...form.querySelectorAll('input')].find(input => visible(input) && (input.autocomplete === 'username' || input.type === 'email')) || [...form.querySelectorAll('input[type=text]')].find(visible);
    const set = (input, value) => { if (input) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); } };
    set(username, credential.username); set(password, credential.password); return true;
  }.toString()})(${JSON.stringify(record)})`);
  if (!filled) throw new Error('Видимое поле пароля не найдено.');
  api.attachView(tab);
  return true;
}
async function savePasswordFromPage(api) {
  const tab = currentWebTab(api);
  if (tab.privateContext || !api.store.settings.passwordManager) throw new Error('Сохранение паролей в этой вкладке отключено.');
  const data = await tab.view.webContents.executeJavaScript(`(${function () {
    const password = [...document.querySelectorAll('input[type=password]')].find(input => input.value && input.getClientRects().length);
    if (!password) return null;
    const form = password.form || document;
    const username = [...form.querySelectorAll('input')].find(input => input.autocomplete === 'username' || input.type === 'email') || form.querySelector('input[type=text]');
    return { origin: location.origin, username: username?.value || '', password: password.value };
  }.toString()})()`);
  if (!data) throw new Error('Введённый пароль на странице не найден.');
  if (new URL(tab.view.webContents.getURL()).origin !== data.origin) throw new Error('Страница успела измениться.');
  const { response } = await dialog.showMessageBox(api.window(), { type: 'question', message: 'Сохранить пароль для ' + data.origin + '?', detail: 'Логин: ' + data.username + '\nПароль будет зашифрован средствами операционной системы.', buttons: ['Сохранить', 'Отмена'], defaultId: 1, cancelId: 1 });
  if (response === 0) await api.store.savePassword(data);
}

async function captureAttempt(api) {
  const tab = currentWebTab(api);
  if (tab.privateContext) throw new Error('Сохранение страниц из инкогнито отключено.');
  const data = await tab.view.webContents.executeJavaScript(`(${function () {
    const visible = el => el.getClientRects().length > 0;
    const fields = [...document.querySelectorAll('.question input, .question textarea, .question select, [data-question-id] input, [data-question-id] textarea, [data-question-id] select')].filter(el => visible(el) && el.name && !['password', 'hidden', 'file', 'submit', 'button'].includes(el.type)).map(el => ({ name: el.name, type: el.type, value: el.value, checked: Boolean(el.checked), tag: el.tagName }));
    return { url: location.href, title: document.title, text: (document.getSelection()?.toString() || document.body.innerText).slice(0, 40000), fields };
  }.toString()})()`);
  if (data.url !== tab.view.webContents.getURL()) throw new Error('Страница успела измениться.');
  const id = await api.store.saveAttempt(data);
  api.openManagement('attempts'); return id;
}
async function restoreAttempt(api, record) {
  const tab = currentWebTab(api);
  if (tab.privateContext) throw new Error('Восстановление в инкогнито отключено.');
  const current = new URL(tab.view.webContents.getURL()), original = new URL(record.url);
  if (current.origin !== original.origin || current.pathname !== original.pathname) throw new Error('Открой ту же страницу теста.');
  const count = await tab.view.webContents.executeJavaScript(`(${function (saved) {
    if (location.origin !== saved.origin || location.pathname !== new URL(saved.url).pathname) return 0;
    let count = 0;
    for (const field of saved.fields) for (const el of document.getElementsByName(field.name)) {
      if (el.type !== field.type || !el.getClientRects().length || !el.closest('.question, [data-question-id]')) continue;
      if (['radio', 'checkbox'].includes(el.type)) { if (el.value !== field.value) continue; el.checked = field.checked; }
      else if (el.tagName === 'SELECT') el.value = field.value;
      else { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, field.value); }
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); count++;
    }
    return count;
  }.toString()})(${JSON.stringify(record)})`);
  api.attachView(tab); return count;
}

function installManagement(api, ipcMain, passwordClipboard = clipboard) {
  ipcMain.handle('still:settings', async (event, action, payload) => {
    if (!api.trusted(event)) throw new Error('Доступ к данным браузера разрешён только его странице настроек.');
    const frame = event.senderFrame, requestURL = frame.url;
    const validatePasswordRequest = () => {
      if (!api.trusted(event) || event.senderFrame !== frame || frame.url !== requestURL || !api.managementActive(event.sender)) throw new Error('Открой менеджер паролей и повтори действие.');
    };
    try {
      const store = api.store;
      if (typeof action === 'string' && action.startsWith('music-')) return { ok: true, data: await api.music.request(action, payload) };
      switch (action) {
        case 'bootstrap': return { ok: true, data: { platform: api.platform, settings: store.settings, presets: require('./store.cjs').PRESETS, encryption: await store.encryptionAvailable(), blocked: api.network.blocked, version: api.version, activeSite: api.lastWebTab()?.url || '' } };
        case 'save-settings': {
          if (payload?.uiFont && payload.uiFont !== store.settings.uiFont && !(await api.desktop.listFonts()).includes(payload.uiFont)) throw new Error('Выбери установленный шрифт из списка.');
          const before = store.settings.customFilters;
          store.updateSettings(payload || {});
          if (store.settings.customFilters !== before) api.network.rebuild();
          api.settingsChanged(payload || {}); return { ok: true, data: store.settings };
        }
        case 'history': return { ok: true, data: store.listHistory(payload || '') };
        case 'history-tree': return { ok: true, data: store.historyTree(payload || '') };
        case 'installed-fonts': return { ok: true, data: await api.desktop.listFonts(payload === true) };
        case 'assistant-context': return { ok: true, data: api.desktop.contextDraft() };
        case 'prepare-context': await api.desktop.prepareContext(); return { ok: true, data: api.desktop.contextDraft() };
        case 'clear-context': api.desktop.context = null; break;
        case 'insert-context': await api.desktop.insertContext(payload); break;
        case 'delete-history': store.removeHistory(payload); break;
        case 'clear-history': store.clearHistory(payload); break;
        case 'passwords': return { ok: true, data: await store.listPasswords() };
        case 'save-password': if (!store.settings.passwordManager) throw new Error('Менеджер паролей отключён'); await store.savePassword(payload || {}); break;
        case 'delete-password': await store.removePassword(payload); break;
        case 'auth-status': return { ok: true, data: await api.auth.status() };
        case 'reveal-password': { const record = await readProtectedPassword(api, payload, 'показать', validatePasswordRequest); return { ok: true, data: record.password }; }
        case 'copy-password': {
          const record = await readProtectedPassword(api, payload, 'скопировать', validatePasswordRequest);
          passwordClipboard.writeText(record.password);
          setTimeout(() => { if (passwordClipboard.readText() === record.password) passwordClipboard.clear(); }, 30000).unref(); break;
        }
        case 'fill-password': await fillPassword(api, payload, validatePasswordRequest); break;
        case 'attempts': return { ok: true, data: await store.listAttempts() };
        case 'read-attempt': return { ok: true, data: await store.attempt(payload) };
        case 'delete-attempt': await store.removeAttempt(payload); break;
        case 'save-attempt': await captureAttempt(api); break;
        case 'restore-attempt': { const record = await store.attempt(payload); if (!record) throw new Error('Запись не найдена'); return { ok: true, data: await restoreAttempt(api, record) }; }
        case 'open-url': api.createTab(api.normalizeAddress(payload)); break;
        case 'fullscreen': api.window().setFullScreen(!api.window().isFullScreen()); break;
        case 'passkey-status': return { ok: true, data: await event.sender.executeJavaScript(`(async () => ({ secureContext: isSecureContext, webauthn: typeof PublicKeyCredential === 'function', platformAuthenticator: typeof PublicKeyCredential === 'function' ? await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false) : false }))()`) };
        case 'clear-site-data': {
          const { response } = await dialog.showMessageBox(api.window(), { type: 'question', message: 'Удалить cookies и данные обычных сайтов?', detail: 'Это завершит сохранённые входы. Пароли и история остаются.', buttons: ['Удалить', 'Отмена'], defaultId: 1, cancelId: 1 });
          if (response === 0) await api.browsingSession().clearStorageData(); break;
        }
        default: throw new Error('Неизвестная команда настроек');
      }
      return { ok: true };
    } catch (error) { return { ok: false, error: error.message }; }
  });
}
module.exports = { isManagementURL, installManagement, savePasswordFromPage, captureAttempt, fillPassword, restoreAttempt };
