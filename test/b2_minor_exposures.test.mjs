import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { saveConfig } from '../src/config.mjs';
import { readAuditEvents } from '../src/audit.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clam-b2-'));
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

function createDummyCertPaths(dir) {
  const keyPath = path.join(dir, 'b2-test.key');
  const certPath = path.join(dir, 'b2-test.crt');
  fs.writeFileSync(keyPath, 'DUMMY-KEY', 'utf8');
  fs.writeFileSync(certPath, 'DUMMY-CERT', 'utf8');
  return { keyPath, certPath };
}

function extractSessionCookie(res) {
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie')].filter(Boolean);
  for (const raw of setCookies) {
    const first = String(raw).split(';')[0].trim();
    if (first.startsWith('clam_sid=') || first.startsWith('__Host-clam_sid=')) {
      return first;
    }
  }
  return '';
}

test('B2 Esposizioni minori: auth su /modelli, maschera certPath/keyPath/dataDir ai non-admin, /api/backup solo admin + audit ESPORTAZIONE_BACKUP, /health minimale con auth, escapeHtml apostrofo e CSP default-src none su JSON/PDF/CSV', async () => {
  const tmpDir = makeTempDir();
  try {
    // 1) Verifica unitaria di escapeHtml in public/app.js (incluso apostrofo ' -> &#39;)
    const appJsSource = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'public', 'app.js'),
      'utf8'
    );
    const fnMatch = /function escapeHtml\(str\)\s*\{[\s\S]*?\n\}/.exec(appJsSource);
    assert.ok(fnMatch, 'Funzione escapeHtml presente in public/app.js');
    const escapeHtmlFn = new Function(`${fnMatch[0]}; return escapeHtml;`)();
    assert.equal(
      escapeHtmlFn(`O'Connor & <script src="x">'test'</script>`),
      'O&#39;Connor &amp; &lt;script src=&quot;x&quot;&gt;&#39;test&#39;&lt;/script&gt;',
      'escapeHtml deve convertire anche gli apostrofi in &#39;'
    );

    // 2) Prepara server con autenticazione attiva su loopback + percorsi sensibili configurati
    const { keyPath, certPath } = createDummyCertPaths(tmpDir);
    const extDir = path.join(tmpDir, 'external-bk-secret');
    fs.mkdirSync(extDir, { recursive: true });

    await saveConfig(
      {
        azienda: {
          ragioneSociale: 'C.L.A.M. Soc. Coop.',
          stabilimento: 'Chioggia',
        },
        rete: {
          abilitaLan: false,
          richiediAutenticazione: true,
          https: {
            abilitato: false,
            certPath,
            keyPath,
          },
        },
        backup: {
          cartellaEsterna: extDir,
        },
      },
      tmpDir
    );

    const { server, port } = await startServer({
      startPort: 15650,
      maxPort: 15660,
      dataDir: tmpDir,
      quiet: true,
    });

    try {
      const base = `http://127.0.0.1:${port}`;

      // 3) /health con autenticazione attiva: restituisce SOLO { ok: true } (niente port/host/status)
      const healthRes = await fetch(`${base}/health`);
      assert.equal(healthRes.status, 200);
      const healthBody = await healthRes.json();
      assert.deepEqual(healthBody, { ok: true }, '/health con auth attiva non deve esporre porta/host');

      // CSP su risposta JSON (/health)
      const jsonCsp = healthRes.headers.get('content-security-policy') || '';
      assert.ok(jsonCsp.includes("default-src 'none'"), `CSP JSON deve avere default-src 'none': ${jsonCsp}`);
      assert.ok(jsonCsp.includes('base-uri'), `CSP JSON deve includere base-uri: ${jsonCsp}`);
      assert.ok(jsonCsp.includes('form-action'), `CSP JSON deve includere form-action: ${jsonCsp}`);
      assert.ok(jsonCsp.includes('frame-ancestors'), `CSP JSON deve includere frame-ancestors: ${jsonCsp}`);

      // 4) /modelli/cdm.pdf e /modelli/csm.pdf bloccati (401) senza login quando auth è attiva
      const modUnauthCdm = await fetch(`${base}/modelli/cdm.pdf`);
      assert.equal(modUnauthCdm.status, 401, '/modelli/cdm.pdf deve richiedere autenticazione');
      await modUnauthCdm.arrayBuffer();

      const modUnauthCsm = await fetch(`${base}/modelli/csm.pdf`);
      assert.equal(modUnauthCsm.status, 401, '/modelli/csm.pdf deve richiedere autenticazione');
      await modUnauthCsm.arrayBuffer();

      // Bootstrap primo utente Admin
      const bootRes = await fetch(`${base}/api/auth/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'admin.b2',
          nomeCompleto: 'Admin B2',
          password: 'AdminB2_Sicura#2026!',
        }),
      });
      assert.equal(bootRes.status, 201);
      const adminCookie = extractSessionCookie(bootRes);
      assert.ok(adminCookie, 'Cookie sessione admin presente');

      // Crea un utente non-admin (sola_lettura) e un operatore_cdm
      const createViewerRes = await fetch(`${base}/api/users`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
        },
        body: JSON.stringify({
          username: 'lettore.b2',
          nomeCompleto: 'Lettore B2',
          ruolo: 'sola_lettura',
          password: 'LettoreB2_Sicura#2026!',
        }),
      });
      assert.equal(createViewerRes.status, 201);

      const loginViewerRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'lettore.b2',
          password: 'LettoreB2_Sicura#2026!',
        }),
      });
      assert.equal(loginViewerRes.status, 200);
      const viewerCookie = extractSessionCookie(loginViewerRes);
      assert.ok(viewerCookie, 'Cookie sessione viewer presente');

      // Con sessione valida, /modelli/cdm.pdf è accessibile (200) e ha CSP default-src 'none'
      const modAuthCdm = await fetch(`${base}/modelli/cdm.pdf`, {
        headers: { Cookie: viewerCookie },
      });
      assert.equal(modAuthCdm.status, 200);
      const pdfModCsp = modAuthCdm.headers.get('content-security-policy') || '';
      assert.ok(pdfModCsp.includes("default-src 'none'"), `CSP /modelli PDF: ${pdfModCsp}`);
      await modAuthCdm.arrayBuffer();

      // Anche /api/pdf/cdm e /api/export-csv/cdm hanno CSP default-src 'none' + base-uri/form-action/frame-ancestors
      const genPdfRes = await fetch(`${base}/api/pdf/cdm?includeCover=false`, {
        headers: { Cookie: viewerCookie },
      });
      assert.equal(genPdfRes.status, 200);
      const genPdfCsp = genPdfRes.headers.get('content-security-policy') || '';
      assert.ok(genPdfCsp.includes("default-src 'none'"), `CSP /api/pdf/cdm: ${genPdfCsp}`);
      assert.ok(genPdfCsp.includes("frame-ancestors 'self'"), `CSP PDF consente iframe same-origin: ${genPdfCsp}`);
      await genPdfRes.arrayBuffer();

      const csvRes = await fetch(`${base}/api/export-csv/cdm`, {
        headers: { Cookie: viewerCookie },
      });
      assert.equal(csvRes.status, 200);
      const csvCsp = csvRes.headers.get('content-security-policy') || '';
      assert.ok(csvCsp.includes("default-src 'none'"), `CSP CSV: ${csvCsp}`);
      await csvRes.arrayBuffer();

      // La pagina HTML principale mantiene invece la propria CSP applicativa (default-src 'self')
      const htmlRes = await fetch(`${base}/`);
      assert.equal(htmlRes.status, 200);
      const htmlCsp = htmlRes.headers.get('content-security-policy') || '';
      assert.ok(htmlCsp.includes("default-src 'self'"), `CSP HTML: ${htmlCsp}`);
      assert.ok(htmlCsp.includes("base-uri 'self'"));
      assert.ok(htmlCsp.includes("form-action 'self'"));
      assert.ok(htmlCsp.includes("frame-ancestors 'self'"));
      await htmlRes.arrayBuffer();

      // 5) Mascheramento percorsi sensibili per utenti non-admin su GET /api/config, GET /api/state e GET /api/system/status
      const viewerCfgRes = await fetch(`${base}/api/config`, {
        headers: { Cookie: viewerCookie },
      });
      assert.equal(viewerCfgRes.status, 200);
      const viewerCfg = (await viewerCfgRes.json()).config;
      assert.notEqual(viewerCfg.rete.https.certPath, certPath, 'certPath non deve essere esposto ai non-admin');
      assert.notEqual(viewerCfg.rete.https.keyPath, keyPath, 'keyPath non deve essere esposto ai non-admin');
      assert.ok(!String(viewerCfg.rete.https.certPath).includes('b2-test.crt'));
      assert.ok(!String(viewerCfg.rete.https.keyPath).includes('b2-test.key'));
      assert.ok(!String(viewerCfg.backup?.cartellaEsterna || '').includes('external-bk-secret'));

      const viewerStateRes = await fetch(`${base}/api/state`, {
        headers: { Cookie: viewerCookie },
      });
      assert.equal(viewerStateRes.status, 200);
      const viewerState = await viewerStateRes.json();
      assert.ok(!String(viewerState.config?.rete?.https?.certPath || '').includes('b2-test.crt'));
      assert.ok(!String(viewerState.config?.rete?.https?.keyPath || '').includes('b2-test.key'));

      const viewerSysRes = await fetch(`${base}/api/system/status`, {
        headers: { Cookie: viewerCookie },
      });
      assert.equal(viewerSysRes.status, 200);
      const viewerSys = (await viewerSysRes.json()).status;
      assert.notEqual(viewerSys.dataDir, tmpDir, 'dataDir non deve essere esposto ai non-admin');
      assert.ok(!String(viewerSys.dataDir).includes('clam-b2-'));

      // L'utente Admin continua invece a vedere i percorsi reali
      const adminCfg = (
        await (await fetch(`${base}/api/config`, { headers: { Cookie: adminCookie } })).json()
      ).config;
      assert.equal(adminCfg.rete.https.certPath, certPath);
      assert.equal(adminCfg.rete.https.keyPath, keyPath);

      const adminSys = (
        await (await fetch(`${base}/api/system/status`, { headers: { Cookie: adminCookie } })).json()
      ).status;
      assert.equal(adminSys.dataDir, tmpDir);

      // 6) GET /api/backup: bloccato (403) per non-admin, consentito (200) per admin con evento audit ESPORTAZIONE_BACKUP
      const viewerBkRes = await fetch(`${base}/api/backup`, {
        headers: { Cookie: viewerCookie },
      });
      assert.equal(viewerBkRes.status, 403, 'GET /api/backup deve essere riservato agli admin');
      await viewerBkRes.arrayBuffer();

      const adminBkRes = await fetch(`${base}/api/backup`, {
        headers: { Cookie: adminCookie },
      });
      assert.equal(adminBkRes.status, 200);
      const exportedJson = JSON.parse(await adminBkRes.text());
      assert.ok(Array.isArray(exportedJson.cdmRows));

      const auditEvents = await readAuditEvents(tmpDir, { limit: 50, verifyChain: true });
      assert.equal(auditEvents.integrity.ok, true, 'Catena hash audit intatta dopo ESPORTAZIONE_BACKUP');
      const exportEvent = auditEvents.find((e) => e.azione === 'ESPORTAZIONE_BACKUP');
      assert.ok(exportEvent, 'Evento audit ESPORTAZIONE_BACKUP registrato');
      assert.equal(exportEvent.utente, 'Admin B2');
      assert.equal(exportEvent.operatoreVerificato, true);
    } finally {
      await closeServer(server);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
