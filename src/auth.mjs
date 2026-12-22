import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import util from 'util';
import { DEFAULT_DATA_DIR, atomicWriteText } from './store.mjs';

const scryptAsync = util.promisify(crypto.scrypt);

export const VALID_ROLES = ['admin', 'operatore_cdm', 'operatore_csm', 'sola_lettura'];
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 256;
export const CURRENT_PASSWORD_HASH_VERSION = 2;
export const SCRYPT_V2_PUBLIC_PARAMS = Object.freeze({ N: 32768, r: 8, p: 1 });

const SCRYPT_V2_OPTIONS = Object.freeze({
  N: 32768,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
});
const SCRYPT_LEGACY_V1_OPTIONS = Object.freeze({
  N: 16384,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
});

// M7: Limite di concorrenza (max 2 derivazioni scrypt simultanee) per prevenire DoS CPU sull'event loop
const MAX_CONCURRENT_SCRYPT = 2;
let activeScryptCount = 0;
const scryptWaitQueue = [];

function runQueuedScrypt(passwordStr, saltBuf, keyLen = 64, scryptOpts = SCRYPT_V2_OPTIONS) {
  return new Promise((resolve, reject) => {
    const start = () => {
      activeScryptCount += 1;
      scryptAsync(passwordStr, saltBuf, keyLen, scryptOpts)
        .then(resolve, reject)
        .finally(() => {
          activeScryptCount -= 1;
          const next = scryptWaitQueue.shift();
          if (next) next();
        });
    };
    if (activeScryptCount < MAX_CONCURRENT_SCRYPT) {
      start();
    } else {
      scryptWaitQueue.push(start);
    }
  });
}

export const ROLE_LABELS_IT = {
  admin: 'Amministratore',
  operatore_cdm: 'Operatore CDM (Depurazione)',
  operatore_csm: 'Operatore CSM (Spedizione)',
  sola_lettura: 'Sola Lettura / Consultazione',
};

// Lista incorporata di credenziali deboli o prevedibili rifiutate dalla policy M7
const COMMON_WEAK_PASSWORDS = new Set([
  '123456789012',
  '1234567890123',
  '12345678901234',
  '111111111111',
  '000000000000',
  'qwertyuiop12',
  'qwerty123456',
  'qwerty12345678',
  'asdfghjkl123',
  'password1234',
  'password12345',
  'password123456',
  'password2025',
  'password2026',
  'admin1234567',
  'admin12345678',
  'amministratore',
  'amministratore1',
  'amministratore2026',
  'operatore1234',
  'operatore2026',
  'changeme1234',
  'changeme12345',
  'welcome12345',
  'welcome123456',
  'letmein12345',
  'iloveyou1234',
  'chioggia1234',
  'chioggia2026',
  'cooperativa1',
  'depurazione1',
]);

function resolveRecordScryptOptions(record) {
  const p = record?.scryptParams;
  if (
    p &&
    Number.isInteger(p.N) &&
    p.N >= 1024 &&
    Number.isInteger(p.r) &&
    p.r >= 1 &&
    Number.isInteger(p.p) &&
    p.p >= 1
  ) {
    const neededMem = 256 * p.N * p.r;
    return {
      N: p.N,
      r: p.r,
      p: p.p,
      maxmem: Math.max(64 * 1024 * 1024, neededMem),
    };
  }
  if (Number(record?.hashVersion) >= 2) {
    return SCRYPT_V2_OPTIONS;
  }
  return SCRYPT_LEGACY_V1_OPTIONS;
}

export function needsPasswordRehash(user) {
  if (!user) return false;
  if (Number(user.hashVersion) !== CURRENT_PASSWORD_HASH_VERSION) return true;
  if (!user.scryptParams || Number(user.scryptParams.N) < SCRYPT_V2_PUBLIC_PARAMS.N) return true;
  return false;
}

export function hashPassword(password, saltHex = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(
    String(password),
    Buffer.from(saltHex, 'hex'),
    64,
    SCRYPT_V2_OPTIONS
  );
  return {
    salt: saltHex,
    hash: derived.toString('hex'),
    hashVersion: CURRENT_PASSWORD_HASH_VERSION,
    scryptParams: { ...SCRYPT_V2_PUBLIC_PARAMS },
  };
}

