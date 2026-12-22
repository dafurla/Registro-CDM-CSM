import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { startServer } from '../src/server.mjs';
import { createInitialData, loadStoreWithMeta, saveStore } from '../src/store.mjs';
import { migrateStateObject } from '../src/migrate.mjs';
import {
  composeCdmNoteForPdf,
  suggestNextPartitaForYear,
  layoutCellTextForPdf,
  CELL_SPECS,
  DEFAULT_A3_SCALE,
} from '../src/validation.mjs';
import { generateRegisterPdf } from '../src/pdfEngine.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-fase2-test-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

function inflateStreams(pdfBuf) {
  const latin = pdfBuf.toString('latin1');
  const objRe = /(?:^|\r|\n)(\d+)\s+0\s+obj\r?\n([\s\S]*?)\r?\nendobj/g;
  const out = [];
  let m;
  while ((m = objRe.exec(latin)) !== null) {
    const body = m[2];
    const lenMatch = /\/Filter\/FlateDecode\/Length\s+(\d+)>>\r?\nstream\r?\n/.exec(body);
    if (!lenMatch) continue;
    const len = Number(lenMatch[1]);
    const headerStr = `${m[1]} 0 obj\n`;
    const bodyStart = m.index + m[0].indexOf(`${m[1]} 0 obj`) + headerStr.length;
    const streamIdx = latin.indexOf('stream\n', bodyStart);
    if (streamIdx === -1) continue;
    out.push(zlib.inflateSync(pdfBuf.subarray(streamIdx + 7, streamIdx + 7 + len)).toString('latin1'));
  }
  return out.join('\n');
}

test('2.3 Campi strutturati di tracciabilità CDM confluiscono in Note PDF senza alterare righe esistenti', () => {
  // Riga storica senza campi strutturati -> nota invariata al 100%
  const legacyRow = { note: 'Laguna di Chioggia - Zona B' };
  assert.equal(composeCdmNoteForPdf(legacyRow), 'Laguna di Chioggia - Zona B');

  // Riga nuova con campi strutturati + nota libera
  const traceRow = {
    zonaProduzione: 'Sacca Scardovari',
    classeSanitaria: 'B',
    dataOraInizioDep: '2026-11-29T18:00',
    dataOraFineDep: '2026-11-30T12:00',
    temperaturaAcqua: '14.5',
    note: 'Lotto OK',
  };
  const composed = composeCdmNoteForPdf(traceRow);
  assert.equal(composed, 'Sacca Scardovari Cl.B 29/11 18:00-30/11 12:00 14,5°C - Lotto OK');

  const pdfBuf = generateRegisterPdf({
    type: 'cdm',
    rows: [
      {
        id: 't1',
        partita: '010/26',
        data: '2026-11-30',
        specie: 'Cozze',
        quantitaIngresso: '500',
        caliMorie: '10',
        quantitaUscita: '490',
        ...traceRow,
      },
    ],
    options: { includeCover: false, layoutMode: 'modulo_a3' },
  });
  const text = inflateStreams(pdfBuf);
  assert.match(text, /Sacca Scardovari/);
  assert.match(text, /14,5\\260C/); // ° in ottale WinAnsi \260
});

