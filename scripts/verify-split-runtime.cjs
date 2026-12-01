const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const catalog = require('../src/ai/split-catalog.json');
function verify(root) {
  const file = path.join(root, 'build-cache/ai/openvino-runtime-verified.json'); if (!fs.existsSync(file)) throw new Error('Сначала выполни pnpm prepare:split для проверенного NPU runtime.');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')); if (manifest.archiveSha256 !== catalog.runtime.sha256 || manifest.version !== catalog.runtimeVersion) throw new Error('Манифест NPU runtime устарел. Повтори pnpm prepare:split.');
  const directory = path.join(path.dirname(path.dirname(require.resolve('openvino-node'))), 'bin'), allowed = new Set();
  for (const entry of manifest.files) { const target = path.resolve(directory, entry.name); if (!target.startsWith(directory + path.sep)) throw new Error('Неверный путь SDK.'); const hash = createHash('sha256').update(fs.readFileSync(target)).digest('hex'); if (hash !== entry.sha256) throw new Error('NPU runtime изменён: ' + entry.name); allowed.add(entry.name); }
  return allowed;
}
module.exports = { verify };
