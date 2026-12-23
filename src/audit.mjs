import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DEFAULT_DATA_DIR, atomicWriteText, atomicWriteTextSync } from './store.mjs';

export const AUDIT_ACTIVE_FILE = 'audit.log';
export const AUDIT_HEAD_FILE = 'audit.head';
export const GENESIS_PREV_HASH = '0'.repeat(64);
export const DEFAULT_AUDIT_MAX_BYTES = 20 * 1024 * 1024; // 20 MB per segmento (M3)

const auditLocks = new Map();

function withAuditLock(dataDir, fn) {
  const key = path.resolve(dataDir);
  const prev = auditLocks.get(key) || Promise.resolve();
  const next = prev.then(() => fn());
  auditLocks.set(
    key,
    next.catch(() => {})
  );
  return next;
}

export async function waitForAuditIdle(dataDir = DEFAULT_DATA_DIR, timeoutMs = 5000) {
  const key = path.resolve(dataDir);
  const pending = auditLocks.get(key);
  if (!pending) return true;
  let timer = null;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(50, Number(timeoutMs) || 5000));
    if (typeof timer.unref === 'function') timer.unref();
  });
  const ok = await Promise.race([
    pending.then(
      () => true,
      () => true
    ),
    timeoutPromise,
  ]);
  if (timer) clearTimeout(timer);
  return ok;
}

export function sha256Hex(input) {
  return crypto.createHash('sha256').update(input, typeof input === 'string' ? 'utf8' : undefined).digest('hex');
}

/**
 * Serializzazione JSON canonica deterministica (chiavi ordinate lessicograficamente a ogni livello).
 */
export function canonicalJsonStringify(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return JSON.stringify(value === undefined ? null : value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJsonStringify(item)).join(',') + ']';
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return (
    '{' +
    keys.map((k) => JSON.stringify(k) + ':' + canonicalJsonStringify(value[k])).join(',') +
    '}'
  );
}

/**
 * Calcola l'hash SHA-256 della catena per un record audit:
 * sha256(prevHash + JSON canonico del record privo del campo `hash`).
 */
export function computeAuditRecordHash(record) {
  const withoutHash = {};
  for (const k of Object.keys(record)) {
    if (k === 'hash') continue;
    withoutHash[k] = record[k];
  }
  const prev = String(record.prevHash || '');
  return sha256Hex(prev + canonicalJsonStringify(withoutHash));
}

/**
 * Calcola un digest SHA-256 canonico del contenuto di una riga di registro (CDM o CSM)
 * per il controllo bidirezionale Archivio <-> Audit Log (M3).
 */
export function computeCanonicalRowDigest(type, row) {
  if (!row || typeof row !== 'object') return '';
  return sha256Hex(`${type}:${canonicalJsonStringify(row)}`);
}

export function buildStateRowDigestMap(state) {
  const map = {};
  for (const [type, list] of [
    ['cdm', state?.cdmRows || []],
    ['csm', state?.csmRows || []],
  ]) {
    for (const r of list) {
      if (!r?.id) continue;
      map[r.id] = {
        registro: type,
        partita: r.partita || '',
        rowVersion: r.rowVersion || 1,
        contentHash: computeCanonicalRowDigest(type, r),
        stampata: Boolean(r.stampata),
        stampataPagina: r.stampataPagina ?? null,
        stampataRigaFoglio: r.stampataRigaFoglio ?? null,
      };
    }
  }
  return map;
}

/**
 * Restituisce i file segmento dell'audit log in ordine cronologico:
 * prima `audit.seg.000001.log`, `audit.seg.000002.log`, ..., e infine `audit.log`.
 */
export function listAuditSegmentFilesSync(dataDir = DEFAULT_DATA_DIR) {
  if (!fs.existsSync(dataDir)) return [];
  const entries = fs.readdirSync(dataDir);
  const rotated = entries
    .filter((f) => /^audit\.seg\.\d{6}\.log$/.test(f))
    .sort((a, b) => a.localeCompare(b));
  const result = [...rotated];
  if (entries.includes(AUDIT_ACTIVE_FILE)) {
    result.push(AUDIT_ACTIVE_FILE);
  }
  return result;
}

