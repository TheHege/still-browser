const { app, BrowserWindow, WebContentsView, session, protocol, ipcMain, Menu, dialog, Tray, nativeImage, globalShortcut, safeStorage, powerMonitor, systemPreferences } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { normalizeAddress, allowedNavigation } = require('./navigation.cjs');
const { BrowserStore } = require('./store.cjs');
const i18n = require('./ui/i18n.js');
const t = value => i18n.translate(value, browserStore?.settings.language);
const localizeMenu = items => i18n.menu(items, browserStore?.settings.language);
const { NetworkPrivacy, thirdParty } = require('./network-privacy.cjs');
const { createAuthenticator } = require('./device-auth.cjs');
const { platformInfo } = require('./platform.cjs');
const { DesktopFeatures } = require('./desktop-features.cjs');
const { PopupView } = require('./popup-view.cjs');
const { CredentialOffers } = require('./credential-offers.cjs');
const { MusicFeature, musicURL } = require('./music-feature.cjs');
const { StillAI } = require('./ai/index.cjs');
const { isManagementURL, installManagement, savePasswordFromPage, captureAttempt, fillPassword } = require('./browser-features.cjs');

const buildMenu = items => Menu.buildFromTemplate(localizeMenu(items));
const ROOT = path.resolve(__dirname, '..');
const lifecycleTesting = process.argv.includes('--ai-lifecycle-test');
const testing = process.argv.includes('--integration-test') || lifecycleTesting;
if (testing) {
  process.on('uncaughtException', error => { console.error(error.stack); app.exit(1); });
  process.on('unhandledRejection', error => { console.error(error?.stack || error); app.exit(1); });
}
app.setName('Still');
const platform = platformInfo();
const PROFILE = platform.mac ? path.join(app.getPath('userData'), testing ? 'test-profile' : '') : path.join(app.isPackaged ? path.dirname(process.execPath) : ROOT, testing ? 'test-profile' : 'profile');
fs.mkdirSync(PROFILE, { recursive: true });
app.setPath('userData', PROFILE);
app.setPath('sessionData', PROFILE);
app.enableSandbox();
protocol.registerSchemesAsPrivileged([{ scheme: 'still', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true
} }]);

const UI_URL = pathToFileURL(path.join(__dirname, 'ui', 'shell.html')).href;
const TREE_URL = pathToFileURL(path.join(__dirname, 'ui', 'tab-tree.html')).href;
const HEADER = 112, FOOTER = 26, SIDE_HEADER = 48;
const pages = new Map();
let win, browsingSession, activeId, nextId = 1, side = null;
let defaultShield = true;
let shuttingDown = false;
let privateContext = null;
const privateCleanups = new Set();
const captureSupported = process.platform === 'win32' && Number(os.release().split('.')[2]) >= 19041;
let captureProtected = false;
const TRAY_SHORTCUT = platform.mac ? 'Command+Alt+S' : 'Control+Alt+S';
let tray = null;
let trayMenu = null;
let hiddenInTray = false;
let trayShortcutRegistered = false;
let taskbarHidden = false;
let browserStore, networkPrivacy, managementSession, lastWebTab = null, featureAPI;
let treeView = null, treeVisible = false, treePeek = false, treeTimer = null;
let windowsAuth, passwordEpoch = 0;
let desktop, popup, offers, addressSession = null;
let music;
let ai;
const uiScale = () => (browserStore?.settings.uiScale || 100) / 100;

function lockPasswordDisplay(cancel = false) {
  if (cancel) { passwordEpoch++; windowsAuth?.cancel(); }
  for (const tab of pages.values()) if (tab.management && !tab.view.webContents.isDestroyed()) tab.view.webContents.send('still:vault-lock');
}

function snapshot() {
  const current = pages.get(activeId);
  return {
    platform,
    appearance: browserStore ? { uiFont: browserStore.settings.uiFont, uiScale: browserStore.settings.uiScale } : null,
    ai: ai ? { provider: ai.settings.value.provider, pip: Boolean(ai.windows.pip), state: ai.engine.status.state } : null,
    zoom: current && desktop ? desktop.zoomFor(current) : 100,
    popup: { visible: popup?.visible || false, mode: popup?.mode || '' },
    passwordOffer: offers?.publicOffer(activeId) || null,
    tabs: [...pages.values()].map(tab => ({
      id: tab.id, parentId: tab.parentId, collapsed: tab.collapsed, title: tab.title, url: tab.url, loading: tab.loading,
      enabled: Boolean(tab.enabled && !tab.management && (browserStore.privacyFor(tab.url).focusProtection || browserStore.privacyFor(tab.url).visibilityProtection)), signalAvailable: Boolean(!tab.management && (browserStore.privacyFor(tab.url).focusProtection || browserStore.privacyFor(tab.url).visibilityProtection)), applied: tab.applied, private: Boolean(tab.privateContext), management: tab.management, error: tab.error || ''
    })),
    activeId,
    tree: { visible: treeVisible, peek: treePeek },
    canGoBack: current?.view.webContents.navigationHistory.canGoBack() ?? false,
    canGoForward: current?.view.webContents.navigationHistory.canGoForward() ?? false,
    side: side ? { url: side.url, title: side.title, loading: side.loading, private: Boolean(side.privateContext), localAI: Boolean(side.localAI) } : null,
    privateTabCount: [...pages.values()].filter(tab => tab.privateContext).length,
    captureProtection: { supported: captureSupported, enabled: captureProtected, reason: platform.captureReason },
    tray: {
      available: Boolean(tray && !tray.isDestroyed()), hidden: hiddenInTray, shortcutLabel: platform.shortcutLabel,
      shortcutRegistered: trayShortcutRegistered, taskbarHidden, iconStyle: taskbarHidden ? 'wifi' : 'still'
    }
  };
}

function publish() {
  if (shuttingDown) return;
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('still:state', snapshot());
  if (treeView && !treeView.webContents.isDestroyed()) treeView.webContents.send('still:state', snapshot());
}

function layout() {
  if (!win || win.isDestroyed()) return;
  const [width, height] = win.getContentSize();
  const sideWidth = side && !ai?.windows.pip ? Math.min(Math.round(480 * uiScale()), Math.floor(width * 0.4)) : 0;
  const current = pages.get(activeId);
  const top = Math.round(HEADER * uiScale()), bottom = Math.round(FOOTER * uiScale()), sideHeader = Math.round(SIDE_HEADER * uiScale());
  if (current) current.view.setBounds({ x: 0, y: top, width: width - sideWidth, height: Math.max(1, height - top - bottom) });
  if (side && !ai?.windows.pip) side.view.setBounds({ x: width - sideWidth, y: top + sideHeader, width: sideWidth, height: Math.max(1, height - top - bottom - sideHeader) });
  ai?.windows.layout();
  if (treeView) treeView.setBounds({ x: 0, y: top, width, height: Math.max(1, height - top - bottom) });
  if (treeVisible) raiseTree();
  popup?.layout();
}

