import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function collectJsFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'data') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(full, acc);
    } else if (/\.(mjs|js)$/i.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

test('B6 CI e distribuzione: workflow GitHub Actions con SHA fissati, permissions read, matrice Node 22/24, node --check, coverage con soglia minima, .gitattributes CRLF per .bat e .gitignore completo', () => {
  // 1) .github/workflows/ci.yml
  const ciPath = path.join(ROOT_DIR, '.github', 'workflows', 'ci.yml');
  assert.equal(fs.existsSync(ciPath), true, 'ci.yml presente');
  const ci = fs.readFileSync(ciPath, 'utf8');

  // Ogni `uses:` deve puntare a uno SHA completo a 40 caratteri esadecimali (nessun @v4 mobile)
  const usesLines = ci
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^-\s*uses:|^uses:/i.test(l));
  assert.ok(usesLines.length >= 2, 'Deve contenere almeno actions/checkout e actions/setup-node');
  for (const line of usesLines) {
    assert.match(
      line,
      /uses:\s*actions\/(checkout|setup-node)@[0-9a-f]{40}\b/,
      `Action non fissata per SHA di commit a 40 caratteri: ${line}`
    );
  }

  // permissions: contents: read
  assert.match(ci, /permissions:\s*\r?\n\s*contents:\s*read\b/, 'ci.yml deve dichiarare permissions: contents: read');

  // Matrice Node 22 e 24
  assert.match(ci, /node-version:\s*\[\s*['"]?22['"]?\s*,\s*['"]?24['"]?\s*\]/, 'Matrice Node 22 e 24 richiesta in ci.yml');

  // Passo node --check e --experimental-test-coverage con soglia minima
  assert.ok(
    ci.includes('--check') || ci.includes('check-syntax.mjs'),
    'ci.yml deve eseguire il controllo sintattico node --check su tutti i file .mjs/.js'
  );
  assert.ok(
    ci.includes('--experimental-test-coverage'),
    'ci.yml deve eseguire i test con --experimental-test-coverage'
  );
  assert.match(
    ci,
    /--test-coverage-lines=\d+/,
    'ci.yml deve imporre una soglia minima di copertura (--test-coverage-lines)'
  );

  // 2) .gitattributes: CRLF per .bat e LF per sorgenti JS/MJS/JSON/MD
  const gitAttrPath = path.join(ROOT_DIR, '.gitattributes');
  assert.equal(fs.existsSync(gitAttrPath), true, '.gitattributes presente');
  const gitAttr = fs.readFileSync(gitAttrPath, 'utf8');
  assert.match(gitAttr, /^\*\.bat\s+text\s+eol=crlf\b/m, '.gitattributes deve forzare CRLF sui file .bat');

  // Verifica che AVVIA_REGISTRO_CLAM.bat su disco usi effettivamente CRLF
  const batRaw = fs.readFileSync(path.join(ROOT_DIR, 'AVVIA_REGISTRO_CLAM.bat'), 'utf8');
  assert.ok(batRaw.includes('\r\n'), 'AVVIA_REGISTRO_CLAM.bat deve avere fine riga CRLF');

  // 3) .gitignore: esclude esplicitamente data/.instance.lock, data/audit.head, data/forzatura.json, data/users.json
  const gitIgnore = fs.readFileSync(path.join(ROOT_DIR, '.gitignore'), 'utf8');
  for (const requiredRule of [
    'data/.instance.lock',
    'data/audit.head',
    'data/forzatura.json',
    'data/users.json',
  ]) {
    assert.ok(
      gitIgnore.includes(requiredRule),
      `.gitignore deve elencare esplicitamente ${requiredRule}`
    );
  }

  // 4) Esecuzione reale di node --check su tutti i file .mjs e .js del repository
  const allJsFiles = collectJsFiles(ROOT_DIR);
  assert.ok(allJsFiles.length >= 20, 'Trovati tutti i file .mjs/.js del progetto');
  for (const file of allJsFiles) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
});