test('2.4 Anagrafiche: aggiunta, disattivazione e divieto eliminazione (409) per voci già usate', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [
      {
        id: 'r1',
        partita: '001/26',
        data: '2026-11-30',
        ddrIngressoSigla: 'VE',
        specie: 'Vongole Veraci',
        quantitaIngresso: '100',
        caliMorie: '0',
        quantitaUscita: '100',
        stato: 'ATTIVA',
      },
    ];
    await saveStore(state, tmpDir);

    const { server, port } = await startServer({
      startPort: 14730,
      maxPort: 14740,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      const stRes = await fetch(`http://127.0.0.1:${port}/api/state`);
      const stBody = await stRes.json();
      const usedSpecie = stBody.catalogs.specie.find((s) => s.nome === 'Vongole Veraci');
      assert.ok(usedSpecie);

      // Tentativo di eliminare "Vongole Veraci" (usata in r1) -> deve rispondere 409!
      const delUsed = await fetch(`http://127.0.0.1:${port}/api/catalogs/specie/${usedSpecie.id}`, {
        method: 'DELETE',
        headers: { 'X-Operatore': 'Mario Rossi' },
      });
      assert.equal(delUsed.status, 409);

      // Disattivazione consentita -> 200 e rimossa dall'elenco attivo `specie`
      const deactRes = await fetch(`http://127.0.0.1:${port}/api/catalogs/specie/${usedSpecie.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({ attivo: false }),
      });
      assert.equal(deactRes.status, 200);
      const deactBody = await deactRes.json();
      assert.equal(deactBody.state.specie.includes('Vongole Veraci'), false);

      // Aggiunta di un nuovo destinatario con indirizzo e successiva eliminazione (mai usato -> 200)
      const addDest = await fetch(`http://127.0.0.1:${port}/api/catalogs/destinatari`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({ nome: 'Pescheria Test', indirizzo: 'Via Roma 10' }),
      });
      assert.equal(addDest.status, 201);
      const addedDest = (await addDest.json()).item;

      const delUnused = await fetch(`http://127.0.0.1:${port}/api/catalogs/destinatari/${addedDest.id}`, {
        method: 'DELETE',
        headers: { 'X-Operatore': 'Mario Rossi' },
      });
      assert.equal(delUnused.status, 200);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2.5 Numerazione CSM con anno (S-001/26), migrazione S-001 -> S-001/26, azzeramento 1° gennaio e tenuta cella', () => {
  const demo = createInitialData();
  demo.csmRows = [
    { id: 'm-1', partita: 'S-001', data: '2026-11-30', specie: 'Vongole Veraci', quantitaIngresso: '1165', caliMorie: '15', pesoConfezionato: '1150' },
    { id: 'm-2', partita: 'S-002', data: '2026-11-30', specie: 'Ostriche', quantitaIngresso: '300', caliMorie: '4', pesoConfezionato: '296' },
    { id: 'm-3', partita: 'S-003', data: '2026-11-30', specie: 'Cannelli', quantitaIngresso: '180', caliMorie: '5', pesoConfezionato: '175' },
    { id: 'm-4', partita: 'S-004', data: '2026-11-30', specie: 'Tartufi', quantitaIngresso: '95', caliMorie: '2', pesoConfezionato: '93' },
  ];

  const migrated = migrateStateObject(demo);
  assert.deepEqual(
    migrated.csmRows.map((r) => r.partita),
    ['S-001/26', 'S-002/26', 'S-003/26', 'S-004/26']
  );

  // Progressivo successivo nel 2026 -> S-005/26; al 1° gennaio 2027 -> S-001/27!
  assert.equal(suggestNextPartitaForYear('csm', migrated.csmRows, '2026-12-15'), 'S-005/26');
  assert.equal(suggestNextPartitaForYear('csm', migrated.csmRows, '2027-01-01'), 'S-001/27');

  // Verifica che "S-001/26" entri comodamente su 1 riga a corpo pieno nella cella "Partita n°" del CSM
  const fit = layoutCellTextForPdf('S-001/26', CELL_SPECS.csm.partita, DEFAULT_A3_SCALE.csm);
  assert.equal(fit.twoLines, false);
  assert.equal(fit.shrunk, false);
  assert.equal(fit.truncated, false);
});

