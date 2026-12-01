const ZOOM_STEPS = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];
const PRINT_DEFAULTS = { background: false, color: true, landscape: false, paperSize: 'A4', margins: 'default', scale: 100, duplex: 'simplex' };
function validatePrinting(input, previous = PRINT_DEFAULTS) {
  if (!input || typeof input !== 'object') throw new Error('Некорректные настройки печати');
  const result = { ...previous };
  for (const key of ['background', 'color', 'landscape']) if (key in input) { if (typeof input[key] !== 'boolean') throw new Error('Некорректный параметр печати'); result[key] = input[key]; }
  for (const [key, values] of Object.entries({ paperSize: ['A4', 'A3', 'A5', 'Letter', 'Legal'], margins: ['default', 'none', 'minimum'], duplex: ['simplex', 'shortEdge', 'longEdge'] })) if (key in input) { if (!values.includes(input[key])) throw new Error('Некорректный параметр печати'); result[key] = input[key]; }
  if ('scale' in input) { if (!Number.isInteger(input.scale) || input.scale < 25 || input.scale > 200) throw new Error('Масштаб печати: от 25 до 200%'); result.scale = input.scale; }
  return result;
}
function printOptions(settings, pdf = false) {
  const p = validatePrinting(settings);
  const margin = p.margins === 'none' ? 0 : p.margins === 'minimum' ? 0.2 : 1 / 2.54;
  return pdf ? { pageSize: p.paperSize, landscape: p.landscape, printBackground: p.background, scale: p.scale / 100, margins: { top: margin, bottom: margin, left: margin, right: margin } } : { silent: false, printBackground: p.background, color: p.color, landscape: p.landscape, pageSize: p.paperSize, margins: { marginType: p.margins === 'minimum' ? 'printableArea' : p.margins }, scaleFactor: p.scale, duplexMode: p.duplex };
}
function searchQuery(url) {
  try { const u = new URL(url), host = u.hostname.toLowerCase(); if (((host === 'www.google.com' || host === 'google.com' || host === 'www.bing.com' || host === 'bing.com') && u.pathname === '/search') || ((host === 'duckduckgo.com' || host === 'www.duckduckgo.com') && u.pathname === '/')) return (u.searchParams.get('q') || '').trim().slice(0, 1000); } catch {}
  return '';
}
function suggestHistory(history, query = '', limit = 8) {
  const q = String(query).trim().toLocaleLowerCase().slice(0, 1000), found = new Map();
  for (const record of history) {
    if (!/^https?:\/\//.test(record.url)) continue;
    const term = record.searchQuery || searchQuery(record.url), kind = term ? 'search' : 'history';
    let decoded = record.url; try { decoded = decodeURI(decoded); } catch {}
    const label = term || record.title || decoded;
    const haystack = (label + ' ' + decoded + ' ' + (record.headings || '')).toLocaleLowerCase();
    if (q && !q.split(/\s+/).every(word => haystack.includes(word))) continue;
    const key = kind + ':' + (term ? term.toLocaleLowerCase() : record.url);
    const prefix = label.toLocaleLowerCase().startsWith(q) || decoded.replace(/^https?:\/\/(www\.)?/, '').toLocaleLowerCase().startsWith(q);
    const score = (prefix && q ? 200 : 0) + (kind === 'search' && !q ? 30 : 0) + Math.max(0, 100 - (Date.now() - record.visitedAt) / 86400000);
    if (!found.has(key)) found.set(key, { key, kind, title: label.slice(0, 300), subtitle: term ? 'Предыдущий поисковый запрос' : decoded.slice(0, 500), value: term || record.url, url: record.url, score });
  }
  return [...found.values()].sort((a, b) => b.score - a.score).slice(0, limit).map(({ score, ...item }) => item);
}
module.exports = { ZOOM_STEPS, PRINT_DEFAULTS, validatePrinting, printOptions, searchQuery, suggestHistory };