export function readAuditHeadSync(dataDir = DEFAULT_DATA_DIR) {
  const headFile = path.join(dataDir, AUDIT_HEAD_FILE);
  if (!fs.existsSync(headFile)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(headFile, 'utf8'));
    if (
      parsed &&
      Number.isInteger(parsed.seq) &&
      parsed.seq >= 1 &&
      typeof parsed.hash === 'string' &&
      parsed.hash.length === 64
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

async function writeAuditHead(dataDir, { seq, hash, rotatedCount = 0 }) {
  const headFile = path.join(dataDir, AUDIT_HEAD_FILE);
  const payload = {
    seq,
    hash,
    file: AUDIT_ACTIVE_FILE,
    rotatedSegments: rotatedCount,
    updatedAt: new Date().toISOString(),
  };
  await atomicWriteText(headFile, JSON.stringify(payload, null, 2) + '\n');
  return payload;
}

function writeAuditHeadSync(dataDir, { seq, hash, rotatedCount = 0 }) {
  const headFile = path.join(dataDir, AUDIT_HEAD_FILE);
  const payload = {
    seq,
    hash,
    file: AUDIT_ACTIVE_FILE,
    rotatedSegments: rotatedCount,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteTextSync(headFile, JSON.stringify(payload, null, 2) + '\n');
  return payload;
}

function readTailStateSync(dataDir) {
  const segments = listAuditSegmentFilesSync(dataDir);
  if (segments.length === 0) {
    const head = readAuditHeadSync(dataDir);
    if (head) {
      return {
        hasUnsealedLegacy: false,
        lastSeq: head.seq,
        lastHash: head.hash,
        truncated: true,
      };
    }
    return { hasUnsealedLegacy: false, lastSeq: 0, lastHash: GENESIS_PREV_HASH, truncated: false };
  }

  for (let sIdx = segments.length - 1; sIdx >= 0; sIdx--) {
    const fullPath = path.join(dataDir, segments[sIdx]);
    const raw = fs.readFileSync(fullPath, 'utf8');
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 0) continue;
    const lastLine = lines[lines.length - 1];
    try {
      const lastObj = JSON.parse(lastLine);
      if (typeof lastObj.hash === 'string' && Number.isInteger(lastObj.seq)) {
        return {
          hasUnsealedLegacy: false,
          lastSeq: lastObj.seq,
          lastHash: lastObj.hash,
          truncated: false,
        };
      }
      // File con record legacy privi di hash/seq
      return {
        hasUnsealedLegacy: true,
        legacyFilePath: fullPath,
        legacyRawBytes: fs.readFileSync(fullPath),
        legacyCount: lines.length,
        lastSeq: lines.length,
        lastHash: null,
        truncated: false,
      };
    } catch {
      return {
        hasUnsealedLegacy: false,
        lastSeq: 0,
        lastHash: GENESIS_PREV_HASH,
        corruptTail: true,
      };
    }
  }

  return { hasUnsealedLegacy: false, lastSeq: 0, lastHash: GENESIS_PREV_HASH, truncated: false };
}

/**
 * Al primo avvio dopo l'aggiornamento, se `audit.log` contiene record legacy senza hash,
 * appende il record `ANCORA_CATENA` che sigilla con SHA-256 l'intero file preesistente (M3).
 */
export function ensureAuditChainSealedSync(dataDir = DEFAULT_DATA_DIR, initialState = null) {
  if (!fs.existsSync(dataDir)) return null;
  const tail = readTailStateSync(dataDir);
  if (!tail.hasUnsealedLegacy) return null;

  const legacySha256 = sha256Hex(tail.legacyRawBytes);
  const seq = tail.legacyCount + 1;
  const record = {
    id: crypto.randomUUID(),
    seq,
    prevHash: legacySha256,
    timestamp: new Date().toISOString(),
    utente: 'Sistema',
    azione: 'ANCORA_CATENA',
    registro: null,
    idRiga: null,
    partita: null,
    motivo: 'Sigillatura crittografica SHA-256 del segmento storico audit preesistente',
    prima: null,
    dopo: null,
    dettagli: {
      legacyRecordsCount: tail.legacyCount,
      legacySegmentSha256: legacySha256,
      ...(initialState ? { baselineRowDigests: buildStateRowDigestMap(initialState) } : {}),
    },
  };
  record.hash = computeAuditRecordHash(record);

  const prefixNeedsNewline =
    tail.legacyRawBytes.length > 0 && tail.legacyRawBytes[tail.legacyRawBytes.length - 1] !== 0x0a;
  const toAppend = (prefixNeedsNewline ? '\n' : '') + JSON.stringify(record) + '\n';
  const fd = fs.openSync(tail.legacyFilePath, 'a');
  try {
    fs.writeSync(fd, Buffer.from(toAppend, 'utf8'));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  const rotatedCount = listAuditSegmentFilesSync(dataDir).filter((f) => f !== AUDIT_ACTIVE_FILE).length;
  writeAuditHeadSync(dataDir, { seq: record.seq, hash: record.hash, rotatedCount });
  return record;
}

/**
 * Verifica l'intera catena di hash SHA-256 attraverso tutti i segmenti ruotati + `audit.log` + `audit.head`.
 */
export async function verifyAuditChain(dataDir = DEFAULT_DATA_DIR) {
  const segments = listAuditSegmentFilesSync(dataDir);
  const head = readAuditHeadSync(dataDir);
  const errors = [];
  const eventsChrono = [];
  let brokenAt = null;
  let truncated = false;

  const markBroken = (info, message) => {
    errors.push(message);
    if (!brokenAt) brokenAt = info;
  };

  if (segments.length === 0) {
    if (head) {
      truncated = true;
      markBroken(
        { file: AUDIT_ACTIVE_FILE, line: 0, seq: head.seq, reason: 'FILE_MANCANTE_O_TRONCATO' },
        `Audit log mancante o troncato: data/audit.head attendeva seq ${head.seq} (${head.hash.slice(0, 12)}…).`
      );
    }
    return {
      ok: errors.length === 0,
      totalRecords: 0,
      invalidJsonLines: 0,
      lastSeq: 0,
      lastHash: null,
      truncated,
      brokenAt,
      errors,
      eventsChrono,
    };
  }

  let invalidJsonLines = 0;
  let chainStarted = false;
  let expectedSeq = 1;
  let expectedPrevHash = GENESIS_PREV_HASH;
  let legacyPrefixBuffers = [];
  let lastVerifiedSeq = 0;
  let lastVerifiedHash = null;

  for (const segName of segments) {
    const segPath = path.join(dataDir, segName);
    const rawBuf = await fs.promises.readFile(segPath);
    const rawText = rawBuf.toString('utf8');

    // Scansione riga per riga conservando anche i byte esatti del prefisso legacy prima di ANCORA_CATENA
    let offset = 0;
    let lineNo = 0;
    while (offset < rawText.length) {
      const nlIdx = rawText.indexOf('\n', offset);
      const lineWithEnding = nlIdx === -1 ? rawText.slice(offset) : rawText.slice(offset, nlIdx + 1);
      offset = nlIdx === -1 ? rawText.length : nlIdx + 1;
      const trimmed = lineWithEnding.replace(/\r?\n$/, '').trim();
      if (!trimmed) continue;
      lineNo += 1;

      let rec;
      try {
        rec = JSON.parse(trimmed);
      } catch {
        invalidJsonLines += 1;
        markBroken(
          { file: segName, line: lineNo, seq: expectedSeq, reason: 'JSON_CORROTTO' },
          `Audit log (${segName} riga #${lineNo}): formato JSON corrotto.`
        );
        continue;
      }

      eventsChrono.push(rec);
      const isHashedRecord = typeof rec.hash === 'string' && Number.isInteger(rec.seq);

      if (!isHashedRecord) {
        if (chainStarted) {
          markBroken(
            { file: segName, line: lineNo, seq: expectedSeq, reason: 'HASH_MANCANTE' },
            `Catena audit interrotta in ${segName} riga #${lineNo} (atteso seq ${expectedSeq}): record privo di hash/seq.`
          );
        } else {
          legacyPrefixBuffers.push(Buffer.from(lineWithEnding, 'utf8'));
          expectedSeq = legacyPrefixBuffers.length + 1;
        }
        continue;
      }

      if (!chainStarted) {
        chainStarted = true;
        if (legacyPrefixBuffers.length > 0) {
          if (rec.azione !== 'ANCORA_CATENA') {
            markBroken(
              { file: segName, line: lineNo, seq: rec.seq, reason: 'ANCORA_MANCANTE' },
              `Catena audit incoerente in ${segName} riga #${lineNo} (seq ${rec.seq}): segmento storico non sigillato da ANCORA_CATENA.`
            );
          } else {
            const actualLegacySha = sha256Hex(Buffer.concat(legacyPrefixBuffers));
            if (rec.prevHash !== actualLegacySha) {
              markBroken(
                { file: segName, line: lineNo, seq: rec.seq, reason: 'MANOMISSIONE_SEGMENTO_LEGACY' },
                `Manomissione rilevata nel segmento storico prima di ANCORA_CATENA (${segName} riga #${lineNo}, seq ${rec.seq}): hash del file preesistente non coincide.`
              );
            }
          }
          expectedSeq = legacyPrefixBuffers.length + 1;
          expectedPrevHash = rec.prevHash;
        } else {
          expectedSeq = 1;
          expectedPrevHash = GENESIS_PREV_HASH;
        }
      }

      if (rec.seq !== expectedSeq) {
        markBroken(
          { file: segName, line: lineNo, seq: rec.seq, expectedSeq, reason: 'SEQ_INTERROTTA' },
          `Catena audit interrotta in ${segName} riga #${lineNo}: trovato seq ${rec.seq}, atteso seq ${expectedSeq} (riga rimossa o riordinata).`
        );
      }
      if (rec.prevHash !== expectedPrevHash) {
        markBroken(
          { file: segName, line: lineNo, seq: rec.seq, reason: 'PREV_HASH_ERRATO' },
          `Catena audit interrotta in ${segName} riga #${lineNo} (seq ${rec.seq}): prevHash non corrisponde all'hash del record precedente.`
        );
      }
      const computedHash = computeAuditRecordHash(rec);
      if (rec.hash !== computedHash) {
        markBroken(
          { file: segName, line: lineNo, seq: rec.seq, reason: 'HASH_MANOMESSO' },
          `Manomissione rilevata in ${segName} riga #${lineNo} (seq ${rec.seq}): hash SHA-256 del record non valido.`
        );
      }

      lastVerifiedSeq = rec.seq;
      lastVerifiedHash = rec.hash;
      expectedSeq = rec.seq + 1;
      expectedPrevHash = rec.hash;
    }
  }

  if (head) {
    if (lastVerifiedSeq < head.seq) {
      truncated = true;
      markBroken(
        { file: AUDIT_ACTIVE_FILE, line: eventsChrono.length, seq: lastVerifiedSeq, expectedSeq: head.seq, reason: 'AUDIT_TRONCATO' },
        `Audit log troncato rispetto a data/audit.head: ultimo seq presente ${lastVerifiedSeq}, atteso seq ${head.seq}.`
      );
    } else if (lastVerifiedSeq === head.seq && lastVerifiedHash !== head.hash) {
      markBroken(
        { file: AUDIT_ACTIVE_FILE, line: eventsChrono.length, seq: lastVerifiedSeq, reason: 'HEAD_HASH_MISMATCH' },
        `Incoerenza hash di chiusura con data/audit.head a seq ${lastVerifiedSeq}.`
      );
    }
  }

  return {
    ok: errors.length === 0,
    totalRecords: eventsChrono.length,
    invalidJsonLines,
    lastSeq: lastVerifiedSeq,
    lastHash: lastVerifiedHash,
    truncated,
    brokenAt,
    errors,
    eventsChrono,
  };
}

/**
 * Registra un evento immutabile in append-only su `data/audit.log` con catena di hash SHA-256,
 * aggiornamento di `data/audit.head` e rotazione per dimensione (default 20 MB) con continuità di catena (M3).
 */
export function appendAuditEvent(
  dataDir = DEFAULT_DATA_DIR,
  event = {},
  { maxBytes = DEFAULT_AUDIT_MAX_BYTES } = {}
) {
  return withAuditLock(dataDir, async () => {
    await fs.promises.mkdir(dataDir, { recursive: true });
    ensureAuditChainSealedSync(dataDir);

    const auditFile = path.join(dataDir, AUDIT_ACTIVE_FILE);
    const tail = readTailStateSync(dataDir);
    let prevSeq = tail.lastSeq || 0;
    let prevHash = prevSeq === 0 ? GENESIS_PREV_HASH : tail.lastHash || GENESIS_PREV_HASH;

    // Rotazione per dimensione mantenendo la continuità della catena (seq + 1, prevHash = ultimo hash)
    if (fs.existsSync(auditFile) && Number.isFinite(maxBytes) && maxBytes > 0) {
      const st = await fs.promises.stat(auditFile);
      if (st.size >= maxBytes && st.size > 0) {
        const existingRotated = listAuditSegmentFilesSync(dataDir).filter((f) =>
          /^audit\.seg\.\d{6}\.log$/.test(f)
        );
        const lastNum =
          existingRotated.length > 0
            ? Number(existingRotated[existingRotated.length - 1].slice(10, 16))
            : 0;
        const nextSegName = `audit.seg.${String(lastNum + 1).padStart(6, '0')}.log`;
        await fs.promises.rename(auditFile, path.join(dataDir, nextSegName));
      }
    }

    const seq = prevSeq + 1;
    const record = {
      id: crypto.randomUUID(),
      seq,
      prevHash,
      timestamp: event.timestamp || new Date().toISOString(),
      utente: String(event.utente || 'Sistema').trim() || 'Sistema',
      azione: String(event.azione || 'EVENTO'),
      registro: event.registro || null,
      idRiga: event.idRiga || null,
      partita: event.partita || null,
      motivo: event.motivo || null,
      prima: event.prima !== undefined ? event.prima : null,
      dopo: event.dopo !== undefined ? event.dopo : null,
      dettagli: event.dettagli || null,
      ...(event.identitaForzatura ? { identitaForzatura: event.identitaForzatura } : {}),
      ...(event.operatoreVerificato !== undefined
        ? { operatoreVerificato: Boolean(event.operatoreVerificato) }
        : {}),
    };
    record.hash = computeAuditRecordHash(record);

    const line = JSON.stringify(record) + '\n';
    let fh = null;
    try {
      fh = await fs.promises.open(auditFile, 'a');
      await fh.write(Buffer.from(line, 'utf8'));
      await fh.sync();
    } finally {
      if (fh !== null) {
        await fh.close();
      }
    }

    const rotatedCount = listAuditSegmentFilesSync(dataDir).filter((f) => f !== AUDIT_ACTIVE_FILE).length;
    await writeAuditHead(dataDir, { seq: record.seq, hash: record.hash, rotatedCount });

    return record;
  });
}

/**
 * Variante sincrona di appendAuditEvent per eventi critici di bootstrap (es. M3b RIPRISTINO_AUTOMATICO_AVVIO)
 * eseguiti prima dell'apertura del socket HTTP. Mantiene catena SHA-256, rotazione e `data/audit.head`.
 */
export function appendAuditEventSync(
  dataDir = DEFAULT_DATA_DIR,
  event = {},
  { maxBytes = DEFAULT_AUDIT_MAX_BYTES } = {}
) {
  fs.mkdirSync(dataDir, { recursive: true });
  ensureAuditChainSealedSync(dataDir);

  const auditFile = path.join(dataDir, AUDIT_ACTIVE_FILE);
  const tail = readTailStateSync(dataDir);
  const prevSeq = tail.lastSeq || 0;
  const prevHash = prevSeq === 0 ? GENESIS_PREV_HASH : tail.lastHash || GENESIS_PREV_HASH;

  if (fs.existsSync(auditFile) && Number.isFinite(maxBytes) && maxBytes > 0) {
    const st = fs.statSync(auditFile);
    if (st.size >= maxBytes && st.size > 0) {
      const existingRotated = listAuditSegmentFilesSync(dataDir).filter((f) =>
        /^audit\.seg\.\d{6}\.log$/.test(f)
      );
      const lastNum =
        existingRotated.length > 0
          ? Number(existingRotated[existingRotated.length - 1].slice(10, 16))
          : 0;
      const nextSegName = `audit.seg.${String(lastNum + 1).padStart(6, '0')}.log`;
      fs.renameSync(auditFile, path.join(dataDir, nextSegName));
    }
  }

  const seq = prevSeq + 1;
  const record = {
    id: crypto.randomUUID(),
    seq,
    prevHash,
    timestamp: event.timestamp || new Date().toISOString(),
    utente: String(event.utente || 'Sistema').trim() || 'Sistema',
    azione: String(event.azione || 'EVENTO'),
    registro: event.registro || null,
    idRiga: event.idRiga || null,
    partita: event.partita || null,
    motivo: event.motivo || null,
    prima: event.prima !== undefined ? event.prima : null,
    dopo: event.dopo !== undefined ? event.dopo : null,
    dettagli: event.dettagli || null,
    ...(event.identitaForzatura ? { identitaForzatura: event.identitaForzatura } : {}),
    ...(event.operatoreVerificato !== undefined
      ? { operatoreVerificato: Boolean(event.operatoreVerificato) }
      : {}),
  };
  record.hash = computeAuditRecordHash(record);

  const line = JSON.stringify(record) + '\n';
  const fd = fs.openSync(auditFile, 'a');
  try {
    fs.writeSync(fd, Buffer.from(line, 'utf8'));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  const rotatedCount = listAuditSegmentFilesSync(dataDir).filter((f) => f !== AUDIT_ACTIVE_FILE).length;
  writeAuditHeadSync(dataDir, { seq: record.seq, hash: record.hash, rotatedCount });
  return record;
}

const AUDIT_REVERSE_CHUNK_BYTES = 64 * 1024;
const auditLookupIndexCache = new Map(); // resolvedDataDir -> { segmentsMeta, byIdRiga, byPartita }

function normalizeAuditPartitaKey(val) {
  const s = String(val ?? '').trim().toLowerCase();
  if (!s || s === '-' || s === '—') return '';
  return s;
}

function addLookupIndexEntry(map, key, loc) {
  if (!key) return;
  let arr = map.get(key);
  if (!arr) {
    arr = [];
    map.set(key, arr);
  }
  arr.push(loc);
}

function extractPartitaKeysFromRecord(rec) {
  const keys = new Set();
  const p0 = normalizeAuditPartitaKey(rec?.partita);
  if (p0) keys.add(p0);
  const p1 = normalizeAuditPartitaKey(rec?.prima?.partitaCdm);
  if (p1) keys.add(p1);
  const p2 = normalizeAuditPartitaKey(rec?.dopo?.partitaCdm);
  if (p2) keys.add(p2);
  const p3 = normalizeAuditPartitaKey(rec?.dettagli?.partitaCdm);
  if (p3) keys.add(p3);
  return keys;
}

function indexParsedRecordLocation(cacheEntry, rec, loc) {
  if (!rec || typeof rec !== 'object') return;
  if (rec.idRiga) {
    addLookupIndexEntry(cacheEntry.byIdRiga, String(rec.idRiga), loc);
  }
  for (const pKey of extractPartitaKeysFromRecord(rec)) {
    addLookupIndexEntry(cacheEntry.byPartita, pKey, loc);
  }
  // Indicizza anche le righe interne di CONFERMA_STAMPA (dettagli.righe)
  if (Array.isArray(rec.dettagli?.righe)) {
    for (const mr of rec.dettagli.righe) {
      if (mr?.id) addLookupIndexEntry(cacheEntry.byIdRiga, String(mr.id), loc);
      const mp = normalizeAuditPartitaKey(mr?.partita);
      if (mp) addLookupIndexEntry(cacheEntry.byPartita, mp, loc);
    }
  }
}

/**
 * B3: Costruisce o aggiorna incrementalmente a blocchi da 64 KB un indice leggero in memoria
 * (solo offset/lunghezza byte su file, senza trattenere gli oggetti JSON) per ricerche istantanee su `idRiga` e `partita`.
 */
async function syncAuditLookupIndex(dataDir = DEFAULT_DATA_DIR) {
  const dirKey = path.resolve(dataDir);
  const segments = listAuditSegmentFilesSync(dataDir);
  let entry = auditLookupIndexCache.get(dirKey);

  let mustReset = !entry;
  if (entry) {
    const currentSet = new Set(segments);
    for (const [trackedSeg, meta] of entry.segmentsMeta.entries()) {
      if (!currentSet.has(trackedSeg)) {
        mustReset = true;
        break;
      }
      const segPath = path.join(dataDir, trackedSeg);
      try {
        const st = await fs.promises.stat(segPath);
        if (st.size < meta.indexedBytes) {
          mustReset = true;
          break;
        }
        // Se la dimensione non è cresciuta ma mtime è cambiato (es. modifica del file nei test), ricostruisce
        if (st.size === meta.indexedBytes && st.mtimeMs !== meta.mtimeMs) {
          mustReset = true;
          break;
        }
      } catch {
        mustReset = true;
        break;
      }
    }
  }

  if (mustReset) {
    entry = {
      segmentsMeta: new Map(),
      byIdRiga: new Map(),
      byPartita: new Map(),
    };
    auditLookupIndexCache.set(dirKey, entry);
  }

  const chunkBuf = Buffer.allocUnsafe(AUDIT_REVERSE_CHUNK_BYTES);
  for (const segName of segments) {
    const segPath = path.join(dataDir, segName);
    let st;
    try {
      st = await fs.promises.stat(segPath);
    } catch {
      continue;
    }
    const prevMeta = entry.segmentsMeta.get(segName);
    const startOffset = prevMeta ? prevMeta.indexedBytes : 0;
    if (st.size <= startOffset) {
      if (prevMeta) prevMeta.mtimeMs = st.mtimeMs;
      else entry.segmentsMeta.set(segName, { indexedBytes: st.size, mtimeMs: st.mtimeMs });
      continue;
    }

    let fh = null;
    let filePos = startOffset;
    let lineStartOffset = startOffset;
    let carry = Buffer.alloc(0);
    let lastCompleteEnd = startOffset;

    try {
      fh = await fs.promises.open(segPath, 'r');
      while (filePos < st.size) {
        const toRead = Math.min(AUDIT_REVERSE_CHUNK_BYTES, st.size - filePos);
        const { bytesRead } = await fh.read(chunkBuf, 0, toRead, filePos);
        if (bytesRead <= 0) break;
        const slice = Buffer.from(chunkBuf.subarray(0, bytesRead));
        filePos += bytesRead;

        const combined = carry.length > 0 ? Buffer.concat([carry, slice]) : slice;
        let searchFrom = 0;
        while (searchFrom < combined.length) {
          const nlIdx = combined.indexOf(0x0a, searchFrom);
          if (nlIdx === -1) break;
          const lineBytes = combined.subarray(searchFrom, nlIdx + 1);
          const byteLen = lineBytes.length;
          const trimmed = lineBytes.toString('utf8').trim();
          if (trimmed) {
            try {
              const rec = JSON.parse(trimmed);
              indexParsedRecordLocation(entry, rec, {
                segName,
                offset: lineStartOffset,
                length: byteLen,
              });
            } catch {
              // Ignora righe JSON malformate nell'indice; verifyAuditChain le segnala
            }
          }
          lineStartOffset += byteLen;
          lastCompleteEnd = lineStartOffset;
          searchFrom = nlIdx + 1;
        }
        carry = searchFrom < combined.length ? combined.subarray(searchFrom) : Buffer.alloc(0);
      }

      // Eventuale ultima riga priva di newline finale
      if (carry.length > 0) {
        const trimmed = carry.toString('utf8').trim();
        if (trimmed) {
          try {
            const rec = JSON.parse(trimmed);
            indexParsedRecordLocation(entry, rec, {
              segName,
              offset: lineStartOffset,
              length: carry.length,
            });
            lastCompleteEnd = lineStartOffset + carry.length;
          } catch {}
        }
      }
    } finally {
      if (fh) await fh.close();
    }

    const refreshedStat = await fs.promises.stat(segPath).catch(() => st);
    entry.segmentsMeta.set(segName, {
      indexedBytes: lastCompleteEnd,
      mtimeMs: refreshedStat.mtimeMs,
    });
  }

  return entry;
}

async function readIndexedAuditLocations(dataDir, locations, { limit = Infinity, registro = '', partitaNorm = '', idRiga = '' } = {}) {
  if (!locations || locations.length === 0) return { records: [], windowErrors: [] };
  const bySegHandles = new Map();
  const records = [];
  const windowErrors = [];

  try {
    for (let i = locations.length - 1; i >= 0 && records.length < limit; i--) {
      const loc = locations[i];
      let fh = bySegHandles.get(loc.segName);
      if (!fh) {
        const segPath = path.join(dataDir, loc.segName);
        if (!fs.existsSync(segPath)) continue;
        fh = await fs.promises.open(segPath, 'r');
        bySegHandles.set(loc.segName, fh);
      }
      const buf = Buffer.allocUnsafe(loc.length);
      const { bytesRead } = await fh.read(buf, 0, loc.length, loc.offset);
      if (bytesRead <= 0) continue;
      const trimmed = buf.subarray(0, bytesRead).toString('utf8').trim();
      if (!trimmed) continue;
      let obj;
      try {
        obj = JSON.parse(trimmed);
      } catch {
        windowErrors.push(`Record JSON corrotto in ${loc.segName} @ offset ${loc.offset}.`);
        continue;
      }
      if (typeof obj.hash === 'string' && Number.isInteger(obj.seq)) {
        const expectedHash = computeAuditRecordHash(obj);
        if (obj.hash !== expectedHash) {
          windowErrors.push(
            `Manomissione rilevata in ${loc.segName} (seq ${obj.seq}): hash SHA-256 non corrisponde al contenuto.`
          );
        }
      }
      if (registro && obj.registro !== registro) continue;
      if (idRiga && obj.idRiga !== idRiga) continue;
      if (partitaNorm) {
        const recPartite = extractPartitaKeysFromRecord(obj);
        if (!recPartite.has(partitaNorm)) continue;
      }
      records.push(obj);
    }
  } finally {
    for (const fh of bySegHandles.values()) {
      await fh.close().catch(() => {});
    }
  }

  return { records, windowErrors };
}

/**
 * B3: Recupera tutti gli eventi audit pertinenti a una partita CDM e alle sue righe CDM/CSM collegate
 * tramite l'indice leggero in byte-offset, evitando di caricare in memoria interi log da 100.000+ eventi.
 */
export async function queryAuditEventsForPartitaHistory(
  dataDir = DEFAULT_DATA_DIR,
  { partitaNames = [], rowIds = [] } = {}
) {
  const segments = listAuditSegmentFilesSync(dataDir);
  if (segments.length === 0) return [];

  const idx = await syncAuditLookupIndex(dataDir);
  const locMap = new Map(); // "segName:offset" -> loc
  for (const rawId of rowIds) {
    if (!rawId) continue;
    const list = idx.byIdRiga.get(String(rawId)) || [];
    for (const loc of list) {
      locMap.set(`${loc.segName}:${loc.offset}`, loc);
    }
  }
  for (const rawP of partitaNames) {
    const pKey = normalizeAuditPartitaKey(rawP);
    if (!pKey) continue;
    const list = idx.byPartita.get(pKey) || [];
    for (const loc of list) {
      locMap.set(`${loc.segName}:${loc.offset}`, loc);
    }
  }

  const segOrder = new Map(segments.map((s, i) => [s, i]));
  const sortedLocs = Array.from(locMap.values()).sort((a, b) => {
    const sa = segOrder.get(a.segName) ?? 0;
    const sb = segOrder.get(b.segName) ?? 0;
    return sa !== sb ? sa - sb : a.offset - b.offset;
  });

  const { records } = await readIndexedAuditLocations(dataDir, sortedLocs, { limit: Infinity });
  return records;
}

/**
 * B3: Legge a blocchi da 64 KB dalla coda del file (`reverse read`) gli eventi dell'audit log
 * (attraverso `audit.log` e gli eventuali segmenti ruotati) dal più recente al più vecchio,
 * fermandosi non appena raggiunge `limit` senza caricare l'intero file in memoria.
 * Se sono specificati `idRiga` o `partita`, usa l'indice leggero di offset byte (`syncAuditLookupIndex`).
 * Allega l'esito della verifica d'integrità (`events.integrity`):
 * - `verifyChain: 'window'` (default veloce O(limit)): verifica `data/audit.head` contro la coda del file e
 *   controlla hash SHA-256 + continuità `prevHash`/`seq` di tutti i record letti nella finestra;
 * - `verifyChain: true`: esegue la scansione integrale `verifyAuditChain` su tutti i segmenti.
 */
export async function readAuditEvents(
  dataDir = DEFAULT_DATA_DIR,
  { limit = 200, registro = '', idRiga = '', partita = '', verifyChain = 'window', strict = false } = {}
) {
  const effectiveLimit = Math.max(1, Number(limit) || 200);
  const partitaNorm = normalizeAuditPartitaKey(partita);
  const segments = listAuditSegmentFilesSync(dataDir);

  if (segments.length === 0) {
    const empty = [];
    if (verifyChain) {
      const chain = await verifyAuditChain(dataDir);
      empty.integrity = {
        ok: chain.ok,
        truncated: chain.truncated,
        brokenAt: chain.brokenAt,
        errors: chain.errors,
      };
      if (strict && !chain.ok) {
        throw new Error(chain.errors[0] || 'Catena audit non valida.');
      }
    }
    return empty;
  }

  // Fast-path indicizzato quando viene filtrato uno specifico idRiga o partita
  if (idRiga || partitaNorm) {
    const idx = await syncAuditLookupIndex(dataDir);
    let candidateLocs = [];
    if (idRiga && partitaNorm) {
      const byId = idx.byIdRiga.get(String(idRiga)) || [];
      const partSet = new Set(
        (idx.byPartita.get(partitaNorm) || []).map((l) => `${l.segName}:${l.offset}`)
      );
      candidateLocs = byId.filter((l) => partSet.has(`${l.segName}:${l.offset}`));
    } else if (idRiga) {
      candidateLocs = idx.byIdRiga.get(String(idRiga)) || [];
    } else {
      candidateLocs = idx.byPartita.get(partitaNorm) || [];
    }

    const { records, windowErrors } = await readIndexedAuditLocations(dataDir, candidateLocs, {
      limit: effectiveLimit,
      registro,
      partitaNorm,
      idRiga,
    });

    if (verifyChain === true) {
      const chain = await verifyAuditChain(dataDir);
      records.integrity = {
        ok: chain.ok,
        truncated: chain.truncated,
        brokenAt: chain.brokenAt,
        errors: chain.errors,
      };
    } else if (verifyChain) {
      records.integrity = {
        ok: windowErrors.length === 0,
        truncated: false,
        brokenAt: null,
        errors: windowErrors,
      };
    }
    if (strict && records.integrity && !records.integrity.ok) {
      throw new Error(records.integrity.errors[0] || 'Catena audit non valida.');
    }
    return records;
  }

  // Lettura inversa a blocchi da 64 KB dalla coda dei segmenti (dal più recente al più vecchio)
  const parsed = [];
  const windowErrors = [];
  let windowTruncated = false;
  let windowBrokenAt = null;
  let newestScannedRecord = null;
  let newerAdjacentRecord = null;

  const chunkBuf = Buffer.allocUnsafe(AUDIT_REVERSE_CHUNK_BYTES);

  for (let sIdx = segments.length - 1; sIdx >= 0 && parsed.length < effectiveLimit; sIdx--) {
    const segName = segments[sIdx];
    const segPath = path.join(dataDir, segName);
    if (!fs.existsSync(segPath)) continue;

    let fh = null;
    try {
      fh = await fs.promises.open(segPath, 'r');
      const st = await fh.stat();
      let pos = st.size;
      let carryBuf = Buffer.alloc(0);

      while ((pos > 0 || carryBuf.length > 0) && parsed.length < effectiveLimit) {
        let combined;
        if (pos > 0) {
          const readSize = Math.min(AUDIT_REVERSE_CHUNK_BYTES, pos);
          pos -= readSize;
          const { bytesRead } = await fh.read(chunkBuf, 0, readSize, pos);
          const readSlice = Buffer.from(chunkBuf.subarray(0, bytesRead));
          combined = carryBuf.length > 0 ? Buffer.concat([readSlice, carryBuf]) : readSlice;
        } else {
          combined = carryBuf;
          carryBuf = Buffer.alloc(0);
        }

        let linesBuf;
        if (pos > 0) {
          const firstNl = combined.indexOf(0x0a);
          if (firstNl === -1) {
            carryBuf = combined;
            continue;
          }
          carryBuf = combined.subarray(0, firstNl);
          linesBuf = combined.subarray(firstNl + 1);
        } else {
          carryBuf = Buffer.alloc(0);
          linesBuf = combined;
        }

        const textChunk = linesBuf.toString('utf8');
        let endIdx = textChunk.length;
        while (endIdx > 0 && parsed.length < effectiveLimit) {
          const prevNl = textChunk.lastIndexOf('\n', endIdx - 1);
          const rawLine = prevNl === -1 ? textChunk.slice(0, endIdx) : textChunk.slice(prevNl + 1, endIdx);
          endIdx = prevNl === -1 ? 0 : prevNl;

          const trimmed = rawLine.replace(/\r$/, '').trim();
          if (!trimmed) continue;

          let obj;
          try {
            obj = JSON.parse(trimmed);
          } catch {
            windowErrors.push(`Audit log (${segName}): rilevata riga JSON corrotta in coda.`);
            if (!windowBrokenAt) {
              windowBrokenAt = { file: segName, reason: 'JSON_CORROTTO' };
            }
            newerAdjacentRecord = null;
            continue;
          }

          if (!newestScannedRecord) {
            newestScannedRecord = obj;
          }

          if (verifyChain === 'window') {
            const isHashed = typeof obj.hash === 'string' && Number.isInteger(obj.seq);
            if (isHashed) {
              const computed = computeAuditRecordHash(obj);
              if (computed !== obj.hash) {
                windowErrors.push(
                  `Manomissione rilevata in ${segName} (seq ${obj.seq}): hash SHA-256 non corrisponde al contenuto.`
                );
                if (!windowBrokenAt) {
                  windowBrokenAt = { file: segName, seq: obj.seq, reason: 'HASH_NON_VALIDO' };
                }
              }
              if (newerAdjacentRecord && typeof newerAdjacentRecord.hash === 'string') {
                if (
                  newerAdjacentRecord.seq !== obj.seq + 1 ||
                  newerAdjacentRecord.prevHash !== obj.hash
                ) {
                  windowErrors.push(
                    `Catena audit interrotta tra seq ${obj.seq} e seq ${newerAdjacentRecord.seq} in ${segName}.`
                  );
                  if (!windowBrokenAt) {
                    windowBrokenAt = {
                      file: segName,
                      seq: newerAdjacentRecord.seq,
                      reason: ' PREV_HASH_O_SEQ_SPEZZATO'.trim(),
                    };
                  }
                }
              }
            }
            newerAdjacentRecord = obj;
          }

          if (registro && obj.registro !== registro) continue;
          parsed.push(obj);
        }
      }
    } finally {
      if (fh) await fh.close();
    }
  }

  if (verifyChain === true) {
    const chain = await verifyAuditChain(dataDir);
    parsed.integrity = {
      ok: chain.ok,
      truncated: chain.truncated,
      brokenAt: chain.brokenAt,
      errors: chain.errors,
    };
    if (strict && !chain.ok) {
      throw new Error(chain.errors[0] || 'Catena audit non valida.');
    }
  } else if (verifyChain) {
    const head = readAuditHeadSync(dataDir);
    if (head) {
      if (!newestScannedRecord || !Number.isInteger(newestScannedRecord.seq)) {
        windowTruncated = true;
        windowErrors.push(
          `Audit log troncato o privo di catena rispetto a data/audit.head (atteso seq ${head.seq}).`
        );
      } else if (newestScannedRecord.seq < head.seq) {
        windowTruncated = true;
        windowErrors.push(
          `Audit log troncato: ultimo seq presente ${newestScannedRecord.seq}, ma data/audit.head registra seq ${head.seq}.`
        );
      } else if (newestScannedRecord.seq === head.seq && newestScannedRecord.hash !== head.hash) {
        windowErrors.push(
          `Incoerenza coda audit vs data/audit.head su seq ${head.seq}: hash finale non coincide.`
        );
      }
    }
    parsed.integrity = {
      ok: windowErrors.length === 0,
      truncated: windowTruncated,
      brokenAt: windowBrokenAt,
      errors: windowErrors,
    };
    if (strict && !parsed.integrity.ok) {
      throw new Error(windowErrors[0] || 'Catena audit non valida.');
    }
  }

  return parsed;
}
