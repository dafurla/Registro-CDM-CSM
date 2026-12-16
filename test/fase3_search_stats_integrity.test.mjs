import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { startServer } from '../src/server.mjs';
import { loadStoreWithMeta, saveStore } from '../src/store.mjs';
import { appendAuditEvent, readAuditEvents } from '../src/audit.mjs';
import {
  normalizeFold,
  findFoldHighlightRanges,
  filterRegisterRows,
  describeActiveFiltersIt,
} from '../src/search.mjs';
import { computeStatistics, generateStatsSvg } from '../src/stats.mjs';
import { computeQuadratura } from '../src/quadratura.mjs';
import { runIntegrityCheck } from '../src/integrity.mjs';
import { generateRegisterPdf } from '../src/pdfEngine.mjs';
import { saveForzaturaUnlockPasswordSync } from '../src/forzatura.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-fase3-test-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

function inflateAllPdfStreams(pdfBuf) {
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

test('3.6 Rimozione scritta verticale www.clodiaprint.com da bozza_originale, modulo_a3 e modulo_a4 (CDM e CSM)', () => {
  for (const type of ['cdm', 'csm']) {
    for (const layoutMode of ['bozza_originale', 'modulo_a3', 'modulo_a4', 'solo_dati_a3']) {
      const pdfBuf = generateRegisterPdf({
        type,
        rows: [],
        options: { layoutMode, includeCover: true },
      });
      const streamsText = inflateAllPdfStreams(pdfBuf);
      // Verifica che nessun blocco glifo né rettangolo puntino del credito verticale sia rimasto nel margine esterno x in [80..87.5/94], y in [55..115]
      assert.doesNotMatch(streamsText, /q 1 0 0 1 91\.5031 58\.2757 cm/);
      assert.doesNotMatch(streamsText, /q 1 0 0 1 83\.2106 59\.9313 cm/);
      assert.doesNotMatch(streamsText, /84\.228\d*\s+74\.03\d*\s+[\d.-]+\s+[\d.-]+\s+re/);
    }
  }
});

test('3.3 Ricerca insensibile a maiuscole/accenti, evidenziazione e filtri combinabili', () => {
  assert.equal(normalizeFold('Città di Chioggia — È fresco'), 'citta di chioggia — e fresco');
  const ranges = findFoldHighlightRanges('Mercato Città di Chioggia', ['CITTA', 'chioggia']);
  assert.deepEqual(ranges, [
    [8, 13],
    [17, 25],
  ]);

  const sampleCsm = [
    {
      id: '1',
      partita: 'S-001/26',
      partitaCdm: '001/26',
      data: '2026-11-10',
      ddrIngressoSigla: 'CL',
      ddrIngressoNum: '504',
      ddtUscita: '1820',
      specie: 'Vongole Veraci',
      destinatario: 'Pescheria Città Vecchia - Bologna',
      stato: 'ATTIVA',
      stampata: true,
    },
    {
      id: '2',
      partita: 'S-002/26',
      partitaCdm: '002/26',
      data: '2026-11-25',
      ddrIngressoSigla: 'VE',
      ddrIngressoNum: '910',
      ddtUscita: '1899',
      specie: 'Cozze',
      destinatario: 'Filiale di Vicenza',
      stato: 'ANNULLATA',
      stampata: false,
    },
  ];

  // Ricerca senza accenti e in minuscolo + filtri combinati
  const res1 = filterRegisterRows(sampleCsm, {
    partita: '001/26',
    docSigla: 'cl',
    docNum: '1820',
    destinatario: 'citta vecchia',
    stato: 'ATTIVA',
    stampata: 'si',
    q: 'BOLOGNA',
  });
  assert.equal(res1.length, 1);
  assert.equal(res1[0].id, '1');

  const res2 = filterRegisterRows(sampleCsm, { stato: 'ANNULLATA', stampata: 'no' });
  assert.equal(res2.length, 1);
  assert.equal(res2[0].id, '2');

  const label = describeActiveFiltersIt({
    from: '2026-11-01',
    to: '2026-11-30',
    specie: 'Vongole Veraci',
    stampata: 'no',
  });
  assert.match(label, /Filtri applicati/);
  assert.match(label, /01\/11\/2026/);
  assert.match(label, /Vongole Veraci/);
  assert.match(label, /Stampata: No/);
});

test('3.3 Prestazioni su 50.000 righe: scansione fluida con indice normalizzato in memoria', () => {
  const speciePool = ['Vongole Veraci', 'Cozze', 'Ostriche Concave', 'Fasolari', 'Cannelli', 'Tartufi di Mare'];
  const destPool = [
    'Mercato Ittico Chioggia - Box 32',
    'Filiale di Vicenza c/o Mercato Ortofrutticolo',
    'Filiale di Bologna - CAAB',
    'Pescheria Città del Mare - Padova',
  ];

  const dataset = new Array(50_000);
  for (let i = 0; i < 50_000; i++) {
    const num = String((i % 9999) + 1).padStart(4, '0');
    const day = String((i % 28) + 1).padStart(2, '0');
    const month = String((i % 12) + 1).padStart(2, '0');
    dataset[i] = {
      id: `row-${i}`,
      partita: `S-${num}/26`,
      partitaCdm: `${num}/26`,
      data: `2026-${month}-${day}`,
      ddrIngressoSigla: i % 2 === 0 ? 'CL' : 'VE',
      ddrIngressoNum: String(1000 + (i % 500)),
      ddtUscita: String(5000 + i),
      specie: speciePool[i % speciePool.length],
      quantitaIngresso: '120',
      quantitaIngressoGrams: 120_000,
      caliMorie: '0',
      caliMorieGrams: 0,
      pesoConfezionato: '120',
      pesoConfezionatoGrams: 120_000,
      destinatario: destPool[Math.floor(i / 6) % destPool.length],
      note: i === 42_123 ? 'Consegna speciale qualità superiore' : 'Lotto standard',
      stato: i % 20 === 0 ? 'ANNULLATA' : 'ATTIVA',
      stampata: i < 40_000,
    };
  }

  // Primo passaggio (costruzione lazy indice WeakMap su 50.000 righe)
  const t0 = performance.now();
  const hitWarmup = filterRegisterRows(dataset, { q: 'qualita superiore' });
  const warmupMs = performance.now() - t0;
  assert.equal(hitWarmup.length, 1);
  assert.equal(hitWarmup[0].id, 'row-42123');

  // Ricerca combinata su 50.000 righe indicizzate (deve completarsi in poche decine di ms, ben sotto 120 ms)
  const t1 = performance.now();
  const comboHits = filterRegisterRows(dataset, {
    from: '2026-03-01',
    to: '2026-10-31',
    specie: 'Vongole Veraci',
    destinatario: 'citta del mare',
    stato: 'ATTIVA',
    stampata: 'no',
  });
  const queryMs = performance.now() - t1;

  assert.ok(comboHits.length > 0);
  assert.ok(
    queryMs < 120,
    `La ricerca combinata su 50.000 righe deve essere fluida (< 120 ms), misurato: ${queryMs.toFixed(2)} ms (warmup: ${warmupMs.toFixed(1)} ms)`
  );
});

test('3.3 Coerenza filtri tra API, CSV e PDF (con dicitura filtro in intestazione) + Storia di una Partita da Audit Log', async () => {
  const tmpDir = makeTempDir();
  try {
    const { server, port } = await startServer({
      startPort: 14810,
      maxPort: 14820,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      // 1) Crea una partita CDM 010/26, trasferiscila parzialmente in CSM e poi stornane un secondo scarico
      const addCdm = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Marco' },
        body: JSON.stringify({
          partita: '010/26',
          data: '2026-11-20',
          ddrIngressoSigla: 'VE',
          ddrIngressoNum: '777',
          specie: 'Ostriche',
          quantitaIngresso: '500',
          caliMorie: '20',
          alCsmNum: 'IT 41',
          ddrUscitaSigla: 'CL',
          ddrUscitaNum: '888',
          zonaProduzione: 'Sacca Scardovari',
          classeSanitaria: 'B',
        }),
      });
      assert.equal(addCdm.status, 201);
      const cdmRow = (await addCdm.json()).row;

      const addCsm = await fetch(`http://127.0.0.1:${port}/api/rows/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Elena' },
        body: JSON.stringify({
          partita: 'S-010/26',
          data: '2026-11-21',
          partitaCdm: '010/26',
          specie: 'Ostriche',
          quantitaIngresso: '300',
          caliMorie: '5',
          ddtUscita: '9001',
          destinatario: 'Pescheria Città Alta',
        }),
      });
      assert.equal(addCsm.status, 201);

      // 2) Export CSV filtrato per specie=Ostriche -> deve contenere solo 010/26 e la dicitura del filtro in riga 1
      const csvRes = await fetch(`http://127.0.0.1:${port}/api/export-csv/cdm?specie=Ostriche&stampata=no`);
      const csvText = await csvRes.text();
      const csvLines = csvText.trim().split('\r\n');
      assert.match(csvLines[0], /Filtri applicati.*Specie: ""?Ostriche""?.*Stampata: No/);
      assert.equal(csvLines.length, 3); // riga filtro + header + 1 riga Ostriche
      assert.match(csvLines[2], /010\/26/);

      // 3) PDF filtrato per destinatario senza accenti ("citta alta") -> riporta dicitura filtro nell'intestazione del PDF!
      const pdfRes = await fetch(`http://127.0.0.1:${port}/api/pdf/csm?destinatario=citta%20alta&includeCover=false`);
      assert.equal(pdfRes.status, 200);
      const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
      const pdfStreams = inflateAllPdfStreams(pdfBuf);
      assert.match(pdfStreams, /Filtri applicati/);
      assert.match(pdfStreams, /Destinatario: "citta alta"/);
      assert.match(pdfStreams, /S-010\/26/);

      // 4) Vista "Storia di una partita" (/api/partita-history?partita=010/26)
      const histRes = await fetch(`http://127.0.0.1:${port}/api/partita-history?partita=010/26`);
      assert.equal(histRes.status, 200);
      const histOut = await histRes.json();
      assert.equal(histOut.ok, true);
      assert.equal(histOut.history.found, true);
      assert.equal(histOut.history.cdmRows[0].id, cdmRow.id);
      assert.equal(histOut.history.csmShipments.length, 1);
      // Uscita CDM 480 Kg - Spedito CSM 300 Kg = Giacenza residua 180 Kg (180.000 g)
      assert.equal(histOut.history.giacenza.giacenzaGrams, 180_000);
      assert.ok(histOut.history.timeline.length >= 2);
      assert.ok(histOut.history.timeline.some((e) => e.azione === 'CREAZIONE_RIGA' && e.utente === 'Marco'));
      assert.ok(histOut.history.timeline.some((e) => e.azione === 'CREAZIONE_RIGA' && e.utente === 'Elena'));
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3.4 Riepiloghi e Statistiche: esclusione annullate, SVG/PDF/CSV e coincidenza esatta al grammo con la Quadratura', async () => {
  const cdmRows = [
    {
      id: 'cdm-1',
      partita: '001/26',
      data: '2026-10-15',
      specie: 'Vongole Veraci',
      quantitaIngresso: '1.000',
      quantitaIngressoGrams: 1_000_000,
      caliMorie: '50',
      caliMorieGrams: 50_000,
      quantitaUscita: '950',
      quantitaUscitaGrams: 950_000,
      zonaProduzione: 'Laguna di Chioggia',
      classeSanitaria: 'B',
      stato: 'ATTIVA',
    },
    {
      id: 'cdm-2',
      partita: '002/26',
      data: '2026-11-05',
      specie: 'Cozze',
      quantitaIngresso: '600,5',
      quantitaIngressoGrams: 600_500,
      caliMorie: '20,5',
      caliMorieGrams: 20_500,
      quantitaUscita: '580',
      quantitaUscitaGrams: 580_000,
      zonaProduzione: 'Sacca Scardovari',
      classeSanitaria: 'A',
      stato: 'ATTIVA',
    },
    {
      id: 'cdm-ann',
      partita: '003/26',
      data: '2026-11-10',
      specie: 'Vongole Veraci',
      quantitaIngresso: '999',
      quantitaIngressoGrams: 999_000,
      caliMorie: '0',
      caliMorieGrams: 0,
      quantitaUscita: '999',
      quantitaUscitaGrams: 999_000,
      stato: 'ANNULLATA',
      annullataMotivo: 'Errore bolla',
    },
  ];

  const csmRows = [
    {
      id: 'csm-1',
      partita: 'S-001/26',
      partitaCdm: '001/26',
      data: '2026-10-16',
      specie: 'Vongole Veraci',
      quantitaIngresso: '600',
      quantitaIngressoGrams: 600_000,
      caliMorie: '12',
      caliMorieGrams: 12_000,
      pesoConfezionato: '588',
      pesoConfezionatoGrams: 588_000,
      destinatario: 'Filiale di Vicenza',
      stato: 'ATTIVA',
    },
    {
      id: 'csm-direct',
      partita: 'S-002/26',
      partitaCdm: '-',
      data: '2026-11-06',
      specie: 'Ostriche',
      quantitaIngresso: '200',
      quantitaIngressoGrams: 200_000,
      caliMorie: '0',
      caliMorieGrams: 0,
      pesoConfezionato: '200',
      pesoConfezionatoGrams: 200_000,
      destinatario: 'Mercato Chioggia',
      stato: 'ATTIVA',
    },
    {
      id: 'csm-ann',
      partita: 'S-003/26',
      partitaCdm: '002/26',
      data: '2026-11-07',
      specie: 'Cozze',
      quantitaIngresso: '580',
      quantitaIngressoGrams: 580_000,
      caliMorie: '0',
      caliMorieGrams: 0,
      pesoConfezionato: '580',
      pesoConfezionatoGrams: 580_000,
      destinatario: 'Cliente Test',
      stato: 'ANNULLATA',
      annullataMotivo: 'Ordine annullato',
    },
  ];

  const stats = computeStatistics(cdmRows, csmRows);
  const quad = computeQuadratura(cdmRows, csmRows);

  // 1) Verifica esclusione righe annullate e conteggio esatto
  assert.deepEqual(stats.escluseAnnullate, { cdm: 1, csm: 1, totale: 2 });

  // 2) Verifica coincidenza esatta al grammo con i totali della Quadratura!
  assert.equal(stats.totali.coincideConQuadratura, true);
  assert.equal(stats.totali.uscitaCdmGrams, quad.riepilogo.totaleUscitaCdmGrams);
  assert.equal(stats.totali.speditoCsmCollegatoGrams, quad.riepilogo.totaleSpeditoCsmCollegatoGrams);
  assert.equal(stats.totali.giacenzaResiduaCdmGrams, quad.riepilogo.totaleGiacenzaResiduaGrams);

  // 3) Verifica % calo, mensile, annuale, destinatari, zone e SVG
  const vongole = stats.perSpecie.find((s) => s.specie === 'Vongole Veraci');
  assert.equal(vongole.percCaloCdm, '5%'); // 50 / 1000
  assert.equal(vongole.percCaloCsm, '2%'); // 12 / 600
  assert.equal(stats.mensile.length, 2); // 2026-11 e 2026-10
  assert.equal(stats.annuale.length, 1); // 2026
  assert.equal(stats.perDestinatario.length, 2);
  assert.equal(stats.perZona.length, 2);

  const svg = generateStatsSvg(stats);
  assert.match(svg, /<svg/);
  assert.match(svg, /Vongole Veraci/);

  // 4) Verifica endpoint HTTP /api/stats, /api/export-csv/stats e /api/pdf/stats
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = cdmRows;
    state.csmRows = csmRows;
    await saveStore(state, tmpDir);

    const { server, port } = await startServer({ startPort: 14825, maxPort: 14835, dataDir: tmpDir, quiet: true });
    try {
      const apiRes = await fetch(`http://127.0.0.1:${port}/api/stats`);
      const apiOut = await apiRes.json();
      assert.equal(apiOut.ok, true);
      assert.equal(apiOut.stats.escluseAnnullate.totale, 2);
      assert.match(apiOut.svg, /<svg/);

      const csvRes = await fetch(`http://127.0.0.1:${port}/api/export-csv/stats`);
      const csvText = await csvRes.text();
      assert.match(csvText, /Righe annullate escluse dai totali;2/);
      assert.match(csvText, /RIEPILOGO MENSILE PER SPECIE/);
      assert.match(csvText, /RIEPILOGO PER DESTINATARIO/);
      assert.match(csvText, /RIEPILOGO PER FORNITORE \/ ZONA/);

      const pdfRes = await fetch(`http://127.0.0.1:${port}/api/pdf/stats`);
      assert.equal(pdfRes.status, 200);
      const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
      const pdfStreams = inflateAllPdfStreams(pdfBuf);
      assert.match(pdfStreams, /UE IT\/41 CDM/);
      assert.match(pdfStreams, /Righe annullate escluse dai totali: 2/);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3.7 Stato del sistema, Verifica integrità (archivio ↔ audit.log) e Ripristino guidato con anteprima e backup preventivo', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state: init } = loadStoreWithMeta(tmpDir);
    init.cdmRows = [];
    init.csmRows = [];
    await saveStore(init, tmpDir);
    const UNLOCK_PWD = 'Sblocco-Ripristino-Test-2026!';
    saveForzaturaUnlockPasswordSync(UNLOCK_PWD, { dataDir: tmpDir, updatedBy: 'Admin Test' });

    const { server, port } = await startServer({ startPort: 14840, maxPort: 14850, dataDir: tmpDir, quiet: true });
    try {
      // 1) Crea una riga tramite API così viene salvata sia in archivio sia in audit.log
      const createRes = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Paolo' },
        body: JSON.stringify({
          partita: '050/26',
          data: '2026-11-28',
          specie: 'Fasolari',
          quantitaIngresso: '400',
          caliMorie: '10',
        }),
      });
      assert.equal(createRes.status, 201);
      const created050 = (await createRes.json()).row;
      // Forza rigenerazione dello snapshot giornaliero con la riga 050/26 appena creata
      fs.rmSync(path.join(tmpDir, 'backup'), { recursive: true, force: true });
      const touchRes = await fetch(`http://127.0.0.1:${port}/api/rows/cdm/${created050.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Paolo' },
        body: JSON.stringify({ expectedVersion: created050.rowVersion, note: 'Controllo integrità' }),
      });
      assert.equal(touchRes.status, 200);

      // 2) Verifica Stato Sistema e Verifica Integrità su archivio sano -> ok: true
      const verRes = await fetch(`http://127.0.0.1:${port}/api/system/verify-integrity`, { method: 'POST' });
      const verOut = await verRes.json();
      assert.equal(verOut.ok, true);
      assert.equal(verOut.report.ok, true);
      assert.equal(verOut.report.errors.length, 0);

      const stRes = await fetch(`http://127.0.0.1:${port}/api/system/status`);
      const stOut = await stRes.json();
      assert.equal(stOut.ok, true);
      assert.equal(stOut.status.port, port);
      assert.equal(stOut.status.host, '127.0.0.1');
      assert.ok(stOut.status.backupsCount >= 1);
      assert.ok(stOut.status.lastIntegrityReport?.ok === true);

      // 3) Simula incoerenza nell'audit log (evento CREAZIONE_RIGA di riga fantasma non presente in archivio)
      await appendAuditEvent(tmpDir, {
        utente: 'Test',
        azione: 'CREAZIONE_RIGA',
        registro: 'cdm',
        idRiga: 'ghost-row-999',
        partita: '999/26',
      });
      const { state: diskState } = loadStoreWithMeta(tmpDir);
      const brokenCheck = await runIntegrityCheck({ state: diskState, dataDir: tmpDir });
      assert.equal(brokenCheck.ok, false);
      assert.ok(brokenCheck.errors.some((e) => e.includes('999/26') && e.includes('Incoerenza Audit')));

      // 4) Ripristino guidato da backup: elenco -> anteprima -> rifiuto senza confirmed -> successo con confirmed + backup preventivo + audit
      const bksRes = await fetch(`http://127.0.0.1:${port}/api/backups`);
      const bksOut = await bksRes.json();
      assert.ok(bksOut.backups.length >= 1);
      const targetBk = bksOut.backups[0].fileName;

      const prevRes = await fetch(`http://127.0.0.1:${port}/api/backups/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backupFileName: targetBk }),
      });
      const prevOut = await prevRes.json();
      assert.equal(prevOut.ok, true);
      assert.equal(prevOut.preview.sourceName, targetBk);
      assert.ok(prevOut.preview.cdmTotal >= 1);

      // Rifiuto se manca confirmed: true
      const unconfRes = await fetch(`http://127.0.0.1:${port}/api/restore-backup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backupFileName: targetBk, confirmed: false }),
      });
      assert.equal(unconfRes.status, 400);

      // Conferma esplicita + credenziale amministrativa -> crea pre_ripristino_*.json e scrive RIPRISTINO_BACKUP in audit.log
      const confRes = await fetch(`http://127.0.0.1:${port}/api/restore-backup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Paolo' },
        body: JSON.stringify({
          backupFileName: targetBk,
          confirmed: true,
          _passwordForzatura: UNLOCK_PWD,
        }),
      });
      assert.equal(confRes.status, 200);
      const confOut = await confRes.json();
      assert.equal(confOut.ok, true);
      assert.match(confOut.preRestoreBackupFile, /^pre_ripristino_\d+\.json$/);
      assert.equal(fs.existsSync(path.join(tmpDir, 'backup', confOut.preRestoreBackupFile)), true);

      const eventsAfter = await readAuditEvents(tmpDir, { limit: 10 });
      assert.equal(eventsAfter[0].azione, 'RIPRISTINO_BACKUP');
      assert.equal(eventsAfter[0].utente, 'Paolo');
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