function raiseTree() {
  if (!treeView || !win || win.isDestroyed()) return;
  win.contentView.removeChildView(treeView);
  win.contentView.addChildView(treeView);
}
function closeTree(focus = true) {
  const restoreFocus = focus || treeView?.webContents.isFocused();
  clearTimeout(treeTimer); treeTimer = null; treeVisible = false; treePeek = false;
  treeView?.setVisible(false);
  if (restoreFocus) pages.get(activeId)?.view.webContents.focus();
  publish();
}
function scheduleTreeClose() {
  clearTimeout(treeTimer);
  if (treeVisible && treePeek) treeTimer = setTimeout(() => closeTree(false), 350);
}
function showTree(peek = false) {
  popup?.close();
  clearTimeout(treeTimer);
  if (!treeView) {
    treeView = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'ui-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
    treeView.setBackgroundColor('#00000000');
    win.contentView.addChildView(treeView);
    treeView.webContents.on('will-navigate', event => event.preventDefault());
    treeView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    treeView.webContents.on('before-input-event', tabShortcut);
    desktop.watchUI(treeView.webContents);
    treeView.webContents.loadURL(TREE_URL).catch(error => { console.error('Tab tree: ' + error.message); closeTree(); });
  }
  treeVisible = true; treePeek = peek;
  treeView.setVisible(true); layout(); publish();
  if (!peek) treeView.webContents.focus();
}
function toggleTree() { treeVisible && !treePeek ? closeTree() : showTree(); }
function tabShortcut(event, input) {
  const key = input.key.toLowerCase(), mod = input.control || input.meta;
  if (input.type !== 'keyDown') return false;
  if (mod && key === 'tab') cycleTab(input.shift ? -1 : 1);
  else if (mod && input.shift && key === 'e') toggleTree();
  else if (key === 'escape' && treeVisible) closeTree();
  else return false;
  event.preventDefault(); return true;
}

