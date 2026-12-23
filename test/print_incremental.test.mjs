import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { startServer } from '../src/server.mjs';
import { loadStoreWithMeta, saveStore } from '../src/store.mjs';
import { REGISTER_GEOMETRY } from '../src/pdfEngine.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-incprint-test-'));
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

test('2.1 Stampa incrementale: offset di riga esatto su prestampato A3, conferma esplicita e ristampa in audit', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [
      { id: 'r1', partita: '001/26', data: '2026-11-30', specie: 'Cozze', quantitaIngresso: '100', caliMorie: '0', quantitaUscita: '100', stato: 'ATTIVA', stampata: false },
      { id: 'r2', partita: '002/26', data: '2026-11-30', specie: 'Ostriche', quantitaIngresso: '200', caliMorie: '0', quantitaUscita: '200', stato: 'ATTIVA', stampata: false },
      { id: 'r3', partita: '003/26', data: '2026-11-30', specie: 'Fasolari', quantitaIngresso: '300', caliMorie: '0', quantitaUscita: '300', stato: 'ATTIVA', stampata: false },
    ];
    await saveStore(state, tmpDir);

    const { server, port } = await startServer({
      startPort: 14700,
      maxPort: 14710,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      // 1) Marca le prime 2 righe come già stampate tramite conferma esplicita
      const conf1 = await fetch(`http://127.0.0.1:${port}/api/print/confirm/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operatore: 'Anna', rowIds: ['r1', 'r2'] }),
      });
      assert.equal(conf1.status, 200);
      const conf1Body = await conf1.json();
      assert.equal(conf1Body.markedCount, 2);

      // 2) Verifica piano di stampa incrementale: resta solo r3 alla riga 3 del foglio 1!
      const planRes = await fetch(`http://127.0.0.1:${port}/api/print/plan/cdm`);
      const { plan } = await planRes.json();
      assert.deepEqual(plan.targetRowIds, ['r3']);
      assert.equal(plan.sheets[0].rows[0].rigaFoglio, 3);
      assert.equal(plan.sheets[0].rows[0].paginaRegistro, 1);

      // 3) Genera PDF solo_dati_a3 con onlyUnprinted=true: deve contenere SOLO 003/26 alla coordinata Y della 3a riga!
      const pdfRes = await fetch(
        `http://127.0.0.1:${port}/api/pdf/cdm?layoutMode=solo_dati_a3&includeCover=false&onlyUnprinted=true`
      );
      const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
      const content = inflateStreams(pdfBuf);

      assert.doesNotMatch(content, /\(001\/26\)/, 'La riga 1 già stampata non deve comparire');
      assert.doesNotMatch(content, /\(002\/26\)/, 'La riga 2 già stampata non deve comparire');
      assert.match(content, /\(003\/26\)/, 'La riga 3 nuova deve comparire');

      const expectedRow3BaselineY = (REGISTER_GEOMETRY.cdm.rowDotsY[2] + 1.65).toFixed(2);
      assert.match(
        content,
        new RegExp(`${expectedRow3BaselineY} Td \\(003\\/26\\) Tj`),
        'La riga 3 deve essere posizionata esattamente alla coordinata Y del 3° rigo (indice 2)'
      );

      // 4) Richiedi ristampa della riga già stampata r2 -> registrata in audit + URL valido
      const r2Printed = conf1Body.markedRows.find((r) => r.id === 'r2').row;
      const repRes = await fetch(`http://127.0.0.1:${port}/api/print/reprint/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Anna',
          rowIds: ['r2'],
          expectedVersion: r2Printed.rowVersion,
          motivo: 'Inchiostro sbiadito',
        }),
      });
      assert.equal(repRes.status, 200);
      const repBody = await repRes.json();
      assert.ok(repBody.pdfUrl.includes('reprintIds=r2'));

      const repPdfRes = await fetch(`http://127.0.0.1:${port}${repBody.pdfUrl}`);
      const repContent = inflateStreams(Buffer.from(await repPdfRes.arrayBuffer()));
      const expectedRow2BaselineY = (REGISTER_GEOMETRY.cdm.rowDotsY[1] + 1.65).toFixed(2);
      assert.match(repContent, new RegExp(`${expectedRow2BaselineY} Td \\(002\\/26\\) Tj`));
      assert.doesNotMatch(repContent, /\(001\/26\)/);
      assert.doesNotMatch(repContent, /\(003\/26\)/);

      // 5) Verifica audit log per CONFERMA_STAMPA e RISTAMPA_RIGA
      const auditRes = await fetch(`http://127.0.0.1:${port}/api/audit`);
      const auditEvents = (await auditRes.json()).events;
      assert.ok(auditEvents.some((e) => e.azione === 'CONFERMA_STAMPA'));
      assert.ok(auditEvents.some((e) => e.azione === 'RISTAMPA_RIGA' && e.motivo === 'Inchiostro sbiadito'));
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
