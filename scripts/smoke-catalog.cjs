const path = require('node:path');
const fs = require('node:fs');
const { ModelManager } = require('../src/ai/assets.cjs');
const { InferenceEngine } = require('../src/ai/engine.cjs');
const { png } = require('./smoke-ai.cjs');
async function run() {
  const manager = new ModelManager(path.resolve('build-cache/ai/new-models'));
  const reports = [];
  for (const id of process.argv.slice(2)) {
    const model = manager.models.find(row => row.id === id);
    if (!model) throw new Error('Install test model first: ' + id);
    const engine = new InferenceEngine(manager, () => ({ backend: 'cpu', contextLength: 2048, gpuLayers: 0, temperature: 0, maxTokens: 64, idleMinutes: 0 }));
    try {
      let text = '';
      await engine.generate([{ role: 'user', content: 'What is 2 + 2? Answer with the number only.' }], model, token => { text += token; });
      if (!text.includes('4')) throw new Error('Incorrect text response: ' + text);
      let vision = null;
      if (model.vision) {
        vision = '';
        await engine.generate([{ role: 'user', content: [{ type: 'text', text: 'What is the main colour of this image? Answer RED, BLUE or GREEN only.' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,' + png().toString('base64') } }] }], model, token => { vision += token; });
        if (!/red/i.test(vision)) throw new Error('Incorrect vision response: ' + vision);
      }
      reports.push({ id, text, vision, backend: engine.status.backend });
      console.log(JSON.stringify(reports.at(-1)));
    } finally { await engine.dispose(); }
  }
  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync('test-results/catalog-real.json', JSON.stringify(reports, null, 2));
  console.log('CATALOG_REAL_PASS');
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
