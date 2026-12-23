import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-sec-s1-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('S1 Header di sicurezza su pagina, API, PDF e CSV (nosniff, anti-clickjacking, referrer, CSP sulla pagina)', async () => {
  const tmpDir = makeTempDir();
  try {
    const { server, port } = await startServer({ startPort: 15100, maxPort: 15110, dataDir: tmpDir, quiet: true });
    try {
      const base = `http://127.0.0.1:${port}`;
      const assertCommon = (res, label) => {
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff', `${label}: nosniff`);
        assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN', `${label}: X-Frame-Options`);
        assert.equal(res.headers.get('referrer-policy'), 'no-referrer', `${label}: Referrer-Policy`);
        assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin', `${label}: CORP`);
      };

      // Pagina principale: CSP restrittiva compatibile con l'interfaccia (solo script locali, iframe PDF same-origin)
      const page = await fetch(`${base}/`);
      assert.equal(page.status, 200);
      assertCommon(page, 'index.html');
      const csp = page.headers.get('content-security-policy') || '';
      for (const directive of [
        "default-src 'self'",
        "script-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'self'",
        "form-action 'self'",
      ]) {
        assert.ok(csp.includes(directive), `CSP senza direttiva ${directive}: ${csp}`);
      }
      assert.equal(page.headers.get('cross-origin-opener-policy'), 'same-origin');
      await page.arrayBuffer();

      const api = await fetch(`${base}/api/state`);
      assert.equal(api.status, 200);
      assertCommon(api, '/api/state');
      await api.arrayBuffer();

      const pdf = await fetch(`${base}/api/pdf/cdm?includeCover=false`);
      assert.equal(pdf.status, 200);
      assertCommon(pdf, '/api/pdf/cdm');
      await pdf.arrayBuffer();

      const csv = await fetch(`${base}/api/export-csv/cdm`);
      assert.equal(csv.status, 200);
      assertCommon(csv, '/api/export-csv/cdm');
      await csv.arrayBuffer();

      const notFound = await fetch(`${base}/non-esiste.txt`);
      assert.equal(notFound.status, 404);
      assertCommon(notFound, '404');
      await notFound.arrayBuffer();
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
