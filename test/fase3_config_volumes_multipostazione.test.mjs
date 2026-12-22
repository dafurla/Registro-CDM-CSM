import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { startServer } from '../src/server.mjs';
import { loadStoreWithMeta, saveStore } from '../src/store.mjs';
import { readAuditEvents } from '../src/audit.mjs';
import { IMMUTABLE_BOLLO_CE, loadConfigSync, saveConfig } from '../src/config.mjs';
import { saveForzaturaUnlockPasswordSync } from '../src/forzatura.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-f3-all-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

function inflatePdfStreams(pdfBuf) {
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

test('3.1 Configurazione azienda e frontespizio: data/config.json, bollo UE IT/41 CDM immutabile, N° PAGINE automatico e Soluzione A Veterinario con Audit', async () => {
  const tmpDir = makeTempDir();
  const UNLOCK_F3 = 'Sblocco-Config-F3-2026!';
  try {
    saveForzaturaUnlockPasswordSync(UNLOCK_F3, { dataDir: tmpDir, updatedBy: 'Admin Test' });
    const { server, port } = await startServer({
      startPort: 14900,
      maxPort: 14910,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      // Verifica creazione data/config.json predefinito
      assert.equal(fs.existsSync(path.join(tmpDir, 'config.json')), true);
      const getCfg = await (await fetch(`http://127.0.0.1:${port}/api/config`)).json();
      assert.equal(getCfg.ok, true);
      assert.equal(getCfg.config.bolloCe, IMMUTABLE_BOLLO_CE);

      // Validazione errori su campi mancanti (422)
      const badRes = await fetch(`http://127.0.0.1:${port}/api/config`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Operatore': 'Admin Test',
          'X-Forzatura-Password': UNLOCK_F3,
        },
        body: JSON.stringify({ azienda: { ragioneSociale: '' } }),
      });
      assert.equal(badRes.status, 422);

      // Modifica valida (veterinario personalizzato + volume CDM da 60 pagine + tentativo di alterare bolloCe che deve restare UE IT/41 CDM)
      const putRes = await fetch(`http://127.0.0.1:${port}/api/config`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Operatore': 'Admin Test',
          'X-Forzatura-Password': UNLOCK_F3,
        },
        body: JSON.stringify({
          bolloCe: 'TENTATIVO_MODIFICA_BOLLO',
          azienda: {
            ragioneSociale: 'C.L.A.M. Soc. Coop.',
            sottotitolo: 'Cooperativa Lagunare',
            sedi: [
              {
                nome: 'Sede Saloni',
                indirizzo: '30015 Chioggia (VE) - Località Saloni, 60',
                telefono: '041 5500100',
              },
            ],
          },
          veterinario: {
            qualifica: 'Visto: Il Direttore U.O.C. SVET-B',
            ente: 'AULSS 3 SERENISSIMA - Chioggia',
            nome: 'Dott.ssa Giulia Zennaro',
          },
          registri: {
            cdm: {
              numeroRegistro: 1,
              annoApertura: 2026,
              paginePerVolume: 60,
              numerazioneNuovoVolume: 'riparti_da_1',
            },
          },
        }),
      });
      assert.equal(putRes.status, 200);
      const putOut = await putRes.json();
      assert.equal(putOut.config.bolloCe, 'UE IT/41 CDM');

      // Verifica Audit Log
      const events = await readAuditEvents(tmpDir, { limit: 10 });
      assert.ok(events.some((e) => e.azione === 'MODIFICA_CONFIGURAZIONE' && e.utente === 'Admin Test'));

      // Verifica PDF Frontespizio CDM: DA PAG. 1 (baseline 258.10), A PAG. 60 (baseline 258.10), N: 60 PAGINE (268.27), nuovo veterinario presente e Pandolfo rimosso
      const pdfRes = await fetch(`http://127.0.0.1:${port}/api/pdf/cdm?includeCover=true&layoutMode=modulo_a3`);
      assert.equal(pdfRes.status, 200);
      const streams = inflatePdfStreams(Buffer.from(await pdfRes.arrayBuffer()));
      assert.match(streams, /258\.10 Td \(1\) Tj/);
      assert.match(streams, /258\.10 Td \(60\) Tj/);
      assert.match(streams, /268\.27 Td \(60\) Tj/);
      assert.match(streams, /Dott\.ssa Giulia Zennaro/);
      assert.doesNotMatch(streams, /Dott\. Dario Pandolfo/);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3.2 Volumi multipli: capienza righe, cambio volume (riparti_da_1 e continua), sola lettura sui volumi chiusi e partita annuale indipendente', async () => {
  const tmpDir = makeTempDir();
  try {
    // Configura un volume CDM piccolo da 1 pagina (31 righe) per testare esaurimento e cambio volume
    const cfg = loadConfigSync(tmpDir);
    cfg.registri.cdm.paginePerVolume = 1;
    await saveConfig(cfg, tmpDir);

    const { state } = loadStoreWithMeta(tmpDir);
    state.cdmRows = [];
    await saveStore(state, tmpDir);

    const { server, port } = await startServer({
      startPort: 14915,
      maxPort: 14925,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      let firstRowId = null;
      // Riempie tutte le 31 righe del Volume 1 (pag. 1–1)
      for (let i = 1; i <= 31; i++) {
        const r = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Gianni' },
          body: JSON.stringify({
            data: '2026-11-15',
            specie: 'Vongole Veraci',
            quantitaIngresso: '100',
            caliMorie: '0',
            _autoPartita: true,
          }),
        });
        assert.equal(r.status, 201);
        const body = await r.json();
        if (i === 1) firstRowId = body.row.id;
      }

      // La 32ª riga trova il Volume 1 pieno -> 409 VOLUME_PIENO
      const fullRes = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Gianni' },
        body: JSON.stringify({
          data: '2026-11-15',
          specie: 'Cozze',
          quantitaIngresso: '100',
          caliMorie: '0',
          _autoPartita: true,
        }),
      });
      assert.equal(fullRes.status, 409);
      const fullOut = await fullRes.json();
      assert.equal(fullOut.code, 'VOLUME_PIENO');

      // 1° Cambio volume con modalità predefinita 'riparti_da_1' (2 pagine -> pag. 1–2)
      const roll1 = await fetch(`http://127.0.0.1:${port}/api/volumes/cdm/rollover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Gianni' },
        body: JSON.stringify({ modalitaNumerazione: 'riparti_da_1', pagineNuovoVolume: 2 }),
      });
      assert.equal(roll1.status, 201);
      const roll1Out = await roll1.json();
      assert.equal(roll1Out.closedVolume.stato, 'chiuso');
      assert.equal(roll1Out.newVolume.numero, 2);
      assert.equal(roll1Out.newVolume.paginaIniziale, 1);
      assert.equal(roll1Out.newVolume.paginaFinale, 2);

      // Verifica che il Volume 1 chiuso sia di SOLA LETTURA (vietata sia modifica PUT sia storno)
      const editClosed = await fetch(`http://127.0.0.1:${port}/api/rows/cdm/${firstRowId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Gianni' },
        body: JSON.stringify({ note: 'Tentativo modifica volume chiuso' }),
      });
      assert.equal(editClosed.status, 409);
      assert.equal((await editClosed.json()).code, 'VOLUME_CHIUSO');

      const stornoClosed = await fetch(`http://127.0.0.1:${port}/api/rows/cdm/${firstRowId}/annulla`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Gianni' },
        body: JSON.stringify({ operatore: 'Gianni', motivo: 'Tentativo storno su chiuso' }),
      });
      assert.equal(stornoClosed.status, 409);
      assert.equal((await stornoClosed.json()).code, 'VOLUME_CHIUSO');

      // Il Volume 1 chiuso resta però consultabile e stampabile in PDF con il proprio frontespizio!
      const closedPdf = await fetch(
        `http://127.0.0.1:${port}/api/pdf/cdm?volumeId=${encodeURIComponent(roll1Out.closedVolume.id)}&includeCover=true`
      );
      assert.equal(closedPdf.status, 200);
      const closedStreams = inflatePdfStreams(Buffer.from(await closedPdf.arrayBuffer()));
      assert.match(closedStreams, /001\/26/);

      // Nel nuovo Volume 2 la numerazione delle partite prosegue annualmente da 032/26!
      const row32Res = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Gianni' },
        body: JSON.stringify({
          data: '2026-11-16',
          specie: 'Cozze',
          quantitaIngresso: '250',
          caliMorie: '0',
          _autoPartita: true,
        }),
      });
      assert.equal(row32Res.status, 201);
      const row32 = (await row32Res.json()).row;
      assert.equal(row32.partita, '032/26');
      assert.equal(row32.volumeId, roll1Out.newVolume.id);

      // 2° Cambio volume con modalità 'continua' (da pag. 1–2 -> pag. 3–52)
      const roll2 = await fetch(`http://127.0.0.1:${port}/api/volumes/cdm/rollover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Gianni' },
        body: JSON.stringify({ modalitaNumerazione: 'continua', pagineNuovoVolume: 50 }),
      });
      assert.equal(roll2.status, 201);
      const roll2Out = await roll2.json();
      assert.equal(roll2Out.newVolume.numero, 3);
      assert.equal(roll2Out.newVolume.paginaIniziale, 3);
      assert.equal(roll2Out.newVolume.paginaFinale, 52);

      // Archiviazione del Volume 1 chiuso
      const archRes = await fetch(
        `http://127.0.0.1:${port}/api/volumes/${encodeURIComponent(roll1Out.closedVolume.id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Gianni' },
          body: JSON.stringify({ stato: 'archiviato' }),
        }
      );
      assert.equal(archRes.status, 200);
      assert.equal((await archRes.json()).volume.stato, 'archiviato');
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3.5 Multi-postazione: default 127.0.0.1, autenticazione scrypt, ruoli (admin, operatore_cdm, operatore_csm, sola_lettura) e rate-limit login', async () => {
  const tmpDir = makeTempDir();
  try {
    // 1) Verifica che per impostazione predefinita il server si leghi esclusivamente a 127.0.0.1
    const defSrv = await startServer({ startPort: 14930, maxPort: 14935, dataDir: tmpDir, quiet: true });
    assert.equal(defSrv.host, '127.0.0.1');
    await closeServer(defSrv.server);

    // 2) Attiva richiediAutenticazione in config.json e riavvia il server
    const cfg = loadConfigSync(tmpDir);
    cfg.rete.richiediAutenticazione = true;
    await saveConfig(cfg, tmpDir);

    const { server, port } = await startServer({
      startPort: 14936,
      maxPort: 14945,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      // Senza sessione -> 401
      const unauthState = await fetch(`http://127.0.0.1:${port}/api/state`);
      assert.equal(unauthState.status, 401);

      // Bootstrap primo utente admin
      const bootRes = await fetch(`http://127.0.0.1:${port}/api/auth/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'admin',
          nomeCompleto: 'Direttore CLAM',
          password: 'PasswordSicura2026!',
        }),
      });
      assert.equal(bootRes.status, 201);
      assert.match(bootRes.headers.get('set-cookie') || '', /clam_sid=.*HttpOnly/i);
      const adminToken = (await bootRes.json()).token;

      // Verifica che in data/users.json NON esista la password in chiaro
      const rawUsersFile = fs.readFileSync(path.join(tmpDir, 'users.json'), 'utf8');
      assert.equal(rawUsersFile.includes('PasswordSicura2026!'), false);
      assert.match(rawUsersFile, /"passwordHash"/);

      // Admin crea 3 utenti con ruoli distinti: operatore_cdm, operatore_csm, sola_lettura
      for (const u of [
        { username: 'op_cdm', nomeCompleto: 'Luca CDM', ruolo: 'operatore_cdm', password: 'PasswordCdm1!' },
        { username: 'op_csm', nomeCompleto: 'Sara CSM', ruolo: 'operatore_csm', password: 'PasswordCsm1!' },
        { username: 'lettore', nomeCompleto: 'Revisore ASL', ruolo: 'sola_lettura', password: 'PasswordRead1!' },
      ]) {
        const cr = await fetch(`http://127.0.0.1:${port}/api/users`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify(u),
        });
        assert.equal(cr.status, 201);
      }

      const loginAs = async (username, password) => {
        const r = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        });
        assert.equal(r.status, 200);
        return (await r.json()).token;
      };

      const tokCdm = await loginAs('op_cdm', 'PasswordCdm1!');
      const tokCsm = await loginAs('op_csm', 'PasswordCsm1!');
      const tokRead = await loginAs('lettore', 'PasswordRead1!');

      // Ruolo sola_lettura: legge /api/state (200), ma bloccato in scrittura (403)
      assert.equal(
        (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { Authorization: `Bearer ${tokRead}` } })).status,
        200
      );
      assert.equal(
        (
          await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokRead}` },
            body: JSON.stringify({ data: '2026-11-20', specie: 'Cozze', quantitaIngresso: '100', caliMorie: '0' }),
          })
        ).status,
        403
      );

      // Ruolo operatore_cdm: scrive su CDM (201, con creatoDa = "Luca CDM" anche se prova a falsificare X-Operatore), ma bloccato su CSM (403)
      const cdmWrite = await fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokCdm}`,
          'X-Operatore': 'FalsoNome',
        },
        body: JSON.stringify({
          data: '2026-11-20',
          specie: 'Cozze',
          quantitaIngresso: '300',
          caliMorie: '0',
          _autoPartita: true,
        }),
      });
      assert.equal(cdmWrite.status, 201);
      assert.equal((await cdmWrite.json()).row.creatoDa, 'Luca CDM');

      const cdmOnCsm = await fetch(`http://127.0.0.1:${port}/api/rows/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokCdm}` },
        body: JSON.stringify({ data: '2026-11-20', specie: 'Cozze', quantitaIngresso: '100', caliMorie: '0' }),
      });
      assert.equal(cdmOnCsm.status, 403);

      // Ruolo operatore_csm: scrive su CSM (201), ma bloccato su CDM (403) e su PUT /api/config (403)
      const csmWrite = await fetch(`http://127.0.0.1:${port}/api/rows/csm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokCsm}` },
        body: JSON.stringify({
          data: '2026-11-20',
          partitaCdm: '-',
          specie: 'Ostriche',
          quantitaIngresso: '150',
          caliMorie: '0',
          destinatario: 'Filiale di Vicenza',
          _autoPartita: true,
        }),
      });
      assert.equal(csmWrite.status, 201);
      assert.equal((await csmWrite.json()).row.creatoDa, 'Sara CSM');

      const csmOnConfig = await fetch(`http://127.0.0.1:${port}/api/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokCsm}` },
        body: JSON.stringify({}),
      });
      assert.equal(csmOnConfig.status, 403);

      // Rate-limit anti-forza bruta dopo 5 tentativi falliti -> 429
      for (let attempt = 0; attempt < 5; attempt++) {
        const failRes = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'admin', password: 'errata' }),
        });
        assert.equal(failRes.status, 401);
      }
      const blockedRes = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'PasswordSicura2026!' }),
      });
      assert.equal(blockedRes.status, 429);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3.5 Test di concorrenza multi-client: 6 client registrano contemporaneamente la partita successiva senza duplicati + blocco conflitto rowVersion (409)', async () => {
  const tmpDir = makeTempDir();
  try {
    const { server, port } = await startServer({
      startPort: 14950,
      maxPort: 14960,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      // 1) Sei postazioni leggono tutte contemporaneamente lo stato iniziale vuoto (tutte vedono suggerita "001/26")
      //    e inviano nello stesso istante POST /api/rows/cdm con partita: "001/26" e _autoPartita: true!
      const parallelClients = Array.from({ length: 6 }, (_, idx) =>
        fetch(`http://127.0.0.1:${port}/api/rows/cdm`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Operatore': `Postazione-${idx + 1}`,
          },
          body: JSON.stringify({
            partita: '001/26',
            data: '2026-11-28',
            specie: 'Vongole Veraci',
            quantitaIngresso: String(100 + idx * 10),
            caliMorie: '0',
            _autoPartita: true,
          }),
        })
      );

      const responses = await Promise.all(parallelClients);
      for (const r of responses) {
        assert.equal(r.status, 201, 'Ogni client concorrente deve ricevere 201 Created');
      }
      const bodies = await Promise.all(responses.map((r) => r.json()));
      const assignedCodes = bodies.map((b) => b.row.partita).sort();
      assert.deepEqual(assignedCodes, [
        '001/26',
        '002/26',
        '003/26',
        '004/26',
        '005/26',
        '006/26',
      ]);

      // 2) Test Optimistic Locking (rowVersion): due operatori aprono la stessa riga (rowVersion = 1)
      //    e salvano contemporaneamente due modifiche diverse inviando expectedVersion: 1.
      //    Uno vince (200, rowVersion -> 2), l'altro viene bloccato con 409 CONFLITTO_VERSIONE!
      const targetRow = bodies[0].row;
      assert.equal(targetRow.rowVersion, 1);

      const [editA, editB] = await Promise.all([
        fetch(`http://127.0.0.1:${port}/api/rows/cdm/${targetRow.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Operatore-A' },
          body: JSON.stringify({
            note: 'Modifica Operatore A',
            expectedVersion: 1,
          }),
        }),
        fetch(`http://127.0.0.1:${port}/api/rows/cdm/${targetRow.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Operatore': 'Operatore-B' },
          body: JSON.stringify({
            note: 'Modifica Operatore B',
            expectedVersion: 1,
          }),
        }),
      ]);

      const statuses = [editA.status, editB.status].sort();
      assert.deepEqual(statuses, [200, 409]);

      const conflictRes = editA.status === 409 ? editA : editB;
      const conflictOut = await conflictRes.json();
      assert.equal(conflictOut.code, 'CONFLITTO_VERSIONE');
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
