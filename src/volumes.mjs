import crypto from 'crypto';
import { formatLocalDateYmd } from './store.mjs';

export const ROWS_PER_REGISTER_PAGE = 31;

/**
 * Calcola i campi del frontespizio ("DA PAG.", "A PAG.", "N° PAGINE") e la capienza massima righe di un volume (3.1 & 3.2).
 */
export function computeVolumeCoverMeta(volume, fallbackConfigReg = {}) {
  const paginaIniziale = Math.max(1, Number(volume?.paginaIniziale) || 1);
  const defaultPages = Math.max(1, Number(fallbackConfigReg?.paginePerVolume) || 100);
  const paginaFinale = Math.max(
    paginaIniziale,
    Number(volume?.paginaFinale) || paginaIniziale + defaultPages - 1
  );
  const numPagine = paginaFinale - paginaIniziale + 1;
  const maxRows = numPagine * ROWS_PER_REGISTER_PAGE;

  return {
    daPag: String(paginaIniziale),
    aPag: String(paginaFinale),
    numPagine: String(numPagine),
    numPagineInt: numPagine,
    paginaIniziale,
    paginaFinale,
    maxRows,
  };
}

/**
 * Crea un oggetto volume strutturato per CDM o CSM.
 */
export function createVolumeObject({
  id = `vol-${crypto.randomUUID().slice(0, 8)}`,
  tipo,
  numero = 1,
  annoApertura = new Date().getFullYear(),
  paginaIniziale = 1,
  paginaFinale = 100,
  dataApertura = formatLocalDateYmd(new Date()),
  dataChiusura = null,
  stato = 'aperto', // 'aperto' | 'chiuso' | 'archiviato'
  note = '',
}) {
  return {
    id,
    tipo: tipo === 'csm' ? 'csm' : 'cdm',
    numero: Math.max(1, Number(numero) || 1),
    annoApertura: Number(annoApertura) || new Date().getFullYear(),
    paginaIniziale: Math.max(1, Number(paginaIniziale) || 1),
    paginaFinale: Math.max(1, Number(paginaFinale) || 100),
    dataApertura,
    dataChiusura,
    stato,
    note: String(note || '').trim(),
  };
}

/**
 * Garantisce che lo stato contenga almeno un volume per CDM e uno per CSM e che tutte le righe
 * esistenti abbiano `volumeId` valido, senza alcuna perdita di dati (3.2).
 */
export function ensureVolumesAndRowLinks(state, config = null) {
  if (!Array.isArray(state.volumes)) {
    state.volumes = [];
  }

  for (const tipo of ['cdm', 'csm']) {
    const listKey = tipo === 'cdm' ? 'cdmRows' : 'csmRows';
    const rows = state[listKey] || [];
    const cfgReg = config?.registri?.[tipo] || {};
    const existingForType = state.volumes.filter((v) => v.tipo === tipo);

    let initialVol = existingForType[0] || null;
    if (!initialVol) {
      const startPage = Math.max(1, Number(state.settings?.[tipo]?.startPageNumber) || 1);
      const configuredPages = Math.max(1, Number(cfgReg.paginePerVolume) || 100);
      const neededPages = Math.max(configuredPages, Math.ceil(rows.length / ROWS_PER_REGISTER_PAGE));
      const endPage = startPage + neededPages - 1;

      const dates = rows
        .map((r) => r?.data)
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')))
        .sort();
      const firstDate = dates[0] || formatLocalDateYmd(new Date());
      const openYear = Number(cfgReg.annoApertura) || Number(firstDate.slice(0, 4)) || new Date().getFullYear();

      initialVol = createVolumeObject({
        id: `vol-${tipo}-${Number(cfgReg.numeroRegistro) || 1}`,
        tipo,
        numero: Number(cfgReg.numeroRegistro) || 1,
        annoApertura: openYear,
        paginaIniziale: startPage,
        paginaFinale: endPage,
        dataApertura: firstDate,
        stato: 'aperto',
      });
      state.volumes.push(initialVol);
    }

    // Se per qualsiasi motivo non esiste nessun volume aperto per il tipo, usa l'ultimo non archiviato o l'ultimo
    const fallbackVol =
      state.volumes.find((v) => v.tipo === tipo && v.stato === 'aperto') ||
      state.volumes.filter((v) => v.tipo === tipo).slice(-1)[0] ||
      initialVol;

    const validIds = new Set(state.volumes.filter((v) => v.tipo === tipo).map((v) => v.id));
    for (const r of rows) {
      if (!r.volumeId || !validIds.has(r.volumeId)) {
        r.volumeId = initialVol.id || fallbackVol.id;
      }
      if (!Number.isInteger(r.rowVersion) || r.rowVersion < 1) {
        r.rowVersion = 1;
      }
    }
  }

  return state;
}

