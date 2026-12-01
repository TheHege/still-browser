const fs = require('node:fs');
const path = require('node:path');
const { ModelManager, sha256 } = require('../src/ai/assets.cjs');
const { AISettings } = require('../src/ai/settings.cjs');
const catalog = require('../src/ai/catalog.json');
async function install() {
  const root = path.resolve(__dirname, '..'), release = path.resolve(root, 'dist', 'Still-' + require('../package.json').version + '-win-x64');
  const actual = await fs.promises.realpath(release), dist = await fs.promises.realpath(path.join(root, 'dist')); if (!actual.startsWith(dist + path.sep)) throw new Error('Unexpected release directory.');
  const source = new ModelManager(path.join(root, 'build-cache/ai/installed')), destination = path.join(actual, 'profile/ai');
  if (fs.existsSync(path.join(destination, 'ai-settings.json'))) throw new Error('Release already contains AI settings; preserving it.');
  let reused = false;
  if (process.env.STILL_AI_REUSE && !fs.existsSync(destination)) {
    const candidate = await fs.promises.realpath(process.env.STILL_AI_REUSE), allowed = ['models', 'engines', 'models.json', 'ai-settings.json'];
    if (!candidate.startsWith(dist + path.sep)) throw new Error('Reuse source must stay inside the release workspace.');
    const entries = await fs.promises.readdir(candidate);
    if (entries.length === allowed.length && entries.every(name => allowed.includes(name))) {
      await fs.promises.mkdir(path.dirname(destination), { recursive: true }); const parent = await fs.promises.realpath(path.dirname(destination)); if (!parent.startsWith(dist + path.sep)) throw new Error('Unexpected release destination.');
      await fs.promises.rename(candidate, path.join(parent, 'ai')); reused = true;
    }
  }
  await fs.promises.mkdir(destination, { recursive: true });
  if (!reused) for (const entry of ['models', 'engines']) await fs.promises.cp(path.join(source.root, entry), path.join(destination, entry), { recursive: true, force: false });
  const target = new ModelManager(destination);
  target.models = source.models.map(record => { const result = { ...record }; for (const key of ['model', 'projector']) if (result[key]) { const relative = path.relative(source.root, result[key]); if (relative.startsWith('..')) throw new Error('Unexpected source model path.'); result[key] = path.join(destination, relative); } return result; });
  for (const asset of catalog.model.files) { const file = path.join(destination, 'models', catalog.model.id, asset.name); if (await sha256(file) !== asset.sha256) throw new Error('Copied model integrity failed.'); }
  target.save(); new AISettings(destination).update({ provider: 'local', model: catalog.model.id, backend: 'auto', preload: false });
  console.log('PREPARED_AI_INSTALLED ' + destination); console.log('MODEL_AND_PROJECTOR_SHA256_VERIFIED');
}
install().catch(error => { console.error(error.stack); process.exitCode = 1; });
