# C.L.A.M. Soc. Coop. — Registri Carico e Scarico CDM & CSM

Software gestionale web locale e multi-postazione LAN sviluppato in **Node.js nativo (`>= 22.0.0`, ES Modules, zero dipendenze npm esterne)** per la tenuta, quadratura, analisi statistica e stampa PDF su modelli ufficiali Clodia Print dei due registri sanitari dei molluschi bivalvi vivi (Reg. CE 853/04 — Bollo CE **`UE IT/41 CDM`**):

- **Registro CDM — Centro Depurazione Molluschi** (*Mod. 1129*, 31 righe per foglio A3)
- **Registro CSM — Centro Smistamento e Spedizione Molluschi** (*Mod. 0276*, 31 righe per foglio A3)

---

## Avvio Rapido (Windows)

1. Installa **Node.js 22 LTS o superiore** da [nodejs.org](https://nodejs.org/it/download).
2. Avvia **`AVVIA_REGISTRO_CLAM.bat`** con doppio clic (oppure esegui `npm start` da terminale).
   - Al primo avvio il programma crea automaticamente in locale `data/config.json` e `data/archivio_clam.json`.
   - Per impostazione predefinita il server si lega esclusivamente a **`127.0.0.1`** (porta `3456`, con fallback automatico `3456..3466`) e apre il browser dopo la verifica su `/health`.

```powershell
# Avvio in produzione
npm start

# Esecuzione dell'intera suite di 42 test automatici (inclusi test PDF e concorrenza)
npm test
```

---

## Caratteristiche Principali

- **Aritmetica esatta in grammi interi (`src/numbers.mjs`):** nessun errore floating-point; supporto formati numerici italiani e rilevamento dei casi ambigui.
- **Gestione operativa completa CDM & CSM:**
  - Accodamento automatico di più acquisti con lo stesso **Lotto / Partita** (con avviso di conferma se il lotto risulta già stampato su registro ufficiale).
  - **Vendite dirette multiple (`DdT` o `Fattura`)** su singola partita CDM (`🧾 Vendite`) e **passaggi unidirezionali `CDM → CSM`** anche parziali (`➡️ CSM`), con calcolo in tempo reale della **Giacenza residua**.
  - Modifica, **Sostituzione (`🔁 Sostituisci`)**, **Eliminazione (`🗑️ Elimina`)** e **Storno motivato (`🚫 Storna`)** con riga barrata sul PDF.
  - **Stampa su Registro Ufficiale** (incrementale solo-testo al rigo esatto `1..31` su prestampato A3 oppure modulo completo A3/A4) con blocco automatico delle righe stampate e sblocco protetto tramite **Forzatura** tracciata nell'**Audit Log** (`data/audit.log` append-only).
- **Volumi multipli, Ricerca rapida (50.000+ righe) e Storia Partita:** gestione apertura/chiusura volumi con frontespizio calcolato in automatico, filtri combinabili insensibili ad accenti/maiuscole (~22 ms su 50k righe) e cronologia completa per partita.
- **Statistiche, Calibrazione Stampanti e Diagnostica:** riepiloghi mensili/annuali per specie, destinatario e zona con grafico SVG nativo, esportazione PDF/CSV Excel, foglio millimetrico di calibrazione stampante, verifica integrità archivio ↔ audit log e ripristino guidato da backup con salvataggio preventivo.
- **Modalità Multi-Postazione LAN opzionale (`3.5`):** autenticazione utenti con hash `crypto.scryptSync`, 4 ruoli operativi, controllo di concorrenza ottimistico (`rowVersion`) e supporto HTTPS locale.

---

## Struttura del Progetto

| Percorso | Descrizione |
| --- | --- |
| [`AVVIA_REGISTRO_CLAM.bat`](./AVVIA_REGISTRO_CLAM.bat) | Script di avvio Windows con verifica Node.js `>= 22` e polling `/health` |
| [`src/`](./src) | Server HTTP/HTTPS, motore PDF vettoriale nativo, quadratura, statistiche, ricerca, volumi, auth e store atomico |
| [`public/`](./public) | Interfaccia web in italiano (HTML5, CSS, ES Modules condivisi client/server) |
| [`modelli/`](./modelli) | Modelli vettoriali ufficiali Clodia Print CDM (*Mod. 1129*) e CSM (*Mod. 0276*) |
| [`data/`](./data) | Configurazione di esempio (`config.example.json`); i dati operativi locali sono esclusi da Git (`.gitignore`) |
| [`test/`](./test) | Suite di 42 test automatici (`node:test`) e fixture di regressione PDF/migrazione |
| [`LEGGIMI.md`](./LEGGIMI.md) | **Manuale operativo completo**, guida multi-postazione LAN e procedure di backup/ripristino |
| [`CHANGELOG.md`](./CHANGELOG.md) | Storico dettagliato di tutte le fasi e degli aggiornamenti operativi |
