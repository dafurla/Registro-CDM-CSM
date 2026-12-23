import http from 'http';
import https from 'https';
import tls from 'tls';
import net from 'net';
import os from 'os';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';
import { fileURLToPath } from 'url';
import {
  loadStoreWithMeta,
  saveStore,
  withStoreLock,
  waitForStoreIdle,
  formatLocalDateYmd,
  atomicWriteTextSync,
  performVerifiedExternalBackup,
  performVerifiedExternalBackupSync,
  hasSuccessfulExternalBackupTodaySync,
} from './store.mjs';
import { migrateArchiveOnDisk, migrateStateObject } from './migrate.mjs';
import {
  appendAuditEvent,
  appendAuditEventSync,
  waitForAuditIdle,
  ensureAuditChainSealedSync,
  verifyAuditChain,
  buildStateRowDigestMap,
} from './audit.mjs';
import { computeQuadratura } from './quadratura.mjs';
import { loadConfigSync, saveConfig } from './config.mjs';
import { ensureVolumesAndRowLinks } from './volumes.mjs';
import {
  ROLE_LABELS_IT,
  HTTP_SESSION_COOKIE_NAME,
  HTTPS_SESSION_COOKIE_NAME,
  loadUsersSync,
  saveUsers,
  verifyUserPasswordConstantTimeAsync,
  loadApiTokensSync,
  canRolePerform,
  createAuthSessionManager,
} from './auth.mjs';
import {
  loadForzaturaConfigSync,
  verifyUnlockRecordConstantTimeAsync,
  validateForzaturaMotivo,
  createForzaturaRateLimiter,
  createDualConsensusManager,
} from './forzatura.mjs';
import {
  ROUTE_NOT_MATCHED,
  handlePreGuardAuthRoutes,
  handleProtectedAuthRoutes,
} from './routes/auth.mjs';
import { handleVolumesRoutes } from './routes/volumes.mjs';
import { handleHealthRoute, handleSystemRoutes } from './routes/system.mjs';
import { handleCatalogsRoutes } from './routes/catalogs.mjs';
import { handleRowsRoutes } from './routes/rows.mjs';
import { handlePrintRoutes } from './routes/print.mjs';
import {
  handleExportRoutes,
  csvNumericCell,
  escapeCsvCell,
  buildRegisterCsv,
} from './routes/export.mjs';

export { csvNumericCell, escapeCsvCell, buildRegisterCsv };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const DEFAULT_DATA_DIR = process.env.CLAM_DATA_DIR
  ? path.resolve(process.env.CLAM_DATA_DIR)
  : path.resolve(__dirname, '..', 'data');
const DEFAULT_PORT = Number(process.env.PORT) || 3456;
const DEFAULT_MAX_PORT = process.env.MAX_PORT
  ? Number(process.env.MAX_PORT)
  : process.env.PORT
    ? DEFAULT_PORT + 10
    : 3466;

const SHARED_MODULES = new Set(['numbers.mjs', 'validation.mjs', 'quadratura.mjs', 'search.mjs', 'stats.mjs']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.pdf': 'application/pdf',
};

// Header di sicurezza applicati a ogni risposta (S1): nessun cambiamento funzionale per l'interfaccia locale.
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};

// CSP della pagina principale: solo script/moduli locali, stili inline consentiti (attributi style dell'interfaccia),
// anteprime PDF in iframe dalla stessa origine, nessun plugin e nessun inquadramento da siti esterni.
const PAGE_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

// CSP restrittiva per risposte non-HTML (JSON, PDF, CSV, errori): nessun caricamento o esecuzione attiva,
// consentendo il solo inquadramento same-origin necessario per l'anteprima PDF nell'interfaccia (B2).
const NON_HTML_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

function applySecurityHeaders(res, isHttps = false) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(name, value);
  }
  res.setHeader('Content-Security-Policy', NON_HTML_CONTENT_SECURITY_POLICY);
  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

/**
 * Estrae il nome host (minuscolo, senza porta e senza parentesi IPv6) dall'header Host.
 * Restituisce null se l'header è sintatticamente non valido, '' se assente.
 */
function parseHostHeaderName(hostHeader) {
  if (hostHeader === undefined || hostHeader === null || hostHeader === '') return '';
  const m = /^(?:\[([0-9a-fA-F:.]+)\]|([A-Za-z0-9._-]+))(?::(\d{1,5}))?$/.exec(String(hostHeader).trim());
  if (!m) return null;
  return (m[1] || m[2]).toLowerCase();
}

/**
 * Protezione DNS rebinding (S2): senza autenticazione il server accetta solo richieste indirizzate
 * a un indirizzo IP letterale o a "localhost". Un sito esterno che ri-punta il proprio dominio su
 * 127.0.0.1 invia il proprio nome host nell'header Host e viene quindi rifiutato.
 */
function isHostAllowedWithoutAuth(hostName) {
  if (hostName === '') return true; // HTTP/1.0 senza Host: nessun nome di dominio da cui provenire
  if (!hostName) return false;
  if (hostName === 'localhost') return true;
  return net.isIP(hostName) !== 0;
}

/**
 * Protezione anti-CSRF (S3): verifica che le richieste mutanti (e le chiamate /api/* con Origin)
 * provengano dalla stessa origine del server quando il browser invia Origin, Referer o Sec-Fetch-Site.
 * Restituisce null se la richiesta è autorizzata, oppure il messaggio d'errore in italiano per 403.
 */
function checkSameOriginError(req, pathname, isHttps = false) {
  const method = String(req.method || 'GET').toUpperCase();
  const isSafeMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  const expectedScheme = isHttps ? 'https:' : 'http:';

  let expectedHost = '';
  const rawHost = String(req.headers.host || '').trim();
  if (rawHost) {
    try {
      expectedHost = new URL(`${expectedScheme}//${rawHost}`).host.toLowerCase();
    } catch {
      return 'Richiesta rifiutata: intestazione Host non valida.';
    }
  }

  const matchesExpectedOrigin = (candidateUrlStr) => {
    if (!expectedHost) return false;
    try {
      const parsed = new URL(candidateUrlStr);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      if (isHttps && parsed.protocol !== 'https:') return false;
      return parsed.host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  };

  const originHdr = req.headers.origin;
  if (typeof originHdr === 'string' && originHdr.trim() !== '') {
    if (!isSafeMethod || pathname.startsWith('/api/')) {
      if (!matchesExpectedOrigin(originHdr.trim())) {
        return 'Richiesta rifiutata: origine (Origin) non autorizzata.';
      }
    }
  }

  if (!isSafeMethod) {
    const secFetchSite = req.headers['sec-fetch-site'];
    if (typeof secFetchSite === 'string' && secFetchSite.trim().toLowerCase() === 'cross-site') {
      return 'Richiesta cross-site non consentita.';
    }

    const refererHdr = req.headers.referer;
    if (
      (typeof originHdr !== 'string' || originHdr.trim() === '') &&
      typeof refererHdr === 'string' &&
      refererHdr.trim() !== ''
    ) {
      if (!matchesExpectedOrigin(refererHdr.trim())) {
        return 'Richiesta rifiutata: provenienza (Referer) non autorizzata.';
      }
    }
  }

  return null;
}

const MAX_JSON_BODY_BYTES = 512 * 1024; // 512 KB per API ordinarie
const MAX_ARCHIVE_BODY_BYTES = 25 * 1024 * 1024; // 25 MB per backup/ripristino e PDF custom
const HARD_DRAIN_LIMIT_BYTES = MAX_ARCHIVE_BODY_BYTES + 1024 * 1024;
const MAX_URL_LENGTH = 8192;
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

class HttpRequestError extends Error {
  constructor(statusCode, message, { closeConnection = false } = {}) {
    super(message);
    this.name = 'HttpRequestError';
    this.statusCode = statusCode;
    this.closeConnection = closeConnection;
  }
}

function safeJsonParse(rawText) {
  return JSON.parse(rawText, (key, value) => (FORBIDDEN_JSON_KEYS.has(key) ? undefined : value));
}

function applyServerTimeouts(srv) {
  srv.headersTimeout = 15_000;
  srv.requestTimeout = 30_000;
  srv.keepAliveTimeout = 5_000;
  // M8: gestione esplicita di clientError (richieste HTTP malformate su socket TCP) con 400 e chiusura pulita
  srv.on('clientError', (err, socket) => {
    if (err?.code === 'ECONNRESET' || !socket || !socket.writable) {
      try {
        socket?.destroy();
      } catch {}
      return;
    }
    try {
      socket.end(
        'HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\nContent-Length: 21\r\n\r\nRichiesta non valida.'
      );
    } catch {
      try {
        socket.destroy();
      } catch {}
    }
  });
  return srv;
}

function isJsonContentType(req) {
  const raw = req.headers['content-type'];
  if (typeof raw !== 'string' || !raw.trim()) return false;
  const mediaType = raw.split(';')[0].trim().toLowerCase();
  return mediaType === 'application/json';
}

/**
 * Protezione Content-Type (S4): le richieste mutanti verso /api/* devono usare Content-Type application/json
 * quando specificano un Content-Type o trasportano un corpo, bloccando invii da <form> HTML o text/plain (415).
 */
function checkApiContentTypeError(req, pathname) {
  if (!pathname.startsWith('/api/')) return null;
  if (pathname === '/api/audit' || pathname.startsWith('/api/audit/')) return null;
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null;

  const ct = req.headers['content-type'];
  if (ct !== undefined && !isJsonContentType(req)) {
    return 'Tipo di contenuto non supportato: è richiesto Content-Type application/json.';
  }

  const cl = req.headers['content-length'];
  const hasDeclaredBody =
    (typeof cl === 'string' && cl.trim() !== '' && Number(cl) > 0) ||
    req.headers['transfer-encoding'] !== undefined;
  if (hasDeclaredBody && !isJsonContentType(req)) {
    return 'Tipo di contenuto non supportato: per inviare un payload è richiesto Content-Type application/json.';
  }

  return null;
}

function drainBeforeReject(req, err, reject) {
  let drained = 0;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    reject(err);
  };
  req.on('data', (chunk) => {
    drained += chunk.length;
    if (drained > HARD_DRAIN_LIMIT_BYTES) {
      finish();
      try {
        req.destroy();
      } catch {}
    }
  });
  req.once('end', finish);
  req.once('close', finish);
  req.once('error', finish);
  req.resume();
}

function readBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const clHdr = req.headers['content-length'];
    if (typeof clHdr === 'string' && clHdr.trim() !== '') {
      const declared = Number(clHdr);
      if (!Number.isInteger(declared) || declared < 0) {
        drainBeforeReject(
          req,
          new HttpRequestError(400, 'Intestazione Content-Length non valida.', { closeConnection: true }),
          reject
        );
        return;
      }
      if (declared > maxBytes) {
        if (declared > HARD_DRAIN_LIMIT_BYTES) {
          reject(new HttpRequestError(400, 'Corpo della richiesta troppo grande.', { closeConnection: true }));
          return;
        }
        drainBeforeReject(req, new HttpRequestError(400, 'Corpo della richiesta troppo grande.'), reject);
        return;
      }
    }

    const chunks = [];
    let total = 0;
    let settled = false;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (tooLarge) {
        if (total > HARD_DRAIN_LIMIT_BYTES) {
          settled = true;
          reject(new HttpRequestError(400, 'Corpo della richiesta troppo grande.', { closeConnection: true }));
          try {
            req.destroy();
          } catch {}
        }
        return;
      }
      if (total > maxBytes) {
        tooLarge = true;
        chunks.length = 0; // rilascia subito il buffer parziale senza accumulare in RAM
        if (total > HARD_DRAIN_LIMIT_BYTES) {
          settled = true;
          reject(new HttpRequestError(400, 'Corpo della richiesta troppo grande.', { closeConnection: true }));
          try {
            req.destroy();
          } catch {}
        }
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (tooLarge) {
        reject(new HttpRequestError(400, 'Corpo della richiesta troppo grande.'));
        return;
      }
      if (total > 0 && !isJsonContentType(req)) {
        reject(
          new HttpRequestError(
            415,
            'Tipo di contenuto non supportato: per inviare un payload è richiesto Content-Type application/json.'
          )
        );
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

async function readJsonObject(req, { optional = false, maxBytes = MAX_JSON_BODY_BYTES } = {}) {
  if (!optional && !isJsonContentType(req)) {
    throw new HttpRequestError(
      415,
      'Tipo di contenuto non supportato: è richiesto Content-Type application/json.'
    );
  }
  const raw = await readBody(req, maxBytes);
  const trimmed = raw.trim();
  if (!trimmed) {
    if (optional) return {};
    throw new HttpRequestError(400, 'Corpo JSON mancante nella richiesta.');
  }
  let parsed;
  try {
    parsed = safeJsonParse(trimmed);
  } catch {
    throw new HttpRequestError(400, 'Payload JSON malformato o non valido.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpRequestError(400, 'Formato JSON non valido: atteso un oggetto JSON.');
  }
  return parsed;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sanitizeOperatoreName(raw) {
  const cleaned = String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
    .trim();
  if (cleaned.length > 120) {
    throw new HttpRequestError(400, 'Nome operatore troppo lungo (massimo 120 caratteri).');
  }
  return cleaned;
}

function normalizeFormatoCarta(rawVal, fallback = 'a3') {
  if (rawVal === undefined || rawVal === null || rawVal === '') {
    return fallback;
  }
  const clean = String(rawVal).trim().toLowerCase();
  if (clean !== 'a3' && clean !== 'a4') {
    throw new HttpRequestError(400, "Formato carta non valido: sono ammessi solo 'a3' oppure 'a4'.");
  }
  return clean;
}

function parseBoundedNumber(rawVal, label, { min, max, integer = false }) {
  if (rawVal === null || rawVal === undefined || String(rawVal).trim() === '') {
    throw new HttpRequestError(400, `Parametro "${label}" mancante o vuoto.`);
  }
  const num = Number(rawVal);
  if (!Number.isFinite(num) || (integer && !Number.isInteger(num)) || num < min || num > max) {
    throw new HttpRequestError(
      400,
      `Parametro "${label}" non valido (atteso ${integer ? 'intero' : 'numero'} tra ${min} e ${max}).`
    );
  }
  return num;
}

function parseOptionalSogliaGiorni(searchParams) {
  if (!searchParams.has('sogliaGiorni')) return undefined;
  const raw = searchParams.get('sogliaGiorni');
  if (raw === null || raw.trim() === '') return undefined;
  return parseBoundedNumber(raw, 'sogliaGiorni', { min: 1, max: 3650, integer: true });
}

function findDisallowedObjectKeys(obj, allowedSet) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
  return Object.keys(obj).filter((k) => !allowedSet.has(k));
}

/**
 * Valida rigorosamente il nome di un file di backup dentro dataDir/backup/ (S6),
 * bloccando path traversal ("..", "/", "\\"), byte di controllo, estensioni non-.json e symlink esterni.
 */
function resolveSafeBackupFile(dataDir, rawName) {
  if (typeof rawName !== 'string') {
    throw new HttpRequestError(400, 'Nome file di backup non valido.');
  }
  const name = rawName.trim();
  if (
    !name ||
    name.length > 180 ||
    name === '.' ||
    name === '..' ||
    name.includes('..') ||
    name.includes('/') ||
    name.includes('\\') ||
    /[\u0000-\u001F\u007F]/.test(name) ||
    path.basename(name) !== name ||
    !name.toLowerCase().endsWith('.json')
  ) {
    throw new HttpRequestError(400, 'Nome file di backup non valido.');
  }

  const backupDir = path.resolve(dataDir, 'backup');
  const fullPath = path.resolve(backupDir, name);
  if (!fullPath.startsWith(backupDir + path.sep)) {
    throw new HttpRequestError(400, 'Percorso file di backup non consentito.');
  }
  if (!fs.existsSync(fullPath)) {
    return { safeName: name, fullPath: null };
  }
  const lst = fs.lstatSync(fullPath);
  if (!lst.isFile() || lst.isSymbolicLink()) {
    throw new HttpRequestError(400, 'File di backup non valido.');
  }
  const realBackupDir = fs.realpathSync(backupDir);
  const realFull = fs.realpathSync(fullPath);
  if (!realFull.startsWith(realBackupDir + path.sep)) {
    throw new HttpRequestError(400, 'Percorso file di backup non consentito.');
  }
  return { safeName: name, fullPath: realFull };
}

/**
 * Risolve in modo sicuro un file statico dentro PUBLIC_DIR (S6):
 * rifiuta percent-encoding malformati o byte nulli con 400, blocca traversal/dotfiles/symlink con null (404).
 */
function resolveSafePublicFile(rawPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    throw new HttpRequestError(400, 'Percorso URL non valido.');
  }
  if (decoded.includes('\u0000')) {
    throw new HttpRequestError(400, 'Percorso URL non valido.');
  }
  if (decoded.includes('\\')) {
    return null;
  }
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  if (!rel) return null;
  const segments = rel.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..' || s.startsWith('.'))) {
    return null;
  }

  const publicRoot = path.resolve(PUBLIC_DIR);
  const candidate = path.resolve(publicRoot, rel);
  if (!candidate.startsWith(publicRoot + path.sep)) {
    return null;
  }
  if (!fs.existsSync(candidate)) {
    return null;
  }
  const lst = fs.lstatSync(candidate);
  if (!lst.isFile() || lst.isSymbolicLink()) {
    return null;
  }
  const realPublic = fs.realpathSync(publicRoot);
  const realCandidate = fs.realpathSync(candidate);
  if (!realCandidate.startsWith(realPublic + path.sep)) {
    return null;
  }
  return realCandidate;
}

function extractOperatore(req, payload = {}, urlObj = null) {
  const fromBody = sanitizeOperatoreName(payload?.operatore ?? payload?._operatore ?? '');
  if (fromBody) return fromBody;
  const hdr = req.headers['x-operatore'];
  if (typeof hdr === 'string' && hdr.trim()) {
    let decoded = hdr.trim();
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // mantiene il testo grezzo se non è percent-encoded
    }
    const cleanHdr = sanitizeOperatoreName(decoded);
    if (cleanHdr) return cleanHdr;
  }
  if (urlObj && urlObj.searchParams && urlObj.searchParams.has('operatore')) {
    const cleanQ = sanitizeOperatoreName(urlObj.searchParams.get('operatore') || '');
    if (cleanQ) return cleanQ;
  }
  return '';
}

function isGenericOrInvalidUnauthOperatore(name) {
  const norm = String(name ?? '').trim();
  return !norm || norm.length < 2 || /^operatore$/i.test(norm);
}

const WIZARD_STATE_FILE = '.wizard_state.json';
const requestAuditContext = new AsyncLocalStorage();

