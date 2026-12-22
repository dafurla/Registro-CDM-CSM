import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { loadStoreWithMeta, saveStore } from '../src/store.mjs';
import { saveForzaturaUnlockPasswordSync } from '../src/forzatura.mjs';
import { computeStatistics } from '../src/stats.mjs';
import { runIntegrityCheck } from '../src/integrity.mjs';
import { composeCdmNoteForPdf } from '../src/validation.mjs';
import { filterRegisterRows } from '../src/search.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-operativita-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('Operatività CLAM: eliminazione e sostituzione righe in CDM e CSM + coerenza Verifica Integrità', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [];
    state.csmRows = [];
    await saveStore(state, tmpDir);

    const { server, port } = await startServer({
      startPort: 14810,
      maxPort: 14820,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      // 1) Inserimento 2 righe CDM e 2 righe CSM
      const c1 = await (
        await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Operatore%20CDM' },
          body: JSON.stringify({
            partita: '001/26',
            data: '2026-11-28',
            specie: 'Vongole Veraci',
            quantitaIngresso: '500',
            caliMorie: '10',
          }),
        })
      ).json();
      assert.equal(c1.ok, true);

      const c2 = await (
        await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Operatore%20CDM' },
          body: JSON.stringify({
            partita: '002/26',
            data: '2026-11-28',
            specie: 'Cozze',
            quantitaIngresso: '300',
            caliMorie: '0',
          }),
        })
      ).json();
      assert.equal(c2.ok, true);

      // 2) Eliminazione della prima riga CDM per sostituirla al medesimo posto (indice 0)
      const delCdmRes = await fetch(`http://127.0.0.1:${port}/api/rows/cdm/${c1.row.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Operatore CDM',
          perSostituzione: true,
          expectedVersion: c1.row.rowVersion,
        }),
      });
      assert.equal(delCdmRes.status, 200);
      const delCdmOut = await delCdmRes.json();
      assert.equal(delCdmOut.deletedIndex, 0);
      assert.equal(delCdmOut.totalRows, 1);

      // Reinserimento riga sostitutiva all'indice 0
      const repCdmRes = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Operatore CDM',
          partita: '001/26',
          data: '2026-11-28',
          specie: 'Fasolari',
          quantitaIngresso: '600',
          caliMorie: '20',
          _insertAtIndex: delCdmOut.deletedIndex,
          _keepExactPosition: true,
        }),
      });
      assert.equal(repCdmRes.status, 201);
      const repCdmOut = await repCdmRes.json();
      assert.equal(repCdmOut.totalRows, 2);
      assert.equal(repCdmOut.rowIndex, 0);
      const syncedAfterRep = (await (await fetch(`http://127.0.0.1:${port}/api/rows/cdm`)).json()).rows;
      assert.equal(syncedAfterRep.length, 2);
      assert.equal(syncedAfterRep[0].partita, '001/26');
      assert.equal(syncedAfterRep[0].specie, 'Fasolari');
      assert.equal(syncedAfterRep[1].partita, '002/26');

      // 3) Inserimento ed eliminazione riga nel CSM
      const s1 = await (
        await fetch(`http://127.0.0.1:${port}/api/rows/csm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operatore: 'Operatore CSM',
            partita: 'S-001/26',
            data: '2026-11-28',
            partitaCdm: '001/26',
            specie: 'Fasolari',
            quantitaIngresso: '200',
            caliMorie: '0',
            destinatario: 'Cliente Test',
          }),
        })
      ).json();
      assert.equal(s1.ok, true);

      const delCsmRes = await fetch(`http://127.0.0.1:${port}/api/rows/csm/${s1.row.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Operatore CSM', expectedVersion: s1.row.rowVersion }),
      });
      assert.equal(delCsmRes.status, 200);
      const delCsmOut = await delCsmRes.json();
      assert.equal(delCsmOut.totalRows, 0);
      // Giacenza della partita CDM 001/26 tornata interamente disponibile (580 kg)
      assert.equal(delCsmOut.quadraturaSummary.affectedPartita.giacenzaGrams, 580000);

      // 4) Verifica integrità archivio ↔ audit.log con righe eliminate
      const { state: currentState } = loadStoreWithMeta(tmpDir);
      const integrity = await runIntegrityCheck({ state: currentState, dataDir: tmpDir });
      assert.equal(integrity.ok, true);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Operatività CLAM: Stampa su Registro Ufficiale blocca modifiche/eliminazioni salvo Forzatura amministrativa motivata (CDM e CSM)', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [];
    state.csmRows = [];
    await saveStore(state, tmpDir);
    const UNLOCK_CRED = 'Sblocco-Registro-Ufficiale-2026!';
    saveForzaturaUnlockPasswordSync(UNLOCK_CRED, { dataDir: tmpDir, updatedBy: 'Admin Test' });

    const { server, port } = await startServer({
      startPort: 14821,
      maxPort: 14830,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      const cdmRow = (
        await (
          await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              operatore: 'Mario',
              partita: '001/26',
              data: '2026-11-28',
              specie: 'Vongole Veraci',
              quantitaIngresso: '1.000',
              caliMorie: '20',
            }),
          })
        ).json()
      ).row;

      const csmRow = (
        await (
          await fetch(`http://127.0.0.1:${port}/api/rows/csm`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              operatore: 'Mario',
              partita: 'S-001/26',
              data: '2026-11-28',
              partitaCdm: '001/26',
              specie: 'Vongole Veraci',
              quantitaIngresso: '500',
              caliMorie: '0',
              destinatario: 'Filiale Bologna',
            }),
          })
        ).json()
      ).row;

      // Conferma stampa su registro ufficiale per CDM e CSM
      const confCdm = await fetch(`http://127.0.0.1:${port}/api/print/confirm/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Mario', rowIds: [cdmRow.id] }),
      });
      assert.equal(confCdm.status, 200);

      const confCsm = await fetch(`http://127.0.0.1:${port}/api/print/confirm/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Mario', rowIds: [csmRow.id] }),
      });
      assert.equal(confCsm.status, 200);

      // Verifica endpoint /api/forzatura/verify
      const wrongVerify = await fetch(`http://127.0.0.1:${port}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'ERRATA' }),
      });
      assert.equal(wrongVerify.status, 403);

      const okVerify = await fetch(`http://127.0.0.1:${port}/api/forzatura/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: UNLOCK_CRED }),
      });
      assert.equal(okVerify.status, 200);

      // Dopo print/confirm, rowVersion delle righe stampate è incrementata a 2
      for (const [reg, rowId] of [
        ['cdm', cdmRow.id],
        ['csm', csmRow.id],
      ]) {
        const putBlocked = await fetch(`http://127.0.0.1:${port}/api/rows/${reg}/${rowId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operatore: 'Mario', note: 'Tentativo senza credenziale', expectedVersion: 2 }),
        });
        assert.equal(putBlocked.status, 409);
        assert.equal((await putBlocked.json()).code, 'RIGA_STAMPATA_UFFICIALE');

        const putWrongPwd = await fetch(`http://127.0.0.1:${port}/api/rows/${reg}/${rowId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operatore: 'Mario',
            note: 'Credenziale sbagliata',
            _passwordForzatura: '1234',
            _motivoForzaturaStampata: 'Motivazione valida per test credenziale errata',
            expectedVersion: 2,
          }),
        });
        assert.equal(putWrongPwd.status, 403);

        const delBlocked = await fetch(`http://127.0.0.1:${port}/api/rows/${reg}/${rowId}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operatore: 'Mario', expectedVersion: 2 }),
        });
        assert.equal(delBlocked.status, 409);
        assert.equal((await delBlocked.json()).code, 'RIGA_STAMPATA_UFFICIALE');
      }

      // Con credenziale di sblocco configurata e motivo >= 15 car.: modifica consentita sia su CDM che su CSM e tracciata nell'Audit Log
      const putCdmForced = await fetch(`http://127.0.0.1:${port}/api/rows/cdm/${cdmRow.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario',
          note: 'Correzione autorizzata con Forzatura',
          _passwordForzatura: UNLOCK_CRED,
          _motivoForzaturaStampata: 'Correzione errore materiale di trascrizione bolla',
          expectedVersion: 2,
        }),
      });
      assert.equal(putCdmForced.status, 200);
      const updatedCdm = (await putCdmForced.json()).row;
      assert.equal(updatedCdm.note, 'Correzione autorizzata con Forzatura');
      assert.equal(updatedCdm._passwordForzatura, undefined);

      const putCsmForced = await fetch(`http://127.0.0.1:${port}/api/rows/csm/${csmRow.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario',
          destinatario: 'Filiale Vicenza',
          _passwordForzatura: UNLOCK_CRED,
          _motivoForzaturaStampata: 'Aggiornamento destinatario da rettifica documento trasporto',
          expectedVersion: 2,
        }),
      });
      assert.equal(putCsmForced.status, 200);
      assert.equal((await putCsmForced.json()).row.destinatario, 'Filiale Vicenza');

      // Eliminazione forzata con credenziale di sblocco e motivo >= 15 car. su CSM (dopo PUT forzata rowVersion = 3)
      const delCsmForced = await fetch(`http://127.0.0.1:${port}/api/rows/csm/${csmRow.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario',
          _passwordForzatura: UNLOCK_CRED,
          motivo: 'Eliminazione registrazione duplicata previa verifica amministrativa',
          expectedVersion: 3,
        }),
      });
      assert.equal(delCsmForced.status, 200);

      const audit = await (await fetch(`http://127.0.0.1:${port}/api/audit`)).json();
      const azioni = audit.events.map((e) => e.azione);
      assert.ok(azioni.includes('MODIFICA_FORZATA_STAMPATA'));
      assert.ok(azioni.includes('ELIMINAZIONE_FORZATA_STAMPATA'));
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Operatività CLAM: accodamento automatico alle righe con lo stesso Lotto/Partita e avviso se già stampato su Registro Ufficiale', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [];
    state.csmRows = [];
    await saveStore(state, tmpDir);

    const { server, port } = await startServer({
      startPort: 14831,
      maxPort: 14840,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      // Inseriamo 001/26, 002/26 e 003/26
      for (const [p, sp, kg] of [
        ['001/26', 'Vongole Veraci', '400'],
        ['002/26', 'Cozze', '500'],
        ['003/26', 'Ostriche', '200'],
      ]) {
        const r = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operatore: 'Operatore CDM',
            partita: p,
            data: '2026-11-29',
            specie: sp,
            quantitaIngresso: kg,
            caliMorie: '0',
          }),
        });
        assert.equal(r.status, 201);
      }

      // 1) Nuovo acquisto con Lotto/Partita "001/26" (non ancora stampato): viene accodato subito dopo 001/26 (indice 1, prima di 002/26!)
      const addSameLotto = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Operatore CDM',
          partita: '001/26',
          data: '2026-11-29',
          specie: 'Vongole Veraci',
          quantitaIngresso: '350',
          caliMorie: '10',
          _autoPartita: false,
        }),
      });
      assert.equal(addSameLotto.status, 201);
      const outSame = await addSameLotto.json();
      assert.equal(outSame.queuedToExistingLotto, true);
      const rowsAfterSame = (await (await fetch(`http://127.0.0.1:${port}/api/rows/cdm`)).json()).rows;
      assert.deepEqual(
        rowsAfterSame.map((r) => r.partita),
        ['001/26', '001/26', '002/26', '003/26']
      );

      // Verifica Quadratura e Statistiche sul Lotto multi-riga 001/26: 400 + (350 - 10) = 740 Kg netti
      const lottoQuad = outSame.quadraturaSummary.affectedPartita;
      assert.equal(lottoQuad.uscitaNettaGrams, 740000);

      // 2) Ora stampiamo su Registro Ufficiale le prime due righe del Lotto 001/26
      const lottoIds = rowsAfterSame.filter((r) => r.partita === '001/26').map((r) => r.id);
      const printRes = await fetch(`http://127.0.0.1:${port}/api/print/confirm/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Operatore CDM', rowIds: lottoIds }),
      });
      assert.equal(printRes.status, 200);

      // 3) Nuovo acquisto con Lotto "001/26" già stampato su registro ufficiale -> 409 REGISTRO_GIA_STAMPATO
      const warnPrinted = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Operatore CDM',
          partita: '001/26',
          data: '2026-11-30',
          specie: 'Vongole Veraci',
          quantitaIngresso: '260',
          caliMorie: '0',
          _autoPartita: false,
        }),
      });
      assert.equal(warnPrinted.status, 409);
      const warnBody = await warnPrinted.json();
      assert.equal(warnBody.code, 'REGISTRO_GIA_STAMPATO');
      assert.match(warnBody.error, /già stampato/i);

      // 4) Confermando con "Sì" (_confermaAccodaStampato: true) -> aggiunge e accoda la terza riga di 001/26 all'indice 2!
      const confirmAdd = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Operatore CDM',
          partita: '001/26',
          data: '2026-11-30',
          specie: 'Vongole Veraci',
          quantitaIngresso: '260',
          caliMorie: '0',
          _autoPartita: false,
          _confermaAccodaStampato: true,
        }),
      });
      assert.equal(confirmAdd.status, 201);
      const confirmOut = await confirmAdd.json();
      const rowsAfterConfirm = (await (await fetch(`http://127.0.0.1:${port}/api/rows/cdm`)).json()).rows;
      assert.deepEqual(
        rowsAfterConfirm.map((r) => r.partita),
        ['001/26', '001/26', '001/26', '002/26', '003/26']
      );
      assert.equal(rowsAfterConfirm[2].quantitaIngresso, '260');
      assert.equal(rowsAfterConfirm[2].stampata, false);

      // Totale Lotto 001/26 = 740 + 260 = 1.000 Kg; verifica coincidenza con Statistiche
      const stats = computeStatistics(rowsAfterConfirm, []);
      assert.equal(stats.totali.coincideConQuadratura, true);
      const q001 = confirmOut.quadraturaSummary.affectedPartita;
      assert.equal(q001.uscitaNettaGrams, 1000000);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Operatività CLAM: Vendite Dirette multiple (DdT + Fattura) e quota inviata a CSM (CDM -> CSM) sulla stessa partita CDM con mappatura foglio prestampato Clodia Print', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [];
    state.csmRows = [];
    await saveStore(state, tmpDir);
    const UNLOCK_SALE_CRED = 'Sblocco-Vendite-Dirette-2026!';
    saveForzaturaUnlockPasswordSync(UNLOCK_SALE_CRED, { dataDir: tmpDir, updatedBy: 'Admin Test' });

    const { server, port } = await startServer({
      startPort: 14841,
      maxPort: 14850,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      // 1) Creazione partita CDM 001/26 (1.000 Kg netti depurati) con 1ª vendita diretta immediata da 400 Kg su DdT 1820
      const createRes = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Operatore CDM',
          partita: '001/26',
          data: '2026-11-30',
          specie: 'Vongole Veraci',
          quantitaIngresso: '1.020',
          caliMorie: '20',
          _venditaTipoDoc: 'DDT',
          _venditaNumDoc: '1820',
          _venditaDestinatario: 'Pescheria Laguna',
          _venditaQuantita: '400',
        }),
      });
      assert.equal(createRes.status, 201);
      const createdOut = await createRes.json();
      const cdmId = createdOut.row.id;

      // Mappatura per foglio prestampato Clodia Print: Al CSM vuoto, DdR Sigla = DDT, DdR n° = 1820, Note con Destinatario
      assert.equal(createdOut.row.alCsmNum, '');
      assert.equal(createdOut.row.alCdmNum, '');
      assert.equal(createdOut.row.ddrUscitaSigla, 'DDT');
      assert.equal(createdOut.row.ddrUscitaNum, '1820');
      assert.match(composeCdmNoteForPdf(createdOut.row), /Pescheria Laguna/);
      assert.equal(createdOut.quadraturaSummary.affectedPartita.vendutoDirettoGrams, 400000);
      assert.equal(createdOut.quadraturaSummary.affectedPartita.giacenzaGrams, 600000);

      // 2) 2ª vendita diretta parziale sulla stessa partita: Fattura n° 310 per 350 Kg
      const sale2Res = await fetch(`http://127.0.0.1:${port}/api/rows/cdm/${cdmId}/vendite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Operatore CDM',
          expectedVersion: createdOut.row.rowVersion,
          tipoDoc: 'FATTURA',
          numDoc: '310',
          data: '2026-11-30',
          quantita: '350',
          destinatario: 'Ristorante Da Mario',
        }),
      });
      assert.equal(sale2Res.status, 201);
      const sale2Out = await sale2Res.json();
      assert.equal(sale2Out.row.ddrUscitaSigla, 'DDT/FT');
      assert.equal(sale2Out.row.ddrUscitaNum, '1820,310');
      assert.match(composeCdmNoteForPdf(sale2Out.row), /DDT 1820 Pescheria Laguna/);
      assert.match(composeCdmNoteForPdf(sale2Out.row), /FT 310 Ristorante Da Mario/);
      assert.equal(sale2Out.quadraturaSummary.affectedPartita.vendutoDirettoGrams, 750000);
      assert.equal(sale2Out.quadraturaSummary.affectedPartita.giacenzaGrams, 250000);

      // 3) Tentativo di 3ª vendita diretta da 300 Kg (supera i 250 Kg residui) -> 409 GIACENZA_SUPERATA
      const exceedRes = await fetch(`http://127.0.0.1:${port}/api/rows/cdm/${cdmId}/vendite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Operatore CDM',
          expectedVersion: sale2Out.row.rowVersion,
          tipoDoc: 'DDT',
          numDoc: '1825',
          data: '2026-11-30',
          quantita: '300',
          destinatario: 'Altro Cliente',
        }),
      });
      assert.equal(exceedRes.status, 409);
      assert.equal((await exceedRes.json()).code, 'GIACENZA_SUPERATA');

      // 4) Passaggio unidirezionale CDM -> CSM dei restanti 250 Kg
      const transferRes = await fetch(`http://127.0.0.1:${port}/api/transfer-to-csm/${cdmId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Operatore CSM',
          expectedVersion: sale2Out.row.rowVersion,
          quantitaIngresso: '250',
          ddtUscita: 'FT 415',
          destinatario: 'Filiale di Bologna - Via P. Canali, 1',
        }),
      });
      assert.equal(transferRes.status, 201);
      const transferOut = await transferRes.json();

      // Giacenza residua = 1.000 - 750 (vendite dirette) - 250 (inviati a CSM) = 0 Kg -> QUADRATA!
      const pQuad = transferOut.quadraturaSummary.affectedPartita;
      assert.equal(pQuad.uscitaNettaGrams, 1000000);
      assert.equal(pQuad.vendutoDirettoGrams, 750000);
      assert.equal(pQuad.speditoCsmGrams, 250000);
      assert.equal(pQuad.giacenzaGrams, 0);
      assert.equal(pQuad.statoQuadratura, 'QUADRATA');

      // Coincidenza esatta al grammo tra Statistiche e Quadratura + presenza clienti vendita diretta
      const syncedCdm = (await (await fetch(`http://127.0.0.1:${port}/api/rows/cdm`)).json()).rows;
      const syncedCsm = (await (await fetch(`http://127.0.0.1:${port}/api/rows/csm`)).json()).rows;
      const stats = computeStatistics(syncedCdm, syncedCsm);
      assert.equal(stats.totali.coincideConQuadratura, true);
      assert.equal(stats.totali.vendutoDirettoCdmGrams, 750000);
      assert.equal(stats.totali.speditoCsmCollegatoGrams, 250000);
      assert.equal(stats.totali.giacenzaResiduaCdmGrams, 0);
      assert.ok(stats.perDestinatario.some((d) => d.destinatario === 'Pescheria Laguna'));
      assert.ok(stats.perDestinatario.some((d) => d.destinatario === 'Ristorante Da Mario'));

      // Ricerca per numero Fattura (310) o Destinatario vendita diretta CDM
      assert.equal(filterRegisterRows(syncedCdm, { docNum: '310' }).length, 1);
      assert.equal(filterRegisterRows(syncedCdm, { destinatario: 'mario' }).length, 1);

      // Storia della partita CDM mostra sia le 2 vendite dirette sia il passaggio al CSM
      const histRes = await (
        await fetch(`http://127.0.0.1:${port}/api/partita-history?partita=001/26`)
      ).json();
      assert.equal(histRes.history.venditeDirette.length, 2);
      assert.equal(histRes.history.csmShipments.length, 1);

      // 5) Se la riga CDM viene stampata su Registro Ufficiale, nuovi scarichi sono bloccati salvo Forzatura autorizzata
      const confOut = await (
        await fetch(`http://127.0.0.1:${port}/api/print/confirm/cdm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operatore: 'Operatore CDM', rowIds: [cdmId] }),
        })
      ).json();
      const printedCdmVer = confOut.markedRows.find((r) => r.id === cdmId).rowVersion;
      const delSaleBlocked = await fetch(
        `http://127.0.0.1:${port}/api/rows/cdm/${cdmId}/vendite/${sale2Out.sale.id}`,
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operatore: 'Operatore CDM', expectedVersion: printedCdmVer }),
        }
      );
      assert.equal(delSaleBlocked.status, 409);
      assert.equal((await delSaleBlocked.json()).code, 'RIGA_STAMPATA_UFFICIALE');

      const delSaleForced = await fetch(
        `http://127.0.0.1:${port}/api/rows/cdm/${cdmId}/vendite/${sale2Out.sale.id}`,
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operatore: 'Operatore CDM',
            _passwordForzatura: UNLOCK_SALE_CRED,
            _motivoForzaturaStampata: 'Annullamento fattura vendita diretta errata su riga stampata',
            expectedVersion: printedCdmVer,
          }),
        }
      );
      assert.equal(delSaleForced.status, 200);
      assert.equal((await delSaleForced.json()).quadraturaSummary.affectedPartita.giacenzaGrams, 350000);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
