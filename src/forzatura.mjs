import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DEFAULT_DATA_DIR, atomicWriteText, atomicWriteTextSync } from './store.mjs';
import {
  MAX_PASSWORD_LENGTH,
  VALID_ROLES,
  hashPassword,
  hashPasswordAsync,
  verifyUserPasswordConstantTime,
  verifyUserPasswordConstantTimeAsync,
} from './auth.mjs';

export const FORZATURA_FILE_NAME = 'forzatura.json';
export const MIN_FORZATURA_MOTIVO_LENGTH = 15;
export const MAX_FORZATURA_MOTIVO_LENGTH = 500;
export const MIN_UNLOCK_PASSWORD_LENGTH = 12;

export const DEFAULT_FORZATURA_BACKOFF_MS = Object.freeze([
  60 * 1000, // 5° errore -> 1 minuto
  5 * 60 * 1000, // errore successivo -> 5 minuti
  15 * 60 * 1000, // errore successivo -> 15 minuti
  60 * 60 * 1000, // errore successivo -> 60 minuti (poi blocco persistente fino al riavvio)
]);

export function loadForzaturaConfigSync(dataDir = DEFAULT_DATA_DIR) {
  const file = path.join(dataDir, FORZATURA_FILE_NAME);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.passwordSalt === 'string' &&
      parsed.passwordSalt.length >= 16 &&
      typeof parsed.passwordHash === 'string' &&
      parsed.passwordHash.length >= 32
    ) {
      return {
        version: Number(parsed.version) || 1,
        passwordSalt: parsed.passwordSalt,
        passwordHash: parsed.passwordHash,
        hashVersion: Number(parsed.hashVersion) || 1,
        scryptParams: parsed.scryptParams || null,
        updatedAt: parsed.updatedAt || null,
        updatedBy: parsed.updatedBy || null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveForzaturaUnlockPassword(
  password,
  { dataDir = DEFAULT_DATA_DIR, updatedBy = 'Amministratore' } = {}
) {
  const { salt, hash, hashVersion, scryptParams } = await hashPasswordAsync(password);
  const record = {
    version: 1,
    passwordSalt: salt,
    passwordHash: hash,
    hashVersion,
    scryptParams,
    updatedAt: new Date().toISOString(),
    updatedBy: String(updatedBy || 'Amministratore').trim(),
  };
  const file = path.join(dataDir, FORZATURA_FILE_NAME);
  await atomicWriteText(file, JSON.stringify(record, null, 2) + '\n');
  return record;
}

export function saveForzaturaUnlockPasswordSync(
  password,
  { dataDir = DEFAULT_DATA_DIR, updatedBy = 'Amministratore' } = {}
) {
  const { salt, hash, hashVersion, scryptParams } = hashPassword(password);
  const record = {
    version: 1,
    passwordSalt: salt,
    passwordHash: hash,
    hashVersion,
    scryptParams,
    updatedAt: new Date().toISOString(),
    updatedBy: String(updatedBy || 'Amministratore').trim(),
  };
  const file = path.join(dataDir, FORZATURA_FILE_NAME);
  atomicWriteTextSync(file, JSON.stringify(record, null, 2) + '\n');
  return record;
}

export function verifyUnlockRecordConstantTime(password, record) {
  return verifyUserPasswordConstantTime(password, record);
}

export async function verifyUnlockRecordConstantTimeAsync(password, record) {
  return verifyUserPasswordConstantTimeAsync(password, record);
}

export function validateUnlockPasswordChoice(password) {
  if (typeof password !== 'string') {
    return { ok: false, error: 'Inserisci una credenziale di sblocco valida.' };
  }
  const trimmed = password.trim();
  if (trimmed.length < MIN_UNLOCK_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `La credenziale amministrativa di sblocco deve contenere almeno ${MIN_UNLOCK_PASSWORD_LENGTH} caratteri.`,
    };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `La credenziale di sblocco non può superare ${MAX_PASSWORD_LENGTH} caratteri.`,
    };
  }
  const lower = trimmed.toLowerCase();
  if (
    lower === 'clam' ||
    lower.includes('clam123') ||
    lower === 'password1234' ||
    lower === 'amministratore' ||
    new Set(lower).size < 4
  ) {
    return {
      ok: false,
      error: 'Credenziale di sblocco troppo debole o banale: scegli una frase o combinazione non prevedibile.',
    };
  }
  return { ok: true };
}

