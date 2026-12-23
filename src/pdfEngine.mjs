import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { parseKgToGrams, formatGramsToIt } from './numbers.mjs';
import {
  layoutCellTextForPdf,
  composeCdmNoteForPdf,
  DEFAULT_A3_SCALE,
} from './validation.mjs';
import { isDefaultHistoricalVeterinario } from './config.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const TEMPLATE_PATHS = {
  cdm: path.join(ROOT_DIR, 'modelli', 'Modello_CDM_Originale.pdf'),
  csm: path.join(ROOT_DIR, 'modelli', 'Modello_CSM_Originale.pdf'),
};

// Exact geometry extracted from the Adobe Illustrator vector streams of CLAM's templates.
// PROMEMORIA REVISIONE FUTURA MODELLI CLODIA PRINT (CDM Mod. 1129 & CSM Mod. 0276):
// Per scelta operativa (uso attuale di fogli cartacei prestampati Clodia Print) i tracciati e le colonne di stampa
// restano invariati. Quando Clodia Print aggiornerà la grafica dei registri, nella sezione
// "Dati particolareggiati sulle spedizioni" andrà prevista la colonna dedicata al N° documento di vendita aziendale
// (DdT o Fattura) e Destinatario nel CDM (rimuovendo "Al CDM n°", poiché non avvengono scambi tra CDM e le uscite
// principali sono vendite dirette o passaggi unidirezionali CDM -> CSM). I dati strutturati di vendita (`venditeDirette`)
// sono già salvati nell'archivio JSON e pronti per essere mappati sulle future colonne.
export const REGISTER_GEOMETRY = {
  cdm: {
    title: 'Registro Carico e Scarico CDM (Centro Depurazione Molluschi)',
    code: '1129',
    rowsPerPage: 31,
    proofSize: { w: 841.89, h: 595.28 },
    coverCrop: { x: 40.163, y: 34.954, w: 574.867, h: 406.512 },
    tableCrop: { x: 40.355, y: 38.935, w: 579.589, h: 409.854 },
    coverFields: {
      daPag: { x1: 368.88, x2: 395.04, y: 258.10, dotMaskY: 257.95, dotMaskH: 1.25 },
      aPag: { x1: 446.89, x2: 490.99, y: 258.10, dotMaskY: 257.95, dotMaskH: 1.25 },
      numPagine: { x1: 444.50, x2: 465.00, y: 268.27 },
      vetCenter: { x: 221.40, topY: 180.76, lineStep: 6.96, fontSize: 5.80 },
    },
    pageNumberPos: { x: 600.5, y: 396.5 },
    rowDotsY: [
      353.01, 343.35, 333.69, 324.03,
      314.37, 304.71, 295.05, 285.38,
      275.72, 266.06, 256.40, 246.74,
      237.08, 227.41, 217.75, 208.09,
      198.43, 188.77, 179.11, 169.45,
      159.78, 150.12, 140.46, 130.80,
      121.14, 111.48, 101.82, 92.15,
      82.49, 72.83, 62.62,
    ],
    columns: [
      { key: 'partita', label: 'Partita n°', x1: 96.8, x2: 130.8, align: 'center', bold: true, maxFont: 5.4 },
      { key: 'data', label: 'Data', x1: 132.8, x2: 153.0, align: 'center', isDate: true, maxFont: 4.9 },
      { key: 'ddtIngresso', label: 'DdT n° (Ingr.)', x1: 154.8, x2: 173.2, align: 'center', maxFont: 5.0 },
      { key: 'ddrIngressoSigla', label: 'DdR Sigla (Ingr.)', x1: 175.0, x2: 191.3, align: 'center', maxFont: 5.0 },
      { key: 'ddrIngressoNum', label: 'DdR n° (Ingr.)', x1: 193.0, x2: 208.7, align: 'center', maxFont: 5.0 },
      { key: 'specie', label: 'Specie', x1: 211.0, x2: 246.4, align: 'left', maxFont: 5.2 },
      { key: 'quantitaIngresso', label: 'Quantità Kg.', x1: 249.0, x2: 278.3, align: 'right', isNumber: true, maxFont: 5.2 },
      { key: 'numVasche', label: 'N° Bins', x1: 281.3, x2: 294.4, align: 'center', maxFont: 5.0 },
      { key: 'durataDepurazione', label: 'Durata Depurazione', x1: 296.3, x2: 320.6, align: 'center', maxFont: 5.0 },
      { key: 'caliMorie', label: 'Cali e morie Kg.', x1: 322.8, x2: 346.6, align: 'right', isNumber: true, maxFont: 5.1 },
      { key: 'quantitaUscita', label: 'Quantità in uscita Kg.', x1: 349.8, x2: 384.5, align: 'right', isNumber: true, bold: true, maxFont: 5.2 },
      { key: 'alCsmNum', label: 'Al CSM n°', x1: 387.8, x2: 418.7, align: 'center', maxFont: 5.0 },
      { key: 'alCdmNum', label: 'Al CDM n°', x1: 420.8, x2: 451.8, align: 'center', maxFont: 5.0 },
      { key: 'ddrUscitaSigla', label: 'DdR Sigla (Usc.)', x1: 453.8, x2: 482.6, align: 'center', maxFont: 5.0 },
      { key: 'ddrUscitaNum', label: 'DdR n° (Usc.)', x1: 484.6, x2: 513.1, align: 'center', maxFont: 5.0 },
      { key: 'note', label: 'Note', x1: 515.6, x2: 598.8, align: 'left', maxFont: 4.9 },
    ],
  },
  csm: {
    title: 'Registro Carico e Scarico CSM (Centro Smistamento / Spedizione Molluschi)',
    code: '0276',
    rowsPerPage: 31,
    proofSize: { w: 841.89, h: 595.28 },
    coverCrop: { x: 34.109, y: 33.673, w: 588.574, h: 415.657 },
    tableCrop: { x: 37.408, y: 41.010, w: 570.278, h: 403.269 },
    coverFields: {
      daPag: { x1: 378.84, x2: 397.47, y: 261.75, dotMaskY: 261.60, dotMaskH: 1.28 },
      aPag: { x1: 450.67, x2: 495.91, y: 261.75, dotMaskY: 261.60, dotMaskH: 1.28 },
      numPagine: { x1: 442.00, x2: 463.00, y: 272.19 },
      vetCenter: { x: 218.90, topY: 183.03, lineStep: 7.13, fontSize: 5.94 },
    },
    pageNumberPos: { x: 569.8, y: 392.8 },
    rowDotsY: [
      349.88, 340.38, 330.88, 321.37,
      311.87, 302.36, 292.86, 283.35,
      273.85, 264.34, 254.84, 245.33,
      235.83, 226.32, 216.82, 207.31,
      197.81, 188.31, 178.80, 169.30,
      159.79, 150.29, 140.78, 131.28,
      121.77, 112.27, 102.76, 93.26,
      83.75, 74.25, 64.20,
    ],
    columns: [
      { key: 'partita', label: 'Partita n°', x1: 88.2, x2: 121.0, align: 'center', bold: true, maxFont: 5.4 },
      { key: 'data', label: 'Data', x1: 123.0, x2: 142.4, align: 'center', isDate: true, maxFont: 4.9 },
      { key: 'ddtIngresso', label: 'DdT n° (Ingr.)', x1: 144.3, x2: 162.1, align: 'center', maxFont: 5.0 },
      { key: 'ddrIngressoSigla', label: 'DdR Sigla', x1: 163.9, x2: 182.4, align: 'center', maxFont: 5.0 },
      { key: 'ddrIngressoNum', label: 'DdR N°', x1: 184.2, x2: 202.8, align: 'center', maxFont: 5.0 },
      { key: 'partitaCdm', label: 'N.° Partita del CDM', x1: 204.8, x2: 243.6, align: 'center', maxFont: 5.1 },
      { key: 'specie', label: 'Specie', x1: 245.9, x2: 275.2, align: 'left', maxFont: 5.1 },
      { key: 'quantitaIngresso', label: 'Quantità Kg.', x1: 277.6, x2: 314.1, align: 'right', isNumber: true, maxFont: 5.2 },
      { key: 'caliMorie', label: 'Cali e morie Kg.', x1: 317.4, x2: 336.4, align: 'right', isNumber: true, maxFont: 5.1 },
      { key: 'pesoConfezionato', label: 'Peso confezionato Kg.', x1: 339.7, x2: 373.2, align: 'right', isNumber: true, bold: true, maxFont: 5.2 },
      { key: 'ddtUscita', label: 'N° DdT (Sped.)', x1: 376.3, x2: 403.3, align: 'center', maxFont: 5.0 },
      { key: 'destinatario', label: 'Destinatario', x1: 405.6, x2: 479.8, align: 'left', maxFont: 5.0 },
      { key: 'note', label: 'Note', x1: 482.4, x2: 568.2, align: 'left', maxFont: 4.9 },
    ],
  },
};

// Standard page formats in PDF points (1 pt = 1/72 inch, 1 mm = 2.83464567 pt)
const PAGE_FORMATS = {
  a3: { w: 1190.55, h: 841.89 }, // 420 x 297 mm landscape
  a4: { w: 841.89, h: 595.28 },  // 297 x 210 mm landscape
};

// Cache parsed template data in memory for ultra-fast (<25 ms) PDF generation
const templateCache = new Map();

function extractRawObjectsAndStreams(type) {
  if (templateCache.has(type)) return templateCache.get(type);

  const pdfPath = TEMPLATE_PATHS[type];
  const buf = fs.readFileSync(pdfPath);
  const latin = buf.toString('latin1');

  // Extract raw PDF objects 9..26 (original ExtGState + embedded fonts)
  const preservedObjects = new Map();
  const objRegex = /(?:^|\r|\n)(\d+)\s+0\s+obj\b([\s\S]*?)endobj/g;
  let m;
  while ((m = objRegex.exec(latin)) !== null) {
    const id = Number(m[1]);
    if (id >= 9 && id <= 26 && id !== 15) {
      // Find exact byte range in buf
      const headerMatch = new RegExp(`(?:^|\\r|\\n)(${id}\\s+0\\s+obj\\b)`).exec(latin);
      if (headerMatch) {
        const objStart = headerMatch.index + (headerMatch[0].length - headerMatch[1].length);
        const bodyStart = objStart + headerMatch[1].length;
        const endObjPos = latin.indexOf('endobj', bodyStart);
        preservedObjects.set(id, buf.subarray(bodyStart, endObjPos));
      }
    }
  }

  // Inflate content streams Obj 8 (Cover) and Obj 15 (Table)
  const inflateObj = (targetObj) => {
    const marker = new RegExp(`(?:^|\\r|\\n)${targetObj}\\s+0\\s+obj\\b`);
    const match = marker.exec(latin);
    if (!match) throw new Error(`Impossibile trovare oggetto ${targetObj} nel modello ${type}`);
    const start = match.index;
    const endObjIdx = latin.indexOf('endobj', start);
    const slice = latin.slice(start, endObjIdx);
    const dictEnd = slice.indexOf('>>');
    const streamWord = slice.indexOf('stream', dictEnd);
    let dataStart = start + streamWord + 6;
    if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buf[dataStart] === 0x0a || buf[dataStart] === 0x0d) dataStart += 1;
    const endStreamIdx = latin.indexOf('endstream', dataStart);
    let dataEnd = endStreamIdx;
    while (dataEnd > dataStart && (buf[dataEnd - 1] === 0x0a || buf[dataEnd - 1] === 0x0d)) {
      dataEnd--;
    }
    return zlib.inflateSync(buf.subarray(dataStart, dataEnd)).toString('latin1');
  };

  const rawCoverStream = inflateObj(8);
  let rawTableStream = inflateObj(15);

  // Replace column title "Vasche" -> "Bins" under "N°" in CDM vector stream
  if (type === 'cdm') {
    rawTableStream = replaceVascheWithBinsInCdmStream(rawTableStream);
  }

  // Sottopunto 3.6 (approvato): rimuove la scritta verticale "www.clodiaprint.com - Carico/scarico ..."
  // sia dalla bozza originale sia dal vettoriale completo A3/A4
  rawTableStream = stripVerticalClodiaPrintCredit(rawTableStream, type);

  // Clean streams: strip Clodia Print proof frame + magenta Tracciato border
  const cleanCoverStream = stripProofAndMagenta(rawCoverStream, type, 'cover');
  const cleanTableStream = stripProofAndMagenta(rawTableStream, type, 'table');

  const cached = {
    preservedObjects,
    rawCoverStream,
    cleanCoverStream,
    rawCoverCompressed: zlib.deflateSync(Buffer.from(rawCoverStream, 'latin1')),
    rawTableCompressed: zlib.deflateSync(Buffer.from(rawTableStream, 'latin1')),
    cleanCoverCompressed: zlib.deflateSync(Buffer.from(cleanCoverStream, 'latin1')),
    cleanTableCompressed: zlib.deflateSync(Buffer.from(cleanTableStream, 'latin1')),
  };
  templateCache.set(type, cached);
  return cached;
}

