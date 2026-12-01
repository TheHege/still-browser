const path = require('node:path');
const { ModelManager } = require('../src/ai/assets.cjs');
const directory = path.resolve(__dirname, '../build-cache/ai/installed');
let last = 0;
const manager = new ModelManager(directory, () => { if (manager.progress && Date.now() - last > 5000) { console.log(manager.progress.name + ' ' + Math.round(manager.progress.loaded / manager.progress.total * 100) + '%'); last = Date.now(); } });
(async () => { await manager.installDefault(); for (const backend of ['vulkan', 'cpu', 'cuda']) { console.log('ENGINE ' + backend); await manager.ensureRuntime(backend); } console.log('AI_ASSETS_READY ' + directory); })().catch(error => { console.error(error.stack); process.exitCode = 1; });
