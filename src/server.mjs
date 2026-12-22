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
  generateRegisterPdf,
  generateQuadraturaPdf,
  generateCalibrationPdf,
  generateStatsPdf,
  computeIncrementalPrintPlan,
  computeAuthoritativeSlotLayout,
  verifySlotInvariant,
  inspectRegisterPdfWarnings,
  REGISTER_GEOMETRY,
} from './pdfEngine.mjs';
import {
  loadStoreWithMeta,
  saveStore,
  withStoreLock,
  waitForStoreIdle,
  normalizeStoreShape,
  syncCatalogsAndFlatArrays,
  formatDestinatarioDisplay,
  formatLocalDateYmd,
  atomicWriteText,
  atomicWriteTextSync,
  rotatePreOperationBackups,
  performVerifiedExternalBackup,
  performVerifiedExternalBackupSync,
  hasSuccessfulExternalBackupTodaySync,
  isDemoModeRequested,
} from './store.mjs';
import { migrateArchiveOnDisk, migrateStateObject, CURRENT_SCHEMA_VERSION } from './migrate.mjs';
import { APP_VERSION as PKG_VERSION } from './version.mjs';
import {
  appendAuditEvent,
  appendAuditEventSync,
  waitForAuditIdle,
  readAuditEvents,
  queryAuditEventsForPartitaHistory,
  ensureAuditChainSealedSync,
  verifyAuditChain,
  sha256Hex,
  canonicalJsonStringify,
  buildStateRowDigestMap,
} from './audit.mjs';
import {
  EDITABLE_ROW_FIELDS,
  DEFAULT_PLAUSIBILITY_MAX_KG,
  validateAndNormalizeRow,
  validateVenditaDirettaPayload,
  syncCdmPrintFieldsFromVendite,
  suggestNextPartitaForYear,
  extractRowYear,
  formatDateIt,
  composeCdmNoteForPdf,
} from './validation.mjs';
import {
  computeQuadratura,
  checkCsmShipmentAgainstGiacenza,
  checkCdmDirectSaleAgainstGiacenza,
  checkCdmRowUpdateAgainstGiacenza,
  getRowCdmVenditeDiretteList,
} from './quadratura.mjs';
import { formatGramsToIt } from './numbers.mjs';
import {
  filterRegisterRows,
  hasAnyActiveFilter,
  describeActiveFiltersIt,
  buildPartitaHistory,
} from './search.mjs';
import { computeStatistics, generateStatsSvg } from './stats.mjs';
import {
  runIntegrityCheck,
  getSystemStatusInfo,
  buildBackupPreview,
  findPrintedRowsAffectedByRestore,
} from './integrity.mjs';
import {
  loadConfigSync,
  saveConfig,
  validateAndNormalizeConfig,
} from './config.mjs';
import {
  ensureVolumesAndRowLinks,
  getActiveOpenVolume,
  getVolumeById,
  buildVolumesSummary,
  computeVolumeCoverMeta,
  rolloverToNextVolume,
} from './volumes.mjs';
import {
  VALID_ROLES,
  ROLE_LABELS_IT,
  HTTP_SESSION_COOKIE_NAME,
  HTTPS_SESSION_COOKIE_NAME,
  loadUsersSync,
  saveUsers,
  sanitizeUser,
  verifyUserPasswordConstantTimeAsync,
  hashPasswordAsync,
  validatePasswordPolicy,
  validateNewUserPayloadAsync,
  needsPasswordRehash,
  loadApiTokensSync,
  saveApiTokens,
  createExplicitApiToken,
  sanitizeApiTokenMeta,
  canRolePerform,
  createAuthSessionManager,
} from './auth.mjs';
import {
  loadForzaturaConfigSync,
  saveForzaturaUnlockPassword,
  verifyUnlockRecordConstantTimeAsync,
  validateUnlockPasswordChoice,
  validateForzaturaMotivo,
  createForzaturaRateLimiter,
  createDualConsensusManager,
} from './forzatura.mjs';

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

export function csvNumericCell(formattedNumberText) {
  return {
    __csvNumeric: true,
    text: formattedNumberText === null || formattedNumberText === undefined ? '' : String(formattedNumberText),
  };
}

