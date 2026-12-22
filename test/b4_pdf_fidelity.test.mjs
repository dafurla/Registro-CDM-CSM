import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  generateRegisterPdf,
  generateStatsPdf,
  inspectRegisterPdfWarnings,
} from '../src/pdfEngine.mjs';
import { computeStatistics } from '../src/stats.mjs';

function extractInflatedPdfText(pdfBuffer) {
  const raw = pdfBuffer.toString('latin1');
  const streamRegex = /<<[\s\S]*?\/Filter\/FlateDecode[\s\S]*?>>\r?\nstream\r?\n([\s\S]*?)\r?\nendstream/g;
  const chunks = [];
  let m;
  while ((m = streamRegex.exec(raw)) !== null) {
    try {
      const inflated = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
      chunks.push(inflated);
    } catch {
      // ignora stream non testuali
    }
  }
  return chunks.join('\n');
}

function decodePdfLiteralStrings(contentStream) {
  const out = [];
  const re = /\((?:\\.|[^\\()])*\)\s*Tj/g;
  let m;
  while ((m = re.exec(contentStream)) !== null) {
    const inner = m[0].replace(/\)\s*Tj$/, '').slice(1);
    const decoded = inner
      .replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
      .replace(/\\\(/g, '(')
      .replace(/\\\)/g, ')')
      .replace(/\\\\/g, '\\');
    out.push(decoded);
  }
  return out;
}

