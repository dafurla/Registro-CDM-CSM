import path from 'node:path';
import { atomicWriteText, withStoreLock } from '../store.mjs';
import {
  VALID_ROLES,
  ROLE_LABELS_IT,
  sanitizeUser,
  verifyUserPasswordConstantTimeAsync,
  hashPasswordAsync,
  validatePasswordPolicy,
  validateNewUserPayloadAsync,
  needsPasswordRehash,
  saveApiTokens,
  createExplicitApiToken,
  sanitizeApiTokenMeta,
} from '../auth.mjs';
import {
  loadForzaturaConfigSync,
  saveForzaturaUnlockPassword,
  verifyUnlockRecordConstantTimeAsync,
  validateUnlockPasswordChoice,
} from '../forzatura.mjs';

export const ROUTE_NOT_MATCHED = Symbol('ROUTE_NOT_MATCHED');

const USER_POST_ALLOWED_KEYS = new Set([
  'username',
  'nomeCompleto',
  'password',
  'ruolo',
  'operatore',
  '_operatore',
  '_passwordForzatura',
  '_dualApprovalId',
]);

const USER_PATCH_ALLOWED_KEYS = new Set([
  'nomeCompleto',
  'ruolo',
  'attivo',
  'newPassword',
  'operatore',
  '_operatore',
  '_passwordForzatura',
  '_dualApprovalId',
]);

/**
 * Rotte di autenticazione, wizard di primo avvio, sessioni e token API eseguite PRIMA del guard globale `/api/*`.
 */
