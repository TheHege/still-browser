const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const { run } = require('./assets.cjs');
const { backendOrder, architecture, corruptedOutput } = require('./generation-policy.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() { const server = net.createServer(); await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); }); const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port; }
async function* sse(body) {
  const decoder = new TextDecoder(); let pending = '';
  for await (const bytes of body) { pending += decoder.decode(bytes, { stream: true }).replace(/\r/g, ''); let end; while ((end = pending.indexOf('\n\n')) >= 0) { const packet = pending.slice(0, end); pending = pending.slice(end + 2); const data = packet.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n'); if (!data) continue; if (data === '[DONE]') return; yield JSON.parse(data); } }
}
class InferenceEngine extends EventEmitter {
  constructor(manager, settings) { super(); this.manager = manager; this.settings = settings; this.status = { state: 'unloaded', backend: null, ramBytes: null, vramMB: null, tokensPerSecond: null }; this.child = null; this.loading = null; this.epoch = 0; this.abort = null; this.lastUsed = Date.now(); this.timer = setInterval(() => this.idle(), 5000); this.timer.unref(); }
  update(patch) { Object.assign(this.status, patch); this.emit('state', this.status); }
  async hardware() {
    if (this.devices) return this.devices;
    let nvidia = null;
    try { const result = await run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe'), ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits'], { timeout: 5000 }); const parts = result.trim().split('\n')[0].split(',').map(value => value.trim()); nvidia = { name: parts[0], totalMB: Number(parts[1]), freeMB: Number(parts[2]) }; } catch {}
    if (!nvidia && process.platform === 'win32') try { const result = await run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_VideoController | Where-Object Name -Match NVIDIA | Select-Object -First 1 -ExpandProperty Name"], { timeout: 6000 }); if (result.trim()) nvidia = { name: result.trim(), totalMB: null, freeMB: null, nvmlUnavailable: true }; } catch {}
    this.devices = { nvidia, ramBytes: os.totalmem(), cpuThreads: os.availableParallelism() }; return this.devices;
  }
  async ensure(model) { if (this.child && this.status.state === 'ready' && this.status.modelId === model.id) return; if (this.loading) return this.loading;
    const epoch = ++this.epoch;
    this.loading = this.start(model, epoch).finally(() => { this.loading = null; }); return this.loading;
  }
  async start(model, epoch) {
    const settings = this.settings(), hardware = await this.hardware();
    const order = this.recovery?.modelId === model.id ? ['cpu'] : backendOrder(settings, hardware, model);
    const failures = [];
    for (const backend of order) {
      if (epoch !== this.epoch) throw new Error('Загрузка отменена.');
      this.update({ state: 'loading', backend, error: '', modelId: model.id });
      try {
        const minimumRAM = backend === 'cpu' ? (model.bytes || 0) + 512 * 1024 ** 2 : 512 * 1024 ** 2;
        if (os.freemem() < minimumRAM) throw new Error('Недостаточно свободной RAM. Закрой тяжёлые приложения или выбери меньшую модель.');
        const executable = await this.manager.ensureRuntime(backend);
        if (epoch !== this.epoch) throw new Error('Загрузка отменена.');
        if (backend !== 'cpu') { const devices = await run(executable, ['--list-devices'], { timeout: 20000 }); if (!new RegExp(backend === 'cuda' ? 'CUDA' : 'Vulkan', 'i').test(devices)) throw new Error('GPU backend недоступен.'); }
        this.port = await freePort(); this.key = randomBytes(32).toString('hex'); this.url = 'http://127.0.0.1:' + this.port;
        const args = ['--model', model.model, '--host', '127.0.0.1', '--port', String(this.port), '--api-key', this.key, '--ctx-size', String(settings.contextLength), '--parallel', '1', '--n-gpu-layers', backend === 'cpu' ? '0' : String(settings.gpuLayers < 0 ? 999 : settings.gpuLayers), '--threads', String(Math.max(1, Math.min(12, os.availableParallelism() - 2))), '--batch-size', '512', '--ubatch-size', '128', '--jinja', '--no-webui', '--no-warmup'];
        if (model.projector) args.push('--mmproj', model.projector, '--image-max-tokens', '1024');
        if (backend === 'cpu') args.push('--no-mmproj-offload');
        this.tail = ''; const child = spawn(executable, args, { cwd: path.dirname(executable), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); this.child = child;
        child.stdout.on('data', bytes => { this.tail = (this.tail + bytes.toString()).slice(-5000); }); child.stderr.on('data', bytes => { this.tail = (this.tail + bytes.toString()).slice(-5000); });
        let exited = false; child.once('error', error => { exited = true; this.tail = error.message; }); child.once('exit', () => { exited = true; if (this.child === child) { this.child = null; this.abort?.abort(); this.update({ state: 'unloaded', ramBytes: null, vramMB: null, error: this.status.state === 'loading' ? '' : 'Процесс модели завершился. Следующий запрос запустит его заново.' }); } });
        const until = Date.now() + 240000;
        while (Date.now() < until) { if (epoch !== this.epoch) throw new Error('Загрузка отменена.'); if (exited) throw new Error('llama.cpp завершился: ' + this.tail.slice(-900)); try { const response = await this.request('/health', { signal: AbortSignal.timeout(1500) }); if (response.ok) { this.lastUsed = Date.now(); const qwenCPU = settings.backend === 'auto' && backend === 'cpu' && /^qwen3_?5/.test(architecture(model)); this.update({ state: 'ready', backend, fallback: [this.recovery?.modelId === model.id ? 'Повреждённый вывод GPU: ответ повторён на CPU.' : '', qwenCPU ? 'Для Qwen 3.5 выбран CPU: CUDA недоступна, Vulkan исключён из авто из-за известных сбоев вывода.' : '', ...failures].filter(Boolean).join('; '), error: '' }); return; } } catch {} await delay(250); }
        throw new Error('Истекло время загрузки модели.');
      } catch (error) { failures.push(backend + ': ' + error.message); await this.stopChild(); }
    }
    this.update({ state: 'error', error: failures.join('\n') }); throw new Error('Не удалось загрузить модель. ' + failures.join('\n'));
  }
  request(endpoint, options = {}) { if (!['/health', '/v1/chat/completions'].includes(endpoint)) throw new Error('Недопустимый локальный endpoint.'); return fetch(this.url + endpoint, { ...options, headers: { Authorization: 'Bearer ' + this.key, 'Content-Type': 'application/json', ...options.headers } }); }
  async generate(messages, model, onToken, onReset) {
    try { return await this.generateOnce(messages, model, onToken); }
    catch (error) { if (error.code !== 'CORRUPTED_MODEL_OUTPUT' || this.status.backend === 'cpu' || (error.emitted && !onReset)) throw error; await this.unload(); this.recovery = { modelId: model.id }; onReset?.(); return this.generateOnce(messages, model, onToken); }
  }
  async generateOnce(messages, model, onToken) {
    await this.ensure(model); if (this.abort) throw new Error('Дождись завершения генерации.');
    const controller = new AbortController(); this.abort = controller; this.update({ state: 'generating' }); this.lastUsed = Date.now(); let count = 0, measured = null; const started = Date.now();
    try {
      const settings = this.settings(), response = await this.request('/v1/chat/completions', { method: 'POST', signal: controller.signal, body: JSON.stringify({ model: 'local', messages, stream: true, stream_options: { include_usage: true }, temperature: settings.temperature, max_tokens: settings.maxTokens, chat_template_kwargs: { enable_thinking: false } }) });
      if (!response.ok) { const detail = await response.json().catch(() => ({})); throw new Error('Локальная модель: ' + (detail.error?.message || 'HTTP ' + response.status)); }
      let pending = '', approved = false, observed = '';
      const check = () => { if (corruptedOutput(observed)) { const error = new Error('Модель выдаёт повреждённый текст из знаков вопроса. Выбери CPU или CUDA и начни новый диалог.'); error.code = 'CORRUPTED_MODEL_OUTPUT'; error.emitted = approved; throw error; } };
      for await (const packet of sse(response.body)) { if (packet.error) throw new Error(packet.error.message); const text = packet.choices?.[0]?.delta?.content; if (text) { count++; observed = (observed + text).slice(-256); check(); if (approved) onToken(text); else { pending += text; if ((pending.match(/\p{L}/gu) || []).length >= 8 || pending.length >= 96) { approved = true; onToken(pending); pending = ''; } } } if (packet.timings?.predicted_per_second) measured = packet.timings.predicted_per_second; if (packet.usage?.completion_tokens) count = packet.usage.completion_tokens; }
      check(); if (pending) onToken(pending);
      this.update({ tokensPerSecond: measured ? Math.round(measured * 10) / 10 : (count ? Math.round(count / ((Date.now() - started) / 1000) * 10) / 10 : null) });
    } finally { this.abort = null; this.lastUsed = Date.now(); if (this.child) this.update({ state: 'ready' }); }
  }
  cancel() { this.abort?.abort(); }
  async stopChild() { const child = this.child; this.child = null; if (!child) return; await new Promise(resolve => { const timer = setTimeout(() => { try { child.kill(); } catch {} resolve(); }, 2000); child.once('exit', () => { clearTimeout(timer); resolve(); }); try { child.kill(); } catch { clearTimeout(timer); resolve(); } }); }
  async unload() { this.epoch++; this.cancel(); await this.stopChild(); this.update({ state: 'unloaded', ramBytes: null, vramMB: null }); }
  async idle() {
    if (this.monitoring || !this.child) return; this.monitoring = true;
    try { const minutes = this.settings().idleMinutes; if (minutes && this.status.state === 'ready' && Date.now() - this.lastUsed > minutes * 60000) return await this.unload();
      const pid = this.child.pid;
      try { const bytes = await run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id ' + Number(pid) + ' -ErrorAction Stop).WorkingSet64'], { timeout: 4000 }); this.status.ramBytes = Number(bytes.trim()); } catch {}
      if (this.devices?.nvidia) try { const rows = await run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe'), ['--query-compute-apps=pid,used_gpu_memory', '--format=csv,noheader,nounits'], { timeout: 3000 }); const record = rows.split('\n').map(row => row.split(',')).find(row => Number(row[0]) === pid); this.status.vramMB = record && Number.isFinite(Number(record[1])) ? Number(record[1]) : null; } catch {}
      if (this.devices?.nvidia && this.status.vramMB === null) try { const used = await run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe'), ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { timeout: 3000 }); this.status.gpuTotalUsedMB = Number(used.trim().split('\n')[0]); } catch {}
      this.emit('state', this.status);
    } finally { this.monitoring = false; }
  }
  async dispose() { clearInterval(this.timer); await this.unload(); }
}
module.exports = { InferenceEngine, sse };
