const assert = require('node:assert/strict');
async function run(api, { until, passed }) {
  const before = new Set(api.pages.keys()), manager = api.ai.manager, install = manager.installCatalog;
  const models = manager.models, settings = structuredClone(api.ai.settings.value);
  try {
    const page = api.createTab('still://settings/#ai'), wc = page.view.webContents;
    await until(() => wc.executeJavaScript("document.querySelectorAll('#ai-catalog .card').length === 5"), 'five catalog choices render');
    const text = await wc.executeJavaScript("document.getElementById('ai-catalog').textContent");
    for (const name of ['Nemotron 3.5 Bolt E4B', 'Nemotron 3.5 Bolt E2B', 'Gemma 4 E4B', 'Qwen4-35B-A3B', '33.51 GB']) assert.ok(text.includes(name), name);
    const bad = await wc.executeJavaScript("localAI.request('model-download','../../untrusted')"); assert.equal(bad.ok, false);
    let requested;
    manager.installCatalog = async id => { requested = id; const row = { id, name: 'Fixture', model: __filename, verified: true, bytes: 1, vision: false }; manager.models = [...models.filter(model => model.id !== id), row]; return row; };
    await wc.executeJavaScript("document.querySelectorAll('#ai-catalog .card')[1].querySelector('button').click()");
    await until(() => requested === 'bolt-e4b-q4km', 'catalog passes selected ID');
    await until(() => wc.executeJavaScript("[...document.getElementById('ai-model').options].some(option=>option.value==='bolt-e4b-q4km')"), 'installed model enters selector');
    await wc.executeJavaScript("document.getElementById('ai-model').value='bolt-e4b-q4km';document.getElementById('ai-model').dispatchEvent(new Event('change'));undefined");
    await until(() => api.ai.settings.value.model === 'bolt-e4b-q4km', 'explicit model choice saved');
    passed('Catalog exposes all four new models with correct download size, rejects arbitrary IDs and selects installed models through the UI');
  } finally {
    manager.installCatalog = install; manager.models = models; api.ai.settings.update(settings);
    for (const tab of [...api.pages.values()]) if (!before.has(tab.id)) api.closeTab(tab.id);
  }
}
module.exports = { run };
