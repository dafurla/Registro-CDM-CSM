import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { startServer } from '../src/server.mjs';
import { loadStoreWithMeta, saveStore } from '../src/store.mjs';
import { generateRegisterPdf } from '../src/pdfEngine.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-audit-test-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

function inflateAllStreams(pdfBuf) {
  const latin = pdfBuf.toString('latin1');
  const re = /(\d+)\s+0\s+obj\r?\n<<[^>]*\/Filter\/FlateDecode\/Length\s+(\d+)>>\r?\nstream\r?\n/g;
  const out = [];
  let m;
  while ((m = re.exec(latin)) !== null) {
    const len = Number(m[2]);
    const ds = m.index + m[0].length;
    out.push(zlib.inflateSync(pdfBuf.subarray(ds, ds + len)).toString('latin1'));
  }
  return out.join('\n');
}

test('1.3 Divieto cancellazione fisica, storno con rettifica, blocco righe stampate e audit append-only', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [];
    state.csmRows = [];
    await saveStore(state, tmpDir);

    const { server, port } = await startServer({
      startPort: 14660,
      maxPort: 14670,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      // 1) Creazione riga con Operatore
      const createRes = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario%20Rossi' },
        body: JSON.stringify({
          partita: '001/26',
          data: '2026-11-30',
          specie: 'Vongole Veraci',
          quantitaIngresso: '1.200',
          caliMorie: '35',
          alCsmNum: 'IT 41',
          ddrUscitaSigla: 'CL',
          ddrUscitaNum: '501',
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()).row;
      assert.equal(created.quantitaUscita, '1.165');

      // 2) Tentativo di sovrascrivere cdmRows via PUT /api/state -> vietato (400)
      const bulkPut = await fetch(`http://127.0.0.1:${port}/api/state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cdmRows: [] }),
      });
      assert.equal(bulkPut.status, 400);

      // 4) Storno con creazione riga di rettifica collegata
      const stornoRes = await fetch(`http://127.0.0.1:${port}/api/rows/cdm/${created.id}/annulla`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          motivo: 'Errore digitazione DdR ingresso',
          creaRettifica: true,
          expectedVersion: created.rowVersion,
          datiRettifica: { ddrIngressoSigla: 'VE', ddrIngressoNum: '1084' },
        }),
      });
      assert.equal(stornoRes.status, 200);
      const stornoBody = await stornoRes.json();
      assert.equal(stornoBody.row.stato, 'ANNULLATA');
      assert.ok(stornoBody.rettificaRow);
      assert.equal(stornoBody.rettificaRow.rettificaDi, created.id);
      assert.equal(stornoBody.rettificaRow.partita, '002/26');

      // 5) Tentativo di modificare o cancellare l'audit log via API -> vietato (405)
      const auditDel = await fetch(`http://127.0.0.1:${port}/api/audit`, { method: 'DELETE' });
      assert.equal(auditDel.status, 405);

      const auditGet = await fetch(`http://127.0.0.1:${port}/api/audit`);
      const auditData = await auditGet.json();
      assert.equal(auditData.ok, true);
      const azioni = auditData.events.map((e) => e.azione);
      assert.ok(azioni.includes('CREAZIONE_RIGA'));
      assert.ok(azioni.includes('ANNULLAMENTO_RIGA'));
      assert.ok(azioni.includes('RETTIFICA_RIGA'));

      // 6) Verifica resa PDF della riga annullata: barratura orizzontale + dicitura ANNULLATA
      const cdmRowsSync = (await (await fetch(`http://127.0.0.1:${port}/api/rows/cdm`)).json()).rows;
      const pdfBuf = generateRegisterPdf({
        type: 'cdm',
        rows: cdmRowsSync,
        options: { includeCover: false },
      });
      const streamText = inflateAllStreams(pdfBuf);
      assert.match(streamText, /ANNULLATA/);
      assert.match(streamText, /digitazione DdR ingresso/);
      assert.match(streamText, /0\.45 w .* m .* l S/);
    } finally {
      await closeServer(server);
    }

    // 7) Verifica blocco modifica riga già stampata (stampata: true)
    const { state: s2 } = loadStoreWithMeta(tmpDir);
    const activeRow = s2.cdmRows.find((r) => r.stato === 'ATTIVA');
    activeRow.stampata = true;
    await saveStore(s2, tmpDir);

    const { server: srv2, port: p2 } = await startServer({
      startPort: 14671,
      maxPort: 14675,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      const editPrinted = await fetch(`http://127.0.0.1:${p2}/api/rows/cdm/${activeRow.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: 'Modifica non permessa', expectedVersion: activeRow.rowVersion || 1 }),
      });
      assert.equal(editPrinted.status, 409);
    } finally {
      await closeServer(srv2);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
