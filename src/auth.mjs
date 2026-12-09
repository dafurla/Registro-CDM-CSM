import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DEFAULT_DATA_DIR, atomicWriteText } from './store.mjs';

export const VALID_ROLES = ['admin', 'operatore_cdm', 'operatore_csm', 'sola_lettura'];

export const ROLE_LABELS_IT = {
  admin: 'Amministratore',
  operatore_cdm: 'Operatore CDM (Depurazione)',
  operatore_csm: 'Operatore CSM (Spedizione)',
  sola_lettura: 'Sola Lettura / Consultazione',
};

export function hashPassword(password, saltHex = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64);
  return {
    salt: saltHex,
    hash: derived.toString('hex'),
  };
}

export function verifyPassword(password, saltHex, expectedHashHex) {
  if (!password || !saltHex || !expectedHashHex) return false;
  try {
    const derived = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64);
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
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

export function validateNewUserPayload({ username, nomeCompleto, password, ruolo }, existingUsers = []) {
  const cleanUser = String(username ?? '')
    .trim()
    .toLowerCase();
  const cleanName = String(nomeCompleto ?? '').trim() || cleanUser;
  const cleanRole = VALID_ROLES.includes(ruolo) ? ruolo : '';

  if (!/^[a-z0-9._-]{3,40}$/.test(cleanUser)) {
    return {
      ok: false,
      error: 'Lo username deve avere 3–40 caratteri (lettere minuscole, numeri, punto, trattino).',
    };
  }
  if (existingUsers.some((u) => String(u.username || '').toLowerCase() === cleanUser)) {
    return { ok: false, error: `Esiste già un utente con username "${cleanUser}".` };
  }
  if (!cleanRole) {
    return { ok: false, error: 'Seleziona un ruolo valido.' };
  }
  if (typeof password !== 'string' || password.length < 8) {
    return { ok: false, error: 'La password deve contenere almeno 8 caratteri.' };
  }

  const { salt, hash } = hashPassword(password);
  return {
    ok: true,
    user: {
      id: crypto.randomUUID(),
      username: cleanUser,
      nomeCompleto: cleanName,
      ruolo: cleanRole,
      passwordSalt: salt,
      passwordHash: hash,
      attivo: true,
      createdAt: new Date().toISOString(),
    },
  };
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
 * Gestore in memoria delle sessioni autenticate e del rate-limit anti-forza bruta sui tentativi di login.
 */
export function createAuthSessionManager({
  maxFailedAttempts = 5,
  windowMs = 5 * 60 * 1000,
  lockoutMs = 60 * 1000,
} = {}) {
  const sessions = new Map(); // token -> { userId, createdAtMs, expiresAtMs }
  const failedByIp = new Map(); // ip -> { count, firstFailMs, lockedUntilMs }

  function extractTokenFromReq(req) {
    const authHdr = req.headers['authorization'];
    if (typeof authHdr === 'string' && authHdr.toLowerCase().startsWith('bearer ')) {
      return authHdr.slice(7).trim();
    }
    const cookies = parseCookieHeader(req.headers['cookie']);
    return cookies.clam_sid || '';
  }

  function createSession(userId, durationHours = 12) {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const ttlMs = Math.max(1, Number(durationHours) || 12) * 3600 * 1000;
    sessions.set(token, {
      userId,
      createdAtMs: now,
      expiresAtMs: now + ttlMs,
    });
    return { token, maxAgeSeconds: Math.floor(ttlMs / 1000) };
  }

  function getSessionUser(req, usersList = []) {
    const token = extractTokenFromReq(req);
    if (!token) return null;
    const sess = sessions.get(token);
    if (!sess) return null;
    if (Date.now() > sess.expiresAtMs) {
      sessions.delete(token);
      return null;
    }
    const user = usersList.find((u) => u.id === sess.userId && u.attivo !== false);
    if (!user) {
      sessions.delete(token);
      return null;
    }
    return user;
  }

  function destroySession(req) {
    const token = extractTokenFromReq(req);
    if (token) sessions.delete(token);
  }

  function revokeUserSessions(userId) {
    for (const [tok, sess] of sessions.entries()) {
      if (sess.userId === userId) sessions.delete(tok);
    }
  }

  function checkRateLimit(ip) {
    const rec = failedByIp.get(ip);
    if (!rec) return { blocked: false, retryAfterSec: 0 };
    const now = Date.now();
    if (rec.lockedUntilMs && now < rec.lockedUntilMs) {
      return {
        blocked: true,
        retryAfterSec: Math.ceil((rec.lockedUntilMs - now) / 1000),
      };
    }
    if (now - rec.firstFailMs > windowMs) {
      failedByIp.delete(ip);
    }
    return { blocked: false, retryAfterSec: 0 };
  }

  function recordFailedLogin(ip) {
    const now = Date.now();
    let rec = failedByIp.get(ip);
    if (!rec || now - rec.firstFailMs > windowMs) {
      rec = { count: 0, firstFailMs: now, lockedUntilMs: 0 };
    }
    rec.count += 1;
    if (rec.count >= maxFailedAttempts) {
      rec.lockedUntilMs = now + lockoutMs;
    }
    failedByIp.set(ip, rec);
    return rec;
  }

  function clearFailedLogins(ip) {
    failedByIp.delete(ip);
  }

  return {
    createSession,
    getSessionUser,
    destroySession,
    revokeUserSessions,
    checkRateLimit,
    recordFailedLogin,
    clearFailedLogins,
  };
}
