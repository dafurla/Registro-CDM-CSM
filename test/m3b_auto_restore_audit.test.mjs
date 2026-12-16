import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { loadStoreWithMeta, saveStore } from '../src/store.mjs';
import { verifyAuditChain } from '../src/audit.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-m3b-test-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('M3b.1 Selezione backup: preferisce data/ora nel nome file (intraday > giornaliero) rispetto a mtime alterato e scarta backup corrotti', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state: base } = loadStoreWithMeta(tmpDir);
    base.cdmRows = [];
    base.csmRows = [];
    await saveStore(base, tmpDir);

    const backupDir = path.join(tmpDir, 'backup');
    fs.mkdirSync(backupDir, { recursive: true });
    // Pulisce eventuali backup automatici iniziali
    for (const f of fs.readdirSync(backupDir)) {
      fs.unlinkSync(path.join(backupDir, f));
    }

    const makeSnap = (partitaList, updatedAtIso) => ({
      ...structuredClone(base),
      updatedAt: updatedAtIso,
      cdmRows: partitaList.map((p, idx) => ({
        id: `id-${idx + 1}`,
        partita: p,
        data: '2026-04-15',
        specie: 'Vongole Veraci',
        quantitaIngresso: '100',
        quantitaIngressoGrams: 100000,
        caliMorie: '0',
        caliMorieGrams: 0,
        quantitaUscita: '100',
        quantitaUscitaGrams: 100000,
        rowVersion: 1,
      })),
    });

    const oldDaily = path.join(backupDir, 'archivio_clam_2026-04-10.json');
    const sameDayDaily = path.join(backupDir, 'archivio_clam_2026-04-15.json');
    const sameDayIntraday = path.join(backupDir, 'archivio_clam_2026-04-15_143000.json');
    const newerCorruptIntraday = path.join(backupDir, 'archivio_clam_2026-04-15_180000.json');

    fs.writeFileSync(oldDaily, JSON.stringify(makeSnap(['001/26'], '2026-04-10T08:00:00.000Z'), null, 2), 'utf8');
    fs.writeFileSync(
      sameDayDaily,
      JSON.stringify(makeSnap(['001/26', '002/26'], '2026-04-15T07:00:00.000Z'), null, 2),
      'utf8'
    );
    fs.writeFileSync(
      sameDayIntraday,
      JSON.stringify(makeSnap(['001/26', '002/26', '003/26'], '2026-04-15T12:30:00.000Z'), null, 2),
      'utf8'
    );
    fs.writeFileSync(newerCorruptIntraday, '<<<BACKUP INTRADAY TRONCATO>>>', 'utf8');

    // Altera mtime: il vecchio backup del 10 aprile ha mtime più recente (es. copiato a mano)
    const oldTime = new Date('2026-04-15T12:30:00.000Z');
    const touchedFutureTime = new Date('2026-04-20T19:00:00.000Z');
    fs.utimesSync(sameDayDaily, oldTime, oldTime);
    fs.utimesSync(sameDayIntraday, oldTime, oldTime);
    fs.utimesSync(oldDaily, touchedFutureTime, touchedFutureTime);

    // Corrompe l'archivio principale
    fs.writeFileSync(path.join(tmpDir, 'archivio_clam.json'), '{"corrotto":', 'utf8');

    const loaded = loadStoreWithMeta(tmpDir);
    assert.equal(loaded.readOnlyCorrupt, false);
    assert.ok(loaded.systemAlert);
    assert.equal(loaded.systemAlert.code, 'CORRUPT_RESTORED');
    assert.equal(
      loaded.systemAlert.restoredFrom,
      'archivio_clam_2026-04-15_143000.json',
      'Deve scegliere lo snapshot intraday valido più recente per data nel nome file, ignorando mtime più recente su file datato 2026-04-10'
    );
    assert.equal(loaded.state.cdmRows.length, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M3b.2 Avvio con archivio corrotto scrive RIPRISTINO_AUTOMATICO_AVVIO in audit, preserva catena/integrità e segnala ore/righe perse in UI', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state: init } = loadStoreWithMeta(tmpDir);
    init.cdmRows = [];
    init.csmRows = [];
    await saveStore(init, tmpDir);

    // Fase 1: Avvia il server e crea 4 righe CDM (registrate nell'audit log)
    const srv1 = await startServer({
      startPort: 15515,
      maxPort: 15520,
      dataDir: tmpDir,
      quiet: true,
    });
    let twoRowSnapshotRaw = null;
    try {
      for (let i = 1; i <= 4; i++) {
        const res = await fetch(`http://127.0.0.1:${srv1.port}/api/rows/cdm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
          body: JSON.stringify({
            partita: `00${i}/26`,
            data: '2026-04-15',
            specie: 'Vongole Veraci',
            quantitaIngresso: '200',
            caliMorie: '10',
            quantitaUscita: '190',
          }),
        });
        assert.equal(res.status, 201);
        if (i === 2) {
          twoRowSnapshotRaw = fs.readFileSync(path.join(tmpDir, 'archivio_clam.json'), 'utf8');
        }
      }
    } finally {
      await closeServer(srv1.server);
    }

    // Prepariamo un unico backup valido di 5 ore fa contenente solo le prime 2 righe (2 righe e ~5 ore perse)
    const backupDir = path.join(tmpDir, 'backup');
    fs.mkdirSync(backupDir, { recursive: true });
    for (const f of fs.readdirSync(backupDir)) {
      fs.unlinkSync(path.join(backupDir, f));
    }
    const fiveHoursAgoIso = new Date(Date.now() - 5 * 3600 * 1000).toISOString();
    const snapObj = JSON.parse(twoRowSnapshotRaw);
    snapObj.updatedAt = fiveHoursAgoIso;
    const backupName = 'archivio_clam_2026-04-15_090000.json';
    fs.writeFileSync(path.join(backupDir, backupName), JSON.stringify(snapObj, null, 2) + '\n', 'utf8');

    // Corrompiamo archivio_clam.json
    const dbFile = path.join(tmpDir, 'archivio_clam.json');
    fs.writeFileSync(dbFile, '{"schemaVersion":4,"cdmRows":[<<<CORROTTO>>>', 'utf8');

    // Fase 2: Riavvia il server -> deve ripristinare automaticamente e scrivere RIPRISTINO_AUTOMATICO_AVVIO
    const srv2 = await startServer({
      startPort: 15521,
      maxPort: 15525,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      const stateRes = await fetch(`http://127.0.0.1:${srv2.port}/api/state`);
      assert.equal(stateRes.status, 200);
      const stateBody = await stateRes.json();

      assert.ok(stateBody.systemAlert);
      assert.equal(stateBody.systemAlert.code, 'CORRUPT_RESTORED');
      assert.equal(stateBody.systemAlert.restoredFrom, backupName);
      assert.ok(stateBody.systemAlert.corruptedSavedAs.startsWith('archivio_clam.corrotto_'));
      assert.equal(stateBody.systemAlert.rowsBefore, 4);
      assert.equal(stateBody.systemAlert.rowsAfter, 2);
      assert.equal(stateBody.systemAlert.estimatedRowsLost, 2);
      assert.ok(
        typeof stateBody.systemAlert.estimatedHoursLost === 'number' &&
          stateBody.systemAlert.estimatedHoursLost >= 4.5,
        `Attese >= 4.5 ore potenzialmente perse, ottenuto: ${stateBody.systemAlert.estimatedHoursLost}`
      );
      assert.match(stateBody.systemAlert.message, /2 righe/);
      assert.match(stateBody.systemAlert.message, /ore/);

      // Verifica evento audit RIPRISTINO_AUTOMATICO_AVVIO
      const auditRes = await fetch(`http://127.0.0.1:${srv2.port}/api/audit?limit=20`);
      assert.equal(auditRes.status, 200);
      const auditBody = await auditRes.json();
      const autoEv = auditBody.events.find((e) => e.azione === 'RIPRISTINO_AUTOMATICO_AVVIO');
      assert.ok(autoEv, 'Deve essere registrato un evento audit RIPRISTINO_AUTOMATICO_AVVIO');
      assert.equal(autoEv.dettagli.backupFile, backupName);
      assert.equal(autoEv.dettagli.corruptedSavedAs, stateBody.systemAlert.corruptedSavedAs);
      assert.equal(autoEv.dettagli.rowsBefore, 4);
      assert.equal(autoEv.dettagli.rowsAfter, 2);
      assert.equal(autoEv.dettagli.estimatedRowsLost, 2);

      // Verifica catena di hash e integrità bidirezionale post-ripristino automatico
      const chain = await verifyAuditChain(tmpDir);
      assert.equal(chain.ok, true, `Catena audit non valida: ${chain.errors.join('; ')}`);

      const integRes = await fetch(`http://127.0.0.1:${srv2.port}/api/system/verify-integrity`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(integRes.status, 200);
      const integBody = await integRes.json();
      assert.equal(integBody.report.ok, true, `Integrità fallita dopo auto-restore: ${integBody.report.errors.join('; ')}`);
    } finally {
      await closeServer(srv2.server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