test('B4 Fedeltà PDF: traslitterazione + warning per caratteri fuori WinAnsi, warning celle troncate con "…" e riga riepilogativa oltre 14 voci in PDF Statistiche', () => {
  // 1) Caratteri non-WinAnsi: es. polacco/slavo "Kościelski Łukasz" (traslitterabile -> "Koscielski Lukasz")
  //    e simbolo non rappresentabile né traslitterabile "Ω" / emoji "🦪" -> segnalato in caratteriPersi
  const csmRows = [
    {
      id: 'csm-b4-1',
      partita: 'S-001/26',
      data: '2026-06-10',
      partitaCdm: '001/26',
      specie: 'Vongole Veraci',
      quantitaIngresso: '120',
      caliMorie: '0',
      pesoConfezionato: '120',
      ddtUscita: '901',
      destinatario: 'Kościelski Łukasz Ω',
      note: 'Testo lunghissimo per forzare il troncamento con puntini sulla seconda riga oltre il limite fisico della colonna Note sul modulo prestampato Clodia Print ufficiale',
    },
  ];

  const warnings = inspectRegisterPdfWarnings({
    type: 'csm',
    rows: csmRows,
    options: { layoutMode: 'modulo_a3' },
  });

  // Deve esserci un warning CARATTERI_NON_WINANSI per destinatario (con partita, colonna, traslitterati e caratteriPersi)
  const winAnsiWarn = warnings.find(
    (w) => w.tipo === 'CARATTERI_NON_WINANSI' && w.key === 'destinatario'
  );
  assert.ok(winAnsiWarn, 'inspectRegisterPdfWarnings deve segnalare i caratteri fuori WinAnsi');
  assert.equal(winAnsiWarn.partita, 'S-001/26');
  assert.ok(winAnsiWarn.colonna, 'Colonna indicata nel warning');
  assert.ok(
    Array.isArray(winAnsiWarn.caratteriPersi) && winAnsiWarn.caratteriPersi.includes('Ω'),
    `caratteriPersi deve includere Ω: ${JSON.stringify(winAnsiWarn)}`
  );
  assert.ok(
    Array.isArray(winAnsiWarn.caratteriTraslitterati) &&
      winAnsiWarn.caratteriTraslitterati.some((t) => t.originale === 'ś' && t.sostituto === 's') &&
      winAnsiWarn.caratteriTraslitterati.some((t) => t.originale === 'Ł' && t.sostituto === 'L'),
    `caratteriTraslitterati deve tracciare ś->s e Ł->L: ${JSON.stringify(winAnsiWarn)}`
  );

  // Deve esserci anche il warning CELLA_TRONCATA per la cella note troncata con "…"
  const truncWarn = warnings.find((w) => w.tipo === 'CELLA_TRONCATA' && w.key === 'note');
  assert.ok(truncWarn, 'inspectRegisterPdfWarnings deve marcare con tipo CELLA_TRONCATA le celle troncate con "…"');
  assert.equal(truncWarn.partita, 'S-001/26');
  assert.ok(truncWarn.stampato.includes('…'), `Il testo stampato troncato deve contenere "…": ${truncWarn.stampato}`);

  // Nel PDF generato, "Kościelski Łukasz" deve comparire traslitterato ("Koscielski" / "Lukasz"), non mutilato ("Kocielski ukasz")
  const regPdf = generateRegisterPdf({
    type: 'csm',
    rows: csmRows,
    options: { layoutMode: 'modulo_a3', includeCover: false },
  });
  const regLiterals = decodePdfLiteralStrings(extractInflatedPdfText(regPdf)).join(' ');
  assert.ok(
    regLiterals.includes('Koscielski') && regLiterals.includes('Lukasz'),
    `Il PDF deve contenere la traslitterazione Koscielski Lukasz, trovato: ${regLiterals}`
  );

  // 2) PDF Statistiche con > 14 specie, > 14 destinatari e > 14 zone:
  //    non deve troncare in silenzio, ma aggiungere la riga "… e altre N voci (totale X Kg)" con quadratura esatta dei pesi!
  const manyCdm = [];
  const manyCsm = [];
  for (let i = 1; i <= 18; i++) {
    const code = `${String(i).padStart(3, '0')}/26`;
    // 100 Kg ingresso, 0 cali -> 100 Kg uscita per ciascuna delle 18 voci (totale 1.800 Kg)
    manyCdm.push({
      id: `cdm-s-${i}`,
      stato: 'ATTIVA',
      partita: code,
      data: '2026-06-10',
      specie: `Specie Test ${String(i).padStart(2, '0')}`,
      zonaProduzione: `Zona Laguna ${String(i).padStart(2, '0')}`,
      fornitore: `Fornitore ${String(i).padStart(2, '0')}`,
      quantitaIngresso: '100',
      quantitaIngressoGrams: 100000,
      caliMorie: '0',
      caliMorieGrams: 0,
      quantitaUscita: '100',
      quantitaUscitaGrams: 100000,
    });
    manyCsm.push({
      id: `csm-s-${i}`,
      stato: 'ATTIVA',
      partita: `S-${code}`,
      data: '2026-06-10',
      partitaCdm: code,
      specie: `Specie Test ${String(i).padStart(2, '0')}`,
      destinatario: `Cliente Ittico ${String(i).padStart(2, '0')}`,
      quantitaIngresso: '100',
      quantitaIngressoGrams: 100000,
      caliMorie: '0',
      caliMorieGrams: 0,
      pesoConfezionato: '100',
      pesoConfezionatoGrams: 100000,
    });
  }

  const stats = computeStatistics(manyCdm, manyCsm);
  assert.equal(stats.perSpecie.length, 18);
  assert.equal(stats.perDestinatario.length, 18);
  assert.equal(stats.perZona.length, 18);

  const statsPdf = generateStatsPdf(stats, { filterLabel: 'Test 18 voci' });
  const statsTexts = decodePdfLiteralStrings(extractInflatedPdfText(statsPdf));
  const joinedStats = statsTexts.join('\n');

  // 13 voci mostrate + 1 riga riepilogativa delle restanti 5 voci (5 * 100 Kg = 500 Kg) per Specie, Destinatari e Zone!
  // Nota: in WinAnsi "…" è il byte ottale \205 (0x85)
  const summaryMatches = statsTexts.filter((t) => /e altre 5 voci \(totale 500 Kg\)/i.test(t));
  assert.equal(
    summaryMatches.length,
    3,
    `Attese 3 righe riepilogative "… e altre 5 voci (totale 500 Kg)" (Specie, Destinatari, Zone), trovate ${summaryMatches.length}:\n${joinedStats}`
  );
});
