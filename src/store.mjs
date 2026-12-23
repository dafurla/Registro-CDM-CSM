import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_DATA_DIR = path.resolve(__dirname, '..', 'data');
export const MAX_DAILY_BACKUPS = 30;
export const MAX_INTRADAY_BACKUPS = 48;
export const DEFAULT_INTRADAY_INTERVAL_MINUTES = 10;
export const MAX_PRE_BACKUPS = 20;
export const EXTERNAL_BACKUP_META_FILE = '.external_backup_status.json';

let tmpCounter = 0;
const storeLocks = new Map();
const lockContext = new AsyncLocalStorage();

const DEFAULT_SPECIE = [
  'Vongole Veraci',
  'Vongole',
  'Cozze',
  'Fasolari',
  'Ostriche',
  'Tartufi',
  'Ricci',
  'Cannelli',
  'Bulli',
  'Capesante',
  'Canestrelli',
  'Cuori',
  'Telline',
  'Lumache di mare',
];

const DEFAULT_DESTINATARI = [
  'Mercato Ittico Chioggia - Box 32',
  'Filiale di Vicenza c/o Mercato Ortofrutticolo',
  'Filiale di Bologna - Via P. Canali, 1',
];

export const DEFAULT_PROFILI_STAMPANTE = [
  {
    id: 'std-a3',
    nome: 'Standard A3 (0 mm, 100%)',
    formatoCarta: 'a3',
    offsetMmX: 0,
    offsetMmY: 0,
    scalaPercent: 100,
  },
  {
    id: 'std-a4',
    nome: 'Standard A4 (0 mm, 100%)',
    formatoCarta: 'a4',
    offsetMmX: 0,
    offsetMmY: 0,
    scalaPercent: 100,
  },
];

export const DEFAULT_FORNITORI_ZONE = [
  { id: 'fz-1', fornitore: 'C.L.A.M. Soc. Coop.', zona: 'Laguna di Chioggia', classePredefinita: 'B', attivo: true },
  { id: 'fz-2', fornitore: 'Produttori Adriatico', zona: 'Adriatico Settentrionale', classePredefinita: 'A', attivo: true },
  { id: 'fz-3', fornitore: 'Consorzio Delta', zona: 'Sacca di Scardovari', classePredefinita: 'B', attivo: true },
];

export const DEFAULT_SIGLE_DDR = [
  { id: 'sig-ddt', sigla: 'DDT', descrizione: 'Vendita diretta con Documento di Trasporto (DdT)', attivo: true },
  { id: 'sig-ft', sigla: 'FT', descrizione: 'Vendita diretta con Fattura accompagnatoria / vendita', attivo: true },
  { id: 'sig-cl', sigla: 'CL', descrizione: 'DdR C.L.A.M. Soc. Coop. - Chioggia (invio a CSM)', attivo: true },
  { id: 'sig-ve', sigla: 'VE', descrizione: 'Compartimento Venezia / Chioggia', attivo: true },
  { id: 'sig-ro', sigla: 'RO', descrizione: 'Provincia di Rovigo / Delta Po', attivo: true },
  { id: 'sig-fe', sigla: 'FE', descrizione: 'Provincia di Ferrara / Goro', attivo: true },
  { id: 'sig-fr', sigla: 'FR', descrizione: 'Provenienza Francia / UE', attivo: true },
];

export function formatDestinatarioDisplay(item) {
  if (!item) return '';
  const n = String(item.nome ?? '').trim();
  const ind = String(item.indirizzo ?? '').trim();
  return ind ? `${n} - ${ind}` : n;
}

export function syncCatalogsAndFlatArrays(parsed) {
  if (!parsed.catalogs || typeof parsed.catalogs !== 'object') {
    parsed.catalogs = {};
  }

  // Specie
  if (!Array.isArray(parsed.catalogs.specie)) {
    parsed.catalogs.specie = (parsed.specie || DEFAULT_SPECIE).map((nome, idx) => ({
      id: `sp-${idx + 1}`,
      nome: String(nome).trim(),
      attivo: true,
    }));
  } else {
    // Aggiungi eventuali specie presenti nell'array piatto ma non ancora nel catalogo
    for (const s of parsed.specie || []) {
      const clean = String(s).trim();
      if (clean && !parsed.catalogs.specie.some((x) => x.nome.toLowerCase() === clean.toLowerCase())) {
        parsed.catalogs.specie.push({ id: crypto.randomUUID(), nome: clean, attivo: true });
      }
    }
  }
  parsed.specie = parsed.catalogs.specie.filter((x) => x.attivo !== false).map((x) => x.nome);

  // Destinatari (con indirizzo separato)
  if (!Array.isArray(parsed.catalogs.destinatari)) {
    parsed.catalogs.destinatari = (parsed.destinatari || DEFAULT_DESTINATARI).map((full, idx) => {
      const s = String(full).trim();
      const dashIdx = s.indexOf(' - ');
      const nome = dashIdx !== -1 ? s.slice(0, dashIdx).trim() : s;
      const indirizzo = dashIdx !== -1 ? s.slice(dashIdx + 3).trim() : '';
      return { id: `dest-${idx + 1}`, nome, indirizzo, attivo: true };
    });
  } else {
    for (const d of parsed.destinatari || []) {
      const clean = String(d).trim();
      if (
        clean &&
        !parsed.catalogs.destinatari.some((x) => formatDestinatarioDisplay(x).toLowerCase() === clean.toLowerCase())
      ) {
        const dashIdx = clean.indexOf(' - ');
        parsed.catalogs.destinatari.push({
          id: crypto.randomUUID(),
          nome: dashIdx !== -1 ? clean.slice(0, dashIdx).trim() : clean,
          indirizzo: dashIdx !== -1 ? clean.slice(dashIdx + 3).trim() : '',
          attivo: true,
        });
      }
    }
  }
  parsed.destinatari = parsed.catalogs.destinatari
    .filter((x) => x.attivo !== false)
    .map(formatDestinatarioDisplay);

  // Fornitori / Zone di produzione
  if (!Array.isArray(parsed.catalogs.fornitoriZone)) {
    parsed.catalogs.fornitoriZone = structuredClone(DEFAULT_FORNITORI_ZONE);
  }

  // Sigle DdR
  if (!Array.isArray(parsed.catalogs.sigleDdr)) {
    parsed.catalogs.sigleDdr = structuredClone(DEFAULT_SIGLE_DDR);
  }

  return parsed;
}

