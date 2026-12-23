import fs from 'node:fs';
import path from 'node:path';
import { REGISTER_GEOMETRY } from '../pdfEngine.mjs';
import {
  normalizeStoreShape,
  syncCatalogsAndFlatArrays,
  rotatePreOperationBackups,
  isDemoModeRequested,
} from '../store.mjs';
import { migrateStateObject, CURRENT_SCHEMA_VERSION } from '../migrate.mjs';
import { APP_VERSION as PKG_VERSION } from '../version.mjs';
import {
  readAuditEvents,
  queryAuditEventsForPartitaHistory,
  sha256Hex,
  canonicalJsonStringify,
  buildStateRowDigestMap,
} from '../audit.mjs';
import { computeQuadratura } from '../quadratura.mjs';
import {
  filterRegisterRows,
  describeActiveFiltersIt,
  buildPartitaHistory,
} from '../search.mjs';
import { computeStatistics, generateStatsSvg } from '../stats.mjs';
import {
  runIntegrityCheck,
  getSystemStatusInfo,
  buildBackupPreview,
  findPrintedRowsAffectedByRestore,
} from '../integrity.mjs';
import { validateAndNormalizeConfig } from '../config.mjs';
import {
  ensureVolumesAndRowLinks,
  getActiveOpenVolume,
  buildVolumesSummary,
} from '../volumes.mjs';
import { sanitizeUser } from '../auth.mjs';
import { ROUTE_NOT_MATCHED } from './auth.mjs';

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

