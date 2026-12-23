import {
  ensureVolumesAndRowLinks,
  getVolumeById,
  buildVolumesSummary,
  rolloverToNextVolume,
} from '../volumes.mjs';
import { ROUTE_NOT_MATCHED } from './auth.mjs';

/**
 * Rotte di gestione volumi multipli dei registri (`/api/volumes*`).
 */
export async function handleVolumesRoutes(req, res, urlObj, pathname, ctx) {
  const {
    sendJson,
    readJsonObject,
    ensureWritableOr409,
    requireAccess,
    requireValidOperatoreForWrite,
    parseBoundedNumber,
    commitMutation,
  } = ctx;

  if (pathname === '/api/volumes' && req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      volumes: buildVolumesSummary(ctx.state, ctx.appConfig),
    });
  }

  const volRolloverMatch = /^\/api\/volumes\/(cdm|csm)\/rollover$/.exec(pathname);
  if (volRolloverMatch && req.method === 'POST') {
    if (!ensureWritableOr409(res)) return;
    const type = volRolloverMatch[1];
    if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
    const payload = await readJsonObject(req, { optional: true });
    let validatedPages = null;
    if (
      payload.pagineNuovoVolume !== undefined &&
      payload.pagineNuovoVolume !== null &&
      payload.pagineNuovoVolume !== ''
    ) {
      validatedPages = parseBoundedNumber(payload.pagineNuovoVolume, 'pagineNuovoVolume', {
        min: 1,
        max: 2000,
        integer: true,
      });
    }
    if (
      payload.modalitaNumerazione !== undefined &&
      payload.modalitaNumerazione !== null &&
      payload.modalitaNumerazione !== '' &&
      payload.modalitaNumerazione !== 'continua' &&
      payload.modalitaNumerazione !== 'riparti_da_1'
    ) {
      return sendJson(res, 400, {
        ok: false,
        error: "Modalità di numerazione non valida (ammessi 'riparti_da_1' oppure 'continua').",
      });
    }
    const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
    if (!opCheck.ok) return;
    const operatore = opCheck.operatore;

    return await commitMutation(
      { touchState: true, touchConfig: true },
      async ({ draftState, draftConfig, queueAudit }) => {
        ensureVolumesAndRowLinks(draftState, draftConfig);
        const { closedVolume, newVolume } = rolloverToNextVolume(draftState, type, {
          config: draftConfig,
          pagineNuovoVolume: validatedPages,
          modalitaNumerazione: payload.modalitaNumerazione,
          operatore,
          noteChiusura: payload.noteChiusura || '',
        });

        draftConfig.registri[type].numeroRegistro = newVolume.numero;
        if (
          payload.modalitaNumerazione === 'continua' ||
          payload.modalitaNumerazione === 'riparti_da_1'
        ) {
          draftConfig.registri[type].numerazioneNuovoVolume = payload.modalitaNumerazione;
        }

        queueAudit({
          utente: operatore,
          azione: 'CAMBIO_VOLUME',
          registro: type,
          motivo: payload.noteChiusura || `Chiusura volume e apertura Vol. n° ${newVolume.numero}`,
          prima: closedVolume,
          dopo: newVolume,
        });

        return {
          respond: ({ state: committedState, appConfig: committedCfg }) =>
            sendJson(res, 201, {
              ok: true,
              closedVolume,
              newVolume,
              volumesSummary: buildVolumesSummary(committedState, committedCfg),
              config: committedCfg,
              state: committedState,
            }),
        };
      }
    );
  }

  const volStatusMatch = /^\/api\/volumes\/([^/]+)$/.exec(pathname);
  if (volStatusMatch && req.method === 'PATCH') {
    if (!ensureWritableOr409(res)) return;
    if (!requireAccess(req, res, 'admin').ok) return;
    const volId = volStatusMatch[1];
    const payload = await readJsonObject(req);
    const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
    if (!opCheck.ok) return;
    const operatore = opCheck.operatore;

    return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
      const vol = getVolumeById(draftState, volId);
      if (!vol) return abort(sendJson(res, 404, { error: 'Volume non trovato.' }));
      const prima = structuredClone(vol);

      if (payload.stato === 'archiviato') {
        if (vol.stato === 'aperto') {
          return abort(
            sendJson(res, 409, {
              error: 'Chiudi prima il volume corrente (aprendo il successivo) prima di archiviarlo.',
            })
          );
        }
        vol.stato = 'archiviato';
      }
      if (payload.note !== undefined) {
        vol.note = String(payload.note).trim();
      }

      queueAudit({
        utente: operatore,
        azione: 'STATO_VOLUME',
        registro: vol.tipo,
        prima,
        dopo: structuredClone(vol),
      });

      return {
        respond: ({ state: committedState, appConfig: committedCfg }) =>
          sendJson(res, 200, {
            ok: true,
            volume: vol,
            volumesSummary: buildVolumesSummary(committedState, committedCfg),
          }),
      };
    });
  }

  return ROUTE_NOT_MATCHED;
}
