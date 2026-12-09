import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateArchiveOnDisk, CURRENT_SCHEMA_VERSION } from '../src/migrate.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test("1.7 & Vincolo 5: Migrazione su copia dell'archivio reale senza alcuna perdita di dati e con backup preventivo", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clam-mig-test-'));
  try {
    // Usa la fixture immutabile dell'archivio v1 originario
    const fixtureV1 = path.join(ROOT_DIR, 'test', 'fixtures', 'archivio_v1_originale.json');
    const origBackup = path.join(ROOT_DIR, 'data', 'backup', 'backup_iniziale_pre_lavori.json');
    const sourceFile = fs.existsSync(fixtureV1)
      ? fixtureV1
      : fs.existsSync(origBackup)
        ? origBackup
        : path.join(ROOT_DIR, 'data', 'archivio_clam.json');
    const originalRaw = fs.readFileSync(sourceFile, 'utf8');
    const originalObj = JSON.parse(originalRaw);

    const targetDb = path.join(tmpDir, 'archivio_clam.json');
    fs.writeFileSync(targetDb, originalRaw, 'utf8');

    const res = await migrateArchiveOnDisk(tmpDir);
    assert.equal(res.migrated, true);
    assert.ok(res.backupPath && fs.existsSync(res.backupPath), 'Deve esistere il backup pre-migrazione');
    assert.equal(fs.readFileSync(res.backupPath, 'utf8').trim(), originalRaw.trim());

    const migratedDisk = JSON.parse(fs.readFileSync(targetDb, 'utf8'));
    assert.equal(migratedDisk.version, CURRENT_SCHEMA_VERSION);
    assert.equal(migratedDisk.cdmRows.length, originalObj.cdmRows.length);
    assert.equal(migratedDisk.csmRows.length, originalObj.csmRows.length);

    // Verifica conservazione integrale di tutti i campi originari (incluso alCsmNum = "IT 41" per Vincolo 6)
    for (let i = 0; i < originalObj.cdmRows.length; i++) {
      for (const [k, v] of Object.entries(originalObj.cdmRows[i])) {
        assert.deepEqual(migratedDisk.cdmRows[i][k], v, `Campo CDM ${k} alterato in migrazione`);
      }
      assert.equal(migratedDisk.cdmRows[i].stato, 'ATTIVA');
      assert.equal(typeof migratedDisk.cdmRows[i].quantitaIngressoGrams, 'number');
    }

    for (let i = 0; i < originalObj.csmRows.length; i++) {
      for (const [k, v] of Object.entries(originalObj.csmRows[i])) {
        assert.deepEqual(migratedDisk.csmRows[i][k], v, `Campo CSM ${k} alterato in migrazione`);
      }
      assert.equal(migratedDisk.csmRows[i].stato, 'ATTIVA');
    }

    // Verifica conversione esatta in grammi di 450,5 kg -> 450.500 g e 12,5 kg -> 12.500 g
    const r003 = migratedDisk.cdmRows.find((r) => r.partita === '003/26');
    assert.equal(r003.quantitaIngressoGrams, 450_500);
    assert.equal(r003.caliMorieGrams, 12_500);
    assert.equal(r003.quantitaUscitaGrams, 438_000);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
