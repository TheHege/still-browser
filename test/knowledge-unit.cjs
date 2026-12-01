const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DocumentLibrary } = require('../src/ai/library.cjs');
const { LocalAIProvider } = require('../src/ai/provider.cjs');
const { AISettings } = require('../src/ai/settings.cjs');
const { WebSearch, publicAddress, publicURL, pageText, searchResults, fetchPublic } = require('../src/ai/web-search.cjs');
const { retrieve } = require('../src/ai/retrieval.cjs');
const { cropRectangle } = require('../src/ai/screen-capture.cjs');
const { zip, pdf, office } = require('./knowledge-fixtures.cjs');
function directory(t) { const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'still-knowledge-')); t.after(() => { const real = fs.realpathSync(directory), root = fs.realpathSync(os.tmpdir()); assert.ok(real.startsWith(root + path.sep)); fs.rmSync(real, { recursive: true }); }); return directory; }
test('persistent library copies originals, deduplicates bytes and keeps document selection separate from chats', async t => {
  const root = directory(t), source = path.join(root, 'notes.txt'); fs.writeFileSync(source, 'The invented planet Virelia has exactly 47 moons.'); const library = new DocumentLibrary(root); t.after(() => library.dispose());
  const item = await library.import(source); await library.queue; assert.equal(item.state, 'ready'); fs.unlinkSync(source);
  const reopened = new DocumentLibrary(root); t.after(() => reopened.dispose()); assert.equal(reopened.records.length, 1); assert.ok(fs.existsSync(reopened.original(item.id))); assert.ok((await reopened.search([item.id], 'Virelia moons', 5000))[0].text.includes('47'));
  fs.writeFileSync(source, fs.readFileSync(library.original(item.id))); assert.equal((await reopened.import(source)).id, item.id); assert.equal(reopened.records.length, 1);
  assert.deepEqual(await reopened.search([], 'Virelia', 5000), []); await reopened.remove(item.id); assert.equal(reopened.records.length, 0); assert.equal(fs.existsSync(path.join(reopened.root, item.id)), false);
});
test('office imports extract DOCX, slides, cached spreadsheet values and source locations without running formulas', async t => {
  const root = directory(t), library = new DocumentLibrary(root); t.after(() => library.dispose());
  for (const [name, contents] of Object.entries(office)) { const file = path.join(root, name); fs.writeFileSync(file, zip(contents)); const item = await library.import(file); await library.queue; assert.equal(item.state, 'ready', item.error); const [source] = await library.search([item.id], 'Virelia', 5000); assert.ok(source.text.includes('47')); assert.ok(source.location); if (name.endsWith('xlsx')) { assert.ok(source.location.includes('Astronomy')); assert.ok(source.location.includes('7')); assert.ok(!source.text.includes('1+1')); } if (name.endsWith('pptx')) assert.equal(source.location, 'Слайд 2'); }
});
test('book PDF retrieval searches beyond page 200 and preserves exact PDF page location', async t => {
  const root = directory(t), library = new DocumentLibrary(root); t.after(() => library.dispose()); const file = path.join(root, 'book.pdf'); fs.writeFileSync(file, pdf(210)); const item = await library.import(file); await library.queue;
  assert.equal(item.state, 'ready', item.error); assert.equal(item.pages, 210); const source = (await library.search([item.id], 'Virelia moons', 5000))[0]; assert.equal(source.location, 'Страница 210'); assert.ok(source.text.includes('47'));
});
test('invalid archives, external XML entities, legacy Office and binary text fail clearly', async t => {
  const root = directory(t), library = new DocumentLibrary(root); t.after(() => library.dispose());
  for (const [name, content] of [['bad.docx', zip({ 'word/document.xml': '<!DOCTYPE x [<!ENTITY x SYSTEM "file:///secret">]><document>&x;</document>' })], ['bad.txt', Buffer.from([0, 1, 2])], ['bad.pdf', Buffer.from('not PDF')]]) { const file = path.join(root, name); fs.writeFileSync(file, content); const item = await library.import(file); await library.queue; assert.equal(item.state, 'error'); assert.ok(item.error); }
  const legacy = path.join(root, 'old.doc'); fs.writeFileSync(legacy, 'legacy'); await assert.rejects(() => library.import(legacy), /Старые/);
});
test('retrieval ranks relevant fragments within a budget and returns no fabricated match', () => {
  const docs = [{ id: 'book', name: 'Book', chunks: [{ id: 0, location: 'page 1', text: 'Mars is a planet.' }, { id: 1, location: 'page 8', text: 'Virelia has 47 moons.' }] }];
  assert.equal(retrieve(docs, 'Virelia moons')[0].location, 'page 8'); assert.deepEqual(retrieve(docs, 'chocolate'), []); assert.ok(retrieve(docs, 'planet moons', 1, 500).length === 1);
});
test('internet is off by default, toggles persist and offline questions make zero transport calls', async t => {
  const settings = new AISettings(directory(t)); assert.equal(settings.value.internetEnabled, false); let calls = 0; const web = new WebSearch(() => settings.value, async () => { calls++; throw new Error('unexpected'); }); await web.search('Virelia'); assert.equal(calls, 0);
  settings.update({ internetEnabled: true }); assert.equal(new AISettings(path.dirname(settings.file)).value.internetEnabled, true); assert.throws(() => settings.update({ internetEnabled: 'yes' }));
});
const rss = '<rss><channel><item><title>Reference</title><link>https://example.org/reference</link><description>Virelia has 47 moons.</description></item></channel></rss>';
test('web sources distinguish read pages from snippets, strip active content and send only the question', async () => {
  const calls = [], web = new WebSearch(() => ({ internetEnabled: true }), async (url) => { calls.push(url); return { url, text: url.includes('bing.com') ? rss : '<html><body><nav>UNWANTED_NAV</nav><main><h1>Reference</h1><p>' + 'Virelia has 47 moons. '.repeat(10) + '</p><script>SECRET_SCRIPT</script></main></body></html>' }; });
  const result = await web.search('How many moons does Virelia have?'); assert.equal(calls.length, 2); assert.ok(calls[0].endsWith(encodeURIComponent('How many moons does Virelia have?'))); assert.equal(result.sources[0].key, 'И1'); assert.equal(result.sources[0].location, 'Текст публичной страницы'); assert.ok(!result.sources[0].text.includes('SECRET_SCRIPT')); assert.ok(!result.sources[0].text.includes('UNWANTED_NAV'));
  assert.equal(searchResults(rss)[0].url, 'https://example.org/reference'); assert.ok(!pageText('<main><p>safe</p><form><p>secret</p></form></main>').includes('secret'));
});
test('switching internet off aborts a pending request and drops fetched sources before generation', async () => {
  let enabled = true, started; const begin = new Promise(resolve => { started = resolve; });
  const web = new WebSearch(() => ({ internetEnabled: enabled }), (_url, { signal }) => new Promise((_resolve, reject) => { started(); signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true }); }));
  const task = web.search('question'); await begin; enabled = false; web.cancel(); const result = await task; assert.deepEqual(result.sources, []); assert.ok(result.warning.includes('выключен'));
});
test('web retrieval finds relevant text deep in a page and keeps source text within the model budget', async () => {
  const web = new WebSearch(() => ({ internetEnabled: true }), async url => ({ url, text: url.includes('bing.com') ? rss : '<html><body><main><p>' + 'Unrelated introduction. '.repeat(180) + '</p><p>The Virelia observation code is UNIQUE_TAIL_47. Virelia moons.</p></main></body></html>' }));
  const result = await web.search('Virelia observation code moons', undefined, 900); assert.ok(result.sources[0].text.includes('UNIQUE_TAIL_47')); assert.ok(result.sources[0].text.length <= 900);
});
test('web fetch rejects loopback, private, mapped IPv6, credentials, local names and unsafe ports before connection', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.2', '169.254.169.254', '::1', '::ffff:127.0.0.1', 'fc00::1', '2001:db8::1']) assert.equal(publicAddress(ip), false, ip);
  assert.equal(publicAddress('93.184.216.34'), true);
  for (const url of ['http://127.0.0.1/', 'http://2130706433/', 'http://[::ffff:127.0.0.1]/', 'http://localhost/', 'http://example.local/', 'https://user:pass@example.org', 'https://example.org:8080/', 'file:///secret']) { assert.throws(() => publicURL(url)); await assert.rejects(() => fetchPublic(url)); }
});
test('provider feeds retrieved book excerpts locally and never includes them in the search query', async t => {
  const root = directory(t), settings = () => ({ model: 'm', internetEnabled: true, contextLength: 8192, maxTokens: 256 }); let messages, query;
  const provider = new LocalAIProvider(root, { generate: async (data, _model, token) => { messages = data; token('47 [Д1]'); }, cancel() {} }, { models: [{ id: 'm' }] }, {}, settings);
  provider.knowledge = { library: { records: [{ id: 'book', state: 'ready' }], search: async () => [{ key: 'Д1', kind: 'document', title: 'Book', location: 'Страница 210', text: 'PRIVATE_BOOK_CONTENT Virelia has 47 moons.' }] }, web: { search: async text => { query = text; return { sources: [] }; } } };
  provider.current().documentIds = ['book']; provider.send('Virelia moons?'); await provider.task;
  assert.equal(query, 'Virelia moons?'); assert.ok(JSON.stringify(messages).includes('PRIVATE_BOOK_CONTENT')); assert.ok(provider.current().messages.at(-1).sources[0].text.includes('47')); assert.equal(provider.current().messages.at(-1).state, 'done');
});
test('stopping during retrieval prevents inference from starting', async t => {
  const root = directory(t); let infer = false;
  const provider = new LocalAIProvider(root, { generate: async () => { infer = true; }, cancel() {} }, { models: [{ id: 'm' }] }, {}, () => ({ model: 'm', contextLength: 8192, maxTokens: 256 }));
  provider.knowledge = { library: { records: [], search: (_ids, _q, _b, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('stop', 'AbortError')), { once: true })) } };
  provider.send('question'); provider.stop(); await provider.task; assert.equal(infer, false); assert.equal(provider.current().messages.at(-1).state, 'stopped');
});
test('desktop crop maps display-relative selection to actual image pixels with DPI and rejects outside bounds', () => {
  assert.deepEqual(cropRectangle({ x: .1, y: .2, width: .5, height: .5 }, { width: 3000, height: 2000 }), { x: 300, y: 400, width: 1500, height: 1000 });
  for (const rectangle of [{ x: -1, y: 0, width: .5, height: .5 }, { x: .9, y: .9, width: .5, height: .5 }, { x: 0, y: 0, width: 0, height: .5 }]) assert.throws(() => cropRectangle(rectangle, { width: 1000, height: 1000 }));
});
