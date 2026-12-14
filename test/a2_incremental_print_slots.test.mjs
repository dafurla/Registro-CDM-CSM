import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { startServer } from '../src/server.mjs';
import { loadStoreWithMeta, saveStore } from '../src/store.mjs';
import { loadConfigSync, saveConfig } from '../src/config.mjs';
import { REGISTER_GEOMETRY } from '../src/pdfEngine.mjs';
import { runIntegrityCheck } from '../src/integrity.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-a2-slots-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

function inflateStreams(pdfBuf) {
  const latin = pdfBuf.toString('latin1');
  const objRe = /(?:^|\r|\n)(\d+)\s+0\s+obj\r?\n([\s\S]*?)\r?\nendobj/g;
  const out = [];
  let m;
  while ((m = objRe.exec(latin)) !== null) {
    const body = m[2];
    const lenMatch = /\/Filter\/FlateDecode\/Length\s+(\d+)>>\r?\nstream\r?\n/.exec(body);
    if (!lenMatch) continue;
    const len = Number(lenMatch[1]);
    const headerStr = `${m[1]} 0 obj\n`;
    const bodyStart = m.index + m[0].indexOf(`${m[1]} 0 obj`) + headerStr.length;
    const streamIdx = latin.indexOf('stream\n', bodyStart);
    if (streamIdx === -1) continue;
    out.push(zlib.inflateSync(pdfBuf.subarray(streamIdx + 7, streamIdx + 7 + len)).toString('latin1'));
  }
  return out.join('\n');
}

