const { createHash } = require('node:crypto');
const { videoID, hash } = require('./music-core.cjs');
const ORIGIN = 'https://music.youtube.com';
function objects(root) { const result = [], stack = [root]; let count = 0; while (stack.length && count++ < 100000) { const item = stack.pop(); if (!item || typeof item !== 'object') continue; result.push(item); stack.push(...Object.values(item).filter(value => value && typeof value === 'object')); } return result; }
const text = value => value?.simpleText || value?.runs?.map(run => run.text || '').join('') || '';
function parseRow(row) {
  const r = row.musicResponsiveListItemRenderer || row.playlistPanelVideoRenderer;
  if (!r) return null;
  const id = r.playlistItemData?.videoId || r.navigationEndpoint?.watchEndpoint?.videoId || r.videoId || objects(r.overlay || {}).find(node => node.watchEndpoint?.videoId)?.watchEndpoint.videoId;
  if (!videoID(id)) return null;
  const columns = (r.flexColumns || []).map(col => col.musicResponsiveListItemFlexColumnRenderer?.text);
  const names = (columns.slice(1).flatMap(col => col?.runs || []).concat(r.longBylineText?.runs || [])).filter(run => /^UC/.test(run.navigationEndpoint?.browseEndpoint?.browseId || '')).map(run => run.text).filter(Boolean);
  const title = text(columns[0]) || text(r.title);
  const duration = text(r.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text) || text(r.lengthText);
  const status = objects(r).find(node => node.likeButtonRenderer)?.likeButtonRenderer?.likeStatus;
  return { videoId: id, title, artists: [...new Set(names)], duration, likeStatus: status || null };
}
function parseSearch(response) {
  if (response.error) throw new Error('YouTube Music отклонил поиск.');
  const shelves = objects(response).filter(node => node.musicShelfRenderer).map(node => node.musicShelfRenderer);
  if (!shelves.length) { if (objects(response).some(node => node.messageRenderer || node.musicNoResultsRenderer)) return []; throw new Error('Изменился формат ответа поиска YouTube Music.'); }
  return shelves.flatMap(shelf => (shelf.contents || []).map(parseRow).filter(Boolean));
}
function parseLikedPage(response) {
  if (response.error) throw new Error('Не удалось прочитать понравившуюся музыку.');
  const nodes = objects(response);
  const shelf = nodes.find(node => node.musicPlaylistShelfRenderer)?.musicPlaylistShelfRenderer || nodes.find(node => node.musicPlaylistShelfContinuation)?.musicPlaylistShelfContinuation || nodes.find(node => node.musicShelfContinuation)?.musicShelfContinuation;
  const append = nodes.find(node => node.appendContinuationItemsAction)?.appendContinuationItemsAction;
  if (!shelf && !append) throw new Error('Не распознан полный список лайков. Перенос остановлен.');
  const rows = shelf?.contents || append.continuationItems;
  if (!Array.isArray(rows)) throw new Error('Неполный ответ списка лайков.');
  const continuations = objects([shelf?.continuations || [], rows.filter(row => row.continuationItemRenderer)]);
  const token = continuations.find(node => node.nextContinuationData)?.nextContinuationData?.continuation || continuations.find(node => node.continuationCommand)?.continuationCommand?.token || null;
  return { songs: rows.map(parseRow).filter(Boolean), token };
}
class YouTubeMusicClient {
  constructor(api) { this.api = api; this.tabId = null; }
  connect() { let tab = [...this.api.pages.values()].find(item => !item.privateContext && !item.management && item.view.webContents.getURL().startsWith(ORIGIN + '/')); if (!tab) tab = this.api.createTab(ORIGIN + '/library'); this.tabId = tab.id; this.api.attachView(tab); return true; }
  tab() { const tab = this.api.pages.get(this.tabId) || [...this.api.pages.values()].find(item => !item.privateContext && item.view.webContents.getURL().startsWith(ORIGIN + '/')); if (!tab || tab.privateContext || tab.view.webContents.isDestroyed() || new URL(tab.view.webContents.getURL()).origin !== ORIGIN) throw new Error('Открой YouTube Music в Still и войди в нужный аккаунт.'); this.tabId = tab.id; return tab; }
  async context() {
    const tab = this.tab(), wc = tab.view.webContents;
    const config = await wc.executeJavaScript(`(()=>{const g=window.ytcfg?.get?.bind(window.ytcfg);return g?{context:g('INNERTUBE_CONTEXT'),key:g('INNERTUBE_API_KEY'),index:g('SESSION_INDEX')??0,delegated:g('DELEGATED_SESSION_ID')||'',identity:g('DATASYNC_ID')||g('USER_SESSION_ID')||'',logged:g('LOGGED_IN')}:null})()`);
    if (new URL(wc.getURL()).origin !== ORIGIN || !config?.logged || !config.identity || !config.context?.client?.clientVersion) throw new Error('Не подтверждён аккаунт YouTube Music. Войди в аккаунт и открой библиотеку.');
    return { ...config, account: hash(config.identity + '|' + config.index + '|' + config.delegated), session: wc.session };
  }
  async account() { return (await this.context()).account; }
  async request(endpoint, body, account) {
    if (!['browse', 'search', 'next', 'like/like'].includes(endpoint)) throw new Error('Недопустимый запрос музыки.');
    const c = await this.context(); if (account && c.account !== account) throw new Error('Аккаунт изменился. Верни исходный аккаунт перед продолжением.');
    const cookies = await c.session.cookies.get({ url: ORIGIN });
    const secret = cookies.find(cookie => cookie.name === 'SAPISID')?.value || cookies.find(cookie => cookie.name === '__Secure-3PAPISID')?.value;
    if (!secret) throw new Error('Сессия YouTube Music истекла. Войди в аккаунт заново.');
    const time = Math.floor(Date.now() / 1000), digest = createHash('sha1').update(time + ' ' + secret + ' ' + ORIGIN).digest('hex');
    const headers = { 'Content-Type': 'application/json', Origin: ORIGIN, Referer: ORIGIN + '/', 'X-Origin': ORIGIN, Authorization: 'SAPISIDHASH ' + time + '_' + digest, 'X-Goog-AuthUser': String(c.index), 'X-Youtube-Client-Name': '67', 'X-Youtube-Client-Version': c.context.client.clientVersion };
    if (c.delegated) headers['X-Goog-PageId'] = c.delegated;
    if (c.context.client.visitorData) headers['X-Goog-Visitor-Id'] = c.context.client.visitorData;
    const url = ORIGIN + '/youtubei/v1/' + endpoint + '?prettyPrint=false' + (c.key ? '&key=' + encodeURIComponent(c.key) : '');
    const response = await c.session.fetch(url, { method: 'POST', credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(25000), headers, body: JSON.stringify({ context: c.context, ...body }) });
    if (!response.ok) throw new Error('YouTube Music: HTTP ' + response.status + '. Перенос приостановлен.');
    const result = await response.json(); if (result.error) throw new Error('YouTube Music отклонил запрос. Перенос приостановлен.');
    if (account && await this.account() !== account) throw new Error('Аккаунт изменился во время запроса.');
    return result;
  }
  async liked(account, stop = () => false) {
    const songs = [], seen = new Set(); let token = null;
    do {
      if (stop()) throw new Error('Остановлено пользователем.');
      const page = parseLikedPage(await this.request('browse', token ? { continuation: token } : { browseId: 'VLLM' }, account));
      songs.push(...page.songs); token = page.token;
      if (token && seen.has(token)) throw new Error('Повтор страницы лайков. Полный список не подтверждён.');
      if (token) seen.add(token);
      if (seen.size > 1000) throw new Error('Слишком много страниц лайков.');
    } while (token);
    return songs;
  }
  async search(track, account) { return parseSearch(await this.request('search', { query: track.artist + ' ' + track.title, params: 'EgWKAQIIAUICCAFqDBAOEAoQAxAEEAkQBQ%3D%3D' }, account)); }
  async state(id, account) {
    const response = await this.request('next', { videoId: id, isAudioOnly: true }, account);
    const row = objects(response).filter(node => node.playlistPanelVideoRenderer?.videoId === id).map(parseRow).find(Boolean);
    if (['LIKE', 'DISLIKE', 'INDIFFERENT'].includes(row?.likeStatus)) return row.likeStatus;
    // Older layouts omit per-song status. Fall back to a complete, paginated library read.
    return (await this.liked(account)).some(song => song.videoId === id) ? 'LIKE' : 'INDIFFERENT';
  }
  async like(id, account) { if (!videoID(id)) throw new Error('Некорректный YouTube ID.'); return this.request('like/like', { target: { videoId: id } }, account); }
}
module.exports = { YouTubeMusicClient, parseLikedPage, parseSearch, parseRow, objects };
