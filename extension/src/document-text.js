// Extract only the bytes the owner selected. No user-supplied paths, shell,
// temporary files, profile credentials or network clients enter these readers.
const { execFile } = require('node:child_process');

const LIMIT = 2 * 1024 * 1024;
const PDF_TEXT = `
  ObjC.import('PDFKit');
  const bytes = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const doc = $.PDFDocument.alloc.initWithData(bytes);
  if (!doc || doc.isEncrypted || !doc.allowsCopying || doc.pageCount > 12) throw Error('pdf');
  let text = '';
  for (let i = 0; i < doc.pageCount; ++i) {
    const page = ObjC.unwrap(doc.pageAtIndex(i).string);
    if (typeof page !== 'string' || !page.trim()) throw Error('missing text layer');
    text += (i ? '\\n' : '') + page;
    if (text.length > 8192) throw Error('text too large');
  }
  text;
`;

function read(program, args, input, maxBuffer) {
  return new Promise((resolve, reject) => {
    const child = execFile(program, args, {
      encoding: 'buffer', timeout: 6000, killSignal: 'SIGKILL', maxBuffer,
      env: { LANG: 'en_US.UTF-8' }
    }, (err, stdout) => err ? reject(err) : resolve(stdout));
    // Invalid input can make a reader exit before stdin drains.
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

let busy = false;
async function extractDocument({ id, kind, data }, local) {
  if (!local || process.platform !== 'darwin') {
    return { id, error: 'PDF and Word import needs a local Mac window. Copy the relevant text instead.' };
  }
  if (busy) return { id, error: 'Another document is being read. Try again when it finishes.' };
  const error = 'Could not read this document. Use a short DOCX or a searchable PDF up to 12 pages, or paste an excerpt.';
  if (!Number.isSafeInteger(id) || typeof data !== 'string' || data.length > Math.ceil(LIMIT / 3) * 4) {
    return { id, error };
  }
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > LIMIT || bytes.toString('base64') !== data) return { id, error };
  busy = true;
  try {
    const decode = buffer => new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    if (kind === 'pdf' && bytes.subarray(0, 5).toString() === '%PDF-') {
      const raw = await read('/usr/bin/osascript', ['-l', 'JavaScript', '-e', PDF_TEXT], bytes, 8193);
      return { id, text: decode(raw).trim() };
    }
    if (kind === 'docx' && bytes.length >= 4 && bytes.readUInt32LE() === 0x04034b50) {
      // macOS bsdtar streams only the main document XML to stdout. Never
      // extract the archive to the workspace or open linked resources.
      const raw = await read('/usr/bin/tar', ['-xOf', '-', 'word/document.xml'], bytes, 512 * 1024);
      const xml = decode(raw);
      if (!/<!DOCTYPE|<!ENTITY/i.test(xml)) return { id, xml };
    }
  } catch {
    // Keep reader errors private. They can include parts of the document.
  } finally {
    busy = false;
  }
  return { id, error };
}

module.exports = { extractDocument };
