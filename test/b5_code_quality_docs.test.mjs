import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getSystemStatusInfo } from '../src/integrity.mjs';
import { CURRENT_SCHEMA_VERSION } from '../src/migrate.mjs';
import { APP_VERSION } from '../src/version.mjs';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function collectRepoTextFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'data') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectRepoTextFiles(full, acc);
    } else if (/\.(mjs|js|json|md|bat|yml|yaml|html|css)$/i.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

test('B5 Qualità del codice e coerenza documentale: versione unica 1.2.0, schemaVersion default in integrity.mjs, zero riferimenti a password hardcoded, assenza di numeri fissi di test obsoleti e documentazione completa in LEGGIMI.md', async () => {
  // 1) Unica fonte per la versione: package.json == APP_VERSION == 1.2.0, allineata con CHANGELOG.md
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.2.0', 'package.json deve riportare la versione reale 1.2.0');
  assert.equal(APP_VERSION, pkg.version, 'APP_VERSION deve coincidere con package.json');

  const changelog = fs.readFileSync(path.join(ROOT_DIR, 'CHANGELOG.md'), 'utf8');
  assert.ok(changelog.includes(`[v${pkg.version}]`), 'CHANGELOG.md allineato alla versione di package.json');

  // 2) integrity.mjs: getSystemStatusInfo usa di default CURRENT_SCHEMA_VERSION e APP_VERSION
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clam-b5-'));
  try {
    const status = await getSystemStatusInfo({ dataDir: tmpDir, activePort: 3456 });
    assert.equal(status.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.equal(status.appVersion, pkg.version);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3) README.md e LEGGIMI.md non devono contenere numeri fissi obsoleti ("42 test") né password minima 8
  const readme = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf8');
  const leggimi = fs.readFileSync(path.join(ROOT_DIR, 'LEGGIMI.md'), 'utf8');
  assert.equal(/42\s+test/i.test(readme), false, 'README.md non deve contenere il conteggio fisso obsoleto "42 test"');
  assert.equal(/42\s+test/i.test(leggimi), false, 'LEGGIMI.md non deve contenere il conteggio fisso obsoleto "42 test"');
  assert.equal(/almeno\s+8\s+caratteri/i.test(leggimi), false, 'LEGGIMI.md deve riflettere la nuova policy >= 12 caratteri');

  // 4) LEGGIMI.md deve documentare tutti i punti operativi richiesti da B5:
  //    lockfile di istanza, HTTPS obbligatorio in LAN, nuova procedura di forzatura, backup esterno,
  //    modalità slot di stampa, rotazione audit, ripristino con riautenticazione.
  for (const requiredTopic of [
    /\.instance\.lock/i,
    /HTTPS\s+obbligatorio/i,
    /forzatura\.json/i,
    /cartellaEsterna/i,
    /stampataPagina|slot/i,
    /audit\.seg\.|rotazione/i,
    /riautenticazione/i,
  ]) {
    assert.match(leggimi, requiredTopic, `Argomento obbligatorio mancante in LEGGIMI.md: ${requiredTopic}`);
  }

  // 5) Nessuna chiamata duplicata a syncCatalogsAndFlatArrays nello stesso handler POST riga
  const serverOrRoutesFiles = collectRepoTextFiles(path.join(ROOT_DIR, 'src'));
  const combinedSrc = serverOrRoutesFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  // Verifica che non ci siano due chiamate a syncCatalogsAndFlatArrays a distanza ravvicinata nell'inserimento riga
  const postRowMatch = /azione:\s*newRow\.rettificaDi\s*\?\s*'RETTIFICA_RIGA'\s*:\s*'CREAZIONE_RIGA'/.exec(combinedSrc);
  if (postRowMatch) {
    const windowBefore = combinedSrc.slice(Math.max(0, postRowMatch.index - 2600), postRowMatch.index);
    const syncMatches = windowBefore.match(/syncCatalogsAndFlatArrays\s*\(/g) || [];
    assert.ok(
      syncMatches.length <= 1,
      `Trovate ${syncMatches.length} chiamate a syncCatalogsAndFlatArrays prima di CREAZIONE_RIGA (attesa <= 1)`
    );
  }

  // 6) Suddivisione di server.mjs in moduli di rotte per dominio (auth, rows, print, volumes, catalogs, export, system)
  const expectedDomainModules = [
    'auth.mjs',
    'rows.mjs',
    'print.mjs',
    'volumes.mjs',
    'catalogs.mjs',
    'export.mjs',
    'system.mjs',
  ];
  const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  for (const modFile of expectedDomainModules) {
    assert.equal(
      fs.existsSync(path.join(ROOT_DIR, 'src', 'routes', modFile)),
      true,
      `Modulo di rotte mancante: src/routes/${modFile}`
    );
    assert.equal(
      serverSrc.includes(`./routes/${modFile}`),
      true,
      `src/server.mjs deve importare ./routes/${modFile}`
    );
  }

  // 7) Nessun riferimento residuo a "CLAM" come password nell'intero repository
  const allFiles = collectRepoTextFiles(ROOT_DIR);
  const badRefPattern = new RegExp('pass' + 'word.*cl' + 'am', 'i');
  for (const filePath of allFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      assert.equal(
        badRefPattern.test(lines[i]),
        false,
        `Trovato riferimento vietato in ${path.relative(ROOT_DIR, filePath)}:${i + 1}: ${lines[i]}`
      );
    }
  }
});
