const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const catalog = require('./catalog.json');
const run = (file, args, options = {}) => new Promise((resolve, reject) => execFile(file, args, { windowsHide: true, timeout: 30000, maxBuffer: 1000000, ...options }, (error, stdout) => error ? reject(error) : resolve(stdout)));
async function sha256(file) { const hash = createHash('sha256'); for await (const part of fs.createReadStream(file)) hash.update(part); return hash.digest('hex'); }
async function download(asset, target, progress = () => {}, signal) {
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  if (fs.existsSync(target) && (await fs.promises.stat(target)).size === asset.size && await sha256(target) === asset.sha256) return target;
  const partial = target + '.part'; let offset = fs.existsSync(partial) ? (await fs.promises.stat(partial)).size : 0;
  let response = await fetch(asset.url, { headers: offset ? { Range: 'bytes=' + offset + '-' } : {}, signal });
  if (response.status === 416) { await fs.promises.unlink(partial); offset = 0; response = await fetch(asset.url, { signal }); }
  if (!response.ok) throw new Error('Загрузка: HTTP ' + response.status);
  if (offset && (response.status !== 206 || !response.headers.get('content-range')?.startsWith('bytes ' + offset + '-'))) { offset = 0; }
  const handle = await fs.promises.open(partial, offset ? 'a' : 'w'); let loaded = offset;
  try { for await (const bytes of response.body) { signal?.throwIfAborted(); await handle.write(bytes); loaded += bytes.length; progress({ name: asset.name, loaded, total: asset.size }); } } finally { await handle.close(); }
  if ((await fs.promises.stat(partial)).size !== asset.size || await sha256(partial) !== asset.sha256) { await fs.promises.unlink(partial); throw new Error('Контрольная сумма не совпала. Файл не используется.'); }
  await fs.promises.rename(partial, target); return target;
}
async function gguf(file) { const h = await fs.promises.open(file, 'r'); const buffer = Buffer.alloc(8); try { await h.read(buffer, 0, 8, 0); } finally { await h.close(); } if (buffer.toString('ascii', 0, 4) !== 'GGUF' || ![2, 3].includes(buffer.readUInt32LE(4))) throw new Error('Файл не является поддерживаемым GGUF.'); }
class ModelManager {
  constructor(directory, notify = () => {}) { this.root = directory; this.notify = notify; this.file = path.join(directory, 'models.json'); fs.mkdirSync(directory, { recursive: true }); this.models = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : []; for (const row of this.models) for (const key of ['model', 'projector']) if (row[key]) { const candidate = path.isAbsolute(row[key]) ? row[key] : path.resolve(this.root, row[key]); const moved = path.join(this.root, 'models', row.id, path.basename(row[key])); row[key] = !fs.existsSync(candidate) && fs.existsSync(moved) ? moved : candidate; } this.progress = null; this.controller = null; }
  save() { const temporary = this.file + '.tmp'; const records = this.models.map(row => { const result = { ...row }; for (const key of ['model', 'projector']) if (result[key]?.startsWith(path.resolve(this.root) + path.sep)) result[key] = path.relative(this.root, result[key]); return result; }); fs.writeFileSync(temporary, JSON.stringify(records, null, 2)); fs.renameSync(temporary, this.file); this.notify(); }
  status() { return { models: this.models.map(row => ({ ...row, installed: fs.existsSync(row.model) && (!row.projector || fs.existsSync(row.projector)) })), catalog: catalog.model, progress: this.progress, busy: Boolean(this.controller), engineVersion: catalog.version }; }
  async task(work) { if (this.controller) throw new Error('Дождись текущей загрузки или останови её.'); this.controller = new AbortController(); try { return await work(this.controller.signal); } finally { this.controller = null; this.progress = null; this.notify(); } }
  update(progress) { this.progress = progress; if (!this.lastEvent || Date.now() - this.lastEvent > 250) { this.lastEvent = Date.now(); this.notify(); } }
  async installDefault() { return this.task(async signal => { const directory = path.join(this.root, 'models', catalog.model.id); const files = {}; for (const asset of catalog.model.files) { files[asset.role] = await download(asset, path.join(directory, asset.name), value => this.update(value), signal); await gguf(files[asset.role]); } const record = { id: catalog.model.id, name: catalog.model.name, ...files, bytes: catalog.model.files.reduce((sum, f) => sum + f.size, 0), verified: true, vision: true }; this.models = this.models.filter(row => row.id !== record.id).concat(record); this.save(); return record; }); }
  async importModel(model, projector) { return this.task(async () => {
    await gguf(model); if (projector) await gguf(projector);
    const id = randomUUID(), directory = path.join(this.root, 'models', id); await fs.promises.mkdir(directory, { recursive: true });
    const record = { id, name: path.basename(model), model: path.join(directory, 'model.gguf'), projector: projector ? path.join(directory, 'mmproj.gguf') : null, bytes: (await fs.promises.stat(model)).size + (projector ? (await fs.promises.stat(projector)).size : 0), verified: false, vision: Boolean(projector) };
    await fs.promises.copyFile(model, record.model); record.sha256 = await sha256(record.model);
    if (projector) { await fs.promises.copyFile(projector, record.projector); record.projectorSha256 = await sha256(record.projector); }
    this.models.push(record); this.save(); return record;
  }); }
  async remove(id) { if (this.controller) throw new Error('Дождись загрузки.'); const record = this.models.find(row => row.id === id); if (!record) throw new Error('Модель не найдена.'); const target = await fs.promises.realpath(path.dirname(record.model)), allowed = await fs.promises.realpath(path.join(this.root, 'models')); if (!target.startsWith(allowed + path.sep)) throw new Error('Недопустимая папка модели.'); await fs.promises.rm(target, { recursive: true, force: true }); this.models = this.models.filter(row => row.id !== id); this.save(); }
  async ensureRuntime(backend) {
    if (!catalog.runtimes[backend]) throw new Error('Недопустимый backend.');
    const directory = path.join(this.root, 'engines', catalog.version, backend), executable = path.join(directory, 'llama-server.exe');
    if (fs.existsSync(executable) && fs.existsSync(path.join(directory, 'verified.json'))) return executable;
    await this.task(async signal => {
      await fs.promises.mkdir(directory, { recursive: true });
      for (const asset of catalog.runtimes[backend]) {
        const zip = await download(asset, path.join(this.root, 'downloads', asset.name), value => this.update(value), signal);
        await run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', 'Add-Type -AssemblyName System.IO.Compression.FileSystem; $stillBase=[IO.Path]::GetFullPath($env:STILL_AI_ENGINE)+[IO.Path]::DirectorySeparatorChar; $stillZip=[IO.Compression.ZipFile]::OpenRead($env:STILL_AI_ZIP); try { foreach($stillEntry in $stillZip.Entries) { if(!$stillEntry.Name){continue}; $stillTarget=[IO.Path]::GetFullPath([IO.Path]::Combine($stillBase,$stillEntry.FullName)); if(!$stillTarget.StartsWith($stillBase,[StringComparison]::OrdinalIgnoreCase)){throw "Invalid archive path"}; [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($stillTarget)) | Out-Null; [IO.Compression.ZipFileExtensions]::ExtractToFile($stillEntry,$stillTarget,$true) } } finally {$stillZip.Dispose()}'], { timeout: 120000, env: { ...process.env, STILL_AI_ZIP: zip, STILL_AI_ENGINE: directory } });
      }
      if (!fs.existsSync(executable)) { const entries = await fs.promises.readdir(directory, { withFileTypes: true }); for (const entry of entries.filter(entry => entry.isDirectory())) { const nested = path.join(directory, entry.name); if (fs.existsSync(path.join(nested, 'llama-server.exe'))) for (const name of await fs.promises.readdir(nested)) await fs.promises.copyFile(path.join(nested, name), path.join(directory, name)); } }
      if (!fs.existsSync(executable)) throw new Error('В архиве не найден llama-server.exe.');
      await fs.promises.writeFile(path.join(directory, 'verified.json'), JSON.stringify({ version: catalog.version, assets: catalog.runtimes[backend].map(a => a.sha256) }));
    }); return executable;
  }
  cancel() { this.controller?.abort(); }
}
module.exports = { ModelManager, download, sha256, gguf, run };
