/**
 * Gestione esatta delle quantità e dei cali in GRAMMI INTERI (1 kg = 1000 g).
 *
 * Scelta progettuale (documentata anche in LEGGIMI.md):
 * - Unità interna: grammi interi (es. 1.200 kg -> 1200000 g; 450,5 kg -> 450500 g).
 * - Zero uso di parseFloat sull'input utente e zero aritmetica IEEE-754 nei calcoli.
 *
 * Regole del parser italiano `parseKgToGrams`:
 * 1. Spazi iniziali/finali e suffisso unità "kg" (maiuscolo/minuscolo) vengono ignorati.
 * 2. Valori negativi o con caratteri non numerici vengono rifiutati con messaggio in italiano.
 * 3. Sia "." sia "," presenti:
 *    - Valido solo nel formato italiano standard `1.200,5` (`^\d{1,3}(\.\d{3})+,\d{1,3}$`).
 *    - Ordine inverso (es. `1,200.5`) o raggruppamenti errati (`1.20,5`) sono marcati `ambiguous: true`
 *      e richiedono conferma esplicita all'utente.
 * 4. Solo "," presente (una sola virgola):
 *    - Con 1 o 2 cifre dopo la virgola (`450,5`, `12,25`): sempre separatore decimale.
 *    - Con 3 cifre dopo la virgola: se la parte intera è `0` (es. `0,250`) è decimale (250 g);
 *      se la parte intera è >= 1 (es. `1,200`) viene segnalato `ambiguous: true` con i 2 candidati
 *      (`1,2 kg` vs `1.200 kg`) per evitare scambi involontari tra virgola e punto delle migliaia.
 * 5. Solo "." presente:
 *    - Più punti a gruppi di 3 cifre (`1.200.000`): separatore delle migliaia.
 *    - Un solo punto con 1 o 2 cifre dopo (`450.5`, `12.25`): interpretato come separatore decimale.
 *    - Un solo punto con 3 cifre dopo:
 *      * parte intera `1..999` (`1.200`, `2.500`): interpretato come migliaia italiane (`1200 kg`, `2500 kg`);
 *      * parte intera `0` (`0.500`) o >= 1000 (`1200.500`): marcato `ambiguous: true` con conferma richiesta.
 */

export const GRAMS_PER_KG = 1000;
export const MAX_SAFE_KG = 900_000_000; // 900.000 tonnellate -> hard limit assoluto entro Number.MAX_SAFE_INTEGER in grammi
export const MAX_SAFE_GRAMS = MAX_SAFE_KG * GRAMS_PER_KG;

function partsToGrams(intDigits, decDigits = '') {
  const cleanInt = intDigits.replace(/^0+(?=\d)/, '') || '0';
  if (cleanInt.length > 9) return null;
  const kgInt = Number(cleanInt);
  if (!Number.isSafeInteger(kgInt) || kgInt > MAX_SAFE_KG) return null;
  const paddedDec = (decDigits + '000').slice(0, 3);
  const remGrams = Number(paddedDec);
  const total = kgInt * GRAMS_PER_KG + remGrams;
  return Number.isSafeInteger(total) ? total : null;
}

/**
 * Converte grammi interi in stringa italiana (es. 1200000 -> "1.200", 450500 -> "450,5").
 */
export function formatGramsToIt(grams, { thousandsSep = true } = {}) {
  if (grams === null || grams === undefined || Number.isNaN(grams)) return '';
  const rounded = Math.round(Number(grams));
  if (!Number.isFinite(rounded)) return '';

  const isNeg = rounded < 0;
  const abs = Math.abs(rounded);
  const kgInt = Math.floor(abs / GRAMS_PER_KG);
  const rem = abs % GRAMS_PER_KG;

  const intStr = String(kgInt);
  const formattedInt = thousandsSep ? intStr.replace(/\B(?=(\d{3})+(?!\d))/g, '.') : intStr;

  if (rem === 0) {
    return (isNeg ? '-' : '') + formattedInt;
  }

  const decStr = String(rem).padStart(3, '0').replace(/0+$/, '');
  return `${isNeg ? '-' : ''}${formattedInt},${decStr}`;
}

/**
 * Converte grammi interi in stringa per campo input (senza punto delle migliaia solo se non richiesto,
 * ma per vincolo italiano usiamo migliaia con punto e decimali con virgola: es. "1.200", "450,5").
 */
export function formatGramsInput(grams) {
  return formatGramsToIt(grams, { thousandsSep: true });
}

