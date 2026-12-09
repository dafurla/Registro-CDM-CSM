import { coerceLegacyKgToGrams, formatGramsToIt } from './numbers.mjs';
import { getLocalTodayYmd } from './validation.mjs';

function getRowCdmNetGrams(cdmRow) {
  if (Number.isInteger(cdmRow.quantitaUscitaGrams)) return cdmRow.quantitaUscitaGrams;
  const parsedOut = coerceLegacyKgToGrams(cdmRow.quantitaUscita);
  if (parsedOut !== null) return parsedOut;
  const qIn = Number.isInteger(cdmRow.quantitaIngressoGrams)
    ? cdmRow.quantitaIngressoGrams
    : coerceLegacyKgToGrams(cdmRow.quantitaIngresso) || 0;
  const cali = Number.isInteger(cdmRow.caliMorieGrams)
    ? cdmRow.caliMorieGrams
    : coerceLegacyKgToGrams(cdmRow.caliMorie) || 0;
  return Math.max(0, qIn - cali);
}

function getRowCsmDrawnGrams(csmRow) {
  if (Number.isInteger(csmRow.quantitaIngressoGrams) && csmRow.quantitaIngressoGrams > 0) {
    return csmRow.quantitaIngressoGrams;
  }
  const parsedIn = coerceLegacyKgToGrams(csmRow.quantitaIngresso);
  if (parsedIn !== null && parsedIn > 0) return parsedIn;
  if (Number.isInteger(csmRow.pesoConfezionatoGrams)) return csmRow.pesoConfezionatoGrams;
  return coerceLegacyKgToGrams(csmRow.pesoConfezionato) || 0;
}

const DIRECT_SALE_SIGLE = new Set(['DDT', 'FT', 'FATT', 'FATT.', 'FATTURA', 'DDT/FT']);

/**
 * Restituisce la lista normalizzata delle vendite dirette (DdT o Fattura) di una riga CDM.
 * Se l'array `venditeDirette` è presente usa gli scarichi registrati; in alternativa, se l'operatore
 * ha compilato direttamente in cella `ddrUscitaSigla` = DDT/FT e un numero documento (senza invio a CSM/CDM),
 * considera l'intera uscita netta della riga come vendita diretta.
 */
export function getRowCdmVenditeDiretteList(cdmRow, { excludeSaleId = null } = {}) {
  if (!cdmRow || cdmRow.stato === 'ANNULLATA') return [];
  if (Array.isArray(cdmRow.venditeDirette) && cdmRow.venditeDirette.length > 0) {
    return cdmRow.venditeDirette
      .filter((v) => v && (!excludeSaleId || v.id !== excludeSaleId))
      .map((v) => {
        const g = Number.isInteger(v.quantitaGrams)
          ? v.quantitaGrams
          : coerceLegacyKgToGrams(v.quantita) || 0;
        const tipoShort = String(v.tipoDoc || '').toUpperCase().startsWith('F') ? 'FT' : 'DDT';
        return {
          ...v,
          tipoShort,
          quantitaGrams: g,
          docLabel: `${tipoShort} ${v.numDoc || ''}`.trim(),
        };
      });
  }

  const sigla = String(cdmRow.ddrUscitaSigla ?? '').trim().toUpperCase();
  const num = String(cdmRow.ddrUscitaNum ?? '').trim();
  const hasCsmOrCdm = Boolean(
    String(cdmRow.alCsmNum ?? '').trim() || String(cdmRow.alCdmNum ?? '').trim()
  );
  if (!hasCsmOrCdm && DIRECT_SALE_SIGLE.has(sigla) && num) {
    const netG = getRowCdmNetGrams(cdmRow);
    const tipoShort = sigla.startsWith('F') ? 'FT' : 'DDT';
    return [
      {
        id: `inline-${cdmRow.id || 'row'}`,
        data: cdmRow.data || '',
        tipoDoc: tipoShort === 'FT' ? 'FATTURA' : 'DDT',
        tipoShort,
        numDoc: num,
        destinatario: '',
        quantitaGrams: netG,
        quantita: formatGramsToIt(netG),
        docLabel: `${tipoShort} ${num}`,
        inlineDerived: true,
      },
    ];
  }
  return [];
}

