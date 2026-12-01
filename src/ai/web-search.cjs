const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns/promises');
const ipaddr = require('ipaddr.js');
const { parseHTML, DOMParser } = require('linkedom');
const { retrieve } = require('./retrieval.cjs');
const { tokens } = require('./retrieval.cjs');
const { getDomain } = require('tldts');
function publicAddress(address) {
  try { let ip = ipaddr.parse(address); if (ip.kind() === 'ipv6' && ip.isIPv4MappedAddress()) ip = ip.toIPv4Address(); return ip.range() === 'unicast'; } catch { return false; }
}
function publicURL(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || (url.port && !['80', '443'].includes(url.port))) throw new Error('Разрешены только публичные HTTP/HTTPS страницы.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host.includes('.') && !host.includes(':') || /(^|\.)(localhost|local|internal|onion)$/.test(host) || (ipaddr.isValid(host) && !publicAddress(host))) throw new Error('Локальные и внутренние адреса недоступны интернет-поиску.');
  return url;
}
// Resolve once and pin the connection to a checked public IP, including every redirect.
async function fetchPublic(value, { signal, limit = 1800000, redirects = 4 } = {}) {
  signal?.throwIfAborted(); const url = publicURL(value), host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = ipaddr.isValid(host) ? [{ address: host, family: ipaddr.parse(host).kind() === 'ipv6' ? 6 : 4 }] : await dns.lookup(host, { all: true });
  signal?.throwIfAborted(); if (!addresses.length || addresses.some(item => !publicAddress(item.address))) throw new Error('Сайт указывает на внутреннюю сеть; загрузка отклонена.');
  const address = addresses.find(item => item.family === 4) || addresses[0];
  return new Promise((resolve, reject) => {
    const lookup = (_host, options, callback) => options.all ? callback(null, [address]) : callback(null, address.address, address.family);
    const request = (url.protocol === 'https:' ? https : http).get(url, { signal, lookup, agent: false, headers: { 'User-Agent': 'StillBrowser/0.9 (personal information search)', Accept: 'text/html,application/rss+xml,application/xml,text/plain', 'Accept-Encoding': 'identity' } }, response => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        response.resume(); if (!redirects || !response.headers.location) return reject(new Error('Слишком много переадресаций.'));
        fetchPublic(new URL(response.headers.location, url).href, { signal, limit, redirects: redirects - 1 }).then(resolve, reject); return;
      }
      if (response.statusCode !== 200) { response.resume(); return reject(new Error('Сайт вернул HTTP ' + response.statusCode + '.')); }
      if (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') { response.resume(); return reject(new Error('Сжатый ответ сайта не поддерживается.')); }
      const type = response.headers['content-type'] || ''; if (!/^(text\/|application\/(xml|rss\+xml|xhtml\+xml))/i.test(type)) { response.resume(); return reject(new Error('Результат не является текстовой страницей.')); }
      let size = 0; const parts = [];
      response.on('data', bytes => { if ((size += bytes.length) > limit) { request.destroy(new Error('Страница слишком большая.')); } else parts.push(bytes); });
      response.on('end', () => { try { const charset = type.match(/charset\s*=\s*["']?([^\s;"']+)/i)?.[1] || 'utf-8'; resolve({ url: url.href, text: new TextDecoder(charset).decode(Buffer.concat(parts)) }); } catch (error) { reject(error); } });
      response.on('error', reject);
    }); request.on('error', reject); request.setTimeout(12000, () => request.destroy(new Error('Сайт не ответил за 12 секунд.')));
  });
}
function searchResults(xml) {
  const document = new DOMParser().parseFromString(xml, 'text/xml'), results = [];
  for (const item of document.querySelectorAll('item')) {
    const url = item.querySelector('link')?.textContent?.trim(); if (!url) continue;
    try { publicURL(url); } catch { continue; }
    if (results.some(result => result.url === url)) continue;
    const description = parseHTML('<div>' + (item.querySelector('description')?.textContent || '') + '</div>').document.querySelector('div')?.textContent || '';
    results.push({ title: (item.querySelector('title')?.textContent || url).slice(0, 200), url, snippet: description.slice(0, 1200) });
    if (results.length === 20) break;
  }
  return results;
}
function relevantResults(results, question) {
  const generic = new Set('три два еще тип типа какой какие сколько скажи скажешь просто вообще пожалуйста вопрос many does have please tell about explain'.split(' '));
  let terms = [...new Set(tokens(question))].filter(term => !generic.has(term)); if (!terms.length) terms = [...new Set(tokens(question))];
  const ranked = results.map((result, index) => { const content = new Set(tokens(result.title + ' ' + result.snippet)); const hits = terms.filter(term => content.has(term)).length; return { ...result, hits, index }; }).filter(result => !terms.length || result.hits >= (terms.length >= 3 ? 2 : 1)).sort((a, b) => b.hits - a.hits || a.index - b.index);
  const selected = [], counts = new Map();
  for (const item of ranked) { const url = new URL(item.url), domain = /(^|\.)google\.com$/.test(url.hostname) && /^\/(goto|url)\b/.test(url.pathname) ? item.url : getDomain(url.hostname) || url.hostname; const count = counts.get(domain) || 0; if (count >= 2) continue; counts.set(domain, count + 1); selected.push(item); if (selected.length === 4) break; }
  return selected;
}
function pageText(html) {
  const { document } = parseHTML(html);
  for (const item of document.querySelectorAll('script,style,noscript,nav,header,footer,form,aside,iframe,[hidden],[aria-hidden="true"],[role="navigation"]')) item.remove();
  const main = document.querySelector('article,main,[role="main"]') || document.body;
  if (!main) return '';
  return [...main.querySelectorAll('h1,h2,h3,h4,p,li,pre,tr')].map(el => el.textContent.trim()).filter(Boolean).join('\n').replace(/[ \t]+/g, ' ').slice(0, 60000);
}
class WebSearch {
  constructor(settings, transport = fetchPublic, browserSearch = null) { this.settings = settings; this.transport = transport; this.browserSearch = browserSearch; this.active = new Set(); }
  cancel() { for (const controller of this.active) controller.abort(); }
  async search(question, signal, budget = 6000) {
    if (!this.settings().internetEnabled) return { sources: [], warning: '' };
    const controller = new AbortController(); this.active.add(controller); const abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(() => controller.abort(new Error('Истекло время интернет-поиска.')), 30000);
    const query = question.trim().slice(0, 500), provider = this.settings().searchProvider || 'bing';
    try {
      signal?.throwIfAborted();
      if (!query) return { sources: [], warning: 'Для поиска в интернете введи текст вопроса.' };
      let raw;
      if (this.browserSearch) raw = await this.browserSearch(provider, query, controller.signal);
      else { if (provider !== 'bing') throw new Error('Этот поисковик доступен через страницу поиска в Still.'); const result = await this.transport('https://www.bing.com/search?format=rss&q=' + encodeURIComponent(query), { signal: controller.signal, limit: 400000 }); raw = searchResults(result.text); }
      if (!raw.length) throw new Error('Поисковик не вернул результатов. Возможны ограничение запросов или проверка пользователя.');
      const results = relevantResults(raw, query); if (!results.length) throw new Error('Полученная выдача не соответствует вопросу. Нерелевантные сайты не переданы модели. Попробуй уточнить запрос или выбрать другой поисковик.');
      const sources = [];
      for (const [i, item] of results.entries()) {
        if (!this.settings().internetEnabled) throw new DOMException('Интернет выключен', 'AbortError'); controller.signal.throwIfAborted();
        let text = item.snippet, location = 'Фрагмент поисковой выдачи (страница не прочитана)';
        const sourceBudget = Math.max(100, Math.min(2000, Math.floor(budget / results.length)));
        if (i < 3) try { const page = await this.transport(item.url, { signal: controller.signal }); const extracted = pageText(page.text); if (extracted.length > 100) {
          const chunks = []; for (let start = 0; start < extracted.length; start += 1100) chunks.push({ id: chunks.length, location: '', text: extracted.slice(start, start + 1350) });
          const relevant = retrieve([{ id: 'page', name: item.title, chunks }], question, 2, sourceBudget);
          text = relevant.length ? relevant.map(part => part.text).join('\n[…]\n') : extracted; item.url = page.url; location = 'Текст публичной страницы';
        } } catch (error) { if (controller.signal.aborted) throw error; }
        sources.push({ key: 'И' + (i + 1), kind: 'web', title: item.title, url: item.url, text: text.slice(0, sourceBudget), location, fetchedAt: Date.now() });
      }
      controller.signal.throwIfAborted(); return { sources, query, provider, warning: sources.every(s => s.location.startsWith('Фрагмент')) ? 'Доступны только фрагменты поисковой выдачи; сами страницы прочитать не удалось.' : '' };
    } catch (error) { if (signal?.aborted) throw new DOMException('Остановлено', 'AbortError'); return { sources: [], query, provider, warning: this.settings().internetEnabled ? 'Интернет-поиск не выполнен: ' + error.message : 'Интернет выключен. Сетевые источники к этому ответу не добавлены.' }; }
    finally { clearTimeout(timeout); signal?.removeEventListener('abort', abort); this.active.delete(controller); }
  }
}
module.exports = { WebSearch, fetchPublic, publicURL, publicAddress, searchResults, relevantResults, pageText };