function validateConfigWhitelistKeys(payload, findDisallowedObjectKeys) {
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
 * Healthcheck pubblico pre-guard (`/health`).
 */
export function handleHealthRoute(req, res, pathname, ctx) {
  if (req.method === 'GET' && pathname === '/health') {
    if (ctx.isAuthEnabled()) {
      return ctx.sendJson(res, 200, { ok: true });
    }
    return ctx.sendJson(res, 200, {
      ok: true,
      status: 'ok',
      port: ctx.activePort,
      host: ctx.activeHost,
    });
  }
  return ROUTE_NOT_MATCHED;
}

/**
 * Rotte di sistema, configurazione, stato, audit, quadratura, statistiche, integrità e backup/ripristino.
 */
export async function handleSystemRoutes(req, res, urlObj, pathname, ctx) {
  const {
    dataDir,
    isHttps,
    insecureHttpLan,
    demo,
    MAX_ARCHIVE_BODY_BYTES,
    startupChainPromise,
    pendingAuditQueue,
    flushPendingAuditQueue,
    sendJson,
    readJsonObject,
    safeJsonParse,
    resolveSafeBackupFile,
    findDisallowedObjectKeys,
    registerOperatoreInList,
    parseOptionalSogliaGiorni,
    currentLocalTodayYmd,
    isAuthEnabled,
    isFirstRunWizardNeeded,
    isNonAdminViewer,
    sanitizeConfigForClient,
    getAuthenticatedUser,
    requireAccess,
    requireValidOperatoreForWrite,
    authorizeForzaturaOperation,
    ensureWritableOr409,
    getQuadraturaSnapshot,
    commitMutation,
  } = ctx;

  if (pathname === '/api/config') {
    if (req.method === 'GET') {
      return sendJson(res, 200, { ok: true, config: sanitizeConfigForClient(ctx.appConfig, req) });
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
      const badCfgKeys = validateConfigWhitelistKeys(payload, findDisallowedObjectKeys);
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
      const val = validateAndNormalizeConfig(payload, ctx.appConfig);
      if (!val.ok) {
        return sendJson(res, 422, {
          ok: false,
          error: 'Correggi i campi non validi nelle Impostazioni.',
          errors: val.errors,
        });
      }
      const wantsAuth = Boolean(val.config.rete.abilitaLan || val.config.rete.richiediAutenticazione);
      const hasActiveAdmin = ctx.users.some((u) => u.ruolo === 'admin' && u.attivo !== false);
      if (wantsAuth && !hasActiveAdmin) {
        return sendJson(res, 422, {
          ok: false,
          error:
            'Prima di attivare l’accesso LAN o l’autenticazione, crea almeno un utente con ruolo Amministratore nella sezione Utenti.',
        });
      }
      const operatore = opCheck.operatore;
      return await commitMutation(
        { touchState: !ctx.readOnlyCorrupt, touchConfig: true },
        async ({ draftState, draftConfig, queueAudit, skipSave }) => {
          const prima = structuredClone(draftConfig);
          Object.assign(draftConfig, val.config);

          let stateTouched = false;
          if (!ctx.readOnlyCorrupt) {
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
    if (events.integrity && !events.integrity.ok && !ctx.systemAlert) {
      ctx.systemAlert = {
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

  if (req.method === 'GET' && pathname === '/api/state') {
    await startupChainPromise;
    if (!ctx.readOnlyCorrupt) {
      ensureVolumesAndRowLinks(ctx.state, ctx.appConfig);
    }
    return sendJson(res, 200, {
      ...ctx.state,
      demoMode: Boolean(ctx.state?.demoMode || isDemoModeRequested({ demo })),
      config: sanitizeConfigForClient(ctx.appConfig, req),
      volumesSummary: buildVolumesSummary(ctx.state, ctx.appConfig),
      currentUser: sanitizeUser(getAuthenticatedUser(req)),
      authEnabled: isAuthEnabled(),
      firstRunWizardNeeded: isFirstRunWizardNeeded(),
      isHttps,
      insecureHttpLan: Boolean(insecureHttpLan),
      forzaturaConfigured: Boolean(ctx.forzaturaUnlockRecord),
      systemAlert: ctx.systemAlert,
      readOnlyCorrupt: ctx.readOnlyCorrupt,
      quadratura: getQuadraturaSnapshot(),
      geometry: {
        cdm: { rowsPerPage: REGISTER_GEOMETRY.cdm.rowsPerPage, columns: REGISTER_GEOMETRY.cdm.columns },
        csm: { rowsPerPage: REGISTER_GEOMETRY.csm.rowsPerPage, columns: REGISTER_GEOMETRY.csm.columns },
      },
    });
  }

  if (req.method === 'GET' && pathname === '/api/quadratura') {
    const sogliaParam = parseOptionalSogliaGiorni(urlObj.searchParams);
    const filteredCdm = filterRegisterRows(ctx.state.cdmRows, urlObj.searchParams);
    const filteredCsm = filterRegisterRows(ctx.state.csmRows, urlObj.searchParams);
    const report = computeQuadratura(filteredCdm, filteredCsm, {
      sogliaGiorni: sogliaParam ?? ctx.state.settings?.quadratura?.sogliaGiorniGiacenza ?? 5,
      todayYmd: currentLocalTodayYmd(),
    });
    return sendJson(res, 200, {
      ok: true,
      report,
      filterLabel: describeActiveFiltersIt(urlObj.searchParams),
    });
  }

  if (req.method === 'GET' && pathname === '/api/partita-history') {
    const partita = (urlObj.searchParams.get('partita') || '').trim();
    if (!partita) {
      return sendJson(res, 400, { error: 'Specifica il numero di partita CDM da consultare.' });
    }
    const targetNorm = partita.toLowerCase();
    const cdmMatches = (ctx.state.cdmRows || []).filter(
      (r) => String(r?.partita || '').trim().toLowerCase() === targetNorm
    );
    const cdmIdSet = new Set(cdmMatches.map((r) => r.id));
    for (const r of ctx.state.cdmRows || []) {
      if (r.rettificaDi && cdmIdSet.has(r.rettificaDi)) cdmIdSet.add(r.id);
      if (r.sostituitaDa && cdmIdSet.has(r.id)) cdmIdSet.add(r.sostituitaDa);
    }
    const linkedPartite = new Set([partita]);
    for (const r of ctx.state.cdmRows || []) {
      if (cdmIdSet.has(r.id) && r.partita) linkedPartite.add(r.partita);
    }
    const linkedLower = new Set(Array.from(linkedPartite).map((p) => String(p).trim().toLowerCase()));
    const csmMatches = (ctx.state.csmRows || []).filter((r) =>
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
      cdmRows: ctx.state.cdmRows,
      csmRows: ctx.state.csmRows,
      auditEvents,
    });
    return sendJson(res, 200, { ok: true, history });
  }

  if (req.method === 'GET' && pathname === '/api/stats') {
    const from = (urlObj.searchParams.get('from') || '').trim();
    const to = (urlObj.searchParams.get('to') || '').trim();
    const stats = computeStatistics(ctx.state.cdmRows, ctx.state.csmRows, {
      from,
      to,
      catalogs: ctx.state.catalogs,
    });
    const svg = generateStatsSvg(stats);
    const filterLabel = describeActiveFiltersIt(urlObj.searchParams);
    return sendJson(res, 200, { ok: true, stats, svg, filterLabel });
  }

  if (req.method === 'GET' && pathname === '/api/system/status') {
    const status = await getSystemStatusInfo({
      dataDir,
      activePort: ctx.activePort,
      host: ctx.activeHost,
      appVersion: PKG_VERSION,
      schemaVersion: ctx.state?.version || CURRENT_SCHEMA_VERSION,
      lastIntegrityReport: ctx.lastIntegrityReport,
    });
    status.lanEnabled = Boolean(ctx.appConfig.rete?.abilitaLan);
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
    ctx.lastIntegrityReport = await runIntegrityCheck({ state: ctx.state, dataDir });
    return sendJson(res, 200, { ok: true, report: ctx.lastIntegrityReport });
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
      const preview = buildBackupPreview(parsedArchive, sourceName, ctx.state);
      return sendJson(res, 200, { ok: true, preview });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/ack-alert') {
    if (!requireAccess(req, res, 'write_any').ok) return;
    if (pendingAuditQueue.length > 0) {
      await flushPendingAuditQueue();
    }
    if (!ctx.readOnlyCorrupt && pendingAuditQueue.length === 0) {
      ctx.systemAlert = null;
    }
    return sendJson(res, 200, { ok: true, systemAlert: ctx.systemAlert });
  }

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
      imported = migrateStateObject(normalizeStoreShape(archiveSourceObj), ctx.appConfig);
      ensureVolumesAndRowLinks(imported, ctx.appConfig);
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
        if (ctx.readOnlyCorrupt && fs.existsSync(dbFile)) {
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
            maxPreBackups: ctx.appConfig?.backup?.maxPreOperazione ?? 20,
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
            ctx.readOnlyCorrupt = false;
            if (
              ctx.systemAlert?.code !== 'AUDIT_WRITE_FAILED' &&
              ctx.systemAlert?.code !== 'AUDIT_TRUNCATED' &&
              ctx.systemAlert?.code !== 'AUDIT_CHAIN_BROKEN'
            ) {
              ctx.systemAlert = null;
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
              systemAlert: ctx.systemAlert,
              readOnlyCorrupt: ctx.readOnlyCorrupt,
              quadratura: getQuadraturaSnapshot(),
            }),
        };
      }
    );
  }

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

  return ROUTE_NOT_MATCHED;
}
