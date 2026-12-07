(() => {
  const $ = id => document.getElementById(id); let timer, data, signature = '', loading = false;
  const labels = { pending: window.StillI18n.t('Ожидает поиска'), ready: window.StillI18n.t('Готов'), review: window.StillI18n.t('Нужен выбор'), 'not-found': window.StillI18n.t('Не найден'), existing: window.StillI18n.t('Уже в лайках'), known: window.StillI18n.t('Ранее перенесён: нужна сверка'), writing: window.StillI18n.t('Записывается'), uncertain: window.StillI18n.t('Результат требует проверки'), done: window.StillI18n.t('Перенесён и проверен'), skipped: window.StillI18n.t('Пропущен') };
  const phases = { loaded: window.StillI18n.t('Список загружен'), searching: window.StillI18n.t('Поиск'), review: window.StillI18n.t('Проверка совпадений'), transferring: window.StillI18n.t('Перенос'), paused: window.StillI18n.t('Приостановлено'), completed: window.StillI18n.t('Готово') };
  const node = (tag, text, cls) => { const element = document.createElement(tag); if (text !== undefined) element.textContent = text; if (cls) element.className = cls; return element; };
  async function request(action, payload) { const result = await window.settingsAPI.request(action, payload); if (!result.ok) throw new Error(result.error); return result.data; }
  function action(callback) { return async () => { try { await callback(); } catch (error) { $('music-message').textContent = error.message; } }; }
  window.addEventListener('still-language', () => { signature = ''; if (data) render(data); });
  function render(next) {
    data = next; const job = data.job, busy = data.busy;
    for (const id of ['music-import', 'music-connect', 'music-prepare']) $(id).disabled = busy;
    $('music-stop').disabled = !busy; $('music-report').disabled = !job;
    $('music-prepare').disabled ||= !job || Boolean(job.started);
    const unresolved = job?.tracks.filter(row => ['pending', 'review', 'not-found'].includes(row.state)).length || 0;
    $('music-start').disabled = busy || !job || unresolved > 0 || job.phase === 'completed';
    $('music-skip').disabled = busy || !unresolved || job?.started;
    if (!job) { $('music-summary').textContent = window.StillI18n.t('Список ещё не загружен.'); $('music-message').textContent = data.error || ''; $('music-list').replaceChildren(); return; }
    const count = state => job.tracks.filter(row => row.state === state).length;
    $('music-summary').textContent = job.name + window.StillI18n.t(' · строк: ') + job.stats.lines + window.StillI18n.t(' · уникальных: ') + job.stats.unique + window.StillI18n.t(' · дублей: ') + job.stats.duplicates + window.StillI18n.t(' · неизвестных исполнителей: ') + job.stats.unknown + window.StillI18n.t('\nГотовы: ') + count('ready') + window.StillI18n.t(' · нужен выбор: ') + unresolved + window.StillI18n.t(' · уже лайкнуты: ') + count('existing') + window.StillI18n.t(' · перенесены: ') + count('done') + ' · ' + (window.StillI18n.t(phases[job.phase] || job.phase));
    $('music-message').textContent = job.message || '';
    const filter = $('music-filter').value;
    const rows = job.tracks.filter(row => filter === 'all' || (filter === 'review' ? ['review', 'not-found', 'pending'].includes(row.state) : row.state === 'ready'));
    const nextSignature = JSON.stringify([busy, job.started, filter, rows]);
    if (nextSignature === signature || $('music-list').contains(document.activeElement)) return;
    signature = nextSignature; const list = $('music-list'); list.replaceChildren();
    for (const track of rows) {
      const row = node('div', undefined, 'list-item music-row'), main = node('div', undefined, 'item-main');
      main.append(node('div', (track.index + 1) + '. ' + track.artist + ' — ' + track.title, 'item-title'), node('div', window.StillI18n.t(labels[track.state] || track.state), 'item-sub'));
      if (track.selected) main.append(node('div', 'YouTube: ' + track.selected.artists.join(', ') + ' — ' + track.selected.title + ' · ' + track.selected.videoId, 'item-sub'));
      row.append(main);
      if (!track.known && !['done', 'existing', 'writing', 'uncertain'].includes(track.state)) {
        const actions = node('div', undefined, 'music-selection'), select = node('select');
        select.setAttribute('aria-label', window.StillI18n.t('Совпадение для ') + track.title); select.append(new Option(window.StillI18n.t('Выбрать вариант…'), ''), new Option(window.StillI18n.t('Пропустить трек'), 'skip'));
        for (const candidate of track.candidates) select.append(new Option(candidate.artists.join(', ') + ' — ' + candidate.title + (candidate.duration ? ' · ' + candidate.duration : '') + ' [' + candidate.videoId + ']' + (candidate.versionOK ? '' : window.StillI18n.t(' ⚠ другая версия')), candidate.videoId));
        select.value = track.selected?.videoId || (track.state === 'skipped' ? 'skip' : ''); select.disabled = busy || job.started;
        select.onchange = action(async () => { if (select.value) { const next = await request('music-choose', { jobId: job.id, key: track.key, videoId: select.value }); select.blur(); render(next); } });
        actions.append(select); row.append(actions);
      }
      list.append(row);
    }
    if (!rows.length) list.append(node('p', window.StillI18n.t('Для этого фильтра треков нет.')));
  }
  async function refresh() { if (loading || $('music').hidden) return; loading = true; try { render(await request('music-state')); } catch (error) { $('music-message').textContent = error.message; } finally { loading = false; } }
  $('music-import').onclick = action(async () => { signature = ''; render(await request('music-import', { reversed: $('music-reversed').checked })); });
  $('music-connect').onclick = action(() => request('music-connect'));
  $('music-prepare').onclick = action(async () => render(await request('music-prepare')));
  $('music-start').onclick = action(async () => render(await request('music-start', data.job.id)));
  $('music-stop').onclick = action(async () => render(await request('music-stop')));
  $('music-report').onclick = action(() => request('music-report'));
  $('music-skip').onclick = action(async () => { if (confirm(window.StillI18n.t('Пропустить все треки, для которых ещё не выбрано совпадение?'))) render(await request('music-skip-unresolved', data.job.id)); });
  $('music-filter').onchange = () => { signature = ''; if (data) render(data); };
  window.StillMusic = { open: async () => { await refresh(); timer = setInterval(refresh, 1000); }, close: () => { clearInterval(timer); timer = null; } };
})();
