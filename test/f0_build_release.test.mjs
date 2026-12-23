import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildReleaseZip, readZipEntries } from '../scripts/build-release.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-f0-release-'));
}

test('F0 build-release.mjs genera uno zip valido escludendo .git, dati reali, audit.log, node_modules, .tmp e *.corrotto*', async () => {
  const tmpRoot = makeTempDir();
  const outDir = makeTempDir();
  try {
    // Costruisce un albero di progetto simulato completo di file sensibili da escludere
    fs.mkdirSync(path.join(tmpRoot, '.git', 'objects'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, '.git', 'HEAD'), 'ref: refs/heads/main\n');

    fs.mkdirSync(path.join(tmpRoot, 'node_modules', 'fake'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'node_modules', 'fake', 'index.js'), 'module.exports = {};');

    fs.mkdirSync(path.join(tmpRoot, 'data', 'backup'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'data', '.gitkeep'), '');
    fs.writeFileSync(path.join(tmpRoot, 'data', 'config.example.json'), '{"bolloCe":"UE IT/41 CDM"}\n');
    // Dati operativi e segreti che NON devono MAI finire nello zip di distribuzione
    fs.writeFileSync(path.join(tmpRoot, 'data', 'archivio_clam.json'), '{"cdmRows":[{"partita":"SEGRETO"}]}');
    fs.writeFileSync(path.join(tmpRoot, 'data', 'archivio_clam.corrotto_2026.json'), 'CORROTTO');
    fs.writeFileSync(path.join(tmpRoot, 'data', 'audit.log'), '{"azione":"SEGRETO"}\n');
    fs.writeFileSync(path.join(tmpRoot, 'data', 'audit.head'), '{"seq":1}');
    fs.writeFileSync(path.join(tmpRoot, 'data', 'users.json'), '{"users":[{"passwordHash":"abc"}]}');
    fs.writeFileSync(path.join(tmpRoot, 'data', 'forzatura.json'), '{"hash":"abc"}');
    fs.writeFileSync(path.join(tmpRoot, 'data', 'config.json'), '{"rete":{"abilitaLan":true}}');
    fs.writeFileSync(path.join(tmpRoot, 'data', '.instance.lock'), '{"pid":1234}');
    fs.writeFileSync(path.join(tmpRoot, 'data', '.port'), '3456');
    fs.writeFileSync(path.join(tmpRoot, 'data', 'backup', 'archivio_clam_2026-12-01.json'), '{}');

    // File temporanei sparsi
    fs.mkdirSync(path.join(tmpRoot, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'src', 'server.mjs'), 'export const ok = true;\n');
    fs.writeFileSync(path.join(tmpRoot, 'src', '.server.mjs.123.tmp'), 'tmp');
    fs.writeFileSync(path.join(tmpRoot, 'dump.corrotto.json'), 'bad');
    fs.writeFileSync(path.join(tmpRoot, 'package.json'), '{"name":"registro-cdm-csm-clam","version":"1.2.0"}\n');
    fs.writeFileSync(path.join(tmpRoot, 'AVVIA_REGISTRO_CLAM.bat'), '@echo off\r\nnode src/server.mjs\r\n');

    const outZip = path.join(outDir, 'registro-release.zip');
    const result = await buildReleaseZip({ rootDir: tmpRoot, outFile: outZip });
    assert.equal(fs.existsSync(outZip), true);
    assert.ok(result.filesCount >= 4);

    const zipBuf = fs.readFileSync(outZip);
    // Magic PK\x03\x04
    assert.equal(zipBuf[0], 0x50);
    assert.equal(zipBuf[1], 0x4b);

    const entries = readZipEntries(zipBuf);
    const names = entries.map((e) => e.name);

    // Inclusi
    assert.ok(names.includes('package.json'));
    assert.ok(names.includes('AVVIA_REGISTRO_CLAM.bat'));
    assert.ok(names.includes('src/server.mjs'));
    assert.ok(names.includes('data/.gitkeep'));
    assert.ok(names.includes('data/config.example.json'));

    // Esclusi rigorosamente
    for (const forbidden of [
      '.git/HEAD',
      'node_modules/fake/index.js',
      'data/archivio_clam.json',
      'data/archivio_clam.corrotto_2026.json',
      'data/audit.log',
      'data/audit.head',
      'data/users.json',
      'data/forzatura.json',
      'data/config.json',
      'data/.instance.lock',
      'data/.port',
      'data/backup/archivio_clam_2026-12-01.json',
      'src/.server.mjs.123.tmp',
      'dump.corrotto.json',
    ]) {
      assert.equal(names.includes(forbidden), false, `Il file vietato "${forbidden}" non deve essere nello zip`);
    }

    // Verifica estrazione byte-per-byte del contenuto compresso deflate
    const serverEntry = entries.find((e) => e.name === 'src/server.mjs');
    const extracted =
      serverEntry.compressionMethod === 8
        ? zlib.inflateRawSync(serverEntry.compressedData).toString('utf8')
        : serverEntry.compressedData.toString('utf8');
    assert.equal(extracted, 'export const ok = true;\n');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});
