import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

function makeTempDir(prefix = 'clam-b1-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('B1 Date locali a cavallo di mezzanotte (23:30 UTC = 01:30 Europe/Rome): transfer, nomi file export/PDF/backup, validazione data futura e quadratura usano il giorno locale', async () => {
  const tmpDir = makeTempDir();
  const serverUrl = new URL('../src/server.mjs', import.meta.url).href;
  const storeUrl = new URL('../src/store.mjs', import.meta.url).href;
  const validationUrl = new URL('../src/validation.mjs', import.meta.url).href;
  const quadraturaUrl = new URL('../src/quadratura.mjs', import.meta.url).href;

  // Eseguiamo il test in un sottoprocesso con TZ=Europe/Rome così anche su runner CI in UTC
  // l'istante 2026-06-15T23:30:00.000Z corrisponde esattamente alle 01:30 del 2026-06-16 italiano!
  const childScript = `
    import assert from 'node:assert/strict';
    import { startServer } from ${JSON.stringify(serverUrl)};
    import { loadStoreWithMeta, saveStore, formatLocalDateYmd } from ${JSON.stringify(storeUrl)};
    import { validateAndNormalizeRow, getLocalTodayYmd } from ${JSON.stringify(validationUrl)};
    import { computeQuadratura } from ${JSON.stringify(quadraturaUrl)};

    const dataDir = process.env.TEST_B1_DATADIR;
    const simulatedInstant = new Date('2026-06-15T23:30:00.000Z'); // 01:30 CEST del 2026-06-16 in Italia

    // Verifica fuso orario Europe/Rome attivo nel processo
    assert.equal(formatLocalDateYmd(simulatedInstant), '2026-06-16');
    assert.equal(getLocalTodayYmd(simulatedInstant), '2026-06-16');

    // 1) Validazione "data futura": il 2026-06-16 è OGGI locale (NON futuro!), mentre 2026-06-17 è futuro
    const valToday = validateAndNormalizeRow(
      'cdm',
      { partita: '001/26', data: '2026-06-16', specie: 'Cozze', quantitaIngresso: '100', caliMorie: '0' },
      [],
      { consentiDateFuture: false, todayYmd: getLocalTodayYmd(simulatedInstant) }
    );
    assert.equal(valToday.ok, true, 'La data locale odierna 2026-06-16 alle 23:30 UTC non deve risultare futura');

    const valTomorrow = validateAndNormalizeRow(
      'cdm',
      { partita: '002/26', data: '2026-06-17', specie: 'Cozze', quantitaIngresso: '100', caliMorie: '0' },
      [],
      { consentiDateFuture: false, todayYmd: getLocalTodayYmd(simulatedInstant) }
    );
    assert.equal(valTomorrow.ok, false);
    assert.ok(valTomorrow.errors.data);

    // 2) Quadratura: giorniTrascorsi rispetto a todayYmd locale (dal 2026-06-15 al 2026-06-16 = 1 giorno)
    const quad = computeQuadratura(
      [{ id: 'q1', partita: '001/26', data: '2026-06-15', specie: 'Cozze', quantitaIngressoGrams: 100000, caliMorieGrams: 0, quantitaUscitaGrams: 100000, stato: 'ATTIVA' }],
      [],
      { todayYmd: getLocalTodayYmd(simulatedInstant) }
    );
    assert.equal(quad.partite[0].giorniTrascorsi, 1);

    // 3) Server HTTP con orologio simulato alle 23:30 UTC (nowFn = () => simulatedInstant):
    //    - riga CDM legacy senza campo data -> transfer CDM->CSM deve assegnare default '2026-06-16' (NON '2026-06-15' UTC!)
    //    - tutti i Content-Disposition di export PDF/CSV/backup devono riportare '2026-06-16'!
    const { state } = loadStoreWithMeta(dataDir);
    state.cdmRows = [
      {
        id: 'cdm-nodate',
        partita: '010/26',
        data: '',
        specie: 'Vongole Veraci',
        quantitaIngresso: '200',
        quantitaIngressoGrams: 200000,
        caliMorie: '0',
        caliMorieGrams: 0,
        quantitaUscita: '200',
        quantitaUscitaGrams: 200000,
        stato: 'ATTIVA',
        rowVersion: 1,
      },
    ];
    state.csmRows = [];
    await saveStore(state, dataDir, { now: simulatedInstant });

    const started = await startServer({
      startPort: 15635,
      maxPort: 15645,
      dataDir,
      quiet: true,
      nowFn: () => new Date('2026-06-15T23:30:00.000Z'),
    });
    const base = 'http://127.0.0.1:' + started.port;
    try {
      // Verifica che POST /api/rows/cdm accetti '2026-06-16' come data odierna locale (non futura!)
      const createTodayRes = await fetch(base + '/api/rows/cdm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({
          partita: '011/26',
          data: '2026-06-16',
          specie: 'Cozze',
          quantitaIngresso: '150',
          caliMorie: '0',
        }),
      });
      assert.equal(createTodayRes.status, 201, 'POST riga con data locale 2026-06-16 alle 23:30 UTC deve riuscire');

      // Verifica transfer CDM -> CSM senza payload.data e senza cdmRow.data -> default '2026-06-16'
      const trRes = await fetch(base + '/api/transfer-to-csm/cdm-nodate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({ expectedVersion: 1, destinatario: 'Mercato Ittico Chioggia - Box 32' }),
      });
      assert.equal(trRes.status, 201);
      const trBody = await trRes.json();
      assert.equal(
        trBody.csmRow.data,
        '2026-06-16',
        'La data predefinita del transfer CDM->CSM alle 23:30 UTC deve essere il giorno locale 2026-06-16, non 2026-06-15 UTC'
      );

      // Verifica tutti i nomi file Content-Disposition con dateTag locale '2026-06-16'
      for (const ep of [
        '/api/pdf/cdm?download=true',
        '/api/pdf/csm?download=true',
        '/api/pdf/quadratura',
        '/api/pdf/stats',
        '/api/export-csv/cdm',
        '/api/export-csv/csm',
        '/api/export-csv/quadratura',
        '/api/export-csv/stats',
        '/api/backup',
      ]) {
        const r = await fetch(base + ep);
        assert.equal(r.status, 200, 'Endpoint ' + ep + ' deve rispondere 200');
        const cd = r.headers.get('content-disposition') || '';
        assert.match(cd, /2026-06-16/, 'Content-Disposition di ' + ep + ' deve usare 2026-06-16 locale, trovato: ' + cd);
      }
    } finally {
      await started.shutdown();
    }
  `;

  try {
    const out = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', childScript], {
        env: { ...process.env, TZ: 'Europe/Rome', TEST_B1_DATADIR: tmpDir },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (d) => {
        stderr += d.toString('utf8');
      });
      child.on('error', reject);
      child.on('exit', (code) => resolve({ code, stderr }));
    });
    assert.equal(out.code, 0, `Sottoprocesso B1 fallito (exit ${out.code}):\n${out.stderr}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