export function getRowCdmVenditeDiretteGrams(cdmRow, opts = {}) {
  return getRowCdmVenditeDiretteList(cdmRow, opts).reduce((acc, v) => acc + (v.quantitaGrams || 0), 0);
}

function diffDaysYmd(fromYmd, toYmd) {
  const m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fromYmd || '').trim());
  const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(toYmd || '').trim());
  if (!m1 || !m2) return 0;
  const t1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const t2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  return Math.floor((t2 - t1) / 86_400_000);
}

export function normalizePartitaRef(val) {
  const s = String(val ?? '').trim();
  if (!s || s === '-' || s === '—') return '';
  return s;
}

/**
 * Calcola la quadratura completa tra partite CDM e spedizioni CSM in grammi interi.
 * Le righe con `stato === 'ANNULLATA'` sono escluse dai conteggi.
 */
export function computeQuadratura(
  cdmRows = [],
  csmRows = [],
  { sogliaGiorni = 5, todayYmd = getLocalTodayYmd() } = {}
) {
  const soglia = Math.max(0, Number(sogliaGiorni) || 5);
  const activeCdm = cdmRows.filter((r) => r && r.stato !== 'ANNULLATA');
  const activeCsm = csmRows.filter((r) => r && r.stato !== 'ANNULLATA');

  // Raggruppa righe CDM attive per chiave Lotto/Partita case-insensitive (più acquisti dello stesso lotto sommano la propria uscita)
  const cdmGroupsByKey = new Map();
  for (const r of activeCdm) {
    const key = normalizePartitaRef(r.partita).toLowerCase();
    if (!key) continue;
    if (!cdmGroupsByKey.has(key)) cdmGroupsByKey.set(key, []);
    cdmGroupsByKey.get(key).push(r);
  }

  // Raggruppa spedizioni CSM collegate a ciascuna partita CDM + individua righe CSM senza partita CDM
  const csmLinkedByCdmKey = new Map();
  const csmSenzaPartitaCdm = [];

  for (const csm of activeCsm) {
    const ref = normalizePartitaRef(csm.partitaCdm);
    const drawnGrams = getRowCsmDrawnGrams(csm);
    if (!ref) {
      csmSenzaPartitaCdm.push({
        id: csm.id,
        partita: csm.partita,
        data: csm.data,
        specie: csm.specie,
        quantitaGrams: drawnGrams,
        quantitaKgFormatted: formatGramsToIt(drawnGrams),
        destinatario: csm.destinatario || '',
        ddtIngresso: csm.ddtIngresso || '',
        ddrIngresso: [csm.ddrIngressoSigla, csm.ddrIngressoNum].filter(Boolean).join(' '),
        motivoInformativo: 'Ingresso diretto CSM (nessuna partita CDM indicata)',
        livello: 'info',
      });
      continue;
    }

    const key = ref.toLowerCase();
    if (!cdmGroupsByKey.has(key)) {
      csmSenzaPartitaCdm.push({
        id: csm.id,
        partita: csm.partita,
        data: csm.data,
        specie: csm.specie,
        partitaCdmRiferita: ref,
        quantitaGrams: drawnGrams,
        quantitaKgFormatted: formatGramsToIt(drawnGrams),
        destinatario: csm.destinatario || '',
        ddtIngresso: csm.ddtIngresso || '',
        ddrIngresso: [csm.ddrIngressoSigla, csm.ddrIngressoNum].filter(Boolean).join(' '),
        motivoInformativo: `Riferimento a partita CDM "${ref}" non presente nel registro CDM attivo`,
        livello: 'info',
      });
      continue;
    }

    if (!csmLinkedByCdmKey.has(key)) csmLinkedByCdmKey.set(key, []);
    csmLinkedByCdmKey.get(key).push({ row: csm, drawnGrams });
  }

  const partite = [];
  const giacenzaByCdmId = {};

  for (const [key, groupRows] of cdmGroupsByKey.entries()) {
    const firstCdm = groupRows[0];
    const linked = csmLinkedByCdmKey.get(key) || [];
    const uscitaNettaGrams = groupRows.reduce((acc, r) => acc + getRowCdmNetGrams(r), 0);
    const venditeDirette = groupRows.flatMap((r) => getRowCdmVenditeDiretteList(r));
    const vendutoDirettoGrams = venditeDirette.reduce((acc, v) => acc + (v.quantitaGrams || 0), 0);
    const speditoCsmGrams = linked.reduce((acc, item) => acc + item.drawnGrams, 0);
    const totaleScaricatoGrams = vendutoDirettoGrams + speditoCsmGrams;
    const giacenzaGrams = uscitaNettaGrams - totaleScaricatoGrams;
    const oldestDate = groupRows
      .map((r) => r.data)
      .filter(Boolean)
      .sort()[0] || firstCdm.data;
    const giorniTrascorsi = Math.max(0, diffDaysYmd(oldestDate, todayYmd));

    const senzaSpedizioni = linked.length === 0 && vendutoDirettoGrams === 0;
    const giacenzaNegativa = giacenzaGrams < 0;
    const giacenzaFermaOltreSoglia =
      giacenzaGrams > 0 && giorniTrascorsi >= soglia && soglia > 0;

    let statoQuadratura = 'QUADRATA';
    if (giacenzaNegativa) statoQuadratura = 'NEGATIVA';
    else if (giacenzaFermaOltreSoglia) statoQuadratura = 'FERMA_OLTRE_SOGLIA';
    else if (senzaSpedizioni) statoQuadratura = 'SENZA_SPEDIZIONI';
    else if (giacenzaGrams > 0) statoQuadratura = 'PARZIALE';

    const distinctSpecies = [...new Set(groupRows.map((r) => r.specie).filter(Boolean))];

    const entry = {
      cdmId: firstCdm.id,
      cdmIds: groupRows.map((r) => r.id),
      righeLottoCount: groupRows.length,
      partita: firstCdm.partita,
      data: oldestDate,
      specie: distinctSpecies.join(', ') || firstCdm.specie,
      uscitaNettaGrams,
      uscitaNettaFormatted: formatGramsToIt(uscitaNettaGrams),
      vendutoDirettoGrams,
      vendutoDirettoFormatted: formatGramsToIt(vendutoDirettoGrams),
      venditeDiretteCount: venditeDirette.length,
      venditeDiretteDocs: venditeDirette.map((v) => v.docLabel),
      venditeDirette,
      speditoCsmGrams,
      speditoCsmFormatted: formatGramsToIt(speditoCsmGrams),
      totaleScaricatoGrams,
      totaleScaricatoFormatted: formatGramsToIt(totaleScaricatoGrams),
      giacenzaGrams,
      giacenzaFormatted: formatGramsToIt(giacenzaGrams),
      spedizioniCount: linked.length,
      spedizioniPartite: linked.map((x) => x.row.partita),
      giorniTrascorsi,
      senzaSpedizioni,
      senzaUscite: senzaSpedizioni,
      giacenzaNegativa,
      giacenzaFermaOltreSoglia,
      statoQuadratura,
    };

    partite.push(entry);
    for (const r of groupRows) {
      giacenzaByCdmId[r.id] = entry;
    }
  }

  return {
    sogliaGiorni: soglia,
    todayYmd,
    partite,
    giacenzaByCdmId,
    partiteSenzaSpedizioni: partite.filter((p) => p.senzaSpedizioni),
    partiteGiacenzaNegativa: partite.filter((p) => p.giacenzaNegativa),
    partiteGiacenzaFerma: partite.filter((p) => p.giacenzaFermaOltreSoglia),
    csmSenzaPartitaCdm,
    riepilogo: {
      totalePartiteCdm: partite.length,
      totaleUscitaCdmGrams: partite.reduce((a, p) => a + p.uscitaNettaGrams, 0),
      totaleVendutoDirettoCdmGrams: partite.reduce((a, p) => a + p.vendutoDirettoGrams, 0),
      totaleSpeditoCsmCollegatoGrams: partite.reduce((a, p) => a + p.speditoCsmGrams, 0),
      totaleGiacenzaResiduaGrams: partite.reduce((a, p) => a + p.giacenzaGrams, 0),
      countNegative: partite.filter((p) => p.giacenzaNegativa).length,
      countFerme: partite.filter((p) => p.giacenzaFermaOltreSoglia).length,
      countSenzaSpedizioni: partite.filter((p) => p.senzaSpedizioni).length,
      countCsmInformativi: csmSenzaPartitaCdm.length,
    },
  };
}

