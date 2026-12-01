const { BrowserWindow, screen } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const PIP_URL = pathToFileURL(path.join(__dirname, '../ui/ai/pip.html')).href;
class AIWindows {
  constructor(api, settings, notify) { this.api = api; this.settings = settings; this.notify = notify; this.pip = null; this.disposing = false; }
  isToolbar(event) { return this.pip && event.sender === this.pip.webContents && event.senderFrame === event.sender.mainFrame && event.senderFrame.url === PIP_URL; }
  detach(view) { for (const window of [this.api.window(), this.pip]) if (window && !window.isDestroyed() && window.contentView.children.includes(view)) window.contentView.removeChildView(view); }
  place() {
    const side = this.api.side(); if (!side || !this.pip) return;
    this.detach(side.view); this.pip.contentView.addChildView(side.view); this.layout();
  }
  layout() { if (!this.pip || this.pip.isDestroyed()) return; const side = this.api.side(); if (!side) return; const [width, height] = this.pip.getContentSize(), p = this.settings.value.pip, textOnly = this.settings.value.provider === 'local' && p.mode === 'text', header = p.title && !textOnly ? 46 : 0; side.view.setBounds({ x: 0, y: header, width, height: Math.max(1, height - header) }); }
  open() {
    if (this.pip) { this.pip.show(); this.pip.focus(); return; }
    if (!this.api.side()) this.api.openProvider(this.settings.value.provider);
    const p = this.settings.value.pip;
    let bounds = { width: Math.round(p.width), height: Math.round(p.height) };
    if (Number.isFinite(p.x) && Number.isFinite(p.y) && screen.getAllDisplays().some(display => p.x + p.width > display.workArea.x + 80 && p.x < display.workArea.x + display.workArea.width - 80 && p.y + 40 > display.workArea.y && p.y < display.workArea.y + display.workArea.height - 40)) Object.assign(bounds, { x: Math.round(p.x), y: Math.round(p.y) });
    this.pip = new BrowserWindow({ ...bounds, minWidth: 280, minHeight: 160, frame: false, transparent: true, backgroundColor: '#00000000', title: 'Still AI', alwaysOnTop: p.alwaysOnTop, resizable: true, minimizable: true, maximizable: true, skipTaskbar: false, show: false, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    const window = this.pip; window.setContentProtection(this.api.captureProtected());
    window.webContents.on('will-navigate', event => event.preventDefault()); window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const save = () => { if (window.isDestroyed() || window.isMinimized() || window.isMaximized()) return; clearTimeout(this.boundsTimer); this.boundsTimer = setTimeout(() => { if (!window.isDestroyed()) this.settings.update({ pip: window.getBounds() }); }, 250); };
    window.on('move', save); window.on('resize', () => { this.layout(); save(); });
    window.on('close', event => { if (!this.disposing) { event.preventDefault(); this.dock(); } });
    window.webContents.on('did-finish-load', this.notify);
    window.loadURL(PIP_URL).then(() => { if (!window.isDestroyed()) { this.apply(); window.show(); this.notify(); } });
    this.place(); this.api.layout(); this.notify();
  }
  dock() { const window = this.pip; if (!window) return; const side = this.api.side(); if (side) { this.detach(side.view); this.api.window().contentView.addChildView(side.view); } this.pip = null; window.removeAllListeners('close'); window.destroy(); this.api.layout(); this.notify(); }
  apply() { if (!this.pip || this.pip.isDestroyed()) return; const p = this.settings.value.pip; this.pip.setAlwaysOnTop(p.alwaysOnTop); this.pip.setOpacity(p.opacity); this.pip.setContentProtection(this.api.captureProtected()); this.layout(); this.api.layout(); this.notify(); }
  action(action) { if (action === 'pip-open') return this.open(); if (action === 'pip-dock') return this.dock(); if (!this.pip) throw new Error('PiP не открыт.'); if (action === 'pip-minimize') this.pip.minimize(); else if (action === 'pip-maximize') this.pip.isMaximized() ? this.pip.unmaximize() : this.pip.maximize(); }
  dispose() { this.disposing = true; clearTimeout(this.boundsTimer); if (this.pip && !this.pip.isDestroyed()) { this.detach(this.api.side()?.view); this.pip.destroy(); } this.pip = null; }
}
module.exports = { AIWindows, PIP_URL };
