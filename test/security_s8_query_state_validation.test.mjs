import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { saveForzaturaUnlockPasswordSync } from '../src/forzatura.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-sec-s8-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('S8 Validazione URL lunghi, parametri numerici NaN/Infinity su PDF/quadratura/volumi, struttura PUT /api/state e lanBindHost', async () => {
  const tmpDir = makeTempDir();
  const UNLOCK_S8 = 'Sblocco-Config-S8-2026!';
  try {
    saveForzaturaUnlockPasswordSync(UNLOCK_S8, { dataDir: tmpDir, updatedBy: 'Admin Test' });
    const { server, port } = await startServer({ startPort: 15260, maxPort: 15270, dataDir: tmpDir, quiet: true });
    try {
      const base = `http://127.0.0.1:${port}`;

      // 1) URL eccessivamente lungo (> 8192 caratteri) -> 400
      const hugeUrl = await fetch(`${base}/api/quadratura?q=${'A'.repeat(9000)}`);
      assert.equal(hugeUrl.status, 400);

      // 2) Parametri numerici non finiti o fuori range su PDF, calibrazione, quadratura e audit -> 400
      for (const badQuery of [
        '/api/pdf/calibrazione?scalaPercent=Infinity',
        '/api/pdf/calibrazione?scalaPercent=NaN',
        '/api/pdf/calibrazione?scalaPercent=-50',
        '/api/pdf/calibrazione?offsetMmX=1e309',
        '/api/pdf/calibrazione?offsetMmY=5000',
        '/api/pdf/cdm?startPageNumber=Infinity',
        '/api/pdf/cdm?startPageNumber=0',
        '/api/pdf/cdm?minTablePages=9999',
        '/api/pdf/cdm?scalaPercent=0',
        '/api/quadratura?sogliaGiorni=abc',
        '/api/quadratura?sogliaGiorni=-5',
        '/api/pdf/quadratura?sogliaGiorni=NaN',
        '/api/export-csv/quadratura?sogliaGiorni=999999',
      ]) {
        const r = await fetch(`${base}${badQuery}`);
        assert.equal(r.status, 400, `GET ${badQuery} deve rispondere 400`);
      }

      // 3) Rollover volume con pagineNuovoVolume non valido (Infinity / negativo / oltre 2000) -> 400
      for (const badRoll of [
        { pagineNuovoVolume: -10 },
        { pagineNuovoVolume: 999999 },
        { pagineNuovoVolume: 'abc' },
        { modalitaNumerazione: 'invalida' },
      ]) {
        const r = await fetch(`${base}/api/volumes/cdm/rollover`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(badRoll),
        });
        assert.equal(r.status, 400, `rollover ${JSON.stringify(badRoll)} deve rispondere 400`);
      }

      // 4) PUT /api/state con struttura corrotta (catalogs con elementi null, volumes diretto, profiliStampante invalidi) -> 400
      //    e verifica che una successiva GET /api/state continui a rispondere 200 senza corruzione in memoria
      for (const badPatch of [
        { volumes: [] },
        { catalogs: 'non-oggetto' },
        { catalogs: { specie: [null] } },
        { catalogs: { chiaveSconosciuta: [] } },
        { profiliStampante: [{ id: 'p1', nome: 'Bad', formatoCarta: 'a3;evil', scalaPercent: 100 }] },
        { settings: ['non-oggetto'] },
      ]) {
        const r = await fetch(`${base}/api/state`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(badPatch),
        });
        assert.equal(r.status, 400, `PUT /api/state con ${JSON.stringify(badPatch)} deve rispondere 400`);
      }
      const stateAfter = await fetch(`${base}/api/state`);
      assert.equal(stateAfter.status, 200);

      // 5) PUT /api/config con lanBindHost non-IP -> 422 (errore validazione configurazione)
      const badCfg = await fetch(`${base}/api/config`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Operatore': 'Admin Test',
          'X-Forzatura-Password': UNLOCK_S8,
        },
        body: JSON.stringify({ rete: { lanBindHost: 'dominio-non-ip.example' } }),
      });
      assert.equal(badCfg.status, 422);
      const badCfgOut = await badCfg.json();
      assert.ok(badCfgOut.errors?.['rete.lanBindHost']);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