export function formatLocalDateYmd(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatLocalTimestampCompact(date = new Date()) {
  const ymd = formatLocalDateYmd(date);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${ymd}_${hh}${mm}${ss}`;
}

export function normalizeStoreShape(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Struttura archivio JSON non valida (atteso oggetto radice)');
  }
  if (!Array.isArray(parsed.cdmRows)) parsed.cdmRows = [];
  if (!Array.isArray(parsed.csmRows)) parsed.csmRows = [];
  if (!Array.isArray(parsed.specie)) parsed.specie = [...DEFAULT_SPECIE];
  if (!Array.isArray(parsed.destinatari)) parsed.destinatari = [...DEFAULT_DESTINATARI];
  if (!Array.isArray(parsed.duratePredefinite)) {
    parsed.duratePredefinite = ['12 ore', '18 ore', '24 ore', '36 ore', '48 ore'];
  }
  if (!Array.isArray(parsed.operatori)) {
    parsed.operatori = [];
  }
  if (!Array.isArray(parsed.profiliStampante)) {
    parsed.profiliStampante = structuredClone(DEFAULT_PROFILI_STAMPANTE);
  }
  if (!Array.isArray(parsed.volumes)) {
    parsed.volumes = [];
  }
  parsed.demoMode = Boolean(parsed.demoMode);
  syncCatalogsAndFlatArrays(parsed);
  const defaultSettings = createDefaultSettings();
  parsed.settings = {
    cdm: { ...defaultSettings.cdm, ...(parsed.settings?.cdm || {}) },
    csm: { ...defaultSettings.csm, ...(parsed.settings?.csm || {}) },
    general: { ...defaultSettings.general, ...(parsed.settings?.general || {}) },
    quadratura: { ...defaultSettings.quadratura, ...(parsed.settings?.quadratura || {}) },
  };
  return parsed;
}

function createDefaultSettings() {
  return {
    cdm: {
      layoutMode: 'modulo_a3',
      includeCover: true,
      daPag: '1',
      aPag: '100',
      startPageNumber: 1,
      showPageNumbers: true,
      minTablePages: 1,
      offsetMmX: 0,
      offsetMmY: 0,
      scalaPercent: 100,
      profiloStampanteId: '',
      textColor: 'black',
      defaultAlCsm: '',
      defaultDdrUscitaSigla: '',
    },
    csm: {
      layoutMode: 'modulo_a3',
      includeCover: true,
      daPag: '1',
      aPag: '100',
      startPageNumber: 1,
      showPageNumbers: true,
      minTablePages: 1,
      offsetMmX: 0,
      offsetMmY: 0,
      scalaPercent: 100,
      profiloStampanteId: '',
      textColor: 'black',
    },
    general: {
      consentiDateFuture: false,
    },
    quadratura: {
      sogliaGiorniGiacenza: 5,
    },
  };
}

export function isDemoModeRequested({
  demo = undefined,
  argv = process.argv,
  env = process.env,
} = {}) {
  if (typeof demo === 'boolean') return demo;
  if (Array.isArray(argv) && argv.includes('--demo')) return true;
  const envVal = String(env?.CLAM_DEMO ?? '').trim().toLowerCase();
  return envVal === '1' || envVal === 'true';
}

export function createInitialData({ demo = false } = {}) {
  const useDemo = Boolean(demo);
  if (!useDemo) {
    return {
      version: 1,
      demoMode: false,
      updatedAt: new Date().toISOString(),
      specie: [...DEFAULT_SPECIE],
      destinatari: [...DEFAULT_DESTINATARI],
      duratePredefinite: ['12 ore', '18 ore', '24 ore', '36 ore', '48 ore'],
      settings: createDefaultSettings(),
      cdmRows: [],
      csmRows: [],
    };
  }

  const today = formatLocalDateYmd(new Date());
  const yy = today.slice(2, 4);
  return {
    version: 1,
    demoMode: true,
    updatedAt: new Date().toISOString(),
    specie: [...DEFAULT_SPECIE],
    destinatari: [...DEFAULT_DESTINATARI],
    duratePredefinite: ['12 ore', '18 ore', '24 ore', '36 ore', '48 ore'],
    settings: createDefaultSettings(),
    cdmRows: [
      {
        id: crypto.randomUUID(),
        partita: `DEMO-001/${yy}`,
        data: today,
        ddtIngresso: '412',
        ddrIngressoSigla: 'VE',
        ddrIngressoNum: '1084',
        specie: 'Vongole Veraci',
        quantitaIngresso: '1200',
        numVasche: '1-2',
        durataDepurazione: '18 ore',
        caliMorie: '35',
        quantitaUscita: '1165',
        alCsmNum: 'IT 41',
        alCdmNum: '',
        ddrUscitaSigla: 'CL',
        ddrUscitaNum: '501',
        note: '[DEMO] Laguna di Chioggia - Zona B',
      },
      {
        id: crypto.randomUUID(),
        partita: `DEMO-002/${yy}`,
        data: today,
        ddtIngresso: '415',
        ddrIngressoSigla: 'VE',
        ddrIngressoNum: '1089',
        specie: 'Cozze',
        quantitaIngresso: '2500',
        numVasche: '3-4-5',
        durataDepurazione: '12 ore',
        caliMorie: '80',
        quantitaUscita: '2420',
        alCsmNum: 'IT 41',
        alCdmNum: '',
        ddrUscitaSigla: 'CL',
        ddrUscitaNum: '502',
        note: '[DEMO] Allevamento Adriatico',
      },
      {
        id: crypto.randomUUID(),
        partita: `DEMO-003/${yy}`,
        data: today,
        ddtIngresso: '',
        ddrIngressoSigla: 'VE',
        ddrIngressoNum: '1095',
        specie: 'Fasolari',
        quantitaIngresso: '450,5',
        numVasche: '6',
        durataDepurazione: '24 ore',
        caliMorie: '12,5',
        quantitaUscita: '438',
        alCsmNum: 'IT 41',
        alCdmNum: '',
        ddrUscitaSigla: 'CL',
        ddrUscitaNum: '503',
        note: '[DEMO] Controllo sanitario regolare',
      },
    ],
    csmRows: [
      {
        id: crypto.randomUUID(),
        partita: `DEMO-S-001/${yy}`,
        data: today,
        ddtIngresso: '',
        ddrIngressoSigla: 'CL',
        ddrIngressoNum: '501',
        partitaCdm: `DEMO-001/${yy}`,
        specie: 'Vongole Veraci',
        quantitaIngresso: '1165',
        caliMorie: '15',
        pesoConfezionato: '1150',
        ddtUscita: '1820',
        destinatario: 'Mercato Ittico Chioggia - Box 32',
        note: '[DEMO] Retine da 1 Kg e 5 Kg',
      },
      {
        id: crypto.randomUUID(),
        partita: `DEMO-S-002/${yy}`,
        data: today,
        ddtIngresso: '892',
        ddrIngressoSigla: 'FR',
        ddrIngressoNum: '334',
        partitaCdm: '-',
        specie: 'Ostriche',
        quantitaIngresso: '300',
        caliMorie: '4',
        pesoConfezionato: '296',
        ddtUscita: '1821',
        destinatario: 'Filiale di Bologna - Via P. Canali, 1',
        note: '[DEMO] Cassette legno x24',
      },
      {
        id: crypto.randomUUID(),
        partita: `DEMO-S-003/${yy}`,
        data: today,
        ddtIngresso: '904',
        ddrIngressoSigla: 'VE',
        ddrIngressoNum: '1102',
        partitaCdm: '-',
        specie: 'Cannelli',
        quantitaIngresso: '180',
        caliMorie: '5',
        pesoConfezionato: '175',
        ddtUscita: '1822',
        destinatario: 'Filiale di Vicenza c/o Mercato Ortofrutticolo',
        note: '[DEMO] Mazzi da 0,5 Kg',
      },
      {
        id: crypto.randomUUID(),
        partita: `DEMO-S-004/${yy}`,
        data: today,
        ddtIngresso: '910',
        ddrIngressoSigla: 'VE',
        ddrIngressoNum: '1108',
        partitaCdm: '-',
        specie: 'Tartufi',
        quantitaIngresso: '95',
        caliMorie: '2',
        pesoConfezionato: '93',
        ddtUscita: '1823',
        destinatario: 'Mercato Ittico Chioggia - Box 32',
        note: '[DEMO] Prodotto vivo selezionato',
      },
    ],
  };
}

function makeTempPath(targetFile) {
  const dir = path.dirname(targetFile);
  const base = path.basename(targetFile);
  return path.join(dir, `.${base}.${process.pid}.${Date.now()}.${++tmpCounter}.tmp`);
}

export function atomicWriteTextSync(targetFile, content) {
  const dir = path.dirname(targetFile);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpFile = makeTempPath(targetFile);
  let fd = null;
  try {
    fd = fs.openSync(tmpFile, 'w');
    const buf = Buffer.from(content, 'utf8');
    fs.writeSync(fd, buf, 0, buf.length, 0);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpFile, targetFile);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {}
    throw err;
  }
}

export async function atomicWriteText(targetFile, content) {
  const dir = path.dirname(targetFile);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmpFile = makeTempPath(targetFile);
  let fh = null;
  try {
    fh = await fs.promises.open(tmpFile, 'w');
    const buf = Buffer.from(content, 'utf8');
    await fh.writeFile(buf);
    await fh.sync();
    await fh.close();
    fh = null;

    // Su Windows un antivirus può tenere aperto il file destinazione per pochi ms
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await fs.promises.rename(tmpFile, targetFile);
        lastErr = null;
        break;
      } catch (renameErr) {
        lastErr = renameErr;
        if ((renameErr.code === 'EPERM' || renameErr.code === 'EBUSY' || renameErr.code === 'EACCES') && attempt < 3) {
          await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
          continue;
        }
        throw renameErr;
      }
    }
    if (lastErr) throw lastErr;
  } catch (err) {
    if (fh !== null) {
      try { await fh.close(); } catch {}
    }
    try {
      if (fs.existsSync(tmpFile)) await fs.promises.unlink(tmpFile);
    } catch {}
    throw err;
  }
}

/**
 * Serializza in coda FIFO tutte le operazioni di scrittura per la stessa cartella dati.
 */
export function withStoreLock(dataDir, taskFn) {
  const key = path.resolve(dataDir);
  const held = lockContext.getStore();
  if (held && held.has(key)) {
    return Promise.resolve().then(() => taskFn());
  }
  const prev = storeLocks.get(key) || Promise.resolve();
  const next = prev.then(() => {
    const nextHeld = new Set(held || []);
    nextHeld.add(key);
    return lockContext.run(nextHeld, () => taskFn());
  });
  // Impedisce che un errore blocchi le scritture successive della coda
  storeLocks.set(
    key,
    next.catch(() => {})
  );
  return next;
}

/**
 * M8: Attende il completamento delle scritture già in coda su `dataDir` con timeout di sicurezza.
 */
export async function waitForStoreIdle(dataDir = DEFAULT_DATA_DIR, timeoutMs = 5000) {
  const key = path.resolve(dataDir);
  const pending = storeLocks.get(key);
  if (!pending) return true;
  let timer = null;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(50, Number(timeoutMs) || 5000));
    if (typeof timer.unref === 'function') timer.unref();
  });
  const ok = await Promise.race([
    pending.then(
      () => true,
      () => true
    ),
    timeoutPromise,
  ]);
  if (timer) clearTimeout(timer);
  return ok;
}

async function ensureDailyRotatingBackup(dataDir, fallbackData, now = new Date(), maxBackups = MAX_DAILY_BACKUPS) {
  const backupDir = path.join(dataDir, 'backup');
  await fs.promises.mkdir(backupDir, { recursive: true });

  const ymd = formatLocalDateYmd(now);
  const dailyFile = path.join(backupDir, `archivio_clam_${ymd}.json`);
  let createdNewDaily = false;

  if (!fs.existsSync(dailyFile)) {
    const dbFile = path.join(dataDir, 'archivio_clam.json');
    let snapshotContent = null;
    if (fs.existsSync(dbFile)) {
      try {
        const raw = await fs.promises.readFile(dbFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          // I backup in data/backup/ mantengono la formattazione leggibile indentata anche se archivio_clam.json operativo è compatto (B3)
          snapshotContent = JSON.stringify(parsed, null, 2) + '\n';
        }
      } catch {
        snapshotContent = null;
      }
    }
    if (!snapshotContent) {
      snapshotContent = JSON.stringify(fallbackData, null, 2) + '\n';
    }
    await atomicWriteText(dailyFile, snapshotContent);
    createdNewDaily = true;
  }

  // Rotazione: conserva gli ultimi maxBackups backup giornalieri automatici
  const entries = await fs.promises.readdir(backupDir);
  const dailyBackups = entries
    .filter((f) => /^archivio_clam_\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort(); // Ordine cronologico YYYY-MM-DD

  if (dailyBackups.length > maxBackups) {
    const toRemove = dailyBackups.slice(0, dailyBackups.length - maxBackups);
    for (const oldName of toRemove) {
      try {
        await fs.promises.unlink(path.join(backupDir, oldName));
      } catch {}
    }
  }

  return { createdNewDaily, dailyFile };
}

function parseIntradayFilenameMs(name) {
  const m = /^archivio_clam_(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})\.json$/i.exec(name);
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss] = m;
  return new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(hh),
    Number(mm),
    Number(ss)
  ).getTime();
}

/**
 * M4: Dopo ogni salvataggio riuscito, se è trascorso l'intervallo minimo configurabile (default 10 min)
 * dall'ultimo snapshot intraday, crea `archivio_clam_YYYY-MM-DD_HHMMSS.json` e conserva gli ultimi N (default 48).
 */
async function ensureIntradayRotatingBackup(
  dataDir,
  currentData,
  now = new Date(),
  {
    intervalMinutes = DEFAULT_INTRADAY_INTERVAL_MINUTES,
    maxIntraday = MAX_INTRADAY_BACKUPS,
  } = {}
) {
  const backupDir = path.join(dataDir, 'backup');
  await fs.promises.mkdir(backupDir, { recursive: true });

  const entries = await fs.promises.readdir(backupDir);
  const intradayFiles = entries
    .filter((f) => /^archivio_clam_\d{4}-\d{2}-\d{2}_\d{6}\.json$/i.test(f))
    .sort();

  let latestIntradayMs = null;
  for (const fname of intradayFiles) {
    const ts = parseIntradayFilenameMs(fname);
    if (ts !== null && (latestIntradayMs === null || ts > latestIntradayMs)) {
      latestIntradayMs = ts;
    }
  }

  const minIntervalMs = Math.max(1, Number(intervalMinutes) || DEFAULT_INTRADAY_INTERVAL_MINUTES) * 60 * 1000;
  const shouldCreate =
    latestIntradayMs === null || now.getTime() - latestIntradayMs >= minIntervalMs;

  if (shouldCreate) {
    const snapName = `archivio_clam_${formatLocalTimestampCompact(now)}.json`;
    const snapPath = path.join(backupDir, snapName);
    if (!fs.existsSync(snapPath)) {
      await atomicWriteText(snapPath, JSON.stringify(currentData, null, 2) + '\n');
      intradayFiles.push(snapName);
      intradayFiles.sort();
    }
  }

  const cap = Math.max(1, Number(maxIntraday) || MAX_INTRADAY_BACKUPS);
  if (intradayFiles.length > cap) {
    const toRemove = intradayFiles.slice(0, intradayFiles.length - cap);
    for (const oldName of toRemove) {
      try {
        await fs.promises.unlink(path.join(backupDir, oldName));
      } catch {}
    }
  }
}

function parsePreBackupTimestampMs(name, fallbackMtimeMs) {
  const compactMatch = /(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})/.exec(name);
  if (compactMatch) {
    const [, y, mo, d, hh, mm, ss] = compactMatch;
    return new Date(
      Number(y),
      Number(mo) - 1,
      Number(d),
      Number(hh),
      Number(mm),
      Number(ss)
    ).getTime();
  }
  const epochMatch = /^pre_[a-zA-Z0-9_-]+_(\d{10,15})\.json$/i.exec(name);
  if (epochMatch) {
    return Number(epochMatch[1]);
  }
  return fallbackMtimeMs;
}

function isMigrationBackupFilename(name) {
  return /^pre_(?:migrazione|v\d+_to_v\d+)(?:_|\.json$)/i.test(name);
}

/**
 * M4: Rotazione dei file `pre_*` e `pre_ripristino_*` conservando gli ultimi `maxPreBackups` (default 20),
 * senza MAI cancellare i backup generati da migrazioni dello schema nell'ultimo mese (31 giorni).
 */
export async function rotatePreOperationBackups(
  dataDir = DEFAULT_DATA_DIR,
  { now = new Date(), maxPreBackups = MAX_PRE_BACKUPS } = {}
) {
  const backupDir = path.join(dataDir, 'backup');
  if (!fs.existsSync(backupDir)) return;

  const entries = await fs.promises.readdir(backupDir);
  const preNames = entries.filter((f) => /^pre_.+\.json$/i.test(f));
  const cap = Math.max(1, Number(maxPreBackups) || MAX_PRE_BACKUPS);
  if (preNames.length <= cap) return;

  const oneMonthMs = 31 * 24 * 3600 * 1000;
  const nowMs = now.getTime();

  const items = [];
  for (const name of preNames) {
    const fullPath = path.join(backupDir, name);
    let mtimeMs = 0;
    try {
      mtimeMs = (await fs.promises.stat(fullPath)).mtimeMs;
    } catch {
      continue;
    }
    const tsMs = parsePreBackupTimestampMs(name, mtimeMs);
    const isRecentMigration =
      isMigrationBackupFilename(name) && nowMs - tsMs <= oneMonthMs;
    items.push({ name, fullPath, tsMs, isRecentMigration });
  }

  // Ordina dal più vecchio al più recente
  items.sort((a, b) => (a.tsMs !== b.tsMs ? a.tsMs - b.tsMs : a.name.localeCompare(b.name)));

  const newestProtectedCutoff = Math.max(0, items.length - cap);
  for (let i = 0; i < newestProtectedCutoff; i++) {
    const item = items[i];
    if (item.isRecentMigration) continue;
    try {
      await fs.promises.unlink(item.fullPath);
    } catch {}
  }
}

/**
 * Crea un backup esplicito e verificato prima di eseguire una migrazione dello schema dati o un ripristino.
 */
export async function createPreMigrationBackup(
  dataDir = DEFAULT_DATA_DIR,
  label = 'migrazione',
  now = new Date(),
  { maxPreBackups = MAX_PRE_BACKUPS } = {}
) {
  const dbFile = path.join(dataDir, 'archivio_clam.json');
  if (!fs.existsSync(dbFile)) return null;
  const raw = await fs.promises.readFile(dbFile, 'utf8');
  JSON.parse(raw); // Verifica integrità prima di salvare il backup pre-operazione
  const backupDir = path.join(dataDir, 'backup');
  await fs.promises.mkdir(backupDir, { recursive: true });
  const safeLabel = String(label).replace(/[^a-zA-Z0-9_-]/g, '_');
  const ts = formatLocalTimestampCompact(now);
  let target = path.join(backupDir, `pre_${safeLabel}_${ts}.json`);
  let suffix = 1;
  while (fs.existsSync(target)) {
    target = path.join(backupDir, `pre_${safeLabel}_${ts}_${suffix++}.json`);
  }
  await atomicWriteText(target, raw.endsWith('\n') ? raw : `${raw}\n`);
  await rotatePreOperationBackups(dataDir, { now, maxPreBackups });
  return target;
}

function parseBackupFilenameOrder(name) {
  // Tier 2: snapshot automatici giornalieri / intraday (archivio_clam_YYYY-MM-DD[_HHMMSS].json)
  const autoMatch = /^archivio_clam_(\d{4})-(\d{2})-(\d{2})(?:_(\d{2})(\d{2})(\d{2}))?\.json$/i.exec(name);
  if (autoMatch) {
    const [, y, m, d, hh, mm, ss] = autoMatch;
    const isIntraday = hh !== undefined;
    const dateKey = new Date(
      Number(y),
      Number(m) - 1,
      Number(d),
      isIntraday ? Number(hh) : 0,
      isIntraday ? Number(mm) : 0,
      isIntraday ? Number(ss) : 0
    ).getTime();
    return { tier: 2, dateKey, intradayRank: isIntraday ? 1 : 0 };
  }

  // Tier 1: backup pre-operazione o nominati con data incorporata (YYYY-MM-DD[_HHMMSS])
  const embeddedMatch = /(\d{4})-(\d{2})-(\d{2})(?:_(\d{2})(\d{2})(\d{2}))?/.exec(name);
  if (embeddedMatch) {
    const [, y, m, d, hh, mm, ss] = embeddedMatch;
    const hasTime = hh !== undefined;
    const dateKey = new Date(
      Number(y),
      Number(m) - 1,
      Number(d),
      hasTime ? Number(hh) : 0,
      hasTime ? Number(mm) : 0,
      hasTime ? Number(ss) : 0
    ).getTime();
    return { tier: 1, dateKey, intradayRank: hasTime ? 1 : 0 };
  }

  return { tier: 0, dateKey: 0, intradayRank: 0 };
}

function findLatestValidBackupSync(dataDir) {
  const backupDir = path.join(dataDir, 'backup');
  if (!fs.existsSync(backupDir)) return null;
  const files = fs
    .readdirSync(backupDir)
    .filter((f) => f.toLowerCase().endsWith('.json'))
    .map((name) => {
      const fullPath = path.join(backupDir, name);
      const stat = fs.statSync(fullPath);
      const parsedOrder = parseBackupFilenameOrder(name);
      return { name, fullPath, mtimeMs: stat.mtimeMs, ...parsedOrder };
    })
    // M3b: preferisce i backup giornalieri/intraday ordinati per data/ora nel nome file rispetto al solo mtime
    .sort((a, b) => {
      if (b.tier !== a.tier) return b.tier - a.tier;
      if (b.dateKey !== a.dateKey) return b.dateKey - a.dateKey;
      if (b.intradayRank !== a.intradayRank) return b.intradayRank - a.intradayRank;
      if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
      return b.name.localeCompare(a.name);
    });

  for (const candidate of files) {
    try {
      const raw = fs.readFileSync(candidate.fullPath, 'utf8');
      const parsed = normalizeStoreShape(JSON.parse(raw));
      return { ...candidate, raw, parsed };
    } catch {
      // Ignora eventuali backup non validi e prova il precedente
    }
  }
  return null;
}

const AUDIT_ROW_UPSET_ACTIONS = new Set([
  'CREAZIONE_RIGA',
  'RETTIFICA_RIGA',
  'MODIFICA_RIGA',
  'MODIFICA_FORZATA_STAMPATA',
  'ANNULLAMENTO_RIGA',
  'VENDITA_DIRETTA_CDM',
  'RIMOZIONE_VENDITA_DIRETTA_CDM',
]);

function estimatePreCorruptionStateFromAuditSync(dataDir) {
  if (!fs.existsSync(dataDir)) {
    return { hasHistory: false, cdmIds: new Set(), csmIds: new Set(), lastTimestampMs: 0 };
  }
  const entries = fs.readdirSync(dataDir);
  const segs = entries
    .filter((f) => /^audit\.seg\.\d{6}\.log$/.test(f))
    .sort((a, b) => a.localeCompare(b));
  if (entries.includes('audit.log')) segs.push('audit.log');

  const cdmIds = new Set();
  const csmIds = new Set();
  let hasHistory = false;
  let lastTimestampMs = 0;

  for (const seg of segs) {
    let raw = '';
    try {
      raw = fs.readFileSync(path.join(dataDir, seg), 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let ev;
      try {
        ev = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (ev.timestamp) {
        const tsMs = Date.parse(ev.timestamp);
        if (Number.isFinite(tsMs) && tsMs > lastTimestampMs) lastTimestampMs = tsMs;
      }
      if (ev.azione === 'ANCORA_CATENA' && ev.dettagli?.baselineRowDigests) {
        hasHistory = true;
        for (const [id, dig] of Object.entries(ev.dettagli.baselineRowDigests)) {
          if (dig?.registro === 'csm') csmIds.add(id);
          else cdmIds.add(id);
        }
      } else if (AUDIT_ROW_UPSET_ACTIONS.has(ev.azione) && ev.idRiga) {
        hasHistory = true;
        if (ev.registro === 'csm') csmIds.add(ev.idRiga);
        else cdmIds.add(ev.idRiga);
      } else if (ev.azione === 'TRASFERIMENTO_CSM' && ev.idRiga) {
        hasHistory = true;
        csmIds.add(ev.idRiga);
        if (ev.dettagli?.cdmId) cdmIds.add(ev.dettagli.cdmId);
      } else if (
        (ev.azione === 'ELIMINAZIONE_RIGA' || ev.azione === 'ELIMINAZIONE_FORZATA_STAMPATA') &&
        ev.idRiga
      ) {
        hasHistory = true;
        cdmIds.delete(ev.idRiga);
        csmIds.delete(ev.idRiga);
      } else if (
        (ev.azione === 'RIPRISTINO_BACKUP' || ev.azione === 'RIPRISTINO_AUTOMATICO_AVVIO') &&
        ev.dettagli?.restoredRowDigests
      ) {
        hasHistory = true;
        cdmIds.clear();
        csmIds.clear();
        for (const [id, dig] of Object.entries(ev.dettagli.restoredRowDigests)) {
          if (dig?.registro === 'csm') csmIds.add(id);
          else cdmIds.add(id);
        }
      }
    }
  }

  return { hasHistory, cdmIds, csmIds, lastTimestampMs };
}

function hasExistingAuditOrBackupsSync(dataDir) {
  if (!fs.existsSync(dataDir)) return false;
  const entries = fs.readdirSync(dataDir);
  if (entries.includes('audit.head')) return true;

  const auditFiles = entries.filter(
    (f) => f === 'audit.log' || /^audit\.seg\.\d{6}\.log$/.test(f)
  );
  for (const af of auditFiles) {
    try {
      const fullPath = path.join(dataDir, af);
      const st = fs.statSync(fullPath);
      if (st.size > 0 && fs.readFileSync(fullPath, 'utf8').trim().length > 0) {
        return true;
      }
    } catch {}
  }

  const backupDir = path.join(dataDir, 'backup');
  if (fs.existsSync(backupDir)) {
    try {
      const bkFiles = fs.readdirSync(backupDir).filter((f) => f.toLowerCase().endsWith('.json'));
      if (bkFiles.length > 0) return true;
    } catch {}
  }
  return false;
}

/**
 * Carica l'archivio restituendo stato e metadati di eventuale ripristino d'emergenza.
 */
export function loadStoreWithMeta(dataDir = DEFAULT_DATA_DIR, { demo = undefined } = {}) {
  const dbFile = path.join(dataDir, 'archivio_clam.json');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  if (!fs.existsSync(dbFile)) {
    // M5: Se l'archivio manca ma esistono audit.log non vuoto o backup in data/backup/,
    // NON creare un archivio nuovo: entra in sola lettura con avviso esplicito.
    if (hasExistingAuditOrBackupsSync(dataDir)) {
      const alertMsg =
        'Archivio mancante: ripristina un backup dalla scheda "Stato Sistema". ' +
        'Sono presenti dati storici (audit.log o backup in data/backup/): la creazione automatica di un nuovo archivio vuoto è bloccata in sola lettura per evitare la perdita accidentale del registro.';
      console.error(`[ARCHIVIO MANCANTE] ${alertMsg}`);
      const emptySafe = normalizeStoreShape(createInitialData({ demo: false }));
      return {
        state: emptySafe,
        readOnlyCorrupt: true,
        systemAlert: {
          level: 'error',
          code: 'MISSING_ARCHIVE_WITH_HISTORY',
          message: alertMsg,
          timestamp: new Date().toISOString(),
        },
      };
    }

    const useDemo = isDemoModeRequested({ demo });
    const initial = normalizeStoreShape(createInitialData({ demo: useDemo }));
    atomicWriteTextSync(dbFile, JSON.stringify(initial, null, 2) + '\n');
    return { state: initial, systemAlert: null, readOnlyCorrupt: false };
  }

  try {
    const raw = fs.readFileSync(dbFile, 'utf8');
    const parsed = normalizeStoreShape(JSON.parse(raw));
    return { state: parsed, systemAlert: null, readOnlyCorrupt: false };
  } catch (err) {
    const ts = formatLocalTimestampCompact(new Date());
    let corruptMtimeMs = 0;
    try {
      corruptMtimeMs = fs.statSync(dbFile).mtimeMs;
    } catch {}
    const auditEstimate = estimatePreCorruptionStateFromAuditSync(dataDir);
    const validBackup = findLatestValidBackupSync(dataDir);

    if (validBackup) {
      // Non sovrascrive i dati corrotti: conserva il file danneggiato con suffisso .corrotto_<ts>.json
      let corruptCopyName = `archivio_clam.corrotto_${ts}.json`;
      let corruptCopyPath = path.join(dataDir, corruptCopyName);
      let k = 1;
      while (fs.existsSync(corruptCopyPath)) {
        corruptCopyName = `archivio_clam.corrotto_${ts}_${k++}.json`;
        corruptCopyPath = path.join(dataDir, corruptCopyName);
      }
      fs.renameSync(dbFile, corruptCopyPath);
      atomicWriteTextSync(dbFile, JSON.stringify(validBackup.parsed, null, 2) + '\n');

      const cdmRowsAfter = validBackup.parsed.cdmRows.length;
      const csmRowsAfter = validBackup.parsed.csmRows.length;
      const rowsAfter = cdmRowsAfter + csmRowsAfter;
      const cdmRowsBefore = auditEstimate.hasHistory ? auditEstimate.cdmIds.size : null;
      const csmRowsBefore = auditEstimate.hasHistory ? auditEstimate.csmIds.size : null;
      const rowsBefore = auditEstimate.hasHistory ? cdmRowsBefore + csmRowsBefore : null;

      let estimatedRowsLost = null;
      if (auditEstimate.hasHistory) {
        const restoredIds = new Set(
          [...validBackup.parsed.cdmRows, ...validBackup.parsed.csmRows]
            .filter((r) => r?.id)
            .map((r) => r.id)
        );
        let missingFromAudit = 0;
        for (const id of auditEstimate.cdmIds) {
          if (!restoredIds.has(id)) missingFromAudit += 1;
        }
        for (const id of auditEstimate.csmIds) {
          if (!restoredIds.has(id)) missingFromAudit += 1;
        }
        estimatedRowsLost = Math.max(missingFromAudit, Math.max(0, (rowsBefore ?? 0) - rowsAfter));
      }

      const parsedBackupUpdatedMs = validBackup.parsed.updatedAt
        ? Date.parse(validBackup.parsed.updatedAt)
        : NaN;
      const backupRefMs = Number.isFinite(parsedBackupUpdatedMs)
        ? parsedBackupUpdatedMs
        : validBackup.dateKey || validBackup.mtimeMs;
      const latestRefMs = Math.max(auditEstimate.lastTimestampMs || 0, corruptMtimeMs || 0, Date.now());
      const estimatedHoursLost =
        Number.isFinite(backupRefMs) && backupRefMs > 0 && latestRefMs > backupRefMs
          ? Math.round(((latestRefMs - backupRefMs) / 3600000) * 10) / 10
          : 0;

      const lossSummary =
        estimatedRowsLost !== null
          ? `Righe ripristinate: ${rowsAfter} (registrate prima del guasto: ${rowsBefore}; perdita potenziale: ~${estimatedHoursLost} ore, ${estimatedRowsLost} righe).`
          : `Righe ripristinate: ${rowsAfter} (perdita temporale potenziale: ~${estimatedHoursLost} ore).`;

      const alertMsg =
        `Attenzione: all'avvio il file archivio_clam.json risultava danneggiato ` +
        `(conservato intatto in "${corruptCopyName}"). ` +
        `È stato ripristinato automaticamente l'ultimo backup valido ("${validBackup.name}"). ` +
        `${lossSummary} Controlla e reinserisci eventuali ultime registrazioni mancanti.`;
      console.warn(`[RIPRISTINO ARCHIVIO] ${alertMsg}`);

      return {
        state: validBackup.parsed,
        readOnlyCorrupt: false,
        systemAlert: {
          level: 'warning',
          code: 'CORRUPT_RESTORED',
          message: alertMsg,
          restoredFrom: validBackup.name,
          corruptedSavedAs: corruptCopyName,
          rowsBefore,
          rowsAfter,
          cdmRowsBefore,
          csmRowsBefore,
          cdmRowsAfter,
          csmRowsAfter,
          estimatedRowsLost,
          estimatedHoursLost,
          timestamp: new Date().toISOString(),
        },
      };
    }

    // Nessun backup valido disponibile: NON sovrascrive archivio_clam.json e blocca scritture automatiche
    const alertMsg =
      `ERRORE CRITICO: il file archivio_clam.json è danneggiato (${err.message}) e non è presente ` +
      `alcun backup valido in data/backup/. Il file danneggiato NON è stato sovrascritto: ` +
      `ripristina un backup .json dalla scheda "Anagrafiche & Opzioni PDF" prima di modificare i dati.`;
    console.error(`[ARCHIVIO CORROTTO] ${alertMsg}`);

    const emptySafe = createInitialData();
    emptySafe.cdmRows = [];
    emptySafe.csmRows = [];
    return {
      state: emptySafe,
      readOnlyCorrupt: true,
      systemAlert: {
        level: 'error',
        code: 'CORRUPT_NO_BACKUP',
        message: alertMsg,
        timestamp: new Date().toISOString(),
      },
    };
  }
}

