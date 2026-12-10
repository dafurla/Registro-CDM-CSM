import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-sec-s6-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test('S6 Anti-traversal su backupFileName, validazione formatoCarta/Content-Disposition e confini file statici', async () => {
  const tmpDir = makeTempDir();
  try {
    fs.mkdirSync(path.join(tmpDir, 'backup'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'secret.txt'), 'segreto', 'utf8');

    const { server, port } = await startServer({ startPort: 15210, maxPort: 15220, dataDir: tmpDir, quiet: true });
    try {
      const base = `http://127.0.0.1:${port}`;

      // 1) backupFileName malevoli ("..", "../archivio_clam.json", "..\\archivio_clam.json", non-.json, oggetto) -> 400
      for (const badName of [
        '..',
        '.',
        '../archivio_clam.json',
        '..\\archivio_clam.json',
        'subdir/file.json',
        'audit.log',
        'file\u0000.json',
        { evil: true },
      ]) {
        const prev = await fetch(`${base}/api/backups/preview`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ backupFileName: badName }),
        });
        assert.equal(prev.status, 400, `preview con backupFileName=${JSON.stringify(badName)} deve rispondere 400`);

        const rest = await fetch(`${base}/api/restore-backup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ backupFileName: badName, confirmed: true }),
        });
        assert.equal(rest.status, 400, `restore con backupFileName=${JSON.stringify(badName)} deve rispondere 400`);
      }

      // 2) formatoCarta ostile (tentativo di iniezione attributi/CRLF in Content-Disposition) -> 400 (mai 200 iniettato né 500)
      for (const badFormato of [
        'a3"; filename="malware.hta',
        'a3\r\nX-Injected: 1',
        'letter',
        '../a3',
      ]) {
        const cal = await fetch(`${base}/api/pdf/calibrazione?formatoCarta=${encodeURIComponent(badFormato)}`);
        assert.equal(cal.status, 400, `formatoCarta=${JSON.stringify(badFormato)} su calibrazione deve rispondere 400`);

        const reg = await fetch(`${base}/api/pdf/cdm?formatoCarta=${encodeURIComponent(badFormato)}`);
        assert.equal(reg.status, 400, `formatoCarta=${JSON.stringify(badFormato)} su pdf/cdm deve rispondere 400`);
      }

      // formatoCarta valido continua a funzionare identicamente
      const okCal = await fetch(`${base}/api/pdf/calibrazione?formatoCarta=a4&download=1`);
      assert.equal(okCal.status, 200);
      assert.equal(
        okCal.headers.get('content-disposition'),
        'attachment; filename="Pagina_Calibrazione_A4_CLAM.pdf"'
      );
      await okCal.arrayBuffer();

      // 3) File statici: percent-encoding malformato o null byte -> 400; traversal/dotfiles/metodi non-GET -> 404
      const badUri = await fetch(`${base}/%E0%A4%A`);
      assert.equal(badUri.status, 400);

      const nullByteUri = await fetch(`${base}/index.html%00.txt`);
      assert.equal(nullByteUri.status, 400);

      const encodedBackslash = await fetch(`${base}/..%5cpackage.json`);
      assert.equal(encodedBackslash.status, 404);

      const postStatic = await fetch(`${base}/index.html`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(postStatic.status, 404);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
