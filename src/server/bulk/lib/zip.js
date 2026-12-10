'use strict';

const zlib = require('node:zlib');

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;

// Minimal ZIP reader — enough to read the small, tool-generated .xlsx archives this
// module needs (sharedStrings.xml / worksheet XML), without an external dependency.
// Supports STORED (0) and DEFLATE (8) compression, which covers every .xlsx writer
// in common use (Excel, Google Sheets export, openpyxl, exceljs, SheetJS).
function readZipEntries(buf) {
  let eocdOffset = -1;
  const searchStart = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= searchStart; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Not a valid ZIP/XLSX file: End Of Central Directory record not found');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);

  const entries = new Map();
  let ptr = centralDirOffset;

  for (let e = 0; e < totalEntries; e++) {
    const sig = buf.readUInt32LE(ptr);
    if (sig !== CENTRAL_DIR_SIGNATURE) {
      throw new Error('Corrupt ZIP central directory at entry ' + e);
    }
    const compressionMethod = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen);

    const lhSig = buf.readUInt32LE(localHeaderOffset);
    if (lhSig !== LOCAL_FILE_SIGNATURE) {
      throw new Error('Corrupt ZIP local header for ' + name);
    }
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const compressedData = buf.subarray(dataStart, dataStart + compressedSize);

    let data;
    if (compressionMethod === 0) {
      data = Buffer.from(compressedData);
    } else if (compressionMethod === 8) {
      data = zlib.inflateRawSync(compressedData);
    } else {
      throw new Error('Unsupported ZIP compression method ' + compressionMethod + ' for ' + name);
    }

    entries.set(name, data);
    ptr += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

module.exports = { readZipEntries };
