const $ = id => document.getElementById(id);
let state, displayedUrl = '', displayedId, sideUrl = '', toastTimer;
let platformApplied = false;
const command = async (name, payload) => {
  try {
    const result = await window.still.command(name, payload);
    if (result?.ok === false) showToast(result.error);
    return result;
  } catch (error) { showToast(error.message); }
};
function showToast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 7000);
}
function render(next) {
  state = next;
  if (!platformApplied && state.platform?.mac) {
    platformApplied = true;
    document.querySelectorAll('[title]').forEach(node => { node.title = node.title.replaceAll('Ctrl+', '⌘'); });
    $('toggle-taskbar').querySelector('span').textContent = window.StillI18n.t('Без Dock');
    $('hide-to-tray').querySelector('span').textContent = window.StillI18n.t('В меню');
    $('hide-to-tray').setAttribute('aria-label', window.StillI18n.t('Скрыть окно в строку меню'));
  }
  $('toggle-tab-tree').classList.toggle('active', Boolean(state.tree?.visible));
  $('toggle-tab-tree').setAttribute('aria-expanded', String(Boolean(state.tree?.visible)));
  const current = state.tabs.find(tab => tab.id === state.activeId);
  $('zoom-page').textContent = state.zoom + '%';
  $('zoom-page').disabled = !/^https?:/.test(current?.url || '');
  $('password-offer').hidden = !state.passwordOffer;
  $('address').setAttribute('aria-expanded', String(state.popup?.visible && state.popup.mode === 'suggestions'));
  const tabs = state.tabs.map(tab => {
    const node = document.createElement('div');
    node.className = 'tab' + (tab.id === state.activeId ? ' active' : '') + (tab.enabled && tab.applied ? ' shielded' : '') + (tab.loading ? ' loading' : '') + (tab.private ? ' private-tab' : '');
    node.setAttribute('role', 'tab');
    node.setAttribute('aria-selected', String(tab.id === state.activeId));
    node.tabIndex = 0;
    const dot = document.createElement('span'); dot.className = 'dot';
    const title = document.createElement('span'); title.className = 'title'; title.translate = false; title.textContent = (tab.private ? '◉ ' : '') + tab.title;
    const close = document.createElement('button'); close.className = 'close'; close.textContent = '×'; close.title = window.StillI18n.t('Закрыть вкладку'); close.setAttribute('aria-label', window.StillI18n.t('Закрыть ') + tab.title);
    close.onclick = event => { event.stopPropagation(); command('close-tab', tab.id); };
    node.onclick = () => command('select-tab', tab.id);
    // Prevent Chromium's middle-button autoscroll and handle the completed click once.
    node.onmousedown = event => { if (event.button === 1) event.preventDefault(); };
    node.onauxclick = event => { if (event.button === 1) { event.preventDefault(); event.stopPropagation(); command('close-tab', tab.id); } };
    node.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); command('select-tab', tab.id); } };
    node.append(dot, title, close); return node;
  });
  const tabStrip = $('tabs'), scrollLeft = tabStrip.scrollLeft;
  tabStrip.replaceChildren(...tabs);
  tabStrip.scrollLeft = scrollLeft;
  if (displayedId !== state.activeId) tabStrip.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (current && (current.url !== displayedUrl || current.id !== displayedId)) {
    $('address').value = current.url === 'still://home/' ? '' : current.url;
    displayedUrl = current.url; displayedId = current.id;
  }
  $('back').disabled = !state.canGoBack;
  $('forward').disabled = !state.canGoForward;
  const enabled = current?.enabled;
  const pending = enabled && current?.applied !== true;
  $('shield').className = 'shield' + (!enabled ? ' off' : pending ? ' pending' : '');
  $('shield-label').textContent = !enabled ? window.StillI18n.t('Обычный режим') : pending ? window.StillI18n.t('Проверяем режим') : window.StillI18n.t('Фокус скрыт');
  $('shield').setAttribute('aria-pressed', String(Boolean(enabled)));
  $('shield').disabled = Boolean(current?.management || !current?.signalAvailable);
  $('shield').title = current?.signalAvailable ? window.StillI18n.t('Изменить передачу фокуса и видимости для этой вкладки') : window.StillI18n.t('Сначала включи ограничение фокуса или видимости в настройках приватности');
  if (current?.management) $('shield-label').textContent = window.StillI18n.t('Настройки');
  $('side-header').hidden = !state.side || Boolean(state.ai?.pip);
  $('ai-provider').value = state.ai?.provider || 'gemini';
  $('side-form').hidden = Boolean(state.side?.localAI);
  $('side-header').classList.toggle('private-side', Boolean(state.side?.private));
  $('private-status').hidden = !current?.private;
  $('new-private-tab').classList.toggle('active', Boolean(current?.private));
  $('toggle-capture').disabled = !state.captureProtection?.supported;
  if (!state.captureProtection?.supported) $('toggle-capture').title = state.captureProtection?.reason || window.StillI18n.t('Недоступно на этой платформе');
  $('toggle-capture').classList.toggle('active', Boolean(state.captureProtection?.enabled));
  $('toggle-capture').setAttribute('aria-pressed', String(Boolean(state.captureProtection?.enabled)));
  $('capture-label').textContent = state.captureProtection?.enabled ? window.StillI18n.t('Захват: исключать') : window.StillI18n.t('Захват: обычный');
  $('hide-to-tray').disabled = !state.tray?.available;
  $('toggle-taskbar').disabled = !state.tray?.available;
  $('toggle-taskbar').classList.toggle('active', Boolean(state.tray?.taskbarHidden));
  $('toggle-taskbar').setAttribute('aria-pressed', String(Boolean(state.tray?.taskbarHidden)));
  $('toggle-taskbar').title = state.platform?.mac ? (state.tray?.taskbarHidden ? window.StillI18n.t('Вернуть значок Still в Dock.') : window.StillI18n.t('Скрыть значок Still в Dock, сохранив окно открытым. Вернуть через значок Still в строке меню.')) : (state.tray?.taskbarHidden ? window.StillI18n.t('Вернуть кнопку окна на панель задач. Окно останется открытым.') : window.StillI18n.t('Убрать кнопку с панели задач, сохранив окно открытым. Значок Still в трее станет похож на Wi-Fi.'));
  $('hide-to-tray').title = (state.platform?.mac ? window.StillI18n.t('Скрыть окно в строку меню') : window.StillI18n.t('Свернуть в трей')) + (state.tray?.shortcutRegistered ? ' · ' + state.tray.shortcutLabel + window.StillI18n.t('. То же сочетание вернёт окно.') : window.StillI18n.t('. Вернуть через значок Still; сочетание сейчас недоступно.'));
  if (state.side?.url !== sideUrl) { $('side-address').value = state.side?.url || ''; sideUrl = state.side?.url; }
  const pageStatus = current?.error || (current?.loading ? window.StillI18n.t('Загрузка…') : enabled && current?.applied ? window.StillI18n.t('Передача фокуса и видимости ограничена в этой вкладке') : window.StillI18n.t('Страница получает обычные сигналы браузера'));
  $('status').textContent = (current?.private ? window.StillI18n.t('Инкогнито · ') : '') + (state.captureProtection?.enabled ? window.StillI18n.t('Исключение окна из захвата запрошено · ') : '') + pageStatus;
}
for (const id of ['new-tab', 'new-private-tab', 'toggle-capture', 'hide-to-tray', 'toggle-taskbar', 'toggle-tab-tree', 'back', 'forward', 'reload', 'check', 'toggle-side', 'close-side', 'browser-menu']) $(id).onclick = () => command(id);
let treeHoverTimer;
$('toggle-tab-tree').onmouseenter = () => { clearTimeout(treeHoverTimer); treeHoverTimer = setTimeout(() => command('tree-preview', true), 140); };
$('toggle-tab-tree').onmouseleave = () => { clearTimeout(treeHoverTimer); command('tree-preview', false); };
$('shield').onclick = () => command('toggle-shield');
$('address-form').onsubmit = event => { event.preventDefault(); clearTimeout(suggestTimer); command('address-commit', $('address').value); };
let suggestTimer;
const anchor = node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
function suggest() { clearTimeout(suggestTimer); suggestTimer = setTimeout(() => { if (document.activeElement === $('address')) command('address-suggest', { query: $('address').value, anchor: anchor($('address-form')) }); }, 90); }
$('address').oninput = suggest;
$('address').onfocus = suggest;
$('address').onkeydown = event => {
  if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); clearTimeout(suggestTimer); command('address-key', event.key); }
  if (event.key === 'Escape') { event.preventDefault(); clearTimeout(suggestTimer); command('address-close', true); }
};
document.addEventListener('pointerdown', event => { if (!event.target.closest('#address-form')) { clearTimeout(suggestTimer); if (state?.popup?.mode === 'suggestions') command('address-close'); } });
window.still.onAddressChoice(value => { $('address').value = value; });
$('zoom-page').onclick = () => command('zoom-menu', anchor($('zoom-page')));
$('password-offer').onclick = () => command('show-password-offer');
$('share-context').onclick = () => command(state.side?.localAI ? 'ai-attach' : 'prepare-context');
$('ai-provider').onchange = () => command('ai-provider', $('ai-provider').value);
$('ai-popout').onclick = () => command('ai-pip');
$('side-form').onsubmit = event => { event.preventDefault(); command('side-navigate', $('side-address').value); };
window.still.onState(render);
window.still.onAddressFocus(() => { $('address').focus(); $('address').select(); });
window.still.command('state').then(render);
window.addEventListener('still-language', () => { platformApplied = false; if (state) render(state); });
// Vertical wheels and horizontal trackpads both scroll the strip, never the website below it.
$('tabs').addEventListener('wheel', event => {
  if (event.ctrlKey || event.metaKey) return;
  const strip = $('tabs');
  if (strip.scrollWidth <= strip.clientWidth) return;
  event.preventDefault();
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  strip.scrollLeft += delta * (event.deltaMode === 1 ? 36 : event.deltaMode === 2 ? strip.clientWidth : 1);
}, { passive: false });
document.addEventListener('keydown', event => {
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.key.toLowerCase() === 'l') { event.preventDefault(); $('address').focus(); $('address').select(); }
  if (mod && event.key === ',') { event.preventDefault(); command('settings'); }
  if (mod && event.key.toLowerCase() === 't') { event.preventDefault(); command('new-tab'); }
  if (mod && event.shiftKey && event.key.toLowerCase() === 'n') { event.preventDefault(); command('new-private-tab'); }
  if (mod && event.key.toLowerCase() === 'w') { event.preventDefault(); command('close-tab', state.activeId); }
});
