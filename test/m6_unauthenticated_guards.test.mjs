import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { readAuditEvents } from '../src/audit.mjs';

function makeTempDir(prefix = 'clam-m6-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('M6.1 Wizard primo avvio: scelta esplicita auth disattivata registrata in audit + banner permanente + rotte sensibili protette (403) + rifiuto operatore vuoto/generico + operatoreVerificato=false', async () => {
  const tmpDir = makeTempDir('clam-m6-noauth-');
  const UNLOCK_PWD = 'Sblocco-Admin-Locale-2026!';
  try {
    const { server, port } = await startServer({
      startPort: 15570,
      maxPort: 15577,
      dataDir: tmpDir,
      quiet: true,
    });
    const base = `http://127.0.0.1:${port}`;
    try {
      // 1) All'avvio iniziale: wizard richiesto e banner "Accesso non protetto – operatore non verificato" in HTML
      const st0 = await (await fetch(`${base}/api/state`)).json();
      assert.equal(st0.authEnabled, false);
      assert.equal(st0.firstRunWizardNeeded, true);

      const htmlText = await (await fetch(`${base}/`)).text();
      assert.match(htmlText, /Accesso non protetto\s*[–-]\s*operatore non verificato/i);
      assert.match(htmlText, /modalFirstRunWizard/);

      // 2) Scelta esplicita nel wizard di mantenere l'auth disattivata: rifiutata senza nome operatore valido
      const badWiz = await fetch(`${base}/api/security/wizard-choice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'keep_auth_disabled',
          operatore: 'Operatore',
          unlockPassword: UNLOCK_PWD,
        }),
      });
      assert.equal(badWiz.status, 422);

      // Scelta esplicita valida -> registrata in audit con operatoreVerificato: false + sblocco A5 configurato
      const okWiz = await fetch(`${base}/api/security/wizard-choice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'keep_auth_disabled',
          operatore: 'Mario Rossi',
          unlockPassword: UNLOCK_PWD,
        }),
      });
      assert.equal(okWiz.status, 200);
      const st1 = await (await fetch(`${base}/api/state`)).json();
      assert.equal(st1.firstRunWizardNeeded, false);
      assert.equal(st1.forzaturaConfigured, true);

      // 3) Scrittura con operatore vuoto o generico ("Operatore") quando auth è spenta -> rifiutata (422)
      const emptyOpRes = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partita: '001/26',
          data: '2026-04-15',
          specie: 'Vongole Veraci',
          quantitaIngresso: '100',
          caliMorie: '0',
        }),
      });
      assert.equal(emptyOpRes.status, 422);

      const genericOpRes = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Operatore' },
        body: JSON.stringify({
          partita: '001/26',
          data: '2026-04-15',
          specie: 'Vongole Veraci',
          quantitaIngresso: '100',
          caliMorie: '0',
        }),
      });
      assert.equal(genericOpRes.status, 422);

      // Scrittura con nome operatore reale -> 201 + operatoreVerificato: false in audit
      const validRowRes = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({
          partita: '001/26',
          data: '2026-04-15',
          specie: 'Vongole Veraci',
          quantitaIngresso: '100',
          caliMorie: '0',
        }),
      });
      assert.equal(validRowRes.status, 201);
      const createdRow = (await validRowRes.json()).row;

      // Marca la riga come stampata per testare l'eliminazione di riga stampata senza credenziale
      const confPrint = await fetch(`${base}/api/print/confirm/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({ rowIds: [createdRow.id] }),
      });
      assert.equal(confPrint.status, 200);
      const printedRow = (await (await fetch(`${base}/api/state`)).json()).cdmRows[0];

      // 4) Rotte distruttive / sensibili SENZA credenziale di sblocco A5 -> 403 anche con auth spenta!
      const getUsersNoCred = await fetch(`${base}/api/users`);
      assert.equal(getUsersNoCred.status, 403);

      const postUserNoCred = await fetch(`${base}/api/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({
          username: 'op1',
          nomeCompleto: 'Operatore Uno',
          password: 'PasswordSicura123!',
          ruolo: 'operatore_cdm',
        }),
      });
      assert.equal(postUserNoCred.status, 403);

      const putCfgNoCred = await fetch(`${base}/api/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({
          azienda: st1.config.azienda,
        }),
      });
      assert.equal(putCfgNoCred.status, 403);

      const restoreNoCred = await fetch(`${base}/api/restore-backup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({
          confirmed: true,
          rawJson: JSON.stringify(st1),
        }),
      });
      assert.equal(restoreNoCred.status, 403);

      const delPrintedNoCred = await fetch(
        `${base}/api/rows/cdm/${printedRow.id}?expectedVersion=${printedRow.rowVersion}`,
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
          body: JSON.stringify({
            expectedVersion: printedRow.rowVersion,
            _forzaStampata: true,
            motivo: 'Motivazione valida di oltre quindici caratteri',
          }),
        }
      );
      assert.equal(delPrintedNoCred.status, 403);

      // Con la credenziale di sblocco A5 valida, /api/users e PUT /api/config funzionano regolarmente
      const postUserWithCred = await fetch(`${base}/api/users`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Operatore': 'Mario Rossi',
          'X-Forzatura-Password': UNLOCK_PWD,
        },
        body: JSON.stringify({
          username: 'op1',
          nomeCompleto: 'Operatore Uno',
          password: 'PasswordSicura123!',
          ruolo: 'operatore_cdm',
        }),
      });
      assert.equal(postUserWithCred.status, 201);
      const createdUser = (await postUserWithCred.json()).user;

      const patchUserNoCred = await fetch(`${base}/api/users/${createdUser.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({ attivo: false }),
      });
      assert.equal(patchUserNoCred.status, 403);

      const getUsersWithCred = await fetch(`${base}/api/users`, {
        headers: { 'X-Forzatura-Password': UNLOCK_PWD },
      });
      assert.equal(getUsersWithCred.status, 200);

      const putCfgWithCred = await fetch(`${base}/api/config`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Operatore': 'Mario Rossi',
          'X-Forzatura-Password': UNLOCK_PWD,
        },
        body: JSON.stringify({
          azienda: st1.config.azienda,
        }),
      });
      assert.equal(putCfgWithCred.status, 200);

      // 5) Verifica flag operatoreVerificato: false su tutti gli eventi audit registrati a login spento
      const events = await readAuditEvents(tmpDir, { limit: 50 });
      const wizEv = events.find((e) => e.azione === 'SCELTA_AUTH_DISATTIVATA');
      assert.ok(wizEv, 'Deve esistere evento audit SCELTA_AUTH_DISATTIVATA');
      assert.equal(wizEv.operatoreVerificato, false);

      const rowEv = events.find((e) => e.azione === 'CREAZIONE_RIGA');
      assert.ok(rowEv);
      assert.equal(rowEv.operatoreVerificato, false);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M6.2 Wizard primo avvio (scelta consigliata enable_auth): crea admin, attiva autenticazione e marca operatoreVerificato=true', async () => {
  const tmpDir = makeTempDir('clam-m6-auth-');
  try {
    const { server, port } = await startServer({
      startPort: 15578,
      maxPort: 15585,
      dataDir: tmpDir,
      quiet: true,
    });
    const base = `http://127.0.0.1:${port}`;
    try {
      const wizRes = await fetch(`${base}/api/security/wizard-choice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'enable_auth',
          username: 'admin_clam',
          nomeCompleto: 'Elena Bianchi',
          password: 'PasswordAmministratore2026!',
        }),
      });
      assert.equal(wizRes.status, 201);
      const setCookie = wizRes.headers.get('set-cookie') || '';
      const cookiePair = setCookie.split(';')[0];
      assert.ok(cookiePair.includes('clam_sid='), 'Deve emettere il cookie di sessione');

      // Senza cookie ora l'accesso API è protetto (401)
      const unauthState = await fetch(`${base}/api/state`);
      assert.equal(unauthState.status, 401);

      // Con cookie l'operatore è verificato dal server (ignora operatore vuoto nel body)
      const createRow = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
        },
        body: JSON.stringify({
          partita: '001/26',
          data: '2026-04-15',
          specie: 'Ostriche',
          quantitaIngresso: '120',
          caliMorie: '0',
        }),
      });
      assert.equal(createRow.status, 201);

      const events = await readAuditEvents(tmpDir, { limit: 20 });
      const rowEv = events.find((e) => e.azione === 'CREAZIONE_RIGA');
      assert.ok(rowEv);
      assert.equal(rowEv.utente, 'Elena Bianchi');
      assert.equal(rowEv.operatoreVerificato, true);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