export async function hashPasswordAsync(password, saltHex = crypto.randomBytes(16).toString('hex')) {
  const derived = await runQueuedScrypt(
    String(password),
    Buffer.from(saltHex, 'hex'),
    64,
    SCRYPT_V2_OPTIONS
  );
  return {
    salt: saltHex,
    hash: derived.toString('hex'),
    hashVersion: CURRENT_PASSWORD_HASH_VERSION,
    scryptParams: { ...SCRYPT_V2_PUBLIC_PARAMS },
  };
}

const DUMMY_CREDS = hashPassword(crypto.randomBytes(16).toString('hex'));

export function verifyPassword(password, saltHex, expectedHashHex, scryptOpts = SCRYPT_V2_OPTIONS) {
  if (typeof password !== 'string' || !password || !saltHex || !expectedHashHex) return false;
  if (password.length > MAX_PASSWORD_LENGTH) {
    crypto.scryptSync('pwd-troppo-lunga', Buffer.from(DUMMY_CREDS.salt, 'hex'), 64, SCRYPT_V2_OPTIONS);
    return false;
  }
  try {
    const derived = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64, scryptOpts);
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export async function verifyPasswordAsync(
  password,
  saltHex,
  expectedHashHex,
  scryptOpts = SCRYPT_V2_OPTIONS
) {
  if (typeof password !== 'string' || !password || !saltHex || !expectedHashHex) return false;
  if (password.length > MAX_PASSWORD_LENGTH) {
    await runQueuedScrypt('pwd-troppo-lunga', Buffer.from(DUMMY_CREDS.salt, 'hex'), 64, SCRYPT_V2_OPTIONS);
    return false;
  }
  try {
    const derived = await runQueuedScrypt(password, Buffer.from(saltHex, 'hex'), 64, scryptOpts);
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Verifica sincrona (per utilità/test offline) a costo costante.
 */
export function verifyUserPasswordConstantTime(password, user) {
  const pwdStr = typeof password === 'string' ? password : '';
  if (!user || user.attivo === false || !user.passwordSalt || !user.passwordHash) {
    const bounded = pwdStr && pwdStr.length <= MAX_PASSWORD_LENGTH ? pwdStr : 'utente-inesistente';
    verifyPassword(bounded, DUMMY_CREDS.salt, DUMMY_CREDS.hash, SCRYPT_V2_OPTIONS);
    return false;
  }
  const opts = resolveRecordScryptOptions(user);
  return verifyPassword(pwdStr, user.passwordSalt, user.passwordHash, opts);
}

/**
 * M7: Verifica asincrona non bloccante (tramite coda scrypt max 2) a costo costante
 * anche quando lo username non esiste o l'account è disattivato.
 */
export async function verifyUserPasswordConstantTimeAsync(password, user) {
  const pwdStr = typeof password === 'string' ? password : '';
  if (!user || user.attivo === false || !user.passwordSalt || !user.passwordHash) {
    const bounded = pwdStr && pwdStr.length <= MAX_PASSWORD_LENGTH ? pwdStr : 'utente-inesistente';
    await verifyPasswordAsync(bounded, DUMMY_CREDS.salt, DUMMY_CREDS.hash, SCRYPT_V2_OPTIONS);
    return false;
  }
  const opts = resolveRecordScryptOptions(user);
  return verifyPasswordAsync(pwdStr, user.passwordSalt, user.passwordHash, opts);
}

/**
 * M7: Policy password unificata (min 12, max 256, != username/nomeCompleto, blocco comuni e ripetizioni).
 */
export function validatePasswordPolicy(password, { username = '', nomeCompleto = '' } = {}) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `La password deve contenere almeno ${MIN_PASSWORD_LENGTH} caratteri.`,
    };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `La password non può superare ${MAX_PASSWORD_LENGTH} caratteri.`,
    };
  }
  const trimmedLower = password.trim().toLowerCase();
  if (trimmedLower.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `La password deve contenere almeno ${MIN_PASSWORD_LENGTH} caratteri significativi.`,
    };
  }
  if (new Set(trimmedLower).size < 3) {
    return {
      ok: false,
      error: 'La password scelta è troppo banale (caratteri ripetuti).',
    };
  }

  const compact = (s) =>
    String(s ?? '')
      .toLowerCase()
      .replace(/[\s._-]+/g, '');
  const pwdCompact = compact(password);
  const uLower = String(username ?? '').trim().toLowerCase();
  const nLower = String(nomeCompleto ?? '').trim().toLowerCase();

  if (
    (uLower && (trimmedLower === uLower || pwdCompact === compact(uLower))) ||
    (nLower && (trimmedLower === nLower || pwdCompact === compact(nLower)))
  ) {
    return {
      ok: false,
      error: 'La password non può coincidere con lo username o con il nome completo dell’utente.',
    };
  }

  const strippedTrailingPunct = trimmedLower.replace(/[!@#$%^&*._-]+$/g, '');
  if (COMMON_WEAK_PASSWORDS.has(trimmedLower) || COMMON_WEAK_PASSWORDS.has(strippedTrailingPunct)) {
    return {
      ok: false,
      error: 'La password scelta rientra tra le credenziali comuni non sicure: scegline una più robusta.',
    };
  }

  return { ok: true };
}

export function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    nomeCompleto: user.nomeCompleto || user.username,
    ruolo: user.ruolo,
    ruoloLabel: ROLE_LABELS_IT[user.ruolo] || user.ruolo,
    attivo: user.attivo !== false,
    mustChangePassword: Boolean(user.mustChangePassword),
    createdAt: user.createdAt || null,
  };
}