/**
 * Sottopunto 3.1 (Soluzione A approvata):
 * Rimuove dallo stream Obj 8 del frontespizio i 3 glifi vettoriali "100" (se il volume non è da 100 pagine)
 * e/o il blocco testo finale del Veterinario Ufficiale (se personalizzato in data/config.json),
 * lasciando lo stream 100% identico al byte quando i valori sono quelli storici predefiniti.
 */
function customizeCoverVectorStream(coverStreamStr, type, { strip100Glyphs = false, stripVetBlock = false } = {}) {
  if (!strip100Glyphs && !stripVetBlock) return coverStreamStr;
  const lines = coverStreamStr.split(/\r?\n/);
  const out = [];

  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();

    if (strip100Glyphs) {
      const mCm = /^q\s+1\s+0\s+0\s+1\s+([\d.-]+)\s+([\d.-]+)\s+cm$/.exec(t);
      if (mCm) {
        const x = Number(mCm[1]);
        const y = Number(mCm[2]);
        if (x >= 447.0 && x <= 463.0 && y >= 267.0 && y <= 276.5) {
          while (i < lines.length && lines[i].trim() !== 'Q') {
            i++;
          }
          continue;
        }
      }
    }

    if (stripVetBlock && t === 'BT') {
      // Cerca fine blocco BT..ET (entro 20 righe) e verifica se è il blocco di Dott. Dario Pandolfo
      let etIdx = -1;
      let isPandolfoBlock = false;
      let hasVetHeadingCsm = false;
      for (let k = i + 1; k < Math.min(lines.length, i + 20); k++) {
        if (lines[k].includes('Pandolfo') || lines[k].includes('SVET')) isPandolfoBlock = true;
        if (lines[k].includes('eterinario')) hasVetHeadingCsm = true;
        if (lines[k].trim() === 'ET') {
          etIdx = k;
          break;
        }
      }
      if (isPandolfoBlock && etIdx !== -1) {
        if (type === 'csm' && hasVetHeadingCsm) {
          // Mantiene intatto il titolo "Il Veterinario Ufficiale" nel font originale /TT2
          out.push(
            'BT',
            '0 0 0 1 k',
            '/TT2 1 Tf',
            '-0.018 Tw 5.9444 0 0 5.9444 191.8467 195.1797 Tm',
            '[(Il V)110.7 (eterinario )-18 (Uf)18.1 (ficiale)]TJ',
            'ET'
          );
        }
        i = etIdx;
        continue;
      }
    }

    out.push(lines[i]);
  }
  return out.join('\n');
}

function replaceVascheWithBinsInCdmStream(streamStr) {
  const lines = streamStr.split(/\r?\n/);
  const out = [];
  let insertedBins = false;

  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    const mCm = /^q\s+1\s+0\s+0\s+1\s+([\d.-]+)\s+([\d.-]+)\s+cm$/.exec(t);
    if (mCm) {
      const x = Number(mCm[1]);
      const y = Number(mCm[2]);
      // Skip the 6 vector glyph blocks of "Vasche" (x in [281..295.2], y in [374.5..377.5])
      if (x >= 281.0 && x <= 295.2 && y >= 374.5 && y <= 377.5) {
        while (i < lines.length && lines[i].trim() !== 'Q') {
          i++;
        }
        if (!insertedBins) {
          out.push('BT 0 0 0 1 k /F1 4.8 Tf 283.15 375.54 Td (Bins) Tj ET');
          insertedBins = true;
        }
        continue;
      }
    }
    out.push(lines[i]);
  }
  return out.join('\n');
}

/**
 * Rimuove integralmente la scritta verticale "www.clodiaprint.com - Carico/scarico CDM/CSM"
 * (sia i blocchi `q ... cm ... Q` sia i rettangoli `re / f` di punti/aste `i, l, ., -`)
 * posta lungo il bordo esterno inferiore sinistro della tabella (Sottopunto 3.6).
 */
export function stripVerticalClodiaPrintCredit(streamStr, type) {
  const xMax = type === 'csm' ? 87.5 : 94.0;
  const lines = streamStr.split(/\r?\n/);
  const out = [];

  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    const mCm = /^q\s+1\s+0\s+0\s+1\s+([\d.-]+)\s+([\d.-]+)\s+cm$/.exec(t);
    if (mCm) {
      const x = Number(mCm[1]);
      const y = Number(mCm[2]);
      if (x >= 80.0 && x <= xMax && y >= 55.0 && y <= 115.0) {
        while (i < lines.length && lines[i].trim() !== 'Q') {
          i++;
        }
        continue;
      }
    }

    // Rimuove anche i piccoli rettangoli diretti (punti, 'i', 'l', '-') nello stesso margine esterno
    const mRe = /^([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+re$/.exec(t);
    if (mRe) {
      const rx = Number(mRe[1]);
      const ry = Number(mRe[2]);
      const rw = Math.abs(Number(mRe[3]));
      const rh = Math.abs(Number(mRe[4]));
      if (rx >= 80.0 && rx <= xMax && ry >= 55.0 && ry <= 115.0 && rw < 4.0 && rh < 4.0) {
        while (i + 1 < lines.length) {
          const nextT = lines[i + 1].trim();
          const mNextRe = /^([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+re$/.exec(nextT);
          if (mNextRe && Number(mNextRe[1]) >= 80.0 && Number(mNextRe[1]) <= xMax) {
            i++;
            continue;
          }
          if (nextT === 'f') {
            i++;
          }
          break;
        }
        continue;
      }
    }

    out.push(lines[i]);
  }
  return out.join('\n');
}

function stripProofAndMagenta(streamStr, type, kind) {
  const lines = streamStr.split(/\r?\n/);
  // Clodia Print proof frame is at the start up to line 301 (or 299 for CSM cover)
  let startIdx = 301;
  if (type === 'csm' && kind === 'cover') {
    startIdx = 299;
  }

  let endIdx = lines.length;
  // On CSM cover, lines 3131..end are the magenta border + Mod. IO.08.04 text
  if (type === 'csm' && kind === 'cover') {
    for (let i = lines.length - 1; i >= 3000; i--) {
      if (lines[i].trim() === 'ET' && i < lines.length - 5) {
        // Line 3130 is ET of Dott. Dario Pandolfo
        endIdx = i + 1;
        break;
      }
    }
  }

  const out = ['/GS0 gs'];
  for (let i = startIdx; i < endIdx; i++) {
    const t = lines[i].trim();
    // Detect magenta stroke block: `0 1 0 0 K` followed by width + rect + `S`
    if (t === '0 1 0 0 K') {
      // Skip until and including the `S` stroke operator (within next 5 lines)
      let skipped = false;
      for (let k = i + 1; k <= Math.min(endIdx - 1, i + 5); k++) {
        if (lines[k].trim() === 'S') {
          i = k;
          skipped = true;
          break;
        }
      }
      if (skipped) continue;
    }
    out.push(lines[i]);
  }
  return out.join('\n');
}

// WinAnsi character encoding map for Unicode code points > 127 (Italian accents, €, °, quotes, etc.)
const UNICODE_TO_WINANSI = new Map([
  [0x20AC, 0x80], // €
  [0x201A, 0x82], [0x0192, 0x83], [0x201E, 0x84], [0x2026, 0x85],
  [0x2020, 0x86], [0x2021, 0x87], [0x02C6, 0x88], [0x2030, 0x89],
  [0x0160, 0x8A], [0x2039, 0x8B], [0x0152, 0x8C], [0x017D, 0x8E],
  [0x2018, 0x91], [0x2019, 0x92], [0x201C, 0x93], [0x201D, 0x94],
  [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97], [0x02DC, 0x98],
  [0x2122, 0x99], [0x0161, 0x9A], [0x203A, 0x9B], [0x0153, 0x9C],
  [0x017E, 0x9E], [0x0178, 0x9F],
]);

// B4: Tabella esplicita di traslitterazione per caratteri latini estesi fuori WinAnsi (es. Ł->L, đ->d, ś->s, ć->c, č->c)
const WINANSI_LATIN_TRANSLITERATION = new Map([
  ['Ł', 'L'], ['ł', 'l'],
  ['Đ', 'D'], ['đ', 'd'],
  ['Ø', 'O'], ['ø', 'o'], // Nota: Ø/ø sono in Latin-1 (0xD8/0xF8), quindi supportati nativamente da isDirectWinAnsiCodePoint prima di questa mappa
  ['Ħ', 'H'], ['ħ', 'h'],
  ['Ŧ', 'T'], ['ŧ', 't'],
  ['Ŋ', 'N'], ['ŋ', 'n'],
  ['ĸ', 'k'], ['ſ', 's'],
  ['Ə', 'E'], ['ə', 'e'],
  ['−', '-'], ['‐', '-'], ['‑', '-'], ['‒', '-'],
]);

function isDirectWinAnsiCodePoint(cp) {
  if (cp === 0x09) return true;
  if (cp >= 0x20 && cp <= 0x7e) return true;
  if (cp >= 0xa0 && cp <= 0xff) return true;
  return UNICODE_TO_WINANSI.has(cp);
}

/**
 * B4: Analizza una stringa destinata al PDF WinAnsi, preservando intatti tutti i caratteri WinAnsi nativi,
 * traslitterando i caratteri latini estesi fuori WinAnsi (es. ś->s, Ł->L, č->c) e segnalando sia i caratteri
 * traslitterati sia quelli completamente non rappresentabili (es. greco/cirillico/emoji).
 */
export function analyzeAndNormalizeWinAnsiText(str) {
  if (str === null || str === undefined || str === '') {
    return {
      normalizedText: '',
      caratteriPersi: [],
      caratteriTraslitterati: [],
    };
  }
  const s = String(str);
  let normalizedText = '';
  const lostSet = new Set();
  const translitMap = new Map(); // originale -> sostituto

  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (isDirectWinAnsiCodePoint(cp)) {
      normalizedText += ch;
      continue;
    }

    if (WINANSI_LATIN_TRANSLITERATION.has(ch)) {
      const repl = WINANSI_LATIN_TRANSLITERATION.get(ch);
      normalizedText += repl;
      translitMap.set(ch, repl);
      continue;
    }

    // Tentativo di decomposizione NFD per lettere latine estese con segni diacritici (U+0100..U+024F, U+1E00..U+1EFF)
    if ((cp >= 0x0100 && cp <= 0x024f) || (cp >= 0x1e00 && cp <= 0x1eff)) {
      const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (base && [...base].every((b) => isDirectWinAnsiCodePoint(b.codePointAt(0)))) {
        normalizedText += base;
        translitMap.set(ch, base);
        continue;
      }
    }

    // Carattere non rappresentabile né traslitterabile in WinAnsi
    if (cp >= 0x20) {
      lostSet.add(ch);
    }
  }

  return {
    normalizedText,
    caratteriPersi: Array.from(lostSet),
    caratteriTraslitterati: Array.from(translitMap.entries()).map(([originale, sostituto]) => ({
      originale,
      sostituto,
    })),
  };
}

function encodeWinAnsiPdfLiteral(str) {
  if (str === null || str === undefined) return '()';
  const { normalizedText: s } = analyzeAndNormalizeWinAnsiText(str);
  let out = '(';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    let byte = 0x3f; // '?'
    if (code >= 0x20 && code <= 0x7e) {
      byte = code;
    } else if (code >= 0xa0 && code <= 0xff) {
      byte = code;
    } else if (UNICODE_TO_WINANSI.has(code)) {
      byte = UNICODE_TO_WINANSI.get(code);
    } else if (code === 0x09) {
      byte = 0x20;
    } else {
      continue;
    }

    if (byte === 0x28) out += '\\(';
    else if (byte === 0x29) out += '\\)';
    else if (byte === 0x5c) out += '\\\\';
    else if (byte < 0x20 || byte > 0x7e) {
      out += '\\' + byte.toString(8).padStart(3, '0');
    } else {
      out += String.fromCharCode(byte);
    }
  }
  out += ')';
  return out;
}

// Approximate Helvetica glyph widths (per 1000 em units) for accurate auto-fit & right/center alignment
function measureHelveticaWidth(text, fontSize, bold = false) {
  if (!text) return 0;
  const s = String(text);
  let units = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if ('il.,:;\'!|I1'.includes(ch)) units += bold ? 310 : 278;
    else if ('ftj()[]/-'.includes(ch)) units += bold ? 350 : 333;
    else if ('r'.includes(ch)) units += bold ? 389 : 333;
    else if ('sJcz'.includes(ch)) units += bold ? 520 : 500;
    else if ('mwMW'.includes(ch)) units += bold ? 889 : 833;
    else if (ch === ' ') units += 278;
    else if (ch === '°') units += 400;
    else if (ch >= 'A' && ch <= 'Z') units += bold ? 700 : 667;
    else if (ch >= '0' && ch <= '9') units += 556;
    else units += bold ? 580 : 556;
  }
  return (units / 1000) * fontSize;
}

