import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { saveStore, createInitialData } from '../src/store.mjs';
import { createDefaultConfig, saveConfig } from '../src/config.mjs';
import { validateNewUserPayload, saveUsers } from '../src/auth.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-a5-forzatura-'));
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('A5 Rimozione password hardcoded, data/forzatura.json scrypt, motivo >= 15 car. non banali su tutte le forzature e hash mai esposto', async () => {
  const tmpDir = makeTempDir();
  const init = createInitialData();
  init.cdmRows = [];
  init.csmRows = [];
  await saveStore(init, tmpDir);

  try {
    const { server, port } = await startServer({
      startPort: 15400,
      maxPort: 15410,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      const base = `http://127.0.0.1:${port}`;

      // Crea e stampa una riga CDM
      const cRes = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          partita: '001/26',
          data: '2026-11-30',
          specie: 'Vongole Veraci',
          quantitaIngresso: '500',
          caliMorie: '0',
        }),
      });
      assert.equal(cRes.status, 201);
      const created = (await cRes.json()).row;

      const confRes = await fetch(`${base}/api/print/confirm/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Mario Rossi', rowIds: [created.id] }),
      });
      assert.equal(confRes.status, 200);
      const printedRow = (await confRes.json()).markedRows.find((r) => r.id === created.id).row;

      // 1) Senza data/forzatura.json configurato: credenziale legacy rifiutata (403) e forzatura DISABILITATA
      const legacyVal = ['CL', 'AM'].join('');
      const verifyLegacy = await fetch(`${base}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: legacyVal, registro: 'cdm', idRiga: printedRow.id }),
      });
      assert.equal(verifyLegacy.status, 403);
      const verifyLegacyOut = await verifyLegacy.json();
      assert.equal(verifyLegacyOut.code, 'FORZATURA_NON_CONFIGURATA');

      // 2) Setup rifiuta valore corto o banale legacy (422)
      const badSetup = await fetch(`${base}/api/forzatura/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Admin Locale', password: legacyVal }),
      });
      assert.equal(badSetup.status, 422);

      // Setup valido -> salva hash scrypt in data/forzatura.json
      const UNLOCK_PWD = 'Sblocco-Amministrativo-2026!';
      const okSetup = await fetch(`${base}/api/forzatura/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Admin Locale', password: UNLOCK_PWD }),
      });
      assert.equal(okSetup.status, 201);

      const forzFile = JSON.parse(fs.readFileSync(path.join(tmpDir, 'forzatura.json'), 'utf8'));
      assert.ok(forzFile.passwordHash && forzFile.passwordSalt);
      assert.ok(!JSON.stringify(forzFile).includes(UNLOCK_PWD));

      // Nessuna API espone passwordHash o passwordSalt
      for (const ep of ['/api/state', '/api/config', '/api/forzatura/status', '/api/system/status']) {
        const txt = await (await fetch(`${base}${ep}`)).text();
        assert.ok(!txt.includes(forzFile.passwordHash), `Hash esposto su ${ep}`);
        assert.ok(!txt.includes(forzFile.passwordSalt), `Salt esposto su ${ep}`);
      }

      // Secondo setup bloccato con 409 (richiede /api/forzatura/change con password attuale)
      const dupSetup = await fetch(`${base}/api/forzatura/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Admin Locale', password: 'AltraPasswordValida2026!' }),
      });
      assert.equal(dupSetup.status, 409);

      // 3) Valore legacy rifiutato con 403 anche dopo il setup
      const putLegacy = await fetch(`${base}/api/rows/cdm/${printedRow.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          expectedVersion: printedRow.rowVersion,
          note: 'Tentativo non autorizzato',
          _passwordForzatura: legacyVal,
          _motivoForzaturaStampata: 'Correzione errore materiale trascrizione bolla',
        }),
      });
      assert.equal(putLegacy.status, 403);

      // 4) Forzatura senza credenziale (con motivo presente) -> 403 su riga stampata e su FORZATURA_GIACENZA
      const putNoCred = await fetch(`${base}/api/rows/cdm/${printedRow.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          expectedVersion: printedRow.rowVersion,
          note: 'Senza password',
          _motivoForzaturaStampata: 'Correzione errore materiale trascrizione bolla',
        }),
      });
      assert.equal(putNoCred.status, 403);

      const giacNoCred = await fetch(`${base}/api/rows/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          partita: 'S-001/26',
          data: '2026-11-30',
          partitaCdm: '001/26',
          specie: 'Vongole Veraci',
          quantitaIngresso: '700', // supera 500 Kg
          caliMorie: '0',
          destinatario: 'Cliente Test',
          _forzaGiacenza: true,
          _motivoForzatura: 'Scostamento bilancia verificato dal responsabile qualità',
        }),
      });
      assert.equal(giacNoCred.status, 403);

      // 5) Motivo corto (< 15 car.) o banale (caratteri ripetuti / solo punteggiatura) -> 422 su TUTTE le forzature
      for (const badMotivo of ['Troppo corto', 'aaaaaaaaaaaaaaa', '...............   ---']) {
        const putShort = await fetch(`${base}/api/rows/cdm/${printedRow.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operatore: 'Mario Rossi',
            expectedVersion: printedRow.rowVersion,
            note: 'Correzione',
            _passwordForzatura: UNLOCK_PWD,
            _motivoForzaturaStampata: badMotivo,
          }),
        });
        assert.equal(putShort.status, 422, `Motivo "${badMotivo}" doveva dare 422 su PUT`);

        const delShort = await fetch(`${base}/api/rows/cdm/${printedRow.id}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operatore: 'Mario Rossi',
            expectedVersion: printedRow.rowVersion,
            _passwordForzatura: UNLOCK_PWD,
            motivo: badMotivo,
          }),
        });
        assert.equal(delShort.status, 422, `Motivo "${badMotivo}" doveva dare 422 su DELETE`);

        const giacShort = await fetch(`${base}/api/rows/csm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operatore: 'Mario Rossi',
            partita: 'S-001/26',
            data: '2026-11-30',
            partitaCdm: '001/26',
            specie: 'Vongole Veraci',
            quantitaIngresso: '700',
            caliMorie: '0',
            destinatario: 'Cliente Test',
            _forzaGiacenza: true,
            _passwordForzatura: UNLOCK_PWD,
            _motivoForzatura: badMotivo,
          }),
        });
        assert.equal(giacShort.status, 422, `Motivo "${badMotivo}" doveva dare 422 su FORZATURA_GIACENZA`);
      }

      // 6) Forzature valide (PUT riga stampata + FORZATURA_GIACENZA) -> 200 / 201 + audit con identità, motivo e prima/dopo
      const validPut = await fetch(`${base}/api/rows/cdm/${printedRow.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          expectedVersion: printedRow.rowVersion,
          note: 'Rettifica peso da verbale interno n. 14',
          _passwordForzatura: UNLOCK_PWD,
          _motivoForzaturaStampata: 'Rettifica autorizzata su verbale interno n. 14/2026',
        }),
      });
      assert.equal(validPut.status, 200);

      const validGiac = await fetch(`${base}/api/rows/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          partita: 'S-001/26',
          data: '2026-11-30',
          partitaCdm: '001/26',
          specie: 'Vongole Veraci',
          quantitaIngresso: '520',
          caliMorie: '0',
          destinatario: 'Cliente Test',
          _forzaGiacenza: true,
          _passwordForzatura: UNLOCK_PWD,
          _motivoForzatura: 'Tolleranza sgocciolatura verificata su bilancia certificata',
        }),
      });
      assert.equal(validGiac.status, 201);

      const auditEvents = (await (await fetch(`${base}/api/audit?limit=50`)).json()).events;
      const modEv = auditEvents.find((e) => e.azione === 'MODIFICA_FORZATA_STAMPATA');
      assert.ok(modEv);
      assert.equal(modEv.motivo, 'Rettifica autorizzata su verbale interno n. 14/2026');
      assert.ok(modEv.prima && modEv.dopo);
      assert.ok(modEv.identitaForzatura);

      const giacEv = auditEvents.find((e) => e.azione === 'FORZATURA_GIACENZA');
      assert.ok(giacEv);
      assert.equal(giacEv.motivo, 'Tolleranza sgocciolatura verificata su bilancia certificata');
      assert.ok(giacEv.prima && giacEv.dopo);
      assert.ok(giacEv.identitaForzatura);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('A5Autenticazione attiva: riautenticazione utente corrente, controllo ruolo admin, backoff crescente + blocco persistente e doppio consenso', async () => {
  const tmpDir = makeTempDir();
  const init = createInitialData();
  init.cdmRows = [];
  init.csmRows = [];
  await saveStore(init, tmpDir);

  const cfg = createDefaultConfig();
  cfg.rete.richiediAutenticazione = true;
  cfg.forzatura = {
    ruoliAutorizzati: ['admin'],
    doppioConsenso: { abilitato: true, minutiValidita: 10 },
  };
  await saveConfig(cfg, tmpDir);

  const ADMIN1_PWD = 'AdminUno-Sicura-2026!';
  const ADMIN2_PWD = 'AdminDue-Sicura-2026!';
  const OP_PWD = 'OperatoreCdm-2026!';
  const u1 = validateNewUserPayload(
    { username: 'admin1', nomeCompleto: 'Admin Uno', password: ADMIN1_PWD, ruolo: 'admin' },
    []
  ).user;
  const u2 = validateNewUserPayload(
    { username: 'admin2', nomeCompleto: 'Admin Due', password: ADMIN2_PWD, ruolo: 'admin' },
    [u1]
  ).user;
  const uOp = validateNewUserPayload(
    { username: 'opcdm', nomeCompleto: 'Operatore CDM', password: OP_PWD, ruolo: 'operatore_cdm' },
    [u1, u2]
  ).user;
  await saveUsers([u1, u2, uOp], tmpDir);

  let fakeNowMs = Date.now();
  try {
    const { server, port } = await startServer({
      startPort: 15411,
      maxPort: 15425,
      dataDir: tmpDir,
      quiet: true,
      forzaturaClockFn: () => fakeNowMs,
    });

    try {
      const base = `http://127.0.0.1:${port}`;
      const loginAs = async (username, password) => {
        const res = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        });
        assert.equal(res.status, 200);
        const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
        return cookie;
      };

      const cookieAdmin1 = await loginAs('admin1', ADMIN1_PWD);
      const cookieAdmin2 = await loginAs('admin2', ADMIN2_PWD);
      const cookieOp = await loginAs('opcdm', OP_PWD);

      // Crea e stampa una riga CDM
      const cRes = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieOp },
        body: JSON.stringify({
          partita: '001/26',
          data: '2026-11-30',
          specie: 'Cozze',
          quantitaIngresso: '300',
          caliMorie: '0',
        }),
      });
      const created = (await cRes.json()).row;
      const confOut = await (
        await fetch(`${base}/api/print/confirm/cdm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookieOp },
          body: JSON.stringify({ rowIds: [created.id] }),
        })
      ).json();
      const printed = confOut.markedRows.find((r) => r.id === created.id).row;

      // 1) Utente operatore_cdm (non admin) anche con la propria password corretta -> 403 RUOLO_NON_AUTORIZZATO_FORZATURA
      const opForz = await fetch(`${base}/api/rows/cdm/${printed.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookieOp },
        body: JSON.stringify({
          expectedVersion: printed.rowVersion,
          note: 'Tentativo operatore non admin',
          _passwordForzatura: OP_PWD,
          _motivoForzaturaStampata: 'Motivazione valida oltre quindici caratteri',
        }),
      });
      assert.equal(opForz.status, 403);
      assert.equal((await opForz.json()).code, 'RUOLO_NON_AUTORIZZATO_FORZATURA');

      // 2) Doppio consenso attivo: admin1 con la propria password riceve 403 DOPPIO_CONSENSO_RICHIESTO + approvalId
      const step1 = await fetch(`${base}/api/rows/cdm/${printed.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin1 },
        body: JSON.stringify({
          expectedVersion: printed.rowVersion,
          note: 'Modifica con doppio consenso',
          _passwordForzatura: ADMIN1_PWD,
          _motivoForzaturaStampata: 'Rettifica peso da controllo congiunto due amministratori',
        }),
      });
      assert.equal(step1.status, 403);
      const step1Out = await step1.json();
      assert.equal(step1Out.code, 'DOPPIO_CONSENSO_RICHIESTO');
      assert.ok(step1Out.approvalId);

      // Stesso admin1 non può auto-approvarsi -> 403
      const selfApprove = await fetch(`${base}/api/forzatura/dual-approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin1 },
        body: JSON.stringify({ approvalId: step1Out.approvalId, password: ADMIN1_PWD }),
      });
      assert.equal(selfApprove.status, 403);

      // Secondo amministratore (admin2) approva riautenticandosi -> 200
      const okApprove = await fetch(`${base}/api/forzatura/dual-approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin2 },
        body: JSON.stringify({ approvalId: step1Out.approvalId, password: ADMIN2_PWD }),
      });
      assert.equal(okApprove.status, 200);

      // Admin1 completa la forzatura con _dualApprovalId -> 200 e audit riporta sia admin1 sia admin2!
      const step2 = await fetch(`${base}/api/rows/cdm/${printed.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin1 },
        body: JSON.stringify({
          expectedVersion: printed.rowVersion,
          note: 'Modifica con doppio consenso',
          _passwordForzatura: ADMIN1_PWD,
          _dualApprovalId: step1Out.approvalId,
          _motivoForzaturaStampata: 'Rettifica peso da controllo congiunto due amministratori',
        }),
      });
      assert.equal(step2.status, 200);

      // 3) Backoff crescente (1m -> 5m -> 15m -> 60m) + blocco persistente fino al riavvio
      for (let i = 0; i < 5; i++) {
        const fail = await fetch(`${base}/api/forzatura/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin1 },
          body: JSON.stringify({ password: 'PasswordErrata!' }),
        });
        assert.equal(fail.status, 403);
      }
      // 5° errore ha attivato tier 1 (60s)
      let locked = await fetch(`${base}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin1 },
        body: JSON.stringify({ password: ADMIN1_PWD }),
      });
      assert.equal(locked.status, 429);
      assert.ok(Number(locked.headers.get('retry-after')) >= 55);

      // Avanza orologio oltre 1m -> altro errore attiva tier 2 (5m = 300s)
      fakeNowMs += 61_000;
      await fetch(`${base}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin1 },
        body: JSON.stringify({ password: 'PasswordErrata!' }),
      });
      locked = await fetch(`${base}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin1 },
        body: JSON.stringify({ password: ADMIN1_PWD }),
      });
      assert.equal(locked.status, 429);
      assert.ok(Number(locked.headers.get('retry-after')) >= 290);

      // Avanza oltre 5m -> altro errore attiva tier 3 (15m = 900s)
      fakeNowMs += 301_000;
      await fetch(`${base}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin1 },
        body: JSON.stringify({ password: 'PasswordErrata!' }),
      });
      locked = await fetch(`${base}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin1 },
        body: JSON.stringify({ password: ADMIN1_PWD }),
      });
      assert.equal(locked.status, 429);
      assert.ok(Number(locked.headers.get('retry-after')) >= 890);

      // Avanza oltre 15m -> altro errore attiva tier 4 (60m = 3600s)
      fakeNowMs += 901_000;
      await fetch(`${base}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin1 },
        body: JSON.stringify({ password: 'PasswordErrata!' }),
      });
      locked = await fetch(`${base}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin1 },
        body: JSON.stringify({ password: ADMIN1_PWD }),
      });
      assert.equal(locked.status, 429);
      assert.ok(Number(locked.headers.get('retry-after')) >= 3590);

      // Avanza oltre 60m -> altro errore attiva BLOCCO PERSISTENTE fino al riavvio!
      fakeNowMs += 3_601_000;
      await fetch(`${base}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin1 },
        body: JSON.stringify({ password: 'PasswordErrata!' }),
      });
      // Anche avanzando di 24 ore resta bloccato fino al riavvio del server
      fakeNowMs += 24 * 3_600_000;
      const permLocked = await fetch(`${base}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin1 },
        body: JSON.stringify({ password: ADMIN1_PWD }),
      });
      assert.equal(permLocked.status, 429);
      assert.equal((await permLocked.json()).code, 'FORZATURA_BLOCCO_PERSISTENTE');

      const audit = (await (await fetch(`${base}/api/audit?limit=100`, { headers: { Cookie: cookieAdmin2 } })).json()).events;
      assert.ok(audit.some((e) => e.azione === 'MODIFICA_FORZATA_STAMPATA' && e.identitaForzatura?.username === 'admin1' && e.identitaForzatura?.approvatoreSecondario?.username === 'admin2'));
      assert.ok(audit.filter((e) => e.azione === 'FORZATURA_PASSWORD_ERRATA').length >= 8);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
