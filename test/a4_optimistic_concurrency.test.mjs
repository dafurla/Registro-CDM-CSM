import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { saveStore, createInitialData } from '../src/store.mjs';

function makeTempEmptyDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clam-a4-version-'));
  const init = createInitialData();
  init.cdmRows = [];
  init.csmRows = [];
  return { dir, init };
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('A4 Versione obbligatoria (428 VERSIONE_RICHIESTA), supporto If-Match, conflitto 409 e incremento rowVersion su tutte le mutazioni di riga', async () => {
  const { dir: tmpDir, init } = makeTempEmptyDir();
  await saveStore(init, tmpDir);

  try {
    const { server, port } = await startServer({
      startPort: 15380,
      maxPort: 15395,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      const base = `http://127.0.0.1:${port}`;

      // Crea una riga CDM (rowVersion iniziale = 1)
      const createRes = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          partita: '001/26',
          data: '2026-11-30',
          specie: 'Vongole Veraci',
          quantitaIngresso: '1000',
          caliMorie: '0',
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()).row;
      assert.equal(created.rowVersion, 1);

      // 1) PUT senza expectedVersion e senza If-Match -> 428 VERSIONE_RICHIESTA
      const putNoVer = await fetch(`${base}/api/rows/cdm/${created.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Mario Rossi', note: 'Senza versione' }),
      });
      assert.equal(putNoVer.status, 428);
      assert.equal((await putNoVer.json()).code, 'VERSIONE_RICHIESTA');

      // 2) PUT con header If-Match: "1" (senza expectedVersion nel body) -> 200 e rowVersion = 2
      const putIfMatch = await fetch(`${base}/api/rows/cdm/${created.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'If-Match': '"1"',
        },
        body: JSON.stringify({ operatore: 'Mario Rossi', note: 'Aggiornato via If-Match' }),
      });
      assert.equal(putIfMatch.status, 200);
      const afterPut = (await putIfMatch.json()).row;
      assert.equal(afterPut.rowVersion, 2);
      assert.equal(afterPut.note, 'Aggiornato via If-Match');

      // 3) PUT con versione vecchia (If-Match: W/"1" o expectedVersion: 1) -> 409 CONFLITTO_VERSIONE
      const putStale = await fetch(`${base}/api/rows/cdm/${created.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'If-Match': 'W/"1"',
        },
        body: JSON.stringify({ operatore: 'Mario Rossi', note: 'Conflitto' }),
      });
      assert.equal(putStale.status, 409);
      assert.equal((await putStale.json()).code, 'CONFLITTO_VERSIONE');

      // 4) Vendita diretta: senza versione -> 428; con expectedVersion: 2 -> 201 e rowVersion = 3
      const saleNoVer = await fetch(`${base}/api/rows/cdm/${created.id}/vendite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          tipoDoc: 'DDT',
          numDoc: '101',
          data: '2026-11-30',
          quantita: '200',
          destinatario: 'Cliente A',
        }),
      });
      assert.equal(saleNoVer.status, 428);
      assert.equal((await saleNoVer.json()).code, 'VERSIONE_RICHIESTA');

      const saleOk = await fetch(`${base}/api/rows/cdm/${created.id}/vendite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          expectedVersion: 2,
          tipoDoc: 'DDT',
          numDoc: '101',
          data: '2026-11-30',
          quantita: '200',
          destinatario: 'Cliente A',
        }),
      });
      assert.equal(saleOk.status, 201);
      const saleOut = await saleOk.json();
      assert.equal(saleOut.row.rowVersion, 3);

      // 5) Rimozione vendita diretta: senza versione -> 428; con If-Match: "3" -> 200 e rowVersion = 4
      const delSaleNoVer = await fetch(`${base}/api/rows/cdm/${created.id}/vendite/${saleOut.sale.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Mario Rossi' }),
      });
      assert.equal(delSaleNoVer.status, 428);

      const delSaleOk = await fetch(`${base}/api/rows/cdm/${created.id}/vendite/${saleOut.sale.id}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          'If-Match': '"3"',
        },
        body: JSON.stringify({ operatore: 'Mario Rossi' }),
      });
      assert.equal(delSaleOk.status, 200);
      assert.equal((await delSaleOk.json()).row.rowVersion, 4);

      // 6) Transfer CDM -> CSM: senza versione -> 428; due trasferimenti parziali consecutivi incrementano SEMPRE rowVersion (4 -> 5 -> 6)
      const trNoVer = await fetch(`${base}/api/transfer-to-csm/${created.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Sara CSM', quantitaIngresso: '300' }),
      });
      assert.equal(trNoVer.status, 428);

      const tr1 = await fetch(`${base}/api/transfer-to-csm/${created.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Sara CSM', quantitaIngresso: '300', expectedVersion: 4 }),
      });
      assert.equal(tr1.status, 201);
      const tr1Out = await tr1.json();
      const cdmAfterTr1 = tr1Out.cdmRows.find((r) => r.id === created.id);
      assert.equal(cdmAfterTr1.rowVersion, 5);

      // Secondo trasferimento parziale (alCsmNum è già "IT 41"): deve comunque incrementare rowVersion da 5 a 6!
      const tr2 = await fetch(`${base}/api/transfer-to-csm/${created.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'If-Match': '"5"' },
        body: JSON.stringify({ operatore: 'Sara CSM', quantitaIngresso: '200' }),
      });
      assert.equal(tr2.status, 201);
      const tr2Out = await tr2.json();
      const cdmAfterTr2 = tr2Out.cdmRows.find((r) => r.id === created.id);
      assert.equal(cdmAfterTr2.rowVersion, 6);

      // 7) Due PUT concorrenti con la stessa expectedVersion = 6 -> uno solo riesce (200), l'altro 409 CONFLITTO_VERSIONE
      const [concA, concB] = await Promise.all([
        fetch(`${base}/api/rows/cdm/${created.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operatore: 'Op-A', note: 'Vince A', expectedVersion: 6 }),
        }),
        fetch(`${base}/api/rows/cdm/${created.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operatore: 'Op-B', note: 'Vince B', expectedVersion: 6 }),
        }),
      ]);
      assert.deepEqual([concA.status, concB.status].sort(), [200, 409]);

      // Ora rowVersion = 7. Verifica print/reprint: senza versione -> 428; vecchia -> 409; corretta -> 200
      const confPrint = await fetch(`${base}/api/print/confirm/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Mario Rossi', rowIds: [created.id] }),
      });
      assert.equal(confPrint.status, 200);
      // print/confirm incrementa rowVersion da 7 a 8
      const repNoVer = await fetch(`${base}/api/print/reprint/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Mario Rossi', rowIds: [created.id], motivo: 'Ristampa test' }),
      });
      assert.equal(repNoVer.status, 428);

      const repStale = await fetch(`${base}/api/print/reprint/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          rowIds: [created.id],
          motivo: 'Ristampa test',
          expectedVersion: 7,
        }),
      });
      assert.equal(repStale.status, 409);

      const repOk = await fetch(`${base}/api/print/reprint/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'If-Match': '"8"' },
        body: JSON.stringify({ operatore: 'Mario Rossi', rowIds: [created.id], motivo: 'Ristampa test' }),
      });
      assert.equal(repOk.status, 200);

      // 8) Annulla senza versione -> 428; con versione 8 -> 200 (rowVersion = 9)
      const annNoVer = await fetch(`${base}/api/rows/cdm/${created.id}/annulla`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Mario Rossi', motivo: 'Storno test concorrenza' }),
      });
      assert.equal(annNoVer.status, 428);

      const annOk = await fetch(`${base}/api/rows/cdm/${created.id}/annulla`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          motivo: 'Storno test concorrenza',
          expectedVersion: 8,
        }),
      });
      assert.equal(annOk.status, 200);
      assert.equal((await annOk.json()).row.rowVersion, 9);

      // 9) DELETE senza versione su una nuova riga non stampata -> 428; con versione -> 200
      const c2Res = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          partita: '002/26',
          data: '2026-11-30',
          specie: 'Cozze',
          quantitaIngresso: '150',
          caliMorie: '0',
        }),
      });
      const c2 = (await c2Res.json()).row;
      const delNoVer = await fetch(`${base}/api/rows/cdm/${c2.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Mario Rossi' }),
      });
      assert.equal(delNoVer.status, 428);
      assert.equal((await delNoVer.json()).code, 'VERSIONE_RICHIESTA');

      const delOk = await fetch(`${base}/api/rows/cdm/${c2.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', 'If-Match': '"1"' },
        body: JSON.stringify({ operatore: 'Mario Rossi' }),
      });
      assert.equal(delOk.status, 200);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