function loadWizardStateSync(dataDir) {
  const p = path.join(dataDir, WIZARD_STATE_FILE);
  if (!fs.existsSync(p)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function registerOperatoreInList(state, operatore) {
  if (!operatore) return;
  if (!Array.isArray(state.operatori)) state.operatori = [];
  if (!state.operatori.some((o) => o.toLowerCase() === operatore.toLowerCase())) {
    state.operatori.push(operatore);
  }
}

function isLoopbackAddress(addr) {
  if (typeof addr !== 'string') return false;
  const clean = addr.trim().toLowerCase();
  if (clean === '::1') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)) return true;
  if (/^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)) return true;
  return false;
}

export function createAppServer({
  dataDir = DEFAULT_DATA_DIR,
  isHttps = false,
  insecureHttpLan = false,
  demo = undefined,
  storeSaver = saveStore,
  configSaver = saveConfig,
  usersSaver = saveUsers,
  auditAppender = appendAuditEvent,
  auditRetryMs = 2000,
  forzaturaClockFn = () => Date.now(),
  forzaturaBackoffMs = undefined,
  authClockFn = () => Date.now(),
  loginAuditThrottleMs = 30_000,
  staticStreamFactory = (filePath) => fs.createReadStream(filePath),
  nowFn = () => new Date(),
} = {}) {
  let shuttingDownApp = false;
  const currentLocalTodayYmd = () => formatLocalDateYmd(nowFn());
  let appConfig = loadConfigSync(dataDir);
  let users = loadUsersSync(dataDir);
  let apiTokens = loadApiTokensSync(dataDir);
  let forzaturaUnlockRecord = loadForzaturaConfigSync(dataDir);
  let wizardState = loadWizardStateSync(dataDir);
  const authSessions = createAuthSessionManager({
    isHttps,
    clockFn: authClockFn,
    defaultIdleMinutes: appConfig.rete?.sessioneInattivitaMinuti || 30,
  });
  const forzaturaLimiter = createForzaturaRateLimiter({
    clockFn: forzaturaClockFn,
    ...(Array.isArray(forzaturaBackoffMs) ? { backoffScheduleMs: forzaturaBackoffMs } : {}),
  });
  const dualConsensus = createDualConsensusManager({ clockFn: forzaturaClockFn });

  const initialLoad = loadStoreWithMeta(dataDir, { demo });
  let state = initialLoad.readOnlyCorrupt
    ? initialLoad.state
    : migrateStateObject(initialLoad.state, appConfig);
  if (!initialLoad.readOnlyCorrupt) {
    ensureVolumesAndRowLinks(state, appConfig);
  }
  ensureAuditChainSealedSync(dataDir, initialLoad.readOnlyCorrupt ? null : state);
  let systemAlert = initialLoad.systemAlert;
  if (systemAlert?.code === 'CORRUPT_RESTORED' && !initialLoad.readOnlyCorrupt) {
    // M3b: persiste lo stato normalizzato/migrato su disco e traccia in audit il ripristino automatico d'avvio
    try {
      atomicWriteTextSync(
        path.join(dataDir, 'archivio_clam.json'),
        JSON.stringify(state, null, 2) + '\n'
      );
    } catch {}
    const cdmRowsAfter = state.cdmRows.length;
    const csmRowsAfter = state.csmRows.length;
    const rowsAfter = cdmRowsAfter + csmRowsAfter;
    systemAlert = {
      ...systemAlert,
      rowsAfter,
      cdmRowsAfter,
      csmRowsAfter,
    };
    try {
      appendAuditEventSync(dataDir, {
        utente: 'Sistema',
        azione: 'RIPRISTINO_AUTOMATICO_AVVIO',
        motivo: `Ripristino automatico all'avvio da archivio_clam.json danneggiato usando "${systemAlert.restoredFrom}"`,
        dettagli: {
          backupFile: systemAlert.restoredFrom,
          corruptedSavedAs: systemAlert.corruptedSavedAs,
          rowsBefore: systemAlert.rowsBefore,
          rowsAfter,
          cdmRowsBefore: systemAlert.cdmRowsBefore,
          csmRowsBefore: systemAlert.csmRowsBefore,
          cdmRowsAfter,
          csmRowsAfter,
          estimatedRowsLost: systemAlert.estimatedRowsLost,
          estimatedHoursLost: systemAlert.estimatedHoursLost,
          restoredRowDigests: buildStateRowDigestMap(state),
        },
      });
    } catch (autoAuditErr) {
      console.error('[ERRORE AUDIT RIPRISTINO AUTOMATICO]', autoAuditErr);
    }
  }
  let readOnlyCorrupt = initialLoad.readOnlyCorrupt;
  let activePort = null;
  let activeHost = '127.0.0.1';
  let lastIntegrityReport = null;

  const startupChainPromise = verifyAuditChain(dataDir)
    .then((chain) => {
      if (!chain.ok && !systemAlert) {
        systemAlert = {
          level: 'error',
          code: chain.truncated ? 'AUDIT_TRUNCATED' : 'AUDIT_CHAIN_BROKEN',
          message: chain.errors[0] || 'Rilevata anomalia o troncamento nella catena crittografica di data/audit.log.',
        };
      }
      return chain;
    })
    .catch(() => null);

  // A3: Coda di retry in memoria per eventi audit post-commit non scritti + segnalazione systemAlert
  const pendingAuditQueue = [];
  let auditFlushInFlight = false;
  let auditRetryTimer = null;

  const scheduleAuditRetry = () => {
    if (auditRetryTimer || pendingAuditQueue.length === 0) return;
    auditRetryTimer = setTimeout(() => {
      auditRetryTimer = null;
      flushPendingAuditQueue().catch(() => {});
    }, auditRetryMs);
    if (typeof auditRetryTimer.unref === 'function') {
      auditRetryTimer.unref();
    }
  };

  const flushPendingAuditQueue = async () => {
    if (auditFlushInFlight) return;
    auditFlushInFlight = true;
    try {
      while (pendingAuditQueue.length > 0) {
        const nextEv = pendingAuditQueue[0];
        try {
          await auditAppender(dataDir, nextEv);
          pendingAuditQueue.shift();
        } catch (auditErr) {
          console.error('[ERRORE SCRITTURA AUDIT] Evento audit non scritto su disco:', auditErr);
          systemAlert = {
            level: 'error',
            code: 'AUDIT_WRITE_FAILED',
            message: `Evento audit non scritto su disco (${pendingAuditQueue.length} evento/i in coda di retry). Verifica lo spazio disponibile e i permessi della cartella dati.`,
            pendingCount: pendingAuditQueue.length,
            timestamp: new Date().toISOString(),
          };
          scheduleAuditRetry();
          return;
        }
      }
      if (systemAlert?.code === 'AUDIT_WRITE_FAILED') {
        systemAlert = null;
      }
    } finally {
      auditFlushInFlight = false;
    }
  };

  const recordAuditEvents = async (events) => {
    const list = Array.isArray(events) ? events : [events];
    const ctx = requestAuditContext.getStore();
    const defaultVerified = ctx ? Boolean(ctx.isVerified()) : false;
    for (const ev of list) {
      if (!ev) continue;
      pendingAuditQueue.push({
        ...ev,
        operatoreVerificato:
          ev.operatoreVerificato !== undefined ? Boolean(ev.operatoreVerificato) : defaultVerified,
        timestamp: ev.timestamp || new Date().toISOString(),
      });
    }
    if (pendingAuditQueue.length > 0) {
      await flushPendingAuditQueue();
    }
  };

  const stopBackgroundTimers = () => {
    if (auditRetryTimer) {
      clearTimeout(auditRetryTimer);
      auditRetryTimer = null;
    }
  };

  /**
   * Helper transazionale unico (A3) eseguito dentro withStoreLock:
   * 1) Clona state / appConfig / users richiesti;
   * 2) Applica la mutazione sui cloni (nessuna modifica allo stato vivo in RAM in caso di abort o errore I/O);
   * 3) Salva su disco i cloni modificati (ripristinando il file precedente in caso di scrittura multi-file fallita a metà);
   * 4) SOLO se il salvataggio riesce aggiorna i riferimenti in memoria ed esegue afterCommit;
   * 5) Scrive in ordine cronologico gli eventi audit accodati (inclusi eventuali eventi di forzatura).
   */
  const commitMutation = (
    { touchState = true, touchConfig = false, touchUsers = false } = {},
    mutatorFn
  ) =>
    withStoreLock(dataDir, async () => {
      const draftState = touchState ? structuredClone(state) : state;
      const draftConfig = touchConfig ? structuredClone(appConfig) : appConfig;
      const draftUsers = touchUsers ? structuredClone(users) : users;
      const queuedAuditEvents = [];
      let shouldSaveState = touchState;
      let shouldSaveConfig = touchConfig;
      let shouldSaveUsers = touchUsers;

      const queueAudit = (...evts) => {
        for (const ev of evts) {
          if (ev) queuedAuditEvents.push(ev);
        }
      };
      const skipSave = ({ state: skState = false, config: skCfg = false, users: skUsr = false } = {}) => {
        if (skState) shouldSaveState = false;
        if (skCfg) shouldSaveConfig = false;
        if (skUsr) shouldSaveUsers = false;
      };
      const abort = (responseValue) => ({ aborted: true, response: responseValue });

      const outcome = await mutatorFn({
        draftState,
        draftConfig,
        draftUsers,
        queueAudit,
        skipSave,
        abort,
      });

      if (outcome && outcome.aborted) {
        return outcome.response;
      }

      const dbFile = path.join(dataDir, 'archivio_clam.json');
      const prevDbRaw =
        shouldSaveState && shouldSaveConfig && fs.existsSync(dbFile)
          ? await fs.promises.readFile(dbFile, 'utf8')
          : null;

      let persistedConfig = draftConfig;
      let dailySnapshotCreated = false;
      if (shouldSaveState) {
        const bkCfg = draftConfig?.backup || appConfig?.backup || {};
        await storeSaver(draftState, dataDir, {
          maxBackups: bkCfg.maxGiornalieri ?? 30,
          intradayIntervalMinutes: bkCfg.intervalloIntradayMinuti ?? 10,
          maxIntradayBackups: bkCfg.maxIntraday ?? 48,
          maxPreBackups: bkCfg.maxPreOperazione ?? 20,
          onDailySnapshotCreated: () => {
            dailySnapshotCreated = true;
          },
        });
      }
      if (shouldSaveConfig) {
        try {
          persistedConfig = await configSaver(draftConfig, dataDir);
        } catch (cfgErr) {
          if (shouldSaveState && prevDbRaw !== null) {
            try {
              await fs.promises.writeFile(dbFile, prevDbRaw, 'utf8');
            } catch {}
          }
          throw cfgErr;
        }
      }
      if (shouldSaveUsers) {
        await usersSaver(draftUsers, dataDir);
      }

      if (shouldSaveState) state = draftState;
      if (shouldSaveConfig) appConfig = persistedConfig;
      if (shouldSaveUsers) users = draftUsers;

      if (typeof outcome?.afterCommit === 'function') {
        outcome.afterCommit({ state, appConfig, users });
      }

      if (queuedAuditEvents.length > 0) {
        await recordAuditEvents(queuedAuditEvents);
      }

      const extDir = String(appConfig?.backup?.cartellaEsterna || '').trim();
      const shouldSyncExternalDaily =
        Boolean(extDir) &&
        (dailySnapshotCreated ||
          (shouldSaveState && !hasSuccessfulExternalBackupTodaySync(dataDir, extDir)));
      if (shouldSyncExternalDaily) {
        try {
          await performVerifiedExternalBackup(dataDir, extDir);
          if (systemAlert?.code === 'EXTERNAL_BACKUP_FAILED') {
            systemAlert = null;
          }
        } catch (extErr) {
          console.error('[ERRORE COPIA BACKUP ESTERNA]', extErr);
          systemAlert = {
            level: 'warning',
            code: 'EXTERNAL_BACKUP_FAILED',
            message: `Copia di backup esterna fallita verso "${extDir}": ${extErr.message}. I dati locali sono salvati regolarmente; verifica la disponibilità del percorso esterno.`,
            externalDir: extDir,
            timestamp: new Date().toISOString(),
          };
        }
      }

      if (typeof outcome?.respond === 'function') {
        return outcome.respond({ state, appConfig, users });
      }
      return outcome;
    });

  const isAuthEnabled = () =>
    Boolean(appConfig.rete?.abilitaLan || appConfig.rete?.richiediAutenticazione);

  const parseIfMatchHeaderVersion = (headerVal) => {
    if (headerVal === undefined || headerVal === null) return undefined;
    const raw = String(headerVal).trim();
    if (!raw) return undefined;
    const stripped = raw.replace(/^W\//i, '').trim().replace(/^"(.*)"$/, '$1').trim();
    return stripped ? stripped : undefined;
  };

  const extractExpectedRowVersion = (req, payload, urlObj, rowId = null, { allowScalar = true } = {}) => {
    if (
      rowId &&
      payload?.expectedVersions &&
      typeof payload.expectedVersions === 'object' &&
      !Array.isArray(payload.expectedVersions) &&
      payload.expectedVersions[rowId] !== undefined &&
      payload.expectedVersions[rowId] !== null &&
      String(payload.expectedVersions[rowId]).trim() !== ''
    ) {
      return payload.expectedVersions[rowId];
    }
    if (!allowScalar) return undefined;
    if (
      payload &&
      payload.expectedVersion !== undefined &&
      payload.expectedVersion !== null &&
      String(payload.expectedVersion).trim() !== ''
    ) {
      return payload.expectedVersion;
    }
    const ifMatch = parseIfMatchHeaderVersion(req.headers['if-match']);
    if (ifMatch !== undefined) return ifMatch;
    if (urlObj && urlObj.searchParams.has('expectedVersion')) {
      const qv = urlObj.searchParams.get('expectedVersion').trim();
      if (qv !== '') return qv;
    }
    return undefined;
  };

  const verifyMandatoryRowVersion = (req, res, payload, row, urlObj, { allowScalar = true } = {}) => {
    const actualVersion = row.rowVersion || 1;
    const rawExpected = extractExpectedRowVersion(req, payload, urlObj, row.id, { allowScalar });
    if (rawExpected === undefined) {
      sendJson(res, 428, {
        ok: false,
        code: 'VERSIONE_RICHIESTA',
        currentVersion: actualVersion,
        error: `Versione riga obbligatoria (expectedVersion o header If-Match) per operare sulla partita ${row.partita}.`,
      });
      return false;
    }
    const parsed = Number(rawExpected);
    if (!Number.isInteger(parsed) || parsed !== actualVersion) {
      sendJson(res, 409, {
        ok: false,
        code: 'CONFLITTO_VERSIONE',
        currentVersion: actualVersion,
        error: `Conflitto di modifica: la riga ${row.partita} è stata appena aggiornata da un altro operatore (versione attuale ${actualVersion}). L’elenco verrà ricaricato.`,
      });
      return false;
    }
    return true;
  };

  const getAuthenticatedUser = (req) =>
    isAuthEnabled() ? authSessions.getSessionUser(req, users, apiTokens) : null;

  const isFirstRunWizardNeeded = () =>
    Boolean(!isAuthEnabled() && users.length === 0 && !forzaturaUnlockRecord && !wizardState?.completedAt);

  const resolveOperatore = (req, payload = {}, urlObj = null) => {
    const authUser = getAuthenticatedUser(req);
    if (authUser) return authUser.nomeCompleto || authUser.username;
    return extractOperatore(req, payload, urlObj);
  };

  /**
   * M6: Nelle operazioni di scrittura con autenticazione disattivata rifiuta un nome operatore vuoto
   * o generico ("Operatore") rispondendo 422 OPERATORE_OBBLIGATORIO.
   */
  const requireValidOperatoreForWrite = (req, res, payload = {}, urlObj = null) => {
    const authUser = getAuthenticatedUser(req);
    if (authUser) {
      return { ok: true, operatore: authUser.nomeCompleto || authUser.username, verified: true };
    }
    if (isAuthEnabled()) {
      return {
        ok: true,
        operatore: extractOperatore(req, payload, urlObj) || 'Amministratore',
        verified: false,
      };
    }
    const rawOp = extractOperatore(req, payload, urlObj).trim();
    if (isGenericOrInvalidUnauthOperatore(rawOp)) {
      sendJson(res, 422, {
        ok: false,
        code: 'OPERATORE_OBBLIGATORIO',
        error:
          'Con autenticazione disattivata è obbligatorio indicare il nome e cognome reale dell’operatore (almeno 2 caratteri; un valore vuoto o generico "Operatore" non è consentito).',
      });
      return { ok: false, operatore: '', verified: false };
    }
    return { ok: true, operatore: rawOp, verified: false };
  };

  const requireAccess = (req, res, action = 'read', { allowPendingPasswordChange = false } = {}) => {
    if (!isAuthEnabled()) {
      return { ok: true, user: null };
    }
    if (users.length === 0) {
      sendJson(res, 401, {
        ok: false,
        code: 'BOOTSTRAP_REQUIRED',
        error: 'Autenticazione attiva: crea il primo utente Amministratore per iniziare.',
      });
      return { ok: false, user: null };
    }
    const user = authSessions.getSessionUser(req, users, apiTokens);
    if (!user) {
      sendJson(res, 401, {
        ok: false,
        code: 'AUTH_REQUIRED',
        error: 'Accesso richiesto: effettua il login con le tue credenziali.',
      });
      return { ok: false, user: null };
    }
    if (user.mustChangePassword && !allowPendingPasswordChange) {
      sendJson(res, 403, {
        ok: false,
        code: 'CAMBIO_PASSWORD_OBBLIGATORIO',
        error:
          'Cambio password obbligatorio: la password è stata reimpostata da un Amministratore. Imposta una nuova password personale prima di proseguire.',
      });
      return { ok: false, user };
    }
    if (!canRolePerform(user.ruolo, action)) {
      sendJson(res, 403, {
        ok: false,
        code: 'FORBIDDEN',
        error: `Operazione non consentita per il ruolo "${ROLE_LABELS_IT[user.ruolo] || user.ruolo}".`,
      });
      return { ok: false, user };
    }
    return { ok: true, user };
  };

  const isNonAdminViewer = (req) => {
    if (!isAuthEnabled()) return false;
    const u = getAuthenticatedUser(req);
    return !u || u.ruolo !== 'admin';
  };

  const sanitizeConfigForClient = (cfg, req) => {
    if (!cfg || !isNonAdminViewer(req)) return cfg;
    const cloned = structuredClone(cfg);
    if (cloned.rete?.https) {
      cloned.rete.https.certPath = cloned.rete.https.certPath ? '[Mascherato]' : '';
      cloned.rete.https.keyPath = cloned.rete.https.keyPath ? '[Mascherato]' : '';
    }
    if (cloned.backup) {
      cloned.backup.cartellaEsterna = cloned.backup.cartellaEsterna ? '[Mascherato]' : '';
    }
    return cloned;
  };

  const buildSessionCookie = (token, maxAgeSeconds) => {
    const cookieName = isHttps ? HTTPS_SESSION_COOKIE_NAME : HTTP_SESSION_COOKIE_NAME;
    const parts = [
      `${cookieName}=${token}`,
      'HttpOnly',
      'SameSite=Strict',
      'Path=/',
      `Max-Age=${maxAgeSeconds}`,
    ];
    if (isHttps) parts.push('Secure');
    return parts.join('; ');
  };

  const getQuadraturaSnapshot = (customSoglia) => {
    const soglia =
      customSoglia !== undefined
        ? Number(customSoglia)
        : (state.settings?.quadratura?.sogliaGiorniGiacenza ?? 5);
    return computeQuadratura(state.cdmRows, state.csmRows, {
      sogliaGiorni: soglia,
      todayYmd: currentLocalTodayYmd(),
    });
  };

  // B3: Riepilogo leggero di quadratura per risposte di mutazione (evita la serializzazione di 50.000+ voci su ogni POST/PUT/DELETE)
  const buildQuadraturaMutationSummary = (targetPartita = '') => {
    const quad = getQuadraturaSnapshot();
    const clean = String(targetPartita ?? '').trim();
    const norm = clean && clean !== '-' && clean !== '—' ? clean.toLowerCase() : '';
    const affectedPartita = norm
      ? quad.partite.find((p) => String(p.partita || '').trim().toLowerCase() === norm) || null
      : null;
    return {
      riepilogo: quad.riepilogo,
      affectedPartita,
    };
  };

  const ensureWritableOr409 = (res) => {
    if (readOnlyCorrupt) {
      sendJson(res, 409, {
        code: systemAlert?.code || 'READ_ONLY_CORRUPT',
        error:
          systemAlert?.code === 'MISSING_ARCHIVE_WITH_HISTORY'
            ? systemAlert.message
            : 'Archivio danneggiato senza backup valido disponibile: scrittura automatica bloccata per non sovrascrivere il file danneggiato. Ripristina un backup JSON.',
      });
      return false;
    }
    return true;
  };

  const hasPrintedRowForzaturaAttempt = (payload, { includeGenericMotivo = false } = {}) =>
    Boolean(
      payload?._forzaStampata ||
        payload?._passwordForzatura !== undefined ||
        payload?._motivoForzaturaStampata !== undefined ||
        payload?._dualApprovalId !== undefined ||
        (includeGenericMotivo && payload?.motivo !== undefined)
    );

  const authorizeForzaturaOperation = async ({
    req,
    res,
    payload = {},
    rawMotivo = '',
    requireMotivo = true,
    allowPayloadPasswordField = true,
    scopeKey = 'forzatura',
    registro = null,
    idRiga = null,
    partita = null,
  }) => {
    const clientIp = req.socket?.remoteAddress || 'unknown';
    const authActive = isAuthEnabled();
    const authUser = getAuthenticatedUser(req);
    const operatore = resolveOperatore(req, payload) || 'Non identificato';
    const rlKeys = [
      `ip:${clientIp}`,
      authUser ? `user:${authUser.username}` : `op:${operatore.toLowerCase()}`,
    ];

    const rl = forzaturaLimiter.checkKeys(rlKeys);
    if (rl.blocked) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      await recordAuditEvents({
        utente: operatore,
        azione: 'FORZATURA_BLOCCATA_RATELIMIT',
        registro,
        idRiga,
        partita,
        motivo: rl.persistent
          ? 'Tentativo di forzatura sotto blocco persistente fino al riavvio'
          : `Tentativo di forzatura durante backoff (${rl.retryAfterSec}s)`,
        dettagli: { ip: clientIp, persistent: rl.persistent, username: authUser?.username || null },
      });
      sendJson(res, 429, {
        ok: false,
        code: rl.persistent ? 'FORZATURA_BLOCCO_PERSISTENTE' : 'FORZATURA_TROPPI_TENTATIVI',
        error: rl.persistent
          ? 'Forzatura bloccata in modo persistente per troppi tentativi errati. È necessario il riavvio del server dopo verifica amministrativa.'
          : `Troppi tentativi di forzatura errati. Riprova tra ${rl.retryAfterSec} secondi.`,
      });
      return { ok: false, responded: true };
    }

    const hdrPwd = req.headers['x-forzatura-password'];
    const rawPwd =
      payload?._passwordForzatura !== undefined
        ? payload._passwordForzatura
        : typeof hdrPwd === 'string' && hdrPwd.length > 0
          ? hdrPwd
          : allowPayloadPasswordField
            ? payload?.password
            : '';
    const candidate = typeof rawPwd === 'string' ? rawPwd : '';

    if (authActive) {
      if (!authUser) {
        sendJson(res, 401, {
          ok: false,
          code: 'AUTH_REQUIRED',
          error: 'Sessione non autenticata: effettua il login.',
        });
        return { ok: false, responded: true };
      }
      const allowedRoles = Array.isArray(appConfig.forzatura?.ruoliAutorizzati)
        ? appConfig.forzatura.ruoliAutorizzati
        : ['admin'];
      if (!allowedRoles.includes(authUser.ruolo)) {
        await recordAuditEvents({
          utente: operatore,
          azione: 'FORZATURA_NEGATA_RUOLO',
          registro,
          idRiga,
          partita,
          motivo: `Ruolo ${authUser.ruolo} non autorizzato alla forzatura`,
          dettagli: { username: authUser.username, ruolo: authUser.ruolo, ip: clientIp },
        });
        sendJson(res, 403, {
          ok: false,
          code: 'RUOLO_NON_AUTORIZZATO_FORZATURA',
          error: `Il ruolo "${ROLE_LABELS_IT[authUser.ruolo] || authUser.ruolo}" non è autorizzato a eseguire forzature.`,
        });
        return { ok: false, responded: true };
      }
      if (!candidate) {
        await recordAuditEvents({
          utente: operatore,
          azione: 'FORZATURA_SENZA_CREDENZIALE',
          registro,
          idRiga,
          partita,
          motivo: 'Tentativo di forzatura privo di riautenticazione utente',
          dettagli: { username: authUser.username, ip: clientIp },
        });
        sendJson(res, 403, {
          ok: false,
          code: 'CREDENZIALE_FORZATURA_RICHIESTA',
          error: 'Riautenticazione obbligatoria: inserisci la tua password utente per autorizzare la forzatura.',
        });
        return { ok: false, responded: true };
      }
      if (!(await verifyUserPasswordConstantTimeAsync(candidate, authUser))) {
        const nextRl = forzaturaLimiter.recordFailure(rlKeys);
        await recordAuditEvents({
          utente: operatore,
          azione: 'FORZATURA_PASSWORD_ERRATA',
          registro,
          idRiga,
          partita,
          motivo: 'Riautenticazione utente fallita durante forzatura',
          dettagli: {
            username: authUser.username,
            ruolo: authUser.ruolo,
            ip: clientIp,
            bloccoAttivato: nextRl.blocked,
            bloccoPersistente: nextRl.persistent,
          },
        });
        sendJson(res, 403, {
          ok: false,
          code: 'PASSWORD_FORZATURA_ERRATA',
          error: 'Password utente di riautenticazione non corretta.',
        });
        return { ok: false, responded: true };
      }
      forzaturaLimiter.recordSuccess(rlKeys);
    } else {
      if (!forzaturaUnlockRecord) {
        await verifyUnlockRecordConstantTimeAsync(candidate || 'forzatura-disabilitata', null);
        await recordAuditEvents({
          utente: operatore,
          azione: 'FORZATURA_NON_CONFIGURATA',
          registro,
          idRiga,
          partita,
          motivo: 'Tentativo di forzatura con credenziale di sblocco non ancora configurata',
          dettagli: { ip: clientIp },
        });
        sendJson(res, 403, {
          ok: false,
          code: 'FORZATURA_NON_CONFIGURATA',
          error:
            'La forzatura è disabilitata: nessuna credenziale amministrativa di sblocco è configurata. Impostala dalla scheda Impostazioni → Sicurezza prima di procedere.',
        });
        return { ok: false, responded: true };
      }
      if (!candidate) {
        await recordAuditEvents({
          utente: operatore,
          azione: 'FORZATURA_SENZA_CREDENZIALE',
          registro,
          idRiga,
          partita,
          motivo: 'Tentativo di forzatura senza credenziale di sblocco',
          dettagli: { ip: clientIp },
        });
        sendJson(res, 403, {
          ok: false,
          code: 'CREDENZIALE_FORZATURA_RICHIESTA',
          error: 'Credenziale amministrativa di sblocco obbligatoria per autorizzare la forzatura.',
        });
        return { ok: false, responded: true };
      }
      if (!(await verifyUnlockRecordConstantTimeAsync(candidate, forzaturaUnlockRecord))) {
        const nextRl = forzaturaLimiter.recordFailure(rlKeys);
        await recordAuditEvents({
          utente: operatore,
          azione: 'FORZATURA_PASSWORD_ERRATA',
          registro,
          idRiga,
          partita,
          motivo: 'Tentativo di forzatura con credenziale di sblocco errata',
          dettagli: {
            ip: clientIp,
            bloccoAttivato: nextRl.blocked,
            bloccoPersistente: nextRl.persistent,
          },
        });
        sendJson(res, 403, {
          ok: false,
          code: 'PASSWORD_FORZATURA_ERRATA',
          error: 'Credenziale amministrativa di sblocco non corretta.',
        });
        return { ok: false, responded: true };
      }
      forzaturaLimiter.recordSuccess(rlKeys);
    }

    let validatedMotivo = '';
    if (requireMotivo) {
      const motVal = validateForzaturaMotivo(rawMotivo);
      if (!motVal.ok) {
        sendJson(res, 422, {
          ok: false,
          code: motVal.code,
          error: motVal.error,
        });
        return { ok: false, responded: true };
      }
      validatedMotivo = motVal.motivo;
    }

    let approvatoreSecondario = null;
    let consumeDualApproval = () => {};
    if (authActive && appConfig.forzatura?.doppioConsenso?.abilitato && requireMotivo) {
      const dualId = String(payload?._dualApprovalId || '').trim();
      const minutiValidita = appConfig.forzatura.doppioConsenso.minutiValidita || 10;
      if (!dualId) {
        const pending = dualConsensus.createOrReuseRequest({
          requestedByUser: authUser,
          scopeKey,
          motivo: validatedMotivo,
          minutiValidita,
        });
        await recordAuditEvents({
          utente: operatore,
          azione: 'FORZATURA_DOPPIO_CONSENSO_RICHIESTO',
          registro,
          idRiga,
          partita,
          motivo: validatedMotivo,
          dettagli: {
            approvalId: pending.approvalId,
            requestedBy: authUser.username,
            expiresInSec: pending.expiresInSec,
          },
        });
        sendJson(res, 403, {
          ok: false,
          code: 'DOPPIO_CONSENSO_RICHIESTO',
          approvalId: pending.approvalId,
          expiresInSec: pending.expiresInSec,
          error: `È attivo il doppio consenso: un secondo Amministratore deve approvare la forzatura (codice ${pending.approvalId}) entro ${minutiValidita} minuti.`,
        });
        return { ok: false, responded: true };
      }
      const verDual = dualConsensus.verifyApprovedToken({
        approvalId: dualId,
        primaryUser: authUser,
        scopeKey,
      });
      if (!verDual.ok) {
        sendJson(res, 403, {
          ok: false,
          code: verDual.code,
          error: verDual.error,
        });
        return { ok: false, responded: true };
      }
      approvatoreSecondario = verDual.approver;
      consumeDualApproval = verDual.consume;
    }

    return {
      ok: true,
      responded: false,
      motivo: validatedMotivo,
      consumeDualApproval,
      identitaForzatura: {
        modalita: authActive ? 'utente_autenticato' : 'credenziale_sblocco_locale',
        userId: authUser?.id || null,
        username: authUser?.username || null,
        nomeCompleto: authUser?.nomeCompleto || null,
        ruolo: authUser?.ruolo || null,
        operatore,
        ip: clientIp,
        approvatoreSecondario,
      },
    };
  };

  // B5: Contesto condiviso per i moduli di rotte per dominio (src/routes/*.mjs)
  const routeCtx = {
    get state() {
      return state;
    },
    get appConfig() {
      return appConfig;
    },
    get users() {
      return users;
    },
    get apiTokens() {
      return apiTokens;
    },
    set apiTokens(val) {
      apiTokens = val;
    },
    get forzaturaUnlockRecord() {
      return forzaturaUnlockRecord;
    },
    set forzaturaUnlockRecord(val) {
      forzaturaUnlockRecord = val;
    },
    get wizardState() {
      return wizardState;
    },
    set wizardState(val) {
      wizardState = val;
    },
    get systemAlert() {
      return systemAlert;
    },
    set systemAlert(val) {
      systemAlert = val;
    },
    get readOnlyCorrupt() {
      return readOnlyCorrupt;
    },
    set readOnlyCorrupt(val) {
      readOnlyCorrupt = val;
    },
    get lastIntegrityReport() {
      return lastIntegrityReport;
    },
    set lastIntegrityReport(val) {
      lastIntegrityReport = val;
    },
    get activePort() {
      return activePort;
    },
    get activeHost() {
      return activeHost;
    },
    dataDir,
    modelliDir: path.resolve(__dirname, '..', 'modelli'),
    isHttps,
    insecureHttpLan,
    demo,
    authClockFn,
    loginAuditThrottleMs,
    WIZARD_STATE_FILE,
    MAX_ARCHIVE_BODY_BYTES,
    startupChainPromise,
    pendingAuditQueue,
    flushPendingAuditQueue,
    authSessions,
    forzaturaLimiter,
    dualConsensus,
    sendJson,
    readJsonObject,
    safeJsonParse,
    resolveSafeBackupFile,
    findDisallowedObjectKeys,
    sanitizeOperatoreName,
    registerOperatoreInList,
    normalizeFormatoCarta,
    parseBoundedNumber,
    parseOptionalSogliaGiorni,
    isLoopbackAddress,
    currentLocalTodayYmd,
    isAuthEnabled,
    isFirstRunWizardNeeded,
    isNonAdminViewer,
    sanitizeConfigForClient,
    getAuthenticatedUser,
    requireAccess,
    resolveOperatore,
    requireValidOperatoreForWrite,
    verifyMandatoryRowVersion,
    hasPrintedRowForzaturaAttempt,
    authorizeForzaturaOperation,
    buildSessionCookie,
    ensureWritableOr409,
    getQuadraturaSnapshot,
    buildQuadraturaMutationSummary,
    commitMutation,
    recordAuditEvents,
  };

  const postGuardDomainHandlers = [
    handleProtectedAuthRoutes,
    handleVolumesRoutes,
    handleSystemRoutes,
    handleCatalogsRoutes,
    handleRowsRoutes,
    handlePrintRoutes,
    handleExportRoutes,
  ];

  const innerRequestHandler = async (req, res) => {
    applySecurityHeaders(res, isHttps);
    if (shuttingDownApp) {
      res.setHeader('Connection', 'close');
      return sendJson(res, 503, {
        ok: false,
        error: 'Arresto ordinato del server in corso: attendi il completamento delle operazioni.',
      });
    }
    try {
      if (typeof req.url !== 'string' || req.url.length > MAX_URL_LENGTH) {
        return sendJson(res, 400, { ok: false, error: 'URL della richiesta troppo lungo o non valido.' });
      }
      const hostName = parseHostHeaderName(req.headers.host);
      if (hostName === null) {
        return sendJson(res, 400, { error: 'Richiesta non valida: intestazione Host non valida.' });
      }
      if (!isAuthEnabled() && !isHostAllowedWithoutAuth(hostName)) {
        return sendJson(res, 421, {
          error:
            'Richiesta rifiutata: nome host non ammesso. In modalità locale apri il programma da http://127.0.0.1 o http://localhost.',
        });
      }

      const urlObj = new URL(req.url, 'http://127.0.0.1');
      const pathname = urlObj.pathname;

      const csrfErr = checkSameOriginError(req, pathname, isHttps);
      if (csrfErr) {
        return sendJson(res, 403, { ok: false, error: csrfErr });
      }

      const contentTypeErr = checkApiContentTypeError(req, pathname);
      if (contentTypeErr) {
        return sendJson(res, 415, { ok: false, error: contentTypeErr });
      }

      // 1) Rotte pubbliche/pre-guard (healthcheck, login/sessione, bootstrap, wizard, token API)
      if (handleHealthRoute(req, res, pathname, routeCtx) !== ROUTE_NOT_MATCHED) {
        return;
      }
      if ((await handlePreGuardAuthRoutes(req, res, urlObj, pathname, routeCtx)) !== ROUTE_NOT_MATCHED) {
        return;
      }

      // 2) Moduli ES puri condivisi tra server e browser
      const sharedMatch = /^\/shared\/([a-zA-Z0-9_.-]+\.mjs)$/.exec(pathname);
      if (sharedMatch && req.method === 'GET') {
        const modName = sharedMatch[1];
        if (!SHARED_MODULES.has(modName)) {
          return sendJson(res, 404, { error: 'Modulo condiviso non trovato' });
        }
        const modPath = path.join(__dirname, modName);
        try {
          const code = await fs.promises.readFile(modPath, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Cache-Control': 'no-cache',
          });
          return res.end(code, 'utf8');
        } catch (modErr) {
          const status = modErr?.code === 'ENOENT' ? 404 : 500;
          return sendJson(res, status, {
            error: status === 404 ? 'Modulo condiviso non trovato' : 'Errore lettura modulo condiviso.',
          });
        }
      }

      // 3) Controllo accesso centralizzato per tutte le API quando l'autenticazione è attiva (3.5 + M7)
      if (pathname.startsWith('/api/')) {
        const allowPendingChange = req.method === 'GET' && pathname === '/api/state';
        if (!requireAccess(req, res, 'read', { allowPendingPasswordChange: allowPendingChange }).ok) return;
      }

      // 4) Moduli di rotte per dominio (auth, volumes, system, catalogs, rows, print, export)
      for (const domainHandler of postGuardDomainHandlers) {
        if ((await domainHandler(req, res, urlObj, pathname, routeCtx)) !== ROUTE_NOT_MATCHED) {
          return;
        }
      }

      // Static files from public/ (solo GET / HEAD) con gestione errori stream e chiusura client (M8)
      if (req.method === 'GET' || req.method === 'HEAD') {
        const filePath = resolveSafePublicFile(pathname);
        if (filePath) {
          const ext = path.extname(filePath).toLowerCase();
          const contentType = MIME_TYPES[ext] || 'application/octet-stream';
          if (req.method === 'HEAD') {
            try {
              await fs.promises.stat(filePath);
              if (ext === '.html') {
                res.setHeader('Content-Security-Policy', PAGE_CONTENT_SECURITY_POLICY);
                res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
              }
              res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache' });
              return res.end();
            } catch (headErr) {
              const status = headErr?.code === 'ENOENT' ? 404 : 500;
              return sendJson(res, status, {
                error: status === 404 ? 'Risorsa non trovata' : 'Errore accesso file statico.',
              });
            }
          }

          return await new Promise((resolve) => {
            let settled = false;
            const finish = () => {
              if (!settled) {
                settled = true;
                resolve();
              }
            };

            let stream;
            try {
              stream = staticStreamFactory(filePath);
            } catch (syncStreamErr) {
              if (!res.headersSent && !res.destroyed) {
                const status = syncStreamErr?.code === 'ENOENT' ? 404 : 500;
                sendJson(res, status, {
                  error: status === 404 ? 'Risorsa non trovata' : 'Errore apertura file statico.',
                });
              }
              finish();
              return;
            }

            let pipingStarted = false;
            const beginPiping = () => {
              if (pipingStarted || settled) return;
              pipingStarted = true;
              if (res.destroyed || res.writableEnded) {
                if (!stream.destroyed) stream.destroy();
                finish();
                return;
              }
              if (!res.headersSent) {
                if (ext === '.html') {
                  res.setHeader('Content-Security-Policy', PAGE_CONTENT_SECURITY_POLICY);
                  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
                }
                res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache' });
              }
              stream.pipe(res);
            };

            stream.once('open', beginPiping);
            stream.once('error', (streamErr) => {
              if (!res.headersSent && !res.destroyed) {
                const status = streamErr?.code === 'ENOENT' ? 404 : 500;
                sendJson(res, status, {
                  error:
                    status === 404
                      ? 'Risorsa non trovata'
                      : 'Errore durante la lettura del file statico.',
                });
              } else if (!res.destroyed) {
                res.destroy();
              }
              finish();
            });
            res.once('close', () => {
              if (!stream.destroyed) stream.destroy();
              finish();
            });
            res.once('finish', finish);
          });
        }
      }

      sendJson(res, 404, { error: 'Risorsa non trovata' });
    } catch (err) {
      if (err instanceof HttpRequestError) {
        if (!res.headersSent) {
          if (err.closeConnection) {
            res.setHeader('Connection', 'close');
          }
          sendJson(res, err.statusCode, { ok: false, error: err.message });
        }
        return;
      }
      console.error('Errore server:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Errore interno del server.' });
      }
    }
  };

  const requestHandler = (req, res) =>
    requestAuditContext.run(
      { isVerified: () => Boolean(isAuthEnabled() && getAuthenticatedUser(req)) },
      () => innerRequestHandler(req, res)
    );

  return {
    requestHandler,
    server: applyServerTimeouts(http.createServer(requestHandler)),
    setActivePort(p, h = '127.0.0.1') {
      activePort = p;
      activeHost = h;
    },
    getState() {
      return state;
    },
    getConfig() {
      return appConfig;
    },
    beginShutdown() {
      shuttingDownApp = true;
    },
    async drainWritesAndAudit(timeoutMs = 5000) {
      await waitForStoreIdle(dataDir, timeoutMs);
      try {
        await flushPendingAuditQueue();
      } catch {}
      await waitForAuditIdle(dataDir, timeoutMs);
    },
    runShutdownExternalBackupSync() {
      const extDir = String(appConfig?.backup?.cartellaEsterna || '').trim();
      if (!extDir) return;
      try {
        performVerifiedExternalBackupSync(dataDir, extDir);
      } catch (extErr) {
        console.error('[ERRORE COPIA BACKUP ESTERNA ALLA CHIUSURA]', extErr.message);
      }
    },
    stopBackgroundTimers,
  };
}

