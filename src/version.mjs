import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Unica fonte di verità per la versione applicativa (`package.json`).
 */
export const APP_VERSION = (() => {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')
    );
    return String(pkg.version || '1.2.0').trim();
  } catch {
    return '1.2.0';
  }
})();