function formatDateDisplay(val, compact = true) {
  if (!val) return '';
  const s = String(val).trim();
  // Convert YYYY-MM-DD -> DD/MM/YY (or DD/MM/YYYY)
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (iso) {
    const [, yyyy, mm, dd] = iso;
    return compact ? `${dd}/${mm}/${yyyy.slice(2)}` : `${dd}/${mm}/${yyyy}`;
  }
  const it = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (it && compact) {
    return `${it[1].padStart(2, '0')}/${it[2].padStart(2, '0')}/${it[3].slice(2)}`;
  }
  return s;
}

function formatQuantityDisplay(val) {
  if (val === null || val === undefined || val === '') return '';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '';
    return formatGramsToIt(Math.round(val * 1000));
  }
  const trimmed = String(val).trim();
  if (!trimmed) return '';
  const parsed = parseKgToGrams(trimmed, { allowEmpty: true, allowZero: true });
  if (parsed.ok) {
    return parsed.isEmpty ? '' : parsed.formatted;
  }
  if (parsed.ambiguous && parsed.candidates?.length) {
    return parsed.candidates[0].formatted;
  }
  return trimmed;
}

function drawFittedCellText(ops, rawVal, col, dotY, pageScaleX) {
  if (rawVal === null || rawVal === undefined) return { truncated: false, lines: [] };
  let text = String(rawVal).trim();
  if (!text) return { truncated: false, lines: [] };

  if (col.isDate) {
    text = formatDateDisplay(text, true);
  } else if (col.isNumber) {
    text = formatQuantityDisplay(text);
  }
  const { normalizedText } = analyzeAndNormalizeWinAnsiText(text);
  if (!normalizedText) return { truncated: false, lines: [] };

  const bold = Boolean(col.bold);
  const fontRef = bold ? '/F2' : '/F1';
  const sim = layoutCellTextForPdf(normalizedText, col, pageScaleX);
  if (!sim.lines || sim.lines.length === 0) return { truncated: false, lines: [] };

  if (sim.twoLines && sim.lines.length >= 2) {
    const [line1, line2] = sim.lines;
    const xL1 = computeAlignedX(line1, sim.fontSize, bold, col);
    const xL2 = computeAlignedX(line2, sim.fontSize, bold, col);
    const yL1 = dotY + 5.05;
    const yL2 = dotY + 0.70;
    ops.push(
      `BT ${fontRef} ${sim.fontSize.toFixed(2)} Tf ${xL1.toFixed(2)} ${yL1.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(line1)} Tj ET`,
      `BT ${fontRef} ${sim.fontSize.toFixed(2)} Tf ${xL2.toFixed(2)} ${yL2.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(line2)} Tj ET`
    );
    return sim;
  }

  const baselineY = dotY + 1.65;
  const x = computeAlignedX(sim.lines[0], sim.fontSize, bold, col);
  ops.push(`BT ${fontRef} ${sim.fontSize.toFixed(2)} Tf ${x.toFixed(2)} ${baselineY.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(sim.lines[0])} Tj ET`);
  return sim;
}

/**
 * Rileva prima della stampa eventuali celle che, anche su due righe al minimo di 7 pt,
 * subiscono troncamento con "…" (Sottopunto 2.6).
 */
export function inspectRegisterPdfWarnings({ type = 'cdm', rows = [], options = {} } = {}) {
  const regKey = type === 'csm' ? 'csm' : 'cdm';
  const geom = REGISTER_GEOMETRY[regKey];
  const layoutMode = options.layoutMode || 'modulo_a3';
  const isA4 =
    options.formatoCarta === 'a4' ||
    (options.formatoCarta !== 'a3' && layoutMode === 'modulo_a4');
  const pageW = isA4 ? PAGE_FORMATS.a4.w : PAGE_FORMATS.a3.w;
  const pageScaleX =
    layoutMode === 'bozza_originale'
      ? DEFAULT_A3_SCALE[regKey]
      : (pageW / geom.tableCrop.w) * ((Number(options.scalaPercent) || 100) / 100);

  const warnings = [];
  rows.forEach((rowData, idx) => {
    if (!rowData) return;
    if (rowData.fuoriSequenza === true) {
      warnings.push({
        tipo: 'FUORI_SEQUENZA',
        rowId: rowData.id,
        riga: idx + 1,
        partita: rowData.partita || '',
        colonna: 'Sequenza Lotto',
        key: 'partita',
        originale: rowData.partita || '',
        stampato: 'Accodata dopo righe già stampate (fuori sequenza logica)',
        messaggio: `Partita ${rowData.partita || ''}: riga inserita fuori sequenza dopo righe già stampate per preservare gli slot fisici del prestampato.`,
      });
    }
    const isCancelled = rowData.stato === 'ANNULLATA';
    for (const col of geom.columns) {
      let val = rowData[col.key];
      if (regKey === 'cdm' && col.key === 'note') {
        val = composeCdmNoteForPdf(rowData);
      }
      if (isCancelled && col.key === 'note') {
        const motivo = String(rowData.annullataMotivo || '').trim();
        const origNote = String(val ?? '').trim();
        const annTag = motivo ? `ANNULLATA (${motivo})` : 'ANNULLATA';
        val = origNote ? `${annTag} - ${origNote}` : annTag;
      }
      if (val === undefined || val === null || String(val).trim() === '') continue;
      let text = String(val).trim();
      if (col.isDate) text = formatDateDisplay(text, true);
      else if (col.isNumber) text = formatQuantityDisplay(text);

      const winAnsiInfo = analyzeAndNormalizeWinAnsiText(text);
      const sim = layoutCellTextForPdf(winAnsiInfo.normalizedText || text, col, pageScaleX);
      const printedPreview = sim.lines.join(' / ');

      if (
        winAnsiInfo.caratteriPersi.length > 0 ||
        winAnsiInfo.caratteriTraslitterati.length > 0
      ) {
        const detailParts = [];
        if (winAnsiInfo.caratteriPersi.length > 0) {
          detailParts.push(`caratteri non stampabili omessi: "${winAnsiInfo.caratteriPersi.join('')}"`);
        }
        if (winAnsiInfo.caratteriTraslitterati.length > 0) {
          detailParts.push(
            `traslitterati in WinAnsi: ${winAnsiInfo.caratteriTraslitterati
              .map((t) => `${t.originale}→${t.sostituto}`)
              .join(', ')}`
          );
        }
        warnings.push({
          tipo: 'CARATTERI_NON_WINANSI',
          rowId: rowData.id,
          riga: idx + 1,
          partita: rowData.partita || '',
          colonna: col.label,
          key: col.key,
          originale: text,
          stampato: printedPreview,
          caratteriPersi: winAnsiInfo.caratteriPersi,
          caratteriTraslitterati: winAnsiInfo.caratteriTraslitterati,
          messaggio: `Partita ${rowData.partita || ''} (${col.label}): ${detailParts.join('; ')}.`,
        });
      }

      const hasEllipsisTruncation =
        sim.truncated ||
        (!text.includes('…') && sim.lines.some((line) => String(line).includes('…')));
      if (hasEllipsisTruncation) {
        warnings.push({
          tipo: 'CELLA_TRONCATA',
          rowId: rowData.id,
          riga: idx + 1,
          partita: rowData.partita || '',
          colonna: col.label,
          key: col.key,
          originale: text,
          stampato: printedPreview,
          messaggio: `Partita ${rowData.partita || ''} (${col.label}): testo troncato con "…" ("${printedPreview}").`,
        });
      }
    }
  });
  return warnings;
}

function computeAlignedX(text, fontSize, bold, col) {
  const w = measureHelveticaWidth(text, fontSize, bold);
  if (col.align === 'right') {
    return Math.max(col.x1 + 0.4, col.x2 - w - 0.6);
  }
  if (col.align === 'center') {
    const cx = (col.x1 + col.x2) / 2;
    return Math.max(col.x1 + 0.3, cx - w / 2);
  }
  return col.x1 + 0.6;
}

/**
 * Generates a compiled PDF Buffer for CDM or CSM.
 *
 * @param {Object} params
 * @param {'cdm'|'csm'} params.type - Register type
 * @param {Array<Object>} params.rows - Array of row records to compile
 * @param {Object} [params.options]
 * @param {'modulo_a3'|'modulo_a4'|'bozza_originale'|'solo_dati_a3'} [params.options.layoutMode='modulo_a3']
 * @param {boolean} [params.options.includeCover=true] - Include Page 1 Frontespizio
 * @param {string|number} [params.options.daPag='1'] - Frontespizio DA PAG.
 * @param {string|number} [params.options.aPag='100'] - Frontespizio A PAG.
 * @param {number} [params.options.startPageNumber=1] - Starting page number on register sheets
 * @param {boolean} [params.options.showPageNumbers=true] - Print "Pag. X" on register sheets
 * @param {number} [params.options.minTablePages=1] - Minimum number of table pages to emit
 * @param {number} [params.options.offsetMmX=0] - Fine printer calibration X offset in mm
 * @param {number} [params.options.offsetMmY=0] - Fine printer calibration Y offset in mm
 * @param {string} [params.options.textColor='navy'] - 'black' or 'navy' (pen-like dark blue/black)
 */
export function computeAuthoritativeSlotLayout(
  rows = [],
  { startPageNumber = 1, rowsPerPage = 31 } = {}
) {
  const byRowId = new Map();
  const occupiedBySlot = new Map(); // slotNumber (1-based nel volume) -> rowId
  const conflicts = [];
  let maxPrintedSlot = 0;

  // 1) Primo passaggio: fissa gli slot autoritativi e immutabili delle righe già stampate
  rows.forEach((row, idx) => {
    if (!row || !row.stampata) return;
    let paginaRegistro;
    let rigaFoglio;
    if (
      Number.isInteger(row.stampataPagina) &&
      row.stampataPagina >= startPageNumber &&
      Number.isInteger(row.stampataRigaFoglio) &&
      row.stampataRigaFoglio >= 1 &&
      row.stampataRigaFoglio <= rowsPerPage
    ) {
      paginaRegistro = row.stampataPagina;
      rigaFoglio = row.stampataRigaFoglio;
    } else {
      // Fallback per righe legacy prive di coordinate salvate
      let fallbackSlot = idx + 1;
      while (occupiedBySlot.has(fallbackSlot)) fallbackSlot += 1;
      const fbSheet = Math.floor((fallbackSlot - 1) / rowsPerPage);
      paginaRegistro = startPageNumber + fbSheet;
      rigaFoglio = ((fallbackSlot - 1) % rowsPerPage) + 1;
    }

    const sheetIndex = paginaRegistro - startPageNumber;
    const slotIndex0 = rigaFoglio - 1;
    const slotNumber = sheetIndex * rowsPerPage + rigaFoglio;

    if (occupiedBySlot.has(slotNumber)) {
      conflicts.push({
        slotNumber,
        paginaRegistro,
        rigaFoglio,
        existingRowId: occupiedBySlot.get(slotNumber),
        conflictingRowId: row.id,
      });
    } else {
      occupiedBySlot.set(slotNumber, row.id);
    }

    if (slotNumber > maxPrintedSlot) {
      maxPrintedSlot = slotNumber;
    }

    byRowId.set(row.id, {
      id: row.id,
      row,
      slotNumber,
      sheetIndex,
      paginaRegistro,
      slotIndex0,
      rigaFoglio,
      alreadyPrinted: true,
    });
  });

  // 2) Secondo passaggio: le righe non stampate (attive o annullate) ricevono esclusivamente slot
  //    DOPO lo slot massimo già stampato nel volume, senza mai sovrascrivere slot occupati.
  let cursor = maxPrintedSlot;
  for (const row of rows) {
    if (!row || row.stampata) continue;
    cursor += 1;
    while (occupiedBySlot.has(cursor)) {
      cursor += 1;
    }
    occupiedBySlot.set(cursor, row.id);
    const sheetIndex = Math.floor((cursor - 1) / rowsPerPage);
    const slotIndex0 = (cursor - 1) % rowsPerPage;
    const paginaRegistro = startPageNumber + sheetIndex;
    const rigaFoglio = slotIndex0 + 1;

    byRowId.set(row.id, {
      id: row.id,
      row,
      slotNumber: cursor,
      sheetIndex,
      paginaRegistro,
      slotIndex0,
      rigaFoglio,
      alreadyPrinted: false,
    });
  }

  const maxAssignedSlot = Math.max(maxPrintedSlot, cursor);
  return {
    byRowId,
    occupiedBySlot,
    conflicts,
    maxPrintedSlot,
    maxAssignedSlot,
    nextAvailableSlot: maxAssignedSlot + 1,
  };
}