function isPidAlive(pid) {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 0) return false;
  try {
    process.kill(numPid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Acquisisce un lock esclusivo atomico su `data/.instance.lock` (A1) per impedire che due istanze
 * lavorino contemporaneamente sulla stessa cartella dati sovrascrivendo lo stato su disco.
 */
async function acquireInstanceLock(dataDir, { errFile, portFile, fallbackPort = DEFAULT_PORT } = {}) {
  const lockFile = path.join(dataDir, '.instance.lock');
  const instanceId = crypto.randomUUID();
  const startedAt = new Date().toISOString();

  const tryCreate = async () => {
    const fh = await fs.promises.open(lockFile, 'wx');
    try {
      const initialPayload = {
        instanceId,
        pid: process.pid,
        hostname: os.hostname(),
        host: '127.0.0.1',
        port: fallbackPort,
        protocol: 'http',
        timestamp: startedAt,
      };
      await fh.writeFile(JSON.stringify(initialPayload, null, 2) + '\n', 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
  };

  try {
    await tryCreate();
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;

    let existing = null;
    try {
      existing = JSON.parse(await fs.promises.readFile(lockFile, 'utf8'));
    } catch {
      existing = null;
    }

    if (existing && isPidAlive(existing.pid)) {
      let existingPort = Number(existing.port) || 0;
      if (!existingPort && portFile && fs.existsSync(portFile)) {
        existingPort = Number(fs.readFileSync(portFile, 'utf8').trim()) || 0;
      }
      if (!existingPort) existingPort = fallbackPort;
      const existingProto = existing.protocol === 'https' ? 'https' : 'http';
      const existingUrl = `${existingProto}://127.0.0.1:${existingPort}`;
      const msg = `Il programma è già in esecuzione (PID ${existing.pid}), apri ${existingUrl}`;
      if (errFile) {
        try {
          fs.writeFileSync(errFile, msg, 'utf8');
        } catch {}
      }
      const lockErr = new Error(msg);
      lockErr.code = 'EINSTANCE_LOCKED';
      lockErr.existingPort = existingPort;
      lockErr.existingUrl = existingUrl;
      throw lockErr;
    }

    // Lock stantio (PID non più attivo o file corrotto): rimuovi e riprova in modo atomico
    try {
      await fs.promises.unlink(lockFile);
    } catch {}
    await tryCreate();
  }

  let released = false;
  const releaseSync = () => {
    if (released) return;
    released = true;
    process.removeListener('exit', releaseSync);
    try {
      if (fs.existsSync(lockFile)) {
        const current = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
        if (current?.instanceId === instanceId) {
          fs.unlinkSync(lockFile);
        }
      }
    } catch {}
  };

  const updateLockSync = ({ host, port, protocol }) => {
    if (released) return;
    try {
      const updated = {
        instanceId,
        pid: process.pid,
        hostname: os.hostname(),
        host,
        port,
        protocol,
        timestamp: startedAt,
      };
      fs.writeFileSync(lockFile, JSON.stringify(updated, null, 2) + '\n', 'utf8');
    } catch {}
  };

  process.on('exit', releaseSync);
  return { lockFile, instanceId, releaseSync, updateLockSync };
}

export async function startServer({
  startPort = null,
  maxPort = null,
  dataDir = DEFAULT_DATA_DIR,
  bindHost = null,
  quiet = false,
  storeSaver = saveStore,
  configSaver = saveConfig,
  usersSaver = saveUsers,
  auditAppender = appendAuditEvent,
  auditRetryMs = 2000,
  forzaturaClockFn = undefined,
  forzaturaBackoffMs = undefined,
  authClockFn = undefined,
  loginAuditThrottleMs = undefined,
  staticStreamFactory = undefined,
  nowFn = undefined,
} = {}) {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  const portFile = path.join(dataDir, '.port');
  const errFile = path.join(dataDir, '.port.err');

  const prelimPort =
    startPort !== null && startPort !== undefined
      ? Number(startPort)
      : Number(process.env.PORT) || DEFAULT_PORT;

  const instanceLock = await acquireInstanceLock(dataDir, {
    errFile,
    portFile,
    fallbackPort: prelimPort,
  });

  try {
    const diskConfig = loadConfigSync(dataDir);
    // Vincolo inderogabile: di default il server si lega SEMPRE e SOLO a 127.0.0.1 salvo opzione esplicita in config.json (3.5)
    const host =
      bindHost ||
      (diskConfig.rete?.abilitaLan ? diskConfig.rete.lanBindHost || '0.0.0.0' : '127.0.0.1');

    const resolvedStartPort =
      startPort !== null && startPort !== undefined
        ? Number(startPort)
        : process.env.PORT
          ? Number(process.env.PORT)
          : Number(diskConfig.rete?.portaPreferita) || DEFAULT_PORT;
    const resolvedMaxPort =
      maxPort !== null && maxPort !== undefined
        ? Number(maxPort)
        : process.env.MAX_PORT
          ? Number(process.env.MAX_PORT)
          : resolvedStartPort + 10;

    // Se esiste un archivio JSON valido di versione precedente, esegue prima il backup e la migrazione
    const dbFile = path.join(dataDir, 'archivio_clam.json');
    if (fs.existsSync(dbFile)) {
      try {
        JSON.parse(fs.readFileSync(dbFile, 'utf8'));
        await migrateArchiveOnDisk(dataDir);
      } catch {
        // Se il JSON è corrotto, ci pensa loadStoreWithMeta a conservarlo e ripristinare l'ultimo backup
      }
    }

    const failStartupWithError = (msg, code = 'ESTARTUP_SECURITY') => {
      try {
        fs.writeFileSync(errFile, msg, 'utf8');
      } catch {}
      const startupErr = new Error(msg);
      startupErr.code = code;
      throw startupErr;
    };

    const httpsCfg = diskConfig.rete?.https || {};
    const httpsRequested = Boolean(httpsCfg.abilitato);
    let tlsCredentials = null;
    if (httpsRequested) {
      const certPath = String(httpsCfg.certPath || '').trim();
      const keyPath = String(httpsCfg.keyPath || '').trim();
      if (!certPath || !keyPath) {
        failStartupWithError(
          'Avvio HTTPS bloccato: HTTPS risulta abilitato in data/config.json ma certPath o keyPath sono vuoti. Nessun downgrade a HTTP consentito.',
          'EHTTPS_CONFIG'
        );
      }
      if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
        failStartupWithError(
          `Avvio HTTPS bloccato: file certificato o chiave privata TLS non trovati (${certPath} / ${keyPath}). Nessun downgrade a HTTP consentito.`,
          'EHTTPS_MISSING_FILES'
        );
      }
      try {
        const cert = fs.readFileSync(certPath);
        const key = fs.readFileSync(keyPath);
        tls.createSecureContext({ cert, key });
        new crypto.X509Certificate(cert);
        crypto.createPrivateKey(key);
        tlsCredentials = { cert, key };
      } catch (tlsErr) {
        failStartupWithError(
          `Avvio HTTPS bloccato: certificato o chiave privata TLS non validi o illeggibili (${tlsErr.message}). Nessun downgrade a HTTP consentito.`,
          'EHTTPS_INVALID_TLS'
        );
      }
    }

    const useHttps = Boolean(httpsRequested && tlsCredentials);
    const isBindLoopback = isLoopbackAddress(host) || String(host).trim().toLowerCase() === 'localhost';
    const requiresHttpsForNetwork = Boolean(
      diskConfig.rete?.abilitaLan || (diskConfig.rete?.richiediAutenticazione && !isBindLoopback)
    );
    let insecureHttpLan = false;

    if (requiresHttpsForNetwork && !useHttps) {
      if (diskConfig.rete?.consentiHttpInChiaro !== true) {
        failStartupWithError(
          `Avvio bloccato: in modalità LAN o con autenticazione su interfaccia non locale (${host}) è obbligatorio abilitare HTTPS con certificato e chiave validi in data/config.json per proteggere credenziali e sessioni.`,
          'EHTTPS_REQUIRED'
        );
      }
      insecureHttpLan = true;
    }

    const app = createAppServer({
      dataDir,
      isHttps: useHttps,
      insecureHttpLan,
      storeSaver,
      configSaver,
      usersSaver,
      auditAppender,
      auditRetryMs,
      ...(forzaturaClockFn ? { forzaturaClockFn } : {}),
      ...(forzaturaBackoffMs ? { forzaturaBackoffMs } : {}),
      ...(authClockFn ? { authClockFn } : {}),
      ...(loginAuditThrottleMs !== undefined ? { loginAuditThrottleMs } : {}),
      ...(staticStreamFactory ? { staticStreamFactory } : {}),
      ...(nowFn ? { nowFn } : {}),
    });

    if (insecureHttpLan) {
      await auditAppender(dataDir, {
        utente: 'Sistema',
        azione: 'AVVIO_HTTP_IN_CHIARO_LAN',
        motivo:
          'Avvio server in modalità LAN senza cifratura HTTPS per eccezione esplicita rete.consentiHttpInChiaro=true (fortemente sconsigliata)',
        dettagli: { host, abilitaLan: Boolean(diskConfig.rete?.abilitaLan) },
      });
    }
    const server = useHttps
      ? applyServerTimeouts(https.createServer(tlsCredentials, app.requestHandler))
      : app.server;
    const proto = useHttps ? 'https' : 'http';

    let shutdownPromise = null;
    const shutdown = ({ timeoutMs = 5000 } = {}) => {
      if (shutdownPromise) return shutdownPromise;
      shutdownPromise = (async () => {
        app.beginShutdown();
        const closePromise = new Promise((resolve) => {
          if (!server.listening) {
            resolve();
            return;
          }
          server.close(() => resolve());
        });
        if (typeof server.closeIdleConnections === 'function') {
          try {
            server.closeIdleConnections();
          } catch {}
        }
        await app.drainWritesAndAudit(timeoutMs);
        let closeTimer = null;
        await Promise.race([
          closePromise,
          new Promise((resolve) => {
            closeTimer = setTimeout(resolve, Math.max(100, Number(timeoutMs) || 5000));
            if (typeof closeTimer.unref === 'function') closeTimer.unref();
          }),
        ]);
        if (closeTimer) clearTimeout(closeTimer);
        app.stopBackgroundTimers();
        app.runShutdownExternalBackupSync();
        instanceLock.releaseSync();
        try {
          if (fs.existsSync(portFile)) fs.unlinkSync(portFile);
        } catch {}
      })();
      return shutdownPromise;
    };

    const tryListen = (port) =>
      new Promise((resolve, reject) => {
        const onError = (err) => {
          server.removeListener('listening', onListening);
          if ((err.code === 'EADDRINUSE' || err.code === 'EACCES') && port < resolvedMaxPort) {
            if (!quiet) {
              console.warn(`  [AVVISO] Porta ${port} occupata su ${host}, tentativo su porta ${port + 1}...`);
            }
            resolve(tryListen(port + 1));
            return;
          }
          const msg =
            err.code === 'EADDRINUSE' || err.code === 'EACCES'
              ? `Tutte le porte da ${resolvedStartPort} a ${resolvedMaxPort} risultano occupate su ${host}. Chiudi eventuali altre istanze aperte del programma.`
              : `Impossibile avviare il server: ${err.message}`;
          try {
            fs.writeFileSync(errFile, msg, 'utf8');
          } catch {}
          instanceLock.releaseSync();
          reject(new Error(msg));
        };

        const onListening = () => {
          server.removeListener('error', onError);
          const addr = server.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : port;
          app.setActivePort(actualPort, host);
          instanceLock.updateLockSync({ host, port: actualPort, protocol: proto });
          try {
            if (fs.existsSync(errFile)) fs.unlinkSync(errFile);
            fs.writeFileSync(portFile, String(actualPort), 'utf8');
          } catch (writeErr) {
            console.error('Impossibile scrivere file .port:', writeErr.message);
          }
          if (!quiet) {
            console.log(`\n=============================================================`);
            console.log(`  C.L.A.M. Soc. Coop. - Gestione Registri CDM & CSM`);
            console.log(`  Server attivo su: ${proto}://${host}:${actualPort}`);
            if (diskConfig.rete?.abilitaLan) {
              console.log(`  [RETE LAN ATTIVA] Autenticazione utenti obbligatoria`);
            }
            if (actualPort !== resolvedStartPort) {
              console.log(`  (Nota: porta predefinita ${resolvedStartPort} occupata, usata porta ${actualPort})`);
            }
            console.log(`=============================================================\n`);
          }
          resolve({
            server,
            port: actualPort,
            host,
            protocol: proto,
            portFile,
            lockFile: instanceLock.lockFile,
            shutdown,
          });
        };

        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, host);
      });

    server.on('close', () => {
      app.stopBackgroundTimers();
      app.runShutdownExternalBackupSync();
      instanceLock.releaseSync();
      try {
        if (fs.existsSync(portFile)) fs.unlinkSync(portFile);
      } catch {}
    });

    return await tryListen(resolvedStartPort);
  } catch (err) {
    instanceLock.releaseSync();
    throw err;
  }
}

/**
 * M8: Registra gli handler di processo per shutdown ordinato su SIGINT, SIGTERM, SIGBREAK (Windows)
 * ed errori fatali globali (`uncaughtException`, `unhandledRejection`) con drenaggio del lock,
 * rilascio del lockfile ed exit code != 0 in caso di eccezione non gestita.
 */
export function installProcessSignalAndErrorHandlers({
  shutdownFn,
  exitFn = (code) => process.exit(code),
  logger = console,
  timeoutMs = 5000,
} = {}) {
  let handlingExit = false;

  const runControlledExit = (exitCode, label, errOrSignal = null) => {
    if (handlingExit) return;
    handlingExit = true;

    if (exitCode !== 0) {
      const detail =
        errOrSignal instanceof Error
          ? `${errOrSignal.stack || errOrSignal.message}`
          : String(errOrSignal ?? 'errore sconosciuto');
      logger.error(`[ERRORE FATALE PROCESSO] ${label}: ${detail}`);
    }

    const hardWatchdog = setTimeout(() => {
      exitFn(exitCode);
    }, Math.max(500, Number(timeoutMs) || 5000) + 500);
    if (typeof hardWatchdog.unref === 'function') hardWatchdog.unref();

    Promise.resolve(
      typeof shutdownFn === 'function' ? shutdownFn({ reason: label, timeoutMs }) : undefined
    )
      .catch((shutErr) => {
        logger.error('[ERRORE DURANTE SHUTDOWN ORDINATO]', shutErr);
      })
      .finally(() => {
        clearTimeout(hardWatchdog);
        exitFn(exitCode);
      });
  };

  const onSigint = () => runControlledExit(0, 'SIGINT');
  const onSigterm = () => runControlledExit(0, 'SIGTERM');
  const onSigbreak = () => runControlledExit(0, 'SIGBREAK');
  const onUncaught = (err, origin) =>
    runControlledExit(1, `uncaughtException (${origin || 'process'})`, err);
  const onUnhandled = (reason) => runControlledExit(1, 'unhandledRejection', reason);

  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  if (process.platform === 'win32') {
    process.on('SIGBREAK', onSigbreak);
  }
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onUnhandled);

  return function uninstallHandlers() {
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
    if (process.platform === 'win32') {
      process.removeListener('SIGBREAK', onSigbreak);
    }
    process.removeListener('uncaughtException', onUncaught);
    process.removeListener('unhandledRejection', onUnhandled);
  };
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMainModule) {
  startServer()
    .then(({ shutdown }) => {
      installProcessSignalAndErrorHandlers({ shutdownFn: shutdown });
    })
    .catch((err) => {
      console.error(`\n[ERRORE CRITICO] ${err.message}\n`);
      process.exit(err?.code === 'EINSTANCE_LOCKED' ? 2 : 1);
    });
}
