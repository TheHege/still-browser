const path = require('node:path'), fs = require('node:fs'), zlib = require('node:zlib');
const { ModelManager } = require('../src/ai/assets.cjs');
const { InferenceEngine } = require('../src/ai/engine.cjs');
function png() { const crc = bytes => { let value = -1; for (const byte of bytes) { value ^= byte; for (let i = 0; i < 8; i++) value = value >>> 1 ^ (value & 1 ? 0xedb88320 : 0); } return (value ^ -1) >>> 0; }; const chunk = (type, bytes) => { const name = Buffer.from(type), length = Buffer.alloc(4), check = Buffer.alloc(4); length.writeUInt32BE(bytes.length); check.writeUInt32BE(crc(Buffer.concat([name, bytes]))); return Buffer.concat([length, name, bytes, check]); }; const header = Buffer.alloc(13); header.writeUInt32BE(256, 0); header.writeUInt32BE(256, 4); header[8] = 8; header[9] = 2; const rows = Buffer.alloc(256 * (256 * 3 + 1)); for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) rows[y * 769 + 1 + x * 3] = 255; return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]); }
async function run() {
  const manager = new ModelManager(path.resolve(__dirname, '../build-cache/ai/installed'));
  const settings = { backend: process.argv[2] || 'auto', contextLength: 8192, gpuLayers: -1, temperature: 0, maxTokens: 96, idleMinutes: 0 };
  const engine = new InferenceEngine(manager, () => settings); engine.on('state', state => console.log('ENGINE', state.state, state.backend || '', state.error || ''));
  const nativeFetch = global.fetch; let localRequests = 0; global.fetch = (input, options) => { const url = new URL(input); if (url.hostname !== '127.0.0.1') throw new Error('External network blocked in inference smoke test'); localRequests++; return nativeFetch(input, options); };
  try {
    let text = ''; await engine.generate([{ role: 'user', content: 'Reply with exactly: LOCAL_OK' }], manager.models[0], token => { text += token; }); console.log('TEXT', JSON.stringify(text)); if (!text.includes('LOCAL_OK')) throw new Error('Text smoke failed');
    let vision = ''; await engine.generate([{ role: 'user', content: [{ type: 'text', text: 'What is the main colour of this image? Answer RED, BLUE or GREEN only.' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,' + png().toString('base64') } }] }], manager.models[0], token => { vision += token; }); console.log('VISION', JSON.stringify(vision)); if (!/red/i.test(vision)) throw new Error('Vision smoke failed');
    const output = { text, vision, backend: engine.status.backend, localRequests, externalRequests: 0, engine: require('../src/ai/catalog.json').version, model: manager.models[0].name, tokensPerSecond: engine.status.tokensPerSecond };
    fs.writeFileSync(path.resolve(__dirname, '../test-results/ai-real-' + settings.backend + '.json'), JSON.stringify(output, null, 2)); console.log('STILL_REAL_AI_PASS');
  } finally { await engine.dispose(); global.fetch = nativeFetch; }
}
if (require.main === module) run().catch(error => { console.error(error.stack); process.exitCode = 1; });
module.exports = { png };
