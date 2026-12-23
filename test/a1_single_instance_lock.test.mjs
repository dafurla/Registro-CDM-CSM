import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-a1-lock-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('A1 Lockfile esclusivo data/.instance.lock: seconda istanza bloccata, lock stantio ripulito e rimozione alla chiusura', async () => {
  const tmpDir = makeTempDir();
  try {
    const lockFile = path.join(tmpDir, '.instance.lock');

    // 1) Pre-semina un lockfile stantio con PID inesistente (99999999): deve essere ripulito automaticamente
    fs.writeFileSync(
      lockFile,
      JSON.stringify({
        instanceId: 'stale-id',
        pid: 99999999,
        hostname: os.hostname(),
        port: 15300,
        protocol: 'http',
        timestamp: '2026-01-01T00:00:00.000Z',
      }),
      'utf8'
    );

    const first = await startServer({
      startPort: 15300,
      maxPort: 15310,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      assert.equal(fs.existsSync(lockFile), true, '.instance.lock deve esistere mentre il server è attivo');
      const lockContent = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      assert.equal(lockContent.pid, process.pid);
      assert.equal(lockContent.port, first.port);
      assert.equal(typeof lockContent.hostname, 'string');
      assert.equal(typeof lockContent.timestamp, 'string');

      // 2) Seconda istanza sulla stessa cartella dati: DEVE fallire senza fare fallback su first.port + 1
      await assert.rejects(
        () =>
          startServer({
            startPort: first.port,
            maxPort: first.port + 10,
            dataDir: tmpDir,
            quiet: true,
          }),
        (err) => {
          assert.match(err.message, /Il programma è già in esecuzione/i);
          assert.match(err.message, new RegExp(`http://127\\.0\\.0\\.1:${first.port}`));
          return true;
        }
      );

      // .port.err contiene il messaggio chiaro e .instance.lock + .port della prima istanza sono intatti
      const errFile = path.join(tmpDir, '.port.err');
      assert.equal(fs.existsSync(errFile), true);
      assert.match(fs.readFileSync(errFile, 'utf8'), /Il programma è già in esecuzione/i);
      assert.equal(fs.existsSync(lockFile), true);
      assert.equal(fs.readFileSync(first.portFile, 'utf8').trim(), String(first.port));

      // 3) Processo CLI separato (node src/server.mjs) sulla stessa cartella dati esce con codice != 0
      const cliRes = spawnSync(process.execPath, [path.join(ROOT_DIR, 'src', 'server.mjs')], {
        cwd: ROOT_DIR,
        env: {
          ...process.env,
          CLAM_DATA_DIR: tmpDir,
          PORT: String(first.port),
        },
        encoding: 'utf8',
      });
      assert.notEqual(cliRes.status, 0);
      assert.match(cliRes.stderr, /Il programma è già in esecuzione/i);

      // 4) Su Windows: AVVIA_REGISTRO_CLAM.bat rileva istanza già attiva e reindirizza sull'URL esistente senza errore generico
      if (process.platform === 'win32') {
        const batRes = spawnSync('cmd.exe', ['/c', path.join(ROOT_DIR, 'AVVIA_REGISTRO_CLAM.bat')], {
          cwd: ROOT_DIR,
          env: {
            ...process.env,
            CLAM_DATA_DIR: tmpDir,
            CLAM_NO_BROWSER: '1',
            CLAM_BAT_NONINTERACTIVE: '1',
          },
          encoding: 'utf8',
        });
        assert.equal(batRes.status, 0, `Output bat: ${batRes.stdout}\n${batRes.stderr}`);
        assert.match(batRes.stdout, new RegExp(`http://127\\.0\\.0\\.1:${first.port}`));
        assert.doesNotMatch(batRes.stdout, /arrestato con codice di errore/i);
      }
    } finally {
      await closeServer(first.server);
    }

    // 5) Alla chiusura della prima istanza il lockfile deve sparire
    assert.equal(fs.existsSync(lockFile), false, '.instance.lock deve essere rimosso alla chiusura');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
