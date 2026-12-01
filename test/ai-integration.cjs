const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { ModelManager } = require('../src/ai/assets.cjs');
const { extractPDF, captureComposedWindow } = require('../src/ai/context.cjs');
const { nativeImage } = require('electron');
async function run(api, { until, passed, delay }) {
  const ai = api.ai, previousSettings = structuredClone(ai.settings.value), previousModels = structuredClone(ai.manager.models), previousChats = structuredClone(ai.local.data);
  const originalTabs = new Set(api.pages.keys()), originalEnsure = ai.manager.ensureRuntime, generate = ai.engine.generate;
  const server = http.createServer((_request, response) => { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end('<!doctype html><html><head><title>AI context fixture</title></head><body><nav>FORBIDDEN_NAV</nav><main><h1>Context canary</h1><p id="selected">PUBLIC_SELECTED_TEXT</p><table><tr><th>Metric</th><td>42</td></tr></table><math aria-label="x squared">x²</math><input type="password" value="SECRET_PASSWORD"><textarea>SECRET_FORM</textarea><p hidden>SECRET_HIDDEN</p></main></body></html>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const assetsDirectory = process.env.STILL_AI_TEST_ASSETS || path.resolve(__dirname, '../build-cache/ai/installed');
  let release, cloudFixture = false;
  try {
    const page = api.createTab('http://127.0.0.1:' + server.address().port + '/');
    await until(() => page.view.webContents.executeJavaScript("!!document.getElementById('selected')"), 'AI context fixture');
    assert.equal(ai.engine.child, null);
    ai.openProvider('local'); let side = api.getSide(), wc = side.view.webContents;
    await until(() => wc.executeJavaScript("typeof localAI==='object' && !!document.getElementById('model-status')?.textContent"), 'local AI UI ready');
    assert.equal(ai.engine.child, null); assert.equal(await page.view.webContents.executeJavaScript('typeof localAI'), 'undefined');
    assert.equal(await wc.executeJavaScript('typeof require'), 'undefined');
    passed('Local AI panel is sandboxed, ordinary websites receive no AI bridge and opening the panel does not load a model');

    ai.local.newChat();
    for (const mode of ['text', 'dom', 'visible']) { const attachment = await ai.context.attach(mode); assert.ok(attachment.text.includes('PUBLIC_SELECTED_TEXT')); assert.ok(attachment.text.includes('42')); for (const secret of ['SECRET_PASSWORD', 'SECRET_FORM', 'SECRET_HIDDEN', 'FORBIDDEN_NAV']) assert.ok(!attachment.text.includes(secret)); }
    await page.view.webContents.executeJavaScript("(()=>{const r=document.createRange();r.selectNodeContents(document.getElementById('selected'));getSelection().removeAllRanges();getSelection().addRange(r)})()");
    assert.equal((await ai.context.attach('selection')).text, 'PUBLIC_SELECTED_TEXT');
    await ai.request('context', 'text'); assert.equal(ai.local.current().draft.attachments.length, 1); assert.equal(ai.local.current().messages.length, 0); assert.equal(ai.engine.child, null);
    const screenshot = await ai.context.attach('screenshot'); assert.ok(screenshot.width > 0);
    const windowShot = await ai.context.attach('window'), decoded = nativeImage.createFromPath(ai.images.file(windowShot.id)), windowSize = decoded.getSize(), logical = api.win.getContentSize(), bitmap = decoded.toBitmap(); const pixel = (Math.round(400 * windowSize.height / logical[1]) * windowSize.width + Math.round(200 * windowSize.width / logical[0])) * 4; assert.ok(bitmap[pixel] + bitmap[pixel + 1] + bitmap[pixel + 2] > 700, 'whole-window capture includes the white website layer');
    api.setCaptureProtection(true); await assert.rejects(() => ai.context.attach('screenshot'), /захвата/); api.setCaptureProtection(false);
    const privateTab = api.createPrivateTab('http://127.0.0.1:' + server.address().port + '/private'); await until(() => privateTab.view.webContents.executeJavaScript("!!document.getElementById('selected')"), 'AI private page'); await assert.rejects(() => ai.context.attach('text'), /инкогнито/); api.closeTab(privateTab.id); await api.waitPrivateCleanup(); api.attachView(page);
    passed('Explicit page attachments extract text, selection, DOM and tables without form secrets; incognito and excluded capture fail clearly');

    const image = await ai.images.add(fs.readFileSync(path.join(__dirname, 'ai-red.png')), 'Red test image'); ai.local.attach(image);
    await ai.request('image-crop', { id: image.id, rectangle: { x: 0, y: 0, width: 128, height: 128 } });
    assert.equal(ai.local.current().draft.attachments.find(item => item.kind === 'image').width, 128);
    const pdfText = await extractPDF(fs.readFileSync(path.join(api.testOutput, 'printing.pdf'))); assert.ok(pdfText.length > 20);
    passed('Real screenshot and image crop produce previews; PDF text is extracted in a separate worker');

    const cached = new ModelManager(assetsDirectory); if (!cached.models.length) throw new Error('Real AI test assets missing; run scripts/prepare-ai.cjs before release validation.');
    ai.manager.models = cached.models; ai.manager.ensureRuntime = backend => cached.ensureRuntime(backend);
    ai.settings.update({ model: cached.models[0].id, backend: 'auto', maxTokens: 128, temperature: 0 });
    ai.engine.generate = async (_messages, _model, token) => { token('Поток '); await new Promise(resolve => { release = resolve; }); token('продолжается'); };
    ai.local.send('Test request'); await until(() => Boolean(release), 'AI streamed fixture');
    const contentsID = wc.id; ai.windows.open(); await until(() => ai.windows.pip?.isVisible(), 'native PiP shown');
    assert.equal(api.getSide().view.webContents.id, contentsID); assert.ok(ai.windows.pip.contentView.children.includes(side.view)); assert.equal(ai.windows.pip.isAlwaysOnTop(), true);
    api.setCaptureProtection(true); assert.equal(ai.windows.pip.isContentProtected(), true); api.setCaptureProtection(false);
    await ai.request('settings', { pip: { mode: 'compact', backgroundOpacity: 0.2, aiColor: '#ffffff', userColor: '#aaffcc', opacity: 0.9, fontSize: 16, padding: 12 } });
    await until(() => wc.executeJavaScript("document.body.classList.contains('compact')"), 'PiP compact mode');
    const appearance = await wc.executeJavaScript("({color:getComputedStyle(document.body).color,background:getComputedStyle(document.body).backgroundColor})"); assert.equal(appearance.color, 'rgb(255, 255, 255)'); assert.ok(appearance.background.includes('0.2'));
    ai.windows.pip.setContentSize(520, 640); await delay(400); assert.equal(ai.settings.value.pip.width, ai.windows.pip.getBounds().width);
    ai.windows.dock(); assert.equal(api.getSide().view.webContents.id, contentsID); assert.ok(api.win.contentView.children.includes(side.view));
    release(); await ai.local.task; assert.equal(ai.local.current().messages.at(-1).text, 'Поток продолжается');
    ai.engine.generate = generate;
    passed('A live streamed answer survives moving the same WebContents into native always-on-top PiP and back; appearance and bounds persist');

    ai.local.current().messages.push({ id: 'safe-render-test', role: 'assistant', text: '<img src="https://external.invalid/tracker" onerror="window.BAD=1"><script>window.BAD=1</script>\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nconst x=1;\n```\n\n$x^2$' }); ai.local.save(); ai.local.changed();
    await until(() => wc.executeJavaScript("!!document.querySelector('[data-id=safe-render-test] .katex')"), 'Markdown and LaTeX rendered');
    const sanitized = await wc.executeJavaScript("({bad:window.BAD||false,table:!!document.querySelector('[data-id=safe-render-test] table'),code:!!document.querySelector('[data-id=safe-render-test] pre code'),externalImage:!!document.querySelector('[data-id=safe-render-test] img')})"); assert.deepEqual(sanitized, { bad: false, table: true, code: true, externalImage: false });
    const settings = api.openManagement('ai'); await until(() => settings.view.webContents.executeJavaScript("document.querySelector('#ai-model-list')?.textContent.includes('Qwen')"), 'AI Model Manager UI');
    api.win.focus(); await delay(300); fs.writeFileSync(path.join(api.testOutput, 'ai-settings.png'), (await settings.view.webContents.capturePage()).toPNG()); api.attachView(page);
    passed('AI renders sanitized Markdown, LaTeX, tables and code locally; Local Models settings use the installed model registry');

    api.browsingSession.protocol.handle('https', request => new URL(request.url).hostname === 'gemini.google.com' ? new Response('<!doctype html><html><body><form><textarea></textarea><button>Send</button></form><script>window.sent=0;document.querySelector("form").onsubmit=e=>{e.preventDefault();window.sent++}</script></body></html>', { headers: { 'Content-Type': 'text/html' } }) : new Response('No external network in test', { status: 403 })); cloudFixture = true;
    ai.openProvider('gemini'); const cloud = api.getSide().view.webContents; await cloud.loadURL('https://gemini.google.com/app/still-local-fixture');
    assert.equal(await cloud.executeJavaScript('typeof localAI'), 'undefined'); await cloud.executeJavaScript("document.querySelector('textarea').value='Draft retained'");
    ai.windows.open(); await until(() => ai.windows.pip?.isVisible(), 'cloud PiP'); assert.equal(api.getSide().view.webContents.id, cloud.id); ai.windows.dock();
    assert.equal(await cloud.executeJavaScript("document.querySelector('textarea').value"), 'Draft retained'); await cloud.executeJavaScript("document.querySelector('textarea').value=''");
    await api.desktop.prepareContext(); await api.desktop.insertContext('Explicit Gemini draft'); assert.equal(await cloud.executeJavaScript('window.sent'), 0);
    ai.openProvider('local'); ai.openProvider('gemini'); await until(() => api.getSide().view.webContents.getURL().endsWith('/app/still-local-fixture'), 'cloud conversation URL restored');
    ai.openProvider('local'); side = api.getSide(); wc = side.view.webContents; await until(() => wc.executeJavaScript("!!document.getElementById('model-status')?.textContent"), 'local provider restored');
    await api.browsingSession.protocol.unhandle('https'); cloudFixture = false;
    passed('Gemini retains its existing draft adapter and conversation URL; native PiP preserves its WebContents and draft without submitting');

    ai.local.newChat(); await ai.request('send', 'Reply exactly LOCAL_OK'); await ai.local.task;
    assert.equal(ai.local.current().messages.at(-1).state, 'done', ai.local.current().messages.at(-1).error); assert.ok(ai.local.current().messages.at(-1).text.includes('LOCAL_OK'));
    assert.ok(['cuda', 'vulkan', 'cpu'].includes(ai.engine.status.backend));
    assert.equal(JSON.stringify(ai.snapshot()).includes(ai.engine.key), false);
    ai.local.newChat(); ai.local.attach(await ai.images.add(fs.readFileSync(path.join(__dirname, 'ai-red.png')), 'Red image'));
    await ai.request('send', 'What is the main colour of this image? Answer RED, BLUE or GREEN only.'); await ai.local.task;
    assert.ok(/red/i.test(ai.local.current().messages.at(-1).text), ai.local.current().messages.at(-1).error || ai.local.current().messages.at(-1).text);
    await until(() => wc.executeJavaScript("document.getElementById('messages').textContent.includes('RED')"), 'actual vision answer in UI');
    await delay(300); fs.writeFileSync(path.join(api.testOutput, 'ai-vision.png'), (await wc.capturePage()).toPNG());
    await ai.request('settings', { pip: { mode: 'full', backgroundOpacity: 0.85, opacity: 1 } }); ai.windows.open(); await until(() => ai.windows.pip?.isVisible(), 'real AI PiP preview'); assert.equal(side.view.getVisible(), true); await delay(350); fs.writeFileSync(path.join(api.testOutput, 'ai-pip.png'), (await captureComposedWindow(ai.windows.pip)).toPNG()); ai.windows.dock();
    const userID = ai.local.current().messages.find(message => message.role === 'user').id; await ai.request('edit', userID); assert.ok(ai.local.current().draft.editId === userID);
    await ai.request('send', 'Reply exactly EDIT_OK'); await ai.local.task; assert.equal(ai.local.current().messages.length, 2); assert.ok(ai.local.current().messages.at(-1).text.includes('EDIT_OK'));
    await ai.request('regenerate'); await ai.local.task; assert.equal(ai.local.current().messages.length, 2);
    passed('Actual Qwen3.5-4B generates text and recognizes an image inside Still; edit and regeneration reuse the same local conversation');

    await require('./knowledge-integration.cjs').run(api, { until, passed, delay });
    await require('./split-integration.cjs').run(api, { until, passed, delay });
    ai.settings.update({ maxTokens: 1024 }); ai.local.newChat(); await ai.request('send', 'Write a very long story with at least 1000 words about a lighthouse.');
    await until(() => ai.local.current().messages.at(-1)?.text.length > 0, 'actual stream before cancellation', 30000); await ai.request('stop'); await ai.local.task;
    assert.equal(ai.local.current().messages.at(-1).state, 'stopped');
    const child = ai.engine.child; assert.ok(child); child.kill(); await until(() => !ai.engine.child, 'engine crash observed');
    ai.settings.update({ maxTokens: 64, temperature: 0 }); ai.local.newChat(); await ai.request('send', 'Reply exactly RECOVERED'); await ai.local.task; const recovered = ai.local.current().messages.at(-1); assert.equal(recovered.state, 'done', recovered.error); assert.match(recovered.text, /RECOVERED/i, JSON.stringify({ text: recovered.text, state: recovered.state, error: recovered.error, backend: ai.engine.status.backend }));
    await ai.engine.unload(); assert.equal(ai.engine.child, null);
    passed('Real stream cancellation releases the request; a killed inference process restarts on the next query and unload releases it');
  } catch (error) { console.error('AI_INTEGRATION_ERROR', error.stack); throw error; } finally {
    if (cloudFixture) await api.browsingSession.protocol.unhandle('https');
    release?.(); ai.local.stop(); if (ai.local.task) await ai.local.task; await ai.engine.unload(); if (ai.windows.pip) ai.windows.dock(); api.closeSide();
    ai.engine.generate = generate; ai.manager.ensureRuntime = originalEnsure; ai.manager.models = previousModels; ai.settings.update(previousSettings); ai.local.data = previousChats; ai.local.save();
    for (const tab of [...api.pages.values()]) if (!originalTabs.has(tab.id)) api.closeTab(tab.id);
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
}
module.exports = { run };
