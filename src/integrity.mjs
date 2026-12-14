import fs from 'fs';
import path from 'path';
import { computeQuadratura } from './quadratura.mjs';
import { extractRowYear } from './validation.mjs';
import { computeNetGrams } from './numbers.mjs';
import { readAuditEvents } from './audit.mjs';

/**
 * Sottopunto 3.7: Verifica completa di integrità dell'archivio dati e coerenza con l'audit log.
 */
export async function runIntegrityCheck({ state, dataDir }) {
  const errors = [];
  const warnings = [];

  const cdmRows = state?.cdmRows || [];
  const csmRows = state?.csmRows || [];

  // 1) Controllo pesi in grammi interi, campi obbligatori e storni (più righe con lo stesso Lotto/Partita sono consentite e accodate)
  const checkRegister = (type, rows) => {
    rows.forEach((r, idx) => {
      const posLabel = `${type.toUpperCase()} riga #${idx + 1} (${r.partita || 'senza partita'})`;
      if (!r.id) errors.push(`${posLabel}: ID univoco mancante.`);
      if (!r.partita) errors.push(`${posLabel}: numero partita/lotto mancante.`);

      const inG = r.quantitaIngressoGrams;
      const caliG = r.caliMorieGrams ?? 0;
      const outKey = type === 'cdm' ? 'quantitaUscitaGrams' : 'pesoConfezionatoGrams';
      const outG = r[outKey];

      if (!Number.isInteger(inG) || inG <= 0) {
        errors.push(`${posLabel}: quantità ingresso in grammi non valida (${inG}).`);
      } else if (!Number.isInteger(caliG) || caliG < 0 || caliG > inG) {
        errors.push(`${posLabel}: cali e morie incoerenti (${caliG} g su ${inG} g).`);
      } else if (Number.isInteger(outG) && outG !== computeNetGrams(inG, caliG)) {
        errors.push(
          `${posLabel}: peso netto (${outG} g) diverso da ingresso − cali (${computeNetGrams(inG, caliG)} g).`
        );
      }

      if (type === 'cdm' && Array.isArray(r.venditeDirette)) {
        r.venditeDirette.forEach((v, sIdx) => {
          if (!Number.isInteger(v?.quantitaGrams) || v.quantitaGrams <= 0) {
            errors.push(`${posLabel}: vendita diretta #${sIdx + 1} con quantità in grammi non valida (${v?.quantitaGrams}).`);
          }
          if (!String(v?.numDoc || '').trim()) {
            errors.push(`${posLabel}: vendita diretta #${sIdx + 1} priva di numero documento DdT/Fattura.`);
          }
        });
      }

      if (r.stato === 'ANNULLATA') {
        if (!r.annullataMotivo || String(r.annullataMotivo).trim().length < 2) {
          errors.push(`${posLabel}: riga marcata ANNULLATA senza motivo registrato.`);
        }
        if (!r.annullataDa) {
          warnings.push(`${posLabel}: riga ANNULLATA priva dell'indicazione dell'operatore.`);
        }
      }
    });
  };

  checkRegister('cdm', cdmRows);
  checkRegister('csm', csmRows);

  // 1b) Controllo riferimenti ai volumi (3.2) e coerenza slot di stampa autoritativi (A2)
  const volById = new Map(
    Array.isArray(state?.volumes) ? state.volumes.map((v) => [v.id, v]) : []
  );
  const checkVolumes = volById.size > 0;
  for (const [type, rows] of [
    ['cdm', cdmRows],
    ['csm', csmRows],
  ]) {
    const seenPrintedSlots = new Map(); // "volKey:pagina:riga" -> label riga precedente
    rows.forEach((r, idx) => {
      const posLabel = `${type.toUpperCase()} riga #${idx + 1} (${r.partita || 'senza partita'})`;
      const vol = r.volumeId ? volById.get(r.volumeId) : null;
      if (checkVolumes && (!r.volumeId || !vol)) {
        errors.push(
          `${type.toUpperCase()} riga #${idx + 1} (${r.partita}): riferimento volume mancante o inesistente (${r.volumeId || 'vuoto'}).`
        );
      }
      if (r.stampata === true) {
        const pag = r.stampataPagina;
        const rig = r.stampataRigaFoglio;
        if (!Number.isInteger(pag) || pag < 1 || !Number.isInteger(rig) || rig < 1 || rig > 31) {
          errors.push(
            `${posLabel}: riga marcata stampata con posizione di stampa mancante o incoerente (stampataPagina=${pag ?? 'vuoto'}, stampataRigaFoglio=${rig ?? 'vuoto'}).`
          );
        } else {
          if (vol) {
            const minP = Number(vol.paginaIniziale) || 1;
            const maxP = Number(vol.paginaFinale) || Infinity;
            if (pag < minP || pag > maxP) {
              errors.push(
                `${posLabel}: stampataPagina (${pag}) fuori dall'intervallo pagine (${minP}–${maxP}) del volume ${vol.id}.`
              );
            }
          }
          const slotKey = `${r.volumeId || type}:${pag}:${rig}`;
          if (seenPrintedSlots.has(slotKey)) {
            errors.push(
              `${posLabel}: slot di stampa duplicato (Pag. ${pag}, Riga ${rig}) già assegnato a ${seenPrintedSlots.get(slotKey)}.`
            );
          } else {
            seenPrintedSlots.set(slotKey, posLabel);
          }
        }
      }
    });
  }

  // 2) Controllo Quadratura (eventuali giacenze negative)
  const quad = computeQuadratura(cdmRows, csmRows, {
    sogliaGiorni: state?.settings?.quadratura?.sogliaGiorniGiacenza ?? 5,
  });

  // 3) Controllo integrità file audit.log e coerenza con lo stato attuale delle righe
  const auditFile = path.join(dataDir, 'audit.log');
  let auditLineCount = 0;
  let invalidAuditLines = 0;
  const allEventsChrono = [];

  if (fs.existsSync(auditFile)) {
    const rawAudit = await fs.promises.readFile(auditFile, 'utf8');
    const lines = rawAudit.split(/\r?\n/).filter((l) => l.trim().length > 0);
    auditLineCount = lines.length;
    lines.forEach((line, i) => {
      try {
        allEventsChrono.push(JSON.parse(line));
      } catch {
        invalidAuditLines++;
        errors.push(`Audit log riga #${i + 1}: formato JSON corrotto.`);
      }
    });
  }

  // Trova l'eventuale ultimo RIPRISTINO_BACKUP per verificare le righe create successivamente
  let lastRestoreIdx = -1;
  for (let i = allEventsChrono.length - 1; i >= 0; i--) {
    if (allEventsChrono[i].azione === 'RIPRISTINO_BACKUP') {
      lastRestoreIdx = i;
      break;
    }
  }

  const existingRowIds = new Set([...cdmRows.map((r) => r.id), ...csmRows.map((r) => r.id)]);
  const postRestoreEvents = allEventsChrono.slice(lastRestoreIdx + 1);
  const deletedRowIds = new Set(
    postRestoreEvents
      .filter(
        (ev) =>
          (ev.azione === 'ELIMINAZIONE_RIGA' || ev.azione === 'ELIMINAZIONE_FORZATA_STAMPATA') &&
          ev.idRiga
      )
      .map((ev) => ev.idRiga)
  );
  const forcedPartite = new Set();

  for (const ev of postRestoreEvents) {
    if (
      (ev.azione === 'CREAZIONE_RIGA' ||
        ev.azione === 'RETTIFICA_RIGA' ||
        ev.azione === 'TRASFERIMENTO_CSM') &&
      ev.idRiga
    ) {
      if (!existingRowIds.has(ev.idRiga) && !deletedRowIds.has(ev.idRiga)) {
        errors.push(
          `Incoerenza Audit ↔ Archivio: la riga ${ev.partita || ev.idRiga} (${ev.registro?.toUpperCase() || ''}) risulta creata nell'audit log ma non è presente in archivio!`
        );
      }
    }
    if (ev.azione === 'FORZATURA_GIACENZA') {
      const pRef = ev.dettagli?.partitaCdm || (ev.registro === 'cdm' ? ev.partita : '');
      if (pRef) forcedPartite.add(String(pRef).toLowerCase());
    }
  }

  for (const neg of quad.partiteGiacenzaNegativa) {
    if (forcedPartite.has(String(neg.partita).toLowerCase())) {
      warnings.push(
        `Partita CDM ${neg.partita}: giacenza negativa (${neg.giacenzaFormatted} Kg) giustificata da forzatura nell'audit.`
      );
    } else {
      errors.push(
        `Partita CDM ${neg.partita}: giacenza negativa (${neg.giacenzaFormatted} Kg) priva di forzatura registrata nell'audit.`
      );
    }
  }

  return {
    ok: errors.length === 0,
    checkedAt: new Date().toISOString(),
    summary: {
      cdmRowsCount: cdmRows.length,
      csmRowsCount: csmRows.length,
      auditEventsCount: auditLineCount,
      invalidAuditLines,
      errorsCount: errors.length,
      warningsCount: warnings.length,
    },
    errors,
    warnings,
  };
}

