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
    $('toggle-taskbar').querySelector('span').textContent = 'Без Dock';
    $('hide-to-tray').querySelector('span').textContent = 'В меню';
    $('hide-to-tray').setAttribute('aria-label', 'Скрыть окно в строку меню');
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
    const title = document.createElement('span'); title.className = 'title'; title.textContent = (tab.private ? '◉ ' : '') + tab.title;
    const close = document.createElement('button'); close.className = 'close'; close.textContent = '×'; close.title = 'Закрыть вкладку'; close.setAttribute('aria-label', 'Закрыть ' + tab.title);
    close.onclick = event => { event.stopPropagation(); command('close-tab', tab.id); };
    node.onclick = () => command('select-tab', tab.id);
    node.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); command('select-tab', tab.id); } };
    node.append(dot, title, close); return node;
  });
  $('tabs').replaceChildren(...tabs);
  if (current && (current.url !== displayedUrl || current.id !== displayedId)) {
    $('address').value = current.url === 'still://home/' ? '' : current.url;
    displayedUrl = current.url; displayedId = current.id;
  }
  $('back').disabled = !state.canGoBack;
  $('forward').disabled = !state.canGoForward;
  const enabled = current?.enabled;
  const pending = enabled && current?.applied !== true;
  $('shield').className = 'shield' + (!enabled ? ' off' : pending ? ' pending' : '');
  $('shield-label').textContent = !enabled ? 'Обычный режим' : pending ? 'Проверяем режим' : 'Фокус скрыт';
  $('shield').setAttribute('aria-pressed', String(Boolean(enabled)));
  $('shield').disabled = Boolean(current?.management || !current?.signalAvailable);
  $('shield').title = current?.signalAvailable ? 'Изменить передачу фокуса и видимости для этой вкладки' : 'Сначала включи ограничение фокуса или видимости в настройках приватности';
  if (current?.management) $('shield-label').textContent = 'Настройки';
  $('side-header').hidden = !state.side || Boolean(state.ai?.pip);
  $('ai-provider').value = state.ai?.provider || 'gemini';
  $('side-form').hidden = Boolean(state.side?.localAI);
  $('side-header').classList.toggle('private-side', Boolean(state.side?.private));
  $('private-status').hidden = !current?.private;
  $('new-private-tab').classList.toggle('active', Boolean(current?.private));
  $('toggle-capture').disabled = !state.captureProtection?.supported;
  if (!state.captureProtection?.supported) $('toggle-capture').title = state.captureProtection?.reason || 'Недоступно на этой платформе';
  $('toggle-capture').classList.toggle('active', Boolean(state.captureProtection?.enabled));
  $('toggle-capture').setAttribute('aria-pressed', String(Boolean(state.captureProtection?.enabled)));
  $('capture-label').textContent = state.captureProtection?.enabled ? 'Захват: исключать' : 'Захват: обычный';
  $('hide-to-tray').disabled = !state.tray?.available;
  $('toggle-taskbar').disabled = !state.tray?.available;
  $('toggle-taskbar').classList.toggle('active', Boolean(state.tray?.taskbarHidden));
  $('toggle-taskbar').setAttribute('aria-pressed', String(Boolean(state.tray?.taskbarHidden)));
  $('toggle-taskbar').title = state.platform?.mac ? (state.tray?.taskbarHidden ? 'Вернуть значок Still в Dock.' : 'Скрыть значок Still в Dock, сохранив окно открытым. Вернуть через значок Still в строке меню.') : (state.tray?.taskbarHidden ? 'Вернуть кнопку окна на панель задач. Окно останется открытым.' : 'Убрать кнопку с панели задач, сохранив окно открытым. Значок Still в трее станет похож на Wi-Fi.');
  $('hide-to-tray').title = (state.platform?.mac ? 'Скрыть окно в строку меню' : 'Свернуть в трей') + (state.tray?.shortcutRegistered ? ' · ' + state.tray.shortcutLabel + '. То же сочетание вернёт окно.' : '. Вернуть через значок Still; сочетание сейчас недоступно.');
  if (state.side?.url !== sideUrl) { $('side-address').value = state.side?.url || ''; sideUrl = state.side?.url; }
  const pageStatus = current?.error || (current?.loading ? 'Загрузка…' : enabled && current?.applied ? 'Передача фокуса и видимости ограничена в этой вкладке' : 'Страница получает обычные сигналы браузера');
  $('status').textContent = (current?.private ? 'Инкогнито · ' : '') + (state.captureProtection?.enabled ? 'Исключение окна из захвата запрошено · ' : '') + pageStatus;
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
document.addEventListener('keydown', event => {
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.key.toLowerCase() === 'l') { event.preventDefault(); $('address').focus(); $('address').select(); }
  if (mod && event.key === ',') { event.preventDefault(); command('settings'); }
  if (mod && event.key.toLowerCase() === 't') { event.preventDefault(); command('new-tab'); }
  if (mod && event.shiftKey && event.key.toLowerCase() === 'n') { event.preventDefault(); command('new-private-tab'); }
  if (mod && event.key.toLowerCase() === 'w') { event.preventDefault(); command('close-tab', state.activeId); }
});
