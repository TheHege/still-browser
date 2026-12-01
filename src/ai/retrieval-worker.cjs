const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs/promises');
const { retrieve } = require('./retrieval.cjs');
(async () => {
  if (workerData.preview) { const result = JSON.parse(await fs.readFile(workerData.preview, 'utf8')); parentPort.postMessage({ result: result.chunks.slice(0, 12).map(chunk => chunk.location + '\n' + chunk.text).join('\n\n') + (result.chunks.length > 12 ? '\n\n[Предпросмотр: первые 12 фрагментов. Поиск использует весь индекс.]' : '') }); return; }
  const documents = [], semantic = new Map(); let bytes = 0;
  for (const document of workerData.documents) {
    const stat = await fs.stat(document.index); if ((bytes += stat.size) > 120 * 1024 * 1024) throw new Error('Выбрано слишком много материала: выбери меньше книг (лимит индекса 120 МБ).');
    const record = { ...document, chunks: JSON.parse(await fs.readFile(document.index, 'utf8')).chunks }; documents.push(record);
    if (workerData.queryVector?.length === 384 && document.semantic) try {
      const metadata = JSON.parse(await fs.readFile(document.semantic.metadata, 'utf8'));
      if (metadata.revision !== document.semantic.revision || metadata.modelRevision !== document.semantic.modelRevision || metadata.dimension !== 384 || !Number.isInteger(metadata.completed) || metadata.completed < 0 || metadata.completed > record.chunks.length) continue;
      const vectors = await fs.readFile(document.semantic.vectors); if (vectors.length < metadata.completed * 384 * 4 || vectors.length > 48 * 1024 * 1024) continue;
      for (let i = 0; i < metadata.completed; i++) { let score = 0; for (let d = 0; d < 384; d++) score += workerData.queryVector[d] * vectors.readFloatLE((i * 384 + d) * 4); if (Number.isFinite(score) && score > 0) semantic.set(document.id + ':' + record.chunks[i].id, score); }
    } catch { /* A missing/stale semantic cache never disables lexical retrieval. */ }
  }
  parentPort.postMessage({ result: retrieve(documents, workerData.question, 6, workerData.budget, semantic) });
})().catch(error => parentPort.postMessage({ error: error.message }));
