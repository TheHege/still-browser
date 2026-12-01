const $ = id => document.getElementById(id);
$('context-type').add(new Option('Окно Still', 'window'));
let state, current, inputChat, draftIdentity, messageSignature = '', attachmentSignature = '', draftTimer, sending = false, previewItem, cropStart, cropRectangle;
const node = (tag, text, cls) => { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (cls) el.className = cls; return el; };
async function request(action, payload) { const result = await window.localAI.request(action, payload); if (!result.ok) throw new Error(result.error); return result.data; }
function notice(message) { $('notice').textContent = message; $('notice').hidden = !message; }
function action(callback) { return async () => { try { await callback(); } catch (error) { notice(error.message); } }; }
function autoHeight() { $('input').style.height = 'auto'; $('input').style.height = Math.min(200, $('input').scrollHeight) + 'px'; }
function markdown(target, text) { target.innerHTML = DOMPurify.sanitize(marked.parse(text || '', { breaks: true }), { FORBID_TAGS: ['img', 'iframe', 'style', 'form', 'input', 'button'], FORBID_ATTR: ['style'] }); renderMathInElement(target, { delimiters: [{ left: '$$', right: '$$', display: true }, { left: '\\[', right: '\\]', display: true }, { left: '\\(', right: '\\)', display: false }, { left: '$', right: '$', display: false }], throwOnError: false, trust: false, strict: 'ignore' }); for (const link of target.querySelectorAll('a')) { const href = link.getAttribute('href'); if (href && /^https?:\/\//i.test(href)) { link.onclick = event => { event.preventDefault(); action(() => request('open-link', href))(); }; link.title = 'Открыть в новой вкладке Still'; } else link.removeAttribute('href'); } }
function applyAppearance(data) { const p = data.settings.pip; document.body.className = (data.pip ? 'in-pip ' + p.mode : '') + (p.border && data.pip ? ' bordered' : '') + (data.pip && !p.title ? ' no-title' : ''); const hex = p.background.slice(1); const rgb = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)).join(','); const style = document.documentElement.style; for (const [key, value] of Object.entries({ '--bg': data.pip ? rgb : '23,33,43', '--alpha': data.pip ? p.backgroundOpacity : 1, '--ai': data.pip ? p.aiColor : '#e5edf3', '--user': data.pip ? p.userColor : '#b8e3ce', '--pad': (data.pip ? p.padding : 14) + 'px', '--radius': (data.pip ? p.radius : 0) + 'px', '--lh': data.pip ? p.lineHeight : 1.6 })) style.setProperty(key, value); document.documentElement.style.fontSize = (data.pip ? p.fontSize : 14) + 'px'; }
function renderMessages() {
  const chat = state.chat.conversation; const signature = JSON.stringify(chat.messages); if (signature === messageSignature && current === chat.id) return; messageSignature = signature; current = chat.id;
  const list = $('messages'), nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 100; list.replaceChildren();
  for (const message of chat.messages) {
    const row = node('article', undefined, 'message ' + message.role); row.dataset.id = message.id; row.append(node('div', message.role === 'user' ? 'ТЫ' : 'STILL LOCAL AI', 'role')); const content = node('div', undefined, 'content');
    if (message.role === 'assistant') markdown(content, message.text); else content.textContent = message.text; row.append(content);
    for (const item of message.attachments || []) { const badge = node('button', item.kind === 'image' ? '▧ ' + item.name : '▤ ' + item.title); badge.onclick = action(() => preview(item.id)); row.append(badge); }
    if (message.error) row.append(node('div', message.error, 'error'));
    if (message.searchQuery) row.append(node('div', (message.searchProvider || 'Поиск') + ' · ' + message.searchQuery, 'search-query'));
    if (message.searchDevice) row.append(node('div', 'Смысловой поиск: ' + message.searchDevice, 'search-query'));
    if (message.phase) row.append(node('div', message.phase, 'answer-phase'));
    for (const warning of message.warnings || []) row.append(node('div', warning, 'source-warning'));
    if (message.sources?.length) { const details = node('details', undefined, 'sources-details'), summary = node('summary', 'Источники: ' + message.sources.length); const sources = node('div', undefined, 'answer-sources'); details.append(summary, sources); for (const source of message.sources) { const button = node('button', `[${source.key}] ${source.title} · ${source.location}`); button.onclick = () => showSource(source); sources.append(button); } row.append(details); }
    const tools = node('div', undefined, 'message-tools');
    for (const [label, command] of (message.role === 'assistant' ? [['Копировать', 'copy'], ['Повторить', 'regenerate']] : [['Редактировать', 'edit']])) { const button = node('button', label); button.disabled = Boolean(state.chat.running) && command !== 'copy'; button.onclick = action(async () => { await request(command, message.id); }); tools.append(button); } row.append(tools); list.append(row);
  }
  if (!chat.messages.length) list.append(node('div', 'Этот диалог обрабатывается на устройстве. Прикрепляй страницы и изображения по своему выбору.', 'empty'));
  if (nearBottom || chat.messages.at(-1)?.state === 'streaming') list.scrollTop = list.scrollHeight;
}
function renderAttachments() { const attachments = state.chat.conversation.draft.attachments, signature = JSON.stringify(attachments); if (signature === attachmentSignature) return; attachmentSignature = signature; $('attachments').replaceChildren(); for (const item of attachments) { const row = node('div', undefined, 'attachment'); if (item.thumbnail) { const image = node('img'); image.src = item.thumbnail; image.alt = item.name; row.append(image); } const label = node('span', item.name || item.title, 'name'); label.onclick = action(() => preview(item.id)); const remove = node('button', '×'); remove.onclick = action(() => request('attachment-remove', item.id)); row.append(label, remove); $('attachments').append(row); } }
function render(data) {
  state = data; const chat = state.chat.conversation;
  applyAppearance(state); const selection = $('conversations'); selection.replaceChildren(...state.chat.chats.map(chat => new Option(chat.title, chat.id))); selection.value = chat.id;
  const model = state.assets.models.find(model => model.id === state.settings.model); const labels = { unloaded: 'Выгружена', loading: 'Загрузка модели…', ready: 'Готова', generating: 'Генерация…', error: 'Ошибка' };
  $('model-status').textContent = (model?.name || 'Модель не установлена — открой ⚙') + ' · ' + (labels[state.engine.state] || state.engine.state) + (state.engine.backend ? ' · ' + state.engine.backend.toUpperCase() : '') + (state.engine.tokensPerSecond ? ' · ' + state.engine.tokensPerSecond + ' ток/с' : '');
  $('stop').disabled = !state.chat.running && !state.library?.ocrRunning; $('send').disabled = Boolean(state.chat.running || state.library?.ocrRunning) || sending; $('delete').disabled = state.chat.running?.chatId === chat.id;
  $('search-provider').value = state.settings.searchProvider || 'google'; $('search-verify').hidden = !state.searchVerification;
  const split = state.split; $('split-status').hidden = !state.settings.splitEnabled && !state.engine.fallback; $('split-status').textContent = [state.engine.fallback, state.settings.splitEnabled ? ('Сплит · чат: ' + (state.engine.backend || 'ожидание') + ' · поиск: ' + (split?.device || 'ожидание') + (split?.job ? ' · ' + split.job.completed + '/' + split.job.total + ' фрагм.' : '') + (split?.fallback ? ' · ' + split.fallback : '') + (split?.error ? ' · ' + split.error : '')) : ''].filter(Boolean).join('\n');
  $('internet').checked = Boolean(state.settings.internetEnabled); $('network-note').textContent = state.settings.internetEnabled ? 'Интернет включён: первые 500 символов вопроса отправляются в выбранный поисковик. Книги и история не отправляются. Не вводи секреты в поисковый вопрос.' : 'Интернет выключен. Документы и диалог обрабатываются локально.';
  $('screen-capture').disabled = Boolean(state.capture?.busy); $('screen-capture').title = 'Быстрый снимок экрана · ' + (state.capture?.shortcutRegistered ? 'Ctrl+Alt+A' : 'Ctrl+Alt+A занято другим приложением');
  $('document-count').textContent = (chat.documentIds || []).length; renderLibrary();
  if (inputChat !== chat.id || draftIdentity !== chat.draft.editId) { inputChat = chat.id; draftIdentity = chat.draft.editId; $('input').value = chat.draft.text; autoHeight(); }
  renderMessages(); renderAttachments(); if (state.error) notice(state.error);
}
let renderTimer;
window.localAI.onEvent(event => { if (event.kind === 'state') render(event.data); else if (event.kind === 'delta' && state) { const chat = state.chat.conversation; if (chat.id !== event.chatId) return; const message = chat.messages.find(message => message.id === event.messageId); if (message) { message.text += event.text; clearTimeout(renderTimer); renderTimer = setTimeout(renderMessages, 70); } } });
$('models').onclick = action(() => request('settings-open'));
$('internet').onchange = action(() => request('settings', { internetEnabled: $('internet').checked }));
$('search-provider').onchange = action(() => request('settings', { searchProvider: $('search-provider').value }));
$('search-verify').onclick = action(() => request('search-verify'));
$('screen-capture').onclick = action(() => request('screen-capture'));
$('library-open').onclick = () => { renderLibrary(); $('library-dialog').showModal(); };
$('library-close').onclick = () => $('library-dialog').close();
$('library-import').onclick = action(() => request('library-import'));
$('library-clear').onclick = action(() => request('library-select', []));
$('library-filter').oninput = renderLibrary;
function renderLibrary() {
  if (!state?.library) return; const list = $('library-list'), filter = $('library-filter').value.toLowerCase(); list.replaceChildren();
  const selected = state.chat.conversation.documentIds || [], labels = { indexing: 'Подготовка индекса…', image: 'Изображение — требуется распознавание', ocr: 'Локальное распознавание…', ready: 'Готов к поиску', error: 'Не удалось обработать' };
  for (const item of [...state.library.documents].sort((a, b) => b.importedAt - a.importedAt).filter(item => item.name.toLowerCase().includes(filter))) {
    const row = node('article', undefined, 'library-item'), label = node('label'), check = node('input'); check.type = 'checkbox'; check.checked = selected.includes(item.id); check.setAttribute('aria-label', 'Использовать ' + item.name); check.onchange = action(() => request('library-select', check.checked ? [...selected, item.id] : selected.filter(id => id !== item.id))); label.append(check, node('strong', item.name)); row.append(label);
    row.append(node('div', new Date(item.importedAt).toLocaleString() + ' · ' + (item.size / 1048576).toFixed(1) + ' МБ' + (item.pages ? ' · ' + item.pages + ' стр.' : '') + (item.chunks ? ' · ' + item.chunks + ' фрагм.' : ''), 'library-meta'));
    row.append(node('div', (labels[item.state] || item.state) + (item.progress && item.state !== 'ready' ? ' · ' + item.progress : ''), 'library-meta'));
    if (item.error || item.warning) row.append(node('div', item.error || item.warning, 'source-warning'));
    const tools = node('div', undefined, 'library-actions'); const preview = node('button', 'Предпросмотр'); preview.onclick = action(async () => showSource(await request('library-preview', item.id))); tools.append(preview);
    const semantic = state.split?.job?.id === item.id ? state.split.job : item.semantic?.revision === (item.indexRevision || item.hash) ? item.semantic : null; if (semantic) row.append(node('div', 'Смысловой индекс: ' + semantic.completed + '/' + semantic.total + (semantic.truncated ? ' · часть фрагментов обрезана до 512 токенов' : ''), 'library-meta'));
    const busy = ['indexing', 'ocr'].includes(item.state) || state.split?.job?.id === item.id; if (/^\.(png|jpe?g|webp)$/.test(item.extension)) { const original = node('button', 'Оригинал'); original.onclick = action(async () => showSource(await request('library-image', item.id))); tools.append(original); const ocr = node('button', 'Распознать'); ocr.disabled = busy || Boolean(state.chat.running || state.library.ocrRunning); ocr.onclick = action(() => request('library-ocr', item.id)); tools.append(ocr); } else if (item.state === 'error') { const retry = node('button', 'Повторить'); retry.onclick = action(() => request('library-reindex', item.id)); tools.append(retry); }
    const remove = node('button', 'Удалить'); remove.disabled = busy; remove.onclick = action(async () => { if (confirm('Удалить оригинал и индекс «' + item.name + '» из библиотеки? Цитаты в истории чатов останутся.')) await request('library-remove', item.id); }); tools.append(remove); row.append(tools); list.append(row);
  }
  if (!list.childElementCount) list.append(node('p', state.library.documents.length ? 'Ничего не найдено.' : 'Материалы ещё не загружены. Добавь книгу, заметки или фотографии.', 'library-help'));
}
function showSource(source) { $('source-title').textContent = (source.key ? '[' + source.key + '] ' : '') + (source.title || 'Документ'); $('source-location').textContent = [source.location, source.url, source.fetchedAt ? new Date(source.fetchedAt).toLocaleString() : ''].filter(Boolean).join(' · '); $('source-text').textContent = source.text || ''; $('source-image').hidden = !source.dataURL; if (source.dataURL) $('source-image').src = source.dataURL; else $('source-image').removeAttribute('src'); $('source-link').hidden = !source.url; $('source-link').onclick = action(() => request('open-link', source.url)); if (!$('source-dialog').open) $('source-dialog').showModal(); }
$('source-close').onclick = () => $('source-dialog').close();
$('popout').onclick = action(() => request(state.pip ? 'pip-dock' : 'pip-open'));
$('new').onclick = action(() => request('chat-new'));
$('delete').onclick = action(async () => { if (confirm('Удалить этот локальный диалог?')) await request('chat-delete', state.chat.current); });
$('conversations').onchange = action(() => request('chat-select', $('conversations').value));
$('input').oninput = () => { autoHeight(); clearTimeout(draftTimer); draftTimer = setTimeout(() => request('draft', $('input').value).catch(error => notice(error.message)), 300); };
async function send() { if (sending || state?.chat.running) return; clearTimeout(draftTimer); sending = true; const text = $('input').value; try { await request('send', text); $('input').value = ''; autoHeight(); notice(''); } finally { sending = false; if (state) $('send').disabled = Boolean(state.chat.running); } }
$('send').onclick = action(send); $('input').onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); action(send)(); } };
$('stop').onclick = action(() => request('stop'));
$('files').onclick = action(() => request('attach-files'));
$('attach-page').onclick = action(async () => { await request('context', $('context-type').value); notice('Контекст прикреплён локально. Модель получит его только после отправки.'); });
async function addImage(file) { if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 15 * 1024 * 1024) throw new Error('Поддерживаются PNG, JPEG и WebP до 15 МБ.'); const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('Не удалось прочитать изображение.')); reader.readAsDataURL(file); }); await request('image-add', { name: file.name || 'Изображение', base64: data.split(',')[1] }); }
document.addEventListener('paste', event => { const images = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/')); if (images.length) { event.preventDefault(); action(async () => { for (const image of images) await addImage(image); })(); } });
document.addEventListener('dragover', event => event.preventDefault()); document.addEventListener('drop', event => { event.preventDefault(); action(async () => { for (const file of [...event.dataTransfer.files].slice(0, 8)) await addImage(file); })(); });
async function preview(id) { previewItem = await request('attachment-preview', id); cropRectangle = null; $('crop-box').hidden = true; $('preview-title').textContent = previewItem.name || previewItem.title; const image = previewItem.kind === 'image'; $('image-wrap').hidden = !image; $('preview-text').hidden = image; $('crop').hidden = $('crop-note').hidden = !image || !state.chat.conversation.draft.attachments.some(item => item.id === id); if (image) $('preview-image').src = previewItem.dataURL; else $('preview-text').textContent = previewItem.text; $('preview').showModal(); }
$('preview-close').onclick = () => $('preview').close();
$('image-wrap').onpointerdown = event => { if ($('crop').hidden) return; const r = $('preview-image').getBoundingClientRect(); cropStart = { x: Math.max(0, event.clientX - r.x), y: Math.max(0, event.clientY - r.y) }; event.currentTarget.setPointerCapture(event.pointerId); };
$('image-wrap').onpointermove = event => { if (!cropStart) return; const image = $('preview-image'), r = image.getBoundingClientRect(), x = Math.max(0, Math.min(r.width, event.clientX - r.x)), y = Math.max(0, Math.min(r.height, event.clientY - r.y)); const box = { x: Math.min(x, cropStart.x), y: Math.min(y, cropStart.y), width: Math.abs(x - cropStart.x), height: Math.abs(y - cropStart.y) }; const style = $('crop-box').style; for (const key of ['width', 'height']) style[key] = box[key] + 'px'; style.left = box.x + 'px'; style.top = box.y + 'px'; $('crop-box').hidden = false; cropRectangle = { x: box.x / r.width * image.naturalWidth, y: box.y / r.height * image.naturalHeight, width: box.width / r.width * image.naturalWidth, height: box.height / r.height * image.naturalHeight }; };
$('image-wrap').onpointerup = () => { cropStart = null; };
$('crop').onclick = action(async () => { if (!cropRectangle) throw new Error('Сначала выдели область мышью.'); await request('image-crop', { id: previewItem.id, rectangle: cropRectangle }); $('preview').close(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape' && state?.pip && state.settings.pip.mode === 'text') request('settings', { pip: { mode: 'full', title: true } }); });
document.addEventListener('dblclick', () => { if (state?.pip && state.settings.pip.mode === 'text') request('settings', { pip: { mode: 'full', title: true } }); });
request('state').then(render).catch(error => notice(error.message));