test('A2 PoC: 3 righe stampate e accodamento a 001/26 assegna riga 4 (mai riga 2 occupata), marca fuoriSequenza e avvisa nei PDF warnings', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [];
    state.csmRows = [];
    await saveStore(state, tmpDir);

    const { server, port } = await startServer({ startPort: 15320, maxPort: 15330, dataDir: tmpDir, quiet: true });
    try {
      const base = `http://127.0.0.1:${port}`;
      const createdIds = [];
      for (const [partita, specie, kg] of [
        ['001/26', 'Vongole Veraci', '400'],
        ['002/26', 'Cozze', '500'],
        ['003/26', 'Ostriche', '200'],
      ]) {
        const res = await fetch(`${base}/api/rows/cdm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operatore: 'Anna',
            partita,
            data: '2026-11-29',
            specie,
            quantitaIngresso: kg,
            caliMorie: '0',
          }),
        });
        assert.equal(res.status, 201);
        createdIds.push((await res.json()).row.id);
      }

      // Conferma la stampa di TUTTE e 3 le righe (occupano Pag. 1, righe 1, 2, 3)
      const conf = await fetch(`${base}/api/print/confirm/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Anna', rowIds: createdIds }),
      });
      assert.equal(conf.status, 200);

      // Accoda una nuova riga al lotto già stampato 001/26 (con conferma _confermaAccodaStampato: true)
      const addQueued = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Anna',
          partita: '001/26',
          data: '2026-11-30',
          specie: 'Vongole Veraci',
          quantitaIngresso: '150',
          caliMorie: '0',
          _confermaAccodaStampato: true,
        }),
      });
      assert.equal(addQueued.status, 201);
      const queuedOut = await addQueued.json();
      assert.equal(queuedOut.row.fuoriSequenza, true, 'La riga deve essere marcata fuoriSequenza: true');

      // Il piano di stampa incrementale DEVE assegnare la nuova riga a Pag. 1, Riga 4 (MAI Riga 2 già di 002/26!)
      const planRes = await fetch(`${base}/api/print/plan/cdm`);
      const { plan } = await planRes.json();
      assert.deepEqual(plan.targetRowIds, [queuedOut.row.id]);
      assert.equal(plan.sheets.length, 1);
      assert.equal(plan.sheets[0].paginaRegistro, 1);
      assert.equal(plan.sheets[0].rows.length, 1);
      assert.equal(plan.sheets[0].rows[0].rigaFoglio, 4);

      // Verifica PDF solo_dati_a3 onlyUnprinted=true: coordinata Y della riga 4 (indice 3)
      const pdfRes = await fetch(`${base}/api/pdf/cdm?layoutMode=solo_dati_a3&includeCover=false&onlyUnprinted=true`);
      assert.equal(pdfRes.status, 200);
      const pdfContent = inflateStreams(Buffer.from(await pdfRes.arrayBuffer()));
      const expectedRow4Y = (REGISTER_GEOMETRY.cdm.rowDotsY[3] + 1.65).toFixed(2);
      assert.match(pdfContent, new RegExp(`${expectedRow4Y} Td \\(001\\/26\\) Tj`));

      // Verifica avviso esplicito nei PDF warnings
      const warnRes = await fetch(`${base}/api/pdf-warnings/cdm?onlyUnprinted=true`);
      const warnOut = await warnRes.json();
      assert.ok(
        warnOut.warnings.some((w) => w.rowId === queuedOut.row.id && w.tipo === 'FUORI_SEQUENZA'),
        'Deve esserci un warning FUORI_SEQUENZA per la riga accodata dopo righe stampate'
      );

      // Confermando anche la 4a riga, Verifica Integrità deve essere completamente verde (zero slot duplicati)
      const conf2 = await fetch(`${base}/api/print/confirm/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Anna', rowIds: [queuedOut.row.id] }),
      });
      assert.equal(conf2.status, 200);
      const verRes = await fetch(`${base}/api/system/verify-integrity`, { method: 'POST' });
      const verOut = await verRes.json();
      assert.equal(verOut.report.ok, true, JSON.stringify(verOut.report.errors));
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('A2 Blocco eliminazione prima di riga stampata (proposta storno), righe annullate che occupano slot, cambio pagina 31->32, volume pieno e integrity check slot duplicati', async () => {
  const tmpDir = makeTempDir();
  try {
    // Configura un volume CDM da 2 pagine (62 righe) per testare il salto riga 31 -> Pag. 2 riga 1, e CSM da 1 pagina (31 righe) per volume pieno
    const cfg = loadConfigSync(tmpDir);
    cfg.registri.cdm.paginePerVolume = 2;
    cfg.registri.csm.paginePerVolume = 1;
    await saveConfig(cfg, tmpDir);

    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [];
    state.csmRows = [];
    await saveStore(state, tmpDir);

    const { server, port } = await startServer({ startPort: 15331, maxPort: 15345, dataDir: tmpDir, quiet: true });
    try {
      const base = `http://127.0.0.1:${port}`;

      // 1) Crea r1 (non stampata) e r2, poi stampa SOLO r2 (es. conferma selettiva)
      const r1 = await (
        await fetch(`${base}/api/rows/cdm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operatore: 'Anna', partita: '010/26', data: '2026-11-29', specie: 'Cozze', quantitaIngresso: '100', caliMorie: '0' }),
        })
      ).json();
      const r2 = await (
        await fetch(`${base}/api/rows/cdm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operatore: 'Anna', partita: '011/26', data: '2026-11-29', specie: 'Cozze', quantitaIngresso: '120', caliMorie: '0' }),
        })
      ).json();

      const confR2 = await fetch(`${base}/api/print/confirm/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Anna', rowIds: [r2.row.id] }),
      });
      assert.equal(confR2.status, 200);

      // Tentativo di eliminare r1 (non stampata, ma precede r2 stampata) -> 409 ELIMINAZIONE_SPOSTA_RIGHE_STAMPATE con invito allo storno
      const delR1 = await fetch(`${base}/api/rows/cdm/${r1.row.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Anna', expectedVersion: r1.row.rowVersion }),
      });
      assert.equal(delR1.status, 409);
      const delOut = await delR1.json();
      assert.equal(delOut.code, 'ELIMINAZIONE_SPOSTA_RIGHE_STAMPATE');
      assert.match(delOut.error, /storn/i);

      // Storno di r1 consentito: la riga annullata occupa il proprio slot fisico DOPO lo slot massimo stampato (r2 = riga 2 -> r1 annullata = riga 3)
      const stornoR1 = await fetch(`${base}/api/rows/cdm/${r1.row.id}/annulla`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Anna',
          motivo: 'Bolla errata da annullare',
          expectedVersion: r1.row.rowVersion,
        }),
      });
      assert.equal(stornoR1.status, 200);

      // Aggiungi altre 29 righe su CDM (totale slot occupati sul foglio 1 = 2 + 1 + 28 = 31, la 29a finisce a Pag. 2 riga 1!)
      let lastCreatedId = null;
      for (let i = 0; i < 29; i++) {
        const cr = await fetch(`${base}/api/rows/cdm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operatore: 'Anna',
            data: '2026-11-29',
            specie: 'Cozze',
            quantitaIngresso: '50',
            caliMorie: '0',
            _autoPartita: true,
          }),
        });
        assert.equal(cr.status, 201);
        lastCreatedId = (await cr.json()).row.id;
      }

      const planMulti = await (await fetch(`${base}/api/print/plan/cdm`)).json();
      // Nessuno slot duplicato in tutto il piano
      const seenSlots = new Set();
      for (const sh of planMulti.plan.sheets) {
        for (const sl of sh.rows) {
          const key = `${sh.paginaRegistro}:${sl.rigaFoglio}`;
          assert.equal(seenSlots.has(key), false, `Slot duplicato nel piano: ${key}`);
          seenSlots.add(key);
        }
      }
      // R2 era già stampata a Pag. 1 Riga 2: nessuno slot nel piano incrementale può avere 1:2!
      assert.equal(seenSlots.has('1:2'), false);
      // L'ultima riga creata deve cadere su Pagina 2, Riga 1 (cambio pagina dopo riga 31!)
      const page2 = planMulti.plan.sheets.find((s) => s.paginaRegistro === 2);
      assert.ok(page2, 'Deve esistere il secondo foglio (Pag. 2)');
      assert.equal(page2.rows[0].id, lastCreatedId);
      assert.equal(page2.rows[0].rigaFoglio, 1);

      // 2) Volume pieno su CSM (1 pagina = max 31 righe)
      for (let i = 0; i < 31; i++) {
        const cr = await fetch(`${base}/api/rows/csm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operatore: 'Sara',
            partitaCdm: '-',
            data: '2026-11-29',
            specie: 'Ostriche',
            quantitaIngresso: '20',
            caliMorie: '0',
            destinatario: 'Cliente Test',
            _autoPartita: true,
          }),
        });
        assert.equal(cr.status, 201);
      }
      const overFull = await fetch(`${base}/api/rows/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Sara',
          partitaCdm: '-',
          data: '2026-11-29',
          specie: 'Ostriche',
          quantitaIngresso: '20',
          caliMorie: '0',
          destinatario: 'Cliente Test',
          _autoPartita: true,
        }),
      });
      assert.equal(overFull.status, 409);
      assert.equal((await overFull.json()).code, 'VOLUME_PIENO');
    } finally {
      await closeServer(server);
    }

    // 3) Verifica runIntegrityCheck: rileva slot duplicati e posizioni stampate mancanti/incoerenti
    const { state: diskState } = loadStoreWithMeta(tmpDir);
    diskState.cdmRows[0].stampata = true;
    diskState.cdmRows[0].stampataPagina = 1;
    diskState.cdmRows[0].stampataRigaFoglio = 2;
    diskState.cdmRows[1].stampata = true;
    diskState.cdmRows[1].stampataPagina = 1;
    diskState.cdmRows[1].stampataRigaFoglio = 2; // Conflitto duplicato!
    diskState.cdmRows[2].stampata = true;
    delete diskState.cdmRows[2].stampataPagina; // Posizione mancante!

    const report = await runIntegrityCheck({ state: diskState, dataDir: tmpDir });
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((e) => /slot.*duplicat|stessa posizione/i.test(e)), `Atteso errore slot duplicato in: ${report.errors.join(' | ')}`);
    assert.ok(report.errors.some((e) => /posizione.*mancante|stampataPagina/i.test(e)), `Atteso errore posizione mancante in: ${report.errors.join(' | ')}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