export function loadStore(dataDir = DEFAULT_DATA_DIR) {
  return loadStoreWithMeta(dataDir).state;
}

export function readExternalBackupStatusSync(dataDir = DEFAULT_DATA_DIR) {
  const metaPath = path.join(dataDir, EXTERNAL_BACKUP_META_FILE);
  if (!fs.existsSync(metaPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function hasSuccessfulExternalBackupTodaySync(
  dataDir = DEFAULT_DATA_DIR,
  externalDir = '',
  now = new Date()
) {
  const targetRoot = String(externalDir || '').trim();
  if (!targetRoot) return false;
  const meta = readExternalBackupStatusSync(dataDir);
  if (!meta || meta.ok !== true || !meta.lastSuccessAt) return false;
  let resolvedTarget = targetRoot;
  try {
    resolvedTarget = path.resolve(targetRoot);
  } catch {}
  if (meta.externalDir !== resolvedTarget) return false;
  const lastDate = new Date(meta.lastSuccessAt);
  if (Number.isNaN(lastDate.getTime())) return false;
  return formatLocalDateYmd(lastDate) === formatLocalDateYmd(now);
}

function listExternalPerimeterFilesSync(dataDir) {
  if (!fs.existsSync(dataDir)) return [];
  const entries = fs.readdirSync(dataDir);
  const rotatedSegments = entries
    .filter((f) => /^audit\.seg\.\d{6}\.log$/.test(f))
    .sort();
  const candidates = [
    'archivio_clam.json',
    ...rotatedSegments,
    'audit.log',
    'audit.head',
    'users.json',
    'forzatura.json',
    'config.json',
  ];
  return candidates.filter((name) => entries.includes(name));
}

function sha256BufferHex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function atomicWriteBufferSync(targetFile, buf) {
  const dir = path.dirname(targetFile);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = makeTempPath(targetFile);
  let fd = null;
  try {
    fd = fs.openSync(tmpFile, 'w');
    fs.writeSync(fd, buf, 0, buf.length, 0);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpFile, targetFile);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {}
    throw err;
  }
}

async function atomicWriteBuffer(targetFile, buf) {
  const dir = path.dirname(targetFile);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmpFile = makeTempPath(targetFile);
  let fh = null;
  try {
    fh = await fs.promises.open(tmpFile, 'w');
    await fh.writeFile(buf);
    await fh.sync();
    await fh.close();
    fh = null;
    await fs.promises.rename(tmpFile, targetFile);
  } catch (err) {
    if (fh !== null) {
      try { await fh.close(); } catch {}
    }
    try {
      if (fs.existsSync(tmpFile)) await fs.promises.unlink(tmpFile);
    } catch {}
    throw err;
  }
}

/**
 * M4: Esegue la copia esterna verificata (rilettura da disco e confronto hash SHA-256)
 * dell'intero perimetro documentato (archivio_clam.json, audit.log + segmenti, audit.head, users.json, forzatura.json, config.json).
 */
export async function performVerifiedExternalBackup(
  dataDir = DEFAULT_DATA_DIR,
  externalDir,
  { now = new Date() } = {}
) {
  const targetRoot = String(externalDir || '').trim();
  if (!targetRoot) return null;

  const prevStatus = readExternalBackupStatusSync(dataDir);
  const metaPath = path.join(dataDir, EXTERNAL_BACKUP_META_FILE);
  try {
    await fs.promises.mkdir(targetRoot, { recursive: true });
    const filesToCopy = listExternalPerimeterFilesSync(dataDir);
    const verifiedFiles = {};

    for (const fname of filesToCopy) {
      const srcPath = path.join(dataDir, fname);
      const dstPath = path.join(targetRoot, fname);
      const srcBuf = await fs.promises.readFile(srcPath);
      const expectedSha = sha256BufferHex(srcBuf);

      await atomicWriteBuffer(dstPath, srcBuf);

      // Rilettura integrale dalla destinazione e confronto SHA-256
      const readBackBuf = await fs.promises.readFile(dstPath);
      const actualSha = sha256BufferHex(readBackBuf);
      if (readBackBuf.length !== srcBuf.length || actualSha !== expectedSha) {
        throw new Error(
          `Verifica integrità SHA-256 fallita dopo la copia di "${fname}" nella cartella esterna.`
        );
      }
      verifiedFiles[fname] = { sizeBytes: srcBuf.length, sha256: actualSha };
    }

    const isoNow = now.toISOString();
    const manifest = {
      copiedAt: isoNow,
      sourceDataDir: path.resolve(dataDir),
      files: verifiedFiles,
    };
    await atomicWriteText(
      path.join(targetRoot, 'backup_manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n'
    );

    const statusObj = {
      ok: true,
      lastSuccessAt: isoNow,
      lastAttemptAt: isoNow,
      externalDir: path.resolve(targetRoot),
      verifiedFiles,
      lastError: null,
    };
    await atomicWriteText(metaPath, JSON.stringify(statusObj, null, 2) + '\n');
    return statusObj;
  } catch (err) {
    const failStatus = {
      ok: false,
      lastSuccessAt: prevStatus?.lastSuccessAt || null,
      lastAttemptAt: now.toISOString(),
      externalDir: targetRoot,
      verifiedFiles: prevStatus?.verifiedFiles || {},
      lastError: err.message,
    };
    try {
      await atomicWriteText(metaPath, JSON.stringify(failStatus, null, 2) + '\n');
    } catch {}
    throw err;
  }
}

export function performVerifiedExternalBackupSync(
  dataDir = DEFAULT_DATA_DIR,
  externalDir,
  { now = new Date() } = {}
) {
  const targetRoot = String(externalDir || '').trim();
  if (!targetRoot) return null;

  const prevStatus = readExternalBackupStatusSync(dataDir);
  const metaPath = path.join(dataDir, EXTERNAL_BACKUP_META_FILE);
  try {
    fs.mkdirSync(targetRoot, { recursive: true });
    const filesToCopy = listExternalPerimeterFilesSync(dataDir);
    const verifiedFiles = {};

    for (const fname of filesToCopy) {
      const srcPath = path.join(dataDir, fname);
      const dstPath = path.join(targetRoot, fname);
      const srcBuf = fs.readFileSync(srcPath);
      const expectedSha = sha256BufferHex(srcBuf);

      atomicWriteBufferSync(dstPath, srcBuf);

      const readBackBuf = fs.readFileSync(dstPath);
      const actualSha = sha256BufferHex(readBackBuf);
      if (readBackBuf.length !== srcBuf.length || actualSha !== expectedSha) {
        throw new Error(
          `Verifica integrità SHA-256 fallita dopo la copia di "${fname}" nella cartella esterna.`
        );
      }
      verifiedFiles[fname] = { sizeBytes: srcBuf.length, sha256: actualSha };
    }

    const isoNow = now.toISOString();
    const manifest = {
      copiedAt: isoNow,
      sourceDataDir: path.resolve(dataDir),
      files: verifiedFiles,
    };
    atomicWriteTextSync(
      path.join(targetRoot, 'backup_manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n'
    );

    const statusObj = {
      ok: true,
      lastSuccessAt: isoNow,
      lastAttemptAt: isoNow,
      externalDir: path.resolve(targetRoot),
      verifiedFiles,
      lastError: null,
    };
    atomicWriteTextSync(metaPath, JSON.stringify(statusObj, null, 2) + '\n');
    return statusObj;
  } catch (err) {
    const failStatus = {
      ok: false,
      lastSuccessAt: prevStatus?.lastSuccessAt || null,
      lastAttemptAt: now.toISOString(),
      externalDir: targetRoot,
      verifiedFiles: prevStatus?.verifiedFiles || {},
      lastError: err.message,
    };
    try {
      atomicWriteTextSync(metaPath, JSON.stringify(failStatus, null, 2) + '\n');
    } catch {}
    throw err;
  }
}

export function saveStore(data, dataDir = DEFAULT_DATA_DIR, options = {}) {
  const {
    now = new Date(),
    maxBackups = MAX_DAILY_BACKUPS,
    intradayIntervalMinutes = DEFAULT_INTRADAY_INTERVAL_MINUTES,
    maxIntradayBackups = MAX_INTRADAY_BACKUPS,
    maxPreBackups = MAX_PRE_BACKUPS,
    onDailySnapshotCreated = null,
    pretty = false,
  } = options;
  return withStoreLock(dataDir, async () => {
    const dbFile = path.join(dataDir, 'archivio_clam.json');
    await fs.promises.mkdir(dataDir, { recursive: true });
    const { createdNewDaily } = await ensureDailyRotatingBackup(dataDir, data, now, maxBackups);
    data.updatedAt = now.toISOString();
    // B3: serializzazione compatta (singola riga) per l'archivio operativo ad alte prestazioni (50.000+ righe);
    // backup giornalieri, intraday ed export mantengono la formattazione indentata leggibile.
    const serialized = (pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data)) + '\n';
    await atomicWriteText(dbFile, serialized);
    await ensureIntradayRotatingBackup(dataDir, data, now, {
      intervalMinutes: intradayIntervalMinutes,
      maxIntraday: maxIntradayBackups,
    });
    await rotatePreOperationBackups(dataDir, { now, maxPreBackups });
    if (createdNewDaily && typeof onDailySnapshotCreated === 'function') {
      onDailySnapshotCreated();
    }
    return data;
  });
}
