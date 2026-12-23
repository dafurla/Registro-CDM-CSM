import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { saveStore, loadStoreWithMeta } from '../src/store.mjs';
import { appendAuditEvent } from '../src/audit.mjs';
import { saveForzaturaUnlockPasswordSync } from '../src/forzatura.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-a3-tx-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('A3 Fallimento saveStore non altera la memoria rispetto al disco e non scrive eventi audit orfani (nemmeno FORZATURA_GIACENZA)', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state: init } = loadStoreWithMeta(tmpDir);
    init.cdmRows = [];
    init.csmRows = [];
    await saveStore(init, tmpDir);
    const TEST_UNLOCK = 'Credenziale-Sblocco-Test-A3!';
    saveForzaturaUnlockPasswordSync(TEST_UNLOCK, { dataDir: tmpDir, updatedBy: 'Admin Test' });

    let failStoreWrites = false;
    const customStoreSaver = async (data, dir, opts) => {
      if (failStoreWrites) {
        const err = new Error('ENOSPC: spazio su disco esaurito simulato');
        err.code = 'ENOSPC';
        throw err;
      }
      return saveStore(data, dir, opts);
    };

    const { server, port } = await startServer({
      startPort: 15350,
      maxPort: 15360,
      dataDir: tmpDir,
      quiet: true,
      storeSaver: customStoreSaver,
    });

    try {
      const base = `http://127.0.0.1:${port}`;

      // 1) Scrittura valida iniziale: crea partita CDM 001/26 con 100 Kg netti
      const okCreate = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario',
          partita: '001/26',
          data: '2026-11-29',
          specie: 'Vongole Veraci',
          quantitaIngresso: '100',
          caliMorie: '0',
        }),
      });
      assert.equal(okCreate.status, 201);
      const cdmRow = (await okCreate.json()).row;

      const auditFile = path.join(tmpDir, 'audit.log');
      const auditLinesBefore = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).length;
      const diskBefore = JSON.parse(fs.readFileSync(path.join(tmpDir, 'archivio_clam.json'), 'utf8'));

      // 2) Simula guasto di saveStore su più rotte (incluso CSM con FORZATURA_GIACENZA, PUT riga e PUT /api/state)
      failStoreWrites = true;

      const failedForcedCsm = await fetch(`${base}/api/rows/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Sara',
          partita: 'S-001/26',
          partitaCdm: '001/26',
          data: '2026-11-29',
          specie: 'Vongole Veraci',
          quantitaIngresso: '250', // supera i 100 Kg disponibili -> attiverebbe FORZATURA_GIACENZA!
          caliMorie: '0',
          destinatario: 'Cliente Test',
          _forzaGiacenza: true,
          _passwordForzatura: TEST_UNLOCK,
          _motivoForzatura: 'Eccedenza pesatura per verifica transazionale',
        }),
      });
      assert.equal(failedForcedCsm.status, 500);
      const errJson = await failedForcedCsm.json();
      assert.doesNotMatch(errJson.error || '', /ENOSPC|simulato/i, 'Il 500 non deve esporre dettagli interni');

      const failedPutRow = await fetch(`${base}/api/rows/cdm/${cdmRow.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario',
          expectedVersion: cdmRow.rowVersion,
          note: 'Modifica che non deve restare in RAM',
        }),
      });
      assert.equal(failedPutRow.status, 500);

      const failedPutState = await fetch(`${base}/api/state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario',
          duratePredefinite: ['99 ore fantasma'],
        }),
      });
      assert.equal(failedPutState.status, 500);

      // 3) Verifica: memoria === disco e ZERO nuovi eventi in audit.log (nessun FORZATURA_GIACENZA orfano!)
      const memState = await (await fetch(`${base}/api/state`)).json();
      const diskAfter = JSON.parse(fs.readFileSync(path.join(tmpDir, 'archivio_clam.json'), 'utf8'));
      assert.deepEqual(memState.cdmRows, diskBefore.cdmRows);
      assert.deepEqual(memState.csmRows, diskBefore.csmRows);
      assert.deepEqual(memState.duratePredefinite, diskAfter.duratePredefinite);
      assert.equal(memState.cdmRows[0].note || '', '');

      const auditLinesAfter = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/);
      assert.equal(auditLinesAfter.length, auditLinesBefore, 'Nessun evento audit deve essere stato scritto su saveStore fallito');
      assert.equal(
        auditLinesAfter.some((l) => l.includes('FORZATURA_GIACENZA')),
        false,
        'Nessun evento FORZATURA_GIACENZA orfano deve comparire in audit.log'
      );

      // 4) Ripristina saveStore ed esegui la spedizione con FORZATURA_GIACENZA:
      //    verifica che sul file audit.log FORZATURA_GIACENZA sia scritto subito prima di CREAZIONE_RIGA
      failStoreWrites = false;
      const okForcedCsm = await fetch(`${base}/api/rows/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Sara',
          partita: 'S-001/26',
          partitaCdm: '001/26',
          data: '2026-11-29',
          specie: 'Vongole Veraci',
          quantitaIngresso: '250',
          caliMorie: '0',
          destinatario: 'Cliente Test',
          _forzaGiacenza: true,
          _passwordForzatura: TEST_UNLOCK,
          _motivoForzatura: 'Eccedenza pesatura confermata post-ripristino disco',
        }),
      });
      assert.equal(okForcedCsm.status, 201);

      const finalLines = fs
        .readFileSync(auditFile, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((l) => JSON.parse(l));
      const lastTwoActions = finalLines.slice(-2).map((e) => e.azione);
      assert.deepEqual(lastTwoActions, ['FORZATURA_GIACENZA', 'CREAZIONE_RIGA']);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('A3 Fallimento scrittura audit post-commit espone systemAlert "Evento audit non scritto" e ritenta tramite buffer fino al successo', async () => {
  const tmpDir = makeTempDir();
  try {
    let failAudit = true;
    const customAuditAppender = async (dir, ev) => {
      if (failAudit) {
        throw new Error('EIO: errore temporaneo scrittura audit.log');
      }
      return appendAuditEvent(dir, ev);
    };

    const { server, port } = await startServer({
      startPort: 15361,
      maxPort: 15370,
      dataDir: tmpDir,
      quiet: true,
      auditAppender: customAuditAppender,
      auditRetryMs: 60,
    });

    try {
      const base = `http://127.0.0.1:${port}`;
      const cr = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Paolo',
          partita: '077/26',
          data: '2026-11-29',
          specie: 'Cozze',
          quantitaIngresso: '300',
          caliMorie: '0',
        }),
      });
      assert.equal(cr.status, 201);

      // Subito dopo il fallimento di audit.log, GET /api/state deve segnalare systemAlert "Evento audit non scritto"
      const stDuringFail = await (await fetch(`${base}/api/state`)).json();
      assert.ok(stDuringFail.systemAlert, 'systemAlert deve essere valorizzato quando audit fallisce');
      assert.match(stDuringFail.systemAlert.message, /Evento audit non scritto/i);

      // Riabilita la scrittura dell'audit e attendi il ciclo del buffer di retry
      failAudit = false;
      await new Promise((r) => setTimeout(r, 180));

      const stRecovered = await (await fetch(`${base}/api/state`)).json();
      assert.equal(stRecovered.systemAlert, null, 'systemAlert deve azzerarsi dopo il retry riuscito');

      const auditFile = path.join(tmpDir, 'audit.log');
      assert.equal(fs.existsSync(auditFile), true);
      const events = fs
        .readFileSync(auditFile, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((l) => JSON.parse(l));
      assert.ok(events.some((e) => e.azione === 'CREAZIONE_RIGA' && e.partita === '077/26'));
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