export function verifySlotInvariant(
  rows = [],
  { startPageNumber = 1, rowsPerPage = 31, volumeId = '' } = {}
) {
  const layout = computeAuthoritativeSlotLayout(rows, { startPageNumber, rowsPerPage });
  const pairSeen = new Map();
  const duplicatePairs = [...layout.conflicts];
  for (const entry of layout.byRowId.values()) {
    const key = `${volumeId}:${entry.paginaRegistro}:${entry.rigaFoglio}`;
    if (pairSeen.has(key)) {
      duplicatePairs.push({
        slotNumber: entry.slotNumber,
        paginaRegistro: entry.paginaRegistro,
        rigaFoglio: entry.rigaFoglio,
        existingRowId: pairSeen.get(key),
        conflictingRowId: entry.id,
      });
    } else {
      pairSeen.set(key, entry.id);
    }
  }
  return {
    ok: duplicatePairs.length === 0,
    conflicts: duplicatePairs,
    layout,
  };
}

export function computeIncrementalPrintPlan(
  rows = [],
  { startPageNumber = 1, rowsPerPage = 31, reprintRowIds = null } = {}
) {
  const reprintSet = Array.isArray(reprintRowIds) && reprintRowIds.length > 0 ? new Set(reprintRowIds) : null;
  const inv = verifySlotInvariant(rows, { startPageNumber, rowsPerPage });
  if (!inv.ok) {
    const c = inv.conflicts[0];
    throw new Error(
      `Invariante slot di stampa violato: Pag. ${c.paginaRegistro}, Riga ${c.rigaFoglio} assegnata a più righe (${c.existingRowId}, ${c.conflictingRowId}).`
    );
  }
  const { byRowId } = inv.layout;
  const printedSheets = new Set();
  for (const entry of byRowId.values()) {
    if (entry.alreadyPrinted) printedSheets.add(entry.sheetIndex);
  }

  const sheetsMap = new Map(); // sheetIndex -> array of matchingSlots
  const targetRowIds = [];

  for (const row of rows) {
    if (!row) continue;
    const entry = byRowId.get(row.id);
    if (!entry) continue;
    const include = reprintSet ? reprintSet.has(row.id) : !row.stampata;
    if (!include) continue;

    targetRowIds.push(row.id);
    if (!sheetsMap.has(entry.sheetIndex)) {
      sheetsMap.set(entry.sheetIndex, []);
    }
    sheetsMap.get(entry.sheetIndex).push({
      id: row.id,
      partita: row.partita || '',
      specie: row.specie || '',
      data: row.data || '',
      stato: row.stato || 'ATTIVA',
      fuoriSequenza: Boolean(row.fuoriSequenza),
      alreadyPrinted: Boolean(row.stampata),
      slotIndex0: entry.slotIndex0,
      rigaFoglio: entry.rigaFoglio,
      numeroGlobale: entry.slotNumber,
      paginaRegistro: entry.paginaRegistro,
    });
  }

  const sortedSheetIndices = [...sheetsMap.keys()].sort((a, b) => a - b);
  const sheets = sortedSheetIndices.map((p) => {
    const matchingSlots = sheetsMap.get(p).sort((a, b) => a.rigaFoglio - b.rigaFoglio);
    return {
      sheetIndex: p,
      paginaRegistro: startPageNumber + p,
      sheetAlreadyStarted: printedSheets.has(p),
      rows: matchingSlots,
    };
  });

  return {
    mode: reprintSet ? 'reprint' : 'incremental',
    totalRowsInRegister: rows.length,
    sheets,
    targetRowIds,
  };
}

