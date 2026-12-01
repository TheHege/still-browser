const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseSource, rankCandidates, chooseAutomatic, transferQueue } = require('../src/music-core.cjs');
const { MusicTransfer } = require('../src/music-transfer.cjs');
const { parseLikedPage, parseSearch, YouTubeMusicClient } = require('../src/music-youtube.cjs');
const ids = ['AAAAAAAAAAA', 'BBBBBBBBBBB', 'CCCCCCCCCCC', 'XXXXXXXXXXX'];
const song = (i, title = ['Alpha', 'Beta', 'Gamma'][i]) => ({ videoId: ids[i], title, artists: ['Artist'] });
function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'still-music-'));
  t.after(() => { const resolved = fs.realpathSync(directory), root = fs.realpathSync(os.tmpdir()); if (!resolved.startsWith(root + path.sep + 'still-music-')) throw new Error('Unexpected test directory'); fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  const liked = [...(options.existing || [])], writes = [], locks = [];
  let account = 'account-A', failure = options.failure;
  const client = {
    account: async () => account,
    liked: async () => { if (options.libraryError) throw new Error('incomplete library'); return liked.map(id => ({ videoId: id, title: 'Existing', artists: ['Other'] })); },
    search: async track => [song(['Alpha', 'Beta', 'Gamma'].indexOf(track.title))],
    state: async id => liked.includes(id) ? 'LIKE' : 'INDIFFERENT',
    like: async id => { writes.push(id); if (failure === 'before') { failure = null; throw new Error('network'); } if (!liked.includes(id)) liked.unshift(id); if (failure === 'after') { failure = null; throw new Error('lost acknowledgement'); } }
  };
  const api = { directory, client, pause: async active => locks.push(active), wait: async () => {} };
  const transfer = new MusicTransfer(api);
  transfer.import('Artist — Alpha\nArtist — Beta\nArtist — Gamma', 'arbitrary.txt');
  for (const [i, row] of transfer.job.tracks.entries()) { row.selected = song(i); row.state = 'ready'; row.candidates = [song(i)]; } transfer.save();
  return { transfer, client, writes, liked, locks, api, switchAccount: () => { account = 'account-B'; } };
}
test('arbitrary TXT lists preserve order; exact duplicate and unknown filtering does not remove Unknown Brain', () => {
  const data = parseSource('Unknown Artist — Lost\nUnknown Brain — Superhero\nA — One\nA — One\nA — ONE\nB — Title — part');
  assert.deepEqual(data.stats, { lines: 6, unique: 4, duplicates: 1, unknown: 1 });
  assert.equal(data.tracks[0].artist, 'Unknown Brain'); assert.equal(data.tracks[3].title, 'Title — part');
});
test('JSON order is explicit, original exporter reversal is optional and malformed input is rejected', () => {
  const text = JSON.stringify({ liked_tracks: [{ artist: 'B', name: 'Second' }, { artist: 'A', name: 'First' }] });
  assert.equal(parseSource(text).tracks[0].artist, 'B'); assert.equal(parseSource(text, true).tracks[0].artist, 'A');
  assert.throws(() => parseSource('not a track')); assert.throws(() => parseSource('{"liked_tracks":null}'));
});
test('matching requires title and every collaborating artist; versions and near-identical ties need review', () => {
  const source = { artist: 'Alice, Bob', title: 'Song' };
  const candidates = rankCandidates(source, [
    { videoId: ids[0], title: 'Song', artists: ['Alice'] },
    { videoId: ids[1], title: 'Song (Live)', artists: ['Alice', 'Bob'] },
    { videoId: ids[2], title: 'Song', artists: ['Alice', 'Bob'] }
  ]);
  assert.equal(chooseAutomatic(candidates).videoId, ids[2]);
  assert.equal(candidates.find(row => row.videoId === ids[0]).eligible, false);
  assert.equal(candidates.find(row => row.videoId === ids[1]).eligible, false);
  assert.equal(chooseAutomatic(rankCandidates({ artist: 'Alice', title: 'Song (feat. Bob)' }, [{ videoId: ids[0], title: 'Song (feat. Charlie)', artists: ['Alice', 'Charlie'] }])), null);
  assert.equal(chooseAutomatic(rankCandidates(source, [{ videoId: ids[0], title: 'Song', artists: ['Alice', 'Bob'] }, { videoId: ids[1], title: 'Song', artists: ['Alice', 'Bob'] }])), null);
});
test('destination ID collisions keep the first source occurrence before reverse scheduling', () => {
  const rows = [0, 1, 2].map(index => ({ index, state: 'ready', selected: song(index === 2 ? 0 : index) }));
  assert.deepEqual(transferQueue(rows).map(row => row.index), [1, 0]);
});
test('a corrupt journal disables only the transfer and remains intact until explicit import', t => {
  const f = fixture(t); fs.writeFileSync(f.transfer.file, '{corrupt');
  const reopened = new MusicTransfer(f.api); assert.equal(reopened.job, null); assert.ok(reopened.snapshot().error); assert.equal(fs.readFileSync(f.transfer.file, 'utf8'), '{corrupt');
});
test('writes are sequential reverse-order, existing likes stay in their positions and are never rewritten', async t => {
  const f = fixture(t, { existing: [ids[1], ids[3]] });
  f.transfer.transfer(f.transfer.job.id); await f.transfer.running;
  assert.deepEqual(f.writes, [ids[2], ids[0]]); assert.deepEqual(f.liked, [ids[0], ids[2], ids[1], ids[3]]);
  assert.equal(f.transfer.job.phase, 'completed'); assert.deepEqual(f.locks, [true, false]);
});
test('a failed write stops later likes and resume reconciles an acknowledged-on-server write without repeating it', async t => {
  const f = fixture(t, { failure: 'after' });
  f.transfer.transfer(f.transfer.job.id); await f.transfer.running;
  assert.deepEqual(f.writes, [ids[2]]); assert.equal(f.transfer.job.phase, 'paused');
  const resumed = new MusicTransfer(f.api); resumed.transfer(resumed.job.id); await resumed.running;
  assert.deepEqual(f.writes, [ids[2], ids[1], ids[0]]); assert.equal(resumed.job.phase, 'completed');
});
test('a write not applied on server is retried only by explicit resume before any later source item', async t => {
  const f = fixture(t, { failure: 'before' }); f.transfer.transfer(f.transfer.job.id); await f.transfer.running;
  assert.deepEqual(f.writes, [ids[2]]); f.transfer.transfer(f.transfer.job.id); await f.transfer.running;
  assert.deepEqual(f.writes, [ids[2], ids[2], ids[1], ids[0]]);
});
test('unconfirmed success pauses at the first gap instead of retrying at the end and breaking order', async t => {
  const f = fixture(t); f.client.like = async id => { f.writes.push(id); };
  f.transfer.transfer(f.transfer.job.id); await f.transfer.running;
  assert.deepEqual(f.writes, [ids[2]]); assert.equal(f.transfer.job.tracks[2].state, 'uncertain'); assert.equal(f.transfer.job.phase, 'paused');
});
test('incomplete library, changed account and existing dislikes grant no writes', async t => {
  const incomplete = fixture(t, { libraryError: true }); incomplete.transfer.transfer(incomplete.transfer.job.id); await incomplete.transfer.running; assert.deepEqual(incomplete.writes, []);
  const changed = fixture(t); changed.transfer.job.account = 'account-A'; changed.switchAccount(); changed.transfer.transfer(changed.transfer.job.id); await changed.transfer.running; assert.deepEqual(changed.writes, []);
  const disliked = fixture(t); disliked.client.state = async () => 'DISLIKE'; disliked.transfer.transfer(disliked.transfer.job.id); await disliked.transfer.running; assert.deepEqual(disliked.writes, []);
});
test('stop finishes the current verified write and schedules no next like; choices freeze after start', async t => {
  const f = fixture(t); const original = f.client.like; f.client.like = async id => { await original(id); f.transfer.stop(); };
  f.transfer.transfer(f.transfer.job.id); await f.transfer.running;
  assert.deepEqual(f.writes, [ids[2]]); assert.equal(f.transfer.job.tracks[2].state, 'done'); assert.equal(f.transfer.job.phase, 'paused');
  assert.throws(() => f.transfer.choose(f.transfer.job.id, f.transfer.job.tracks[0].key, 'skip'));
});
test('generic checkpoints protect arbitrary already-transferred tracks and are checked against the actual account', async t => {
  const f = fixture(t, { existing: [ids[2]] });
  f.transfer.import('Artist — Alpha\nArtist — Gamma', 'other.txt', false, [{ artist: 'Artist', title: 'Gamma', videoId: ids[2] }]);
  assert.equal(f.transfer.job.tracks[1].known, true);
  f.transfer.prepare(); await f.transfer.running; f.transfer.transfer(f.transfer.job.id); await f.transfer.running;
  assert.deepEqual(f.writes, [ids[0]]);
});
const renderer = id => ({ musicResponsiveListItemRenderer: { playlistItemData: { videoId: id }, flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'Song' }] } } }, { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'Artist', navigationEndpoint: { browseEndpoint: { browseId: 'UCartist' } } }] } } }] } });
test('liked-library pagination uses only its playlist shelf and rejects missing schemas', () => {
  const page = parseLikedPage({ musicPlaylistShelfRenderer: { contents: [renderer(ids[0]), { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'next' } } } }] }, recommendations: [renderer(ids[3])] });
  assert.deepEqual(page.songs.map(row => row.videoId), [ids[0]]); assert.equal(page.token, 'next');
  assert.throws(() => parseLikedPage({ contents: [] }));
  assert.equal(parseSearch({ musicShelfRenderer: { contents: [renderer(ids[0])] } })[0].artists[0], 'Artist');
});
test('full library pagination reads every page and rejects a looping continuation', async () => {
  const client = new YouTubeMusicClient({}); let calls = 0;
  client.request = async () => (++calls === 1 ? { musicPlaylistShelfRenderer: { contents: [renderer(ids[0])], continuations: [{ nextContinuationData: { continuation: 'next' } }] } } : { continuationContents: { musicPlaylistShelfContinuation: { contents: [renderer(ids[1])] } } });
  assert.equal((await client.liked('account')).length, 2); assert.equal(calls, 2);
  client.request = async () => ({ musicPlaylistShelfRenderer: { contents: [], continuations: [{ nextContinuationData: { continuation: 'loop' } }] } });
  await assert.rejects(() => client.liked('account'), /Повтор/);
});
