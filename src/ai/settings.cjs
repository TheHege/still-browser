const fs = require('node:fs');
const path = require('node:path');
const DEFAULTS = { provider: 'gemini', model: '', backend: 'auto', contextLength: 8192, temperature: 0.7, maxTokens: 1024, gpuLayers: -1, idleMinutes: 10, preload: false, internetEnabled: false, searchProvider: 'google', splitEnabled: false, splitDevice: 'auto', screenShortcut: true, pip: { x: null, y: null, width: 440, height: 620, mode: 'full', alwaysOnTop: true, backgroundOpacity: 1, opacity: 1, background: '#17212b', aiColor: '#e5edf3', userColor: '#b8e3ce', fontSize: 14, lineHeight: 1.6, padding: 16, radius: 16, border: true, title: true, preset: 'dark' } };
function validate(input, previous = DEFAULTS) {
  if (!input || typeof input !== 'object') throw new Error('Некорректные настройки AI.'); const result = structuredClone(previous);
  for (const [key, values] of Object.entries({ provider: ['gemini', 'local'], searchProvider: ['google', 'bing', 'duckduckgo', 'brave'], splitDevice: ['auto', 'npu', 'cpu'], backend: ['auto', 'cuda', 'vulkan', 'cpu'] })) if (key in input) { if (!values.includes(input[key])) throw new Error('Некорректный параметр ' + key); result[key] = input[key]; }
  for (const [key, low, high] of [['contextLength', 2048, 32768], ['maxTokens', 32, 8192], ['gpuLayers', -1, 999], ['idleMinutes', 0, 120]]) if (key in input) { if (!Number.isInteger(input[key]) || input[key] < low || input[key] > high) throw new Error('Некорректный параметр ' + key); result[key] = input[key]; }
  if ('temperature' in input) { if (!Number.isFinite(input.temperature) || input.temperature < 0 || input.temperature > 2) throw new Error('Temperature: от 0 до 2.'); result.temperature = input.temperature; }
  for (const key of ['preload', 'internetEnabled', 'screenShortcut', 'splitEnabled']) if (key in input) { if (typeof input[key] !== 'boolean') throw new Error('Некорректный ' + key); result[key] = input[key]; }
  if ('model' in input) { if (typeof input.model !== 'string' || input.model.length > 100 || /[^a-zA-Z0-9_-]/.test(input.model)) throw new Error('Некорректная модель.'); result.model = input.model; }
  if (result.maxTokens >= result.contextLength) throw new Error('Лимит ответа должен быть меньше контекста.');
  if ('pip' in input) {
    const p = input.pip; if (!p || typeof p !== 'object') throw new Error('Некорректные параметры PiP.');
    for (const [key, low, high] of [['x', -100000, 100000], ['y', -100000, 100000], ['width', 280, 1800], ['height', 160, 1600], ['backgroundOpacity', 0, 1], ['opacity', 0, 1], ['fontSize', 10, 36], ['lineHeight', 1, 2.5], ['padding', 0, 60], ['radius', 0, 40]]) if (key in p) { if (['x', 'y'].includes(key) && p[key] === null) { result.pip[key] = null; continue; } if (!Number.isFinite(p[key]) || p[key] < low || p[key] > high) throw new Error('Некорректный PiP: ' + key); result.pip[key] = p[key]; }
    for (const key of ['alwaysOnTop', 'border', 'title']) if (key in p) { if (typeof p[key] !== 'boolean') throw new Error('Некорректный PiP: ' + key); result.pip[key] = p[key]; }
    for (const [key, values] of Object.entries({ mode: ['full', 'compact', 'text'], preset: ['light', 'dark', 'transparent', 'custom'] })) if (key in p) { if (!values.includes(p[key])) throw new Error('Некорректный PiP: ' + key); result.pip[key] = p[key]; }
    for (const key of ['background', 'aiColor', 'userColor']) if (key in p) { if (!/^#[\da-f]{6}$/i.test(p[key])) throw new Error('Укажи цвет в формате #RRGGBB.'); result.pip[key] = p[key]; }
  }
  return result;
}
class AISettings {
  constructor(directory) { this.file = path.join(directory, 'ai-settings.json'); this.value = fs.existsSync(this.file) ? validate(JSON.parse(fs.readFileSync(this.file, 'utf8'))) : structuredClone(DEFAULTS); }
  update(input) { this.value = validate(input, this.value); const temporary = this.file + '.tmp'; fs.writeFileSync(temporary, JSON.stringify(this.value, null, 2)); fs.renameSync(temporary, this.file); return this.value; }
}
module.exports = { AISettings, validate, DEFAULTS };
