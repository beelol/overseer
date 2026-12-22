// Tiny, reproducible text-bearing PDF and DOCX documents built in memory.
const assert = require('node:assert/strict');
const { extractDocument } = require('../../extension/src/document-text');

function pdf(count = 1) {
  const stream = 'BT /F1 12 Tf 10 100 Td (Bicycle 65) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${'3 0 R '.repeat(count)}] /Count ${count} >>`,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let bytes = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = bytes.length;
    bytes += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const start = bytes.length;
  bytes += 'xref\n0 6\n0000000000 65535 f \n' + offsets.join('');
  return Buffer.from(bytes + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
}

function docx(xml) {
  const { crc32 } = require('node:zlib');
  const path = Buffer.from('word/document.xml');
  const bytes = Buffer.from(xml);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50);
  header.writeUInt16LE(20, 4);
  header.writeUInt32LE(crc32(bytes), 14);
  header.writeUInt32LE(bytes.length, 18);
  header.writeUInt32LE(bytes.length, 22);
  header.writeUInt16LE(path.length, 26);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50);
  header.copy(entry, 6, 4);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(entry.length + path.length, 12);
  end.writeUInt32LE(header.length + path.length + bytes.length, 16);
  return Buffer.concat([header, path, bytes, entry, path, end]);
}

async function check() {
  const extract = (kind, bytes, local = true) => extractDocument({ id: 1, kind, data: bytes.toString('base64') }, local);
  assert.ok((await extract('pdf', pdf(), false)).error);
  assert.ok((await extract('pdf', Buffer.from('wrong format'))).error);
  assert.ok((await extract('pdf', Buffer.alloc(2 * 1024 * 1024 + 1))).error);
  if (process.platform !== 'darwin') return;
  const result = await extract('pdf', pdf());
  assert.equal(result.text, 'Bicycle 65');
  assert.ok((await extract('pdf', pdf(13))).error);
  const text = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Train 110</w:t></w:r></w:p></w:body></w:document>';
  assert.equal((await extract('docx', docx(text))).xml, text);
  assert.ok((await extract('docx', docx('<!DOCTYPE example>' + text))).error);
  assert.ok((await extract('docx', docx('x'.repeat(512 * 1024 + 1)))).error);
}

check().then(() => console.log('Bounded local document reader checks passed.'))
  .catch(error => { console.error(error); process.exitCode = 1; });
