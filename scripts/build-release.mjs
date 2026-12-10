import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date = new Date()) {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { dosDate, dosTime };
}

const EXCLUDED_TOP_DIRS = new Set(['.git', 'node_modules', 'dist', 'release', '.vscode', '.idea', 'coverage']);
const ALLOWED_DATA_FILES = new Set(['data/.gitkeep', 'data/config.example.json']);

/**
 * Determina se un percorso relativo POSIX deve essere escluso dal pacchetto di distribuzione.
 * Regola inderogabile: nessun archivio dati operativo, utente, chiave o audit.log può mai essere incluso.
 */
export function shouldIncludeInRelease(relPosixPath) {
  const clean = relPosixPath.replace(/^\/+/, '');
  if (!clean) return false;
  const parts = clean.split('/');
  const top = parts[0];
  const base = parts[parts.length - 1];

  if (EXCLUDED_TOP_DIRS.has(top)) return false;

  if (top === 'data') {
    return ALLOWED_DATA_FILES.has(clean);
  }

  const lowerBase = base.toLowerCase();
  if (
    lowerBase.endsWith('.tmp') ||
    lowerBase.includes('.tmp.') ||
    lowerBase.includes('.corrotto') ||
    lowerBase === '.port' ||
    lowerBase === '.port.err' ||
    lowerBase === '.instance.lock' ||
    lowerBase === '.ds_store' ||
    lowerBase === 'thumbs.db' ||
    lowerBase === 'desktop.ini' ||
    lowerBase.startsWith('repomix-output.') ||
    lowerBase.startsWith('npm-debug.log')
  ) {
    return false;
  }

  return true;
}

function collectReleaseFiles(rootDir, outAbsPath) {
  const results = [];
  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (outAbsPath && path.resolve(fullPath) === outAbsPath) continue;
      const relPosix = path.relative(rootDir, fullPath).split(path.sep).join('/');
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        const top = relPosix.split('/')[0];
        if (EXCLUDED_TOP_DIRS.has(top)) continue;
        if (relPosix.startsWith('data/') && relPosix !== 'data') continue;
        walk(fullPath);
      } else if (entry.isFile()) {
        if (shouldIncludeInRelease(relPosix)) {
          results.push({ relPosix, fullPath });
        }
      }
    }
  }
  walk(rootDir);
  return results;
}

/**
 * Costruisce un archivio ZIP standard (PKZIP 2.0, Deflate + UTF-8) usando esclusivamente moduli nativi Node.js.
 */
export async function buildReleaseZip({ rootDir = DEFAULT_ROOT, outFile = null } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  let pkgVersion = '1.0.0';
  const pkgPath = path.join(resolvedRoot, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      pkgVersion = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || '1.0.0';
    } catch {}
  }

  const targetOut = outFile
    ? path.resolve(outFile)
    : path.join(resolvedRoot, 'dist', `registro-cdm-csm-clam-v${pkgVersion}.zip`);

  const files = collectReleaseFiles(resolvedRoot, targetOut);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const item of files) {
    const rawData = await fs.promises.readFile(item.fullPath);
    const stat = await fs.promises.stat(item.fullPath);
    const { dosDate, dosTime } = toDosDateTime(stat.mtime);
    const crc = computeCrc32(rawData);
    const deflated = rawData.length > 0 ? zlib.deflateRawSync(rawData, { level: 9 }) : Buffer.alloc(0);
    const useDeflate = rawData.length > 0 && deflated.length < rawData.length;
    const compData = useDeflate ? deflated : rawData;
    const compMethod = useDeflate ? 8 : 0;
    const nameBuf = Buffer.from(item.relPosix, 'utf8');
    const flags = 0x0800; // UTF-8 filename

    // Local file header (30 bytes + filename)
    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4); // version needed 2.0
    localHdr.writeUInt16LE(flags, 6);
    localHdr.writeUInt16LE(compMethod, 8);
    localHdr.writeUInt16LE(dosTime, 10);
    localHdr.writeUInt16LE(dosDate, 12);
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(compData.length, 18);
    localHdr.writeUInt32LE(rawData.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);

    // Central directory header (46 bytes + filename)
    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(0x02014b50, 0);
    centralHdr.writeUInt16LE(20, 4); // version made by
    centralHdr.writeUInt16LE(20, 6); // version needed
    centralHdr.writeUInt16LE(flags, 8);
    centralHdr.writeUInt16LE(compMethod, 10);
    centralHdr.writeUInt16LE(dosTime, 12);
    centralHdr.writeUInt16LE(dosDate, 14);
    centralHdr.writeUInt32LE(crc, 16);
    centralHdr.writeUInt32LE(compData.length, 20);
    centralHdr.writeUInt32LE(rawData.length, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt16LE(0, 30); // extra len
    centralHdr.writeUInt16LE(0, 32); // comment len
    centralHdr.writeUInt16LE(0, 34); // disk number
    centralHdr.writeUInt16LE(0, 36); // internal attrs
    centralHdr.writeUInt32LE(0, 38); // external attrs
    centralHdr.writeUInt32LE(offset, 42); // relative offset of local header

    localParts.push(localHdr, nameBuf, compData);
    centralParts.push(centralHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + compData.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const zipBuffer = Buffer.concat([...localParts, centralBuf, eocd]);
  await fs.promises.mkdir(path.dirname(targetOut), { recursive: true });
  await fs.promises.writeFile(targetOut, zipBuffer);

  return {
    outFile: targetOut,
    filesCount: files.length,
    sizeBytes: zipBuffer.length,
    includedFiles: files.map((f) => f.relPosix),
  };
}

/**
 * Legge le voci dalla Central Directory di un buffer ZIP (usato per verifica automatica e test).
 */
export function readZipEntries(zipBuf) {
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('EOCD ZIP non trovato.');
  }
  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  let cdPos = zipBuf.readUInt32LE(eocdOffset + 16);
  const entries = [];

  for (let idx = 0; idx < totalEntries; idx++) {
    if (zipBuf.readUInt32LE(cdPos) !== 0x02014b50) {
      throw new Error(`Firma Central Directory non valida all'offset ${cdPos}`);
    }
    const compressionMethod = zipBuf.readUInt16LE(cdPos + 10);
    const crc32 = zipBuf.readUInt32LE(cdPos + 16);
    const compressedSize = zipBuf.readUInt32LE(cdPos + 20);
    const uncompressedSize = zipBuf.readUInt32LE(cdPos + 24);
    const nameLen = zipBuf.readUInt16LE(cdPos + 28);
    const extraLen = zipBuf.readUInt16LE(cdPos + 30);
    const commentLen = zipBuf.readUInt16LE(cdPos + 32);
    const localOffset = zipBuf.readUInt32LE(cdPos + 42);
    const name = zipBuf.subarray(cdPos + 46, cdPos + 46 + nameLen).toString('utf8');

    const localNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressedData = zipBuf.subarray(dataStart, dataStart + compressedSize);

    entries.push({
      name,
      compressionMethod,
      crc32,
      compressedSize,
      uncompressedSize,
      compressedData,
    });
    cdPos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const customOut = process.argv[2] ? path.resolve(process.argv[2]) : null;
  buildReleaseZip({ outFile: customOut })
    .then((res) => {
      console.log(`[OK] Pacchetto di distribuzione creato: ${res.outFile}`);
      console.log(`     File inclusi: ${res.filesCount} (${(res.sizeBytes / 1024).toFixed(1)} KB)`);
    })
    .catch((err) => {
      console.error(`[ERRORE BUILD RELEASE] ${err.message}`);
      process.exit(1);
    });
}
