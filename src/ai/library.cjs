const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { Worker } = require('node:worker_threads');
const EXTENSIONS = ['pdf', 'docx', 'pptx', 'xlsx', 'txt', 'md', 'csv', 'json', 'png', 'jpg', 'jpeg', 'webp'];
function atomic(file, data) { fs.writeFileSync(file + '.tmp', JSON.stringify(data)); fs.renameSync(file + '.tmp', file); }
class DocumentLibrary {
  constructor(directory, changed = () => {}) {
    this.root = path.join(directory, 'library'); fs.mkdirSync(this.root, { recursive: true }); this.file = path.join(this.root, 'history.json'); this.changed = changed; this.jobs = new Set(); this.queue = Promise.resolve(); this.closed = false; this.ocrRunning = null;
    this.records = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : [];
    for (const row of this.records) if (['indexing', 'ocr'].includes(row.state)) { row.state = 'error'; row.error = 'Обработка прервалась при закрытии. Нажми «Повторить».'; }
  }
  save() { atomic(this.file, this.records); this.changed(); }
  snapshot() { return { documents: this.records.map(({ hash, ...row }) => ({ ...row, indexRevision: row.indexRevision || hash })), busy: this.records.some(row => ['indexing', 'ocr'].includes(row.state)), ocrRunning: this.ocrRunning }; }
  record(id) { const row = this.records.find(row => row.id === id); if (!row) throw new Error('Документ не найден.'); return row; }
  directory(id) { this.record(id); if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Неверный документ.'); return path.join(this.root, id); }
  original(id) { const row = this.record(id); return path.join(this.directory(id), 'original' + row.extension); }
  worker(script, data, signal) {
    if (this.closed) return Promise.reject(new Error('Библиотека закрывается.'));
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted(); const worker = new Worker(path.join(__dirname, script), { workerData: data, resourceLimits: { maxOldGenerationSizeMb: 768 } }); this.jobs.add(worker); let settled = false;
      const finish = (error, result) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); this.jobs.delete(worker); worker.terminate(); error ? reject(error) : resolve(result); };
      const abort = () => finish(new DOMException('Остановлено', 'AbortError')); const timer = setTimeout(() => finish(new Error('Обработка слишком долгая. Раздели документ на части.')), 180000);
      signal?.addEventListener('abort', abort, { once: true });
      worker.on('message', value => { if (value.progress) { const row = this.records.find(row => this.original(row.id) === data.file); if (row) { row.progress = value.progress; this.changed(); } } else if (value.error) finish(new Error(value.error)); else finish(null, value.result); });
      worker.on('error', error => finish(error)); worker.on('exit', code => { if (!settled) finish(new Error('Обработка документа прервана (' + code + ').')); });
    });
  }
  async import(file) {
    const extension = path.extname(file).toLowerCase(); if (!EXTENSIONS.includes(extension.slice(1))) throw new Error('Поддерживаются PDF, DOCX, PPTX, XLSX, текст и изображения. Старые DOC/XLS/PPT сохрани в новом формате.');
    const stat = await fs.promises.stat(file); if (!stat.isFile() || stat.size > 100 * 1024 * 1024 || !stat.size) throw new Error('Нужен файл от 1 байта до 100 МБ.');
    if (this.records.length >= 500) throw new Error('В библиотеке уже 500 файлов.');
    const id = randomUUID(), directory = path.join(this.root, id); await fs.promises.mkdir(directory);
    try {
      const destination = path.join(directory, 'original' + extension); await fs.promises.copyFile(file, destination, fs.constants.COPYFILE_EXCL);
      if ((await fs.promises.stat(destination)).size !== stat.size) throw new Error('Файл изменился во время загрузки. Повтори импорт.');
      const hash = await new Promise((resolve, reject) => { const hash = createHash('sha256'), stream = fs.createReadStream(destination); stream.on('data', bytes => hash.update(bytes)); stream.on('end', () => resolve(hash.digest('hex'))); stream.on('error', reject); });
      const duplicate = this.records.find(row => row.hash === hash); if (duplicate) { await fs.promises.rm(destination); await fs.promises.rmdir(directory); return duplicate; }
      const row = { id, name: path.basename(file).slice(0, 200), extension, size: stat.size, hash, importedAt: Date.now(), state: 'indexing', progress: 'В очереди', chunks: 0 };
      this.records.push(row); this.save(); this.enqueue(id); return row;
    } catch (error) { // Only the newly created, fixed UUID directory belongs to this import.
      await fs.promises.rm(path.join(directory, 'original' + extension), { force: true }); await fs.promises.rmdir(directory).catch(() => {}); throw error;
    }
  }
  enqueue(id) { this.queue = this.queue.catch(() => {}).then(() => this.index(id)); return this.queue; }
  async index(id) {
    if (this.closed) return; const row = this.record(id); row.state = 'indexing'; row.error = ''; this.save();
    try {
      if (/^\.(png|jpe?g|webp)$/.test(row.extension)) { row.state = 'image'; row.progress = 'Нажми «Распознать», чтобы искать по тексту изображения.'; }
      else {
        const result = await this.worker('document-worker.cjs', { file: this.original(id), extension: row.extension });
        await fs.promises.writeFile(path.join(this.directory(id), 'index.json'), JSON.stringify(result));
        Object.assign(row, { state: 'ready', indexRevision: randomUUID(), chunks: result.chunks.length, pages: result.pages, characters: result.characters, warning: result.warning, progress: '' });
      }
    } catch (error) { row.state = 'error'; row.error = error.message; }
    this.save(); if (row.state === 'ready') this.split?.schedule(id);
  }
  async search(ids, question, budget, signal, options = {}) {
    const records = ids.map(id => this.record(id)).filter(row => row.state === 'ready'), documents = records.map(row => ({ id: row.id, name: row.name, index: path.join(this.directory(row.id), 'index.json') }));
    let semantic, warning = '';
    if (documents.length && this.split?.settings().splitEnabled) {
      try {
        const indexed = records.filter(row => this.split.metadata(row)?.completed > 0);
        if (indexed.length) {
          semantic = await this.split.query(question, signal);
          for (const document of documents) { const row = indexed.find(row => row.id === document.id); if (row) document.semantic = { ...this.split.files(row.id), revision: this.split.revision(row), modelRevision: semantic.modelRevision }; }
          if (records.some(row => this.split.metadata(row)?.completed < row.chunks || !this.split.metadata(row))) warning = 'Смысловой индекс готов частично; для остальных фрагментов используется поиск по словам.';
        } else warning = 'Смысловой индекс ещё не подготовлен. Сейчас используется поиск по словам; подготовь библиотеку в настройках AI → Сплит.';
      } catch (error) { if (signal?.aborted) throw error; warning = 'Смысловой поиск недоступен, использован поиск по словам: ' + error.message; }
    }
    const sources = documents.length ? await this.worker('retrieval-worker.cjs', { documents, question, budget, queryVector: semantic?.vector }, signal) : [];
    return options.details ? { sources, warning, device: semantic?.device || null } : sources;
  }
  async preview(id) {
    const row = this.record(id); if (row.state !== 'ready') return { title: row.name, text: row.error || row.progress || 'Документ ещё не готов.' };
    const result = await this.worker('retrieval-worker.cjs', { preview: path.join(this.directory(id), 'index.json') });
    return { title: row.name, text: result };
  }
  async remove(id) {
    const row = this.record(id); if (['indexing', 'ocr'].includes(row.state) || this.split?.busy(id)) throw new Error('Дождись обработки документа или останови подготовку смыслового индекса.');
    const directory = await fs.promises.realpath(this.directory(id)), root = await fs.promises.realpath(this.root);
    if (!directory.startsWith(root + path.sep)) throw new Error('Некорректный путь документа.');
    await fs.promises.rm(directory, { recursive: true }); this.records = this.records.filter(row => row.id !== id); this.save();
  }
  async recognize(id, engine, model, images) {
    if (this.ocrRunning) throw new Error('Уже идёт распознавание.');
    const row = this.record(id); if (!/^\.(png|jpe?g|webp)$/.test(row.extension)) throw new Error('Для PDF-скана загрузи нужные страницы как изображения.');
    if (!model.projector) throw new Error('Распознавание требует модели с vision projector.');
    this.ocrRunning = id; row.state = 'ocr'; row.error = ''; this.save(); let image;
    try {
      image = await images.add(await fs.promises.readFile(this.original(id)), row.name); let text = '';
      await engine.generate([{ role: 'user', content: [{ type: 'text', text: 'Transcribe ALL visible text in this image in its original language. Preserve numbers, headings and paragraphs. Output only the transcription. Do not invent missing text. If there is no readable text say NO_READABLE_TEXT.' }, { type: 'image_url', image_url: { url: await images.url(image.id) } }] }], model, token => { text += token; });
      if (!text.trim() || text.includes('NO_READABLE_TEXT')) throw new Error('Читаемый текст не найден.');
      const chunks = []; for (let start = 0; start < text.length; start += 1100) chunks.push({ id: chunks.length, location: 'Распознано AI — проверь по оригиналу', text: text.slice(start, start + 1350) });
      await fs.promises.writeFile(path.join(this.directory(id), 'index.json'), JSON.stringify({ chunks }));
      Object.assign(row, { state: 'ready', indexRevision: randomUUID(), chunks: chunks.length, characters: text.length, progress: '', warning: 'AI-распознавание может ошибаться или обрезать длинный текст. Проверь предпросмотр.' });
    } catch (error) { row.state = 'error'; row.error = error.message; }
    finally { if (image) await fs.promises.rm(images.file(image.id), { force: true }); this.ocrRunning = null; this.save(); if (row.state === 'ready') this.split?.schedule(id); }
  }
  async dispose() { this.closed = true; await Promise.all([...this.jobs].map(worker => worker.terminate())); await this.queue; }
}
module.exports = { DocumentLibrary, EXTENSIONS };
