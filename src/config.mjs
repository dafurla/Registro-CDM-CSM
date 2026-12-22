import fs from 'fs';
import path from 'path';
import net from 'net';
import { DEFAULT_DATA_DIR, atomicWriteText, atomicWriteTextSync } from './store.mjs';
import { normalizeForzaturaPolicyConfig } from './forzatura.mjs';
import { MAX_SAFE_KG } from './numbers.mjs';
import { DEFAULT_PLAUSIBILITY_MAX_KG } from './validation.mjs';

/**
 * Vincolo inderogabile 1: il bollo CE nell'ovale è sempre e solo "UE IT/41 CDM".
 */
export const IMMUTABLE_BOLLO_CE = 'UE IT/41 CDM';

export const HISTORICAL_VETERINARIO = Object.freeze({
  qualifica: "Visto: Il sostituto Direttore dell'U.O.C. SVET-B",
  ente: 'AULSS 3 SERENISSIMA',
  nome: 'Dott. Dario Pandolfo',
});

export function createDefaultConfig() {
  return {
    schemaVersion: 1,
    bolloCe: IMMUTABLE_BOLLO_CE,
    azienda: {
      ragioneSociale: 'C.L.A.M. Soc. Coop.',
      sottotitolo: 'Cooperativa Lagunare Allevatori Molluschi',
      sedi: [
        {
          nome: 'Sede Principale CDM / CSM',
          indirizzo: '30015 Chioggia (VE) - Località Saloni, 60',
          telefono: '041 5500100',
          fax: '041 5506648',
        },
        {
          nome: 'Mercato Ittico Chioggia',
          indirizzo: "Mercato Ittico all'ingrosso Chioggia - Box 32",
          telefono: '041 5500166',
          fax: '',
        },
        {
          nome: 'Filiale di Vicenza',
          indirizzo: 'c/o Mercato Ortofrutticolo - Vicenza',
          telefono: '0444 962562',
          fax: '',
        },
        {
          nome: 'Filiale di Bologna',
          indirizzo: 'Via P. Canali, 1 - Bologna',
          telefono: '051 2863551',
          fax: '',
        },
      ],
    },
    veterinario: {
      qualifica: HISTORICAL_VETERINARIO.qualifica,
      ente: HISTORICAL_VETERINARIO.ente,
      nome: HISTORICAL_VETERINARIO.nome,
    },
    registri: {
      cdm: {
        numeroRegistro: 1,
        annoApertura: 2026,
        paginePerVolume: 100,
        numerazioneNuovoVolume: 'riparti_da_1', // 'riparti_da_1' | 'continua'
      },
      csm: {
        numeroRegistro: 1,
        annoApertura: 2026,
        paginePerVolume: 100,
        numerazioneNuovoVolume: 'riparti_da_1', // 'riparti_da_1' | 'continua'
      },
    },
    rete: {
      abilitaLan: false,
      lanBindHost: '0.0.0.0',
      portaPreferita: 3456,
      richiediAutenticazione: false,
      consentiHttpInChiaro: false,
      sessioneDurataOre: 12,
      sessioneInattivitaMinuti: 30,
      https: {
        abilitato: false,
        certPath: '',
        keyPath: '',
      },
    },
    forzatura: {
      ruoliAutorizzati: ['admin'],
      doppioConsenso: {
        abilitato: false,
        minutiValidita: 10,
      },
    },
    backup: {
      intervalloIntradayMinuti: 10,
      maxIntraday: 48,
      maxGiornalieri: 30,
      maxPreOperazione: 20,
      cartellaEsterna: '',
    },
    validazione: {
      sogliaPlausibilitaKg: DEFAULT_PLAUSIBILITY_MAX_KG,
    },
  };
}

/**
 * Verifica se il blocco del veterinario coincide esattamente con quello storico del tracciato Clodia Print.
 */
