import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { createDefaultConfig, saveConfig } from '../src/config.mjs';
import { createInitialData, saveStore } from '../src/store.mjs';
import { validateNewUserPayload, saveUsers } from '../src/auth.mjs';
import { readAuditEvents } from '../src/audit.mjs';
import { saveForzaturaUnlockPasswordSync } from '../src/forzatura.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-a6-https-'));
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

// Generatore X.509 v3 self-signed puro Node.js (ASN.1 DER + crypto built-in, zero dipendenze esterne / zero openssl CLI)
function derLen(len) {
  if (len < 128) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function derNode(tag, contentBuf) {
  return Buffer.concat([Buffer.from([tag]), derLen(contentBuf.length), contentBuf]);
}
function derSeq(...items) {
  return derNode(0x30, Buffer.concat(items));
}
function derSet(...items) {
  return derNode(0x31, Buffer.concat(items));
}
function derOid(oidNums) {
  const bytes = [40 * oidNums[0] + oidNums[1]];
  for (let i = 2; i < oidNums.length; i++) {
    let v = oidNums[i];
    const stack = [v & 0x7f];
    v >>= 7;
    while (v > 0) {
      stack.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    bytes.push(...stack);
  }
  return derNode(0x06, Buffer.from(bytes));
}
function derUtcTime(date) {
  const pad = (n) => String(n).padStart(2, '0');
  const yy = pad(date.getUTCFullYear() % 100);
  const str = `${yy}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derNode(0x17, Buffer.from(str, 'ascii'));
}

function generateSelfSignedTlsPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });

  // sha256WithRSAEncryption = 1.2.840.113549.1.1.11
  const sigAlg = derSeq(derOid([1, 2, 840, 113549, 1, 1, 11]), Buffer.from([0x05, 0x00]));
  // CN = 127.0.0.1 (OID 2.5.4.3)
  const cnAttr = derSeq(derOid([2, 5, 4, 3]), derNode(0x0c, Buffer.from('127.0.0.1', 'utf8')));
  const name = derSeq(derSet(cnAttr));

  const now = new Date();
  const notBefore = new Date(now.getTime() - 3600 * 1000);
  const notAfter = new Date(now.getTime() + 7 * 86400 * 1000);
  const validity = derSeq(derUtcTime(notBefore), derUtcTime(notAfter));

  // SubjectAltName (2.5.29.17): DNS:localhost (0x82), IP:127.0.0.1 (0x87)
  const sanValue = derSeq(
    derNode(0x82, Buffer.from('localhost', 'ascii')),
    derNode(0x87, Buffer.from([127, 0, 0, 1]))
  );
  const sanExt = derSeq(derOid([2, 5, 29, 17]), derNode(0x04, sanValue));
  const extensions = derNode(0xa3, derSeq(sanExt));

  const version = derNode(0xa0, derNode(0x02, Buffer.from([0x02]))); // v3
  const serial = derNode(0x02, Buffer.from([0x01, ...crypto.randomBytes(8)]));

  const tbs = derSeq(version, serial, sigAlg, name, validity, name, spkiDer, extensions);
  const signature = crypto.sign('sha256', tbs, privateKey);
  const sigBitString = derNode(0x03, Buffer.concat([Buffer.from([0x00]), signature]));
  const certDer = derSeq(tbs, sigAlg, sigBitString);

  const b64 = certDer.toString('base64').replace(/(.{64})/g, '$1\n').trim();
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
  return { certPem, keyPem };
}

function httpsRequestJson({ port, ca, method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        ca,
        rejectUnauthorized: true,
        headers: {
          Host: `127.0.0.1:${port}`,
          ...headers,
        },
      },
      (res) => {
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
      }
    );
    req.on('error', reject);
    if (body !== null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

test('A6 Blocco avvio LAN senza HTTPS, divieto downgrade silenzioso su cert mancante/invalido, validazione config 422 ed eccezione tracciata consentiHttpInChiaro', async () => {
  const tmpDir = makeTempDir();
  try {
    const init = createInitialData();
    init.cdmRows = [];
    init.csmRows = [];
    await saveStore(init, tmpDir);

    // 1) Avvio con abilitaLan: true senza HTTPS -> errore bloccante + .port.err
    const cfgLanNoTls = createDefaultConfig();
    cfgLanNoTls.rete.abilitaLan = true;
    await saveConfig(cfgLanNoTls, tmpDir);

    await assert.rejects(
      () => startServer({ startPort: 15430, maxPort: 15435, dataDir: tmpDir, quiet: true }),
      /HTTPS/i
    );
    assert.ok(fs.existsSync(path.join(tmpDir, '.port.err')));
    assert.match(fs.readFileSync(path.join(tmpDir, '.port.err'), 'utf8'), /HTTPS/i);

    // 2) Avvio con richiediAutenticazione: true e bindHost non-loopback senza HTTPS -> errore bloccante
    const cfgAuthNonLoop = createDefaultConfig();
    cfgAuthNonLoop.rete.richiediAutenticazione = true;
    await saveConfig(cfgAuthNonLoop, tmpDir);

    await assert.rejects(
      () =>
        startServer({
          startPort: 15430,
          maxPort: 15435,
          dataDir: tmpDir,
          bindHost: '0.0.0.0',
          quiet: true,
        }),
      /HTTPS/i
    );

    // 3) https.abilitato: true con certificato/chiave mancanti -> errore bloccante (MAI downgrade a HTTP!)
    const cfgMissingCert = createDefaultConfig();
    cfgMissingCert.rete.https.abilitato = true;
    cfgMissingCert.rete.https.certPath = path.join(tmpDir, 'inesistente.crt');
    cfgMissingCert.rete.https.keyPath = path.join(tmpDir, 'inesistente.key');
    await saveConfig(cfgMissingCert, tmpDir);

    await assert.rejects(
      () => startServer({ startPort: 15430, maxPort: 15435, dataDir: tmpDir, quiet: true }),
      /certificato|chiave|HTTPS/i
    );

    // Certificato presente ma non valido/corrotto -> errore bloccante
    const badCertFile = path.join(tmpDir, 'bad.crt');
    const badKeyFile = path.join(tmpDir, 'bad.key');
    fs.writeFileSync(badCertFile, 'NON_UN_PEM_VALIDO');
    fs.writeFileSync(badKeyFile, 'NON_UNA_CHIAVE_VALIDA');
    cfgMissingCert.rete.https.certPath = badCertFile;
    cfgMissingCert.rete.https.keyPath = badKeyFile;
    await saveConfig(cfgMissingCert, tmpDir);

    await assert.rejects(
      () => startServer({ startPort: 15430, maxPort: 15435, dataDir: tmpDir, quiet: true }),
      /certificato|chiave|TLS|HTTPS/i
    );

    // 4) PUT /api/config impedisce di salvare LAN+auth senza HTTPS -> 422 con spiegazione
    const cfgLocal = createDefaultConfig();
    await saveConfig(cfgLocal, tmpDir);
    const UNLOCK_A6 = 'Sblocco-Config-A6-2026!';
    saveForzaturaUnlockPasswordSync(UNLOCK_A6, { dataDir: tmpDir, updatedBy: 'Admin Locale' });
    const localSrv = await startServer({ startPort: 15430, maxPort: 15435, dataDir: tmpDir, quiet: true });
    try {
      const badCfgSave = await fetch(`http://127.0.0.1:${localSrv.port}/api/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Forzatura-Password': UNLOCK_A6 },
        body: JSON.stringify({
          operatore: 'Admin Locale',
          rete: { abilitaLan: true, https: { abilitato: false } },
        }),
      });
      assert.equal(badCfgSave.status, 422);
      const badCfgOut = await badCfgSave.json();
      assert.ok(badCfgOut.errors?.['rete.https']);
    } finally {
      await closeServer(localSrv.server);
    }

    // 5) Eccezione esplicita rete.consentiHttpInChiaro: true -> avvia con annotazione nell'audit e flag banner permanente in UI
    const cfgException = createDefaultConfig();
    cfgException.rete.abilitaLan = true;
    cfgException.rete.consentiHttpInChiaro = true;
    await saveConfig(cfgException, tmpDir);
    const adminUser = validateNewUserPayload(
      { username: 'admin', nomeCompleto: 'Admin', password: 'PasswordAdmin-2026!', ruolo: 'admin' },
      []
    ).user;
    await saveUsers([adminUser], tmpDir);

    const excSrv = await startServer({
      startPort: 15436,
      maxPort: 15440,
      dataDir: tmpDir,
      bindHost: '127.0.0.1',
      quiet: true,
    });
    try {
      const authSt = await (await fetch(`http://127.0.0.1:${excSrv.port}/api/auth/status`)).json();
      assert.equal(authSt.insecureHttpLan, true);
      const events = await readAuditEvents(tmpDir, { limit: 20 });
      assert.ok(events.some((e) => e.azione === 'AVVIO_HTTP_IN_CHIARO_LAN'));
    } finally {
      await closeServer(excSrv.server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('A6 Avvio HTTPS valido in modalità LAN: header Strict-Transport-Security e cookie __Host- con attributo Secure', async () => {
  const tmpDir = makeTempDir();
  try {
    const init = createInitialData();
    init.cdmRows = [];
    init.csmRows = [];
    await saveStore(init, tmpDir);

    const { certPem, keyPem } = generateSelfSignedTlsPair();
    const certFile = path.join(tmpDir, 'server.crt');
    const keyFile = path.join(tmpDir, 'server.key');
    fs.writeFileSync(certFile, certPem, 'utf8');
    fs.writeFileSync(keyFile, keyPem, 'utf8');

    const cfg = createDefaultConfig();
    cfg.rete.abilitaLan = true;
    cfg.rete.https = {
      abilitato: true,
      certPath: certFile,
      keyPath: keyFile,
    };
    await saveConfig(cfg, tmpDir);

    const ADMIN_PWD = 'AdminHttps-Sicura-2026!';
    const adminUser = validateNewUserPayload(
      { username: 'admin', nomeCompleto: 'Admin TLS', password: ADMIN_PWD, ruolo: 'admin' },
      []
    ).user;
    await saveUsers([adminUser], tmpDir);

    const { server, port, protocol } = await startServer({
      startPort: 15441,
      maxPort: 15450,
      dataDir: tmpDir,
      bindHost: '127.0.0.1',
      quiet: true,
    });
    assert.equal(protocol, 'https');

    try {
      // 1) Verifica HSTS su risposta HTTPS
      const statusRes = await httpsRequestJson({
        port,
        ca: certPem,
        reqPath: '/api/auth/status',
      });
      assert.equal(statusRes.status, 200);
      assert.match(String(statusRes.headers['strict-transport-security'] || ''), /max-age=\d+/i);

      // 2) Login su HTTPS emette cookie con prefisso __Host-, Secure, HttpOnly, SameSite=Strict, Path=/ (senza Domain)
      const loginRes = await httpsRequestJson({
        port,
        ca: certPem,
        method: 'POST',
        reqPath: '/api/auth/login',
        headers: { 'Content-Type': 'application/json' },
        body: { username: 'admin', password: ADMIN_PWD },
      });
      assert.equal(loginRes.status, 200);
      const rawSetCookie = Array.isArray(loginRes.headers['set-cookie'])
        ? loginRes.headers['set-cookie'][0]
        : String(loginRes.headers['set-cookie'] || '');
      assert.match(rawSetCookie, /^__Host-clam_sid=[0-9a-f]+;/);
      assert.match(rawSetCookie, /;\s*Secure\b/i);
      assert.match(rawSetCookie, /;\s*HttpOnly\b/i);
      assert.match(rawSetCookie, /;\s*SameSite=Strict\b/i);
      assert.match(rawSetCookie, /;\s*Path=\/(?:;|$)/i);
      assert.doesNotMatch(rawSetCookie, /;\s*Domain=/i);

      const cookiePair = rawSetCookie.split(';')[0];
      const tokenValue = cookiePair.split('=')[1];

      // 3) Richiesta autenticata con __Host-clam_sid -> 200
      const okState = await httpsRequestJson({
        port,
        ca: certPem,
        reqPath: '/api/state',
        headers: { Cookie: cookiePair },
      });
      assert.equal(okState.status, 200);

      // 4) Cookie tossing: inviare clam_sid (senza prefisso __Host-) su connessione HTTPS viene rifiutato (401)
      const tossedState = await httpsRequestJson({
        port,
        ca: certPem,
        reqPath: '/api/state',
        headers: { Cookie: `clam_sid=${tokenValue}` },
      });
      assert.equal(tossedState.status, 401);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
