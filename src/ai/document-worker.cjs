const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs/promises');
const { SaxesParser } = require('saxes');
const MAX_TEXT = 20000000;
// Parse data only: DTDs, external entities, macros and document links are never executed.
function xmlEvents(xml, callbacks) {
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => { throw new Error('DTD в документе не поддерживается.'); });
  for (const [event, callback] of Object.entries(callbacks)) parser.on(event, callback);
  parser.write(xml).close();
}
async function officeEntries(file) {
  const yauzl = require('yauzl');
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: true, validateEntrySizes: true }, (error, zip) => {
      if (error) return reject(error);
      const entries = new Map(); let count = 0, total = 0, finished = false;
      const fail = error => { if (!finished) { finished = true; zip.close(); reject(error); } };
      zip.on('error', fail); zip.on('end', () => { if (!finished) { finished = true; resolve(entries); } });
      zip.on('entry', entry => {
        if (++count > 20000 || (total += entry.uncompressedSize) > 160 * 1024 * 1024) return fail(new Error('Слишком большой распакованный документ.'));
        if (!/^(word\/(document|footnotes|endnotes)\.xml|ppt\/slides\/slide\d+\.xml|ppt\/presentation\.xml|ppt\/_rels\/presentation\.xml\.rels|xl\/(sharedStrings|workbook)\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/worksheets\/sheet\d+\.xml)$/.test(entry.fileName)) return zip.readEntry();
        if (entry.uncompressedSize > 40 * 1024 * 1024 || entry.generalPurposeBitFlag & 1) return fail(new Error('Зашифрованный или слишком сложный Office-файл.'));
        zip.openReadStream(entry, (error, stream) => {
          if (error) return fail(error); const parts = []; let length = 0;
          stream.on('data', bytes => { length += bytes.length; if (length > entry.uncompressedSize || length > 40 * 1024 * 1024) { stream.destroy(); fail(new Error('Неверный размер Office-файла.')); } else parts.push(bytes); });
          stream.on('error', fail); stream.on('end', () => { if (!finished) { entries.set(entry.fileName, Buffer.concat(parts).toString('utf8')); zip.readEntry(); } });
        });
      }); zip.readEntry();
    });
  });
}
function paragraphs(xml) {
  let text = '', inText = 0;
  xmlEvents(xml, { opentag: tag => { if (tag.local === 't') inText++; if (tag.local === 'tab') text += '\t'; if (tag.local === 'br') text += '\n'; }, text: value => { if (inText) text += value; }, closetag: tag => { if (tag.local === 't') inText--; if (['p', 'tr'].includes(tag.local)) text += '\n'; if (tag.local === 'tc') text += '\t'; } });
  return text.trim();
}
function orderedParts(entries, root, document, element, targetElement) {
  const relations = new Map(), parts = [];
  const relXML = entries.get(root + '/_rels/' + document + '.xml.rels'), docXML = entries.get(root + '/' + document + '.xml');
  if (relXML) xmlEvents(relXML, { opentag: t => { if (t.local === 'Relationship' && t.attributes.TargetMode?.value !== 'External') relations.set(t.attributes.Id?.value, t.attributes.Target?.value); } });
  if (docXML) xmlEvents(docXML, { opentag: t => { if (t.local === element) { const id = Object.values(t.attributes).find(a => a.local === 'id' && a.prefix === 'r')?.value; const target = relations.get(id); if (target && !target.includes('..')) { const file = target.startsWith('/') ? target.slice(1) : root + '/' + target; if (entries.has(file)) parts.push({ file, name: t.attributes.name?.value }); } } } });
  return parts.length ? parts : [...entries.keys()].filter(name => new RegExp('^' + root + '/' + targetElement + '\\d+\\.xml$').test(name)).sort((a, b) => Number(a.match(/(\d+)\.xml/)[1]) - Number(b.match(/(\d+)\.xml/)[1])).map(file => ({ file }));
}
async function extract(file, extension) {
  const sections = []; let chars = 0, pages = 0, emptyPages = 0;
  const add = (location, text) => { chars += text.length; if (chars > MAX_TEXT) throw new Error('В документе больше 20 млн символов. Раздели книгу на части.'); if (text.trim()) sections.push({ location, text: text.trim() }); };
  if (extension === '.pdf') {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = pdfjs.getDocument({ data: new Uint8Array(await fs.readFile(file)), isEvalSupported: false, useSystemFonts: true, disableFontFace: true, useWorkerFetch: false });
    try {
      const pdf = await task.promise; pages = pdf.numPages;
      if (pages > 1500) throw new Error('Не больше 1500 страниц в одной книге. Раздели PDF.');
      for (let i = 1; i <= pages; i++) {
        const page = await pdf.getPage(i), items = (await page.getTextContent()).items;
        const text = items.map(item => (item.str || '') + (item.hasEOL ? '\n' : ' ')).join('');
        if (!text.trim()) emptyPages++; add('Страница ' + i, text); page.cleanup();
        if (i % 10 === 0) parentPort.postMessage({ progress: `PDF: ${i} / ${pages}` });
      }
    } finally { await task.destroy(); }
  } else if (['.docx', '.pptx', '.xlsx'].includes(extension)) {
    const entries = await officeEntries(file);
    if (extension === '.docx') {
      if (!entries.has('word/document.xml')) throw new Error('Неверный DOCX.');
      for (const name of ['word/document.xml', 'word/footnotes.xml', 'word/endnotes.xml']) if (entries.has(name)) add(name === 'word/document.xml' ? 'Текст документа' : 'Сноски', paragraphs(entries.get(name)));
    } else if (extension === '.pptx') {
      for (const [i, part] of orderedParts(entries, 'ppt', 'presentation', 'sldId', 'slides/slide').entries()) add('Слайд ' + (i + 1), paragraphs(entries.get(part.file)));
    } else {
      const strings = [], names = []; let value = '', inItem = false, inText = false;
      if (entries.has('xl/sharedStrings.xml')) xmlEvents(entries.get('xl/sharedStrings.xml'), { opentag: t => { if (t.local === 'si') { inItem = true; value = ''; } if (t.local === 't') inText = true; }, text: t => { if (inItem && inText) value += t; }, closetag: t => { if (t.local === 't') inText = false; if (t.local === 'si') { strings.push(value); inItem = false; } } });
      if (entries.has('xl/workbook.xml')) xmlEvents(entries.get('xl/workbook.xml'), { opentag: t => { if (t.local === 'sheet') names.push(t.attributes.name?.value || ''); } });
      const sheets = orderedParts(entries, 'xl', 'workbook', 'sheet', 'worksheets/sheet');
      for (const [i, part] of sheets.entries()) { const name = part.file;
        let cell = '', type = '', capture = false, row = '', rowNumber = '';
        xmlEvents(entries.get(name), { opentag: t => { if (t.local === 'row') { row = ''; rowNumber = t.attributes.r?.value || ''; } if (t.local === 'c') { type = t.attributes.t?.value || ''; cell = ''; } if (['v', 't'].includes(t.local)) capture = true; }, text: t => { if (capture) cell += t; }, closetag: t => { if (['v', 't'].includes(t.local)) capture = false; if (t.local === 'c') row += (type === 's' ? strings[Number(cell)] || '' : cell) + '\t'; if (t.local === 'row') add('Лист ' + (part.name || names[i] || i + 1) + ', строка ' + rowNumber, row); } });
      }
    }
  } else {
    const bytes = await fs.readFile(file); let text;
    if (bytes[0] === 0xff && bytes[1] === 0xfe) text = bytes.subarray(2).toString('utf16le');
    else { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    if (text.includes('\0')) throw new Error('Файл не похож на текст UTF-8 / UTF-16.');
    add('Текст', text);
  }
  const chunks = [];
  for (const section of sections) for (let start = 0; start < section.text.length; start += 1100) chunks.push({ id: chunks.length, location: section.location, text: section.text.slice(start, start + 1350) });
  if (!chunks.length) throw new Error('Нет извлекаемого текста. Для сканов используй изображения и локальное распознавание.');
  return { chunks, pages, characters: chars, warning: emptyPages ? `${emptyPages} страниц без текста не индексированы; сканы требуют распознавания.` : '' };
}
if (parentPort) extract(workerData.file, workerData.extension).then(data => parentPort.postMessage({ result: data }), error => parentPort.postMessage({ error: error.message }));
module.exports = { extract, paragraphs, officeEntries };
