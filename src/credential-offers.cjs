const { randomUUID } = require('node:crypto');
class CredentialOffers {
  constructor(api) { this.api = api; this.pending = new Map(); }
  eligible(tab, origin) { const s = this.api.store.settings; return Boolean(tab && !tab.privateContext && !tab.management && s.passwordManager && s.passwordSavePrompt && !s.passwordNeverOrigins.includes(origin)); }
  receive(event, input) {
    const tab = this.api.tabForContents(event.sender);
    if (!tab || event.senderFrame !== event.sender.mainFrame || typeof input?.password !== 'string' || !input.password || input.password.length > 10000 || typeof input.username !== 'string' || input.username.length > 1000) return;
    let origin; try { origin = new URL(event.senderFrame.url).origin; if (origin !== input.origin || !/^https?:\/\//.test(origin)) return; } catch { return; }
    if (!this.eligible(tab, origin)) return;
    this.clear(tab.id);
    const entry = { token: randomUUID(), origin, username: input.username, password: input.password, offeredAt: Date.now(), tabId: tab.id };
    entry.expiry = setTimeout(() => this.clear(tab.id), 90000); entry.expiry.unref();
    entry.offerTimer = setTimeout(() => { if (this.pending.get(tab.id) === entry && this.api.active()?.id === tab.id) this.api.show(entry); }, 900); entry.offerTimer.unref();
    this.pending.set(tab.id, entry); this.api.publish();
  }
  publicOffer(tabId) { const item = this.pending.get(tabId); return item && this.eligible(this.api.pages.get(tabId), item.origin) ? { token: item.token, origin: item.origin, username: item.username, tabId: item.tabId } : null; }
  clear(tabId) { const item = this.pending.get(tabId); if (item) { clearTimeout(item.expiry); clearTimeout(item.offerTimer); item.password = ''; this.pending.delete(tabId); this.api.publish(); } }
  async respond(token, choice) {
    const item = [...this.pending.values()].find(entry => entry.token === token);
    if (!item || this.api.active()?.id !== item.tabId || !this.eligible(this.api.pages.get(item.tabId), item.origin)) throw new Error('Предложение сохранения больше недоступно.');
    if (choice === 'save') await this.api.store.savePassword({ origin: item.origin, username: item.username, password: item.password });
    else if (choice === 'never') this.api.store.updateSettings({ passwordNeverOrigins: [...this.api.store.settings.passwordNeverOrigins, item.origin] });
    else if (choice !== 'dismiss') throw new Error('Неизвестное действие');
    this.clear(item.tabId); return true;
  }
  destroy() { for (const id of [...this.pending.keys()]) this.clear(id); }
}
module.exports = { CredentialOffers };
