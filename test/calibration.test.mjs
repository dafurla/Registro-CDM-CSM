import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { startServer } from '../src/server.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-calib-test-'));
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

test('2.2 Profili di calibrazione stampante salvati in configurazione e pagina PDF di calibrazione in mm', async () => {
  const tmpDir = makeTempDir();
  try {
    const { server, port } = await startServer({
      startPort: 14715,
      maxPort: 14725,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      // 1) Salva profili stampante "HP Ufficio A3" ed "Epson Filiale"
      const profiles = [
        { id: 'hp-a3', nome: 'HP Ufficio A3', formatoCarta: 'a3', offsetMmX: 2.5, offsetMmY: -1.5, scalaPercent: 99.5 },
        { id: 'epson-a4', nome: 'Epson Filiale', formatoCarta: 'a4', offsetMmX: -1.0, offsetMmY: 1.0, scalaPercent: 100 },
      ];
      const putRes = await fetch(`http://127.0.0.1:${port}/api/state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Tecnico' },
        body: JSON.stringify({
          profiliStampante: profiles,
          settings: { cdm: { profiloStampanteId: 'hp-a3' } },
        }),
      });
      assert.equal(putRes.status, 200);

      // 2) Scarica pagina di calibrazione per il profilo hp-a3
      const calRes = await fetch(`http://127.0.0.1:${port}/api/pdf/calibrazione?profileId=hp-a3`);
      assert.equal(calRes.status, 200);
      const calBuf = Buffer.from(await calRes.arrayBuffer());
      const calContent = inflateStreams(calBuf);
      assert.match(calContent, /HP Ufficio A3/);
      assert.match(calContent, /20,0 mm SX/);
      assert.match(calContent, /UE IT\/41 CDM/);

      // 3) Genera PDF CDM applicando il profilo epson-a4 (verifica MediaBox A4 841.89 x 595.28)
      const regPdfRes = await fetch(`http://127.0.0.1:${port}/api/pdf/cdm?profileId=epson-a4&includeCover=false`);
      const regPdfLatin = Buffer.from(await regPdfRes.arrayBuffer()).toString('latin1');
      assert.match(regPdfLatin, /\/MediaBox\[0 0 841\.89 595\.28\]/);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
