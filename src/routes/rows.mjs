import crypto from 'node:crypto';
import {
  computeAuthoritativeSlotLayout,
  REGISTER_GEOMETRY,
} from '../pdfEngine.mjs';
import {
  syncCatalogsAndFlatArrays,
  formatDestinatarioDisplay,
} from '../store.mjs';
import {
  EDITABLE_ROW_FIELDS,
  DEFAULT_PLAUSIBILITY_MAX_KG,
  validateAndNormalizeRow,
  validateVenditaDirettaPayload,
  syncCdmPrintFieldsFromVendite,
  suggestNextPartitaForYear,
  extractRowYear,
} from '../validation.mjs';
import {
  computeQuadratura,
  checkCsmShipmentAgainstGiacenza,
  checkCdmDirectSaleAgainstGiacenza,
  checkCdmRowUpdateAgainstGiacenza,
} from '../quadratura.mjs';
import { formatGramsToIt } from '../numbers.mjs';
import {
  ensureVolumesAndRowLinks,
  getActiveOpenVolume,
  getVolumeById,
  buildVolumesSummary,
  computeVolumeCoverMeta,
} from '../volumes.mjs';
import { ROUTE_NOT_MATCHED } from './auth.mjs';

const ROW_POST_ALLOWED_META_KEYS = {
  cdm: new Set([
    'operatore',
    '_operatore',
    '_autoPartita',
    '_confirmedAmbiguous',
    '_forzaGiacenza',
    '_motivoForzatura',
    '_passwordForzatura',
    '_dualApprovalId',
    '_confermaAccodaStampato',
    '_insertAfterId',
    '_insertAtIndex',
    '_keepExactPosition',
    '_venditaTipoDoc',
    '_venditaNumDoc',
    '_venditaDestinatario',
    '_venditaQuantita',
  ]),
  csm: new Set([
    'operatore',
    '_operatore',
    '_autoPartita',
    '_confirmedAmbiguous',
    '_forzaGiacenza',
    '_motivoForzatura',
    '_passwordForzatura',
    '_dualApprovalId',
    '_confermaAccodaStampato',
    '_insertAfterId',
    '_insertAtIndex',
    '_keepExactPosition',
  ]),
};

const ROW_PUT_ALLOWED_META_KEYS = new Set([
  'operatore',
  '_operatore',
  'expectedVersion',
  '_confirmedAmbiguous',
  '_forzaGiacenza',
  '_motivoForzatura',
  '_passwordForzatura',
  '_motivoForzaturaStampata',
  '_forzaStampata',
  '_dualApprovalId',
  'motivo',
]);

function buildWhitelistedRowInput(type, payload, existing = null) {
  const fields = EDITABLE_ROW_FIELDS[type === 'csm' ? 'csm' : 'cdm'];
  const out = {};
  for (const key of fields) {
    if (payload && Object.prototype.hasOwnProperty.call(payload, key) && payload[key] !== undefined) {
      out[key] = payload[key];
    } else if (existing && Object.prototype.hasOwnProperty.call(existing, key)) {
      out[key] = existing[key];
    }
  }
  if (type === 'cdm' && existing && Array.isArray(existing.venditeDirette)) {
    out.venditeDirette = structuredClone(existing.venditeDirette);
  }
  return out;
}

/**
 * Rotte di gestione righe CDM/CSM, storni, vendite dirette multiple e passaggi `CDM -> CSM`.
 */
