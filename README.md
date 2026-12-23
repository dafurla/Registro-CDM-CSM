# C.L.A.M. Soc. Coop. — Registri Carico e Scarico CDM & CSM (v1.2.0)

Software gestionale web locale e multi-postazione LAN sviluppato in **Node.js nativo (`>= 22.0.0`, ES Modules, zero dipendenze npm esterne)** per la tenuta, quadratura, analisi statistica e stampa PDF su modelli ufficiali Clodia Print dei due registri sanitari dei molluschi bivalvi vivi (Reg. CE 853/04 — Bollo CE **`UE IT/41 CDM`**):

- **Registro CDM — Centro Depurazione Molluschi** (*Mod. 1129*, 31 righe per foglio A3)
- **Registro CSM — Centro Smistamento e Spedizione Molluschi** (*Mod. 0276*, 31 righe per foglio A3)

---

## Avvio Rapido (Windows)

1. Installa **Node.js 22 LTS o superiore** da [nodejs.org](https://nodejs.org/it/download).
2. Avvia **`AVVIA_REGISTRO_CLAM.bat`** con doppio clic (oppure esegui `npm start` da terminale).
   - All'avvio il programma acquisisce il lockfile esclusivo `data/.instance.lock` per impedire doppie istanze sulla stessa cartella dati (riaprendo automaticamente il browser sull'istanza già attiva) e crea un archivio ufficiale vuoto al primo utilizzo, proponendo il wizard di sicurezza.
   - Per impostazione predefinita il server si lega esclusivamente a **`127.0.0.1`** (porta `3456`, con fallback automatico `3456..3466` per porte occupate da processi estranei) e apre il browser dopo la verifica su `/health`.

```powershell
# Avvio in produzione
npm start

# Esecuzione dell'intera suite di test automatici (sicurezza, integrità, PDF, concorrenza e scalabilità 50k+)
npm test

# Generazione del pacchetto ZIP pulito di distribuzione (senza dati operativi o audit.log reali)
npm run build:release
```

---

## Caratteristiche Principali

- **Aritmetica esatta in grammi interi e soglia di plausibilità (`src/numbers.mjs`, `src/validation.mjs`):** nessun errore floating-point; supporto formati numerici italiani, rilevamento dei casi ambigui e conferma esplicita oltre la soglia di plausibilità configurabile (`50.000 Kg` predefiniti per riga).
- **Integrità transazionale, blocco doppia istanza e Audit Log crittografico (`src/store.mjs`, `src/audit.mjs`):**
  - Lockfile esclusivo atomico `data/.instance.lock`, mutazioni transazionali memoria ↔ disco ↔ audit, concorrenza ottimistica obbligatoria (`rowVersion` / `If-Match`, HTTP `428`/`409`).
  - Catena di hash SHA-256 su `data/audit.log` con sigillo anti-troncamento `data/audit.head`, rotazione automatica a `20 MB` (`audit.seg.NNNNNN.log`), lettura inversa a blocchi da `64 KB` e controllo di integrità bidirezionale.
  - Snapshot automatici intraday (default ogni `10 min`, ultimi `48`) + giornalieri (ultimi `30`) e copia esterna automatica verificata via SHA-256 (`backup.cartellaEsterna`).
- **Gestione operativa completa CDM & CSM:**
  - Accodamento automatico di più acquisti con lo stesso **Lotto / Partita**, **Vendite dirette multiple (`DdT` o `Fattura`)** su singola partita CDM (`🧾 Vendite`) e **passaggi unidirezionali `CDM → CSM`** anche parziali (`➡️ CSM`) con calcolo live della **Giacenza residua**.
  - Modifica, **Sostituzione (`🔁 Sostituisci`)**, **Eliminazione (`🗑️ Elimina`)** e **Storno motivato (`🚫 Storna`)** con riga barrata sul PDF.
  - **Stampa su Registro Ufficiale** con slot fisici autoritativi `(volume, pagina, riga)` anti-sovrapposizione sul prestampato A3, blocco automatico delle righe stampate e procedura di **Forzatura** con riautenticazione `admin` (o credenziale `scrypt` dedicata in `data/forzatura.json`), motivazione obbligatoria `>= 15` caratteri ed eventuale doppio consenso.
- **Volumi multipli, Scalabilità 50.000+ righe e Storia Partita:** risposte delta leggere sulle mutazioni, endpoint paginato `/api/rows/:type`, filtri combinabili (~22 ms su 50k righe) e cronologia completa indicizzata per partita.
- **Modalità Multi-Postazione LAN sicura:** HTTPS obbligatorio senza downgrade silenzioso a HTTP (`Strict-Transport-Security`, cookie `__Host-clam_sid` `HttpOnly; SameSite=Strict; Secure`), derivazione `crypto.scrypt` asincrona a concorrenza controllata (`N=32768`), 4 ruoli operativi, timeout di inattività e token API revocabili separati.

---

## Struttura del Progetto

| Percorso | Descrizione |
| --- | --- |
| [`AVVIA_REGISTRO_CLAM.bat`](./AVVIA_REGISTRO_CLAM.bat) | Script di avvio Windows con verifica Node.js `>= 22`, rilevamento istanza attiva e polling `/health` |
| [`src/`](./src) | Server HTTP/HTTPS, rotte applicative, motore PDF vettoriale nativo, quadratura, statistiche, ricerca, volumi, auth, forzatura e store atomico |
| [`public/`](./public) | Interfaccia web in italiano (HTML5, CSS, ES Modules condivisi client/server) |
| [`modelli/`](./modelli) | Modelli vettoriali ufficiali Clodia Print CDM (*Mod. 1129*) e CSM (*Mod. 0276*) |
| [`scripts/`](./scripts) | Script di creazione pacchetto ZIP di distribuzione pulito (`build-release.mjs`) |
| [`data/`](./data) | Configurazione di esempio (`config.example.json`); i dati operativi locali sono esclusi da Git (`.gitignore`) |
| [`test/`](./test) | Suite completa di test automatici (`node:test`) di unità, integrazione, sicurezza, regressione PDF e scalabilità |
| [`LEGGIMI.md`](./LEGGIMI.md) | **Manuale operativo completo**, guida multi-postazione LAN HTTPS e procedure di backup/ripristino |
| [`CHANGELOG.md`](./CHANGELOG.md) | Storico dettagliato di tutte le versioni, correzioni di sicurezza e aggiornamenti operativi |
