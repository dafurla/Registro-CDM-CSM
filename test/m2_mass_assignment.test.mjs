import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { createInitialData, saveStore } from '../src/store.mjs';
import { createDefaultConfig, saveConfig } from '../src/config.mjs';
import { validateNewUserPayload, saveUsers } from '../src/auth.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-m2-mass-'));
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('M2 Whitelist rigorosa anti mass-assignment (422) su POST/PUT righe, PUT /api/state, PUT /api/config e POST/PATCH /api/users', async () => {
  const tmpDir = makeTempDir();
  try {
    const init = createInitialData();
    init.cdmRows = [];
    init.csmRows = [];
    await saveStore(init, tmpDir);

    const cfg = createDefaultConfig();
    cfg.rete.richiediAutenticazione = true;
    await saveConfig(cfg, tmpDir);

    const ADMIN_PWD = 'AdminMassTest-2026!';
    const adminUser = validateNewUserPayload(
      { username: 'admin', nomeCompleto: 'Admin Originale', password: ADMIN_PWD, ruolo: 'admin' },
      []
    ).user;
    const opUser = validateNewUserPayload(
      { username: 'opcdm', nomeCompleto: 'Operatore CDM', password: 'OperatoreCdm-2026!', ruolo: 'operatore_cdm' },
      [adminUser]
    ).user;
    await saveUsers([adminUser, opUser], tmpDir);

    const { server, port } = await startServer({
      startPort: 15470,
      maxPort: 15485,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      const base = `http://127.0.0.1:${port}`;
      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: ADMIN_PWD }),
      });
      const adminCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
      const hdrs = { 'Content-Type': 'application/json', Cookie: adminCookie };

      // 1) POST /api/rows/cdm rifiuta (422) qualsiasi campo di sistema o non ammesso
      const systemFields = [
        ['id', 'id-forzato'],
        ['volumeId', 'vol-falso'],
        ['rowVersion', 99],
        ['stato', 'ANNULLATA'],
        ['stampata', true],
        ['stampataPagina', 5],
        ['stampataRigaFoglio', 2],
        ['stampataAt', '2020-01-01T00:00:00Z'],
        ['stampataDa', 'Falsario'],
        ['creatoDa', 'Falsario'],
        ['createdAt', '1999-01-01T00:00:00Z'],
        ['modificatoDa', 'Falsario'],
        ['updatedAt', '1999-01-01T00:00:00Z'],
        ['annullataAt', '2020-01-01T00:00:00Z'],
        ['annullataDa', 'Falsario'],
        ['annullataMotivo', 'Falso'],
        ['sostituitaDa', 'id-2'],
        ['rettificaDi', 'id-1'],
        ['venditeDirette', [{ id: 'fake', tipoDoc: 'DDT', numDoc: '1', quantitaGrams: 1 }]],
        ['quantitaIngressoGrams', 9999999],
        ['caliMorieGrams', 0],
        ['quantitaUscitaGrams', 9999999],
        ['campoSconosciuto', 'valore'],
      ];

      for (const [sysKey, sysVal] of systemFields) {
        const badPost = await fetch(`${base}/api/rows/cdm`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({
            partita: '001/26',
            data: '2026-11-30',
            specie: 'Vongole Veraci',
            quantitaIngresso: '500',
            caliMorie: '0',
            [sysKey]: sysVal,
          }),
        });
        assert.equal(badPost.status, 422, `POST con campo di sistema "${sysKey}" deve rispondere 422`);
      }

      // Crea una riga CDM valida e registra una vendita diretta legittima tramite /vendite
      const okPost = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({
          partita: '001/26',
          data: '2026-11-30',
          specie: 'Vongole Veraci',
          quantitaIngresso: '500',
          caliMorie: '0',
        }),
      });
      assert.equal(okPost.status, 201);
      const created = (await okPost.json()).row;

      const saleRes = await fetch(`${base}/api/rows/cdm/${created.id}/vendite`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({
          expectedVersion: created.rowVersion,
          tipoDoc: 'DDT',
          numDoc: '801',
          data: '2026-11-30',
          quantita: '100',
          destinatario: 'Cliente Reale',
        }),
      });
      assert.equal(saleRes.status, 201);
      const rowWithSale = (await saleRes.json()).row;

      // 2) PUT /api/rows/cdm/:id rifiuta (422) ogni campo di sistema (inclusi creatoDa, createdAt, venditeDirette, *Grams)
      for (const [sysKey, sysVal] of systemFields) {
        const badPut = await fetch(`${base}/api/rows/cdm/${created.id}`, {
          method: 'PUT',
          headers: hdrs,
          body: JSON.stringify({
            expectedVersion: rowWithSale.rowVersion,
            note: 'Tentativo mass-assignment',
            [sysKey]: sysVal,
          }),
        });
        assert.equal(badPut.status, 422, `PUT con campo di sistema "${sysKey}" deve rispondere 422`);
      }

      // PUT valida su campi whitelisted mantiene intatti creatoDa, createdAt e venditeDirette
      const cleanPut = await fetch(`${base}/api/rows/cdm/${created.id}`, {
        method: 'PUT',
        headers: hdrs,
        body: JSON.stringify({
          expectedVersion: rowWithSale.rowVersion,
          note: 'Nota legittima aggiornata',
        }),
      });
      assert.equal(cleanPut.status, 200);
      const afterPut = (await cleanPut.json()).row;
      assert.equal(afterPut.creatoDa, created.creatoDa);
      assert.equal(afterPut.createdAt, created.createdAt);
      assert.equal(afterPut.venditeDirette.length, 1);
      assert.equal(afterPut.venditeDirette[0].numDoc, '801');

      // 3) PUT /api/state e PUT /api/config rifiutano campi di sistema / sconosciuti con 422
      const badState = await fetch(`${base}/api/state`, {
        method: 'PUT',
        headers: hdrs,
        body: JSON.stringify({ schemaVersion: 999 }),
      });
      assert.equal(badState.status, 422);

      const badCfg = await fetch(`${base}/api/config`, {
        method: 'PUT',
        headers: hdrs,
        body: JSON.stringify({ schemaVersion: 999 }),
      });
      assert.equal(badCfg.status, 422);

      // 4) POST /api/users e PATCH /api/users/:id: campi non ammessi -> 422; ruolo non valido in PATCH -> 422
      const badCreateUser = await fetch(`${base}/api/users`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({
          username: 'hacker',
          nomeCompleto: 'Hacker',
          password: 'PasswordValida-2026!',
          ruolo: 'sola_lettura',
          passwordHash: 'deadbeef',
        }),
      });
      assert.equal(badCreateUser.status, 422);

      const badPatchRole = await fetch(`${base}/api/users/${opUser.id}`, {
        method: 'PATCH',
        headers: hdrs,
        body: JSON.stringify({ ruolo: 'super_admin_inesistente' }),
      });
      assert.equal(badPatchRole.status, 422);

      const badPatchSys = await fetch(`${base}/api/users/${opUser.id}`, {
        method: 'PATCH',
        headers: hdrs,
        body: JSON.stringify({ passwordHash: 'deadbeef' }),
      });
      assert.equal(badPatchSys.status, 422);

      // Verifica che il ruolo di opUser sia rimasto invariato
      const usersList = (await (await fetch(`${base}/api/users`, { headers: hdrs })).json()).users;
      assert.equal(usersList.find((u) => u.id === opUser.id).ruolo, 'operatore_cdm');
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
