const { WebContentsView } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const URL = pathToFileURL(path.join(__dirname, 'ui', 'popover.html')).href;
class PopupView {
  constructor(api) { this.api = api; this.view = null; this.visible = false; this.mode = ''; this.data = {}; this.anchor = null; }
  trusted(event) { return this.view && event.sender === this.view.webContents && event.senderFrame === event.sender.mainFrame && event.senderFrame.url === URL; }
  show(mode, data, anchor) {
    if (!this.view) {
      this.view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'ui-preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true } });
      this.view.setBackgroundColor('#00000000'); this.api.window().contentView.addChildView(this.view);
      const wc = this.view.webContents;
      wc.on('will-navigate', event => event.preventDefault()); wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      wc.on('did-finish-load', () => this.publish());
      wc.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return;
        if (input.key === 'Escape') { event.preventDefault(); this.close(); }
        else if (this.mode === 'suggestions' && ['ArrowDown', 'ArrowUp', 'Enter'].includes(input.key)) { event.preventDefault(); this.api.addressKey(input.key); }
      });
      this.api.watchUI(wc); wc.loadURL(URL).catch(error => { console.error(error.message); this.close(); });
    }
    this.api.closeTree(); this.mode = mode; this.data = data; this.anchor = anchor; this.visible = true;
    this.view.setVisible(true); this.layout(); this.publish(); this.api.publish();
  }
  layout() {
    if (!this.visible || !this.view) return;
    const win = this.api.window(), [width, height] = win.getContentSize(), scale = this.api.scale();
    const desired = this.mode === 'suggestions' ? [Math.max(320, this.anchor?.width || 620), Math.max(64, (this.data.rows?.length || 1) * 47 + 22)] : this.mode === 'password' ? [410, 215] : [310, 146];
    const w = Math.min(width - 20, Math.round(desired[0] * scale));
    const x = Math.max(10, Math.min(width - w - 10, Math.round((this.anchor?.x ?? ((width - w - 18) / scale)) * scale)));
    const y = Math.max(30, Math.min(height - 80, Math.round((this.anchor ? this.anchor.y + this.anchor.height + 3 : 116) * scale)));
    this.view.setBounds({ x, y, width: w, height: Math.min(Math.round(desired[1] * scale), height - y - Math.round(32 * scale)) });
    win.contentView.removeChildView(this.view); win.contentView.addChildView(this.view);
  }
  publish() { if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.send('still:popover', { visible: this.visible, mode: this.mode, ...this.data }); }
  close() {
    if (!this.visible) return;
    const focused = this.view?.webContents.isFocused(); this.visible = false; this.view?.setVisible(false);
    if (focused) this.api.focusActive(); this.api.publish();
  }
  destroy() { if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.close(); }
}
module.exports = { PopupView };