function attachView(tab) {
  const current = pages.get(activeId);
  // Never carry an authenticated sidebar across regular/private boundaries.
  if (current && current !== tab) lockPasswordDisplay(true);
  if (current !== tab) { popup?.close(); addressSession = null; }
  if (side && !side.localAI && side.privateContext !== tab.privateContext) closeSide();
  if (current && current !== tab) current.view.setVisible(false);
  activeId = tab.id;
  if (!tab.attached) { win.contentView.addChildView(tab.view); tab.attached = true; }
  tab.view.setVisible(true);
  if (/^https?:\/\//.test(tab.url)) lastWebTab = tab;
  layout();
  tab.view.webContents.focus();
  publish();
}

function bindContents(tab, isSide = false) {
  const wc = tab.view.webContents;
  wc.setWindowOpenHandler(details => {
    if (isManagementURL(details.url)) { openManagement(new URL(details.url).hostname); return { action: 'deny' }; }
    if (tab.management) { if (allowedNavigation(details.url)) createTab(details.url); return { action: 'deny' }; }
    if (allowedNavigation(details.url) || details.url === 'about:blank') {
      // Let Chromium create the contents to preserve POST bodies, opener and SSO.
      return { action: 'allow', outlivesOpener: true, createWindow: options => {
        const created = createTab(null, { ...options, enabled: tab.enabled, privateContext: tab.privateContext, parentId: isSide ? null : tab.id });
        return created.view.webContents;
      } };
    }
    return { action: 'deny' };
  });
  wc.on('will-navigate', (event, url) => {
    if (isManagementURL(url) && !tab.management) { event.preventDefault(); openManagement(new URL(url).hostname); return; }
    if (tab.management && !isManagementURL(url)) { event.preventDefault(); if (allowedNavigation(url)) createTab(url); return; }
    if (!allowedNavigation(url)) event.preventDefault();
  });
  wc.on('will-redirect', (event, url) => {
    if (!allowedNavigation(url)) event.preventDefault();
  });
  wc.on('page-title-updated', (_event, title) => { tab.title = title || 'Новая вкладка'; if (!tab.privateContext && tab.historyId && browserStore.history.find(row => row.id === tab.historyId)?.url === wc.getURL()) browserStore.updateHistoryTitle(tab.historyId, tab.title); publish(); });
  wc.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame) music?.protect(wc, _url).catch(() => {});
    if (mainFrame && tab.id === activeId) lockPasswordDisplay(true);
    if (mainFrame && !inPlace) { tab.applied = null; tab.error = ''; publish(); }
  });
  const update = () => { tab.url = wc.getURL() || tab.url; tab.loading = wc.isLoading(); publish(); };
  for (const name of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page']) wc.on(name, update);
  const record = url => {
    if (/^https?:\/\//.test(url)) {
      if (!isSide && activeId === tab.id) lastWebTab = tab;
      if (!tab.privateContext && !tab.management) tab.historyId = browserStore.addHistory(url, wc.getTitle(), { parentId: tab.historyId || tab.initialHistoryParentId, branchId: tab.historyBranch });
      desktop?.applyZoom(tab);
    }
  };
  wc.on('did-navigate', (_event, url) => record(url));
  wc.on('did-navigate-in-page', (_event, url, mainFrame) => { if (mainFrame) record(url); });
  wc.on('did-finish-load', async () => {
    await music?.protect(wc);
    desktop?.applyZoom(tab);
    if (tab.privateContext || tab.management || !tab.historyId || !browserStore.settings.historyEnabled) return;
    const id = tab.historyId, url = wc.getURL();
    try { const headings = await wc.executeJavaScript("[...document.querySelectorAll('h1,h2')].filter(el=>el.getClientRects().length).slice(0,5).map(el=>el.innerText).join(' ').slice(0,1000)"); if (!wc.isDestroyed() && wc.getURL() === url && tab.historyId === id) browserStore.updateHistoryHeadings(id, headings); } catch {}
  });
  wc.on('zoom-changed', (_event, direction) => { if (/^https?:\/\//.test(wc.getURL())) { try { desktop.changeZoom(tab, direction === 'in' ? 1 : -1); } catch {} } });
  wc.on('did-fail-load', (_event, code, description, _url, mainFrame) => {
    if (mainFrame && code !== -3) { tab.error = description; tab.loading = false; publish(); }
  });
  wc.on('preload-error', (_event, _file, error) => { tab.error = 'Не удалось применить режим: ' + error.message; tab.applied = false; publish(); });
  wc.on('render-process-gone', (_event, details) => { tab.error = 'Страница остановилась: ' + details.reason + '. Нажми «Обновить».'; tab.loading = false; publish(); });
  wc.on('destroyed', () => {
    if (shuttingDown) return;
    if (pages.get(tab.id) === tab) closeTab(tab.id);
    else if (side === tab) {
      win.contentView.removeChildView(tab.view); side = null; layout(); publish();
    }
  });
  wc.on('context-menu', (_event, params) => {
    const template = [];
    if (allowedNavigation(params.linkURL)) template.push({ label: t('Открыть ссылку в новой вкладке'), click: () => createTab(params.linkURL, { privateContext: tab.privateContext, enabled: tab.enabled, parentId: isSide ? null : tab.id }) });
    if (params.isEditable) template.push({ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
    else if (params.selectionText) template.push({ role: 'copy' });
    template.push({ type: 'separator' }, { label: t('Обновить'), click: () => wc.reload() });
    if (!tab.privateContext && !tab.management) template.push(
      { label: t('Сохранить пароль со страницы'), click: () => runFeature(() => savePasswordFromPage(featureAPI)) },
      { label: t('Сохранить страницу и доступные ответы'), click: () => runFeature(() => captureAttempt(featureAPI)) }
    );
    template.push({ type: 'separator' }, { label: t('Настройки Still'), click: () => openManagement('settings') });
    buildMenu(template).popup({ window: win });
  });
  wc.on('before-input-event', (event, input) => {
    if (tabShortcut(event, input)) return;
    if (input.type !== 'keyDown') return;
    const mod = input.control || input.meta;
    const key = input.key.toLowerCase();
    let handled = true;
    if (mod && key === 'l') focusAddress();
    else if (mod && key === ',') openManagement('settings');
    else if (mod && key === (platform.mac ? 'y' : 'h')) openManagement('history');
    else if (mod && input.shift && key === 'n') { createPrivateTab(); focusAddress(); }
    else if (mod && key === 't') { createTab(); focusAddress(); }
    else if (mod && key === 'w') closeTab(activeId);
    else if (mod && ['+', '=', 'Add'].includes(input.key)) { if (/^https?:/.test(wc.getURL())) desktop.changeZoom(tab, 1); }
    else if (mod && ['-', '_', 'Subtract'].includes(input.key)) { if (/^https?:/.test(wc.getURL())) desktop.changeZoom(tab, -1); }
    else if (mod && key === '0') { if (/^https?:/.test(wc.getURL())) desktop.changeZoom(tab, 0); }
    else if (mod && key === 'p') runFeature(() => desktop.print());
    else if ((mod && key === 'r') || key === 'f5') wc.reload();
    else if (input.alt && key === 'arrowleft' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else if (input.alt && key === 'arrowright' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    else if (key === 'f12') wc.toggleDevTools();
    else handled = false;
    if (handled) event.preventDefault();
  });
}

function createView(extra = {}, enabled = false, existingContents, selectedSession = browsingSession) {
  const view = new WebContentsView({ ...(existingContents ? { webContents: existingContents } : {}), webPreferences: {
    ...extra, session: selectedSession,
    // Electron gates subframe preloads on this flag. The renderer remains
    // sandboxed, Node is disabled, and preload APIs stay in an isolated world.
    nodeIntegration: false, nodeIntegrationInSubFrames: true,
    contextIsolation: true, sandbox: true, webSecurity: true,
    allowRunningInsecureContent: false, backgroundThrottling: !enabled
  } });
  view.webContents.setBackgroundThrottling(!enabled);
  view.webContents.setZoomFactor((browserStore?.settings.zoom || 100) / 100);
  return view;
}

function createTab(url = 'still://home/', options = {}) {
  const enabled = options.enabled ?? defaultShield;
  const managing = isManagementURL(url);
  const context = managing ? null : options.privateContext || null;
  if (context?.retired) throw new Error('Сессия инкогнито уже закрыта.');
  const parent = pages.get(options.parentId);
  const tab = {
    id: nextId++, view: createView(options.webPreferences, enabled, options.webContents, managing ? managementSession : context?.session || browsingSession), title: t('Новая вкладка'),
    url: url || 'about:blank', loading: false, enabled,
    applied: null, error: '', privateContext: context, management: managing,
    parentId: parent && parent.privateContext === context && !managing && !parent.management ? parent.id : null, collapsed: false,
    initialHistoryParentId: parent && !context && !managing ? parent.historyId || null : null, historyBranch: randomUUID()
  };
  pages.set(tab.id, tab);
  if (tab.parentId) parent.collapsed = false;
  desktop?.watchUI(tab.view.webContents, () => tab.management || /^still:/.test(tab.view.webContents.getURL()));
  if (managing) tab.view.webContents.setZoomFactor(uiScale());
  bindContents(tab);
  attachView(tab);
  if (url) tab.view.webContents.loadURL(url).catch(error => { tab.error = error.message; publish(); });
  return tab;
}

function openManagement(section = 'settings') {
  const url = 'still://' + (['settings', 'history', 'passwords', 'attempts'].includes(section) ? section : 'settings') + '/' + (['assistant', 'printing', 'music', 'ai'].includes(section) ? '#' + section : '');
  const existing = [...pages.values()].find(tab => tab.management);
  if (existing) { attachView(existing); existing.view.webContents.loadURL(url).catch(() => {}); return existing; }
  return createTab(url);
}
function runFeature(operation) { Promise.resolve().then(operation).catch(error => dialog.showMessageBox(win, { type: 'info', message: error.message })); }
function openBrowserMenu() {
  buildMenu([
    { label: t('Настройки'), click: () => openManagement('settings') },
    { label: platform.mac ? t('История · ⌘Y') : t('История · Ctrl+H'), click: () => openManagement('history') },
    { label: t('Менеджер паролей и passkey'), click: () => openManagement('passwords') },
    { label: t('Перенос музыки · Яндекс → YouTube Music'), click: () => openManagement('music') },
    { label: t('AI · Local Models и PiP'), click: () => openManagement('ai') },
    { label: t('Сохранённые страницы и ответы'), click: () => openManagement('attempts') },
    { label: t('Подготовить контекст страницы для Gemini'), click: () => runFeature(async () => { await desktop.prepareContext(); openManagement('assistant'); }) },
    { label: t('Масштаб: ') + (desktop?.zoomFor(pages.get(activeId)) || 100) + '%', submenu: [
      { label: t('Увеличить'), accelerator: 'CommandOrControl+Plus', click: () => runFeature(() => desktop.changeZoom(pages.get(activeId), 1)) },
      { label: t('Уменьшить'), accelerator: 'CommandOrControl+-', click: () => runFeature(() => desktop.changeZoom(pages.get(activeId), -1)) },
      { label: t('Сбросить'), accelerator: 'CommandOrControl+0', click: () => runFeature(() => desktop.changeZoom(pages.get(activeId), 0)) }
    ] },
    { label: t('Печать…'), accelerator: 'CommandOrControl+P', click: () => runFeature(() => desktop.print()) },
    { label: t('Сохранить в PDF…'), click: () => runFeature(() => desktop.savePDF()) },
    { label: t('Настройки печати'), click: () => openManagement('printing') },
    { type: 'separator' },
    { label: t('Сохранить пароль со страницы'), click: () => runFeature(() => savePasswordFromPage(featureAPI)) },
    { label: t('Заполнить сохранённый пароль'), click: () => runFeature(async () => {
      const tab = lastWebTab; if (!tab || !pages.has(tab.id) || tab.privateContext) throw new Error('Открой сайт в обычной вкладке.');
      const origin = new URL(tab.view.webContents.getURL()).origin;
      const records = (await browserStore.listPasswords()).filter(item => item.origin === origin);
      if (!records.length) throw new Error('Для этого сайта нет сохранённых паролей.');
      const choice = await dialog.showMessageBox(win, { message: 'Заполнить пароль для ' + origin + '?', buttons: [...records.map(item => item.username || 'Без логина'), 'Отмена'], defaultId: records.length, cancelId: records.length });
      if (records[choice.response]) await fillPassword(featureAPI, records[choice.response].id);
    }) },
    { label: t('Сохранить страницу и доступные ответы'), click: () => runFeature(() => captureAttempt(featureAPI)) }
  ]).popup({ window: win });
}

function createPrivateTab(url = 'still://private/') {
  if (!privateContext) {
    const partition = 'still-private-' + randomUUID();
    const privateSession = session.fromPartition(partition, { cache: false });
    configureSession(privateSession);
    privateContext = { session: privateSession, partition, retired: false };
  }
  return createTab(url, { privateContext });
}

function retirePrivateContext(context) {
  if (!context || context.retired || [...pages.values()].some(tab => tab.privateContext === context)) return;
  context.retired = true;
  if (privateContext === context) privateContext = null;
  if (side?.privateContext === context) closeSide();
  const cleanup = Promise.allSettled([
    context.session.clearStorageData(), context.session.clearCache(),
    context.session.clearAuthCache(), context.session.clearHostResolverCache(),
    context.session.closeAllConnections()
  ]).then(results => {
    const failures = results.filter(result => result.status === 'rejected');
    if (failures.length) console.error('Private session cleanup failed for ' + failures.length + ' operation(s).');
  }).finally(() => privateCleanups.delete(cleanup));
  privateCleanups.add(cleanup);
}

function setCaptureProtection(enabled) {
  if (typeof enabled !== 'boolean') throw new Error('Некорректное значение переключателя.');
  if (enabled && !captureSupported) throw new Error(platform.captureReason);
  win.setContentProtection(enabled);
  captureProtected = win.isContentProtected();
  ai?.windows.apply();
  if (captureProtected !== enabled) throw new Error('Не удалось изменить режим захвата окна.');
  publish();
}

function closeTab(id) {
  const tab = pages.get(id);
  if (!tab) return;
  offers?.clear(id);
  if (desktop?.context?.sourceTab === id) desktop.context = null;
  for (const child of pages.values()) if (child.parentId === id) child.parentId = tab.parentId;
  if (tab.attached) win.contentView.removeChildView(tab.view);
  pages.delete(id);
  const closingContents = tab.view.webContents;
  if (closingContents && !closingContents.isDestroyed()) closingContents.close();
  retirePrivateContext(tab.privateContext);
  if (pages.size === 0) createTab();
  else if (id === activeId) attachView(pages.get(tab.parentId) || [...pages.values()].at(-1));
  else publish();
}

function cycleTab(delta) {
  const list = [...pages.values()];
  const index = list.findIndex(tab => tab.id === activeId);
  attachView(list[(index + delta + list.length) % list.length]);
}

function focusAddress() {
  if (treeVisible) closeTree(false);
  win.webContents.focus();
  win.webContents.send('still:focus-address');
}

async function navigateAddress(value) {
  const tab = pages.get(activeId), url = normalizeAddress(value, browserStore.settings.searchEngine);
  popup?.close(); addressSession = null;
  if (isManagementURL(url)) return openManagement(new URL(url).hostname);
  if (tab.management) return createTab(url);
  await tab.view.webContents.loadURL(url);
  if (activeId === tab.id && !tab.view.webContents.isDestroyed()) tab.view.webContents.focus();
}
function addressKey(key) {
  if (!addressSession || addressSession.tabId !== activeId) return;
  if (key === 'Enter') {
    const row = addressSession.rows[addressSession.selected];
    return navigateAddress(row ? row.url : addressSession.query);
  }
  const length = addressSession.rows.length;
  if (!length) return;
  addressSession.selected = addressSession.selected < 0 ? (key === 'ArrowUp' ? length - 1 : 0) : (addressSession.selected + (key === 'ArrowUp' ? -1 : 1) + length) % length;
  popup.data = { ...addressSession }; popup.publish();
  win.webContents.send('still:address-choice', addressSession.rows[addressSession.selected].value);
}

function makeTrayIcon(wifi = false) {
  const size = 32;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.hypot(x - 15.5, y - 15.5);
      if (wifi) {
        const dx = x - 15.5, dy = y - 25;
        const radius = Math.hypot(dx, dy);
        const dot = radius <= 2.3;
        const arc = dy < -3 && Math.abs(dx) <= -dy * 1.05 && [7, 13, 19].some(r => Math.abs(radius - r) < 1.25);
        if (!dot && !arc) continue;
      } else if (distance > 14) continue;
      const index = (y * size + x) * 4;
      const mint = wifi || x < 16 || distance > 11;
      pixels[index] = mint ? 206 : 38;
      pixels[index + 1] = mint ? 225 : 29;
      pixels[index + 2] = mint ? 176 : 20;
      pixels[index + 3] = 255;
    }
  }
  const icon = nativeImage.createFromBitmap(pixels, { width: size, height: size });
  if (platform.mac) { const small = icon.resize({ width: 18, height: 18 }); small.setTemplateImage(true); return small; }
  return icon;
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  trayMenu = buildMenu([
    { label: t('Показать Still'), id: 'show', click: restoreFromTray },
    { label: t('Свернуть в трей'), id: 'hide', enabled: !hiddenInTray, click: hideToTray },
    { label: platform.mac ? t('Окно без значка в Dock') : t('Окно без кнопки на панели задач'), id: 'taskbarless', type: 'checkbox', checked: taskbarHidden, click: () => setTaskbarHidden(!taskbarHidden) },
    { type: 'separator' },
    { label: t('Новая вкладка инкогнито'), id: 'private', click: () => { restoreFromTray(); createPrivateTab(); focusAddress(); } },
    { label: platform.shortcutLabel + (trayShortcutRegistered ? t(' — скрыть / показать') : t(' занято другим приложением')), enabled: false },
    { type: 'separator' },
    { label: t('Выйти из Still'), id: 'quit', click: () => app.quit() }
  ]);
  tray.setContextMenu(trayMenu);
  tray.setImage(makeTrayIcon(taskbarHidden));
  tray.setToolTip(hiddenInTray ? t('Still — в трее. Нажми, чтобы открыть.') : taskbarHidden ? t('Still — окно без кнопки на панели задач') : t('Still — браузер'));
}

function setTaskbarHidden(enabled) {
  if (!win || win.isDestroyed()) return;
  if (typeof enabled !== 'boolean') throw new Error('Некорректное значение режима панели задач.');
  if (enabled && (!tray || tray.isDestroyed())) throw new Error('Значок в трее недоступен — кнопка окна сохранена.');
  taskbarHidden = enabled;
  applyTaskbarVisibility();
  updateTrayMenu();
  publish();
}

function applyTaskbarVisibility() {
  if (platform.mac) {
    if (taskbarHidden || hiddenInTray) app.dock?.hide();
    else app.dock?.show().catch(error => console.error('Dock: ' + error.message));
  } else win.setSkipTaskbar(taskbarHidden || hiddenInTray);
}

function reapplyTaskbarPreference() {
  if (taskbarHidden || hiddenInTray) {
    setImmediate(() => { if (win && !win.isDestroyed() && (taskbarHidden || hiddenInTray)) applyTaskbarVisibility(); });
  }
}

function hideToTray() {
  if (!win || win.isDestroyed()) return;
  if (!tray || tray.isDestroyed()) throw new Error('Значок в трее недоступен — окно оставлено открытым.');
  hiddenInTray = true;
  applyTaskbarVisibility();
  win.hide();
  updateTrayMenu();
  publish();
}

function restoreFromTray() {
  if (!win || win.isDestroyed()) return;
  hiddenInTray = false;
  if (win.isMinimized()) win.restore();
  win.show();
  applyTaskbarVisibility();
  win.focus();
  pages.get(activeId)?.view.webContents.focus();
  updateTrayMenu();
  publish();
}

function toggleTrayWindow() {
  if (!win || win.isDestroyed()) return;
  if (hiddenInTray || !win.isVisible() || win.isMinimized()) restoreFromTray();
  else hideToTray();
}

function initializeTray() {
  try {
    tray = new Tray(makeTrayIcon());
    tray.on('click', restoreFromTray);
    tray.on('double-click', restoreFromTray);
    trayShortcutRegistered = globalShortcut.register(TRAY_SHORTCUT, toggleTrayWindow);
    updateTrayMenu();
  } catch (error) {
    console.error('Tray initialization: ' + error.message);
    disposeTray();
  }
}

function disposeTray() {
  if (trayShortcutRegistered) globalShortcut.unregister(TRAY_SHORTCUT);
  trayShortcutRegistered = false;
  if (tray && !tray.isDestroyed()) tray.destroy();
  tray = null; trayMenu = null;
}

function openSide(url = 'https://gemini.google.com/') {
  const local = url === 'still://ai/';
  const context = local ? null : pages.get(activeId)?.privateContext || null;
  if (side && side.privateContext !== context) closeSide();
  if (side && Boolean(side.localAI) !== local) closeSide();
  if (!side) {
    side = { view: createView(local ? { preload: path.join(__dirname, 'ai/preload.cjs') } : {}, false, undefined, local ? managementSession : context?.session || browsingSession), url, title: 'Боковая панель', loading: true, enabled: false, applied: null, privateContext: context, localAI: local, management: local };
    if (local) side.view.setBackgroundColor('#00000000');
    bindContents(side, true);
    win.contentView.addChildView(side.view);
  }
  const loadingSide = side;
  loadingSide.view.webContents.loadURL(url).catch(error => {
    if (side === loadingSide) { loadingSide.error = error.message; publish(); }
  });
  layout(); publish();
  ai?.windows.place();
}

function closeSide() {
  if (!side) return;
  const closing = side;
  side = null;
  if (ai?.windows.pip) ai.windows.detach(closing.view); else win.contentView.removeChildView(closing.view);
  const closingContents = closing.view.webContents;
  if (closingContents && !closingContents.isDestroyed()) closingContents.close();
  layout(); publish();
}

function tabForContents(wc) {
  return [...pages.values(), ...(side ? [side] : [])].find(tab => tab.view.webContents?.id === wc.id);
}

function trustedUI(event) {
  return win && ((event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame && event.senderFrame.url === UI_URL) || (treeView && event.sender === treeView.webContents && event.senderFrame === treeView.webContents.mainFrame && event.senderFrame.url === TREE_URL) || popup?.trusted(event));
}

ipcMain.on('still:locale', event => {
  const url = event.senderFrame?.url || '';
  const internal = url.startsWith('still://') || url.startsWith(pathToFileURL(path.join(__dirname, 'ui') + path.sep).href);
  event.returnValue = internal ? browserStore?.settings.language || 'ru' : null;
});
ipcMain.on('still:page-policy', event => {
  const tab = tabForContents(event.sender);
  const topURL = tab?.view.webContents.getURL() || tab?.url || event.senderFrame?.url || '';
  const policy = browserStore ? browserStore.privacyFor(topURL) : {};
  if (tab?.management) for (const key of Object.keys(policy)) policy[key] = key === 'referrer' ? 'full' : false;
  policy.focusProtection = Boolean(tab?.enabled && policy.focusProtection);
  policy.visibilityProtection = Boolean(tab?.enabled && policy.visibilityProtection);
  policy.passkeys = browserStore?.settings.passkeys !== false;
  policy.offerPasswords = Boolean(tab && !tab.privateContext && !tab.management && browserStore?.settings.passwordManager && browserStore?.settings.passwordSavePrompt);
  policy.musicPause = Boolean(music?.locked && musicURL(event.senderFrame?.url || topURL));
  policy.thirdPartyFrame = thirdParty(event.senderFrame?.url || '', topURL);
  event.returnValue = policy;
});
ipcMain.on('still:credential-candidate', (event, input) => { try { offers?.receive(event, input); } catch {} event.returnValue = true; });
ipcMain.on('still:page-pointer', event => { if (tabForContents(event.sender)) popup?.close(); });
ipcMain.on('still:home-search', (event, query) => {
  const tab = tabForContents(event.sender);
  if (tab && event.senderFrame === event.sender.mainFrame && /^still:\/\/(home|private)\/$/.test(event.senderFrame.url)) {
    try { tab.view.webContents.loadURL(normalizeAddress(query, browserStore.settings.searchEngine)).catch(() => {}); } catch {}
  }
});
ipcMain.on('still:policy-applied', (event, result) => {
  const tab = tabForContents(event.sender);
  if (tab) {
    tab.frameReports ??= [];
    tab.frameReports.push({ ...result, url: event.senderFrame?.url });
    if (tab.frameReports.length > 50) tab.frameReports.shift();
  }
  if (tab && event.senderFrame === event.sender.mainFrame) {
    tab.applied = result.ok && Boolean(result.enabled);
    if (!result.ok) tab.error = 'Режим не применён: ' + String(result.error || 'ошибка');
    publish();
  }
});

ipcMain.handle('still:command', async (event, name, payload) => {
  if (!trustedUI(event)) throw new Error('Недоступно');
  const tab = pages.get(activeId);
  const wc = tab?.view.webContents;
  try {
    switch (name) {
      case 'state': return snapshot();
      case 'popup-state': return { visible: popup.visible, mode: popup.mode, ...popup.data };
      case 'popup-close': popup.close(); break;
      case 'address-suggest': {
        if (typeof payload?.query !== 'string' || payload.query.length > 2000) throw new Error('Некорректный запрос');
        const anchor = payload.anchor;
        if (!anchor || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(anchor[key]) && anchor[key] >= 0 && anchor[key] <= 10000)) throw new Error('Некорректное положение подсказок');
        const rows = tab.privateContext ? [] : browserStore.addressSuggestions(payload.query);
        addressSession = { query: payload.query, rows, selected: -1, tabId: activeId, anchor };
        if (rows.length) popup.show('suggestions', { ...addressSession }, anchor); else popup.close();
        return { ok: true, data: rows };
      }
      case 'address-key': await addressKey(payload); break;
      case 'address-choose': { const row = addressSession?.tabId === activeId && addressSession.rows.find(item => item.key === payload); if (row) await navigateAddress(row.url); break; }
      case 'address-close': if (addressSession && payload === true) win.webContents.send('still:address-choice', addressSession.query); popup.close(); addressSession = null; break;
      case 'address-commit': if (addressSession?.tabId === activeId && addressSession.selected >= 0) await addressKey('Enter'); else await navigateAddress(payload); break;
      case 'zoom-menu': popup.show('zoom', { percent: desktop.zoomFor(tab) }, payload); break;
      case 'zoom-change': { const percent = desktop.changeZoom(tab, Math.sign(Number(payload))); if (popup.visible && popup.mode === 'zoom') { popup.data = { percent }; popup.publish(); } break; }
      case 'print-page': await desktop.print(); break;
      case 'save-pdf': await desktop.savePDF(); break;
      case 'prepare-context': await desktop.prepareContext(); openManagement('assistant'); break;
      case 'show-password-offer': { const offer = offers.publicOffer(activeId); if (offer) popup.show('password', { offer }); break; }
      case 'password-offer-action': await offers.respond(payload?.token, payload?.choice); popup.close(); break;
      case 'toggle-tab-tree': toggleTree(); break;
      case 'tree-preview': if (payload === true) { clearTimeout(treeTimer); if (!treeVisible) showTree(true); } else scheduleTreeClose(); break;
      case 'tree-hold': if (payload === true) { clearTimeout(treeTimer); treeTimer = null; } else scheduleTreeClose(); break;
      case 'tree-close': closeTree(); break;
      case 'tree-pin': treePeek = !treePeek; clearTimeout(treeTimer); publish(); break;
      case 'tree-select': if (pages.has(payload)) { attachView(pages.get(payload)); treeView?.webContents.focus(); } break;
      case 'tree-collapse': if (pages.has(payload)) { const item = pages.get(payload); item.collapsed = !item.collapsed; publish(); } break;
      case 'tree-expand-all': for (const item of pages.values()) item.collapsed = false; publish(); break;
      case 'tree-collapse-all': for (const item of pages.values()) item.collapsed = true; publish(); break;
      case 'tree-root': if (pages.has(payload)) { pages.get(payload).parentId = null; publish(); } break;
      case 'tree-new-child': { const parent = pages.get(payload); if (parent) { parent.collapsed = false; createTab(parent.privateContext ? 'still://private/' : 'still://home/', { parentId: parent.id, privateContext: parent.privateContext }); treeView?.webContents.focus(); } break; }
      case 'navigate': await navigateAddress(payload); break;
      case 'settings': openManagement(); break;
      case 'browser-menu': openBrowserMenu(); break;
      case 'new-tab': createTab(); focusAddress(); break;
      case 'new-private-tab': createPrivateTab(); focusAddress(); break;
      case 'toggle-capture': setCaptureProtection(!captureProtected); break;
      case 'hide-to-tray': hideToTray(); break;
      case 'toggle-taskbar': setTaskbarHidden(!taskbarHidden); break;
      case 'select-tab': if (pages.has(payload)) attachView(pages.get(payload)); break;
      case 'close-tab': closeTab(payload); break;
      case 'back': if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); break;
      case 'forward': if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); break;
      case 'reload': wc.reload(); break;
      case 'home': if (tab.management) createTab(); else await wc.loadURL(tab.privateContext ? 'still://private/' : 'still://home/'); break;
      case 'check': if (tab.management) createTab('still://check/'); else await wc.loadURL('still://check/'); break;
      case 'toggle-shield': {
        const { response } = await dialog.showMessageBox(win, {
          type: 'question', title: 'Переключить режим?',
          message: tab.enabled ? 'Передавать фокус и видимость странице?' : 'Скрывать фокус и видимость от страницы?',
          detail: 'Вкладка перезагрузится. Несохранённый ввод может потеряться.',
          buttons: ['Переключить', 'Отмена'], defaultId: 1, cancelId: 1
        });
        if (response === 0) {
          tab.enabled = !tab.enabled; defaultShield = tab.enabled; tab.applied = null;
          wc.setBackgroundThrottling(!tab.enabled);
          publish(); wc.reload();
        }
        break;
      }
      case 'ai-provider': ai.openProvider(payload); break;
      case 'ai-pip': ai.windows.pip ? ai.windows.dock() : ai.windows.open(); break;
      case 'ai-settings': openManagement('ai'); break;
      case 'ai-attach': await ai.request('context', 'text'); break;
      case 'toggle-side': if (ai.windows.pip) ai.windows.dock(); else side ? closeSide() : ai.openProvider(ai.settings.value.provider); break;
      case 'side-navigate': openSide(normalizeAddress(payload)); break;
      case 'close-side': if (ai.windows.pip) ai.windows.dock(); closeSide(); break;
      default: throw new Error('Неизвестная команда');
    }
    return { ok: true };
  } catch (error) { return { ok: false, error: error.message }; }
});

function registerInternalPages(targetSession) {
  targetSession.protocol.handle('still', request => {
    const url = new URL(request.url);
    const routes = {
      'home/': 'start.html', 'private/': 'private-start.html', 'check/': 'check.html', 'frame/': 'frame.html',
      'home/start.css': 'start.css', 'private/start.css': 'start.css',
      'private/pages.css': 'pages.css', 'private/pages.js': 'pages.js',
      'private/private.css': 'private.css',
      'check/frame.html': 'frame.html', 'check/diagnostics.css': 'diagnostics.css',
      'home/pages.css': 'pages.css', 'check/pages.css': 'pages.css', 'frame/pages.css': 'pages.css',
      'home/pages.js': 'pages.js', 'check/pages.js': 'pages.js', 'frame/pages.js': 'pages.js'
    };
    if (['settings', 'history', 'passwords', 'attempts'].includes(url.hostname)) {
      for (const host of ['settings', 'history', 'passwords', 'attempts']) {
        routes[host + '/'] = 'settings.html'; routes[host + '/settings.css'] = 'settings.css'; routes[host + '/settings.js'] = 'settings.js'; routes[host + '/music-ui.js'] = 'music-ui.js';
        routes[host + '/ai-settings.js'] = 'ai/settings.js';
      }
    }
    let name = url.pathname === '/i18n.js' ? 'i18n.js' : routes[url.hostname + url.pathname];
    if (!name && url.hostname === 'ai') { const relative = url.pathname === '/' ? 'chat.html' : decodeURIComponent(url.pathname.slice(1)); const base = path.join(__dirname, 'ui', 'ai'), file = path.resolve(base, relative); if (file.startsWith(base + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile() && /\.(html|css|js|woff2?|ttf)$/.test(file)) name = 'ai/' + relative; }
    if (!name) return new Response('Not found', { status: 404 });
    const extension = path.extname(name);
    const type = extension === '.js' ? 'text/javascript' : extension === '.css' ? 'text/css' : extension === '.woff2' ? 'font/woff2' : extension === '.woff' ? 'font/woff' : extension === '.ttf' ? 'font/ttf' : 'text/html';
    return new Response(fs.readFileSync(path.join(__dirname, 'ui', name)), { headers: {
      'Content-Type': type + '; charset=utf-8',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-src still: http://127.0.0.1:*; connect-src 'none'; object-src 'none'; base-uri 'none';" + (url.hostname === 'check' ? " worker-src blob:;" : '') + (isManagementURL(url.href) || url.hostname === 'ai' ? " frame-ancestors 'none';" : '')
    } });
  });
}

function configureSession(targetSession) {
  targetSession.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'document-preload.cjs') });
  registerInternalPages(targetSession);
  networkPrivacy.install(targetSession);
  targetSession.on('select-webauthn-account', async (_event, details, callback) => {
    let selection = null;
    try {
      if (browserStore.settings.passkeys && win && !win.isDestroyed()) {
        const { response } = await dialog.showMessageBox(win, { type: 'question', message: 'Выбери passkey для ' + details.relyingPartyId, buttons: [...details.accounts.map(item => item.name || item.displayName || 'Ключ'), 'Отмена'], defaultId: details.accounts.length, cancelId: details.accounts.length });
        selection = details.accounts[response]?.credentialId || null;
      }
    } finally { callback(selection); }
  });
  targetSession.setPermissionCheckHandler((_wc, permission) => ['fullscreen', 'clipboard-sanitized-write'].includes(permission));
  targetSession.setPermissionRequestHandler((_wc, permission, callback) => callback(['fullscreen', 'clipboard-sanitized-write'].includes(permission)));
  targetSession.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('downloads'), path.basename(item.getFilename())) });
  });
}

