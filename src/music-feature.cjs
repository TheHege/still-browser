const { dialog, app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { MusicTransfer } = require('./music-transfer.cjs');
const { YouTubeMusicClient } = require('./music-youtube.cjs');
const { transferQueue } = require('./music-core.cjs');
const musicURL = value => { try { const host = new URL(value).hostname; return host === 'music.youtube.com' || /^(music\.yandex\.(ru|com|kz|by|uz)|music\.yandex|ya\.music)$/.test(host); } catch { return false; } };
class MusicFeature {
  constructor(api) {
    this.api = api; this.locked = false; this.muted = new Map(); this.client = new YouTubeMusicClient(api);
    this.transfer = new MusicTransfer({ directory: api.directory, client: this.client, pause: active => this.pause(active), wait: ms => new Promise(resolve => setTimeout(resolve, ms)) });
  }
  async protect(contents, url) {
    if (contents.isDestroyed()) return;
    if (this.locked && musicURL(url || contents.getURL())) {
      if (!this.muted.has(contents)) this.muted.set(contents, contents.isAudioMuted());
      contents.setAudioMuted(true); contents.send('still:music-lock', true);
      await contents.executeJavaScript("document.querySelectorAll('audio,video').forEach(el=>el.pause());undefined").catch(() => {});
    } else if (this.muted.has(contents)) {
      contents.send('still:music-lock', false); contents.setAudioMuted(this.muted.get(contents)); this.muted.delete(contents);
    }
  }
  async pause(active) { this.locked = active; await Promise.all(this.api.contents().map(wc => this.protect(wc))); }
  snapshot() { return this.transfer.snapshot(); }
  async request(action, payload) {
    switch (action) {
      case 'music-state': return this.snapshot();
      case 'music-connect': this.transfer.checkIdle(); this.client.connect(); return this.snapshot();
      case 'music-import': {
        this.transfer.checkIdle(); const choice = await dialog.showOpenDialog(this.api.window(), { title: 'Выбрать список треков', defaultPath: app.getPath('downloads'), properties: ['openFile'], filters: [{ name: 'Список треков', extensions: ['txt', 'json'] }] });
        if (choice.canceled || !choice.filePaths[0]) return this.snapshot();
        const file = choice.filePaths[0]; if (fs.statSync(file).size > 2000000) throw new Error('Файл больше 2 МБ.');
        return this.transfer.import(fs.readFileSync(file, 'utf8'), path.basename(file), payload?.reversed === true);
      }
      case 'music-prepare': return this.transfer.prepare();
      case 'music-choose': return this.transfer.choose(payload?.jobId, payload?.key, payload?.videoId);
      case 'music-skip-unresolved': return this.transfer.skipUnresolved(payload);
      case 'music-stop': return this.transfer.stop();
      case 'music-start': {
        const job = this.transfer.job; if (!job || job.id !== payload) throw new Error('Список изменился.'); this.transfer.checkIdle();
        const count = transferQueue(job.tracks).filter(row => !['done', 'existing'].includes(row.state)).length;
        const choice = await dialog.showMessageBox(this.api.window(), { type: 'question', title: 'Перенос музыки', message: 'Добавить до ' + count + ' новых лайков в YouTube Music?', detail: 'Только выбранные совпадения, строго с конца списка. Существующие лайки не снимаются и не переставляются. Музыка останется на паузе. Можно остановить и продолжить.', buttons: ['Начать перенос', 'Отмена'], defaultId: 1, cancelId: 1 });
        if (choice.response !== 0) return this.snapshot(); return this.transfer.transfer(payload);
      }
      case 'music-report': {
        if (!this.transfer.job) throw new Error('Сначала загрузи список.');
        const choice = await dialog.showSaveDialog(this.api.window(), { title: 'Сохранить отчёт переноса', defaultPath: 'Still-music-report.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
        if (!choice.canceled && choice.filePath) await fs.promises.writeFile(choice.filePath, JSON.stringify(this.snapshot(), null, 2), 'utf8'); return this.snapshot();
      }
      default: throw new Error('Неизвестная команда переноса музыки.');
    }
  }
}
module.exports = { MusicFeature, musicURL };
