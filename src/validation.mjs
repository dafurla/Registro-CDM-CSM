import {
  GRAMS_PER_KG,
  MAX_SAFE_GRAMS,
  parseKgToGrams,
  formatGramsToIt,
  computeNetGrams,
} from './numbers.mjs';

export const DEFAULT_PLAUSIBILITY_MAX_KG = 50_000;
export const DEFAULT_PLAUSIBILITY_MAX_GRAMS = DEFAULT_PLAUSIBILITY_MAX_KG * GRAMS_PER_KG;

function resolvePlausibilityThresholdGrams(sogliaPlausibilitaKg) {
  const numKg = Number(sogliaPlausibilitaKg);
  if (Number.isFinite(numKg) && numKg > 0) {
    return Math.min(MAX_SAFE_GRAMS, Math.round(numKg * GRAMS_PER_KG));
  }
  return DEFAULT_PLAUSIBILITY_MAX_GRAMS;
}

/**
 * Geometria larghezze colonne PDF (sincronizzata con REGISTER_GEOMETRY di pdfEngine.mjs)
 * usata sia lato server sia lato client per calcolare a capo su 2 righe, limite 7 pt e troncamento "…".
 */
export const CELL_SPECS = {
  cdm: {
    partita: { label: 'Partita n°', x1: 96.8, x2: 130.8, bold: true, maxFont: 5.4, maxLenHard: 18 },
    data: { label: 'Data', x1: 132.8, x2: 153.0, isDate: true, maxFont: 4.9 },
    ddtIngresso: { label: 'DdT n° (Ingr.)', x1: 154.8, x2: 173.2, maxFont: 5.0, maxLenHard: 16 },
    ddrIngressoSigla: { label: 'DdR Sigla (Ingr.)', x1: 175.0, x2: 191.3, maxFont: 5.0, maxLenHard: 10 },
    ddrIngressoNum: { label: 'DdR n° (Ingr.)', x1: 193.0, x2: 208.7, maxFont: 5.0, maxLenHard: 16 },
    specie: { label: 'Specie', x1: 211.0, x2: 246.4, maxFont: 5.2, maxLenHard: 60 },
    quantitaIngresso: { label: 'Quantità Kg.', x1: 249.0, x2: 278.3, isNumber: true, maxFont: 5.2 },
    numVasche: { label: 'N° Bins', x1: 281.3, x2: 294.4, maxFont: 5.0, maxLenHard: 14 },
    durataDepurazione: { label: 'Durata Depurazione', x1: 296.3, x2: 320.6, maxFont: 5.0, maxLenHard: 28 },
    caliMorie: { label: 'Cali e morie Kg.', x1: 322.8, x2: 346.6, isNumber: true, maxFont: 5.1 },
    quantitaUscita: { label: 'Quantità in uscita Kg.', x1: 349.8, x2: 384.5, isNumber: true, bold: true, maxFont: 5.2 },
    alCsmNum: { label: 'Al CSM n°', x1: 387.8, x2: 418.7, maxFont: 5.0, maxLenHard: 24 },
    alCdmNum: { label: 'Al CDM n°', x1: 420.8, x2: 451.8, maxFont: 5.0, maxLenHard: 24 },
    ddrUscitaSigla: { label: 'DdR Sigla (Usc.)', x1: 453.8, x2: 482.6, maxFont: 5.0, maxLenHard: 12 },
    ddrUscitaNum: { label: 'DdR n° (Usc.)', x1: 484.6, x2: 513.1, maxFont: 5.0, maxLenHard: 18 },
    note: { label: 'Note', x1: 515.6, x2: 598.8, maxFont: 4.9, maxLenHard: 220 },
  },
  csm: {
    partita: { label: 'Partita n°', x1: 88.2, x2: 121.0, bold: true, maxFont: 5.4, maxLenHard: 18 },
    data: { label: 'Data', x1: 123.0, x2: 142.4, isDate: true, maxFont: 4.9 },
    ddtIngresso: { label: 'DdT n° (Ingr.)', x1: 144.3, x2: 162.1, maxFont: 5.0, maxLenHard: 16 },
    ddrIngressoSigla: { label: 'DdR Sigla', x1: 163.9, x2: 182.4, maxFont: 5.0, maxLenHard: 12 },
    ddrIngressoNum: { label: 'DdR N°', x1: 184.2, x2: 202.8, maxFont: 5.0, maxLenHard: 16 },
    partitaCdm: { label: 'N.° Partita del CDM', x1: 204.8, x2: 243.6, maxFont: 5.1, maxLenHard: 24 },
    specie: { label: 'Specie', x1: 245.9, x2: 275.2, maxFont: 5.1, maxLenHard: 60 },
    quantitaIngresso: { label: 'Quantità Kg.', x1: 277.6, x2: 314.1, isNumber: true, maxFont: 5.2 },
    caliMorie: { label: 'Cali e morie Kg.', x1: 317.4, x2: 336.4, isNumber: true, maxFont: 5.1 },
    pesoConfezionato: { label: 'Peso confezionato Kg.', x1: 339.7, x2: 373.2, isNumber: true, bold: true, maxFont: 5.2 },
    ddtUscita: { label: 'N° DdT (Sped.)', x1: 376.3, x2: 403.3, maxFont: 5.0, maxLenHard: 18 },
    destinatario: { label: 'Destinatario', x1: 405.6, x2: 479.8, maxFont: 5.0, maxLenHard: 180 },
    note: { label: 'Note', x1: 482.4, x2: 568.2, maxFont: 4.9, maxLenHard: 220 },
  },
};