async function start() {
  browserStore = new BrowserStore(PROFILE, safeStorage);
  windowsAuth = createAuthenticator(() => win, systemPreferences);
  desktop = new DesktopFeatures({ store: browserStore, pages, window: () => win, active: () => pages.get(activeId), lastWeb: () => lastWebTab, side: () => side, openSide, publish });
  popup = new PopupView({ window: () => win, scale: uiScale, watchUI: wc => desktop.watchUI(wc), closeTree: () => { if (treeVisible) closeTree(false); }, publish, focusActive: () => pages.get(activeId)?.view.webContents.focus(), addressKey });
  offers = new CredentialOffers({ store: browserStore, pages, tabForContents, active: () => pages.get(activeId), publish: () => { if (popup.visible && popup.mode === 'password' && !offers.publicOffer(activeId)) popup.close(); publish(); }, show: entry => { if (win && !win.isDestroyed() && win.isFocused() && !popup.visible) popup.show('password', { offer: offers.publicOffer(entry.tabId) }); } });
  defaultShield = browserStore.settings.privacy.focusProtection || browserStore.settings.privacy.visibilityProtection;
  networkPrivacy = new NetworkPrivacy(browserStore, id => {
    const tab = [...pages.values(), ...(side ? [side] : [])].find(item => item.view.webContents?.id === id);
    return tab?.view.webContents.getURL() || tab?.url || '';
  });
  browsingSession = session.fromPartition(testing ? 'still-test' : 'persist:still');
  configureSession(browsingSession);
  managementSession = session.fromPartition(testing ? 'still-management-test' : 'persist:still-management');
  configureSession(managementSession);
  music = new MusicFeature({ directory: PROFILE, pages, createTab, attachView, window: () => win, contents: () => [...pages.values(), ...(side ? [side] : [])].map(tab => tab.view.webContents) });
  featureAPI = {
    music,
    desktop,
    platform,
    auth: windowsAuth,
    passwordContext: () => ({ epoch: passwordEpoch, activeId }),
    passwordContextValid: context => Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && (!platform.mac || !app.isHidden()) && context.epoch === passwordEpoch && context.activeId === activeId),
    managementActive: contents => pages.get(activeId)?.management && pages.get(activeId)?.view.webContents === contents,
    store: browserStore, network: networkPrivacy, version: require('../package.json').version,
    window: () => win, pages, lastWebTab: () => lastWebTab, openManagement, createTab, attachView,
    browsingSession: () => browsingSession, normalizeAddress: input => normalizeAddress(input, browserStore.settings.searchEngine),
    trusted: event => event.senderFrame === event.sender.mainFrame && event.sender.session === managementSession && isManagementURL(event.senderFrame.url),
    settingsChanged: (changed = {}) => {
      defaultShield = browserStore.settings.privacy.focusProtection || browserStore.settings.privacy.visibilityProtection;
      for (const tab of pages.values()) if (!tab.management) {
        if ('zoom' in changed || 'siteZoom' in changed) desktop.applyZoom(tab);
        if ('privacy' in changed || 'privacyProfile' in changed) { tab.enabled = defaultShield; tab.applied = null; tab.view.webContents.setBackgroundThrottling(!tab.enabled); }
      }
      if ('language' in changed || 'uiFont' in changed || 'uiScale' in changed) { popup.close(); desktop.refreshAppearance(); layout(); }
      if ('passwordManager' in changed || 'passwordSavePrompt' in changed || 'passwordNeverOrigins' in changed) for (const entry of offers.pending.values()) if (!offers.eligible(pages.get(entry.tabId), entry.origin)) offers.clear(entry.tabId);
      if ('language' in changed) {
        for (const wc of require('electron').webContents.getAllWebContents()) {
          const url = wc.getURL();
          if (url.startsWith('still://') || url.startsWith(pathToFileURL(path.join(__dirname, 'ui') + path.sep).href)) wc.send('still:language', browserStore.settings.language);
        }
        updateTrayMenu();
      }
      publish();
    }
  };
  installManagement(featureAPI, ipcMain);
  ai = new StillAI({ directory: PROFILE, window: () => win, side: () => side, active: () => pages.get(activeId), lastWeb: () => lastWebTab, desktop, openManagement, openSide, createTab, layout, publish, captureBlocked: () => captureProtected, captureProtected: () => captureProtected, trustedManagement: event => featureAPI.trusted(event), managementSession: () => managementSession });
  win = new BrowserWindow({
    width: 1360, height: 900, minWidth: 900, minHeight: 620,
    title: 'Still', backgroundColor: '#111820', show: false,
    webPreferences: { preload: path.join(__dirname, 'ui-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false }
  });
  desktop.watchUI(win.webContents);
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && (input.control || input.meta) && input.key.toLowerCase() === 'p') { event.preventDefault(); runFeature(() => desktop.print()); }
  });
  Menu.setApplicationMenu(platform.mac ? buildMenu([
    { role: 'appMenu', label: 'Still' },
    { label: t('Файл'), submenu: [
      { label: t('Новая вкладка'), accelerator: 'Command+T', click: () => createTab() },
      { label: t('Новое инкогнито'), accelerator: 'Command+Shift+N', click: () => createPrivateTab() },
      { label: t('Настройки'), accelerator: 'Command+,', click: () => openManagement() },
      { label: t('Закрыть вкладку'), accelerator: 'Command+W', click: () => closeTab(activeId) }
    ] },
    { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }
  ]) : null);
  initializeTray();
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('before-input-event', tabShortcut);
  win.on('resize', layout);
  win.on('blur', () => lockPasswordDisplay());
  for (const event of ['hide', 'minimize']) win.on(event, () => lockPasswordDisplay(true));
  powerMonitor.on('lock-screen', () => lockPasswordDisplay(true));
  powerMonitor.on('suspend', () => lockPasswordDisplay(true));
  for (const event of ['show', 'restore', 'focus']) win.on(event, reapplyTaskbarPreference);
  win.on('closed', () => {
    shuttingDown = true;
    windowsAuth.cancel();
    offers.destroy(); popup.destroy();
    ai.dispose().catch(console.error);
    clearTimeout(treeTimer);
    if (treeView && !treeView.webContents.isDestroyed()) treeView.webContents.close();
    for (const tab of [...pages.values(), ...(side ? [side] : [])]) {
      const contents = tab.view.webContents;
      if (contents && !contents.isDestroyed()) contents.close();
    }
    const closingPrivateContext = privateContext;
    pages.clear(); side = null; win = null;
    retirePrivateContext(closingPrivateContext);
  });
  await win.loadURL(UI_URL);
  createTab(browserStore.startupURL());
  win.show();
  if (ai.settings.value.preload && ai.settings.value.model && !testing) ai.request('model-load');
  if (lifecycleTesting) {
    const { ModelManager } = require('./ai/assets.cjs');
    const assets = new ModelManager(process.env.STILL_AI_TEST_ASSETS || path.join(ROOT, 'build-cache', 'ai', 'installed'));
    ai.manager.models = assets.models; ai.manager.ensureRuntime = backend => assets.ensureRuntime(backend); Object.assign(ai.settings.value, { model: assets.models[0]?.id || '', backend: 'auto' });
    await ai.engine.ensure(ai.local.model());
    let splitPID = null, splitBackend = null; if (process.env.STILL_SPLIT_TEST_ASSETS) { ai.split.directory = process.env.STILL_SPLIT_TEST_ASSETS; Object.assign(ai.settings.value, { splitEnabled: true, splitDevice: 'auto' }); await ai.split.ensure(); splitPID = ai.split.child.pid; splitBackend = ai.split.state.device; }
    const output = path.join(ROOT, 'test-results'); fs.mkdirSync(output, { recursive: true }); fs.writeFileSync(path.join(output, 'ai-lifecycle.json'), JSON.stringify({ pid: ai.engine.child.pid, backend: ai.engine.status.backend, splitPID, splitBackend })); win.close(); return;
  }
  if (testing) {
    const api = {
      win, createTab, createPrivateTab, attachView, closeTab, openSide, closeSide, pages, snapshot, browsingSession,
      setCaptureProtection, getActive: () => pages.get(activeId), getSide: () => side,
      hideToTray, restoreFromTray, toggleTrayWindow,
      setTaskbarHidden,
      showTree, closeTree, getTreeView: () => treeView, cycleTab,
      desktop, popup, offers,
      music,
      ai,
      testOutput: platform.mac ? path.join(PROFILE, 'test-results') : path.join(ROOT, 'test-results'),
      getTray: () => tray, getTrayMenu: () => trayMenu,
      isTrayShortcutRegistered: () => globalShortcut.isRegistered(TRAY_SHORTCUT),
      waitPrivateCleanup: () => Promise.all([...privateCleanups])
      , store: browserStore, network: networkPrivacy, openManagement, managementSession, featureAPI
    };
    try {
      await require('../test/integration.cjs').run(api);
      console.log('STILL_INTEGRATION_PASS');
      disposeTray();
      app.exit(0);
    } catch (error) {
      console.error(error.stack);
      disposeTray();
      app.exit(1);
    }
  }
}

app.whenReady().then(start).catch(error => { console.error(error); app.exit(1); });
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (win && !win.isDestroyed()) restoreFromTray(); });
app.on('will-quit', disposeTray);
let aiQuitReady = false;
app.on('before-quit', event => { if (ai && !aiQuitReady) { event.preventDefault(); ai.dispose().finally(() => { aiQuitReady = true; if (lifecycleTesting) console.log('STILL_AI_LIFECYCLE_PASS'); app.quit(); }); } });