export function loadUsersSync(dataDir = DEFAULT_DATA_DIR) {
  const file = path.join(dataDir, 'users.json');
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed?.users) ? parsed.users : Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function saveUsers(usersList, dataDir = DEFAULT_DATA_DIR) {
  const file = path.join(dataDir, 'users.json');
  const payload = {
    updatedAt: new Date().toISOString(),
    users: usersList,
  };
  await atomicWriteText(file, JSON.stringify(payload, null, 2) + '\n');
  return usersList;
}

function validateUserFieldsCommon({ username, nomeCompleto, password, ruolo }, existingUsers = []) {
  const cleanUser = String(username ?? '')
    .trim()
    .toLowerCase();
  const cleanName =
    String(nomeCompleto ?? '')
      .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
      .trim() || cleanUser;
  const cleanRole = VALID_ROLES.includes(ruolo) ? ruolo : '';

  if (!/^[a-z0-9._-]{3,40}$/.test(cleanUser)) {
    return {
      ok: false,
      error: 'Lo username deve avere 3–40 caratteri (lettere minuscole, numeri, punto, trattino).',
    };
  }
  if (cleanName.length > 120) {
    return { ok: false, error: 'Il nome completo non può superare 120 caratteri.' };
  }
  if (existingUsers.some((u) => String(u.username || '').toLowerCase() === cleanUser)) {
    return { ok: false, error: `Esiste già un utente con username "${cleanUser}".` };
  }
  if (!cleanRole) {
    return { ok: false, error: 'Seleziona un ruolo valido.' };
  }
  const pwdPol = validatePasswordPolicy(password, { username: cleanUser, nomeCompleto: cleanName });
  if (!pwdPol.ok) {
    return pwdPol;
  }
  return { ok: true, cleanUser, cleanName, cleanRole };
}

export function validateNewUserPayload(input, existingUsers = []) {
  const base = validateUserFieldsCommon(input, existingUsers);
  if (!base.ok) return base;
  const { salt, hash, hashVersion, scryptParams } = hashPassword(input.password);
  return {
    ok: true,
    user: {
      id: crypto.randomUUID(),
      username: base.cleanUser,
      nomeCompleto: base.cleanName,
      ruolo: base.cleanRole,
      passwordSalt: salt,
      passwordHash: hash,
      hashVersion,
      scryptParams,
      mustChangePassword: false,
      attivo: true,
      createdAt: new Date().toISOString(),
    },
  };
}

export async function validateNewUserPayloadAsync(input, existingUsers = []) {
  const base = validateUserFieldsCommon(input, existingUsers);
  if (!base.ok) return base;
  const { salt, hash, hashVersion, scryptParams } = await hashPasswordAsync(input.password);
  return {
    ok: true,
    user: {
      id: crypto.randomUUID(),
      username: base.cleanUser,
      nomeCompleto: base.cleanName,
      ruolo: base.cleanRole,
      passwordSalt: salt,
      passwordHash: hash,
      hashVersion,
      scryptParams,
      mustChangePassword: false,
      attivo: true,
      createdAt: new Date().toISOString(),
    },
  };
}