export function isDefaultHistoricalVeterinario(vet) {
  if (!vet) return true;
  const norm = (s) => String(s ?? '').replace(/[\u2018\u2019`]/g, "'").trim();
  return (
    norm(vet.qualifica) === norm(HISTORICAL_VETERINARIO.qualifica) &&
    norm(vet.ente) === norm(HISTORICAL_VETERINARIO.ente) &&
    norm(vet.nome) === norm(HISTORICAL_VETERINARIO.nome)
  );
}

/**
 * Normalizza e valida un oggetto config.json restituendo { ok, errors, config }.
 */
export function validateAndNormalizeConfig(input = {}, baseConfig = createDefaultConfig()) {
  const errors = {};
  const defaults = createDefaultConfig();

  const mergedAzienda = {
    ...defaults.azienda,
    ...(baseConfig?.azienda || {}),
    ...(input?.azienda || {}),
  };
  const ragioneSociale = String(mergedAzienda.ragioneSociale ?? '').trim();
  const sottotitolo = String(mergedAzienda.sottotitolo ?? '').trim();
  if (ragioneSociale.length < 2 || ragioneSociale.length > 120) {
    errors['azienda.ragioneSociale'] = 'La ragione sociale è obbligatoria (2–120 caratteri).';
  }

  const rawSedi = Array.isArray(input?.azienda?.sedi)
    ? input.azienda.sedi
    : Array.isArray(baseConfig?.azienda?.sedi)
      ? baseConfig.azienda.sedi
      : defaults.azienda.sedi;

  const sedi = rawSedi
    .map((s) => ({
      nome: String(s?.nome ?? '').trim(),
      indirizzo: String(s?.indirizzo ?? '').trim(),
      telefono: String(s?.telefono ?? '').trim(),
      fax: String(s?.fax ?? '').trim(),
    }))
    .filter((s) => s.nome || s.indirizzo || s.telefono);

  if (sedi.length === 0) {
    errors['azienda.sedi'] = 'Inserisci almeno la sede principale aziendale.';
  } else {
    sedi.forEach((s, idx) => {
      if (!s.indirizzo) {
        errors[`azienda.sedi.${idx}`] = `Indirizzo mancante per la sede "${s.nome || idx + 1}".`;
      }
    });
  }

  const mergedVet = {
    ...defaults.veterinario,
    ...(baseConfig?.veterinario || {}),
    ...(input?.veterinario || {}),
  };
  const veterinario = {
    qualifica: String(mergedVet.qualifica ?? '').trim(),
    ente: String(mergedVet.ente ?? '').trim(),
    nome: String(mergedVet.nome ?? '').trim(),
  };
  if (veterinario.nome.length < 3 || veterinario.nome.length > 90) {
    errors['veterinario.nome'] = 'Inserisci il nome del Veterinario Ufficiale (3–90 caratteri).';
  }
  if (veterinario.qualifica.length < 3 || veterinario.qualifica.length > 120) {
    errors['veterinario.qualifica'] = 'Inserisci la qualifica / visto del Veterinario Ufficiale (3–120 caratteri).';
  }
  if (veterinario.ente.length > 90) {
    errors['veterinario.ente'] = "Il nome dell'Ente/ULSS non può superare 90 caratteri.";
  }

  const registri = {};
  for (const reg of ['cdm', 'csm']) {
    const src = {
      ...defaults.registri[reg],
      ...(baseConfig?.registri?.[reg] || {}),
      ...(input?.registri?.[reg] || {}),
    };
    const numeroRegistro = Number(src.numeroRegistro);
    const annoApertura = Number(src.annoApertura);
    const paginePerVolume = Number(src.paginePerVolume);
    const numerazioneNuovoVolume =
      src.numerazioneNuovoVolume === 'continua' ? 'continua' : 'riparti_da_1';

    if (!Number.isInteger(numeroRegistro) || numeroRegistro < 1 || numeroRegistro > 9999) {
      errors[`registri.${reg}.numeroRegistro`] = `Numero registro ${reg.toUpperCase()} non valido (intero 1–9999).`;
    }
    if (!Number.isInteger(annoApertura) || annoApertura < 2000 || annoApertura > 2100) {
      errors[`registri.${reg}.annoApertura`] = `Anno di apertura ${reg.toUpperCase()} non valido (2000–2100).`;
    }
    if (!Number.isInteger(paginePerVolume) || paginePerVolume < 1 || paginePerVolume > 2000) {
      errors[`registri.${reg}.paginePerVolume`] = `Numero pagine volume ${reg.toUpperCase()} non valido (1–2000).`;
    }

    registri[reg] = {
      numeroRegistro: Number.isInteger(numeroRegistro) ? numeroRegistro : 1,
      annoApertura: Number.isInteger(annoApertura) ? annoApertura : 2026,
      paginePerVolume: Number.isInteger(paginePerVolume) ? paginePerVolume : 100,
      numerazioneNuovoVolume,
    };
  }

  const srcRete = {
    ...defaults.rete,
    ...(baseConfig?.rete || {}),
    ...(input?.rete || {}),
  };
  const srcHttps = {
    ...defaults.rete.https,
    ...(baseConfig?.rete?.https || {}),
    ...(input?.rete?.https || {}),
  };
  const abilitaLan = Boolean(srcRete.abilitaLan);
  const consentiHttpInChiaro = Boolean(srcRete.consentiHttpInChiaro);
  const lanBindHost = String(srcRete.lanBindHost || '0.0.0.0').trim() || '0.0.0.0';
  const portaPreferita = Number(srcRete.portaPreferita) || 3456;
  const sessioneDurataOre = Math.max(1, Math.min(168, Number(srcRete.sessioneDurataOre) || 12));
  const rawIdleMin = Number(srcRete.sessioneInattivitaMinuti);
  const sessioneInattivitaMinuti =
    Number.isFinite(rawIdleMin) && rawIdleMin >= 1
      ? Math.max(1, Math.min(1440, Math.round(rawIdleMin)))
      : 30;
  const httpsAbilitato = Boolean(srcHttps.abilitato);
  const certPath = String(srcHttps.certPath ?? '').trim();
  const keyPath = String(srcHttps.keyPath ?? '').trim();

  if (!Number.isInteger(portaPreferita) || portaPreferita < 1024 || portaPreferita > 65535) {
    errors['rete.portaPreferita'] = 'La porta di rete deve essere un intero compreso tra 1024 e 65535.';
  }
  if (net.isIP(lanBindHost) === 0) {
    errors['rete.lanBindHost'] =
      'Indirizzo IP di ascolto LAN non valido (usa 0.0.0.0 o un indirizzo IP valido della scheda di rete).';
  }
  if (httpsAbilitato && (!certPath || !keyPath)) {
    errors['rete.https'] =
      'Con HTTPS abilitato devi specificare sia il percorso del certificato TLS (certPath) sia quello della chiave privata (keyPath).';
  } else if (abilitaLan && !httpsAbilitato && !consentiHttpInChiaro) {
    errors['rete.https'] =
      'In modalità LAN con autenticazione è obbligatorio abilitare HTTPS con certificato e chiave validi per proteggere password e sessioni in rete (salvo eccezione esplicita sconsigliata rete.consentiHttpInChiaro: true).';
  }

  const rete = {
    abilitaLan,
    lanBindHost,
    portaPreferita,
    // Se la LAN viene abilitata, l'autenticazione è obbligatoria per sicurezza
    richiediAutenticazione: abilitaLan ? true : Boolean(srcRete.richiediAutenticazione),
    consentiHttpInChiaro,
    sessioneDurataOre,
    sessioneInattivitaMinuti,
    https: {
      abilitato: httpsAbilitato,
      certPath,
      keyPath,
    },
  };

  const forzatura = normalizeForzaturaPolicyConfig(
    input?.forzatura,
    baseConfig?.forzatura || defaults.forzatura
  );

  const srcBackup = {
    ...defaults.backup,
    ...(baseConfig?.backup || {}),
    ...(input?.backup || {}),
  };
  const intervalloIntradayMinuti = Number(srcBackup.intervalloIntradayMinuti);
  const maxIntraday = Number(srcBackup.maxIntraday);
  const maxGiornalieri = Number(srcBackup.maxGiornalieri);
  const maxPreOperazione = Number(srcBackup.maxPreOperazione);
  const cartellaEsterna = String(srcBackup.cartellaEsterna ?? '').trim();

  if (
    !Number.isInteger(intervalloIntradayMinuti) ||
    intervalloIntradayMinuti < 1 ||
    intervalloIntradayMinuti > 1440
  ) {
    errors['backup.intervalloIntradayMinuti'] =
      'L’intervallo minimo degli snapshot intraday deve essere un intero tra 1 e 1440 minuti.';
  }
  if (!Number.isInteger(maxIntraday) || maxIntraday < 1 || maxIntraday > 500) {
    errors['backup.maxIntraday'] = 'Il numero massimo di snapshot intraday deve essere compreso tra 1 e 500.';
  }
  if (!Number.isInteger(maxGiornalieri) || maxGiornalieri < 1 || maxGiornalieri > 365) {
    errors['backup.maxGiornalieri'] = 'Il numero massimo di backup giornalieri deve essere compreso tra 1 e 365.';
  }
  if (!Number.isInteger(maxPreOperazione) || maxPreOperazione < 1 || maxPreOperazione > 200) {
    errors['backup.maxPreOperazione'] =
      'Il numero massimo di backup pre-operazione deve essere compreso tra 1 e 200.';
  }
  if (cartellaEsterna.includes('\0') || cartellaEsterna.length > 512) {
    errors['backup.cartellaEsterna'] = 'Percorso cartella di backup esterna non valido.';
  }

  const backup = {
    intervalloIntradayMinuti: Number.isInteger(intervalloIntradayMinuti)
      ? Math.max(1, Math.min(1440, intervalloIntradayMinuti))
      : defaults.backup.intervalloIntradayMinuti,
    maxIntraday: Number.isInteger(maxIntraday)
      ? Math.max(1, Math.min(500, maxIntraday))
      : defaults.backup.maxIntraday,
    maxGiornalieri: Number.isInteger(maxGiornalieri)
      ? Math.max(1, Math.min(365, maxGiornalieri))
      : defaults.backup.maxGiornalieri,
    maxPreOperazione: Number.isInteger(maxPreOperazione)
      ? Math.max(1, Math.min(200, maxPreOperazione))
      : defaults.backup.maxPreOperazione,
    cartellaEsterna: cartellaEsterna.includes('\0') ? '' : cartellaEsterna.slice(0, 512),
  };

  const srcValidazione = {
    ...defaults.validazione,
    ...(baseConfig?.validazione || {}),
    ...(input?.validazione || {}),
  };
  const rawSogliaPlaus = Number(srcValidazione.sogliaPlausibilitaKg);
  if (!Number.isInteger(rawSogliaPlaus) || rawSogliaPlaus < 1 || rawSogliaPlaus > MAX_SAFE_KG) {
    errors['validazione.sogliaPlausibilitaKg'] =
      `La soglia di plausibilità per riga deve essere un intero compreso tra 1 e ${MAX_SAFE_KG} Kg.`;
  }
  const validazione = {
    sogliaPlausibilitaKg:
      Number.isInteger(rawSogliaPlaus) && rawSogliaPlaus >= 1 && rawSogliaPlaus <= MAX_SAFE_KG
        ? rawSogliaPlaus
        : defaults.validazione.sogliaPlausibilitaKg,
  };

  const config = {
    schemaVersion: 1,
    bolloCe: IMMUTABLE_BOLLO_CE, // Mai modificabile (Vincolo 1)
    azienda: {
      ragioneSociale,
      sottotitolo,
      sedi,
    },
    veterinario,
    registri,
    rete,
    forzatura,
    backup,
    validazione,
  };

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    config,
  };
}

export function loadConfigSync(dataDir = DEFAULT_DATA_DIR) {
  const cfgPath = path.join(dataDir, 'config.json');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  if (!fs.existsSync(cfgPath)) {
    const def = createDefaultConfig();
    atomicWriteTextSync(cfgPath, JSON.stringify(def, null, 2) + '\n');
    return def;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const { config } = validateAndNormalizeConfig(raw, createDefaultConfig());
    return config;
  } catch {
    return createDefaultConfig();
  }
}

export async function saveConfig(configObj, dataDir = DEFAULT_DATA_DIR) {
  const cfgPath = path.join(dataDir, 'config.json');
  const toWrite = {
    ...configObj,
    bolloCe: IMMUTABLE_BOLLO_CE,
  };
  await atomicWriteText(cfgPath, JSON.stringify(toWrite, null, 2) + '\n');
  return toWrite;
}