export async function handleRowsRoutes(req, res, urlObj, pathname, ctx) {
  const {
    sendJson,
    readJsonObject,
    ensureWritableOr409,
    requireAccess,
    verifyMandatoryRowVersion,
    requireValidOperatoreForWrite,
    hasPrintedRowForzaturaAttempt,
    authorizeForzaturaOperation,
    findDisallowedObjectKeys,
    registerOperatoreInList,
    currentLocalTodayYmd,
    buildQuadraturaMutationSummary,
    commitMutation,
  } = ctx;

  const addMatch = /^\/api\/rows\/(cdm|csm)$/.exec(pathname);
  if (addMatch && req.method === 'GET') {
    const type = addMatch[1];
    const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
    const volumeId = (urlObj.searchParams.get('volumeId') || '').trim();
    const rawOffset = urlObj.searchParams.get('offset');
    const rawLimit = urlObj.searchParams.get('limit');

    let offset = 0;
    if (rawOffset !== null && rawOffset !== '') {
      const parsedOff = Number(rawOffset);
      if (!Number.isInteger(parsedOff) || parsedOff < 0) {
        return sendJson(res, 400, { ok: false, error: 'Parametro offset non valido (atteso intero >= 0).' });
      }
      offset = parsedOff;
    }

    const sourceRows =
      volumeId && volumeId !== 'all'
        ? (ctx.state[listKey] || []).filter((r) => !r.volumeId || r.volumeId === volumeId)
        : ctx.state[listKey] || [];
    const totalRows = sourceRows.length;

    let limit = totalRows;
    if (rawLimit !== null && rawLimit !== '' && rawLimit !== 'all') {
      const parsedLim = Number(rawLimit);
      if (!Number.isInteger(parsedLim) || parsedLim < 1 || parsedLim > 10000) {
        return sendJson(res, 400, {
          ok: false,
          error: 'Parametro limit non valido (atteso intero tra 1 e 10000 oppure "all").',
        });
      }
      limit = parsedLim;
    }

    const rowsSlice = sourceRows.slice(offset, offset + limit);
    return sendJson(res, 200, {
      ok: true,
      type,
      offset,
      limit,
      totalRows,
      hasMore: offset + rowsSlice.length < totalRows,
      rows: rowsSlice,
    });
  }

  if (addMatch && req.method === 'POST') {
    if (!ensureWritableOr409(res)) return;
    const type = addMatch[1];
    if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
    const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
    const payload = await readJsonObject(req);
    const allowedPostKeys = new Set([
      ...EDITABLE_ROW_FIELDS[type],
      ...ROW_POST_ALLOWED_META_KEYS[type],
    ]);
    const badPostKeys = findDisallowedObjectKeys(payload, allowedPostKeys);
    if (badPostKeys.length > 0) {
      return sendJson(res, 422, {
        ok: false,
        code: 'CAMPO_NON_AMMESSO',
        disallowedFields: badPostKeys,
        error: `Campi di sistema o non ammessi nell'inserimento riga ${type.toUpperCase()}: ${badPostKeys.join(', ')}.`,
      });
    }
    const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
    if (!opCheck.ok) return;
    const operatore = opCheck.operatore;

    return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
      ensureVolumesAndRowLinks(draftState, ctx.appConfig);
      const openVol = getActiveOpenVolume(draftState, type);
      if (!openVol) {
        return abort(
          sendJson(res, 409, {
            ok: false,
            code: 'NESSUN_VOLUME_APERTO',
            error: `Nessun volume aperto per il Registro ${type.toUpperCase()}. Apri un nuovo volume prima di registrare.`,
          })
        );
      }

      const volMeta = computeVolumeCoverMeta(openVol, ctx.appConfig.registri?.[type]);
      const volRows = draftState[listKey].filter((r) => !r.volumeId || r.volumeId === openVol.id);
      const slotLayout = computeAuthoritativeSlotLayout(volRows, {
        startPageNumber: volMeta.paginaIniziale,
        rowsPerPage: REGISTER_GEOMETRY[type].rowsPerPage,
      });
      if (volRows.length >= volMeta.maxRows || slotLayout.nextAvailableSlot > volMeta.maxRows) {
        return abort(
          sendJson(res, 409, {
            ok: false,
            code: 'VOLUME_PIENO',
            error: `Il volume corrente (Registro ${type.toUpperCase()} n° ${openVol.numero}, pag. ${volMeta.daPag}–${volMeta.aPag}) è completo (${volMeta.maxRows} righe). Chiudi il volume e apri il successivo.`,
            volume: openVol,
            maxRows: volMeta.maxRows,
          })
        );
      }

      const candidatePayload = buildWhitelistedRowInput(type, payload, null);
      const targetYear = extractRowYear(candidatePayload);
      const rawCode = String(candidatePayload.partita || '').trim();
      const alreadyUsedInYear =
        rawCode &&
        draftState[listKey].some(
          (r) =>
            extractRowYear(r) === targetYear &&
            String(r.partita || '').trim().toLowerCase() === rawCode.toLowerCase()
        );
      if (!rawCode || (payload._autoPartita === true && alreadyUsedInYear)) {
        candidatePayload.partita = suggestNextPartitaForYear(
          type,
          draftState[listKey],
          candidatePayload.data || currentLocalTodayYmd()
        );
      }

      const getPlausibilityThresholdKg = () =>
        ctx.appConfig?.validazione?.sogliaPlausibilitaKg ?? DEFAULT_PLAUSIBILITY_MAX_KG;

      const valRes = validateAndNormalizeRow(type, candidatePayload, draftState[listKey], {
        consentiDateFuture: Boolean(draftState.settings?.general?.consentiDateFuture),
        confirmedAmbiguous: payload._confirmedAmbiguous || {},
        sogliaPlausibilitaKg: getPlausibilityThresholdKg(),
        todayYmd: currentLocalTodayYmd(),
      });

      if (!valRes.ok) {
        return abort(
          sendJson(res, 422, {
            ok: false,
            error: 'Correggi i campi evidenziati prima di salvare.',
            errors: valRes.errors,
            warnings: valRes.warnings,
            ambiguous: valRes.ambiguous,
            cellPreviews: valRes.cellPreviews,
          })
        );
      }

      let pendingGiacenzaAudit = null;
      if (type === 'cdm' && String(payload._venditaNumDoc ?? '').trim()) {
        const saleVal = validateVenditaDirettaPayload(
          {
            tipoDoc: payload._venditaTipoDoc || 'DDT',
            numDoc: payload._venditaNumDoc,
            destinatario: payload._venditaDestinatario || '',
            data: valRes.normalized.data,
            quantita: payload._venditaQuantita || valRes.normalized.quantitaUscita,
            note: '',
          },
          {
            defaultDate: valRes.normalized.data,
            consentiDateFuture: Boolean(draftState.settings?.general?.consentiDateFuture),
            confirmedAmbiguousQuantita: payload._confirmedAmbiguous?._venditaQuantita,
            sogliaPlausibilitaKg: getPlausibilityThresholdKg(),
            todayYmd: currentLocalTodayYmd(),
          }
        );
        if (!saleVal.ok) {
          return abort(
            sendJson(res, 422, {
              ok: false,
              error: Object.values(saleVal.errors)[0] || 'Dati vendita diretta non validi.',
              errors: saleVal.errors,
              ambiguous: saleVal.ambiguous,
            })
          );
        }
        if (saleVal.sale.quantitaGrams > valRes.normalized.quantitaUscitaGrams) {
          if (!payload._forzaGiacenza) {
            return abort(
              sendJson(res, 409, {
                ok: false,
                code: 'GIACENZA_SUPERATA',
                error: `La quantità in vendita diretta (${saleVal.sale.quantita} Kg) supera l'uscita depurata della riga (${valRes.normalized.quantitaUscita} Kg).`,
              })
            );
          }
          const forzAuth = await authorizeForzaturaOperation({
            req,
            res,
            payload,
            rawMotivo: payload._motivoForzatura,
            scopeKey: `giacenza:post:cdm:${valRes.normalized.partita}`,
            registro: 'cdm',
            partita: valRes.normalized.partita,
          });
          if (!forzAuth.ok) return abort();
          forzAuth.consumeDualApproval();
          pendingGiacenzaAudit = {
            utente: operatore,
            azione: 'FORZATURA_GIACENZA',
            registro: 'cdm',
            partita: valRes.normalized.partita,
            motivo: forzAuth.motivo,
            identitaForzatura: forzAuth.identitaForzatura,
            prima: {
              partitaCdm: valRes.normalized.partita,
              uscitaNettaGrams: valRes.normalized.quantitaUscitaGrams,
            },
            dettagli: {
              partitaCdm: valRes.normalized.partita,
              uscitaNettaGrams: valRes.normalized.quantitaUscitaGrams,
              candidateGrams: saleVal.sale.quantitaGrams,
            },
          };
        }
        valRes.normalized.venditeDirette = [
          {
            id: crypto.randomUUID(),
            ...saleVal.sale,
            operatore,
            createdAt: new Date().toISOString(),
          },
        ];
        syncCdmPrintFieldsFromVendite(valRes.normalized);
      }

      if (type === 'csm') {
        const giacCheck = checkCsmShipmentAgainstGiacenza(
          draftState.cdmRows,
          draftState.csmRows,
          valRes.normalized
        );
        if (giacCheck.exceeds) {
          if (!payload._forzaGiacenza) {
            return abort(
              sendJson(res, 409, {
                ok: false,
                code: 'GIACENZA_SUPERATA',
                error: giacCheck.message,
                giacenzaCheck: giacCheck,
              })
            );
          }
          const forzAuth = await authorizeForzaturaOperation({
            req,
            res,
            payload,
            rawMotivo: payload._motivoForzatura,
            scopeKey: `giacenza:post:csm:${valRes.normalized.partitaCdm || valRes.normalized.partita}`,
            registro: 'csm',
            partita: valRes.normalized.partita,
          });
          if (!forzAuth.ok) return abort();
          forzAuth.consumeDualApproval();
          pendingGiacenzaAudit = {
            utente: operatore,
            azione: 'FORZATURA_GIACENZA',
            registro: 'csm',
            partita: valRes.normalized.partita,
            motivo: forzAuth.motivo,
            identitaForzatura: forzAuth.identitaForzatura,
            prima: {
              partitaCdm: giacCheck.partitaCdm,
              disponibilePrimaGrams: giacCheck.disponibilePrimaGrams,
            },
            dettagli: giacCheck,
          };
        }
      }

      const normTargetPartita = String(valRes.normalized.partita || '').trim().toLowerCase();
      const sameLottoIndices = [];
      let lastPrintedIdxInVol = -1;
      draftState[listKey].forEach((r, idx) => {
        if (!r.volumeId || r.volumeId === openVol.id) {
          if (r.stampata === true) {
            lastPrintedIdxInVol = idx;
          }
          if (normTargetPartita && String(r.partita || '').trim().toLowerCase() === normTargetPartita) {
            sameLottoIndices.push(idx);
          }
        }
      });

      let queuedToExistingLotto = false;
      let alreadyPrintedOnOfficial = false;
      let targetInsertIndex = null;
      let isFuoriSequenza = false;

      if (sameLottoIndices.length > 0 && !payload._keepExactPosition) {
        const lastSameLottoIdx = sameLottoIndices[sameLottoIndices.length - 1];
        const anyLottoRowPrinted = sameLottoIndices.some((i) => draftState[listKey][i]?.stampata === true);
        const anySubsequentPrinted = draftState[listKey]
          .slice(lastSameLottoIdx + 1)
          .some((r) => (!r.volumeId || r.volumeId === openVol.id) && r.stampata === true);
        alreadyPrintedOnOfficial = anyLottoRowPrinted || anySubsequentPrinted;

        if (alreadyPrintedOnOfficial && !payload._confermaAccodaStampato) {
          return abort(
            sendJson(res, 409, {
              ok: false,
              code: 'REGISTRO_GIA_STAMPATO',
              partita: valRes.normalized.partita,
              anyLottoRowPrinted,
              anySubsequentPrinted,
              error: `Registro già stampato su registro ufficiale per il Lotto/Partita "${valRes.normalized.partita}". Vuoi stampare comunque e aggiungere la riga?`,
            })
          );
        }
        if (lastPrintedIdxInVol > lastSameLottoIdx) {
          targetInsertIndex = lastPrintedIdxInVol + 1;
          isFuoriSequenza = true;
        } else {
          targetInsertIndex = lastSameLottoIdx + 1;
        }
        queuedToExistingLotto = true;
      }

      registerOperatoreInList(draftState, operatore);
      const nowIso = new Date().toISOString();
      const newRow = {
        id: crypto.randomUUID(),
        ...valRes.normalized,
        volumeId: openVol.id,
        rowVersion: 1,
        stato: 'ATTIVA',
        stampata: false,
        createdAt: nowIso,
        creatoDa: operatore,
      };
      delete newRow._insertAfterId;
      delete newRow._insertAtIndex;
      delete newRow._keepExactPosition;
      delete newRow._confermaAccodaStampato;
      delete newRow._passwordForzatura;
      delete newRow._confirmedAmbiguous;
      delete newRow._venditaTipoDoc;
      delete newRow._venditaNumDoc;
      delete newRow._venditaDestinatario;
      delete newRow._venditaQuantita;
      delete newRow._forzaGiacenza;
      delete newRow._motivoForzatura;
      delete newRow._dualApprovalId;
      delete newRow._autoPartita;
      delete newRow._operatore;
      delete newRow.operatore;
      delete newRow.stampataPagina;
      delete newRow.stampataRigaFoglio;
      delete newRow.stampataAt;
      delete newRow.stampataDa;

      if (payload.rettificaDi) {
        newRow.rettificaDi = String(payload.rettificaDi);
      }

      if (targetInsertIndex !== null) {
        draftState[listKey].splice(targetInsertIndex, 0, newRow);
      } else if (payload._insertAfterId) {
        const idx = draftState[listKey].findIndex((r) => r.id === payload._insertAfterId);
        if (idx !== -1) {
          const safeIdx = Math.max(idx + 1, lastPrintedIdxInVol + 1);
          if (safeIdx > idx + 1) isFuoriSequenza = true;
          draftState[listKey].splice(safeIdx, 0, newRow);
        } else {
          draftState[listKey].push(newRow);
        }
      } else if (Number.isInteger(payload._insertAtIndex)) {
        const desiredIdx = Math.max(0, Math.min(draftState[listKey].length, payload._insertAtIndex));
        const safeIdx = Math.max(desiredIdx, lastPrintedIdxInVol + 1);
        if (safeIdx > desiredIdx) isFuoriSequenza = true;
        draftState[listKey].splice(safeIdx, 0, newRow);
      } else {
        draftState[listKey].push(newRow);
      }

      if (isFuoriSequenza) {
        newRow.fuoriSequenza = true;
        valRes.warnings = {
          ...(valRes.warnings || {}),
          fuoriSequenza: `La riga "${newRow.partita}" è stata accodata dopo l'ultima riga già stampata del volume (fuori sequenza logica) per non sovrascrivere righe già impresse sul foglio prestampato.`,
        };
      }

      if (draftState.catalogs && typeof draftState.catalogs === 'object') {
        if (
          Array.isArray(draftState.catalogs.specie) &&
          newRow.specie &&
          !draftState.catalogs.specie.some((s) => s.nome.toLowerCase() === newRow.specie.toLowerCase())
        ) {
          draftState.catalogs.specie.push({ id: crypto.randomUUID(), nome: newRow.specie, attivo: true });
        }
      }
      const destCandidates = [];
      if (type === 'csm' && newRow.destinatario) destCandidates.push(newRow.destinatario);
      if (type === 'cdm' && Array.isArray(newRow.venditeDirette)) {
        for (const v of newRow.venditeDirette) {
          if (v?.destinatario) destCandidates.push(v.destinatario);
        }
      }
      if (Array.isArray(draftState.catalogs?.destinatari)) {
        for (const dRaw of destCandidates) {
          if (
            dRaw &&
            !draftState.catalogs.destinatari.some(
              (d) => formatDestinatarioDisplay(d).toLowerCase() === dRaw.toLowerCase()
            )
          ) {
            const dashIdx = dRaw.indexOf(' - ');
            draftState.catalogs.destinatari.push({
              id: crypto.randomUUID(),
              nome: dashIdx !== -1 ? dRaw.slice(0, dashIdx).trim() : dRaw,
              indirizzo: dashIdx !== -1 ? dRaw.slice(dashIdx + 3).trim() : '',
              attivo: true,
            });
          }
        }
      }
      if (
        type === 'cdm' &&
        newRow.zonaProduzione &&
        Array.isArray(draftState.catalogs?.fornitoriZone) &&
        !draftState.catalogs.fornitoriZone.some((z) => z.zona.toLowerCase() === newRow.zonaProduzione.toLowerCase())
      ) {
        draftState.catalogs.fornitoriZone.push({
          id: crypto.randomUUID(),
          fornitore: '',
          zona: newRow.zonaProduzione,
          classePredefinita: newRow.classeSanitaria || '',
          attivo: true,
        });
      }
      if (Array.isArray(draftState.catalogs?.sigleDdr)) {
        for (const sigVal of [newRow.ddrIngressoSigla, newRow.ddrUscitaSigla]) {
          const cleanSig = String(sigVal || '').trim().toUpperCase();
          if (cleanSig && !draftState.catalogs.sigleDdr.some((x) => x.sigla.toLowerCase() === cleanSig.toLowerCase())) {
            draftState.catalogs.sigleDdr.push({ id: crypto.randomUUID(), sigla: cleanSig, descrizione: '', attivo: true });
          }
        }
      }
      syncCatalogsAndFlatArrays(draftState);

      if (pendingGiacenzaAudit) {
        queueAudit({
          ...pendingGiacenzaAudit,
          idRiga: newRow.id,
          dopo: structuredClone(newRow),
        });
      }

      queueAudit({
        utente: operatore,
        azione: newRow.rettificaDi ? 'RETTIFICA_RIGA' : 'CREAZIONE_RIGA',
        registro: type,
        idRiga: newRow.id,
        partita: newRow.partita,
        prima: null,
        dopo: structuredClone(newRow),
        dettagli: queuedToExistingLotto
          ? {
              accodataALottoEsistente: true,
              confermaRegistroGiaStampato: Boolean(
                alreadyPrintedOnOfficial && payload._confermaAccodaStampato
              ),
            }
          : undefined,
      });

      return {
        respond: ({ state: committedState, appConfig: committedCfg }) => {
          const rowIndex = committedState[listKey].findIndex((r) => r.id === newRow.id);
          return sendJson(res, 201, {
            ok: true,
            row: newRow,
            rowVersion: newRow.rowVersion,
            rowIndex,
            totalRows: committedState[listKey].length,
            queuedToExistingLotto,
            volumesSummary: buildVolumesSummary(committedState, committedCfg),
            warnings: valRes.warnings,
            cellPreviews: valRes.cellPreviews,
            quadraturaSummary: buildQuadraturaMutationSummary(
              type === 'cdm' ? newRow.partita : newRow.partitaCdm
            ),
          });
        },
      };
    });
  }

  const annullaMatch = /^\/api\/rows\/(cdm|csm)\/([^/]+)\/annulla$/.exec(pathname);
  if (annullaMatch && req.method === 'POST') {
    if (!ensureWritableOr409(res)) return;
    const [, type, id] = annullaMatch;
    if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
    const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
    const payload = await readJsonObject(req);
    const motivo = String(payload.motivo || '').trim();

    return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
      ensureVolumesAndRowLinks(draftState, ctx.appConfig);
      const idx = draftState[listKey].findIndex((r) => r.id === id);
      if (idx === -1) return abort(sendJson(res, 404, { error: 'Riga non trovata' }));
      const existing = draftState[listKey][idx];
      const rowVol = getVolumeById(draftState, existing.volumeId);
      if (rowVol && rowVol.stato !== 'aperto') {
        return abort(
          sendJson(res, 409, {
            code: 'VOLUME_CHIUSO',
            error: `La riga appartiene a un volume ${rowVol.stato} (Registro ${type.toUpperCase()} n° ${rowVol.numero}) ed è di sola lettura.`,
          })
        );
      }
      if (!verifyMandatoryRowVersion(req, res, payload, existing, urlObj)) {
        return abort();
      }
      const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
      if (!opCheck.ok) return abort();
      const operatore = opCheck.operatore;
      if (motivo.length < 3) {
        return abort(
          sendJson(res, 400, {
            error: "Inserisci il motivo obbligatorio dell'annullamento (almeno 3 caratteri).",
          })
        );
      }

      if (existing.stato === 'ANNULLATA') {
        return abort(sendJson(res, 409, { error: 'Questa riga risulta già annullata.' }));
      }

      const prima = structuredClone(existing);
      const nowIso = new Date().toISOString();
      registerOperatoreInList(draftState, operatore);

      existing.stato = 'ANNULLATA';
      existing.annullataAt = nowIso;
      existing.annullataDa = operatore;
      existing.annullataMotivo = motivo;
      existing.rowVersion = (existing.rowVersion || 1) + 1;

      let rettificaRow = null;
      if (payload.creaRettifica) {
        if (payload.datiRettifica && typeof payload.datiRettifica === 'object') {
          const badRettKeys = findDisallowedObjectKeys(
            payload.datiRettifica,
            new Set(EDITABLE_ROW_FIELDS[type])
          );
          if (badRettKeys.length > 0) {
            return abort(
              sendJson(res, 422, {
                ok: false,
                code: 'CAMPO_NON_AMMESSO',
                disallowedFields: badRettKeys,
                error: `Campi di sistema non ammessi in datiRettifica: ${badRettKeys.join(', ')}.`,
              })
            );
          }
        }
        const baseRettifica = buildWhitelistedRowInput(type, payload.datiRettifica || {}, prima);
        if (!payload.datiRettifica?.partita) {
          baseRettifica.partita = suggestNextPartitaForYear(type, draftState[listKey], prima.data);
        }

        const valRett = validateAndNormalizeRow(type, baseRettifica, draftState[listKey], {
          consentiDateFuture: true,
          confirmedAmbiguous: payload.datiRettifica?._confirmedAmbiguous || payload._confirmedAmbiguous || {},
          sogliaPlausibilitaKg: ctx.appConfig?.validazione?.sogliaPlausibilitaKg ?? DEFAULT_PLAUSIBILITY_MAX_KG,
        });
        if (!valRett.ok) {
          return abort(
            sendJson(res, 422, {
              ok: false,
              error: 'Dati della riga sostitutiva non validi.',
              errors: valRett.errors,
              ambiguous: valRett.ambiguous,
            })
          );
        }

        const origNote = String(valRett.normalized.note || '').trim();
        const linkTag = `Rettifica part. ${prima.partita}`;
        if (!origNote.includes(linkTag)) {
          valRett.normalized.note = origNote ? `${linkTag} - ${origNote}` : linkTag;
        }

        const openVolForRett = getActiveOpenVolume(draftState, type) || rowVol;
        if (openVolForRett) {
          const rettMeta = computeVolumeCoverMeta(openVolForRett, ctx.appConfig.registri?.[type]);
          const rettVolRows = draftState[listKey].filter((r) => !r.volumeId || r.volumeId === openVolForRett.id);
          const rettSlots = computeAuthoritativeSlotLayout(rettVolRows, {
            startPageNumber: rettMeta.paginaIniziale,
            rowsPerPage: REGISTER_GEOMETRY[type].rowsPerPage,
          });
          if (rettVolRows.length >= rettMeta.maxRows || rettSlots.nextAvailableSlot > rettMeta.maxRows) {
            return abort(
              sendJson(res, 409, {
                ok: false,
                code: 'VOLUME_PIENO',
                error: `Impossibile creare la riga sostitutiva: il volume corrente è completo (${rettMeta.maxRows} righe).`,
              })
            );
          }
        }
        let lastPrintedInRettVol = -1;
        const targetRettVolId = openVolForRett ? openVolForRett.id : existing.volumeId;
        draftState[listKey].forEach((r, rIdx) => {
          if ((!r.volumeId || r.volumeId === targetRettVolId) && r.stampata === true) {
            lastPrintedInRettVol = rIdx;
          }
        });
        const rettInsertIdx = Math.max(idx + 1, lastPrintedInRettVol + 1);
        rettificaRow = {
          id: crypto.randomUUID(),
          ...valRett.normalized,
          volumeId: targetRettVolId,
          rowVersion: 1,
          stato: 'ATTIVA',
          stampata: false,
          ...(rettInsertIdx > idx + 1 ? { fuoriSequenza: true } : {}),
          rettificaDi: existing.id,
          rettificaPartita: prima.partita,
          createdAt: nowIso,
          creatoDa: operatore,
        };
        delete rettificaRow.stampataPagina;
        delete rettificaRow.stampataRigaFoglio;
        delete rettificaRow.stampataAt;
        delete rettificaRow.stampataDa;
        existing.sostituitaDa = rettificaRow.id;
        draftState[listKey].splice(rettInsertIdx, 0, rettificaRow);
      }

      syncCatalogsAndFlatArrays(draftState);
      queueAudit({
        utente: operatore,
        azione: 'ANNULLAMENTO_RIGA',
        registro: type,
        idRiga: existing.id,
        partita: existing.partita,
        motivo,
        prima,
        dopo: structuredClone(existing),
      });

      if (rettificaRow) {
        queueAudit({
          utente: operatore,
          azione: 'RETTIFICA_RIGA',
          registro: type,
          idRiga: rettificaRow.id,
          partita: rettificaRow.partita,
          motivo: `Sostituzione riga annullata ${prima.partita}`,
          prima: { idRigaAnnullata: existing.id, partitaAnnullata: prima.partita },
          dopo: structuredClone(rettificaRow),
        });
      }

      return {
        respond: ({ state: committedState, appConfig: committedCfg }) => {
          const rowIndex = committedState[listKey].findIndex((r) => r.id === existing.id);
          const rettificaIndex = rettificaRow
            ? committedState[listKey].findIndex((r) => r.id === rettificaRow.id)
            : null;
          return sendJson(res, 200, {
            ok: true,
            row: existing,
            rowVersion: existing.rowVersion,
            rowIndex,
            rettificaRow,
            rettificaRowVersion: rettificaRow ? rettificaRow.rowVersion : null,
            rettificaIndex,
            totalRows: committedState[listKey].length,
            volumesSummary: buildVolumesSummary(committedState, committedCfg),
            quadraturaSummary: buildQuadraturaMutationSummary(
              type === 'cdm'
                ? rettificaRow?.partita || existing.partita
                : rettificaRow?.partitaCdm || existing.partitaCdm
            ),
          });
        },
      };
    });
  }

  const rowMatch = /^\/api\/rows\/(cdm|csm)\/([^/]+)$/.exec(pathname);
  if (rowMatch) {
    if (!ensureWritableOr409(res)) return;
    const [, type, id] = rowMatch;
    if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
    const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';

    if (req.method === 'DELETE') {
      const payload = await readJsonObject(req, { optional: true });

      return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
        ensureVolumesAndRowLinks(draftState, ctx.appConfig);
        const idx = draftState[listKey].findIndex((r) => r.id === id);
        if (idx === -1) return abort(sendJson(res, 404, { error: 'Riga non trovata' }));
        const existing = draftState[listKey][idx];

        const rowVol = getVolumeById(draftState, existing.volumeId);
        if (rowVol && rowVol.stato !== 'aperto') {
          return abort(
            sendJson(res, 409, {
              code: 'VOLUME_CHIUSO',
              error: `La riga appartiene a un volume ${rowVol.stato} (Registro ${type.toUpperCase()} n° ${rowVol.numero}) ed è di sola lettura.`,
            })
          );
        }

        if (!verifyMandatoryRowVersion(req, res, payload, existing, urlObj)) {
          return abort();
        }

        let printedDeleteAuth = null;
        if (existing.stampata === true) {
          if (!hasPrintedRowForzaturaAttempt(payload, { includeGenericMotivo: true })) {
            return abort(
              sendJson(res, 409, {
                ok: false,
                code: 'RIGA_STAMPATA_UFFICIALE',
                error:
                  'Riga già stampata su registro ufficiale: non può essere eliminata o sostituita senza opzione "Forzatura".',
              })
            );
          }
          printedDeleteAuth = await authorizeForzaturaOperation({
            req,
            res,
            payload,
            rawMotivo: payload._motivoForzaturaStampata ?? payload.motivo,
            scopeKey: `delete:${type}:${id}`,
            registro: type,
            idRiga: id,
            partita: existing.partita,
          });
          if (!printedDeleteAuth.ok) return abort();
          printedDeleteAuth.consumeDualApproval();
        } else {
          const hasPrintedAfter = draftState[listKey]
            .slice(idx + 1)
            .some((r) => (!r.volumeId || r.volumeId === existing.volumeId) && r.stampata === true);
          if (hasPrintedAfter) {
            return abort(
              sendJson(res, 409, {
                ok: false,
                code: 'ELIMINAZIONE_SPOSTA_RIGHE_STAMPATE',
                suggestStorno: true,
                error:
                  'Impossibile eliminare o sostituire questa riga perché nel volume seguono righe già stampate sul registro ufficiale (lo spostamento altererebbe gli slot fisici). Usa invece "🚫 Storna" per annullare la riga mantenendone la posizione.',
              })
            );
          }
        }

        const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
        if (!opCheck.ok) return abort();
        const operatore = opCheck.operatore;

        const prima = structuredClone(existing);
        const prevRowId = idx > 0 ? draftState[listKey][idx - 1].id : null;
        draftState[listKey].splice(idx, 1);

        registerOperatoreInList(draftState, operatore);
        queueAudit({
          utente: operatore,
          azione: prima.stampata ? 'ELIMINAZIONE_FORZATA_STAMPATA' : 'ELIMINAZIONE_RIGA',
          registro: type,
          idRiga: id,
          partita: prima.partita,
          motivo: printedDeleteAuth
            ? printedDeleteAuth.motivo
            : String(
                payload.motivo ||
                  (payload.perSostituzione
                    ? 'Eliminazione riga per sostituzione'
                    : 'Eliminazione riga')
              ).trim(),
          ...(printedDeleteAuth ? { identitaForzatura: printedDeleteAuth.identitaForzatura } : {}),
          prima,
          dopo: null,
        });

        return {
          respond: ({ state: committedState, appConfig: committedCfg }) =>
            sendJson(res, 200, {
              ok: true,
              deletedRow: prima,
              rowVersion: prima.rowVersion || 1,
              deletedIndex: idx,
              prevRowId,
              totalRows: committedState[listKey].length,
              volumesSummary: buildVolumesSummary(committedState, committedCfg),
              quadraturaSummary: buildQuadraturaMutationSummary(
                type === 'cdm' ? prima.partita : prima.partitaCdm
              ),
            }),
        };
      });
    }

    if (req.method === 'PUT') {
      const payload = await readJsonObject(req);
      const allowedPutKeys = new Set([
        ...EDITABLE_ROW_FIELDS[type],
        ...ROW_PUT_ALLOWED_META_KEYS,
      ]);
      const badPutKeys = findDisallowedObjectKeys(payload, allowedPutKeys);
      if (badPutKeys.length > 0) {
        return sendJson(res, 422, {
          ok: false,
          code: 'CAMPO_NON_AMMESSO',
          disallowedFields: badPutKeys,
          error: `Campi di sistema o non ammessi nella modifica riga ${type.toUpperCase()}: ${badPutKeys.join(', ')}. Le vendite dirette si modificano solo dalle rotte /vendite.`,
        });
      }

      return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
        ensureVolumesAndRowLinks(draftState, ctx.appConfig);
        const idx = draftState[listKey].findIndex((r) => r.id === id);
        if (idx === -1) return abort(sendJson(res, 404, { error: 'Riga non trovata' }));
        const existing = draftState[listKey][idx];

        const rowVol = getVolumeById(draftState, existing.volumeId);
        if (rowVol && rowVol.stato !== 'aperto') {
          return abort(
            sendJson(res, 409, {
              code: 'VOLUME_CHIUSO',
              error: `La riga appartiene a un volume ${rowVol.stato} (Registro ${type.toUpperCase()} n° ${rowVol.numero}) ed è di sola lettura.`,
            })
          );
        }

        if (!verifyMandatoryRowVersion(req, res, payload, existing, urlObj)) {
          return abort();
        }

        if (existing.stato === 'ANNULLATA') {
          return abort(
            sendJson(res, 409, {
              error: 'La riga è annullata e non può più essere modificata.',
            })
          );
        }
        let printedPutAuth = null;
        if (existing.stampata === true) {
          if (!hasPrintedRowForzaturaAttempt(payload)) {
            return abort(
              sendJson(res, 409, {
                ok: false,
                code: 'RIGA_STAMPATA_UFFICIALE',
                error:
                  'La riga è già stata stampata su registro ufficiale e non può più essere modificata. Usa l’opzione "Forzatura" per sbloccarla.',
              })
            );
          }
          printedPutAuth = await authorizeForzaturaOperation({
            req,
            res,
            payload,
            rawMotivo: payload._motivoForzaturaStampata ?? payload.motivo,
            scopeKey: `put:${type}:${id}`,
            registro: type,
            idRiga: id,
            partita: existing.partita,
          });
          if (!printedPutAuth.ok) return abort();
          printedPutAuth.consumeDualApproval();
        }

        const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
        if (!opCheck.ok) return abort();
        const operatore = opCheck.operatore;

        const whitelistedInput = buildWhitelistedRowInput(type, payload, existing);
        const valRes = validateAndNormalizeRow(type, whitelistedInput, draftState[listKey], {
          excludeRowId: id,
          consentiDateFuture: Boolean(draftState.settings?.general?.consentiDateFuture),
          confirmedAmbiguous: payload._confirmedAmbiguous || {},
          sogliaPlausibilitaKg: ctx.appConfig?.validazione?.sogliaPlausibilitaKg ?? DEFAULT_PLAUSIBILITY_MAX_KG,
          todayYmd: currentLocalTodayYmd(),
        });

        if (!valRes.ok) {
          return abort(
            sendJson(res, 422, {
              ok: false,
              error: 'Valori non validi nella riga modificata.',
              errors: valRes.errors,
              warnings: valRes.warnings,
              ambiguous: valRes.ambiguous,
              cellPreviews: valRes.cellPreviews,
            })
          );
        }

        let pendingPutGiacenzaAudit = null;
        if (type === 'cdm') {
          const cdmGiacCheck = checkCdmRowUpdateAgainstGiacenza(
            draftState.cdmRows,
            draftState.csmRows,
            valRes.normalized,
            { excludeCdmRowId: id }
          );
          if (cdmGiacCheck.exceeds) {
            if (!payload._forzaGiacenza) {
              return abort(
                sendJson(res, 409, {
                  ok: false,
                  code: 'GIACENZA_SUPERATA',
                  error: cdmGiacCheck.message,
                  giacenzaCheck: cdmGiacCheck,
                })
              );
            }
            const giacAuth = await authorizeForzaturaOperation({
              req,
              res,
              payload,
              rawMotivo: payload._motivoForzatura,
              scopeKey: `giacenza:put:cdm:${id}`,
              registro: 'cdm',
              idRiga: id,
              partita: valRes.normalized.partita,
            });
            if (!giacAuth.ok) return abort();
            giacAuth.consumeDualApproval();
            pendingPutGiacenzaAudit = {
              utente: operatore,
              azione: 'FORZATURA_GIACENZA',
              registro: 'cdm',
              idRiga: id,
              partita: valRes.normalized.partita,
              motivo: giacAuth.motivo,
              identitaForzatura: giacAuth.identitaForzatura,
              dettagli: cdmGiacCheck,
            };
          }
        }

        if (type === 'csm') {
          const giacCheck = checkCsmShipmentAgainstGiacenza(
            draftState.cdmRows,
            draftState.csmRows,
            valRes.normalized,
            { excludeCsmRowId: id }
          );
          if (giacCheck.exceeds) {
            if (!payload._forzaGiacenza) {
              return abort(
                sendJson(res, 409, {
                  ok: false,
                  code: 'GIACENZA_SUPERATA',
                  error: giacCheck.message,
                  giacenzaCheck: giacCheck,
                })
              );
            }
            const giacAuth = await authorizeForzaturaOperation({
              req,
              res,
              payload,
              rawMotivo: payload._motivoForzatura,
              scopeKey: `giacenza:put:csm:${id}`,
              registro: 'csm',
              idRiga: id,
              partita: valRes.normalized.partita,
            });
            if (!giacAuth.ok) return abort();
            giacAuth.consumeDualApproval();
            pendingPutGiacenzaAudit = {
              utente: operatore,
              azione: 'FORZATURA_GIACENZA',
              registro: 'csm',
              idRiga: id,
              partita: valRes.normalized.partita,
              motivo: giacAuth.motivo,
              identitaForzatura: giacAuth.identitaForzatura,
              dettagli: giacCheck,
            };
          }
        }

        const prima = structuredClone(existing);
        registerOperatoreInList(draftState, operatore);

        const updated = {
          id,
          ...valRes.normalized,
          volumeId: existing.volumeId,
          rowVersion: (existing.rowVersion || 1) + 1,
          stato: existing.stato || 'ATTIVA',
          stampata: Boolean(existing.stampata),
          ...(existing.stampataPagina !== undefined ? { stampataPagina: existing.stampataPagina } : {}),
          ...(existing.stampataRigaFoglio !== undefined ? { stampataRigaFoglio: existing.stampataRigaFoglio } : {}),
          ...(existing.stampataAt !== undefined ? { stampataAt: existing.stampataAt } : {}),
          ...(existing.stampataDa !== undefined ? { stampataDa: existing.stampataDa } : {}),
          ...(existing.fuoriSequenza ? { fuoriSequenza: true } : {}),
          ...(existing.rettificaDi ? { rettificaDi: existing.rettificaDi } : {}),
          ...(existing.rettificaPartita ? { rettificaPartita: existing.rettificaPartita } : {}),
          ...(existing.sostituitaDa ? { sostituitaDa: existing.sostituitaDa } : {}),
          ...(existing.createdAt ? { createdAt: existing.createdAt } : {}),
          ...(existing.creatoDa ? { creatoDa: existing.creatoDa } : {}),
          updatedAt: new Date().toISOString(),
          modificatoDa: operatore,
        };

        draftState[listKey][idx] = updated;
        syncCatalogsAndFlatArrays(draftState);
        if (pendingPutGiacenzaAudit) {
          queueAudit({
            ...pendingPutGiacenzaAudit,
            prima,
            dopo: structuredClone(updated),
          });
        }
        queueAudit({
          utente: operatore,
          azione: prima.stampata ? 'MODIFICA_FORZATA_STAMPATA' : 'MODIFICA_RIGA',
          registro: type,
          idRiga: id,
          partita: updated.partita,
          motivo: printedPutAuth ? printedPutAuth.motivo : undefined,
          ...(printedPutAuth ? { identitaForzatura: printedPutAuth.identitaForzatura } : {}),
          prima,
          dopo: structuredClone(updated),
        });

        return {
          respond: ({ state: committedState }) =>
            sendJson(res, 200, {
              ok: true,
              row: updated,
              rowVersion: updated.rowVersion,
              rowIndex: idx,
              totalRows: committedState[listKey].length,
              warnings: valRes.warnings,
              cellPreviews: valRes.cellPreviews,
              quadraturaSummary: buildQuadraturaMutationSummary(
                type === 'cdm' ? updated.partita : updated.partitaCdm || prima.partitaCdm
              ),
            }),
        };
      });
    }
  }

  const venditeAddMatch = /^\/api\/rows\/cdm\/([^/]+)\/vendite$/.exec(pathname);
  if (venditeAddMatch && req.method === 'POST') {
    if (!ensureWritableOr409(res)) return;
    if (!requireAccess(req, res, 'write_cdm').ok) return;
    const cdmId = venditeAddMatch[1];
    const payload = await readJsonObject(req);
    const allowedSaleKeys = new Set([
      'tipoDoc',
      'numDoc',
      'data',
      'quantita',
      'destinatario',
      'note',
      'operatore',
      '_operatore',
      'expectedVersion',
      '_confirmedAmbiguousQuantita',
      '_forzaGiacenza',
      '_motivoForzatura',
      '_passwordForzatura',
      '_motivoForzaturaStampata',
      '_forzaStampata',
      '_dualApprovalId',
    ]);
    const badSaleKeys = findDisallowedObjectKeys(payload, allowedSaleKeys);
    if (badSaleKeys.length > 0) {
      return sendJson(res, 422, {
        ok: false,
        code: 'CAMPO_NON_AMMESSO',
        disallowedFields: badSaleKeys,
        error: `Campi di sistema o non ammessi nella vendita diretta: ${badSaleKeys.join(', ')}.`,
      });
    }

    return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
      ensureVolumesAndRowLinks(draftState, ctx.appConfig);
      const idx = draftState.cdmRows.findIndex((r) => r.id === cdmId);
      if (idx === -1) return abort(sendJson(res, 404, { error: 'Partita CDM non trovata' }));
      const cdmRow = draftState.cdmRows[idx];

      const rowVol = getVolumeById(draftState, cdmRow.volumeId);
      if (rowVol && rowVol.stato !== 'aperto') {
        return abort(
          sendJson(res, 409, {
            code: 'VOLUME_CHIUSO',
            error: `Impossibile registrare scarichi: la riga appartiene a un volume ${rowVol.stato} di sola lettura.`,
          })
        );
      }
      if (!verifyMandatoryRowVersion(req, res, payload, cdmRow, urlObj)) {
        return abort();
      }
      const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
      if (!opCheck.ok) return abort();
      const operatore = opCheck.operatore;
      if (cdmRow.stato === 'ANNULLATA') {
        return abort(sendJson(res, 409, { error: 'Impossibile registrare vendite su una riga CDM annullata.' }));
      }

      let printedSaleAuth = null;
      if (cdmRow.stampata === true) {
        if (!hasPrintedRowForzaturaAttempt(payload)) {
          return abort(
            sendJson(res, 409, {
              ok: false,
              code: 'RIGA_STAMPATA_UFFICIALE',
              error:
                'La riga CDM risulta già stampata su registro ufficiale: autorizza la Forzatura per aggiornare gli scarichi di vendita diretta.',
            })
          );
        }
        printedSaleAuth = await authorizeForzaturaOperation({
          req,
          res,
          payload,
          rawMotivo: payload._motivoForzaturaStampata ?? payload.motivo,
          scopeKey: `vendite:add:${cdmId}`,
          registro: 'cdm',
          idRiga: cdmId,
          partita: cdmRow.partita,
        });
        if (!printedSaleAuth.ok) return abort();
        printedSaleAuth.consumeDualApproval();
      }

      const saleVal = validateVenditaDirettaPayload(payload, {
        defaultDate: cdmRow.data || currentLocalTodayYmd(),
        consentiDateFuture: Boolean(draftState.settings?.general?.consentiDateFuture),
        confirmedAmbiguousQuantita: payload._confirmedAmbiguousQuantita,
        sogliaPlausibilitaKg: ctx.appConfig?.validazione?.sogliaPlausibilitaKg ?? DEFAULT_PLAUSIBILITY_MAX_KG,
        todayYmd: currentLocalTodayYmd(),
      });
      if (!saleVal.ok) {
        return abort(
          sendJson(res, 422, {
            ok: false,
            error: Object.values(saleVal.errors)[0] || 'Controlla i dati della vendita diretta.',
            errors: saleVal.errors,
            ambiguous: saleVal.ambiguous,
          })
        );
      }

      let pendingSaleGiacenzaAudit = null;
      const giacCheck = checkCdmDirectSaleAgainstGiacenza(
        draftState.cdmRows,
        draftState.csmRows,
        cdmRow.partita,
        saleVal.sale.quantitaGrams
      );
      if (giacCheck.exceeds) {
        if (!payload._forzaGiacenza) {
          return abort(
            sendJson(res, 409, {
              ok: false,
              code: 'GIACENZA_SUPERATA',
              error: giacCheck.message,
              giacenzaCheck: giacCheck,
            })
          );
        }
        const saleGiacAuth = await authorizeForzaturaOperation({
          req,
          res,
          payload,
          rawMotivo: payload._motivoForzatura,
          scopeKey: `giacenza:vendita:${cdmId}`,
          registro: 'cdm',
          idRiga: cdmId,
          partita: cdmRow.partita,
        });
        if (!saleGiacAuth.ok) return abort();
        saleGiacAuth.consumeDualApproval();
        pendingSaleGiacenzaAudit = {
          utente: operatore,
          azione: 'FORZATURA_GIACENZA',
          registro: 'cdm',
          idRiga: cdmRow.id,
          partita: cdmRow.partita,
          motivo: saleGiacAuth.motivo,
          identitaForzatura: saleGiacAuth.identitaForzatura,
          dettagli: giacCheck,
        };
      }

      const prima = structuredClone(cdmRow);
      if (!Array.isArray(cdmRow.venditeDirette)) cdmRow.venditeDirette = [];
      const newSale = {
        id: crypto.randomUUID(),
        ...saleVal.sale,
        operatore,
        createdAt: new Date().toISOString(),
      };
      cdmRow.venditeDirette.push(newSale);
      syncCdmPrintFieldsFromVendite(cdmRow);
      cdmRow.rowVersion = (cdmRow.rowVersion || 1) + 1;
      cdmRow.updatedAt = new Date().toISOString();
      cdmRow.modificatoDa = operatore;

      registerOperatoreInList(draftState, operatore);
      if (!draftState.catalogs || !Array.isArray(draftState.catalogs.destinatari)) {
        syncCatalogsAndFlatArrays(draftState);
      }
      if (
        newSale.destinatario &&
        !draftState.catalogs.destinatari.some(
          (d) => formatDestinatarioDisplay(d).toLowerCase() === newSale.destinatario.toLowerCase()
        )
      ) {
        const dashIdx = newSale.destinatario.indexOf(' - ');
        draftState.catalogs.destinatari.push({
          id: crypto.randomUUID(),
          nome: dashIdx !== -1 ? newSale.destinatario.slice(0, dashIdx).trim() : newSale.destinatario,
          indirizzo: dashIdx !== -1 ? newSale.destinatario.slice(dashIdx + 3).trim() : '',
          attivo: true,
        });
        syncCatalogsAndFlatArrays(draftState);
      }

      if (pendingSaleGiacenzaAudit) {
        queueAudit({
          ...pendingSaleGiacenzaAudit,
          prima,
          dopo: structuredClone(cdmRow),
        });
      }
      queueAudit({
        utente: operatore,
        azione: prima.stampata ? 'MODIFICA_FORZATA_STAMPATA' : 'VENDITA_DIRETTA_CDM',
        registro: 'cdm',
        idRiga: cdmRow.id,
        partita: cdmRow.partita,
        motivo: printedSaleAuth
          ? `${printedSaleAuth.motivo} — ${newSale.tipoDoc === 'FATTURA' ? 'Fattura' : 'DdT'} n° ${newSale.numDoc} (${newSale.quantita} Kg)`
          : `${newSale.tipoDoc === 'FATTURA' ? 'Fattura' : 'DdT'} n° ${newSale.numDoc} (${newSale.quantita} Kg)${newSale.destinatario ? ' -> ' + newSale.destinatario : ''}`,
        ...(printedSaleAuth ? { identitaForzatura: printedSaleAuth.identitaForzatura } : {}),
        prima,
        dopo: structuredClone(cdmRow),
      });

      return {
        respond: ({ state: committedState }) =>
          sendJson(res, 201, {
            ok: true,
            sale: newSale,
            row: cdmRow,
            rowVersion: cdmRow.rowVersion,
            rowIndex: committedState.cdmRows.findIndex((r) => r.id === cdmRow.id),
            totalRows: committedState.cdmRows.length,
            quadraturaSummary: buildQuadraturaMutationSummary(cdmRow.partita),
          }),
      };
    });
  }

  const venditeDelMatch = /^\/api\/rows\/cdm\/([^/]+)\/vendite\/([^/]+)$/.exec(pathname);
  if (venditeDelMatch && req.method === 'DELETE') {
    if (!ensureWritableOr409(res)) return;
    if (!requireAccess(req, res, 'write_cdm').ok) return;
    const [, cdmId, saleId] = venditeDelMatch;
    const payload = await readJsonObject(req, { optional: true });

    return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
      ensureVolumesAndRowLinks(draftState, ctx.appConfig);
      const cdmRow = draftState.cdmRows.find((r) => r.id === cdmId);
      if (!cdmRow) return abort(sendJson(res, 404, { error: 'Partita CDM non trovata' }));

      const rowVol = getVolumeById(draftState, cdmRow.volumeId);
      if (rowVol && rowVol.stato !== 'aperto') {
        return abort(
          sendJson(res, 409, {
            code: 'VOLUME_CHIUSO',
            error: `Impossibile rimuovere scarichi: il volume è ${rowVol.stato}.`,
          })
        );
      }
      if (!verifyMandatoryRowVersion(req, res, payload, cdmRow, urlObj)) {
        return abort();
      }
      const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
      if (!opCheck.ok) return abort();
      const operatore = opCheck.operatore;

      let printedDelSaleAuth = null;
      if (cdmRow.stampata === true) {
        if (!hasPrintedRowForzaturaAttempt(payload, { includeGenericMotivo: true })) {
          return abort(
            sendJson(res, 409, {
              ok: false,
              code: 'RIGA_STAMPATA_UFFICIALE',
              error:
                'La riga CDM risulta già stampata su registro ufficiale: autorizza la Forzatura per rimuovere uno scarico.',
            })
          );
        }
        printedDelSaleAuth = await authorizeForzaturaOperation({
          req,
          res,
          payload,
          rawMotivo: payload._motivoForzaturaStampata ?? payload.motivo,
          scopeKey: `vendite:del:${cdmId}:${saleId}`,
          registro: 'cdm',
          idRiga: cdmId,
          partita: cdmRow.partita,
        });
        if (!printedDelSaleAuth.ok) return abort();
        printedDelSaleAuth.consumeDualApproval();
      }

      if (!Array.isArray(cdmRow.venditeDirette)) cdmRow.venditeDirette = [];
      const sIdx = cdmRow.venditeDirette.findIndex((v) => v.id === saleId);
      if (sIdx === -1) return abort(sendJson(res, 404, { error: 'Scarico vendita diretta non trovato' }));

      const prima = structuredClone(cdmRow);
      const [removedSale] = cdmRow.venditeDirette.splice(sIdx, 1);
      syncCdmPrintFieldsFromVendite(cdmRow);
      cdmRow.rowVersion = (cdmRow.rowVersion || 1) + 1;
      cdmRow.updatedAt = new Date().toISOString();
      cdmRow.modificatoDa = operatore;

      queueAudit({
        utente: operatore,
        azione: prima.stampata ? 'MODIFICA_FORZATA_STAMPATA' : 'RIMOZIONE_VENDITA_DIRETTA_CDM',
        registro: 'cdm',
        idRiga: cdmRow.id,
        partita: cdmRow.partita,
        motivo: printedDelSaleAuth
          ? `${printedDelSaleAuth.motivo} — Rimosso scarico ${removedSale.tipoDoc} ${removedSale.numDoc} (${removedSale.quantita} Kg)`
          : `Rimosso scarico ${removedSale.tipoDoc} ${removedSale.numDoc} (${removedSale.quantita} Kg)`,
        ...(printedDelSaleAuth ? { identitaForzatura: printedDelSaleAuth.identitaForzatura } : {}),
        prima,
        dopo: structuredClone(cdmRow),
      });

      return {
        respond: ({ state: committedState }) =>
          sendJson(res, 200, {
            ok: true,
            removedSale,
            row: cdmRow,
            rowVersion: cdmRow.rowVersion,
            rowIndex: committedState.cdmRows.findIndex((r) => r.id === cdmRow.id),
            totalRows: committedState.cdmRows.length,
            quadraturaSummary: buildQuadraturaMutationSummary(cdmRow.partita),
          }),
      };
    });
  }

  const transferMatch = /^\/api\/transfer-to-csm\/([^/]+)$/.exec(pathname);
  if (transferMatch && req.method === 'POST') {
    if (!ensureWritableOr409(res)) return;
    if (!requireAccess(req, res, 'write_csm').ok) return;
    const cdmId = transferMatch[1];
    const payload = await readJsonObject(req, { optional: true });

    return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
      ensureVolumesAndRowLinks(draftState, ctx.appConfig);
      const openCsmVol = getActiveOpenVolume(draftState, 'csm');
      if (!openCsmVol) {
        return abort(
          sendJson(res, 409, {
            code: 'NESSUN_VOLUME_APERTO',
            error: 'Nessun volume aperto per il Registro CSM. Apri un nuovo volume CSM prima di trasferire.',
          })
        );
      }
      const csmMeta = computeVolumeCoverMeta(openCsmVol, ctx.appConfig.registri?.csm);
      const csmVolRows = draftState.csmRows.filter((r) => !r.volumeId || r.volumeId === openCsmVol.id);
      const csmSlots = computeAuthoritativeSlotLayout(csmVolRows, {
        startPageNumber: csmMeta.paginaIniziale,
        rowsPerPage: REGISTER_GEOMETRY.csm.rowsPerPage,
      });
      if (csmVolRows.length >= csmMeta.maxRows || csmSlots.nextAvailableSlot > csmMeta.maxRows) {
        return abort(
          sendJson(res, 409, {
            code: 'VOLUME_PIENO',
            error: `Il volume CSM corrente (n° ${openCsmVol.numero}) è completo (${csmMeta.maxRows} righe). Chiudi il volume CSM e apri il successivo.`,
          })
        );
      }
      const cdmRow = draftState.cdmRows.find((r) => r.id === cdmId);
      if (!cdmRow) return abort(sendJson(res, 404, { error: 'Partita CDM non trovata' }));
      if (!verifyMandatoryRowVersion(req, res, payload, cdmRow, urlObj)) {
        return abort();
      }
      const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
      if (!opCheck.ok) return abort();
      const operatore = opCheck.operatore;
      if (cdmRow.stato === 'ANNULLATA') {
        return abort(
          sendJson(res, 409, {
            error: 'Impossibile trasferire al CSM una partita CDM annullata.',
          })
        );
      }

      const sogliaSnap = draftState.settings?.quadratura?.sogliaGiorniGiacenza ?? 5;
      const quad = computeQuadratura(draftState.cdmRows, draftState.csmRows, {
        sogliaGiorni: sogliaSnap,
        todayYmd: currentLocalTodayYmd(),
      });
      const cdmQuad = quad.giacenzaByCdmId[cdmId];
      const dispGrams = cdmQuad ? cdmQuad.giacenzaGrams : (cdmRow.quantitaUscitaGrams || 0);

      if (!payload.quantitaIngresso && dispGrams <= 0 && !payload._forzaGiacenza) {
        return abort(
          sendJson(res, 409, {
            ok: false,
            code: 'GIACENZA_SUPERATA',
            error: `La partita CDM ${cdmRow.partita} non ha giacenza residua disponibile (${formatGramsToIt(dispGrams)} Kg).`,
            giacenzaCheck: {
              exceeds: true,
              partitaCdm: cdmRow.partita,
              disponibilePrimaGrams: dispGrams,
              candidateGrams: cdmRow.quantitaUscitaGrams || 0,
              eccedenzaGrams: Math.abs(dispGrams - (cdmRow.quantitaUscitaGrams || 0)),
            },
          })
        );
      }

      const targetDate = payload.data || cdmRow.data || currentLocalTodayYmd();
      const suggestedPartita =
        payload.partita || suggestNextPartitaForYear('csm', draftState.csmRows, targetDate);
      const qtyStr =
        payload.quantitaIngresso ||
        (dispGrams > 0 ? formatGramsToIt(dispGrams) : cdmRow.quantitaUscita || cdmRow.quantitaIngresso);

      const cdmSiglaUpper = String(cdmRow.ddrUscitaSigla || '').trim().toUpperCase();
      const isDirectSaleSigla = ['DDT', 'FT', 'FATT', 'FATT.', 'FATTURA', 'DDT/FT'].includes(cdmSiglaUpper);

      const rawCsm = {
        partita: suggestedPartita,
        data: targetDate,
        ddtIngresso: payload.ddtIngresso || '',
        ddrIngressoSigla: payload.ddrIngressoSigla ?? (isDirectSaleSigla ? '' : cdmRow.ddrUscitaSigla || ''),
        ddrIngressoNum: payload.ddrIngressoNum ?? (isDirectSaleSigla ? '' : cdmRow.ddrUscitaNum || ''),
        partitaCdm: cdmRow.partita || '',
        specie: cdmRow.specie || '',
        quantitaIngresso: qtyStr,
        caliMorie: payload.caliMorie ?? '0',
        pesoConfezionato: qtyStr,
        ddtUscita: payload.ddtUscita || '',
        destinatario: payload.destinatario || '',
        note: payload.note || (cdmRow.note ? `Da CDM part. ${cdmRow.partita}` : ''),
      };

      const valRes = validateAndNormalizeRow('csm', rawCsm, draftState.csmRows, {
        consentiDateFuture: Boolean(draftState.settings?.general?.consentiDateFuture),
        confirmedAmbiguous: payload._confirmedAmbiguous || {},
        sogliaPlausibilitaKg: ctx.appConfig?.validazione?.sogliaPlausibilitaKg ?? DEFAULT_PLAUSIBILITY_MAX_KG,
        todayYmd: currentLocalTodayYmd(),
      });
      if (!valRes.ok) {
        return abort(
          sendJson(res, 422, {
            ok: false,
            error: Object.values(valRes.errors)[0] || 'Impossibile completare il trasferimento al CSM.',
            errors: valRes.errors,
            ambiguous: valRes.ambiguous,
          })
        );
      }

      const giacCheck = checkCsmShipmentAgainstGiacenza(
        draftState.cdmRows,
        draftState.csmRows,
        valRes.normalized
      );
      let pendingTransferGiacenzaAudit = null;
      if (giacCheck.exceeds) {
        if (!payload._forzaGiacenza) {
          return abort(
            sendJson(res, 409, {
              ok: false,
              code: 'GIACENZA_SUPERATA',
              error: giacCheck.message,
              giacenzaCheck: giacCheck,
            })
          );
        }
        const trAuth = await authorizeForzaturaOperation({
          req,
          res,
          payload,
          rawMotivo: payload._motivoForzatura,
          scopeKey: `giacenza:transfer:${cdmId}`,
          registro: 'csm',
          idRiga: cdmId,
          partita: valRes.normalized.partita,
        });
        if (!trAuth.ok) return abort();
        trAuth.consumeDualApproval();
        pendingTransferGiacenzaAudit = {
          utente: operatore,
          azione: 'FORZATURA_GIACENZA',
          registro: 'csm',
          partita: valRes.normalized.partita,
          motivo: trAuth.motivo,
          identitaForzatura: trAuth.identitaForzatura,
          prima: {
            cdmId: cdmRow.id,
            partitaCdm: cdmRow.partita,
            disponibilePrimaGrams: giacCheck.disponibilePrimaGrams,
          },
          dettagli: giacCheck,
        };
      }

      registerOperatoreInList(draftState, operatore);
      const nowIso = new Date().toISOString();
      const cdmPrima = structuredClone(cdmRow);
      const csmRow = {
        id: crypto.randomUUID(),
        ...valRes.normalized,
        volumeId: openCsmVol.id,
        rowVersion: 1,
        stato: 'ATTIVA',
        stampata: false,
        createdAt: nowIso,
        creatoDa: operatore,
      };

      if (!cdmRow.stampata && !String(cdmRow.alCsmNum || '').trim()) {
        cdmRow.alCsmNum = 'IT 41';
      }
      cdmRow.rowVersion = (cdmRow.rowVersion || 1) + 1;
      cdmRow.updatedAt = nowIso;
      cdmRow.modificatoDa = operatore;

      draftState.csmRows.push(csmRow);
      syncCatalogsAndFlatArrays(draftState);
      if (pendingTransferGiacenzaAudit) {
        queueAudit({
          ...pendingTransferGiacenzaAudit,
          idRiga: csmRow.id,
          dopo: structuredClone(csmRow),
        });
      }
      queueAudit({
        utente: operatore,
        azione: 'TRASFERIMENTO_CSM',
        registro: 'csm',
        idRiga: csmRow.id,
        partita: csmRow.partita,
        prima: { cdmId: cdmRow.id, partitaCdm: cdmRow.partita, cdmPrima },
        dopo: structuredClone(csmRow),
        dettagli: { cdmId: cdmRow.id, cdmDopo: structuredClone(cdmRow) },
      });

      return {
        respond: ({ state: committedState, appConfig: committedCfg }) =>
          sendJson(res, 201, {
            ok: true,
            csmRow,
            rowVersion: csmRow.rowVersion,
            csmRowIndex: committedState.csmRows.findIndex((r) => r.id === csmRow.id),
            cdmRow,
            cdmRowVersion: cdmRow.rowVersion,
            cdmRowIndex: committedState.cdmRows.findIndex((r) => r.id === cdmRow.id),
            totalCdmRows: committedState.cdmRows.length,
            totalCsmRows: committedState.csmRows.length,
            volumesSummary: buildVolumesSummary(committedState, committedCfg),
            warnings: valRes.warnings,
            quadraturaSummary: buildQuadraturaMutationSummary(cdmRow.partita),
          }),
      };
    });
  }

  return ROUTE_NOT_MATCHED;
}
