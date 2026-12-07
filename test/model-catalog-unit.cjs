const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const { createHash } = require('node:crypto');
const catalog = require('../src/ai/catalog.json');
const { ModelManager } = require('../src/ai/assets.cjs');

test('catalog pins all four new models, every Qwen shard and compatible vision files', () => {
  assert.equal(catalog.models.length, 5);
  const qwen = catalog.models.find(row => row.id.startsWith('qwen4'));
  assert.equal(qwen.files.filter(file => file.role === 'model').length, 3);
  assert.ok(qwen.files.reduce((sum, file) => sum + file.size, 0) > 30e9);
  assert.equal(catalog.models.find(row => row.id.startsWith('bolt-e2b')).files.some(file => file.role === 'projector'), false);
  for (const model of catalog.models) for (const file of model.files) {
    assert.match(file.url, new RegExp('/resolve/' + model.revision + '/'));
    assert.match(file.sha256, /^[a-f0-9]{64}$/);
    assert.ok(file.size > 0);
  }
});

test('multi-file install commits only verified complete models and survives profile relocation', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'still-catalog-'));
  const bytes = Buffer.alloc(32); bytes.write('GGUF'); bytes.writeUInt32LE(3, 4);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const server = http.createServer((_req, response) => response.end(bytes));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const entry = { id: 'fixture-shards', name: 'Fixture', revision: 'fixture', files: ['part-00001-of-00002.gguf', 'part-00002-of-00002.gguf', 'vision.gguf'].map((name, index) => ({ name, url: url + name, size: bytes.length, sha256: digest, role: index === 2 ? 'projector' : 'model' })) };
  catalog.models.push(entry);
  t.after(() => { catalog.models.splice(catalog.models.indexOf(entry), 1); server.closeAllConnections(); server.close(); const resolved = fs.realpathSync(root); assert.ok(resolved.startsWith(fs.realpathSync(os.tmpdir()) + path.sep + 'still-catalog-')); fs.rmSync(resolved, { recursive: true, force: true }); });
  const manager = new ModelManager(path.join(root, 'profile'));
  await assert.rejects(manager.installCatalog('../../arbitrary'), /каталога/);
  entry.files[2].sha256 = '0'.repeat(64);
  await assert.rejects(manager.installCatalog(entry.id), /сумма/);
  assert.equal(manager.models.length, 0);
  entry.files[2].sha256 = digest;
  const model = await manager.installCatalog(entry.id);
  assert.equal(model.shards.length, 2); assert.equal(model.vision, true);
  const saved = JSON.parse(fs.readFileSync(manager.file)); assert.equal(path.isAbsolute(saved[0].shards[0]), false);
  const moved = path.join(root, 'moved'); fs.renameSync(manager.root, moved);
  const reopened = new ModelManager(moved); assert.equal(reopened.status().models[0].installed, true);
  fs.unlinkSync(reopened.models[0].shards[1]); assert.equal(reopened.status().models[0].installed, false);
});
