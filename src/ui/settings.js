const $ = id => document.getElementById(id);
let bootstrap, passwordRecords = [];
const secretTimers = new Set();
let passwordAuthPending = false;
function hideSecrets() {
  for (const timer of secretTimers) clearTimeout(timer);
  secretTimers.clear();
  document.querySelectorAll('.secret').forEach(node => { node.textContent = '••••••••'; });
}
window.addEventListener('blur', hideSecrets);
document.addEventListener('visibilitychange', () => { if (document.hidden) hideSecrets(); });
window.addEventListener('pagehide', hideSecrets);
window.settingsAPI.onVaultLock(hideSecrets);
async function sensitiveAction(callback) {
  if (passwordAuthPending) return;
  passwordAuthPending = true;
  document.querySelectorAll('[data-sensitive]').forEach(node => { node.disabled = true; });
  $('password-auth-status').textContent = 'Подтверди действие в системном окне. Пароль пока закрыт.';
  try { await callback(); $('password-auth-status').textContent = 'Действие подтверждено системой. Для следующего доступа потребуется новая проверка.'; }
  catch (error) { $('password-auth-status').textContent = 'Подтверждение не получено. Пароль остаётся скрытым.'; throw error; }
  finally { passwordAuthPending = false; document.querySelectorAll('[data-sensitive]').forEach(node => { node.disabled = false; }); }
}
const titles = { general: 'Основные', privacy: 'Приватность', passwords: 'Пароли и passkey', history: 'История', assistant: 'Контекст для Gemini', printing: 'Печать', music: 'Перенос музыки', ai: 'AI · Local Models', attempts: 'Страницы и ответы', about: 'О браузере' };
function message(text, error = false) { $('message').textContent = text; $('message').className = error ? 'error' : ''; $('message').hidden = false; }
async function request(action, payload) { const reply = await window.settingsAPI.request(action, payload); if (!reply.ok) throw new Error(reply.error); return reply.data; }
function action(callback) { return async event => { event?.preventDefault(); try { await callback(); } catch (error) { message(error.message, true); } }; }
function element(tag, text, className) { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; }
function button(text, callback, danger = false) { const node = element('button', text, 'tiny' + (danger ? ' danger' : '')); node.onclick = action(callback); return node; }
function item(title, subtitle) { const node = element('div', undefined, 'list-item'), main = element('div', undefined, 'item-main'), actions = element('div', undefined, 'item-actions'); main.append(element('div', title, 'item-title'), element('div', subtitle, 'item-sub')); node.append(main, actions); return { node, main, actions }; }
function empty(container, text) { container.append(element('div', text, 'empty')); }
const checks = {
  focusProtection: ['Ограничить сигналы фокуса окна', 'Обычный ввод в поля сохраняется.'],
  visibilityProtection: ['Ограничить сигналы видимости вкладки', 'Страница получает visible / hidden=false.'],
  adBlock: ['Блокировать рекламу и трекеры', 'Сетевой движок Ghostery + EasyList / EasyPrivacy.'],
  dnt: ['Посылать Do Not Track', 'Сигнал предпочтения приватности; сайт может его игнорировать.'],
  gpc: ['Посылать Global Privacy Control', 'Заголовок Sec-GPC и свойство navigator.globalPrivacyControl.'],
  thirdPartyCookies: ['Ограничить сторонние cookies', 'Убирает Cookie / Set-Cookie в сторонних запросах и доступ из сторонних фреймов.'],
  blockWebRTC: ['Отключить WebRTC', 'Может нарушить видеозвонки и передачу данных P2P.'],
  protectCanvas: ['Ограничить чтение Canvas / WebGL', 'Может нарушить экспорт изображений и часть графических приложений.'],
  reduceHardware: ['Уменьшить сведения об оборудовании', 'Фиксированные CPU/RAM и удаление части подробных Client Hints.']
};
for (const [key, [title, detail]] of Object.entries(checks)) {
  const label = element('label', undefined, 'toggle'), input = element('input'), span = element('span', title); input.type = 'checkbox'; input.id = key; span.append(element('small', detail)); label.append(input, span); $('privacy-switches').append(label);
  input.onchange = () => { $('privacyProfile').value = 'custom'; };
}
function showPolicy(policy) { for (const key of Object.keys(checks)) $(key).checked = policy[key]; $('referrer').value = policy.referrer; }
function populate() {
  const s = bootstrap.settings;
  for (const key of ['zoom', 'uiScale']) if (![...$(key).options].some(option => option.value === String(s[key]))) $(key).append(new Option(String(s[key]), String(s[key])));
  for (const key of ['startup', 'startupURL', 'searchEngine', 'zoom', 'historyDays', 'privacyProfile', 'uiScale']) $(key).value = s[key];
  for (const key of ['historyEnabled', 'passwordManager', 'passwordSavePrompt', 'passkeys']) $(key).checked = s[key];
  $('history-view').value = s.historyView;
  for (const [key, value] of Object.entries(s.printing)) { const node = $('print-' + key); if (node.type === 'checkbox') node.checked = value; else node.value = String(value); }
  $('uiFont').replaceChildren(new Option(s.uiFont, s.uiFont));
  appearancePreview(); zoomList(); passwordNeverList();
  $('exceptions').value = s.exceptions.join('\n'); $('customFilters').value = s.customFilters; showPolicy(s.privacy);
  $('version').textContent = bootstrap.version;
  const p = bootstrap.platform;
  if (p) {
    $('auth-policy-note').textContent = p.authDescription;
    $('probe-password-auth').textContent = 'Проверить подтверждение ' + p.authName;
    $('passkey-heading').textContent = p.mac ? 'WebAuthn / FIDO2 · macOS' : 'Passkey · Windows Hello / FIDO2';
    $('passkey-storage-note').textContent = p.passkeyDescription;
    $('about-storage-note').textContent = 'Экспериментальный браузер на Electron / Chromium. Хранилище защищено через ' + p.storageName + '. История и настройки — обычные локальные файлы профиля.';
  }
  $('encryption-status').textContent = bootstrap.encryption ? 'Системное шифрование доступно. Пароли и сохранённые страницы записываются только в зашифрованном виде.' : 'Системное шифрование недоступно. Сохранение секретов отключено — открытого резервного формата нет.';
  $('blocked-count').textContent = 'Заблокировано запросов в этом запуске: ' + bootstrap.blocked;
}
async function section(name) {
  window.StillMusic.close();
  hideSecrets();
  if (!titles[name]) name = 'general';
  for (const id of Object.keys(titles)) $(id).hidden = id !== name;
  document.querySelectorAll('nav button').forEach(button => button.classList.toggle('active', button.dataset.section === name));
  $('page-title').textContent = titles[name]; document.title = titles[name] + ' · Still';
  if (name === 'history') await history();
  if (name === 'passwords') await passwords();
  if (name === 'attempts') await attempts();
  if (name === 'music') await window.StillMusic.open();
  if (name === 'ai') await window.StillAISettings.open();
  if (name === 'assistant') showContext(await request('assistant-context'));
  if (name === 'general') { zoomList(); if (!fontsLoaded) await loadFonts(); }
}
document.querySelectorAll('nav button').forEach(button => { button.onclick = () => { location.hash = button.dataset.section; }; });
window.addEventListener('hashchange', action(() => section(location.hash.slice(1))));
$('privacyProfile').onchange = () => { const preset = bootstrap.presets[$('privacyProfile').value]; if (preset) showPolicy(preset); };
$('referrer').onchange = () => { $('privacyProfile').value = 'custom'; };
$('general-form').onsubmit = action(async () => {
  bootstrap.settings = await request('save-settings', { startup: $('startup').value, startupURL: $('startupURL').value, searchEngine: $('searchEngine').value, zoom: Number($('zoom').value), historyEnabled: $('historyEnabled').checked, historyDays: Number($('historyDays').value) }); message('Основные настройки сохранены. Стартовая страница откроется при следующем запуске.');
});
$('privacy-form').onsubmit = action(async () => {
  const privacy = { referrer: $('referrer').value }; for (const key of Object.keys(checks)) privacy[key] = $(key).checked;
  bootstrap.settings = await request('save-settings', { privacyProfile: $('privacyProfile').value, privacy, exceptions: $('exceptions').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean), customFilters: $('customFilters').value }); message('Защита сохранена. Перезагрузи нужные сайты, чтобы применить JavaScript-настройки.');
});
for (const key of ['passwordManager', 'passwordSavePrompt', 'passkeys']) $(key).onchange = action(async () => { bootstrap.settings = await request('save-settings', { [key]: $(key).checked }); message('Настройка сохранена. Перезагрузи сайты, чтобы применить её.'); });
$('password-form').onsubmit = action(async () => { await request('save-password', { origin: $('password-origin').value, username: $('password-username').value, password: $('password-secret').value }); $('password-secret').value = ''; message('Пароль сохранён зашифрованным.'); await passwords(); });
async function passwords() {
  hideSecrets();
  passwordRecords = await request('passwords'); const list = $('password-list'); list.replaceChildren(); const q = $('password-search').value.toLowerCase();
  for (const record of passwordRecords.filter(row => (row.origin + row.username).toLowerCase().includes(q))) {
    const row = item(record.origin, record.username || 'Без логина'), secret = element('span', '••••••••', 'secret'); row.main.append(secret);
    const reveal = button('Показать', () => sensitiveAction(async () => {
      hideSecrets();
      const value = await request('reveal-password', record.id);
      if (document.hidden || $('passwords').hidden || !secret.isConnected) return;
      secret.textContent = value;
      const timer = setTimeout(() => { secret.textContent = '••••••••'; secretTimers.delete(timer); }, 20000); secretTimers.add(timer);
    }));
    const copy = button('Копировать', () => sensitiveAction(async () => { await request('copy-password', record.id); message('Скопировано. Если буфер не изменится, он очистится через 30 секунд.'); }));
    const fill = button('Заполнить', () => sensitiveAction(() => request('fill-password', record.id)));
    for (const node of [reveal, copy, fill]) { node.dataset.sensitive = 'true'; node.disabled = passwordAuthPending; }
    row.actions.append(reveal, copy, fill, button('Удалить', async () => { if (confirm('Удалить пароль для ' + record.origin + '?')) { await request('delete-password', record.id); await passwords(); } }, true)); list.append(row.node);
  }
  if (!list.children.length) empty(list, 'Сохранённых паролей нет.');
}
const collapsedHistory = new Set();
async function history() {
  const tree = $('history-view').value === 'tree';
  $('history-expand').hidden = $('history-collapse').hidden = !tree;
  const records = await request(tree ? 'history-tree' : 'history', $('history-search').value), list = $('history-list'); list.replaceChildren();
  const byId = new Map(records.map(row => [row.id, row])), children = new Map(), ordered = [];
  if (tree) {
    for (const record of records) { const parent = byId.has(record.parentId) && record.parentId !== record.id ? record.parentId : null; if (!children.has(parent)) children.set(parent, []); children.get(parent).push(record); }
    const visited = new Set();
    const addBranch = roots => { const stack = [...roots].reverse().map(record => ({ record, depth: 0 })); while (stack.length) { const entry = stack.pop(); if (visited.has(entry.record.id)) continue; visited.add(entry.record.id); ordered.push(entry); if (!$('history-search').value && collapsedHistory.has(entry.record.id)) continue; for (const child of [...(children.get(entry.record.id) || [])].reverse()) stack.push({ record: child, depth: entry.depth + 1 }); } };
    addBranch(children.get(null) || []);
    // Corrupt or legacy cyclic entries stay visible as independent roots.
    if (!collapsedHistory.size || $('history-search').value) addBranch(records.filter(row => !visited.has(row.id)));
  } else ordered.push(...records.map(record => ({ record, depth: 0 })));
  for (const { record, depth } of ordered) {
    const row = item(record.title || record.url, new Date(record.visitedAt).toLocaleString('ru-RU') + ' · ' + record.url);
    row.node.dataset.historyId = record.id;
    if (tree) { row.node.classList.add('history-node'); row.node.style.marginLeft = Math.min(depth, 8) * 18 + 'px'; if (children.has(record.id)) { const toggle = button(collapsedHistory.has(record.id) ? '▸' : '▾', async () => { collapsedHistory.has(record.id) ? collapsedHistory.delete(record.id) : collapsedHistory.add(record.id); await history(); }); toggle.classList.add('branch-toggle'); toggle.setAttribute('aria-expanded', String(!collapsedHistory.has(record.id))); row.node.prepend(toggle); } else row.node.prepend(element('span', '·', 'branch-leaf')); }
    row.actions.append(button('Открыть', () => request('open-url', record.url)), button('Удалить', async () => { await request('delete-history', record.id); await history(); }, true)); list.append(row.node);
  }
  if (!records.length) empty(list, 'История пуста.');
}
$('history-view').onchange = action(async () => { bootstrap.settings = await request('save-settings', { historyView: $('history-view').value }); await history(); });
$('history-expand').onclick = action(async () => { collapsedHistory.clear(); await history(); });
$('history-collapse').onclick = action(async () => { for (const record of await request('history-tree', $('history-search').value)) collapsedHistory.add(record.id); await history(); });
let searchTimer;
$('history-search').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(action(history), 200); };
$('password-search').oninput = action(passwords);
$('clear-history').onclick = action(async () => { if (confirm('Удалить историю за выбранный период?')) { await request('clear-history', $('history-period').value); await history(); message('История удалена.'); } });
$('clear-site-data').onclick = action(async () => { await request('clear-site-data'); message('Операция завершена.'); });
$('probe-passkeys').onclick = action(async () => { const state = await request('passkey-status'); $('passkey-status').textContent = !state.webauthn ? 'WebAuthn недоступен в этом контексте.' : state.platformAuthenticator ? 'WebAuthn и платформенный аутентификатор доступны. Реальный вход подтверждается тобой в Windows.' : 'WebAuthn доступен. Готовность Windows Hello не подтверждена; внешний ключ может поддерживаться отдельно.'; });
$('probe-password-auth').onclick = action(async () => { $('password-auth-status').textContent = 'Проверяем доступность системного подтверждения…'; const state = await request('auth-status'); $('password-auth-status').textContent = state.detail; });
async function attempts() {
  const records = await request('attempts'), list = $('attempt-list'); list.replaceChildren();
  for (const record of records) { const row = item(record.title || record.url, new Date(record.savedAt).toLocaleString('ru-RU') + ' · ' + record.url); row.actions.append(button('Посмотреть', async () => { const saved = await request('read-attempt', record.id); $('attempt-preview').textContent = saved.text + '\n\nПоля: ' + saved.fields.length; $('attempt-preview').hidden = false; }), button('Восстановить поля', async () => { const count = await request('restore-attempt', record.id); message('Обработано полей: ' + count + '. Форма не отправлена.'); }), button('Удалить', async () => { if (confirm('Удалить эту запись?')) { await request('delete-attempt', record.id); await attempts(); } }, true)); list.append(row.node); }
  if (!records.length) empty(list, 'Сохранённых страниц нет.');
}
$('save-current').onclick = action(async () => { await request('save-attempt'); await attempts(); message('Страница сохранена зашифрованной.'); });
$('fullscreen').onclick = action(() => request('fullscreen'));
let fontsLoaded = false;
function appearancePreview() { $('font-preview').style.fontFamily = JSON.stringify($('uiFont').value); $('font-preview').style.fontSize = (16 * Number($('uiScale').value) / 100) + 'px'; }
async function loadFonts(refresh = false) { const selected = bootstrap.settings.uiFont, names = await request('installed-fonts', refresh); $('uiFont').replaceChildren(...[...new Set([selected, ...names])].map(name => new Option(name, name))); $('uiFont').value = selected; fontsLoaded = true; appearancePreview(); }
$('refresh-fonts').onclick = action(() => loadFonts(true));
$('uiFont').onchange = $('uiScale').onchange = appearancePreview;
$('appearance-form').onsubmit = action(async () => { bootstrap.settings = await request('save-settings', { uiFont: $('uiFont').value, uiScale: Number($('uiScale').value) }); message('Оформление Still применено.'); });
function zoomList() { const list = $('site-zoom-list'); list.replaceChildren(); for (const [origin, value] of Object.entries(bootstrap.settings.siteZoom)) { const row = item(origin, value + '%'); row.actions.append(button('Сбросить', async () => { const siteZoom = { ...bootstrap.settings.siteZoom }; delete siteZoom[origin]; bootstrap.settings = await request('save-settings', { siteZoom }); zoomList(); })); list.append(row.node); } if (!list.children.length) empty(list, 'Для всех сайтов используется общий масштаб.'); }
$('reset-site-zoom').onclick = action(async () => { bootstrap.settings = await request('save-settings', { siteZoom: {} }); zoomList(); message('Масштабы сайтов сброшены.'); });
function passwordNeverList() { $('password-never-list').textContent = bootstrap.settings.passwordNeverOrigins.length ? 'Не предлагать для: ' + bootstrap.settings.passwordNeverOrigins.join(', ') : 'Запретов предложений для сайтов нет.'; }
$('reset-password-never').onclick = action(async () => { bootstrap.settings = await request('save-settings', { passwordNeverOrigins: [] }); passwordNeverList(); message('Запреты сняты.'); });
$('printing-form').onsubmit = action(async () => { const printing = {}; for (const key of ['paperSize', 'margins', 'duplex']) printing[key] = $('print-' + key).value; printing.scale = Number($('print-scale').value); printing.landscape = $('print-landscape').value === 'true'; for (const key of ['color', 'background']) printing[key] = $('print-' + key).checked; bootstrap.settings = await request('save-settings', { printing }); message('Параметры печати сохранены.'); });
function showContext(data) { $('context-source').textContent = data ? data.title + ' · ' + data.url : 'Текст ещё не подготовлен.'; $('context-draft').value = data?.draft || ''; $('insert-context').disabled = !data; }
$('prepare-context').onclick = action(async () => { showContext(await request('prepare-context')); message('Черновик подготовлен локально. Проверь текст перед вставкой.'); });
$('clear-context').onclick = action(async () => { await request('clear-context'); showContext(null); message('Контекст очищен.'); });
$('insert-context').onclick = action(async () => { await request('insert-context', $('context-draft').value); message('Текст вставлен в Gemini. Проверь черновик и отправь его самостоятельно.'); });
(async () => { try { bootstrap = await request('bootstrap'); populate(); await section(location.hash.slice(1) || (location.hostname === 'settings' ? 'general' : location.hostname)); } catch (error) { message(error.message, true); } })();
