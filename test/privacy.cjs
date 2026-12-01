const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function nativeCaptureAffinity(win) {
  const handle = win.getNativeWindowHandle();
  const hwnd = handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE());
  const declaration = 'using System; using System.Runtime.InteropServices; public static class StillCaptureCheck { [DllImport("user32.dll", SetLastError=true)] public static extern bool GetWindowDisplayAffinity(IntPtr hWnd, out uint affinity); }';
  const script = `Add-Type -TypeDefinition '${declaration}'; [uint32]$stillAffinity = 0; if (-not [StillCaptureCheck]::GetWindowDisplayAffinity([IntPtr]::new([Int64]${hwnd}), [ref]$stillAffinity)) { throw 'GetWindowDisplayAffinity failed' }; [Console]::Write($stillAffinity)`;
  const result = spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return Number(result.stdout.trim());
}

async function run(api, baseURL, regularTab, helpers) {
  const { ready, until, read, passed, delay } = helpers;
  const testURL = baseURL + '/frame';
  await api.browsingSession.cookies.set({ url: baseURL, name: 'still_regular_test', value: 'ordinary' });

  const first = api.createPrivateTab(testURL);
  await ready(first);
  const context = first.privateContext;
  assert.ok(context);
  assert.equal(context.session.isPersistent(), false);
  assert.equal(context.session.storagePath, null);
  assert.notEqual(context.session, api.browsingSession);
  assert.equal((await context.session.cookies.get({ url: baseURL })).some(cookie => cookie.name === 'still_regular_test'), false);
  assert.equal((await read(first)).node, 'undefined');
  passed('Incognito uses a memory-only session with no ordinary cookies or Node access');

  await context.session.cookies.set({ url: baseURL, name: 'still_private_test', value: 'temporary' });
  await first.view.webContents.executeJavaScript("localStorage.setItem('still_private_test', 'temporary')");
  const second = api.createPrivateTab(testURL);
  await ready(second);
  assert.equal(second.privateContext, context);
  assert.equal(await second.view.webContents.executeJavaScript("localStorage.getItem('still_private_test')"), 'temporary');
  assert.equal((await api.browsingSession.cookies.get({ url: baseURL })).some(cookie => cookie.name === 'still_private_test'), false);
  assert.equal(await regularTab.view.webContents.executeJavaScript("localStorage.getItem('still_private_test')"), null);
  passed('Private tabs share temporary site storage without leaking it into ordinary tabs');

  const sizeBefore = api.pages.size;
  await first.view.webContents.executeJavaScript(`window.open(${JSON.stringify(testURL)}, '_blank'); undefined`, true);
  await until(() => api.pages.size === sizeBefore + 1, 'private popup creates managed tab');
  const popup = api.getActive(); await ready(popup);
  assert.equal(popup.privateContext, context);
  assert.equal(popup.view.webContents.session, context.session);
  api.openSide(testURL);
  assert.equal(api.getSide().view.webContents.session, context.session);
  api.attachView(regularTab);
  assert.equal(api.getSide(), null);
  api.attachView(first);
  api.openSide(testURL);
  passed('Private popups and sidebar inherit the temporary session; context switching closes the sidebar');

  api.closeTab(first.id);
  assert.equal(context.retired, false);
  api.closeTab(second.id);
  assert.equal(context.retired, false);
  api.closeTab(popup.id);
  assert.equal(context.retired, true);
  assert.equal(api.getSide(), null);
  await api.waitPrivateCleanup();
  assert.equal((await context.session.cookies.get({ url: baseURL })).length, 0);
  const fresh = api.createPrivateTab(testURL); await ready(fresh);
  assert.notEqual(fresh.privateContext, context);
  assert.equal(await fresh.view.webContents.executeJavaScript("localStorage.getItem('still_private_test')"), null);
  assert.equal((await fresh.privateContext.session.cookies.get({ url: baseURL })).length, 0);
  assert.ok((await api.browsingSession.cookies.get({ url: baseURL })).some(cookie => cookie.name === 'still_regular_test'));
  api.closeTab(fresh.id); await api.waitPrivateCleanup();
  await api.browsingSession.cookies.remove(baseURL, 'still_regular_test');
  passed('Closing the final private tab clears its cookies and a new private session starts empty');

  const uiReply = await api.win.webContents.executeJavaScript("window.still.command('new-private-tab')");
  assert.equal(uiReply.ok, true);
  const uiPrivate = api.getActive(); await ready(uiPrivate);
  assert.equal(uiPrivate.view.webContents.getURL(), 'still://private/');
  assert.equal(api.snapshot().tabs.find(tab => tab.id === uiPrivate.id).private, true);
  await until(() => api.win.webContents.executeJavaScript("!document.getElementById('private-status').hidden"), 'incognito indicator rendered');
  assert.equal(await uiPrivate.view.webContents.executeJavaScript("getComputedStyle(document.body).backgroundColor"), 'rgb(243, 239, 247)');
  passed('Incognito command opens the private landing page and shows an explicit mode indicator');
  try {
    const fs = require('node:fs');
    const path = require('node:path');
    const out = api.testOutput || path.resolve(__dirname, '..', 'test-results');
    fs.writeFileSync(path.join(out, 'incognito.png'), (await uiPrivate.view.webContents.capturePage()).toPNG());
  } catch (error) { console.warn('Incognito preview screenshot: ' + error.message); }
  api.closeTab(uiPrivate.id); await api.waitPrivateCleanup();

  if (api.snapshot().captureProtection.supported) {
    assert.equal(nativeCaptureAffinity(api.win), 0);
    const reply = await api.win.webContents.executeJavaScript("window.still.command('toggle-capture')");
    assert.equal(reply.ok, true);
    try {
      assert.equal(api.win.isContentProtected(), true);
      assert.equal(api.snapshot().captureProtection.enabled, true);
      await delay(300);
      assert.equal(nativeCaptureAffinity(api.win), 0x11);
      await until(() => api.win.webContents.executeJavaScript("document.getElementById('toggle-capture').getAttribute('aria-pressed') === 'true'"), 'capture mode rendered');
    } finally { api.setCaptureProtection(false); }
    await delay(200);
    assert.equal(nativeCaptureAffinity(api.win), 0);
    passed('Capture exclusion toggles the native Windows WDA_EXCLUDEFROMCAPTURE flag and restores it');
  }

  for (const width of [900, 1360]) {
    api.win.setContentSize(width, 830);
    await until(async () => Math.abs(await api.win.webContents.executeJavaScript('innerWidth') - width) <= 1, 'window renderer acknowledges resize to ' + width);
    const bounds = await api.win.webContents.executeJavaScript(`(() => {
      const ids = ['new-tab', 'new-private-tab', 'toggle-capture', 'hide-to-tray', 'toggle-taskbar', 'toggle-tab-tree', 'address-form', 'shield', 'check', 'toggle-side'];
      return { width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
        controls: ids.map(id => { const r = document.getElementById(id).getBoundingClientRect(); return { id, x: r.x, right: r.right, bottom: r.bottom, width: r.width }; }) };
    })()`);
    assert.ok(Math.abs(bounds.width - width) <= 1, 'DPI rounding must be at most one CSS pixel: expected ' + width + ', got ' + bounds.width);
    assert.ok(bounds.scrollWidth <= bounds.width);
    for (const control of bounds.controls) {
      assert.ok(control.x >= 0 && control.right <= bounds.width + 1 && control.bottom <= 112 && control.width >= 25, JSON.stringify(control));
    }
  }
  passed('New mode controls stay inside the toolbar at compact and standard window widths');
}

module.exports = { run, nativeCaptureAffinity };
