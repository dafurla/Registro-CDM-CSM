import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { startServer, createAppServer } from '../src/server.mjs';
import { loadConfigSync, saveConfig } from '../src/config.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-sec-s7-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

function invokeHandlerWithIp(handler, { method, url, headers = {}, body = '', remoteAddress = '192.168.1.55' }) {
  return new Promise((resolve, reject) => {
    const req = Readable.from(body ? [Buffer.from(body, 'utf8')] : []);
    req.method = method;
    req.url = url;
    req.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    req.socket = { remoteAddress };

    const resHeaders = {};
    let statusCode = 200;
    const chunks = [];
    const res = {
      headersSent: false,
      setHeader(k, v) {
        resHeaders[k.toLowerCase()] = v;
      },
      getHeader(k) {
        return resHeaders[k.toLowerCase()];
      },
      writeHead(code, hdrs = {}) {
        statusCode = code;
        this.headersSent = true;
        for (const [k, v] of Object.entries(hdrs)) {
          resHeaders[k.toLowerCase()] = v;
        }
      },
      end(chunk) {
        this.headersSent = true;
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        resolve({ status: statusCode, headers: resHeaders, text, json });
      },
      once() {},
    };

    Promise.resolve(handler(req, res)).catch(reject);
  });
}

test('S7 Bootstrap admin bloccato da IP LAN non-loopback (403) e protetto da race condition concorrente', async () => {
  const tmpDir = makeTempDir();
  try {
    const cfg = loadConfigSync(tmpDir);
    cfg.rete.abilitaLan = true;
    cfg.rete.richiediAutenticazione = true;
    cfg.rete.consentiHttpInChiaro = true;
    await saveConfig(cfg, tmpDir);

    // 1) Tentativo di bootstrap da postazione LAN remota (192.168.1.55) -> 403
    const app = createAppServer({ dataDir: tmpDir });
    const remoteBoot = await invokeHandlerWithIp(app.requestHandler, {
      method: 'POST',
      url: '/api/auth/bootstrap',
      remoteAddress: '192.168.1.55',
      headers: {
        Host: '192.168.1.10:3456',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        username: 'attacker',
        nomeCompleto: 'Attaccante LAN',
        password: 'PasswordAttaccante1!',
      }),
    });
    assert.equal(remoteBoot.status, 403);
    assert.equal(fs.existsSync(path.join(tmpDir, 'users.json')), false);

    // 2) Due richieste simultanee di bootstrap da loopback (127.0.0.1): esattamente una 201 e una 409 (mai 2 admin)
    const { server, port } = await startServer({ startPort: 15230, maxPort: 15240, dataDir: tmpDir, quiet: true });
    try {
      const [r1, r2] = await Promise.all([
        fetch(`http://127.0.0.1:${port}/api/auth/bootstrap`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'admin1', nomeCompleto: 'Admin Uno', password: 'PasswordSicura1!' }),
        }),
        fetch(`http://127.0.0.1:${port}/api/auth/bootstrap`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'admin2', nomeCompleto: 'Admin Due', password: 'PasswordSicura2!' }),
        }),
      ]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 409]);
      const savedUsers = JSON.parse(fs.readFileSync(path.join(tmpDir, 'users.json'), 'utf8')).users;
      assert.equal(savedUsers.length, 1);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S7 RBAC sola_lettura (403 su forzatura/verify, backups/preview, ack-alert) e rate-limit 429 sulla password di Forzatura', async () => {
  const tmpDir = makeTempDir();
  try {
    const cfg = loadConfigSync(tmpDir);
    cfg.rete.richiediAutenticazione = true;
    await saveConfig(cfg, tmpDir);

    const { server, port } = await startServer({ startPort: 15241, maxPort: 15250, dataDir: tmpDir, quiet: true });
    try {
      const base = `http://127.0.0.1:${port}`;
      const boot = await fetch(`${base}/api/auth/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', nomeCompleto: 'Admin', password: 'PasswordAdmin1!' }),
      });
      const adminTok = (await boot.json()).token;

      // Password oltre 256 caratteri rifiutata
      const hugePwdUser = await fetch(`${base}/api/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
        body: JSON.stringify({
          username: 'troppolunga',
          nomeCompleto: 'Test',
          ruolo: 'sola_lettura',
          password: 'A'.repeat(400),
        }),
      });
      assert.ok(hugePwdUser.status === 400 || hugePwdUser.status === 422);

      for (const u of [
        { username: 'lettore', nomeCompleto: 'Lettore', ruolo: 'sola_lettura', password: 'PasswordRead1!' },
        { username: 'op_cdm', nomeCompleto: 'Operatore CDM', ruolo: 'operatore_cdm', password: 'PasswordCdm1!' },
      ]) {
        const cr = await fetch(`${base}/api/users`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
          body: JSON.stringify(u),
        });
        assert.equal(cr.status, 201);
      }

      const login = async (username, password) => {
        const r = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        });
        return (await r.json()).token;
      };

      const readTok = await login('lettore', 'PasswordRead1!');
      const cdmTok = await login('op_cdm', 'PasswordCdm1!');

      // 1) sola_lettura non può testare /api/forzatura/verify nemmeno omettendo registro -> 403
      const readForz = await fetch(`${base}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readTok}` },
        body: JSON.stringify({ password: 'PasswordRead1!' }),
      });
      assert.equal(readForz.status, 403);

      // 2) sola_lettura non può invocare /api/backups/preview né /api/ack-alert -> 403
      const readPrev = await fetch(`${base}/api/backups/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readTok}` },
        body: JSON.stringify({ rawJson: '{"cdmRows":[],"csmRows":[]}' }),
      });
      assert.equal(readPrev.status, 403);

      const readAck = await fetch(`${base}/api/ack-alert`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${readTok}` },
      });
      assert.equal(readAck.status, 403);

      // 3) Rate-limit anti-forza bruta su /api/forzatura/verify (utente admin): dopo 5 tentativi errati -> 429 con Retry-After
      for (let i = 0; i < 5; i++) {
        const bad = await fetch(`${base}/api/forzatura/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
          body: JSON.stringify({ registro: 'cdm', password: `SBAGLIATA_${i}` }),
        });
        assert.equal(bad.status, 403);
      }
      const locked = await fetch(`${base}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
        body: JSON.stringify({ registro: 'cdm', password: 'PasswordAdmin1!' }),
      });
      assert.equal(locked.status, 429);
      assert.ok(Number(locked.headers.get('retry-after')) >= 1);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