/**
 * Restituisce il volume attualmente APERTO per un registro ('cdm' o 'csm').
 */
export function getActiveOpenVolume(state, tipo) {
  const vols = (state?.volumes || []).filter((v) => v.tipo === tipo && v.stato === 'aperto');
  if (vols.length === 0) return null;
  return vols.sort((a, b) => b.numero - a.numero)[0];
}

export function getVolumeById(state, volumeId) {
  if (!volumeId) return null;
  return (state?.volumes || []).find((v) => v.id === volumeId) || null;
}

/**
 * Arricchisce l'elenco dei volumi con conteggio righe occupate, pagine usate, capienza residua ed etichetta italiana.
 */
export function buildVolumesSummary(state, config = null) {
  const allVols = state?.volumes || [];
  return allVols.map((v) => {
    const listKey = v.tipo === 'cdm' ? 'cdmRows' : 'csmRows';
    const volRows = (state?.[listKey] || []).filter((r) => r.volumeId === v.id);
    const meta = computeVolumeCoverMeta(v, config?.registri?.[v.tipo]);
    const usedRows = volRows.length;
    const remainingRows = Math.max(0, meta.maxRows - usedRows);
    const isFull = usedRows >= meta.maxRows;
    const pagesUsed = usedRows === 0 ? 0 : Math.ceil(usedRows / ROWS_PER_REGISTER_PAGE);

    return {
      ...v,
      daPag: meta.daPag,
      aPag: meta.aPag,
      numPagine: meta.numPagineInt,
      maxRows: meta.maxRows,
      usedRows,
      remainingRows,
      pagesUsed,
      isFull,
      nearFull: !isFull && remainingRows <= 5,
      etichetta: `Registro ${v.tipo.toUpperCase()} n° ${v.numero}, pag. ${meta.daPag}–${meta.aPag}`,
    };
  });
}

/**
 * Chiude il volume corrente (se aperto) e apre il volume successivo rispettando la regola
 * 'riparti_da_1' (es. pag. 1–100) oppure 'continua' (es. pag. 101–200) configurata per il registro (3.2).
 */
export function rolloverToNextVolume(
  state,
  tipo,
  {
    config = null,
    pagineNuovoVolume = null,
    modalitaNumerazione = null, // 'riparti_da_1' | 'continua'
    dataOperazione = formatLocalDateYmd(new Date()),
    operatore = 'Operatore',
    noteChiusura = '',
  } = {}
) {
  const typeVols = (state.volumes || [])
    .filter((v) => v.tipo === tipo)
    .sort((a, b) => a.numero - b.numero);
  const currentOpen = typeVols.find((v) => v.stato === 'aperto') || null;
  const lastVol = currentOpen || typeVols[typeVols.length - 1] || null;

  let closedVolume = null;
  if (currentOpen) {
    currentOpen.stato = 'chiuso';
    currentOpen.dataChiusura = dataOperazione;
    currentOpen.chiusoDa = operatore;
    if (noteChiusura) currentOpen.note = String(noteChiusura).trim();
    closedVolume = currentOpen;
  }

  const cfgReg = config?.registri?.[tipo] || {};
  const pagesCount = Math.max(
    1,
    Number(pagineNuovoVolume) || Number(cfgReg.paginePerVolume) || 100
  );
  const mode =
    modalitaNumerazione === 'continua' || modalitaNumerazione === 'riparti_da_1'
      ? modalitaNumerazione
      : cfgReg.numerazioneNuovoVolume === 'continua'
        ? 'continua'
        : 'riparti_da_1';

  const nextNumero = lastVol ? lastVol.numero + 1 : 1;
  const paginaIniziale =
    mode === 'continua' && lastVol ? lastVol.paginaFinale + 1 : 1;
  const paginaFinale = paginaIniziale + pagesCount - 1;
  const annoApertura = Number(dataOperazione.slice(0, 4)) || new Date().getFullYear();

  const newVolume = createVolumeObject({
    id: `vol-${tipo}-${nextNumero}-${Date.now().toString(36)}`,
    tipo,
    numero: nextNumero,
    annoApertura,
    paginaIniziale,
    paginaFinale,
    dataApertura: dataOperazione,
    stato: 'aperto',
  });

  state.volumes.push(newVolume);

  // Sincronizza le impostazioni predefinite del frontespizio del registro sul nuovo volume attivo
  if (state.settings?.[tipo]) {
    state.settings[tipo].startPageNumber = paginaIniziale;
    state.settings[tipo].daPag = String(paginaIniziale);
    state.settings[tipo].aPag = String(paginaFinale);
  }

  return { closedVolume, newVolume };
}
