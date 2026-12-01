const { parentPort } = require('node:worker_threads');
parentPort.on('message', async bytes => {
  try { const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs'); const task = pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: true, disableFontFace: true, useWorkerFetch: false }); const pdf = await task.promise; const parts = []; let length = 0;
    for (let i = 1; i <= Math.min(pdf.numPages, 200) && length < 80000; i++) { const page = await pdf.getPage(i), text = (await page.getTextContent()).items.map(item => item.str || '').join(' '); parts.push('Страница ' + i + '\n' + text); length += text.length; page.cleanup(); }
    await task.destroy(); const text = parts.join('\n\n').slice(0, 80000); if (!text.trim()) throw new Error('В PDF нет извлекаемого текста. Прикрепи снимок страницы для распознавания.'); parentPort.postMessage({ ok: true, text });
  } catch (error) { parentPort.postMessage({ ok: false, error: 'PDF: ' + error.message }); }
});
