const $ = id => document.getElementById(id);
let state, signature = '', previousActive;
async function command(name, payload) {
  try { const result = await window.still.command(name, payload); if (result?.ok === false) $('summary').textContent = result.error; return result; }
  catch (error) { $('summary').textContent = error.message; }
}
function button(label, text, callback, className = '') {
  const node = document.createElement('button'); node.type = 'button'; node.textContent = text; node.title = label; node.setAttribute('aria-label', label); node.className = className; node.onclick = event => { event.stopPropagation(); callback(); }; return node;
}
function render(next, force = false) {
  state = next;
  $('pin').setAttribute('aria-pressed', String(!state.tree.peek));
  $('pin').title = state.tree.peek ? window.StillI18n.t('Закрепить: оставить открытым при уходе мыши') : window.StillI18n.t('Открепить: закрывать при уходе мыши');
  $('total').textContent = state.tabs.length;
  const currentSignature = JSON.stringify([state.tabs, state.activeId, $('search').value]);
  if (!force && signature === currentSignature) return;
  signature = currentSignature;
  const scroll = $('trees').scrollTop, focused = document.activeElement.closest('[role=treeitem]')?.dataset.id;
  const children = new Map(), byID = new Map(state.tabs.map(tab => [tab.id, tab]));
  for (const tab of state.tabs) { const parent = byID.has(tab.parentId) ? tab.parentId : null; if (!children.has(parent)) children.set(parent, []); children.get(parent).push(tab); }
  const query = $('search').value.trim().toLowerCase(), matches = new Set();
  if (query) for (const tab of state.tabs) if ((tab.title + ' ' + tab.url).toLowerCase().includes(query)) {
    for (let item = tab; item && !matches.has(item.id); item = byID.get(item.parentId)) matches.add(item.id);
  }
  const descendantCount = id => (children.get(id) || []).reduce((total, child) => total + 1 + descendantCount(child.id), 0);
  function branch(tab, level) {
    if (query && !matches.has(tab.id)) return null;
    const childTabs = children.get(tab.id) || [], open = childTabs.length > 0 && (!tab.collapsed || Boolean(query));
    const li = document.createElement('li'); li.dataset.id = tab.id; li.id = 'tab-' + tab.id; li.role = 'treeitem'; li.tabIndex = tab.id === state.activeId ? 0 : -1;
    li.setAttribute('aria-level', level); li.setAttribute('aria-selected', String(tab.id === state.activeId)); if (childTabs.length) li.setAttribute('aria-expanded', String(open));
    li.className = [tab.id === state.activeId ? 'active' : '', tab.private ? 'private' : '', tab.loading ? 'loading' : ''].filter(Boolean).join(' ');
    const row = document.createElement('div'); row.className = 'node-row';
    const disclosure = button(open ? window.StillI18n.t('Свернуть ветку') : window.StillI18n.t('Развернуть ветку'), open ? '⌄' : '›', () => command('tree-collapse', tab.id), 'disclosure' + (!childTabs.length ? ' leaf' : '')); disclosure.tabIndex = -1; if (!childTabs.length) disclosure.setAttribute('aria-hidden', 'true'); row.append(disclosure);
    const main = button(tab.title + '\n' + tab.url, '', () => command('tree-select', tab.id), 'node-main'); main.tabIndex = -1;
    const dot = document.createElement('span'); dot.className = 'node-dot'; const title = document.createElement('span'); title.className = 'node-title'; title.translate = false; title.textContent = tab.title || window.StillI18n.t('Новая вкладка'); main.append(dot, title); row.append(main);
    if (childTabs.length && !open) { const count = document.createElement('span'); count.className = 'descendant-count'; count.textContent = '+' + descendantCount(tab.id); row.append(count); }
    const actions = document.createElement('span'); actions.className = 'node-actions';
    if (!tab.management) actions.append(button(window.StillI18n.t('Новая дочерняя вкладка'), '+', () => command('tree-new-child', tab.id)));
    if (tab.parentId) actions.append(button(window.StillI18n.t('Переместить в корень дерева'), '↖', () => command('tree-root', tab.id)));
    actions.append(button(window.StillI18n.t('Закрыть вкладку; дочерние останутся открыты'), '×', () => command('close-tab', tab.id), 'remove')); row.append(actions); li.append(row);
    li.onclick = event => { if (event.target === li || event.target === row) command('tree-select', tab.id); };
    li.onkeydown = event => {
      if (event.target !== li) return;
      const nodes = [...$('trees').querySelectorAll('[role=treeitem]')], index = nodes.indexOf(li); let target;
      if (event.key === 'ArrowDown') target = nodes[index + 1];
      else if (event.key === 'ArrowUp') target = nodes[index - 1];
      else if (event.key === 'Home') target = nodes[0];
      else if (event.key === 'End') target = nodes.at(-1);
      else if (event.key === 'ArrowRight') { if (childTabs.length && !open) command('tree-collapse', tab.id); else target = nodes[index + 1]; }
      else if (event.key === 'ArrowLeft') { if (childTabs.length && open) command('tree-collapse', tab.id); else target = $('tab-' + tab.parentId); }
      else if (event.key === 'Enter' || event.key === ' ') command('tree-select', tab.id);
      else return;
      event.preventDefault(); event.stopPropagation(); target?.focus();
    };
    if (open) { const group = document.createElement('ul'); group.role = 'group'; for (const child of childTabs) { const item = branch(child, level + 1); if (item) group.append(item); } li.append(group); }
    return li;
  }
  $('trees').replaceChildren();
  for (const privateMode of [false, true]) {
    const tabs = state.tabs.filter(tab => tab.private === privateMode), roots = (children.get(null) || []).filter(tab => tab.private === privateMode);
    const list = document.createElement('ul'); list.role = 'group'; list.className = 'root-list';
    for (const tab of roots) { const node = branch(tab, 1); if (node) list.append(node); }
    if (!list.children.length) continue;
    const heading = document.createElement('div'); heading.className = 'group-title'; heading.textContent = privateMode ? window.StillI18n.t('◉ Инкогнито') : window.StillI18n.t('◐ Обычные вкладки'); const count = document.createElement('b'); count.textContent = tabs.length; heading.append(count); $('trees').append(heading, list);
  }
  if (!$('trees').children.length) { const empty = document.createElement('div'); empty.className = 'empty'; empty.textContent = window.StillI18n.t('Подходящих вкладок нет'); $('trees').append(empty); }
  $('summary').textContent = query ? window.StillI18n.t('Совпадения с родительскими ветками') : window.StillI18n.t('Ветки можно сворачивать');
  $('trees').scrollTop = scroll;
  if (focused) $('tab-' + focused)?.focus({ preventScroll: true });
  if (previousActive !== state.activeId) $('tab-' + state.activeId)?.scrollIntoView({ block: 'nearest' });
  previousActive = state.activeId;
}
$('search').oninput = () => render(state, true);
$('close').onclick = () => command('tree-close');
$('pin').onclick = () => command('tree-pin');
$('expand-all').onclick = () => command('tree-expand-all');
$('collapse-all').onclick = () => command('tree-collapse-all');
$('panel').onmouseenter = () => command('tree-hold', true);
$('panel').onmouseleave = () => command('tree-hold', false);
document.addEventListener('pointerdown', event => { if (!event.target.closest('#panel')) command('tree-close'); });
document.addEventListener('keydown', event => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'w') { event.preventDefault(); command('close-tab', state.activeId); } });
window.still.onState(render);
window.still.command('state').then(render);

window.addEventListener('still-language', () => { if (state) render(state, true); });
