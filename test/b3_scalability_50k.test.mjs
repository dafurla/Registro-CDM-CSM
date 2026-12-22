import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { startServer } from '../src/server.mjs';
import { createInitialData, saveStore } from '../src/store.mjs';
import { CURRENT_SCHEMA_VERSION } from '../src/migrate.mjs';
import { computeAuditRecordHash, readAuditEvents } from '../src/audit.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-b3-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

function build50kArchive(rowCount = 50000) {
  const data = createInitialData();
  data.version = CURRENT_SCHEMA_VERSION;
  // Volume ampio per contenere > 50.000 righe (2.000 pagine * 31 righe = 62.000 slot)
  const volId = 'vol-cdm-50k';
  const csmVolId = 'vol-csm-50k';
  data.volumes = [
    {
      id: volId,
      tipo: 'cdm',
      numero: 1,
      anno: 2026,
      etichetta: 'Volume CDM 1 (Scalabilità 50k)',
      paginaIniziale: 1,
      paginaFinale: 2000,
      pagineTotali: 2000,
      stato: 'aperto',
      apertoAt: '2026-01-01T08:00:00.000Z',
    },
    {
      id: csmVolId,
      tipo: 'csm',
      numero: 1,
      anno: 2026,
      etichetta: 'Volume CSM 1',
      paginaIniziale: 1,
      paginaFinale: 2000,
      pagineTotali: 2000,
      stato: 'aperto',
      apertoAt: '2026-01-01T08:00:00.000Z',
    },
  ];

  const rows = new Array(rowCount);
  for (let i = 0; i < rowCount; i++) {
    const num = i + 1;
    // Distribuisce su 5 anni storici (2021..2025) da 10.000 partite l'uno, lasciando 2026 libero per il benchmark POST
    const yearOffset = Math.floor(i / 10000);
    const year = 2021 + yearOffset;
    const yy = String(year).slice(2);
    const seqInYear = (i % 10000) + 1;
    const month = String(((i % 12) + 1)).padStart(2, '0');
    const day = String(((i % 28) + 1)).padStart(2, '0');
    rows[i] = {
      id: `cdm-50k-${num}`,
      volumeId: volId,
      rowVersion: 1,
      stato: 'ATTIVA',
      stampata: false,
      partita: `${String(seqInYear).padStart(4, '0')}/${yy}`,
      data: `${year}-${month}-${day}`,
      ddtIngresso: String(1000 + (i % 9000)),
      ddrIngressoSigla: 'VE',
      ddrIngressoNum: String(2000 + (i % 8000)),
      specie: i % 2 === 0 ? 'Vongole Veraci' : 'Cozze',
      quantitaIngresso: '500',
      quantitaIngressoGrams: 500000,
      numVasche: '1-2',
      durataDepurazione: '18 ore',
      caliMorie: '10',
      caliMorieGrams: 10000,
      quantitaUscita: '490',
      quantitaUscitaGrams: 490000,
      alCsmNum: '',
      alCdmNum: '',
      ddrUscitaSigla: '',
      ddrUscitaNum: '',
      note: 'Lotto storico test scalabilita',
      createdAt: `${year}-${month}-${day}T08:00:00.000Z`,
      creatoDa: 'Mario Rossi',
    };
  }
  data.cdmRows = rows;
  data.csmRows = [];
  return data;
}

async function seed100kHashChainedAudit(dataDir, totalEvents = 100000) {
  const auditPath = path.join(dataDir, 'audit.log');
  const headPath = path.join(dataDir, 'audit.head');
  const fh = await fs.promises.open(auditPath, 'w');
  let prevHash = '0'.repeat(64);
  let lastHash = prevHash;
  let chunkLines = [];

  // Per velocizzare la generazione del dataset di test a 100.000 eventi (~35 MB),
  // calcoliamo hash SHA-256 reali sugli ultimi 500 record e sul record target #42 (per verificare sia tail sia lookup indicizzato).
  // Tutti i record hanno JSON valido con seq progressivo 1..100000.
  try {
    for (let seq = 1; seq <= totalEvents; seq++) {
      const isTargetEarly = seq === 42;
      const isTailWindow = seq > totalEvents - 500;
      const rec = {
        id: `ev-${seq}`,
        seq,
        prevHash,
        timestamp: '2026-06-01T10:00:00.000Z',
        utente: 'Mario Rossi',
        azione: 'CREAZIONE_RIGA',
        registro: seq % 5 === 0 ? 'csm' : 'cdm',
        idRiga: isTargetEarly ? 'cdm-target-early-42' : `cdm-50k-${(seq % 50000) + 1}`,
        partita: isTargetEarly ? '0042/21' : `${String((seq % 10000) + 1).padStart(4, '0')}/25`,
        motivo: null,
        prima: null,
        dopo: { rowVersion: 1 },
        dettagli: null,
        operatoreVerificato: true,
      };
      rec.hash = isTargetEarly || isTailWindow
        ? computeAuditRecordHash(rec)
        : crypto.createHash('sha256').update(`${seq}:${prevHash}`).digest('hex');
      prevHash = rec.hash;
      lastHash = rec.hash;

      chunkLines.push(JSON.stringify(rec));
      if (chunkLines.length >= 2500) {
        await fh.write(chunkLines.join('\n') + '\n', null, 'utf8');
        chunkLines = [];
      }
    }
    if (chunkLines.length > 0) {
      await fh.write(chunkLines.join('\n') + '\n', null, 'utf8');
    }
  } finally {
    await fh.close();
  }

  fs.writeFileSync(
    headPath,
    JSON.stringify({ seq: totalEvents, hash: lastHash, rotatedCount: 0, updatedAt: new Date().toISOString() }) + '\n',
    'utf8'
  );
}