// Whitelist esplicita dei campi di riga modificabili dall'utente derivata da CELL_SPECS (M2)
export const EDITABLE_ROW_FIELDS = Object.freeze({
  cdm: Object.freeze([
    ...Object.keys(CELL_SPECS.cdm),
    'zonaProduzione',
    'classeSanitaria',
    'dataOraInizioDep',
    'dataOraFineDep',
    'temperaturaAcqua',
  ]),
  csm: Object.freeze([...Object.keys(CELL_SPECS.csm)]),
});

// Scala predefinita del foglio ufficiale A3 rispetto al tracciato Clodia Print (~2.054 CDM, ~2.088 CSM)
export const DEFAULT_A3_SCALE = {
  cdm: 1190.55 / 579.589,
  csm: 1190.55 / 570.278,
};

export function measureHelveticaWidth(text, fontSize, bold = false) {
  if (!text) return 0;
  const s = String(text);
  let units = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if ("il.,:;'!|I1".includes(ch)) units += bold ? 310 : 278;
    else if ('ftj()[]/-'.includes(ch)) units += bold ? 350 : 333;
    else if ('r'.includes(ch)) units += bold ? 389 : 333;
    else if ('sJcz'.includes(ch)) units += bold ? 520 : 500;
    else if ('mwMW'.includes(ch)) units += bold ? 889 : 833;
    else if (ch === ' ') units += 278;
    else if (ch === '°') units += 400;
    else if (ch === '…') units += 556;
    else if (ch >= 'A' && ch <= 'Z') units += bold ? 700 : 667;
    else if (ch >= '0' && ch <= '9') units += 556;
    else units += bold ? 580 : 556;
  }
  return (units / 1000) * fontSize;
}

export function getLocalTodayYmd(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDateIt(ymd, compact = false) {
  if (!ymd) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd).trim());
  if (!m) return String(ymd);
  return compact ? `${m[3]}/${m[2]}/${m[1].slice(2)}` : `${m[3]}/${m[2]}/${m[1]}`;
}

function formatDateTimeCompact(val) {
  const s = String(val ?? '').trim();
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}:\d{2})/.exec(s);
  if (m) {
    return { ddmm: `${m[3]}/${m[2]}`, hhmm: m[4], rawIso: `${m[1]}-${m[2]}-${m[3]}T${m[4]}` };
  }
  return { ddmm: '', hhmm: s, rawIso: null };
}

export function normalizeTipoDocVendita(val) {
  const s = String(val ?? '').trim().toUpperCase();
  if (s === 'FT' || s === 'FATT' || s === 'FATT.' || s === 'FATTURA') return 'FATTURA';
  return 'DDT';
}

export function formatTipoDocShort(tipoDoc) {
  return normalizeTipoDocVendita(tipoDoc) === 'FATTURA' ? 'FT' : 'DDT';
}

/**
 * Sincronizza i campi di stampa dell'attuale modulo prestampato Clodia Print ("DdR Sigla" e "DdR n°")
 * a partire dagli scarichi per vendita diretta (`row.venditeDirette`), quando le colonne non sono
 * occupate da un passaggio verso CSM o altro CDM.
 */
export function syncCdmPrintFieldsFromVendite(cdmRow) {
  if (!cdmRow || typeof cdmRow !== 'object') return cdmRow;
  const sales = Array.isArray(cdmRow.venditeDirette) ? cdmRow.venditeDirette : [];
  const hasCsmOrCdmTransfer = Boolean(
    String(cdmRow.alCsmNum ?? '').trim() || String(cdmRow.alCdmNum ?? '').trim()
  );
  if (hasCsmOrCdmTransfer) return cdmRow;

  if (sales.length === 1) {
    cdmRow.ddrUscitaSigla = formatTipoDocShort(sales[0].tipoDoc);
    cdmRow.ddrUscitaNum = String(sales[0].numDoc ?? '').trim();
  } else if (sales.length > 1) {
    const allFt = sales.every((v) => normalizeTipoDocVendita(v.tipoDoc) === 'FATTURA');
    const allDdt = sales.every((v) => normalizeTipoDocVendita(v.tipoDoc) === 'DDT');
    cdmRow.ddrUscitaSigla = allFt ? 'FT' : allDdt ? 'DDT' : 'DDT/FT';
    const nums = sales.map((v) => String(v.numDoc ?? '').trim()).filter(Boolean);
    const joined = nums.join(',');
    cdmRow.ddrUscitaNum = joined.length <= 12 ? joined : `${nums[0] || ''}+${sales.length - 1}`;
  } else {
    const curSigla = String(cdmRow.ddrUscitaSigla ?? '').trim().toUpperCase();
    if (['DDT', 'FT', 'FATT', 'DDT/FT'].includes(curSigla)) {
      cdmRow.ddrUscitaSigla = '';
      cdmRow.ddrUscitaNum = '';
    }
  }
  return cdmRow;
}

/**
 * Valida e normalizza uno scarico di vendita diretta CDM (DdT o Fattura).
 */
