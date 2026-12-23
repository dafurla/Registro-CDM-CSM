import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startServer } from '../src/server.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-sec-s4-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

function rawRequest(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test('S4 API mutanti rifiutano Content-Type non JSON (form HTML / text/plain / assente con body) con 415', async () => {
  const tmpDir = makeTempDir();
  try {
    const { server, port } = await startServer({ startPort: 15180, maxPort: 15190, dataDir: tmpDir, quiet: true });
    try {
      const validJson = JSON.stringify({
        data: '2026-11-20',
        specie: 'Cozze',
        quantitaIngresso: '100',
        caliMorie: '0',
      });

      // 1) Attacco form HTML enctype="text/plain" con JSON valido nel corpo -> 415
      for (const badCt of [
        'text/plain',
        'text/plain; charset=utf-8',
        'application/x-www-form-urlencoded',
        'multipart/form-data; boundary=----abc',
        'text/html',
      ]) {
        const res = await rawRequest(port, {
          method: 'POST',
          path: '/api/rows/cdm',
          headers: {
            Host: `127.0.0.1:${port}`,
            'Content-Type': badCt,
            'Content-Length': Buffer.byteLength(validJson),
          },
          body: validJson,
        });
        assert.equal(res.status, 415, `Content-Type "${badCt}" deve essere rifiutato con 415`);
      }

      // 2) Body JSON inviato senza alcun header Content-Type -> 415
      const noCtWithBody = await rawRequest(port, {
        method: 'POST',
        path: '/api/rows/cdm',
        headers: {
          Host: `127.0.0.1:${port}`,
          'Content-Length': Buffer.byteLength(validJson),
        },
        body: validJson,
      });
      assert.equal(noCtWithBody.status, 415);

      // 3) Anche sugli endpoint senza body obbligatorio (es. rollover, ack-alert, logout), un form HTML
      //    invia Content-Type: application/x-www-form-urlencoded -> deve essere rifiutato con 415
      for (const p of ['/api/ack-alert', '/api/volumes/cdm/rollover', '/api/auth/logout']) {
        const formPost = await rawRequest(port, {
          method: 'POST',
          path: p,
          headers: {
            Host: `127.0.0.1:${port}`,
            'Content-Type': 'application/x-www-form-urlencoded',
            'Content-Length': 3,
          },
          body: 'a=1',
        });
        assert.equal(formPost.status, 415, `Form POST su ${p} deve essere rifiutato con 415`);
      }

      // 4) Chiamate legittime: application/json; charset=utf-8 con body -> 201, e POST senza body né Content-Type su ack-alert -> 200
      const okJson = await rawRequest(port, {
        method: 'POST',
        path: '/api/rows/cdm',
        headers: {
          Host: `127.0.0.1:${port}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Operatore': 'Mario Rossi',
          'Content-Length': Buffer.byteLength(validJson),
        },
        body: validJson,
      });
      assert.equal(okJson.status, 201);

      const okEmptyPost = await fetch(`http://127.0.0.1:${port}/api/ack-alert`, { method: 'POST' });
      assert.equal(okEmptyPost.status, 200);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
