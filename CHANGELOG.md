# Changelog — Software Registri Carico e Scarico CDM & CSM (C.L.A.M. Soc. Coop.)

Tutte le evoluzioni del software sono state sviluppate mantenendo **zero dipendenze npm esterne** (solo API native Node.js `>= 22`), calcoli esatti in **grammi interi**, fedeltà ai modelli vettoriali ufficiali Clodia Print e invarianza assoluta del bollo CE **`UE IT/41 CDM`**.

---

## [v1.2.0] — Sicurezza Applicativa, Integrità Sanitaria e Affidabilità Operativa

### Aggiunto e Corretto
- **Pacchettizzazione sicura di rilascio (`F0`, `scripts/build-release.mjs`):** script nativo zero-dipendenze (`npm run build:release`) che genera lo ZIP di distribuzione escludendo `.git/`, `node_modules/`, file `.tmp`/`*.corrotto*` e qualsiasi dato operativo reale in `data/*` (inclusi solo `data/.gitkeep` e `data/config.example.json`).
- **Blocco doppia istanza sulla stessa cartella dati (`A1`, `src/server.mjs`, `AVVIA_REGISTRO_CLAM.bat`):** acquisizione atomica esclusiva di `data/.instance.lock` (`wx`) con PID, hostname, porta e timestamp; pulizia automatica dei lock stantii, rifiuto esplicito di una seconda istanza attiva (mantenendo il fallback di porta solo per processi estranei), rimozione del lock alla chiusura e apertura automatica del browser sull'istanza già attiva da `AVVIA_REGISTRO_CLAM.bat`.
- **Slot autoritativi nella stampa incrementale su prestampato A3 (`A2`, `src/pdfEngine.mjs`, `src/server.mjs`, `src/integrity.mjs`, `public/app.js`):** `stampataPagina` e `stampataRigaFoglio` sono ora autoritativi e immutabili; le righe non stampate (attive o annullate) ricevono sempre il primo slot libero dopo lo slot massimo occupato nel volume con verifica dell'invariante `(volume, pagina, riga)` senza sovrapposizioni. L'accodamento a lotti già superati da righe stampate inserisce la riga dopo l'ultima stampata marcandola `fuoriSequenza: true` con avviso in UI e nei warning PDF; vietata l'eliminazione/sostituzione di righe non stampate che precedono righe stampate (`409 ELIMINAZIONE_SPOSTA_RIGHE_STAMPATE`, proponendo lo storno); estesa `Verifica Integrità` per rilevare slot duplicati o coordinate incoerenti.
- **Transazionalità memoria ↔ archivio ↔ audit su tutte le scritture (`A3`, `src/server.mjs`):** introdotto `commitMutation` eseguito dentro `withStoreLock` su tutte le rotte mutanti (righe, vendite, passaggi CSM, storni, stampe, volumi, cataloghi, utenti, configurazione, ripristino backup): mutazione applicata su cloni `structuredClone`, salvataggio su disco prima dell'aggiornamento dei riferimenti in RAM (nessuna divergenza memoria/disco su errori I/O), eventi di forzatura (`FORZATURA_GIACENZA`) accodati e scritti solo dopo il commit riuscito nell'ordine cronologico esatto, e coda di retry automatico con `systemAlert` visibile in UI (`"Evento audit non scritto"`) in caso di errore di scrittura su `audit.log`.
- **Concorrenza ottimistica obbligatoria su tutte le operazioni di riga (`A4`, `src/server.mjs`, `public/app.js`):** reso obbligatorio il controllo di versione (`expectedVersion` nel payload/`expectedVersions` o header HTTP `If-Match`) su `PUT`/`DELETE` riga, storno (`annulla`), aggiunta/rimozione vendite dirette, trasferimento `CDM → CSM` (con incremento garantito di `rowVersion` della partita CDM a ogni trasferimento parziale o totale) e ristampa (`print/reprint`): risposta `428 VERSIONE_RICHIESTA` se omessa, `409 CONFLITTO_VERSIONE` se superata; aggiornato il client `public/app.js` per inviare sempre `expectedVersion` + `If-Match` e ricaricare lo stato sui conflitti `409`/`428` preservando il testo digitato dall'operatore.
- **Eliminazione della credenziale hardcoded di forzatura e uniformazione dei controlli (`A5`, `src/forzatura.mjs`, `src/server.mjs`, `src/config.mjs`, `src/audit.mjs`, `public/`):** rimosso ogni valore predefinito o hardcoded dal codice e dalla documentazione. Con autenticazione attiva, ogni forzatura richiede la riautenticazione in tempo costante dell'utente corrente e un ruolo autorizzato (`admin` predefinito, configurabile in `config.forzatura.ruoliAutorizzati`) con opzione di doppio consenso (`config.forzatura.doppioConsenso`) tra due amministratori distinti entro `N` minuti. Con autenticazione disattivata, le forzature sono disabilitate finché l'amministratore non imposta una credenziale dedicata salvata come hash `scrypt` con salt in `data/forzatura.json` (mai esposta dalle API). Uniformati i controlli su tutte le forzature (inclusa `FORZATURA_GIACENZA` e modifiche/eliminazioni di righe stampate) con motivo descrittivo obbligatorio di almeno 15 caratteri non banali (`422`), backoff crescente per utente e per IP (`1m → 5m → 15m → 60m → blocco persistente fino al riavvio`) e registrazione completa in `audit.log` di identità, motivo e stato `prima`/`dopo`.
- **HTTPS obbligatorio in modalità LAN e divieto di downgrade silenzioso (`A6`, `src/server.mjs`, `src/config.mjs`, `src/auth.mjs`, `AVVIA_REGISTRO_CLAM.bat`, `public/`):** vietato il salvataggio (`422`) e l'avvio del server in modalità LAN o con autenticazione su bind non-loopback senza HTTPS valido (con scrittura dell'errore in `.port.err`); eliminato ogni downgrade silenzioso a HTTP quando `https.abilitato` è attivo ma certificato o chiave mancano o non sono validi (`tls.createSecureContext` + verifica X.509/chiave). Eccezione ammessa solo con flag esplicito sconsigliato `rete.consentiHttpInChiaro: true`, accompagnata da evento `AVVIO_HTTP_IN_CHIARO_LAN` nell'audit e banner di allerta permanente in UI. Attivati con HTTPS l'header `Strict-Transport-Security` e il prefisso `__Host-` (`__Host-clam_sid`, `Secure; HttpOnly; SameSite=Strict; Path=/`) con protezione da cookie tossing.
- **Prevenzione CSV Injection su tutti gli export (`M1`, `src/server.mjs`):** neutralizzate in `escapeCsvCell` tutte le celle testuali che iniziano con `=`, `+`, `-`, `@`, `\t` o `\r` anteponendo un apostrofo `'` prima della quotatura CSV standard su tutti i tracciati (registro CDM/CSM, quadratura, statistiche, etichette filtro e intestazioni), preservando intatte le date `gg/mm/aaaa`, i segnaposto singoli `-`/`—` e i numeri formattati dall'applicazione (incluse le giacenze negative numeriche).
- **Protezione anti mass-assignment con whitelist esplicite (`M2`, `src/validation.mjs`, `src/server.mjs`, `public/app.js`):** definita per ciascun registro la whitelist `EDITABLE_ROW_FIELDS` dei soli campi modificabili dall'utente ed eliminato ogni spread `{ ...existing, ...payload }`; rifiutato con `422 CAMPO_NON_AMMESSO` qualsiasi campo di sistema o sola lettura (`id`, `volumeId`, `rowVersion`, `stato`, `stampata*`, `creatoDa`, `createdAt`, `modificatoDa`, `updatedAt`, `annullata*`, `sostituitaDa`, `rettificaDi`, `venditeDirette`, `*Grams`) su `POST`/`PUT` righe, `PUT /api/state`, `PUT /api/config` e `POST`/`PATCH /api/users` (dove un `ruolo` non valido restituisce ora `422 RUOLO_NON_VALIDO` anziché venire ignorato).