// --- M7: Token API espliciti e revocabili (separati dai cookie di sessione browser) ---
export const API_TOKENS_FILE = 'api_tokens.json';

function sha256TokenHex(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken), 'utf8').digest('hex');
}

export function loadApiTokensSync(dataDir = DEFAULT_DATA_DIR) {
  const file = path.join(dataDir, API_TOKENS_FILE);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed?.tokens) ? parsed.tokens : [];
  } catch {
    return [];
  }
}

export async function saveApiTokens(tokensList, dataDir = DEFAULT_DATA_DIR) {
  const file = path.join(dataDir, API_TOKENS_FILE);
  await atomicWriteText(
    file,
    JSON.stringify({ updatedAt: new Date().toISOString(), tokens: tokensList }, null, 2) + '\n'
  );
  return tokensList;
}

export function sanitizeApiTokenMeta(rec) {
  if (!rec) return null;
  return {
    id: rec.id,
    label: rec.label || '',
    userId: rec.userId,
    username: rec.username || '',
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt || null,
    revokedAt: rec.revokedAt || null,
    active: !rec.revokedAt,
  };
}

export function createExplicitApiToken({ user, label = 'Token API', expiresInDays = 90, nowMs = Date.now() }) {
  const rawSecret = `clam_pat_${crypto.randomBytes(32).toString('hex')}`;
  const days = Math.max(1, Math.min(365, Number(expiresInDays) || 90));
  const record = {
    id: crypto.randomUUID(),
    label: String(label || 'Token API').trim().slice(0, 120) || 'Token API',
    userId: user.id,
    username: user.username,
    tokenSha256: sha256TokenHex(rawSecret),
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + days * 86400 * 1000).toISOString(),
    revokedAt: null,
  };
  return { rawToken: rawSecret, record };
}

export function verifyExplicitApiToken(rawBearer, apiTokensList = [], usersList = [], nowMs = Date.now()) {
  if (typeof rawBearer !== 'string' || !rawBearer.startsWith('clam_pat_') || rawBearer.length > 200) {
    return null;
  }
  const candidateHashBuf = Buffer.from(sha256TokenHex(rawBearer), 'hex');
  for (const rec of apiTokensList) {
    if (!rec || rec.revokedAt || typeof rec.tokenSha256 !== 'string' || rec.tokenSha256.length !== 64) {
      continue;
    }
    if (rec.expiresAt && nowMs > Date.parse(rec.expiresAt)) {
      continue;
    }
    const storedBuf = Buffer.from(rec.tokenSha256, 'hex');
    if (storedBuf.length === candidateHashBuf.length && crypto.timingSafeEqual(storedBuf, candidateHashBuf)) {
      const owner = usersList.find((u) => u.id === rec.userId && u.attivo !== false);
      return owner || null;
    }
  }
  return null;
}

/**
 * Controlla i permessi di un ruolo per una determinata operazione (3.5).
 * Azioni: 'read' | 'write_cdm' | 'write_csm' | 'admin'
 */
export function canRolePerform(ruolo, action) {
  if (!VALID_ROLES.includes(ruolo)) return false;
  if (action === 'read') return true;
  if (ruolo === 'admin') return true;
  if (ruolo === 'sola_lettura') return false;
  if (action === 'write_any') return ruolo === 'operatore_cdm' || ruolo === 'operatore_csm';
  if (action === 'write_cdm') return ruolo === 'operatore_cdm';
  if (action === 'write_csm') return ruolo === 'operatore_csm';
  return false;
}