export async function handlePreGuardAuthRoutes(req, res, _urlObj, pathname, ctx) {
  const {
    dataDir,
    isHttps,
    insecureHttpLan,
    authClockFn,
    loginAuditThrottleMs,
    WIZARD_STATE_FILE,
    authSessions,
    sendJson,
    readJsonObject,
    isLoopbackAddress,
    isAuthEnabled,
    isFirstRunWizardNeeded,
    getAuthenticatedUser,
    requireAccess,
    requireValidOperatoreForWrite,
    authorizeForzaturaOperation,
    buildSessionCookie,
    commitMutation,
    recordAuditEvents,
  } = ctx;

  if (pathname === '/api/auth/status' && req.method === 'GET') {
    const authUser = getAuthenticatedUser(req);
    return sendJson(res, 200, {
      ok: true,
      authEnabled: isAuthEnabled(),
      lanEnabled: Boolean(ctx.appConfig.rete?.abilitaLan),
      isHttps,
      insecureHttpLan: Boolean(insecureHttpLan),
      needsBootstrap: isAuthEnabled() && ctx.users.length === 0,
      firstRunWizardNeeded: isFirstRunWizardNeeded(),
      hasAdminUser: ctx.users.some((u) => u.ruolo === 'admin' && u.attivo !== false),
      user: sanitizeUser(authUser),
    });
  }

  // M6: Wizard di sicurezza al primo avvio
  if (pathname === '/api/security/wizard-choice' && req.method === 'POST') {
    const clientIp = req.socket?.remoteAddress || '';
    if (!isLoopbackAddress(clientIp)) {
      return sendJson(res, 403, {
        ok: false,
        error:
          'Il wizard di configurazione iniziale è consentito esclusivamente dalla postazione locale (127.0.0.1).',
      });
    }
    const payload = await readJsonObject(req);
    const mode = String(payload.mode || '').trim();

    if (mode === 'enable_auth') {
      if (ctx.users.length > 0) {
        return sendJson(res, 409, {
          ok: false,
          error: 'Esiste già almeno un utente registrato: accedi o usa le impostazioni amministratore.',
        });
      }
      return await commitMutation(
        { touchState: false, touchConfig: true, touchUsers: true },
        async ({ draftConfig, draftUsers, queueAudit, abort }) => {
          if (draftUsers.length > 0) {
            return abort(sendJson(res, 409, { error: 'Il primo amministratore è già stato configurato.' }));
          }
          const val = await validateNewUserPayloadAsync({ ...payload, ruolo: 'admin' }, draftUsers);
          if (!val.ok) return abort(sendJson(res, 422, { ok: false, error: val.error }));

          draftUsers.push(val.user);
          draftConfig.rete = {
            ...(draftConfig.rete || {}),
            richiediAutenticazione: true,
          };

          const nextWiz = {
            completedAt: new Date().toISOString(),
            mode: 'enable_auth',
            operatore: val.user.nomeCompleto,
          };
          await atomicWriteText(
            path.join(dataDir, WIZARD_STATE_FILE),
            JSON.stringify(nextWiz, null, 2) + '\n'
          );

          queueAudit({
            utente: val.user.nomeCompleto,
            azione: 'WIZARD_ATTIVAZIONE_AUTENTICAZIONE',
            operatoreVerificato: true,
            dettagli: { username: val.user.username, ruolo: 'admin' },
          });

          return {
            afterCommit: () => {
              ctx.wizardState = nextWiz;
            },
            respond: () => {
              const sess = authSessions.createSession(
                val.user.id,
                draftConfig.rete?.sessioneDurataOre || 12,
                draftConfig.rete?.sessioneInattivitaMinuti || 30
              );
              res.writeHead(201, {
                'Content-Type': 'application/json; charset=utf-8',
                'Set-Cookie': buildSessionCookie(sess.token, sess.maxAgeSeconds),
                'Cache-Control': 'no-store',
              });
              return res.end(
                JSON.stringify({
                  ok: true,
                  authEnabled: true,
                  user: sanitizeUser(val.user),
                })
              );
            },
          };
        }
      );
    }

    if (mode === 'keep_auth_disabled') {
      if (isAuthEnabled()) {
        return sendJson(res, 409, {
          ok: false,
          error: 'L’autenticazione è già attiva: per modificarla utilizza la configurazione amministratore.',
        });
      }
      const opCheck = requireValidOperatoreForWrite(req, res, payload);
      if (!opCheck.ok) return;

      if (payload.unlockPassword !== undefined && String(payload.unlockPassword).length > 0) {
        if (!ctx.forzaturaUnlockRecord) {
          const unlockVal = validateUnlockPasswordChoice(payload.unlockPassword);
          if (!unlockVal.ok) {
            return sendJson(res, 422, { ok: false, error: unlockVal.error });
          }
          const rec = await saveForzaturaUnlockPassword(payload.unlockPassword, {
            dataDir,
            updatedBy: opCheck.operatore,
          });
          ctx.forzaturaUnlockRecord = rec;
        }
      }

      const nextWiz = {
        completedAt: new Date().toISOString(),
        mode: 'keep_auth_disabled',
        operatore: opCheck.operatore,
      };
      await atomicWriteText(
        path.join(dataDir, WIZARD_STATE_FILE),
        JSON.stringify(nextWiz, null, 2) + '\n'
      );
      ctx.wizardState = nextWiz;

      await recordAuditEvents({
        utente: opCheck.operatore,
        azione: 'SCELTA_AUTH_DISATTIVATA',
        operatoreVerificato: false,
        motivo:
          'Scelta esplicita al wizard di primo avvio di mantenere l’autenticazione utenti disattivata su postazione locale',
        dettagli: {
          ip: clientIp,
          forzaturaConfigured: Boolean(ctx.forzaturaUnlockRecord),
        },
      });

      return sendJson(res, 200, {
        ok: true,
        authEnabled: false,
        firstRunWizardNeeded: false,
        forzaturaConfigured: Boolean(ctx.forzaturaUnlockRecord),
      });
    }

    return sendJson(res, 400, {
      ok: false,
      error: "Modalità wizard non valida (atteso 'enable_auth' oppure 'keep_auth_disabled').",
    });
  }

  if (pathname === '/api/auth/bootstrap' && req.method === 'POST') {
    const clientIp = req.socket?.remoteAddress || '';
    if (!isLoopbackAddress(clientIp)) {
      return sendJson(res, 403, {
        ok: false,
        error:
          'La creazione del primo amministratore è consentita esclusivamente dalla postazione server locale (127.0.0.1).',
      });
    }
    if (ctx.users.length > 0) {
      return sendJson(res, 409, { error: 'Il primo amministratore è già stato configurato.' });
    }
    const payload = await readJsonObject(req);

    return await commitMutation(
      { touchState: false, touchUsers: true },
      async ({ draftUsers, queueAudit, abort }) => {
        if (draftUsers.length > 0) {
          return abort(sendJson(res, 409, { error: 'Il primo amministratore è già stato configurato.' }));
        }
        const val = await validateNewUserPayloadAsync({ ...payload, ruolo: 'admin' }, draftUsers);
        if (!val.ok) return abort(sendJson(res, 422, { error: val.error }));

        draftUsers.push(val.user);
        queueAudit({
          utente: val.user.nomeCompleto,
          azione: 'CREAZIONE_UTENTE_ADMIN',
          operatoreVerificato: true,
          dettagli: { username: val.user.username, ruolo: 'admin' },
        });
        return {
          respond: () => {
            authSessions.destroySession(req);
            const sess = authSessions.createSession(
              val.user.id,
              ctx.appConfig.rete?.sessioneDurataOre || 12,
              ctx.appConfig.rete?.sessioneInattivitaMinuti || 30
            );
            res.writeHead(201, {
              'Content-Type': 'application/json; charset=utf-8',
              'Set-Cookie': buildSessionCookie(sess.token, sess.maxAgeSeconds),
              'Cache-Control': 'no-store',
            });
            return res.end(JSON.stringify({ ok: true, user: sanitizeUser(val.user) }));
          },
        };
      }
    );
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const clientIp = req.socket?.remoteAddress || 'unknown';
    const payload = await readJsonObject(req);
    const uname = String(payload.username ?? '').trim().toLowerCase();
    const pwd = typeof payload.password === 'string' ? payload.password : '';

    const rl = authSessions.checkRateLimit(clientIp, uname);
    if (rl.blocked) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return sendJson(res, 429, {
        error: `Troppi tentativi di accesso errati. Riprova tra ${rl.retryAfterSec} secondi.`,
      });
    }

    const rawUser = ctx.users.find((u) => u.username === uname);
    const pwdValid = await verifyUserPasswordConstantTimeAsync(pwd, rawUser);

    if (!pwdValid || !rawUser || rawUser.attivo === false) {
      authSessions.recordFailedLogin(clientIp, uname);
      const auditSlot = authSessions.consumeFailedLoginAuditSlot(
        clientIp,
        uname,
        loginAuditThrottleMs
      );
      if (auditSlot.shouldWrite) {
        await recordAuditEvents({
          utente: uname.slice(0, 60) || 'sconosciuto',
          azione: 'LOGIN_FALLITO',
          operatoreVerificato: false,
          dettagli: {
            ip: clientIp,
            tentativiAggregati: auditSlot.aggregatedAttempts,
          },
        });
      }
      return sendJson(res, 401, { error: 'Username o password non corretti.' });
    }

    authSessions.clearFailedLogins(clientIp, uname);

    if (needsPasswordRehash(rawUser)) {
      await commitMutation({ touchState: false, touchUsers: true }, async ({ draftUsers }) => {
        const target = draftUsers.find((u) => u.id === rawUser.id);
        if (target) {
          const upgraded = await hashPasswordAsync(pwd);
          target.passwordSalt = upgraded.salt;
          target.passwordHash = upgraded.hash;
          target.hashVersion = upgraded.hashVersion;
          target.scryptParams = upgraded.scryptParams;
        }
      });
    }

    const freshUser = ctx.users.find((u) => u.id === rawUser.id) || rawUser;
    authSessions.destroySession(req);
    const sess = authSessions.createSession(
      freshUser.id,
      ctx.appConfig.rete?.sessioneDurataOre || 12,
      ctx.appConfig.rete?.sessioneInattivitaMinuti || 30
    );
    await recordAuditEvents({
      utente: freshUser.nomeCompleto || freshUser.username,
      azione: 'LOGIN_UTENTE',
      operatoreVerificato: true,
      dettagli: { username: freshUser.username, ruolo: freshUser.ruolo, ip: clientIp },
    });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': buildSessionCookie(sess.token, sess.maxAgeSeconds),
      'Cache-Control': 'no-store',
    });
    return res.end(JSON.stringify({ ok: true, user: sanitizeUser(freshUser) }));
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const authUser = getAuthenticatedUser(req);
    authSessions.destroySession(req);
    if (authUser) {
      await recordAuditEvents({
        utente: authUser.nomeCompleto || authUser.username,
        azione: 'LOGOUT_UTENTE',
        operatoreVerificato: true,
        dettagli: { username: authUser.username },
      });
    }
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': buildSessionCookie('', 0),
      'Cache-Control': 'no-store',
    });
    return res.end(JSON.stringify({ ok: true }));
  }

  if (pathname === '/api/auth/logout-all' && req.method === 'POST') {
    const acc = requireAccess(req, res, 'read', { allowPendingPasswordChange: true });
    if (!acc.ok) return;
    const payload = await readJsonObject(req, { optional: true });
    const authUser = acc.user;
    if (!authUser) {
      return sendJson(res, 200, { ok: true, revokedCount: 0 });
    }
    const requestedUserId =
      payload?.userId && authUser.ruolo === 'admin' ? String(payload.userId) : authUser.id;
    const revokedCount = authSessions.revokeUserSessions(requestedUserId);
    await recordAuditEvents({
      utente: authUser.nomeCompleto || authUser.username,
      azione: 'LOGOUT_GLOBALE_UTENTE',
      operatoreVerificato: true,
      dettagli: {
        targetUserId: requestedUserId,
        revokedSessions: revokedCount,
      },
    });
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    };
    if (requestedUserId === authUser.id) {
      headers['Set-Cookie'] = buildSessionCookie('', 0);
    }
    res.writeHead(200, headers);
    return res.end(JSON.stringify({ ok: true, revokedCount }));
  }

  if (pathname === '/api/auth/change-password' && req.method === 'POST') {
    if (!isAuthEnabled()) {
      return sendJson(res, 409, {
        ok: false,
        error: 'L’autenticazione utenti non è attiva.',
      });
    }
    const acc = requireAccess(req, res, 'read', { allowPendingPasswordChange: true });
    if (!acc.ok || !acc.user) return;
    const payload = await readJsonObject(req);
    const currentPassword = typeof payload.currentPassword === 'string' ? payload.currentPassword : '';
    const newPassword = typeof payload.newPassword === 'string' ? payload.newPassword : '';
    const targetUser = ctx.users.find((u) => u.id === acc.user.id);
    if (!targetUser) {
      return sendJson(res, 404, { ok: false, error: 'Utente non trovato.' });
    }
    if (!(await verifyUserPasswordConstantTimeAsync(currentPassword, targetUser))) {
      await recordAuditEvents({
        utente: targetUser.nomeCompleto || targetUser.username,
        azione: 'CAMBIO_PASSWORD_FALLITO',
        operatoreVerificato: true,
        motivo: 'Password attuale non corretta',
        dettagli: { username: targetUser.username },
      });
      return sendJson(res, 403, {
        ok: false,
        code: 'PASSWORD_ATTUALE_ERRATA',
        error: 'La password attuale inserita non è corretta.',
      });
    }
    if (newPassword === currentPassword) {
      return sendJson(res, 422, {
        ok: false,
        error: 'La nuova password deve essere diversa dalla password attuale.',
      });
    }
    const pol = validatePasswordPolicy(newPassword, {
      username: targetUser.username,
      nomeCompleto: targetUser.nomeCompleto,
    });
    if (!pol.ok) {
      return sendJson(res, 422, { ok: false, error: pol.error });
    }

    return await commitMutation(
      { touchState: false, touchUsers: true },
      async ({ draftUsers, queueAudit, abort }) => {
        const u = draftUsers.find((x) => x.id === targetUser.id);
        if (!u) return abort(sendJson(res, 404, { ok: false, error: 'Utente non trovato.' }));
        const hashed = await hashPasswordAsync(newPassword);
        u.passwordSalt = hashed.salt;
        u.passwordHash = hashed.hash;
        u.hashVersion = hashed.hashVersion;
        u.scryptParams = hashed.scryptParams;
        u.mustChangePassword = false;

        queueAudit({
          utente: u.nomeCompleto || u.username,
          azione: 'CAMBIO_PASSWORD_UTENTE',
          operatoreVerificato: true,
          dettagli: { username: u.username },
        });

        return {
          afterCommit: () => {
            authSessions.revokeUserSessions(u.id);
          },
          respond: () => {
            const sess = authSessions.createSession(
              u.id,
              ctx.appConfig.rete?.sessioneDurataOre || 12,
              ctx.appConfig.rete?.sessioneInattivitaMinuti || 30
            );
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Set-Cookie': buildSessionCookie(sess.token, sess.maxAgeSeconds),
              'Cache-Control': 'no-store',
            });
            return res.end(JSON.stringify({ ok: true, user: sanitizeUser(u) }));
          },
        };
      }
    );
  }

  if (pathname === '/api/auth/api-tokens') {
    if (!requireAccess(req, res, 'admin').ok) return;
    if (req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        tokens: ctx.apiTokens.map(sanitizeApiTokenMeta),
      });
    }
    if (req.method === 'POST') {
      const payload = await readJsonObject(req);
      const reauth = await authorizeForzaturaOperation({
        req,
        res,
        payload,
        requireMotivo: false,
        scopeKey: 'api-tokens:create',
      });
      if (!reauth.ok) return;
      reauth.consumeDualApproval();

      const owner = getAuthenticatedUser(req);
      if (!owner) {
        return sendJson(res, 401, { ok: false, error: 'Autenticazione richiesta.' });
      }
      const { rawToken, record } = createExplicitApiToken({
        user: owner,
        label: payload.label || 'Integrazione API',
        expiresInDays: payload.expiresInDays || 90,
        nowMs: authClockFn(),
      });
      await withStoreLock(dataDir, async () => {
        const nextList = [...ctx.apiTokens, record];
        await saveApiTokens(nextList, dataDir);
        ctx.apiTokens = nextList;
      });
      await recordAuditEvents({
        utente: owner.nomeCompleto || owner.username,
        azione: 'CREAZIONE_API_TOKEN',
        operatoreVerificato: true,
        dettagli: sanitizeApiTokenMeta(record),
      });
      return sendJson(res, 201, {
        ok: true,
        apiToken: rawToken,
        tokenMeta: sanitizeApiTokenMeta(record),
      });
    }
  }

  const apiTokenDelMatch = /^\/api\/auth\/api-tokens\/([^/]+)$/.exec(pathname);
  if (apiTokenDelMatch && req.method === 'DELETE') {
    const acc = requireAccess(req, res, 'admin');
    if (!acc.ok) return;
    const tokId = apiTokenDelMatch[1];
    let revokedMeta = null;
    await withStoreLock(dataDir, async () => {
      const idx = ctx.apiTokens.findIndex((t) => t.id === tokId && !t.revokedAt);
      if (idx === -1) return;
      const nextList = structuredClone(ctx.apiTokens);
      nextList[idx].revokedAt = new Date(authClockFn()).toISOString();
      await saveApiTokens(nextList, dataDir);
      ctx.apiTokens = nextList;
      revokedMeta = sanitizeApiTokenMeta(nextList[idx]);
    });
    if (!revokedMeta) {
      return sendJson(res, 404, { ok: false, error: 'Token API non trovato o già revocato.' });
    }
    await recordAuditEvents({
      utente: acc.user?.nomeCompleto || acc.user?.username || 'Amministratore',
      azione: 'REVOCA_API_TOKEN',
      operatoreVerificato: Boolean(acc.user),
      dettagli: revokedMeta,
    });
    return sendJson(res, 200, { ok: true, tokenMeta: revokedMeta });
  }

  return ROUTE_NOT_MATCHED;
}

