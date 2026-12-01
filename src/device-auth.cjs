const { WindowsAuthenticator } = require('./windows-auth.cjs');
class MacAuthenticator {
  constructor(windowProvider, preferences) { this.windowProvider = windowProvider; this.preferences = preferences; this.pending = null; }
  async status() {
    if (typeof this.preferences?.promptTouchID !== 'function') return { available: false, detail: 'Системная проверка macOS недоступна. Доступ к паролю закрыт.' };
    let touchID = false; try { touchID = this.preferences.canPromptTouchID(); } catch {}
    return { available: true, detail: touchID ? 'Touch ID доступен. Подтверждение выполняется в системном окне macOS.' : 'Для подтверждения используется системный запрос macOS. Touch ID не обнаружен; доступность пароля учётной записи проверяется при запросе.' };
  }
  async verify(reason) {
    if (this.pending) throw new Error('Заверши текущую системную проверку.');
    const win = this.windowProvider();
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) throw new Error('Открой окно Still для системного подтверждения.');
    if (typeof this.preferences?.promptTouchID !== 'function') throw new Error('Системная проверка macOS недоступна. Доступ к паролю закрыт.');
    const request = { cancelled: false }; this.pending = request;
    try {
      // Electron 45 uses a fresh LAContext and SecAccessControlUserPresence here.
      // Do not gate on canPromptTouchID(): it only reports the biometric sensor,
      // while UserPresence permits the system's local-account-password fallback.
      await this.preferences.promptTouchID(reason);
      if (request.cancelled || win.isDestroyed() || !win.isVisible() || win.isMinimized()) throw new Error('Запрос отменён. Пароль остаётся скрытым.');
      win.focus(); return true;
    } catch { throw new Error('Системная проверка macOS не подтверждена. Пароль остаётся скрытым.'); }
    finally { if (this.pending === request) this.pending = null; }
  }
  cancel() { if (this.pending) this.pending.cancelled = true; }
}
function createAuthenticator(windowProvider, preferences, platform = process.platform) {
  if (platform === 'darwin') return new MacAuthenticator(windowProvider, preferences);
  if (platform === 'win32') return new WindowsAuthenticator(windowProvider);
  return { status: async () => ({ available: false, detail: 'Системная проверка этой платформы не поддерживается.' }), verify: async () => { throw new Error('Системная проверка недоступна. Доступ к паролю закрыт.'); }, cancel() {} };
}
module.exports = { createAuthenticator, MacAuthenticator };
