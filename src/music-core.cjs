// Adapted conceptually from gosha20777/yandex2ytmusic (MIT), pinned in MUSIC-TRANSFER.md.
const { createHash } = require('node:crypto');
const videoID = value => typeof value === 'string' && /^[A-Za-z0-9_-]{11}$/.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');
function normalize(value) { return String(value || '').normalize('NFKD').toLowerCase().replace(/ø/g, 'o').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' '); }
function exactKey(artist, title) { return artist.normalize('NFC').trim() + '\0' + title.normalize('NFC').trim(); }
function parseSource(text, reversed = false) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 2000000) throw new Error('Файл должен быть UTF-8 TXT или JSON, не больше 2 МБ.');
  text = text.replace(/^\uFEFF/, ''); let input;
  if (/^\s*[\[{]/.test(text)) { const data = JSON.parse(text); input = (Array.isArray(data) ? data : data.liked_tracks); if (!Array.isArray(input)) throw new Error('В JSON отсутствует liked_tracks.'); input = input.map((row, i) => ({ artist: row?.artist ?? (Array.isArray(row?.artists) ? row.artists.map(artist => typeof artist === 'string' ? artist : artist.name).join(', ') : undefined), title: row?.name ?? row?.title, line: i + 1 })); }
  else input = text.split(/\r?\n/).flatMap((line, i) => { if (!line.trim()) return []; const match = line.match(/^(.+?)\s+[—–-]\s+(.+)$/); if (!match) throw new Error('Строка ' + (i + 1) + ': нужен формат «Исполнитель — Название».'); return [{ artist: match[1], title: match[2], line: i + 1 }]; });
  if (!input.length || input.length > 10000) throw new Error('Нужно от 1 до 10 000 строк.');
  const seen = new Set(), tracks = [], skipped = [];
  for (const row of (reversed ? [...input].reverse() : input)) {
    if (typeof row.artist !== 'string' || typeof row.title !== 'string' || !row.artist.trim() || !row.title.trim() || row.artist.length > 500 || row.title.length > 500) throw new Error('Некорректная строка ' + row.line);
    const artist = row.artist.trim(), title = row.title.trim(), key = exactKey(artist, title);
    if (/^(unknown artist|unknown|неизвестный исполнитель|неизвестен)$/.test(normalize(artist))) { skipped.push({ ...row, reason: 'unknown' }); continue; }
    if (seen.has(key)) { skipped.push({ ...row, reason: 'duplicate' }); continue; }
    seen.add(key); tracks.push({ artist, title, line: row.line, key: hash(key).slice(0, 24), index: tracks.length, state: 'pending', candidates: [], selected: null });
  }
  return { tracks, skipped, stats: { lines: input.length, unique: tracks.length, duplicates: skipped.filter(row => row.reason === 'duplicate').length, unknown: skipped.filter(row => row.reason === 'unknown').length }, sourceHash: hash(text), reversed };
}
function similarity(a, b) {
  a = normalize(a); b = normalize(b); if (a === b) return a ? 1 : 0; if (!a || !b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); previous = next; }
  return 1 - previous[b.length] / Math.max(a.length, b.length);
}
const versions = title => normalize(title).split(' ').filter(word => ['live', 'remix', 'acoustic', 'instrumental', 'cover', 'karaoke', 'slowed', 'sped', 'nightcore', 'remastered', 'ремикс', 'концерт', 'кавер', 'караоке', 'инструментал'].includes(word)).sort().join('|');
const cleanTitle = title => title.replace(/\s*\((?:feat\.?|ft\.?).*?\)\s*/gi, ' ').replace(/\s+(?:feat\.?|ft\.?)\s+.+$/i, '').trim();
const featured = title => { const match = title.match(/(?:\(|\s)(?:feat\.?|ft\.?)\s+([^)]*)/i); return match ? [match[1].trim()] : []; };
const artistName = name => normalize(name);
function artistScore(source, names) {
  const all = names.map(artistName), full = artistName(source);
  if (all.includes(full) || artistName(names.join(', ')) === full) return 1;
  const parts = source.split(/\s*(?:,|;|\bfeat\.?\s|\bft\.?\s|\s&\s|\sx\s)\s*/i).filter(Boolean);
  const score = Math.min(...parts.map(part => Math.max(0, ...all.map(name => similarity(artistName(part), name)))));
  return all.every(name => parts.some(part => similarity(artistName(part), name) >= 0.92)) ? score : Math.min(score, 0.89);
}
function rankCandidates(track, candidates) {
  const seen = new Set();
  return candidates.filter(row => videoID(row.videoId) && row.title && Array.isArray(row.artists) && row.artists.length && !seen.has(row.videoId) && seen.add(row.videoId)).map(row => {
    const artist = artistScore([track.artist, ...featured(track.title)].join(', '), [...row.artists, ...featured(row.title)]), title = similarity(cleanTitle(track.title), cleanTitle(row.title));
    const versionOK = versions(track.title) === versions(row.title);
    return { videoId: row.videoId, title: String(row.title).slice(0, 500), artists: row.artists.map(String).slice(0, 20), duration: String(row.duration || '').slice(0, 30), artist, titleScore: title, score: 0.5 * (artist + title), versionOK, eligible: versionOK && artist >= 0.92 && title >= 0.93 };
  }).sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.score - a.score).slice(0, 8);
}
function chooseAutomatic(candidates) {
  const eligible = candidates.filter(row => row.eligible);
  if (!eligible.length || (eligible[1] && eligible[0].score - eligible[1].score < 0.07)) return null;
  return eligible[0];
}
function transferQueue(tracks) {
  const seen = new Set();
  // Dedupe destination IDs in source order before reversing; the first source occurrence wins.
  return tracks.filter(row => { if (!row.selected || !videoID(row.selected.videoId) || row.state === 'skipped' || row.known) return false; const id = row.selected.videoId; if (seen.has(id)) return false; seen.add(id); return true; }).reverse();
}
module.exports = { parseSource, rankCandidates, chooseAutomatic, transferQueue, videoID, hash, normalize, exactKey };
