import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { createDefaultConfig } from '../src/config.mjs';
import { saveForzaturaUnlockPasswordSync } from '../src/forzatura.mjs';
import {
  validateAndNormalizeRow,
  validateVenditaDirettaPayload,
} from '../src/validation.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-b4b-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('B4b Plausibilità quantità: soglia default 50.000 Kg configurabile con conferma esplicita (_confirmedAmbiguous) su ingresso, uscita, vendita e spedizione + hard limit assoluto invalicabile', async () => {
  // 1) Config predefinita espone validazione.sogliaPlausibilitaKg = 50000
  const defCfg = createDefaultConfig();
  assert.equal(defCfg.validazione?.sogliaPlausibilitaKg, 50000);

  // 2) Unit test: esattamente 50.000 Kg passa senza conferma; 50.001 Kg richiede conferma esplicita;
  //    con _confirmedAmbiguous passa; oltre hard limit (es. 1.000.000.000 Kg) viene SEMPRE rifiutato anche se confermato!
  const okAtThreshold = validateAndNormalizeRow('cdm', {
    partita: '001/26',
    data: '2026-06-10',
    specie: 'Vongole Veraci',
    quantitaIngresso: '50.000',
    caliMorie: '0',
  });
  assert.equal(okAtThreshold.ok, true, '50.000 Kg esatti entro la soglia default devono passare');

  const overThresholdUnconfirmed = validateAndNormalizeRow('cdm', {
    partita: '002/26',
    data: '2026-06-10',
    specie: 'Vongole Veraci',
    quantitaIngresso: '60.000',
    caliMorie: '500',
  });
  assert.equal(overThresholdUnconfirmed.ok, false, '60.000 Kg senza conferma devono richiedere conferma di plausibilità');
  assert.ok(overThresholdUnconfirmed.ambiguous.quantitaIngresso?.plausibilityConfirmationRequired);
  assert.equal(overThresholdUnconfirmed.ambiguous.quantitaIngresso.candidates[0].grams, 60_000_000);

  const overThresholdConfirmedIn = validateAndNormalizeRow(
    'cdm',
    {
      partita: '002/26',
      data: '2026-06-10',
      specie: 'Vongole Veraci',
      quantitaIngresso: '60.000',
      caliMorie: '500',
    },
    [],
    { confirmedAmbiguous: { quantitaIngresso: 60_000_000 } }
  );
  assert.equal(overThresholdConfirmedIn.ok, true, '60.000 Kg confermati devono essere accettati');
  assert.equal(overThresholdConfirmedIn.normalized.quantitaUscitaGrams, 59_500_000);

  // Anche conferma tramite il campo d'uscita (quantitaUscita / pesoConfezionato) è accettata
  const overThresholdConfirmedOut = validateAndNormalizeRow(
    'cdm',
    {
      partita: '002/26',
      data: '2026-06-10',
      specie: 'Vongole Veraci',
      quantitaIngresso: '60.000',
      caliMorie: '500',
    },
    [],
    { confirmedAmbiguous: { quantitaUscita: 59_500_000 } }
  );
  assert.equal(overThresholdConfirmedOut.ok, true, 'Conferma esplicita su uscita sblocca la soglia di plausibilità');

  // Hard limit assoluto (> 900.000.000 Kg): fallisce anche con stringa e anche tentando bypass in confirmedAmbiguous
  const overHardLimitStr = validateAndNormalizeRow('cdm', {
    partita: '003/26',
    data: '2026-06-10',
    specie: 'Cozze',
    quantitaIngresso: '950.000.000',
    caliMorie: '0',
  });
  assert.equal(overHardLimitStr.ok, false);
  assert.equal(Boolean(overHardLimitStr.ambiguous.quantitaIngresso), false, 'Oltre hard limit NON è confermabile');

  const overHardLimitBypassAttempt = validateAndNormalizeRow(
    'cdm',
    {
      partita: '003/26',
      data: '2026-06-10',
      specie: 'Cozze',
      quantitaIngresso: '950.000.000',
      caliMorie: '0',
    },
    [],
    { confirmedAmbiguous: { quantitaIngresso: 950_000_000_000 } }
  );
  assert.equal(overHardLimitBypassAttempt.ok, false, 'Hard limit non può essere aggirato tramite confirmedAmbiguous');

  // Unit test vendita diretta oltre soglia e oltre hard limit
  const saleOverUnconf = validateVenditaDirettaPayload({
    tipoDoc: 'DDT',
    numDoc: '101',
    data: '2026-06-10',
    quantita: '55.000',
  });
  assert.equal(saleOverUnconf.ok, false);
  assert.ok(saleOverUnconf.ambiguous.quantita?.plausibilityConfirmationRequired);

  const saleOverConf = validateVenditaDirettaPayload(
    {
      tipoDoc: 'DDT',
      numDoc: '101',
      data: '2026-06-10',
      quantita: '55.000',
    },
    { confirmedAmbiguousQuantita: 55_000_000 }
  );
  assert.equal(saleOverConf.ok, true);

  const saleOverHard = validateVenditaDirettaPayload(
    {
      tipoDoc: 'DDT',
      numDoc: '101',
      data: '2026-06-10',
      quantita: '950.000.000',
    },
    { confirmedAmbiguousQuantita: 950_000_000_000 }
  );
  assert.equal(saleOverHard.ok, false);

  // 3) Test d'integrazione API: configurazione soglia personalizzata (es. 10.000 Kg) e verifica su:
  //    - POST CDM (ingresso/uscita)
  //    - POST /vendite (vendita diretta)
  //    - POST /api/transfer-to-csm e POST CSM (spedizione)
  const tmpDir = makeTempDir();
  try {
    const UNLOCK_B4B = 'SbloccoB4b_Sicuro#2026!';
    saveForzaturaUnlockPasswordSync(UNLOCK_B4B, { dataDir: tmpDir, updatedBy: 'Admin B4b' });

    const { server, port } = await startServer({
      startPort: 15680,
      maxPort: 15690,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      const base = `http://127.0.0.1:${port}`;

      // Aggiorna config: sogliaPlausibilitaKg = 10.000 Kg
      const putCfg = await fetch(`${base}/api/config`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Operatore': 'Mario Rossi',
          'X-Forzatura-Password': UNLOCK_B4B,
        },
        body: JSON.stringify({
          validazione: { sogliaPlausibilitaKg: 10000 },
        }),
      });
      assert.equal(putCfg.status, 200);
      const savedCfg = (await putCfg.json()).config;
      assert.equal(savedCfg.validazione.sogliaPlausibilitaKg, 10000);

      // a) Ingresso/Uscita CDM da 25.000 Kg (> 10.000 Kg) senza conferma -> 422 con ambiguous.quantitaIngresso
      const postCdmUnconf = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          partita: '001/26',
          data: '2026-06-10',
          specie: 'Vongole Veraci',
          quantitaIngresso: '25.000',
          caliMorie: '0',
        }),
      });
      assert.equal(postCdmUnconf.status, 422);
      const postCdmUnconfBody = await postCdmUnconf.json();
      assert.ok(postCdmUnconfBody.ambiguous?.quantitaIngresso?.plausibilityConfirmationRequired);

      // Con conferma esplicita _confirmedAmbiguous -> 201
      const postCdmConf = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          partita: '001/26',
          data: '2026-06-10',
          specie: 'Vongole Veraci',
          quantitaIngresso: '25.000',
          caliMorie: '0',
          _confirmedAmbiguous: { quantitaIngresso: 25_000_000 },
        }),
      });
      assert.equal(postCdmConf.status, 201);
      const cdmRow = (await postCdmConf.json()).row;

      // b) Vendita diretta da 12.000 Kg (> 10.000 Kg) senza conferma -> 422; con _confirmedAmbiguousQuantita -> 201
      const saleUnconf = await fetch(`${base}/api/rows/cdm/${cdmRow.id}/vendite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          expectedVersion: cdmRow.rowVersion,
          tipoDoc: 'DDT',
          numDoc: '501',
          data: '2026-06-10',
          quantita: '12.000',
          destinatario: 'Mercato Ittico',
        }),
      });
      assert.equal(saleUnconf.status, 422);
      const saleUnconfBody = await saleUnconf.json();
      assert.ok(saleUnconfBody.ambiguous?.quantita?.plausibilityConfirmationRequired);

      const saleConf = await fetch(`${base}/api/rows/cdm/${cdmRow.id}/vendite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          expectedVersion: cdmRow.rowVersion,
          tipoDoc: 'DDT',
          numDoc: '501',
          data: '2026-06-10',
          quantita: '12.000',
          destinatario: 'Mercato Ittico',
          _confirmedAmbiguousQuantita: 12_000_000,
        }),
      });
      assert.equal(saleConf.status, 201);
      const cdmAfterSale = (await saleConf.json()).row;

      // c) Spedizione CSM tramite transfer-to-csm da 13.000 Kg (> 10.000 Kg) senza conferma -> 422; con conferma -> 201
      const trUnconf = await fetch(`${base}/api/transfer-to-csm/${cdmRow.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          expectedVersion: cdmAfterSale.rowVersion,
          quantitaIngresso: '13.000',
          destinatario: 'Filiale Bologna',
        }),
      });
      assert.equal(trUnconf.status, 422);
      const trUnconfBody = await trUnconf.json();
      assert.ok(trUnconfBody.ambiguous?.quantitaIngresso?.plausibilityConfirmationRequired);

      const trConf = await fetch(`${base}/api/transfer-to-csm/${cdmRow.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          expectedVersion: cdmAfterSale.rowVersion,
          quantitaIngresso: '13.000',
          destinatario: 'Filiale Bologna',
          _confirmedAmbiguous: { quantitaIngresso: 13_000_000 },
        }),
      });
      assert.equal(trConf.status, 201);

      // d) Spedizione CSM diretta oltre hard limit -> 422 non confermabile
      const csmOverHard = await fetch(`${base}/api/rows/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          partita: 'S-099/26',
          data: '2026-06-10',
          partitaCdm: '-',
          specie: 'Cozze',
          quantitaIngresso: '950.000.000',
          caliMorie: '0',
          _confirmedAmbiguous: { quantitaIngresso: 950_000_000_000 },
        }),
      });
      assert.equal(csmOverHard.status, 422);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
