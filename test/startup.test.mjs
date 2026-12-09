import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-startup-test-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('1.1 package.json dichiara engines, private, start (senza --watch), dev (con --watch) e test', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  assert.equal(pkg.private, true);
  assert.ok(pkg.engines && pkg.engines.node, 'engines.node deve essere dichiarato');
  assert.ok(!pkg.scripts.start.includes('--watch'), 'scripts.start non deve usare --watch');
  assert.ok(pkg.scripts.dev.includes('--watch'), 'scripts.dev deve usare --watch');
  assert.ok(pkg.scripts.test.includes('--test'), 'scripts.test deve eseguire node --test');
});

test('1.1 startServer si lega solo a 127.0.0.1, scrive .port e risponde su /health', async () => {
  const tmpDir = makeTempDir();
  try {
    const { server, port, host, portFile } = await startServer({
      startPort: 14560,
      maxPort: 14570,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      assert.equal(host, '127.0.0.1');
      assert.equal(server.address().address, '127.0.0.1');
      assert.equal(fs.readFileSync(portFile, 'utf8').trim(), String(port));

      const res = await fetch(`http://127.0.0.1:${port}/health`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.port, port);
    } finally {
      await closeServer(server);
    }
    assert.equal(fs.existsSync(portFile), false, '.port deve essere rimosso alla chiusura');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('1.1 startServer passa automaticamente alla porta successiva se la prima è occupata', async () => {
  const tmpDir = makeTempDir();
  const blocker = http.createServer((_req, res) => res.end('busy'));
  await new Promise((resolve) => blocker.listen(14580, '127.0.0.1', resolve));

  try {
    const { server, port, portFile } = await startServer({
      startPort: 14580,
      maxPort: 14590,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      assert.equal(port, 14581);
      assert.equal(fs.readFileSync(portFile, 'utf8').trim(), '14581');
    } finally {
      await closeServer(server);
    }
  } finally {
    await closeServer(blocker);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('1.1 startServer segnala errore chiaro e scrive .port.err se tutte le porte sono occupate', async () => {
  const tmpDir = makeTempDir();
  const b1 = http.createServer();
  const b2 = http.createServer();
  await new Promise((resolve) => b1.listen(14595, '127.0.0.1', resolve));
  await new Promise((resolve) => b2.listen(14596, '127.0.0.1', resolve));

  try {
    await assert.rejects(
      () =>
        startServer({
          startPort: 14595,
          maxPort: 14596,
          dataDir: tmpDir,
          quiet: true,
        }),
      /occupate/i
    );
    const errFile = path.join(tmpDir, '.port.err');
    assert.equal(fs.existsSync(errFile), true);
    assert.match(fs.readFileSync(errFile, 'utf8'), /14595.*14596/);
  } finally {
    await closeServer(b1);
    await closeServer(b2);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test(
  '1.1 AVVIA_REGISTRO_CLAM.bat mostra messaggio italiano e link download se Node manca',
  { skip: process.platform !== 'win32' },
  () => {
  const batPath = path.join(ROOT_DIR, 'AVVIA_REGISTRO_CLAM.bat');
  // Passiamo solo System32 nel PATH così cmd/where funzionano ma node non viene trovato
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const res = spawnSync('cmd.exe', ['/c', batPath], {
    cwd: ROOT_DIR,
    env: {
      SystemRoot: sysRoot,
      PATH: path.join(sysRoot, 'System32'),
      CLAM_BAT_NONINTERACTIVE: '1',
    },
    encoding: 'utf8',
  });
  assert.equal(res.status, 1);
  assert.match(res.stdout, /Node\.js non risulta installato/i);
  assert.match(res.stdout, /https:\/\/nodejs\.org/i);
});

test(
  '1.1 AVVIA_REGISTRO_CLAM.bat --wait-and-open attende /health prima di procedere',
  { skip: process.platform !== 'win32' },
  async () => {
  const tmpDir = makeTempDir();
  const batPath = path.join(ROOT_DIR, 'AVVIA_REGISTRO_CLAM.bat');
  const { server, port } = await startServer({
    startPort: 14600,
    maxPort: 14605,
    dataDir: tmpDir,
    quiet: true,
  });
  try {
    const res = await new Promise((resolve, reject) => {
      const child = spawn('cmd.exe', ['/c', batPath, '--wait-and-open'], {
        cwd: ROOT_DIR,
        env: {
          ...process.env,
          CLAM_DATA_DIR: tmpDir,
          CLAM_NO_BROWSER: '1',
          CLAM_BAT_NONINTERACTIVE: '1',
        },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
      child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, new RegExp(`http://127\\.0\\.0\\.1:${port}`));
  } finally {
    await closeServer(server);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