export function escapeCsvCell(val) {
  let s;
  if (typeof val === 'number' && Number.isFinite(val)) {
    s = String(val);
  } else if (val && typeof val === 'object' && val.__csvNumeric === true) {
    s = val.text;
  } else {
    s = val === null || val === undefined ? '' : String(val);
    // Neutralizza formule/comandi per Excel/Calc (=, +, -, @, TAB, CR) sulle celle di testo,
    // lasciando invariati i segnaposto singoli "-" / "—" ("nessun valore").
    if (s.length > 0 && s !== '-' && s !== '—' && /^[=+\-@\t\r]/.test(s)) {
      s = `'${s}`;
    }
  }
  if (s.includes(';') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildRegisterCsv(type, rows, filterLabel = '') {
  const cols = REGISTER_GEOMETRY[type].columns;
  const extraCdmHeaders =
    type === 'cdm'
      ? [
          'Zona di Produzione',
          'Classe Sanitaria',
          'Inizio Depurazione',
          'Fine Depurazione',
          'Temperatura (°C)',
          'Vendite Dirette (DdT / Fatture)',
        ]
      : [];
  const headerCols = [
    ...cols.map((c) => c.label),
    ...extraCdmHeaders,
    'Stato',
    'Motivo Annullamento',
    'Operatore',
  ];
  const header = headerCols.map(escapeCsvCell).join(';');

  const lines = rows.map((r) => {
    const baseCells = cols.map((c) => {
      const raw = type === 'cdm' && c.key === 'note' ? composeCdmNoteForPdf(r) : r[c.key];
      if (c.isDate) return formatDateIt(raw, false);
      if (c.isNumber) {
        const gKey = `${c.key}Grams`;
        if (Number.isInteger(r[gKey])) {
          if (r[c.key] === '' && r[gKey] === 0) return '';
          return csvNumericCell(formatGramsToIt(r[gKey], { thousandsSep: false }));
        }
      }
      return raw ?? '';
    });
    if (type === 'cdm') {
      const salesSummary = getRowCdmVenditeDiretteList(r)
        .map((v) => `${v.docLabel}${v.destinatario ? ' -> ' + v.destinatario : ''} (${formatGramsToIt(v.quantitaGrams, { thousandsSep: false })} Kg)`)
        .join(' | ');
      const rawTemp = r.temperaturaAcqua !== undefined && r.temperaturaAcqua !== null ? String(r.temperaturaAcqua).trim() : '';
      const tempCell =
        rawTemp === ''
          ? ''
          : /^-?\d+(?:[.,]\d+)?$/.test(rawTemp)
            ? csvNumericCell(rawTemp.replace('.', ','))
            : rawTemp;
      baseCells.push(
        r.zonaProduzione || '',
        r.classeSanitaria || '',
        r.dataOraInizioDep ? r.dataOraInizioDep.replace('T', ' ') : '',
        r.dataOraFineDep ? r.dataOraFineDep.replace('T', ' ') : '',
        tempCell,
        salesSummary
      );
    }
    baseCells.push(
      r.stato === 'ANNULLATA' ? 'ANNULLATA' : 'ATTIVA',
      r.annullataMotivo || '',
      r.annullataDa || r.modificatoDa || r.creatoDa || ''
    );
    return baseCells.map(escapeCsvCell).join(';');
  });

  const prefixRows = filterLabel ? [escapeCsvCell(`Registro ${type.toUpperCase()} — ${filterLabel}`)] : [];
  return '\uFEFF' + [...prefixRows, header, ...lines].join('\r\n');
}

function isCatalogItemUsed(catalogType, item, state) {
  const allCdm = state.cdmRows || [];
  const allCsm = state.csmRows || [];
  if (catalogType === 'specie') {
    const target = String(item.nome || '').trim().toLowerCase();
    return (
      allCdm.some((r) => String(r.specie || '').trim().toLowerCase() === target) ||
      allCsm.some((r) => String(r.specie || '').trim().toLowerCase() === target)
    );
  }
  if (catalogType === 'destinatari') {
    const full = formatDestinatarioDisplay(item).toLowerCase();
    const short = String(item.nome || '').trim().toLowerCase();
    const usedInCsm = allCsm.some((r) => {
      const d = String(r.destinatario || '').trim().toLowerCase();
      return d && (d === full || d === short);
    });
    if (usedInCsm) return true;
    return allCdm.some((r) =>
      (Array.isArray(r.venditeDirette) ? r.venditeDirette : []).some((v) => {
        const d = String(v?.destinatario || '').trim().toLowerCase();
        return d && (d === full || d === short);
      })
    );
  }
  if (catalogType === 'fornitoriZone') {
    const z = String(item.zona || '').trim().toLowerCase();
    if (!z) return false;
    return allCdm.some(
      (r) =>
        String(r.zonaProduzione || '').trim().toLowerCase() === z ||
        String(r.note || '').toLowerCase().includes(z)
    );
  }
  if (catalogType === 'sigleDdr') {
    const sig = String(item.sigla || '').trim().toLowerCase();
    if (!sig) return false;
    return (
      allCdm.some(
        (r) =>
          String(r.ddrIngressoSigla || '').trim().toLowerCase() === sig ||
          String(r.ddrUscitaSigla || '').trim().toLowerCase() === sig
      ) ||
      allCsm.some((r) => String(r.ddrIngressoSigla || '').trim().toLowerCase() === sig)
    );
  }
  return false;
}

function buildQuadraturaCsv(report, filterLabel = '') {
  const headers = [
    'Sezione',
    'Partita CDM / Sped. CSM',
    'Data',
    'Specie',
    'Uscita Netta CDM (Kg)',
    'Vendita Diretta CDM DdT/Fatt. (Kg)',
    'Spedito CSM Collegato (Kg)',
    'Giacenza Residua (Kg)',
    'Doc. Vendita Diretta / Sped. CSM',
    'Giorni Trascorsi',
    'Stato / Segnalazione',
  ];

  const statoLabels = {
    QUADRATA: 'Quadrata (giacenza 0)',
    PARZIALE: 'Giacenza parziale',
    SENZA_SPEDIZIONI: 'In giacenza (nessuna uscita)',
    FERMA_OLTRE_SOGLIA: `Giacenza ferma (>= ${report.sogliaGiorni} gg)`,
    NEGATIVA: 'Giacenza negativa',
  };

  const lines = [];
  for (const p of report.partite || []) {
    const refs = [
      ...(p.venditeDiretteDocs || []),
      ...(p.spedizioniPartite || []).map((sp) => `CSM ${sp}`),
    ].join(', ');
    lines.push(
      [
        'Partita CDM',
        p.partita,
        formatDateIt(p.data, false),
        p.specie,
        csvNumericCell(formatGramsToIt(p.uscitaNettaGrams, { thousandsSep: false })),
        csvNumericCell(formatGramsToIt(p.vendutoDirettoGrams || 0, { thousandsSep: false })),
        csvNumericCell(formatGramsToIt(p.speditoCsmGrams, { thousandsSep: false })),
        csvNumericCell(formatGramsToIt(p.giacenzaGrams, { thousandsSep: false })),
        refs || '—',
        p.giorniTrascorsi,
        statoLabels[p.statoQuadratura] || p.statoQuadratura,
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  }

  for (const info of report.csmSenzaPartitaCdm || []) {
    lines.push(
      [
        'Informativo CSM',
        info.partita,
        formatDateIt(info.data, false),
        info.specie,
        '',
        '',
        csvNumericCell(formatGramsToIt(info.quantitaGrams, { thousandsSep: false })),
        '',
        '',
        '',
        info.motivoInformativo,
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  }

  const prefixRows = filterLabel ? [escapeCsvCell(`Quadratura Partite — ${filterLabel}`)] : [];
  return '\uFEFF' + [...prefixRows, headers.map(escapeCsvCell).join(';'), ...lines].join('\r\n');
}

function buildStatsCsv(stats, filterLabel = '') {
  const fmtKg = (g) => csvNumericCell(formatGramsToIt(g || 0, { thousandsSep: false }));
  const rows = [];
  rows.push(
    [
      'C.L.A.M. Soc. Coop. — Riepiloghi e Statistiche Molluschi (UE IT/41 CDM)',
      filterLabel || 'Tutti i periodi',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  rows.push(
    [
      'Righe annullate escluse dai totali',
      stats.escluseAnnullate.totale,
      'CDM escluse',
      stats.escluseAnnullate.cdm,
      'CSM escluse',
      stats.escluseAnnullate.csm,
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  rows.push('');

  // 1) Riepilogo per Specie
  rows.push(
    [
      'RIEPILOGO PER SPECIE',
      'N° Partite CDM',
      'Ricevuti CDM (Kg)',
      'Cali e Morie CDM (Kg)',
      '% Calo CDM',
      'Uscita CDM (Kg)',
      'N° Spedizioni CSM',
      'Ingresso CSM (Kg)',
      'Cali e Morie CSM (Kg)',
      '% Calo CSM',
      'Confezionato e Spedito CSM (Kg)',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  for (const s of stats.perSpecie || []) {
    rows.push(
      [
        s.specie,
        s.partiteCdmCount,
        fmtKg(s.ricevutiCdmGrams),
        fmtKg(s.caliCdmGrams),
        s.percCaloCdm,
        fmtKg(s.uscitaCdmGrams),
        s.spedizioniCsmCount,
        fmtKg(s.ingressoCsmGrams),
        fmtKg(s.caliCsmGrams),
        s.percCaloCsm,
        fmtKg(s.confezionatoCsmGrams),
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  }
  rows.push(
    [
      'TOTALE GENERALE',
      '',
      fmtKg(stats.totali.ricevutiCdmGrams),
      fmtKg(stats.totali.caliCdmGrams),
      stats.totali.percCaloCdm,
      fmtKg(stats.totali.uscitaCdmGrams),
      '',
      fmtKg(stats.totali.ingressoCsmGrams),
      fmtKg(stats.totali.caliCsmGrams),
      stats.totali.percCaloCsm,
      fmtKg(stats.totali.confezionatoCsmGrams),
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  rows.push('');

  // 2) Riepilogo Mensile per Specie
  rows.push(
    [
      'RIEPILOGO MENSILE PER SPECIE',
      'Specie',
      'Ricevuti CDM (Kg)',
      'Cali CDM (Kg)',
      '% Calo CDM',
      'Uscita CDM (Kg)',
      'Ingresso CSM (Kg)',
      'Cali CSM (Kg)',
      '% Calo CSM',
      'Confezionato CSM (Kg)',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  for (const m of stats.mensile || []) {
    for (const sp of m.dettaglioSpecie || []) {
      rows.push(
        [
          m.periodo,
          sp.specie,
          fmtKg(sp.ricevutiCdmGrams),
          fmtKg(sp.caliCdmGrams),
          sp.percCaloCdm,
          fmtKg(sp.uscitaCdmGrams),
          fmtKg(sp.ingressoCsmGrams),
          fmtKg(sp.caliCsmGrams),
          sp.percCaloCsm,
          fmtKg(sp.confezionatoCsmGrams),
        ]
          .map(escapeCsvCell)
          .join(';')
      );
    }
  }
  rows.push('');

  // 3) Riepilogo Annuale per Specie
  rows.push(
    [
      'RIEPILOGO ANNUALE PER SPECIE',
      'Specie',
      'Ricevuti CDM (Kg)',
      'Cali CDM (Kg)',
      '% Calo CDM',
      'Uscita CDM (Kg)',
      'Ingresso CSM (Kg)',
      'Cali CSM (Kg)',
      '% Calo CSM',
      'Confezionato CSM (Kg)',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  for (const a of stats.annuale || []) {
    for (const sp of a.dettaglioSpecie || []) {
      rows.push(
        [
          a.periodo,
          sp.specie,
          fmtKg(sp.ricevutiCdmGrams),
          fmtKg(sp.caliCdmGrams),
          sp.percCaloCdm,
          fmtKg(sp.uscitaCdmGrams),
          fmtKg(sp.ingressoCsmGrams),
          fmtKg(sp.caliCsmGrams),
          sp.percCaloCsm,
          fmtKg(sp.confezionatoCsmGrams),
        ]
          .map(escapeCsvCell)
          .join(';')
      );
    }
  }
  rows.push('');

  // 4) Riepilogo per Destinatario (CSM)
  rows.push(
    ['RIEPILOGO PER DESTINATARIO (CSM)', 'N° Spedizioni', 'Ingresso (Kg)', 'Cali (Kg)', '% Calo', 'Confezionato e Spedito (Kg)']
      .map(escapeCsvCell)
      .join(';')
  );
  for (const d of stats.perDestinatario || []) {
    rows.push(
      [
        d.destinatario,
        d.spedizioniCount,
        fmtKg(d.ingressoGrams),
        fmtKg(d.caliGrams),
        d.percCalo,
        fmtKg(d.confezionatoGrams),
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  }
  rows.push('');

  // 5) Riepilogo per Fornitore / Zona di produzione (CDM)
  rows.push(
    ['RIEPILOGO PER FORNITORE / ZONA (CDM)', 'Fornitore', 'Classe', 'N° Partite', 'Ricevuti (Kg)', 'Cali (Kg)', '% Calo', 'Uscita Depurata (Kg)']
      .map(escapeCsvCell)
      .join(';')
  );
  for (const z of stats.perZona || []) {
    rows.push(
      [
        z.zona,
        z.fornitore,
        z.classe,
        z.partiteCount,
        fmtKg(z.ricevutiGrams),
        fmtKg(z.caliGrams),
        z.percCalo,
        fmtKg(z.uscitaGrams),
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  }

  return '\uFEFF' + rows.join('\r\n');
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

const ROW_POST_ALLOWED_META_KEYS = {
  cdm: new Set([
    'operatore',
    '_operatore',
    '_autoPartita',
    '_confirmedAmbiguous',
    '_forzaGiacenza',
    '_motivoForzatura',
    '_passwordForzatura',
    '_dualApprovalId',
    '_confermaAccodaStampato',
    '_insertAfterId',
    '_insertAtIndex',
    '_keepExactPosition',
    '_venditaTipoDoc',
    '_venditaNumDoc',
    '_venditaDestinatario',
    '_venditaQuantita',
  ]),
  csm: new Set([
    'operatore',
    '_operatore',
    '_autoPartita',
    '_confirmedAmbiguous',
    '_forzaGiacenza',
    '_motivoForzatura',
    '_passwordForzatura',
    '_dualApprovalId',
    '_confermaAccodaStampato',
    '_insertAfterId',
    '_insertAtIndex',
    '_keepExactPosition',
  ]),
};

const ROW_PUT_ALLOWED_META_KEYS = new Set([
  'operatore',
  '_operatore',
  'expectedVersion',
  '_confirmedAmbiguous',
  '_forzaGiacenza',
  '_motivoForzatura',
  '_passwordForzatura',
  '_motivoForzaturaStampata',
  '_forzaStampata',
  '_dualApprovalId',
  'motivo',
]);

const STATE_PUT_ALLOWED_ROOT_KEYS = new Set([
  'specie',
  'destinatari',
  'duratePredefinite',
  'operatori',
  'profiliStampante',
  'settings',
  'catalogs',
  'operatore',
  '_operatore',
]);

const STATE_PUT_ALLOWED_SETTINGS_SECTIONS = new Set(['cdm', 'csm', 'general', 'quadratura']);

const CONFIG_PUT_ALLOWED_ROOT_KEYS = new Set([
  'azienda',
  'veterinario',
  'registri',
  'rete',
  'forzatura',
  'backup',
  'validazione',
  'bolloCe', // ignorato e forzato a IMMUTABLE_BOLLO_CE per retrocompatibilità Vincolo 1
  'operatore',
  '_operatore',
  '_passwordForzatura',
  '_dualApprovalId',
]);

const CONFIG_PUT_SUBKEY_RULES = {
  azienda: new Set(['ragioneSociale', 'sottotitolo', 'sedi']),
  veterinario: new Set(['qualifica', 'ente', 'nome']),
  registri: new Set(['cdm', 'csm']),
  rete: new Set([
    'abilitaLan',
    'lanBindHost',
    'portaPreferita',
    'richiediAutenticazione',
    'consentiHttpInChiaro',
    'sessioneDurataOre',
    'sessioneInattivitaMinuti',
    'https',
  ]),
  forzatura: new Set(['ruoliAutorizzati', 'doppioConsenso']),
  backup: new Set([
    'intervalloIntradayMinuti',
    'maxIntraday',
    'maxGiornalieri',
    'maxPreOperazione',
    'cartellaEsterna',
  ]),
  validazione: new Set(['sogliaPlausibilitaKg']),
};

const USER_POST_ALLOWED_KEYS = new Set([
  'username',
  'nomeCompleto',
  'password',
  'ruolo',
  'operatore',
  '_operatore',
  '_passwordForzatura',
  '_dualApprovalId',
]);

const USER_PATCH_ALLOWED_KEYS = new Set([
  'nomeCompleto',
  'ruolo',
  'attivo',
  'newPassword',
  'operatore',
  '_operatore',
  '_passwordForzatura',
  '_dualApprovalId',
]);

function findDisallowedObjectKeys(obj, allowedSet) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
  return Object.keys(obj).filter((k) => !allowedSet.has(k));
}

function buildWhitelistedRowInput(type, payload, existing = null) {
  const fields = EDITABLE_ROW_FIELDS[type === 'csm' ? 'csm' : 'cdm'];
  const out = {};
  for (const key of fields) {
    if (payload && Object.prototype.hasOwnProperty.call(payload, key) && payload[key] !== undefined) {
      out[key] = payload[key];
    } else if (existing && Object.prototype.hasOwnProperty.call(existing, key)) {
      out[key] = existing[key];
    }
  }
  if (type === 'cdm' && existing && Array.isArray(existing.venditeDirette)) {
    out.venditeDirette = structuredClone(existing.venditeDirette);
  }
  return out;
}

function validateConfigWhitelistKeys(payload) {
  const badRoot = findDisallowedObjectKeys(payload, CONFIG_PUT_ALLOWED_ROOT_KEYS);
  if (badRoot.length > 0) return badRoot;
  const nestedBad = [];
  for (const [sec, allowedSet] of Object.entries(CONFIG_PUT_SUBKEY_RULES)) {
    const val = payload?.[sec];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      for (const k of findDisallowedObjectKeys(val, allowedSet)) {
        nestedBad.push(`${sec}.${k}`);
      }
    }
  }
  if (payload?.rete?.https && typeof payload.rete.https === 'object' && !Array.isArray(payload.rete.https)) {
    const httpsAllowed = new Set(['abilitato', 'certPath', 'keyPath']);
    for (const k of findDisallowedObjectKeys(payload.rete.https, httpsAllowed)) {
      nestedBad.push(`rete.https.${k}`);
    }
  }
  if (payload?.registri && typeof payload.registri === 'object' && !Array.isArray(payload.registri)) {
    const regAllowed = new Set(['numeroRegistro', 'annoApertura', 'paginePerVolume', 'numerazioneNuovoVolume']);
    for (const reg of ['cdm', 'csm']) {
      if (payload.registri[reg] && typeof payload.registri[reg] === 'object' && !Array.isArray(payload.registri[reg])) {
        for (const k of findDisallowedObjectKeys(payload.registri[reg], regAllowed)) {
          nestedBad.push(`registri.${reg}.${k}`);
        }
      }
    }
  }
  return nestedBad;
}

function validateStatePatch(patch) {
  if (patch.cdmRows !== undefined || patch.csmRows !== undefined) {
    return 'La sovrascrittura massiva delle righe non è consentita per tutela del registro. Usa le API dedicate alle singole registrazioni.';
  }
  if (patch.volumes !== undefined) {
    return "La modifica diretta dell'elenco volumi non è consentita: usa le API dedicate ai volumi.";
  }
  for (const strListKey of ['specie', 'destinatari', 'duratePredefinite', 'operatori']) {
    if (patch[strListKey] !== undefined) {
      if (
        !Array.isArray(patch[strListKey]) ||
        patch[strListKey].length > 2000 ||
        patch[strListKey].some((x) => typeof x !== 'string' || x.length > 250)
      ) {
        return `Formato non valido per l'elenco "${strListKey}".`;
      }
    }
  }
  if (patch.profiliStampante !== undefined) {
    if (!Array.isArray(patch.profiliStampante) || patch.profiliStampante.length > 100) {
      return 'Elenco profili stampante non valido.';
    }
    for (const p of patch.profiliStampante) {
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        return 'Profilo stampante non valido.';
      }
      if (typeof p.id !== 'string' || !p.id.trim() || p.id.length > 80) {
        return 'ID profilo stampante non valido.';
      }
      if (typeof p.nome !== 'string' || !p.nome.trim() || p.nome.length > 120) {
        return 'Nome profilo stampante non valido.';
      }
      const fc = String(p.formatoCarta ?? 'a3').trim().toLowerCase();
      if (fc !== 'a3' && fc !== 'a4') {
        return "Formato carta nel profilo stampante non valido (ammessi 'a3' o 'a4').";
      }
      if (p.offsetMmX !== undefined && (!Number.isFinite(Number(p.offsetMmX)) || Math.abs(Number(p.offsetMmX)) > 100)) {
        return 'Offset X del profilo stampante fuori intervallo (-100..100 mm).';
      }
      if (p.offsetMmY !== undefined && (!Number.isFinite(Number(p.offsetMmY)) || Math.abs(Number(p.offsetMmY)) > 100)) {
        return 'Offset Y del profilo stampante fuori intervallo (-100..100 mm).';
      }
      if (
        p.scalaPercent !== undefined &&
        (!Number.isFinite(Number(p.scalaPercent)) || Number(p.scalaPercent) < 25 || Number(p.scalaPercent) > 250)
      ) {
        return 'Scala % del profilo stampante fuori intervallo (25..250%).';
      }
    }
  }
  if (patch.settings !== undefined) {
    if (!patch.settings || typeof patch.settings !== 'object' || Array.isArray(patch.settings)) {
      return 'Oggetto impostazioni (settings) non valido.';
    }
    for (const sub of ['cdm', 'csm', 'general', 'quadratura']) {
      if (
        patch.settings[sub] !== undefined &&
        (!patch.settings[sub] || typeof patch.settings[sub] !== 'object' || Array.isArray(patch.settings[sub]))
      ) {
        return `Sezione settings.${sub} non valida.`;
      }
    }
  }
  if (patch.catalogs !== undefined) {
    if (!patch.catalogs || typeof patch.catalogs !== 'object' || Array.isArray(patch.catalogs)) {
      return 'Oggetto anagrafiche (catalogs) non valido.';
    }
    const allowedCatalogKeys = {
      specie: 'nome',
      destinatari: 'nome',
      fornitoriZone: 'zona',
      sigleDdr: 'sigla',
    };
    for (const [k, v] of Object.entries(patch.catalogs)) {
      if (!Object.prototype.hasOwnProperty.call(allowedCatalogKeys, k)) {
        return `Catalogo anagrafico "${k}" non riconosciuto.`;
      }
      const reqField = allowedCatalogKeys[k];
      if (
        !Array.isArray(v) ||
        v.length > 5000 ||
        v.some((item) => !item || typeof item !== 'object' || Array.isArray(item) || typeof item[reqField] !== 'string')
      ) {
        return `Struttura voci non valida nel catalogo "${k}".`;
      }
    }
  }
  return null;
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

      // Healthcheck per avvio .bat e monitoraggio locale (B2: niente porta/host con autenticazione attiva)
      if (req.method === 'GET' && pathname === '/health') {
        if (isAuthEnabled()) {
          return sendJson(res, 200, { ok: true });
        }
        return sendJson(res, 200, { ok: true, status: 'ok', port: activePort, host: activeHost });
      }

      // --- API AUTENTICAZIONE & MULTI-POSTAZIONE (3.5) ---
      if (pathname === '/api/auth/status' && req.method === 'GET') {
        const authUser = getAuthenticatedUser(req);
        return sendJson(res, 200, {
          ok: true,
          authEnabled: isAuthEnabled(),
          lanEnabled: Boolean(appConfig.rete?.abilitaLan),
          isHttps,
          insecureHttpLan: Boolean(insecureHttpLan),
          needsBootstrap: isAuthEnabled() && users.length === 0,
          firstRunWizardNeeded: isFirstRunWizardNeeded(),
          hasAdminUser: users.some((u) => u.ruolo === 'admin' && u.attivo !== false),
          user: sanitizeUser(authUser),
        });
      }

      // M6: Wizard di sicurezza al primo avvio (scelta consigliata: attivare autenticazione e creare admin;
      // scelta alternativa: mantenere auth disattivata registrando esplicitamente l'opzione nell'audit log)
      if (pathname === '/api/security/wizard-choice' && req.method === 'POST') {
        const clientIp = req.socket?.remoteAddress || '';
        if (!isLoopbackAddress(clientIp)) {
          return sendJson(res, 403, {
            ok: false,
            error:
              'Il wizard di configurazione iniziale è consentito esclusivamente dalla postazione locale (127.0.0.1).',
          });
        }
        const payload = await readJsonObject(req);
        const mode = String(payload.mode || '').trim();

        if (mode === 'enable_auth') {
          if (users.length > 0) {
            return sendJson(res, 409, {
              ok: false,
              error: 'Esiste già almeno un utente registrato: accedi o usa le impostazioni amministratore.',
            });
          }
          return await commitMutation(
            { touchState: false, touchConfig: true, touchUsers: true },
            async ({ draftConfig, draftUsers, queueAudit, abort }) => {
              if (draftUsers.length > 0) {
                return abort(sendJson(res, 409, { error: 'Il primo amministratore è già stato configurato.' }));
              }
              const val = await validateNewUserPayloadAsync({ ...payload, ruolo: 'admin' }, draftUsers);
              if (!val.ok) return abort(sendJson(res, 422, { ok: false, error: val.error }));

              draftUsers.push(val.user);
              draftConfig.rete = {
                ...(draftConfig.rete || {}),
                richiediAutenticazione: true,
              };

              const nextWiz = {
                completedAt: new Date().toISOString(),
                mode: 'enable_auth',
                operatore: val.user.nomeCompleto,
              };
              await atomicWriteText(
                path.join(dataDir, WIZARD_STATE_FILE),
                JSON.stringify(nextWiz, null, 2) + '\n'
              );

              queueAudit({
                utente: val.user.nomeCompleto,
                azione: 'WIZARD_ATTIVAZIONE_AUTENTICAZIONE',
                operatoreVerificato: true,
                dettagli: { username: val.user.username, ruolo: 'admin' },
              });

              return {
                afterCommit: () => {
                  wizardState = nextWiz;
                },
                respond: () => {
                  const sess = authSessions.createSession(
                    val.user.id,
                    draftConfig.rete?.sessioneDurataOre || 12,
                    draftConfig.rete?.sessioneInattivitaMinuti || 30
                  );
                  res.writeHead(201, {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Set-Cookie': buildSessionCookie(sess.token, sess.maxAgeSeconds),
                    'Cache-Control': 'no-store',
                  });
                  return res.end(
                    JSON.stringify({
                      ok: true,
                      authEnabled: true,
                      user: sanitizeUser(val.user),
                    })
                  );
                },
              };
            }
          );
        }

        if (mode === 'keep_auth_disabled') {
          if (isAuthEnabled()) {
            return sendJson(res, 409, {
              ok: false,
              error: 'L’autenticazione è già attiva: per modificarla utilizza la configurazione amministratore.',
            });
          }
          const opCheck = requireValidOperatoreForWrite(req, res, payload);
          if (!opCheck.ok) return;

          if (payload.unlockPassword !== undefined && String(payload.unlockPassword).length > 0) {
            if (!forzaturaUnlockRecord) {
              const unlockVal = validateUnlockPasswordChoice(payload.unlockPassword);
              if (!unlockVal.ok) {
                return sendJson(res, 422, { ok: false, error: unlockVal.error });
              }
              const rec = await saveForzaturaUnlockPassword(payload.unlockPassword, {
                dataDir,
                updatedBy: opCheck.operatore,
              });
              forzaturaUnlockRecord = rec;
            }
          }

          const nextWiz = {
            completedAt: new Date().toISOString(),
            mode: 'keep_auth_disabled',
            operatore: opCheck.operatore,
          };
          await atomicWriteText(
            path.join(dataDir, WIZARD_STATE_FILE),
            JSON.stringify(nextWiz, null, 2) + '\n'
          );
          wizardState = nextWiz;

          await recordAuditEvents({
            utente: opCheck.operatore,
            azione: 'SCELTA_AUTH_DISATTIVATA',
            operatoreVerificato: false,
            motivo:
              'Scelta esplicita al wizard di primo avvio di mantenere l’autenticazione utenti disattivata su postazione locale',
            dettagli: {
              ip: clientIp,
              forzaturaConfigured: Boolean(forzaturaUnlockRecord),
            },
          });

          return sendJson(res, 200, {
            ok: true,
            authEnabled: false,
            firstRunWizardNeeded: false,
            forzaturaConfigured: Boolean(forzaturaUnlockRecord),
          });
        }

        return sendJson(res, 400, {
          ok: false,
          error: "Modalità wizard non valida (atteso 'enable_auth' oppure 'keep_auth_disabled').",
        });
      }

      if (pathname === '/api/auth/bootstrap' && req.method === 'POST') {
        const clientIp = req.socket?.remoteAddress || '';
        if (!isLoopbackAddress(clientIp)) {
          return sendJson(res, 403, {
            ok: false,
            error:
              'La creazione del primo amministratore è consentita esclusivamente dalla postazione server locale (127.0.0.1).',
          });
        }
        if (users.length > 0) {
          return sendJson(res, 409, { error: 'Il primo amministratore è già stato configurato.' });
        }
        const payload = await readJsonObject(req);

        return await commitMutation(
          { touchState: false, touchUsers: true },
          async ({ draftUsers, queueAudit, abort }) => {
            if (draftUsers.length > 0) {
              return abort(sendJson(res, 409, { error: 'Il primo amministratore è già stato configurato.' }));
            }
            const val = await validateNewUserPayloadAsync({ ...payload, ruolo: 'admin' }, draftUsers);
            if (!val.ok) return abort(sendJson(res, 422, { error: val.error }));

            draftUsers.push(val.user);
            queueAudit({
              utente: val.user.nomeCompleto,
              azione: 'CREAZIONE_UTENTE_ADMIN',
              operatoreVerificato: true,
              dettagli: { username: val.user.username, ruolo: 'admin' },
            });
            return {
              respond: () => {
                authSessions.destroySession(req);
                const sess = authSessions.createSession(
                  val.user.id,
                  appConfig.rete?.sessioneDurataOre || 12,
                  appConfig.rete?.sessioneInattivitaMinuti || 30
                );
                res.writeHead(201, {
                  'Content-Type': 'application/json; charset=utf-8',
                  'Set-Cookie': buildSessionCookie(sess.token, sess.maxAgeSeconds),
                  'Cache-Control': 'no-store',
                });
                return res.end(
                  JSON.stringify({ ok: true, user: sanitizeUser(val.user) })
                );
              },
            };
          }
        );
      }

      if (pathname === '/api/auth/login' && req.method === 'POST') {
        const clientIp = req.socket?.remoteAddress || 'unknown';
        const payload = await readJsonObject(req);
        const uname = String(payload.username ?? '').trim().toLowerCase();
        const pwd = typeof payload.password === 'string' ? payload.password : '';

        const rl = authSessions.checkRateLimit(clientIp, uname);
        if (rl.blocked) {
          res.setHeader('Retry-After', String(rl.retryAfterSec));
          return sendJson(res, 429, {
            error: `Troppi tentativi di accesso errati. Riprova tra ${rl.retryAfterSec} secondi.`,
          });
        }

        // Ricerca inclusiva anche di eventuali utenti disattivati per messaggio e tempo identici (M7)
        const rawUser = users.find((u) => u.username === uname);
        const pwdValid = await verifyUserPasswordConstantTimeAsync(pwd, rawUser);

        if (!pwdValid || !rawUser || rawUser.attivo === false) {
          authSessions.recordFailedLogin(clientIp, uname);
          const auditSlot = authSessions.consumeFailedLoginAuditSlot(
            clientIp,
            uname,
            loginAuditThrottleMs
          );
          if (auditSlot.shouldWrite) {
            await recordAuditEvents({
              utente: uname.slice(0, 60) || 'sconosciuto',
              azione: 'LOGIN_FALLITO',
              operatoreVerificato: false,
              dettagli: {
                ip: clientIp,
                tentativiAggregati: auditSlot.aggregatedAttempts,
              },
            });
          }
          return sendJson(res, 401, { error: 'Username o password non corretti.' });
        }

        authSessions.clearFailedLogins(clientIp, uname);

        // Rehash trasparente al login se l'hash salvato è v1 o ha parametri scrypt inferiori a N=32768 (M7)
        if (needsPasswordRehash(rawUser)) {
          await commitMutation({ touchState: false, touchUsers: true }, async ({ draftUsers }) => {
            const target = draftUsers.find((u) => u.id === rawUser.id);
            if (target) {
              const upgraded = await hashPasswordAsync(pwd);
              target.passwordSalt = upgraded.salt;
              target.passwordHash = upgraded.hash;
              target.hashVersion = upgraded.hashVersion;
              target.scryptParams = upgraded.scryptParams;
            }
          });
        }

        const freshUser = users.find((u) => u.id === rawUser.id) || rawUser;
        // Rigenera sempre un nuovo token di sessione distruggendo l'eventuale sessione precedente (M7)
        authSessions.destroySession(req);
        const sess = authSessions.createSession(
          freshUser.id,
          appConfig.rete?.sessioneDurataOre || 12,
          appConfig.rete?.sessioneInattivitaMinuti || 30
        );
        await recordAuditEvents({
          utente: freshUser.nomeCompleto || freshUser.username,
          azione: 'LOGIN_UTENTE',
          operatoreVerificato: true,
          dettagli: { username: freshUser.username, ruolo: freshUser.ruolo, ip: clientIp },
        });
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Set-Cookie': buildSessionCookie(sess.token, sess.maxAgeSeconds),
          'Cache-Control': 'no-store',
        });
        return res.end(JSON.stringify({ ok: true, user: sanitizeUser(freshUser) }));
      }

      if (pathname === '/api/auth/logout' && req.method === 'POST') {
        const authUser = getAuthenticatedUser(req);
        authSessions.destroySession(req);
        if (authUser) {
          await recordAuditEvents({
            utente: authUser.nomeCompleto || authUser.username,
            azione: 'LOGOUT_UTENTE',
            operatoreVerificato: true,
            dettagli: { username: authUser.username },
          });
        }
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Set-Cookie': buildSessionCookie('', 0),
          'Cache-Control': 'no-store',
        });
        return res.end(JSON.stringify({ ok: true }));
      }

      // M7: Logout globale per utente (invalida tutte le sessioni attive su tutti i browser/dispositivi)
      if (pathname === '/api/auth/logout-all' && req.method === 'POST') {
        const acc = requireAccess(req, res, 'read', { allowPendingPasswordChange: true });
        if (!acc.ok) return;
        const payload = await readJsonObject(req, { optional: true });
        const authUser = acc.user;
        if (!authUser) {
          return sendJson(res, 200, { ok: true, revokedCount: 0 });
        }
        const requestedUserId =
          payload?.userId && authUser.ruolo === 'admin' ? String(payload.userId) : authUser.id;
        const revokedCount = authSessions.revokeUserSessions(requestedUserId);
        await recordAuditEvents({
          utente: authUser.nomeCompleto || authUser.username,
          azione: 'LOGOUT_GLOBALE_UTENTE',
          operatoreVerificato: true,
          dettagli: {
            targetUserId: requestedUserId,
            revokedSessions: revokedCount,
          },
        });
        const headers = {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        };
        if (requestedUserId === authUser.id) {
          headers['Set-Cookie'] = buildSessionCookie('', 0);
        }
        res.writeHead(200, headers);
        return res.end(JSON.stringify({ ok: true, revokedCount }));
      }

      // M7: Cambio password personale (richiede obbligatoriamente la password attuale)
      if (pathname === '/api/auth/change-password' && req.method === 'POST') {
        if (!isAuthEnabled()) {
          return sendJson(res, 409, {
            ok: false,
            error: 'L’autenticazione utenti non è attiva.',
          });
        }
        const acc = requireAccess(req, res, 'read', { allowPendingPasswordChange: true });
        if (!acc.ok || !acc.user) return;
        const payload = await readJsonObject(req);
        const currentPassword = typeof payload.currentPassword === 'string' ? payload.currentPassword : '';
        const newPassword = typeof payload.newPassword === 'string' ? payload.newPassword : '';
        const targetUser = users.find((u) => u.id === acc.user.id);
        if (!targetUser) {
          return sendJson(res, 404, { ok: false, error: 'Utente non trovato.' });
        }
        if (!(await verifyUserPasswordConstantTimeAsync(currentPassword, targetUser))) {
          await recordAuditEvents({
            utente: targetUser.nomeCompleto || targetUser.username,
            azione: 'CAMBIO_PASSWORD_FALLITO',
            operatoreVerificato: true,
            motivo: 'Password attuale non corretta',
            dettagli: { username: targetUser.username },
          });
          return sendJson(res, 403, {
            ok: false,
            code: 'PASSWORD_ATTUALE_ERRATA',
            error: 'La password attuale inserita non è corretta.',
          });
        }
        if (newPassword === currentPassword) {
          return sendJson(res, 422, {
            ok: false,
            error: 'La nuova password deve essere diversa dalla password attuale.',
          });
        }
        const pol = validatePasswordPolicy(newPassword, {
          username: targetUser.username,
          nomeCompleto: targetUser.nomeCompleto,
        });
        if (!pol.ok) {
          return sendJson(res, 422, { ok: false, error: pol.error });
        }

        return await commitMutation(
          { touchState: false, touchUsers: true },
          async ({ draftUsers, queueAudit, abort }) => {
            const u = draftUsers.find((x) => x.id === targetUser.id);
            if (!u) return abort(sendJson(res, 404, { ok: false, error: 'Utente non trovato.' }));
            const hashed = await hashPasswordAsync(newPassword);
            u.passwordSalt = hashed.salt;
            u.passwordHash = hashed.hash;
            u.hashVersion = hashed.hashVersion;
            u.scryptParams = hashed.scryptParams;
            u.mustChangePassword = false;

            queueAudit({
              utente: u.nomeCompleto || u.username,
              azione: 'CAMBIO_PASSWORD_UTENTE',
              operatoreVerificato: true,
              dettagli: { username: u.username },
            });

            return {
              afterCommit: () => {
                authSessions.revokeUserSessions(u.id);
              },
              respond: () => {
                const sess = authSessions.createSession(
                  u.id,
                  appConfig.rete?.sessioneDurataOre || 12,
                  appConfig.rete?.sessioneInattivitaMinuti || 30
                );
                res.writeHead(200, {
                  'Content-Type': 'application/json; charset=utf-8',
                  'Set-Cookie': buildSessionCookie(sess.token, sess.maxAgeSeconds),
                  'Cache-Control': 'no-store',
                });
                return res.end(JSON.stringify({ ok: true, user: sanitizeUser(u) }));
              },
            };
          }
        );
      }

      // M7: Gestione esplicita di token API revocabili (separati dalla sessione browser)
      if (pathname === '/api/auth/api-tokens') {
        if (!requireAccess(req, res, 'admin').ok) return;
        if (req.method === 'GET') {
          return sendJson(res, 200, {
            ok: true,
            tokens: apiTokens.map(sanitizeApiTokenMeta),
          });
        }
        if (req.method === 'POST') {
          const payload = await readJsonObject(req);
          const reauth = await authorizeForzaturaOperation({
            req,
            res,
            payload,
            requireMotivo: false,
            scopeKey: 'api-tokens:create',
          });
          if (!reauth.ok) return;
          reauth.consumeDualApproval();

          const owner = getAuthenticatedUser(req);
          if (!owner) {
            return sendJson(res, 401, { ok: false, error: 'Autenticazione richiesta.' });
          }
          const { rawToken, record } = createExplicitApiToken({
            user: owner,
            label: payload.label || 'Integrazione API',
            expiresInDays: payload.expiresInDays || 90,
            nowMs: authClockFn(),
          });
          await withStoreLock(dataDir, async () => {
            const nextList = [...apiTokens, record];
            await saveApiTokens(nextList, dataDir);
            apiTokens = nextList;
          });
          await recordAuditEvents({
            utente: owner.nomeCompleto || owner.username,
            azione: 'CREAZIONE_API_TOKEN',
            operatoreVerificato: true,
            dettagli: sanitizeApiTokenMeta(record),
          });
          return sendJson(res, 201, {
            ok: true,
            apiToken: rawToken,
            tokenMeta: sanitizeApiTokenMeta(record),
          });
        }
      }

      const apiTokenDelMatch = /^\/api\/auth\/api-tokens\/([^/]+)$/.exec(pathname);
      if (apiTokenDelMatch && req.method === 'DELETE') {
        const acc = requireAccess(req, res, 'admin');
        if (!acc.ok) return;
        const tokId = apiTokenDelMatch[1];
        let revokedMeta = null;
        await withStoreLock(dataDir, async () => {
          const idx = apiTokens.findIndex((t) => t.id === tokId && !t.revokedAt);
          if (idx === -1) return;
          const nextList = structuredClone(apiTokens);
          nextList[idx].revokedAt = new Date(authClockFn()).toISOString();
          await saveApiTokens(nextList, dataDir);
          apiTokens = nextList;
          revokedMeta = sanitizeApiTokenMeta(nextList[idx]);
        });
        if (!revokedMeta) {
          return sendJson(res, 404, { ok: false, error: 'Token API non trovato o già revocato.' });
        }
        await recordAuditEvents({
          utente: acc.user?.nomeCompleto || acc.user?.username || 'Amministratore',
          azione: 'REVOCA_API_TOKEN',
          operatoreVerificato: Boolean(acc.user),
          dettagli: revokedMeta,
        });
        return sendJson(res, 200, { ok: true, tokenMeta: revokedMeta });
      }

      // Moduli ES puri condivisi tra server e browser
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

      // Controllo accesso centralizzato per tutte le API quando l'autenticazione multi-postazione è attiva (3.5 + M7)
      if (pathname.startsWith('/api/')) {
        const allowPendingChange = req.method === 'GET' && pathname === '/api/state';
        if (!requireAccess(req, res, 'read', { allowPendingPasswordChange: allowPendingChange }).ok) return;
      }

      // --- API CREDENZIALE DI FORZATURA, SETUP/CAMBIO PASSWORD DI SBLOCCO E DOPPIO CONSENSO (A5) ---
      if (pathname === '/api/forzatura/status' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          configured: Boolean(forzaturaUnlockRecord),
          authEnabled: isAuthEnabled(),
          policy: appConfig.forzatura || {
            ruoliAutorizzati: ['admin'],
            doppioConsenso: { abilitato: false, minutiValidita: 10 },
          },
        });
      }

      if (pathname === '/api/forzatura/setup' && req.method === 'POST') {
        const clientIp = req.socket?.remoteAddress || '';
        if (isAuthEnabled()) {
          if (!requireAccess(req, res, 'admin').ok) return;
        } else if (!isLoopbackAddress(clientIp)) {
          return sendJson(res, 403, {
            ok: false,
            error:
              'La configurazione iniziale della credenziale di sblocco è consentita esclusivamente dalla postazione locale (127.0.0.1).',
          });
        }
        if (forzaturaUnlockRecord) {
          return sendJson(res, 409, {
            ok: false,
            code: 'FORZATURA_GIA_CONFIGURATA',
            error:
              'La credenziale di sblocco è già configurata. Usa la procedura di modifica fornendo la credenziale attuale.',
          });
        }
        const payload = await readJsonObject(req);
        const operatore = resolveOperatore(req, payload) || 'Amministratore';
        const val = validateUnlockPasswordChoice(payload.password);
        if (!val.ok) {
          return sendJson(res, 422, { ok: false, error: val.error });
        }
        const saved = await withStoreLock(dataDir, async () => {
          const currentOnDisk = loadForzaturaConfigSync(dataDir);
          if (currentOnDisk) return null;
          const rec = await saveForzaturaUnlockPassword(payload.password, {
            dataDir,
            updatedBy: operatore,
          });
          forzaturaUnlockRecord = rec;
          return rec;
        });
        if (!saved) {
          return sendJson(res, 409, {
            ok: false,
            code: 'FORZATURA_GIA_CONFIGURATA',
            error: 'La credenziale di sblocco è già stata configurata.',
          });
        }
        await recordAuditEvents({
          utente: operatore,
          azione: 'CONFIGURAZIONE_PASSWORD_SBLOCCO',
          motivo: 'Impostazione iniziale della credenziale amministrativa di sblocco forzature',
        });
        return sendJson(res, 201, { ok: true, configured: true });
      }

      if (pathname === '/api/forzatura/change' && req.method === 'POST') {
        if (isAuthEnabled()) {
          if (!requireAccess(req, res, 'admin').ok) return;
        }
        if (!forzaturaUnlockRecord) {
          return sendJson(res, 404, {
            ok: false,
            code: 'FORZATURA_NON_CONFIGURATA',
            error: 'Nessuna credenziale di sblocco configurata: esegui prima la configurazione iniziale.',
          });
        }
        const payload = await readJsonObject(req);
        const operatore = resolveOperatore(req, payload) || 'Amministratore';
        const clientIp = req.socket?.remoteAddress || 'unknown';
        const rlKeys = [`ip:${clientIp}`, `op:${operatore.toLowerCase()}`];
        const rl = forzaturaLimiter.checkKeys(rlKeys);
        if (rl.blocked) {
          res.setHeader('Retry-After', String(rl.retryAfterSec));
          return sendJson(res, 429, {
            ok: false,
            code: rl.persistent ? 'FORZATURA_BLOCCO_PERSISTENTE' : 'FORZATURA_TROPPI_TENTATIVI',
            error: rl.persistent
              ? 'Modifica bloccata in modo persistente fino al riavvio del server.'
              : `Troppi tentativi errati. Riprova tra ${rl.retryAfterSec} secondi.`,
          });
        }
        if (!(await verifyUnlockRecordConstantTimeAsync(payload.currentPassword, forzaturaUnlockRecord))) {
          forzaturaLimiter.recordFailure(rlKeys);
          await recordAuditEvents({
            utente: operatore,
            azione: 'FORZATURA_PASSWORD_ERRATA',
            motivo: 'Credenziale attuale errata durante tentativo di cambio credenziale di sblocco',
          });
          return sendJson(res, 403, {
            ok: false,
            code: 'PASSWORD_FORZATURA_ERRATA',
            error: 'Credenziale attuale non corretta.',
          });
        }
        forzaturaLimiter.recordSuccess(rlKeys);
        const val = validateUnlockPasswordChoice(payload.newPassword);
        if (!val.ok) {
          return sendJson(res, 422, { ok: false, error: val.error });
        }
        await withStoreLock(dataDir, async () => {
          forzaturaUnlockRecord = await saveForzaturaUnlockPassword(payload.newPassword, {
            dataDir,
            updatedBy: operatore,
          });
        });
        await recordAuditEvents({
          utente: operatore,
          azione: 'MODIFICA_PASSWORD_SBLOCCO',
          motivo: 'Aggiornamento esplicito della credenziale amministrativa di sblocco',
        });
        return sendJson(res, 200, { ok: true, configured: true });
      }

      if (pathname === '/api/forzatura/dual-approve' && req.method === 'POST') {
        if (!isAuthEnabled()) {
          return sendJson(res, 400, {
            ok: false,
            error: 'Il doppio consenso richiede la modalità con autenticazione utenti attiva.',
          });
        }
        const access = requireAccess(req, res, 'admin');
        if (!access.ok) return;
        const payload = await readJsonObject(req);
        const approver = access.user;
        const clientIp = req.socket?.remoteAddress || 'unknown';
        const rlKeys = [`ip:${clientIp}`, `user:${approver.username}`];
        const rl = forzaturaLimiter.checkKeys(rlKeys);
        if (rl.blocked) {
          res.setHeader('Retry-After', String(rl.retryAfterSec));
          return sendJson(res, 429, {
            ok: false,
            code: rl.persistent ? 'FORZATURA_BLOCCO_PERSISTENTE' : 'FORZATURA_TROPPI_TENTATIVI',
            error: `Troppi tentativi errati. Riprova tra ${rl.retryAfterSec} secondi.`,
          });
        }
        if (!(await verifyUserPasswordConstantTimeAsync(payload.password, approver))) {
          forzaturaLimiter.recordFailure(rlKeys);
          await recordAuditEvents({
            utente: approver.nomeCompleto || approver.username,
            azione: 'FORZATURA_PASSWORD_ERRATA',
            motivo: 'Password errata durante conferma doppio consenso',
            dettagli: { username: approver.username, ip: clientIp },
          });
          return sendJson(res, 403, {
            ok: false,
            code: 'PASSWORD_FORZATURA_ERRATA',
            error: 'Password amministratore non corretta.',
          });
        }
        forzaturaLimiter.recordSuccess(rlKeys);
        const approvalId = String(payload.approvalId || '').trim();
        const result = dualConsensus.approveRequest({ approvalId, approverUser: approver });
        if (!result.ok) {
          return sendJson(res, result.status, {
            ok: false,
            code: result.code,
            error: result.error,
          });
        }
        await recordAuditEvents({
          utente: approver.nomeCompleto || approver.username,
          azione: 'FORZATURA_DOPPIO_CONSENSO_APPROVATO',
          motivo: result.record.motivo,
          dettagli: {
            approvalId,
            requestedBy: result.record.requestedByUsername,
            approvedBy: approver.username,
            scopeKey: result.record.scopeKey,
          },
        });
        return sendJson(res, 200, {
          ok: true,
          approvalId,
          approvedBy: sanitizeUser(approver),
        });
      }

      if (pathname === '/api/forzatura/verify' && req.method === 'POST') {
        const payload = await readJsonObject(req, { optional: true });
        const neededPerm =
          payload.registro === 'csm'
            ? 'write_csm'
            : payload.registro === 'cdm'
              ? 'write_cdm'
              : 'write_any';
        if (!requireAccess(req, res, neededPerm).ok) return;
        const hasMotivo = payload.motivo !== undefined && String(payload.motivo).trim() !== '';
        const authRes = await authorizeForzaturaOperation({
          req,
          res,
          payload,
          rawMotivo: payload.motivo,
          requireMotivo: hasMotivo,
          scopeKey: `verify:${payload.registro || 'any'}:${payload.idRiga || 'any'}`,
          registro: payload.registro || null,
          idRiga: payload.idRiga || null,
        });
        if (!authRes.ok) return;
        return sendJson(res, 200, {
          ok: true,
          dualConsensusRequired: Boolean(
            isAuthEnabled() && appConfig.forzatura?.doppioConsenso?.abilitato
          ),
        });
      }

      const resolveTargetVolume = (type, volumeIdParam = '') => {
        if (volumeIdParam === 'all') return null;
        if (volumeIdParam) return getVolumeById(state, volumeIdParam);
        return (
          getActiveOpenVolume(state, type) ||
          (state.volumes || []).filter((v) => v.tipo === type).slice(-1)[0] ||
          null
        );
      };

      // --- API CONFIGURAZIONE AZIENDA E FRONTESPIZIO (3.1 + B2 maschera percorsi ai non-admin) ---
      if (pathname === '/api/config') {
        if (req.method === 'GET') {
          return sendJson(res, 200, { ok: true, config: sanitizeConfigForClient(appConfig, req) });
        }
        if (req.method === 'PUT') {
          if (!requireAccess(req, res, 'admin').ok) return;
          const payload = await readJsonObject(req);
          if (!isAuthEnabled()) {
            const cfgAuth = await authorizeForzaturaOperation({
              req,
              res,
              payload,
              requireMotivo: false,
              scopeKey: 'config:put',
            });
            if (!cfgAuth.ok) return;
            cfgAuth.consumeDualApproval();
          }
          const badCfgKeys = validateConfigWhitelistKeys(payload);
          if (badCfgKeys.length > 0) {
            return sendJson(res, 422, {
              ok: false,
              code: 'CAMPO_NON_AMMESSO',
              disallowedFields: badCfgKeys,
              error: `Campi di sistema o non ammessi nella configurazione: ${badCfgKeys.join(', ')}.`,
            });
          }
          const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
          if (!opCheck.ok) return;
          const val = validateAndNormalizeConfig(payload, appConfig);
          if (!val.ok) {
            return sendJson(res, 422, {
              ok: false,
              error: 'Correggi i campi non validi nelle Impostazioni.',
              errors: val.errors,
            });
          }
          const wantsAuth = Boolean(val.config.rete.abilitaLan || val.config.rete.richiediAutenticazione);
          const hasActiveAdmin = users.some((u) => u.ruolo === 'admin' && u.attivo !== false);
          if (wantsAuth && !hasActiveAdmin) {
            return sendJson(res, 422, {
              ok: false,
              error:
                'Prima di attivare l’accesso LAN o l’autenticazione, crea almeno un utente con ruolo Amministratore nella sezione Utenti.',
            });
          }
          const operatore = opCheck.operatore;
          return await commitMutation(
            { touchState: !readOnlyCorrupt, touchConfig: true },
            async ({ draftState, draftConfig, queueAudit, skipSave }) => {
              const prima = structuredClone(draftConfig);
              Object.assign(draftConfig, val.config);

              // Aggiorna la pagina finale del volume aperto se paginePerVolume è cambiato e contiene le righe già presenti
              let stateTouched = false;
              if (!readOnlyCorrupt) {
                for (const reg of ['cdm', 'csm']) {
                  const openV = getActiveOpenVolume(draftState, reg);
                  if (openV) {
                    const listKey = reg === 'cdm' ? 'cdmRows' : 'csmRows';
                    const used = draftState[listKey].filter((r) => r.volumeId === openV.id).length;
                    const minPagesNeeded = Math.max(1, Math.ceil(used / REGISTER_GEOMETRY[reg].rowsPerPage));
                    const targetPages = Math.max(minPagesNeeded, draftConfig.registri[reg].paginePerVolume);
                    const newEnd = openV.paginaIniziale + targetPages - 1;
                    if (openV.paginaFinale !== newEnd) {
                      openV.paginaFinale = newEnd;
                      stateTouched = true;
                    }
                  }
                }
              }
              if (!stateTouched) {
                skipSave({ state: true });
              }

              queueAudit({
                utente: operatore,
                azione: 'MODIFICA_CONFIGURAZIONE',
                prima,
                dopo: structuredClone(draftConfig),
              });
              return {
                respond: ({ state: committedState, appConfig: committedCfg }) =>
                  sendJson(res, 200, {
                    ok: true,
                    config: committedCfg,
                    volumesSummary: buildVolumesSummary(committedState, committedCfg),
                  }),
              };
            }
          );
        }
      }

      // --- API GESTIONE UTENTI E RUOLI (3.5 + M6) ---
      if (pathname === '/api/users') {
        if (!requireAccess(req, res, 'admin').ok) return;
        if (req.method === 'GET') {
          if (!isAuthEnabled()) {
            const usrGetAuth = await authorizeForzaturaOperation({
              req,
              res,
              payload: {},
              requireMotivo: false,
              allowPayloadPasswordField: false,
              scopeKey: 'users:get',
            });
            if (!usrGetAuth.ok) return;
            usrGetAuth.consumeDualApproval();
          }
          return sendJson(res, 200, { ok: true, users: users.map(sanitizeUser) });
        }
        if (req.method === 'POST') {
          const payload = await readJsonObject(req);
          if (!isAuthEnabled()) {
            const usrPostAuth = await authorizeForzaturaOperation({
              req,
              res,
              payload,
              requireMotivo: false,
              allowPayloadPasswordField: false,
              scopeKey: 'users:post',
            });
            if (!usrPostAuth.ok) return;
            usrPostAuth.consumeDualApproval();
          }
          const badUserKeys = findDisallowedObjectKeys(payload, USER_POST_ALLOWED_KEYS);
          if (badUserKeys.length > 0) {
            return sendJson(res, 422, {
              ok: false,
              code: 'CAMPO_NON_AMMESSO',
              disallowedFields: badUserKeys,
              error: `Campi non ammessi nella creazione utente: ${badUserKeys.join(', ')}.`,
            });
          }
          const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
          if (!opCheck.ok) return;
          const operatore = opCheck.operatore;

          return await commitMutation(
            { touchState: false, touchUsers: true },
            async ({ draftUsers, queueAudit, abort }) => {
              const val = await validateNewUserPayloadAsync(payload, draftUsers);
              if (!val.ok) return abort(sendJson(res, 422, { ok: false, error: val.error }));
              draftUsers.push(val.user);
              queueAudit({
                utente: operatore,
                azione: 'CREAZIONE_UTENTE',
                dettagli: sanitizeUser(val.user),
              });
              return {
                respond: ({ users: committedUsers }) =>
                  sendJson(res, 201, {
                    ok: true,
                    user: sanitizeUser(val.user),
                    users: committedUsers.map(sanitizeUser),
                  }),
              };
            }
          );
        }
      }

      const userItemMatch = /^\/api\/users\/([^/]+)$/.exec(pathname);
      if (userItemMatch && req.method === 'PATCH') {
        if (!requireAccess(req, res, 'admin').ok) return;
        const targetId = userItemMatch[1];
        const patch = await readJsonObject(req);
        if (!isAuthEnabled()) {
          const usrPatchAuth = await authorizeForzaturaOperation({
            req,
            res,
            payload: patch,
            requireMotivo: false,
            allowPayloadPasswordField: false,
            scopeKey: `users:patch:${targetId}`,
          });
          if (!usrPatchAuth.ok) return;
          usrPatchAuth.consumeDualApproval();
        }
        const badPatchKeys = findDisallowedObjectKeys(patch, USER_PATCH_ALLOWED_KEYS);
        if (badPatchKeys.length > 0) {
          return sendJson(res, 422, {
            ok: false,
            code: 'CAMPO_NON_AMMESSO',
            disallowedFields: badPatchKeys,
            error: `Campi di sistema o non ammessi nella modifica utente: ${badPatchKeys.join(', ')}.`,
          });
        }
        if (patch.ruolo !== undefined && !VALID_ROLES.includes(patch.ruolo)) {
          return sendJson(res, 422, {
            ok: false,
            code: 'RUOLO_NON_VALIDO',
            error: `Ruolo utente non valido: "${String(patch.ruolo)}".`,
          });
        }
        const opCheck = requireValidOperatoreForWrite(req, res, patch, urlObj);
        if (!opCheck.ok) return;
        const operatore = opCheck.operatore;

        return await commitMutation(
          { touchState: false, touchUsers: true },
          async ({ draftUsers, queueAudit, abort }) => {
            const u = draftUsers.find((x) => x.id === targetId);
            if (!u) return abort(sendJson(res, 404, { error: 'Utente non trovato.' }));

            const nextRole = patch.ruolo !== undefined ? patch.ruolo : u.ruolo;
            const nextActive = patch.attivo !== undefined ? Boolean(patch.attivo) : u.attivo !== false;
            const remainingAdmins = draftUsers.filter(
              (x) =>
                x.id !== targetId &&
                x.ruolo === 'admin' &&
                x.attivo !== false
            ).length;

            if ((nextRole !== 'admin' || !nextActive) && u.ruolo === 'admin' && remainingAdmins === 0) {
              return abort(
                sendJson(res, 409, {
                  error: 'Impossibile disattivare o declassare l’unico utente Amministratore attivo.',
                })
              );
            }

            let shouldRevokeSessions = false;
            if (patch.nomeCompleto !== undefined) {
              const cleanFullName = sanitizeOperatoreName(patch.nomeCompleto);
              u.nomeCompleto = cleanFullName || u.username;
            }
            if (patch.ruolo !== undefined && ROLE_LABELS_IT[patch.ruolo]) {
              u.ruolo = patch.ruolo;
            }
            if (patch.attivo !== undefined) {
              u.attivo = Boolean(patch.attivo);
              if (!u.attivo) shouldRevokeSessions = true;
            }
            if (patch.newPassword !== undefined && String(patch.newPassword).length > 0) {
              const pwdPol = validatePasswordPolicy(patch.newPassword, {
                username: u.username,
                nomeCompleto: u.nomeCompleto,
              });
              if (!pwdPol.ok) {
                return abort(sendJson(res, 422, { error: pwdPol.error }));
              }
              const { salt, hash, hashVersion, scryptParams } = await hashPasswordAsync(patch.newPassword);
              u.passwordSalt = salt;
              u.passwordHash = hash;
              u.hashVersion = hashVersion;
              u.scryptParams = scryptParams;
              u.mustChangePassword = true;
              shouldRevokeSessions = true;
            }

            const sanitized = sanitizeUser(u);
            queueAudit({
              utente: operatore,
              azione: 'MODIFICA_UTENTE',
              dettagli: sanitized,
            });
            return {
              afterCommit: () => {
                if (shouldRevokeSessions) authSessions.revokeUserSessions(u.id);
              },
              respond: ({ users: committedUsers }) =>
                sendJson(res, 200, {
                  ok: true,
                  user: sanitized,
                  users: committedUsers.map(sanitizeUser),
                }),
            };
          }
        );
      }

      // --- API VOLUMI MULTIPLI DI REGISTRO (3.2) ---
      if (pathname === '/api/volumes' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          volumes: buildVolumesSummary(state, appConfig),
        });
      }

      const volRolloverMatch = /^\/api\/volumes\/(cdm|csm)\/rollover$/.exec(pathname);
      if (volRolloverMatch && req.method === 'POST') {
        if (!ensureWritableOr409(res)) return;
        const type = volRolloverMatch[1];
        if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
        const payload = await readJsonObject(req, { optional: true });
        let validatedPages = null;
        if (
          payload.pagineNuovoVolume !== undefined &&
          payload.pagineNuovoVolume !== null &&
          payload.pagineNuovoVolume !== ''
        ) {
          validatedPages = parseBoundedNumber(payload.pagineNuovoVolume, 'pagineNuovoVolume', {
            min: 1,
            max: 2000,
            integer: true,
          });
        }
        if (
          payload.modalitaNumerazione !== undefined &&
          payload.modalitaNumerazione !== null &&
          payload.modalitaNumerazione !== '' &&
          payload.modalitaNumerazione !== 'continua' &&
          payload.modalitaNumerazione !== 'riparti_da_1'
        ) {
          return sendJson(res, 400, {
            ok: false,
            error: "Modalità di numerazione non valida (ammessi 'riparti_da_1' oppure 'continua').",
          });
        }
        const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
        if (!opCheck.ok) return;
        const operatore = opCheck.operatore;

        return await commitMutation(
          { touchState: true, touchConfig: true },
          async ({ draftState, draftConfig, queueAudit }) => {
            ensureVolumesAndRowLinks(draftState, draftConfig);
            const { closedVolume, newVolume } = rolloverToNextVolume(draftState, type, {
              config: draftConfig,
              pagineNuovoVolume: validatedPages,
              modalitaNumerazione: payload.modalitaNumerazione,
              operatore,
              noteChiusura: payload.noteChiusura || '',
            });

            draftConfig.registri[type].numeroRegistro = newVolume.numero;
            if (
              payload.modalitaNumerazione === 'continua' ||
              payload.modalitaNumerazione === 'riparti_da_1'
            ) {
              draftConfig.registri[type].numerazioneNuovoVolume = payload.modalitaNumerazione;
            }

            queueAudit({
              utente: operatore,
              azione: 'CAMBIO_VOLUME',
              registro: type,
              motivo: payload.noteChiusura || `Chiusura volume e apertura Vol. n° ${newVolume.numero}`,
              prima: closedVolume,
              dopo: newVolume,
            });

            return {
              respond: ({ state: committedState, appConfig: committedCfg }) =>
                sendJson(res, 201, {
                  ok: true,
                  closedVolume,
                  newVolume,
                  volumesSummary: buildVolumesSummary(committedState, committedCfg),
                  config: committedCfg,
                  state: committedState,
                }),
            };
          }
        );
      }

      const volStatusMatch = /^\/api\/volumes\/([^/]+)$/.exec(pathname);
      if (volStatusMatch && req.method === 'PATCH') {
        if (!ensureWritableOr409(res)) return;
        if (!requireAccess(req, res, 'admin').ok) return;
        const volId = volStatusMatch[1];
        const payload = await readJsonObject(req);
        const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
        if (!opCheck.ok) return;
        const operatore = opCheck.operatore;

        return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
          const vol = getVolumeById(draftState, volId);
          if (!vol) return abort(sendJson(res, 404, { error: 'Volume non trovato.' }));
          const prima = structuredClone(vol);

          if (payload.stato === 'archiviato') {
            if (vol.stato === 'aperto') {
              return abort(
                sendJson(res, 409, {
                  error: 'Chiudi prima il volume corrente (aprendo il successivo) prima di archiviarlo.',
                })
              );
            }
            vol.stato = 'archiviato';
          }
          if (payload.note !== undefined) {
            vol.note = String(payload.note).trim();
          }

          queueAudit({
            utente: operatore,
            azione: 'STATO_VOLUME',
            registro: vol.tipo,
            prima,
            dopo: structuredClone(vol),
          });

          return {
            respond: ({ state: committedState, appConfig: committedCfg }) =>
              sendJson(res, 200, {
                ok: true,
                volume: vol,
                volumesSummary: buildVolumesSummary(committedState, committedCfg),
              }),
          };
        });
      }

      // API: Audit log (sola lettura; ogni tentativo di modifica è rifiutato con 405)
      if (pathname === '/api/audit' || pathname.startsWith('/api/audit/')) {
        if (req.method !== 'GET') {
          return sendJson(res, 405, {
            error: "Il registro di audit è immutabile (append-only): nessuna modifica o cancellazione è consentita.",
          });
        }
        const limit = Math.min(1000, Math.max(1, Number(urlObj.searchParams.get('limit')) || 200));
        const registro = urlObj.searchParams.get('registro') || '';
        const idRiga = urlObj.searchParams.get('idRiga') || '';
        const events = await readAuditEvents(dataDir, { limit, registro, idRiga });
        if (events.integrity && !events.integrity.ok && !systemAlert) {
          systemAlert = {
            level: 'error',
            code: events.integrity.truncated ? 'AUDIT_TRUNCATED' : 'AUDIT_CHAIN_BROKEN',
            message: events.integrity.errors[0] || 'Anomalia rilevata nella catena di hash di audit.log.',
          };
        }
        return sendJson(res, 200, {
          ok: true,
          events,
          auditIntegrity: events.integrity || { ok: true, errors: [] },
        });
      }

      // API: Get complete state + metadata + quadratura live + config + volumi
      if (req.method === 'GET' && pathname === '/api/state') {
        await startupChainPromise;
        if (!readOnlyCorrupt) {
          ensureVolumesAndRowLinks(state, appConfig);
        }
        return sendJson(res, 200, {
          ...state,
          demoMode: Boolean(state?.demoMode || isDemoModeRequested({ demo })),
          config: sanitizeConfigForClient(appConfig, req),
          volumesSummary: buildVolumesSummary(state, appConfig),
          currentUser: sanitizeUser(getAuthenticatedUser(req)),
          authEnabled: isAuthEnabled(),
          firstRunWizardNeeded: isFirstRunWizardNeeded(),
          isHttps,
          insecureHttpLan: Boolean(insecureHttpLan),
          forzaturaConfigured: Boolean(forzaturaUnlockRecord),
          systemAlert,
          readOnlyCorrupt,
          quadratura: getQuadraturaSnapshot(),
          geometry: {
            cdm: { rowsPerPage: REGISTER_GEOMETRY.cdm.rowsPerPage, columns: REGISTER_GEOMETRY.cdm.columns },
            csm: { rowsPerPage: REGISTER_GEOMETRY.csm.rowsPerPage, columns: REGISTER_GEOMETRY.csm.columns },
          },
        });
      }

      // API: Quadratura dedicata
      if (req.method === 'GET' && pathname === '/api/quadratura') {
        const sogliaParam = parseOptionalSogliaGiorni(urlObj.searchParams);
        const filteredCdm = filterRegisterRows(state.cdmRows, urlObj.searchParams);
        const filteredCsm = filterRegisterRows(state.csmRows, urlObj.searchParams);
        const report = computeQuadratura(filteredCdm, filteredCsm, {
          sogliaGiorni: sogliaParam ?? state.settings?.quadratura?.sogliaGiorniGiacenza ?? 5,
          todayYmd: currentLocalTodayYmd(),
        });
        return sendJson(res, 200, {
          ok: true,
          report,
          filterLabel: describeActiveFiltersIt(urlObj.searchParams),
        });
      }

      // API: Storia completa di una partita CDM dall'audit log (3.3 + B3 lookup indicizzato)
      if (req.method === 'GET' && pathname === '/api/partita-history') {
        const partita = (urlObj.searchParams.get('partita') || '').trim();
        if (!partita) {
          return sendJson(res, 400, { error: 'Specifica il numero di partita CDM da consultare.' });
        }
        const targetNorm = partita.toLowerCase();
        const cdmMatches = (state.cdmRows || []).filter(
          (r) => String(r?.partita || '').trim().toLowerCase() === targetNorm
        );
        const cdmIdSet = new Set(cdmMatches.map((r) => r.id));
        for (const r of state.cdmRows || []) {
          if (r.rettificaDi && cdmIdSet.has(r.rettificaDi)) cdmIdSet.add(r.id);
          if (r.sostituitaDa && cdmIdSet.has(r.id)) cdmIdSet.add(r.sostituitaDa);
        }
        const linkedPartite = new Set([partita]);
        for (const r of state.cdmRows || []) {
          if (cdmIdSet.has(r.id) && r.partita) linkedPartite.add(r.partita);
        }
        const linkedLower = new Set(Array.from(linkedPartite).map((p) => String(p).trim().toLowerCase()));
        const csmMatches = (state.csmRows || []).filter((r) =>
          linkedLower.has(String(r?.partitaCdm || '').trim().toLowerCase())
        );
        for (const c of csmMatches) {
          if (c.partita) linkedPartite.add(c.partita);
        }
        const auditEvents = await queryAuditEventsForPartitaHistory(dataDir, {
          partitaNames: Array.from(linkedPartite),
          rowIds: [...Array.from(cdmIdSet), ...csmMatches.map((r) => r.id)],
        });
        const history = buildPartitaHistory(partita, {
          cdmRows: state.cdmRows,
          csmRows: state.csmRows,
          auditEvents,
        });
        return sendJson(res, 200, { ok: true, history });
      }

      // API: Riepiloghi e Statistiche con grafico SVG nativo (3.4)
      if (req.method === 'GET' && pathname === '/api/stats') {
        const from = (urlObj.searchParams.get('from') || '').trim();
        const to = (urlObj.searchParams.get('to') || '').trim();
        const stats = computeStatistics(state.cdmRows, state.csmRows, {
          from,
          to,
          catalogs: state.catalogs,
        });
        const svg = generateStatsSvg(stats);
        const filterLabel = describeActiveFiltersIt(urlObj.searchParams);
        return sendJson(res, 200, { ok: true, stats, svg, filterLabel });
      }

      // API: Stato del sistema, Verifica integrità ed elenco/anteprima Backup (3.7 + B2 maschera dataDir ai non-admin)
      if (req.method === 'GET' && pathname === '/api/system/status') {
        const status = await getSystemStatusInfo({
          dataDir,
          activePort,
          host: activeHost,
          appVersion: PKG_VERSION,
          schemaVersion: state?.version || CURRENT_SCHEMA_VERSION,
          lastIntegrityReport,
        });
        status.lanEnabled = Boolean(appConfig.rete?.abilitaLan);
        status.authEnabled = isAuthEnabled();
        if (isNonAdminViewer(req)) {
          status.dataDir = '[Mascherato]';
          if (status.externalBackupDir) {
            status.externalBackupDir = '[Mascherato]';
          }
        }
        return sendJson(res, 200, { ok: true, status });
      }

      if (req.method === 'POST' && pathname === '/api/system/verify-integrity') {
        lastIntegrityReport = await runIntegrityCheck({ state, dataDir });
        return sendJson(res, 200, { ok: true, report: lastIntegrityReport });
      }

      if (req.method === 'GET' && pathname === '/api/backups') {
        const backupDir = path.join(dataDir, 'backup');
        const backups = [];
        if (fs.existsSync(backupDir)) {
          const files = (await fs.promises.readdir(backupDir)).filter((f) =>
            f.toLowerCase().endsWith('.json')
          );
          for (const f of files) {
            const st = await fs.promises.stat(path.join(backupDir, f));
            backups.push({
              fileName: f,
              sizeBytes: st.size,
              modifiedAt: st.mtime.toISOString(),
            });
          }
          backups.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
        }
        return sendJson(res, 200, { ok: true, backups });
      }

      if (req.method === 'POST' && pathname === '/api/backups/preview') {
        if (!requireAccess(req, res, 'admin').ok) return;
        const payload = await readJsonObject(req, { maxBytes: MAX_ARCHIVE_BODY_BYTES });
        let parsedArchive = null;
        let sourceName = 'File selezionato';
        if (payload.backupFileName !== undefined && payload.backupFileName !== null && payload.backupFileName !== '') {
          const { safeName, fullPath } = resolveSafeBackupFile(dataDir, payload.backupFileName);
          if (!fullPath) {
            return sendJson(res, 404, { error: `Backup "${safeName}" non trovato nella cartella data/backup/.` });
          }
          try {
            parsedArchive = safeJsonParse(await fs.promises.readFile(fullPath, 'utf8'));
          } catch {
            return sendJson(res, 400, { error: `Il backup "${safeName}" non contiene un JSON valido.` });
          }
          sourceName = safeName;
        } else if (typeof payload.rawJson === 'string') {
          try {
            parsedArchive = safeJsonParse(payload.rawJson);
          } catch {
            return sendJson(res, 400, { error: 'Il file selezionato non contiene un JSON valido.' });
          }
          sourceName = payload.sourceName || 'File JSON esterno';
        } else {
          return sendJson(res, 400, { error: 'Specifica un backup dalla lista o carica un file JSON.' });
        }

        try {
          const preview = buildBackupPreview(parsedArchive, sourceName, state);
          return sendJson(res, 200, { ok: true, preview });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      // API: Conferma presa visione avviso di sistema
      if (req.method === 'POST' && pathname === '/api/ack-alert') {
        if (!requireAccess(req, res, 'write_any').ok) return;
        if (pendingAuditQueue.length > 0) {
          await flushPendingAuditQueue();
        }
        if (!readOnlyCorrupt && pendingAuditQueue.length === 0) {
          systemAlert = null;
        }
        return sendJson(res, 200, { ok: true, systemAlert });
      }

      // API: Ripristino esplicito / guidato da backup JSON (da data/backup/ o file caricato, 3.7 + M3)
      if (req.method === 'POST' && pathname === '/api/restore-backup') {
        if (!requireAccess(req, res, 'admin').ok) return;
        const bodyObj = await readJsonObject(req, { maxBytes: MAX_ARCHIVE_BODY_BYTES });

        let archiveSourceObj = bodyObj;
        let rawArchiveTextForHash = null;
        let sourceName = 'File caricato';

        if (
          bodyObj &&
          ((bodyObj.backupFileName !== undefined && bodyObj.backupFileName !== null && bodyObj.backupFileName !== '') ||
            typeof bodyObj.rawJson === 'string')
        ) {
          if (bodyObj.confirmed !== true) {
            return sendJson(res, 400, {
              error: 'Conferma esplicita richiesta dopo la visualizzazione dell’anteprima del backup.',
            });
          }
          if (bodyObj.backupFileName !== undefined && bodyObj.backupFileName !== null && bodyObj.backupFileName !== '') {
            const { safeName, fullPath } = resolveSafeBackupFile(dataDir, bodyObj.backupFileName);
            if (!fullPath) {
              return sendJson(res, 404, { error: `Backup "${safeName}" non trovato.` });
            }
            try {
              rawArchiveTextForHash = await fs.promises.readFile(fullPath, 'utf8');
              archiveSourceObj = safeJsonParse(rawArchiveTextForHash);
              sourceName = safeName;
            } catch {
              return sendJson(res, 400, { error: `Backup "${safeName}" danneggiato o non valido.` });
            }
          } else {
            try {
              rawArchiveTextForHash = bodyObj.rawJson;
              archiveSourceObj = safeJsonParse(bodyObj.rawJson);
              sourceName = bodyObj.sourceName || 'File JSON esterno';
            } catch {
              return sendJson(res, 400, { error: 'File di backup non valido.' });
            }
          }
        }

        let imported;
        try {
          if (!archiveSourceObj || typeof archiveSourceObj !== 'object' || Array.isArray(archiveSourceObj)) {
            throw new Error('Struttura JSON non valida');
          }
          imported = migrateStateObject(normalizeStoreShape(archiveSourceObj), appConfig);
          ensureVolumesAndRowLinks(imported, appConfig);
        } catch (parseErr) {
          return sendJson(res, 400, { error: `File di backup non valido: ${parseErr.message}` });
        }

        const archiveSha256 = sha256Hex(
          rawArchiveTextForHash !== null
            ? rawArchiveTextForHash
            : canonicalJsonStringify(archiveSourceObj)
        );

        let preRestoreBackupFile = null;
        let tempCorruptCopyPath = null;
        return await commitMutation(
          { touchState: true },
          async ({ draftState, queueAudit, abort }) => {
            const affectedPrinted = findPrintedRowsAffectedByRestore(draftState, imported);
            const altersPrinted = affectedPrinted.length > 0;
            const rawRestoreMotivo =
              bodyObj._motivoForzaturaStampata ?? bodyObj._motivoForzatura ?? bodyObj.motivo;
            const explicitForcePrinted = Boolean(
              bodyObj._forzaStampata ||
                bodyObj._forzaRimozioneStampate ||
                (rawRestoreMotivo !== undefined && String(rawRestoreMotivo).trim() !== '')
            );

            // 1) Sempre obbligatoria la riautenticazione admin / credenziale A5 per ripristinare un backup
            const reauthRes = await authorizeForzaturaOperation({
              req,
              res,
              payload: bodyObj,
              rawMotivo: rawRestoreMotivo,
              requireMotivo: altersPrinted && explicitForcePrinted,
              scopeKey: `restore:${sourceName}:${archiveSha256.slice(0, 16)}`,
            });
            if (!reauthRes.ok) return abort();
            const opRestoreCheck = requireValidOperatoreForWrite(req, res, bodyObj, urlObj);
            if (!opRestoreCheck.ok) return abort();
            const operatore = opRestoreCheck.operatore;

            // 2) Se il ripristino rimuove o modifica righe già stampate su registro ufficiale, serve forzatura esplicita con motivo >= 15 car.
            if (altersPrinted && !explicitForcePrinted) {
              return abort(
                sendJson(res, 409, {
                  ok: false,
                  code: 'RIPRISTINO_ALTERA_RIGHE_STAMPATE',
                  affectedPrintedRows: affectedPrinted,
                  error: `Il backup selezionato rimuove o modifica ${affectedPrinted.length} righe già stampate sul registro ufficiale: conferma esplicitamente la forzatura inserendo una motivazione dettagliata (almeno 15 caratteri).`,
                })
              );
            }
            reauthRes.consumeDualApproval();

            const prevIds = new Set([
              ...(draftState.cdmRows || []).map((r) => r.id).filter(Boolean),
              ...(draftState.csmRows || []).map((r) => r.id).filter(Boolean),
            ]);
            const prevCdmCount = (draftState.cdmRows || []).length;
            const prevCsmCount = (draftState.csmRows || []).length;

            const dbFile = path.join(dataDir, 'archivio_clam.json');
            if (readOnlyCorrupt && fs.existsSync(dbFile)) {
              tempCorruptCopyPath = path.join(dataDir, `archivio_clam.corrotto_${Date.now()}.json`);
              await fs.promises.copyFile(dbFile, tempCorruptCopyPath);
              preRestoreBackupFile = path.basename(tempCorruptCopyPath);
            } else if (fs.existsSync(dbFile)) {
              const backupDir = path.join(dataDir, 'backup');
              await fs.promises.mkdir(backupDir, { recursive: true });
              preRestoreBackupFile = `pre_ripristino_${Date.now()}.json`;
              await fs.promises.copyFile(dbFile, path.join(backupDir, preRestoreBackupFile));
              await rotatePreOperationBackups(dataDir, {
                now: new Date(),
                maxPreBackups: appConfig?.backup?.maxPreOperazione ?? 20,
              });
            }
            for (const k of Object.keys(draftState)) delete draftState[k];
            Object.assign(draftState, imported);
            syncCatalogsAndFlatArrays(draftState);

            const nextIds = new Set([
              ...(draftState.cdmRows || []).map((r) => r.id).filter(Boolean),
              ...(draftState.csmRows || []).map((r) => r.id).filter(Boolean),
            ]);
            const addedRowIds = [...nextIds].filter((idVal) => !prevIds.has(idVal));
            const removedRowIds = [...prevIds].filter((idVal) => !nextIds.has(idVal));

            queueAudit({
              utente: operatore,
              azione: 'RIPRISTINO_BACKUP',
              motivo: altersPrinted
                ? reauthRes.motivo
                : String(rawRestoreMotivo || `Ripristino guidato da "${sourceName}"`).trim(),
              identitaForzatura: reauthRes.identitaForzatura,
              dettagli: {
                sourceName,
                archiveSha256,
                preRestoreBackupFile,
                prevCdmCount,
                prevCsmCount,
                cdmCount: draftState.cdmRows.length,
                csmCount: draftState.csmRows.length,
                addedRowIds,
                removedRowIds,
                affectedPrintedRowsCount: affectedPrinted.length,
                restoredRowDigests: buildStateRowDigestMap(draftState),
              },
            });

            return {
              afterCommit: () => {
                readOnlyCorrupt = false;
                if (
                  systemAlert?.code !== 'AUDIT_WRITE_FAILED' &&
                  systemAlert?.code !== 'AUDIT_TRUNCATED' &&
                  systemAlert?.code !== 'AUDIT_CHAIN_BROKEN'
                ) {
                  systemAlert = null;
                }
              },
              respond: ({ state: committedState }) =>
                sendJson(res, 200, {
                  ok: true,
                  sourceName,
                  archiveSha256,
                  preRestoreBackupFile,
                  addedRowIds,
                  removedRowIds,
                  state: committedState,
                  systemAlert,
                  readOnlyCorrupt,
                  quadratura: getQuadraturaSnapshot(),
                }),
            };
          }
        );
      }

      // API: Salva SOLO anagrafiche e impostazioni (mai sovrascrittura diretta di cdmRows/csmRows!)
      if (req.method === 'PUT' && pathname === '/api/state') {
        if (!ensureWritableOr409(res)) return;
        if (!requireAccess(req, res, 'admin').ok) return;
        const patch = await readJsonObject(req);
        const stateErr = validateStatePatch(patch);
        if (stateErr) {
          return sendJson(res, 400, { ok: false, error: stateErr });
        }
        const badStateKeys = findDisallowedObjectKeys(patch, STATE_PUT_ALLOWED_ROOT_KEYS);
        if (patch.settings && typeof patch.settings === 'object' && !Array.isArray(patch.settings)) {
          for (const k of findDisallowedObjectKeys(patch.settings, STATE_PUT_ALLOWED_SETTINGS_SECTIONS)) {
            badStateKeys.push(`settings.${k}`);
          }
        }
        if (badStateKeys.length > 0) {
          return sendJson(res, 422, {
            ok: false,
            code: 'CAMPO_NON_AMMESSO',
            disallowedFields: badStateKeys,
            error: `Campi di sistema o non ammessi in PUT /api/state: ${badStateKeys.join(', ')}.`,
          });
        }
        const opCheck = requireValidOperatoreForWrite(req, res, patch, urlObj);
        if (!opCheck.ok) return;
        const operatore = opCheck.operatore;
        return await commitMutation({ touchState: true }, async ({ draftState, queueAudit }) => {
          registerOperatoreInList(draftState, operatore);
          if (Array.isArray(patch.specie)) draftState.specie = patch.specie;
          if (Array.isArray(patch.destinatari)) draftState.destinatari = patch.destinatari;
          if (Array.isArray(patch.duratePredefinite)) draftState.duratePredefinite = patch.duratePredefinite;
          if (Array.isArray(patch.operatori)) draftState.operatori = patch.operatori;
          if (Array.isArray(patch.profiliStampante)) draftState.profiliStampante = patch.profiliStampante;
          if (patch.settings) {
            draftState.settings = {
              cdm: { ...draftState.settings.cdm, ...(patch.settings.cdm || {}) },
              csm: { ...draftState.settings.csm, ...(patch.settings.csm || {}) },
              general: { ...(draftState.settings.general || {}), ...(patch.settings.general || {}) },
              quadratura: { ...(draftState.settings.quadratura || {}), ...(patch.settings.quadratura || {}) },
            };
          }
          if (patch.catalogs && typeof patch.catalogs === 'object') {
            draftState.catalogs = { ...draftState.catalogs, ...patch.catalogs };
          }
          syncCatalogsAndFlatArrays(draftState);
          queueAudit({
            utente: operatore,
            azione: 'MODIFICA_IMPOSTAZIONI',
            dettagli: { keys: Object.keys(patch) },
          });
          return {
            respond: ({ state: committedState }) =>
              sendJson(res, 200, { ok: true, state: committedState, quadratura: getQuadraturaSnapshot() }),
          };
        });
      }

      // API: Gestione Anagrafiche con divieto eliminazione voci già usate (solo disattivazione, 2.4)
      const catCollectionMatch = /^\/api\/catalogs\/(specie|destinatari|fornitoriZone|sigleDdr)$/.exec(pathname);
      if (catCollectionMatch && req.method === 'POST') {
        if (!ensureWritableOr409(res)) return;
        if (!requireAccess(req, res, 'admin').ok) return;
        const catType = catCollectionMatch[1];
        const payload = await readJsonObject(req);
        const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
        if (!opCheck.ok) return;
        const operatore = opCheck.operatore;

        return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
          if (!draftState.catalogs || !Array.isArray(draftState.catalogs[catType])) {
            syncCatalogsAndFlatArrays(draftState);
          }
          const list = draftState.catalogs[catType];
          let newItem = null;

          if (catType === 'specie') {
            const nome = String(payload.nome || '').trim();
            if (!nome) return abort(sendJson(res, 400, { error: 'Inserisci il nome della specie.' }));
            const existing = list.find((x) => x.nome.toLowerCase() === nome.toLowerCase());
            if (existing) {
              existing.attivo = true;
              newItem = existing;
            } else {
              newItem = { id: crypto.randomUUID(), nome, attivo: true };
              list.push(newItem);
            }
          } else if (catType === 'destinatari') {
            const nome = String(payload.nome || '').trim();
            const indirizzo = String(payload.indirizzo || '').trim();
            if (!nome) return abort(sendJson(res, 400, { error: 'Inserisci la ragione sociale o nome destinatario.' }));
            const existing = list.find(
              (x) =>
                x.nome.toLowerCase() === nome.toLowerCase() &&
                String(x.indirizzo || '').toLowerCase() === indirizzo.toLowerCase()
            );
            if (existing) {
              existing.attivo = true;
              newItem = existing;
            } else {
              newItem = { id: crypto.randomUUID(), nome, indirizzo, attivo: true };
              list.push(newItem);
            }
          } else if (catType === 'fornitoriZone') {
            const fornitore = String(payload.fornitore || '').trim();
            const zona = String(payload.zona || '').trim();
            const classePredefinita = String(payload.classePredefinita || '').trim().toUpperCase();
            if (!zona) return abort(sendJson(res, 400, { error: 'Inserisci la zona di produzione.' }));
            newItem = { id: crypto.randomUUID(), fornitore, zona, classePredefinita, attivo: true };
            list.push(newItem);
          } else if (catType === 'sigleDdr') {
            const sigla = String(payload.sigla || '').trim().toUpperCase();
            const descrizione = String(payload.descrizione || '').trim();
            if (!sigla) return abort(sendJson(res, 400, { error: 'Inserisci la sigla DdR.' }));
            const existing = list.find((x) => x.sigla.toLowerCase() === sigla.toLowerCase());
            if (existing) {
              existing.attivo = true;
              if (descrizione) existing.descrizione = descrizione;
              newItem = existing;
            } else {
              newItem = { id: crypto.randomUUID(), sigla, descrizione, attivo: true };
              list.push(newItem);
            }
          }

          syncCatalogsAndFlatArrays(draftState);
          queueAudit({
            utente: operatore,
            azione: 'AGGIUNTA_ANAGRAFICA',
            dettagli: { catalogo: catType, voce: structuredClone(newItem) },
          });
          return {
            respond: ({ state: committedState }) =>
              sendJson(res, 201, { ok: true, item: newItem, state: committedState }),
          };
        });
      }

      const catItemMatch = /^\/api\/catalogs\/(specie|destinatari|fornitoriZone|sigleDdr)\/([^/]+)$/.exec(pathname);
      if (catItemMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
        if (!ensureWritableOr409(res)) return;
        if (!requireAccess(req, res, 'admin').ok) return;
        const [, catType, itemId] = catItemMatch;
        const patch = req.method === 'PATCH' ? await readJsonObject(req) : null;
        const opCheck = requireValidOperatoreForWrite(req, res, patch || {}, urlObj);
        if (!opCheck.ok) return;
        const operatore = opCheck.operatore;

        return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
          if (!draftState.catalogs || !Array.isArray(draftState.catalogs[catType])) {
            syncCatalogsAndFlatArrays(draftState);
          }
          const list = draftState.catalogs[catType];
          const idx = list.findIndex((x) => x.id === itemId);
          if (idx === -1) return abort(sendJson(res, 404, { error: 'Voce anagrafica non trovata.' }));
          const targetItem = list[idx];

          if (req.method === 'DELETE') {
            if (isCatalogItemUsed(catType, targetItem, draftState)) {
              return abort(
                sendJson(res, 409, {
                  ok: false,
                  used: true,
                  error:
                    'Questa voce è già utilizzata nelle registrazioni e non può essere eliminata: usa il pulsante "Disattiva".',
                })
              );
            }
            const removedCopy = structuredClone(targetItem);
            list.splice(idx, 1);
            syncCatalogsAndFlatArrays(draftState);
            queueAudit({
              utente: operatore,
              azione: 'RIMOZIONE_ANAGRAFICA',
              dettagli: { catalogo: catType, voce: removedCopy },
            });
            return {
              respond: ({ state: committedState }) => sendJson(res, 200, { ok: true, state: committedState }),
            };
          }

          // PATCH: disattiva / riattiva o aggiorna campi descrittivi
          if (patch.attivo !== undefined) targetItem.attivo = Boolean(patch.attivo);
          if (patch.indirizzo !== undefined && catType === 'destinatari') {
            targetItem.indirizzo = String(patch.indirizzo).trim();
          }
          if (patch.descrizione !== undefined && catType === 'sigleDdr') {
            targetItem.descrizione = String(patch.descrizione).trim();
          }
          syncCatalogsAndFlatArrays(draftState);
          queueAudit({
            utente: operatore,
            azione: 'STATO_ANAGRAFICA',
            dettagli: { catalogo: catType, voce: structuredClone(targetItem) },
          });
          return {
            respond: ({ state: committedState }) =>
              sendJson(res, 200, { ok: true, item: targetItem, state: committedState }),
          };
        });
      }

      // API: Caricamento completo o paginato delle righe di un registro per sincronizzazione (B3)
      //      + Aggiungi nuova riga a CDM o CSM
      const addMatch = /^\/api\/rows\/(cdm|csm)$/.exec(pathname);
      if (addMatch && req.method === 'GET') {
        const type = addMatch[1];
        const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
        const volumeId = (urlObj.searchParams.get('volumeId') || '').trim();
        const rawOffset = urlObj.searchParams.get('offset');
        const rawLimit = urlObj.searchParams.get('limit');

        let offset = 0;
        if (rawOffset !== null && rawOffset !== '') {
          const parsedOff = Number(rawOffset);
          if (!Number.isInteger(parsedOff) || parsedOff < 0) {
            return sendJson(res, 400, { ok: false, error: 'Parametro offset non valido (atteso intero >= 0).' });
          }
          offset = parsedOff;
        }

        const sourceRows =
          volumeId && volumeId !== 'all'
            ? (state[listKey] || []).filter((r) => !r.volumeId || r.volumeId === volumeId)
            : state[listKey] || [];
        const totalRows = sourceRows.length;

        let limit = totalRows;
        if (rawLimit !== null && rawLimit !== '' && rawLimit !== 'all') {
          const parsedLim = Number(rawLimit);
          if (!Number.isInteger(parsedLim) || parsedLim < 1 || parsedLim > 10000) {
            return sendJson(res, 400, {
              ok: false,
              error: 'Parametro limit non valido (atteso intero tra 1 e 10000 oppure "all").',
            });
          }
          limit = parsedLim;
        }

        const rowsSlice = sourceRows.slice(offset, offset + limit);
        return sendJson(res, 200, {
          ok: true,
          type,
          offset,
          limit,
          totalRows,
          hasMore: offset + rowsSlice.length < totalRows,
          rows: rowsSlice,
        });
      }
      if (addMatch && req.method === 'POST') {
        if (!ensureWritableOr409(res)) return;
        const type = addMatch[1];
        if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
        const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
        const payload = await readJsonObject(req);
        const allowedPostKeys = new Set([
          ...EDITABLE_ROW_FIELDS[type],
          ...ROW_POST_ALLOWED_META_KEYS[type],
        ]);
        const badPostKeys = findDisallowedObjectKeys(payload, allowedPostKeys);
        if (badPostKeys.length > 0) {
          return sendJson(res, 422, {
            ok: false,
            code: 'CAMPO_NON_AMMESSO',
            disallowedFields: badPostKeys,
            error: `Campi di sistema o non ammessi nell'inserimento riga ${type.toUpperCase()}: ${badPostKeys.join(', ')}.`,
          });
        }
        const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
        if (!opCheck.ok) return;
        const operatore = opCheck.operatore;

        return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
          ensureVolumesAndRowLinks(draftState, appConfig);
          const openVol = getActiveOpenVolume(draftState, type);
          if (!openVol) {
            return abort(
              sendJson(res, 409, {
                ok: false,
                code: 'NESSUN_VOLUME_APERTO',
                error: `Nessun volume aperto per il Registro ${type.toUpperCase()}. Apri un nuovo volume prima di registrare.`,
              })
            );
          }

          const volMeta = computeVolumeCoverMeta(openVol, appConfig.registri?.[type]);
          const volRows = draftState[listKey].filter((r) => !r.volumeId || r.volumeId === openVol.id);
          const slotLayout = computeAuthoritativeSlotLayout(volRows, {
            startPageNumber: volMeta.paginaIniziale,
            rowsPerPage: REGISTER_GEOMETRY[type].rowsPerPage,
          });
          if (volRows.length >= volMeta.maxRows || slotLayout.nextAvailableSlot > volMeta.maxRows) {
            return abort(
              sendJson(res, 409, {
                ok: false,
                code: 'VOLUME_PIENO',
                error: `Il volume corrente (Registro ${type.toUpperCase()} n° ${openVol.numero}, pag. ${volMeta.daPag}–${volMeta.aPag}) è completo (${volMeta.maxRows} righe). Chiudi il volume e apri il successivo.`,
                volume: openVol,
                maxRows: volMeta.maxRows,
              })
            );
          }

          const candidatePayload = buildWhitelistedRowInput(type, payload, null);
          const targetYear = extractRowYear(candidatePayload);
          const rawCode = String(candidatePayload.partita || '').trim();
          const alreadyUsedInYear =
            rawCode &&
            draftState[listKey].some(
              (r) =>
                extractRowYear(r) === targetYear &&
                String(r.partita || '').trim().toLowerCase() === rawCode.toLowerCase()
            );
          if (!rawCode || (payload._autoPartita === true && alreadyUsedInYear)) {
            candidatePayload.partita = suggestNextPartitaForYear(
              type,
              draftState[listKey],
              candidatePayload.data || currentLocalTodayYmd()
            );
          }

          const getPlausibilityThresholdKg = () =>
            appConfig?.validazione?.sogliaPlausibilitaKg ?? DEFAULT_PLAUSIBILITY_MAX_KG;

          const valRes = validateAndNormalizeRow(type, candidatePayload, draftState[listKey], {
            consentiDateFuture: Boolean(draftState.settings?.general?.consentiDateFuture),
            confirmedAmbiguous: payload._confirmedAmbiguous || {},
            sogliaPlausibilitaKg: getPlausibilityThresholdKg(),
            todayYmd: currentLocalTodayYmd(),
          });

          if (!valRes.ok) {
            return abort(
              sendJson(res, 422, {
                ok: false,
                error: 'Correggi i campi evidenziati prima di salvare.',
                errors: valRes.errors,
                warnings: valRes.warnings,
                ambiguous: valRes.ambiguous,
                cellPreviews: valRes.cellPreviews,
              })
            );
          }

          let pendingGiacenzaAudit = null;
          if (type === 'cdm' && String(payload._venditaNumDoc ?? '').trim()) {
            const saleVal = validateVenditaDirettaPayload(
              {
                tipoDoc: payload._venditaTipoDoc || 'DDT',
                numDoc: payload._venditaNumDoc,
                destinatario: payload._venditaDestinatario || '',
                data: valRes.normalized.data,
                quantita: payload._venditaQuantita || valRes.normalized.quantitaUscita,
                note: '',
              },
              {
                defaultDate: valRes.normalized.data,
                consentiDateFuture: Boolean(draftState.settings?.general?.consentiDateFuture),
                confirmedAmbiguousQuantita: payload._confirmedAmbiguous?._venditaQuantita,
                sogliaPlausibilitaKg: getPlausibilityThresholdKg(),
                todayYmd: currentLocalTodayYmd(),
              }
            );
            if (!saleVal.ok) {
              return abort(
                sendJson(res, 422, {
                  ok: false,
                  error: Object.values(saleVal.errors)[0] || 'Dati vendita diretta non validi.',
                  errors: saleVal.errors,
                  ambiguous: saleVal.ambiguous,
                })
              );
            }
            if (saleVal.sale.quantitaGrams > valRes.normalized.quantitaUscitaGrams) {
              if (!payload._forzaGiacenza) {
                return abort(
                  sendJson(res, 409, {
                    ok: false,
                    code: 'GIACENZA_SUPERATA',
                    error: `La quantità in vendita diretta (${saleVal.sale.quantita} Kg) supera l'uscita depurata della riga (${valRes.normalized.quantitaUscita} Kg).`,
                  })
                );
              }
              const forzAuth = await authorizeForzaturaOperation({
                req,
                res,
                payload,
                rawMotivo: payload._motivoForzatura,
                scopeKey: `giacenza:post:cdm:${valRes.normalized.partita}`,
                registro: 'cdm',
                partita: valRes.normalized.partita,
              });
              if (!forzAuth.ok) return abort();
              forzAuth.consumeDualApproval();
              pendingGiacenzaAudit = {
                utente: operatore,
                azione: 'FORZATURA_GIACENZA',
                registro: 'cdm',
                partita: valRes.normalized.partita,
                motivo: forzAuth.motivo,
                identitaForzatura: forzAuth.identitaForzatura,
                prima: {
                  partitaCdm: valRes.normalized.partita,
                  uscitaNettaGrams: valRes.normalized.quantitaUscitaGrams,
                },
                dettagli: {
                  partitaCdm: valRes.normalized.partita,
                  uscitaNettaGrams: valRes.normalized.quantitaUscitaGrams,
                  candidateGrams: saleVal.sale.quantitaGrams,
                },
              };
            }
            valRes.normalized.venditeDirette = [
              {
                id: crypto.randomUUID(),
                ...saleVal.sale,
                operatore,
                createdAt: new Date().toISOString(),
              },
            ];
            syncCdmPrintFieldsFromVendite(valRes.normalized);
          }

          if (type === 'csm') {
            const giacCheck = checkCsmShipmentAgainstGiacenza(
              draftState.cdmRows,
              draftState.csmRows,
              valRes.normalized
            );
            if (giacCheck.exceeds) {
              if (!payload._forzaGiacenza) {
                return abort(
                  sendJson(res, 409, {
                    ok: false,
                    code: 'GIACENZA_SUPERATA',
                    error: giacCheck.message,
                    giacenzaCheck: giacCheck,
                  })
                );
              }
              const forzAuth = await authorizeForzaturaOperation({
                req,
                res,
                payload,
                rawMotivo: payload._motivoForzatura,
                scopeKey: `giacenza:post:csm:${valRes.normalized.partitaCdm || valRes.normalized.partita}`,
                registro: 'csm',
                partita: valRes.normalized.partita,
              });
              if (!forzAuth.ok) return abort();
              forzAuth.consumeDualApproval();
              pendingGiacenzaAudit = {
                utente: operatore,
                azione: 'FORZATURA_GIACENZA',
                registro: 'csm',
                partita: valRes.normalized.partita,
                motivo: forzAuth.motivo,
                identitaForzatura: forzAuth.identitaForzatura,
                prima: {
                  partitaCdm: giacCheck.partitaCdm,
                  disponibilePrimaGrams: giacCheck.disponibilePrimaGrams,
                },
                dettagli: giacCheck,
              };
            }
          }

          const normTargetPartita = String(valRes.normalized.partita || '').trim().toLowerCase();
          const sameLottoIndices = [];
          let lastPrintedIdxInVol = -1;
          draftState[listKey].forEach((r, idx) => {
            if (!r.volumeId || r.volumeId === openVol.id) {
              if (r.stampata === true) {
                lastPrintedIdxInVol = idx;
              }
              if (normTargetPartita && String(r.partita || '').trim().toLowerCase() === normTargetPartita) {
                sameLottoIndices.push(idx);
              }
            }
          });

          let queuedToExistingLotto = false;
          let alreadyPrintedOnOfficial = false;
          let targetInsertIndex = null;
          let isFuoriSequenza = false;

          if (sameLottoIndices.length > 0 && !payload._keepExactPosition) {
            const lastSameLottoIdx = sameLottoIndices[sameLottoIndices.length - 1];
            const anyLottoRowPrinted = sameLottoIndices.some((i) => draftState[listKey][i]?.stampata === true);
            const anySubsequentPrinted = draftState[listKey]
              .slice(lastSameLottoIdx + 1)
              .some((r) => (!r.volumeId || r.volumeId === openVol.id) && r.stampata === true);
            alreadyPrintedOnOfficial = anyLottoRowPrinted || anySubsequentPrinted;

            if (alreadyPrintedOnOfficial && !payload._confermaAccodaStampato) {
              return abort(
                sendJson(res, 409, {
                  ok: false,
                  code: 'REGISTRO_GIA_STAMPATO',
                  partita: valRes.normalized.partita,
                  anyLottoRowPrinted,
                  anySubsequentPrinted,
                  error: `Registro già stampato su registro ufficiale per il Lotto/Partita "${valRes.normalized.partita}". Vuoi stampare comunque e aggiungere la riga?`,
                })
              );
            }
            if (lastPrintedIdxInVol > lastSameLottoIdx) {
              targetInsertIndex = lastPrintedIdxInVol + 1;
              isFuoriSequenza = true;
            } else {
              targetInsertIndex = lastSameLottoIdx + 1;
            }
            queuedToExistingLotto = true;
          }

          registerOperatoreInList(draftState, operatore);
          const nowIso = new Date().toISOString();
          const newRow = {
            id: crypto.randomUUID(),
            ...valRes.normalized,
            volumeId: openVol.id,
            rowVersion: 1,
            stato: 'ATTIVA',
            stampata: false,
            createdAt: nowIso,
            creatoDa: operatore,
          };
          delete newRow._insertAfterId;
          delete newRow._insertAtIndex;
          delete newRow._keepExactPosition;
          delete newRow._confermaAccodaStampato;
          delete newRow._passwordForzatura;
          delete newRow._confirmedAmbiguous;
          delete newRow._venditaTipoDoc;
          delete newRow._venditaNumDoc;
          delete newRow._venditaDestinatario;
          delete newRow._venditaQuantita;
          delete newRow._forzaGiacenza;
          delete newRow._motivoForzatura;
          delete newRow._dualApprovalId;
          delete newRow._autoPartita;
          delete newRow._operatore;
          delete newRow.operatore;
          delete newRow.stampataPagina;
          delete newRow.stampataRigaFoglio;
          delete newRow.stampataAt;
          delete newRow.stampataDa;

          if (payload.rettificaDi) {
            newRow.rettificaDi = String(payload.rettificaDi);
          }

          if (targetInsertIndex !== null) {
            draftState[listKey].splice(targetInsertIndex, 0, newRow);
          } else if (payload._insertAfterId) {
            const idx = draftState[listKey].findIndex((r) => r.id === payload._insertAfterId);
            if (idx !== -1) {
              const safeIdx = Math.max(idx + 1, lastPrintedIdxInVol + 1);
              if (safeIdx > idx + 1) isFuoriSequenza = true;
              draftState[listKey].splice(safeIdx, 0, newRow);
            } else {
              draftState[listKey].push(newRow);
            }
          } else if (Number.isInteger(payload._insertAtIndex)) {
            const desiredIdx = Math.max(0, Math.min(draftState[listKey].length, payload._insertAtIndex));
            const safeIdx = Math.max(desiredIdx, lastPrintedIdxInVol + 1);
            if (safeIdx > desiredIdx) isFuoriSequenza = true;
            draftState[listKey].splice(safeIdx, 0, newRow);
          } else {
            draftState[listKey].push(newRow);
          }

          if (isFuoriSequenza) {
            newRow.fuoriSequenza = true;
            valRes.warnings = {
              ...(valRes.warnings || {}),
              fuoriSequenza: `La riga "${newRow.partita}" è stata accodata dopo l'ultima riga già stampata del volume (fuori sequenza logica) per non sovrascrivere righe già impresse sul foglio prestampato.`,
            };
          }

          if (draftState.catalogs && typeof draftState.catalogs === 'object') {
            if (Array.isArray(draftState.catalogs.specie) && newRow.specie && !draftState.catalogs.specie.some((s) => s.nome.toLowerCase() === newRow.specie.toLowerCase())) {
              draftState.catalogs.specie.push({ id: crypto.randomUUID(), nome: newRow.specie, attivo: true });
            }
          }
          const destCandidates = [];
          if (type === 'csm' && newRow.destinatario) destCandidates.push(newRow.destinatario);
          if (type === 'cdm' && Array.isArray(newRow.venditeDirette)) {
            for (const v of newRow.venditeDirette) {
              if (v?.destinatario) destCandidates.push(v.destinatario);
            }
          }
          if (Array.isArray(draftState.catalogs?.destinatari)) {
            for (const dRaw of destCandidates) {
              if (
                dRaw &&
                !draftState.catalogs.destinatari.some(
                  (d) => formatDestinatarioDisplay(d).toLowerCase() === dRaw.toLowerCase()
                )
              ) {
                const dashIdx = dRaw.indexOf(' - ');
                draftState.catalogs.destinatari.push({
                  id: crypto.randomUUID(),
                  nome: dashIdx !== -1 ? dRaw.slice(0, dashIdx).trim() : dRaw,
                  indirizzo: dashIdx !== -1 ? dRaw.slice(dashIdx + 3).trim() : '',
                  attivo: true,
                });
              }
            }
          }
          if (
            type === 'cdm' &&
            newRow.zonaProduzione &&
            Array.isArray(draftState.catalogs?.fornitoriZone) &&
            !draftState.catalogs.fornitoriZone.some((z) => z.zona.toLowerCase() === newRow.zonaProduzione.toLowerCase())
          ) {
            draftState.catalogs.fornitoriZone.push({
              id: crypto.randomUUID(),
              fornitore: '',
              zona: newRow.zonaProduzione,
              classePredefinita: newRow.classeSanitaria || '',
              attivo: true,
            });
          }
          if (Array.isArray(draftState.catalogs?.sigleDdr)) {
            for (const sigVal of [newRow.ddrIngressoSigla, newRow.ddrUscitaSigla]) {
              const cleanSig = String(sigVal || '').trim().toUpperCase();
              if (cleanSig && !draftState.catalogs.sigleDdr.some((x) => x.sigla.toLowerCase() === cleanSig.toLowerCase())) {
                draftState.catalogs.sigleDdr.push({ id: crypto.randomUUID(), sigla: cleanSig, descrizione: '', attivo: true });
              }
            }
          }
          syncCatalogsAndFlatArrays(draftState);

          if (pendingGiacenzaAudit) {
            queueAudit({
              ...pendingGiacenzaAudit,
              idRiga: newRow.id,
              dopo: structuredClone(newRow),
            });
          }

          queueAudit({
            utente: operatore,
            azione: newRow.rettificaDi ? 'RETTIFICA_RIGA' : 'CREAZIONE_RIGA',
            registro: type,
            idRiga: newRow.id,
            partita: newRow.partita,
            prima: null,
            dopo: structuredClone(newRow),
            dettagli: queuedToExistingLotto
              ? {
                  accodataALottoEsistente: true,
                  confermaRegistroGiaStampato: Boolean(
                    alreadyPrintedOnOfficial && payload._confermaAccodaStampato
                  ),
                }
              : undefined,
          });

          return {
            respond: ({ state: committedState, appConfig: committedCfg }) => {
              const rowIndex = committedState[listKey].findIndex((r) => r.id === newRow.id);
              return sendJson(res, 201, {
                ok: true,
                row: newRow,
                rowVersion: newRow.rowVersion,
                rowIndex,
                totalRows: committedState[listKey].length,
                queuedToExistingLotto,
                volumesSummary: buildVolumesSummary(committedState, committedCfg),
                warnings: valRes.warnings,
                cellPreviews: valRes.cellPreviews,
                quadraturaSummary: buildQuadraturaMutationSummary(
                  type === 'cdm' ? newRow.partita : newRow.partitaCdm
                ),
              });
            },
          };
        });
      }

      // API: Storno / Annullamento riga (con opzionale creazione riga sostitutiva collegata)
      const annullaMatch = /^\/api\/rows\/(cdm|csm)\/([^/]+)\/annulla$/.exec(pathname);
      if (annullaMatch && req.method === 'POST') {
        if (!ensureWritableOr409(res)) return;
        const [, type, id] = annullaMatch;
        if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
        const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
        const payload = await readJsonObject(req);
        const motivo = String(payload.motivo || '').trim();

        return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
          ensureVolumesAndRowLinks(draftState, appConfig);
          const idx = draftState[listKey].findIndex((r) => r.id === id);
          if (idx === -1) return abort(sendJson(res, 404, { error: 'Riga non trovata' }));
          const existing = draftState[listKey][idx];
          const rowVol = getVolumeById(draftState, existing.volumeId);
          if (rowVol && rowVol.stato !== 'aperto') {
            return abort(
              sendJson(res, 409, {
                code: 'VOLUME_CHIUSO',
                error: `La riga appartiene a un volume ${rowVol.stato} (Registro ${type.toUpperCase()} n° ${rowVol.numero}) ed è di sola lettura.`,
              })
            );
          }
          if (!verifyMandatoryRowVersion(req, res, payload, existing, urlObj)) {
            return abort();
          }
          const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
          if (!opCheck.ok) return abort();
          const operatore = opCheck.operatore;
          if (motivo.length < 3) {
            return abort(
              sendJson(res, 400, {
                error: "Inserisci il motivo obbligatorio dell'annullamento (almeno 3 caratteri).",
              })
            );
          }

          if (existing.stato === 'ANNULLATA') {
            return abort(sendJson(res, 409, { error: 'Questa riga risulta già annullata.' }));
          }

          const prima = structuredClone(existing);
          const nowIso = new Date().toISOString();
          registerOperatoreInList(draftState, operatore);

          existing.stato = 'ANNULLATA';
          existing.annullataAt = nowIso;
          existing.annullataDa = operatore;
          existing.annullataMotivo = motivo;
          existing.rowVersion = (existing.rowVersion || 1) + 1;

          let rettificaRow = null;
          if (payload.creaRettifica) {
            if (payload.datiRettifica && typeof payload.datiRettifica === 'object') {
              const badRettKeys = findDisallowedObjectKeys(
                payload.datiRettifica,
                new Set(EDITABLE_ROW_FIELDS[type])
              );
              if (badRettKeys.length > 0) {
                return abort(
                  sendJson(res, 422, {
                    ok: false,
                    code: 'CAMPO_NON_AMMESSO',
                    disallowedFields: badRettKeys,
                    error: `Campi di sistema non ammessi in datiRettifica: ${badRettKeys.join(', ')}.`,
                  })
                );
              }
            }
            const baseRettifica = buildWhitelistedRowInput(type, payload.datiRettifica || {}, prima);
            if (!payload.datiRettifica?.partita) {
              baseRettifica.partita = suggestNextPartitaForYear(type, draftState[listKey], prima.data);
            }

            const valRett = validateAndNormalizeRow(type, baseRettifica, draftState[listKey], {
              consentiDateFuture: true,
              confirmedAmbiguous: payload.datiRettifica?._confirmedAmbiguous || payload._confirmedAmbiguous || {},
              sogliaPlausibilitaKg: appConfig?.validazione?.sogliaPlausibilitaKg ?? DEFAULT_PLAUSIBILITY_MAX_KG,
            });
            if (!valRett.ok) {
              return abort(
                sendJson(res, 422, {
                  ok: false,
                  error: 'Dati della riga sostitutiva non validi.',
                  errors: valRett.errors,
                  ambiguous: valRett.ambiguous,
                })
              );
            }

            const origNote = String(valRett.normalized.note || '').trim();
            const linkTag = `Rettifica part. ${prima.partita}`;
            if (!origNote.includes(linkTag)) {
              valRett.normalized.note = origNote ? `${linkTag} - ${origNote}` : linkTag;
            }

            const openVolForRett = getActiveOpenVolume(draftState, type) || rowVol;
            if (openVolForRett) {
              const rettMeta = computeVolumeCoverMeta(openVolForRett, appConfig.registri?.[type]);
              const rettVolRows = draftState[listKey].filter((r) => !r.volumeId || r.volumeId === openVolForRett.id);
              const rettSlots = computeAuthoritativeSlotLayout(rettVolRows, {
                startPageNumber: rettMeta.paginaIniziale,
                rowsPerPage: REGISTER_GEOMETRY[type].rowsPerPage,
              });
              if (rettVolRows.length >= rettMeta.maxRows || rettSlots.nextAvailableSlot > rettMeta.maxRows) {
                return abort(
                  sendJson(res, 409, {
                    ok: false,
                    code: 'VOLUME_PIENO',
                    error: `Impossibile creare la riga sostitutiva: il volume corrente è completo (${rettMeta.maxRows} righe).`,
                  })
                );
              }
            }
            let lastPrintedInRettVol = -1;
            const targetRettVolId = openVolForRett ? openVolForRett.id : existing.volumeId;
            draftState[listKey].forEach((r, rIdx) => {
              if ((!r.volumeId || r.volumeId === targetRettVolId) && r.stampata === true) {
                lastPrintedInRettVol = rIdx;
              }
            });
            const rettInsertIdx = Math.max(idx + 1, lastPrintedInRettVol + 1);
            rettificaRow = {
              id: crypto.randomUUID(),
              ...valRett.normalized,
              volumeId: targetRettVolId,
              rowVersion: 1,
              stato: 'ATTIVA',
              stampata: false,
              ...(rettInsertIdx > idx + 1 ? { fuoriSequenza: true } : {}),
              rettificaDi: existing.id,
              rettificaPartita: prima.partita,
              createdAt: nowIso,
              creatoDa: operatore,
            };
            delete rettificaRow.stampataPagina;
            delete rettificaRow.stampataRigaFoglio;
            delete rettificaRow.stampataAt;
            delete rettificaRow.stampataDa;
            existing.sostituitaDa = rettificaRow.id;
            draftState[listKey].splice(rettInsertIdx, 0, rettificaRow);
          }

          syncCatalogsAndFlatArrays(draftState);
          queueAudit({
            utente: operatore,
            azione: 'ANNULLAMENTO_RIGA',
            registro: type,
            idRiga: existing.id,
            partita: existing.partita,
            motivo,
            prima,
            dopo: structuredClone(existing),
          });

          if (rettificaRow) {
            queueAudit({
              utente: operatore,
              azione: 'RETTIFICA_RIGA',
              registro: type,
              idRiga: rettificaRow.id,
              partita: rettificaRow.partita,
              motivo: `Sostituzione riga annullata ${prima.partita}`,
              prima: { idRigaAnnullata: existing.id, partitaAnnullata: prima.partita },
              dopo: structuredClone(rettificaRow),
            });
          }

          return {
            respond: ({ state: committedState, appConfig: committedCfg }) => {
              const rowIndex = committedState[listKey].findIndex((r) => r.id === existing.id);
              const rettificaIndex = rettificaRow
                ? committedState[listKey].findIndex((r) => r.id === rettificaRow.id)
                : null;
              return sendJson(res, 200, {
                ok: true,
                row: existing,
                rowVersion: existing.rowVersion,
                rowIndex,
                rettificaRow,
                rettificaRowVersion: rettificaRow ? rettificaRow.rowVersion : null,
                rettificaIndex,
                totalRows: committedState[listKey].length,
                volumesSummary: buildVolumesSummary(committedState, committedCfg),
                quadraturaSummary: buildQuadraturaMutationSummary(
                  type === 'cdm'
                    ? rettificaRow?.partita || existing.partita
                    : rettificaRow?.partitaCdm || existing.partitaCdm
                ),
              });
            },
          };
        });
      }

      // API: Modifica ed Eliminazione singola riga (bloccata se già STAMPATA su registro ufficiale salvo Forzatura autorizzata)
      const rowMatch = /^\/api\/rows\/(cdm|csm)\/([^/]+)$/.exec(pathname);
      if (rowMatch) {
        if (!ensureWritableOr409(res)) return;
        const [, type, id] = rowMatch;
        if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
        const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';

        if (req.method === 'DELETE') {
          const payload = await readJsonObject(req, { optional: true });

          return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
            ensureVolumesAndRowLinks(draftState, appConfig);
            const idx = draftState[listKey].findIndex((r) => r.id === id);
            if (idx === -1) return abort(sendJson(res, 404, { error: 'Riga non trovata' }));
            const existing = draftState[listKey][idx];

            const rowVol = getVolumeById(draftState, existing.volumeId);
            if (rowVol && rowVol.stato !== 'aperto') {
              return abort(
                sendJson(res, 409, {
                  code: 'VOLUME_CHIUSO',
                  error: `La riga appartiene a un volume ${rowVol.stato} (Registro ${type.toUpperCase()} n° ${rowVol.numero}) ed è di sola lettura.`,
                })
              );
            }

            if (!verifyMandatoryRowVersion(req, res, payload, existing, urlObj)) {
              return abort();
            }

            let printedDeleteAuth = null;
            if (existing.stampata === true) {
              if (!hasPrintedRowForzaturaAttempt(payload, { includeGenericMotivo: true })) {
                return abort(
                  sendJson(res, 409, {
                    ok: false,
                    code: 'RIGA_STAMPATA_UFFICIALE',
                    error:
                      'Riga già stampata su registro ufficiale: non può essere eliminata o sostituita senza opzione "Forzatura".',
                  })
                );
              }
              printedDeleteAuth = await authorizeForzaturaOperation({
                req,
                res,
                payload,
                rawMotivo: payload._motivoForzaturaStampata ?? payload.motivo,
                scopeKey: `delete:${type}:${id}`,
                registro: type,
                idRiga: id,
                partita: existing.partita,
              });
              if (!printedDeleteAuth.ok) return abort();
              printedDeleteAuth.consumeDualApproval();
            } else {
              const hasPrintedAfter = draftState[listKey]
                .slice(idx + 1)
                .some((r) => (!r.volumeId || r.volumeId === existing.volumeId) && r.stampata === true);
              if (hasPrintedAfter) {
                return abort(
                  sendJson(res, 409, {
                    ok: false,
                    code: 'ELIMINAZIONE_SPOSTA_RIGHE_STAMPATE',
                    suggestStorno: true,
                    error:
                      'Impossibile eliminare o sostituire questa riga perché nel volume seguono righe già stampate sul registro ufficiale (lo spostamento altererebbe gli slot fisici). Usa invece "🚫 Storna" per annullare la riga mantenendone la posizione.',
                  })
                );
              }
            }

            const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
            if (!opCheck.ok) return abort();
            const operatore = opCheck.operatore;

            const prima = structuredClone(existing);
            const prevRowId = idx > 0 ? draftState[listKey][idx - 1].id : null;
            draftState[listKey].splice(idx, 1);

            registerOperatoreInList(draftState, operatore);
            queueAudit({
              utente: operatore,
              azione: prima.stampata ? 'ELIMINAZIONE_FORZATA_STAMPATA' : 'ELIMINAZIONE_RIGA',
              registro: type,
              idRiga: id,
              partita: prima.partita,
              motivo: printedDeleteAuth
                ? printedDeleteAuth.motivo
                : String(
                    payload.motivo ||
                      (payload.perSostituzione
                        ? 'Eliminazione riga per sostituzione'
                        : 'Eliminazione riga')
                  ).trim(),
              ...(printedDeleteAuth ? { identitaForzatura: printedDeleteAuth.identitaForzatura } : {}),
              prima,
              dopo: null,
            });

            return {
              respond: ({ state: committedState, appConfig: committedCfg }) =>
                sendJson(res, 200, {
                  ok: true,
                  deletedRow: prima,
                  rowVersion: prima.rowVersion || 1,
                  deletedIndex: idx,
                  prevRowId,
                  totalRows: committedState[listKey].length,
                  volumesSummary: buildVolumesSummary(committedState, committedCfg),
                  quadraturaSummary: buildQuadraturaMutationSummary(
                    type === 'cdm' ? prima.partita : prima.partitaCdm
                  ),
                }),
            };
          });
        }

        if (req.method === 'PUT') {
          const payload = await readJsonObject(req);
          const allowedPutKeys = new Set([
            ...EDITABLE_ROW_FIELDS[type],
            ...ROW_PUT_ALLOWED_META_KEYS,
          ]);
          const badPutKeys = findDisallowedObjectKeys(payload, allowedPutKeys);
          if (badPutKeys.length > 0) {
            return sendJson(res, 422, {
              ok: false,
              code: 'CAMPO_NON_AMMESSO',
              disallowedFields: badPutKeys,
              error: `Campi di sistema o non ammessi nella modifica riga ${type.toUpperCase()}: ${badPutKeys.join(', ')}. Le vendite dirette si modificano solo dalle rotte /vendite.`,
            });
          }

          return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
            ensureVolumesAndRowLinks(draftState, appConfig);
            const idx = draftState[listKey].findIndex((r) => r.id === id);
            if (idx === -1) return abort(sendJson(res, 404, { error: 'Riga non trovata' }));
            const existing = draftState[listKey][idx];

            const rowVol = getVolumeById(draftState, existing.volumeId);
            if (rowVol && rowVol.stato !== 'aperto') {
              return abort(
                sendJson(res, 409, {
                  code: 'VOLUME_CHIUSO',
                  error: `La riga appartiene a un volume ${rowVol.stato} (Registro ${type.toUpperCase()} n° ${rowVol.numero}) ed è di sola lettura.`,
                })
              );
            }

            if (!verifyMandatoryRowVersion(req, res, payload, existing, urlObj)) {
              return abort();
            }

            if (existing.stato === 'ANNULLATA') {
              return abort(
                sendJson(res, 409, {
                  error: 'La riga è annullata e non può più essere modificata.',
                })
              );
            }
            let printedPutAuth = null;
            if (existing.stampata === true) {
              if (!hasPrintedRowForzaturaAttempt(payload)) {
                return abort(
                  sendJson(res, 409, {
                    ok: false,
                    code: 'RIGA_STAMPATA_UFFICIALE',
                    error:
                      'La riga è già stata stampata su registro ufficiale e non può più essere modificata. Usa l’opzione "Forzatura" per sbloccarla.',
                  })
                );
              }
              printedPutAuth = await authorizeForzaturaOperation({
                req,
                res,
                payload,
                rawMotivo: payload._motivoForzaturaStampata ?? payload.motivo,
                scopeKey: `put:${type}:${id}`,
                registro: type,
                idRiga: id,
                partita: existing.partita,
              });
              if (!printedPutAuth.ok) return abort();
              printedPutAuth.consumeDualApproval();
            }

            const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
            if (!opCheck.ok) return abort();
            const operatore = opCheck.operatore;

            const whitelistedInput = buildWhitelistedRowInput(type, payload, existing);
            const valRes = validateAndNormalizeRow(type, whitelistedInput, draftState[listKey], {
              excludeRowId: id,
              consentiDateFuture: Boolean(draftState.settings?.general?.consentiDateFuture),
              confirmedAmbiguous: payload._confirmedAmbiguous || {},
              sogliaPlausibilitaKg: appConfig?.validazione?.sogliaPlausibilitaKg ?? DEFAULT_PLAUSIBILITY_MAX_KG,
              todayYmd: currentLocalTodayYmd(),
            });

            if (!valRes.ok) {
              return abort(
                sendJson(res, 422, {
                  ok: false,
                  error: 'Valori non validi nella riga modificata.',
                  errors: valRes.errors,
                  warnings: valRes.warnings,
                  ambiguous: valRes.ambiguous,
                  cellPreviews: valRes.cellPreviews,
                })
              );
            }

            let pendingPutGiacenzaAudit = null;
            if (type === 'cdm') {
              const cdmGiacCheck = checkCdmRowUpdateAgainstGiacenza(
                draftState.cdmRows,
                draftState.csmRows,
                valRes.normalized,
                { excludeCdmRowId: id }
              );
              if (cdmGiacCheck.exceeds) {
                if (!payload._forzaGiacenza) {
                  return abort(
                    sendJson(res, 409, {
                      ok: false,
                      code: 'GIACENZA_SUPERATA',
                      error: cdmGiacCheck.message,
                      giacenzaCheck: cdmGiacCheck,
                    })
                  );
                }
                const giacAuth = await authorizeForzaturaOperation({
                  req,
                  res,
                  payload,
                  rawMotivo: payload._motivoForzatura,
                  scopeKey: `giacenza:put:cdm:${id}`,
                  registro: 'cdm',
                  idRiga: id,
                  partita: valRes.normalized.partita,
                });
                if (!giacAuth.ok) return abort();
                giacAuth.consumeDualApproval();
                pendingPutGiacenzaAudit = {
                  utente: operatore,
                  azione: 'FORZATURA_GIACENZA',
                  registro: 'cdm',
                  idRiga: id,
                  partita: valRes.normalized.partita,
                  motivo: giacAuth.motivo,
                  identitaForzatura: giacAuth.identitaForzatura,
                  dettagli: cdmGiacCheck,
                };
              }
            }

            if (type === 'csm') {
              const giacCheck = checkCsmShipmentAgainstGiacenza(
                draftState.cdmRows,
                draftState.csmRows,
                valRes.normalized,
                { excludeCsmRowId: id }
              );
              if (giacCheck.exceeds) {
                if (!payload._forzaGiacenza) {
                  return abort(
                    sendJson(res, 409, {
                      ok: false,
                      code: 'GIACENZA_SUPERATA',
                      error: giacCheck.message,
                      giacenzaCheck: giacCheck,
                    })
                  );
                }
                const giacAuth = await authorizeForzaturaOperation({
                  req,
                  res,
                  payload,
                  rawMotivo: payload._motivoForzatura,
                  scopeKey: `giacenza:put:csm:${id}`,
                  registro: 'csm',
                  idRiga: id,
                  partita: valRes.normalized.partita,
                });
                if (!giacAuth.ok) return abort();
                giacAuth.consumeDualApproval();
                pendingPutGiacenzaAudit = {
                  utente: operatore,
                  azione: 'FORZATURA_GIACENZA',
                  registro: 'csm',
                  idRiga: id,
                  partita: valRes.normalized.partita,
                  motivo: giacAuth.motivo,
                  identitaForzatura: giacAuth.identitaForzatura,
                  dettagli: giacCheck,
                };
              }
            }

            const prima = structuredClone(existing);
            registerOperatoreInList(draftState, operatore);

            const updated = {
              id,
              ...valRes.normalized,
              volumeId: existing.volumeId,
              rowVersion: (existing.rowVersion || 1) + 1,
              stato: existing.stato || 'ATTIVA',
              stampata: Boolean(existing.stampata),
              ...(existing.stampataPagina !== undefined ? { stampataPagina: existing.stampataPagina } : {}),
              ...(existing.stampataRigaFoglio !== undefined ? { stampataRigaFoglio: existing.stampataRigaFoglio } : {}),
              ...(existing.stampataAt !== undefined ? { stampataAt: existing.stampataAt } : {}),
              ...(existing.stampataDa !== undefined ? { stampataDa: existing.stampataDa } : {}),
              ...(existing.fuoriSequenza ? { fuoriSequenza: true } : {}),
              ...(existing.rettificaDi ? { rettificaDi: existing.rettificaDi } : {}),
              ...(existing.rettificaPartita ? { rettificaPartita: existing.rettificaPartita } : {}),
              ...(existing.sostituitaDa ? { sostituitaDa: existing.sostituitaDa } : {}),
              ...(existing.createdAt ? { createdAt: existing.createdAt } : {}),
              ...(existing.creatoDa ? { creatoDa: existing.creatoDa } : {}),
              updatedAt: new Date().toISOString(),
              modificatoDa: operatore,
            };

            draftState[listKey][idx] = updated;
            syncCatalogsAndFlatArrays(draftState);
            if (pendingPutGiacenzaAudit) {
              queueAudit({
                ...pendingPutGiacenzaAudit,
                prima,
                dopo: structuredClone(updated),
              });
            }
            queueAudit({
              utente: operatore,
              azione: prima.stampata ? 'MODIFICA_FORZATA_STAMPATA' : 'MODIFICA_RIGA',
              registro: type,
              idRiga: id,
              partita: updated.partita,
              motivo: printedPutAuth ? printedPutAuth.motivo : undefined,
              ...(printedPutAuth ? { identitaForzatura: printedPutAuth.identitaForzatura } : {}),
              prima,
              dopo: structuredClone(updated),
            });

            return {
              respond: ({ state: committedState }) =>
                sendJson(res, 200, {
                  ok: true,
                  row: updated,
                  rowVersion: updated.rowVersion,
                  rowIndex: idx,
                  totalRows: committedState[listKey].length,
                  warnings: valRes.warnings,
                  cellPreviews: valRes.cellPreviews,
                  quadraturaSummary: buildQuadraturaMutationSummary(
                    type === 'cdm' ? updated.partita : updated.partitaCdm || prima.partitaCdm
                  ),
                }),
            };
          });
        }
      }

      // API: Scarichi multipli per Vendita Diretta (DdT o Fattura) su una partita CDM
      const venditeAddMatch = /^\/api\/rows\/cdm\/([^/]+)\/vendite$/.exec(pathname);
      if (venditeAddMatch && req.method === 'POST') {
        if (!ensureWritableOr409(res)) return;
        if (!requireAccess(req, res, 'write_cdm').ok) return;
        const cdmId = venditeAddMatch[1];
        const payload = await readJsonObject(req);
        const allowedSaleKeys = new Set([
          'tipoDoc',
          'numDoc',
          'data',
          'quantita',
          'destinatario',
          'note',
          'operatore',
          '_operatore',
          'expectedVersion',
          '_confirmedAmbiguousQuantita',
          '_forzaGiacenza',
          '_motivoForzatura',
          '_passwordForzatura',
          '_motivoForzaturaStampata',
          '_forzaStampata',
          '_dualApprovalId',
        ]);
        const badSaleKeys = findDisallowedObjectKeys(payload, allowedSaleKeys);
        if (badSaleKeys.length > 0) {
          return sendJson(res, 422, {
            ok: false,
            code: 'CAMPO_NON_AMMESSO',
            disallowedFields: badSaleKeys,
            error: `Campi di sistema o non ammessi nella vendita diretta: ${badSaleKeys.join(', ')}.`,
          });
        }

        return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
          ensureVolumesAndRowLinks(draftState, appConfig);
          const idx = draftState.cdmRows.findIndex((r) => r.id === cdmId);
          if (idx === -1) return abort(sendJson(res, 404, { error: 'Partita CDM non trovata' }));
          const cdmRow = draftState.cdmRows[idx];

          const rowVol = getVolumeById(draftState, cdmRow.volumeId);
          if (rowVol && rowVol.stato !== 'aperto') {
            return abort(
              sendJson(res, 409, {
                code: 'VOLUME_CHIUSO',
                error: `Impossibile registrare scarichi: la riga appartiene a un volume ${rowVol.stato} di sola lettura.`,
              })
            );
          }
          if (!verifyMandatoryRowVersion(req, res, payload, cdmRow, urlObj)) {
            return abort();
          }
          const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
          if (!opCheck.ok) return abort();
          const operatore = opCheck.operatore;
          if (cdmRow.stato === 'ANNULLATA') {
            return abort(sendJson(res, 409, { error: 'Impossibile registrare vendite su una riga CDM annullata.' }));
          }

          let printedSaleAuth = null;
          if (cdmRow.stampata === true) {
            if (!hasPrintedRowForzaturaAttempt(payload)) {
              return abort(
                sendJson(res, 409, {
                  ok: false,
                  code: 'RIGA_STAMPATA_UFFICIALE',
                  error:
                    'La riga CDM risulta già stampata su registro ufficiale: autorizza la Forzatura per aggiornare gli scarichi di vendita diretta.',
                })
              );
            }
            printedSaleAuth = await authorizeForzaturaOperation({
              req,
              res,
              payload,
              rawMotivo: payload._motivoForzaturaStampata ?? payload.motivo,
              scopeKey: `vendite:add:${cdmId}`,
              registro: 'cdm',
              idRiga: cdmId,
              partita: cdmRow.partita,
            });
            if (!printedSaleAuth.ok) return abort();
            printedSaleAuth.consumeDualApproval();
          }

          const saleVal = validateVenditaDirettaPayload(payload, {
            defaultDate: cdmRow.data || currentLocalTodayYmd(),
            consentiDateFuture: Boolean(draftState.settings?.general?.consentiDateFuture),
            confirmedAmbiguousQuantita: payload._confirmedAmbiguousQuantita,
            sogliaPlausibilitaKg: appConfig?.validazione?.sogliaPlausibilitaKg ?? DEFAULT_PLAUSIBILITY_MAX_KG,
            todayYmd: currentLocalTodayYmd(),
          });
          if (!saleVal.ok) {
            return abort(
              sendJson(res, 422, {
                ok: false,
                error: Object.values(saleVal.errors)[0] || 'Controlla i dati della vendita diretta.',
                errors: saleVal.errors,
                ambiguous: saleVal.ambiguous,
              })
            );
          }

          let pendingSaleGiacenzaAudit = null;
          const giacCheck = checkCdmDirectSaleAgainstGiacenza(
            draftState.cdmRows,
            draftState.csmRows,
            cdmRow.partita,
            saleVal.sale.quantitaGrams
          );
          if (giacCheck.exceeds) {
            if (!payload._forzaGiacenza) {
              return abort(
                sendJson(res, 409, {
                  ok: false,
                  code: 'GIACENZA_SUPERATA',
                  error: giacCheck.message,
                  giacenzaCheck: giacCheck,
                })
              );
            }
            const saleGiacAuth = await authorizeForzaturaOperation({
              req,
              res,
              payload,
              rawMotivo: payload._motivoForzatura,
              scopeKey: `giacenza:vendita:${cdmId}`,
              registro: 'cdm',
              idRiga: cdmId,
              partita: cdmRow.partita,
            });
            if (!saleGiacAuth.ok) return abort();
            saleGiacAuth.consumeDualApproval();
            pendingSaleGiacenzaAudit = {
              utente: operatore,
              azione: 'FORZATURA_GIACENZA',
              registro: 'cdm',
              idRiga: cdmRow.id,
              partita: cdmRow.partita,
              motivo: saleGiacAuth.motivo,
              identitaForzatura: saleGiacAuth.identitaForzatura,
              dettagli: giacCheck,
            };
          }

          const prima = structuredClone(cdmRow);
          if (!Array.isArray(cdmRow.venditeDirette)) cdmRow.venditeDirette = [];
          const newSale = {
            id: crypto.randomUUID(),
            ...saleVal.sale,
            operatore,
            createdAt: new Date().toISOString(),
          };
          cdmRow.venditeDirette.push(newSale);
          syncCdmPrintFieldsFromVendite(cdmRow);
          cdmRow.rowVersion = (cdmRow.rowVersion || 1) + 1;
          cdmRow.updatedAt = new Date().toISOString();
          cdmRow.modificatoDa = operatore;

          registerOperatoreInList(draftState, operatore);
          if (!draftState.catalogs || !Array.isArray(draftState.catalogs.destinatari)) {
            syncCatalogsAndFlatArrays(draftState);
          }
          if (
            newSale.destinatario &&
            !draftState.catalogs.destinatari.some(
              (d) => formatDestinatarioDisplay(d).toLowerCase() === newSale.destinatario.toLowerCase()
            )
          ) {
            const dashIdx = newSale.destinatario.indexOf(' - ');
            draftState.catalogs.destinatari.push({
              id: crypto.randomUUID(),
              nome: dashIdx !== -1 ? newSale.destinatario.slice(0, dashIdx).trim() : newSale.destinatario,
              indirizzo: dashIdx !== -1 ? newSale.destinatario.slice(dashIdx + 3).trim() : '',
              attivo: true,
            });
            syncCatalogsAndFlatArrays(draftState);
          }

          if (pendingSaleGiacenzaAudit) {
            queueAudit({
              ...pendingSaleGiacenzaAudit,
              prima,
              dopo: structuredClone(cdmRow),
            });
          }
          queueAudit({
            utente: operatore,
            azione: prima.stampata ? 'MODIFICA_FORZATA_STAMPATA' : 'VENDITA_DIRETTA_CDM',
            registro: 'cdm',
            idRiga: cdmRow.id,
            partita: cdmRow.partita,
            motivo: printedSaleAuth
              ? `${printedSaleAuth.motivo} — ${newSale.tipoDoc === 'FATTURA' ? 'Fattura' : 'DdT'} n° ${newSale.numDoc} (${newSale.quantita} Kg)`
              : `${newSale.tipoDoc === 'FATTURA' ? 'Fattura' : 'DdT'} n° ${newSale.numDoc} (${newSale.quantita} Kg)${newSale.destinatario ? ' -> ' + newSale.destinatario : ''}`,
            ...(printedSaleAuth ? { identitaForzatura: printedSaleAuth.identitaForzatura } : {}),
            prima,
            dopo: structuredClone(cdmRow),
          });

          return {
            respond: ({ state: committedState }) =>
              sendJson(res, 201, {
                ok: true,
                sale: newSale,
                row: cdmRow,
                rowVersion: cdmRow.rowVersion,
                rowIndex: committedState.cdmRows.findIndex((r) => r.id === cdmRow.id),
                totalRows: committedState.cdmRows.length,
                quadraturaSummary: buildQuadraturaMutationSummary(cdmRow.partita),
              }),
          };
        });
      }

      const venditeDelMatch = /^\/api\/rows\/cdm\/([^/]+)\/vendite\/([^/]+)$/.exec(pathname);
      if (venditeDelMatch && req.method === 'DELETE') {
        if (!ensureWritableOr409(res)) return;
        if (!requireAccess(req, res, 'write_cdm').ok) return;
        const [, cdmId, saleId] = venditeDelMatch;
        const payload = await readJsonObject(req, { optional: true });

        return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
          ensureVolumesAndRowLinks(draftState, appConfig);
          const cdmRow = draftState.cdmRows.find((r) => r.id === cdmId);
          if (!cdmRow) return abort(sendJson(res, 404, { error: 'Partita CDM non trovata' }));

          const rowVol = getVolumeById(draftState, cdmRow.volumeId);
          if (rowVol && rowVol.stato !== 'aperto') {
            return abort(
              sendJson(res, 409, {
                code: 'VOLUME_CHIUSO',
                error: `Impossibile rimuovere scarichi: il volume è ${rowVol.stato}.`,
              })
            );
          }
          if (!verifyMandatoryRowVersion(req, res, payload, cdmRow, urlObj)) {
            return abort();
          }
          const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
          if (!opCheck.ok) return abort();
          const operatore = opCheck.operatore;

          let printedDelSaleAuth = null;
          if (cdmRow.stampata === true) {
            if (!hasPrintedRowForzaturaAttempt(payload, { includeGenericMotivo: true })) {
              return abort(
                sendJson(res, 409, {
                  ok: false,
                  code: 'RIGA_STAMPATA_UFFICIALE',
                  error:
                    'La riga CDM risulta già stampata su registro ufficiale: autorizza la Forzatura per rimuovere uno scarico.',
                })
              );
            }
            printedDelSaleAuth = await authorizeForzaturaOperation({
              req,
              res,
              payload,
              rawMotivo: payload._motivoForzaturaStampata ?? payload.motivo,
              scopeKey: `vendite:del:${cdmId}:${saleId}`,
              registro: 'cdm',
              idRiga: cdmId,
              partita: cdmRow.partita,
            });
            if (!printedDelSaleAuth.ok) return abort();
            printedDelSaleAuth.consumeDualApproval();
          }

          if (!Array.isArray(cdmRow.venditeDirette)) cdmRow.venditeDirette = [];
          const sIdx = cdmRow.venditeDirette.findIndex((v) => v.id === saleId);
          if (sIdx === -1) return abort(sendJson(res, 404, { error: 'Scarico vendita diretta non trovato' }));

          const prima = structuredClone(cdmRow);
          const [removedSale] = cdmRow.venditeDirette.splice(sIdx, 1);
          syncCdmPrintFieldsFromVendite(cdmRow);
          cdmRow.rowVersion = (cdmRow.rowVersion || 1) + 1;
          cdmRow.updatedAt = new Date().toISOString();
          cdmRow.modificatoDa = operatore;

          queueAudit({
            utente: operatore,
            azione: prima.stampata ? 'MODIFICA_FORZATA_STAMPATA' : 'RIMOZIONE_VENDITA_DIRETTA_CDM',
            registro: 'cdm',
            idRiga: cdmRow.id,
            partita: cdmRow.partita,
            motivo: printedDelSaleAuth
              ? `${printedDelSaleAuth.motivo} — Rimosso scarico ${removedSale.tipoDoc} ${removedSale.numDoc} (${removedSale.quantita} Kg)`
              : `Rimosso scarico ${removedSale.tipoDoc} ${removedSale.numDoc} (${removedSale.quantita} Kg)`,
            ...(printedDelSaleAuth ? { identitaForzatura: printedDelSaleAuth.identitaForzatura } : {}),
            prima,
            dopo: structuredClone(cdmRow),
          });

          return {
            respond: ({ state: committedState }) =>
              sendJson(res, 200, {
                ok: true,
                removedSale,
                row: cdmRow,
                rowVersion: cdmRow.rowVersion,
                rowIndex: committedState.cdmRows.findIndex((r) => r.id === cdmRow.id),
                totalRows: committedState.cdmRows.length,
                quadraturaSummary: buildQuadraturaMutationSummary(cdmRow.partita),
              }),
          };
        });
      }

      // API: Trasferisci una partita CDM nel registro CSM (CDM -> CSM unidirezionale, scaricando tutta o parte della giacenza residua)
      const transferMatch = /^\/api\/transfer-to-csm\/([^/]+)$/.exec(pathname);
      if (transferMatch && req.method === 'POST') {
        if (!ensureWritableOr409(res)) return;
        if (!requireAccess(req, res, 'write_csm').ok) return;
        const cdmId = transferMatch[1];
        const payload = await readJsonObject(req, { optional: true });

        return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
          ensureVolumesAndRowLinks(draftState, appConfig);
          const openCsmVol = getActiveOpenVolume(draftState, 'csm');
          if (!openCsmVol) {
            return abort(
              sendJson(res, 409, {
                code: 'NESSUN_VOLUME_APERTO',
                error: 'Nessun volume aperto per il Registro CSM. Apri un nuovo volume CSM prima di trasferire.',
              })
            );
          }
          const csmMeta = computeVolumeCoverMeta(openCsmVol, appConfig.registri?.csm);
          const csmVolRows = draftState.csmRows.filter((r) => !r.volumeId || r.volumeId === openCsmVol.id);
          const csmSlots = computeAuthoritativeSlotLayout(csmVolRows, {
            startPageNumber: csmMeta.paginaIniziale,
            rowsPerPage: REGISTER_GEOMETRY.csm.rowsPerPage,
          });
          if (csmVolRows.length >= csmMeta.maxRows || csmSlots.nextAvailableSlot > csmMeta.maxRows) {
            return abort(
              sendJson(res, 409, {
                code: 'VOLUME_PIENO',
                error: `Il volume CSM corrente (n° ${openCsmVol.numero}) è completo (${csmMeta.maxRows} righe). Chiudi il volume CSM e apri il successivo.`,
              })
            );
          }
          const cdmRow = draftState.cdmRows.find((r) => r.id === cdmId);
          if (!cdmRow) return abort(sendJson(res, 404, { error: 'Partita CDM non trovata' }));
          if (!verifyMandatoryRowVersion(req, res, payload, cdmRow, urlObj)) {
            return abort();
          }
          const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
          if (!opCheck.ok) return abort();
          const operatore = opCheck.operatore;
          if (cdmRow.stato === 'ANNULLATA') {
            return abort(
              sendJson(res, 409, {
                error: 'Impossibile trasferire al CSM una partita CDM annullata.',
              })
            );
          }

          const sogliaSnap = draftState.settings?.quadratura?.sogliaGiorniGiacenza ?? 5;
          const quad = computeQuadratura(draftState.cdmRows, draftState.csmRows, {
            sogliaGiorni: sogliaSnap,
            todayYmd: currentLocalTodayYmd(),
          });
          const cdmQuad = quad.giacenzaByCdmId[cdmId];
          const dispGrams = cdmQuad ? cdmQuad.giacenzaGrams : (cdmRow.quantitaUscitaGrams || 0);

          if (!payload.quantitaIngresso && dispGrams <= 0 && !payload._forzaGiacenza) {
            return abort(
              sendJson(res, 409, {
                ok: false,
                code: 'GIACENZA_SUPERATA',
                error: `La partita CDM ${cdmRow.partita} non ha giacenza residua disponibile (${formatGramsToIt(dispGrams)} Kg).`,
                giacenzaCheck: {
                  exceeds: true,
                  partitaCdm: cdmRow.partita,
                  disponibilePrimaGrams: dispGrams,
                  candidateGrams: cdmRow.quantitaUscitaGrams || 0,
                  eccedenzaGrams: Math.abs(dispGrams - (cdmRow.quantitaUscitaGrams || 0)),
                },
              })
            );
          }

          const targetDate = payload.data || cdmRow.data || currentLocalTodayYmd();
          const suggestedPartita =
            payload.partita || suggestNextPartitaForYear('csm', draftState.csmRows, targetDate);
          const qtyStr =
            payload.quantitaIngresso ||
            (dispGrams > 0 ? formatGramsToIt(dispGrams) : cdmRow.quantitaUscita || cdmRow.quantitaIngresso);

          const cdmSiglaUpper = String(cdmRow.ddrUscitaSigla || '').trim().toUpperCase();
          const isDirectSaleSigla = ['DDT', 'FT', 'FATT', 'FATT.', 'FATTURA', 'DDT/FT'].includes(cdmSiglaUpper);

          const rawCsm = {
            partita: suggestedPartita,
            data: targetDate,
            ddtIngresso: payload.ddtIngresso || '',
            ddrIngressoSigla: payload.ddrIngressoSigla ?? (isDirectSaleSigla ? '' : cdmRow.ddrUscitaSigla || ''),
            ddrIngressoNum: payload.ddrIngressoNum ?? (isDirectSaleSigla ? '' : cdmRow.ddrUscitaNum || ''),
            partitaCdm: cdmRow.partita || '',
            specie: cdmRow.specie || '',
            quantitaIngresso: qtyStr,
            caliMorie: payload.caliMorie ?? '0',
            pesoConfezionato: qtyStr,
            ddtUscita: payload.ddtUscita || '',
            destinatario: payload.destinatario || '',
            note: payload.note || (cdmRow.note ? `Da CDM part. ${cdmRow.partita}` : ''),
          };

          const valRes = validateAndNormalizeRow('csm', rawCsm, draftState.csmRows, {
            consentiDateFuture: Boolean(draftState.settings?.general?.consentiDateFuture),
            confirmedAmbiguous: payload._confirmedAmbiguous || {},
            sogliaPlausibilitaKg: appConfig?.validazione?.sogliaPlausibilitaKg ?? DEFAULT_PLAUSIBILITY_MAX_KG,
            todayYmd: currentLocalTodayYmd(),
          });
          if (!valRes.ok) {
            return abort(
              sendJson(res, 422, {
                ok: false,
                error: Object.values(valRes.errors)[0] || 'Impossibile completare il trasferimento al CSM.',
                errors: valRes.errors,
                ambiguous: valRes.ambiguous,
              })
            );
          }

          const giacCheck = checkCsmShipmentAgainstGiacenza(
            draftState.cdmRows,
            draftState.csmRows,
            valRes.normalized
          );
          let pendingTransferGiacenzaAudit = null;
          if (giacCheck.exceeds) {
            if (!payload._forzaGiacenza) {
              return abort(
                sendJson(res, 409, {
                  ok: false,
                  code: 'GIACENZA_SUPERATA',
                  error: giacCheck.message,
                  giacenzaCheck: giacCheck,
                })
              );
            }
            const trAuth = await authorizeForzaturaOperation({
              req,
              res,
              payload,
              rawMotivo: payload._motivoForzatura,
              scopeKey: `giacenza:transfer:${cdmId}`,
              registro: 'csm',
              idRiga: cdmId,
              partita: valRes.normalized.partita,
            });
            if (!trAuth.ok) return abort();
            trAuth.consumeDualApproval();
            pendingTransferGiacenzaAudit = {
              utente: operatore,
              azione: 'FORZATURA_GIACENZA',
              registro: 'csm',
              partita: valRes.normalized.partita,
              motivo: trAuth.motivo,
              identitaForzatura: trAuth.identitaForzatura,
              prima: {
                cdmId: cdmRow.id,
                partitaCdm: cdmRow.partita,
                disponibilePrimaGrams: giacCheck.disponibilePrimaGrams,
              },
              dettagli: giacCheck,
            };
          }

          registerOperatoreInList(draftState, operatore);
          const nowIso = new Date().toISOString();
          const cdmPrima = structuredClone(cdmRow);
          const csmRow = {
            id: crypto.randomUUID(),
            ...valRes.normalized,
            volumeId: openCsmVol.id,
            rowVersion: 1,
            stato: 'ATTIVA',
            stampata: false,
            createdAt: nowIso,
            creatoDa: operatore,
          };

          if (!cdmRow.stampata && !String(cdmRow.alCsmNum || '').trim()) {
            cdmRow.alCsmNum = 'IT 41';
          }
          cdmRow.rowVersion = (cdmRow.rowVersion || 1) + 1;
          cdmRow.updatedAt = nowIso;
          cdmRow.modificatoDa = operatore;

          draftState.csmRows.push(csmRow);
          syncCatalogsAndFlatArrays(draftState);
          if (pendingTransferGiacenzaAudit) {
            queueAudit({
              ...pendingTransferGiacenzaAudit,
              idRiga: csmRow.id,
              dopo: structuredClone(csmRow),
            });
          }
          queueAudit({
            utente: operatore,
            azione: 'TRASFERIMENTO_CSM',
            registro: 'csm',
            idRiga: csmRow.id,
            partita: csmRow.partita,
            prima: { cdmId: cdmRow.id, partitaCdm: cdmRow.partita, cdmPrima },
            dopo: structuredClone(csmRow),
            dettagli: { cdmId: cdmRow.id, cdmDopo: structuredClone(cdmRow) },
          });

          return {
            respond: ({ state: committedState, appConfig: committedCfg }) =>
              sendJson(res, 201, {
                ok: true,
                csmRow,
                rowVersion: csmRow.rowVersion,
                csmRowIndex: committedState.csmRows.findIndex((r) => r.id === csmRow.id),
                cdmRow,
                cdmRowVersion: cdmRow.rowVersion,
                cdmRowIndex: committedState.cdmRows.findIndex((r) => r.id === cdmRow.id),
                totalCdmRows: committedState.cdmRows.length,
                totalCsmRows: committedState.csmRows.length,
                volumesSummary: buildVolumesSummary(committedState, committedCfg),
                warnings: valRes.warnings,
                quadraturaSummary: buildQuadraturaMutationSummary(cdmRow.partita),
              }),
          };
        });
      }

      // API: Piano di stampa incrementale / ristampa su prestampato A3 (2.1 + 3.2 per volume)
      const printPlanMatch = /^\/api\/print\/plan\/(cdm|csm)$/.exec(pathname);
      if (printPlanMatch && req.method === 'GET') {
        const type = printPlanMatch[1];
        const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
        const targetVol = resolveTargetVolume(type, urlObj.searchParams.get('volumeId') || '');
        const volRows = targetVol
          ? state[listKey].filter((r) => !r.volumeId || r.volumeId === targetVol.id)
          : state[listKey];
        const reprintParam = urlObj.searchParams.get('reprintIds');
        const reprintRowIds = reprintParam
          ? reprintParam.split(',').map((s) => s.trim()).filter(Boolean)
          : null;
        const startPageNumber = targetVol
          ? Number(targetVol.paginaIniziale) || 1
          : Number(state.settings?.[type]?.startPageNumber) || 1;
        const plan = computeIncrementalPrintPlan(volRows, {
          startPageNumber,
          rowsPerPage: REGISTER_GEOMETRY[type].rowsPerPage,
          reprintRowIds,
        });
        return sendJson(res, 200, { ok: true, plan, volume: targetVol });
      }

      // API: Conferma esplicita "Ho stampato correttamente" -> marca le righe come stampate (2.1 + 3.2)
      const printConfirmMatch = /^\/api\/print\/confirm\/(cdm|csm)$/.exec(pathname);
      if (printConfirmMatch && req.method === 'POST') {
        if (!ensureWritableOr409(res)) return;
        const type = printConfirmMatch[1];
        if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
        const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
        const payload = await readJsonObject(req);
        const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
        if (!opCheck.ok) return;
        const operatore = opCheck.operatore;
        const rowIds = Array.isArray(payload.rowIds) ? payload.rowIds : [];

        if (rowIds.length === 0) {
          return sendJson(res, 400, { error: 'Nessuna riga selezionata da marcare come stampata.' });
        }

        return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
          const targetVol =
            payload.volumeId === 'all'
              ? null
              : payload.volumeId
                ? getVolumeById(draftState, payload.volumeId)
                : getActiveOpenVolume(draftState, type) ||
                  (draftState.volumes || []).filter((v) => v.tipo === type).slice(-1)[0] ||
                  null;
          const volRows = targetVol
            ? draftState[listKey].filter((r) => !r.volumeId || r.volumeId === targetVol.id)
            : draftState[listKey];
          const targetSet = new Set(rowIds);
          const startPageNumber = targetVol
            ? Number(targetVol.paginaIniziale) || 1
            : Number(draftState.settings?.[type]?.startPageNumber) || 1;
          const maxPageNumber = targetVol ? Number(targetVol.paginaFinale) || Infinity : Infinity;
          const rowsPerPage = REGISTER_GEOMETRY[type].rowsPerPage;

          const inv = verifySlotInvariant(volRows, {
            startPageNumber,
            rowsPerPage,
            volumeId: targetVol?.id || type,
          });
          if (!inv.ok) {
            const c = inv.conflicts[0];
            return abort(
              sendJson(res, 409, {
                ok: false,
                code: 'CONFLITTO_SLOT_STAMPA',
                error: `Conflitto slot sul registro ufficiale: Pag. ${c.paginaRegistro}, Riga ${c.rigaFoglio} risulta assegnata a più righe.`,
              })
            );
          }

          for (const row of volRows) {
            if (!targetSet.has(row.id) || row.stampata === true) continue;
            const slot = inv.layout.byRowId.get(row.id);
            if (slot && slot.paginaRegistro > maxPageNumber) {
              return abort(
                sendJson(res, 409, {
                  ok: false,
                  code: 'VOLUME_PIENO',
                  error: `La riga "${row.partita}" cade su Pag. ${slot.paginaRegistro}, oltre la pagina finale (${maxPageNumber}) del volume corrente.`,
                })
              );
            }
          }

          const nowIso = new Date().toISOString();
          const markedRows = [];

          registerOperatoreInList(draftState, operatore);
          for (const row of volRows) {
            if (!targetSet.has(row.id)) continue;
            if (
              row.stampata === true &&
              Number.isInteger(row.stampataPagina) &&
              Number.isInteger(row.stampataRigaFoglio)
            ) {
              continue;
            }
            const slot = inv.layout.byRowId.get(row.id);
            if (!slot) continue;
            const pagina = slot.paginaRegistro;
            const rigaFoglio = slot.rigaFoglio;
            row.stampata = true;
            row.stampataAt = nowIso;
            row.stampataPagina = pagina;
            row.stampataRigaFoglio = rigaFoglio;
            row.stampataDa = operatore;
            row.rowVersion = (row.rowVersion || 1) + 1;
            markedRows.push({
              id: row.id,
              partita: row.partita,
              pagina,
              rigaFoglio,
              rowVersion: row.rowVersion,
              dopo: structuredClone(row),
            });
          }

          queueAudit({
            utente: operatore,
            azione: 'CONFERMA_STAMPA',
            registro: type,
            motivo: 'Conferma esplicita "Ho stampato correttamente"',
            dettagli: {
              markedCount: markedRows.length,
              righe: markedRows,
            },
          });

          return {
            respond: ({ state: committedState }) =>
              sendJson(res, 200, {
                ok: true,
                markedCount: markedRows.length,
                markedRows: markedRows.map(
                  ({
                    id: mId,
                    partita: mPart,
                    pagina: mPag,
                    rigaFoglio: mRig,
                    rowVersion: mVer,
                    dopo: mRow,
                  }) => ({
                    id: mId,
                    partita: mPart,
                    pagina: mPag,
                    rigaFoglio: mRig,
                    rowVersion: mVer,
                    rowIndex: committedState[listKey].findIndex((r) => r.id === mId),
                    row: mRow,
                  })
                ),
                totalRows: committedState[listKey].length,
              }),
          };
        });
      }

      // API: Richiesta di ristampa di una o più righe già stampate (registrata nell'audit, 2.1)
      const printReprintMatch = /^\/api\/print\/reprint\/(cdm|csm)$/.exec(pathname);
      if (printReprintMatch && req.method === 'POST') {
        const type = printReprintMatch[1];
        if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
        const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
        const payload = await readJsonObject(req);
        const motivo = String(payload.motivo || 'Ristampa riga su modulo').trim();
        const rowIds = Array.isArray(payload.rowIds) ? payload.rowIds.filter(Boolean) : [];

        if (rowIds.length === 0) {
          return sendJson(res, 400, { error: 'Specifica almeno una riga da ristampare.' });
        }

        const allowScalar = rowIds.length === 1;
        const targetPartite = [];
        for (const rId of rowIds) {
          const targetRow = state[listKey].find((r) => r.id === rId);
          if (!targetRow) {
            return sendJson(res, 404, { ok: false, error: `Riga da ristampare non trovata (${rId}).` });
          }
          if (!verifyMandatoryRowVersion(req, res, payload, targetRow, urlObj, { allowScalar })) {
            return;
          }
          targetPartite.push(targetRow.partita);
        }
        const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
        if (!opCheck.ok) return;
        const operatore = opCheck.operatore;

        await recordAuditEvents({
          utente: operatore,
          azione: 'RISTAMPA_RIGA',
          registro: type,
          idRiga: rowIds.length === 1 ? rowIds[0] : null,
          partita: targetPartite.join(', '),
          motivo,
          dettagli: { rowIds, partite: targetPartite },
        });

        const pdfUrl = `/api/pdf/${type}?layoutMode=solo_dati_a3&includeCover=false&reprintIds=${encodeURIComponent(rowIds.join(','))}&download=1`;
        return sendJson(res, 200, { ok: true, pdfUrl });
      }

      // API: Pagina PDF di calibrazione stampante con crocini e griglia in mm (2.2)
      if (pathname === '/api/pdf/calibrazione' && req.method === 'GET') {
        const profileId = urlObj.searchParams.get('profileId') || '';
        const prof = (state.profiliStampante || []).find((p) => p.id === profileId);
        const defaultFormato = prof?.formatoCarta === 'a4' ? 'a4' : 'a3';
        const formatoCarta = urlObj.searchParams.has('formatoCarta')
          ? normalizeFormatoCarta(urlObj.searchParams.get('formatoCarta'), defaultFormato)
          : defaultFormato;
        const offsetMmX =
          urlObj.searchParams.has('offsetMmX') && urlObj.searchParams.get('offsetMmX').trim() !== ''
            ? parseBoundedNumber(urlObj.searchParams.get('offsetMmX'), 'offsetMmX', { min: -100, max: 100 })
            : (prof?.offsetMmX ?? 0);
        const offsetMmY =
          urlObj.searchParams.has('offsetMmY') && urlObj.searchParams.get('offsetMmY').trim() !== ''
            ? parseBoundedNumber(urlObj.searchParams.get('offsetMmY'), 'offsetMmY', { min: -100, max: 100 })
            : (prof?.offsetMmY ?? 0);
        const scalaPercent =
          urlObj.searchParams.has('scalaPercent') && urlObj.searchParams.get('scalaPercent').trim() !== ''
            ? parseBoundedNumber(urlObj.searchParams.get('scalaPercent'), 'scalaPercent', { min: 25, max: 250 })
            : (prof?.scalaPercent ?? 100);
        const nomeProfilo = urlObj.searchParams.get('nomeProfilo') || prof?.nome || 'Calibrazione Manuale';

        const pdfBuf = generateCalibrationPdf({
          formatoCarta,
          offsetMmX,
          offsetMmY,
          scalaPercent,
          nomeProfilo,
        });
        const download = urlObj.searchParams.get('download') === '1';
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': pdfBuf.length,
          'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="Pagina_Calibrazione_${formatoCarta.toUpperCase()}_CLAM.pdf"`,
          'Cache-Control': 'no-store',
        });
        return res.end(pdfBuf);
      }

      // API: Genera PDF Riepiloghi e Statistiche (3.4)
      if (pathname === '/api/pdf/stats' && req.method === 'GET') {
        const from = (urlObj.searchParams.get('from') || '').trim();
        const to = (urlObj.searchParams.get('to') || '').trim();
        const stats = computeStatistics(state.cdmRows, state.csmRows, {
          from,
          to,
          catalogs: state.catalogs,
        });
        const filterLabel = describeActiveFiltersIt(urlObj.searchParams);
        const pdfBuf = generateStatsPdf(stats, filterLabel);
        const dateTag = currentLocalTodayYmd();
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': pdfBuf.length,
          'Content-Disposition': `attachment; filename="Riepiloghi_Statistiche_CLAM_${dateTag}.pdf"`,
          'Cache-Control': 'no-store',
        });
        return res.end(pdfBuf);
      }

      // API: Genera PDF Report Quadratura
      if (pathname === '/api/pdf/quadratura' && req.method === 'GET') {
        const sogliaParam = parseOptionalSogliaGiorni(urlObj.searchParams);
        const filteredCdm = filterRegisterRows(state.cdmRows, urlObj.searchParams);
        const filteredCsm = filterRegisterRows(state.csmRows, urlObj.searchParams);
        const report = computeQuadratura(filteredCdm, filteredCsm, {
          sogliaGiorni: sogliaParam ?? state.settings?.quadratura?.sogliaGiorniGiacenza ?? 5,
          todayYmd: currentLocalTodayYmd(),
        });
        const filterLabel = describeActiveFiltersIt(urlObj.searchParams);
        const pdfBuf = generateQuadraturaPdf(report, filterLabel);
        const dateTag = currentLocalTodayYmd();
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': pdfBuf.length,
          'Content-Disposition': `attachment; filename="Quadratura_Partite_CLAM_${dateTag}.pdf"`,
          'Cache-Control': 'no-store',
        });
        return res.end(pdfBuf);
      }

      // API: Verifica avvisi di troncamento celle ("…") prima della stampa PDF (2.6)
      const pdfWarnMatch = /^\/api\/pdf-warnings\/(cdm|csm)$/.exec(pathname);
      if (pdfWarnMatch && req.method === 'GET') {
        const type = pdfWarnMatch[1];
        const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
        const isOnlyUnprinted = urlObj.searchParams.get('onlyUnprinted') === 'true';
        const rowsToCheck = isOnlyUnprinted
          ? state[listKey].filter((r) => !r.stampata)
          : filterRegisterRows(state[listKey], urlObj.searchParams);
        const opts = { ...(state.settings[type] || {}) };
        const profileId = urlObj.searchParams.get('profileId') || opts.profiloStampanteId;
        if (profileId) {
          const prof = (state.profiliStampante || []).find((p) => p.id === profileId);
          if (prof) {
            opts.formatoCarta = prof.formatoCarta;
            opts.scalaPercent = prof.scalaPercent;
          }
        }
        if (urlObj.searchParams.has('layoutMode')) opts.layoutMode = urlObj.searchParams.get('layoutMode');
        const warnings = inspectRegisterPdfWarnings({ type, rows: rowsToCheck, options: opts });
        return sendJson(res, 200, { ok: true, warnings });
      }

      // API: Generate PDF (GET for live iframe preview or download, POST for custom subset/options)
      const pdfMatch = /^\/api\/pdf\/(cdm|csm)$/.exec(pathname);
      if (pdfMatch && (req.method === 'GET' || req.method === 'POST')) {
        const type = pdfMatch[1];
        const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
        let rowsToRender = state[listKey];
        let opts = {
          ...(state.settings[type] || {}),
          veterinario: appConfig.veterinario,
        };

        // 3.1 & 3.2: calcola automaticamente "DA PAG.", "A PAG.", "N° PAGINE" e prima pagina dal volume selezionato o corrente
        const volIdParam = req.method === 'GET' ? urlObj.searchParams.get('volumeId') || '' : '';
        const targetVol = resolveTargetVolume(type, volIdParam);
        if (targetVol) {
          const coverMeta = computeVolumeCoverMeta(targetVol, appConfig.registri?.[type]);
          opts.daPag = coverMeta.daPag;
          opts.aPag = coverMeta.aPag;
          opts.numPagine = coverMeta.numPagine;
          opts.startPageNumber = coverMeta.paginaIniziale;
          if (req.method === 'GET') {
            rowsToRender = rowsToRender.filter((r) => !r.volumeId || r.volumeId === targetVol.id);
          }
        }

        // Se è associato o passato un profilo stampante (2.2), applica offset X/Y, scala e formato carta
        const requestedProfileId =
          req.method === 'GET' && urlObj.searchParams.has('profileId')
            ? urlObj.searchParams.get('profileId')
            : opts.profiloStampanteId;
        if (requestedProfileId) {
          const prof = (state.profiliStampante || []).find((p) => p.id === requestedProfileId);
          if (prof) {
            opts.offsetMmX = prof.offsetMmX ?? 0;
            opts.offsetMmY = prof.offsetMmY ?? 0;
            opts.scalaPercent = prof.scalaPercent ?? 100;
            opts.formatoCarta = prof.formatoCarta || 'a3';
          }
        }

        if (req.method === 'POST') {
          if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
          const body = await readJsonObject(req, { maxBytes: MAX_ARCHIVE_BODY_BYTES });
          if (Array.isArray(body.rows)) rowsToRender = body.rows;
          if (body.options && typeof body.options === 'object' && !Array.isArray(body.options)) {
            opts = { ...opts, ...body.options };
            if (body.options.formatoCarta !== undefined) {
              opts.formatoCarta = normalizeFormatoCarta(body.options.formatoCarta, 'a3');
            }
          }
        } else {
          const isOnlyUnprinted = urlObj.searchParams.get('onlyUnprinted') === 'true';
          const reprintParam = urlObj.searchParams.get('reprintIds');
          const highlightParam = urlObj.searchParams.get('highlightIds');

          // In stampa incrementale o ristampa usa l'intero array per rispettare l'esatto offset di riga (1..31) del foglio
          if (!isOnlyUnprinted && !reprintParam) {
            rowsToRender = filterRegisterRows(rowsToRender, urlObj.searchParams);
            if (hasAnyActiveFilter(urlObj.searchParams)) {
              opts.filterHeaderLabel = describeActiveFiltersIt(urlObj.searchParams);
            }
          }
          if (isOnlyUnprinted) opts.onlyUnprinted = true;
          if (reprintParam) {
            opts.reprintRowIds = reprintParam.split(',').map((s) => s.trim()).filter(Boolean);
          }
          if (highlightParam) {
            opts.highlightRowIds = highlightParam.split(',').map((s) => s.trim()).filter(Boolean);
          }
          for (const key of ['layoutMode', 'daPag', 'aPag', 'textColor']) {
            if (urlObj.searchParams.has(key)) opts[key] = urlObj.searchParams.get(key);
          }
          for (const boolKey of ['includeCover', 'showPageNumbers']) {
            if (urlObj.searchParams.has(boolKey)) {
              opts[boolKey] = urlObj.searchParams.get(boolKey) === 'true';
            }
          }
          const pdfNumRules = {
            startPageNumber: { min: 1, max: 100000, integer: true },
            minTablePages: { min: 1, max: 200, integer: true },
            offsetMmX: { min: -100, max: 100, integer: false },
            offsetMmY: { min: -100, max: 100, integer: false },
            scalaPercent: { min: 25, max: 250, integer: false },
          };
          for (const [numKey, rule] of Object.entries(pdfNumRules)) {
            if (urlObj.searchParams.has(numKey) && urlObj.searchParams.get(numKey).trim() !== '') {
              opts[numKey] = parseBoundedNumber(urlObj.searchParams.get(numKey), numKey, rule);
            }
          }
          if (urlObj.searchParams.has('formatoCarta')) {
            opts.formatoCarta = normalizeFormatoCarta(urlObj.searchParams.get('formatoCarta'), 'a3');
          }
        }

        const pdfBuf = generateRegisterPdf({ type, rows: rowsToRender, options: opts });
        const download = urlObj.searchParams.get('download') === '1';
        const dateTag = currentLocalTodayYmd();
        const filename = `Registro_${type.toUpperCase()}_CLAM_${dateTag}.pdf`;

        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': pdfBuf.length,
          'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${filename}"`,
          'Cache-Control': 'no-store',
        });
        return res.end(pdfBuf);
      }

      // API: Export CSV Riepiloghi e Statistiche (3.4)
      if (pathname === '/api/export-csv/stats' && req.method === 'GET') {
        const from = (urlObj.searchParams.get('from') || '').trim();
        const to = (urlObj.searchParams.get('to') || '').trim();
        const stats = computeStatistics(state.cdmRows, state.csmRows, {
          from,
          to,
          catalogs: state.catalogs,
        });
        const filterLabel = describeActiveFiltersIt(urlObj.searchParams);
        const csv = buildStatsCsv(stats, filterLabel);
        const dateTag = currentLocalTodayYmd();
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="Riepiloghi_Statistiche_CLAM_${dateTag}.csv"`,
        });
        return res.end(csv, 'utf8');
      }

      // API: Export CSV per Quadratura
      if (pathname === '/api/export-csv/quadratura' && req.method === 'GET') {
        const sogliaParam = parseOptionalSogliaGiorni(urlObj.searchParams);
        const filteredCdm = filterRegisterRows(state.cdmRows, urlObj.searchParams);
        const filteredCsm = filterRegisterRows(state.csmRows, urlObj.searchParams);
        const report = computeQuadratura(filteredCdm, filteredCsm, {
          sogliaGiorni: sogliaParam ?? state.settings?.quadratura?.sogliaGiorniGiacenza ?? 5,
          todayYmd: currentLocalTodayYmd(),
        });
        const filterLabel = describeActiveFiltersIt(urlObj.searchParams);
        const csv = buildQuadraturaCsv(report, filterLabel);
        const dateTag = currentLocalTodayYmd();
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="Quadratura_Partite_CLAM_${dateTag}.csv"`,
        });
        return res.end(csv, 'utf8');
      }

      // API: Export CSV for Excel (CDM / CSM)
      const csvMatch = /^\/api\/export-csv\/(cdm|csm)$/.exec(pathname);
      if (csvMatch && req.method === 'GET') {
        const type = csvMatch[1];
        const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
        const rows = filterRegisterRows(state[listKey], urlObj.searchParams);
        const filterLabel = describeActiveFiltersIt(urlObj.searchParams);
        const csv = buildRegisterCsv(type, rows, filterLabel);
        const dateTag = currentLocalTodayYmd();
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="Registro_${type.toUpperCase()}_CLAM_${dateTag}.csv"`,
        });
        return res.end(csv, 'utf8');
      }

      // API: Export JSON archive backup (B2: solo admin + evento audit ESPORTAZIONE_BACKUP)
      if (req.method === 'GET' && pathname === '/api/backup') {
        if (!requireAccess(req, res, 'admin').ok) return;
        const dateTag = currentLocalTodayYmd();
        const exportFileName = `Backup_Registri_CLAM_${dateTag}.json`;
        const operatore = resolveOperatore(req, {}, urlObj);
        const payloadJson = await withStoreLock(dataDir, async () => {
          const serialized = JSON.stringify(state, null, 2);
          await recordAuditEvents([
            {
              utente: operatore,
              registro: 'SISTEMA',
              azione: 'ESPORTAZIONE_BACKUP',
              idRiga: exportFileName,
              dopo: {
                fileName: exportFileName,
                cdmRows: (state.cdmRows || []).length,
                csmRows: (state.csmRows || []).length,
              },
            },
          ]);
          return serialized;
        });
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${exportFileName}"`,
        });
        return res.end(payloadJson, 'utf8');
      }

      // Serve original untouched template PDFs if user wants to inspect them (B2: requireAccess read con auth attiva)
      const origMatch = /^\/modelli\/(cdm|csm)\.pdf$/.exec(pathname);
      if (origMatch && req.method === 'GET') {
        if (!requireAccess(req, res, 'read').ok) return;
        const file = path.resolve(
          __dirname,
          '..',
          'modelli',
          origMatch[1] === 'cdm' ? 'Modello_CDM_Originale.pdf' : 'Modello_CSM_Originale.pdf'
        );
        try {
          const data = await fs.promises.readFile(file);
          res.writeHead(200, { 'Content-Type': 'application/pdf' });
          return res.end(data);
        } catch (tplErr) {
          const status = tplErr?.code === 'ENOENT' ? 404 : 500;
          return sendJson(res, status, {
            error: status === 404 ? 'Modello PDF non trovato.' : 'Errore caricamento modello PDF.',
          });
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