/**
 * Verifica se l'inserimento o la modifica di una riga CSM causa il superamento della giacenza
 * della partita CDM collegata.
 */
export function checkCsmShipmentAgainstGiacenza(
  cdmRows,
  csmRows,
  candidateCsmRow,
  { excludeCsmRowId = null } = {}
) {
  const ref = normalizePartitaRef(candidateCsmRow?.partitaCdm);
  if (!ref) {
    return { exceeds: false };
  }
  const key = ref.toLowerCase();
  const matchingCdmRows = cdmRows.filter(
    (r) => r && r.stato !== 'ANNULLATA' && normalizePartitaRef(r.partita).toLowerCase() === key
  );
  if (matchingCdmRows.length === 0) {
    return { exceeds: false, missingCdm: true };
  }
  const targetCdm = matchingCdmRows[0];

  const uscitaNettaGrams = matchingCdmRows.reduce((acc, r) => acc + getRowCdmNetGrams(r), 0);
  const alreadySoldDirectGrams = matchingCdmRows.reduce(
    (acc, r) => acc + getRowCdmVenditeDiretteGrams(r),
    0
  );
  const alreadyDrawnGrams = csmRows
    .filter((r) => {
      if (!r || r.stato === 'ANNULLATA') return false;
      if (excludeCsmRowId && r.id === excludeCsmRowId) return false;
      return normalizePartitaRef(r.partitaCdm).toLowerCase() === key;
    })
    .reduce((acc, r) => acc + getRowCsmDrawnGrams(r), 0);

  const candidateGrams = getRowCsmDrawnGrams(candidateCsmRow);
  const disponibilePrimaGrams = uscitaNettaGrams - alreadySoldDirectGrams - alreadyDrawnGrams;
  const nuovaGiacenzaGrams = disponibilePrimaGrams - candidateGrams;

  if (nuovaGiacenzaGrams < 0) {
    const eccedenzaGrams = Math.abs(nuovaGiacenzaGrams);
    return {
      exceeds: true,
      partitaCdm: targetCdm.partita,
      specieCdm: targetCdm.specie,
      uscitaNettaGrams,
      disponibilePrimaGrams,
      candidateGrams,
      nuovaGiacenzaGrams,
      eccedenzaGrams,
      message:
        `La spedizione richiede ${formatGramsToIt(candidateGrams)} Kg dalla partita CDM ${targetCdm.partita}, ` +
        `ma la giacenza disponibile è di ${formatGramsToIt(disponibilePrimaGrams)} Kg ` +
        `(superamento di ${formatGramsToIt(eccedenzaGrams)} Kg).`,
    };
  }

  return {
    exceeds: false,
    partitaCdm: targetCdm.partita,
    disponibilePrimaGrams,
    nuovaGiacenzaGrams,
  };
}

