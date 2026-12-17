import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeQuadratura } from '../src/quadratura.mjs';
import { createInitialData, loadStoreWithMeta, saveStore } from '../src/store.mjs';
import { migrateStateObject } from '../src/migrate.mjs';
import { startServer } from '../src/server.mjs';
import { saveForzaturaUnlockPasswordSync } from '../src/forzatura.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-quad-test-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test("1.4 Caso d'esempio ufficiale: 001/26 -> 1.165 kg depurati, 1.165 kg spediti con S-001, giacenza 0", () => {
  const base = createInitialData();
  base.cdmRows = [
    { id: 'q-cdm-1', partita: '001/26', data: '2026-11-30', specie: 'Vongole Veraci', quantitaIngresso: '1200', caliMorie: '35', quantitaUscita: '1165' },
    { id: 'q-cdm-2', partita: '002/26', data: '2026-11-30', specie: 'Cozze', quantitaIngresso: '2500', caliMorie: '80', quantitaUscita: '2420' },
    { id: 'q-cdm-3', partita: '003/26', data: '2026-11-30', specie: 'Fasolari', quantitaIngresso: '450,5', caliMorie: '12,5', quantitaUscita: '438' },
  ];
  base.csmRows = [
    { id: 'q-csm-1', partita: 'S-001', data: '2026-11-30', partitaCdm: '001/26', specie: 'Vongole Veraci', quantitaIngresso: '1165', caliMorie: '15', pesoConfezionato: '1150' },
    { id: 'q-csm-2', partita: 'S-002', data: '2026-11-30', partitaCdm: '-', specie: 'Ostriche', quantitaIngresso: '300', caliMorie: '4', pesoConfezionato: '296' },
    { id: 'q-csm-3', partita: 'S-003', data: '2026-11-30', partitaCdm: '-', specie: 'Cannelli', quantitaIngresso: '180', caliMorie: '5', pesoConfezionato: '175' },
    { id: 'q-csm-4', partita: 'S-004', data: '2026-11-30', partitaCdm: '-', specie: 'Tartufi', quantitaIngresso: '95', caliMorie: '2', pesoConfezionato: '93' },
  ];
  const demo = migrateStateObject(base);
  const quad = computeQuadratura(demo.cdmRows, demo.csmRows, {
    sogliaGiorni: 5,
    todayYmd: demo.cdmRows[0].data,
  });

  const p001 = quad.partite.find((p) => p.partita === '001/26');
  assert.ok(p001);
  assert.equal(p001.uscitaNettaGrams, 1_165_000);
  assert.equal(p001.speditoCsmGrams, 1_165_000);
  assert.equal(p001.giacenzaGrams, 0);
  assert.equal(p001.giacenzaFormatted, '0');
  assert.equal(p001.statoQuadratura, 'QUADRATA');

  // 002/26 e 003/26 non hanno spedizioni CSM nell'esempio
  assert.equal(quad.partiteSenzaSpedizioni.length, 2);

  // S-002, S-003, S-004 hanno partitaCdm = "-" -> segnalate come "info" e non errori!
  assert.equal(quad.csmSenzaPartitaCdm.length, 3);
  assert.equal(quad.csmSenzaPartitaCdm.every((x) => x.livello === 'info'), true);
});

test('1.4 Superamento giacenza bloccato (409) salvo conferma esplicita registrata nell’audit + export CSV/PDF', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [
      {
        id: 'cdm-1',
        partita: '001/26',
        data: '2026-11-20',
        specie: 'Vongole Veraci',
        quantitaIngresso: '500',
        caliMorie: '20',
        quantitaUscita: '480',
        stato: 'ATTIVA',
      },
    ];
    state.csmRows = [];
    await saveStore(state, tmpDir);
    const UNLOCK_CRED = 'Sblocco-Quadratura-Test-2026!';
    saveForzaturaUnlockPasswordSync(UNLOCK_CRED, { dataDir: tmpDir, updatedBy: 'Admin Test' });

    const { server, port } = await startServer({
      startPort: 14680,
      maxPort: 14690,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      // Tentativo di scaricare 500 Kg quando ne sono disponibili 480 -> 409 GIACENZA_SUPERATA
      const resBlock = await fetch(`http://127.0.0.1:${port}/api/rows/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Luca' },
        body: JSON.stringify({
          partita: 'S-001',
          data: '2026-11-30',
          partitaCdm: '001/26',
          specie: 'Vongole Veraci',
          quantitaIngresso: '500',
          caliMorie: '0',
        }),
      });
      assert.equal(resBlock.status, 409);
      const errBody = await resBlock.json();
      assert.equal(errBody.code, 'GIACENZA_SUPERATA');

      // Stessa spedizione con conferma esplicita e motivo -> 201 + FORZATURA_GIACENZA in audit
      const resForce = await fetch(`http://127.0.0.1:${port}/api/rows/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Luca' },
        body: JSON.stringify({
          partita: 'S-001',
          data: '2026-11-30',
          partitaCdm: '001/26',
          specie: 'Vongole Veraci',
          quantitaIngresso: '500',
          caliMorie: '0',
          _forzaGiacenza: true,
          _passwordForzatura: UNLOCK_CRED,
          _motivoForzatura: 'Scostamento bilancia di spedizione verificato',
        }),
      });
      assert.equal(resForce.status, 201);

      const auditRes = await fetch(`http://127.0.0.1:${port}/api/audit`);
      const auditBody = await auditRes.json();
      assert.ok(auditBody.events.some((e) => e.azione === 'FORZATURA_GIACENZA'));

      // Verifica export CSV (incluso BOM UTF-8 EF BB BF nei byte grezzi) e PDF della Quadratura
      const csvRes = await fetch(`http://127.0.0.1:${port}/api/export-csv/quadratura`);
      assert.equal(csvRes.status, 200);
      const csvBuf = Buffer.from(await csvRes.arrayBuffer());
      assert.equal(csvBuf[0], 0xef);
      assert.equal(csvBuf[1], 0xbb);
      assert.equal(csvBuf[2], 0xbf);
      const csvText = csvBuf.toString('utf8');
      assert.match(csvText, /001\/26/);
      assert.match(csvText, /-20/);

      const pdfRes = await fetch(`http://127.0.0.1:${port}/api/pdf/quadratura`);
      assert.equal(pdfRes.status, 200);
      const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
      assert.ok(pdfBytes.subarray(0, 8).toString('latin1').startsWith('%PDF-1.7'));
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
