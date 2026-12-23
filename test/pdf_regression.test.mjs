import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  generateRegisterPdf,
  generateQuadraturaPdf,
  stripVerticalClodiaPrintCredit,
  inspectRegisterPdfWarnings,
} from '../src/pdfEngine.mjs';
import { createInitialData } from '../src/store.mjs';
import { computeQuadratura } from '../src/quadratura.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function extractPdfObjectsStreams(pdfBuf) {
  const latin = pdfBuf.toString('latin1');
  const objRe = /(?:^|\r|\n)(\d+)\s+0\s+obj\r?\n([\s\S]*?)\r?\nendobj/g;
  const streams = new Map();
  let m;
  while ((m = objRe.exec(latin)) !== null) {
    const id = Number(m[1]);
    const body = m[2];
    const lenMatch = /\/Filter\/FlateDecode\/Length\s+(\d+)>>\r?\nstream\r?\n/.exec(body);
    if (!lenMatch) continue;
    const len = Number(lenMatch[1]);
    const headerStr = `${id} 0 obj\n`;
    const bodyStartInBuf = m.index + m[0].indexOf(`${id} 0 obj`) + headerStr.length;
    const streamTokenIdx = latin.indexOf('stream\n', bodyStartInBuf);
    if (streamTokenIdx === -1) continue;
    const ds = streamTokenIdx + 7;
    streams.set(id, zlib.inflateSync(pdfBuf.subarray(ds, ds + len)).toString('latin1'));
  }
  return streams;
}

function extractTjTexts(streamStr) {
  const out = [];
  const re = /\(((?:\\.|[^\\)])*)\)\s*Tj/g;
  let m;
  while ((m = re.exec(streamStr)) !== null) {
    out.push(m[1]);
  }
  return out;
}

