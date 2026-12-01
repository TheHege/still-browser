const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { createGunzip } = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { download, sha256 } = require('../src/ai/assets.cjs');
const catalog = require('../src/ai/split-catalog.json');
async function run() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Подготовка этого выпуска поддерживает Windows x64.');
  const root = path.resolve(__dirname, '..'), cache = path.join(root, 'build-cache/ai');
  const archive = await download(catalog.runtime, path.join(cache, catalog.runtime.name));
  const entry = require.resolve('openvino-node'), packageRoot = path.dirname(path.dirname(entry)), destination = path.join(packageRoot, 'bin');
  if (!destination.startsWith(path.join(root, 'node_modules') + path.sep)) throw new Error('Папка SDK должна находиться в node_modules этого проекта.');
  const tar = createRequire(entry)('tar-fs'); const manifest = [];
  await pipeline(fs.createReadStream(archive), createGunzip(), tar.extract(destination, {
    map(header) { const target = path.resolve(destination, header.name); if (target !== destination && !target.startsWith(destination + path.sep)) throw new Error('Недопустимый путь в SDK.'); if (!['file', 'directory'].includes(header.type)) throw new Error('Ссылки в SDK не разрешены.'); if (header.type === 'file') manifest.push(path.relative(destination, target)); return header; }
  }));
  const files = []; for (const name of manifest) files.push({ name: name.replaceAll('\\', '/'), sha256: await sha256(path.join(destination, name)) });
  fs.writeFileSync(path.join(cache, 'openvino-runtime-verified.json'), JSON.stringify({ version: catalog.runtimeVersion, archiveSha256: catalog.runtime.sha256, files }, null, 2));
  const model = path.join(cache, 'split-model'); for (const asset of catalog.model.files) { await download(asset, path.join(model, asset.name), value => { if (!run.last || Date.now() - run.last > 1000) { run.last = Date.now(); console.log(value.name + ': ' + Math.round(value.loaded / value.total * 100) + '%'); } }); }
  console.log('STILL_SPLIT_SDK_AND_MODEL_VERIFIED', manifest.length, 'runtime files');
}
run().catch(error => { console.error(error.stack); process.exitCode = 1; });