test('2.6 Testo nelle celle PDF: a capo su 2 righe, minimo 7 pt, troncamento "…" e avviso API pre-stampa', async () => {
  // "Filiale di Vicenza c/o Mercato Ortofrutticolo" e "Vongole Veraci" nel CSM vanno su 2 righe >= 7pt!
  const simVicenza = layoutCellTextForPdf(
    'Filiale di Vicenza c/o Mercato Ortofrutticolo',
    CELL_SPECS.csm.destinatario,
    DEFAULT_A3_SCALE.csm
  );
  assert.equal(simVicenza.twoLines, true);
  assert.equal(simVicenza.truncated, false);
  assert.ok(simVicenza.effectivePt >= 7.0, `Atteso >= 7pt, ottenuto ${simVicenza.effectivePt}pt`);

  const simVongole = layoutCellTextForPdf(
    'Vongole Veraci',
    CELL_SPECS.csm.specie,
    DEFAULT_A3_SCALE.csm
  );
  assert.equal(simVongole.twoLines, true);
  assert.equal(simVongole.truncated, false);
  assert.ok(simVongole.effectivePt >= 7.0);

  // Testo lunghissimo -> non scende mai sotto 7 pt, ma tronca con "…" e genera avviso prima della stampa
  const hugeNote =
    'Testo estremamente lungo inserito nelle note per verificare che il font non scenda mai sotto i sette punti tipografici ma venga troncato con puntini di sospensione finali';
  const simHuge = layoutCellTextForPdf(hugeNote, CELL_SPECS.cdm.note, DEFAULT_A3_SCALE.cdm);
  assert.equal(simHuge.truncated, true);
  assert.ok(simHuge.effectivePt >= 6.99);
  assert.ok(simHuge.lines[simHuge.lines.length - 1].endsWith('…'));

  // Verifica endpoint /api/pdf-warnings/cdm
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [
      {
        id: 'w1',
        partita: '001/26',
        data: '2026-11-30',
        specie: 'Cozze',
        quantitaIngresso: '100',
        caliMorie: '0',
        quantitaUscita: '100',
        note: hugeNote,
        stato: 'ATTIVA',
      },
    ];
    await saveStore(state, tmpDir);
    const { server, port } = await startServer({ startPort: 14745, maxPort: 14755, dataDir: tmpDir, quiet: true });
    try {
      const warnRes = await fetch(`http://127.0.0.1:${port}/api/pdf-warnings/cdm`);
      const warnBody = await warnRes.json();
      assert.equal(warnBody.ok, true);
      assert.equal(warnBody.warnings.length, 1);
      assert.equal(warnBody.warnings[0].partita, '001/26');
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2.7 Esportazione CSV per Excel: BOM UTF-8, separatore ;, virgola decimale, date gg/mm/aaaa, filtro periodo e colonna Stato', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [
      {
        id: 'c1',
        partita: '001/26',
        data: '2026-11-10',
        specie: 'Fasolari',
        quantitaIngresso: '450,5',
        quantitaIngressoGrams: 450_500,
        caliMorie: '12,5',
        caliMorieGrams: 12_500,
        quantitaUscita: '438',
        quantitaUscitaGrams: 438_000,
        stato: 'ANNULLATA',
        annullataMotivo: 'Test storno',
      },
      {
        id: 'c2',
        partita: '002/26',
        data: '2026-11-30',
        specie: 'Cozze',
        quantitaIngresso: '1.200',
        quantitaIngressoGrams: 1_200_000,
        caliMorie: '0',
        caliMorieGrams: 0,
        quantitaUscita: '1.200',
        quantitaUscitaGrams: 1_200_000,
        stato: 'ATTIVA',
      },
    ];
    await saveStore(state, tmpDir);

    const { server, port } = await startServer({ startPort: 14760, maxPort: 14770, dataDir: tmpDir, quiet: true });
    try {
      // Esporta tutto il mese di novembre: include sia ATTIVA che ANNULLATA con date gg/mm/aaaa e virgola decimale
      const allRes = await fetch(`http://127.0.0.1:${port}/api/export-csv/cdm?from=2026-11-01&to=2026-11-30`);
      const buf = Buffer.from(await allRes.arrayBuffer());
      assert.equal(buf[0], 0xef);
      assert.equal(buf[1], 0xbb);
      assert.equal(buf[2], 0xbf);

      const csv = buf.toString('utf8');
      const lines = csv.trim().split('\r\n');
      assert.equal(lines.length, 4); // dicitura filtro + header colonne + 2 righe
      assert.match(lines[0], /Filtri applicati/);
      assert.match(lines[1], /;Stato;/);
      assert.match(lines[2], /10\/11\/2026/);
      assert.match(lines[2], /;450,5;/);
      assert.match(lines[2], /;12,5;/);
      assert.match(lines[2], /;ANNULLATA;/);
      assert.match(lines[3], /30\/11\/2026/);
      assert.match(lines[3], /;ATTIVA;/);

      // Filtro periodo ristretto al 20-30 novembre -> dicitura filtro + header + 002/26
      const filtRes = await fetch(`http://127.0.0.1:${port}/api/export-csv/cdm?from=2026-11-20&to=2026-11-30`);
      const filtLines = (await filtRes.text()).trim().split('\r\n');
      assert.equal(filtLines.length, 3);
      assert.match(filtLines[0], /Filtri applicati/);
      assert.match(filtLines[2], /002\/26/);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