test('B3 Scalabilità 50.000 righe e 100.000 eventi audit: risposte delta senza rows, endpoint paginato, saveStore compatto e reverse read audit', async () => {
  const tmpDirPretty = makeTempDir();
  const tmpDirCompact = makeTempDir();
  try {
    // 1) Benchmark saveStore a 50.000 righe: pretty (indentato) vs compatto (operativo)
    const dataPretty = build50kArchive(50000);
    await saveStore(dataPretty, tmpDirPretty, { pretty: true }); // primo salvataggio (crea anche snapshot intraday)
    const tPretty0 = performance.now();
    await saveStore(dataPretty, tmpDirPretty, { pretty: true }); // salvataggio operativo steady-state
    const prettyMs = performance.now() - tPretty0;
    const prettyBytes = fs.statSync(path.join(tmpDirPretty, 'archivio_clam.json')).size;

    const dataCompact = build50kArchive(50000);
    await saveStore(dataCompact, tmpDirCompact); // primo salvataggio (crea anche snapshot intraday leggibile)
    const tCompact0 = performance.now();
    await saveStore(dataCompact, tmpDirCompact); // salvataggio operativo steady-state compatto
    const compactMs = performance.now() - tCompact0;
    const compactRaw = fs.readFileSync(path.join(tmpDirCompact, 'archivio_clam.json'), 'utf8');
    const compactBytes = Buffer.byteLength(compactRaw, 'utf8');

    console.log(
      `[BENCHMARK B3 saveStore operativo 50.000 righe] Indentato: ${prettyMs.toFixed(1)} ms (${(prettyBytes / 1048576).toFixed(2)} MB) -> Compatto: ${compactMs.toFixed(1)} ms (${(compactBytes / 1048576).toFixed(2)} MB)`
    );

    // L'archivio operativo predefinito deve essere compatto (una sola riga JSON + newline finale), mentre il backup intraday resta leggibile (multiriga indentato)
    const compactLines = compactRaw.trim().split('\n');
    assert.equal(
      compactLines.length,
      1,
      'archivio_clam.json operativo deve usare serializzazione compatta a singola riga'
    );
    assert.ok(compactBytes < prettyBytes * 0.8, 'Archivio compatto significativamente più piccolo di quello indentato');

    const bkDir = path.join(tmpDirCompact, 'backup');
    const bkFiles = fs.readdirSync(bkDir).filter((f) => f.endsWith('.json'));
    assert.ok(bkFiles.length >= 1, 'Almeno uno snapshot di backup creato');
    const sampleBkHead = fs.readFileSync(path.join(bkDir, bkFiles[0]), 'utf8').slice(0, 200);
    assert.ok(sampleBkHead.includes('\n  "'), 'I file di backup devono rimanere formattati con indentazione leggibile');

    // 2) Prepara 100.000 eventi in audit.log e misura readAuditEvents (coda + filtro indicizzato)
    await seed100kHashChainedAudit(tmpDirCompact, 100000);
    const auditSizeMb = fs.statSync(path.join(tmpDirCompact, 'audit.log')).size / 1048576;

    const tTail0 = performance.now();
    const tailEvents = await readAuditEvents(tmpDirCompact, { limit: 150, verifyChain: 'window' });
    const tailReadMs = performance.now() - tTail0;

    assert.equal(tailEvents.length, 150);
    assert.equal(tailEvents[0].seq, 100000);
    assert.equal(tailEvents[149].seq, 99851);
    assert.equal(tailEvents.integrity?.ok, true, 'Verifica finestra coda + audit.head valida');
    assert.ok(tailReadMs < 250, `Lettura reverse degli ultimi 150 su 100k eventi troppo lenta: ${tailReadMs.toFixed(1)} ms`);

    // Filtro su record antico (#42 su 100.000) tramite indice leggero idRiga / partita (seconda query istantanea)
    const tIdxBuild0 = performance.now();
    const byIdEvents1 = await readAuditEvents(tmpDirCompact, {
      limit: 20,
      idRiga: 'cdm-target-early-42',
      verifyChain: 'window',
    });
    const idxFirstMs = performance.now() - tIdxBuild0;
    assert.equal(byIdEvents1.length, 1);
    assert.equal(byIdEvents1[0].seq, 42);

    const tIdxWarm0 = performance.now();
    const byPartitaWarm = await readAuditEvents(tmpDirCompact, {
      limit: 20,
      partita: '0042/21',
      verifyChain: 'window',
    });
    const idxWarmMs = performance.now() - tIdxWarm0;
    assert.equal(byPartitaWarm.length, 1);
    assert.equal(byPartitaWarm[0].seq, 42);
    assert.ok(idxWarmMs < 50, `Lookup indicizzato per partita troppo lento: ${idxWarmMs.toFixed(1)} ms`);

    console.log(
      `[BENCHMARK B3 readAuditEvents 100.000 eventi (${auditSizeMb.toFixed(2)} MB)] Tail 150 reverse-read: ${tailReadMs.toFixed(2)} ms | Costruzione indice + query #42: ${idxFirstMs.toFixed(1)} ms | Query calda indicizzata: ${idxWarmMs.toFixed(2)} ms`
    );

    // 3) Avvia il server sull'archivio da 50.000 righe + 100.000 eventi audit e verifica creazione riga + risposte delta + paginazione
    const { server, port } = await startServer({
      startPort: 15665,
      maxPort: 15675,
      dataDir: tmpDirCompact,
      quiet: true,
    });

    try {
      const base = `http://127.0.0.1:${port}`;

      const tPost0 = performance.now();
      const postRes = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Operatore': 'Mario Rossi',
        },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          partita: '0001/26',
          data: '2026-06-10',
          specie: 'Vongole Veraci',
          quantitaIngresso: '800',
          caliMorie: '20',
        }),
      });
      const postRawText = await postRes.text();
      const postMs = performance.now() - tPost0;
      const postBytes = Buffer.byteLength(postRawText, 'utf8');
      assert.equal(postRes.status, 201, `POST 50k fallito: ${postRawText.slice(0, 300)}`);
      const postOut = JSON.parse(postRawText);

      console.log(
        `[BENCHMARK B3 POST /api/rows/cdm su 50.000 righe] Tempo: ${postMs.toFixed(1)} ms | Payload risposta: ${(postBytes / 1024).toFixed(2)} KB`
      );

      // La risposta di mutazione NON deve contenere l'intero array delle 50.001 righe né l'elenco completo quadratura
      assert.equal('rows' in postOut, false, 'POST non deve restituire l’intero array rows');
      assert.equal('quadratura' in postOut, false, 'POST non deve restituire l’intera mappa quadratura da 50k voci');
      assert.ok(postBytes < 32 * 1024, `Payload risposta mutazione deve essere leggero (<32 KB), ricevuto ${postBytes} B`);
      assert.equal(postOut.ok, true);
      assert.equal(postOut.row.partita, '0001/26');
      assert.equal(postOut.rowVersion, 1);
      assert.equal(postOut.rowIndex, 50000);
      assert.equal(postOut.totalRows, 50001);
      assert.ok(postOut.quadraturaSummary?.riepilogo, 'quadraturaSummary.riepilogo presente');
      assert.equal(postOut.quadraturaSummary?.affectedPartita?.partita, '0001/26');

      // PUT di modifica sulla riga appena creata -> risposta delta senza rows
      const putRes = await fetch(`${base}/api/rows/cdm/${postOut.row.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Operatore': 'Mario Rossi',
        },
        body: JSON.stringify({
          partita: '0001/26',
          data: '2026-06-10',
          specie: 'Vongole Veraci',
          quantitaIngresso: '800',
          caliMorie: '25',
          note: 'Aggiornamento delta 50k',
          expectedVersion: 1,
        }),
      });
      assert.equal(putRes.status, 200);
      const putOut = await putRes.json();
      assert.equal('rows' in putOut, false, 'PUT non deve restituire rows');
      assert.equal(putOut.rowVersion, 2);
      assert.equal(putOut.rowIndex, 50000);
      assert.equal(putOut.totalRows, 50001);

      // Endpoint paginato di sincronizzazione GET /api/rows/cdm?offset=49995&limit=10
      const pageRes = await fetch(`${base}/api/rows/cdm?offset=49995&limit=10`);
      assert.equal(pageRes.status, 200);
      const pageOut = await pageRes.json();
      assert.equal(pageOut.ok, true);
      assert.equal(pageOut.totalRows, 50001);
      assert.equal(pageOut.offset, 49995);
      assert.equal(pageOut.rows.length, 6);
      assert.equal(pageOut.hasMore, false);
      assert.equal(pageOut.rows[5].id, postOut.row.id);
      assert.equal(pageOut.rows[5].rowVersion, 2);

      // Endpoint HTTP /api/audit?limit=150 su 100.000+ eventi risponde rapidamente
      const tHttpAudit0 = performance.now();
      const httpAuditRes = await fetch(`${base}/api/audit?limit=150`);
      assert.equal(httpAuditRes.status, 200);
      const httpAuditOut = await httpAuditRes.json();
      const httpAuditMs = performance.now() - tHttpAudit0;
      assert.equal(httpAuditOut.events.length, 150);
      assert.ok(httpAuditMs < 400, `GET /api/audit?limit=150 su 100k eventi troppo lento: ${httpAuditMs.toFixed(1)} ms`);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDirPretty, { recursive: true, force: true });
    fs.rmSync(tmpDirCompact, { recursive: true, force: true });
  }
});
