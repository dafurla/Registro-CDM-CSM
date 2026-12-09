import { coerceLegacyKgToGrams, formatGramsToIt } from './numbers.mjs';
import {
  computeQuadratura,
  normalizePartitaRef,
  getRowCdmVenditeDiretteList,
} from './quadratura.mjs';

function getGrams(row, key) {
  const gKey = `${key}Grams`;
  if (Number.isInteger(row?.[gKey])) return row[gKey];
  return coerceLegacyKgToGrams(row?.[key]) || 0;
}

export function formatPercentIt(num, den) {
  if (!den || den <= 0) return '0%';
  const pct = (num / den) * 100;
  const rounded = Math.round(pct * 100) / 100;
  if (rounded === 0) return '0%';
  return `${rounded.toFixed(2).replace(/\.?0+$/, '').replace('.', ',')}%`;
}

/**
 * Calcola riepiloghi mensili, annuali, per specie, destinatario e fornitore/zona in grammi interi.
 * Esclude sempre le righe ANNULLATE riportandone il conteggio esatto.
 * I totali coincidono al grammo con quelli della Quadratura.
 */
export function computeStatistics(
  cdmRows = [],
  csmRows = [],
  { from = '', to = '', catalogs = {} } = {}
) {
  const inRange = (r) => {
    if (!r) return false;
    if (from && r.data && r.data < from) return false;
    if (to && r.data && r.data > to) return false;
    return true;
  };

  const rangeCdm = cdmRows.filter(inRange);
  const rangeCsm = csmRows.filter(inRange);

  const activeCdm = rangeCdm.filter((r) => r.stato !== 'ANNULLATA');
  const activeCsm = rangeCsm.filter((r) => r.stato !== 'ANNULLATA');

  const escluseAnnullateCdm = rangeCdm.length - activeCdm.length;
  const escluseAnnullateCsm = rangeCsm.length - activeCsm.length;

  // Set delle partite CDM attive nel range per distinguere spedizioni collegate vs dirette (allineamento Quadratura)
  const activeCdmPartite = new Set(
    activeCdm.map((r) => normalizePartitaRef(r.partita).toLowerCase()).filter(Boolean)
  );

  // 1) Riepilogo per Specie
  const bySpecieMap = new Map();
  const ensureSpecie = (spRaw) => {
    const label = String(spRaw || 'Non specificata').trim() || 'Non specificata';
    const key = label.toLowerCase();
    if (!bySpecieMap.has(key)) {
      bySpecieMap.set(key, {
        specie: label,
        partiteCdmCount: 0,
        ricevutiCdmGrams: 0,
        caliCdmGrams: 0,
        uscitaCdmGrams: 0,
        vendutoDirettoCdmGrams: 0,
        spedizioniCsmCount: 0,
        ingressoCsmGrams: 0,
        speditoCsmCollegatoGrams: 0,
        caliCsmGrams: 0,
        confezionatoCsmGrams: 0,
      });
    }
    return bySpecieMap.get(key);
  };

  // 2) Riepilogo Mensile (AAAA-MM) e Annuale (AAAA) per Specie e globale
  const byMonthMap = new Map();
  const byYearMap = new Map();

  const ensurePeriodBucket = (map, periodKey) => {
    if (!map.has(periodKey)) {
      map.set(periodKey, {
        periodo: periodKey,
        ricevutiCdmGrams: 0,
        caliCdmGrams: 0,
        uscitaCdmGrams: 0,
        ingressoCsmGrams: 0,
        caliCsmGrams: 0,
        confezionatoCsmGrams: 0,
        perSpecie: new Map(),
      });
    }
    return map.get(periodKey);
  };

  const addSpecieInPeriod = (bucket, specieName, field, grams) => {
    const spLabel = String(specieName || 'Non specificata').trim() || 'Non specificata';
    const spKey = spLabel.toLowerCase();
    if (!bucket.perSpecie.has(spKey)) {
      bucket.perSpecie.set(spKey, {
        specie: spLabel,
        ricevutiCdmGrams: 0,
        caliCdmGrams: 0,
        uscitaCdmGrams: 0,
        ingressoCsmGrams: 0,
        caliCsmGrams: 0,
        confezionatoCsmGrams: 0,
      });
    }
    bucket.perSpecie.get(spKey)[field] += grams;
  };

  // 3) Riepilogo per Fornitore / Zona di produzione (CDM) + Destinatari (CSM + Vendite dirette CDM)
  const zoneCatalog = Array.isArray(catalogs?.fornitoriZone) ? catalogs.fornitoriZone : [];
  const byZonaMap = new Map();
  const byDestMap = new Map();

  for (const r of activeCdm) {
    const inG = getGrams(r, 'quantitaIngresso');
    const caliG = getGrams(r, 'caliMorie');
    const outG = getGrams(r, 'quantitaUscita');
    const directSales = getRowCdmVenditeDiretteList(r);
    const directSoldG = directSales.reduce((acc, v) => acc + (v.quantitaGrams || 0), 0);

    const sp = ensureSpecie(r.specie);
    sp.partiteCdmCount += 1;
    sp.ricevutiCdmGrams += inG;
    sp.caliCdmGrams += caliG;
    sp.uscitaCdmGrams += outG;
    sp.vendutoDirettoCdmGrams += directSoldG;

    for (const v of directSales) {
      if (!v.destinatario && v.inlineDerived) continue;
      const rawDest =
        String(v.destinatario || 'Vendita diretta CDM (cliente non indicato)').trim() ||
        'Vendita diretta CDM (cliente non indicato)';
      const dKey = rawDest.toLowerCase();
      if (!byDestMap.has(dKey)) {
        byDestMap.set(dKey, {
          destinatario: rawDest,
          spedizioniCount: 0,
          ingressoGrams: 0,
          caliGrams: 0,
          confezionatoGrams: 0,
        });
      }
      const dEntry = byDestMap.get(dKey);
      dEntry.spedizioniCount += 1;
      dEntry.ingressoGrams += v.quantitaGrams || 0;
      dEntry.confezionatoGrams += v.quantitaGrams || 0;
    }

    const ym = /^\d{4}-\d{2}/.test(String(r.data || '')) ? r.data.slice(0, 7) : 'Senza data';
    const yy = /^\d{4}/.test(String(r.data || '')) ? r.data.slice(0, 4) : 'Senza data';

    for (const b of [ensurePeriodBucket(byMonthMap, ym), ensurePeriodBucket(byYearMap, yy)]) {
      b.ricevutiCdmGrams += inG;
      b.caliCdmGrams += caliG;
      b.uscitaCdmGrams += outG;
      addSpecieInPeriod(b, r.specie, 'ricevutiCdmGrams', inG);
      addSpecieInPeriod(b, r.specie, 'caliCdmGrams', caliG);
      addSpecieInPeriod(b, r.specie, 'uscitaCdmGrams', outG);
    }

    const cleanedFallbackNote = String(r.note || '')
      .replace(/^Rettifica\s+part\.\s+\S+\s*-\s*/i, '')
      .trim();
    const rawZona =
      String(r.zonaProduzione || cleanedFallbackNote || 'Non specificata').trim() || 'Non specificata';
    const zKey = rawZona.toLowerCase();
    if (!byZonaMap.has(zKey)) {
      const catMatch = zoneCatalog.find((z) => String(z.zona || '').toLowerCase() === zKey);
      byZonaMap.set(zKey, {
        zona: rawZona,
        fornitore: catMatch?.fornitore || '',
        classe: r.classeSanitaria || catMatch?.classePredefinita || '',
        partiteCount: 0,
        ricevutiGrams: 0,
        caliGrams: 0,
        uscitaGrams: 0,
      });
    }
    const zEntry = byZonaMap.get(zKey);
    zEntry.partiteCount += 1;
    zEntry.ricevutiGrams += inG;
    zEntry.caliGrams += caliG;
    zEntry.uscitaGrams += outG;
  }

  // 4) Riepilogo per Destinatario (CSM) + accumulo CSM per specie/mese/anno
  for (const r of activeCsm) {
    const inG = getGrams(r, 'quantitaIngresso');
    const caliG = getGrams(r, 'caliMorie');
    const confG = getGrams(r, 'pesoConfezionato');
    const drawnForQuad = inG > 0 ? inG : confG;

    const refCdm = normalizePartitaRef(r.partitaCdm).toLowerCase();
    const isLinkedToActiveCdm = Boolean(refCdm && activeCdmPartite.has(refCdm));

    const sp = ensureSpecie(r.specie);
    sp.spedizioniCsmCount += 1;
    sp.ingressoCsmGrams += inG;
    if (isLinkedToActiveCdm) {
      sp.speditoCsmCollegatoGrams += drawnForQuad;
    }
    sp.caliCsmGrams += caliG;
    sp.confezionatoCsmGrams += confG;

    const ym = /^\d{4}-\d{2}/.test(String(r.data || '')) ? r.data.slice(0, 7) : 'Senza data';
    const yy = /^\d{4}/.test(String(r.data || '')) ? r.data.slice(0, 4) : 'Senza data';

    for (const b of [ensurePeriodBucket(byMonthMap, ym), ensurePeriodBucket(byYearMap, yy)]) {
      b.ingressoCsmGrams += inG;
      b.caliCsmGrams += caliG;
      b.confezionatoCsmGrams += confG;
      addSpecieInPeriod(b, r.specie, 'ingressoCsmGrams', inG);
      addSpecieInPeriod(b, r.specie, 'caliCsmGrams', caliG);
      addSpecieInPeriod(b, r.specie, 'confezionatoCsmGrams', confG);
    }

    const rawDest = String(r.destinatario || 'Destinatario non specificato').trim() || 'Destinatario non specificato';
    const dKey = rawDest.toLowerCase();
    if (!byDestMap.has(dKey)) {
      byDestMap.set(dKey, {
        destinatario: rawDest,
        spedizioniCount: 0,
        ingressoGrams: 0,
        caliGrams: 0,
        confezionatoGrams: 0,
      });
    }
    const dEntry = byDestMap.get(dKey);
    dEntry.spedizioniCount += 1;
    dEntry.ingressoGrams += inG;
    dEntry.caliGrams += caliG;
    dEntry.confezionatoGrams += confG;
  }

  const perSpecie = [...bySpecieMap.values()]
    .map((s) => ({
      ...s,
      percCaloCdm: formatPercentIt(s.caliCdmGrams, s.ricevutiCdmGrams),
      percCaloCsm: formatPercentIt(s.caliCsmGrams, s.ingressoCsmGrams),
    }))
    .sort((a, b) => b.ricevutiCdmGrams + b.confezionatoCsmGrams - (a.ricevutiCdmGrams + a.confezionatoCsmGrams));

  const formatPeriodList = (map) =>
    [...map.values()]
      .sort((a, b) => b.periodo.localeCompare(a.periodo))
      .map((b) => ({
        periodo: b.periodo,
        ricevutiCdmGrams: b.ricevutiCdmGrams,
        caliCdmGrams: b.caliCdmGrams,
        uscitaCdmGrams: b.uscitaCdmGrams,
        percCaloCdm: formatPercentIt(b.caliCdmGrams, b.ricevutiCdmGrams),
        ingressoCsmGrams: b.ingressoCsmGrams,
        caliCsmGrams: b.caliCsmGrams,
        confezionatoCsmGrams: b.confezionatoCsmGrams,
        percCaloCsm: formatPercentIt(b.caliCsmGrams, b.ingressoCsmGrams),
        dettaglioSpecie: [...b.perSpecie.values()].map((sp) => ({
          ...sp,
          percCaloCdm: formatPercentIt(sp.caliCdmGrams, sp.ricevutiCdmGrams),
          percCaloCsm: formatPercentIt(sp.caliCsmGrams, sp.ingressoCsmGrams),
        })),
      }));

  const perDestinatario = [...byDestMap.values()]
    .map((d) => ({
      ...d,
      percCalo: formatPercentIt(d.caliGrams, d.ingressoGrams),
    }))
    .sort((a, b) => b.confezionatoGrams - a.confezionatoGrams);

  const perZona = [...byZonaMap.values()]
    .map((z) => ({
      ...z,
      percCalo: formatPercentIt(z.caliGrams, z.ricevutiGrams),
    }))
    .sort((a, b) => b.ricevutiGrams - a.ricevutiGrams);

  const totRicevutiCdm = perSpecie.reduce((a, s) => a + s.ricevutiCdmGrams, 0);
  const totCaliCdm = perSpecie.reduce((a, s) => a + s.caliCdmGrams, 0);
  const totUscitaCdm = perSpecie.reduce((a, s) => a + s.uscitaCdmGrams, 0);
  const totVendutoDirettoCdm = perSpecie.reduce((a, s) => a + s.vendutoDirettoCdmGrams, 0);
  const totSpeditoCollegato = perSpecie.reduce((a, s) => a + s.speditoCsmCollegatoGrams, 0);
  const totIngressoCsm = perSpecie.reduce((a, s) => a + s.ingressoCsmGrams, 0);
  const totCaliCsm = perSpecie.reduce((a, s) => a + s.caliCsmGrams, 0);
  const totConfezionatoCsm = perSpecie.reduce((a, s) => a + s.confezionatoCsmGrams, 0);

  // Quadratura sullo stesso perimetro per garantire identità matematica
  const quad = computeQuadratura(rangeCdm, rangeCsm);

  return {
    filtroPeriodo: { from, to },
    escluseAnnullate: {
      cdm: escluseAnnullateCdm,
      csm: escluseAnnullateCsm,
      totale: escluseAnnullateCdm + escluseAnnullateCsm,
    },
    totali: {
      ricevutiCdmGrams: totRicevutiCdm,
      caliCdmGrams: totCaliCdm,
      uscitaCdmGrams: totUscitaCdm,
      vendutoDirettoCdmGrams: totVendutoDirettoCdm,
      percCaloCdm: formatPercentIt(totCaliCdm, totRicevutiCdm),
      speditoCsmCollegatoGrams: totSpeditoCollegato,
      giacenzaResiduaCdmGrams: totUscitaCdm - totVendutoDirettoCdm - totSpeditoCollegato,
      ingressoCsmGrams: totIngressoCsm,
      caliCsmGrams: totCaliCsm,
      confezionatoCsmGrams: totConfezionatoCsm,
      percCaloCsm: formatPercentIt(totCaliCsm, totIngressoCsm),
      coincideConQuadratura:
        totUscitaCdm === quad.riepilogo.totaleUscitaCdmGrams &&
        totVendutoDirettoCdm === quad.riepilogo.totaleVendutoDirettoCdmGrams &&
        totSpeditoCollegato === quad.riepilogo.totaleSpeditoCsmCollegatoGrams &&
        totUscitaCdm - totVendutoDirettoCdm - totSpeditoCollegato ===
          quad.riepilogo.totaleGiacenzaResiduaGrams,
    },
    perSpecie,
    mensile: formatPeriodList(byMonthMap),
    annuale: formatPeriodList(byYearMap),
    perDestinatario,
    perZona,
  };
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Genera un grafico SVG puro (senza librerie esterne) con i Kg per specie (Uscita CDM vs Spedito CSM).
 */
export function generateStatsSvg(stats) {
  const items = (stats?.perSpecie || []).slice(0, 10);
  if (items.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 110" width="100%" height="110">
      <rect width="680" height="110" rx="8" fill="#f8fafc" stroke="#cbd5e1"/>
      <text x="340" y="60" text-anchor="middle" fill="#64748b" font-family="Segoe UI, sans-serif" font-size="13">Nessun dato attivo nel periodo selezionato</text>
    </svg>`;
  }

  const maxGrams = Math.max(
    1000,
    ...items.map((x) => Math.max(x.uscitaCdmGrams, x.confezionatoCsmGrams))
  );

  const rowH = 38;
  const topPad = 42;
  const height = topPad + items.length * rowH + 18;
  const labelW = 155;
  const barMaxW = 395;

  const bars = items
    .map((it, idx) => {
      const y = topPad + idx * rowH;
      const wCdm = Math.round((it.uscitaCdmGrams / maxGrams) * barMaxW);
      const wCsm = Math.round((it.confezionatoCsmGrams / maxGrams) * barMaxW);
      return `
      <g transform="translate(0, ${y})">
        <text x="${labelW - 8}" y="15" text-anchor="end" fill="#0f172a" font-family="Segoe UI, sans-serif" font-size="11.5" font-weight="600">${escapeXml(it.specie.slice(0, 22))}</text>
        <rect x="${labelW}" y="2" width="${Math.max(2, wCdm)}" height="11" rx="3" fill="#0284c7" />
        <text x="${labelW + wCdm + 6}" y="11" fill="#0369a1" font-family="Segoe UI, sans-serif" font-size="10">${escapeXml(formatGramsToIt(it.uscitaCdmGrams))} Kg CDM</text>
        <rect x="${labelW}" y="16" width="${Math.max(2, wCsm)}" height="11" rx="3" fill="#0f766e" />
        <text x="${labelW + wCsm + 6}" y="25" fill="#0f766e" font-family="Segoe UI, sans-serif" font-size="10">${escapeXml(formatGramsToIt(it.confezionatoCsmGrams))} Kg CSM</text>
      </g>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 ${height}" width="100%" height="${height}">
    <rect width="680" height="${height}" rx="8" fill="#ffffff" stroke="#e2e8f0"/>
    <text x="14" y="24" fill="#0f172a" font-family="Segoe UI, sans-serif" font-size="12.5" font-weight="700">Confronto Quantità per Specie (Kg netti attivi)</text>
    <rect x="430" y="14" width="12" height="10" rx="2" fill="#0284c7"/>
    <text x="446" y="23" fill="#334155" font-family="Segoe UI, sans-serif" font-size="11">Uscita CDM</text>
    <rect x="530" y="14" width="12" height="10" rx="2" fill="#0f766e"/>
    <text x="546" y="23" fill="#334155" font-family="Segoe UI, sans-serif" font-size="11">Confezionato CSM</text>
    ${bars}
  </svg>`;
}