/**
 * Legge le informazioni sullo stato del sistema, ultimo backup e spazio libero su disco (3.7).
 */
export async function getSystemStatusInfo({
  dataDir,
  activePort,
  host = '127.0.0.1',
  appVersion = '1.0.0',
  schemaVersion = 3,
  lastIntegrityReport = null,
}) {
  const backupDir = path.join(dataDir, 'backup');
  let latestBackup = null;
  let backupsCount = 0;

  if (fs.existsSync(backupDir)) {
    const files = (await fs.promises.readdir(backupDir)).filter((f) => f.toLowerCase().endsWith('.json'));
    backupsCount = files.length;
    let bestMtime = -1;
    for (const name of files) {
      const fullPath = path.join(backupDir, name);
      const st = await fs.promises.stat(fullPath);
      if (st.mtimeMs > bestMtime) {
        bestMtime = st.mtimeMs;
        latestBackup = {
          fileName: name,
          sizeBytes: st.size,
          modifiedAt: st.mtime.toISOString(),
        };
      }
    }
  }

  let diskFreeBytes = null;
  let diskTotalBytes = null;
  try {
    if (typeof fs.statfsSync === 'function') {
      const stFs = fs.statfsSync(dataDir);
      diskFreeBytes = Number(stFs.bavail) * Number(stFs.bsize);
      diskTotalBytes = Number(stFs.blocks) * Number(stFs.bsize);
    }
  } catch {
    diskFreeBytes = null;
  }

  return {
    appVersion,
    nodeVersion: process.version,
    schemaVersion,
    host,
    port: activePort,
    dataDir: path.resolve(dataDir),
    backupsCount,
    latestBackup,
    diskFreeBytes,
    diskTotalBytes,
    lastIntegrityReport,
  };
}

/**
 * Costruisce l'anteprima sicura di un oggetto di backup prima del ripristino guidato (3.7).
 */
export function buildBackupPreview(parsed, sourceName = 'File caricato') {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Il file non contiene un archivio JSON valido.');
  }
  const cdm = Array.isArray(parsed.cdmRows) ? parsed.cdmRows : [];
  const csm = Array.isArray(parsed.csmRows) ? parsed.csmRows : [];
  const allDates = [...cdm.map((r) => r.data), ...csm.map((r) => r.data)]
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')))
    .sort();

  return {
    sourceName,
    version: parsed.version || 1,
    updatedAt: parsed.updatedAt || null,
    cdmTotal: cdm.length,
    cdmActive: cdm.filter((r) => r.stato !== 'ANNULLATA').length,
    cdmCancelled: cdm.filter((r) => r.stato === 'ANNULLATA').length,
    csmTotal: csm.length,
    csmActive: csm.filter((r) => r.stato !== 'ANNULLATA').length,
    csmCancelled: csm.filter((r) => r.stato === 'ANNULLATA').length,
    minDate: allDates[0] || null,
    maxDate: allDates[allDates.length - 1] || null,
  };
}
