const content = document.getElementById('content');
const el = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; };
async function command(name, payload) { const result = await window.still.command(name, payload); if (result?.ok === false) content.append(el('p', result.error, 'error')); }
function button(text, name, payload, className) { const node = el('button', text, className); node.onclick = () => command(name, payload); return node; }
function render(data) {
  content.replaceChildren();
  if (data.mode === 'suggestions') {
    content.setAttribute('role', 'listbox');
    for (const [index, row] of (data.rows || []).entries()) {
      const node = button(undefined, 'address-choose', row.key, 'suggestion' + (index === data.selected ? ' selected' : ''));
      node.setAttribute('role', 'option'); node.setAttribute('aria-selected', String(index === data.selected));
      node.onmousedown = event => event.preventDefault();
      const text = el('div', undefined, 'text'); text.append(el('div', row.title, 'title'), el('div', row.subtitle, 'subtitle'));
      node.append(el('span', row.kind === 'search' ? '⌕' : '◷', 'symbol'), text); content.append(node);
    }
  } else if (data.mode === 'password' && data.offer) {
    content.removeAttribute('role');
    content.append(el('h2', 'Сохранить введённый пароль?'), el('p', data.offer.origin), el('p', data.offer.username || 'Без логина'), el('p', 'Локально, с системным шифрованием. Успешный вход сайт подтверждает отдельно.'));
    const actions = el('div', undefined, 'actions');
    for (const [choice, label] of [['save', 'Сохранить'], ['dismiss', 'Не сейчас'], ['never', 'Никогда для сайта']]) actions.append(button(label, 'password-offer-action', { token: data.offer.token, choice }, choice === 'save' ? 'primary' : ''));
    content.append(actions);
  } else if (data.mode === 'zoom') {
    content.removeAttribute('role'); content.append(el('h2', 'Масштаб сайта'));
    const row = el('div', undefined, 'zoom'); row.append(button('−', 'zoom-change', -1), el('strong', data.percent + '%'), button('+', 'zoom-change', 1)); content.append(row);
    const actions = el('div', undefined, 'actions'); actions.append(button('Сбросить', 'zoom-change', 0), button('Закрыть', 'popup-close')); content.append(actions);
  }
}
window.still.onPopover(render); window.still.command('popup-state').then(render);