export function generateRegisterPdf({ type = 'cdm', rows = [], options = {} }) {
  const regKey = type === 'csm' ? 'csm' : 'cdm';
  const geom = REGISTER_GEOMETRY[regKey];
  const tpl = extractRawObjectsAndStreams(regKey);

  const onlyUnprinted = Boolean(options.onlyUnprinted);
  const reprintSet =
    Array.isArray(options.reprintRowIds) && options.reprintRowIds.length > 0
      ? new Set(options.reprintRowIds)
      : null;
  const highlightSet =
    Array.isArray(options.highlightRowIds) && options.highlightRowIds.length > 0
      ? new Set(options.highlightRowIds)
      : null;
  const isSelectivePrint = onlyUnprinted || Boolean(reprintSet);

  const layoutMode = options.layoutMode || 'modulo_a3';
  const includeCover =
    options.includeCover !== undefined
      ? Boolean(options.includeCover)
      : isSelectivePrint
        ? false
        : true;
  const daPag = options.daPag !== undefined && options.daPag !== '' ? String(options.daPag) : '';
  const aPag = options.aPag !== undefined && options.aPag !== '' ? String(options.aPag) : '';
  const inferredNumPages =
    options.numPagine !== undefined && options.numPagine !== ''
      ? String(options.numPagine)
      : Number(daPag) >= 1 && Number(aPag) >= Number(daPag)
        ? String(Number(aPag) - Number(daPag) + 1)
        : '100';
  const customNumPages = inferredNumPages !== '100';
  const customVet = Boolean(options.veterinario && !isDefaultHistoricalVeterinario(options.veterinario));
  const startPageNumber = Number(options.startPageNumber) || 1;
  const showPageNumbers = options.showPageNumbers !== undefined ? Boolean(options.showPageNumbers) : true;
  const minTablePages = Math.max(1, Math.min(200, Number(options.minTablePages) || 1));
  const offsetPtX = (Number(options.offsetMmX) || 0) * 2.83464567;
  const offsetPtY = (Number(options.offsetMmY) || 0) * 2.83464567;
  const rawScalePct = Number(options.scalaPercent);
  const scaleFactor = Number.isFinite(rawScalePct) && rawScalePct > 10 ? rawScalePct / 100 : 1;
  const inkColorCmd = options.textColor === 'blue' ? '0.05 0.18 0.52 rg' : '0.07 0.09 0.12 rg';

  // Determine target page dimensions (rispetta eventuale formatoCarta dal profilo stampante)
  let pageW = PAGE_FORMATS.a3.w;
  let pageH = PAGE_FORMATS.a3.h;
  if (
    options.formatoCarta === 'a4' ||
    (options.formatoCarta !== 'a3' && (layoutMode === 'modulo_a4' || layoutMode === 'bozza_originale'))
  ) {
    pageW = PAGE_FORMATS.a4.w;
    pageH = PAGE_FORMATS.a4.h;
  }

  // Build PDF object table (1-based contiguous IDs so xref is 100% dense)
  // Reserved IDs:
  // 1: Catalog
  // 3: Pages
  // 9..26 (except 15): Preserved font/ExtGState objects from original Illustrator PDF
  // 30: /F1 Helvetica (WinAnsiEncoding)
  // 31: /F2 Helvetica-Bold (WinAnsiEncoding)
  // 32: Cover Form XObject (/BgCover)
  // 33: Table Form XObject (/BgTable)
  // 34+: Page & Content stream objects
  const objects = new Map();

  for (const [id, rawBytes] of tpl.preservedObjects.entries()) {
    objects.set(id, rawBytes);
  }

  objects.set(
    30,
    Buffer.from('<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>', 'latin1')
  );
  objects.set(
    31,
    Buffer.from('<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>', 'latin1')
  );

  const isOriginalProof = layoutMode === 'bozza_originale';
  const isDataOnly = layoutMode === 'solo_dati_a3';

  if (!isDataOnly) {
    let coverBuf = isOriginalProof ? tpl.rawCoverCompressed : tpl.cleanCoverCompressed;
    if (includeCover && (customNumPages || customVet)) {
      const baseCoverStr = isOriginalProof ? tpl.rawCoverStream : tpl.cleanCoverStream;
      const customizedStr = customizeCoverVectorStream(baseCoverStr, regKey, {
        strip100Glyphs: customNumPages,
        stripVetBlock: customVet,
      });
      coverBuf = zlib.deflateSync(Buffer.from(customizedStr, 'latin1'));
    }
    const tableBuf = isOriginalProof ? tpl.rawTableCompressed : tpl.cleanTableCompressed;

    const coverFormHeader = Buffer.from(
      `<</Type/XObject/Subtype/Form/BBox[0 0 841.89 595.28]/Resources<</ExtGState<</GS0 9 0 R>>/Font<</T1_0 10 0 R/TT0 11 0 R/TT1 12 0 R/TT2 13 0 R/TT3 14 0 R>>>>/Filter/FlateDecode/Length ${coverBuf.length}>>\nstream\n`,
      'latin1'
    );
    const formFooter = Buffer.from('\nendstream', 'latin1');
    objects.set(32, Buffer.concat([coverFormHeader, coverBuf, formFooter]));

    const tableFormHeader = Buffer.from(
      `<</Type/XObject/Subtype/Form/BBox[0 0 841.89 595.28]/Resources<</ExtGState<</GS0 16 0 R>>/Font<</T1_0 10 0 R/TT0 11 0 R/TT1 12 0 R/F1 30 0 R/F2 31 0 R>>>>/Filter/FlateDecode/Length ${tableBuf.length}>>\nstream\n`,
      'latin1'
    );
    objects.set(33, Buffer.concat([tableFormHeader, tableBuf, formFooter]));
  }

  let nextId = 34;
  const allocObj = (buf) => {
    const id = nextId++;
    objects.set(id, buf);
    return id;
  };

  const pageIds = [];

  const computeTransform = (crop) => {
    if (isOriginalProof) {
      return {
        sx: scaleFactor,
        sy: scaleFactor,
        tx: (pageW / 2) * (1 - scaleFactor) + offsetPtX,
        ty: (pageH / 2) * (1 - scaleFactor) + offsetPtY,
      };
    }
    const baseSx = pageW / crop.w;
    const baseSy = pageH / crop.h;
    if (scaleFactor === 1) {
      return {
        sx: baseSx,
        sy: baseSy,
        tx: -crop.x * baseSx + offsetPtX,
        ty: -crop.y * baseSy + offsetPtY,
      };
    }
    const sx = baseSx * scaleFactor;
    const sy = baseSy * scaleFactor;
    const tx = -crop.x * sx + (pageW / 2) * (1 - scaleFactor) + offsetPtX;
    const ty = -crop.y * sy + (pageH / 2) * (1 - scaleFactor) + offsetPtY;
    return { sx, sy, tx, ty };
  };

  // 1) Optional Cover Page (Frontespizio — 3.1: numeri allineati sulla linea di base senza sovrapporsi ai puntini, N° PAGINE e Veterinario)
  if (includeCover) {
    const { sx, sy, tx, ty } = computeTransform(geom.coverCrop);
    const ops = [];
    ops.push(`q ${sx.toFixed(5)} 0 0 ${sy.toFixed(5)} ${tx.toFixed(4)} ${ty.toFixed(4)} cm`);
    if (!isDataOnly) {
      ops.push('/BgCover Do');
    }
    ops.push(inkColorCmd);

    const drawCoverNumberOnBaseline = (valStr, box) => {
      const fs = 8.4;
      const w = measureHelveticaWidth(valStr, fs, true);
      const x = (box.x1 + box.x2) / 2 - w / 2;
      const yPos = isDataOnly ? box.y + 1.05 : box.y;
      if (!isDataOnly && box.dotMaskY !== undefined) {
        // Copre pulitamente i 2-3 puntini proprio sotto le cifre così il numero poggia sulla linea di base senza sovrapporsi ai puntini
        ops.push(
          `q 1 1 1 rg ${(x - 1.1).toFixed(2)} ${box.dotMaskY.toFixed(2)} ${(w + 2.2).toFixed(2)} ${box.dotMaskH.toFixed(2)} re f Q`
        );
        ops.push(inkColorCmd);
      }
      ops.push(`BT /F2 ${fs} Tf ${x.toFixed(2)} ${yPos.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(valStr)} Tj ET`);
    };

    if (daPag) {
      drawCoverNumberOnBaseline(daPag, geom.coverFields.daPag);
    }
    if (aPag) {
      drawCoverNumberOnBaseline(aPag, geom.coverFields.aPag);
    }
    if (customNumPages && geom.coverFields.numPagine) {
      const box = geom.coverFields.numPagine;
      const fs = 8.8;
      const w = measureHelveticaWidth(inferredNumPages, fs, true);
      const x = (box.x1 + box.x2) / 2 - w / 2;
      ops.push(`BT /F2 ${fs} Tf ${x.toFixed(2)} ${box.y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(inferredNumPages)} Tj ET`);
    }

    let extraCoverFontRefs = '';
    if (customVet && !isDataOnly && geom.coverFields.vetCenter) {
      const f3Id = allocObj(
        Buffer.from('<</Type/Font/Subtype/Type1/BaseFont/Times-Roman/Encoding/WinAnsiEncoding>>', 'latin1')
      );
      const f4Id = allocObj(
        Buffer.from('<</Type/Font/Subtype/Type1/BaseFont/Times-Italic/Encoding/WinAnsiEncoding>>', 'latin1')
      );
      extraCoverFontRefs = `/F3 ${f3Id} 0 R/F4 ${f4Id} 0 R`;

      const vc = geom.coverFields.vetCenter;
      const vet = options.veterinario;
      const linesToDraw = [
        { text: String(vet.qualifica || '').trim(), font: '/F3' },
        { text: String(vet.ente || '').trim(), font: '/F3' },
        { text: String(vet.nome || '').trim(), font: '/F4' },
      ].filter((l) => l.text.length > 0);

      linesToDraw.forEach((lineObj, idx) => {
        // Stima larghezza Times (~0.94 rispetto a Helvetica regolare) per centrare sotto "Il Veterinario Ufficiale"
        const estW = measureHelveticaWidth(lineObj.text, vc.fontSize, false) * 0.94;
        const lx = vc.x - estW / 2;
        const ly = vc.topY - idx * vc.lineStep;
        ops.push(
          `BT ${lineObj.font} ${vc.fontSize.toFixed(2)} Tf ${lx.toFixed(2)} ${ly.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(lineObj.text)} Tj ET`
        );
      });
    }

    ops.push('Q');

    const streamCompressed = zlib.deflateSync(Buffer.from(ops.join('\n'), 'latin1'));
    const contentId = allocObj(
      Buffer.concat([
        Buffer.from(`<</Filter/FlateDecode/Length ${streamCompressed.length}>>\nstream\n`, 'latin1'),
        streamCompressed,
        Buffer.from('\nendstream', 'latin1'),
      ])
    );

    const xObjPart = isDataOnly ? '' : '/XObject<</BgCover 32 0 R>>';
    const pageDict = `<</Type/Page/Parent 3 0 R/MediaBox[0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}]/CropBox[0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}]/Resources<</Font<</F1 30 0 R/F2 31 0 R${extraCoverFontRefs}>>${xObjPart}>>/Contents ${contentId} 0 R>>`;
    pageIds.push(allocObj(Buffer.from(pageDict, 'latin1')));
  }

  // 2) Table Pages (31 rows per page)
  // In modalità selettiva/incrementale (prestampato A3 o ristampa) usa gli slot autoritativi;
  // in modalità modulo completo A3/A4 (rigenerazione totale) mantiene l'ordine dell'array (A2).
  const { sx, sy, tx, ty } = computeTransform(geom.tableCrop);
  let sheetIndicesToEmit = [];
  let selectiveSheetSlots = null; // Map<sheetIndex, Array<row|null>(31)>
  let selectivePrintedSheets = null;

  if (isSelectivePrint) {
    const inv = verifySlotInvariant(rows, { startPageNumber, rowsPerPage: geom.rowsPerPage });
    if (!inv.ok) {
      const c = inv.conflicts[0];
      throw new Error(
        `Invariante slot di stampa violato: Pag. ${c.paginaRegistro}, Riga ${c.rigaFoglio} assegnata a più righe.`
      );
    }
    selectiveSheetSlots = new Map();
    selectivePrintedSheets = new Set();
    let maxSheetIdx = 0;
    for (const entry of inv.layout.byRowId.values()) {
      if (entry.sheetIndex > maxSheetIdx) maxSheetIdx = entry.sheetIndex;
      if (!selectiveSheetSlots.has(entry.sheetIndex)) {
        selectiveSheetSlots.set(entry.sheetIndex, new Array(geom.rowsPerPage).fill(null));
      }
      selectiveSheetSlots.get(entry.sheetIndex)[entry.slotIndex0] = entry.row;
      if (entry.alreadyPrinted) selectivePrintedSheets.add(entry.sheetIndex);
    }
    const sortedSelectiveSheets = [...selectiveSheetSlots.keys()].sort((a, b) => a - b);
    for (const p of sortedSelectiveSheets) {
      const pageRows = selectiveSheetSlots.get(p);
      const hasTarget = pageRows.some((r) => (reprintSet ? reprintSet.has(r?.id) : r && !r.stampata));
      if (hasTarget) sheetIndicesToEmit.push(p);
    }
    if (sheetIndicesToEmit.length === 0) {
      // Nessuna riga nuova da stampare: emette 1 foglio vuoto così il PDF resta formalmente valido
      sheetIndicesToEmit = [maxSheetIdx];
    }
  } else {
    const rawSheetCount = Math.ceil(rows.length / geom.rowsPerPage);
    const totalPages = Math.max(minTablePages, rawSheetCount);
    for (let p = 0; p < totalPages; p++) sheetIndicesToEmit.push(p);
  }

  for (const p of sheetIndicesToEmit) {
    const pageRows = isSelectivePrint
      ? selectiveSheetSlots.get(p) || new Array(geom.rowsPerPage).fill(null)
      : rows.slice(p * geom.rowsPerPage, (p + 1) * geom.rowsPerPage);
    const ops = [];
    ops.push(`q ${sx.toFixed(5)} 0 0 ${sy.toFixed(5)} ${tx.toFixed(4)} ${ty.toFixed(4)} cm`);
    if (!isDataOnly) {
      ops.push('/BgTable Do');
    }
    ops.push(inkColorCmd);

    // Su foglio prestampato già parzialmente compilato evita di ristampare "Pag. X" sopra quello esistente
    const sheetHadPrintedRows =
      isSelectivePrint &&
      isDataOnly &&
      selectivePrintedSheets.has(p) &&
      !(reprintSet && pageRows[0] && reprintSet.has(pageRows[0].id));
    if (showPageNumbers && !sheetHadPrintedRows) {
      const pageNumLabel = `Pag. ${startPageNumber + p}`;
      const fs = 5.6;
      const w = measureHelveticaWidth(pageNumLabel, fs, true);
      const px = geom.pageNumberPos.x - w;
      const py = geom.pageNumberPos.y;
      ops.push(`BT /F2 ${fs} Tf ${px.toFixed(2)} ${py.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(pageNumLabel)} Tj ET`);
    }

    // Sottopunto 3.3: riporta nell'intestazione superiore del documento l'eventuale filtro attivo (mai su prestampato solo_dati_a3)
    if (options.filterHeaderLabel && !isDataOnly) {
      const flbl = String(options.filterHeaderLabel).slice(0, 125);
      const fx = geom.columns[0].x1;
      const fy = geom.tableCrop.y + geom.tableCrop.h - 11.5;
      ops.push(`BT /F2 4.3 Tf ${fx.toFixed(2)} ${fy.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(flbl)} Tj ET`);
    }

    // Compile each row directly above its dotted line (respecting exact slot offset r = 0..30)
    const strokeColorCmd = options.textColor === 'blue' ? '0.05 0.18 0.52 RG' : '0.07 0.09 0.12 RG';
    for (let r = 0; r < pageRows.length; r++) {
      const rowData = pageRows[r];
      if (!rowData) continue;

      if (reprintSet && !reprintSet.has(rowData.id)) continue;
      if (onlyUnprinted && !reprintSet && rowData.stampata) continue;

      const dotY = geom.rowDotsY[r];
      const baselineY = dotY + 1.65; // Sits cleanly right above the dotted writing line
      const isCancelled = rowData.stato === 'ANNULLATA';

      if (highlightSet && highlightSet.has(rowData.id)) {
        const hx1 = geom.columns[0].x1 - 0.8;
        const hx2 = geom.columns[geom.columns.length - 1].x2 + 0.8;
        ops.push(`q 1 0.95 0.68 rg ${hx1.toFixed(2)} ${(dotY - 0.6).toFixed(2)} ${(hx2 - hx1).toFixed(2)} 8.80 re f Q`);
      }

      const effectiveScaleForText = isOriginalProof ? DEFAULT_A3_SCALE[regKey] : sx;

      for (const col of geom.columns) {
        let val = rowData[col.key];
        if (regKey === 'cdm' && col.key === 'note') {
          val = composeCdmNoteForPdf(rowData);
        }
        if (isCancelled && col.key === 'note') {
          const motivo = String(rowData.annullataMotivo || '').trim();
          const origNote = String(val ?? '').trim();
          const annTag = motivo ? `ANNULLATA (${motivo})` : 'ANNULLATA';
          val = origNote ? `${annTag} - ${origNote}` : annTag;
        }
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          drawFittedCellText(ops, val, col, dotY, effectiveScaleForText);
        }
      }

      if (isCancelled) {
        // Riga barrata orizzontalmente sulle colonne dati (lasciando leggibile la colonna Note con "ANNULLATA")
        const xStart = geom.columns[0].x1 + 0.4;
        const lastDataCol = geom.columns[geom.columns.length - 2];
        const xEnd = lastDataCol.x2 - 0.4;
        const strikeY = baselineY + 1.55;
        ops.push(
          `q ${strokeColorCmd} 0.45 w ${xStart.toFixed(2)} ${strikeY.toFixed(2)} m ${xEnd.toFixed(2)} ${strikeY.toFixed(2)} l S Q`
        );
      }
    }

    ops.push('Q');

    const streamCompressed = zlib.deflateSync(Buffer.from(ops.join('\n'), 'latin1'));
    const contentId = allocObj(
      Buffer.concat([
        Buffer.from(`<</Filter/FlateDecode/Length ${streamCompressed.length}>>\nstream\n`, 'latin1'),
        streamCompressed,
        Buffer.from('\nendstream', 'latin1'),
      ])
    );

    const xObjPart = isDataOnly ? '' : '/XObject<</BgTable 33 0 R>>';
    const pageDict = `<</Type/Page/Parent 3 0 R/MediaBox[0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}]/CropBox[0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}]/Resources<</Font<</F1 30 0 R/F2 31 0 R>>${xObjPart}>>/Contents ${contentId} 0 R>>`;
    pageIds.push(allocObj(Buffer.from(pageDict, 'latin1')));
  }

  // Catalog & Pages
  objects.set(1, Buffer.from('<</Type/Catalog/Pages 3 0 R>>', 'latin1'));
  objects.set(
    3,
    Buffer.from(`<</Type/Pages/Count ${pageIds.length}/Kids[${pageIds.map((id) => `${id} 0 R`).join(' ')}]>>`, 'latin1')
  );

  // Fill any unused object slots 1..maxId with `null` so xref table is 100% dense and strictly valid
  const maxId = nextId - 1;
  for (let id = 1; id <= maxId; id++) {
    if (!objects.has(id)) {
      objects.set(id, Buffer.from('null', 'latin1'));
    }
  }

  // Serialize final PDF
  const chunks = [];
  let offset = 0;
  const pushBuf = (b) => {
    chunks.push(b);
    offset += b.length;
  };

  pushBuf(Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1'));

  const offsets = new Array(maxId + 1).fill(0);
  for (let id = 1; id <= maxId; id++) {
    offsets[id] = offset;
    pushBuf(Buffer.from(`${id} 0 obj\n`, 'latin1'));
    pushBuf(objects.get(id));
    pushBuf(Buffer.from('\nendobj\n', 'latin1'));
  }

  const xrefOffset = offset;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxId; id++) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<</Size ${maxId + 1}/Root 1 0 R>>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  pushBuf(Buffer.from(xref, 'latin1'));

  return Buffer.concat(chunks);
}

/**
 * Genera un report PDF A4 orizzontale della Quadratura Partite CDM / Spedizioni CSM.
 */