/**
 * Analizza una stringa o numero (in kg) e restituisce grammi interi o errore/ambiguità.
 *
 * @param {string|number|null|undefined} rawInput
 * @param {Object} [options]
 * @param {boolean} [options.allowEmpty=false] - Se true, stringa vuota restituisce grams: 0
 * @param {boolean} [options.allowZero=false] - Se true, 0 è considerato valido
 */
export function parseKgToGrams(rawInput, { allowEmpty = false, allowZero = false } = {}) {
  if (rawInput === null || rawInput === undefined) {
    if (allowEmpty) return { ok: true, grams: 0, formatted: '0', isEmpty: true };
    return { ok: false, ambiguous: false, error: 'Inserisci una quantità valida.' };
  }

  if (typeof rawInput === 'number') {
    if (!Number.isFinite(rawInput)) {
      return { ok: false, ambiguous: false, error: 'Valore numerico non valido.' };
    }
    if (rawInput < 0) {
      return { ok: false, ambiguous: false, error: 'Il valore non può essere negativo.' };
    }
    const grams = Math.round(rawInput * GRAMS_PER_KG);
    if (!allowZero && grams === 0) {
      return { ok: false, ambiguous: false, error: 'La quantità deve essere maggiore di zero.' };
    }
    return { ok: true, grams, formatted: formatGramsToIt(grams) };
  }

  // Rimuove spazi esterni, unità "kg" finale e spazi interni adiacenti all'unità
  let s = String(rawInput).trim();
  if (!s) {
    if (allowEmpty) return { ok: true, grams: 0, formatted: '0', isEmpty: true };
    return { ok: false, ambiguous: false, error: 'Inserisci una quantità valida.' };
  }

  s = s.replace(/\s*k\s*g\.?$/i, '').replace(/\s+/g, '');
  if (!s) {
    if (allowEmpty) return { ok: true, grams: 0, formatted: '0', isEmpty: true };
    return { ok: false, ambiguous: false, error: 'Inserisci una quantità valida.' };
  }

  if (s.startsWith('-')) {
    return { ok: false, ambiguous: false, error: 'Il valore non può essere negativo.' };
  }
  if (s.startsWith('+')) {
    s = s.slice(1);
  }

  // Contiene caratteri diversi da cifre, punto e virgola?
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) {
    return { ok: false, ambiguous: false, error: 'Formato numerico non valido (usa cifre e virgola per i decimali).' };
  }

  const hasDot = s.includes('.');
  const hasComma = s.includes(',');

  const finishOk = (grams) => {
    if (grams === null) {
      return { ok: false, ambiguous: false, error: 'Quantità fuori limite massimo consentito.' };
    }
    if (!allowZero && grams === 0) {
      return { ok: false, ambiguous: false, error: 'La quantità deve essere maggiore di zero.' };
    }
    return { ok: true, grams, formatted: formatGramsToIt(grams) };
  };

  // CASO 1: Sia punto sia virgola
  if (hasDot && hasComma) {
    // Formato italiano canonico: 1.200,5 oppure 12.345,250
    const itMatch = /^(\d{1,3}(?:\.\d{3})+),(\d{1,3})$/.exec(s);
    if (itMatch) {
      const intDigits = itMatch[1].replace(/\./g, '');
      return finishOk(partsToGrams(intDigits, itMatch[2]));
    }
    // Se sembra formato anglosassone (1,200.5) -> ambiguo, proponi candidato e chiedi conferma
    const enMatch = /^(\d{1,3}(?:,\d{3})+)\.(\d{1,3})$/.exec(s);
    if (enMatch) {
      const g = partsToGrams(enMatch[1].replace(/,/g, ''), enMatch[2]);
      return {
        ok: false,
        ambiguous: true,
        candidates: g !== null ? [{ grams: g, formatted: formatGramsToIt(g) }] : [],
        error: `Formato "${rawInput}" ambiguo (stile anglosassone). Confermi ${g !== null ? formatGramsToIt(g) + ' Kg' : 'il valore'}? Scrivi "${g !== null ? formatGramsToIt(g) : ''}".`,
      };
    }
    if (/^\d{1,3}(?:\.\d{3})+,\d{4,}$/.test(s)) {
      return { ok: false, ambiguous: false, error: 'Massimo 3 cifre decimali consentite (precisione al grammo).' };
    }
    return {
      ok: false,
      ambiguous: true,
      candidates: [],
      error: `Formato numerico "${rawInput}" ambiguo: usa il punto per le migliaia e la virgola per i decimali (es. 1.200,5).`,
    };
  }

  // CASO 2: Solo virgola
  if (hasComma) {
    const parts = s.split(',');
    if (parts.length > 2 || !parts[0] || !parts[1]) {
      return {
        ok: false,
        ambiguous: parts.length > 2,
        error: `Formato "${rawInput}" non valido: usa una sola virgola per i decimali (es. 450,5).`,
      };
    }
    const [intPart, decPart] = parts;
    if (decPart.length > 3) {
      return { ok: false, ambiguous: false, error: 'Massimo 3 cifre decimali consentite (precisione al grammo).' };
    }
    // Es. "1,200" con 3 cifre dopo la virgola e intero 1..999 può essere confuso con "1.200" (1200 kg)
    if (decPart.length === 3 && /^[1-9]\d{0,2}$/.test(intPart)) {
      const asDecimal = partsToGrams(intPart, decPart);
      const asThousands = partsToGrams(intPart + decPart, '');
      return {
        ok: false,
        ambiguous: true,
        candidates: [
          { grams: asDecimal, formatted: formatGramsToIt(asDecimal) },
          { grams: asThousands, formatted: formatGramsToIt(asThousands) },
        ],
        error: `Valore "${rawInput}" ambiguo: intendevi ${formatGramsToIt(asDecimal)} Kg oppure ${formatGramsToIt(asThousands)} Kg?`,
      };
    }
    return finishOk(partsToGrams(intPart, decPart));
  }

  // CASO 3: Solo punto
  if (hasDot) {
    const parts = s.split('.');
    if (parts.some((p) => p.length === 0)) {
      return { ok: false, ambiguous: false, error: `Formato numerico "${rawInput}" non valido.` };
    }
    // Più punti: valido solo se separatore delle migliaia italiano (es. 1.200.000)
    if (parts.length > 2) {
      if (/^[1-9]\d{0,2}(?:\.\d{3}){2,}$/.test(s)) {
        return finishOk(partsToGrams(s.replace(/\./g, ''), ''));
      }
      return {
        ok: false,
        ambiguous: true,
        error: `Formato numerico "${rawInput}" ambiguo: verifica i separatori delle migliaia.`,
      };
    }

    // Un solo punto: parts.length === 2
    const [intPart, fracPart] = parts;
    if (fracPart.length === 1 || fracPart.length === 2) {
      // Regola documentata: 1 o 2 cifre dopo un singolo punto -> decimale (es. 450.5 -> 450,5 kg)
      return finishOk(partsToGrams(intPart, fracPart));
    }
    if (fracPart.length === 3) {
      // Es. "1.200" -> 1200 kg (migliaia italiane)
      if (/^[1-9]\d{0,2}$/.test(intPart)) {
        return finishOk(partsToGrams(intPart + fracPart, ''));
      }
      // Es. "0.500" o "1200.500" -> ambiguo!
      const asDecimal = partsToGrams(intPart, fracPart);
      const asThousands = partsToGrams(intPart + fracPart, '');
      return {
        ok: false,
        ambiguous: true,
        candidates: [
          { grams: asDecimal, formatted: formatGramsToIt(asDecimal) },
          ...(intPart !== '0' ? [{ grams: asThousands, formatted: formatGramsToIt(asThousands) }] : []),
        ],
        error: `Valore "${rawInput}" ambiguo: usa la virgola per i grammi (es. ${formatGramsToIt(asDecimal)}).`,
      };
    }
    return { ok: false, ambiguous: false, error: 'Massimo 3 cifre decimali consentite (precisione al grammo).' };
  }

  // CASO 4: Solo cifre intere (es. "1200" -> 1200000 g)
  return finishOk(partsToGrams(s, ''));
}

/**
 * Calcola il peso netto in grammi interi (ingresso - cali).
 */
export function computeNetGrams(ingressoGrams, caliGrams = 0) {
  return Math.trunc(ingressoGrams) - Math.trunc(caliGrams);
}

/**
 * Helper tollerante per migrazione / visualizzazione legacy:
 * converte una stringa legacy in grammi interi quando possibile, altrimenti null.
 */
export function coerceLegacyKgToGrams(val) {
  if (val === null || val === undefined || String(val).trim() === '') return 0;
  const res = parseKgToGrams(val, { allowEmpty: true, allowZero: true });
  if (res.ok) return res.grams;
  if (res.ambiguous && res.candidates && res.candidates.length > 0) {
    return res.candidates[0].grams;
  }
  return null;
}
