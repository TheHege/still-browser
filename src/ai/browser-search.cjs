const { BrowserWindow, session } = require('electron');
const { publicURL } = require('./web-search.cjs');
const PROVIDERS = { google: { name: 'Google', host: 'www.google.com', url: 'https://www.google.com/search?q=' }, bing: { name: 'Bing', host: 'www.bing.com', url: 'https://www.bing.com/search?q=' }, duckduckgo: { name: 'DuckDuckGo', host: 'duckduckgo.com', url: 'https://duckduckgo.com/?q=' }, brave: { name: 'Brave', host: 'search.brave.com', url: 'https://search.brave.com/search?q=' } };
function extractResults() {
  const body = document.body?.innerText || '', url = location.href;
  if (/\/sorry\b|\/challenge\b|captcha|anomaly/i.test(location.pathname) || document.querySelector('iframe[src*="recaptcha"],form[action*="sorry"],#captcha') || /unusual traffic from your computer|подозрительный трафик|подтвердите, что вы не робот/i.test(body.slice(0, 4000))) return { challenge: true, results: [] };
  if (location.hostname.startsWith('consent.') || /before you continue to google/i.test(document.title)) return { challenge: true, results: [] };
  const results = [], seen = new Set();
  for (const heading of document.querySelectorAll('h3,h2 a,[data-testid="result-title-a"],a.result__a')) {
    const anchor = heading.closest('a') || heading.querySelector('a'); if (!anchor) continue;
    let href = anchor.href; try { const target = new URL(href, url); if (target.pathname === '/url' && target.searchParams.get('q')) href = target.searchParams.get('q'); else if (target.searchParams.get('uddg')) href = target.searchParams.get('uddg'); const parsed = new URL(href); if (!['http:', 'https:'].includes(parsed.protocol) || (parsed.hostname === location.hostname && !/^\/(goto|url)\b/.test(parsed.pathname))) continue; } catch { continue; }
    const title = (heading.innerText || '').trim(); if (!title || title.length < 3 || seen.has(href)) continue;
    let container = anchor.parentElement; for (let i = 0; i < 4 && container?.parentElement && (container.innerText || '').length < 150; i++) { if (container.parentElement.innerText.length > 4000) break; container = container.parentElement; }
    const snippet = (container?.innerText || title).replace(/\s+/g, ' ').slice(0, 1600);
    seen.add(href); results.push({ title: title.slice(0, 240), url: href, snippet }); if (results.length === 18) break;
  }
  return { results, challenge: false, title: document.title };
}
class BrowserSearch {
  constructor(changed = () => {}) { this.changed = changed; this.windows = new Set(); this.verification = null; this.closed = false; }
  snapshot() { return this.verification ? { provider: this.verification.provider, label: PROVIDERS[this.verification.provider].name, url: this.verification.url } : null; }
  async results(provider, query, signal) {
    const definition = PROVIDERS[provider]; if (!definition) throw new Error('Неизвестный поисковик.'); if (this.closed) throw new Error('Браузер закрывается.'); signal?.throwIfAborted();
    const isolated = session.fromPartition('still-ai-search'); isolated.setPermissionRequestHandler((_wc, _permission, callback) => callback(false)); isolated.setPermissionCheckHandler(() => false);
    // Search pages get no browser/AI bridge, user profile cookies, downloads or local resources.
    if (!this.protectedSession) { this.protectedSession = true; isolated.on('will-download', event => event.preventDefault()); isolated.webRequest.onBeforeRequest((details, callback) => { try { const target = new URL(details.url); if (['data:', 'blob:'].includes(target.protocol)) return callback({}); publicURL(target.href); const allowed = ['google.com', 'gstatic.com', 'googleusercontent.com', 'googleapis.com', 'ggpht.com', 'bing.com', 'bing.net', 'microsoft.com', 'duckduckgo.com', 'duck.com', 'brave.com', 'brave.software', 'arkoselabs.com'].some(domain => target.hostname === domain || target.hostname.endsWith('.' + domain)); callback({ cancel: !allowed }); } catch { callback({ cancel: true }); } }); }
    const window = new BrowserWindow({ show: false, width: 1200, height: 850, title: 'Still — поиск ' + definition.name, webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, webSecurity: true } });
    this.windows.add(window); window.setMenu(null); window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const allowed = href => { try { const url = new URL(href); return ['https:', 'http:'].includes(url.protocol) && (url.hostname === definition.host || (provider === 'google' && ['google.com', 'consent.google.com', 'accounts.google.com'].includes(url.hostname))); } catch { return false; } };
    window.webContents.on('will-navigate', (event, url) => { if (!allowed(url)) event.preventDefault(); }); window.webContents.on('will-redirect', (event, url) => { if (!allowed(url)) event.preventDefault(); });
    window.on('closed', () => { this.windows.delete(window); if (this.verification?.window === window) { this.verification = null; this.changed(); } });
    const abort = () => { if (!window.isDestroyed()) window.destroy(); }; signal?.addEventListener('abort', abort, { once: true });
    let keep = false;
    try {
      const url = definition.url + encodeURIComponent(query);
      try { await window.loadURL(url); } catch (error) { if (signal?.aborted || window.isDestroyed() || !/ERR_ABORTED/.test(error.message) || !allowed(window.webContents.getURL())) throw error; }
      const until = Date.now() + 12000; let parsed;
      do { signal?.throwIfAborted(); if (window.isDestroyed()) throw new DOMException('Поиск остановлен', 'AbortError'); try { parsed = await window.webContents.mainFrame.executeJavaScript('(' + extractResults.toString() + ')()'); } catch (error) { if (!window.webContents.isLoading()) throw error; } if (parsed?.challenge || parsed?.results.length) break; await new Promise(resolve => setTimeout(resolve, 350)); } while (Date.now() < until);
      if (parsed?.challenge) {
        if (this.verification?.window && !this.verification.window.isDestroyed()) this.verification.window.destroy();
        this.verification = { provider, url, window }; keep = true; this.changed(); throw new Error(definition.name + ' требует проверки пользователя. Нажми «Открыть проверку» в панели AI.');
      }
      const results = (parsed?.results || []).filter(result => { try { publicURL(result.url); return true; } catch { return false; } });
      if (!results.length) throw new Error(definition.name + ' не предоставил читаемую выдачу. Попробуй другой поисковик в настройках AI.'); return results;
    } finally { signal?.removeEventListener('abort', abort); if (!keep && !window.isDestroyed()) window.destroy(); }
  }
  openVerification() { if (!this.verification?.window || this.verification.window.isDestroyed()) throw new Error('Сейчас поисковик не запрашивает проверку.'); this.verification.window.show(); this.verification.window.focus(); }
  cancel() { for (const window of this.windows) if (!window.isDestroyed()) window.destroy(); this.windows.clear(); this.verification = null; }
  dispose() { this.closed = true; this.cancel(); }
}
module.exports = { BrowserSearch, PROVIDERS, extractResults };