/**
 * Verifica se uno scarico per vendita diretta (DdT o Fattura) su una partita CDM
 * supera la giacenza residua disponibile della partita.
 */
export function checkCdmDirectSaleAgainstGiacenza(
  cdmRows,
  csmRows,
  partitaCode,
  candidateSaleGrams,
  { excludeSaleId = null } = {}
) {
  const ref = normalizePartitaRef(partitaCode);
  if (!ref) return { exceeds: false };
  const key = ref.toLowerCase();
  const matchingCdmRows = cdmRows.filter(
    (r) => r && r.stato !== 'ANNULLATA' && normalizePartitaRef(r.partita).toLowerCase() === key
  );
  if (matchingCdmRows.length === 0) return { exceeds: false, missingCdm: true };
  const targetCdm = matchingCdmRows[0];

  const uscitaNettaGrams = matchingCdmRows.reduce((acc, r) => acc + getRowCdmNetGrams(r), 0);
  const alreadySoldDirectGrams = matchingCdmRows.reduce(
    (acc, r) => acc + getRowCdmVenditeDiretteGrams(r, { excludeSaleId }),
    0
  );
  const alreadyDrawnCsmGrams = csmRows
    .filter((r) => r && r.stato !== 'ANNULLATA' && normalizePartitaRef(r.partitaCdm).toLowerCase() === key)
    .reduce((acc, r) => acc + getRowCsmDrawnGrams(r), 0);

  const disponibilePrimaGrams = uscitaNettaGrams - alreadySoldDirectGrams - alreadyDrawnCsmGrams;
  const nuovaGiacenzaGrams = disponibilePrimaGrams - candidateSaleGrams;

  if (nuovaGiacenzaGrams < 0) {
    const eccedenzaGrams = Math.abs(nuovaGiacenzaGrams);
    return {
      exceeds: true,
      partitaCdm: targetCdm.partita,
      specieCdm: targetCdm.specie,
      uscitaNettaGrams,
      disponibilePrimaGrams,
      candidateGrams: candidateSaleGrams,
      nuovaGiacenzaGrams,
      eccedenzaGrams,
      message:
        `La vendita diretta richiede ${formatGramsToIt(candidateSaleGrams)} Kg dalla partita CDM ${targetCdm.partita}, ` +
        `ma la giacenza disponibile è di ${formatGramsToIt(disponibilePrimaGrams)} Kg ` +
        `(superamento di ${formatGramsToIt(eccedenzaGrams)} Kg).`,
    };
  }

  return {
    exceeds: false,
    partitaCdm: targetCdm.partita,
    disponibilePrimaGrams,
    nuovaGiacenzaGrams,
  };
}

