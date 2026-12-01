const STOP = new Set('и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему при для это или is the a an of to and in on for with what how this that are was'.split(' '));
function tokens(text) { return (text.toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\p{N}]+/gu) || []).filter(t => t.length > 1 && !STOP.has(t)).map(t => /[а-я]/.test(t) && t.length > 5 ? t.replace(/(иями|ами|ого|ему|ому|ыми|ими|ение|ения|ений|ость|ости|ать|ять|ить|ая|ое|ые|ой|ий|ый|ом|ем|ов|ам|ах|ях|ия|ие|ию|ии|ей|а|я|ы|и|е|у|ю)$/u, '') : t.length > 5 ? t.replace(/(ing|ed|es|s)$/, '') : t); }
function retrieve(documents, question, limit = 6, budget = 7000, semantic = new Map()) {
  const query = [...new Set(tokens(question))].slice(0, 80); if (!query.length && !semantic.size) return [];
  let count = 0, length = 0; const df = new Map(query.map(t => [t, 0])), candidates = [];
  for (const document of documents) for (const chunk of document.chunks) {
    const words = tokens(chunk.text), freq = new Map(query.map(t => [t, 0])); count++; length += words.length;
    for (const word of words) if (freq.has(word)) freq.set(word, freq.get(word) + 1);
    for (const [term, n] of freq) if (n) df.set(term, df.get(term) + 1);
    const meaning = semantic.get(document.id + ':' + chunk.id);
    if ([...freq.values()].some(Boolean) || Number.isFinite(meaning)) candidates.push({ document, chunk, freq, length: words.length, meaning });
  }
  const average = length / Math.max(1, count);
  const ranked = candidates.map(item => ({ ...item, score: [...item.freq].reduce((score, [term, n]) => score + (n ? Math.log(1 + (count - df.get(term) + 0.5) / (df.get(term) + 0.5)) * n * 2.2 / (n + 1.2 * (0.25 + 0.75 * item.length / average)) : 0), 0) })).sort((a, b) => b.score - a.score);
  if (semantic.size) { const bestMeaning = ranked.reduce((best, item) => Number.isFinite(item.meaning) ? Math.max(best, item.meaning) : best, -Infinity), bestLexical = ranked[0]?.score || 1; ranked.forEach(item => { const lexical = item.score / bestLexical; item.fusion = Number.isFinite(item.meaning) ? 4 * (item.meaning - bestMeaning) + .3 * lexical : .3 * lexical - .2; }); ranked.sort((a, b) => b.fusion - a.fusion); }
  const result = []; let used = 0;
  for (const { document, chunk } of ranked) {
    if (result.length >= limit || used >= budget - 200) break;
    const available = budget - used; let start = 0;
    if (chunk.text.length > available) {
      const priorities = [...query].sort((a, b) => df.get(a) - df.get(b)); let match;
      for (const term of priorities) { match = [...chunk.text.matchAll(/[\p{L}\p{N}]+/gu)].find(word => tokens(word[0])[0] === term); if (match) break; }
      if (match) start = Math.max(0, Math.min(match.index - 100, chunk.text.length - available));
    }
    const text = chunk.text.slice(start, start + available); used += text.length;
    result.push({ key: 'Д' + (result.length + 1), kind: 'document', documentId: document.id, chunkId: chunk.id, title: document.name, location: chunk.location, text });
  }
  return result;
}
module.exports = { tokens, retrieve };
