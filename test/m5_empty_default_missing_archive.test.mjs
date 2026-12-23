import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { createInitialData, loadStoreWithMeta, normalizeStoreShape } from '../src/store.mjs';

function makeTempDir(prefix = 'clam-m5-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('M5.1 createInitialData() e primo avvio producono un archivio VUOTO (cataloghi predefiniti presenti, zero righe demo)', async () => {
  const init = normalizeStoreShape(createInitialData());
  assert.deepEqual(init.cdmRows, [], 'cdmRows deve essere vuoto di default');
  assert.deepEqual(init.csmRows, [], 'csmRows deve essere vuoto di default');
  assert.equal(Boolean(init.demoMode), false);
  assert.ok(init.specie.length >= 10, 'I cataloghi specie predefiniti devono essere presenti');
  assert.ok(init.destinatari.length >= 3, 'I destinatari predefiniti devono essere presenti');

  const tmpDir = makeTempDir();
  try {
    const { server, port } = await startServer({
      startPort: 15550,
      maxPort: 15553,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/state`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.cdmRows.length, 0, 'Primo avvio ufficiale non deve seminare righe CDM fittizie');
      assert.equal(body.csmRows.length, 0, 'Primo avvio ufficiale non deve seminare righe CSM fittizie');
      assert.equal(body.demoMode, false);
      assert.equal(body.readOnlyCorrupt, false);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M5.2 Modalità demo esplicita (CLAM_DEMO=1 / --demo / { demo: true }) espone demoMode=true e dicitura DEMO nelle partite e in UI', async () => {
  const prevEnv = process.env.CLAM_DEMO;
  const tmpDir = makeTempDir('clam-m5-demo-');
  try {
    process.env.CLAM_DEMO = '1';
    const { server, port } = await startServer({
      startPort: 15554,
      maxPort: 15557,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      const stRes = await fetch(`http://127.0.0.1:${port}/api/state`);
      assert.equal(stRes.status, 200);
      const stBody = await stRes.json();
      assert.equal(stBody.demoMode, true);
      assert.ok(stBody.cdmRows.length >= 3);
      assert.ok(stBody.csmRows.length >= 4);
      assert.equal(
        stBody.cdmRows.every((r) => /DEMO/i.test(r.partita)),
        true,
        'Tutte le partite CDM demo devono riportare la dicitura DEMO'
      );
      assert.equal(
        stBody.csmRows.every((r) => /DEMO/i.test(r.partita)),
        true,
        'Tutte le partite CSM demo devono riportare la dicitura DEMO'
      );

      const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
      const htmlText = await htmlRes.text();
      assert.match(htmlText, /demoModeBanner/);
      assert.match(htmlText, /DEMO/);
    } finally {
      await closeServer(server);
    }
  } finally {
    if (prevEnv === undefined) delete process.env.CLAM_DEMO;
    else process.env.CLAM_DEMO = prevEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M5.3 Archivio mancante con audit.log non vuoto: NON crea nuovo archivio, attiva readOnlyCorrupt e avvisa in UI', async () => {
  const tmpDir = makeTempDir('clam-m5-missing-audit-');
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'audit.log'),
      JSON.stringify({
        id: 'ev-1',
        timestamp: '2026-04-15T10:00:00.000Z',
        utente: 'Mario Rossi',
        azione: 'CREAZIONE_RIGA',
        registro: 'cdm',
        idRiga: 'r-1',
        partita: '001/26',
      }) + '\n',
      'utf8'
    );

    const { server, port } = await startServer({
      startPort: 15558,
      maxPort: 15561,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      assert.equal(
        fs.existsSync(path.join(tmpDir, 'archivio_clam.json')),
        false,
        'NON deve creare un nuovo archivio_clam.json vuoto quando esiste già audit.log'
      );

      const stRes = await fetch(`http://127.0.0.1:${port}/api/state`);
      const stBody = await stRes.json();
      assert.equal(stBody.readOnlyCorrupt, true);
      assert.ok(stBody.systemAlert);
      assert.match(stBody.systemAlert.message, /Archivio mancante/i);
      assert.match(stBody.systemAlert.message, /ripristina un backup/i);

      // Tentativo di creazione riga -> bloccato 409 in sola lettura
      const postRes = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({
          partita: '001/26',
          data: '2026-04-15',
          specie: 'Cozze',
          quantitaIngresso: '100',
          caliMorie: '0',
        }),
      });
      assert.equal(postRes.status, 409);
      assert.equal(fs.existsSync(path.join(tmpDir, 'archivio_clam.json')), false);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M5.4 Archivio mancante con backup presenti in data/backup/: NON crea nuovo archivio ed entra in sola lettura', async () => {
  const tmpDir = makeTempDir('clam-m5-missing-bk-');
  try {
    const backupDir = path.join(tmpDir, 'backup');
    fs.mkdirSync(backupDir, { recursive: true });
    const sampleSnap = createInitialData({ demo: true });
    fs.writeFileSync(
      path.join(backupDir, 'archivio_clam_2026-04-14.json'),
      JSON.stringify(sampleSnap, null, 2),
      'utf8'
    );

    const loaded = loadStoreWithMeta(tmpDir);
    assert.equal(loaded.readOnlyCorrupt, true);
    assert.ok(loaded.systemAlert);
    assert.match(loaded.systemAlert.message, /Archivio mancante/i);
    assert.match(loaded.systemAlert.message, /ripristina un backup/i);
    assert.equal(
      fs.existsSync(path.join(tmpDir, 'archivio_clam.json')),
      false,
      'NON deve scrivere archivio_clam.json se mancano i dati ma esistono backup'
    );

    const { server, port } = await startServer({
      startPort: 15562,
      maxPort: 15565,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      const stBody = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
      assert.equal(stBody.readOnlyCorrupt, true);
      assert.match(stBody.systemAlert.message, /Archivio mancante/i);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
