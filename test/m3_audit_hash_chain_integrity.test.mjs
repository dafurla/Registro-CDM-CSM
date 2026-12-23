import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { createInitialData, saveStore, loadStoreWithMeta } from '../src/store.mjs';
import { createDefaultConfig, saveConfig } from '../src/config.mjs';
import { validateNewUserPayload, saveUsers } from '../src/auth.mjs';
import { appendAuditEvent, readAuditEvents } from '../src/audit.mjs';
import { runIntegrityCheck } from '../src/integrity.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-m3-audit-'));
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('M3 Catena di hash SHA-256 audit, ANCORA_CATENA su log legacy, rilevamento manomissione/rimozione/riordino/troncamento e rotazione multi-file', async () => {
  const tmpDir = makeTempDir();
  try {
    const init = createInitialData();
    init.cdmRows = [];
    init.csmRows = [];
    await saveStore(init, tmpDir);

    // 1) Pre-esistenza di 2 record legacy senza hash/seq: all'avvio viene scritto ANCORA_CATENA con SHA-256 del file preesistente
    const legacyContent =
      JSON.stringify({
        id: 'leg-1',
        timestamp: '2026-10-01T08:00:00.000Z',
        utente: 'Storico',
        azione: 'MODIFICA_IMPOSTAZIONI',
      }) +
      '\n' +
      JSON.stringify({
        id: 'leg-2',
        timestamp: '2026-10-02T08:00:00.000Z',
        utente: 'Storico',
        azione: 'LOGIN_UTENTE',
      }) +
      '\n';
    const expectedLegacySha = crypto.createHash('sha256').update(legacyContent, 'utf8').digest('hex');
    fs.writeFileSync(path.join(tmpDir, 'audit.log'), legacyContent, 'utf8');

    const { server, port } = await startServer({
      startPort: 15490,
      maxPort: 15500,
      dataDir: tmpDir,
      quiet: true,
    });
    try {
      const base = `http://127.0.0.1:${port}`;
      const r1 = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          partita: '001/26',
          data: '2026-11-30',
          specie: 'Vongole Veraci',
          quantitaIngresso: '400',
          caliMorie: '0',
        }),
      });
      assert.equal(r1.status, 201);
      const r2 = await fetch(`${base}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operatore: 'Mario Rossi',
          partita: '002/26',
          data: '2026-11-30',
          specie: 'Cozze',
          quantitaIngresso: '300',
          caliMorie: '0',
        }),
      });
      assert.equal(r2.status, 201);
    } finally {
      await closeServer(server);
    }

    const events = await readAuditEvents(tmpDir, { limit: 50 });
    const ancora = events.find((e) => e.azione === 'ANCORA_CATENA');
    assert.ok(ancora, 'Deve esistere il record ANCORA_CATENA per sigillare i record legacy');
    assert.equal(ancora.prevHash, expectedLegacySha);
    assert.ok(ancora.hash && ancora.seq === 3);
    assert.equal(fs.existsSync(path.join(tmpDir, 'audit.head')), true);

    const { state: cleanState } = loadStoreWithMeta(tmpDir);
    const cleanRep = await runIntegrityCheck({ state: cleanState, dataDir: tmpDir });
    assert.equal(cleanRep.ok, true, `Integrità attesa valida, errori: ${cleanRep.errors.join(' | ')}`);

    const originalAuditRaw = fs.readFileSync(path.join(tmpDir, 'audit.log'), 'utf8');
    const lines = originalAuditRaw.trim().split('\n');

    // 2a) Modifica manuale di un record (alterazione campo utente su seq 4) -> integrità fallisce indicando seq/riga
    const tamperedLines = [...lines];
    const parsed4 = JSON.parse(tamperedLines[3]);
    parsed4.utente = 'Manomissore';
    tamperedLines[3] = JSON.stringify(parsed4);
    fs.writeFileSync(path.join(tmpDir, 'audit.log'), tamperedLines.join('\n') + '\n', 'utf8');
    const repTampered = await runIntegrityCheck({ state: cleanState, dataDir: tmpDir });
    assert.equal(repTampered.ok, false);
    assert.ok(repTampered.errors.some((e) => /seq\s*4|riga\s*#?4/i.test(e)));

    // 2b) Rimozione di una riga intermedia -> integrità fallisce indicando interruzione catena
    const removedLines = lines.filter((_, idx) => idx !== 3);
    fs.writeFileSync(path.join(tmpDir, 'audit.log'), removedLines.join('\n') + '\n', 'utf8');
    const repRemoved = await runIntegrityCheck({ state: cleanState, dataDir: tmpDir });
    assert.equal(repRemoved.ok, false);
    assert.ok(repRemoved.errors.some((e) => /catena|seq|prevHash/i.test(e)));

    // 2c) Riordino di due righe -> integrità fallisce
    const swappedLines = [...lines];
    [swappedLines[3], swappedLines[4]] = [swappedLines[4], swappedLines[3]];
    fs.writeFileSync(path.join(tmpDir, 'audit.log'), swappedLines.join('\n') + '\n', 'utf8');
    const repSwapped = await runIntegrityCheck({ state: cleanState, dataDir: tmpDir });
    assert.equal(repSwapped.ok, false);

    // 2d) Troncamento dell'ultima riga (catena parziale internamente coerente ma inferiore a data/audit.head!) -> rilevato e avviso UI all'avvio
    const truncatedLines = lines.slice(0, -1);
    fs.writeFileSync(path.join(tmpDir, 'audit.log'), truncatedLines.join('\n') + '\n', 'utf8');
    const repTruncated = await runIntegrityCheck({ state: cleanState, dataDir: tmpDir });
    assert.equal(repTruncated.ok, false);
    assert.ok(repTruncated.errors.some((e) => /troncat|audit\.head/i.test(e)));

    const truncSrv = await startServer({ startPort: 15490, maxPort: 15500, dataDir: tmpDir, quiet: true });
    try {
      const st = await (await fetch(`http://127.0.0.1:${truncSrv.port}/api/state`)).json();
      assert.ok(st.systemAlert, 'Il troncamento di audit.log deve esporre un systemAlert in UI');
    } finally {
      await closeServer(truncSrv.server);
    }

    // Ripristina audit.log originale e verifica rotazione per dimensione mantenendo continuità della catena tra file
    fs.writeFileSync(path.join(tmpDir, 'audit.log'), originalAuditRaw, 'utf8');
    for (let i = 0; i < 8; i++) {
      await appendAuditEvent(
        tmpDir,
        {
          utente: 'Rotazione Test',
          azione: 'LOGIN_UTENTE',
          motivo: `Evento per test rotazione segmento #${i} `.padEnd(220, 'X'),
        },
        { maxBytes: 1200 }
      );
    }
    const dirFiles = fs.readdirSync(tmpDir);
    assert.ok(
      dirFiles.some((f) => /^audit\.seg\.\d+\.log$/.test(f)),
      'Deve essere stato creato almeno un segmento ruotato audit.seg.*.log'
    );
    const repRotated = await runIntegrityCheck({ state: cleanState, dataDir: tmpDir });
    assert.equal(repRotated.ok, true, `Catena dopo rotazione deve essere valida: ${repRotated.errors.join(' | ')}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M3 Integrità bidirezionale (righe create/modificate senza audit, coordinate CONFERMA_STAMPA) e restore-backup protetto con SHA-256 e forzatura su righe stampate', async () => {
  const tmpDir = makeTempDir();
  try {
    const init = createInitialData();
    init.cdmRows = [];
    init.csmRows = [];
    await saveStore(init, tmpDir);

    const cfg = createDefaultConfig();
    cfg.rete.richiediAutenticazione = true;
    await saveConfig(cfg, tmpDir);

    const ADMIN_PWD = 'AdminRestore-2026!';
    const adminUser = validateNewUserPayload(
      { username: 'admin', nomeCompleto: 'Admin', password: ADMIN_PWD, ruolo: 'admin' },
      []
    ).user;
    await saveUsers([adminUser], tmpDir);

    const { server, port } = await startServer({
      startPort: 15501,
      maxPort: 15510,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      const base = `http://127.0.0.1:${port}`;
      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: ADMIN_PWD }),
      });
      const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
      const hdrs = { 'Content-Type': 'application/json', Cookie: cookie };

      // Crea riga 001/26 -> cattura backup prima della stampa e prima della 2a riga
      const c1 = await (
        await fetch(`${base}/api/rows/cdm`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({
            partita: '001/26',
            data: '2026-11-30',
            specie: 'Vongole Veraci',
            quantitaIngresso: '500',
            caliMorie: '0',
          }),
        })
      ).json();
      const backupBeforePrintJson = fs.readFileSync(path.join(tmpDir, 'archivio_clam.json'), 'utf8');

      // Crea 2a riga 002/26 e conferma la stampa di entrambe su Registro Ufficiale
      const c2 = await (
        await fetch(`${base}/api/rows/cdm`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({
            partita: '002/26',
            data: '2026-11-30',
            specie: 'Cozze',
            quantitaIngresso: '250',
            caliMorie: '0',
          }),
        })
      ).json();

      const confRes = await fetch(`${base}/api/print/confirm/cdm`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ rowIds: [c1.row.id, c2.row.id] }),
      });
      assert.equal(confRes.status, 200);

      // 1) Verifica integrità bidirezionale su manomissioni dirette dell'archivio senza audit
      const { state: liveDisk } = loadStoreWithMeta(tmpDir);

      // 1a) Riga aggiunta senza audit
      const withRogueRow = structuredClone(liveDisk);
      withRogueRow.cdmRows.push({
        ...structuredClone(liveDisk.cdmRows[0]),
        id: 'rogue-untracked-id',
        partita: '777/26',
        stampata: false,
      });
      const repRogue = await runIntegrityCheck({ state: withRogueRow, dataDir: tmpDir });
      assert.equal(repRogue.ok, false);
      assert.ok(repRogue.errors.some((e) => e.includes('777/26')));

      // 1b) Riga modificata nel contenuto senza audit
      const withEditedContent = structuredClone(liveDisk);
      withEditedContent.cdmRows[0].note = 'Nota alterata su disco senza audit';
      const repEdited = await runIntegrityCheck({ state: withEditedContent, dataDir: tmpDir });
      assert.equal(repEdited.ok, false);
      assert.ok(repEdited.errors.some((e) => e.includes('001/26')));

      // 1c) Posizione riga stampata alterata rispetto a CONFERMA_STAMPA
      const withWrongPrintPos = structuredClone(liveDisk);
      withWrongPrintPos.cdmRows[1].stampataRigaFoglio = 9;
      const repPrintMismatch = await runIntegrityCheck({ state: withWrongPrintPos, dataDir: tmpDir });
      assert.equal(repPrintMismatch.ok, false);
      assert.ok(repPrintMismatch.errors.some((e) => /CONFERMA_STAMPA|posizione/i.test(e)));

      // 2) Ripristino backup:
      // 2a) Senza riautenticazione (password admin) -> 403
      const restNoAuth = await fetch(`${base}/api/restore-backup`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ rawJson: backupBeforePrintJson, sourceName: 'pre_print.json', confirmed: true }),
      });
      assert.equal(restNoAuth.status, 403);

      // 2b) Con riautenticazione, ma il backup rimuove/altera righe già stampate (001/26 e 002/26 erano stampate!) -> 409 senza forzatura
      const restAffectsPrinted = await fetch(`${base}/api/restore-backup`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({
          rawJson: backupBeforePrintJson,
          sourceName: 'pre_print.json',
          confirmed: true,
          _passwordForzatura: ADMIN_PWD,
        }),
      });
      assert.equal(restAffectsPrinted.status, 409);
      assert.equal((await restAffectsPrinted.json()).code, 'RIPRISTINO_ALTERA_RIGHE_STAMPATE');

      // 2c) Con forzatura esplicita e motivo >= 15 car. -> 200 + audit con SHA-256, conteggi, added/removed IDs e preRestoreBackupFile
      const expectedSha = crypto.createHash('sha256').update(backupBeforePrintJson, 'utf8').digest('hex');
      const restForced = await fetch(`${base}/api/restore-backup`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({
          rawJson: backupBeforePrintJson,
          sourceName: 'pre_print.json',
          confirmed: true,
          _passwordForzatura: ADMIN_PWD,
          _forzaStampata: true,
          _motivoForzatura: 'Ripristino autorizzato da verbale amministrativo dopo test di stampa errato',
        }),
      });
      assert.equal(restForced.status, 200);

      const postRestoreEvents = await readAuditEvents(tmpDir, { limit: 10 });
      const restEv = postRestoreEvents.find((e) => e.azione === 'RIPRISTINO_BACKUP');
      assert.ok(restEv);
      assert.equal(restEv.dettagli.archiveSha256, expectedSha);
      assert.deepEqual(restEv.dettagli.removedRowIds, [c2.row.id]);
      assert.deepEqual(restEv.dettagli.addedRowIds, []);
      assert.ok(restEv.dettagli.preRestoreBackupFile);

      // L'integrità post-ripristino è coerente (ok: true), ma se si manomette un evento PRECEDENTE al ripristino fallisce!
      const verAfterRest = await (await fetch(`${base}/api/system/verify-integrity`, { method: 'POST', headers: hdrs })).json();
      assert.equal(verAfterRest.report.ok, true, `Integrità post-restore attesa valida: ${verAfterRest.report.errors.join(' | ')}`);

      const auditPath = path.join(tmpDir, 'audit.log');
      const rawLines = fs.readFileSync(auditPath, 'utf8').trim().split('\n');
      const firstRec = JSON.parse(rawLines[0]);
      firstRec.utente = 'AlteratoPrimaDelRipristino';
      rawLines[0] = JSON.stringify(firstRec);
      fs.writeFileSync(auditPath, rawLines.join('\n') + '\n', 'utf8');

      const verPreTampered = await (await fetch(`${base}/api/system/verify-integrity`, { method: 'POST', headers: hdrs })).json();
      assert.equal(verPreTampered.report.ok, false, 'La manomissione di eventi precedenti al ripristino non deve essere ignorata');
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
