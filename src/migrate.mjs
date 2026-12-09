import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import {
  DEFAULT_DATA_DIR,
  createPreMigrationBackup,
  normalizeStoreShape,
  syncCatalogsAndFlatArrays,
  saveStore,
  withStoreLock,
} from './store.mjs';
import { coerceLegacyKgToGrams, computeNetGrams } from './numbers.mjs';
import { appendAuditEvent } from './audit.mjs';
import { ensureVolumesAndRowLinks } from './volumes.mjs';
import { loadConfigSync } from './config.mjs';

const __filename = fileURLToPath(import.meta.url);
export const CURRENT_SCHEMA_VERSION = 4;

function extractTwoDigitYearFromDate(dateStr) {
  const s = String(dateStr ?? '').trim();
  const iso = /^(\d{4})-/.exec(s);
  if (iso) return iso[1].slice(2);
  const it = /\/(\d{2}|\d{4})$/.exec(s);
  if (it) return it[1].length === 4 ? it[1].slice(2) : it[1];
  return String(new Date().getFullYear()).slice(2);
}

function migrateRow(row, type) {
  const copy = { ...row };
  if (!copy.id) {
    copy.id = crypto.randomUUID();
  }
  if (!copy.stato) {
    copy.stato = 'ATTIVA';
  }
  if (copy.stampata === undefined) {
    copy.stampata = false;
  }

  // Sottopunto 2.5: migra le righe CSM in formato S-001 assegnando l'anno dalla data della riga (es. S-001/26)
  if (type === 'csm') {
    const p = String(copy.partita ?? '').trim();
    const mPlainS = /^(S-0*\d+)$/i.exec(p);
    if (mPlainS) {
      const yy = extractTwoDigitYearFromDate(copy.data);
      copy.partita = `${mPlainS[1].toUpperCase()}/${yy}`;
    }
  }

  // Sottopunto 2.3: assicura presenza campi strutturati opzionali di tracciabilità CDM senza toccare note esistenti
  if (type === 'cdm') {
    if (copy.zonaProduzione === undefined) copy.zonaProduzione = '';
    if (copy.classeSanitaria === undefined) copy.classeSanitaria = '';
    if (copy.dataOraInizioDep === undefined) copy.dataOraInizioDep = '';
    if (copy.dataOraFineDep === undefined) copy.dataOraFineDep = '';
    if (copy.temperaturaAcqua === undefined) copy.temperaturaAcqua = '';
  }

  const qIn = Number.isInteger(copy.quantitaIngressoGrams)
    ? copy.quantitaIngressoGrams
    : coerceLegacyKgToGrams(copy.quantitaIngresso) ?? 0;
  const cali = Number.isInteger(copy.caliMorieGrams)
    ? copy.caliMorieGrams
    : coerceLegacyKgToGrams(copy.caliMorie) ?? 0;

  copy.quantitaIngressoGrams = qIn;
  copy.caliMorieGrams = cali;

  if (type === 'cdm') {
    const existingOut = Number.isInteger(copy.quantitaUscitaGrams)
      ? copy.quantitaUscitaGrams
      : coerceLegacyKgToGrams(copy.quantitaUscita);
    copy.quantitaUscitaGrams =
      existingOut !== null && existingOut > 0 ? existingOut : Math.max(0, computeNetGrams(qIn, cali));
  } else {
    const existingOut = Number.isInteger(copy.pesoConfezionatoGrams)
      ? copy.pesoConfezionatoGrams
      : coerceLegacyKgToGrams(copy.pesoConfezionato);
    copy.pesoConfezionatoGrams =
      existingOut !== null && existingOut > 0 ? existingOut : Math.max(0, computeNetGrams(qIn, cali));
  }

  if (!Number.isInteger(copy.rowVersion) || copy.rowVersion < 1) {
    copy.rowVersion = 1;
  }

  return copy;
}

/**
 * Trasforma in memoria un oggetto archivio v1/v2/v3 in schema v4 (con volumi e rowVersion) senza perdere alcun campo o riga esistente.
 */
