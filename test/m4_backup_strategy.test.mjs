import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import {
  loadStoreWithMeta,
  saveStore,
  createPreMigrationBackup,
  rotatePreOperationBackups,
  performVerifiedExternalBackup,
} from '../src/store.mjs';
import { createDefaultConfig, saveConfig } from '../src/config.mjs';
import { saveUsers, validateNewUserPayload } from '../src/auth.mjs';
import { getSystemStatusInfo } from '../src/integrity.mjs';

function makeTempDir(prefix = 'clam-m4-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

test('M4.1 Snapshot intraday (intervallo minimo 10 min, rotazione 48 intraday + 30 giornalieri)', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [];

    const baseDate = new Date(2026, 3, 10, 8, 0, 0); // 10 Aprile 2026 08:00:00
    await saveStore(state, tmpDir, { now: baseDate });

    // Salvataggio dopo 3 minuti (< 10 min): NON deve creare un secondo snapshot intraday
    state.cdmRows.push({ id: 'r1', partita: '001/26', specie: 'Cozze' });
    await saveStore(state, tmpDir, { now: new Date(baseDate.getTime() + 3 * 60 * 1000) });

    const backupDir = path.join(tmpDir, 'backup');
    let intradayFiles = fs
      .readdirSync(backupDir)
      .filter((f) => /^archivio_clam_\d{4}-\d{2}-\d{2}_\d{6}\.json$/.test(f))
      .sort();
    assert.equal(intradayFiles.length, 1, 'Entro 10 minuti deve esistere un solo snapshot intraday');

    // Simula altri 54 salvataggi distanziati di 12 minuti ciascuno (totale 55 snapshot intraday -> rotazione a 48)
    for (let i = 1; i <= 54; i++) {
      const t = new Date(baseDate.getTime() + i * 12 * 60 * 1000);
      state.version = 4;
      await saveStore(state, tmpDir, { now: t });
    }

    const allFiles = fs.readdirSync(backupDir);
    intradayFiles = allFiles
      .filter((f) => /^archivio_clam_\d{4}-\d{2}-\d{2}_\d{6}\.json$/.test(f))
      .sort();
    const dailyFiles = allFiles
      .filter((f) => /^archivio_clam_\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort();

    assert.equal(intradayFiles.length, 48, 'Devono essere conservati gli ultimi 48 snapshot intraday');
    assert.ok(dailyFiles.length >= 1, 'I backup giornalieri devono restare intatti accanto agli intraday');
    assert.equal(
      intradayFiles.includes('archivio_clam_2026-04-10_080000.json'),
      false,
      'I primi 7 snapshot intraday oltre i 48 devono essere stati ruotati'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M4.2 Rotazione pre_* e pre_ripristino_* (ultimi 20) senza mai cancellare i backup di migrazione dell’ultimo mese', async () => {
  const tmpDir = makeTempDir();
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    await saveStore(state, tmpDir, { now: new Date(2026, 4, 20, 10, 0, 0) });

    const refNow = new Date(2026, 4, 20, 18, 0, 0); // 20 Maggio 2026 18:00

    // 1 backup di migrazione vecchio di 50 giorni (> 1 mese -> ruotabile)
    const oldMigration = await createPreMigrationBackup(
      tmpDir,
      'v2_to_v3',
      new Date(refNow.getTime() - 50 * 24 * 3600 * 1000)
    );

    // 3 backup di migrazione recenti (10, 15, 22 giorni fa, entro l'ultimo mese -> MAI cancellabili)
    const recentMig1 = await createPreMigrationBackup(
      tmpDir,
      'v3_to_v4',
      new Date(refNow.getTime() - 22 * 24 * 3600 * 1000)
    );
    const recentMig2 = await createPreMigrationBackup(
      tmpDir,
      'migrazione',
      new Date(refNow.getTime() - 15 * 24 * 3600 * 1000)
    );
    const recentMig3 = await createPreMigrationBackup(
      tmpDir,
      'v3_to_v4',
      new Date(refNow.getTime() - 10 * 24 * 3600 * 1000)
    );

    // 24 backup pre_ripristino più recenti (ultimi 5 giorni)
    const preRestorePaths = [];
    for (let i = 0; i < 24; i++) {
      const t = new Date(refNow.getTime() - (24 - i) * 3600 * 1000);
      const p = await createPreMigrationBackup(tmpDir, 'ripristino', t);
      preRestorePaths.push(p);
    }

    await rotatePreOperationBackups(tmpDir, { now: refNow, maxPreBackups: 20 });

    // I 3 backup di migrazione dell'ultimo mese DEVONO esistere tutti
    assert.equal(fs.existsSync(recentMig1), true, 'Migrazione recente (-22 gg) non deve essere cancellata');
    assert.equal(fs.existsSync(recentMig2), true, 'Migrazione recente (-15 gg) non deve essere cancellata');
    assert.equal(fs.existsSync(recentMig3), true, 'Migrazione recente (-10 gg) non deve essere cancellata');

    // Il backup di migrazione vecchio di 50 giorni e i primi 4 pre_ripristino devono essere stati ruotati
    assert.equal(fs.existsSync(oldMigration), false, 'Migrazione > 1 mese oltre soglia 20 deve essere ruotata');
    assert.equal(fs.existsSync(preRestorePaths[0]), false, 'I pre_ripristino più vecchi oltre 20 devono essere ruotati');
    assert.equal(fs.existsSync(preRestorePaths[3]), false);
    // Gli ultimi 20 pre_ripristino restano presenti
    assert.equal(fs.existsSync(preRestorePaths[4]), true);
    assert.equal(fs.existsSync(preRestorePaths[23]), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M4.3 Copia esterna verificata (hash SHA-256), aggiornamento alla chiusura, diagnostica >7gg e systemAlert su errore copia', async () => {
  const tmpDir = makeTempDir('clam-m4-data-');
  const extDir = makeTempDir('clam-m4-ext-');
  try {
    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [];
    state.csmRows = [];

    // Stato iniziale senza mai aver eseguito backup esterno -> avviso in getSystemStatusInfo
    const statusBefore = await getSystemStatusInfo({ dataDir: tmpDir, activePort: 15530 });
    assert.equal(statusBefore.lastExternalBackupAt, null);
    assert.ok(
      statusBefore.externalBackupWarning && /mai eseguita/i.test(statusBefore.externalBackupWarning),
      `Atteso avviso per copia esterna mai eseguita, ottenuto: ${statusBefore.externalBackupWarning}`
    );

    // Prepariamo users.json e config.json con backup.cartellaEsterna = extDir
    const adminVal = validateNewUserPayload(
      { username: 'admin_m4', nomeCompleto: 'Admin M4', password: 'PasswordSicura123!', ruolo: 'admin' },
      []
    );
    assert.equal(adminVal.ok, true);
    await saveUsers([adminVal.user], tmpDir);

    const cfg = createDefaultConfig();
    cfg.backup = {
      ...cfg.backup,
      cartellaEsterna: extDir,
    };
    await saveConfig(cfg, tmpDir);

    // Rimuoviamo eventuali backup giornalieri così il primo salvataggio del server genera lo snapshot giornaliero + copia esterna
    const localBackupDir = path.join(tmpDir, 'backup');
    if (fs.existsSync(localBackupDir)) {
      fs.rmSync(localBackupDir, { recursive: true, force: true });
    }

    const srv1 = await startServer({
      startPort: 15530,
      maxPort: 15537,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      const post1 = await fetch(`http://127.0.0.1:${srv1.port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({
          partita: '001/26',
          data: '2026-04-15',
          specie: 'Vongole Veraci',
          quantitaIngresso: '150',
          caliMorie: '5',
          quantitaUscita: '145',
        }),
      });
      assert.equal(post1.status, 201);

      // Verifica che la copia esterna dopo lo snapshot giornaliero abbia copiato e verificato tutti i file
      for (const fname of ['archivio_clam.json', 'audit.log', 'audit.head', 'users.json', 'config.json']) {
        assert.equal(
          fs.existsSync(path.join(extDir, fname)),
          true,
          `Il file "${fname}" deve essere stato copiato nella cartella esterna`
        );
      }
      assert.equal(
        sha256File(path.join(extDir, 'archivio_clam.json')),
        sha256File(path.join(tmpDir, 'archivio_clam.json'))
      );

      // Diagnostica: mostra data/ora ultima copia esterna e nessun warning
      const sysRes = await fetch(`http://127.0.0.1:${srv1.port}/api/system/status`);
      assert.equal(sysRes.status, 200);
      const sysBody = await sysRes.json();
      assert.ok(sysBody.status.lastExternalBackupAt, 'Deve riportare lastExternalBackupAt');
      assert.equal(sysBody.status.externalBackupWarning, null);

      // Seconda scrittura nello stesso giorno (nessun nuovo snapshot giornaliero), poi chiusura server -> la chiusura deve ricopiare tutto!
      const post2 = await fetch(`http://127.0.0.1:${srv1.port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({
          partita: '002/26',
          data: '2026-04-15',
          specie: 'Cozze',
          quantitaIngresso: '300',
          caliMorie: '0',
          quantitaUscita: '300',
        }),
      });
      assert.equal(post2.status, 201);
    } finally {
      await closeServer(srv1.server);
    }

    // Alla chiusura del programma la copia esterna deve essere aggiornata con la seconda riga e l'ultimo audit.log
    for (const fname of ['archivio_clam.json', 'audit.log', 'audit.head', 'users.json', 'config.json']) {
      assert.equal(
        sha256File(path.join(extDir, fname)),
        sha256File(path.join(tmpDir, fname)),
        `Alla chiusura "${fname}" nella cartella esterna deve coincidere per hash SHA-256 con data/`
      );
    }

    // Verifica warning se l'ultima copia esterna è più vecchia di 7 giorni
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 3600 * 1000);
    await performVerifiedExternalBackup(tmpDir, extDir, { now: eightDaysAgo });
    const staleStatus = await getSystemStatusInfo({ dataDir: tmpDir, activePort: 15530 });
    assert.ok(
      staleStatus.externalBackupWarning && /7 giorni/i.test(staleStatus.externalBackupWarning),
      `Atteso avviso per copia > 7 giorni, ottenuto: ${staleStatus.externalBackupWarning}`
    );

    // Verifica errore di copia esterna -> salvataggio locale ok ma systemAlert visibile in UI
    const badTargetFile = path.join(tmpDir, 'file_non_cartella.bin');
    fs.writeFileSync(badTargetFile, 'blocco', 'utf8');
    cfg.backup.cartellaEsterna = path.join(badTargetFile, 'sottocartella_impossibile');
    await saveConfig(cfg, tmpDir);
    // Rimuove il daily backup per forzare un nuovo snapshot giornaliero + tentativo di copia esterna al prossimo POST
    if (fs.existsSync(localBackupDir)) {
      for (const f of fs.readdirSync(localBackupDir)) {
        if (/^archivio_clam_\d{4}-\d{2}-\d{2}\.json$/.test(f)) {
          fs.unlinkSync(path.join(localBackupDir, f));
        }
      }
    }

    const srv2 = await startServer({
      startPort: 15538,
      maxPort: 15545,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      const post3 = await fetch(`http://127.0.0.1:${srv2.port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Mario Rossi' },
        body: JSON.stringify({
          partita: '003/26',
          data: '2026-04-15',
          specie: 'Fasolari',
          quantitaIngresso: '100',
          caliMorie: '0',
          quantitaUscita: '100',
        }),
      });
      assert.equal(post3.status, 201, 'Il salvataggio locale deve comunque riuscire');

      const stRes = await fetch(`http://127.0.0.1:${srv2.port}/api/state`);
      const stBody = await stRes.json();
      assert.ok(stBody.systemAlert, 'Deve essere esposto un systemAlert visibile per errore copia esterna');
      assert.equal(stBody.systemAlert.code, 'EXTERNAL_BACKUP_FAILED');
    } finally {
      await closeServer(srv2.server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(extDir, { recursive: true, force: true });
  }
});
