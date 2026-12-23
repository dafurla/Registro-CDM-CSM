import fs from 'node:fs';
import path from 'node:path';
import { REGISTER_GEOMETRY } from '../pdfEngine.mjs';
import { withStoreLock } from '../store.mjs';
import { formatDateIt, composeCdmNoteForPdf } from '../validation.mjs';
import { computeQuadratura, getRowCdmVenditeDiretteList } from '../quadratura.mjs';
import { formatGramsToIt } from '../numbers.mjs';
import { filterRegisterRows, describeActiveFiltersIt } from '../search.mjs';
import { computeStatistics } from '../stats.mjs';
import { ROUTE_NOT_MATCHED } from './auth.mjs';

export function csvNumericCell(formattedNumberText) {
  return {
    __csvNumeric: true,
    text:
      formattedNumberText === null || formattedNumberText === undefined
        ? ''
        : String(formattedNumberText),
  };
}

export function escapeCsvCell(val) {
  let s;
  if (typeof val === 'number' && Number.isFinite(val)) {
    s = String(val);
  } else if (val && typeof val === 'object' && val.__csvNumeric === true) {
    s = val.text;
  } else {
    s = val === null || val === undefined ? '' : String(val);
    // Neutralizza formule/comandi per Excel/Calc (=, +, -, @, TAB, CR) sulle celle di testo,
    // lasciando invariati i segnaposto singoli "-" / "—" ("nessun valore").
    if (s.length > 0 && s !== '-' && s !== '—' && /^[=+\-@\t\r]/.test(s)) {
      s = `'${s}`;
    }
  }
  if (s.includes(';') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildRegisterCsv(type, rows, filterLabel = '') {
  const cols = REGISTER_GEOMETRY[type].columns;
  const extraCdmHeaders =
    type === 'cdm'
      ? [
          'Zona di Produzione',
          'Classe Sanitaria',
          'Inizio Depurazione',
          'Fine Depurazione',
          'Temperatura (°C)',
          'Vendite Dirette (DdT / Fatture)',
        ]
      : [];
  const headerCols = [
    ...cols.map((c) => c.label),
    ...extraCdmHeaders,
    'Stato',
    'Motivo Annullamento',
    'Operatore',
  ];
  const header = headerCols.map(escapeCsvCell).join(';');

  const lines = rows.map((r) => {
    const baseCells = cols.map((c) => {
      const raw = type === 'cdm' && c.key === 'note' ? composeCdmNoteForPdf(r) : r[c.key];
      if (c.isDate) return formatDateIt(raw, false);
      if (c.isNumber) {
        const gKey = `${c.key}Grams`;
        if (Number.isInteger(r[gKey])) {
          if (r[c.key] === '' && r[gKey] === 0) return '';
          return csvNumericCell(formatGramsToIt(r[gKey], { thousandsSep: false }));
        }
      }
      return raw ?? '';
    });
    if (type === 'cdm') {
      const salesSummary = getRowCdmVenditeDiretteList(r)
        .map(
          (v) =>
            `${v.docLabel}${v.destinatario ? ' -> ' + v.destinatario : ''} (${formatGramsToIt(v.quantitaGrams, { thousandsSep: false })} Kg)`
        )
        .join(' | ');
      const rawTemp =
        r.temperaturaAcqua !== undefined && r.temperaturaAcqua !== null
          ? String(r.temperaturaAcqua).trim()
          : '';
      const tempCell =
        rawTemp === ''
          ? ''
          : /^-?\d+(?:[.,]\d+)?$/.test(rawTemp)
            ? csvNumericCell(rawTemp.replace('.', ','))
            : rawTemp;
      baseCells.push(
        r.zonaProduzione || '',
        r.classeSanitaria || '',
        r.dataOraInizioDep ? r.dataOraInizioDep.replace('T', ' ') : '',
        r.dataOraFineDep ? r.dataOraFineDep.replace('T', ' ') : '',
        tempCell,
        salesSummary
      );
    }
    baseCells.push(
      r.stato === 'ANNULLATA' ? 'ANNULLATA' : 'ATTIVA',
      r.annullataMotivo || '',
      r.annullataDa || r.modificatoDa || r.creatoDa || ''
    );
    return baseCells.map(escapeCsvCell).join(';');
  });

  const prefixRows = filterLabel
    ? [escapeCsvCell(`Registro ${type.toUpperCase()} — ${filterLabel}`)]
    : [];
  return '\uFEFF' + [...prefixRows, header, ...lines].join('\r\n');
}

export function buildQuadraturaCsv(report, filterLabel = '') {
  const headers = [
    'Sezione',
    'Partita CDM / Sped. CSM',
    'Data',
    'Specie',
    'Uscita Netta CDM (Kg)',
    'Vendita Diretta CDM DdT/Fatt. (Kg)',
    'Spedito CSM Collegato (Kg)',
    'Giacenza Residua (Kg)',
    'Doc. Vendita Diretta / Sped. CSM',
    'Giorni Trascorsi',
    'Stato / Segnalazione',
  ];

  const statoLabels = {
    QUADRATA: 'Quadrata (giacenza 0)',
    PARZIALE: 'Giacenza parziale',
    SENZA_SPEDIZIONI: 'In giacenza (nessuna uscita)',
    FERMA_OLTRE_SOGLIA: `Giacenza ferma (>= ${report.sogliaGiorni} gg)`,
    NEGATIVA: 'Giacenza negativa',
  };

  const lines = [];
  for (const p of report.partite || []) {
    const refs = [
      ...(p.venditeDiretteDocs || []),
      ...(p.spedizioniPartite || []).map((sp) => `CSM ${sp}`),
    ].join(', ');
    lines.push(
      [
        'Partita CDM',
        p.partita,
        formatDateIt(p.data, false),
        p.specie,
        csvNumericCell(formatGramsToIt(p.uscitaNettaGrams, { thousandsSep: false })),
        csvNumericCell(formatGramsToIt(p.vendutoDirettoGrams || 0, { thousandsSep: false })),
        csvNumericCell(formatGramsToIt(p.speditoCsmGrams, { thousandsSep: false })),
        csvNumericCell(formatGramsToIt(p.giacenzaGrams, { thousandsSep: false })),
        refs || '—',
        p.giorniTrascorsi,
        statoLabels[p.statoQuadratura] || p.statoQuadratura,
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  }

  for (const info of report.csmSenzaPartitaCdm || []) {
    lines.push(
      [
        'Informativo CSM',
        info.partita,
        formatDateIt(info.data, false),
        info.specie,
        '',
        '',
        csvNumericCell(formatGramsToIt(info.quantitaGrams, { thousandsSep: false })),
        '',
        '',
        '',
        info.motivoInformativo,
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  }

  const prefixRows = filterLabel ? [escapeCsvCell(`Quadratura Partite — ${filterLabel}`)] : [];
  return '\uFEFF' + [...prefixRows, headers.map(escapeCsvCell).join(';'), ...lines].join('\r\n');
}

export function buildStatsCsv(stats, filterLabel = '') {
  const fmtKg = (g) => csvNumericCell(formatGramsToIt(g || 0, { thousandsSep: false }));
  const rows = [];
  rows.push(
    [
      'C.L.A.M. Soc. Coop. — Riepiloghi e Statistiche Molluschi (UE IT/41 CDM)',
      filterLabel || 'Tutti i periodi',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  rows.push(
    [
      'Righe annullate escluse dai totali',
      stats.escluseAnnullate.totale,
      'CDM escluse',
      stats.escluseAnnullate.cdm,
      'CSM escluse',
      stats.escluseAnnullate.csm,
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  rows.push('');

  rows.push(
    [
      'RIEPILOGO PER SPECIE',
      'N° Partite CDM',
      'Ricevuti CDM (Kg)',
      'Cali e Morie CDM (Kg)',
      '% Calo CDM',
      'Uscita CDM (Kg)',
      'N° Spedizioni CSM',
      'Ingresso CSM (Kg)',
      'Cali e Morie CSM (Kg)',
      '% Calo CSM',
      'Confezionato e Spedito CSM (Kg)',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  for (const s of stats.perSpecie || []) {
    rows.push(
      [
        s.specie,
        s.partiteCdmCount,
        fmtKg(s.ricevutiCdmGrams),
        fmtKg(s.caliCdmGrams),
        s.percCaloCdm,
        fmtKg(s.uscitaCdmGrams),
        s.spedizioniCsmCount,
        fmtKg(s.ingressoCsmGrams),
        fmtKg(s.caliCsmGrams),
        s.percCaloCsm,
        fmtKg(s.confezionatoCsmGrams),
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  }
  rows.push(
    [
      'TOTALE GENERALE',
      '',
      fmtKg(stats.totali.ricevutiCdmGrams),
      fmtKg(stats.totali.caliCdmGrams),
      stats.totali.percCaloCdm,
      fmtKg(stats.totali.uscitaCdmGrams),
      '',
      fmtKg(stats.totali.ingressoCsmGrams),
      fmtKg(stats.totali.caliCsmGrams),
      stats.totali.percCaloCsm,
      fmtKg(stats.totali.confezionatoCsmGrams),
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  rows.push('');

  rows.push(
    [
      'RIEPILOGO MENSILE PER SPECIE',
      'Specie',
      'Ricevuti CDM (Kg)',
      'Cali CDM (Kg)',
      '% Calo CDM',
      'Uscita CDM (Kg)',
      'Ingresso CSM (Kg)',
      'Cali CSM (Kg)',
      '% Calo CSM',
      'Confezionato CSM (Kg)',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  for (const m of stats.mensile || []) {
    for (const sp of m.dettaglioSpecie || []) {
      rows.push(
        [
          m.periodo,
          sp.specie,
          fmtKg(sp.ricevutiCdmGrams),
          fmtKg(sp.caliCdmGrams),
          sp.percCaloCdm,
          fmtKg(sp.uscitaCdmGrams),
          fmtKg(sp.ingressoCsmGrams),
          fmtKg(sp.caliCsmGrams),
          sp.percCaloCsm,
          fmtKg(sp.confezionatoCsmGrams),
        ]
          .map(escapeCsvCell)
          .join(';')
      );
    }
  }
  rows.push('');

  rows.push(
    [
      'RIEPILOGO ANNUALE PER SPECIE',
      'Specie',
      'Ricevuti CDM (Kg)',
      'Cali CDM (Kg)',
      '% Calo CDM',
      'Uscita CDM (Kg)',
      'Ingresso CSM (Kg)',
      'Cali CSM (Kg)',
      '% Calo CSM',
      'Confezionato CSM (Kg)',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  for (const a of stats.annuale || []) {
    for (const sp of a.dettaglioSpecie || []) {
      rows.push(
        [
          a.periodo,
          sp.specie,
          fmtKg(sp.ricevutiCdmGrams),
          fmtKg(sp.caliCdmGrams),
          sp.percCaloCdm,
          fmtKg(sp.uscitaCdmGrams),
          fmtKg(sp.ingressoCsmGrams),
          fmtKg(sp.caliCsmGrams),
          sp.percCaloCsm,
          fmtKg(sp.confezionatoCsmGrams),
        ]
          .map(escapeCsvCell)
          .join(';')
      );
    }
  }
  rows.push('');

  rows.push(
    [
      'RIEPILOGO PER DESTINATARIO (CSM)',
      'N° Spedizioni',
      'Ingresso (Kg)',
      'Cali (Kg)',
      '% Calo',
      'Confezionato e Spedito (Kg)',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  for (const d of stats.perDestinatario || []) {
    rows.push(
      [
        d.destinatario,
        d.spedizioniCount,
        fmtKg(d.ingressoGrams),
        fmtKg(d.caliGrams),
        d.percCalo,
        fmtKg(d.confezionatoGrams),
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  }
  rows.push('');

  rows.push(
    [
      'RIEPILOGO PER FORNITORE / ZONA (CDM)',
      'Fornitore',
      'Classe',
      'N° Partite',
      'Ricevuti (Kg)',
      'Cali (Kg)',
      '% Calo',
      'Uscita Depurata (Kg)',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  for (const z of stats.perZona || []) {
    rows.push(
      [
        z.zona,
        z.fornitore,
        z.classe,
        z.partiteCount,
        fmtKg(z.ricevutiGrams),
        fmtKg(z.caliGrams),
        z.percCalo,
        fmtKg(z.uscitaGrams),
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  }

  return '\uFEFF' + rows.join('\r\n');
}

/**
 * Rotte di esportazione CSV, download backup JSON e consultazione modelli PDF originali (`/api/export-csv/*`, `/api/backup`, `/modelli/*`).
 */
export async function handleExportRoutes(req, res, urlObj, pathname, ctx) {
  const {
    dataDir,
    modelliDir,
    sendJson,
    requireAccess,
    resolveOperatore,
    parseOptionalSogliaGiorni,
    currentLocalTodayYmd,
    recordAuditEvents,
  } = ctx;

  if (pathname === '/api/export-csv/stats' && req.method === 'GET') {
    const from = (urlObj.searchParams.get('from') || '').trim();
    const to = (urlObj.searchParams.get('to') || '').trim();
    const stats = computeStatistics(ctx.state.cdmRows, ctx.state.csmRows, {
      from,
      to,
      catalogs: ctx.state.catalogs,
    });
    const filterLabel = describeActiveFiltersIt(urlObj.searchParams);
    const csv = buildStatsCsv(stats, filterLabel);
    const dateTag = currentLocalTodayYmd();
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="Riepiloghi_Statistiche_CLAM_${dateTag}.csv"`,
    });
    return res.end(csv, 'utf8');
  }

  if (pathname === '/api/export-csv/quadratura' && req.method === 'GET') {
    const sogliaParam = parseOptionalSogliaGiorni(urlObj.searchParams);
    const filteredCdm = filterRegisterRows(ctx.state.cdmRows, urlObj.searchParams);
    const filteredCsm = filterRegisterRows(ctx.state.csmRows, urlObj.searchParams);
    const report = computeQuadratura(filteredCdm, filteredCsm, {
      sogliaGiorni: sogliaParam ?? ctx.state.settings?.quadratura?.sogliaGiorniGiacenza ?? 5,
      todayYmd: currentLocalTodayYmd(),
    });
    const filterLabel = describeActiveFiltersIt(urlObj.searchParams);
    const csv = buildQuadraturaCsv(report, filterLabel);
    const dateTag = currentLocalTodayYmd();
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="Quadratura_Partite_CLAM_${dateTag}.csv"`,
    });
    return res.end(csv, 'utf8');
  }

  const csvMatch = /^\/api\/export-csv\/(cdm|csm)$/.exec(pathname);
  if (csvMatch && req.method === 'GET') {
    const type = csvMatch[1];
    const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
    const rows = filterRegisterRows(ctx.state[listKey], urlObj.searchParams);
    const filterLabel = describeActiveFiltersIt(urlObj.searchParams);
    const csv = buildRegisterCsv(type, rows, filterLabel);
    const dateTag = currentLocalTodayYmd();
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="Registro_${type.toUpperCase()}_CLAM_${dateTag}.csv"`,
    });
    return res.end(csv, 'utf8');
  }

  if (req.method === 'GET' && pathname === '/api/backup') {
    if (!requireAccess(req, res, 'admin').ok) return;
    const dateTag = currentLocalTodayYmd();
    const exportFileName = `Backup_Registri_CLAM_${dateTag}.json`;
    const operatore = resolveOperatore(req, {}, urlObj);
    const payloadJson = await withStoreLock(dataDir, async () => {
      const serialized = JSON.stringify(ctx.state, null, 2);
      await recordAuditEvents([
        {
          utente: operatore,
          registro: 'SISTEMA',
          azione: 'ESPORTAZIONE_BACKUP',
          idRiga: exportFileName,
          dopo: {
            fileName: exportFileName,
            cdmRows: (ctx.state.cdmRows || []).length,
            csmRows: (ctx.state.csmRows || []).length,
          },
        },
      ]);
      return serialized;
    });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${exportFileName}"`,
    });
    return res.end(payloadJson, 'utf8');
  }

  const origMatch = /^\/modelli\/(cdm|csm)\.pdf$/.exec(pathname);
  if (origMatch && req.method === 'GET') {
    if (!requireAccess(req, res, 'read').ok) return;
    const file = path.resolve(
      modelliDir,
      origMatch[1] === 'cdm' ? 'Modello_CDM_Originale.pdf' : 'Modello_CSM_Originale.pdf'
    );
    try {
      const data = await fs.promises.readFile(file);
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      return res.end(data);
    } catch (tplErr) {
      const status = tplErr?.code === 'ENOENT' ? 404 : 500;
      return sendJson(res, status, {
        error: status === 404 ? 'Modello PDF non trovato.' : 'Errore caricamento modello PDF.',
      });
    }
  }

  return ROUTE_NOT_MATCHED;
}