export function validateVenditaDirettaPayload(
  rawSale = {},
  {
    defaultDate = getLocalTodayYmd(),
    consentiDateFuture = false,
    todayYmd = getLocalTodayYmd(),
    confirmedAmbiguousQuantita = undefined,
    sogliaPlausibilitaKg = DEFAULT_PLAUSIBILITY_MAX_KG,
  } = {}
) {
  const errors = {};
  const ambiguous = {};
  const plausibilityThresholdGrams = resolvePlausibilityThresholdGrams(sogliaPlausibilitaKg);

  const tipoDoc = normalizeTipoDocVendita(rawSale.tipoDoc);
  const numDoc = String(rawSale.numDoc ?? '').trim();
  const destinatario = String(rawSale.destinatario ?? '').trim();
  const note = String(rawSale.note ?? '').trim();
  const rawDate = String(rawSale.data ?? defaultDate ?? '').trim() || defaultDate;

  const dateRes = parseAndValidateDate(rawDate, { consentiDateFuture, todayYmd });
  if (!dateRes.ok) {
    errors.data = dateRes.error;
  }

  if (!numDoc) {
    errors.numDoc = `Inserisci il numero di ${tipoDoc === 'FATTURA' ? 'Fattura' : 'DdT'} di vendita.`;
  }

  let quantitaGrams = 0;
  let quantitaFormatted = '';
  if (confirmedAmbiguousQuantita !== undefined && Number.isInteger(confirmedAmbiguousQuantita)) {
    if (confirmedAmbiguousQuantita <= 0) {
      errors.quantita = 'La quantità venduta deve essere maggiore di zero.';
    } else if (confirmedAmbiguousQuantita > MAX_SAFE_GRAMS) {
      errors.quantita = 'Quantità fuori limite massimo assoluto consentito.';
    } else {
      quantitaGrams = confirmedAmbiguousQuantita;
      quantitaFormatted = formatGramsToIt(quantitaGrams);
    }
  } else {
    const qRes = parseKgToGrams(rawSale.quantita, { allowEmpty: false, allowZero: false });
    if (!qRes.ok) {
      errors.quantita = qRes.error;
      if (qRes.ambiguous) ambiguous.quantita = qRes;
    } else {
      quantitaGrams = qRes.grams;
      quantitaFormatted = qRes.formatted;
      if (quantitaGrams > plausibilityThresholdGrams) {
        const msg = `Quantità vendita (${quantitaFormatted} Kg) superiore alla soglia di plausibilità (${formatGramsToIt(plausibilityThresholdGrams)} Kg): conferma esplicitamente il valore se corretto.`;
        errors.quantita = msg;
        ambiguous.quantita = {
          ok: false,
          ambiguous: true,
          plausibilityConfirmationRequired: true,
          thresholdGrams: plausibilityThresholdGrams,
          candidates: [{ grams: quantitaGrams, formatted: quantitaFormatted }],
          error: msg,
        };
      }
    }
  }

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    ambiguous,
    sale: {
      tipoDoc,
      numDoc,
      destinatario,
      data: dateRes.ok ? dateRes.ymd : rawDate,
      quantita: quantitaFormatted,
      quantitaGrams,
      note,
    },
  };
}

/**
 * Sottopunto 2.3 + Vendite Dirette CDM: compone in modo compatto e leggibile per la colonna "Note"
 * del foglio prestampato Clodia Print:
 * - eventuali destinatari / estremi DdT o Fattura di vendita diretta (`row.venditeDirette`),
 * - campi strutturati di tracciabilità CDM,
 * - campo Note libero.
 * Se sia i campi strutturati sia `venditeDirette` sono vuoti, restituisce esattamente `row.note`
 * così le righe storiche mantengono invariate al byte le proprie note.
 */
export function composeCdmNoteForPdf(row) {
  if (!row) return '';
  const zona = String(row.zonaProduzione ?? '').trim();
  const classe = String(row.classeSanitaria ?? '').trim().toUpperCase();
  const inDt = formatDateTimeCompact(row.dataOraInizioDep);
  const outDt = formatDateTimeCompact(row.dataOraFineDep);
  const tempRaw = String(row.temperaturaAcqua ?? '').trim();
  const freeNote = String(row.note ?? '').trim();
  const sales = Array.isArray(row.venditeDirette) ? row.venditeDirette : [];

  const structParts = [];
  if (sales.length === 1) {
    const s = sales[0];
    const shortType = formatTipoDocShort(s.tipoDoc);
    const docAlreadyInCols =
      String(row.ddrUscitaSigla ?? '').trim().toUpperCase() === shortType &&
      String(row.ddrUscitaNum ?? '').trim() === String(s.numDoc ?? '').trim();
    const isPartial =
      Number.isInteger(row.quantitaUscitaGrams) &&
      Number.isInteger(s.quantitaGrams) &&
      s.quantitaGrams < row.quantitaUscitaGrams;
    const kgTag = isPartial ? ` (${s.quantita || formatGramsToIt(s.quantitaGrams)}kg)` : '';
    if (docAlreadyInCols) {
      if (s.destinatario) structParts.push(`Dest: ${s.destinatario}${kgTag}`);
      else if (kgTag) structParts.push(`Vend.${kgTag}`);
    } else {
      const chunks = [`${shortType} ${s.numDoc}`.trim(), s.destinatario, kgTag.trim()].filter(Boolean);
      if (chunks.length) structParts.push(chunks.join(' '));
    }
  } else if (sales.length > 1) {
    const saleParts = sales.map((s) => {
      const shortType = formatTipoDocShort(s.tipoDoc);
      const kgStr = s.quantita || (Number.isInteger(s.quantitaGrams) ? formatGramsToIt(s.quantitaGrams) : '');
      return [`${shortType} ${s.numDoc}`.trim(), s.destinatario, kgStr ? `(${kgStr}kg)` : '']
        .filter(Boolean)
        .join(' ');
    });
    structParts.push(saleParts.join('; '));
  }

  if (zona) structParts.push(zona);
  if (classe) structParts.push(`Cl.${classe}`);

  if (inDt && outDt) {
    if (inDt.ddmm && inDt.ddmm === outDt.ddmm) {
      structParts.push(`${inDt.ddmm} ${inDt.hhmm}-${outDt.hhmm}`);
    } else {
      const a = [inDt.ddmm, inDt.hhmm].filter(Boolean).join(' ');
      const b = [outDt.ddmm, outDt.hhmm].filter(Boolean).join(' ');
      structParts.push(`${a}-${b}`);
    }
  } else if (inDt) {
    structParts.push(`In:${[inDt.ddmm, inDt.hhmm].filter(Boolean).join(' ')}`);
  } else if (outDt) {
    structParts.push(`Fine:${[outDt.ddmm, outDt.hhmm].filter(Boolean).join(' ')}`);
  }

  if (tempRaw) {
    const cleanTemp = tempRaw.replace(/\s*°?\s*c$/i, '').replace('.', ',');
    structParts.push(`${cleanTemp}°C`);
  }

  if (structParts.length === 0) {
    return freeNote;
  }
  const structStr = structParts.join(' ');
  return freeNote ? `${structStr} - ${freeNote}` : structStr;
}