/**
 * Valida il motivo obbligatorio di forzatura (A5):
 * - almeno 15 caratteri significativi (max 500)
 * - rifiuta stringhe composte solo da spazi/punteggiatura o da caratteri ripetuti/banali
 */
export function validateForzaturaMotivo(rawMotivo) {
  const clean = String(rawMotivo ?? '')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');

  if (clean.length < MIN_FORZATURA_MOTIVO_LENGTH) {
    return {
      ok: false,
      code: 'MOTIVO_FORZATURA_NON_VALIDO',
      error: `Il motivo della forzatura è obbligatorio e deve contenere almeno ${MIN_FORZATURA_MOTIVO_LENGTH} caratteri descrittivi.`,
    };
  }
  if (clean.length > MAX_FORZATURA_MOTIVO_LENGTH) {
    return {
      ok: false,
      code: 'MOTIVO_FORZATURA_NON_VALIDO',
      error: `Il motivo della forzatura non può superare ${MAX_FORZATURA_MOTIVO_LENGTH} caratteri.`,
    };
  }

  const alnum = clean.replace(/[^\p{L}\p{N}]/gu, '');
  if (alnum.length < 10) {
    return {
      ok: false,
      code: 'MOTIVO_FORZATURA_NON_VALIDO',
      error:
        'Il motivo della forzatura deve contenere testo descrittivo reale (non solo spazi, simboli o punteggiatura).',
    };
  }

  const lowerAlnum = alnum.toLowerCase();
  const distinctCount = new Set(lowerAlnum).size;
  if (distinctCount < 4 || /(.)\1{5,}/u.test(lowerAlnum)) {
    return {
      ok: false,
      code: 'MOTIVO_FORZATURA_NON_VALIDO',
      error:
        'Il motivo della forzatura risulta banale o composto da caratteri ripetuti: inserisci una motivazione operativa chiara.',
    };
  }

  return { ok: true, motivo: clean };
}

export function normalizeForzaturaPolicyConfig(rawForzatura = {}, baseForzatura = {}) {
  const rawRoles = Array.isArray(rawForzatura?.ruoliAutorizzati)
    ? rawForzatura.ruoliAutorizzati
    : Array.isArray(baseForzatura?.ruoliAutorizzati)
      ? baseForzatura.ruoliAutorizzati
      : ['admin'];
  const allowedWriteRoles = VALID_ROLES.filter((r) => r !== 'sola_lettura');
  const filteredRoles = [...new Set(rawRoles.filter((r) => allowedWriteRoles.includes(r)))];
  const ruoliAutorizzati = filteredRoles.length > 0 ? filteredRoles : ['admin'];

  const srcDual = {
    abilitato: false,
    minutiValidita: 10,
    ...(baseForzatura?.doppioConsenso || {}),
    ...(rawForzatura?.doppioConsenso || {}),
  };
  const minutiRaw = Number(srcDual.minutiValidita);
  const minutiValidita =
    Number.isInteger(minutiRaw) && minutiRaw >= 1 && minutiRaw <= 60 ? minutiRaw : 10;

  return {
    ruoliAutorizzati,
    doppioConsenso: {
      abilitato: Boolean(srcDual.abilitato),
      minutiValidita,
    },
  };
}

/**
 * Rate-limit forzatura per utente E per IP con backoff crescente:
 * 5 errori -> 1 min, poi 5 min, 15 min, 60 min, e al successivo errore blocco persistente fino al riavvio.
 */
