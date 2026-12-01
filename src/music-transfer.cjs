const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parseSource, rankCandidates, chooseAutomatic, transferQueue, exactKey, videoID } = require('./music-core.cjs');
class MusicTransfer {
  constructor(api) {
    this.api = api; this.file = path.join(api.directory, 'music-transfer.json'); this.busy = false; this.cancel = false; this.running = null;
    this.job = null; this.readError = '';
    try { if (fs.existsSync(this.file)) { const data = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (!data || !Array.isArray(data.tracks) || !data.stats || typeof data.id !== 'string' || data.tracks.some(row => typeof row.key !== 'string' || !Array.isArray(row.candidates))) throw new Error('format'); this.job = data; } }
    catch { this.readError = 'Не удалось прочитать сохранённый перенос. Файл оставлен без изменений; выбери исходный список заново.'; }
    if (this.job && !['completed', 'loaded', 'review'].includes(this.job.phase)) { this.job.phase = 'paused'; this.job.message = 'Предыдущий сеанс завершён. При продолжении лайки будут проверены заново.'; }
  }
  save() { const temporary = this.file + '.tmp'; fs.writeFileSync(temporary, JSON.stringify(this.job, null, 2), { mode: 0o600 }); fs.renameSync(temporary, this.file); }
  snapshot() { return { busy: this.busy, error: this.readError, job: this.job ? structuredClone(this.job) : null }; }
  checkIdle() { if (this.busy) throw new Error('Сначала останови текущую операцию.'); }
  import(text, name = '', reversed = false, checkpoints = []) {
    this.checkIdle(); const data = parseSource(text, reversed); this.readError = '';
    this.job = { id: randomUUID(), ...data, name: path.basename(name), phase: 'loaded', account: null, message: 'Файл прочитан. Войди в YouTube Music и найди совпадения.', completed: 0, existingCount: 0, createdAt: Date.now() };
    for (const track of this.job.tracks) { const checkpoint = checkpoints.find(row => exactKey(row.artist, row.title) === exactKey(track.artist, track.title) && videoID(row.videoId)); if (checkpoint) { track.known = true; track.selected = { videoId: checkpoint.videoId, title: track.title, artists: [track.artist] }; track.state = 'known'; } }
    this.save(); return this.snapshot();
  }
  launch(kind, task) {
    this.checkIdle(); if (!this.job) throw new Error('Сначала выбери файл с треками.');
    this.busy = true; this.cancel = false; this.job.phase = kind; this.job.message = '';
    this.running = (async () => {
      try { this.save(); await this.api.pause(true); await task(); }
      catch (error) { this.job.phase = 'paused'; this.job.message = error.message; try { this.save(); } catch {} }
      finally { await this.api.pause(false).catch(() => {}); this.busy = false; }
    })();
    return this.snapshot();
  }
  stop() { if (this.busy) { this.cancel = true; this.job.message = 'Остановка после текущего запроса. Подтверждённые лайки сохраняются.'; } return this.snapshot(); }
  async binding() {
    const account = await this.api.client.account();
    if (this.job.account && this.job.account !== account) throw new Error('Выбран другой аккаунт. Верни исходный аккаунт или создай новый перенос.');
    this.job.account = account; this.save(); return account;
  }
  prepare() {
    return this.launch('searching', async () => {
      const account = await this.binding(), liked = await this.api.client.liked(account, () => this.cancel);
      this.job.existingCount = liked.length; const ids = new Set(liked.map(row => row.videoId));
      if (this.job.tracks.some(row => row.known && !ids.has(row.selected.videoId))) throw new Error('Ранее перенесённый трек не найден в лайках. Убедись, что открыт нужный аккаунт; повторно его не добавляю.');
      for (const track of this.job.tracks) {
        if (this.cancel) break;
        if (track.known) { track.state = 'existing'; continue; }
        if (['done', 'existing', 'skipped'].includes(track.state) || track.selected) continue;
        const existing = rankCandidates(track, liked).find(row => row.artist === 1 && row.titleScore === 1 && row.versionOK);
        if (existing) { track.selected = existing; track.state = 'existing'; this.save(); continue; }
        track.candidates = rankCandidates(track, await this.api.client.search(track, account));
        track.selected = chooseAutomatic(track.candidates); track.state = track.selected ? 'ready' : track.candidates.length ? 'review' : 'not-found';
        this.save(); await this.api.wait(220);
      }
      this.job.phase = this.cancel ? 'paused' : 'review'; this.job.message = this.cancel ? 'Поиск остановлен. Можно продолжить.' : 'Проверь совпадения. Новые лайки ещё не добавлены.'; this.save();
    });
  }
  choose(jobId, key, id) {
    this.checkIdle(); if (this.job?.id !== jobId) throw new Error('Список изменился. Обнови страницу.'); if (this.job.started) throw new Error('После начала записи совпадения зафиксированы. Можно только продолжить или загрузить новый список.');
    const track = this.job.tracks.find(row => row.key === key); if (!track || track.known || ['done', 'existing', 'writing', 'uncertain'].includes(track.state)) throw new Error('Этот трек нельзя изменить.');
    if (id === 'skip') { track.selected = null; track.state = 'skipped'; }
    else { const candidate = track.candidates.find(row => row.videoId === id); if (!candidate) throw new Error('Выбери найденный вариант.'); track.selected = candidate; track.state = 'ready'; }
    this.job.phase = 'review'; this.save(); return this.snapshot();
  }
  transfer(jobId) {
    if (this.job?.id !== jobId) throw new Error('Список изменился.');
    if (this.job.tracks.some(row => ['pending', 'review', 'not-found'].includes(row.state))) throw new Error('Сначала выбери или пропусти все неразрешённые треки.');
    return this.launch('transferring', async () => {
      const account = await this.binding(), old = await this.api.client.liked(account, () => this.cancel);
      const existing = new Set(old.map(row => row.videoId)); this.job.existingCount = existing.size;
      if (this.job.tracks.some(row => row.known && !existing.has(row.selected.videoId))) throw new Error('Ранее перенесённый лайк не найден. Проверь аккаунт.');
      this.job.started = true; this.save();
      for (const track of transferQueue(this.job.tracks)) {
        if (this.cancel) break;
        const id = track.selected.videoId;
        if (existing.has(id)) { if (track.state !== 'done') track.state = 'existing'; this.save(); continue; }
        // A journalled successful write disappearing must not silently change the relative order.
        if (track.state === 'done' || track.state === 'existing') throw new Error('Ранее подтверждённый лайк отсутствует: ' + track.title + '. Проверь аккаунт и библиотеку.');
        const state = await this.api.client.state(id, account);
        if (this.cancel) break;
        if (state === 'LIKE') { existing.add(id); track.state = 'existing'; this.save(); continue; }
        if (state !== 'INDIFFERENT') throw new Error('У трека уже стоит дизлайк или статус неизвестен: ' + track.title + '. Перенос остановлен.');
        track.state = 'writing'; this.save();
        try {
          await this.api.client.like(id, account);
          let verified = false;
          for (let attempt = 0; attempt < 3; attempt++) { await this.api.wait(1200); if (await this.api.client.state(id, account) === 'LIKE') { verified = true; break; } }
          if (!verified) throw new Error('Лайк не подтверждён. Повторной записи автоматически не будет.');
          existing.add(id); track.state = 'done'; this.job.completed++; this.save();
        } catch (error) { track.state = 'uncertain'; this.save(); throw new Error(track.artist + ' — ' + track.title + ': ' + error.message); }
      }
      if (!this.cancel) {
        const final = new Set((await this.api.client.liked(account)).map(row => row.videoId));
        if ([...existing].some(id => !final.has(id))) throw new Error('Итоговая проверка не подтвердила часть лайков. Старые лайки не менялись; проверь библиотеку.');
      }
      this.job.phase = this.cancel ? 'paused' : 'completed'; this.job.message = this.cancel ? 'Остановлено. Продолжение проверит уже записанные лайки.' : 'Перенос завершён и проверен. Существующие лайки сохранены.'; this.save();
    });
  }
  skipUnresolved(jobId) { this.checkIdle(); if (this.job?.id !== jobId || this.job.started) throw new Error('Список изменился или уже начат.'); for (const track of this.job.tracks) if (['pending', 'review', 'not-found'].includes(track.state)) { track.state = 'skipped'; track.selected = null; } this.save(); return this.snapshot(); }
}
module.exports = { MusicTransfer };