/**
 * Divide un array di parole in 2 righe bilanciate minimizzando la larghezza della riga più lunga.
 */
function splitWordsBalanced(words) {
  if (words.length <= 1) return [words.join(' '), ''];
  let bestIdx = 1;
  let bestDiff = Infinity;
  const totalChars = words.join(' ').length;
  let acc = 0;
  for (let i = 1; i < words.length; i++) {
    acc += words[i - 1].length + (i > 1 ? 1 : 0);
    const rem = totalChars - acc - 1;
    const diff = Math.abs(acc - rem);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return [words.slice(0, bestIdx).join(' '), words.slice(bestIdx).join(' ')];
}

function truncateLineWithEllipsis(str, fontSize, bold, availW) {
  if (measureHelveticaWidth(str, fontSize, bold) <= availW) return { text: str, clipped: false };
  let s = str.trim();
  while (s.length > 1 && measureHelveticaWidth(`${s}…`, fontSize, bold) > availW) {
    s = s.slice(0, -1).trimEnd();
  }
  return { text: `${s}…`, clipped: true };
}

/**
 * Sottopunto 2.6: Impaginazione testo cella PDF per tutte le colonne di CDM e CSM:
 * 1) Corpo normale su 1 riga;
 * 2) Se non ci sta e ha più parole, va a capo su 2 righe a corpo normale;
 * 3) Solo se non basta, riduce fino a un minimo di 7 pt reali sul foglio (`7.0 / pageScaleX`);
 * 4) Oltre i 7 pt, non riduce ulteriormente: tronca con "…" e segnala `truncated: true`.
 */
export function layoutCellTextForPdf(rawText, colSpec, pageScaleX = 2.054) {
  const text = String(rawText ?? '').trim();
  if (!text || !colSpec) {
    return {
      lines: [],
      fontSize: colSpec?.maxFont || 5.0,
      effectivePt: 0,
      twoLines: false,
      shrunk: false,
      truncated: false,
    };
  }

  const display = colSpec.isDate ? formatDateIt(text, true) : text;
  const availW = Math.max(4, colSpec.x2 - colSpec.x1 - 1.2);
  const bold = Boolean(colSpec.bold);
  const normalFont = colSpec.maxFont || 5.0;
  const scale = pageScaleX > 0.5 ? pageScaleX : 2.054;
  // Minimo assoluto 7 pt reali sul foglio stampato
  const minFont7pt = Math.min(normalFont, 7.0 / scale);
  // Altezza massima font per 2 righe che convivono comodamente nell'interlinea di 9.5 pt dello stampato
  const twoLineNormalFont = Math.max(minFont7pt, Math.min(normalFont, 4.65));

  // 1) Entra su 1 riga a corpo normale?
  const wNormal = measureHelveticaWidth(display, normalFont, bold);
  if (wNormal <= availW) {
    return {
      lines: [display],
      fontSize: normalFont,
      effectivePt: Number((normalFont * scale).toFixed(2)),
      twoLines: false,
      shrunk: false,
      truncated: false,
    };
  }

  const words = display.split(/\s+/).filter(Boolean);
  const canWrapTwoLines = words.length >= 2 && !colSpec.isDate && !colSpec.isNumber;

  // 2) Se ha più parole, prova ad andare a capo su 2 righe a corpo normale (senza rimpicciolire!)
  if (canWrapTwoLines) {
    const [b1, b2] = splitWordsBalanced(words);
    const wB1 = measureHelveticaWidth(b1, twoLineNormalFont, bold);
    const wB2 = measureHelveticaWidth(b2, twoLineNormalFont, bold);
    if (wB1 <= availW && wB2 <= availW) {
      return {
        lines: [b1, b2],
        fontSize: twoLineNormalFont,
        effectivePt: Number((twoLineNormalFont * scale).toFixed(2)),
        twoLines: true,
        shrunk: false,
        truncated: false,
      };
    }

    // Prova anche il riempimento greedy su 2 righe a corpo normale
    let g1 = '';
    let idx = 0;
    while (idx < words.length) {
      const cand = g1 ? `${g1} ${words[idx]}` : words[idx];
      if (measureHelveticaWidth(cand, twoLineNormalFont, bold) <= availW) {
        g1 = cand;
        idx++;
      } else {
        break;
      }
    }
    const g2 = words.slice(idx).join(' ');
    if (g1 && g2 && measureHelveticaWidth(g2, twoLineNormalFont, bold) <= availW) {
      return {
        lines: [g1, g2],
        fontSize: twoLineNormalFont,
        effectivePt: Number((twoLineNormalFont * scale).toFixed(2)),
        twoLines: true,
        shrunk: false,
        truncated: false,
      };
    }

    // 3a) Riduci su 2 righe fino al minimo di 7 pt
    const maxWBalanced = Math.max(
      measureHelveticaWidth(b1, 1, bold),
      measureHelveticaWidth(b2, 1, bold)
    );
    const fittedTwoLineFont = availW / maxWBalanced;
    if (fittedTwoLineFont >= minFont7pt) {
      const chosen = Math.min(twoLineNormalFont, fittedTwoLineFont);
      return {
        lines: [b1, b2],
        fontSize: chosen,
        effectivePt: Number((chosen * scale).toFixed(2)),
        twoLines: true,
        shrunk: true,
        truncated: false,
      };
    }

    // Prova riempimento greedy a minFont7pt (7 pt esatti)
    let l1 = '';
    let k = 0;
    while (k < words.length) {
      const cand = l1 ? `${l1} ${words[k]}` : words[k];
      if (measureHelveticaWidth(cand, minFont7pt, bold) <= availW) {
        l1 = cand;
        k++;
      } else {
        break;
      }
    }
    if (!l1) {
      // Anche la primissima parola da sola supera la cella a 7 pt
      l1 = truncateLineWithEllipsis(words[0], minFont7pt, bold, availW).text;
      k = 1;
    }
    const remWords = words.slice(k).join(' ');
    if (!remWords) {
      return {
        lines: [l1],
        fontSize: minFont7pt,
        effectivePt: Number((minFont7pt * scale).toFixed(2)),
        twoLines: false,
        shrunk: true,
        truncated: l1.endsWith('…'),
      };
    }
    const t2 = truncateLineWithEllipsis(remWords, minFont7pt, bold, availW);
    return {
      lines: [l1, t2.text],
      fontSize: minFont7pt,
      effectivePt: Number((minFont7pt * scale).toFixed(2)),
      twoLines: true,
      shrunk: true,
      truncated: l1.endsWith('…') || t2.clipped,
    };
  }

  // 3b) Singola parola / codice / numero: riduci su 1 riga fino al minimo di 7 pt
  const fittedSingle = (availW / wNormal) * normalFont;
  if (fittedSingle >= minFont7pt) {
    return {
      lines: [display],
      fontSize: fittedSingle,
      effectivePt: Number((fittedSingle * scale).toFixed(2)),
      twoLines: false,
      shrunk: true,
      truncated: false,
    };
  }

  // 4) Oltre i 7 pt: mantiene 7 pt e tronca con "…"
  const clippedSingle = truncateLineWithEllipsis(display, minFont7pt, bold, availW);
  return {
    lines: [clippedSingle.text],
    fontSize: minFont7pt,
    effectivePt: Number((minFont7pt * scale).toFixed(2)),
    twoLines: false,
    shrunk: true,
    truncated: true,
  };
}

export function simulateCellPrint(rawText, colSpec, pageScaleX = 2.054) {
  return layoutCellTextForPdf(rawText, colSpec, pageScaleX);
}

/**
 * Valida una data (YYYY-MM-DD o GG/MM/AAAA), verifica i giorni reali del calendario
 * e controlla che non sia futura (salvo eccezione configurabile).
 */
export function parseAndValidateDate(rawVal, { consentiDateFuture = false, todayYmd = getLocalTodayYmd() } = {}) {
  const s = String(rawVal ?? '').trim();
  if (!s) {
    return { ok: false, error: 'Inserisci la data della registrazione.' };
  }

  let year;
  let month;
  let day;

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const it4 = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  const it2 = /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/.exec(s);

  if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
  } else if (it4) {
    day = Number(it4[1]);
    month = Number(it4[2]);
    year = Number(it4[3]);
  } else if (it2) {
    day = Number(it2[1]);
    month = Number(it2[2]);
    year = 2000 + Number(it2[3]);
  } else {
    return { ok: false, error: 'Data non valida: usa il formato gg/mm/aaaa.' };
  }

  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return { ok: false, error: 'Data fuori intervallo o inesistente sul calendario.' };
  }

  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    return {
      ok: false,
      error: `La data ${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year} non esiste sul calendario.`,
    };
  }

  const ymd = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (!consentiDateFuture && ymd > todayYmd) {
    return {
      ok: false,
      ymd,
      error: `La data (${formatDateIt(ymd)}) non può essere futura rispetto a oggi (${formatDateIt(todayYmd)}).`,
    };
  }

  return {
    ok: true,
    ymd,
    year,
    displayIt: formatDateIt(ymd, false),
    displayCompact: formatDateIt(ymd, true),
  };
}

