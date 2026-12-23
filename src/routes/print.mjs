import {
  generateRegisterPdf,
  generateQuadraturaPdf,
  generateCalibrationPdf,
  generateStatsPdf,
  computeIncrementalPrintPlan,
  verifySlotInvariant,
  inspectRegisterPdfWarnings,
  REGISTER_GEOMETRY,
} from '../pdfEngine.mjs';
import { computeQuadratura } from '../quadratura.mjs';
import {
  filterRegisterRows,
  hasAnyActiveFilter,
  describeActiveFiltersIt,
} from '../search.mjs';
import { computeStatistics } from '../stats.mjs';
import {
  getActiveOpenVolume,
  getVolumeById,
  computeVolumeCoverMeta,
} from '../volumes.mjs';
import { ROUTE_NOT_MATCHED } from './auth.mjs';

/**
 * Rotte di stampa incrementale, conferma/ristampa e generazione PDF (`/api/print/*`, `/api/pdf*`).
 */
export async function handlePrintRoutes(req, res, urlObj, pathname, ctx) {
  const {
    MAX_ARCHIVE_BODY_BYTES,
    sendJson,
    readJsonObject,
    ensureWritableOr409,
    requireAccess,
    verifyMandatoryRowVersion,
    requireValidOperatoreForWrite,
    registerOperatoreInList,
    normalizeFormatoCarta,
    parseBoundedNumber,
    parseOptionalSogliaGiorni,
    currentLocalTodayYmd,
    commitMutation,
    recordAuditEvents,
  } = ctx;

  const resolveTargetVolume = (type, volumeIdParam = '') => {
    if (volumeIdParam === 'all') return null;
    if (volumeIdParam) return getVolumeById(ctx.state, volumeIdParam);
    return (
      getActiveOpenVolume(ctx.state, type) ||
      (ctx.state.volumes || []).filter((v) => v.tipo === type).slice(-1)[0] ||
      null
    );
  };

  const printPlanMatch = /^\/api\/print\/plan\/(cdm|csm)$/.exec(pathname);
  if (printPlanMatch && req.method === 'GET') {
    const type = printPlanMatch[1];
    const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
    const targetVol = resolveTargetVolume(type, urlObj.searchParams.get('volumeId') || '');
    const volRows = targetVol
      ? ctx.state[listKey].filter((r) => !r.volumeId || r.volumeId === targetVol.id)
      : ctx.state[listKey];
    const reprintParam = urlObj.searchParams.get('reprintIds');
    const reprintRowIds = reprintParam
      ? reprintParam.split(',').map((s) => s.trim()).filter(Boolean)
      : null;
    const startPageNumber = targetVol
      ? Number(targetVol.paginaIniziale) || 1
      : Number(ctx.state.settings?.[type]?.startPageNumber) || 1;
    const plan = computeIncrementalPrintPlan(volRows, {
      startPageNumber,
      rowsPerPage: REGISTER_GEOMETRY[type].rowsPerPage,
      reprintRowIds,
    });
    return sendJson(res, 200, { ok: true, plan, volume: targetVol });
  }

  const printConfirmMatch = /^\/api\/print\/confirm\/(cdm|csm)$/.exec(pathname);
  if (printConfirmMatch && req.method === 'POST') {
    if (!ensureWritableOr409(res)) return;
    const type = printConfirmMatch[1];
    if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
    const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
    const payload = await readJsonObject(req);
    const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
    if (!opCheck.ok) return;
    const operatore = opCheck.operatore;
    const rowIds = Array.isArray(payload.rowIds) ? payload.rowIds : [];

    if (rowIds.length === 0) {
      return sendJson(res, 400, { error: 'Nessuna riga selezionata da marcare come stampata.' });
    }

    return await commitMutation({ touchState: true }, async ({ draftState, queueAudit, abort }) => {
      const targetVol =
        payload.volumeId === 'all'
          ? null
          : payload.volumeId
            ? getVolumeById(draftState, payload.volumeId)
            : getActiveOpenVolume(draftState, type) ||
              (draftState.volumes || []).filter((v) => v.tipo === type).slice(-1)[0] ||
              null;
      const volRows = targetVol
        ? draftState[listKey].filter((r) => !r.volumeId || r.volumeId === targetVol.id)
        : draftState[listKey];
      const targetSet = new Set(rowIds);
      const startPageNumber = targetVol
        ? Number(targetVol.paginaIniziale) || 1
        : Number(draftState.settings?.[type]?.startPageNumber) || 1;
      const maxPageNumber = targetVol ? Number(targetVol.paginaFinale) || Infinity : Infinity;
      const rowsPerPage = REGISTER_GEOMETRY[type].rowsPerPage;

      const inv = verifySlotInvariant(volRows, {
        startPageNumber,
        rowsPerPage,
        volumeId: targetVol?.id || type,
      });
      if (!inv.ok) {
        const c = inv.conflicts[0];
        return abort(
          sendJson(res, 409, {
            ok: false,
            code: 'CONFLITTO_SLOT_STAMPA',
            error: `Conflitto slot sul registro ufficiale: Pag. ${c.paginaRegistro}, Riga ${c.rigaFoglio} risulta assegnata a più righe.`,
          })
        );
      }

      for (const row of volRows) {
        if (!targetSet.has(row.id) || row.stampata === true) continue;
        const slot = inv.layout.byRowId.get(row.id);
        if (slot && slot.paginaRegistro > maxPageNumber) {
          return abort(
            sendJson(res, 409, {
              ok: false,
              code: 'VOLUME_PIENO',
              error: `La riga "${row.partita}" cade su Pag. ${slot.paginaRegistro}, oltre la pagina finale (${maxPageNumber}) del volume corrente.`,
            })
          );
        }
      }

      const nowIso = new Date().toISOString();
      const markedRows = [];

      registerOperatoreInList(draftState, operatore);
      for (const row of volRows) {
        if (!targetSet.has(row.id)) continue;
        if (
          row.stampata === true &&
          Number.isInteger(row.stampataPagina) &&
          Number.isInteger(row.stampataRigaFoglio)
        ) {
          continue;
        }
        const slot = inv.layout.byRowId.get(row.id);
        if (!slot) continue;
        const pagina = slot.paginaRegistro;
        const rigaFoglio = slot.rigaFoglio;
        row.stampata = true;
        row.stampataAt = nowIso;
        row.stampataPagina = pagina;
        row.stampataRigaFoglio = rigaFoglio;
        row.stampataDa = operatore;
        row.rowVersion = (row.rowVersion || 1) + 1;
        markedRows.push({
          id: row.id,
          partita: row.partita,
          pagina,
          rigaFoglio,
          rowVersion: row.rowVersion,
          dopo: structuredClone(row),
        });
      }

      queueAudit({
        utente: operatore,
        azione: 'CONFERMA_STAMPA',
        registro: type,
        motivo: 'Conferma esplicita "Ho stampato correttamente"',
        dettagli: {
          markedCount: markedRows.length,
          righe: markedRows,
        },
      });

      return {
        respond: ({ state: committedState }) =>
          sendJson(res, 200, {
            ok: true,
            markedCount: markedRows.length,
            markedRows: markedRows.map(
              ({
                id: mId,
                partita: mPart,
                pagina: mPag,
                rigaFoglio: mRig,
                rowVersion: mVer,
                dopo: mRow,
              }) => ({
                id: mId,
                partita: mPart,
                pagina: mPag,
                rigaFoglio: mRig,
                rowVersion: mVer,
                rowIndex: committedState[listKey].findIndex((r) => r.id === mId),
                row: mRow,
              })
            ),
            totalRows: committedState[listKey].length,
          }),
      };
    });
  }

  const printReprintMatch = /^\/api\/print\/reprint\/(cdm|csm)$/.exec(pathname);
  if (printReprintMatch && req.method === 'POST') {
    const type = printReprintMatch[1];
    if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
    const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
    const payload = await readJsonObject(req);
    const motivo = String(payload.motivo || 'Ristampa riga su modulo').trim();
    const rowIds = Array.isArray(payload.rowIds) ? payload.rowIds.filter(Boolean) : [];

    if (rowIds.length === 0) {
      return sendJson(res, 400, { error: 'Specifica almeno una riga da ristampare.' });
    }

    const allowScalar = rowIds.length === 1;
    const targetPartite = [];
    for (const rId of rowIds) {
      const targetRow = ctx.state[listKey].find((r) => r.id === rId);
      if (!targetRow) {
        return sendJson(res, 404, { ok: false, error: `Riga da ristampare non trovata (${rId}).` });
      }
      if (!verifyMandatoryRowVersion(req, res, payload, targetRow, urlObj, { allowScalar })) {
        return;
      }
      targetPartite.push(targetRow.partita);
    }
    const opCheck = requireValidOperatoreForWrite(req, res, payload, urlObj);
    if (!opCheck.ok) return;
    const operatore = opCheck.operatore;

    await recordAuditEvents({
      utente: operatore,
      azione: 'RISTAMPA_RIGA',
      registro: type,
      idRiga: rowIds.length === 1 ? rowIds[0] : null,
      partita: targetPartite.join(', '),
      motivo,
      dettagli: { rowIds, partite: targetPartite },
    });

    const pdfUrl = `/api/pdf/${type}?layoutMode=solo_dati_a3&includeCover=false&reprintIds=${encodeURIComponent(rowIds.join(','))}&download=1`;
    return sendJson(res, 200, { ok: true, pdfUrl });
  }

  if (pathname === '/api/pdf/calibrazione' && req.method === 'GET') {
    const profileId = urlObj.searchParams.get('profileId') || '';
    const prof = (ctx.state.profiliStampante || []).find((p) => p.id === profileId);
    const defaultFormato = prof?.formatoCarta === 'a4' ? 'a4' : 'a3';
    const formatoCarta = urlObj.searchParams.has('formatoCarta')
      ? normalizeFormatoCarta(urlObj.searchParams.get('formatoCarta'), defaultFormato)
      : defaultFormato;
    const offsetMmX =
      urlObj.searchParams.has('offsetMmX') && urlObj.searchParams.get('offsetMmX').trim() !== ''
        ? parseBoundedNumber(urlObj.searchParams.get('offsetMmX'), 'offsetMmX', { min: -100, max: 100 })
        : (prof?.offsetMmX ?? 0);
    const offsetMmY =
      urlObj.searchParams.has('offsetMmY') && urlObj.searchParams.get('offsetMmY').trim() !== ''
        ? parseBoundedNumber(urlObj.searchParams.get('offsetMmY'), 'offsetMmY', { min: -100, max: 100 })
        : (prof?.offsetMmY ?? 0);
    const scalaPercent =
      urlObj.searchParams.has('scalaPercent') && urlObj.searchParams.get('scalaPercent').trim() !== ''
        ? parseBoundedNumber(urlObj.searchParams.get('scalaPercent'), 'scalaPercent', { min: 25, max: 250 })
        : (prof?.scalaPercent ?? 100);
    const nomeProfilo = urlObj.searchParams.get('nomeProfilo') || prof?.nome || 'Calibrazione Manuale';

    const pdfBuf = generateCalibrationPdf({
      formatoCarta,
      offsetMmX,
      offsetMmY,
      scalaPercent,
      nomeProfilo,
    });
    const download = urlObj.searchParams.get('download') === '1';
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': pdfBuf.length,
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="Pagina_Calibrazione_${formatoCarta.toUpperCase()}_CLAM.pdf"`,
      'Cache-Control': 'no-store',
    });
    return res.end(pdfBuf);
  }

  if (pathname === '/api/pdf/stats' && req.method === 'GET') {
    const from = (urlObj.searchParams.get('from') || '').trim();
    const to = (urlObj.searchParams.get('to') || '').trim();
    const stats = computeStatistics(ctx.state.cdmRows, ctx.state.csmRows, {
      from,
      to,
      catalogs: ctx.state.catalogs,
    });
    const filterLabel = describeActiveFiltersIt(urlObj.searchParams);
    const pdfBuf = generateStatsPdf(stats, filterLabel);
    const dateTag = currentLocalTodayYmd();
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': pdfBuf.length,
      'Content-Disposition': `attachment; filename="Riepiloghi_Statistiche_CLAM_${dateTag}.pdf"`,
      'Cache-Control': 'no-store',
    });
    return res.end(pdfBuf);
  }

  if (pathname === '/api/pdf/quadratura' && req.method === 'GET') {
    const sogliaParam = parseOptionalSogliaGiorni(urlObj.searchParams);
    const filteredCdm = filterRegisterRows(ctx.state.cdmRows, urlObj.searchParams);
    const filteredCsm = filterRegisterRows(ctx.state.csmRows, urlObj.searchParams);
    const report = computeQuadratura(filteredCdm, filteredCsm, {
      sogliaGiorni: sogliaParam ?? ctx.state.settings?.quadratura?.sogliaGiorniGiacenza ?? 5,
      todayYmd: currentLocalTodayYmd(),
    });
    const filterLabel = describeActiveFiltersIt(urlObj.searchParams);
    const pdfBuf = generateQuadraturaPdf(report, filterLabel);
    const dateTag = currentLocalTodayYmd();
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': pdfBuf.length,
      'Content-Disposition': `attachment; filename="Quadratura_Partite_CLAM_${dateTag}.pdf"`,
      'Cache-Control': 'no-store',
    });
    return res.end(pdfBuf);
  }

  const pdfWarnMatch = /^\/api\/pdf-warnings\/(cdm|csm)$/.exec(pathname);
  if (pdfWarnMatch && req.method === 'GET') {
    const type = pdfWarnMatch[1];
    const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
    const isOnlyUnprinted = urlObj.searchParams.get('onlyUnprinted') === 'true';
    const rowsToCheck = isOnlyUnprinted
      ? ctx.state[listKey].filter((r) => !r.stampata)
      : filterRegisterRows(ctx.state[listKey], urlObj.searchParams);
    const opts = { ...(ctx.state.settings[type] || {}) };
    const profileId = urlObj.searchParams.get('profileId') || opts.profiloStampanteId;
    if (profileId) {
      const prof = (ctx.state.profiliStampante || []).find((p) => p.id === profileId);
      if (prof) {
        opts.formatoCarta = prof.formatoCarta;
        opts.scalaPercent = prof.scalaPercent;
      }
    }
    if (urlObj.searchParams.has('layoutMode')) opts.layoutMode = urlObj.searchParams.get('layoutMode');
    const warnings = inspectRegisterPdfWarnings({ type, rows: rowsToCheck, options: opts });
    return sendJson(res, 200, { ok: true, warnings });
  }

  const pdfMatch = /^\/api\/pdf\/(cdm|csm)$/.exec(pathname);
  if (pdfMatch && (req.method === 'GET' || req.method === 'POST')) {
    const type = pdfMatch[1];
    const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
    let rowsToRender = ctx.state[listKey];
    let opts = {
      ...(ctx.state.settings[type] || {}),
      veterinario: ctx.appConfig.veterinario,
    };

    const volIdParam = req.method === 'GET' ? urlObj.searchParams.get('volumeId') || '' : '';
    const targetVol = resolveTargetVolume(type, volIdParam);
    if (targetVol) {
      const coverMeta = computeVolumeCoverMeta(targetVol, ctx.appConfig.registri?.[type]);
      opts.daPag = coverMeta.daPag;
      opts.aPag = coverMeta.aPag;
      opts.numPagine = coverMeta.numPagine;
      opts.startPageNumber = coverMeta.paginaIniziale;
      if (req.method === 'GET') {
        rowsToRender = rowsToRender.filter((r) => !r.volumeId || r.volumeId === targetVol.id);
      }
    }

    const requestedProfileId =
      req.method === 'GET' && urlObj.searchParams.has('profileId')
        ? urlObj.searchParams.get('profileId')
        : opts.profiloStampanteId;
    if (requestedProfileId) {
      const prof = (ctx.state.profiliStampante || []).find((p) => p.id === requestedProfileId);
      if (prof) {
        opts.offsetMmX = prof.offsetMmX ?? 0;
        opts.offsetMmY = prof.offsetMmY ?? 0;
        opts.scalaPercent = prof.scalaPercent ?? 100;
        opts.formatoCarta = prof.formatoCarta || 'a3';
      }
    }

    if (req.method === 'POST') {
      if (!requireAccess(req, res, type === 'cdm' ? 'write_cdm' : 'write_csm').ok) return;
      const body = await readJsonObject(req, { maxBytes: MAX_ARCHIVE_BODY_BYTES });
      if (Array.isArray(body.rows)) rowsToRender = body.rows;
      if (body.options && typeof body.options === 'object' && !Array.isArray(body.options)) {
        opts = { ...opts, ...body.options };
        if (body.options.formatoCarta !== undefined) {
          opts.formatoCarta = normalizeFormatoCarta(body.options.formatoCarta, 'a3');
        }
      }
    } else {
      const isOnlyUnprinted = urlObj.searchParams.get('onlyUnprinted') === 'true';
      const reprintParam = urlObj.searchParams.get('reprintIds');
      const highlightParam = urlObj.searchParams.get('highlightIds');

      if (!isOnlyUnprinted && !reprintParam) {
        rowsToRender = filterRegisterRows(rowsToRender, urlObj.searchParams);
        if (hasAnyActiveFilter(urlObj.searchParams)) {
          opts.filterHeaderLabel = describeActiveFiltersIt(urlObj.searchParams);
        }
      }
      if (isOnlyUnprinted) opts.onlyUnprinted = true;
      if (reprintParam) {
        opts.reprintRowIds = reprintParam.split(',').map((s) => s.trim()).filter(Boolean);
      }
      if (highlightParam) {
        opts.highlightRowIds = highlightParam.split(',').map((s) => s.trim()).filter(Boolean);
      }
      for (const key of ['layoutMode', 'daPag', 'aPag', 'textColor']) {
        if (urlObj.searchParams.has(key)) opts[key] = urlObj.searchParams.get(key);
      }
      for (const boolKey of ['includeCover', 'showPageNumbers']) {
        if (urlObj.searchParams.has(boolKey)) {
          opts[boolKey] = urlObj.searchParams.get(boolKey) === 'true';
        }
      }
      const pdfNumRules = {
        startPageNumber: { min: 1, max: 100000, integer: true },
        minTablePages: { min: 1, max: 200, integer: true },
        offsetMmX: { min: -100, max: 100, integer: false },
        offsetMmY: { min: -100, max: 100, integer: false },
        scalaPercent: { min: 25, max: 250, integer: false },
      };
      for (const [numKey, rule] of Object.entries(pdfNumRules)) {
        if (urlObj.searchParams.has(numKey) && urlObj.searchParams.get(numKey).trim() !== '') {
          opts[numKey] = parseBoundedNumber(urlObj.searchParams.get(numKey), numKey, rule);
        }
      }
      if (urlObj.searchParams.has('formatoCarta')) {
        opts.formatoCarta = normalizeFormatoCarta(urlObj.searchParams.get('formatoCarta'), 'a3');
      }
    }

    const pdfBuf = generateRegisterPdf({ type, rows: rowsToRender, options: opts });
    const download = urlObj.searchParams.get('download') === '1';
    const dateTag = currentLocalTodayYmd();
    const filename = `Registro_${type.toUpperCase()}_CLAM_${dateTag}.pdf`;

    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': pdfBuf.length,
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${filename}"`,
      'Cache-Control': 'no-store',
    });
    return res.end(pdfBuf);
  }

  return ROUTE_NOT_MATCHED;
}
