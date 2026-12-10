'use strict';

// Files attached to a Workspace message: what is allowed, how it is checked, and how the agent is shown it.
//   images (PNG, JPEG, WebP, GIF)   -> the model sees the picture
//   PDF                             -> the model reads the document
//   text files (txt, csv, md, json) -> the model reads the text
// Anything else (Word, Excel, zip, programs…) is refused with a plain sentence saying what to use instead.

const MAX_FILES = 4;
const MAX_FILE_BYTES = 5 * 1024 * 1024; // each
const MAX_TOTAL_BYTES = 8 * 1024 * 1024; // per message
const MAX_TEXT_CHARS = 30000; // how much of a text file the agent reads

const IMAGE = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const TEXT = new Set(['text/plain', 'text/csv', 'text/markdown', 'application/json']);
const BY_EXTENSION = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', md: 'text/markdown', json: 'application/json' };

const SAY = 'Attach a picture (PNG, JPG, WebP, GIF), a PDF, or a text file (TXT, CSV, MD, JSON). For Word or Excel, save it as PDF or CSV first.';

function kindOf(mime) {
  if (IMAGE.has(mime)) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  if (TEXT.has(mime)) return 'text';
  return null;
}

/** Checks what the browser sent and returns clean files, or { error }. Never throws. */
function parse(list) {
  if (list === undefined || list === null) return { files: [] };
  if (!Array.isArray(list)) return { error: 'Attachments must be a list of files.' };
  if (list.length > MAX_FILES) return { error: `At most ${MAX_FILES} files can be attached to one message.` };
  const files = [];
  let total = 0;
  for (const f of list) {
    const name = String((f && f.name) || '').replace(/[\\/\0]/g, '_').trim().slice(0, 120);
    if (!name) return { error: 'Every attached file needs a name.' };
    const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
    // the browser's own type wins; a missing or generic one falls back to the extension
    let mime = String((f && f.mime) || '').toLowerCase().split(';')[0].trim();
    if (!kindOf(mime)) mime = BY_EXTENSION[ext] || mime;
    if (!kindOf(mime)) return { error: `“${name}” cannot be read here. ${SAY}` };
    const raw = String((f && f.data) || '');
    if (!raw || !/^[A-Za-z0-9+/=\s]+$/.test(raw)) return { error: `“${name}” could not be read. Try attaching it again.` };
    const data = Buffer.from(raw, 'base64');
    if (data.length === 0) return { error: `“${name}” is empty.` };
    if (data.length > MAX_FILE_BYTES) return { error: `“${name}” is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB. Attach a smaller file.` };
    total += data.length;
    if (total > MAX_TOTAL_BYTES) return { error: `Together the files are larger than ${MAX_TOTAL_BYTES / 1024 / 1024} MB. Attach fewer or smaller files.` };
    files.push({ name, mime, size: data.length, data });
  }
  return { files };
}

/** What the model is given for one attachment (an Anthropic content block). */
function toBlock(att) {
  const kind = kindOf(att.mime);
  const buf = Buffer.isBuffer(att.data) ? att.data : Buffer.from(att.data);
  if (kind === 'image') return { type: 'image', source: { type: 'base64', media_type: att.mime, data: buf.toString('base64') } };
  if (kind === 'pdf') return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') } };
  const text = buf.toString('utf8');
  const cut = text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n… (the file is longer; only the first ${MAX_TEXT_CHARS} characters were read)` : text;
  return { type: 'text', text: `[Attached file: ${att.name}]\n${cut}` };
}

module.exports = { parse, toBlock, kindOf, MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_BYTES, SAY };