/**
 * Estrae l'anno solare di riferimento (4 cifre) di una riga:
 * prima dal suffisso `/AA` o `/AAAA` della partita, altrimenti dalla `data`.
 */
export function extractRowYear(row, fallbackYear = new Date().getFullYear()) {
  const p = String(row?.partita ?? '').trim();
  const slashMatch = /\/(\d{2}|\d{4})$/.exec(p);
  if (slashMatch) {
    const yStr = slashMatch[1];
    return yStr.length === 2 ? 2000 + Number(yStr) : Number(yStr);
  }
  const d = String(row?.data ?? '').trim();
  const isoMatch = /^(\d{4})-/.exec(d);
  if (isoMatch) return Number(isoMatch[1]);
  const itMatch = /\/(\d{4})$/.exec(d);
  if (itMatch) return Number(itMatch[1]);
  return fallbackYear;
}

/**
 * Sottopunto 2.5: Calcola il prossimo progressivo con anno sia per CDM (`001/26`) sia per CSM (`S-001/26`),
 * azzerando automaticamente la numerazione al 1° gennaio di ogni nuovo anno.
 */
export function suggestNextPartitaForYear(type, existingRows = [], referenceDateYmd = getLocalTodayYmd()) {
  const yearMatch = /^(\d{4})/.exec(String(referenceDateYmd || ''));
  const targetYear = yearMatch ? Number(yearMatch[1]) : new Date().getFullYear();
  const yy = String(targetYear).slice(-2);

  let maxNum = 0;

  for (const r of existingRows) {
    const rYear = extractRowYear(r, targetYear);
    if (rYear !== targetYear) continue;
    const p = String(r.partita ?? '').trim();
    if (!p) continue;

    if (type === 'cdm') {
      const m = /^0*(\d+)(?:\/\d{2,4})?$/.exec(p);
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    } else {
      const mCsm = /^S-0*(\d+)(?:\/\d{2,4})?$/i.exec(p) || /^[A-Za-z-]+0*(\d+)\/\d{2,4}$/.exec(p);
      if (mCsm) maxNum = Math.max(maxNum, Number(mCsm[1]));
    }
  }

  const nextStr = String(maxNum + 1).padStart(3, '0');
  return type === 'cdm' ? `${nextStr}/${yy}` : `S-${nextStr}/${yy}`;
}

