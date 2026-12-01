const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFile } = require('node:child_process');
const AVAILABILITY = { 1: 'Windows Hello недоступен на этом устройстве.', 2: 'Настрой PIN или другой способ входа Windows Hello в параметрах Windows.', 3: 'Проверка Windows Hello отключена политикой системы.', 4: 'Windows Hello занят. Повтори попытку.' };
class WindowsAuthenticator {
  constructor(windowProvider, launcher = execFile) { this.windowProvider = windowProvider; this.launcher = launcher; this.pending = null; }
  run(command, reason = '', request = null) {
    if (process.platform !== 'win32') return Promise.reject(new Error('Для доступа к паролю требуется проверка Windows.'));
    const nonce = randomBytes(32).toString('hex');
    const lines = [command, nonce];
    if (command === 'verify') {
      const win = this.windowProvider();
      if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return Promise.reject(new Error('Открой окно Still для подтверждения Windows.'));
      const handle = win.getNativeWindowHandle();
      lines.push((handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())).toString(), String(process.pid), Buffer.from(reason, 'utf8').toString('base64'));
    }
    return new Promise((resolve, reject) => {
      const child = this.launcher(path.join(__dirname, 'native', 'Still.WindowsAuth.exe'), [], { windowsHide: true, timeout: command === 'verify' ? 120000 : 15000, maxBuffer: 4096, encoding: 'utf8' }, (error, stdout) => {
        let reply; try { reply = JSON.parse(stdout); } catch {}
        if (error || reply?.nonce !== nonce || !Number.isInteger(reply.code)) { reject(new Error('Не удалось выполнить системную проверку Windows. Доступ к паролю закрыт.', { cause: { status: reply?.status, code: reply?.code, failure: error?.code } })); return; }
        resolve(reply);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(lines.join('\n') + '\n');
      if (request) request.child = child;
    });
  }
  async status() {
    try { const result = await this.run('check'); return { available: result.status === 'availability' && result.code === 0, detail: AVAILABILITY[result.code] || (result.code === 0 ? 'Windows Hello доступен.' : 'Проверка Windows недоступна.') }; }
    catch (error) { return { available: false, detail: error.message }; }
  }
  async verify(reason) {
    if (this.pending) throw new Error('Заверши текущую проверку Windows.');
    const request = { child: null, cancelled: false }; this.pending = request;
    try {
      const result = await this.run('verify', reason, request);
      if (request.cancelled || result.status !== 'verified' || result.code !== 0) throw new Error(result.status === 'unavailable' ? AVAILABILITY[result.code] || 'Windows Hello недоступен.' : 'Проверка Windows не подтверждена. Пароль остаётся скрытым.');
      const win = this.windowProvider(); if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) win.focus();
      return true;
    } finally { if (this.pending === request) this.pending = null; }
  }
  cancel() { if (this.pending) { this.pending.cancelled = true; this.pending.child?.kill(); } }
}
module.exports = { WindowsAuthenticator };
