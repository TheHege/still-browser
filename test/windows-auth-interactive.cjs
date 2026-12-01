// Explicit manual smoke test. No saved credential or real browser profile is used.
const { app, BrowserWindow } = require('electron');
const { WindowsAuthenticator } = require('../src/windows-auth.cjs');
const path = require('node:path');
const fs = require('node:fs');
const smokeProfile = path.join(__dirname, '..', 'test-profile', 'windows-auth-smoke');
fs.mkdirSync(smokeProfile, { recursive: true }); app.setPath('userData', smokeProfile); app.setPath('sessionData', smokeProfile);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 640, height: 330, title: 'Still — проверка Windows Hello', webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<meta charset="utf-8"><body style="font:16px Segoe UI;padding:30px;color:#254936;background:#f3f7f4"><h2>Проверка Windows Hello для Still</h2><p>Это тест системного подтверждения. Сохранённые пароли не используются.</p><p>Подтверди запрос в окне Windows или нажми «Отмена».</p>'));
  const auth = new WindowsAuthenticator(() => win);
  win.on('closed', () => auth.cancel());
  try { await auth.verify('Still: тест системного подтверждения. Пароли не используются.'); console.log('WINDOWS_HELLO_VERIFIED'); }
  catch (error) { console.log('WINDOWS_HELLO_NOT_VERIFIED: ' + error.message); console.log(JSON.stringify(error.cause || {})); }
  finally { app.quit(); }
});