/**
 * Rotte protette per credenziali di forzatura, doppio consenso e gestione utenti/ruoli (`/api/forzatura/*`, `/api/users*`).
 */
export async function handleProtectedAuthRoutes(req, res, urlObj, pathname, ctx) {
  const {
    dataDir,
    authSessions,
    forzaturaLimiter,
    dualConsensus,
    sendJson,
    readJsonObject,
    isLoopbackAddress,
    isAuthEnabled,
    requireAccess,
    resolveOperatore,
    requireValidOperatoreForWrite,
    authorizeForzaturaOperation,
    findDisallowedObjectKeys,
    sanitizeOperatoreName,
    commitMutation,
    recordAuditEvents,
  } = ctx;

  if (pathname === '/api/forzatura/status' && req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      configured: Boolean(ctx.forzaturaUnlockRecord),
      authEnabled: isAuthEnabled(),
      policy: ctx.appConfig.forzatura || {
        ruoliAutorizzati: ['admin'],
        doppioConsenso: { abilitato: false, minutiValidita: 10 },
      },
    });
  }

  if (pathname === '/api/forzatura/setup' && req.method === 'POST') {
    const clientIp = req.socket?.remoteAddress || '';
    if (isAuthEnabled()) {
      if (!requireAccess(req, res, 'admin').ok) return;
    } else if (!isLoopbackAddress(clientIp)) {
      return sendJson(res, 403, {
        ok: false,
        error:
          'La configurazione iniziale della credenziale di sblocco è consentita esclusivamente dalla postazione locale (127.0.0.1).',
      });
    }
    if (ctx.forzaturaUnlockRecord) {
      return sendJson(res, 409, {
        ok: false,
        code: 'FORZATURA_GIA_CONFIGURATA',
        error:
          'La credenziale di sblocco è già configurata. Usa la procedura di modifica fornendo la credenziale attuale.',
      });
    }
    const payload = await readJsonObject(req);
    const operatore = resolveOperatore(req, payload) || 'Amministratore';
    const val = validateUnlockPasswordChoice(payload.password);
    if (!val.ok) {
      return sendJson(res, 422, { ok: false, error: val.error });
    }
    const saved = await withStoreLock(dataDir, async () => {
      const currentOnDisk = loadForzaturaConfigSync(dataDir);
      if (currentOnDisk) return null;
      const rec = await saveForzaturaUnlockPassword(payload.password, {
        dataDir,
        updatedBy: operatore,
      });
      ctx.forzaturaUnlockRecord = rec;
      return rec;
    });
    if (!saved) {
      return sendJson(res, 409, {
        ok: false,
        code: 'FORZATURA_GIA_CONFIGURATA',
        error: 'La credenziale di sblocco è già stata configurata.',
      });
    }
    await recordAuditEvents({
      utente: operatore,
      azione: 'CONFIGURAZIONE_PASSWORD_SBLOCCO',
      motivo: 'Impostazione iniziale della credenziale amministrativa di sblocco forzature',
    });
    return sendJson(res, 201, { ok: true, configured: true });
  }

  if (pathname === '/api/forzatura/change' && req.method === 'POST') {
    if (isAuthEnabled()) {
      if (!requireAccess(req, res, 'admin').ok) return;
    }
    if (!ctx.forzaturaUnlockRecord) {
      return sendJson(res, 404, {
        ok: false,
        code: 'FORZATURA_NON_CONFIGURATA',
        error: 'Nessuna credenziale di sblocco configurata: esegui prima la configurazione iniziale.',
      });
    }
    const payload = await readJsonObject(req);
    const operatore = resolveOperatore(req, payload) || 'Amministratore';
    const clientIp = req.socket?.remoteAddress || 'unknown';
    const rlKeys = [`ip:${clientIp}`, `op:${operatore.toLowerCase()}`];
    const rl = forzaturaLimiter.checkKeys(rlKeys);
    if (rl.blocked) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return sendJson(res, 429, {
        ok: false,
        code: rl.persistent ? 'FORZATURA_BLOCCO_PERSISTENTE' : 'FORZATURA_TROPPI_TENTATIVI',
        error: rl.persistent
          ? 'Modifica bloccata in modo persistente fino al riavvio del server.'
          : `Troppi tentativi errati. Riprova tra ${rl.retryAfterSec} secondi.`,
      });
    }
    if (!(await verifyUnlockRecordConstantTimeAsync(payload.currentPassword, ctx.forzaturaUnlockRecord))) {
      forzaturaLimiter.recordFailure(rlKeys);
      await recordAuditEvents({
        utente: operatore,
        azione: 'FORZATURA_PASSWORD_ERRATA',
        motivo: 'Credenziale attuale errata durante tentativo di cambio credenziale di sblocco',
      });
      return sendJson(res, 403, {
        ok: false,
        code: 'PASSWORD_FORZATURA_ERRATA',
        error: 'Credenziale attuale non corretta.',
      });
    }
    forzaturaLimiter.recordSuccess(rlKeys);
    const val = validateUnlockPasswordChoice(payload.newPassword);
    if (!val.ok) {
      return sendJson(res, 422, { ok: false, error: val.error });
    }
    await withStoreLock(dataDir, async () => {
      ctx.forzaturaUnlockRecord = await saveForzaturaUnlockPassword(payload.newPassword, {
        dataDir,
        updatedBy: operatore,
      });
    });
    await recordAuditEvents({
      utente: operatore,
      azione: 'MODIFICA_PASSWORD_SBLOCCO',
      motivo: 'Aggiornamento esplicito della credenziale amministrativa di sblocco',
    });
    return sendJson(res, 200, { ok: true, configured: true });
  }

  if (pathname === '/api/forzatura/dual-approve' && req.method === 'POST') {
    if (!isAuthEnabled()) {
      return sendJson(res, 400, {
        ok: false,
        error: 'Il doppio consenso richiede la modalità con autenticazione utenti attiva.',
      });
    }
    const access = requireAccess(req, res, 'admin');
    if (!access.ok) return;
    const payload = await readJsonObject(req);
    const approver = access.user;
    const clientIp = req.socket?.remoteAddress || 'unknown';
    const rlKeys = [`ip:${clientIp}`, `user:${approver.username}`];
    const rl = forzaturaLimiter.checkKeys(rlKeys);
    if (rl.blocked) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return sendJson(res, 429, {
        ok: false,
        code: rl.persistent ? 'FORZATURA_BLOCCO_PERSISTENTE' : 'FORZATURA_TROPPI_TENTATIVI',
        error: `Troppi tentativi errati. Riprova tra ${rl.retryAfterSec} secondi.`,
      });
    }
    if (!(await verifyUserPasswordConstantTimeAsync(payload.password, approver))) {
      forzaturaLimiter.recordFailure(rlKeys);
      await recordAuditEvents({
        utente: approver.nomeCompleto || approver.username,
        azione: 'FORZATURA_PASSWORD_ERRATA',
        motivo: 'Password errata durante conferma doppio consenso',
        dettagli: { username: approver.username, ip: clientIp },
      });
      return sendJson(res, 403, {
        ok: false,
        code: 'PASSWORD_FORZATURA_ERRATA',
        error: 'Password amministratore non corretta.',
      });
    }
    forzaturaLimiter.recordSuccess(rlKeys);
    const approvalId = String(payload.approvalId || '').trim();
    const result = dualConsensus.approveRequest({ approvalId, approverUser: approver });
    if (!result.ok) {
      return sendJson(res, result.status, {
        ok: false,
        code: result.code,
        error: result.error,
      });
    }
    await recordAuditEvents({
      utente: approver.nomeCompleto || approver.username,
      azione: 'FORZATURA_DOPPIO_CONSENSO_APPROVATO',
      motivo: result.record.motivo,
      dettagli: {
        approvalId,
        requestedBy: result.record.requestedByUsername,
        approvedBy: approver.username,
        scopeKey: result.record.scopeKey,
      },
    });
    return sendJson(res, 200, {
      ok: true,
      approvalId,
      approvedBy: sanitizeUser(approver),
    });
  }

  if (pathname === '/api/forzatura/verify' && req.method === 'POST') {
    const payload = await readJsonObject(req, { optional: true });
    const neededPerm =
      payload.registro === 'csm'
        ? 'write_csm'
        : payload.registro === 'cdm'
          ? 'write_cdm'
          : 'write_any';
    if (!requireAccess(req, res, neededPerm).ok) return;
    const hasMotivo = payload.motivo !== undefined && String(payload.motivo).trim() !== '';
    const authRes = await authorizeForzaturaOperation({
      req,
      res,
      payload,
      rawMotivo: payload.motivo,
      requireMotivo: hasMotivo,
      scopeKey: `verify:${payload.registro || 'any'}:${payload.idRiga || 'any'}`,
      registro: payload.registro || null,
      idRiga: payload.idRiga || null,
    });
    if (!authRes.ok) return;
    return sendJson(res, 200, {
      ok: true,
      dualConsensusRequired: Boolean(
        isAuthEnabled() && ctx.appConfig.forzatura?.doppioConsenso?.abilitato
      ),
    });
  }

  if (pathname === '/api/users') {
    if (!requireAccess(req, res, 'admin').ok) return;
    if (req.method === 'GET') {
      if (!isAuthEnabled()) {
        const usrGetAuth = await authorizeForzaturaOperation({
          req,
          res,
          payload: {},
          requireMotivo: false,
          allowPayloadPasswordField: false,
          scopeKey: 'users:get',
        });
        if (!usrGetAuth.ok) return;
        usrGetAuth.consumeDualApproval();
      }
      return sendJson(res, 200, { ok: true, users: ctx.users.map(sanitizeUser) });
    }
    if (req.method === 'POST') {
      const payload = await readJsonObject(req);
      if (!isAuthEnabled()) {
        const usrPostAuth = await authorizeForzaturaOperation({
          req,
          res,
          payload,
          requireMotivo: false,
          allowPayloadPasswordField: false,
          scopeKey: 'users:post',
        });
        if (!usrPostAuth.ok) return;
        usrPostAuth.consumeDualApproval();
      }
      const badUserKeys = findDisallowedObjectKeys(payload, USER_POST_ALLOWED_KEYS);
      if (badUserKeys.length > 0) {
        return sendJson(res, 422, {
          ok: false,
          code: 'CAMPO_NON_AMMESSO',
          disallowedFields: badUserKeys,
          error: `Campi non ammessi nella creazione utente: ${badUserKeys.join(', ')}.`,
        });
      }
      const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
      if (!opCheck.ok) return;
      const operatore = opCheck.operatore;

      return await commitMutation(
        { touchState: false, touchUsers: true },
        async ({ draftUsers, queueAudit, abort }) => {
          const val = await validateNewUserPayloadAsync(payload, draftUsers);
          if (!val.ok) return abort(sendJson(res, 422, { ok: false, error: val.error }));
          draftUsers.push(val.user);
          queueAudit({
            utente: operatore,
            azione: 'CREAZIONE_UTENTE',
            dettagli: sanitizeUser(val.user),
          });
          return {
            respond: ({ users: committedUsers }) =>
              sendJson(res, 201, {
                ok: true,
                user: sanitizeUser(val.user),
                users: committedUsers.map(sanitizeUser),
              }),
          };
        }
      );
    }
  }

  const userItemMatch = /^\/api\/users\/([^/]+)$/.exec(pathname);
  if (userItemMatch && req.method === 'PATCH') {
    if (!requireAccess(req, res, 'admin').ok) return;
    const targetId = userItemMatch[1];
    const patch = await readJsonObject(req);
    if (!isAuthEnabled()) {
      const usrPatchAuth = await authorizeForzaturaOperation({
        req,
        res,
        payload: patch,
        requireMotivo: false,
        allowPayloadPasswordField: false,
        scopeKey: `users:patch:${targetId}`,
      });
      if (!usrPatchAuth.ok) return;
      usrPatchAuth.consumeDualApproval();
    }
    const badPatchKeys = findDisallowedObjectKeys(patch, USER_PATCH_ALLOWED_KEYS);
    if (badPatchKeys.length > 0) {
      return sendJson(res, 422, {
        ok: false,
        code: 'CAMPO_NON_AMMESSO',
        disallowedFields: badPatchKeys,
        error: `Campi di sistema o non ammessi nella modifica utente: ${badPatchKeys.join(', ')}.`,
      });
    }
    if (patch.ruolo !== undefined && !VALID_ROLES.includes(patch.ruolo)) {
      return sendJson(res, 422, {
        ok: false,
        code: 'RUOLO_NON_VALIDO',
        error: `Ruolo utente non valido: "${String(patch.ruolo)}".`,
      });
    }
    const opCheck = requireValidOperatoreForWrite(req, res, patch, urlObj);
    if (!opCheck.ok) return;
    const operatore = opCheck.operatore;

    return await commitMutation(
      { touchState: false, touchUsers: true },
      async ({ draftUsers, queueAudit, abort }) => {
        const u = draftUsers.find((x) => x.id === targetId);
        if (!u) return abort(sendJson(res, 404, { error: 'Utente non trovato.' }));

        const nextRole = patch.ruolo !== undefined ? patch.ruolo : u.ruolo;
        const nextActive = patch.attivo !== undefined ? Boolean(patch.attivo) : u.attivo !== false;
        const remainingAdmins = draftUsers.filter(
          (x) =>
            x.id !== targetId &&
            x.ruolo === 'admin' &&
            x.attivo !== false
        ).length;

        if ((nextRole !== 'admin' || !nextActive) && u.ruolo === 'admin' && remainingAdmins === 0) {
          return abort(
            sendJson(res, 409, {
              error: 'Impossibile disattivare o declassare l’unico utente Amministratore attivo.',
            })
          );
        }

        let shouldRevokeSessions = false;
        if (patch.nomeCompleto !== undefined) {
          const cleanFullName = sanitizeOperatoreName(patch.nomeCompleto);
          u.nomeCompleto = cleanFullName || u.username;
        }
        if (patch.ruolo !== undefined && ROLE_LABELS_IT[patch.ruolo]) {
          u.ruolo = patch.ruolo;
        }
        if (patch.attivo !== undefined) {
          u.attivo = Boolean(patch.attivo);
          if (!u.attivo) shouldRevokeSessions = true;
        }
        if (patch.newPassword !== undefined && String(patch.newPassword).length > 0) {
          const pwdPol = validatePasswordPolicy(patch.newPassword, {
            username: u.username,
            nomeCompleto: u.nomeCompleto,
          });
          if (!pwdPol.ok) {
            return abort(sendJson(res, 422, { error: pwdPol.error }));
          }
          const { salt, hash, hashVersion, scryptParams } = await hashPasswordAsync(patch.newPassword);
          u.passwordSalt = salt;
          u.passwordHash = hash;
          u.hashVersion = hashVersion;
          u.scryptParams = scryptParams;
          u.mustChangePassword = true;
          shouldRevokeSessions = true;
        }

        const sanitized = sanitizeUser(u);
        queueAudit({
          utente: operatore,
          azione: 'MODIFICA_UTENTE',
          dettagli: sanitized,
        });
        return {
          afterCommit: () => {
            if (shouldRevokeSessions) authSessions.revokeUserSessions(u.id);
          },
          respond: ({ users: committedUsers }) =>
            sendJson(res, 200, {
              ok: true,
              user: sanitized,
              users: committedUsers.map(sanitizeUser),
            }),
        };
      }
    );
  }

  return ROUTE_NOT_MATCHED;
}
