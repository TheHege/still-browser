const { ipcMain, dialog, clipboard } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { AISettings } = require('./settings.cjs');
const { ModelManager } = require('./assets.cjs');
const { InferenceEngine } = require('./engine.cjs');
const { LocalAIProvider, GeminiProvider } = require('./provider.cjs');
const { ContextExtractionEngine, ImageProcessingEngine, extractPDF } = require('./context.cjs');
const { AIWindows } = require('./windows.cjs');
const { DocumentLibrary, EXTENSIONS } = require('./library.cjs');
const { WebSearch } = require('./web-search.cjs');
const { ScreenCapture } = require('./screen-capture.cjs');
const { SplitManager } = require('./split.cjs');
const { BrowserSearch } = require('./browser-search.cjs');
class StillAI {
  constructor(api) {
    this.api = api; this.subscribers = new Set(); this.root = path.join(api.directory, 'ai'); fs.mkdirSync(this.root, { recursive: true });
    this.settings = new AISettings(this.root); this.manager = new ModelManager(this.root, () => this.notify()); this.engine = new InferenceEngine(this.manager, () => this.settings.value);
    this.images = new ImageProcessingEngine(this.root); this.context = new ContextExtractionEngine(api, this.images);
    this.local = new LocalAIProvider(this.root, this.engine, this.manager, this.images, () => this.settings.value, () => api.openSide('still://ai/'));
    this.library = new DocumentLibrary(this.root, () => this.notify());
    this.split = new SplitManager(this.root, () => this.settings.value, this.library, () => this.notify()); this.library.split = this.split;
    this.browserSearch = new BrowserSearch(() => this.notify()); this.web = new WebSearch(() => this.settings.value, undefined, (provider, query, signal) => this.browserSearch.results(provider, query, signal)); this.local.knowledge = { library: this.library, web: this.web };
    this.gemini = new GeminiProvider({ open: url => api.openSide(url), desktop: api.desktop, openManagement: api.openManagement });
    this.providers = new Map([this.local, this.gemini].map(provider => [provider.id, provider]));
    this.windows = new AIWindows({ ...api, openProvider: provider => this.openProvider(provider) }, this.settings, () => this.notify());
    this.capture = new ScreenCapture({ enabled: this.settings.value.screenShortcut, images: this.images, attach: item => this.local.attach(item), notify: () => this.notify(), error: message => { this.assetError = message; this.notify(); }, blocked: () => Boolean(api.active()?.privateContext) });
    this.engine.on('state', () => this.notify()); this.local.on('state', () => this.notify()); this.local.on('delta', data => this.broadcast({ kind: 'delta', ...data }));
    ipcMain.handle('still:ai', async (event, action, payload) => {
      if (!this.trusted(event)) throw new Error('AI доступен только его собственному интерфейсу.');
      this.subscribers.add(event.sender); try { return { ok: true, data: await this.request(action, payload) }; } catch (error) { return { ok: false, error: error.message }; }
    });
  }
  trusted(event) { return event.senderFrame === event.sender.mainFrame && (this.windows.isToolbar(event) || this.api.trustedManagement(event) || (event.sender.session === this.api.managementSession() && /^still:\/\/ai\//.test(event.senderFrame.url))); }
  broadcast(data) { for (const wc of this.subscribers) if (!wc.isDestroyed()) wc.send('still:ai-event', data); else this.subscribers.delete(wc); }
  notify() { if (!this.local) return; this.broadcast({ kind: 'state', data: this.snapshot() }); this.api.publish(); }
  snapshot() { return { providers: [...this.providers.values()].map(provider => provider.describe()), settings: this.settings.value, split: this.split.snapshot(), searchVerification: this.browserSearch.snapshot(), library: this.library.snapshot(), capture: this.capture?.snapshot(), assets: this.manager.status(), engine: this.engine.status, hardware: this.engine.devices || null, chat: this.local.snapshot(), pip: Boolean(this.windows?.pip), error: this.assetError || '' }; }
  openProvider(id) { const provider = this.providers.get(id); if (!provider) throw new Error('Неизвестный AI провайдер.'); const previous = this.api.side()?.view.webContents.getURL(); if (previous?.startsWith('https://gemini.google.com/')) this.gemini.lastURL = previous; this.settings.update({ provider: id }); provider.open(); this.windows.place(); this.notify(); }
  async background(work) { this.assetError = ''; work().then(() => this.notify()).catch(error => { this.assetError = error.name === 'AbortError' ? 'Загрузка остановлена; можно продолжить.' : error.message; this.notify(); }); }
  async request(action, payload) {
    switch (action) {
      case 'state': this.engine.hardware().then(() => this.notify()); return this.snapshot();
      case 'provider': this.openProvider(payload); break;
      case 'settings-open': this.api.openManagement('ai'); break;
      case 'library-open': this.openProvider('local'); await this.api.side().view.webContents.executeJavaScript("document.getElementById('library-open')?.click()"); break;
      case 'screen-capture': await this.capture.quick(); break;
      case 'screen-region': await this.capture.start(); break;
      case 'search-verify': this.browserSearch.openVerification(); break;
      case 'split-download': await this.background(async () => { await this.split.install(); if (this.settings.value.splitEnabled) this.split.prepare(); }); break;
      case 'split-probe': await this.background(() => this.split.probe()); break;
      case 'split-prepare': if (!this.settings.value.splitEnabled || !this.split.installed()) throw new Error('Включи сплит и установи модель поиска в настройках AI.'); this.split.prepare(); break;
      case 'split-stop': await this.split.unload(); break;
      case 'split-delete': await this.split.removeModel(); break;
      case 'open-link': { const url = new URL(payload); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Можно открывать только обычные веб-ссылки.'); this.api.createTab(url.href); break; }
      case 'settings': {
        if (this.library.ocrRunning && Object.keys(payload || {}).some(key => ['model', 'backend', 'contextLength', 'maxTokens', 'gpuLayers'].includes(key))) throw new Error('Дождись распознавания изображения.');
        const inference = ['model', 'backend', 'contextLength', 'gpuLayers'].some(key => payload && key in payload && payload[key] !== this.settings.value[key]);
        if (inference && this.local.running) throw new Error('Сначала останови генерацию перед сменой модели.');
        if (payload?.model && !this.manager.models.some(model => model.id === payload.model)) throw new Error('Модель не установлена.');
        const splitChanged = ['splitEnabled', 'splitDevice'].some(key => payload && key in payload && payload[key] !== this.settings.value[key]);
        if (inference) { this.engine.recovery = null; await this.engine.unload(); } if (splitChanged) await this.split.unload();
        this.settings.update(payload); if (splitChanged && this.settings.value.splitEnabled) this.split.prepare(); if ('screenShortcut' in payload) this.capture.configure(this.settings.value.screenShortcut); if (!this.settings.value.internetEnabled) { this.web.cancel(); this.browserSearch.cancel(); } this.windows.apply(); this.notify(); break;
      }
      case 'model-download': { const id = payload || require('./catalog.json').model.id; if (!(require('./catalog.json').models || []).some(model => model.id === id)) throw new Error('Неизвестная модель каталога.'); await this.background(async () => { const model = await this.manager.installCatalog(id); if (!this.settings.value.model) this.settings.update({ model: model.id }); }); break; }
      case 'download-stop': this.manager.cancel(); break;
      case 'model-import': {
        const choice = await dialog.showOpenDialog(this.api.window(), { title: 'Выбери GGUF модели', properties: ['openFile'], filters: [{ name: 'GGUF', extensions: ['gguf'] }] }); if (choice.canceled) break;
        const projector = await dialog.showOpenDialog(this.api.window(), { title: 'Выбери совместимый vision projector (Отмена — текстовая модель)', properties: ['openFile'], filters: [{ name: 'GGUF mmproj', extensions: ['gguf'] }] });
        await this.background(async () => { const record = await this.manager.importModel(choice.filePaths[0], projector.canceled ? null : projector.filePaths[0]); if (!this.settings.value.model) this.settings.update({ model: record.id }); }); break;
      }
      case 'model-delete': if (this.local.running || this.library.ocrRunning) throw new Error('Сначала останови генерацию.'); await this.engine.unload(); await this.manager.remove(payload); if (this.settings.value.model === payload) this.settings.update({ model: this.manager.models[0]?.id || '' }); this.notify(); break;
      case 'model-load': if (this.library.ocrRunning) throw new Error('Дождись распознавания.'); await this.background(() => this.engine.ensure(this.local.model())); break;
      case 'model-unload': await this.engine.unload(); break;
      case 'chat-new': this.local.newChat(); break;
      case 'chat-select': this.local.select(payload); break;
      case 'chat-delete': this.local.delete(payload); break;
      case 'draft': this.local.draft(payload); break;
      case 'send': return this.local.send(payload);
      case 'regenerate': return this.local.send('', true);
      case 'edit': this.local.edit(payload); break;
      case 'stop': this.local.stop(); if (this.engine.status.state === 'loading') { this.manager.cancel(); await this.engine.unload(); } break;
      case 'copy': { const message = this.local.current().messages.find(row => row.id === payload && row.role === 'assistant'); if (!message) throw new Error('Ответ не найден.'); clipboard.writeText(message.text); break; }
      case 'context': this.local.attach(await this.context.attach(payload)); break;
      case 'image-add': {
        if (typeof payload?.base64 !== 'string' || payload.base64.length > 21000000 || !/^[a-z0-9+/=\r\n]+$/i.test(payload.base64)) throw new Error('Некорректное изображение.');
        const item = await this.images.add(Buffer.from(payload.base64, 'base64'), payload.name); this.local.attach(item); break;
      }
      case 'clipboard-image': { const image = clipboard.readImage(); if (image.isEmpty()) throw new Error('В буфере нет изображения.'); this.local.attach(await this.images.add(image.toPNG(), 'Из буфера обмена')); break; }
      case 'image-crop': { const original = this.local.current().draft.attachments.find(item => item.id === payload?.id && item.kind === 'image'); if (!original) throw new Error('Снимок не найден.'); const cropped = await this.images.crop(payload.id, payload.rectangle); this.local.detach(original.id); this.local.attach(cropped); break; }
      case 'attachment-preview': { const id = payload; const item = [...this.local.current().draft.attachments, ...this.local.current().messages.flatMap(message => message.attachments || [])].find(item => item.id === id); if (!item) throw new Error('Вложение не найдено.'); return item.kind === 'image' ? { ...item, dataURL: await this.images.url(id) } : item; }
      case 'attachment-remove': this.local.detach(payload); break;
      case 'library-import': {
        const choice = await dialog.showOpenDialog(this.api.window(), { title: 'Добавить в библиотеку AI — файлы сохраняются на устройстве', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Книги, документы и изображения', extensions: EXTENSIONS }] }); if (choice.canceled) break;
        const chat = this.local.current(); await this.background(async () => { for (const file of choice.filePaths.slice(0, 30)) { const row = await this.library.import(file); if (this.local.data.chats.includes(chat)) { chat.documentIds = [...new Set([...(chat.documentIds || []), row.id])].slice(0, 20); this.local.save(); } this.notify(); } }); break;
      }
      case 'library-select': {
        if (!Array.isArray(payload) || payload.length > 20 || payload.some(id => !this.library.records.some(row => row.id === id))) throw new Error('Выбери до 20 документов из библиотеки.');
        this.local.current().documentIds = [...new Set(payload)]; this.local.save(); this.notify(); break;
      }
      case 'library-preview': return this.library.preview(payload);
      case 'library-image': { const row = this.library.record(payload); if (!/^\.(png|jpe?g|webp)$/.test(row.extension)) throw new Error('Это не изображение.'); const image = await this.images.add(await fs.promises.readFile(this.library.original(payload)), row.name); try { return { title: row.name, dataURL: await this.images.url(image.id) }; } finally { await fs.promises.rm(this.images.file(image.id), { force: true }); } }
      case 'library-reindex': { const row = this.library.record(payload); if (['indexing', 'ocr'].includes(row.state)) throw new Error('Уже обрабатывается.'); row.state = 'indexing'; this.library.save(); this.library.enqueue(payload); break; }
      case 'library-remove': await this.library.remove(payload); for (const chat of this.local.data.chats) chat.documentIds = (chat.documentIds || []).filter(id => id !== payload); this.local.save(); this.notify(); break;
      case 'library-ocr': if (this.local.running || this.library.ocrRunning) throw new Error('Дождись ответа или останови его.'); this.ocrTask = this.library.recognize(payload, this.engine, this.local.model(), this.images); await this.background(() => this.ocrTask); break;
      case 'attach-files': {
        const choice = await dialog.showOpenDialog(this.api.window(), { title: 'Прикрепить к локальному AI', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Изображения, PDF и текст', extensions: ['png', 'jpg', 'jpeg', 'webp', 'pdf', 'txt', 'md'] }] }); if (choice.canceled) break;
        for (const file of choice.filePaths.slice(0, 8)) { const stat = await fs.promises.stat(file); if (stat.size > 32 * 1024 * 1024) throw new Error('Файл больше 32 МБ.'); const bytes = await fs.promises.readFile(file); if (/\.pdf$/i.test(file)) this.local.attach({ id: require('node:crypto').randomUUID(), kind: 'context', mode: 'pdf', title: path.basename(file), url: 'Локальный PDF', text: await extractPDF(bytes) }); else if (/\.(txt|md)$/i.test(file)) this.local.attach({ id: require('node:crypto').randomUUID(), kind: 'context', mode: 'file', title: path.basename(file), url: 'Локальный файл', text: bytes.toString('utf8').slice(0, 65000) }); else this.local.attach(await this.images.add(bytes, path.basename(file))); } break;
      }
      case 'pip-open': case 'pip-dock': case 'pip-minimize': case 'pip-maximize': this.windows.action(action); break;
      default: throw new Error('Неизвестная команда AI.');
    }
    return this.snapshot();
  }
  async dispose() { if (!this.disposing) this.disposing = (async () => { this.capture.dispose(); this.local.stop(); this.web.cancel(); this.browserSearch.dispose(); this.manager.cancel(); this.windows.dispose(); await this.split.dispose(); await this.engine.dispose(); await this.library.dispose(); if (this.ocrTask) await this.ocrTask; if (this.local.task) await this.local.task; })(); return this.disposing; }
}
module.exports = { StillAI };
