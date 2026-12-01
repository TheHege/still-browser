const fs = require('node:fs');
const path = require('node:path');
const { sha256 } = require('../src/ai/assets.cjs');
const { AISettings } = require('../src/ai/settings.cjs');
const catalog = require('../src/ai/split-catalog.json');
async function run() {
  const root = path.resolve(__dirname, '..'), release = path.resolve(root, 'dist', 'Still-' + require('../package.json').version + '-win-x64');
  const real = await fs.promises.realpath(release), dist = await fs.promises.realpath(path.join(root, 'dist')); if (!real.startsWith(dist + path.sep)) throw new Error('Unexpected release directory.');
  const ai = path.join(real, 'profile/ai'), target = path.join(ai, 'split', catalog.model.id); if (fs.existsSync(target)) throw new Error('Existing search model is preserved.'); await fs.promises.mkdir(target, { recursive: true });
  for (const asset of catalog.model.files) { const source = path.join(root, 'build-cache/ai/split-model', asset.name); if (await sha256(source) !== asset.sha256) throw new Error('Search model integrity failed.'); await fs.promises.copyFile(source, path.join(target, asset.name)); }
  new AISettings(ai).update({ splitEnabled: true, splitDevice: 'auto', searchProvider: 'google', internetEnabled: false }); console.log('PREPARED_SPLIT_INSTALLED', target);
}
run().catch(error => { console.error(error.stack); process.exitCode = 1; });