/**
 * Verifica se la modifica di una riga CDM (es. riduzione peso ingresso o aumento cali)
 * porta l'uscita netta complessiva del Lotto al di sotto degli scarichi già registrati
 * (vendite dirette DdT/Fattura + passaggi a CSM).
 */
export function checkCdmRowUpdateAgainstGiacenza(
  cdmRows,
  csmRows,
  candidateCdmRow,
  { excludeCdmRowId = null } = {}
) {
  const ref = normalizePartitaRef(candidateCdmRow?.partita);
  if (!ref) return { exceeds: false };
  const key = ref.toLowerCase();

  const simulatedCdmRows = cdmRows
    .filter((r) => r && r.stato !== 'ANNULLATA')
    .map((r) => (excludeCdmRowId && r.id === excludeCdmRowId ? candidateCdmRow : r))
    .filter((r) => normalizePartitaRef(r.partita).toLowerCase() === key);

  if (simulatedCdmRows.length === 0) return { exceeds: false };

  const uscitaNettaGrams = simulatedCdmRows.reduce((acc, r) => acc + getRowCdmNetGrams(r), 0);
  const soldDirectGrams = simulatedCdmRows.reduce(
    (acc, r) => acc + getRowCdmVenditeDiretteGrams(r),
    0
  );
  const drawnCsmGrams = csmRows
    .filter((r) => r && r.stato !== 'ANNULLATA' && normalizePartitaRef(r.partitaCdm).toLowerCase() === key)
    .reduce((acc, r) => acc + getRowCsmDrawnGrams(r), 0);

  const totaleScaricatoGrams = soldDirectGrams + drawnCsmGrams;
  const nuovaGiacenzaGrams = uscitaNettaGrams - totaleScaricatoGrams;

  if (nuovaGiacenzaGrams < 0) {
    const eccedenzaGrams = Math.abs(nuovaGiacenzaGrams);
    return {
      exceeds: true,
      partitaCdm: candidateCdmRow.partita,
      uscitaNettaGrams,
      totaleScaricatoGrams,
      nuovaGiacenzaGrams,
      eccedenzaGrams,
      message:
        `Con questa modifica l'uscita depurata del Lotto/Partita CDM ${candidateCdmRow.partita} scende a ${formatGramsToIt(uscitaNettaGrams)} Kg, ` +
        `mentre risultano già scaricati ${formatGramsToIt(totaleScaricatoGrams)} Kg tra vendite dirette e CSM ` +
        `(differenza negativa di ${formatGramsToIt(eccedenzaGrams)} Kg).`,
    };
  }

  return {
    exceeds: false,
    partitaCdm: candidateCdmRow.partita,
    uscitaNettaGrams,
    nuovaGiacenzaGrams,
  };
}
