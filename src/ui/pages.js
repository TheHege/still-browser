window.initialSignals = { focused: document.hasFocus(), hidden: document.hidden, visibility: document.visibilityState };
const $ = id => document.getElementById(id);
if ($('home-search')) {
  $('home-search').addEventListener('submit', event => {
    event.preventDefault();
    const value = $('query').value.trim();
    if (!value) return;
    if (window.stillHome) { window.stillHome.navigate(value); return; }
    if (value === 'still://check' || value === 'still://check/') location.href = 'still://check/';
    else if (/^https?:\/\//i.test(value)) location.href = value;
    else if (!/\s/.test(value) && value.includes('.') && !value.includes(':')) location.href = 'https://' + value;
    else location.href = 'https://www.google.com/search?q=' + encodeURIComponent(value);
  });
}
if ($('focus-value')) {
  window.observedEvents = [];
  window.fieldFocusCount = 0;
  window.fieldBlurCount = 0;
  const update = () => {
    $('focus-value').textContent = String(document.hasFocus());
    $('visibility-value').textContent = document.visibilityState;
    $('hidden-value').textContent = String(document.hidden);
    for (const [id, test] of Object.entries({ 'count-blur': name => name === 'window.blur', 'count-focus': name => name === 'window.focus', 'count-visibility': name => name.startsWith('document.visibilitychange'), 'count-clipboard': name => /^document\.(copy|cut|paste)$/.test(name), 'count-key': name => name === 'document.keydown' })) if ($(id)) $(id).textContent = String(window.observedEvents.filter(test).length);
  };
  const log = name => {
    window.observedEvents.push(name);
    const item = document.createElement('li');
    const time = document.createElement('time'); time.textContent = new Date().toLocaleTimeString(window.StillI18n.language === 'en' ? 'en-US' : 'ru-RU');
    const text = document.createElement('span'); text.textContent = name;
    item.append(time, text); $('events').prepend(item);
    while ($('events').children.length > 40) $('events').lastChild.remove();
    update();
  };
  for (const type of ['blur', 'focus']) window.addEventListener(type, event => { if (event.target === window) log('window.' + type); });
  document.addEventListener('visibilitychange', () => log('document.visibilitychange → ' + document.visibilityState));
  for (const type of ['copy', 'cut', 'paste', 'keydown']) document.addEventListener(type, () => log('document.' + type));
  for (const field of document.querySelectorAll('input')) {
    field.addEventListener('focus', () => { window.fieldFocusCount++; $('input-status').textContent = window.StillI18n.t('Фокус: ') + field.getAttribute('aria-label'); });
    field.addEventListener('blur', () => { window.fieldBlurCount++; });
  }
  if ($('clear-events')) $('clear-events').onclick = () => { window.observedEvents = []; $('events').replaceChildren(); update(); };
  if ($('frame-origin')) $('frame-origin').textContent = location.origin;
  if ($('api-integrity')) {
    const native = Function.prototype.toString.call(Document.prototype.hasFocus).includes('[native code]');
    $('api-integrity').textContent = native ? window.StillI18n.t('hasFocus выглядит нативным по toString. Это только одна поверхностная проверка.') : window.StillI18n.t('hasFocus переопределён: это видно через Function.prototype.toString.');
  }
  if ($('worker-check')) $('worker-check').onclick = () => {
    const blobURL = URL.createObjectURL(new Blob(['postMessage({cpu:navigator.hardwareConcurrency,memory:navigator.deviceMemory,languages:navigator.languages})'], { type: 'text/javascript' }));
    let worker;
    const cleanup = () => { worker?.terminate(); URL.revokeObjectURL(blobURL); };
    try {
      worker = new Worker(blobURL);
      worker.onmessage = event => { $('worker-result').textContent = JSON.stringify({ page: { cpu: navigator.hardwareConcurrency, memory: navigator.deviceMemory, languages: navigator.languages }, worker: event.data }, null, 2); cleanup(); };
      worker.onerror = () => { $('worker-result').textContent = window.StillI18n.t('Не удалось запустить Worker.'); cleanup(); };
    } catch (error) { $('worker-result').textContent = error.message; cleanup(); }
  };
  update(); setInterval(update, 200);
}
