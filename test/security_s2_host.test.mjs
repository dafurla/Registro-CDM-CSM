import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startServer } from '../src/server.mjs';
import { loadConfigSync, saveConfig } from '../src/config.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-sec-s2-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

function rawRequest(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test('S2 Modalità locale senza login: Host estranei (DNS rebinding) rifiutati con 421, host locali accettati', async () => {
  const tmpDir = makeTempDir();
  try {
    const { server, port } = await startServer({ startPort: 15120, maxPort: 15130, dataDir: tmpDir, quiet: true });
    try {
      for (const host of [`evil.example:${port}`, `attacker.test`, `127.0.0.1.nip.io:${port}`]) {
        for (const reqPath of ['/', '/api/state', '/api/backup']) {
          const r = await rawRequest(port, { path: reqPath, headers: { Host: host } });
          assert.equal(r.status, 421, `Host ${host} su ${reqPath} deve essere rifiutato`);
          assert.match(r.json?.error || '', /host/i);
        }
        const w = await rawRequest(port, {
          method: 'POST',
          path: '/api/rows/cdm',
          headers: { Host: host, 'Content-Type': 'application/json' },
          body: JSON.stringify({ data: '2026-11-20', specie: 'Cozze', quantitaIngresso: '10', caliMorie: '0' }),
        });
        assert.equal(w.status, 421);
      }

      for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`, `[::1]:${port}`, '127.0.0.1']) {
        const r = await rawRequest(port, { path: '/api/state', headers: { Host: host } });
        assert.equal(r.status, 200, `Host ${host} deve essere accettato`);
      }
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S2 Con autenticazione attiva (LAN) i nomi host della rete restano ammessi', async () => {
  const tmpDir = makeTempDir();
  try {
    const cfg = loadConfigSync(tmpDir);
    cfg.rete.richiediAutenticazione = true;
    await saveConfig(cfg, tmpDir);
    const { server, port } = await startServer({ startPort: 15131, maxPort: 15140, dataDir: tmpDir, quiet: true });
    try {
      const r = await rawRequest(port, { path: '/api/auth/status', headers: { Host: `pc-ufficio.local:${port}` } });
      assert.equal(r.status, 200);
      const s = await rawRequest(port, { path: '/api/state', headers: { Host: `pc-ufficio:${port}` } });
      assert.equal(s.status, 401);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
