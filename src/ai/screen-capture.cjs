const { BrowserWindow, desktopCapturer, screen, globalShortcut, ipcMain, systemPreferences } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const CAPTURE_URL = pathToFileURL(path.join(__dirname, '../ui/ai/capture.html')).href;
function cropRectangle(rectangle, size) {
  const r = Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, Number(rectangle?.[key])]));
  if (!Object.values(r).every(Number.isFinite) || r.x < 0 || r.y < 0 || r.width <= 0 || r.height <= 0 || r.x + r.width > 1.000001 || r.y + r.height > 1.000001) throw new Error('Выдели область внутри экрана.');
  const result = { x: Math.round(r.x * size.width), y: Math.round(r.y * size.height), width: Math.round(r.width * size.width), height: Math.round(r.height * size.height) };
  result.width = Math.min(result.width, size.width - result.x); result.height = Math.min(result.height, size.height - result.y);
  if (result.width < 4 || result.height < 4) throw new Error('Область слишком маленькая.'); return result;
}
class ScreenCapture {
  constructor({ images, attach, notify, error, blocked, enabled = true }) {
    Object.assign(this, { images, attach, notify, error, blocked }); this.overlay = null; this.busy = false; this.shortcut = 'CommandOrControl+Alt+A';
    this.configure(enabled);
    ipcMain.handle('still:screen-capture', async (event, action, payload) => {
      if (!this.overlay || event.sender !== this.overlay.webContents || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== CAPTURE_URL) return { ok: false, error: 'Недоступно.' };
      try {
        if (action === 'state') return { ok: true, data: { image: this.image.toDataURL() } };
        if (action === 'cancel') { this.close(); return { ok: true }; }
        if (action !== 'select') throw new Error('Неизвестная команда снимка.');
        const image = this.image.crop(cropRectangle(payload, this.image.getSize()));
        const bitmap = image.toBitmap(); let visible = false; for (let i = 0; i < bitmap.length; i += 128) if (bitmap[i] || bitmap[i + 1] || bitmap[i + 2]) { visible = true; break; }
        if (!visible) throw new Error('Получена пустая или защищённая область. Снимок не прикреплён.');
        await this.attachImage(image, 'Область рабочего стола'); this.close(); return { ok: true };
      } catch (error) { return { ok: false, error: error.message }; }
    });
  }
  configure(enabled) { if (this.registered) globalShortcut.unregister(this.shortcut); this.registered = enabled ? globalShortcut.register(this.shortcut, () => this.quick().catch(error => this.error(error.message))) : false; this.enabled = enabled; }
  snapshot() { return { busy: this.busy, shortcutRegistered: this.registered, shortcut: 'Ctrl+Alt+A' }; }
  async attachImage(image, name) { const item = await this.images.add(image.toPNG(), name); try { this.attach(item); } catch (error) { await fs.promises.rm(this.images.file(item.id), { force: true }); this.images.items.delete(item.id); throw error; } }
  async frame() {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()), { width, height } = display.bounds;
    const scale = Math.min(display.scaleFactor || 1, Math.sqrt(40000000 / (width * height)));
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) }, fetchWindowIcons: false });
    const source = sources.find(source => source.display_id === String(display.id)) || (sources.length === 1 ? sources[0] : null);
    if (!source || source.thumbnail.isEmpty()) throw new Error('Рабочий стол недоступен для захвата. Проверь системное разрешение.');
    return { display, image: source.thumbnail };
  }
  quick() { return this.start(true); }
  async start(quick = false) {
    if (this.busy) { this.overlay?.focus(); return; }
    if (this.blocked()) throw new Error('Во вкладке инкогнито захват для AI отключён.');
    if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') throw new Error('Разреши запись экрана для Still в настройках приватности macOS.');
    this.busy = true; this.notify();
    try {
      const { display, image } = await this.frame(); if (this.disposed) return;
      if (quick) {
        if (this.blocked()) throw new Error('Во вкладке инкогнито захват для AI отключён.');
        const bitmap = image.toBitmap(); let visible = false; for (let i = 0; i < bitmap.length; i += 128) if (bitmap[i] || bitmap[i + 1] || bitmap[i + 2]) { visible = true; break; }
        if (!visible) throw new Error('Получен пустой или защищённый кадр. Снимок не прикреплён.');
        await this.attachImage(image, 'Снимок экрана'); this.close(); return;
      }
      this.image = image;
      this.overlay = new BrowserWindow({ ...display.bounds, frame: false, resizable: false, movable: false, alwaysOnTop: true, skipTaskbar: true, show: false, backgroundColor: '#182028', title: 'Still — выбор области', webPreferences: { preload: path.join(__dirname, 'capture-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'still-screen-picker' } });
      const window = this.overlay; window.setContentProtection(true); window.setAlwaysOnTop(true, 'screen-saver'); window.setMenu(null);
      window.webContents.on('will-navigate', event => event.preventDefault()); window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.on('closed', () => { if (this.overlay === window) { this.overlay = null; this.image = null; this.busy = false; this.notify(); } });
      await window.loadURL(CAPTURE_URL); if (!window.isDestroyed()) { window.show(); window.focus(); }
    } catch (error) { this.close(); throw error; }
  }
  close() { const window = this.overlay; this.overlay = null; this.image = null; this.busy = false; if (window && !window.isDestroyed()) window.destroy(); this.notify(); }
  dispose() { this.disposed = true; if (this.registered) globalShortcut.unregister(this.shortcut); this.close(); ipcMain.removeHandler('still:screen-capture'); }
}
module.exports = { ScreenCapture, cropRectangle, CAPTURE_URL };
