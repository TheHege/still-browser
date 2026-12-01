(() => {
  const $ = id => document.getElementById(id); let timer, data, signature = '', loading = false;
  const labels = { pending: 'Ожидает поиска', ready: 'Готов', review: 'Нужен выбор', 'not-found': 'Не найден', existing: 'Уже в лайках', known: 'Ранее перенесён: нужна сверка', writing: 'Записывается', uncertain: 'Результат требует проверки', done: 'Перенесён и проверен', skipped: 'Пропущен' };
  const phases = { loaded: 'Список загружен', searching: 'Поиск', review: 'Проверка совпадений', transferring: 'Перенос', paused: 'Приостановлено', completed: 'Готово' };
  const node = (tag, text, cls) => { const element = document.createElement(tag); if (text !== undefined) element.textContent = text; if (cls) element.className = cls; return element; };
  async function request(action, payload) { const result = await window.settingsAPI.request(action, payload); if (!result.ok) throw new Error(result.error); return result.data; }
  function action(callback) { return async () => { try { await callback(); } catch (error) { $('music-message').textContent = error.message; } }; }
  function render(next) {
    data = next; const job = data.job, busy = data.busy;
    for (const id of ['music-import', 'music-connect', 'music-prepare']) $(id).disabled = busy;
    $('music-stop').disabled = !busy; $('music-report').disabled = !job;
    $('music-prepare').disabled ||= !job || Boolean(job.started);
    const unresolved = job?.tracks.filter(row => ['pending', 'review', 'not-found'].includes(row.state)).length || 0;
    $('music-start').disabled = busy || !job || unresolved > 0 || job.phase === 'completed';
    $('music-skip').disabled = busy || !unresolved || job?.started;
    if (!job) { $('music-summary').textContent = 'Список ещё не загружен.'; $('music-message').textContent = data.error || ''; $('music-list').replaceChildren(); return; }
    const count = state => job.tracks.filter(row => row.state === state).length;
    $('music-summary').textContent = job.name + ' · строк: ' + job.stats.lines + ' · уникальных: ' + job.stats.unique + ' · дублей: ' + job.stats.duplicates + ' · неизвестных исполнителей: ' + job.stats.unknown + '\nГотовы: ' + count('ready') + ' · нужен выбор: ' + unresolved + ' · уже лайкнуты: ' + count('existing') + ' · перенесены: ' + count('done') + ' · ' + (phases[job.phase] || job.phase);
    $('music-message').textContent = job.message || '';
    const filter = $('music-filter').value;
    const rows = job.tracks.filter(row => filter === 'all' || (filter === 'review' ? ['review', 'not-found', 'pending'].includes(row.state) : row.state === 'ready'));
    const nextSignature = JSON.stringify([busy, job.started, filter, rows]);
    if (nextSignature === signature || $('music-list').contains(document.activeElement)) return;
    signature = nextSignature; const list = $('music-list'); list.replaceChildren();
    for (const track of rows) {
      const row = node('div', undefined, 'list-item music-row'), main = node('div', undefined, 'item-main');
      main.append(node('div', (track.index + 1) + '. ' + track.artist + ' — ' + track.title, 'item-title'), node('div', labels[track.state] || track.state, 'item-sub'));
      if (track.selected) main.append(node('div', 'YouTube: ' + track.selected.artists.join(', ') + ' — ' + track.selected.title + ' · ' + track.selected.videoId, 'item-sub'));
      row.append(main);
      if (!track.known && !['done', 'existing', 'writing', 'uncertain'].includes(track.state)) {
        const actions = node('div', undefined, 'music-selection'), select = node('select');
        select.setAttribute('aria-label', 'Совпадение для ' + track.title); select.append(new Option('Выбрать вариант…', ''), new Option('Пропустить трек', 'skip'));
        for (const candidate of track.candidates) select.append(new Option(candidate.artists.join(', ') + ' — ' + candidate.title + (candidate.duration ? ' · ' + candidate.duration : '') + ' [' + candidate.videoId + ']' + (candidate.versionOK ? '' : ' ⚠ другая версия'), candidate.videoId));
        select.value = track.selected?.videoId || (track.state === 'skipped' ? 'skip' : ''); select.disabled = busy || job.started;
        select.onchange = action(async () => { if (select.value) { const next = await request('music-choose', { jobId: job.id, key: track.key, videoId: select.value }); select.blur(); render(next); } });
        actions.append(select); row.append(actions);
      }
      list.append(row);
    }
    if (!rows.length) list.append(node('p', 'Для этого фильтра треков нет.'));
  }
  async function refresh() { if (loading || $('music').hidden) return; loading = true; try { render(await request('music-state')); } catch (error) { $('music-message').textContent = error.message; } finally { loading = false; } }
  $('music-import').onclick = action(async () => { signature = ''; render(await request('music-import', { reversed: $('music-reversed').checked })); });
  $('music-connect').onclick = action(() => request('music-connect'));
  $('music-prepare').onclick = action(async () => render(await request('music-prepare')));
  $('music-start').onclick = action(async () => render(await request('music-start', data.job.id)));
  $('music-stop').onclick = action(async () => render(await request('music-stop')));
  $('music-report').onclick = action(() => request('music-report'));
  $('music-skip').onclick = action(async () => { if (confirm('Пропустить все треки, для которых ещё не выбрано совпадение?')) render(await request('music-skip-unresolved', data.job.id)); });
  $('music-filter').onchange = () => { signature = ''; if (data) render(data); };
  window.StillMusic = { open: async () => { await refresh(); timer = setInterval(refresh, 1000); }, close: () => { clearInterval(timer); timer = null; } };
})();
