# C.L.A.M. Soc. Coop. — Software Registri Carico e Scarico CDM & CSM

Applicazione Node.js nativa (`>= 22.0.0`, ES modules, **nessuna dipendenza esterna npm**) per la compilazione, quadratura, analisi statistica e generazione PDF dei due registri ufficiali aziendali (Reg. CE 853/04 — Bollo CE **UE IT/41 CDM**):

1. **Registro CDM — Centro Depurazione Molluschi** (*Mod. 1129*, 31 righe per foglio)
2. **Registro CSM — Centro Smistamento / Spedizione Molluschi** (*Mod. 0276*, 31 righe per foglio)

---

## Requisiti e Avvio su Windows

- **Requisito:** Node.js versione **22 o superiore** (scaricabile da https://nodejs.org/it/download).
- **Avvio per gli operatori:** doppio clic su **`AVVIA_REGISTRO_CLAM.bat`**.
  - Verifica automaticamente la presenza e la versione di Node.js mostrando istruzioni chiare in italiano se assente.
  - Per impostazione predefinita avvia il server **esclusivamente in locale su `127.0.0.1`** (senza `--watch`), acquisendo il **lockfile esclusivo `data/.instance.lock`** (con PID, hostname, porta e timestamp). Se un'istanza è già attiva sulla stessa cartella `data/`, il server rifiuta il doppio avvio evitando qualsiasi perdita di dati e `AVVIA_REGISTRO_CLAM.bat` apre direttamente il browser sull'istanza esistente; i lock stantii lasciati da arresti anomali vengono ripuliti automaticamente. Il fallback sulle porte `3456..3466` interviene solo in caso di conflitto con programmi estranei.
  - Esegue il polling su `/health` e apre il browser solo quando il server risponde `200 OK` (con timeout di 15s e messaggio d'errore).
  - Al primo avvio crea un **archivio ufficiale vuoto** (i dati dimostrativi con prefisso `DEMO-` sono attivabili esclusivamente con `--demo` o `CLAM_DEMO=1`) e presenta il **Wizard di sicurezza** consigliando la creazione dell'account Amministratore e l'attivazione dell'autenticazione.
- **Comandi da terminale (`package.json`):**
  - `npm start` — avvia il server in modalità produzione (senza `--watch`).
  - `npm run dev` — avvia il server in modalità sviluppo (con `--watch`).
  - `npm run migrate` — esegue lo script di migrazione dell'archivio allo schema `v4` creando prima un backup in `data/backup/`.
  - `npm run build:release` — genera il pacchetto ZIP di distribuzione escludendo `.git/`, `data/*` reali, `audit.log` e file temporanei.
  - `npm test` — esegue l'intera suite di test automatici di sicurezza, integrità, PDF, concorrenza e scalabilità (`node:test`).

---

## Funzionalità Principali

### 1. Sicurezza Dati, Storno e Audit Log (Fase 1)
- **Salvataggio atomico e backup automatici (`src/store.mjs`):** scrittura su file temporaneo nella stessa cartella + `fsync` + `rename` atomico (con retry anti-blocco Windows), coda FIFO serializzata (`withStoreLock`), rotazione automatica dei backup giornalieri in `data/backup/` (conserva gli ultimi 30 giorni) e ripristino automatico dall'ultimo backup valido in caso di JSON danneggiato all'avvio (conservando intatto il file corrotto come `archivio_clam.corrotto_<timestamp>.json` con avviso nell'interfaccia).
- **Eliminazione, Sostituzione, Storno, Stampa Ufficiale con Forzatura e Audit Log (`src/audit.mjs`):**
  - Prima della stampa sul registro ufficiale, ogni riga (sia **CDM** che **CSM**) può essere modificata, **eliminata (`🗑️ Elimina`)** oppure **rimossa per sostituzione (`🔁 Sostituisci`, che ricarica i dati nel modulo per inserire la riga sostitutiva nella medesima posizione)**. Resta sempre disponibile anche lo **Storno (`🚫 Storna`)** con riga barrata e dicitura `ANNULLATA`.
  - Con **🖨️ Stampa Registro Ufficiale** (o il pulsante `🖨️` di riga), una volta confermata la stampa sul registro ufficiale le righe diventano **bloccate contro modifiche ed eliminazioni**.
  - Per intervenire eccezionalmente su una riga già stampata su registro ufficiale (sia CDM che CSM) o per forzare un superamento di giacenza è richiesta una **motivazione descrittiva obbligatoria di almeno 15 caratteri non banali** e l'**autorizzazione crittografica di forzatura**: con autenticazione attiva occorre la riautenticazione (password personale) di un utente con ruolo `admin` (con eventuale doppio consenso di un secondo `admin` se abilitato in `config.json`); in modalità locale senza autenticazione occorre la credenziale amministrativa di sblocco salvata come hash `scrypt` in `data/forzatura.json` (senza la quale la forzatura resta disabilitata, nessun valore predefinito). Ogni intervento o tentativo errato è tracciato in `data/audit.log` con backoff crescente anti-forza bruta.
  - Ogni intervento, esportazione backup o tentativo errato è tracciato in `data/audit.log` con **catena crittografica di hash SHA-256** (`seq`, `prevHash`, `hash`), sigillatura automatica `ANCORA_CATENA` di eventuali log storici, file di controllo anti-troncamento `data/audit.head` e **rotazione automatica per dimensione a `20 MB`** (`data/audit.seg.NNNNNN.log`) con continuità della catena tra segmenti.
  - **Accodamento per stesso Lotto / Partita** (*Lotto* e *Partita* coincidono): inserendo un nuovo acquisto/carico con un numero di Lotto/Partita già presente, la riga viene **accodata automaticamente** subito dopo le righe con lo stesso numero di partita (sommando le quantità nella Quadratura); se quel Lotto risulta già stampato su registro ufficiale compare l'avviso *"Registro già stampato: vuoi stampare comunque?"* per confermare l'aggiunta.
- **Calcoli in grammi interi e soglia di plausibilità (`src/numbers.mjs`, `src/validation.mjs`):** quantità, cali e giacenze sono calcolati esclusivamente in **grammi interi** (`1 kg = 1.000 g`), senza `parseFloat`. Accetta formati italiani (`1.200`, `1.200,5`, `450,5`), punto singolo con 1–2 cifre decimali (`450.5`), ignora spazi e `kg`, richiede conferma esplicita sui casi ambigui (es. `1,200` o `0.500`) e applica una **soglia di plausibilità configurabile** (`validazione.sogliaPlausibilitaKg`, default `50.000 Kg` per riga) oltre la quale occorre conferma esplicita su ingresso, uscita, vendita e spedizione.
- **Quadratura delle partite e Vendite Dirette DdT / Fattura (`src/quadratura.mjs`):**
  - Dal **CDM** le uscite principali avvengono per **vendita diretta tramite DdT o Fattura** (anche frazionata in **più scarichi/documenti** sulla stessa partita tramite il pulsante **`🧾 Vendite`** o il riquadro rapido di vendita nel modulo di inserimento), oltre all'eventuale passaggio unidirezionale **`CDM → CSM`** (**`➡️ CSM`**, per l'intera partita o una quota parziale — mai da CSM a CDM; nessun uso precompilato di scambi tra CDM).
  - Calcolo live della **Giacenza residua** (`Uscita depurata − Vendite dirette DdT/Fatture − Passaggi a CSM`), blocco `409` (superabile solo con conferma motivata nell'audit) in caso di superamento giacenza, scheda **⚖️ Quadratura** esportabile in PDF e CSV con dettaglio separato tra *Vendita Diretta* e *Inviato a CSM*.
  - **Mappatura attuale sul foglio prestampato Clodia Print (layout PDF invariato):** Tipo documento (`DDT` o `FT`) → col. *"DdR Sigla"*, N° DdT/Fattura → col. *"DdR n°"*, Destinatario ed eventuali scarichi multipli → col. *"Note"*, e *"Al CSM n°"* valorizzato solo in caso di effettivo invio al CSM. *(Promemoria futura revisione tipografica Clodia Print: prevedere colonna dedicata a N° documento di vendita DdT/Fattura e Destinatario rimuovendo "Al CDM n°"; i dati sono già salvati in forma strutturata in `venditeDirette`).*

### 2. Stampa Incrementale, Calibrazione, Anagrafiche, Celle PDF ed Excel (Fase 2)
- **Stampa incrementale su prestampato A3 (`🖨️ Stampa Righe Nuove`) vs Modulo Completo A3/A4:**
  - **Modalità Prestampato A3 (`solo_dati_a3`, incrementale):** le posizioni già impresse sul foglio fisico (`stampataPagina`, `stampataRigaFoglio` `1..31`) sono **autoritative e immutabili**. Le nuove righe non stampate (incluse eventuali righe annullate, che occupano comunque un rigo fisico) vengono sempre assegnate al **primo slot libero successivo allo slot massimo già occupato nel volume**, garantendo che nessuna coppia `(volume, pagina, riga)` venga mai sovrascritta. Se un nuovo carico viene accodato a un Lotto/Partita seguito da altre righe già stampate, la riga viene posizionata dopo l'ultima riga stampata e marcata `fuoriSequenza` con avviso esplicito nell'interfaccia e negli avvisi PDF. Non è consentito eliminare o sostituire righe non stampate che precedono righe già stampate (occorre utilizzare lo **Storno `🚫 Storna`**).
  - **Modalità Modulo Completo A3/A4 (`modulo_a3` / `modulo_a4`, rigenerazione totale):** genera ex novo l'intero tracciato grafico e i dati seguendo l'ordine sequenziale dell'archivio del volume.
  - Prevede anteprima evidenziata in giallo, conferma esplicita **"✅ Ho stampato correttamente"** e funzione **🔄 Ristampa** registrata nell'audit.
- **Profili di calibrazione stampante e Foglio millimetrico (`📐 Profili`):** profili nominativi con Offset X/Y in mm, Scala % e Formato carta (A3/A4) + pagina PDF di calibrazione con crocini quotati a `20,0 mm` dai bordi (`/api/pdf/calibrazione`).
- **Tracciabilità strutturata CDM e Anagrafiche disattivabili:** campi strutturati CDM (zona, classe `A/B/C`, inizio/fine depurazione, temperatura °C) composti automaticamente in *Note*; cataloghi Specie, Destinatari con indirizzo, Fornitori/Zone e Sigle DdR con divieto di eliminazione (`409`) delle voci già usate (solo disattivazione).
- **Numerazione CSM annuale (`S-001/26`), celle PDF su 2 righe (min. 7 pt) ed Export CSV Excel:** andata a capo automatica su 2 righe nelle celle strette, riduzione fino al minimo tassativo di **7 pt** e avviso pre-stampa in caso di troncamento `"…"`.

### 3. Configurazione Azienda, Volumi, Ricerca Rapida, Statistiche, Diagnostica e Multi-Postazione (Fase 3)
- **Configurazione azienda e frontespizio (`data/config.json`, `⚙️ Impostazioni`):**
  - Configurazione validata (con traccia nell'audit) di ragione sociale, sedi e recapiti, parametri dei registri e Veterinario Ufficiale (Soluzione A: tracciato originale invariato coi valori storici, sostituzione pulita del blocco testo se personalizzato; bollo **UE IT/41 CDM** fisso e non modificabile).
  - Il frontespizio calcola da solo `"DA PAG. … A PAG. …"` e `"N° PAGINE"` dal volume selezionato, con numeri allineati esattamente sulla linea di base senza sovrapporsi ai puntini; rimossa la scritta verticale marginale `www.clodiaprint.com`.
- **Volumi multipli di registro (`📚 Volume Registro`):**
  - Gestione volumi (`aperto`, `chiuso`, `archiviato`) per CDM e CSM. A fine capienza propone la chiusura e l'apertura del volume successivo (predefinito: ripartenza da Pag. 1, configurabile anche in continuità da Pag. 101).
  - I volumi chiusi/archiviati sono in **sola lettura** ma restano sempre consultabili e stampabili in PDF col proprio frontespizio. La numerazione delle partite resta annuale e indipendente dai volumi.
- **Ricerca combinata (50.000+ righe) e Storia di una Partita (`src/search.mjs`):**
  - Filtri combinabili (date, partita, specie, sigla e n° DdT/DdR, destinatario, stato, stampata sì/no, testo libero insensibile a maiuscole e accenti) con evidenziazione `<mark>` dei risultati, scansione indicizzata in ~22 ms su 50.000 righe e dicitura del filtro riportata in testa a CSV e PDF.
  - Vista **🕒 Storia Partita** che ricostruisce dall'`audit.log` ingresso CDM, spedizioni CSM collegate, storni/rettifiche e giacenza residua.
- **Riepiloghi e Statistiche (`📊 Statistiche`, `src/stats.mjs`):**
  - Tabelle mensili e annuali per specie (con `% di calo`), per destinatario e per fornitore/zona, più grafico SVG nativo (esportabili in PDF e CSV). Esclude le righe annullate indicandone il conteggio e garantendo coincidenza al grammo con la Quadratura.
- **Stato del sistema e Verifica integrità (`🩺 Stato Sistema`, `src/integrity.mjs`):**
  - Diagnostica completa (versione, porta, percorso dati, spazio libero su disco, ultimo backup), scansione **Verifica Integrità** (numerazione, calcoli in grammi, quadratura e coerenza `audit.log` ↔ archivio) e **Ripristino Guidato** con anteprima prima della conferma.

---

## Guida all'Installazione e Configurazione Multi-Postazione (LAN Aziendale)

Per impostazione predefinita il programma è **isolato in locale (`127.0.0.1`)**. Per condividere un unico archivio tra più PC nella stessa rete aziendale o VPN (es. ufficio CDM, ufficio CSM, filiali di Vicenza e Bologna):

1. **Scelta del PC Server:** individua il PC o mini-server Windows dell'ufficio principale che ospiterà l'archivio `data/` e resterà acceso durante l'orario operativo. Avvia `AVVIA_REGISTRO_CLAM.bat` su quel PC.
2. **Creazione degli Utenti e Ruoli (obbligatoria prima dell'apertura LAN):**
   - Apri la scheda **⚙️ Impostazioni** → sezione **👥 Utenti e Ruoli Operatori**.
   - Crea almeno un account con ruolo **Amministratore** (`admin`, password personale di **almeno 12 caratteri**, diversa da username/nome e non banale, sottoposta a hash `crypto.scrypt` asincrono `N=32768, r=8, p=1`) e gli account per gli operatori:
     - **Amministratore (`admin`):** accesso completo a registri, impostazioni, volumi, utenti e backup.
     - **Operatore CDM (`operatore_cdm`):** inserimento, modifica, storno e stampa su CDM; consultazione CSM e Quadratura.
     - **Operatore CSM (`operatore_csm`):** inserimento, trasferimento da CDM, modifica, storno e stampa su CSM; consultazione CDM e Quadratura.
     - **Sola Lettura (`sola_lettura`):** consultazione registri, storia partite, statistiche ed export PDF/CSV.
3. **Attivazione dell'accesso LAN (HTTPS obbligatorio):**
   - Nella stessa scheda **⚙️ Impostazioni** → **🔒 Rete LAN e Autenticazione**, spunta **"Esponi server sulla rete LAN aziendale"** (l'autenticazione diventa automaticamente obbligatoria), abilita **HTTPS / TLS** indicando i percorsi validi del certificato (`.crt`/`.pem`) e della chiave privata (`.key`), verifica la porta (`3456`) e clicca **💾 Salva Opzioni Rete in config.json**.
   - Il server **rifiuta l'avvio senza downgrade a HTTP** se in modalità LAN manca HTTPS o se il certificato/chiave sono assenti o non validi. In HTTPS sono attivi `Strict-Transport-Security` e il cookie protetto `__Host-clam_sid` (`Secure; HttpOnly; SameSite=Strict; Path=/`). *(L'eccezione esplicita `rete.consentiHttpInChiaro: true` in `data/config.json` è **fortemente sconsigliata** perché espone credenziali in chiaro sulla rete locale; se attivata, mostra un banner permanente di allerta e registra `AVVIO_HTTP_IN_CHIARO_LAN` nell'audit).*
   - Consenti nel **Windows Defender Firewall** del PC server il traffico TCP in ingresso sulla porta `3456` solo per il profilo **Rete Privata / Aziendale**.
   - Chiudi e riavvia `AVVIA_REGISTRO_CLAM.bat` sul PC server.
4. **Accesso dalle altre postazioni e Stampante per Postazione:**
   - Sugli altri PC della rete apri il browser (Edge/Chrome) all'indirizzo `https://NOME-PC-SERVER:3456` (o IP statico LAN del server, es. `https://192.168.1.50:3456`) ed effettua il login.
   - Su ciascun PC apri **⚙️ Impostazioni** → **🖥️ Questa Postazione** (oppure il menu profilo sopra l'anteprima PDF) e seleziona il **profilo di calibrazione della stampante collegata a quel PC**: la scelta resta memorizzata localmente sulla singola postazione senza interferire con le stampanti degli altri uffici.
   - **Gestione automatica della concorrenza:** se due operatori registrano nello stesso istante la partita successiva, il server assegna atomicamente due numeri consecutivi senza duplicati; se due operatori modificano contemporaneamente la stessa riga, il controllo di versione (`rowVersion`) blocca la sovrascrittura silenziosa con un avviso italiano aggiornando i dati a schermo.

---

## Procedure di Backup e Ripristino

### Perimetro completo di Backup/Ripristino in `data/`
Il perimetro ufficiale di continuità operativa comprende **tutti** i seguenti file della cartella `data/`:
- `data/archivio_clam.json` — archivio principale dei registri, righe, vendite dirette e volumi (schema `v4`).
- `data/audit.log` (+ eventuali segmenti ruotati `data/audit.seg.NNNNNN.log`) e `data/audit.head` — registro immutabile append-only protetto da catena di hash SHA-256 e sigillo anti-troncamento.
- `data/users.json` — anagrafica utenti e ruoli con password sottoposte a hash `scrypt` + salt.
- `data/forzatura.json` — credenziale amministrativa di sblocco locale (`scrypt` + salt) quando l'autenticazione multi-utente è disattivata.
- `data/config.json` — configurazione azienda, sedi, veterinario, volumi, rete/HTTPS e politica di backup.
- `data/backup/archivio_clam_YYYY-MM-DD.json` — snapshot automatici giornalieri (conservati gli ultimi `30`, configurabile con `backup.maxGiornalieri`).
- `data/backup/archivio_clam_YYYY-MM-DD_HHMMSS.json` — snapshot automatici intraday creati dopo ogni salvataggio se sono trascorsi almeno `10` minuti dal precedente (conservati gli ultimi `48`, configurabili con `backup.intervalloIntradayMinuti` e `backup.maxIntraday`).
- `data/backup/pre_v*_to_v*_*.json` e `pre_ripristino_*.json` — backup preventivi creati prima di ogni migrazione o ripristino (conservati gli ultimi `20` con `backup.maxPreOperazione`, **senza mai cancellare i backup generati da migrazioni dell'ultimo mese**).

### Copia esterna automatica verificata (`backup.cartellaEsterna`) e Backup manuale
- **Copia esterna automatica con verifica SHA-256:** impostando in `data/config.json` la chiave `"backup": { "cartellaEsterna": "D:\\Backup_CLAM" }` (unità esterna USB o percorso di rete UNC `\\\\NAS\\Backup_CLAM`), dopo ogni nuovo snapshot giornaliero e a ogni chiusura del programma vengono copiati automaticamente `archivio_clam.json`, `audit.log` (+ segmenti ruotati), `audit.head`, `users.json`, `forzatura.json` e `config.json` con **rilettura integrale e confronto dell'hash SHA-256** (`backup_manifest.json`). Eventuali errori di copia mostrano immediatamente un avviso di sistema in cima all'interfaccia; la scheda **🩺 Stato Sistema** riporta data/ora dell'ultima copia esterna e avvisa se assente o più vecchia di 7 giorni.
- **Backup manuale:** dalla scheda **🩺 Stato Sistema** (oppure **⚙️ Impostazioni**) clicca **💾 Scarica Backup Attuale (.json)** e archivia su supporto esterno anche `data/audit.log`, `data/audit.head`, `data/users.json` e `data/config.json`.

### Come eseguire il Ripristino da Backup
1. **Ripristino Guidato dall'interfaccia (consigliato):**
   - Apri la scheda **🩺 Stato Sistema** → sezione **📂 Ripristino Guidato da Backup**.
   - Scegli uno snapshot giornaliero o intraday dal menu a tendina `data/backup/` e clicca **👁️ Mostra Anteprima** (oppure carica un file `.json` esterno con **📁 Scegli file .json dal PC**).
   - Controlla nel riquadro di anteprima la **data del backup**, il **numero di righe CDM e CSM** e l'eventuale avviso di impatto su righe già stampate.
   - Inserisci la credenziale amministrativa di riautenticazione/sblocco (e la motivazione di almeno 15 caratteri qualora il backup rimuova o modifichi righe già stampate) e clicca **✅ Confermo: Ripristina questo Backup**: il programma salva prima lo stato corrente in `data/backup/pre_ripristino_<timestamp>.json`, ripristina l'archivio e registra l'evento `RIPRISTINO_BACKUP` (con hash SHA-256, conteggi e differenze ID) in `data/audit.log`.
2. **Ripristino automatico all'avvio in caso di file danneggiato:**
   - Se `data/archivio_clam.json` risultasse danneggiato all'avvio, il programma lo conserva intatto in `archivio_clam.corrotto_<timestamp>.json`, ripristina lo snapshot intraday/giornaliero valido più recente per data nel nome file, registra `RIPRISTINO_AUTOMATICO_AVVIO` nell'audit e segnala nel banner in alto le ore e le righe potenzialmente perse.
3. **Ripristino completo del perimetro da copia esterna a programma chiuso:**
   - Chiudi il server Node, conserva una copia dell'intera cartella `data/` corrente, ricopia dalla cartella esterna `archivio_clam.json`, `audit.log` (+ eventuali `audit.seg.*.log`), `audit.head`, `users.json`, `forzatura.json` e `config.json` dentro `data/`, riavvia `AVVIA_REGISTRO_CLAM.bat` ed esegui **🔍 Verifica Integrità Ora** dalla scheda **🩺 Stato Sistema**.
