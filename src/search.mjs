import { formatDateIt } from './validation.mjs';
import { computeQuadratura, normalizePartitaRef } from './quadratura.mjs';

/**
 * Indice in memoria tramite WeakMap per garantire ricerche < 15 ms anche oltre 50.000 righe
 * senza dipendenze esterne né overhead di database esterno.
 */
const rowIndexCache = new WeakMap();

/**
 * Normalizza una stringa rendendola insensibile a maiuscole/minuscole e accenti (es. "È" -> "e", "città" -> "citta").
 */
export function normalizeFold(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Trova gli intervalli [start, end) nel testo originale corrispondenti ai termini cercati,
 * in modo insensibile a maiuscole e accenti italiani (es. "citta" evidenzia "Città").
 */
export function findFoldHighlightRanges(text, rawTerms = []) {
  const src = String(text ?? '');
  if (!src) return [];
  const terms = rawTerms.map(normalizeFold).filter((t) => t.length > 0);
  if (terms.length === 0) return [];

  // Costruisce la stringa ripiegata mantenendo la mappa verso gli indici UTF-16 di `src`
  let folded = '';
  const foldedToOrigStart = [];
  const foldedToOrigEnd = [];

  for (let i = 0; i < src.length; ) {
    const cp = src.codePointAt(i);
    const chLen = cp > 0xffff ? 2 : 1;
    const ch = src.slice(i, i + chLen);
    const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    for (let k = 0; k < base.length; k++) {
      folded += base[k];
      foldedToOrigStart.push(i);
      foldedToOrigEnd.push(i + chLen);
    }
    i += chLen;
  }

  if (!folded) return [];

  const rawRanges = [];
  for (const term of terms) {
    let pos = 0;
    while (pos <= folded.length - term.length) {
      const idx = folded.indexOf(term, pos);
      if (idx === -1) break;
      const origStart = foldedToOrigStart[idx];
      const origEnd = foldedToOrigEnd[idx + term.length - 1];
      rawRanges.push([origStart, origEnd]);
      pos = idx + term.length;
    }
  }

  if (rawRanges.length === 0) return [];
  rawRanges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const merged = [rawRanges[0]];
  for (let i = 1; i < rawRanges.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = rawRanges[i];
    if (curr[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

function getIndexedRow(row) {
  const cached = rowIndexCache.get(row);
  const salesCount = Array.isArray(row.venditeDirette) ? row.venditeDirette.length : 0;
  const stampKey = `${row.updatedAt || ''}|${row.rowVersion || 1}|${salesCount}|${row.stato || ''}|${row.stampata ? 1 : 0}|${row.partita || ''}|${row.note || ''}`;
  if (cached && cached.stampKey === stampKey) {
    return cached;
  }

  const sales = Array.isArray(row.venditeDirette) ? row.venditeDirette : [];
  const salesDests = sales.map((v) => v.destinatario || '').join(' ');
  const salesSigle = sales.map((v) => (String(v.tipoDoc || '').toUpperCase().startsWith('F') ? 'FT' : 'DDT'));
  const salesNums = sales.map((v) => v.numDoc || '');
  const salesFull = sales
    .map((v) => `${v.tipoDoc || ''} ${v.numDoc || ''} ${v.destinatario || ''} ${v.quantita || ''} ${v.note || ''}`)
    .join(' ');

  const normPartita = normalizeFold(`${row.partita || ''} ${row.partitaCdm || ''}`);
  const normSpecie = normalizeFold(row.specie);
  const normDest = normalizeFold(`${row.destinatario || ''} ${salesDests} ${row.alCsmNum || ''} ${row.alCdmNum || ''}`);
  const normSigle = [row.ddrIngressoSigla, row.ddrUscitaSigla, ...salesSigle].map(normalizeFold).filter(Boolean);
  const normDocNums = [row.ddtIngresso, row.ddrIngressoNum, row.ddrUscitaNum, row.ddtUscita, ...salesNums]
    .map(normalizeFold)
    .filter(Boolean);

  const searchableValues = [
    row.partita,
    row.partitaCdm,
    row.data,
    formatDateIt(row.data, false),
    row.ddtIngresso,
    row.ddrIngressoSigla,
    row.ddrIngressoNum,
    row.specie,
    row.quantitaIngresso,
    row.numVasche,
    row.durataDepurazione,
    row.caliMorie,
    row.quantitaUscita,
    row.pesoConfezionato,
    row.alCsmNum,
    row.alCdmNum,
    row.ddrUscitaSigla,
    row.ddrUscitaNum,
    row.ddtUscita,
    row.destinatario,
    row.zonaProduzione,
    row.classeSanitaria,
    row.note,
    salesFull,
    row.annullataMotivo,
    row.stato,
  ]
    .filter((v) => v !== null && v !== undefined && v !== '')
    .join(' ');

  const entry = {
    stampKey,
    normPartita,
    normSpecie,
    normDest,
    normSigle,
    normDocNums,
    normFull: normalizeFold(searchableValues),
  };
  rowIndexCache.set(row, entry);
  return entry;
}

/**
 * Estrae un oggetto filtri uniforme da URLSearchParams o oggetto semplice.
 */
export function parseSearchFilters(input = {}) {
  const get = (k) => {
    if (input instanceof URLSearchParams) return input.get(k) || '';
    return input?.[k] !== undefined && input?.[k] !== null ? String(input[k]) : '';
  };
  return {
    from: get('from').trim(),
    to: get('to').trim(),
    partita: get('partita').trim(),
    specie: get('specie').trim(),
    docSigla: get('docSigla').trim(),
    docNum: get('docNum').trim(),
    destinatario: get('destinatario').trim(),
    stato: get('stato').trim().toUpperCase(), // '' | 'ATTIVA' | 'ANNULLATA'
    stampata: get('stampata').trim().toLowerCase(), // '' | 'si' | 'no'
    volumeId: get('volumeId').trim(),
    q: get('q').trim(),
  };
}

export function hasAnyActiveFilter(rawFilters) {
  const f = parseSearchFilters(rawFilters);
  return Boolean(
    f.from ||
      f.to ||
      f.partita ||
      f.specie ||
      f.docSigla ||
      f.docNum ||
      f.destinatario ||
      f.stato ||
      f.stampata ||
      f.q
  );
}

/**
 * Restituisce una descrizione leggibile in italiano dei filtri applicati (per intestazioni CSV e PDF).
 */
export function describeActiveFiltersIt(rawFilters) {
  const f = parseSearchFilters(rawFilters);
  const parts = [];
  if (f.from && f.to) parts.push(`Periodo: dal ${formatDateIt(f.from)} al ${formatDateIt(f.to)}`);
  else if (f.from) parts.push(`Dal: ${formatDateIt(f.from)}`);
  else if (f.to) parts.push(`Fino al: ${formatDateIt(f.to)}`);

  if (f.partita) parts.push(`Partita: "${f.partita}"`);
  if (f.specie) parts.push(`Specie: "${f.specie}"`);
  if (f.docSigla || f.docNum) {
    parts.push(`DdT/DdR: ${[f.docSigla.toUpperCase(), f.docNum].filter(Boolean).join(' ')}`);
  }
  if (f.destinatario) parts.push(`Destinatario: "${f.destinatario}"`);
  if (f.stato) parts.push(`Stato: ${f.stato}`);
  if (f.stampata === 'si') parts.push('Stampata: Sì');
  else if (f.stampata === 'no') parts.push('Stampata: No');
  if (f.q) parts.push(`Ricerca testo: "${f.q}"`);

  return parts.length > 0 ? `Filtri applicati — ${parts.join(' • ')}` : '';
}

/**
 * Filtra un array di righe (CDM o CSM) usando l'indice normalizzato in memoria.
 */
export function filterRegisterRows(rows = [], rawFilters = {}) {
  const f = parseSearchFilters(rawFilters);
  const qNorm = normalizeFold(f.q);
  const qTokens = qNorm ? qNorm.split(/\s+/).filter(Boolean) : [];
  const pNorm = normalizeFold(f.partita);
  const spNorm = normalizeFold(f.specie);
  const sigNorm = normalizeFold(f.docSigla);
  const numNorm = normalizeFold(f.docNum);
  const destNorm = normalizeFold(f.destinatario);

  const hasFastPath =
    !f.from &&
    !f.to &&
    !pNorm &&
    !spNorm &&
    !sigNorm &&
    !numNorm &&
    !destNorm &&
    !f.stato &&
    !f.stampata &&
    !f.volumeId &&
    qTokens.length === 0;
  if (hasFastPath) return rows;

  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r) continue;

    if (f.volumeId && r.volumeId && r.volumeId !== f.volumeId) continue;
    if (f.from && r.data && r.data < f.from) continue;
    if (f.to && r.data && r.data > f.to) continue;

    const rowStato = r.stato === 'ANNULLATA' ? 'ANNULLATA' : 'ATTIVA';
    if (f.stato && rowStato !== f.stato) continue;

    if (f.stampata === 'si' && !r.stampata) continue;
    if (f.stampata === 'no' && r.stampata) continue;

    const idx = getIndexedRow(r);
    if (spNorm && idx.normSpecie !== spNorm && !idx.normSpecie.includes(spNorm)) continue;
    if (pNorm && !idx.normPartita.includes(pNorm)) continue;
    if (destNorm && !idx.normDest.includes(destNorm)) continue;
    if (sigNorm && !idx.normSigle.some((s) => s === sigNorm || s.includes(sigNorm))) continue;
    if (numNorm && !idx.normDocNums.some((n) => n.includes(numNorm))) continue;

    if (qTokens.length > 0) {
      let allMatch = true;
      for (let t = 0; t < qTokens.length; t++) {
        if (!idx.normFull.includes(qTokens[t])) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;
    }

    out.push(r);
  }
  return out;
}

/**
 * Costruisce la "Storia di una partita" CDM in ordine cronologico, unendo:
 * - la registrazione CDM (ed eventuali storni/rettifiche collegate),
 * - tutte le spedizioni CSM collegate (attive e annullate),
 * - gli eventi completi dell'audit log,
 * - la giacenza residua calcolata.
 */
export function buildPartitaHistory(partitaCode, { cdmRows = [], csmRows = [], auditEvents = [] } = {}) {
  const targetNorm = normalizePartitaRef(partitaCode).toLowerCase();
  if (!targetNorm) return { found: false, partita: partitaCode };

  // Righe CDM con questa partita + eventuali rettifiche collegate
  const matchingCdm = cdmRows.filter(
    (r) => normalizePartitaRef(r.partita).toLowerCase() === targetNorm
  );
  const cdmIds = new Set(matchingCdm.map((r) => r.id));

  for (const r of cdmRows) {
    if (r.rettificaDi && cdmIds.has(r.rettificaDi)) {
      matchingCdm.push(r);
      cdmIds.add(r.id);
    }
    if (r.sostituitaDa && cdmIds.has(r.id)) {
      const repl = cdmRows.find((x) => x.id === r.sostituitaDa);
      if (repl && !cdmIds.has(repl.id)) {
        matchingCdm.push(repl);
        cdmIds.add(repl.id);
      }
    }
  }

  // Spedizioni CSM collegate (sia attive sia annullate!)
  const linkedPartitaNames = new Set(
    matchingCdm.map((r) => normalizePartitaRef(r.partita).toLowerCase()).filter(Boolean)
  );
  linkedPartitaNames.add(targetNorm);

  const matchingCsm = csmRows.filter((r) =>
    linkedPartitaNames.has(normalizePartitaRef(r.partitaCdm).toLowerCase())
  );
  const csmIds = new Set(matchingCsm.map((r) => r.id));
  const csmPartite = new Set(matchingCsm.map((r) => normalizePartitaRef(r.partita).toLowerCase()));

  if (matchingCdm.length === 0 && matchingCsm.length === 0) {
    return { found: false, partita: partitaCode };
  }

  // Giacenza residua attuale dalla Quadratura
  const quad = computeQuadratura(cdmRows, csmRows);
  const activeCdm = matchingCdm.find((r) => r.stato !== 'ANNULLATA') || matchingCdm[0] || null;
  const giacenzaInfo = activeCdm ? quad.giacenzaByCdmId[activeCdm.id] || null : null;

  // Eventi cronologici dall'audit log
  const relevantAudit = auditEvents
    .filter((ev) => {
      if (ev.idRiga && (cdmIds.has(ev.idRiga) || csmIds.has(ev.idRiga))) return true;
      const evP = normalizePartitaRef(ev.partita).toLowerCase();
      if (evP && (linkedPartitaNames.has(evP) || csmPartite.has(evP))) return true;
      if (ev.prima?.partitaCdm && linkedPartitaNames.has(normalizePartitaRef(ev.prima.partitaCdm).toLowerCase())) {
        return true;
      }
      if (ev.dopo?.partitaCdm && linkedPartitaNames.has(normalizePartitaRef(ev.dopo.partitaCdm).toLowerCase())) {
        return true;
      }
      if (ev.dettagli?.partitaCdm && linkedPartitaNames.has(normalizePartitaRef(ev.dettagli.partitaCdm).toLowerCase())) {
        return true;
      }
      return false;
    })
    .slice()
    .sort((a, b) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')));

  const venditeDirette = matchingCdm
    .filter((r) => r.stato !== 'ANNULLATA')
    .flatMap((r) =>
      (Array.isArray(r.venditeDirette) ? r.venditeDirette : []).map((v) => ({
        ...v,
        cdmId: r.id,
        partita: r.partita,
      }))
    );

  return {
    found: true,
    partita: activeCdm?.partita || partitaCode,
    cdmRows: matchingCdm,
    venditeDirette,
    csmShipments: matchingCsm,
    giacenza: giacenzaInfo,
    timeline: relevantAudit,
  };
}
