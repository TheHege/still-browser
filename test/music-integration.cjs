const assert = require('node:assert/strict');
const { session, WebContentsView } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { YouTubeMusicClient } = require('../src/music-youtube.cjs');
async function run(api, { until, passed, delay }) {
  const ses = session.fromPartition('still-music-fixture-' + Date.now());
  ses.registerPreloadScript({ type: 'frame', filePath: path.resolve(__dirname, '../src/document-preload.cjs') });
  const ids = ['AAAAAAAAAAA', 'BBBBBBBBBBB', 'CCCCCCCCCCC', 'XXXXXXXXXXX'], liked = [ids[1], ids[3]], writes = [], requests = [];
  const renderer = id => ({ musicResponsiveListItemRenderer: { playlistItemData: { videoId: id }, flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'Song ' + id[0] }] } } }, { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'Fixture Artist', navigationEndpoint: { browseEndpoint: { browseId: 'UCfixture' } } }] } } }] } });
  const wav = Buffer.alloc(8044); wav.write('RIFF', 0); wav.writeUInt32LE(8036, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(8000, 40); wav.fill(128, 44);
  ses.protocol.handle('https', async request => {
    const url = new URL(request.url);
    if (url.hostname !== 'music.youtube.com') return new Response('No network allowed', { status: 403 });
    if (url.pathname === '/silent.wav') return new Response(wav, { headers: { 'Content-Type': 'audio/wav' } });
    if (!url.pathname.startsWith('/youtubei/')) return new Response(`<!doctype html><html><head><title>Local music fixture</title></head><body><h1>Local music fixture</h1><audio loop src="/silent.wav"></audio><script>window.ytcfg={get:key=>({INNERTUBE_CONTEXT:{client:{clientName:'WEB_REMIX',clientVersion:'test'}},INNERTUBE_API_KEY:'test-only',SESSION_INDEX:0,DATASYNC_ID:'test-only-account',LOGGED_IN:true})[key]}</script></body></html>`, { headers: { 'Content-Type': 'text/html' } });
    assert.ok(request.headers.get('authorization')?.startsWith('SAPISIDHASH '));
    const body = await request.json(), endpoint = url.pathname.split('/v1/')[1]; requests.push(endpoint);
    let result;
    if (endpoint === 'browse') result = { musicPlaylistShelfRenderer: { contents: liked.map(renderer) } };
    else if (endpoint === 'search') { const id = ids.find(id => body.query.endsWith('Song ' + id[0])); result = { musicShelfRenderer: { contents: id ? [renderer(id)] : [] } }; }
    else if (endpoint === 'next') result = { playlistPanelVideoRenderer: { videoId: body.videoId, title: { simpleText: 'Song' }, menu: { likeButtonRenderer: { likeStatus: liked.includes(body.videoId) ? 'LIKE' : 'INDIFFERENT' } } } };
    else if (endpoint === 'like/like') { writes.push(body.target.videoId); liked.unshift(body.target.videoId); result = { success: true }; }
    else throw new Error('Unexpected music endpoint ' + endpoint);
    return new Response(JSON.stringify(result), { headers: { 'Content-Type': 'application/json' } });
  });
  await ses.cookies.set({ url: 'https://music.youtube.com', name: 'SAPISID', value: 'fake-session-for-local-test', secure: true });
  const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, nodeIntegration: false, contextIsolation: true } });
  const wc = view.webContents, contents = api.music.api.contents, transfer = api.music.transfer, oldJob = transfer.job, oldClient = transfer.api.client, oldWait = transfer.api.wait;
  const file = transfer.file, oldFile = fs.existsSync(file) ? fs.readFileSync(file) : null;
  const originalTabs = new Set(api.pages.keys());
  try {
    api.win.contentView.addChildView(view); view.setBounds({ x: 0, y: 112, width: 700, height: 500 });
    await wc.loadURL('https://music.youtube.com/library');
    const client = new YouTubeMusicClient({ pages: new Map([[999, { id: 999, view, privateContext: null }]]) }); client.tabId = 999;
    transfer.api.client = client; transfer.api.wait = async () => {};
    api.music.api.contents = () => [...contents(), wc];
    transfer.import('Fixture Artist — Song A\nFixture Artist — Song B\nFixture Artist — Song C\nFixture Artist — Song C\nUnknown Artist — Missing', 'any-playlist.txt');
    const account = await client.account(); assert.equal(account.length, 64);
    await wc.executeJavaScript("document.querySelector('audio').play()", true);
    assert.equal(await wc.executeJavaScript("document.querySelector('audio').paused"), false);
    await api.music.pause(true);
    assert.equal(wc.isAudioMuted(), true); assert.equal(await wc.executeJavaScript("document.querySelector('audio').paused"), true);
    await wc.executeJavaScript("document.querySelector('audio').play()", true);
    assert.equal(await wc.executeJavaScript("document.querySelector('audio').paused"), true);
    await wc.loadURL('https://music.youtube.com/library?reload');
    await wc.executeJavaScript("document.querySelector('audio').play()", true);
    assert.equal(await wc.executeJavaScript("document.querySelector('audio').paused"), true);
    await api.music.pause(false);
    assert.equal(wc.isAudioMuted(), false); assert.equal(await wc.executeJavaScript("document.querySelector('audio').paused"), true);
    passed('Music pause guard blocks real media play, survives navigation, restores mute preference and never resumes playback');

    transfer.prepare(); await transfer.running;
    assert.equal(transfer.job.phase, 'review', transfer.job.message); assert.deepEqual(writes, []);
    assert.equal(transfer.job.stats.unique, 3); assert.equal(transfer.job.stats.unknown, 1);
    const management = api.openManagement('music');
    await until(() => management.view.webContents.executeJavaScript("!!document.getElementById('music-summary')?.textContent.includes('any-playlist.txt')"), 'music UI snapshot');
    assert.equal(await wc.executeJavaScript('typeof settingsAPI'), 'undefined');
    await delay(400); fs.writeFileSync(path.join(api.testOutput, 'music-transfer.png'), (await management.view.webContents.capturePage()).toPNG());
    passed('Generic music import and review render in protected Still settings; search makes no like requests');

    transfer.transfer(transfer.job.id); await transfer.running;
    assert.equal(transfer.job.phase, 'completed', transfer.job.message);
    assert.deepEqual(writes, [ids[2], ids[0]]); assert.deepEqual(liked, [ids[0], ids[2], ids[1], ids[3]]);
    assert.ok(requests.every(endpoint => ['browse', 'search', 'next', 'like/like'].includes(endpoint)));
    assert.equal(fs.readFileSync(file, 'utf8').includes('fake-session-for-local-test'), false);
    assert.equal(fs.readFileSync(file, 'utf8').includes('SAPISIDHASH'), false);
    passed('Embedded session transport adds only sequential LIKE requests, verifies them and preserves existing likes without exporting credentials');
  } finally {
    if (transfer.busy) { transfer.stop(); await transfer.running; }
    await api.music.pause(false); api.music.api.contents = contents;
    transfer.api.client = oldClient; transfer.api.wait = oldWait; transfer.job = oldJob;
    if (oldFile) fs.writeFileSync(file, oldFile); else if (fs.existsSync(file)) fs.unlinkSync(file);
    for (const tab of [...api.pages.values()]) if (!originalTabs.has(tab.id)) api.closeTab(tab.id);
    api.win.contentView.removeChildView(view); wc.close(); await ses.clearStorageData(); await ses.protocol.unhandle('https');
  }
}
module.exports = { run };
