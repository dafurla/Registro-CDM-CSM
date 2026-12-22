import fs from 'fs';
import path from 'path';
import { computeQuadratura } from './quadratura.mjs';
import { computeNetGrams } from './numbers.mjs';
import { CURRENT_SCHEMA_VERSION } from './migrate.mjs';
import { APP_VERSION } from './version.mjs';
import { readExternalBackupStatusSync } from './store.mjs';
import {
  verifyAuditChain,
  computeCanonicalRowDigest,
} from './audit.mjs';

const ROW_SNAPSHOT_ACTIONS = new Set([
  'CREAZIONE_RIGA',
  'RETTIFICA_RIGA',
  'MODIFICA_RIGA',
  'MODIFICA_FORZATA_STAMPATA',
  'ANNULLAMENTO_RIGA',
  'VENDITA_DIRETTA_CDM',
  'RIMOZIONE_VENDITA_DIRETTA_CDM',
]);

/**
 * Individua le righe già stampate su registro ufficiale che verrebbero rimosse o modificate
 * da un archivio candidato al ripristino (M3).
 */
export function findPrintedRowsAffectedByRestore(currentState, candidateState) {
  const affected = [];
  for (const [type, listKey] of [
    ['cdm', 'cdmRows'],
    ['csm', 'csmRows'],
  ]) {
    const curRows = Array.isArray(currentState?.[listKey]) ? currentState[listKey] : [];
    const nextRows = Array.isArray(candidateState?.[listKey]) ? candidateState[listKey] : [];
    const nextById = new Map(nextRows.filter((r) => r?.id).map((r) => [r.id, r]));

    for (const oldRow of curRows) {
      if (!oldRow?.id || oldRow.stampata !== true) continue;
      const cand = nextById.get(oldRow.id);
      if (!cand) {
        affected.push({
          registro: type,
          id: oldRow.id,
          partita: oldRow.partita,
          tipoImpatto: 'RIMOSSA',
        });
        continue;
      }
      if (
        cand.stampata !== true ||
        cand.stampataPagina !== oldRow.stampataPagina ||
        cand.stampataRigaFoglio !== oldRow.stampataRigaFoglio ||
        computeCanonicalRowDigest(type, cand) !== computeCanonicalRowDigest(type, oldRow)
      ) {
        affected.push({
          registro: type,
          id: oldRow.id,
          partita: oldRow.partita,
          tipoImpatto: 'MODIFICATA',
        });
      }
    }
  }
  return affected;
}

/**
 * Sottopunto 3.7 + M3: Verifica completa di integrità dell'archivio dati, della catena di hash SHA-256
 * dell'audit log (inclusi i segmenti ruotati e `data/audit.head`) e coerenza bidirezionale Archivio <-> Audit.
 */
