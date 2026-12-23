import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, escapeCsvCell, csvNumericCell, buildRegisterCsv } from '../src/server.mjs';
import { createInitialData, saveStore } from '../src/store.mjs';
import { saveForzaturaUnlockPasswordSync } from '../src/forzatura.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-m1-csv-'));
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('M1 Unit escapeCsvCell & buildRegisterCsv: neutralizzazione =, +, -, @, TAB, CR, ;, virgolette e a capo, preservando "-"/"—" e numeri', () => {
  assert.equal(escapeCsvCell("=cmd|'/C calc'!A0"), "'=cmd|'/C calc'!A0");
  assert.equal(escapeCsvCell('+SUM(1+1)'), "'+SUM(1+1)");
  assert.equal(escapeCsvCell('@A1'), "'@A1");
  assert.equal(escapeCsvCell('-1+2'), "'-1+2");
  assert.equal(escapeCsvCell('\t=HYPERLINK("http://evil.test")'), '"\'\t=HYPERLINK(""http://evil.test"")"');
  assert.equal(escapeCsvCell('\r+100'), '"\'\r+100"');
  assert.equal(escapeCsvCell('-1+2\nseconda; "riga"'), '"\'-1+2\nseconda; ""riga"""');

  // Segnaposto "nessun valore" invariati
  assert.equal(escapeCsvCell('-'), '-');
  assert.equal(escapeCsvCell('—'), '—');

  // Date e numeri legittimi (inclusi negativi generati dall'app) invariati
  assert.equal(escapeCsvCell('30/11/2026'), '30/11/2026');
  assert.equal(escapeCsvCell(-20), '-20');
  assert.equal(escapeCsvCell(csvNumericCell('-20,5')), '-20,5');

  // Riga raw da archivio con TAB, CR e newline preservati e neutralizzati in buildRegisterCsv
  const rawCsv = buildRegisterCsv(
    'csm',
    [
      {
        partita: 'S-001/26',
        data: '2026-11-30',
        partitaCdm: '-',
        specie: '=SPECIE()',
        quantitaIngresso: '10',
        quantitaIngressoGrams: 10000,
        caliMorie: '0',
        caliMorieGrams: 0,
        pesoConfezionato: '10',
        pesoConfezionatoGrams: 10000,
        destinatario: '\t=CMD',
        note: '-1+2\nseconda riga',
        stato: 'ATTIVA',
      },
    ],
    '=FILTRO_OSTILE'
  );
  assert.ok(rawCsv.includes("'\t=CMD"));
  assert.ok(rawCsv.includes('"\'-1+2\nseconda riga"'));
  assert.ok(rawCsv.includes("\r\nS-001/26;30/11/2026;;;;-;'=SPECIE();"));
});

test('M1 Integrazione HTTP: prevenzione CSV Injection su registro CDM/CSM, quadratura e statistiche preservando giacenze negative numeriche', async () => {
  const tmpDir = makeTempDir();
  try {
    const init = createInitialData();
    init.cdmRows = [];
    init.csmRows = [];
    await saveStore(init, tmpDir);

    const UNLOCK_PWD = 'Sblocco-Csv-Test-2026!';
    saveForzaturaUnlockPasswordSync(UNLOCK_PWD, { dataDir: tmpDir, updatedBy: 'Admin Test' });

    const { server, port } = await startServer({
      startPort: 15455,
      maxPort: 15465,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      const base = `http://127.0.0.1:${port}`;

      const cdmRes = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: '@OperatoreFormula',
          partita: '001/26',
          data: '2026-11-30',
          specie: "=cmd|'/C calc'!A0",
          zonaProduzione: '+SUM(1+1); "zona"',
          note: '-1+2',
          quantitaIngresso: '100',
          caliMorie: '0',
        }),
      });
      assert.equal(cdmRes.status, 201);

      // Riga CSM collegata che supera la giacenza di 20 Kg (giacenza residua = -20 numerica!)
      const csmComp = await fetch(`${base}/api/rows/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          partita: 'S-001/26',
          data: '2026-11-30',
          partitaCdm: '001/26',
          specie: "=cmd|'/C calc'!A0",
          quantitaIngresso: '120',
          caliMorie: '0',
          destinatario: '=HYPERLINK("http://evil.test"; "clicca")',
          note: '-1+2',
          _forzaGiacenza: true,
          _passwordForzatura: UNLOCK_PWD,
          _motivoForzatura: 'Eccedenza pesatura per verifica giacenza negativa numerica in CSV',
        }),
      });
      assert.equal(csmComp.status, 201);

      // Riga CSM con partitaCdm = "-" ("nessun valore": il solo "-" NON deve essere alterato)
      const csmDash = await fetch(`${base}/api/rows/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          partita: 'S-002/26',
          data: '2026-11-30',
          partitaCdm: '-',
          specie: 'Vongole Veraci',
          quantitaIngresso: '50',
          caliMorie: '0',
          destinatario: '@A1',
          note: '+SUM(10;20)',
        }),
      });
      assert.equal(csmDash.status, 201);

      // 1) Export CSV Registro CDM
      const cdmCsv = await (await fetch(`${base}/api/export-csv/cdm`)).text();
      assert.ok(cdmCsv.includes("'=cmd|'/C calc'!A0"));
      assert.ok(cdmCsv.includes('"\'+SUM(1+1); ""zona"""'));
      assert.ok(cdmCsv.includes("'@OperatoreFormula"));
      assert.ok(cdmCsv.includes(';30/11/2026;'));
      assert.ok(cdmCsv.includes(';100;'));

      // 2) Export CSV Registro CSM
      const csmCsv = await (await fetch(`${base}/api/export-csv/csm`)).text();
      assert.ok(csmCsv.includes('\r\nS-002/26;30/11/2026;;;;-;Vongole Veraci;'));
      assert.ok(csmCsv.includes("'@A1"));
      assert.ok(csmCsv.includes("'-1+2"));
      assert.ok(csmCsv.includes('"\'+SUM(10;20)"'));
      assert.ok(csmCsv.includes('"\'=HYPERLINK(""http://evil.test""; ""clicca"")"'));

      // 3) Export CSV Quadratura: giacenza negativa -20 DEVE restare numerica senza apostrofo!
      const quadCsv = await (await fetch(`${base}/api/export-csv/quadratura`)).text();
      assert.ok(quadCsv.includes(';100;0;120;-20;'));
      assert.ok(quadCsv.includes("'=cmd|'/C calc'!A0"));

      // 4) Export CSV Statistiche
      const statsCsv = await (await fetch(`${base}/api/export-csv/stats`)).text();
      assert.ok(statsCsv.includes("'=cmd|'/C calc'!A0"));
      assert.ok(statsCsv.includes("'@A1"));
      assert.ok(statsCsv.includes('"\'+SUM(1+1); ""zona"""'));
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
