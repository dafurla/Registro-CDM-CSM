import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { startServer, installProcessSignalAndErrorHandlers } from '../src/server.mjs';
import { saveStore, loadStoreWithMeta, withStoreLock } from '../src/store.mjs';
import { runIntegrityCheck } from '../src/integrity.mjs';

function makeTempDir(prefix = 'clam-m8-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('M8.1 Errore su stream file statico (pre-header 404/500 e mid-stream) e clientError 400 non terminano il processo', async () => {
  const tmpDir = makeTempDir('clam-m8-stream-');
  let streamMode = 'enoent';
  const customStaticStreamFactory = (filePath) => {
    if (streamMode === 'normal') {
      return fs.createReadStream(filePath);
    }
    const pt = new PassThrough();
    if (streamMode === 'enoent') {
      process.nextTick(() => {
        const e = new Error('File sparito prima della lettura');
        e.code = 'ENOENT';
        pt.emit('error', e);
      });
    } else if (streamMode === 'eio') {
      process.nextTick(() => {
        const e = new Error('Errore disco durante apertura');
        e.code = 'EIO';
        pt.emit('error', e);
      });
    } else if (streamMode === 'midstream') {
      process.nextTick(() => {
        pt.emit('open', 99);
        pt.write(Buffer.from('<!DOCTYPE html><html>parziale'));
        setTimeout(() => {
          const e = new Error('File rimosso a metà streaming');
          e.code = 'EIO';
          pt.emit('error', e);
        }, 15);
      });
    }
    return pt;
  };

  try {
    const started = await startServer({
      startPort: 15615,
      maxPort: 15620,
      dataDir: tmpDir,
      quiet: true,
      staticStreamFactory: customStaticStreamFactory,
    });
    const base = `http://127.0.0.1:${started.port}`;
    try {
      // 1) ENOENT prima dell'invio header -> 404 pulito, processo vivo
      streamMode = 'enoent';
      const r404 = await fetch(`${base}/styles.css`);
      assert.equal(r404.status, 404);

      // 2) EIO prima dell'invio header -> 500 pulito, processo vivo
      streamMode = 'eio';
      const r500 = await fetch(`${base}/styles.css`);
      assert.equal(r500.status, 500);

      // 3) Errore mid-stream dopo invio header -> connessione chiusa senza crash del processo
      streamMode = 'midstream';
      try {
        const rMid = await fetch(`${base}/index.html`);
        await rMid.text();
      } catch {
        // Atteso reset/troncamento lato client quando res.destroy() interrompe lo stream rotto
      }

      // Il server DEVE essere ancora vivo e funzionante
      streamMode = 'normal';
      const health = await fetch(`${base}/health`);
      assert.equal(health.status, 200);

      // 4) clientError: richiesta HTTP grezza malformata su socket TCP -> 400 Bad Request + chiusura socket
      const rawResp = await new Promise((resolve, reject) => {
        const sock = net.createConnection({ host: '127.0.0.1', port: started.port }, () => {
          sock.write('RICHIESTA_NON_HTTP \x00 BAD\r\n\r\n');
        });
        const chunks = [];
        sock.on('data', (c) => chunks.push(c));
        sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        sock.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
        sock.on('error', reject);
      });
      assert.match(rawResp, /^HTTP\/1\.1 400 Bad Request/);
    } finally {
      await closeServer(started.server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M8.2 Shutdown graceful durante una scrittura in corso: attende il completamento del lock senza corrompere archivio o audit e rimuove .instance.lock', async () => {
  const tmpDir = makeTempDir('clam-m8-shutdown-');
  let notifyWriteEntered;
  const writeEnteredPromise = new Promise((resolve) => {
    notifyWriteEntered = resolve;
  });

  const slowStoreSaver = async (data, dir, opts) => {
    notifyWriteEntered();
    await new Promise((r) => setTimeout(r, 220));
    return await saveStore(data, dir, opts);
  };

  try {
    const started = await startServer({
      startPort: 15621,
      maxPort: 15625,
      dataDir: tmpDir,
      quiet: true,
      storeSaver: slowStoreSaver,
    });
    assert.equal(typeof started.shutdown, 'function', 'startServer deve esporre shutdown() graceful');
    const base = `http://127.0.0.1:${started.port}`;

    // Avvia scrittura lenta e, appena entra in saveStore, lancia lo shutdown graceful
    const inflightPost = fetch(`${base}/api/rows/cdm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
      body: JSON.stringify({
        partita: '001/26',
        data: '2026-04-15',
        specie: 'Vongole Veraci',
        quantitaIngresso: '250',
        caliMorie: '10',
      }),
    });

    await writeEnteredPromise;
    const shutdownPromise = started.shutdown({ reason: 'SIGTERM', timeoutMs: 5000 });

    const [postRes] = await Promise.all([inflightPost, shutdownPromise]);
    assert.equal(postRes.status, 201, 'La scrittura già in corso deve completarsi prima dell’uscita');

    // Lockfile rimosso e archivio + audit perfettamente integri su disco
    assert.equal(fs.existsSync(path.join(tmpDir, '.instance.lock')), false);
    const { state, readOnlyCorrupt } = loadStoreWithMeta(tmpDir);
    assert.equal(readOnlyCorrupt, false);
    assert.equal(state.cdmRows.length, 1);
    assert.equal(state.cdmRows[0].partita, '001/26');

    const integ = await runIntegrityCheck({ state, dataDir: tmpDir });
    assert.equal(integ.ok, true, `Integrità post-shutdown fallita: ${integ.errors.join(' | ')}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M8.3 Handler uncaughtException in sottoprocesso: drena il lock, rimuove .instance.lock ed esce con codice != 0', async () => {
  const tmpDir = makeTempDir('clam-m8-fatal-');
  const serverModuleUrl = new URL('../src/server.mjs', import.meta.url).href;
  const storeModuleUrl = new URL('../src/store.mjs', import.meta.url).href;

  const childScript = `
    import { startServer, installProcessSignalAndErrorHandlers } from ${JSON.stringify(serverModuleUrl)};
    import { withStoreLock, saveStore, loadStoreWithMeta } from ${JSON.stringify(storeModuleUrl)};

    const dataDir = process.env.TEST_M8_DATADIR;
    const started = await startServer({ startPort: 15626, maxPort: 15630, dataDir, quiet: true });
    installProcessSignalAndErrorHandlers({ shutdownFn: started.shutdown });

    // Avvia un salvataggio nel lock dello store prima dell'eccezione non catturata
    withStoreLock(dataDir, async () => {
      await new Promise((r) => setTimeout(r, 120));
      const { state } = loadStoreWithMeta(dataDir);
      state.operatori = ['SalvatoPrimaDiUscire'];
      await saveStore(state, dataDir);
    });

    setTimeout(() => {
      throw new Error('BOOM_UNCAUGHT_TEST');
    }, 20);
  `;

  try {
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', childScript], {
        env: { ...process.env, TEST_M8_DATADIR: tmpDir },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (d) => {
        stderr += d.toString('utf8');
      });
      child.on('error', reject);
      child.on('exit', (code) => resolve({ code, stderr }));
    });

    assert.notEqual(result.code, 0, 'Il processo deve terminare con codice != 0 su uncaughtException');
    assert.match(result.stderr, /BOOM_UNCAUGHT_TEST/);
    assert.equal(
      fs.existsSync(path.join(tmpDir, '.instance.lock')),
      false,
      'Lo shutdown d’emergenza deve rimuovere data/.instance.lock'
    );
    const { state, readOnlyCorrupt } = loadStoreWithMeta(tmpDir);
    assert.equal(readOnlyCorrupt, false);
    assert.deepEqual(state.operatori, ['SalvatoPrimaDiUscire']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
