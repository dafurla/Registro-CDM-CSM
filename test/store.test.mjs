import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadStoreWithMeta,
  saveStore,
  createPreMigrationBackup,
  MAX_DAILY_BACKUPS,
} from '../src/store.mjs';
import { startServer } from '../src/server.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-store-test-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('1.2 Scrittura atomica senza file .tmp residui e backup giornaliero unico per giornata', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [{ id: 'r1', partita: '001/26', specie: 'Cozze' }];

    const day1Morning = new Date(2026, 10, 30, 8, 30, 0);
    await saveStore(state, tmpDir, { now: day1Morning });

    // Seconda scrittura nello stesso giorno: il backup giornaliero contiene lo stato iniziale del giorno
    state.cdmRows.push({ id: 'r2', partita: '002/26', specie: 'Fasolari' });
    const day1Afternoon = new Date(2026, 10, 30, 15, 45, 0);
    await saveStore(state, tmpDir, { now: day1Afternoon });

    const rootEntries = fs.readdirSync(tmpDir);
    assert.equal(
      rootEntries.some((f) => f.endsWith('.tmp')),
      false,
      'Nessun file temporaneo .tmp deve rimanere nella cartella data/'
    );

    const backupFile = path.join(tmpDir, 'backup', 'archivio_clam_2026-11-30.json');
    assert.equal(fs.existsSync(backupFile), true);

    // Lo stato attuale ha 2 righe, mentre il backup di inizio giornata conserva lo stato pre-prima modifica
    const currentOnDisk = JSON.parse(fs.readFileSync(path.join(tmpDir, 'archivio_clam.json'), 'utf8'));
    assert.equal(currentOnDisk.cdmRows.length, 2);
    const dailySnap = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
    assert.ok(Array.isArray(dailySnap.cdmRows));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('1.2 Rotazione backup giornalieri conserva gli ultimi 30 senza toccare i backup pre-migrazione', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    const preMigPath = await createPreMigrationBackup(tmpDir, 'v1_to_v2', new Date(2026, 0, 1, 9, 0, 0));
    assert.ok(preMigPath && fs.existsSync(preMigPath));

    // Simula 35 giorni consecutivi di scritture
    for (let d = 1; d <= 35; d++) {
      const simDate = new Date(2026, 2, d, 10, 0, 0); // Marzo + inizio Aprile 2026
      state.version = 1;
      await saveStore(state, tmpDir, { now: simDate });
    }

    const backupDir = path.join(tmpDir, 'backup');
    const files = fs.readdirSync(backupDir);
    const dailyFiles = files.filter((f) => /^archivio_clam_\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();

    assert.equal(dailyFiles.length, MAX_DAILY_BACKUPS);
    assert.equal(dailyFiles.includes('archivio_clam_2026-03-01.json'), false, 'I primi 5 giorni devono essere ruotati');
    assert.equal(dailyFiles.includes('archivio_clam_2026-03-06.json'), true, 'Il 6° giorno deve essere conservato');
    assert.equal(fs.existsSync(preMigPath), true, 'Il backup pre-migrazione deve rimanere intatto');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('1.2 Ripristino automatico da JSON corrotto con backup valido + conservazione file danneggiato + avviso UI', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [{ id: 'keep-me', partita: '099/26', specie: 'Ostriche', quantitaUscita: '500' }];
    await saveStore(state, tmpDir, { now: new Date(2026, 10, 29, 12, 0, 0) });
    // Forza un backup aggiornato del giorno successivo così il backup contiene keep-me
    await saveStore(state, tmpDir, { now: new Date(2026, 10, 30, 12, 0, 0) });

    // Corrompi archivio_clam.json simulando interruzione di corrente
    const dbFile = path.join(tmpDir, 'archivio_clam.json');
    const brokenPayload = '{"version":1,"cdmRows":[{"partita":"TRONCATO';
    fs.writeFileSync(dbFile, brokenPayload, 'utf8');

    const { server, port } = await startServer({
      startPort: 14610,
      maxPort: 14620,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/state`);
      assert.equal(res.status, 200);
      const body = await res.json();

      assert.ok(body.systemAlert, 'Deve esserci un avviso di sistema per l’operatore');
      assert.equal(body.systemAlert.code, 'CORRUPT_RESTORED');
      assert.equal(body.cdmRows.length, 1);
      assert.equal(body.cdmRows[0].partita, '099/26');

      // Verifica che il file corrotto NON sia stato perso ma rinominato/conservato intatto
      const savedCorruptPath = path.join(tmpDir, body.systemAlert.corruptedSavedAs);
      assert.equal(fs.existsSync(savedCorruptPath), true);
      assert.equal(fs.readFileSync(savedCorruptPath, 'utf8'), brokenPayload);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('1.2 Se JSON è corrotto e non esistono backup, non sovrascrive il file e blocca scritture automatiche', async () => {
  const tmpDir = makeTempDir();
  try {
    const dbFile = path.join(tmpDir, 'archivio_clam.json');
    const brokenPayload = '<<<FILE DANNEGGIATO SENZA BACKUP>>>';
    fs.writeFileSync(dbFile, brokenPayload, 'utf8');

    const { server, port } = await startServer({
      startPort: 14625,
      maxPort: 14635,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      const stateRes = await fetch(`http://127.0.0.1:${port}/api/state`);
      const stateBody = await stateRes.json();
      assert.equal(stateBody.readOnlyCorrupt, true);
      assert.equal(stateBody.systemAlert.code, 'CORRUPT_NO_BACKUP');

      // Tentativo di PUT automatico dal client: deve rispondere 409 e NON toccare il file danneggiato
      const putRes = await fetch(`http://127.0.0.1:${port}/api/state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cdmRows: [] }),
      });
      assert.equal(putRes.status, 409);
      assert.equal(fs.readFileSync(dbFile, 'utf8'), brokenPayload);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('1.2 Serializzazione scritture concorrenti: 20 POST simultanee non perdono alcuna riga', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [];
    await saveStore(state, tmpDir);

    const { server, port } = await startServer({
      startPort: 14640,
      maxPort: 14650,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      const requests = Array.from({ length: 20 }, (_, i) =>
        fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
          body: JSON.stringify({
            partita: `${String(i + 1).padStart(3, '0')}/26`,
            data: '2026-11-30',
            specie: 'Vongole Veraci',
            quantitaIngresso: '100',
            caliMorie: '0',
            quantitaUscita: '100',
          }),
        }).then((r) => r.json())
      );

      const results = await Promise.all(requests);
      assert.equal(results.every((r) => r.ok), true);

      const persisted = JSON.parse(fs.readFileSync(path.join(tmpDir, 'archivio_clam.json'), 'utf8'));
      assert.equal(persisted.cdmRows.length, 20);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
