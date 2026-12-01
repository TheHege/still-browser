const fs = require('node:fs');
const path = require('node:path');
const { getDomain } = require('tldts');
const { FiltersEngine, Request } = require('@ghostery/adblocker');
function site(url) { try { const host = new URL(url).hostname; return getDomain(host, { allowPrivateDomains: true }) || host; } catch { return ''; } }
function thirdParty(url, top) { return Boolean(site(url) && site(top) && site(url) !== site(top)); }
const TYPES = { mainFrame: 'main_frame', subFrame: 'sub_frame', xhr: 'xmlhttprequest', image: 'image', script: 'script', stylesheet: 'stylesheet', font: 'font', media: 'media', webSocket: 'websocket' };
class NetworkPrivacy {
  constructor(store, sourceFor) {
    this.store = store; this.sourceFor = sourceFor; this.blocked = 0;
    this.baseFilters = ['easylist.txt', 'easyprivacy.txt'].map(file => fs.readFileSync(path.join(__dirname, 'data', file), 'utf8')).join('\n');
    this.rebuild();
  }
  rebuild() { this.engine = FiltersEngine.parse(this.baseFilters + '\n' + this.store.settings.customFilters, { loadCosmeticFilters: false }); }
  context(details) { const top = details.resourceType === 'mainFrame' ? details.url : this.sourceFor(details.webContentsId) || details.referrer || details.url; return { top, policy: this.store.privacyFor(top) }; }
  install(targetSession) {
    const filter = { urls: ['http://*/*', 'https://*/*'] };
    targetSession.webRequest.onBeforeRequest(filter, (details, callback) => {
      const { top, policy } = this.context(details);
      const blocked = policy.adBlock && details.resourceType !== 'mainFrame' && this.engine.match(Request.fromRawDetails({ url: details.url, sourceUrl: top, type: TYPES[details.resourceType] || 'other' })).match;
      if (blocked) this.blocked++;
      callback({ cancel: Boolean(blocked) });
    });
    targetSession.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
      const { top, policy } = this.context(details);
      const headers = { ...details.requestHeaders };
      const remove = name => { for (const key of Object.keys(headers)) if (key.toLowerCase() === name.toLowerCase()) delete headers[key]; };
      if (policy.dnt) { remove('DNT'); headers.DNT = '1'; }
      if (policy.gpc) { remove('Sec-GPC'); headers['Sec-GPC'] = '1'; }
      if (policy.referrer !== 'full') {
        const key = Object.keys(headers).find(k => k.toLowerCase() === 'referer');
        const original = key && headers[key]; remove('Referer');
        if (policy.referrer === 'origin' && original) { try { headers.Referer = new URL(original).origin + '/'; } catch {} }
      }
      if (policy.thirdPartyCookies && details.resourceType !== 'mainFrame' && thirdParty(details.url, top)) remove('Cookie');
      if (policy.reduceHardware) for (const key of Object.keys(headers)) if (/^sec-ch-ua-(arch|bitness|model|full-version|platform-version)/i.test(key)) delete headers[key];
      callback({ requestHeaders: headers });
    });
    targetSession.webRequest.onHeadersReceived(filter, (details, callback) => {
      const { top, policy } = this.context(details);
      const headers = { ...details.responseHeaders };
      if (policy.thirdPartyCookies && details.resourceType !== 'mainFrame' && thirdParty(details.url, top)) for (const key of Object.keys(headers)) if (/^set-cookie2?$/i.test(key)) delete headers[key];
      callback({ responseHeaders: headers });
    });
  }
}
module.exports = { NetworkPrivacy, thirdParty };
