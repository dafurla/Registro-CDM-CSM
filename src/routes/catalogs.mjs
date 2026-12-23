import crypto from 'node:crypto';
import { syncCatalogsAndFlatArrays, formatDestinatarioDisplay } from '../store.mjs';
import { ROUTE_NOT_MATCHED } from './auth.mjs';

function isCatalogItemUsed(catalogType, item, state) {
  const allCdm = state.cdmRows || [];
  const allCsm = state.csmRows || [];
  if (catalogType === 'specie') {
    const target = String(item.nome || '').trim().toLowerCase();
    return (
      allCdm.some((r) => String(r.specie || '').trim().toLowerCase() === target) ||
      allCsm.some((r) => String(r.specie || '').trim().toLowerCase() === target)
    );
  }
  if (catalogType === 'destinatari') {
    const full = formatDestinatarioDisplay(item).toLowerCase();
    const short = String(item.nome || '').trim().toLowerCase();
    const usedInCsm = allCsm.some((r) => {
      const d = String(r.destinatario || '').trim().toLowerCase();
      return d && (d === full || d === short);
    });
    if (usedInCsm) return true;
    return allCdm.some((r) =>
      (Array.isArray(r.venditeDirette) ? r.venditeDirette : []).some((v) => {
        const d = String(v?.destinatario || '').trim().toLowerCase();
        return d && (d === full || d === short);
      })
    );
  }
  if (catalogType === 'fornitoriZone') {
    const z = String(item.zona || '').trim().toLowerCase();
    if (!z) return false;
    return allCdm.some(
      (r) =>
        String(r.zonaProduzione || '').trim().toLowerCase() === z ||
        String(r.note || '').toLowerCase().includes(z)
    );
  }
  if (catalogType === 'sigleDdr') {
    const sig = String(item.sigla || '').trim().toLowerCase();
    if (!sig) return false;
    return (
      allCdm.some(
        (r) =>
          String(r.ddrIngressoSigla || '').trim().toLowerCase() === sig ||
          String(r.ddrUscitaSigla || '').trim().toLowerCase() === sig
      ) ||
      allCsm.some((r) => String(r.ddrIngressoSigla || '').trim().toLowerCase() === sig)
    );
  }
  return false;
}

/**
 * Rotte per le anagrafiche di dominio (`/api/catalogs/*`: specie, destinatari, fornitori/zone, sigle DdR).
 */