export function generateQuadraturaPdf(report, filterLabel = '') {
  const pageW = PAGE_FORMATS.a4.w; // 841.89
  const pageH = PAGE_FORMATS.a4.h; // 595.28

  const statoLabels = {
    QUADRATA: 'Esaurita (0 Kg)',
    PARZIALE: 'In giacenza',
    SENZA_SPEDIZIONI: 'In giacenza (no uscite)',
    FERMA_OLTRE_SOGLIA: `Ferma (>= ${report.sogliaGiorni} gg)`,
    NEGATIVA: 'ANOMALIA: Giacenza negativa',
  };

  // Costruisce l'elenco di righe testuali da impaginare
  const items = [];
  for (const p of report.partite || []) {
    const directPart = p.vendutoDirettoGrams > 0 ? `Vend: ${p.vendutoDirettoFormatted} Kg` : '';
    const csmPart = p.speditoCsmGrams > 0 ? `CSM: ${p.speditoCsmFormatted} Kg` : '';
    const scarichiLabel = [directPart, csmPart].filter(Boolean).join(' + ') || '0 Kg';
    items.push({
      kind: 'cdm',
      partita: p.partita || '',
      data: formatDateDisplay(p.data, false),
      specie: p.specie || '',
      uscita: `${p.uscitaNettaFormatted} Kg`,
      spedito: scarichiLabel,
      giacenza: `${p.giacenzaFormatted} Kg`,
      giorni: `${p.giorniTrascorsi} gg`,
      stato: statoLabels[p.statoQuadratura] || p.statoQuadratura,
      alert: p.giacenzaNegativa ? 'danger' : p.giacenzaFermaOltreSoglia ? 'warn' : 'normal',
    });
  }

  for (const info of report.csmSenzaPartitaCdm || []) {
    items.push({
      kind: 'info',
      partita: info.partita || '',
      data: formatDateDisplay(info.data, false),
      specie: info.specie || '',
      quantita: `${info.quantitaKgFormatted} Kg`,
      nota: info.motivoInformativo || 'Informativo',
    });
  }

  const rowsPerPage = 24;
  const totalPages = Math.max(1, Math.ceil(items.length / rowsPerPage));

  const objects = new Map();
  objects.set(1, Buffer.from('<</Type/Catalog/Pages 2 0 R>>', 'latin1'));
  objects.set(3, Buffer.from('<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>', 'latin1'));
  objects.set(4, Buffer.from('<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>', 'latin1'));

  let nextId = 5;
  const alloc = (buf) => {
    const id = nextId++;
    objects.set(id, buf);
    return id;
  };

  const pageIds = [];
  const riep = report.riepilogo || {};

  for (let p = 0; p < totalPages; p++) {
    const slice = items.slice(p * rowsPerPage, (p + 1) * rowsPerPage);
    const ops = [];

    // Intestazione report con bollo ovale testuale UE IT/41 CDM
    ops.push('0.05 0.18 0.30 rg');
    ops.push(`36 ${(pageH - 64).toFixed(2)} ${(pageW - 72).toFixed(2)} 36 re f`);
    ops.push('1 1 1 rg');
    ops.push(`BT /F2 12 Tf 48 ${(pageH - 45).toFixed(2)} Td ${encodeWinAnsiPdfLiteral('C.L.A.M. Soc. Coop. - Report Quadratura Partite CDM / CSM (UE IT/41 CDM)')} Tj ET`);
    const dateHeader = `Data riferimento: ${formatDateDisplay(report.todayYmd, false)} - Soglia giacenza: ${report.sogliaGiorni} gg${filterLabel ? ' - ' + filterLabel : ''} - Pag. ${p + 1}/${totalPages}`;
    ops.push(`BT /F1 8.5 Tf 48 ${(pageH - 58).toFixed(2)} Td ${encodeWinAnsiPdfLiteral(dateHeader)} Tj ET`);

    // Fascia riepilogo
    ops.push('0.94 0.96 0.98 rg');
    ops.push(`36 ${(pageH - 92).toFixed(2)} ${(pageW - 72).toFixed(2)} 22 re f`);
    ops.push('0.08 0.10 0.14 rg');
    const summaryLine =
      `Partite CDM: ${riep.totalePartiteCdm || 0}  |  ` +
      `Uscita CDM: ${formatGramsToIt(riep.totaleUscitaCdmGrams || 0)} Kg  |  ` +
      `Vendita Diretta: ${formatGramsToIt(riep.totaleVendutoDirettoCdmGrams || 0)} Kg  |  ` +
      `Inviato CSM: ${formatGramsToIt(riep.totaleSpeditoCsmCollegatoGrams || 0)} Kg  |  ` +
      `Giacenza: ${formatGramsToIt(riep.totaleGiacenzaResiduaGrams || 0)} Kg  |  ` +
      `Neg.: ${riep.countNegative || 0}`;
    ops.push(`BT /F2 8.2 Tf 44 ${(pageH - 84).toFixed(2)} Td ${encodeWinAnsiPdfLiteral(summaryLine)} Tj ET`);

    // Intestazione colonne tabella
    let y = pageH - 114;
    ops.push('0.85 0.89 0.94 rg');
    ops.push(`36 ${(y - 4).toFixed(2)} ${(pageW - 72).toFixed(2)} 16 re f`);
    ops.push('0.07 0.09 0.12 rg');
    const cols = [
      { x: 42, title: 'Tipo / Partita' },
      { x: 128, title: 'Data' },
      { x: 188, title: 'Specie' },
      { x: 310, title: 'Uscita CDM' },
      { x: 388, title: 'Scarichi (Vend. / CSM)' },
      { x: 540, title: 'Giacenza Residua' },
      { x: 622, title: 'Età' },
      { x: 662, title: 'Stato / Note Quadratura' },
    ];
    for (const c of cols) {
      ops.push(`BT /F2 8 Tf ${c.x} ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(c.title)} Tj ET`);
    }

    y -= 18;
    if (slice.length === 0) {
      ops.push(`BT /F1 9 Tf 42 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('Nessuna partita presente per i criteri selezionati.')} Tj ET`);
    }

    for (const row of slice) {
      if (row.kind === 'cdm') {
        if (row.alert === 'danger') ops.push('0.72 0.10 0.10 rg');
        else if (row.alert === 'warn') ops.push('0.60 0.34 0.02 rg');
        else ops.push('0.08 0.10 0.14 rg');

        ops.push(`BT /F2 8 Tf 42 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`CDM ${row.partita}`)} Tj ET`);
        ops.push(`BT /F1 8 Tf 128 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(row.data)} Tj ET`);
        ops.push(`BT /F1 8 Tf 188 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(row.specie.slice(0, 22))} Tj ET`);
        ops.push(`BT /F1 8 Tf 310 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(row.uscita)} Tj ET`);
        ops.push(`BT /F1 7.6 Tf 388 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(row.spedito)} Tj ET`);
        ops.push(`BT /F2 8 Tf 540 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(row.giacenza)} Tj ET`);
        ops.push(`BT /F1 8 Tf 622 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(row.giorni)} Tj ET`);
        ops.push(`BT /F1 8 Tf 662 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(row.stato)} Tj ET`);
      } else {
        ops.push('0.18 0.34 0.52 rg');
        ops.push(`BT /F2 8 Tf 42 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`[INFO] CSM ${row.partita}`)} Tj ET`);
        ops.push(`BT /F1 8 Tf 128 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(row.data)} Tj ET`);
        ops.push(`BT /F1 8 Tf 188 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(row.specie.slice(0, 22))} Tj ET`);
        ops.push(`BT /F1 8 Tf 310 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('-')} Tj ET`);
        ops.push(`BT /F1 8 Tf 388 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(row.quantita)} Tj ET`);
        ops.push(`BT /F1 8 Tf 540 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('-')} Tj ET`);
        ops.push(`BT /F1 8 Tf 622 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('-')} Tj ET`);
        ops.push(`BT /F1 7.6 Tf 662 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(row.nota.slice(0, 36))} Tj ET`);
      }
      ops.push('0.88 0.91 0.94 RG 0.4 w');
      ops.push(`36 ${(y - 4.5).toFixed(2)} m ${(pageW - 36).toFixed(2)} ${(y - 4.5).toFixed(2)} l S`);
      y -= 16.5;
    }

    const compressed = zlib.deflateSync(Buffer.from(ops.join('\n'), 'latin1'));
    const contentId = alloc(
      Buffer.concat([
        Buffer.from(`<</Filter/FlateDecode/Length ${compressed.length}>>\nstream\n`, 'latin1'),
        compressed,
        Buffer.from('\nendstream', 'latin1'),
      ])
    );
    const pageDict = `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}]/Resources<</Font<</F1 3 0 R/F2 4 0 R>>>>/Contents ${contentId} 0 R>>`;
    pageIds.push(alloc(Buffer.from(pageDict, 'latin1')));
  }

  objects.set(
    2,
    Buffer.from(`<</Type/Pages/Count ${pageIds.length}/Kids[${pageIds.map((id) => `${id} 0 R`).join(' ')}]>>`, 'latin1')
  );

  const maxId = nextId - 1;
  const chunks = [];
  let offset = 0;
  const pushBuf = (b) => {
    chunks.push(b);
    offset += b.length;
  };
  pushBuf(Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1'));
  const offsets = new Array(maxId + 1).fill(0);
  for (let id = 1; id <= maxId; id++) {
    offsets[id] = offset;
    pushBuf(Buffer.from(`${id} 0 obj\n`, 'latin1'));
    pushBuf(objects.get(id) || Buffer.from('null', 'latin1'));
    pushBuf(Buffer.from('\nendobj\n', 'latin1'));
  }
  const xrefOffset = offset;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxId; id++) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<</Size ${maxId + 1}/Root 1 0 R>>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  pushBuf(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}

/**
 * Genera una pagina PDF di calibrazione stampante con griglia millimetrica,
 * crocini quotati agli angoli (20 mm dai bordi) e righelli centrali X/Y in mm (2.2).
 */
export function generateCalibrationPdf({
  formatoCarta = 'a3',
  offsetMmX = 0,
  offsetMmY = 0,
  scalaPercent = 100,
  nomeProfilo = 'Calibrazione Standard',
} = {}) {
  const MM = 2.83464567;
  const isA4 = String(formatoCarta).toLowerCase() === 'a4';
  const pageW = isA4 ? PAGE_FORMATS.a4.w : PAGE_FORMATS.a3.w;
  const pageH = isA4 ? PAGE_FORMATS.a4.h : PAGE_FORMATS.a3.h;
  const widthMm = isA4 ? 297 : 420;
  const heightMm = isA4 ? 210 : 297;

  const scale = Number(scalaPercent) > 10 ? Number(scalaPercent) / 100 : 1;
  const offX = (Number(offsetMmX) || 0) * MM;
  const offY = (Number(offsetMmY) || 0) * MM;
  const tx = (pageW / 2) * (1 - scale) + offX;
  const ty = (pageH / 2) * (1 - scale) + offY;

  const ops = [];
  ops.push(`q ${scale.toFixed(5)} 0 0 ${scale.toFixed(5)} ${tx.toFixed(4)} ${ty.toFixed(4)} cm`);

  // 1) Griglia millimetrica ogni 10 mm
  ops.push('0.86 0.90 0.94 RG 0.3 w');
  for (let xMm = 10; xMm < widthMm; xMm += 10) {
    const x = xMm * MM;
    ops.push(`${x.toFixed(2)} ${(10 * MM).toFixed(2)} m ${x.toFixed(2)} ${((heightMm - 10) * MM).toFixed(2)} l S`);
  }
  for (let yMm = 10; yMm < heightMm; yMm += 10) {
    const y = yMm * MM;
    ops.push(`${(10 * MM).toFixed(2)} ${y.toFixed(2)} m ${((widthMm - 10) * MM).toFixed(2)} ${y.toFixed(2)} l S`);
  }

  // 2) Riquadro di riferimento a esattamente 20,0 mm dai quattro bordi
  const marginMm = 20;
  const rx = marginMm * MM;
  const ry = marginMm * MM;
  const rw = (widthMm - 2 * marginMm) * MM;
  const rh = (heightMm - 2 * marginMm) * MM;
  ops.push('0.10 0.25 0.45 RG 0.8 w');
  ops.push(`${rx.toFixed(2)} ${ry.toFixed(2)} ${rw.toFixed(2)} ${rh.toFixed(2)} re S`);

  // Funzione crocino di mira quotato
  const drawCrosshair = (xMm, yMm, label) => {
    const cx = xMm * MM;
    const cy = yMm * MM;
    const arm = 6 * MM;
    ops.push('0.75 0.08 0.08 RG 0.7 w');
    ops.push(`${(cx - arm).toFixed(2)} ${cy.toFixed(2)} m ${(cx + arm).toFixed(2)} ${cy.toFixed(2)} l S`);
    ops.push(`${cx.toFixed(2)} ${(cy - arm).toFixed(2)} m ${cx.toFixed(2)} ${(cy + arm).toFixed(2)} l S`);
    ops.push('0.08 0.10 0.14 rg');
    const labelW = measureHelveticaWidth(label, 7.5, true);
    const lx = xMm > widthMm / 2 ? cx - labelW - 5 : cx + 4;
    const ly = yMm > heightMm / 2 ? cy - 10 : cy + 4;
    ops.push(`BT /F2 7.5 Tf ${lx.toFixed(2)} ${ly.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(label)} Tj ET`);
  };

  drawCrosshair(20, 20, '20,0 mm SX / 20,0 mm BASSO');
  drawCrosshair(widthMm - 20, 20, `${widthMm - 20},0 mm SX / 20,0 mm BASSO`);
  drawCrosshair(20, heightMm - 20, `20,0 mm SX / ${heightMm - 20},0 mm BASSO`);
  drawCrosshair(widthMm - 20, heightMm - 20, `${widthMm - 20},0 mm / ${heightMm - 20},0 mm`);

  // 3) Assi centrali graduati in mm (-60 .. +60 mm attorno al centro)
  const cxMm = widthMm / 2;
  const cyMm = heightMm / 2;
  const cxPt = cxMm * MM;
  const cyPt = cyMm * MM;

  ops.push('0.05 0.10 0.18 RG 0.7 w');
  ops.push(`${((cxMm - 70) * MM).toFixed(2)} ${cyPt.toFixed(2)} m ${((cxMm + 70) * MM).toFixed(2)} ${cyPt.toFixed(2)} l S`);
  ops.push(`${cxPt.toFixed(2)} ${((cyMm - 60) * MM).toFixed(2)} m ${cxPt.toFixed(2)} ${((cyMm + 60) * MM).toFixed(2)} l S`);

  ops.push('0.05 0.10 0.18 rg');
  for (let dMm = -60; dMm <= 60; dMm += 5) {
    const x = (cxMm + dMm) * MM;
    const tick = (dMm % 10 === 0 ? 3.2 : 1.8) * MM;
    ops.push(`${x.toFixed(2)} ${(cyPt - tick).toFixed(2)} m ${x.toFixed(2)} ${(cyPt + tick).toFixed(2)} l S`);
    if (dMm % 10 === 0 && dMm !== 0) {
      const lbl = dMm > 0 ? `+${dMm}` : `${dMm}`;
      ops.push(`BT /F1 6.5 Tf ${(x - 5).toFixed(2)} ${(cyPt - tick - 8).toFixed(2)} Td ${encodeWinAnsiPdfLiteral(lbl)} Tj ET`);
    }
  }
  for (let dMm = -50; dMm <= 50; dMm += 5) {
    const y = (cyMm + dMm) * MM;
    const tick = (dMm % 10 === 0 ? 3.2 : 1.8) * MM;
    ops.push(`${(cxPt - tick).toFixed(2)} ${y.toFixed(2)} m ${(cxPt + tick).toFixed(2)} ${y.toFixed(2)} l S`);
    if (dMm % 10 === 0 && dMm !== 0) {
      const lbl = dMm > 0 ? `+${dMm} mm` : `${dMm} mm`;
      ops.push(`BT /F1 6.5 Tf ${(cxPt + tick + 3).toFixed(2)} ${(y - 2).toFixed(2)} Td ${encodeWinAnsiPdfLiteral(lbl)} Tj ET`);
    }
  }

  // 4) Riquadro informativo istruzioni in italiano
  const boxX = 32 * MM;
  const boxY = (heightMm - 58) * MM;
  ops.push('1 1 1 rg 0.10 0.25 0.45 RG 0.6 w');
  ops.push(`${boxX.toFixed(2)} ${boxY.toFixed(2)} ${(175 * MM).toFixed(2)} ${(32 * MM).toFixed(2)} re B`);
  ops.push('0.06 0.12 0.22 rg');
  ops.push(`BT /F2 10 Tf ${(boxX + 8).toFixed(2)} ${(boxY + 25 * MM).toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`FOGLIO DI CALIBRAZIONE STAMPANTE (${isA4 ? 'A4 297x210 mm' : 'A3 420x297 mm'}) - UE IT/41 CDM`)} Tj ET`);
  const profLine = `Profilo: ${nomeProfilo}  |  Offset X: ${String(offsetMmX).replace('.', ',')} mm  |  Offset Y: ${String(offsetMmY).replace('.', ',')} mm  |  Scala: ${String(scalaPercent).replace('.', ',')}%`;
  ops.push(`BT /F2 8 Tf ${(boxX + 8).toFixed(2)} ${(boxY + 19 * MM).toFixed(2)} Td ${encodeWinAnsiPdfLiteral(profLine)} Tj ET`);
  ops.push(`BT /F1 7.6 Tf ${(boxX + 8).toFixed(2)} ${(boxY + 13 * MM).toFixed(2)} Td ${encodeWinAnsiPdfLiteral('1. Stampa questo foglio al 100% ("Dimensioni effettive", disattivando "Adatta alla pagina").')} Tj ET`);
  ops.push(`BT /F1 7.6 Tf ${(boxX + 8).toFixed(2)} ${(boxY + 8 * MM).toFixed(2)} Td ${encodeWinAnsiPdfLiteral('2. Misura con un righello la distanza dal bordo sinistro e inferiore ai crocini da 20,0 mm.')} Tj ET`);
  ops.push(`BT /F1 7.6 Tf ${(boxX + 8).toFixed(2)} ${(boxY + 3 * MM).toFixed(2)} Td ${encodeWinAnsiPdfLiteral('3. Se il crocino dista es. 18,5 mm a sinistra, imposta Offset X = +1,5 mm nel profilo stampante.')} Tj ET`);

  ops.push('Q');

  const streamCompressed = zlib.deflateSync(Buffer.from(ops.join('\n'), 'latin1'));
  const objects = new Map();
  objects.set(1, Buffer.from('<</Type/Catalog/Pages 2 0 R>>', 'latin1'));
  objects.set(2, Buffer.from('<</Type/Pages/Count 1/Kids[6 0 R]>>', 'latin1'));
  objects.set(3, Buffer.from('<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>', 'latin1'));
  objects.set(4, Buffer.from('<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>', 'latin1'));
  objects.set(
    5,
    Buffer.concat([
      Buffer.from(`<</Filter/FlateDecode/Length ${streamCompressed.length}>>\nstream\n`, 'latin1'),
      streamCompressed,
      Buffer.from('\nendstream', 'latin1'),
    ])
  );
  objects.set(
    6,
    Buffer.from(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}]/Resources<</Font<</F1 3 0 R/F2 4 0 R>>>>/Contents 5 0 R>>`,
      'latin1'
    )
  );

  const maxId = 6;
  const chunks = [];
  let offset = 0;
  const pushBuf = (b) => {
    chunks.push(b);
    offset += b.length;
  };
  pushBuf(Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1'));
  const offsets = new Array(maxId + 1).fill(0);
  for (let id = 1; id <= maxId; id++) {
    offsets[id] = offset;
    pushBuf(Buffer.from(`${id} 0 obj\n`, 'latin1'));
    pushBuf(objects.get(id));
    pushBuf(Buffer.from('\nendobj\n', 'latin1'));
  }
  const xrefOffset = offset;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxId; id++) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<</Size ${maxId + 1}/Root 1 0 R>>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  pushBuf(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}

/**
 * Sottopunto 3.4: Genera un report PDF A4 orizzontale multipagina con Riepiloghi (Specie, Mensile/Annuale, Destinatari, Fornitori/Zone) e grafico vettoriale.
 */
export function generateStatsPdf(stats, filterLabel = '') {
  const pageW = PAGE_FORMATS.a4.w;
  const pageH = PAGE_FORMATS.a4.h;

  const excl = stats.escluseAnnullate || { totale: 0, cdm: 0, csm: 0 };
  const tot = stats.totali || {};

  const drawHeader = (ops, pageTitle) => {
    ops.push('0.05 0.18 0.30 rg');
    ops.push(`36 ${(pageH - 64).toFixed(2)} ${(pageW - 72).toFixed(2)} 38 re f`);
    ops.push('1 1 1 rg');
    ops.push(
      `BT /F2 11.5 Tf 48 ${(pageH - 44).toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`C.L.A.M. Soc. Coop. - ${pageTitle} (UE IT/41 CDM)`)} Tj ET`
    );
    const subTitle =
      `${filterLabel ? filterLabel + '  |  ' : ''}` +
      `Righe annullate escluse dai totali: ${excl.totale} (CDM: ${excl.cdm}, CSM: ${excl.csm})`;
    ops.push(`BT /F1 8.0 Tf 48 ${(pageH - 57).toFixed(2)} Td ${encodeWinAnsiPdfLiteral(subTitle.slice(0, 130))} Tj ET`);
  };

  // --- PAGINA 1: Totali, Riepilogo per Specie e Grafico vettoriale ---
  const ops1 = [];
  drawHeader(ops1, 'Riepiloghi e Statistiche Molluschi - Pag. 1/2');

  ops1.push('0.94 0.96 0.98 rg');
  ops1.push(`36 ${(pageH - 92).toFixed(2)} ${(pageW - 72).toFixed(2)} 22 re f`);
  ops1.push('0.08 0.10 0.14 rg');
  const totLine =
    `CDM Ricevuti: ${formatGramsToIt(tot.ricevutiCdmGrams || 0)} Kg  |  ` +
    `Cali CDM: ${formatGramsToIt(tot.caliCdmGrams || 0)} Kg (${tot.percCaloCdm || '0%'})  |  ` +
    `Uscita CDM: ${formatGramsToIt(tot.uscitaCdmGrams || 0)} Kg  |  ` +
    `CSM Confez./Spedito: ${formatGramsToIt(tot.confezionatoCsmGrams || 0)} Kg (Calo CSM: ${tot.percCaloCsm || '0%'})`;
  ops1.push(`BT /F2 8 Tf 44 ${(pageH - 84).toFixed(2)} Td ${encodeWinAnsiPdfLiteral(totLine)} Tj ET`);

  let y = pageH - 112;
  ops1.push('0.85 0.89 0.94 rg');
  ops1.push(`36 ${(y - 4).toFixed(2)} ${(pageW - 72).toFixed(2)} 15 re f`);
  ops1.push('0.07 0.09 0.12 rg');
  const cols = [
    { x: 42, t: 'Specie' },
    { x: 180, t: 'Ricevuti CDM' },
    { x: 265, t: 'Cali CDM (%)' },
    { x: 365, t: 'Uscita CDM' },
    { x: 455, t: 'Ingresso CSM' },
    { x: 545, t: 'Cali CSM (%)' },
    { x: 645, t: 'Spedito CSM' },
  ];
  for (const c of cols) {
    ops1.push(`BT /F2 8 Tf ${c.x} ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(c.t)} Tj ET`);
  }
  y -= 16;

  const allSpecie = stats.perSpecie || [];
  const hasMoreSpecie = allSpecie.length > 14;
  const spRows = hasMoreSpecie ? allSpecie.slice(0, 13) : allSpecie.slice(0, 14);
  if (spRows.length === 0) {
    ops1.push(`BT /F1 8.5 Tf 42 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('Nessun dato attivo nel periodo selezionato.')} Tj ET`);
    y -= 16;
  }
  for (const s of spRows) {
    ops1.push('0.08 0.10 0.14 rg');
    ops1.push(`BT /F2 7.8 Tf 42 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(s.specie.slice(0, 26))} Tj ET`);
    ops1.push(`BT /F1 7.8 Tf 180 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(formatGramsToIt(s.ricevutiCdmGrams) + ' Kg')} Tj ET`);
    ops1.push(`BT /F1 7.8 Tf 265 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`${formatGramsToIt(s.caliCdmGrams)} Kg (${s.percCaloCdm})`)} Tj ET`);
    ops1.push(`BT /F2 7.8 Tf 365 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(formatGramsToIt(s.uscitaCdmGrams) + ' Kg')} Tj ET`);
    ops1.push(`BT /F1 7.8 Tf 455 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(formatGramsToIt(s.ingressoCsmGrams) + ' Kg')} Tj ET`);
    ops1.push(`BT /F1 7.8 Tf 545 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`${formatGramsToIt(s.caliCsmGrams)} Kg (${s.percCaloCsm})`)} Tj ET`);
    ops1.push(`BT /F2 7.8 Tf 645 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(formatGramsToIt(s.confezionatoCsmGrams) + ' Kg')} Tj ET`);
    y -= 14;
  }
  if (hasMoreSpecie) {
    const restSpecie = allSpecie.slice(13);
    const restRicCdm = restSpecie.reduce((a, x) => a + (x.ricevutiCdmGrams || 0), 0);
    const restCaliCdm = restSpecie.reduce((a, x) => a + (x.caliCdmGrams || 0), 0);
    const restUscCdm = restSpecie.reduce((a, x) => a + (x.uscitaCdmGrams || 0), 0);
    const restIngCsm = restSpecie.reduce((a, x) => a + (x.ingressoCsmGrams || 0), 0);
    const restCaliCsm = restSpecie.reduce((a, x) => a + (x.caliCsmGrams || 0), 0);
    const restConfCsm = restSpecie.reduce((a, x) => a + (x.confezionatoCsmGrams || 0), 0);
    const percCdmRest = restRicCdm > 0 ? `${((restCaliCdm / restRicCdm) * 100).toFixed(1).replace('.', ',')}%` : '0%';
    const percCsmRest = restIngCsm > 0 ? `${((restCaliCsm / restIngCsm) * 100).toFixed(1).replace('.', ',')}%` : '0%';
    const refTotGrams = restUscCdm > 0 ? restUscCdm : restConfCsm > 0 ? restConfCsm : restRicCdm;
    const sumLabel = `… e altre ${restSpecie.length} voci (totale ${formatGramsToIt(refTotGrams)} Kg)`;
    ops1.push('0.22 0.28 0.36 rg');
    ops1.push(`BT /F2 6.8 Tf 42 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(sumLabel)} Tj ET`);
    ops1.push(`BT /F1 7.6 Tf 180 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(formatGramsToIt(restRicCdm) + ' Kg')} Tj ET`);
    ops1.push(`BT /F1 7.6 Tf 265 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`${formatGramsToIt(restCaliCdm)} Kg (${percCdmRest})`)} Tj ET`);
    ops1.push(`BT /F2 7.6 Tf 365 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(formatGramsToIt(restUscCdm) + ' Kg')} Tj ET`);
    ops1.push(`BT /F1 7.6 Tf 455 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(formatGramsToIt(restIngCsm) + ' Kg')} Tj ET`);
    ops1.push(`BT /F1 7.6 Tf 545 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`${formatGramsToIt(restCaliCsm)} Kg (${percCsmRest})`)} Tj ET`);
    ops1.push(`BT /F2 7.6 Tf 645 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(formatGramsToIt(restConfCsm) + ' Kg')} Tj ET`);
    y -= 14;
  }

  y -= 10;
  if (y > 85 && spRows.length > 0) {
    ops1.push('0.07 0.09 0.12 rg');
    ops1.push(`BT /F2 8.5 Tf 42 ${y.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('Grafico Quantita per Specie (Blu: Uscita CDM / Verde: Spedito CSM)')} Tj ET`);
    y -= 14;
    const maxG = Math.max(1000, ...spRows.map((x) => Math.max(x.uscitaCdmGrams, x.confezionatoCsmGrams)));
    for (const s of spRows.slice(0, 7)) {
      if (y < 42) break;
      const w1 = Math.max(2, (s.uscitaCdmGrams / maxG) * 280);
      const w2 = Math.max(2, (s.confezionatoCsmGrams / maxG) * 280);
      ops1.push('0.08 0.10 0.14 rg');
      ops1.push(`BT /F1 7.2 Tf 42 ${(y + 2).toFixed(2)} Td ${encodeWinAnsiPdfLiteral(s.specie.slice(0, 20))} Tj ET`);
      ops1.push('0.02 0.52 0.78 rg');
      ops1.push(`155 ${(y + 5).toFixed(2)} ${w1.toFixed(2)} 4.5 re f`);
      ops1.push('0.06 0.46 0.43 rg');
      ops1.push(`155 ${(y - 1).toFixed(2)} ${w2.toFixed(2)} 4.5 re f`);
      y -= 14;
    }
  }

  // --- PAGINA 2: Riepilogo Mensile/Annuale, Destinatari e Fornitori/Zone ---
  const ops2 = [];
  drawHeader(ops2, 'Riepilogo Mensile/Annuale, Destinatari e Zone - Pag. 2/2');

  let y2 = pageH - 86;
  ops2.push('0.85 0.89 0.94 rg');
  ops2.push(`36 ${(y2 - 4).toFixed(2)} ${(pageW - 72).toFixed(2)} 15 re f`);
  ops2.push('0.07 0.09 0.12 rg');
  ops2.push(`BT /F2 8 Tf 42 ${y2.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('Riepilogo Mensile e Annuale (Kg attivi)')} Tj ET`);
  ops2.push(`BT /F2 7.5 Tf 240 ${y2.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('Ricevuti CDM')} Tj ET`);
  ops2.push(`BT /F2 7.5 Tf 340 ${y2.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('Cali CDM (%)')} Tj ET`);
  ops2.push(`BT /F2 7.5 Tf 450 ${y2.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('Uscita CDM')} Tj ET`);
  ops2.push(`BT /F2 7.5 Tf 550 ${y2.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('Cali CSM (%)')} Tj ET`);
  ops2.push(`BT /F2 7.5 Tf 660 ${y2.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('Spedito CSM')} Tj ET`);
  y2 -= 15;

  const periodItems = [
    ...(stats.annuale || []).map((a) => ({ ...a, label: `Anno ${a.periodo}` })),
    ...(stats.mensile || []).slice(0, 8).map((m) => ({ ...m, label: `Mese ${m.periodo}` })),
  ];
  for (const p of periodItems) {
    if (y2 < 310) break;
    ops2.push('0.08 0.10 0.14 rg');
    ops2.push(`BT /F2 7.6 Tf 42 ${y2.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(p.label)} Tj ET`);
    ops2.push(`BT /F1 7.6 Tf 240 ${y2.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(formatGramsToIt(p.ricevutiCdmGrams) + ' Kg')} Tj ET`);
    ops2.push(`BT /F1 7.6 Tf 340 ${y2.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`${formatGramsToIt(p.caliCdmGrams)} (${p.percCaloCdm})`)} Tj ET`);
    ops2.push(`BT /F2 7.6 Tf 450 ${y2.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(formatGramsToIt(p.uscitaCdmGrams) + ' Kg')} Tj ET`);
    ops2.push(`BT /F1 7.6 Tf 550 ${y2.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`${formatGramsToIt(p.caliCsmGrams)} (${p.percCaloCsm})`)} Tj ET`);
    ops2.push(`BT /F2 7.6 Tf 660 ${y2.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(formatGramsToIt(p.confezionatoCsmGrams) + ' Kg')} Tj ET`);
    y2 -= 13;
  }

  // Due colonne affiancate in basso: Destinatari CSM (SX) e Fornitori/Zone CDM (DX)
  const splitY = Math.min(y2 - 12, 290);
  ops2.push('0.85 0.89 0.94 rg');
  ops2.push(`36 ${(splitY - 4).toFixed(2)} 375 15 re f`);
  ops2.push(`425 ${(splitY - 4).toFixed(2)} 380 15 re f`);
  ops2.push('0.07 0.09 0.12 rg');
  ops2.push(`BT /F2 8 Tf 42 ${splitY.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('Riepilogo per Destinatario (Vendite CDM & CSM)')} Tj ET`);
  ops2.push(`BT /F2 7.5 Tf 315 ${splitY.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('Vend./Sped. Kg (N.)')} Tj ET`);
  ops2.push(`BT /F2 8 Tf 431 ${splitY.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('Riepilogo per Fornitore / Zona (CDM)')} Tj ET`);
  ops2.push(`BT /F2 7.5 Tf 705 ${splitY.toFixed(2)} Td ${encodeWinAnsiPdfLiteral('Ricevuti / Uscita')} Tj ET`);

  const clipText = (s, maxLen) => {
    const str = String(s || '');
    return str.length > maxLen ? `${str.slice(0, maxLen - 1).trimEnd()}...` : str;
  };

  const allDest = stats.perDestinatario || [];
  const hasMoreDest = allDest.length > 14;
  const visibleDest = hasMoreDest ? allDest.slice(0, 13) : allDest.slice(0, 14);
  let yd = splitY - 15;
  for (const d of visibleDest) {
    if (yd < 38) break;
    ops2.push('0.08 0.10 0.14 rg');
    ops2.push(`BT /F1 7.3 Tf 42 ${yd.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(clipText(d.destinatario, 44))} Tj ET`);
    ops2.push(
      `BT /F2 7.3 Tf 315 ${yd.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`${formatGramsToIt(d.confezionatoGrams)} Kg (${d.spedizioniCount})`)} Tj ET`
    );
    yd -= 13;
  }
  if (hasMoreDest && yd >= 25) {
    const restDest = allDest.slice(13);
    const restDestGrams = restDest.reduce((a, x) => a + (x.confezionatoGrams || 0), 0);
    const restDestCount = restDest.reduce((a, x) => a + (x.spedizioniCount || 0), 0);
    const destSumLabel = `… e altre ${restDest.length} voci (totale ${formatGramsToIt(restDestGrams)} Kg)`;
    ops2.push('0.22 0.28 0.36 rg');
    ops2.push(`BT /F2 7.2 Tf 42 ${yd.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(destSumLabel)} Tj ET`);
    ops2.push(
      `BT /F2 7.2 Tf 315 ${yd.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`${formatGramsToIt(restDestGrams)} Kg (${restDestCount})`)} Tj ET`
    );
    yd -= 13;
  }

  const allZone = stats.perZona || [];
  const hasMoreZone = allZone.length > 14;
  const visibleZone = hasMoreZone ? allZone.slice(0, 13) : allZone.slice(0, 14);
  let yz = splitY - 15;
  for (const z of visibleZone) {
    if (yz < 38) break;
    const zLbl = [z.zona, z.fornitore ? `(${z.fornitore})` : '', z.classe ? `[Cl.${z.classe}]` : ''].filter(Boolean).join(' ');
    ops2.push('0.08 0.10 0.14 rg');
    ops2.push(`BT /F1 7.3 Tf 431 ${yz.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(clipText(zLbl, 45))} Tj ET`);
    ops2.push(
      `BT /F2 7.3 Tf 700 ${yz.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`${formatGramsToIt(z.ricevutiGrams)} / ${formatGramsToIt(z.uscitaGrams)}`)} Tj ET`
    );
    yz -= 13;
  }
  if (hasMoreZone && yz >= 25) {
    const restZone = allZone.slice(13);
    const restZoneRic = restZone.reduce((a, x) => a + (x.ricevutiGrams || 0), 0);
    const restZoneUsc = restZone.reduce((a, x) => a + (x.uscitaGrams || 0), 0);
    const refZoneTot = restZoneUsc > 0 ? restZoneUsc : restZoneRic;
    const zoneSumLabel = `… e altre ${restZone.length} voci (totale ${formatGramsToIt(refZoneTot)} Kg)`;
    ops2.push('0.22 0.28 0.36 rg');
    ops2.push(`BT /F2 7.2 Tf 431 ${yz.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(zoneSumLabel)} Tj ET`);
    ops2.push(
      `BT /F2 7.2 Tf 700 ${yz.toFixed(2)} Td ${encodeWinAnsiPdfLiteral(`${formatGramsToIt(restZoneRic)} / ${formatGramsToIt(restZoneUsc)}`)} Tj ET`
    );
    yz -= 13;
  }

  const s1 = zlib.deflateSync(Buffer.from(ops1.join('\n'), 'latin1'));
  const s2 = zlib.deflateSync(Buffer.from(ops2.join('\n'), 'latin1'));
  const objects = new Map();
  objects.set(1, Buffer.from('<</Type/Catalog/Pages 2 0 R>>', 'latin1'));
  objects.set(2, Buffer.from('<</Type/Pages/Count 2/Kids[6 0 R 8 0 R]>>', 'latin1'));
  objects.set(3, Buffer.from('<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>', 'latin1'));
  objects.set(4, Buffer.from('<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>', 'latin1'));
  objects.set(
    5,
    Buffer.concat([Buffer.from(`<</Filter/FlateDecode/Length ${s1.length}>>\nstream\n`, 'latin1'), s1, Buffer.from('\nendstream', 'latin1')])
  );
  objects.set(
    6,
    Buffer.from(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}]/Resources<</Font<</F1 3 0 R/F2 4 0 R>>>>/Contents 5 0 R>>`,
      'latin1'
    )
  );
  objects.set(
    7,
    Buffer.concat([Buffer.from(`<</Filter/FlateDecode/Length ${s2.length}>>\nstream\n`, 'latin1'), s2, Buffer.from('\nendstream', 'latin1')])
  );
  objects.set(
    8,
    Buffer.from(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}]/Resources<</Font<</F1 3 0 R/F2 4 0 R>>>>/Contents 7 0 R>>`,
      'latin1'
    )
  );

  const maxId = 8;
  const chunks = [];
  let offset = 0;
  const pushBuf = (b) => {
    chunks.push(b);
    offset += b.length;
  };
  pushBuf(Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1'));
  const offsets = new Array(maxId + 1).fill(0);
  for (let id = 1; id <= maxId; id++) {
    offsets[id] = offset;
    pushBuf(Buffer.from(`${id} 0 obj\n`, 'latin1'));
    pushBuf(objects.get(id));
    pushBuf(Buffer.from('\nendobj\n', 'latin1'));
  }
  const xrefOffset = offset;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxId; id++) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<</Size ${maxId + 1}/Root 1 0 R>>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  pushBuf(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}
