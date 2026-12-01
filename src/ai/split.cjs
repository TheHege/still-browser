const fs = require('node:fs');
const path = require('node:path');
const { download, sha256 } = require('./assets.cjs');
const catalog = require('./split-catalog.json');
const abortError = () => new DOMException('Остановлено', 'AbortError');
function launch() {
  const script = path.join(__dirname, 'split-worker.cjs');
  if (process.versions.electron) return require('electron').utilityProcess.fork(script, [], { serviceName: 'Still semantic search', stdio: 'pipe' });
  const child = require('node:child_process').fork(script, [], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], serialization: 'advanced' }); child.postMessage = value => child.send(value); return child;
}
class SplitManager {
  constructor(directory, settings, library, changed = () => {}) {
    this.root = path.join(directory, 'split'); fs.mkdirSync(this.root, { recursive: true }); this.settings = settings; this.library = library; this.changed = changed;
    this.directory = path.join(this.root, catalog.model.id); this.state = { state: 'unloaded', device: null, devices: [], runtime: catalog.runtimeVersion, ramBytes: null, milliseconds: null, error: '', fallback: '', job: null }; this.child = null; this.requests = []; this.id = 0; this.epoch = 0; this.jobs = []; this.lastUsed = Date.now();
    this.timer = setInterval(() => { if (this.child && !this.state.job && !this.active && Date.now() - this.lastUsed > 5 * 60000) this.unload().catch(() => {}); }, 10000); this.timer.unref();
  }
  installed() { return catalog.model.files.every(file => { try { return fs.statSync(path.join(this.directory, file.name)).size === file.size; } catch { return false; } }); }
  snapshot() { return { ...this.state, installed: this.installed(), enabled: this.settings().splitEnabled, downloading: Boolean(this.downloadController), progress: this.progress || null, queued: this.jobs.length, model: catalog.model.name, modelBytes: catalog.model.files.reduce((n, file) => n + file.size, 0) }; }
  update(data) { Object.assign(this.state, data); this.changed(); }
  revision(row) { return row.indexRevision || row.hash; }
  files(id) { const directory = this.library.directory(id); return { index: path.join(directory, 'index.json'), vectors: path.join(directory, 'semantic.f32'), metadata: path.join(directory, 'semantic.json') }; }
  metadata(row) { try { const file = this.files(row.id), metadata = JSON.parse(fs.readFileSync(file.metadata, 'utf8')); if (metadata.revision === this.revision(row) && metadata.modelRevision === catalog.model.revision && metadata.dimension === catalog.model.dimension && metadata.completed <= metadata.total && metadata.completed >= 0 && fs.statSync(file.vectors).size >= metadata.completed * metadata.dimension * 4) return metadata; } catch {} return null; }
  async install() {
    if (this.downloadController) throw new Error('Модель поиска уже скачивается.');
    this.downloadController = new AbortController(); this.update({ error: '' });
    try { for (const asset of catalog.model.files) await download(asset, path.join(this.directory, asset.name), progress => { this.progress = progress; if (!this.progressTime || Date.now() - this.progressTime > 250) { this.progressTime = Date.now(); this.changed(); } }, this.downloadController.signal); this.verified = true; this.update({ state: 'unloaded' }); }
    finally { this.downloadController = null; this.progress = null; this.changed(); }
  }
  async verify() { if (this.verified) return; if (!this.installed()) throw new Error('Установи модель смыслового поиска в настройках AI → Сплит.'); for (const asset of catalog.model.files) if (await sha256(path.join(this.directory, asset.name)) !== asset.sha256) throw new Error('Повреждён файл модели поиска: ' + asset.name + '. Повтори загрузку.'); this.verified = true; }
  process() {
    if (this.child) return this.child; if (this.closed) throw new Error('AI закрывается.');
    const child = launch(); this.child = child; this.loaded = false; this.probed = false; this.lastUsed = Date.now(); this.tail = '';
    for (const stream of [child.stdout, child.stderr]) stream?.on('data', bytes => { this.tail = (this.tail + bytes.toString()).slice(-2000); });
    child.on('message', value => { if (this.active?.id !== value.id) return; const active = this.active; this.active = null; clearTimeout(active.timer); active.signal?.removeEventListener('abort', active.abort); this.lastUsed = Date.now(); if (value.rss) this.state.ramBytes = value.rss; value.error ? active.reject(new Error(value.error)) : active.resolve(value.data); this.drain(); });
    const failed = error => { if (this.child !== child) return; this.child = null; this.loaded = false; this.probed = false; if (this.active) { clearTimeout(this.active.timer); this.active.signal?.removeEventListener('abort', this.active.abort); this.active.reject(error); this.active = null; } for (const request of this.requests.splice(0)) { request.signal?.removeEventListener('abort', request.abort); request.reject(error); } this.update({ state: 'unloaded', ramBytes: null, error: error.name === 'AbortError' ? '' : error.message }); };
    child.once('error', failed); child.once('exit', code => failed(new Error('Процесс поиска завершился (' + code + '). Можно повторить запрос. ' + this.tail.slice(-400)))); return child;
  }
  rpc(action, data = {}, priority = 10, signal) {
    signal?.throwIfAborted(); this.process();
    return new Promise((resolve, reject) => { const request = { id: ++this.id, action, data, priority, resolve, reject, signal }; request.abort = () => { const index = this.requests.indexOf(request); if (index >= 0) { this.requests.splice(index, 1); reject(abortError()); } else if (this.active === request) this.kill(abortError()); }; signal?.addEventListener('abort', request.abort, { once: true }); this.requests.push(request); this.drain(); });
  }
  drain() { if (this.active || !this.requests.length || !this.child) return; this.requests.sort((a, b) => b.priority - a.priority); const request = this.requests.shift(); if (request.signal?.aborted) { request.reject(abortError()); return this.drain(); } this.active = request; request.timer = setTimeout(() => this.kill(new Error('Истекло время операции NPU. Проверь драйвер или выбери CPU для поиска.')), request.action === 'load' ? 180000 : 60000); this.child.postMessage({ id: request.id, action: request.action, data: request.data }); }
  kill(error = abortError()) {
    const child = this.child; this.child = null; this.loaded = false; this.probed = false; if (this.active) { clearTimeout(this.active.timer); this.active.signal?.removeEventListener('abort', this.active.abort); this.active.reject(error); this.active = null; } for (const request of this.requests.splice(0)) { request.signal?.removeEventListener('abort', request.abort); request.reject(error); }
    if (child) this.killing = new Promise(resolve => { const timer = setTimeout(resolve, 3000); child.once('exit', () => { clearTimeout(timer); resolve(); }); try { if (child.kill() === false) { clearTimeout(timer); resolve(); } } catch { clearTimeout(timer); resolve(); } });
    this.update({ state: 'unloaded', ramBytes: null });
  }
  async probe() {
    const result = await this.rpc('probe', {}, 100); this.probed = true;
    const requested = this.settings().splitDevice || 'auto', npu = result.devices.includes('NPU');
    const device = requested === 'cpu' ? 'CPU' : npu ? 'NPU' : requested === 'npu' ? null : 'CPU';
    this.update({ devices: result.devices, device, name: result.names[device] || '', fallback: requested !== 'cpu' && !npu ? 'NPU недоступен. Для смыслового поиска используется CPU.' : '', error: '' });
    if (!device) throw new Error('Intel NPU недоступен. Проверь драйвер или выбери «Авто / CPU».'); return result;
  }
  async ensure(signal) {
    signal?.throwIfAborted(); if (this.loaded) return;
    if (this.loading) { await this.loading; signal?.throwIfAborted(); return; }
    const epoch = this.epoch, valid = () => { signal?.throwIfAborted(); if (epoch !== this.epoch || this.closed) throw abortError(); };
    this.loading = (async () => { await this.verify(); valid(); if (!this.probed) await this.probe(); valid(); this.update({ state: 'loading', error: '' });
      try { await this.rpc('load', { directory: this.directory, device: this.state.device, cache: path.join(this.root, 'cache', this.state.device) }, 100, signal); }
      catch (error) { if (error.name === 'AbortError' || this.settings().splitDevice === 'npu' || this.state.device !== 'NPU') throw error; this.update({ device: 'CPU', fallback: 'NPU не смог загрузить модель. Для поиска используется CPU: ' + error.message }); await this.rpc('load', { directory: this.directory, device: 'CPU', cache: path.join(this.root, 'cache', 'CPU') }, 100, signal); }
      valid(); this.loaded = true; this.update({ state: 'ready' });
    })().finally(() => { this.loading = null; }); return this.loading;
  }
  async query(text, signal) {
    if (!this.settings().splitEnabled) return null; await this.ensure(signal); this.update({ state: 'query' });
    try { const result = await this.rpc('embed', { text, prefix: 'query' }, 100, signal); this.update({ milliseconds: result.milliseconds }); return { vector: result.vector, device: result.device, modelRevision: catalog.model.revision }; }
    finally { if (this.child) this.update({ state: this.state.job ? 'indexing' : 'ready' }); }
  }
  busy(id) { return this.state.job?.id === id || this.jobs.includes(id); }
  schedule(id) {
    const row = this.library.records.find(row => row.id === id); if (!this.settings().splitEnabled || !this.installed() || row?.state !== 'ready' || this.busy(id)) return;
    const metadata = this.metadata(row); if (metadata?.completed === row.chunks) return;
    this.jobs.push(id); this.changed(); if (!this.indexTask) this.indexTask = this.drainBooks().finally(() => { this.indexTask = null; });
  }
  prepare() { for (const row of this.library.records) if (row.state === 'ready') this.schedule(row.id); }
  async drainBooks() {
    const epoch = this.epoch;
    while (this.jobs.length && this.settings().splitEnabled && epoch === this.epoch && !this.closed) {
      const id = this.jobs.shift(), row = this.library.records.find(row => row.id === id); if (!row || row.state !== 'ready') continue;
      this.update({ job: { id, name: row.name, completed: 0, total: row.chunks }, error: '' });
      try {
        await this.ensure(); const revision = this.revision(row), files = this.files(id); let metadata = await this.rpc('index-start', { ...files, revision }, 0);
        while (metadata.completed < metadata.total) {
          if (epoch !== this.epoch || !this.settings().splitEnabled || this.revision(row) !== revision) throw abortError();
          this.update({ state: 'indexing', job: { id, name: row.name, completed: metadata.completed, total: metadata.total } });
          metadata = await this.rpc('index-step', { revision }, 0); if (metadata.count) this.state.milliseconds = Math.round(metadata.milliseconds / metadata.count);
          await new Promise(resolve => setImmediate(resolve));
        }
        await this.rpc('index-end', {}, 0);
        row.semantic = { completed: metadata.completed, total: metadata.total, truncated: metadata.truncated, revision, modelRevision: catalog.model.revision }; this.library.save();
      } catch (error) { if (error.name !== 'AbortError') this.update({ error: error.message }); }
      finally { this.update({ job: null, state: this.child ? 'ready' : 'unloaded' }); }
    }
  }
  async unload() { this.epoch++; this.jobs = []; this.downloadController?.abort(); this.kill(); if (this.indexTask) await this.indexTask; if (this.loading) await this.loading.catch(() => {}); if (this.killing) await this.killing; this.update({ job: null }); }
  async removeModel() { if (this.downloadController) throw new Error('Дождись остановки загрузки модели поиска.'); await this.unload(); const directory = await fs.promises.realpath(this.directory), root = await fs.promises.realpath(this.root); if (!directory.startsWith(root + path.sep)) throw new Error('Недопустимая папка модели поиска.'); await fs.promises.rm(directory, { recursive: true }); this.verified = false; this.changed(); }
  async dispose() { this.closed = true; clearInterval(this.timer); await this.unload(); }
}
module.exports = { SplitManager };