export function createForzaturaRateLimiter({
  initialThreshold = 5,
  backoffScheduleMs = DEFAULT_FORZATURA_BACKOFF_MS,
  clockFn = () => Date.now(),
  maxTrackedEntries = 5000,
} = {}) {
  const trackers = new Map(); // key -> { preLockErrors, tierIndex, lockedUntilMs, persistent }

  function pruneIfNeeded() {
    while (trackers.size >= maxTrackedEntries) {
      let deleted = false;
      for (const [k, rec] of trackers.entries()) {
        if (!rec.persistent && (!rec.lockedUntilMs || clockFn() >= rec.lockedUntilMs)) {
          trackers.delete(k);
          deleted = true;
          break;
        }
      }
      if (!deleted) {
        const firstKey = trackers.keys().next().value;
        if (firstKey === undefined) break;
        trackers.delete(firstKey);
      }
    }
  }

  function inspectSingleKey(key, now) {
    const rec = trackers.get(key);
    if (!rec) return { blocked: false, persistent: false, retryAfterSec: 0 };
    if (rec.persistent) {
      return {
        blocked: true,
        persistent: true,
        retryAfterSec: 86400,
      };
    }
    if (rec.lockedUntilMs && now < rec.lockedUntilMs) {
      return {
        blocked: true,
        persistent: false,
        retryAfterSec: Math.max(1, Math.ceil((rec.lockedUntilMs - now) / 1000)),
      };
    }
    return { blocked: false, persistent: false, retryAfterSec: 0 };
  }

  function checkKeys(keys = []) {
    const now = clockFn();
    let worst = { blocked: false, persistent: false, retryAfterSec: 0 };
    for (const k of keys.filter(Boolean)) {
      const st = inspectSingleKey(k, now);
      if (st.persistent) return st;
      if (st.blocked && st.retryAfterSec > worst.retryAfterSec) {
        worst = st;
      }
    }
    return worst;
  }

  function recordFailureForKey(key, now) {
    pruneIfNeeded();
    let rec = trackers.get(key);
    if (!rec) {
      rec = {
        preLockErrors: 0,
        tierIndex: -1,
        lockedUntilMs: 0,
        persistent: false,
      };
    }
    if (rec.persistent) {
      trackers.set(key, rec);
      return rec;
    }

    if (rec.tierIndex === -1) {
      rec.preLockErrors += 1;
      if (rec.preLockErrors >= initialThreshold) {
        rec.tierIndex = 0;
        rec.lockedUntilMs = now + backoffScheduleMs[0];
      }
    } else {
      const nextTier = rec.tierIndex + 1;
      if (nextTier >= backoffScheduleMs.length) {
        rec.persistent = true;
        rec.lockedUntilMs = Infinity;
      } else {
        rec.tierIndex = nextTier;
        rec.lockedUntilMs = now + backoffScheduleMs[nextTier];
      }
    }

    trackers.set(key, rec);
    return rec;
  }

  function recordFailure(keys = []) {
    const now = clockFn();
    for (const k of [...new Set(keys.filter(Boolean))]) {
      recordFailureForKey(k, now);
    }
    return checkKeys(keys);
  }

  function recordSuccess(keys = []) {
    const now = clockFn();
    for (const k of [...new Set(keys.filter(Boolean))]) {
      const rec = trackers.get(k);
      if (!rec || rec.persistent) continue;
      if (!rec.lockedUntilMs || now >= rec.lockedUntilMs) {
        trackers.delete(k);
      }
    }
  }

  return {
    checkKeys,
    recordFailure,
    recordSuccess,
  };
}

/**
 * Gestore in memoria delle richieste di doppio consenso (due utenti admin distinti entro N minuti).
 */
