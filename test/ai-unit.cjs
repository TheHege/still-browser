const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { createHash } = require('node:crypto');
const { validate, DEFAULTS, AISettings } = require('../src/ai/settings.cjs');
const { ModelManager, download } = require('../src/ai/assets.cjs');
const { LocalAIProvider } = require('../src/ai/provider.cjs');
const { sse, InferenceEngine } = require('../src/ai/engine.cjs');
function directory(t) { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'still-ai-test-')); t.after(() => { const resolved = fs.realpathSync(root), allowed = fs.realpathSync(os.tmpdir()) + path.sep + 'still-ai-test-'; assert.ok(resolved.startsWith(allowed)); fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }); return root; }
test('AI defaults are lazy, context is moderate and nullable PiP position round-trips', t => {
  assert.equal(DEFAULTS.preload, false); assert.equal(DEFAULTS.contextLength, 8192);
  const settings = new AISettings(directory(t)); settings.update({ pip: { x: null, y: null, backgroundOpacity: 0, opacity: 1, aiColor: '#ffffff' } });
  assert.equal(new AISettings(path.dirname(settings.file)).value.pip.backgroundOpacity, 0);
  assert.equal(new AISettings(path.dirname(settings.file)).value.pip.opacity, 1);
});
test('inference and native appearance settings reject arbitrary backends, unsafe colours and invalid budgets', () => {
  for (const payload of [{ backend: 'https://external.invalid' }, { contextLength: 1 }, { maxTokens: 9000 }, { temperature: NaN }, { model: '../secrets' }, { pip: { background: 'url(https://x)' } }, { pip: { opacity: 2 } }, { pip: { width: -5 } }]) assert.throws(() => validate(payload));
});
test('stream decoder preserves Unicode across split packets and accepts final usage frames', async () => {
  const encoded = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Привет"}}]}\n\ndata: {"usage":{"completion_tokens":1}}\n\ndata: [DONE]\n\n');
  const parts = (async function* () { for (let i = 0; i < encoded.length; i += 3) yield encoded.subarray(i, i + 3); })();
  const packets = []; for await (const packet of sse(parts)) packets.push(packet); assert.equal(packets[0].choices[0].delta.content, 'Привет'); assert.equal(packets[1].usage.completion_tokens, 1);
});
test('model downloads verify SHA-256 and fail closed on tampered files', async t => {
  const bytes = Buffer.from('GGUF-test-data'), root = directory(t); const server = http.createServer((_req, res) => res.end(bytes)); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); }); const url = 'http://127.0.0.1:' + server.address().port;
  const asset = { name: 'fixture', url, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const file = path.join(root, 'valid.gguf'); await download(asset, file); assert.equal(fs.readFileSync(file).toString(), bytes.toString());
  const bad = path.join(root, 'bad.gguf'); await assert.rejects(() => download({ ...asset, sha256: '0'.repeat(64) }, bad), /сумма/); assert.equal(fs.existsSync(bad), false);
});
test('imported GGUFs are copied, hashed and stored with portable registry paths', async t => {
  const root = directory(t), source = path.join(root, 'source.gguf'), bytes = Buffer.alloc(32); bytes.write('GGUF'); bytes.writeUInt32LE(3, 4); fs.writeFileSync(source, bytes);
  const manager = new ModelManager(path.join(root, 'managed')); const model = await manager.importModel(source, source);
  assert.equal(model.sha256.length, 64); assert.equal(model.projectorSha256.length, 64); assert.equal(model.vision, true);
  assert.equal(path.isAbsolute(JSON.parse(fs.readFileSync(manager.file))[0].model), false);
  assert.ok(fs.existsSync(new ModelManager(manager.root).models[0].model)); await manager.remove(model.id); assert.equal(manager.models.length, 0); assert.ok(fs.existsSync(source));
});
test('local provider sends only explicit attachments and editing replaces the selected request branch', async t => {
  let sent;
  const engine = { generate: async (messages, _model, token) => { sent = messages; token('Local result'); }, cancel() {} };
  const manager = { models: [{ id: 'model', projector: 'vision.gguf' }] }, images = { url: async () => 'data:image/jpeg;base64,AA==' };
  const provider = new LocalAIProvider(directory(t), engine, manager, images, () => ({ model: 'model' }));
  provider.attach({ id: 'context', kind: 'context', title: 'Explicit page', url: 'https://example.test', text: 'PAGE_DATA' });
  assert.equal(sent, undefined); provider.send('Question'); await provider.task; assert.ok(sent[1].content.includes('PAGE_DATA'));
  provider.current().messages.push({ id: 'corrupt-answer', role: 'assistant', text: '?'.repeat(64), state: 'stopped' }); provider.send('Next question'); await provider.task; assert.ok(!JSON.stringify(sent).includes('?'.repeat(32)));
  const user = provider.current().messages[0]; provider.edit(user.id); provider.send('Edited question'); await provider.task;
  assert.equal(provider.current().messages.length, 2); assert.equal(provider.current().messages[0].text, 'Edited question');
  provider.send('', true); await provider.task; assert.equal(provider.current().messages.length, 2);
  const reopened = new LocalAIProvider(path.dirname(provider.file), engine, manager, images, () => ({ model: 'model' })); assert.equal(reopened.current().messages.at(-1).text, 'Local result');
});
test('the engine contract permits only fixed localhost endpoints and does not expose generic fetch', () => {
  const engine = new InferenceEngine({}, () => ({})); assert.throws(() => engine.request('https://external.invalid')); assert.throws(() => engine.request('/files')); clearInterval(engine.timer);
});
