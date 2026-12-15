import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DEFAULT_DATA_DIR } from './store.mjs';

const auditLocks = new Map();

function withAuditLock(dataDir, fn) {
  const key = path.resolve(dataDir);
  const prev = auditLocks.get(key) || Promise.resolve();
  const next = prev.then(() => fn());
  auditLocks.set(
    key,
    next.catch(() => {})
  );
  return next;
}

/**
 * Registra un evento immutabile in append-only su `data/audit.log` (formato JSON Lines).
 * Nessuna API o funzione applicativa permette modifica o cancellazione del file.
 */
export function appendAuditEvent(dataDir = DEFAULT_DATA_DIR, event = {}) {
  return withAuditLock(dataDir, async () => {
    await fs.promises.mkdir(dataDir, { recursive: true });
    const auditFile = path.join(dataDir, 'audit.log');

    const record = {
      id: crypto.randomUUID(),
      timestamp: event.timestamp || new Date().toISOString(),
      utente: String(event.utente || 'Sistema').trim() || 'Sistema',
      azione: String(event.azione || 'EVENTO'),
      registro: event.registro || null,
      idRiga: event.idRiga || null,
      partita: event.partita || null,
      motivo: event.motivo || null,
      prima: event.prima !== undefined ? event.prima : null,
      dopo: event.dopo !== undefined ? event.dopo : null,
      dettagli: event.dettagli || null,
      ...(event.identitaForzatura ? { identitaForzatura: event.identitaForzatura } : {}),
      ...(event.operatoreVerificato !== undefined
        ? { operatoreVerificato: Boolean(event.operatoreVerificato) }
        : {}),
    };

    const line = JSON.stringify(record) + '\n';
    let fh = null;
    try {
      fh = await fs.promises.open(auditFile, 'a');
      await fh.write(Buffer.from(line, 'utf8'));
      await fh.sync();
    } finally {
      if (fh !== null) {
        await fh.close();
      }
    }
    return record;
  });
}

/**
 * Legge gli eventi dell'audit log in sola lettura (dal più recente al più vecchio).
 */
export async function readAuditEvents(dataDir = DEFAULT_DATA_DIR, { limit = 200, registro = '', idRiga = '' } = {}) {
  const auditFile = path.join(dataDir, 'audit.log');
  if (!fs.existsSync(auditFile)) return [];
  const raw = await fs.promises.readFile(auditFile, 'utf8');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const parsed = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const obj = JSON.parse(lines[i]);
      if (registro && obj.registro !== registro) continue;
      if (idRiga && obj.idRiga !== idRiga) continue;
      parsed.push(obj);
      if (parsed.length >= limit) break;
    } catch {
      // Ignora eventuali righe parziali senza mai modificare il file
    }
  }
  return parsed;
}