---

## [Aggiornamento Operativo CLAM] — Eliminazione/Sostituzione Righe, Stampa Registro Ufficiale + Forzatura, Accodamento Lotti e Vendite Dirette DdT/Fattura

### Aggiunto e Modificato
- **Correzione *"Dati particolareggiati spedizioni"*, Vendite Dirette multiple (DdT / Fattura) e flusso unidirezionale `CDM → CSM`:**
  - Rimossa nel CDM la precompilazione automatica di *"Al CSM n° = IT 41"* e *"DdR Sigla = CL"* (compilati solo in caso di effettivo passaggio `CDM → CSM`, mai viceversa; rimosso ogni presupposto di scambio tra CDM).
  - Introdotta la gestione di **uno o più scarichi per vendita diretta (`DdT` o `Fattura`)** su ciascuna partita CDM (sia subito all'inserimento sia in più vendite parziali tramite il pulsante **`🧾 Vendite`**) e del trasferimento anche parziale verso il CSM (**`➡️ CSM`**), con calcolo esatto in grammi interi della **Giacenza residua** in **Quadratura**, **Statistiche** e **Storia Partita**.
  - **Layout di stampa PDF Clodia Print mantenuto invariato** per compatibilità con i fogli cartacei prestampati in uso, con mappatura esplicita nell'interfaccia (`DDT`/`FT` → col. *"DdR Sigla"*, N° documento → col. *"DdR n°"*, Destinatario/scarichi → col. *"Note"* nel CDM; N° DdT/Fattura → col. *"N° DdT"* nel CSM).
  - **Promemoria futura revisione grafica Clodia Print:** annotato in Impostazioni, codice (`src/pdfEngine.mjs`) e documentazione l'inserimento della colonna dedicata al *N° documento di nostra vendita (DdT / Fattura)* e *Destinatario* (rimuovendo *"Al CDM n°"*) alla prossima ristampa tipografica; i dati sono già archiviati in modo strutturato (`venditeDirette`).
- **Eliminazione e Sostituzione righe (`🗑️ Elimina` e `🔁 Sostituisci`) in CDM e CSM:** possibilità di eliminare una riga inserita oppure rimuoverla caricandone automaticamente i dati nel modulo per sostituirla nella stessa posizione (con ricalcolo immediato della Quadratura e registrazione `ELIMINAZIONE_RIGA` in `data/audit.log`).
- **Stampa su Registro Ufficiale e opzione `"Forzatura"` protetta (CDM e CSM):**
  - Confermando la **🖨️ Stampa Registro Ufficiale** (su prestampato A3 o modulo completo A3/A4, oppure sulla singola riga), la riga viene marcata come stampata su registro ufficiale e bloccata contro modifiche o eliminazioni.
  - Introdotta l'opzione **🔓 Forzatura** su entrambi i registri CDM e CSM: previa verifica della credenziale amministrativa di sblocco / riautenticazione e inserimento del motivo obbligatorio è possibile intervenire su una riga già stampata su registro ufficiale, tracciando l'intervento in `data/audit.log` (`MODIFICA_FORZATA_STAMPATA`, `ELIMINAZIONE_FORZATA_STAMPATA`).
- **Accodamento automatico per stesso Lotto / Partita (*Lotto* = *Partita*):**
  - Chiarita nell'interfaccia l'equivalenza **Partita / Lotto n°**.
  - Inserendo un nuovo acquisto/carico con un Lotto/Partita già presente nel registro, la nuova riga viene **accodata automaticamente** subito dopo le righe con lo stesso numero di partita (con somma automatica dei pesi del lotto in Quadratura e Statistiche).
  - Se il Lotto/Partita risulta già stampato su registro ufficiale, viene mostrato l'avviso di conferma *"Registro già stampato su registro ufficiale… Vuoi stampare comunque?"*; confermando con **Sì**, la riga viene aggiunta e accodata al lotto.

---

## [Fase 3] — Configurazione, Volumi, Ricerca 50k, Statistiche, Diagnostica e Multi-Postazione LAN

### Aggiunto
- **Configurazione azienda e frontespizio (`3.1`, `src/config.mjs`, `data/config.json`):**
  - Schema validato per ragione sociale, sedi e telefoni, parametri dei registri, rete e Veterinario Ufficiale, gestibile dalla scheda **⚙️ Impostazioni** con registrazione di ogni modifica in `data/audit.log`.
  - Calcolo automatico di `"DA PAG. … A PAG. …"` e `"N° PAGINE"` sul frontespizio a partire dal volume selezionato.
  - Sostituzione pulita del blocco testo del Veterinario Ufficiale sul frontespizio quando personalizzato in `config.json` (Soluzione A), mantenendo lo stream originale invariato al byte con i valori storici predefiniti.
- **Volumi multipli di registro (`3.2`, `src/volumes.mjs`):**
  - Gestione di volumi distinti per CDM e CSM con stati `aperto`, `chiuso` e `archiviato`, migrazione automatica senza perdite allo schema `v4` (`pre_v3_to_v4_*.json`) e numerazione partite annuale indipendente dai volumi.
  - Rilevamento esaurimento righe del volume (`VOLUME_PIENO`), procedura guidata di chiusura e apertura del volume successivo (`riparti_da_1` predefinito o `continua` configurabile) e blocco in sola lettura (`VOLUME_CHIUSO`) dei volumi chiusi/archiviati, che restano consultabili e stampabili in PDF.
- **Ricerca avanzata, prestazioni su 50.000 righe e Storia Partita (`3.3`, `src/search.mjs`):**
  - Barra filtri combinabili (date, numero partita, specie, sigla e numero DdT/DdR, destinatario, stato attiva/annullata, stampata sì/no, testo libero insensibile a maiuscole e accenti) con evidenziazione `<mark>` delle corrispondenze.
  - Indice normalizzato NFD in memoria (`WeakMap`) + paginazione DOM leggera (~22 ms per query combinata su 50.000 righe).
  - Applicazione coerente dei filtri attivi a export CSV e PDF con dicitura del filtro nell'intestazione del documento.
  - Modale **🕒 Storia Partita** che ricostruisce dall'audit log ingresso CDM, spedizioni CSM collegate, storni/rettifiche e giacenza residua.
- **Riepiloghi, statistiche e grafico SVG (`3.4`, `src/stats.mjs`):**
  - Scheda **📊 Statistiche** con riepiloghi mensili e annuali dei Kg per specie (ricevuti, cali e morie, uscita CDM, confezionati/spediti CSM e `% di calo`), per destinatario e per fornitore/zona di produzione.
  - Grafico a barre SVG generato senza librerie esterne, esportazione PDF A4 a 2 pagine e CSV, esclusione delle righe annullate con conteggio esplicito e verifica automatica di coincidenza al grammo con la Quadratura.
- **Uso su più postazioni LAN (`3.5`, `src/auth.mjs`, `data/users.json`):**
  - Supporto multi-postazione in LAN (disattivato per impostazione predefinita: bind esclusivo su `127.0.0.1` finché `rete.abilitaLan` non è abilitato esplicitamente in `data/config.json`), con supporto opzionale HTTPS nativo (`node:https`).
  - Autenticazione con password sottoposte a hash `crypto.scryptSync` + salt, cookie `HttpOnly; SameSite=Strict`, rate-limit anti-forza bruta e 4 ruoli (`admin`, `operatore_cdm`, `operatore_csm`, `sola_lettura`).
  - Controllo di concorrenza ottimistico sulle righe (`rowVersion` → `409 CONFLITTO_VERSIONE`), assegnazione atomica dei progressivi partita per inserimenti simultanei e selezione locale del profilo stampante per singola postazione.
- **Diagnostica, Verifica integrità e Ripristino guidato (`3.7`, `src/integrity.mjs`):**
  - Scheda **🩺 Stato Sistema** (versione, porta, percorso dati, spazio libero su disco, ultimo backup, ultimo controllo integrità).
  - Scansione **Verifica Integrità** su numerazione, pesi in grammi, quadratura e coerenza tra `data/audit.log` e `archivio_clam.json`.
  - Procedura di **Ripristino Guidato da Backup** con anteprima di data e numero righe CDM/CSM, conferma esplicita, backup preventivo `pre_ripristino_*.json` e registrazione in `audit.log`.

### Corretto
- **Allineamento numeri sul frontespizio (`3.1`):** i numeri `"DA PAG."` e `"A PAG."` (es. `"1"` e `"100"`) poggiano ora esattamente sulla linea di base del testo (`258,10 pt` su CDM, `261,75 pt` su CSM) con mascheratura pulita dei puntini sottostanti, eliminando il sollevamento e la sovrapposizione ai puntini.
- **Rimozione credito tipografico verticale (`3.6`):** rimossi tutti i blocchi vettoriali della scritta verticale `www.clodiaprint.com - Carico/scarico CDM/CSM` dal margine esterno sinistro della tabella sia in modalità *Bozza Originale* sia in *Modulo Pulito A3/A4*.

---

## [Fase 2] — Stampa Incrementale, Calibrazione, Campi Strutturati, Anagrafiche, Celle PDF ed Excel

### Aggiunto
- **Stampa incrementale su prestampato A3 (`2.1`):** tracciamento stato di stampa per riga (`stampata`, pagina, riga 1..31), stampa solo-testo all'esatto rigo del foglio parzialmente compilato, anteprima evidenziata in giallo, conferma esplicita post-stampa e ristampa tracciata nell'audit.
- **Profili di calibrazione stampante (`2.2`):** profili nominativi con Offset X/Y in mm, Scala % e Formato carta (A3/A4) + pagina PDF di calibrazione millimetrica con crocini quotati a `20,0 mm`.
- **Campi strutturati di tracciabilità CDM (`2.3`):** zona di produzione, classe sanitaria (`A/B/C`), data/ora inizio e fine depurazione e temperatura acqua (°C) composti automaticamente nella colonna *Note* del PDF senza alterare le righe storiche.
- **Anagrafiche disattivabili (`2.4`):** cataloghi strutturati per Specie, Destinatari con indirizzo, Fornitori/Zone (con classe predefinita) e Sigle DdR; vietata l'eliminazione (`409`) delle voci già utilizzate nelle registrazioni (consentita la sola disattivazione).
- **Numerazione CSM annuale (`2.5`):** formato `S-001/26` con azzeramento automatico al 1° gennaio e migrazione automatica delle righe storiche `S-001` in base all'anno della data.
- **Impaginazione celle PDF su 2 righe e avviso pre-stampa (`2.6`):** andata a capo automatica su 2 righe nelle celle strette, riduzione del corpo fino al limite minimo di **7 pt** reali sul foglio, troncamento con `"…"` oltre tale limite e banner di avviso prima della stampa.
- **Export CSV per Excel (`2.7`):** esportazione separata per CDM, CSM e Quadratura con filtro per periodo, BOM UTF-8, separatore `;`, virgola decimale, date `gg/mm/aaaa` e colonna *Stato*.

---

## [Fase 1] — Avvio Robusto, Salvataggio Atomico, Storni & Audit Log, Quadratura, Validazioni e Grammi

### Aggiunto
- **Avvio robusto su Windows (`1.1`):** `AVVIA_REGISTRO_CLAM.bat` con controllo versione Node `>= 22`, link di download in italiano, avvio produzione senza `--watch`, bind su `127.0.0.1`, fallback automatico porte `3456..3466` (`data/.port`) e apertura browser solo dopo risposta `200 OK` su `/health`.
- **Salvataggio atomico e backup a rotazione (`1.2`, `src/store.mjs`):** scrittura atomica (`tmp` + `fsync` + `rename`), serializzazione FIFO delle scritture concorrenti, backup giornalieri automatici in `data/backup/` (ultimi 30 conservati), backup pre-migrazione e recupero automatico da JSON corrotto senza sovrascrittura del file danneggiato.
- **Registro immodificabile e Audit Log (`1.3`, `src/audit.mjs`):** eliminata la cancellazione fisica delle righe; introdotto lo storno motivato con operatore obbligatorio, riga barrata nel PDF con dicitura `ANNULLATA` nelle *Note*, creazione opzionale di riga sostitutiva collegata, blocco modifica sulle righe stampate e `data/audit.log` append-only.
- **Quadratura delle partite (`1.4`, `src/quadratura.mjs`):** colonna *Giacenza residua* nel CDM, blocco/conferma tracciata nell'audit per spedizioni CSM eccedenti la giacenza e report Quadratura completo esportabile in PDF e CSV.
- **Validazioni e aritmetica in grammi interi (`1.5`, `1.6`, `1.7`, `src/validation.mjs`, `src/numbers.mjs`):** validazione condivisa client/server, parser numerico italiano rigoroso con rilevamento dei formati ambigui, calcoli interamente in grammi interi e suite di test automatici `node:test`.
