const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { DocumentLibrary } = require('../src/ai/library.cjs');
const { SplitManager } = require('../src/ai/split.cjs');
async function run() {
  const root = path.resolve(__dirname, '../build-cache/ai/split-smoke-' + Date.now()); fs.mkdirSync(root, { recursive: true });
  const settings = { splitEnabled: true, splitDevice: process.argv[2] || 'auto' }, library = new DocumentLibrary(root), split = new SplitManager(root, () => settings, library); library.split = split;
  split.directory = process.env.STILL_SPLIT_TEST_ASSETS || path.resolve(__dirname, '../build-cache/ai/split-model');
  try {
    console.log('PROBING'); await split.probe(); console.log('DEVICE', split.state.device);
    const file = path.join(root, 'solar.txt'); fs.writeFileSync(file, 'Солнечная батарея использует фотоэлектрический эффект для выработки электроэнергии.');
    const book = await library.import(file); await library.queue; if (split.indexTask) await split.indexTask;
    assert.equal(split.metadata(book)?.completed, 1, split.state.error);
    const source = await library.search([book.id], 'Каким способом свет становится током?', 5000, undefined, { details: true });
    assert.ok(source.sources[0]?.text.includes('фотоэлектрический')); assert.equal(source.device, split.state.device);
    const first = await split.rpc('embed', { text: 'Как работает преобразование света в электричество?', prefix: 'query' });
    const solar = await split.rpc('embed', { text: 'Солнечная батарея использует фотоэлектрический эффект для выработки электроэнергии.', prefix: 'passage' });
    const soup = await split.rpc('embed', { text: 'Суп готовят из картофеля и моркови.', prefix: 'passage' });
    const cosine = (a, b) => a.reduce((n, x, i) => n + x * b[i], 0); assert.ok(cosine(first.vector, solar.vector) > cosine(first.vector, soup.vector) + .04);
    const pid = split.child.pid, report = { device: split.state.device, runtime: split.state.runtime, pid, searchDevice: source.device, solarSimilarity: cosine(first.vector, solar.vector), soupSimilarity: cosine(first.vector, soup.vector), milliseconds: split.state.milliseconds };
    fs.mkdirSync(path.resolve(__dirname, '../test-results'), { recursive: true }); fs.writeFileSync(path.resolve(__dirname, '../test-results/split-real-' + (process.argv[2] || 'auto') + '.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
    await split.unload(); assert.equal(split.child, null); console.log('STILL_SPLIT_REAL_PASS');
  } finally { await split.dispose(); await library.dispose(); }
}
run().catch(error => { console.error(error.stack); process.exitCode = 1; });