export function migrateStateObject(rawState, config = null) {
  const cloned = structuredClone(rawState);
  const normalized = normalizeStoreShape(cloned);
  syncCatalogsAndFlatArrays(normalized);

  normalized.cdmRows = normalized.cdmRows.map((r) => migrateRow(r, 'cdm'));
  normalized.csmRows = normalized.csmRows.map((r) => migrateRow(r, 'csm'));

  ensureVolumesAndRowLinks(normalized, config);

  if (!Array.isArray(normalized.operatori)) {
    normalized.operatori = [];
  }
  normalized.settings.general = {
    consentiDateFuture: false,
    ...(normalized.settings?.general || {}),
  };
  normalized.settings.quadratura = {
    sogliaGiorniGiacenza: 5,
    ...(normalized.settings?.quadratura || {}),
  };
  normalized.version = CURRENT_SCHEMA_VERSION;
  return normalized;
}

function needsMigration(state) {
  if (!state || typeof state !== 'object') return false;
  if ((Number(state.version) || 1) < CURRENT_SCHEMA_VERSION) return true;
  if (!state.catalogs || !Array.isArray(state.catalogs.sigleDdr)) return true;
  if (!Array.isArray(state.volumes) || state.volumes.length < 2) return true;
  if ((state.csmRows || []).some((r) => /^S-\d+$/i.test(String(r.partita ?? '').trim()))) return true;
  if ((state.cdmRows || []).some((r) => !Number.isInteger(r.quantitaIngressoGrams) || !r.stato || !r.volumeId || !r.rowVersion)) return true;
  if ((state.csmRows || []).some((r) => !Number.isInteger(r.quantitaIngressoGrams) || !r.stato || !r.volumeId || !r.rowVersion)) return true;
  return false;
}

/**
 * Esegue il backup preventivo e migra `archivio_clam.json` allo schema corrente senza perdite.
 */
export async function migrateArchiveOnDisk(
  dataDir = DEFAULT_DATA_DIR,
  { operatore = 'Sistema (Migrazione)' } = {}
) {
  return withStoreLock(dataDir, async () => {
    const dbFile = path.join(dataDir, 'archivio_clam.json');
    if (!fs.existsSync(dbFile)) {
      return { migrated: false, backupPath: null, state: null };
    }

    const raw = await fs.promises.readFile(dbFile, 'utf8');
    const parsed = JSON.parse(raw);

    if (!needsMigration(parsed)) {
      return { migrated: false, backupPath: null, state: normalizeStoreShape(parsed) };
    }

    const fromVer = Number(parsed.version) || 1;
    const backupPath = await createPreMigrationBackup(dataDir, `v${fromVer}_to_v${CURRENT_SCHEMA_VERSION}`);
    const cfg = loadConfigSync(dataDir);
    const migratedState = migrateStateObject(parsed, cfg);

    await saveStore(migratedState, dataDir);
    await appendAuditEvent(dataDir, {
      utente: operatore,
      azione: 'MIGRAZIONE_ARCHIVIO',
      motivo: `Aggiornamento schema dati v${fromVer} -> v${CURRENT_SCHEMA_VERSION}`,
      dettagli: {
        fromVersion: fromVer,
        toVersion: CURRENT_SCHEMA_VERSION,
        backupFile: backupPath ? path.basename(backupPath) : null,
        cdmCount: migratedState.cdmRows.length,
        csmCount: migratedState.csmRows.length,
      },
    });

    return { migrated: true, backupPath, state: migratedState };
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const targetDir = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_DATA_DIR;
  migrateArchiveOnDisk(targetDir)
    .then((res) => {
      if (res.migrated) {
        console.log(`[OK] Migrazione completata in "${targetDir}".`);
        console.log(`     Backup salvato in: ${res.backupPath}`);
        console.log(`     Righe migrate: CDM=${res.state.cdmRows.length}, CSM=${res.state.csmRows.length}`);
      } else {
        console.log(`[OK] Nessuna migrazione necessaria per "${targetDir}" (schema già aggiornato).`);
      }
    })
    .catch((err) => {
      console.error(`[ERRORE MIGRAZIONE] ${err.message}`);
      process.exit(1);
    });
}
