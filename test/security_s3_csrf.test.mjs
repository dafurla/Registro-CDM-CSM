import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startServer } from '../src/server.mjs';
import { loadConfigSync, saveConfig } from '../src/config.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-sec-s3-'));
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

test('S3 Anti-CSRF: richieste mutanti o API con Origin/Referer/Sec-Fetch-Site estranei rifiutate con 403', async () => {
  const tmpDir = makeTempDir();
  try {
    const { server, port } = await startServer({ startPort: 15150, maxPort: 15160, dataDir: tmpDir, quiet: true });
    try {
      const rowBody = JSON.stringify({
        data: '2026-11-20',
        specie: 'Cozze',
        quantitaIngresso: '100',
        caliMorie: '0',
      });

      // 1) Origin estraneo, porta diversa o "null" (iframe sandboxed) su POST -> 403
      for (const badOrigin of [
        'http://evil.example',
        'https://attacker.test:8443',
        `http://127.0.0.1:${port + 1}`,
        `http://localhost:${port}`, // Host è 127.0.0.1:port, quindi Origin localhost:port è cross-origin
        'null',
      ]) {
        const r = await rawRequest(port, {
          method: 'POST',
          path: '/api/rows/cdm',
          headers: {
            Host: `127.0.0.1:${port}`,
            Origin: badOrigin,
            'Content-Type': 'application/json',
          },
          body: rowBody,
        });
        assert.equal(r.status, 403, `Origin ${badOrigin} deve essere rifiutato con 403`);
      }

      // 2) Endpoint POST senza body (es. ack-alert, rollover, logout) con Sec-Fetch-Site: cross-site o Referer estraneo -> 403
      const crossSiteNoBody = await rawRequest(port, {
        method: 'POST',
        path: '/api/ack-alert',
        headers: {
          Host: `127.0.0.1:${port}`,
          'Sec-Fetch-Site': 'cross-site',
        },
      });
      assert.equal(crossSiteNoBody.status, 403);

      const badReferer = await rawRequest(port, {
        method: 'POST',
        path: '/api/volumes/cdm/rollover',
        headers: {
          Host: `127.0.0.1:${port}`,
          Referer: 'http://evil.example/csrf.html',
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      assert.equal(badReferer.status, 403);

      // 3) Probe cross-origin anche su GET /api/* quando Origin è presente e non coincide -> 403
      const crossGetApi = await rawRequest(port, {
        method: 'GET',
        path: '/api/state',
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: 'http://evil.example',
        },
      });
      assert.equal(crossGetApi.status, 403);

      // 4) Richieste legittime same-origin dal browser (Origin + Referer + Sec-Fetch-Site: same-origin) -> accettate
      const okPost = await rawRequest(port, {
        method: 'POST',
        path: '/api/rows/cdm',
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          Referer: `http://127.0.0.1:${port}/`,
          'Sec-Fetch-Site': 'same-origin',
          'Content-Type': 'application/json',
          'X-Operatore': 'Mario Rossi',
        },
        body: rowBody,
      });
      assert.equal(okPost.status, 201);

      // Navigazione top-level verso '/' da link esterno (GET / con Sec-Fetch-Site: cross-site ma senza Origin) resta consentita
      const navHome = await rawRequest(port, {
        method: 'GET',
        path: '/',
        headers: {
          Host: `127.0.0.1:${port}`,
          'Sec-Fetch-Site': 'cross-site',
          'Sec-Fetch-Mode': 'navigate',
        },
      });
      assert.equal(navHome.status, 200);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S3 Anti-CSRF attivo anche in modalità LAN con cookie di sessione', async () => {
  const tmpDir = makeTempDir();
  try {
    const cfg = loadConfigSync(tmpDir);
    cfg.rete.richiediAutenticazione = true;
    await saveConfig(cfg, tmpDir);

    const { server, port } = await startServer({ startPort: 15161, maxPort: 15170, dataDir: tmpDir, quiet: true });
    try {
      const boot = await fetch(`http://127.0.0.1:${port}/api/auth/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', nomeCompleto: 'Admin', password: 'PasswordSicura1!' }),
      });
      assert.equal(boot.status, 201);
      const cookie = (boot.headers.get('set-cookie') || '').split(';')[0];

      // Tentativo CSRF con cookie valido ma Origin di altra porta / sottodominio LAN -> 403
      const csrfLogout = await rawRequest(port, {
        method: 'POST',
        path: '/api/auth/logout',
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: 'http://intranet.azienda.local:8080',
          Cookie: cookie,
        },
      });
      assert.equal(csrfLogout.status, 403);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
