import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-sec-s5-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('S5 JSON malformato, radice non-oggetto, prototype pollution, payload eccessivo e sanificazione operatore -> 400 (mai 500 o leak)', async () => {
  const tmpDir = makeTempDir();
  try {
    const { server, port } = await startServer({ startPort: 15191, maxPort: 15200, dataDir: tmpDir, quiet: true });
    try {
      const base = `http://127.0.0.1:${port}`;
      const endpoints = [
        ['POST', '/api/rows/cdm'],
        ['PUT', '/api/state'],
        ['PUT', '/api/config'],
        ['POST', '/api/auth/login'],
        ['POST', '/api/catalogs/specie'],
        ['POST', '/api/backups/preview'],
      ];

      // 1) JSON sintatticamente invalido o vuoto -> 400 in italiano (non 500 con SyntaxError di V8)
      for (const [method, ep] of endpoints) {
        for (const badBody of ['{malformato', '', '   ']) {
          const r = await fetch(`${base}${ep}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: badBody,
          });
          assert.equal(r.status, 400, `${method} ${ep} con body "${badBody}" deve rispondere 400`);
          const out = await r.json();
          assert.equal(typeof out.error, 'string');
          assert.equal(/Unexpected token|SyntaxError|Cannot read properties/i.test(out.error), false);
        }
      }

      // 2) JSON valido ma radice non-oggetto (null, array, numero, stringa, booleano) -> 400 (non TypeError 500)
      for (const [method, ep] of endpoints) {
        for (const nonObj of ['null', '[]', '[1,2,3]', '"stringa"', '42', 'true']) {
          const r = await fetch(`${base}${ep}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: nonObj,
          });
          assert.equal(r.status, 400, `${method} ${ep} con radice ${nonObj} deve rispondere 400`);
        }
      }

      // 3) Corpo vuoto senza Content-Type su endpoint che richiede obbligatoriamente JSON -> 415
      const missingCtEmpty = await fetch(`${base}/api/rows/cdm`, { method: 'POST' });
      assert.equal(missingCtEmpty.status, 415);

      // 4) Payload troppo grande su API ordinaria (> 512 KB) -> 400
      const hugeNote = 'A'.repeat(600 * 1024);
      const bigRes = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: '2026-11-20', specie: 'Cozze', quantitaIngresso: '10', note: hugeNote }),
      });
      assert.equal(bigRes.status, 400);

      // 5) Anti-prototype-pollution: chiavi __proto__, constructor, prototype ignorate senza inquinare Object.prototype
      const protoRes = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: '{"data":"2026-11-20","specie":"Cozze","quantitaIngresso":"100","caliMorie":"0","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}',
      });
      assert.equal(protoRes.status, 201);
      assert.equal(({}).polluted, undefined);
      const createdRow = (await protoRes.json()).row;
      assert.equal(Object.prototype.hasOwnProperty.call(createdRow, '__proto__'), false);

      // 6) Header X-Operatore con caratteri di controllo o lunghezza eccessiva
      const tooLongOp = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Operatore': 'X'.repeat(200),
        },
        body: JSON.stringify({ data: '2026-11-20', specie: 'Cozze', quantitaIngresso: '50', caliMorie: '0' }),
      });
      assert.equal(tooLongOp.status, 400);

      const ctrlOp = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Operatore': encodeURIComponent('Mario\r\n\u0000Rossi'),
        },
        body: JSON.stringify({ data: '2026-11-20', specie: 'Cozze', quantitaIngresso: '50', caliMorie: '0' }),
      });
      assert.equal(ctrlOp.status, 201);
      const ctrlRow = (await ctrlOp.json()).row;
      assert.equal(/[\r\n\u0000]/.test(ctrlRow.creatoDa), false);

      // 7) Timeout anti-Slowloris configurati sul server HTTP
      assert.ok(server.headersTimeout > 0 && server.headersTimeout <= 30_000);
      assert.ok(server.requestTimeout > 0 && server.requestTimeout <= 60_000);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