export async function runIntegrityCheck({ state, dataDir }) {
  const errors = [];
  const warnings = [];

  const cdmRows = state?.cdmRows || [];
  const csmRows = state?.csmRows || [];

  // 1) Controllo pesi in grammi interi, campi obbligatori e storni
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
            errors.push(
              `${posLabel}: vendita diretta #${sIdx + 1} con quantità in grammi non valida (${v?.quantitaGrams}).`
            );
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
    const seenPrintedSlots = new Map();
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

  // 3) Verifica catena di hash SHA-256 dell'audit log e troncamento (audit.head)
  const chainReport = await verifyAuditChain(dataDir);
  for (const chainErr of chainReport.errors) {
    errors.push(chainErr);
  }
  const allEventsChrono = chainReport.eventsChrono;

  // 4) Elaborazione completa della storia audit (senza ignorare ciò che precede i ripristini!)
  //    e verifica bidirezionale Archivio <-> Audit Log (M3)
  const expectedRowsById = new Map(); // id -> { registro, partita, rowVersion, contentHash, hasSnapshot, lastAction }
  const printEventById = new Map(); // id -> { pagina, rigaFoglio, partita }
  const forcedPartite = new Set();
  let restoreDiscontinuitiesCount = 0;

  const setExpectedFromRowObj = (reg, id, rowObj, action) => {
    if (!id) return;
    if (rowObj && typeof rowObj === 'object') {
      expectedRowsById.set(id, {
        registro: reg,
        partita: rowObj.partita || '',
        rowVersion: rowObj.rowVersion || 1,
        contentHash: computeCanonicalRowDigest(reg, rowObj),
        hasSnapshot: true,
        lastAction: action,
      });
    } else {
      expectedRowsById.set(id, {
        registro: reg,
        partita: '',
        rowVersion: null,
        contentHash: null,
        hasSnapshot: false,
        lastAction: action,
      });
    }
  };

  for (const ev of allEventsChrono) {
    if (ev.azione === 'ANCORA_CATENA' && ev.dettagli?.baselineRowDigests) {
      for (const [rId, dig] of Object.entries(ev.dettagli.baselineRowDigests)) {
        if (!expectedRowsById.has(rId)) {
          expectedRowsById.set(rId, {
            registro: dig.registro,
            partita: dig.partita || '',
            rowVersion: dig.rowVersion || 1,
            contentHash: dig.contentHash || null,
            hasSnapshot: Boolean(dig.contentHash),
            lastAction: 'ANCORA_CATENA',
          });
          if (dig.stampata && Number.isInteger(dig.stampataPagina) && Number.isInteger(dig.stampataRigaFoglio)) {
            printEventById.set(rId, {
              pagina: dig.stampataPagina,
              rigaFoglio: dig.stampataRigaFoglio,
              partita: dig.partita || '',
            });
          }
        }
      }
      continue;
    }

    if (ROW_SNAPSHOT_ACTIONS.has(ev.azione) && ev.idRiga) {
      const reg = ev.registro || 'cdm';
      setExpectedFromRowObj(reg, ev.idRiga, ev.dopo, ev.azione);
      if (ev.dopo && typeof ev.dopo === 'object') {
        const prev = expectedRowsById.get(ev.idRiga);
        if (prev) prev.partita = ev.dopo.partita || ev.partita || '';
      } else if (ev.partita) {
        const prev = expectedRowsById.get(ev.idRiga);
        if (prev) prev.partita = ev.partita;
      }
    } else if (ev.azione === 'TRASFERIMENTO_CSM' && ev.idRiga) {
      setExpectedFromRowObj('csm', ev.idRiga, ev.dopo, ev.azione);
      if (ev.dettagli?.cdmId && ev.dettagli?.cdmDopo) {
        setExpectedFromRowObj('cdm', ev.dettagli.cdmId, ev.dettagli.cdmDopo, 'TRASFERIMENTO_CSM_CDM');
      }
    } else if (
      (ev.azione === 'ELIMINAZIONE_RIGA' || ev.azione === 'ELIMINAZIONE_FORZATA_STAMPATA') &&
      ev.idRiga
    ) {
      expectedRowsById.delete(ev.idRiga);
      printEventById.delete(ev.idRiga);
    } else if (ev.azione === 'CONFERMA_STAMPA') {
      const reg = ev.registro || 'cdm';
      for (const item of ev.dettagli?.righe || []) {
        if (!item?.id) continue;
        printEventById.set(item.id, {
          pagina: item.pagina,
          rigaFoglio: item.rigaFoglio,
          partita: item.partita || '',
        });
        if (item.dopo && typeof item.dopo === 'object') {
          setExpectedFromRowObj(reg, item.id, item.dopo, 'CONFERMA_STAMPA');
        } else if (expectedRowsById.has(item.id)) {
          const cur = expectedRowsById.get(item.id);
          cur.rowVersion = item.rowVersion || (cur.rowVersion ? cur.rowVersion + 1 : null);
          cur.contentHash = null; // Evento legacy senza snapshot `dopo` completo su CONFERMA_STAMPA
          cur.hasSnapshot = false;
          cur.lastAction = 'CONFERMA_STAMPA';
        }
      }
    } else if (ev.azione === 'RIPRISTINO_BACKUP' || ev.azione === 'RIPRISTINO_AUTOMATICO_AVVIO') {
      restoreDiscontinuitiesCount += 1;
      if (ev.dettagli?.restoredRowDigests && typeof ev.dettagli.restoredRowDigests === 'object') {
        expectedRowsById.clear();
        printEventById.clear();
        for (const [rId, dig] of Object.entries(ev.dettagli.restoredRowDigests)) {
          expectedRowsById.set(rId, {
            registro: dig.registro,
            partita: dig.partita || '',
            rowVersion: dig.rowVersion || 1,
            contentHash: dig.contentHash || null,
            hasSnapshot: Boolean(dig.contentHash),
            lastAction: ev.azione,
          });
          if (dig.stampata && Number.isInteger(dig.stampataPagina) && Number.isInteger(dig.stampataRigaFoglio)) {
            printEventById.set(rId, {
              pagina: dig.stampataPagina,
              rigaFoglio: dig.stampataRigaFoglio,
              partita: dig.partita || '',
            });
          }
        }
      } else {
        warnings.push(
          `Punto di discontinuità ${ev.azione} (${ev.timestamp || 'storico'}) privo di mappa digest completa (record legacy).`
        );
      }
    }

    if (ev.azione === 'FORZATURA_GIACENZA') {
      const pRef = ev.dettagli?.partitaCdm || (ev.registro === 'cdm' ? ev.partita : '');
      if (pRef) forcedPartite.add(String(pRef).toLowerCase());
    }
  }

  // 4a) Direzione Audit -> Archivio: ogni riga attesa dall'audit deve esistere nell'archivio
  const actualRowsById = new Map();
  for (const r of cdmRows) {
    if (r?.id) actualRowsById.set(r.id, { type: 'cdm', row: r });
  }
  for (const r of csmRows) {
    if (r?.id) actualRowsById.set(r.id, { type: 'csm', row: r });
  }

  for (const [expId, exp] of expectedRowsById.entries()) {
    if (!actualRowsById.has(expId)) {
      errors.push(
        `Incoerenza Audit ↔ Archivio: la riga ${exp.partita || expId} (${(exp.registro || '').toUpperCase()}) risulta creata nell'audit log ma non è presente in archivio!`
      );
    }
  }

  // 4b) Direzione Archivio -> Audit: ogni riga presente in archivio deve avere evento audit coerente
  //     (rowVersion + hash contenuto === ultimo evento `dopo`, e coordinate CONFERMA_STAMPA coincidenti)
  for (const [actId, { type, row }] of actualRowsById.entries()) {
    const label = `${type.toUpperCase()} partita ${row.partita || actId}`;
    const exp = expectedRowsById.get(actId);
    if (!exp) {
      errors.push(
        `Incoerenza Archivio → Audit: ${label} (id=${actId}) è presente nell'archivio ma non ha alcun evento di creazione/ripristino nell'audit log!`
      );
      continue;
    }
    const actualVer = row.rowVersion || 1;
    if (exp.rowVersion !== null && actualVer !== exp.rowVersion) {
      errors.push(
        `Incoerenza Archivio ↔ Audit su ${label}: rowVersion in archivio (${actualVer}) non coincide con l'ultimo evento audit (${exp.rowVersion}, azione ${exp.lastAction}).`
      );
    }
    if (exp.hasSnapshot && exp.contentHash) {
      const actualDigest = computeCanonicalRowDigest(type, row);
      if (actualDigest !== exp.contentHash) {
        errors.push(
          `Incoerenza Archivio ↔ Audit su ${label}: il contenuto della riga risulta modificato su disco senza evento audit corrispondente (ultimo evento: ${exp.lastAction}).`
        );
      }
    }

    if (row.stampata === true) {
      const printEv = printEventById.get(actId);
      if (!printEv) {
        errors.push(
          `Incoerenza CONFERMA_STAMPA su ${label}: la riga risulta marcata stampata in archivio ma manca l'evento CONFERMA_STAMPA nell'audit log.`
        );
      } else if (
        row.stampataPagina !== printEv.pagina ||
        row.stampataRigaFoglio !== printEv.rigaFoglio
      ) {
        errors.push(
          `Incoerenza CONFERMA_STAMPA su ${label}: posizione in archivio (Pag. ${row.stampataPagina}, Riga ${row.stampataRigaFoglio}) diversa dall'evento CONFERMA_STAMPA (Pag. ${printEv.pagina}, Riga ${printEv.rigaFoglio}).`
        );
      }
    }
  }

  // 5) Giacenze negative non giustificate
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
    auditChain: {
      ok: chainReport.ok,
      totalRecords: chainReport.totalRecords,
      lastSeq: chainReport.lastSeq,
      lastHash: chainReport.lastHash,
      truncated: chainReport.truncated,
      brokenAt: chainReport.brokenAt,
      restoreDiscontinuitiesCount,
    },
    summary: {
      cdmRowsCount: cdmRows.length,
      csmRowsCount: csmRows.length,
      auditEventsCount: chainReport.totalRecords,
      invalidAuditLines: chainReport.invalidJsonLines,
      restoreDiscontinuitiesCount,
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
  appVersion = APP_VERSION,
  schemaVersion = CURRENT_SCHEMA_VERSION,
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

  const extMeta = readExternalBackupStatusSync(dataDir);
  const lastExternalBackupAt = extMeta?.lastSuccessAt || null;
  const sevenDaysMs = 7 * 24 * 3600 * 1000;
  let externalBackupStale = true;
  let externalBackupWarning = null;

  if (!lastExternalBackupAt) {
    externalBackupStale = true;
    externalBackupWarning =
      extMeta?.ok === false && extMeta?.lastError
        ? `Copia di backup esterna mai completata (ultimo errore: ${extMeta.lastError}).`
        : 'Copia di backup esterna mai eseguita: configura backup.cartellaEsterna su unità esterna o di rete.';
  } else {
    const lastMs = Date.parse(lastExternalBackupAt);
    const isOlderThan7Days = !Number.isFinite(lastMs) || Date.now() - lastMs > sevenDaysMs;
    externalBackupStale = isOlderThan7Days;
    if (extMeta?.ok === false && extMeta?.lastError) {
      externalBackupWarning = `Ultimo tentativo di copia esterna fallito: ${extMeta.lastError}`;
    } else if (isOlderThan7Days) {
      externalBackupWarning =
        'Attenzione: l’ultima copia di backup esterna risale a più di 7 giorni fa. Verifica il percorso esterno configurato.';
    }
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
    lastExternalBackupAt,
    lastExternalBackupOk: extMeta ? Boolean(extMeta.ok) : null,
    lastExternalBackupError: extMeta?.lastError || null,
    externalBackupDir: extMeta?.externalDir || null,
    externalBackupStale,
    externalBackupWarning,
    diskFreeBytes,
    diskTotalBytes,
    lastIntegrityReport,
  };
}

/**
 * Costruisce l'anteprima sicura di un oggetto di backup prima del ripristino guidato (3.7 + M3).
 */
export function buildBackupPreview(parsed, sourceName = 'File caricato', currentState = null) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Il file non contiene un archivio JSON valido.');
  }
  const cdm = Array.isArray(parsed.cdmRows) ? parsed.cdmRows : [];
  const csm = Array.isArray(parsed.csmRows) ? parsed.csmRows : [];
  const allDates = [...cdm.map((r) => r.data), ...csm.map((r) => r.data)]
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')))
    .sort();

  const affectedPrintedRows = currentState
    ? findPrintedRowsAffectedByRestore(currentState, parsed)
    : [];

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
    affectedPrintedRowsCount: affectedPrintedRows.length,
    affectedPrintedRows,
  };
}
