// Overseer: file bytes as text for the review.
'use strict';
/**
 * A file's bytes as text. UTF-8 (with or without a BOM) first, then UTF-16 with a BOM, then
 * Windows-1252 (a superset of Latin-1 for text), which decodes any byte. Bytes that look like
 * a program or an image (NUL bytes, or many control characters) are binary.
 */
const ENCODING_NAMES = { 'utf-8': 'UTF-8', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE', 'windows-1252': 'Windows-1252 (Latin-1)' };
function decodeText(data) {
  if (!data.length) return { text: '', encoding: 'utf-8' };
  if (data[0] === 0xff && data[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(data.subarray(2)), encoding: 'utf-16le' };
  if (data[0] === 0xfe && data[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(data.subarray(2)), encoding: 'utf-16be' };
  if (data.includes(0)) return { binary: true };
  let control = 0;
  for (const byte of data.subarray(0, 8192)) if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13 && byte !== 12 && byte !== 27) control++;
  if (control > Math.min(data.length, 8192) * 0.1) return { binary: true };
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(data), encoding: 'utf-8' }; } catch {}
  try { return { text: new TextDecoder('windows-1252').decode(data), encoding: 'windows-1252' }; }
  catch { return { text: data.toString('latin1'), encoding: 'windows-1252' }; }
}
module.exports = { decodeText, ENCODING_NAMES };
