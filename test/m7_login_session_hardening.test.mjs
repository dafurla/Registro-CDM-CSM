import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { startServer, createAppServer } from '../src/server.mjs';
import { createDefaultConfig, saveConfig } from '../src/config.mjs';
import { saveUsers } from '../src/auth.mjs';
import { readAuditEvents } from '../src/audit.mjs';

function makeTempDir(prefix = 'clam-m7-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

function extractCookiePair(res) {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0].trim();
}

function invokeHandlerWithIp(handler, { method = 'POST', url, remoteAddress = '127.0.0.1', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = Readable.from(body ? [Buffer.from(body, 'utf8')] : []);
    req.method = method;
    req.url = url;
    req.headers = {};
    for (const [k, v] of Object.entries(headers)) {
      req.headers[k.toLowerCase()] = v;
    }
    req.socket = { remoteAddress };

    let statusCode = 200;
    const resHeaders = {};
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
        resolve({
          status: statusCode,
          headers: resHeaders,
          text,
          json: () => JSON.parse(text || '{}'),
        });
      },
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

test('M7.1 Policy password (>=12 car., != username/nome, blocco comuni), assenza token nel body, sessione solo cookie, API token revocabile e rigenerazione token', async () => {
  const tmpDir = makeTempDir('clam-m7-policy-');
  try {
    const cfg = createDefaultConfig();
    cfg.rete.richiediAutenticazione = true;
    await saveConfig(cfg, tmpDir);

    const { server, port } = await startServer({
      startPort: 15590,
      maxPort: 15596,
      dataDir: tmpDir,
      quiet: true,
    });
    const base = `http://127.0.0.1:${port}`;
    try {
      // 1) Policy password su bootstrap: corta (<12), uguale a username/nome o comune -> 422
      for (const badPwd of [
        'Corta123!', // 9 caratteri (< 12)
        'admin_clam', // uguale a username
        'Mario Rossi!', // vediamo nome esatto sotto
        'Mario Rossi Admin', // uguale a nomeCompleto
        'password123456', // password comune
        '123456789012', // sequenza numerica comune
        'qwertyuiop12', // tastiera comune
        'aaaaaaaaaaaa', // carattere ripetuto
      ]) {
        if (badPwd === 'Mario Rossi!') continue;
        const r = await fetch(`${base}/api/auth/bootstrap`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: 'admin_clam',
            nomeCompleto: 'Mario Rossi Admin',
            password: badPwd,
          }),
        });
        assert.equal(r.status, 422, `La password debole "${badPwd}" deve essere rifiutata con 422`);
      }

      // Bootstrap valido -> 201, cookie HttpOnly; SameSite=Strict, NESSUN token nel body JSON!
      const ADMIN_PWD = 'Chioggia-Sicura-2026#Admin';
      const bootRes = await fetch(`${base}/api/auth/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'admin_clam',
          nomeCompleto: 'Mario Rossi Admin',
          password: ADMIN_PWD,
        }),
      });
      assert.equal(bootRes.status, 201);
      const bootBody = await bootRes.json();
      assert.equal(bootBody.token, undefined, 'Il token di sessione NON deve mai apparire nel body JSON di bootstrap');
      const setCookieHdr = bootRes.headers.get('set-cookie') || '';
      assert.match(setCookieHdr, /HttpOnly/i);
      assert.match(setCookieHdr, /SameSite=Strict/i);
      const bootCookie = extractCookiePair(bootRes);
      const rawSessionVal = bootCookie.split('=')[1];

      // Verifica parametri scrypt v2 salvati in data/users.json (N >= 32768, r=8, p=1, hashVersion=2)
      const savedUsers = JSON.parse(fs.readFileSync(path.join(tmpDir, 'users.json'), 'utf8')).users;
      assert.equal(savedUsers[0].hashVersion, 2);
      assert.ok(savedUsers[0].scryptParams.N >= 32768);
      assert.equal(savedUsers[0].scryptParams.r, 8);
      assert.equal(savedUsers[0].scryptParams.p, 1);

      // Il valore del cookie di sessione NON può essere usato come Authorization: Bearer
      const bearerWithSession = await fetch(`${base}/api/state`, {
        headers: { Authorization: `Bearer ${rawSessionVal}` },
      });
      assert.equal(bearerWithSession.status, 401, 'Il token di sessione browser non deve funzionare come Bearer');

      // Login successivo: nessun token nel body e rigenerazione di un nuovo token di sessione distinto
      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: bootCookie },
        body: JSON.stringify({ username: 'admin_clam', password: ADMIN_PWD }),
      });
      assert.equal(loginRes.status, 200);
      const loginBody = await loginRes.json();
      assert.equal(loginBody.token, undefined, 'Il token di sessione NON deve mai apparire nel body JSON di login');
      const loginCookie = extractCookiePair(loginRes);
      assert.notEqual(loginCookie, bootCookie, 'Il token di sessione deve essere rigenerato a ogni login');

      // Creazione esplicita e revoca di un API token dedicato per accesso Bearer non-browser
      const createPat = await fetch(`${base}/api/auth/api-tokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: loginCookie },
        body: JSON.stringify({
          label: 'Integrazione ERP',
          _passwordForzatura: ADMIN_PWD,
        }),
      });
      assert.equal(createPat.status, 201);
      const patOut = await createPat.json();
      assert.ok(typeof patOut.apiToken === 'string' && patOut.apiToken.startsWith('clam_pat_'));

      const stateViaPat = await fetch(`${base}/api/state`, {
        headers: { Authorization: `Bearer ${patOut.apiToken}` },
      });
      assert.equal(stateViaPat.status, 200);

      const revokePat = await fetch(`${base}/api/auth/api-tokens/${patOut.tokenMeta.id}`, {
        method: 'DELETE',
        headers: { Cookie: loginCookie },
      });
      assert.equal(revokePat.status, 200);

      const stateAfterRevoke = await fetch(`${base}/api/state`, {
        headers: { Authorization: `Bearer ${patOut.apiToken}` },
      });
      assert.equal(stateAfterRevoke.status, 401, 'Il token API revocato deve essere rifiutato immediatamente');
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M7.2 Rate-limit esponenziale per username (da IP differenti), messaggio errore identico, throttling audit LOGIN_FALLITO, inattività, logout globale, rehash v1->v2 e cambio password obbligatorio', async () => {
  const tmpDir = makeTempDir('clam-m7-sessions-');
  let fakeNowMs = Date.now();
  try {
    const cfg = createDefaultConfig();
    cfg.rete.richiediAutenticazione = true;
    cfg.rete.sessioneInattivitaMinuti = 30;
    await saveConfig(cfg, tmpDir);

    // Pre-seminiamo 3 utenti:
    // 1) legacy_admin con hash scrypt v1 (N=16384 di default Node, senza hashVersion né scryptParams) -> testerà il rehash trasparente!
    const LEGACY_PWD = 'LegacyAdmin-Sicura-2026!';
    const legacySalt = crypto.randomBytes(16).toString('hex');
    const legacyHash = crypto.scryptSync(LEGACY_PWD, Buffer.from(legacySalt, 'hex'), 64).toString('hex');

    const OP_PWD = 'OperatoreCdm-Valida-2026!';
    const opSalt = crypto.randomBytes(16).toString('hex');
    const opHash = crypto.scryptSync(OP_PWD, Buffer.from(opSalt, 'hex'), 64).toString('hex');

    const DIS_PWD = 'UtenteDisattivo-2026!';
    const disSalt = crypto.randomBytes(16).toString('hex');
    const disHash = crypto.scryptSync(DIS_PWD, Buffer.from(disSalt, 'hex'), 64).toString('hex');

    await saveUsers(
      [
        {
          id: 'u-legacy-admin',
          username: 'legacy_admin',
          nomeCompleto: 'Admin Storico',
          ruolo: 'admin',
          passwordSalt: legacySalt,
          passwordHash: legacyHash,
          attivo: true,
          createdAt: '2026-01-10T08:00:00.000Z',
        },
        {
          id: 'u-op',
          username: 'luca_cdm',
          nomeCompleto: 'Luca Operatore',
          ruolo: 'operatore_cdm',
          passwordSalt: opSalt,
          passwordHash: opHash,
          attivo: true,
          createdAt: '2026-01-10T08:00:00.000Z',
        },
        {
          id: 'u-disabled',
          username: 'sara_disattiva',
          nomeCompleto: 'Sara Disattiva',
          ruolo: 'operatore_csm',
          passwordSalt: disSalt,
          passwordHash: disHash,
          attivo: false,
          createdAt: '2026-01-10T08:00:00.000Z',
        },
      ],
      tmpDir
    );

    const { server, port } = await startServer({
      startPort: 15597,
      maxPort: 15610,
      dataDir: tmpDir,
      quiet: true,
      authClockFn: () => fakeNowMs,
      loginAuditThrottleMs: 60_000,
    });
    const base = `http://127.0.0.1:${port}`;
    try {
      // 1) Messaggio di errore 401 identico per utente inesistente, utente disattivato e password errata
      const rNonExistent = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'inesistente_xyz', password: 'PasswordQualsiasi-2026!' }),
      });
      const rDisabled = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'sara_disattiva', password: DIS_PWD }),
      });
      const rWrongPwd = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'luca_cdm', password: 'PasswordSbagliata-2026!' }),
      });
      assert.equal(rNonExistent.status, 401);
      assert.equal(rDisabled.status, 401);
      assert.equal(rWrongPwd.status, 401);
      const msg1 = (await rNonExistent.json()).error;
      const msg2 = (await rDisabled.json()).error;
      const msg3 = (await rWrongPwd.json()).error;
      assert.equal(msg1, msg2);
      assert.equal(msg2, msg3);

      // 2) Rate-limit per username (anche se l'attaccante ruota IP differenti 192.168.10.2..192.168.10.8):
      const isolatedApp = createAppServer({
        dataDir: tmpDir,
        authClockFn: () => fakeNowMs,
        loginAuditThrottleMs: 60_000,
      });
      try {
        for (let i = 1; i <= 5; i++) {
          const rf = await invokeHandlerWithIp(isolatedApp.requestHandler, {
            method: 'POST',
            url: '/api/auth/login',
            remoteAddress: `192.168.10.${i}`,
            headers: { Host: '192.168.10.1:3456', 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'luca_cdm', password: `Errata-${i}-2026!` }),
          });
          assert.equal(rf.status, 401);
        }
        // Sesto tentativo su 'luca_cdm' da un ulteriore IP vergine (192.168.10.6) -> bloccato 429 per username!
        const blockedByUser = await invokeHandlerWithIp(isolatedApp.requestHandler, {
          method: 'POST',
          url: '/api/auth/login',
          remoteAddress: '192.168.10.6',
          headers: { Host: '192.168.10.1:3456', 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'luca_cdm', password: OP_PWD }),
        });
        assert.equal(blockedByUser.status, 429, 'Il rate-limit per username deve bloccare anche da IP differente');
        const retry1 = Number(blockedByUser.headers['retry-after'] || '0');
        assert.ok(retry1 >= 25);

        // Backoff esponenziale per username: avanziamo l'orologio oltre il primo blocco, causiamo un altro errore -> blocco raddoppiato!
        fakeNowMs += (retry1 + 2) * 1000;
        const failAgain = await invokeHandlerWithIp(isolatedApp.requestHandler, {
          method: 'POST',
          url: '/api/auth/login',
          remoteAddress: '192.168.10.7',
          headers: { Host: '192.168.10.1:3456', 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'luca_cdm', password: 'Ancora-Errata-2026!' }),
        });
        assert.equal(failAgain.status, 401);
        const blockedExp = await invokeHandlerWithIp(isolatedApp.requestHandler, {
          method: 'POST',
          url: '/api/auth/login',
          remoteAddress: '192.168.10.8',
          headers: { Host: '192.168.10.1:3456', 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'luca_cdm', password: OP_PWD }),
        });
        assert.equal(blockedExp.status, 429);
        const retry2 = Number(blockedExp.headers['retry-after'] || '0');
        assert.ok(retry2 > retry1, `Il secondo blocco per username (${retry2}s) deve essere maggiore del primo (${retry1}s)`);
      } finally {
        isolatedApp.stopBackgroundTimers();
      }

      // Verifica throttling audit dei login falliti: su 6 fallimenti per 'luca_cdm' nello stesso minuto non devono esserci 6 scritture distinte
      const preEvents = await readAuditEvents(tmpDir, { limit: 50 });
      const lucaFails = preEvents.filter((e) => e.azione === 'LOGIN_FALLITO' && e.utente === 'luca_cdm');
      assert.ok(
        lucaFails.length <= 3,
        `Il throttling audit deve aggregare i LOGIN_FALLITO ravvicinati (trovati ${lucaFails.length} su 6 fallimenti)`
      );

      // 3) Rehash trasparente v1 -> v2 al login di legacy_admin
      const adminLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'legacy_admin', password: LEGACY_PWD }),
      });
      assert.equal(adminLogin.status, 200);
      const adminCookie1 = extractCookiePair(adminLogin);

      const diskUsersAfterRehash = JSON.parse(fs.readFileSync(path.join(tmpDir, 'users.json'), 'utf8')).users;
      const rehashedAdmin = diskUsersAfterRehash.find((u) => u.username === 'legacy_admin');
      assert.equal(rehashedAdmin.hashVersion, 2, 'Il login deve eseguire il rehash trasparente a v2');
      assert.ok(rehashedAdmin.scryptParams?.N >= 32768);
      assert.notEqual(rehashedAdmin.passwordHash, legacyHash);

      // 4) Scadenza per inattività (30 min): attività a +20 min mantiene viva la sessione; +31 min di silenzio la fa scadere (401)
      fakeNowMs += 20 * 60 * 1000;
      const keepAliveRes = await fetch(`${base}/api/state`, { headers: { Cookie: adminCookie1 } });
      assert.equal(keepAliveRes.status, 200);

      fakeNowMs += 20 * 60 * 1000; // 20 min dall'ultima attività (40 min dal login, ma < 30 min idle!)
      const stillAliveRes = await fetch(`${base}/api/state`, { headers: { Cookie: adminCookie1 } });
      assert.equal(stillAliveRes.status, 200);

      fakeNowMs += 31 * 60 * 1000; // 31 min senza richieste (> 30 min idle!)
      const idleExpiredRes = await fetch(`${base}/api/state`, { headers: { Cookie: adminCookie1 } });
      assert.equal(idleExpiredRes.status, 401, 'La sessione inattiva oltre 30 minuti deve scadere');

      // 5) Logout globale per utente (invalida tutte le sessioni attive dell'utente su più browser/postazioni)
      const sA = extractCookiePair(
        await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'legacy_admin', password: LEGACY_PWD }),
        })
      );
      const sB = extractCookiePair(
        await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'legacy_admin', password: LEGACY_PWD }),
        })
      );
      assert.equal((await fetch(`${base}/api/state`, { headers: { Cookie: sA } })).status, 200);
      assert.equal((await fetch(`${base}/api/state`, { headers: { Cookie: sB } })).status, 200);

      const globalOut = await fetch(`${base}/api/auth/logout-all`, {
        method: 'POST',
        headers: { Cookie: sA },
      });
      assert.equal(globalOut.status, 200);
      assert.equal((await fetch(`${base}/api/state`, { headers: { Cookie: sA } })).status, 401);
      assert.equal((await fetch(`${base}/api/state`, { headers: { Cookie: sB } })).status, 401);

      // 6) Reimpostazione password da admin -> forza cambio password al primo accesso; l'utente cambia la propria solo con la password attuale
      const adminCookieFresh = extractCookiePair(
        await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'legacy_admin', password: LEGACY_PWD }),
        })
      );
      const TEMP_RESET_PWD = 'ResetTemporaneo-Admin-2026!';
      const patchReset = await fetch(`${base}/api/users/u-op`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookieFresh },
        body: JSON.stringify({ newPassword: TEMP_RESET_PWD }),
      });
      assert.equal(patchReset.status, 200);

      fakeNowMs += 10 * 60 * 1000; // Assicura sblocco di qualsiasi backoff precedente su luca_cdm
      const opLoginAfterReset = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'luca_cdm', password: TEMP_RESET_PWD }),
      });
      assert.equal(opLoginAfterReset.status, 200);
      const opResetBody = await opLoginAfterReset.json();
      assert.equal(opResetBody.user.mustChangePassword, true);
      const opCookie = extractCookiePair(opLoginAfterReset);

      // Finché non cambia password, le operazioni di registro sono bloccate con 403 CAMBIO_PASSWORD_OBBLIGATORIO
      const blockedWrite = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: opCookie },
        body: JSON.stringify({
          partita: '001/26',
          data: '2026-04-15',
          specie: 'Cozze',
          quantitaIngresso: '100',
          caliMorie: '0',
        }),
      });
      assert.equal(blockedWrite.status, 403);
      assert.equal((await blockedWrite.json()).code, 'CAMBIO_PASSWORD_OBBLIGATORIO');

      // Tentativo di cambio password con password attuale errata -> 403
      const badSelfChange = await fetch(`${base}/api/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: opCookie },
        body: JSON.stringify({
          currentPassword: 'PasswordAttualeSbagliata!',
          newPassword: 'NuovaPasswordPersonale-2026!',
        }),
      });
      assert.equal(badSelfChange.status, 403);

      // Cambio password con password attuale corretta e nuova password conforme -> 200 + sblocco operatività
      const NEW_OP_PWD = 'NuovaPasswordPersonale-2026!';
      const okSelfChange = await fetch(`${base}/api/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: opCookie },
        body: JSON.stringify({
          currentPassword: TEMP_RESET_PWD,
          newPassword: NEW_OP_PWD,
        }),
      });
      assert.equal(okSelfChange.status, 200);
      const freshOpCookie = extractCookiePair(okSelfChange);

      const allowedWrite = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: freshOpCookie },
        body: JSON.stringify({
          partita: '001/26',
          data: '2026-04-15',
          specie: 'Cozze',
          quantitaIngresso: '100',
          caliMorie: '0',
        }),
      });
      assert.equal(allowedWrite.status, 201);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
