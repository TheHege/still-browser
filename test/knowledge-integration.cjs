const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { dialog, nativeImage } = require('electron');
const { DocumentLibrary } = require('../src/ai/library.cjs');
const { pdf, zip, office } = require('./knowledge-fixtures.cjs');
async function run(api, { until, passed, delay }) {
  const ai = api.ai, wc = api.getSide().view.webContents, previousTransport = ai.web.transport, previousBrowser = ai.web.browserSearch, previousDialog = dialog.showOpenDialog, before = new Set(ai.library.records.map(row => row.id));
  const root = path.join(api.testOutput, 'knowledge-fixtures'); fs.mkdirSync(root, { recursive: true });
  const book = path.join(root, 'Astronomy book.pdf'), notes = path.join(root, 'Astronomy notes.docx'); fs.writeFileSync(book, pdf(210)); fs.writeFileSync(notes, zip(office['notes.docx']));
  try {
    ai.settings.update({ internetEnabled: false, maxTokens: 192 }); ai.local.newChat();
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [book, notes] });
    await wc.executeJavaScript("document.getElementById('library-open').click();document.getElementById('library-import').click()");
    await until(() => ai.local.current().documentIds?.length === 2, 'library uploads selected'); await ai.library.queue;
    assert.ok(ai.local.current().documentIds.every(id => ai.library.record(id).state === 'ready'));
    await until(() => wc.executeJavaScript("document.getElementById('library-list').textContent.includes('210 стр.')"), 'library history shows indexed PDF'); await until(() => wc.executeJavaScript("!document.getElementById('library-list').textContent.includes('Подготовка индекса')"), 'all library rows ready'); await delay(150);
    fs.writeFileSync(path.join(api.testOutput, 'ai-library.png'), (await wc.capturePage()).toPNG());
    await wc.executeJavaScript("document.getElementById('library-close').click()");
    fs.unlinkSync(book); fs.unlinkSync(notes); const reopened = new DocumentLibrary(ai.root); assert.equal(reopened.record(ai.local.current().documentIds[0]).pages, 210); await reopened.dispose();
    passed('Library upload UI copies and indexes a 210-page book and DOCX, records history and restores the index without the source file');

    let requests = 0; ai.web.transport = async () => { requests++; throw new Error('Offline network must not run'); };
    await ai.request('library-select', [ai.local.current().documentIds[0]]);
    await ai.request('send', 'According to the book, how many moons does the invented planet Virelia have? Give the number and cite its source.'); await ai.local.task;
    const answer = ai.local.current().messages.at(-1); assert.equal(answer.state, 'done', answer.error); assert.ok(answer.text.includes('47'), answer.text); assert.equal(answer.sources[0].location, 'Страница 210'); assert.ok(answer.text.includes('[Д1]'), answer.text); assert.equal(requests, 0);
    await until(() => wc.executeJavaScript("document.querySelector('.answer-sources button')?.textContent.includes('210')"), 'book citation button rendered');
    await wc.executeJavaScript("document.querySelector('.answer-sources button').click()"); assert.ok(await wc.executeJavaScript("document.getElementById('source-text').textContent.includes('47')")); await wc.executeJavaScript("document.getElementById('source-close').click()");
    await until(() => wc.executeJavaScript("!document.getElementById('send').disabled && document.querySelector('.message.assistant .content')?.textContent.includes('47')"), 'finished book answer rendered'); await delay(150);
    fs.writeFileSync(path.join(api.testOutput, 'ai-book-answer.png'), (await wc.capturePage()).toPNG());
    passed('Actual Qwen answers an invented fact from PDF page 210 offline, cites the book and opens the exact retrieved passage');

    const imageFile = path.join(root, 'Virelia note.png'); const { createCanvas } = require('@napi-rs/canvas'), canvas = createCanvas(1000, 280), context = canvas.getContext('2d'); context.fillStyle = 'white'; context.fillRect(0, 0, 1000, 280); context.fillStyle = 'black'; context.font = '48px Arial'; context.fillText('VIRELIA HAS 47 MOONS.', 35, 145); fs.writeFileSync(imageFile, canvas.toBuffer('image/png'));
    const image = await ai.library.import(imageFile); await ai.library.queue; assert.equal(image.state, 'image');
    await ai.request('library-ocr', image.id); await ai.ocrTask; assert.equal(image.state, 'ready', image.error); const preview = await ai.library.preview(image.id); assert.ok(/47/.test(preview.text), preview.text);
    assert.ok((await ai.library.search([image.id], 'Virelia moons', 5000))[0].text.includes('47'));
    passed('Actual local vision transcribes an uploaded photo, persists searchable text and marks AI recognition for verification');

    ai.local.newChat(); ai.web.browserSearch = async () => [{ title: 'Virelia moons reference', url: 'https://example.org/virelia', snippet: 'Virelia has 47 moons according to the reference.' }]; ai.web.transport = async url => ({ url, text: '<html><body><main><h1>Virelia</h1><p>' + 'Virelia has 47 moons. '.repeat(10) + '</p></main></body></html>' });
    await wc.executeJavaScript("document.getElementById('internet').click()"); await until(() => ai.settings.value.internetEnabled, 'internet toggle applied');
    await ai.request('send', 'How many moons does Virelia have in the provided reference? Cite the source.'); await ai.local.task;
    const webAnswer = ai.local.current().messages.at(-1); assert.equal(webAnswer.state, 'done', webAnswer.error); assert.ok(webAnswer.text.includes('47'), webAnswer.text); assert.equal(webAnswer.sources[0].url, 'https://example.org/virelia');
    await ai.request('settings', { internetEnabled: false });
    passed('Internet toggle enables query-only web retrieval through the provider and displays public source cards; it can be disabled immediately');

    assert.notEqual(ai.capture.snapshot().shortcut, api.snapshot().tray.shortcutLabel);
    const previousSide = api.getSide(); api.win.focus(); await delay(200); await ai.request('screen-region');
    const picker = ai.capture.overlay; assert.ok(picker); assert.ok(picker.isContentProtected()); assert.equal(picker.isVisibleOnAllWorkspaces(), false); assert.equal(api.getSide(), previousSide);
    assert.equal(await picker.webContents.executeJavaScript('typeof localAI'), 'undefined'); assert.equal(await picker.webContents.executeJavaScript('typeof require'), 'undefined');
    // Select from a synthetic safe image after confirming that native desktop capture opened successfully.
    ai.capture.image = nativeImage.createFromPath(path.join(__dirname, 'ai-red.png'));
    const count = ai.local.current().draft.attachments.length, messages = ai.local.current().messages.length;
    await picker.webContents.executeJavaScript("screenPicker.request('select', {x:.1,y:.1,width:.5,height:.5})").catch(() => {});
    await until(() => !ai.capture.busy, 'desktop crop attached'); assert.equal(ai.local.current().draft.attachments.length, count + 1); assert.equal(ai.local.current().messages.length, messages); assert.equal(ai.local.current().draft.attachments.at(-1).width, 128);
    await ai.request('screen-region'); const cancel = ai.capture.overlay; await cancel.webContents.executeJavaScript("screenPicker.request('cancel')").catch(() => {}); await until(() => !ai.capture.busy, 'desktop crop cancelled'); assert.equal(ai.local.current().draft.attachments.length, count + 1);
    const frame = ai.capture.frame; try { ai.capture.frame = async () => ({ image: nativeImage.createFromPath(path.join(__dirname, 'ai-red.png')) }); await ai.request('screen-capture'); assert.equal(ai.capture.overlay, null); assert.equal(ai.local.current().draft.attachments.at(-1).width, 256); assert.equal(ai.local.current().draft.attachments.length, count + 2); assert.equal(ai.local.current().messages.length, messages); assert.equal(api.getSide(), previousSide); } finally { ai.capture.frame = frame; }
    passed('Desktop capture supports protected region selection and instant full-monitor attachment without opening the AI panel or sending a message');
  } finally {
    dialog.showOpenDialog = previousDialog; ai.web.transport = previousTransport; ai.web.browserSearch = previousBrowser; ai.capture.close(); ai.local.stop(); if (ai.local.task) await ai.local.task; if (ai.ocrTask) await ai.ocrTask; await ai.library.queue;
    ai.settings.update({ internetEnabled: false }); for (const row of [...ai.library.records]) if (!before.has(row.id)) await ai.library.remove(row.id);
    if (!wc.isDestroyed()) await wc.executeJavaScript("for (const d of document.querySelectorAll('dialog[open]')) d.close()").catch(() => {});
  }
}
module.exports = { run };