export async function handleCatalogsRoutes(req, res, urlObj, pathname, ctx) {
  const {
    sendJson,
    readJsonObject,
    ensureWritableOr409,
    requireAccess,
    requireValidOperatoreForWrite,
    commitMutation,
  } = ctx;

  const catCollectionMatch = /^\/api\/catalogs\/(specie|destinatari|fornitoriZone|sigleDdr)$/.exec(pathname);
  if (catCollectionMatch && req.method === 'POST') {
    if (!ensureWritableOr409(res)) return;
    if (!requireAccess(req, res, 'admin').ok) return;
    const catType = catCollectionMatch[1];
    const payload = await readJsonObject(req);
    const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
    if (!opCheck.ok) return;
    const operatore = opCheck.operatore;

    return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
      if (!draftState.catalogs || !Array.isArray(draftState.catalogs[catType])) {
        syncCatalogsAndFlatArrays(draftState);
      }
      const list = draftState.catalogs[catType];
      let newItem = null;

      if (catType === 'specie') {
        const nome = String(payload.nome || '').trim();
        if (!nome) return abort(sendJson(res, 400, { error: 'Inserisci il nome della specie.' }));
        const existing = list.find((x) => x.nome.toLowerCase() === nome.toLowerCase());
        if (existing) {
          existing.attivo = true;
          newItem = existing;
        } else {
          newItem = { id: crypto.randomUUID(), nome, attivo: true };
          list.push(newItem);
        }
      } else if (catType === 'destinatari') {
        const nome = String(payload.nome || '').trim();
        const indirizzo = String(payload.indirizzo || '').trim();
        if (!nome) return abort(sendJson(res, 400, { error: 'Inserisci la ragione sociale o nome destinatario.' }));
        const existing = list.find(
          (x) =>
            x.nome.toLowerCase() === nome.toLowerCase() &&
            String(x.indirizzo || '').toLowerCase() === indirizzo.toLowerCase()
        );
        if (existing) {
          existing.attivo = true;
          newItem = existing;
        } else {
          newItem = { id: crypto.randomUUID(), nome, indirizzo, attivo: true };
          list.push(newItem);
        }
      } else if (catType === 'fornitoriZone') {
        const fornitore = String(payload.fornitore || '').trim();
        const zona = String(payload.zona || '').trim();
        const classePredefinita = String(payload.classePredefinita || '').trim().toUpperCase();
        if (!zona) return abort(sendJson(res, 400, { error: 'Inserisci la zona di produzione.' }));
        newItem = { id: crypto.randomUUID(), fornitore, zona, classePredefinita, attivo: true };
        list.push(newItem);
      } else if (catType === 'sigleDdr') {
        const sigla = String(payload.sigla || '').trim().toUpperCase();
        const descrizione = String(payload.descrizione || '').trim();
        if (!sigla) return abort(sendJson(res, 400, { error: 'Inserisci la sigla DdR.' }));
        const existing = list.find((x) => x.sigla.toLowerCase() === sigla.toLowerCase());
        if (existing) {
          existing.attivo = true;
          if (descrizione) existing.descrizione = descrizione;
          newItem = existing;
        } else {
          newItem = { id: crypto.randomUUID(), sigla, descrizione, attivo: true };
          list.push(newItem);
        }
      }

      syncCatalogsAndFlatArrays(draftState);
      queueAudit({
        utente: operatore,
        azione: 'AGGIUNTA_ANAGRAFICA',
        dettagli: { catalogo: catType, voce: structuredClone(newItem) },
      });
      return {
        respond: ({ state: committedState }) =>
          sendJson(res, 201, { ok: true, item: newItem, state: committedState }),
      };
    });
  }

  const catItemMatch = /^\/api\/catalogs\/(specie|destinatari|fornitoriZone|sigleDdr)\/([^/]+)$/.exec(pathname);
  if (catItemMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
    if (!ensureWritableOr409(res)) return;
    if (!requireAccess(req, res, 'admin').ok) return;
    const [, catType, itemId] = catItemMatch;
    const patch = req.method === 'PATCH' ? await readJsonObject(req) : null;
    const opCheck = requireValidOperatoreForWrite(req, res, patch || {}, urlObj);
    if (!opCheck.ok) return;
    const operatore = opCheck.operatore;

    return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
      if (!draftState.catalogs || !Array.isArray(draftState.catalogs[catType])) {
        syncCatalogsAndFlatArrays(draftState);
      }
      const list = draftState.catalogs[catType];
      const idx = list.findIndex((x) => x.id === itemId);
      if (idx === -1) return abort(sendJson(res, 404, { error: 'Voce anagrafica non trovata.' }));
      const targetItem = list[idx];

      if (req.method === 'DELETE') {
        if (isCatalogItemUsed(catType, targetItem, draftState)) {
          return abort(
            sendJson(res, 409, {
              ok: false,
              used: true,
              error:
                'Questa voce è già utilizzata nelle registrazioni e non può essere eliminata: usa il pulsante "Disattiva".',
            })
          );
        }
        const removedCopy = structuredClone(targetItem);
        list.splice(idx, 1);
        syncCatalogsAndFlatArrays(draftState);
        queueAudit({
          utente: operatore,
          azione: 'RIMOZIONE_ANAGRAFICA',
          dettagli: { catalogo: catType, voce: removedCopy },
        });
        return {
          respond: ({ state: committedState }) => sendJson(res, 200, { ok: true, state: committedState }),
        };
      }

      if (patch.attivo !== undefined) targetItem.attivo = Boolean(patch.attivo);
      if (patch.indirizzo !== undefined && catType === 'destinatari') {
        targetItem.indirizzo = String(patch.indirizzo).trim();
      }
      if (patch.descrizione !== undefined && catType === 'sigleDdr') {
        targetItem.descrizione = String(patch.descrizione).trim();
      }
      syncCatalogsAndFlatArrays(draftState);
      queueAudit({
        utente: operatore,
        azione: 'STATO_ANAGRAFICA',
        dettagli: { catalogo: catType, voce: structuredClone(targetItem) },
      });
      return {
        respond: ({ state: committedState }) =>
          sendJson(res, 200, { ok: true, item: targetItem, state: committedState }),
      };
    });
  }

  return ROUTE_NOT_MATCHED;
}
