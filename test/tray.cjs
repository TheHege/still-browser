const assert = require('node:assert/strict');

async function run(api, { until, ready, passed, delay }) {
  assert.equal(api.snapshot().tray.available, true);
  assert.equal(api.getTray().isDestroyed(), false);
  assert.ok(api.getTrayMenu().getMenuItemById('show'));
  assert.ok(api.getTrayMenu().getMenuItemById('quit'));
  assert.equal(api.snapshot().tray.shortcutRegistered, api.isTrayShortcutRegistered());
  passed('Tray icon, recovery menu and OS shortcut registration are available');

  const privateTab = api.createPrivateTab(); await ready(privateTab);
  const context = privateTab.privateContext;
  await context.session.cookies.set({ url: 'https://example.com/', name: 'still_tray_test', value: 'kept' });
  const activeId = api.getActive().id;
  const tabCount = api.pages.size;
  const taskbarReply = await api.win.webContents.executeJavaScript("window.still.command('toggle-taskbar')");
  assert.equal(taskbarReply.ok, true);
  assert.equal(api.win.isVisible(), true);
  assert.equal(api.snapshot().tray.taskbarHidden, true);
  assert.equal(api.snapshot().tray.iconStyle, 'wifi');
  assert.equal(api.getTrayMenu().getMenuItemById('taskbarless').checked, true);
  assert.equal(api.getActive().id, activeId);
  assert.equal(api.pages.size, tabCount);
  passed('Taskbarless mode keeps the browser open with a Wi-Fi-shaped tray icon and checked menu');
  const captureSupported = api.snapshot().captureProtection.supported;
  if (captureSupported) api.setCaptureProtection(true);
  const reply = await api.win.webContents.executeJavaScript("window.still.command('hide-to-tray')");
  assert.equal(reply.ok, true);
  await until(() => !api.win.isVisible(), 'window hidden in tray');
  assert.equal(api.snapshot().tray.hidden, true);
  assert.equal(api.pages.size, tabCount);
  assert.equal(context.retired, false);
  api.getTrayMenu().getMenuItemById('show').click();
  await until(() => api.win.isVisible(), 'tray menu restores window');
  assert.equal(api.snapshot().tray.hidden, false);
  assert.equal(api.snapshot().tray.taskbarHidden, true);
  assert.equal(api.getActive().id, activeId);
  assert.equal((await context.session.cookies.get({ url: 'https://example.com/' }))[0].value, 'kept');
  if (captureSupported) {
    await delay(150);
    assert.equal(require('./privacy.cjs').nativeCaptureAffinity(api.win), 0x11);
    api.setCaptureProtection(false);
  }
  passed('Toolbar hides the window; tray menu restores tabs and the live private session');

  // The exact callback registered with globalShortcut must be reversible.
  api.toggleTrayWindow(); await delay(100);
  assert.equal(api.win.isVisible(), false);
  api.toggleTrayWindow(); await delay(100);
  assert.equal(api.win.isVisible(), true);
  api.getTray().emit('click');
  assert.equal(api.win.isVisible(), true);
  passed('Hide/show shortcut callback and tray click restore the browser reliably');
  assert.equal(api.snapshot().tray.taskbarHidden, true);
  api.win.minimize(); await delay(150);
  api.restoreFromTray(); await delay(150);
  assert.equal(api.win.isVisible(), true);
  assert.equal(api.win.isMinimized(), false);
  assert.equal(api.snapshot().tray.taskbarHidden, true);
  api.getTrayMenu().getMenuItemById('taskbarless').click();
  assert.equal(api.snapshot().tray.taskbarHidden, false);
  assert.equal(api.snapshot().tray.iconStyle, 'still');
  assert.equal(api.win.isVisible(), true);
  passed('Taskbar preference survives hiding and minimizing, and the tray menu can restore normal mode');
  api.closeTab(privateTab.id);
  await api.waitPrivateCleanup();
}

module.exports = { run };