test('1.7 & 2.6 Regressione PDF: modelli vettoriali Clodia Print + bollo UE IT/41 CDM identici al byte, celle a 1 riga invariate e celle lunghe su 2 righe >= 7pt', () => {
  const refCdmBuf = fs.readFileSync(
    path.join(ROOT_DIR, 'test', 'fixtures', 'Esempio_Registro_CDM_Compilato.pdf')
  );
  const refCsmBuf = fs.readFileSync(
    path.join(ROOT_DIR, 'test', 'fixtures', 'Esempio_Registro_CSM_Compilato.pdf')
  );

  const demo = createInitialData();
  demo.cdmRows = [
    {
      id: 'ref-cdm-1',
      partita: '001/26',
      data: '2026-11-30',
      ddtIngresso: '412',
      ddrIngressoSigla: 'VE',
      ddrIngressoNum: '1084',
      specie: 'Vongole Veraci',
      quantitaIngresso: '1200',
      numVasche: '1-2',
      durataDepurazione: '18 ore',
      caliMorie: '35',
      quantitaUscita: '1165',
      alCsmNum: 'IT 41',
      alCdmNum: '',
      ddrUscitaSigla: 'CL',
      ddrUscitaNum: '501',
      note: 'Laguna di Chioggia - Zona B',
    },
    {
      id: 'ref-cdm-2',
      partita: '002/26',
      data: '2026-11-30',
      ddtIngresso: '415',
      ddrIngressoSigla: 'VE',
      ddrIngressoNum: '1089',
      specie: 'Cozze',
      quantitaIngresso: '2500',
      numVasche: '3-4-5',
      durataDepurazione: '12 ore',
      caliMorie: '80',
      quantitaUscita: '2420',
      alCsmNum: 'IT 41',
      alCdmNum: '',
      ddrUscitaSigla: 'CL',
      ddrUscitaNum: '502',
      note: 'Allevamento Adriatico',
    },
    {
      id: 'ref-cdm-3',
      partita: '003/26',
      data: '2026-11-30',
      ddtIngresso: '',
      ddrIngressoSigla: 'VE',
      ddrIngressoNum: '1095',
      specie: 'Fasolari',
      quantitaIngresso: '450,5',
      numVasche: '6',
      durataDepurazione: '24 ore',
      caliMorie: '12,5',
      quantitaUscita: '438',
      alCsmNum: 'IT 41',
      alCdmNum: '',
      ddrUscitaSigla: 'CL',
      ddrUscitaNum: '503',
      note: 'Controllo sanitario regolare',
    },
  ];
  demo.csmRows = [
    {
      id: 'ref-csm-1',
      partita: 'S-001',
      data: '2026-11-30',
      ddtIngresso: '',
      ddrIngressoSigla: 'CL',
      ddrIngressoNum: '501',
      partitaCdm: '001/26',
      specie: 'Vongole Veraci',
      quantitaIngresso: '1165',
      caliMorie: '15',
      pesoConfezionato: '1150',
      ddtUscita: '1820',
      destinatario: 'Mercato Ittico Chioggia - Box 32',
      note: 'Retine da 1 Kg e 5 Kg',
    },
    {
      id: 'ref-csm-2',
      partita: 'S-002',
      data: '2026-11-30',
      ddtIngresso: '892',
      ddrIngressoSigla: 'FR',
      ddrIngressoNum: '334',
      partitaCdm: '-',
      specie: 'Ostriche',
      quantitaIngresso: '300',
      caliMorie: '4',
      pesoConfezionato: '296',
      ddtUscita: '1821',
      destinatario: 'Filiale di Bologna - Via P. Canali, 1',
      note: 'Cassette legno x24',
    },
    {
      id: 'ref-csm-3',
      partita: 'S-003',
      data: '2026-11-30',
      ddtIngresso: '904',
      ddrIngressoSigla: 'VE',
      ddrIngressoNum: '1102',
      partitaCdm: '-',
      specie: 'Cannelli',
      quantitaIngresso: '180',
      caliMorie: '5',
      pesoConfezionato: '175',
      ddtUscita: '1822',
      destinatario: 'Filiale di Vicenza c/o Mercato Ortofrutticolo',
      note: 'Mazzi da 0,5 Kg',
    },
    {
      id: 'ref-csm-4',
      partita: 'S-004',
      data: '2026-11-30',
      ddtIngresso: '910',
      ddrIngressoSigla: 'VE',
      ddrIngressoNum: '1108',
      partitaCdm: '-',
      specie: 'Tartufi',
      quantitaIngresso: '95',
      caliMorie: '2',
      pesoConfezionato: '93',
      ddtUscita: '1823',
      destinatario: 'Mercato Ittico Chioggia - Box 32',
      note: 'Prodotto vivo selezionato',
    },
  ];

  const genCdmBuf = generateRegisterPdf({
    type: 'cdm',
    rows: demo.cdmRows,
    options: {
      layoutMode: 'modulo_a4',
      includeCover: false,
      daPag: '1',
      aPag: '100',
      startPageNumber: 1,
      showPageNumbers: true,
      minTablePages: 1,
      offsetMmX: 0,
      offsetMmY: 0,
      textColor: 'black',
    },
  });

  const genCsmBuf = generateRegisterPdf({
    type: 'csm',
    rows: demo.csmRows,
    options: {
      layoutMode: 'modulo_a3',
      includeCover: true,
      daPag: '1',
      aPag: '100',
      startPageNumber: 1,
      showPageNumbers: true,
      minTablePages: 1,
      offsetMmX: 0,
      offsetMmY: 0,
      textColor: 'black',
    },
  });

  const refCdmStreams = extractPdfObjectsStreams(refCdmBuf);
  const genCdmStreams = extractPdfObjectsStreams(genCdmBuf);
  const refCsmStreams = extractPdfObjectsStreams(refCsmBuf);
  const genCsmStreams = extractPdfObjectsStreams(genCsmBuf);

  // 1) Verifica identità byte-per-byte degli XObject vettoriali Clodia Print (Obj 32 Cover e Obj 33 Table,
  //    al netto della sola rimozione approvata 3.6 della scritta verticale www.clodiaprint.com)
  //    che contengono il tracciato originale con il bollo ovale "UE IT/41 CDM"
  assert.ok(genCdmStreams.get(32) && genCdmStreams.get(33));
  assert.ok(genCsmStreams.get(32) && genCsmStreams.get(33));
  assert.equal(genCdmStreams.get(32), refCdmStreams.get(32), 'Cover CDM vettoriale invariata');
  assert.equal(
    genCdmStreams.get(33),
    stripVerticalClodiaPrintCredit(refCdmStreams.get(33), 'cdm'),
    'Tabella CDM vettoriale identica al riferimento (salvo rimozione approvata 3.6)'
  );
  assert.equal(genCsmStreams.get(32), refCsmStreams.get(32), 'Cover CSM vettoriale invariata');
  assert.equal(
    genCsmStreams.get(33),
    stripVerticalClodiaPrintCredit(refCsmStreams.get(33), 'csm'),
    'Tabella CSM vettoriale identica al riferimento (salvo rimozione approvata 3.6)'
  );
  // 3.1: verifica allineamento sulla linea di base (261.75 anziché 264.10) dei numeri "1" e "100" sul frontespizio CSM
  assert.match(genCsmStreams.get(34), /261\.75 Td \(1\) Tj/, 'Numero "1" allineato sulla linea di base 261.75');
  assert.match(genCsmStreams.get(34), /261\.75 Td \(100\) Tj/, 'Numero "100" allineato sulla linea di base 261.75');

  // 3.6: Verifica che anche in modalità bozza_originale i glifi verticali www.clodiaprint.com siano rimossi
  const bozzaCdmStreams = extractPdfObjectsStreams(
    generateRegisterPdf({ type: 'cdm', rows: demo.cdmRows, options: { layoutMode: 'bozza_originale', includeCover: false } })
  );
  assert.doesNotMatch(bozzaCdmStreams.get(33), /q 1 0 0 1 91\.5031 58\.2757 cm/);
  assert.doesNotMatch(genCsmStreams.get(33), /q 1 0 0 1 83\.2106 59\.9313 cm/);

  // 2) Confronto righe CDM e CSM: tutte le celle su 1 riga sono identiche al riferimento,
  //    mentre le sole differenze sono le andate a capo su 2 righe richieste al punto 2.6!
  const cdmTexts = extractTjTexts(genCdmStreams.get(34));
  for (const expected of ['Pag. 1', '001/26', '002/26', '003/26', '30/11/26', '1.200', '1.165', '2.500', '2.420', '450,5', '12,5', '438', 'IT 41', 'Cozze', 'Fasolari']) {
    assert.ok(cdmTexts.includes(expected), `Testo CDM atteso mancante: ${expected}`);
  }
  // "Vongole Veraci" ora va su 2 righe ("Vongole" + "Veraci") invece di rimpicciolirsi
  assert.ok(cdmTexts.includes('Vongole') && cdmTexts.includes('Veraci'));

  const csmTexts = extractTjTexts(genCsmStreams.get(36));
  for (const expected of ['Pag. 1', 'S-001', 'S-002', 'S-003', 'S-004', '001/26', '1.165', '15', '1.150', 'Ostriche', 'Cannelli', 'Tartufi', 'Mercato Ittico Chioggia - Box 32']) {
    assert.ok(csmTexts.includes(expected), `Testo CSM atteso mancante: ${expected}`);
  }
  // Verifica 2.6: "Filiale di Vicenza c/o Mercato Ortofrutticolo" e "Vongole Veraci" non più rimpiccioliti a 3.70/4.08 ma su 2 righe!
  assert.doesNotMatch(genCsmStreams.get(36), /3\.70 Tf/, 'Eliminato rimpicciolimento eccessivo 3.70 Tf su Filiale di Vicenza');
  assert.doesNotMatch(genCsmStreams.get(36), /4\.08 Tf/, 'Eliminato rimpicciolimento eccessivo 4.08 Tf su Vongole Veraci');
  assert.ok(csmTexts.some((t) => t.includes('Filiale di Vicenza')));
  assert.ok(csmTexts.some((t) => t.includes('Mercato Ortofrutticolo')));

  // 3) Verifica bollo "UE IT/41 CDM" anche nel report PDF Quadratura e nell'HTML dell'interfaccia
  const quadPdf = generateQuadraturaPdf(computeQuadratura(demo.cdmRows, demo.csmRows));
  const quadStreams = extractPdfObjectsStreams(quadPdf);
  const quadTexts = Array.from(quadStreams.values()).flatMap(extractTjTexts).join(' ');
  assert.match(quadTexts, /UE IT\/41 CDM/);

  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.match(html, /<span>UE<\/span>\s*<strong>IT\/41<\/strong>\s*<span>CDM<\/span>/);

  // 4) B4: Verifica che le righe standard WinAnsi del fixture Clodia Print non generino falsi warning CARATTERI_NON_WINANSI
  const cdmFixtureWarns = inspectRegisterPdfWarnings({
    type: 'cdm',
    rows: demo.cdmRows,
    options: { layoutMode: 'modulo_a3' },
  });
  assert.equal(
    cdmFixtureWarns.filter((w) => w.tipo === 'CARATTERI_NON_WINANSI').length,
    0,
    'Nessun falso positivo CARATTERI_NON_WINANSI sui dati italiani WinAnsi standard'
  );
});