export function parseCookieHeader(cookieHeader = '') {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

/**
 * Gestore in memoria delle sessioni autenticate (solo cookie HttpOnly), timeout di inattività,
 * rate-limit per IP e backoff esponenziale per username + throttling audit LOGIN_FALLITO (M7).
 */
export const HTTP_SESSION_COOKIE_NAME = 'clam_sid';
export const HTTPS_SESSION_COOKIE_NAME = '__Host-clam_sid';

export function createAuthSessionManager({
  maxFailedAttempts = 5,
  windowMs = 5 * 60 * 1000,
  lockoutMs = 60 * 1000,
  userBackoffBaseMs = 30 * 1000,
  maxUserBackoffMs = 30 * 60 * 1000,
  defaultIdleMinutes = 30,
  maxSessions = 1000,
  maxTrackedIps = 5000,
  maxTrackedUsers = 5000,
  isHttps = false,
  clockFn = () => Date.now(),
} = {}) {
  const sessions = new Map(); // token -> { userId, createdAtMs, lastActivityMs, idleTimeoutMs, expiresAtMs }
  const failedByIp = new Map(); // ip -> { count, firstFailMs, lockedUntilMs }
  const failedByUser = new Map(); // username -> { count, firstFailMs, lockedUntilMs, strikes }
  const auditThrottleMap = new Map(); // key -> { lastWrittenMs, suppressedCount }

  function pruneSessions(now = clockFn()) {
    for (const [tok, sess] of sessions.entries()) {
      if (now > sess.expiresAtMs || now - sess.lastActivityMs > sess.idleTimeoutMs) {
        sessions.delete(tok);
      }
    }
    while (sessions.size >= maxSessions) {
      const oldestKey = sessions.keys().next().value;
      if (oldestKey === undefined) break;
      sessions.delete(oldestKey);
    }
  }

  function pruneTrackerMap(map, cap, now = clockFn()) {
    for (const [k, rec] of map.entries()) {
      const lockExpired = !rec.lockedUntilMs || now >= rec.lockedUntilMs;
      if (lockExpired && now - rec.firstFailMs > windowMs * 2) {
        map.delete(k);
      }
    }
    while (map.size >= cap) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }

  function extractCookieTokenFromReq(req) {
    const cookies = parseCookieHeader(req.headers['cookie']);
    const cookieName = isHttps ? HTTPS_SESSION_COOKIE_NAME : HTTP_SESSION_COOKIE_NAME;
    return cookies[cookieName] || '';
  }

  function extractBearerTokenFromReq(req) {
    const authHdr = req.headers['authorization'];
    if (typeof authHdr === 'string' && authHdr.toLowerCase().startsWith('bearer ')) {
      return authHdr.slice(7).trim();
    }
    return '';
  }

  function createSession(userId, durationHours = 12, idleMinutes = defaultIdleMinutes) {
    const now = clockFn();
    pruneSessions(now);
    const token = crypto.randomBytes(32).toString('hex');
    const ttlMs = Math.max(1, Number(durationHours) || 12) * 3600 * 1000;
    const idleMs = Math.max(1, Number(idleMinutes) || defaultIdleMinutes) * 60 * 1000;
    sessions.set(token, {
      userId,
      createdAtMs: now,
      lastActivityMs: now,
      idleTimeoutMs: idleMs,
      expiresAtMs: now + ttlMs,
    });
    return { token, maxAgeSeconds: Math.floor(ttlMs / 1000) };
  }

  function getSessionUser(req, usersList = [], apiTokensList = []) {
    const now = clockFn();
    // 1) Se presente Authorization: Bearer, accetta ESCLUSIVAMENTE un token API esplicito e revocabile (mai il token di sessione browser!)
    const bearer = extractBearerTokenFromReq(req);
    if (bearer) {
      return verifyExplicitApiToken(bearer, apiTokensList, usersList, now);
    }

    // 2) Sessione browser: SOLO da cookie HttpOnly
    const token = extractCookieTokenFromReq(req);
    if (!token) return null;
    const sess = sessions.get(token);
    if (!sess) return null;
    if (now > sess.expiresAtMs || now - sess.lastActivityMs > sess.idleTimeoutMs) {
      sessions.delete(token);
      return null;
    }
    const user = usersList.find((u) => u.id === sess.userId && u.attivo !== false);
    if (!user) {
      sessions.delete(token);
      return null;
    }
    sess.lastActivityMs = now;
    return user;
  }

  function destroySession(req) {
    const token = extractCookieTokenFromReq(req);
    if (token) sessions.delete(token);
  }

  function revokeUserSessions(userId) {
    let removed = 0;
    for (const [tok, sess] of sessions.entries()) {
      if (sess.userId === userId) {
        sessions.delete(tok);
        removed += 1;
      }
    }
    return removed;
  }

  function checkRateLimit(ip, username = '') {
    const now = clockFn();
    let maxRetrySec = 0;

    if (ip) {
      const recIp = failedByIp.get(ip);
      if (recIp) {
        if (recIp.lockedUntilMs && now < recIp.lockedUntilMs) {
          maxRetrySec = Math.max(maxRetrySec, Math.ceil((recIp.lockedUntilMs - now) / 1000));
        } else if (now - recIp.firstFailMs > windowMs) {
          failedByIp.delete(ip);
        }
      }
    }

    const normUser = String(username || '').trim().toLowerCase();
    if (normUser) {
      const recU = failedByUser.get(normUser);
      if (recU && recU.lockedUntilMs && now < recU.lockedUntilMs) {
        maxRetrySec = Math.max(maxRetrySec, Math.ceil((recU.lockedUntilMs - now) / 1000));
      }
    }

    return {
      blocked: maxRetrySec > 0,
      retryAfterSec: maxRetrySec,
    };
  }

  function recordFailedLogin(ip, username = '') {
    const now = clockFn();
    if (ip) {
      if (failedByIp.size >= maxTrackedIps) pruneTrackerMap(failedByIp, maxTrackedIps, now);
      let rec = failedByIp.get(ip);
      if (!rec || now - rec.firstFailMs > windowMs) {
        rec = { count: 0, firstFailMs: now, lockedUntilMs: 0 };
      }
      rec.count += 1;
      if (rec.count >= maxFailedAttempts) {
        rec.lockedUntilMs = now + lockoutMs;
      }
      failedByIp.set(ip, rec);
    }

    const normUser = String(username || '').trim().toLowerCase();
    if (normUser) {
      if (failedByUser.size >= maxTrackedUsers) pruneTrackerMap(failedByUser, maxTrackedUsers, now);
      let uRec = failedByUser.get(normUser);
      if (!uRec || (uRec.strikes === 0 && now - uRec.firstFailMs > windowMs)) {
        uRec = { count: 0, firstFailMs: now, lockedUntilMs: 0, strikes: 0 };
      }
      uRec.count += 1;
      // Dal 5° errore in poi scatta il backoff esponenziale: 30s, 60s, 120s, 240s...
      if (uRec.count >= maxFailedAttempts) {
        uRec.strikes += 1;
        const backoff = Math.min(maxUserBackoffMs, userBackoffBaseMs * Math.pow(2, uRec.strikes - 1));
        uRec.lockedUntilMs = now + backoff;
      }
      failedByUser.set(normUser, uRec);
    }
  }

  function clearFailedLogins(ip, username = '') {
    if (ip) failedByIp.delete(ip);
    const normUser = String(username || '').trim().toLowerCase();
    if (normUser) failedByUser.delete(normUser);
  }

  /**
   * M7: Limita la scrittura su disco di LOGIN_FALLITO (max 1 evento ogni throttleMs per coppia IP/utente)
   * restituendo il contatore aggregato dei tentativi soppressi per prevenire flooding fsync.
   */
  function consumeFailedLoginAuditSlot(ip, username = '', throttleMs = 30_000) {
    if (!throttleMs || throttleMs <= 0) {
      return { shouldWrite: true, aggregatedAttempts: 1 };
    }
    const now = clockFn();
    const normUser = String(username || '').trim().toLowerCase().slice(0, 60) || '_anon_';
    const key = `u:${normUser}`;
    const prev = auditThrottleMap.get(key);
    if (!prev || now - prev.lastWrittenMs >= throttleMs) {
      const aggregated = 1 + (prev?.suppressedCount || 0);
      auditThrottleMap.set(key, { lastWrittenMs: now, suppressedCount: 0 });
      if (auditThrottleMap.size > maxTrackedUsers) {
        const firstKey = auditThrottleMap.keys().next().value;
        if (firstKey !== undefined) auditThrottleMap.delete(firstKey);
      }
      return { shouldWrite: true, aggregatedAttempts: aggregated };
    }
    prev.suppressedCount += 1;
    return { shouldWrite: false, aggregatedAttempts: prev.suppressedCount };
  }

  return {
    createSession,
    getSessionUser,
    destroySession,
    revokeUserSessions,
    checkRateLimit,
    recordFailedLogin,
    clearFailedLogins,
    consumeFailedLoginAuditSlot,
  };
}
