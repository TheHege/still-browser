const fs = require('node:fs');
function architecture(model) {
  if (model.architecture) return model.architecture;
  let file; try {
    file = fs.openSync(model.model, 'r'); const bytes = Buffer.alloc(65536), length = fs.readSync(file, bytes, 0, bytes.length, 0); const key = Buffer.from('general.architecture'), offset = bytes.subarray(0, length).indexOf(key);
    if (offset >= 8 && bytes.readBigUInt64LE(offset - 8) === BigInt(key.length) && bytes.readUInt32LE(offset + key.length) === 8) { const value = offset + key.length + 4, size = Number(bytes.readBigUInt64LE(value)); if (size > 0 && size < 100 && value + 8 + size <= length) return bytes.toString('utf8', value + 8, value + 8 + size); }
  } catch {} finally { if (file !== undefined) fs.closeSync(file); }
  return /qwen[\s._-]*3[._-]?5/i.test(model.name || '') ? 'qwen35' : '';
}
function backendOrder(settings, hardware, model) {
  const qwen = /^qwen3_?5/.test(architecture(model));
  if (settings.backend === 'auto') return [...(hardware.nvidia ? ['cuda'] : []), ...(qwen ? [] : ['vulkan']), 'cpu'];
  return settings.backend === 'cpu' ? ['cpu'] : [settings.backend, 'cpu'];
}
function corruptedOutput(text) { const compact = text.replace(/\s/g, ''); return compact.length >= 32 && ((compact.match(/[?\ufffd]/g) || []).length / compact.length > .9); }
module.exports = { architecture, backendOrder, corruptedOutput };
