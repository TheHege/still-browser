const { crc32 } = require('node:zlib');
function zip(entries) {
  const local = [], central = []; let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const bytes = Buffer.from(value), filename = Buffer.from(name), header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt32LE(crc32(bytes), 14); header.writeUInt32LE(bytes.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, bytes); const record = Buffer.alloc(46); record.writeUInt32LE(0x02014b50); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6); record.writeUInt32LE(crc32(bytes), 16); record.writeUInt32LE(bytes.length, 20); record.writeUInt32LE(bytes.length, 24); record.writeUInt16LE(filename.length, 28); record.writeUInt32LE(offset, 42); central.push(record, filename); offset += header.length + filename.length + bytes.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16); return Buffer.concat([...local, directory, end]);
}
function pdf(pages = 1) {
  const objects = [null, '<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => (4 + i * 2) + ' 0 R').join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for (let i = 1; i <= pages; i++) { const text = i === pages ? 'The invented planet Virelia has exactly 47 moons.' : 'Ordinary astronomy textbook introductory page ' + i + '.'; const stream = `BT /F1 14 Tf 40 700 Td (${text}) Tj ET`; objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + (i - 1) * 2} 0 R >>`, `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`); }
  let body = '%PDF-1.4\n', offsets = [0]; for (let i = 1; i < objects.length; i++) { offsets.push(Buffer.byteLength(body)); body += `${i} 0 obj\n${objects[i]}\nendobj\n`; } const xref = Buffer.byteLength(body); body += `xref\n0 ${objects.length}\n0000000000 65535 f \n` + offsets.slice(1).map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`; return Buffer.from(body);
}
const office = {
  'notes.docx': { 'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Virelia has 47 moons.</w:t></w:r></w:p><w:p><w:r><w:t>Second paragraph &amp; numbers.</w:t></w:r></w:p></w:body></w:document>' },
  'slides.pptx': { 'ppt/slides/slide2.xml': '<p:sld xmlns:p="ppt" xmlns:a="drawing"><a:p><a:r><a:t>Virelia observatory: 47 moons.</a:t></a:r></a:p></p:sld>', 'ppt/slides/slide1.xml': '<p:sld xmlns:p="ppt" xmlns:a="drawing"><a:p><a:r><a:t>Introduction</a:t></a:r></a:p></p:sld>' },
  'table.xlsx': { 'xl/sharedStrings.xml': '<sst><si><t>Virelia</t></si></sst>', 'xl/workbook.xml': '<workbook><sheets><sheet name="Astronomy"/></sheets></workbook>', 'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="7"><c r="A7" t="s"><v>0</v></c><c r="B7"><v>47</v></c><c r="C7"><f>1+1</f><v>2</v></c><c r="D7" t="inlineStr"><is><t>moons</t></is></c></row></sheetData></worksheet>' }
};
module.exports = { zip, pdf, office };