/**
 * Valida e normalizza una riga CDM o CSM (usata autorevolmente sul server e in tempo reale sul client).
 */
export function validateAndNormalizeRow(
  type,
  rawRow,
  existingRows = [],
  {
    excludeRowId = null,
    consentiDateFuture = false,
    allowExistingPartita = true,
    todayYmd = getLocalTodayYmd(),
    confirmedAmbiguous = {},
    sogliaPlausibilitaKg = DEFAULT_PLAUSIBILITY_MAX_KG,
    pageScaleX = DEFAULT_A3_SCALE[type === 'csm' ? 'csm' : 'cdm'],
  } = {}
) {
  const regType = type === 'csm' ? 'csm' : 'cdm';
  const plausibilityThresholdGrams = resolvePlausibilityThresholdGrams(sogliaPlausibilitaKg);
  const specs = CELL_SPECS[regType];
  const errors = {};
  const warnings = {};
  const ambiguous = {};
  const cellPreviews = {};

  const normalized = {};
  for (const key of Object.keys(specs)) {
    if (rawRow?.[key] !== undefined && rawRow?.[key] !== null) {
      normalized[key] = String(rawRow[key]).trim();
    } else {
      normalized[key] = '';
    }
  }

  // Campi strutturati di tracciabilità CDM (2.3) + scarichi per vendita diretta DdT/Fattura
  if (regType === 'cdm') {
    normalized.zonaProduzione = String(rawRow?.zonaProduzione ?? '').trim();
    normalized.classeSanitaria = String(rawRow?.classeSanitaria ?? '').trim().toUpperCase();
    normalized.dataOraInizioDep = String(rawRow?.dataOraInizioDep ?? '').trim();
    normalized.dataOraFineDep = String(rawRow?.dataOraFineDep ?? '').trim();
    normalized.temperaturaAcqua = String(rawRow?.temperaturaAcqua ?? '').trim();
    normalized.venditeDirette = Array.isArray(rawRow?.venditeDirette)
      ? rawRow.venditeDirette.map((v) => ({ ...v }))
      : [];

    if (normalized.classeSanitaria && !['A', 'B', 'C'].includes(normalized.classeSanitaria)) {
      errors.classeSanitaria = 'La classe sanitaria deve essere A, B oppure C.';
    }
    if (normalized.dataOraInizioDep && normalized.dataOraFineDep) {
      if (
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(normalized.dataOraInizioDep) &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(normalized.dataOraFineDep) &&
        normalized.dataOraFineDep < normalized.dataOraInizioDep
      ) {
        errors.dataOraFineDep = 'La data/ora di fine depurazione non può precedere quella di inizio.';
      }
    }
    if (normalized.temperaturaAcqua) {
      const cleanT = normalized.temperaturaAcqua.replace(/\s*°?\s*c$/i, '').replace(',', '.');
      const numT = Number(cleanT);
      if (!/^-?\d+(?:\.\d{1,2})?$/.test(cleanT) || Number.isNaN(numT) || numT < -2 || numT > 40) {
        errors.temperaturaAcqua = 'Inserisci una temperatura valida in °C (es. 14,5).';
      }
    }
  }

  // 1) Data valida e non futura
  const dateRes = parseAndValidateDate(normalized.data, { consentiDateFuture, todayYmd });
  if (!dateRes.ok) {
    errors.data = dateRes.error;
  } else {
    normalized.data = dateRes.ymd;
  }

  // 2) Partita / Lotto obbligatorio (più acquisti con lo stesso Lotto/Partita vengono accodati insieme)
  let existingLottoMatch = false;
  if (!normalized.partita) {
    errors.partita =
      regType === 'cdm'
        ? 'Inserisci il numero di Partita / Lotto CDM (es. 001/26).'
        : 'Inserisci il numero di Partita / Lotto CSM (es. S-001/26).';
  } else {
    const targetYear = extractRowYear(normalized, dateRes.year || Number(todayYmd.slice(0, 4)));
    const slashMatch = /\/(\d{2}|\d{4})$/.exec(normalized.partita);
    if (slashMatch && dateRes.ok) {
      const pYear = slashMatch[1].length === 2 ? 2000 + Number(slashMatch[1]) : Number(slashMatch[1]);
      if (pYear !== dateRes.year) {
        warnings.partita = `Il suffisso anno (${slashMatch[1]}) non coincide con l'anno della data (${dateRes.year}).`;
      }
    }

    const dupRow = existingRows.find((r) => {
      if (excludeRowId && r.id === excludeRowId) return false;
      const rPartita = String(r.partita ?? '').trim().toLowerCase();
      const normCandBase = normalized.partita.toLowerCase().replace(/\/\d{2,4}$/, '');
      const normRowBase = rPartita.replace(/\/\d{2,4}$/, '');
      const sameCode =
        rPartita === normalized.partita.toLowerCase() ||
        (regType === 'csm' && /^s-\d+$/i.test(normCandBase) && normCandBase === normRowBase);
      if (!sameCode) return false;
      return extractRowYear(r, targetYear) === targetYear;
    });
    if (dupRow) {
      existingLottoMatch = true;
      if (!allowExistingPartita) {
        errors.partita =
          regType === 'cdm'
            ? `Il numero di Partita / Lotto "${normalized.partita}" esiste già nell'anno ${targetYear}.`
            : `Il numero di Partita / Lotto "${normalized.partita}" esiste già nell'anno ${targetYear}.`;
      } else if (!excludeRowId && !warnings.partita) {
        warnings.partita = `Lotto/Partita "${normalized.partita}" già presente: la nuova riga verrà accodata alle righe dello stesso lotto.`;
      }
    }
  }

  // 3) Specie obbligatoria
  if (!normalized.specie) {
    errors.specie = 'Seleziona o inserisci la specie di molluschi.';
  }

  // 4) Quantità in ingresso (> 0) e Cali (>= 0 e <= quantità) in grammi interi + controllo hard limit e soglia di plausibilità (B4b)
  let ingressoGrams = null;
  let ingressoExplicitlyConfirmed = false;
  if (confirmedAmbiguous.quantitaIngresso !== undefined && Number.isInteger(confirmedAmbiguous.quantitaIngresso)) {
    if (confirmedAmbiguous.quantitaIngresso <= 0) {
      errors.quantitaIngresso = 'La quantità in ingresso deve essere maggiore di zero.';
    } else if (confirmedAmbiguous.quantitaIngresso > MAX_SAFE_GRAMS) {
      errors.quantitaIngresso = 'Quantità fuori limite massimo assoluto consentito.';
    } else {
      ingressoGrams = confirmedAmbiguous.quantitaIngresso;
      ingressoExplicitlyConfirmed = true;
      normalized.quantitaIngresso = formatGramsToIt(ingressoGrams);
      normalized.quantitaIngressoGrams = ingressoGrams;
    }
  } else {
    const qInRes = parseKgToGrams(normalized.quantitaIngresso, { allowEmpty: false, allowZero: false });
    if (!qInRes.ok) {
      errors.quantitaIngresso = qInRes.error;
      if (qInRes.ambiguous) ambiguous.quantitaIngresso = qInRes;
    } else {
      ingressoGrams = qInRes.grams;
      normalized.quantitaIngresso = qInRes.formatted;
      normalized.quantitaIngressoGrams = ingressoGrams;
    }
  }

  let caliGrams = 0;
  if (confirmedAmbiguous.caliMorie !== undefined && Number.isInteger(confirmedAmbiguous.caliMorie)) {
    if (confirmedAmbiguous.caliMorie < 0) {
      errors.caliMorie = 'I cali e morie non possono essere negativi.';
    } else if (confirmedAmbiguous.caliMorie > MAX_SAFE_GRAMS) {
      errors.caliMorie = 'Valore cali e morie fuori limite massimo assoluto consentito.';
    } else {
      caliGrams = confirmedAmbiguous.caliMorie;
      normalized.caliMorie = formatGramsToIt(caliGrams);
      normalized.caliMorieGrams = caliGrams;
    }
  } else {
    const caliWasEmpty = normalized.caliMorie === '';
    const caliRes = parseKgToGrams(normalized.caliMorie, { allowEmpty: true, allowZero: true });
    if (!caliRes.ok) {
      errors.caliMorie = caliRes.error;
      if (caliRes.ambiguous) ambiguous.caliMorie = caliRes;
    } else {
      caliGrams = caliRes.grams;
      normalized.caliMorieGrams = caliGrams;
      normalized.caliMorie = caliWasEmpty ? '' : caliRes.formatted;
    }
  }

  if (ingressoGrams !== null && !errors.caliMorie) {
    if (caliGrams > ingressoGrams) {
      errors.caliMorie = `I cali (${formatGramsToIt(caliGrams)} Kg) non possono superare la quantità in ingresso (${formatGramsToIt(ingressoGrams)} Kg).`;
    } else {
      const netGrams = computeNetGrams(ingressoGrams, caliGrams);
      const outKey = regType === 'cdm' ? 'quantitaUscita' : 'pesoConfezionato';
      const outGramsKey = regType === 'cdm' ? 'quantitaUscitaGrams' : 'pesoConfezionatoGrams';
      normalized[outGramsKey] = netGrams;
      normalized[outKey] = formatGramsToIt(netGrams);

      const uscitaExplicitlyConfirmed =
        confirmedAmbiguous[outKey] !== undefined &&
        Number.isInteger(confirmedAmbiguous[outKey]) &&
        confirmedAmbiguous[outKey] === netGrams &&
        confirmedAmbiguous[outKey] <= MAX_SAFE_GRAMS;

      const exceedsPlausibility =
        ingressoGrams > plausibilityThresholdGrams || netGrams > plausibilityThresholdGrams;
      if (exceedsPlausibility && !ingressoExplicitlyConfirmed && !uscitaExplicitlyConfirmed) {
        const ctxLabel = regType === 'csm' ? 'spedizione CSM' : 'ingresso/uscita CDM';
        const fmtIn = formatGramsToIt(ingressoGrams);
        const fmtOut = formatGramsToIt(netGrams);
        const fmtThr = formatGramsToIt(plausibilityThresholdGrams);
        const plausMsg = `Quantità di ${ctxLabel} (${fmtIn} Kg ingresso, ${fmtOut} Kg uscita) superiore alla soglia di plausibilità (${fmtThr} Kg): conferma esplicitamente il valore se corretto.`;
        errors.quantitaIngresso = plausMsg;
        ambiguous.quantitaIngresso = {
          ok: false,
          ambiguous: true,
          plausibilityConfirmationRequired: true,
          thresholdGrams: plausibilityThresholdGrams,
          candidates: [{ grams: ingressoGrams, formatted: fmtIn }],
          error: plausMsg,
        };
        if (netGrams > plausibilityThresholdGrams) {
          ambiguous[outKey] = {
            ok: false,
            ambiguous: true,
            plausibilityConfirmationRequired: true,
            thresholdGrams: plausibilityThresholdGrams,
            candidates: [{ grams: netGrams, formatted: fmtOut }],
            error: plausMsg,
          };
        }
      }
    }
  }

  // 5) Avviso duplicati DdT / DdR (con stessa sigla) nello stesso anno tra righe attive
  const rowYear = dateRes.year || Number(todayYmd.slice(0, 4));
  const activePeers = existingRows.filter((r) => {
    if (excludeRowId && r.id === excludeRowId) return false;
    if (r.stato === 'ANNULLATA') return false;
    return extractRowYear(r, rowYear) === rowYear;
  });

  if (normalized.ddtIngresso) {
    const dup = activePeers.find(
      (r) => String(r.ddtIngresso ?? '').trim().toLowerCase() === normalized.ddtIngresso.toLowerCase()
    );
    if (dup) {
      warnings.ddtIngresso = `Avviso: DdT ingresso n° "${normalized.ddtIngresso}" già presente nella partita ${dup.partita}.`;
    }
  }

  if (normalized.ddrIngressoNum) {
    const sigla = normalized.ddrIngressoSigla.toLowerCase();
    const num = normalized.ddrIngressoNum.toLowerCase();
    const dup = activePeers.find(
      (r) =>
        String(r.ddrIngressoSigla ?? '').trim().toLowerCase() === sigla &&
        String(r.ddrIngressoNum ?? '').trim().toLowerCase() === num
    );
    if (dup) {
      const labelDoc = sigla ? `${normalized.ddrIngressoSigla} ${normalized.ddrIngressoNum}` : normalized.ddrIngressoNum;
      warnings.ddrIngressoNum = `Avviso: DdR ingresso "${labelDoc}" già registrato nella partita ${dup.partita}.`;
    }
  }

  if (regType === 'cdm' && normalized.ddrUscitaNum) {
    const sigla = normalized.ddrUscitaSigla.toLowerCase();
    const num = normalized.ddrUscitaNum.toLowerCase();
    const dup = activePeers.find(
      (r) =>
        String(r.ddrUscitaSigla ?? '').trim().toLowerCase() === sigla &&
        String(r.ddrUscitaNum ?? '').trim().toLowerCase() === num
    );
    if (dup) {
      const labelDoc = sigla ? `${normalized.ddrUscitaSigla} ${normalized.ddrUscitaNum}` : normalized.ddrUscitaNum;
      warnings.ddrUscitaNum = `Avviso: DdR uscita "${labelDoc}" già registrato nella partita ${dup.partita}.`;
    }
  }

  if (regType === 'csm' && normalized.ddtUscita) {
    const dup = activePeers.find(
      (r) => String(r.ddtUscita ?? '').trim().toLowerCase() === normalized.ddtUscita.toLowerCase()
    );
    if (dup) {
      warnings.ddtUscita = `Avviso: DdT spedizione n° "${normalized.ddtUscita}" già presente nella spedizione ${dup.partita}.`;
    }
  }

  // 6) Coerenza lunghezza testi con le celle del PDF + anteprima di stampa (2.3 + 2.6)
  for (const [key, spec] of Object.entries(specs)) {
    const effectiveText =
      regType === 'cdm' && key === 'note' ? composeCdmNoteForPdf(normalized) : normalized[key];
    const sim = layoutCellTextForPdf(effectiveText, spec, pageScaleX);
    cellPreviews[key] = sim;

    // Limite rigido su codici stretti (es. N° Bins, Sigle DdR) o testi fuori misura;
    // per celle descrittive (Note, Destinatario, Specie) se viene troncato con "…" oltre i 7 pt emette avviso chiaro (2.6)
    if (spec.maxLenHard && effectiveText.length > spec.maxLenHard && !errors[key]) {
      errors[key] = `Testo troppo lungo per "${spec.label}" (massimo ${spec.maxLenHard} caratteri).`;
    } else if (sim.truncated && !['note', 'destinatario', 'specie'].includes(key) && !errors[key]) {
      errors[key] = `Testo troppo lungo per la colonna "${spec.label}" del PDF (verrebbe tagliato in "${sim.lines.join(' / ')}").`;
    } else if (sim.truncated && ['note', 'destinatario', 'specie'].includes(key) && !warnings[key]) {
      warnings[key] = `Attenzione stampa PDF: a minimo 7 pt il testo supera la cella e verrà troncato con "…" (${sim.lines.join(' / ')}).`;
    }
  }

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    warnings,
    ambiguous,
    existingLottoMatch,
    cellPreviews,
    normalized,
  };
}
