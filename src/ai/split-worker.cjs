// Native OpenVINO stays in a separate process; a driver failure cannot terminate Still.
const fs = require('node:fs');
const path = require('node:path');
const catalog = require('./split-catalog.json');
let ov, core, compiled, infer, tokenizer, loadedDirectory, loadedDevice, book;
const post = value => process.parentPort ? process.parentPort.postMessage(value) : process.send(value);
function runtime() { if (!ov) { ov = require('openvino-node').addon; core = new ov.Core(); } return core; }
function atomic(file, value) { fs.writeFileSync(file + '.tmp', JSON.stringify(value)); fs.renameSync(file + '.tmp', file); }
function normalized(values) { const norm = Math.hypot(...values); if (!Number.isFinite(norm) || norm < 1e-9 || !values.every(Number.isFinite)) throw new Error('Модель поиска вернула некорректный вектор.'); return values.map(value => value / norm); }
function staticXML(xml) {
  let changed = 0;
  const result = xml.replace(/<layer\b[^>]*type="Parameter"[\s\S]*?<\/layer>/g, block => { if (!/name="(input_ids|attention_mask|token_type_ids)"/.test(block)) throw new Error('Неизвестный вход модели поиска.'); let n = 0; changed++; return block.replace('shape="?,?"', `shape="1,${catalog.model.tokens}"`).replace(/<dim>-1<\/dim>/g, () => `<dim>${n++ === 0 ? 1 : catalog.model.tokens}</dim>`); });
  if (changed !== 3) throw new Error('Неожиданная структура закреплённой модели поиска.'); return result;
}
function load({ directory, device, cache }) {
  if (compiled && loadedDirectory === directory && loadedDevice === device) return;
  runtime(); const xml = staticXML(fs.readFileSync(path.join(directory, 'openvino_model.xml'), 'utf8'));
  fs.mkdirSync(cache, { recursive: true }); const staticFile = path.join(cache, 'e5-static-512.xml'); fs.writeFileSync(staticFile, xml);
  const model = core.readModelSync(staticFile, path.join(directory, 'openvino_model.bin'));
  const start = Date.now(); compiled = core.compileModelSync(model, device, { CACHE_DIR: cache, PERFORMANCE_HINT: 'LATENCY' }); infer = compiled.createInferRequest();
  const { Tokenizer } = require('@huggingface/tokenizers'); tokenizer = new Tokenizer(JSON.parse(fs.readFileSync(path.join(directory, 'tokenizer.json'))), JSON.parse(fs.readFileSync(path.join(directory, 'tokenizer_config.json'))));
  loadedDirectory = directory; loadedDevice = device; return { loadMS: Date.now() - start };
}
function embed(text, prefix) {
  if (!infer) throw new Error('Модель смыслового поиска не загружена.');
  const maximum = catalog.model.tokens, dimension = catalog.model.dimension, encoded = tokenizer.encode(prefix + ': ' + text).ids;
  const ids = encoded.slice(0, maximum); if (encoded.length > maximum) ids[maximum - 1] = 2;
  const count = ids.length, padded = BigInt64Array.from(Array.from({ length: maximum }, (_, i) => BigInt(ids[i] ?? 1))), mask = BigInt64Array.from(Array.from({ length: maximum }, (_, i) => i < count ? 1n : 0n));
  const result = infer.infer({ input_ids: new ov.Tensor('i64', [1, maximum], padded), attention_mask: new ov.Tensor('i64', [1, maximum], mask), token_type_ids: new ov.Tensor('i64', [1, maximum], new BigInt64Array(maximum)) });
  const output = Object.values(result)[0], shape = output.getShape(), values = output.data, vector = Array(dimension).fill(0);
  if (shape.at(-1) !== dimension || shape[0] !== 1) throw new Error('Неожиданный размер вектора поиска.');
  if (shape.length === 2) for (let d = 0; d < dimension; d++) vector[d] = values[d];
  else if (shape.length === 3) for (let token = 0; token < count; token++) for (let d = 0; d < dimension; d++) vector[d] += values[token * dimension + d] / count;
  else throw new Error('Неожиданный выход модели поиска.');
  return { vector: normalized(vector), truncated: encoded.length > maximum };
}
async function handle(action, data) {
  if (action === 'probe') { runtime(); const devices = core.getAvailableDevices(); const names = {}; for (const device of devices.filter(device => ['CPU', 'NPU'].includes(device))) names[device] = String(core.getProperty(device, 'FULL_DEVICE_NAME')); return { devices, names, runtime: catalog.runtimeVersion }; }
  if (action === 'load') return load(data);
  if (action === 'embed') {
    if (typeof data.text !== 'string' || data.text.length > 32000 || !['query', 'passage'].includes(data.prefix)) throw new Error('Некорректный запрос смыслового поиска.');
    const started = Date.now(), result = embed(data.text, data.prefix); return { ...result, milliseconds: Date.now() - started, device: loadedDevice };
  }
  if (action === 'index-start') {
    const size = fs.statSync(data.index).size; if (size > 80 * 1024 * 1024) throw new Error('Индекс книги слишком большой.');
    const parsed = JSON.parse(fs.readFileSync(data.index, 'utf8')); if (!Array.isArray(parsed.chunks) || parsed.chunks.length > 25000) throw new Error('Слишком много фрагментов в книге.');
    let metadata; try { metadata = JSON.parse(fs.readFileSync(data.metadata, 'utf8')); } catch {}
    const valid = metadata && metadata.revision === data.revision && metadata.modelRevision === catalog.model.revision && metadata.dimension === catalog.model.dimension && metadata.total === parsed.chunks.length && Number.isInteger(metadata.completed) && metadata.completed >= 0 && metadata.completed <= parsed.chunks.length && fs.existsSync(data.vectors) && fs.statSync(data.vectors).size >= metadata.completed * catalog.model.dimension * 4;
    book = { ...data, metadataPath: data.metadata, chunks: parsed.chunks, metadata: valid ? metadata : { revision: data.revision, modelRevision: catalog.model.revision, dimension: catalog.model.dimension, total: parsed.chunks.length, completed: 0, truncated: 0 } };
    if (!valid) { fs.writeFileSync(data.vectors, Buffer.alloc(0)); atomic(data.metadata, book.metadata); }
    return { ...book.metadata };
  }
  if (action === 'index-step') {
    if (!book || book.revision !== data.revision) throw new Error('Подготовка книги прервана. Повтори её.');
    const start = Date.now(), first = book.metadata.completed, last = Math.min(book.chunks.length, first + 8), buffer = Buffer.alloc((last - first) * catalog.model.dimension * 4);
    for (let i = first; i < last; i++) { const result = embed(book.chunks[i].text, 'passage'); if (result.truncated) book.metadata.truncated++; for (let d = 0; d < catalog.model.dimension; d++) buffer.writeFloatLE(result.vector[d], ((i - first) * catalog.model.dimension + d) * 4); }
    const handle = fs.openSync(book.vectors, 'r+'); try { fs.writeSync(handle, buffer, 0, buffer.length, first * catalog.model.dimension * 4); } finally { fs.closeSync(handle); }
    book.metadata.completed = last; atomic(book.metadataPath, book.metadata);
    return { ...book.metadata, milliseconds: Date.now() - start, count: last - first, device: loadedDevice };
  }
  if (action === 'index-end') { book = null; return {}; }
  throw new Error('Недопустимая команда процесса поиска.');
}
let queue = Promise.resolve();
const receive = value => { queue = queue.then(async () => { try { const data = await handle(value.action, value.data); post({ id: value.id, data, rss: process.memoryUsage().rss }); } catch (error) { post({ id: value.id, error: error.message }); } }); };
if (process.parentPort) process.parentPort.on('message', event => receive(event.data)); else process.on('message', receive);
module.exports = { normalized, staticXML };
