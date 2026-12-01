const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { session } = require('electron');
const { zip } = require('./knowledge-fixtures.cjs');
async function run(api, { until, passed, delay }) {
  const ai = api.ai, oldSettings = structuredClone(ai.settings.value), before = new Set(ai.library.records.map(row => row.id)), oldDirectory = ai.split.directory;
  const searchSession = session.fromPartition('still-ai-search'); let searchFixture = false;
  try {
    ai.split.directory = process.env.STILL_SPLIT_TEST_ASSETS || path.resolve(__dirname, '../build-cache/ai/split-model'); ai.split.verified = false;
    ai.settings.update({ splitEnabled: true, splitDevice: 'auto', internetEnabled: false, maxTokens: 192 });
    await ai.split.probe(); assert.ok(['NPU', 'CPU'].includes(ai.split.state.device)); await ai.split.ensure();
    const book = path.join(api.testOutput, 'split-solar.xlsx'), rows = Array.from({ length: 90 }, (_, i) => '<row r="' + (i + 1) + '"><c t="inlineStr"><is><t>' + (i === 69 ? 'Солнечная батарея использует фотоэлектрический эффект для выработки электроэнергии.' : i === 79 ? 'Способ приготовления супа: картофель и морковь.' : 'Справочная заметка ' + (i + 1) + ': в библиотеке хранятся книги и записи.') + '</t></is></c></row>').join('');
    fs.writeFileSync(book, zip({ 'xl/workbook.xml': '<workbook><sheets><sheet name="Заметки"/></sheets></workbook>', 'xl/worksheets/sheet1.xml': '<worksheet><sheetData>' + rows + '</sheetData></worksheet>' }));
    ai.local.newChat(); const item = await ai.library.import(book); await ai.library.queue;
    await ai.request('send', 'Напиши подробный рассказ минимум на тысячу слов о путешествии по морю.');
    await until(() => ai.engine.status.state === 'generating' && ai.split.state.job?.completed > 0 && ai.local.current().messages.at(-1).text.length > 0, 'real chat and semantic indexing overlap', 60000);
    const mainPID = ai.engine.child.pid, searchPID = ai.split.child.pid; assert.notEqual(mainPID, searchPID);
    const query = await ai.split.query('Каким способом свет становится током?'); assert.equal(query.device, ai.split.state.device);
    await ai.request('stop'); await ai.local.task; if (ai.split.indexTask) await ai.split.indexTask;
    assert.equal(ai.split.metadata(item)?.completed, 90, ai.split.state.error); assert.ok(fs.statSync(ai.split.files(item.id).vectors).size === 90 * 384 * 4);
    passed('Real chat and semantic indexing run concurrently in separate native processes; query priority and durable vector checkpoints work on ' + ai.split.state.device);

    const sources = await ai.library.search([item.id], 'Каким способом свет становится током?', 5000); assert.equal(sources[0].location, 'Лист Заметки, строка 70');
    ai.local.newChat(); await ai.request('library-select', [item.id]); await ai.request('send', 'Каким способом свет становится током? Объясни по выбранным заметкам и укажи источник.'); await ai.local.task;
    const answer = ai.local.current().messages.at(-1); assert.equal(answer.state, 'done', answer.error); assert.ok(/фотоэлектрическ|солнечн/i.test(answer.text), answer.text); assert.equal(answer.searchDevice, ai.split.state.device); assert.ok(answer.sources.some(source => source.location.includes('70')));
    const wc = api.getSide().view.webContents; await until(() => wc.executeJavaScript("document.getElementById('split-status').textContent.includes('поиск:') && document.querySelector('.message.assistant .content')?.textContent.includes('[')"), 'split status and cited answer rendered', 15000); await delay(150);
    fs.writeFileSync(path.join(api.testOutput, 'ai-split-answer.png'), (await wc.capturePage()).toPNG());
    const revision = item.indexRevision; item.indexRevision = 'test-invalidated'; assert.equal(ai.split.metadata(item), null); item.indexRevision = revision;
    passed('Real E5 semantic retrieval finds a Russian paraphrase without matching words; Qwen answers from its exact spreadsheet source and stale vectors are ignored');

    await ai.split.unload(); ai.settings.update({ splitDevice: 'cpu' }); await ai.split.probe(); const fallback = await ai.split.query('Каким способом свет становится током?'); assert.equal(fallback.device, 'CPU'); await ai.split.unload();
    passed('Explicit CPU search fallback uses the same model space and exposes the actual device rather than claiming NPU execution');

    let receivedQuery; searchSession.protocol.handle('https', request => {
      receivedQuery = new URL(request.url).searchParams.get('q');
      if (receivedQuery === 'fixture challenge') return new Response('<html><body><form action="/sorry">unusual traffic from your computer</form></body></html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      return new Response('<!doctype html><html><head><title>Fixture Google results</title></head><body><div id="results"></div><script>setTimeout(()=>document.getElementById("results").innerHTML=\'<div><a href="https://example.org/speech"><h3>Монолог, диалог и полилог</h3></a><p>Три типа общения и формы речи: монолог, диалог, полилог.</p></div>\',100)</script></body></html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }); searchFixture = true;
    const results = await ai.browserSearch.results('google', 'Три типа общения (диалог и еще 2)', new AbortController().signal); assert.equal(receivedQuery, 'Три типа общения (диалог и еще 2)'); assert.ok(results[0].title.includes('диалог')); assert.equal(ai.browserSearch.windows.size, 0);
    await assert.rejects(() => ai.browserSearch.results('google', 'fixture challenge', new AbortController().signal), /проверки пользователя/); assert.equal(ai.browserSearch.snapshot().provider, 'google'); ai.browserSearch.openVerification(); assert.equal(ai.browserSearch.verification.window.isVisible(), true); await ai.request('settings', { internetEnabled: false }); assert.equal(ai.browserSearch.snapshot(), null); assert.equal(ai.browserSearch.windows.size, 0);
    passed('Google search renders in an isolated native Chromium page without an AI bridge; CAPTCHA becomes an explicit manual step and is not bypassed');
    fs.writeFileSync(path.join(api.testOutput, 'split-real-integration.json'), JSON.stringify({ mainPID, searchPID, primaryBackend: ai.engine.status.backend, searchBackend: query.device, source: sources[0].location, vectors: 90, separateProcesses: mainPID !== searchPID }, null, 2));
  } finally {
    if (searchFixture) await searchSession.protocol.unhandle('https'); ai.local.stop(); if (ai.local.task) await ai.local.task; await ai.split.unload(); ai.settings.update(oldSettings); ai.split.directory = oldDirectory; ai.split.verified = false;
    for (const row of [...ai.library.records]) if (!before.has(row.id)) await ai.library.remove(row.id);
  }
}
module.exports = { run };