export function createDualConsensusManager({ clockFn = () => Date.now(), maxPending = 500 } = {}) {
  const requests = new Map();

  function prune(now = clockFn()) {
    for (const [id, req] of requests.entries()) {
      if (now > req.expiresAtMs || req.consumed) {
        requests.delete(id);
      }
    }
    while (requests.size >= maxPending) {
      const oldest = requests.keys().next().value;
      if (oldest === undefined) break;
      requests.delete(oldest);
    }
  }

  function createOrReuseRequest({ requestedByUser, scopeKey, motivo, minutiValidita = 10 }) {
    const now = clockFn();
    prune(now);
    for (const existing of requests.values()) {
      if (
        !existing.consumed &&
        !existing.approvedBy &&
        existing.requestedByUserId === requestedByUser.id &&
        existing.scopeKey === scopeKey &&
        now < existing.expiresAtMs
      ) {
        return {
          approvalId: existing.approvalId,
          expiresInSec: Math.max(1, Math.ceil((existing.expiresAtMs - now) / 1000)),
        };
      }
    }
    const approvalId = crypto.randomUUID();
    const ttlMs = Math.max(1, Number(minutiValidita) || 10) * 60 * 1000;
    requests.set(approvalId, {
      approvalId,
      requestedByUserId: requestedByUser.id,
      requestedByUsername: requestedByUser.username,
      scopeKey,
      motivo,
      createdAtMs: now,
      expiresAtMs: now + ttlMs,
      approvedBy: null,
      approvedAtMs: 0,
      consumed: false,
    });
    return {
      approvalId,
      expiresInSec: Math.ceil(ttlMs / 1000),
    };
  }

  function approveRequest({ approvalId, approverUser }) {
    const now = clockFn();
    prune(now);
    const rec = requests.get(approvalId);
    if (!rec || rec.consumed || now > rec.expiresAtMs) {
      return {
        ok: false,
        status: 404,
        code: 'RICHIESTA_DOPPIO_CONSENSO_SCADUTA',
        error: 'Richiesta di doppio consenso non trovata o scaduta.',
      };
    }
    if (approverUser.ruolo !== 'admin') {
      return {
        ok: false,
        status: 403,
        code: 'RUOLO_NON_AUTORIZZATO_DOPPIO_CONSENSO',
        error: 'Il doppio consenso può essere confermato solo da un utente con ruolo Amministratore.',
      };
    }
    if (approverUser.id === rec.requestedByUserId) {
      return {
        ok: false,
        status: 403,
        code: 'AUTO_APPROVAZIONE_VIETATA',
        error: 'Il doppio consenso richiede un secondo Amministratore diverso da chi ha avviato la forzatura.',
      };
    }
    rec.approvedBy = {
      id: approverUser.id,
      username: approverUser.username,
      nomeCompleto: approverUser.nomeCompleto || approverUser.username,
      ruolo: approverUser.ruolo,
    };
    rec.approvedAtMs = now;
    return { ok: true, record: rec };
  }

  function verifyApprovedToken({ approvalId, primaryUser, scopeKey }) {
    const now = clockFn();
    prune(now);
    const rec = requests.get(approvalId);
    if (!rec || rec.consumed || now > rec.expiresAtMs) {
      return {
        ok: false,
        code: 'DOPPIO_CONSENSO_SCADUTO',
        error: 'Approvazione di doppio consenso assente o scaduta.',
      };
    }
    if (rec.requestedByUserId !== primaryUser.id || rec.scopeKey !== scopeKey) {
      return {
        ok: false,
        code: 'DOPPIO_CONSENSO_NON_CORRISPONDENTE',
        error: "L'approvazione di doppio consenso non corrisponde all'operazione o all'utente richiedente.",
      };
    }
    if (!rec.approvedBy) {
      return {
        ok: false,
        code: 'DOPPIO_CONSENSO_IN_ATTESA',
        error: 'La richiesta di doppio consenso è ancora in attesa di conferma dal secondo Amministratore.',
      };
    }
    return {
      ok: true,
      approver: rec.approvedBy,
      consume: () => {
        rec.consumed = true;
        requests.delete(approvalId);
      },
    };
  }

  return {
    createOrReuseRequest,
    approveRequest,
    verifyApprovedToken,
  };
}
