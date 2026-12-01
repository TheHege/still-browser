const { Worker } = require('node:worker_threads');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { nativeImage } = require('electron');
const { imageSize } = require('image-size');
async function captureComposedWindow(window) {
  if (!window || window.isDestroyed() || window.isContentProtected()) throw new Error('Это окно недоступно для захвата.');
  const { createCanvas, loadImage } = require('@napi-rs/canvas');
  const [width, height] = window.getContentSize();
  const layers = window.contentView.children.filter(view => view.webContents && view.webContents !== window.webContents && !view.webContents.isDestroyed() && view.getVisible()).map(view => ({ view, bounds: view.getBounds(), url: view.webContents.getURL() }));
  const background = await window.webContents.capturePage(), size = background.getSize(), scaleX = size.width / width, scaleY = size.height / height;
  const canvas = createCanvas(size.width, size.height), context = canvas.getContext('2d'); context.drawImage(await loadImage(background.toPNG()), 0, 0);
  for (const { view, bounds, url } of layers) { if (!bounds.width || !bounds.height) continue; const capture = await view.webContents.capturePage(); if (capture.isEmpty()) throw new Error('Часть окна недоступна для захвата.'); if (view.webContents.getURL() !== url || !view.getVisible()) throw new Error('Окно изменилось. Повтори захват.'); context.drawImage(await loadImage(capture.toPNG()), Math.round(bounds.x * scaleX), Math.round(bounds.y * scaleY), Math.round(bounds.width * scaleX), Math.round(bounds.height * scaleY)); }
  if (window.isDestroyed() || window.isContentProtected()) throw new Error('Захват окна больше не разрешён.');
  return nativeImage.createFromBuffer(canvas.toBuffer('image/png'));
}
function extractPDF(bytes) { if (bytes.length > 32 * 1024 * 1024 || bytes.subarray(0, 4).toString() !== '%PDF') throw new Error('Нужен PDF не больше 32 МБ.'); return new Promise((resolve, reject) => { const worker = new Worker(path.join(__dirname, 'pdf-worker.cjs'), { resourceLimits: { maxOldGenerationSizeMb: 512 } }); const timer = setTimeout(() => { worker.terminate(); reject(new Error('PDF слишком сложен. Прикрепи отдельную страницу или её снимок.')); }, 60000); worker.once('message', result => { clearTimeout(timer); worker.terminate(); result.ok ? resolve(result.text) : reject(new Error(result.error)); }); worker.once('error', error => { clearTimeout(timer); worker.terminate(); reject(error); }); worker.postMessage(bytes); }); }
class ImageProcessingEngine {
  constructor(directory) { this.directory = path.join(directory, 'images'); fs.mkdirSync(this.directory, { recursive: true }); this.items = new Map(); }
  async add(bytes, name = 'Изображение') {
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 15 * 1024 * 1024) throw new Error('Изображение должно быть не больше 15 МБ.');
    let dimensions; try { dimensions = imageSize(bytes); } catch { throw new Error('Не удалось прочитать PNG, JPEG или WebP.'); }
    if (!['png', 'jpg', 'jpeg', 'webp'].includes(dimensions.type) || !dimensions.width || !dimensions.height) throw new Error('Поддерживаются PNG, JPEG и WebP.');
    if (dimensions.width * dimensions.height > 40000000) throw new Error('Изображение слишком большое: максимум 40 мегапикселей.');
    let image = nativeImage.createFromBuffer(bytes); if (image.isEmpty()) throw new Error('Не удалось прочитать PNG, JPEG или WebP.');
    let size = image.getSize(); if (size.width * size.height > 40000000) throw new Error('Изображение слишком большое: максимум 40 мегапикселей.');
    if (Math.max(size.width, size.height) > 1536) image = image.resize(size.width >= size.height ? { width: 1536 } : { height: 1536 }); size = image.getSize();
    const id = randomUUID(), file = path.join(this.directory, id + '.jpg'); await fs.promises.writeFile(file, image.toJPEG(85));
    const thumbnail = image.resize(size.width >= size.height ? { width: 180 } : { height: 180 }).toDataURL();
    const item = { id, kind: 'image', name: String(name).slice(0, 150), width: size.width, height: size.height, thumbnail }; this.items.set(id, item); return item;
  }
  file(id) { if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Некорректное изображение.'); const file = path.join(this.directory, id + '.jpg'); if (!fs.existsSync(file)) throw new Error('Изображение больше недоступно.'); return file; }
  async url(id) { return 'data:image/jpeg;base64,' + (await fs.promises.readFile(this.file(id))).toString('base64'); }
  async crop(id, rectangle) { const image = nativeImage.createFromPath(this.file(id)), size = image.getSize(); const r = Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, Math.round(Number(rectangle?.[key]))])); if (!Object.values(r).every(Number.isFinite) || r.x < 0 || r.y < 0 || r.width < 4 || r.height < 4 || r.x + r.width > size.width || r.y + r.height > size.height) throw new Error('Выдели область внутри изображения.'); return this.add(image.crop(r).toPNG(), 'Выбранная область'); }
}
class ContextExtractionEngine {
  constructor(api, images) { this.api = api; this.images = images; }
  tab() { const tab = this.api.active()?.management ? this.api.lastWeb() : this.api.active(); if (!tab || tab.privateContext || !/^https?:\/\//.test(tab.view.webContents.getURL())) throw new Error('Открой обычную страницу сайта. Передача из инкогнито отключена.'); return tab; }
  async attach(mode) {
    if (!['text', 'selection', 'visible', 'dom', 'screenshot', 'window', 'pdf'].includes(mode)) throw new Error('Неизвестный тип контекста.');
    const tab = this.tab(), wc = tab.view.webContents, url = wc.getURL();
    const activeAtStart = this.api.active()?.id;
    if (mode === 'screenshot' || mode === 'window') {
      if (this.api.captureBlocked()) throw new Error('Окно исключено из захвата. Для снимка обычной страницы отключи этот режим. Защищённый контент захватить нельзя.');
      let image; try { image = await (mode === 'window' ? captureComposedWindow(this.api.window()) : wc.capturePage()); } catch { throw new Error('Страница недоступна для захвата. Возможно, она защищена, изменилась или ещё не отрисована.'); }
      if (image.isEmpty()) throw new Error('Снимок не получен. Страница может запрещать захват.');
      const bitmap = image.toBitmap(); let visible = false; for (let i = 0; i < bitmap.length; i += 512) if (bitmap[i] || bitmap[i + 1] || bitmap[i + 2]) { visible = true; break; } if (!visible) throw new Error('Получен пустой или защищённый кадр. Захват не выполнен.');
      if (wc.getURL() !== url || this.api.active()?.id !== activeAtStart || this.api.captureBlocked()) throw new Error('Страница или разрешение захвата изменились. Повтори захват.'); return this.images.add(image.toPNG(), mode === 'window' ? 'Окно Still' : wc.getTitle() || 'Снимок страницы');
    }
    if (mode === 'pdf') { const response = await wc.session.fetch(url, { credentials: 'include', signal: AbortSignal.timeout(30000) }); if (!response.ok) throw new Error('PDF недоступен: HTTP ' + response.status); const chunks = []; let size = 0; for await (const chunk of response.body) { size += chunk.length; if (size > 32 * 1024 * 1024) throw new Error('PDF больше 32 МБ.'); chunks.push(Buffer.from(chunk)); } const text = await extractPDF(Buffer.concat(chunks)); if (wc.getURL() !== url) throw new Error('PDF изменился.'); return { id: randomUUID(), kind: 'context', mode, title: wc.getTitle(), url, text }; }
    const data = await wc.executeJavaScript(`(${function (mode) {
      const safe = el => el && !el.closest('nav,header,footer,aside,script,style,noscript,input,textarea,select,button,[contenteditable],[hidden],[aria-hidden=true],[role=navigation],[role=banner],[role=dialog],[class*=advert],[id*=advert]') && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0';
      const root = document.querySelector('main,article,[role=main]') || document.body;
      let text;
      if (mode === 'selection') { const selection = getSelection(); text = selection?.rangeCount && safe(selection.anchorNode?.parentElement) ? selection.toString().slice(0, 60000) : ''; if (!text.trim()) throw new Error('Выдели текст обычной страницы.'); }
      else {
        const nodes = [...root.querySelectorAll('h1,h2,h3,h4,p,li,table,pre,blockquote,math,[role=math],.katex,.MathJax')].filter(safe).filter(el => !el.parentElement?.closest('table,pre,math,.katex,.MathJax'));
        const parts = []; let length = 0;
        for (const el of nodes.slice(0, 2000)) { const rect = el.getBoundingClientRect(); if (mode === 'visible' && (rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth)) continue; const content = (el.getAttribute('aria-label') || el.innerText || el.textContent || '').trim().slice(0, 10000); if (!content) continue; const item = mode === 'dom' ? { tag: el.tagName.toLowerCase(), text: content } : content; parts.push(item); length += content.length; if (length >= 60000) break; }
        if (!parts.length) { const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let node; while ((node = walker.nextNode()) && length < 60000) if (safe(node.parentElement)) { const value = node.textContent.trim(); if (value) { parts.push(value); length += value.length; } } }
        text = mode === 'dom' ? JSON.stringify(parts, null, 2) : parts.join('\n\n');
      }
      return { title: document.title, url: location.href, text: text.slice(0, 65000) };
    }.toString()})(${JSON.stringify(mode)})`);
    if (wc.getURL() !== url || data.url !== url) throw new Error('Страница изменилась. Повтори прикрепление.');
    if (!data.text.trim()) throw new Error('На странице не найден подходящий текст.');
    return { id: randomUUID(), kind: 'context', mode, ...data };
  }
}
module.exports = { ImageProcessingEngine, ContextExtractionEngine, extractPDF, captureComposedWindow };
