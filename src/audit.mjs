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

/**
 * Legge gli eventi dell'audit log (attraverso `audit.log` e gli eventuali segmenti ruotati)
 * dal più recente al più vecchio e allega l'esito della verifica della catena di hash (`events.integrity`).
 */
export async function readAuditEvents(
  dataDir = DEFAULT_DATA_DIR,
  { limit = 200, registro = '', idRiga = '', verifyChain = true, strict = false } = {}
) {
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

  const parsed = [];
  for (let sIdx = segments.length - 1; sIdx >= 0 && parsed.length < limit; sIdx--) {
    const segPath = path.join(dataDir, segments[sIdx]);
    if (!fs.existsSync(segPath)) continue;
    const raw = await fs.promises.readFile(segPath, 'utf8');
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const obj = JSON.parse(lines[i]);
        if (registro && obj.registro !== registro) continue;
        if (idRiga && obj.idRiga !== idRiga) continue;
        parsed.push(obj);
        if (parsed.length >= limit) break;
      } catch {
        // Le righe corrotte vengono segnalate da verifyAuditChain
      }
    }
  }

  if (verifyChain) {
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
  }

  return parsed;
}
