# Manuale d'Istruzioni — Registri Carico e Scarico Molluschi CDM & CSM
**C.L.A.M. Soc. Coop. • Chioggia (VE) • Bollo CE `UE IT/41 CDM` (Reg. CE 853/04)**

---

## Indice Rapido
1. [Benvenuto e Panoramica](#1-benvenuto-e-panoramica)
2. [Primo Avvio e Accesso](#2-primo-avvio-e-accesso)
3. [Mappa dell'Interfaccia](#3-mappa-dellinterfaccia)
4. [Guide Passo-Passo](#4-guide-passo-passo)
   - [4.1 Registrare un carico nel Centro Depurazione (CDM)](#41-registrare-un-carico-nel-centro-depurazione-cdm)
   - [4.2 Registrare una o più Vendite Dirette (DdT o Fattura) dal CDM](#42-registrare-una-o-più-vendite-dirette-ddt-o-fattura-dal-cdm)
   - [4.3 Trasferire merce dal CDM al CSM (Passaggio interno)](#43-trasferire-merce-dal-cdm-al-csm-passaggio-interno)
   - [4.4 Registrare un'operazione nel Centro Smistamento / Spedizione (CSM)](#44-registrare-unoperazione-nel-centro-smistamento--spedizione-csm)
   - [4.5 Correggere un errore: Modifica, Sostituzione, Eliminazione e Storno](#45-correggere-un-errore-modifica-sostituzione-eliminazione-e-storno)
   - [4.6 Cercare partite, filtrare l'elenco e consultare la Storia Partita](#46-cercare-partite-filtrare-lelenco-e-consultare-la-storia-partita)
   - [4.7 Controllare le giacenze con la Quadratura e leggere le Statistiche](#47-controllare-le-giacenze-con-la-quadratura-e-leggere-le-statistiche)
   - [4.8 Stampare sul Registro Ufficiale (Fogli Prestampati A3 o Fogli Bianchi)](#48-stampare-sul-registro-ufficiale-fogli-prestampati-a3-o-fogli-bianchi)
   - [4.9 Chiudere un Volume pieno e aprirne uno nuovo](#49-chiudere-un-volume-pieno-e-aprirne-uno-nuovo)
   - [4.10 Esportare elenchi in PDF e per Excel (CSV)](#410-esportare-elenchi-in-pdf-e-per-excel-csv)
   - [4.11 Guida per l'Amministratore (Stampanti, Anagrafiche, Utenti, Forzature, Backup e Rete)](#411-guida-per-lamministratore-stampanti-anagrafiche-utenti-forzature-backup-e-rete)
5. [Consigli Pratici e Scorciatoie](#5-consigli-pratici-e-scorciatoie)
6. [Risoluzione dei Problemi (FAQ)](#6-risoluzione-dei-problemi-faq)

---

## 1. Benvenuto e Panoramica

### Cos'è e a cosa serve l'applicazione
**Registri Carico e Scarico Molluschi CDM & CSM** è il programma aziendale di **C.L.A.M. Soc. Coop.** pensato per compilare, controllare e stampare in modo semplice e sicuro i due registri sanitari ufficiali previsti dal **Regolamento CE 853/04**:

- **Registro CDM (Centro Depurazione Molluschi — Mod. 1129):** registra le partite di molluschi ricevute, i dati di depurazione (bins, ore, zona, classe sanitaria, temperatura), i cali e le uscite per **vendita diretta** (con DdT o Fattura) o per **passaggio interno al CSM**.
- **Registro CSM (Centro Smistamento / Spedizione Molluschi — Mod. 0276):** registra i molluschi provenienti dal CDM o dall'esterno, i cali di lavorazione, il peso confezionato e le spedizioni di vendita ai clienti.

Il programma elimina i calcoli manuali con la calcolatrice, impedisce errori di trascrizione tra i due registri, tiene il conto automatico delle giacenze residue di ogni partita e stampa i dati **esattamente dentro le caselle dei fogli cartacei A3 prestampati Clodia Print** (oppure genera l'intero modulo ufficiale su fogli bianchi A3 o A4).

📸 `[INSERISCI IMMAGINE: Vista completa della schermata iniziale aperta sulla scheda "CDM - Centro Depurazione", con a sinistra il modulo di inserimento e la tabella e a destra l'anteprima del foglio PDF ufficiale con il bollo UE IT/41 CDM]`

### A chi è rivolto
Non serve alcuna competenza informatica per usare il programma. Il manuale accompagna tutti i ruoli previsti in azienda:
- **Operatori CDM e Operatori CSM:** inseriscono i carichi, registrano vendite e spedizioni, controllano la quadratura e lanciano le stampe.
- **Amministratore:** configura i dati aziendali, le stampanti, gli utenti, i backup su chiavetta/disco di rete e autorizza eventuali correzioni straordinarie (*Forzature*) su righe già stampate.
- **Consultazione / Sola Lettura (es. verifiche interne o Veterinario Ufficiale):** può consultare tutti i registri, la quadratura, la storia delle partite e scaricare stampe di controllo senza rischio di modificare i dati.

### Requisiti minimi per lavorare bene
- **Computer:** PC con sistema operativo **Windows 10 o Windows 11**.
- **Componente di base:** **Node.js** versione **22 o successiva** installato una sola volta sul PC che ospita il programma (se manca, il programma ti avvisa in italiano all'avvio mostrandoti dove scaricarlo).
- **Browser consigliato:** **Microsoft Edge** oppure **Google Chrome** aggiornati (già presenti su Windows).
- **Connessione Internet:** **NON richiesta**. Il programma funziona al 100% sul computer dell'ufficio o sulla rete interna aziendale, anche se Internet è assente.
- **Stampante:** stampante **A3** per la stampa sui moduli cartacei ufficiali prestampati (oppure stampante **A4** per bozze, riepiloghi e consultazioni).

---

## 2. Primo Avvio e Accesso

### Avviare il programma sul PC principale
1. Apri la cartella del programma sul computer (ad esempio `Registro CDM`).
2. Fai **doppio clic** sul file **`AVVIA_REGISTRO_CLAM.bat`** (l'icona con l'ingranaggio o la finestra dei comandi).
3. Si aprirà una piccola finestra nera di servizio e, dopo un paio di secondi, si aprirà da solo il tuo browser con la schermata dei registri.

📸 `[INSERISCI IMMAGINE: Cartella di Windows con un riquadro rosso e una freccia sul file "AVVIA_REGISTRO_CLAM.bat"]`

> ⚠️ **Attenzione — Non chiudere la finestra nera mentre lavori:**
> La finestra nera che rimane ridotta nella barra in basso è il "motore" del registro. Tienila aperta (anche ridotta a icona) per tutto il turno di lavoro. Chiudila solo a fine giornata, dopo aver chiuso la scheda del browser: alla chiusura il programma eseguirà in automatico anche l'ultima copia di sicurezza esterna (se configurata).

> 💡 **Suggerimento — E se faccio doppio clic due volte per sbaglio?**
> Nessun problema! Il programma riconosce di essere già acceso per proteggere l'archivio e apre semplicemente una scheda del browser collegata al registro già attivo, senza mai creare doppioni.

### Cosa succede la primissima volta: Configurazione Iniziale di Sicurezza
La prima volta in assoluto che apri il programma con un archivio nuovo, compare al centro dello schermo la finestra **🛡️ Configurazione Sicurezza al Primo Avvio**.

📸 `[INSERISCI IMMAGINE: Finestra "Configurazione Sicurezza al Primo Avvio" con il menu a tendina "Modalità di protezione" evidenziato da un cerchio rosso]`

Hai due possibilità (da scegliere insieme al responsabile dell'ufficio):

#### Opzione A (Consigliata) — Attivare l'accesso con Nome Utente e Password
Ogni operatore entra con le proprie credenziali personali e il programma firma automaticamente ogni registrazione con il suo nome verificato:
1. Lascia selezionata la voce **✅ Attiva autenticazione e crea Amministratore (Consigliato)**.
2. Inserisci uno **Username Amministratore** (es. `mario.rossi`, senza spazi).
3. Inserisci il **Nome e Cognome Amministratore** (es. `Mario Rossi`).
4. Scegli una **Password Amministratore** sicura (deve avere **almeno 12 caratteri**, non essere uguale al tuo nome o username e non essere una parola banale).
5. Fai clic su **Conferma Configurazione Iniziale**.

#### Opzione B — Uso su singolo PC d'ufficio senza login all'ingresso
Se il computer è usato in postazione singola e preferite non digitare la password a ogni apertura:
1. Dal menu a tendina scegli **⚠️ Mantieni autenticazione disattivata in locale**.
2. Scrivi il **Nome e Cognome Responsabile** che sta effettuando questa scelta.
3. Imposta una **Credenziale amministrativa di sblocco locale** (almeno 12 caratteri) e conservala con cura: servirà per cambiare impostazioni importanti, ripristinare backup o sbloccare righe già stampate.
4. Fai clic su **Conferma Configurazione Iniziale**.

### Accedere ogni giorno al registro
- **Se l'accesso con password è attivo:** all'apertura compare la finestra **🔐 Accesso Registri C.L.A.M. Soc. Coop.**. Inserisci il tuo **Username** e la tua **Password** e premi **Accedi**.
  - *Nota:* dopo **30 minuti di inattività** (nessun clic o scrittura), per sicurezza il programma chiude la sessione e ti chiederà di reinserire la password.
  - Se l'Amministratore ti ha appena creato o reimpostato la password, al primo ingresso si aprirà in automatico la finestra **🔑 Cambio Password Personale** per farti scegliere una password conosciuta solo da te.
- **Se l'accesso con password è disattivato:** entri subito nel registro. Prima di inserire qualunque riga, controlla in alto a destra la casella **👤 Operatore:** e scrivi il tuo **Nome e Cognome reale** (es. `Luca Bianchi`).

📸 `[INSERISCI IMMAGINE: Dettaglio dell'angolo in alto a destra della barra blu scura, con una freccia sulla casella "👤 Operatore" e sui pulsanti "🔑 Password" e "🚪 Esci"]`

> ⚠️ **Attenzione:**
> Quando il login è disattivato, il programma **non accetta** una casella Operatore vuota o la parola generica `"Operatore"`: richiede sempre nome e cognome reali di chi sta compilando il registro.

### Cambiare la propria password o uscire
Quando hai effettuato l'accesso con il tuo utente, in alto a destra trovi due pulsanti:
- **🔑 Password:** apre la finestra per cambiare la tua password personale (inserendo quella attuale e quella nuova da almeno 12 caratteri). Dalla stessa finestra puoi anche premere **🚪 Esci da tutti i dispositivi** se hai lasciato il tuo profilo aperto su un altro PC.
- **🚪 Esci:** chiude subito la tua sessione quando lasci il computer a un collega.

---

## 3. Mappa dell'Interfaccia

La schermata è divisa in **quattro zone principali**, studiate per avere tutto sott'occhio senza mai cambiare pagina.

📸 `[INSERISCI IMMAGINE: Schermata intera con 4 grandi numeri cerchiati in rosso: (1) Barra superiore blu scura, (2) Barra Volume e Riquadri riepilogativi KPI, (3) Modulo "Nuova Registrazione" + Barra Filtri + Tabella righe a sinistra, (4) Pannello "Anteprima PDF" a destra]`

### Zona 1 — Barra Superiore (Sempre visibile)
Da sinistra a destra trovi:
- **Bollo `UE IT/41 CDM` e intestazione aziendale:** conferma che stai lavorando sul registro ufficiale C.L.A.M. Soc. Coop.
- **Le 6 schede di navigazione:**
  1. **`CDM` Centro Depurazione:** registro Mod. 1129 (mostra anche il numero totale di righe).
  2. **`CSM` Centro Smistamento / Spedizione:** registro Mod. 0276.
  3. **`⚖️ Quadratura`:** controllo automatico delle giacenze residue di ogni partita CDM (mostra il numero di partite con segnalazioni).
  4. **`📊 Statistiche`:** riepiloghi per specie, mese, anno, percentuale di calo, clienti e zone.
  5. **`⚙️ Impostazioni`:** dati azienda, veterinario, profili stampante, utenti e anagrafiche.
  6. **`🩺 Stato Sistema`:** salute dell'archivio, controllo integrità e ripristino guidato dei backup.
- **Riquadro `👤 Operatore` e indicatore `Salvataggio attivo`:** mostra chi sta lavorando e conferma in tempo reale quando ogni modifica è salvata su disco.
- **I 3 pulsanti rapidi di stampa in alto a destra:**
  - **`🖨️ Stampa Registro Ufficiale`:** apre la finestra guidata per stampare sui fogli cartacei ufficiali e bloccare le righe stampate.
  - **`👁️ Anteprima`:** mostra o nasconde il pannello con l'anteprima del PDF sulla destra (utilissimo su schermi piccoli per allargare la tabella).
  - **`📥 PDF CDM` (o `📥 PDF CSM`):** scarica subito una copia PDF di consultazione del registro che stai guardando.

### Banner informativi sotto la barra superiore
In situazioni particolari possono comparire fasce colorate subito sotto l'intestazione:
- **Fascia gialla `🔓 Accesso non protetto – operatore non verificato`:** ti ricorda che il login con password è spento su questo PC.
- **Fascia gialla/rossa di avviso sistema (con pulsante `Ho preso visione`):** segnala eventi importanti da controllare (ad esempio una copia su chiavetta esterna non riuscita perché la chiavetta era scollegata).
- **Fascia `🧪 MODALITÀ DEMO ATTIVA`:** compare solo se il programma è stato avviato in modalità di prova; non va mai usata per registrazioni ufficiali.

### Zona 2 — Barra del Volume e Riquadri Numerici (KPI)
- **`📚 Volume Registro:`** permette di vedere in quale volume cartaceo stai scrivendo (es. *Volume 1 — Aperto, Pag. 1–100*), quante righe e pagine restano disponibili, o di consultare i volumi chiusi negli anni precedenti.
- **Riquadri riepilogativi:** mostrano a colpo d'occhio totali ricevuti, cali, merce uscita e righe ancora da stampare.

### Zona 3 — Modulo di Inserimento, Filtri e Tabella del Registro
- **Scelta rapida specie:** pulsanti cliccabili (*Vongole Veraci*, *Cozze*, *Ostriche*, ecc.) per compilare la specie con un solo clic.
- **Riquadro `➕ Nuova Registrazione`:** i campi ordinati nello stesso ordine delle colonne del modulo cartaceo.
- **Barra dei Filtri e Strumenti:** per cercare per data, partita, specie, documento, cliente o testo libero, oppure aprire **🕒 Storia Partita**, **📊 Esporta CSV (Excel)** e **📜 Registro Audit**.
- **Tabella delle Registrazioni:** mostra tutte le righe del registro.

#### Guida rapida alle icone presenti a destra di ogni riga della tabella
| Pulsante sulla riga | Dove compare | Cosa fa |
| :--- | :--- | :--- |
| **`🕒`** | CDM e CSM | Apre subito la **Storia Completa** della partita CDM (ingressi, vendite, passaggi a CSM e modifiche). |
| **`🧾 Vendite`** | Solo CDM | Apre la finestra per registrare o consultare **una o più vendite dirette** (DdT o Fattura) su quella partita. |
| **`➡️ CSM`** | Solo CDM | Trasferisce tutta o una parte della merce rimasta in giacenza **dal CDM al registro CSM**. |
| **`➕ Sped.`** | Solo CSM | Prepara una nuova riga di spedizione CSM collegata alla stessa partita CDM (utile per vendite frazionate a più clienti). |
| **`🖨️`** | Riga non stampata | Segna subito quella singola riga come già stampata sul registro ufficiale (bloccandola). |
| **`🔁 Sostituisci`** | Riga non stampata | Rimuove la riga errata e ricarica tutti i suoi dati nel modulo in alto, pronti da correggere e reinserire nello stesso posto. |
| **`🗑️ Elimina`** | Riga non stampata | Cancella una riga appena inserita per errore che **non** è ancora stata stampata (e non precede righe già stampate). |
| **`🚫 Storna`** | CDM e CSM | **Annulla ufficialmente** la riga tracciando una riga di barratura sul PDF (come sul cartaceo), chiedendo il motivo e permettendo di creare subito la riga corretta. |
| **`🔒🖨️`** | Riga già stampata | Indica in quale **Pagina e Riga** del foglio ufficiale è stata stampata; cliccandola permette di ristamparla. |
| **`🔓 Forzatura`** | Riga già stampata | Riservato all'Amministratore: sblocca temporaneamente una riga già stampata (con password e motivo dettagliato) per correzioni straordinarie. |

📸 `[INSERISCI IMMAGINE: Zoom ravvicinato sull'ultima colonna "Azioni" di due righe della tabella CDM: una riga nuova non stampata (con i pulsanti 🕒, 🧾 Vendite, ➡️ CSM, 🖨️, 🔁 Sostituisci, 🗑️ Elimina, 🚫 Storna) e una riga già stampata (con i pulsanti 🔒🖨️ e 🔓 Forzatura)]`

### Zona 4 — Pannello Anteprima PDF Live (a destra)
Mostra in tempo reale come apparirà il foglio stampato. In alto nel pannello puoi cambiare al volo:
- Il **Profilo di calibrazione stampante**;
- Il **Formato di visualizzazione** (*Modulo Pulito A3*, *Modulo Pulito A4*, *Bozza Originale Clodia Print*, *Solo Testo per Carta Prestampata A3*);
- La spunta **Frontespizio** (per includere o nascondere la copertina del volume).

---

## 4. Guide Passo-Passo

---

### 4.1 Registrare un carico nel Centro Depurazione (CDM)

Usa questa procedura ogni volta che arriva una nuova partita di molluschi da depurare (o già pronta per la registrazione sul Mod. 1129).

1. Fai clic sulla scheda **`CDM — Centro Depurazione`** in alto a sinistra.
2. Se l'accesso con password è spento, verifica che in alto a destra nella casella **`👤 Operatore`** ci sia il tuo Nome e Cognome.
3. Sopra il modulo, puoi cliccare direttamente sul nome del mollusco nella barra **`Scelta rapida specie:`** (es. *Vongole Veraci*): il campo *Specie Molluschi* si compilerà da solo.
4. Controlla i primi due campi del riquadro **`➕ Nuova Registrazione CDM`**:
   - **`Partita / Lotto n°`:** il programma propone già in automatico il prossimo numero progressivo dell'anno (es. `004/26`). Puoi lasciarlo così oppure digitarne uno specifico.
   - **`Data`:** è già impostata alla data di oggi (modificabile se stai registrando un documento dei giorni precedenti).
5. Compila i dati del documento di arrivo e del carico:
   - **`DdT Ingr. n°`:** numero del Documento di Trasporto in ingresso (se presente).
   - **`DdR Ingr. Sigla`** e **`DdR Ingr. n°`:** sigla (es. `VE`, selezionabile anche dall'elenco suggerito) e numero del Documento di Registrazione sanitario.
   - **`Specie Molluschi`:** se non hai usato i pulsanti rapidi, inizia a scrivere e scegli dall'elenco.
   - **`Quantità Kg.`:** scrivi il peso ricevuto in chilogrammi (puoi usare la virgola per i grammi, es. `1250` oppure `1250,5`).
   - **`N° Bins`** e **`Durata Depur.`:** indica il numero di contenitori/vasche e le ore di depurazione (es. `18 ore`).
   - **`Cali e morie Kg.`:** indica eventuali scarti o morie in chilogrammi (se non ce ne sono, lascia `0`).
   - **`Uscita Kg. (Auto)`:** **non devi scriverlo tu**; il programma calcola da solo al grammo `Quantità ricevuta − Cali e morie`.
6. *(Consigliato per la tracciabilità sanitaria)* Nella fascia azzurra in basso nel modulo compila, se disponibili:
   - **`🌊 Zona di produzione`** (scegliendola dall'elenco, la **`Classe sanitaria`** A/B/C si imposta da sola);
   - **`Inizio depurazione`**, **`Fine depurazione`** e **`Temp. acqua (°C)`**. Questi dati verranno stampati in modo ordinato nella colonna *Note* del PDF.
7. *(Opzionale — Solo se tutta o parte della partita viene venduta subito con un unico DdT o Fattura)* Compila la fascia verde **`🧾 Vendita Diretta immediata`**:
   - Scegli **`DdT`** o **`Fattura`**, inserisci il **`N° DdT / Fattura Vendita`**, il **`Destinatario / Cliente`** e i **`Kg Venduti subito`** (se lasci vuoto il peso, viene scaricata l'intera uscita netta).
   - *Se invece la partita resta in giacenza, verrà venduta in più volte o passerà al CSM, lascia pure vuota questa fascia verde!*
8. Fai clic sul pulsante verde **`➕ Aggiungi al Registro`**.

📸 `[INSERISCI IMMAGINE: Modulo "Nuova Registrazione CDM" compilato in ogni parte, con frecce numerate su: (1) Scelta rapida specie, (2) Quantità Kg e Uscita Kg Auto evidenziata, (3) Fascia verde Vendita Diretta immediata, (4) Fascia azzurra Zona/Classe/Depurazione, (5) Pulsante verde "Aggiungi al Registro"]`

> 💡 **Suggerimento — Conferma quantità insolite:**
> Se scrivi un numero con punteggiatura ambigua (es. `1.200` che potrebbe significare mille e duecento oppure uno virgola due) o una quantità molto elevata (**oltre 50.000 Kg**), il programma si ferma un istante e ti mostra un messaggio giallo chiedendoti di premere nuovamente **`➕ Aggiungi al Registro`** per confermare che il peso sia davvero quello voluto.

---

### 4.2 Registrare una o più Vendite Dirette (DdT o Fattura) dal CDM

Una partita uscita dalla depurazione può essere venduta direttamente a uno o più clienti in momenti diversi (ad esempio metà stamattina con un DdT e metà domani con una Fattura).

1. Nella tabella della scheda **`CDM`**, individua la riga della partita che vuoi scaricare.
2. Nella colonna di destra (*Azioni*), fai clic sul pulsante **`🧾 Vendite`**.
3. Si apre la finestra **`🧾 Scarichi Vendita Diretta (DdT / Fattura)`**: in alto vedi subito quanti Kg sono usciti dalla depurazione, quanti sono già stati scaricati e la **Giacenza Residua** ancora disponibile.
4. Nel riquadro **`➕ Registra Nuovo Scarico di Vendita Diretta`**:
   - Scegli il **`Tipo Documento`** (*DdT* oppure *Fattura*).
   - Inserisci il **`N° DdT / Fattura`** (es. `1824`).
   - Verifica la **`Data Uscita`**.
   - Inserisci la **`Quantità Venduta Kg`** (es. `400`).
   - Inserisci il **`Destinatario / Cliente`** (iniziando a scrivere ti verranno proposti i clienti salvati in anagrafica).
5. Fai clic sul pulsante verde **`🧾 Registra Vendita Diretta`**.
6. Lo scarico compare subito nell'elenco sottostante e il contatore sul pulsante della riga si aggiorna (es. `🧾 Vendite (2)`). Puoi ripetere l'operazione per tutti gli scarichi successivi fino a esaurimento della partita, poi premere **`✕ Chiudi`**.

📸 `[INSERISCI IMMAGINE: Finestra "Scarichi Vendita Diretta (DdT / Fattura)" aperta su una partita CDM, con riquadro rosso sulla barra di riepilogo della Giacenza Residua e freccia sul pulsante "Registra Vendita Diretta"]`

> 💡 **Come viene stampata la vendita diretta sul foglio cartaceo Clodia Print?**
> Per rispettare le colonne dei fogli prestampati attualmente in uso in azienda, il programma posiziona automaticamente:
> - `DDT` (o `FT` per la fattura) nella colonna **"DdR Sigla"** delle spedizioni;
> - Il numero del documento nella colonna **"DdR n°"**;
> - Il nome del cliente (e il dettaglio di eventuali vendite multiple) nella colonna **"Note"**.

---

### 4.3 Trasferire merce dal CDM al CSM (Passaggio interno)

Quando tutta o una parte di una partita depurata nel CDM viene passata al reparto di confezionamento/smistamento (**CSM**), **non devi ricopiare la riga a mano** nel registro CSM: fa tutto il programma.

> ⚠️ **Regola sanitaria importante:**
> Il passaggio interno avviene sempre e solo **dal CDM verso il CSM (`CDM → CSM`)**, mai al contrario.

1. Nella tabella della scheda **`CDM`**, trova la riga della partita da trasferire.
2. Fai clic sul pulsante **`➡️ CSM`** a destra della riga.
3. Nella finestra di trasferimento che si apre, controlla la quantità residua proposta (puoi trasferire l'intera giacenza rimasta oppure indicare una quantità inferiore per un passaggio parziale) e gli eventuali riferimenti di spedizione/documento.
4. Conferma il trasferimento: il programma **aggiorna automaticamente la riga del CDM** (compilando il riferimento al CSM) e **crea già la nuova riga collegata nella scheda `CSM`**, riportando il numero di **`Partita / Lotto CDM`** di provenienza e scalando al grammo la giacenza nella Quadratura.

📸 `[INSERISCI IMMAGINE: Pulsante "➡️ CSM" evidenziato sulla riga CDM e la riga corrispondente appena creata nella scheda CSM con la colonna "Partita / Lotto CDM" valorizzata]`

---

### 4.4 Registrare un'operazione nel Centro Smistamento / Spedizione (CSM)

Usa la scheda **`CSM — Centro Smistamento / Spedizione`** (Mod. 0276) sia per completare le spedizioni della merce arrivata dal CDM, sia per registrare partite acquistate già depurate/idonee da fornitori esterni.

1. Fai clic sulla scheda **`CSM — Centro Smistamento / Spedizione`** in alto.
2. Nel riquadro **`➕ Nuova Registrazione CSM`**:
   - Controlla **`Partita / Lotto n°`** (proposto in automatico, es. `S-005/26`) e **`Data`**.
   - Inserisci **`DdT Ingr. n°`**, **`DdR Sigla`** e **`DdR N°`** se previsti dal documento d'ingresso.
   - Nel campo **`Partita / Lotto CDM`**:
     - Se la merce proviene da una partita del vostro CDM, seleziona o scrivi il numero della partita CDM (es. `001/26`): il programma controllerà in automatico che non superi la giacenza disponibile.
     - Se invece la merce arriva da un fornitore esterno e **non** passa dal vostro CDM, scrivi un trattino **`-`** (oppure lascia il riferimento esterno): la partita non verrà conteggiata come scarico del CDM.
   - Seleziona la **`Specie Molluschi`**, inserisci **`Quantità Kg.`** in ingresso e **`Cali e morie Kg.`** (il campo **`Peso Confez. Kg.`** si calcola da solo).
   - Inserisci in **`N° DdT / Fatt.`** il numero del vostro documento di vendita, scegli o scrivi il **`Destinatario Vendita`** (ragione sociale e indirizzo) ed eventuali **`Note`** (calibri, confezioni, lotti).
3. Fai clic su **`➕ Aggiungi al Registro`**.

> 💡 **Trucco veloce per vendite frazionate a più clienti nel CSM (`➕ Sped.`):**
> Se dalla stessa partita devi fare una seconda spedizione a un altro cliente, clicca sul pulsante **`➕ Sped.`** sulla riga CSM esistente: il programma ti prepara già il modulo in alto con i dati della partita precompilati, pronto per inserire solo il nuovo peso, il nuovo DdT e il nuovo destinatario!

📸 `[INSERISCI IMMAGINE: Modulo "Nuova Registrazione CSM" con evidenza sul campo "Partita / Lotto CDM", sul campo automatico "Peso Confez. Kg." e sul pulsante "➕ Sped." nella tabella sottostante]`

---

### 4.5 Correggere un errore: Modifica, Sostituzione, Eliminazione e Storno

Il modo corretto per rimediare a un errore dipende da una sola domanda: **la riga è già stata stampata sul foglio cartaceo del Registro Ufficiale?**

#### Caso A — La riga NON è ancora stata stampata sul Registro Ufficiale
Hai quattro strumenti rapidi:
1. **Modifica diretta in tabella:** fai clic direttamente dentro la casella della tabella che contiene il refuso (es. numero DdT, quantità o nota), correggi il testo e clicca fuori dalla casella. In alto a destra vedrai comparire **`Salvataggio attivo` → `Salvato`**.
2. **Sostituzione nella stessa posizione (`🔁 Sostituisci`):** se hai sbagliato più campi di una riga appena inserita, clicca **`🔁 Sostituisci`** a destra della riga. La riga viene tolta e tutti i suoi dati risalgono nel modulo in alto con un avviso giallo: correggi ciò che serve e premi **`➕ Aggiungi al Registro`** per rimetterla esattamente al suo posto.
3. **Eliminazione (`🗑️ Elimina`):** se hai inserito una riga per puro errore (es. doppia), clicca **`🗑️ Elimina`** e conferma.
   - *Nota importante:* se dopo quella riga ci sono già altre righe **stampate su carta**, il programma **blocca l'eliminazione** per non far slittare i numeri di riga sui fogli prestampati e ti invita giustamente a usare **`🚫 Storna`**.
4. **Annullamento / Storno (`🚫 Storna`):** utile se vuoi comunque mantenere traccia visibile della riga annullata.

#### Caso B — La riga È GIÀ STATA STAMPATA sul Registro Ufficiale (compare il lucchetto `🔒🖨️`)
Poiché la riga esiste già scritta a inchiostro sul foglio cartaceo vidimato, le sue caselle sono **bloccate** per evitare differenze tra computer e carta. La procedura regolare prevista dalle norme sanitarie è lo **Storno**:

1. Sulla riga da annullare, fai clic sul pulsante rosso **`🚫 Storna`**.
2. Si apre la finestra **`🚫 Annullamento / Storno Registrazione`**.
3. Verifica il nome in **`Operatore responsabile`**.
4. Scrivi in **`Motivo obbligatorio dell'annullamento`** perché stai annullando la riga (es. *Errore digitazione peso su DdR 1096*).
5. Se vuoi inserire subito la riga corretta collegata, metti la spunta su **`Crea subito una nuova riga sostitutiva collegata (rettifica)`**.
6. Fai clic su **`Conferma Storno`**.

📸 `[INSERISCI IMMAGINE: Finestra "Annullamento / Storno Registrazione" compilata, con una freccia sulla spunta "Crea subito una nuova riga sostitutiva collegata (rettifica)" e sul pulsante rosso "Conferma Storno"]`

Cosa succede dopo lo Storno:
- La riga originale resta al suo posto (occupando la stessa riga fisica sul foglio), compare **barrata** in tabella e i suoi pesi vengono **esclusi** in automatico da Quadratura e Statistiche.
- Cliccando sull'icona di ristampa (`🔄` / `🔒🖨️`), puoi ristampare sul foglio cartaceo la barra di annullamento sopra la riga stornata; la nuova riga di rettifica verrà invece stampata sulla prima riga libera disponibile del registro.

*(Per casi eccezionali in cui l'Amministratore debba sbloccare forzatamente una riga stampata, vedi la [Sezione 4.11](#411-guida-per-lamministratore-stampanti-anagrafiche-utenti-forzature-backup-e-rete)).*

---

### 4.6 Cercare partite, filtrare l'elenco e consultare la Storia Partita

#### Usare la barra dei filtri
Sopra la tabella trovi la barra di ricerca immediata:
1. Puoi filtrare per intervallo di date (**`Dal`** / **`Al`**), **`Partita / Lotto`**, **`Specie`**, **`Sigla DdR`**, **`N° DdT/DdR`**, **`Destinatario`**, **`Stato`** (*Attive* / *Annullate*), **`Stampata`** (*Sì* / *No (nuove)*) oppure scrivere qualsiasi parola nella casella **`Testo libero`**.
2. La tabella si aggiorna all'istante mentre scrivi e compare una fascia riepilogativa con i filtri attivi.
3. Per tornare a vedere tutte le righe, premi **`✕ Azzera`**.

> 💡 **Stampa solo ciò che hai filtrato:**
> Accanto ai filtri c'è la spunta **`PDF delle righe filtrate`** (attiva di default). Quando scarichi il PDF di consultazione o il file Excel (CSV), otterrai esattamente l'elenco filtrato che stai vedendo a schermo, con l'indicazione del filtro nell'intestazione!

#### Consultare la Storia Completa di una Partita (`🕒 Storia Partita`)
Vuoi sapere tutto ciò che è successo alla partita `001/26` dal momento dell'arrivo in depurazione fino all'ultimo cliente?
1. Clicca direttamente sull'icona **`🕒`** accanto alla riga in tabella (oppure premi il pulsante **`🕒 Storia Partita`** sopra la tabella, scrivi `001/26` e premi **`🔍 Mostra Storia`**).
2. Vedrai in un'unica scheda: il carico iniziale nel CDM, tutti i DdT/Fatture di vendita diretta, tutti i passaggi al CSM, la giacenza attuale al grammo e l'elenco cronologico di chi ha creato o modificato ogni dato.

#### Consultare il Registro Audit (`📜 Registro Audit`)
Premendo **`📜 Registro Audit`** sopra la tabella puoi leggere il diario cronologico immutabile delle ultime operazioni eseguite nel sistema (data e ora, nome operatore, tipo di azione, valori prima e dopo).

📸 `[INSERISCI IMMAGINE: Finestra "Storia Completa di una Partita CDM" aperta su un lotto di esempio, con evidenza sul riepilogo dei pesi e sulla cronologia degli scarichi]`

---

### 4.7 Controllare le giacenze con la Quadratura e leggere le Statistiche

#### Scheda `⚖️ Quadratura`
La Quadratura controlla per te che per ogni partita del CDM tornino i conti:
**`Uscita Netta CDM − Vendite Dirette (DdT/Fatt.) − Passaggi a CSM = Giacenza Residua`**

1. Fai clic sulla scheda **`⚖️ Quadratura`** nella barra in alto.
2. In alto puoi filtrare il periodo (**`Dal:` / `Al:`**) e impostare la **`Soglia giacenza (gg):`** (di default `5` giorni: segnala le partite rimaste ferme da troppi giorni senza essere scaricate).
3. Leggi lo stato colorato di ogni partita nella tabella:
   - **Verde (`Quadrata`):** tutta la merce uscita dal CDM è stata venduta o passata al CSM (giacenza `0 Kg`).
   - **Azzurro/Giallo (`Giacenza parziale` / `In giacenza`):** c'è ancora merce disponibile da vendere o trasferire.
   - **Arancione (`Giacenza ferma oltre soglia`):** la partita ha ancora merce non scaricata da più giorni della soglia impostata (utile per accorgersi di uno scarico dimenticato!).
   - **Rosso (`Giacenza negativa`):** risulta scaricato più peso di quello uscito dal CDM (avviene solo se è stata autorizzata una forzatura).
4. Puoi stampare o salvare il prospetto con **`📊 Esporta CSV`** o **`📥 Esporta PDF`**.

📸 `[INSERISCI IMMAGINE: Scheda "⚖️ Quadratura" con i riquadri riepilogativi in alto e alcune righe con badge colorati "Quadrata", "Giacenza parziale" e "Giacenza ferma"]`

#### Scheda `📊 Statistiche`
1. Fai clic sulla scheda **`📊 Statistiche`** in alto.
2. Seleziona eventualmente le date **`Dal:` / `Al:`** (oppure premi **`✕ Tutto`** per vedere l'intero storico).
3. Consulta il grafico e le tabelle automatiche: **Riepilogo per Specie** (con calcolo esatto della **% di calo** in CDM e in CSM), **Riepilogo Mensile e Annuale**, **Riepilogo per Destinatario** e **Riepilogo per Fornitore / Zona di produzione**. Le righe annullate sono escluse automaticamente dai totali (un avviso ti indica quante ne sono state escluse).
4. Usa **`📊 Esporta CSV`** o **`📥 Esporta PDF`** per scaricare i prospetti pronti per la direzione o per i controlli sanitari.

---

### 4.8 Stampare sul Registro Ufficiale (Fogli Prestampati A3 o Fogli Bianchi)

Questa è l'operazione con cui trasferisci su carta le nuove registrazioni e le rendi definitive.

> ⚠️ **Differenza fondamentale tra i due pulsanti di stampa in alto a destra:**
> - **`📥 PDF CDM / CSM` (pulsante blu):** scarica una semplice **copia di consultazione o bozza**. **Non** segna le righe come stampate e **non** le blocca.
> - **`🖨️ Stampa Registro Ufficiale` (pulsante chiaro con la stampante):** serve per la **stampa ufficiale**. Posiziona le nuove righe esattamente nei righi liberi del foglio cartaceo e, quando confermi che la stampa è riuscita, **segna le righe come stampate (`🔒`) bloccandole**.

#### Procedura passo-passo per la Stampa Ufficiale
1. Entra nella scheda del registro che vuoi stampare (**`CDM`** oppure **`CSM`**) e verifica che nella barra **`📚 Volume Registro`** sia selezionato il volume corrente.
2. Fai clic in alto a destra su **`🖨️ Stampa Registro Ufficiale`**.
3. Nella finestra che si apre, controlla in alto due menu:
   - **`Modalità Stampa Ufficiale`:**
     - Scegli **`Solo Testo su Foglio Prestampato A3 (righe nuove al rigo esatto)`** se nel cassetto della stampante hai inserito i **fogli ufficiali prestampati Clodia Print**: il PDF conterrà *solo le scritte* delle righe nuove, posizionate al millimetro esattamente a partire dal primo rigo libero sotto l'ultima riga che avevi già stampato la volta scorsa!
     - Scegli **`Modulo Ufficiale Completo A3`** (o **`A4`**) solo se stai stampando l'intero modulo completo di griglia e intestazioni su fogli completamente bianchi.
   - **`Profilo Stampante`:** verifica che sia selezionata la stampante che stai usando (es. *HP Ufficio A3*).
4. **Leggi il riquadro di riepilogo del piano di stampa e controlla eventuali avvisi gialli:**
   - Il riepilogo ti dice con precisione **quali fogli inserire nella stampante** (es. *"Inserisci il Foglio/Pagina n° 3 del registro — verranno stampate le righe dalla 12 alla 16"*).
   - Se compare un **avviso giallo**, leggilo con attenzione: ti segnala se una scritta molto lunga è stata accorciata con `…`, se un carattere straniero speciale è stato adattato (es. `ś → s`), o se una riga accodata in ritardo a un vecchio lotto verrà stampata in fondo con nota *fuori sequenza* per non scrivere sopra righe già stampate.
5. Guarda l'anteprima nel riquadro centrale, inserisci il foglio corretto nel vassoio della stampante e fai clic sul pulsante blu **`📥 1. Scarica / Stampa PDF Registro Ufficiale`**.
6. Apri/stampa il PDF scaricato assicurandoti che nelle opzioni di stampa del browser o di Adobe Reader sia selezionato **"Dimensioni effettive / Scala 100%"** (mai *"Adatta alla pagina"*!).
7. **Controlla il foglio appena uscito dalla stampante:**
   - Se la carta si è inceppata o il toner era finito, **NON premere il pulsante verde**: sistema la carta e ripremi il pulsante **`1. Scarica / Stampa PDF`**.
   - Solo quando hai in mano il foglio cartaceo stampato correttamente, fai clic sul pulsante verde **`✅ 2. Conferma Stampa su Registro Ufficiale (Blocca modifiche)`**.

📸 `[INSERISCI IMMAGINE: Finestra "Stampa su Registro Ufficiale" con 3 frecce numerate: (1) Menu "Modalità Stampa Ufficiale" impostato su "Solo Testo su Foglio Prestampato A3", (2) Riquadro con il riepilogo di Pagina e Righe che verranno stampate, (3) I due pulsanti in basso "1. Scarica / Stampa PDF" e "2. Conferma Stampa su Registro Ufficiale"]`

> ⚠️ **Attenzione — Quando stampi su carta prestampata A3:**
> Nella finestra di stampa di Windows/Browser imposta sempre **Formato carta: A3**, **Orientamento: Orizzontale (Paesaggio)** e **Scala: 100% / Dimensioni effettive**. Se lasci attivo *"Adatta all'area stampabile"*, il browser rimpicciolirà leggermente il testo facendolo uscire dalle righe prestampate.

---

### 4.9 Chiudere un Volume pieno e aprirne uno nuovo

Ogni volume cartaceo ha un numero prefissato di pagine (di solito 100 pagine × 31 righe = 3.100 righe). Nella barra **`📚 Volume Registro`** vedi sempre quante righe e pagine restano. Quando il registro cartaceo è terminato (o a inizio nuovo registro vidimato):

1. Nella barra **`📚 Volume Registro`**, fai clic sul pulsante **`📕 Chiudi e Apri Nuovo Volume`**.
2. Nella finestra che si apre:
   - Scegli la **`Numerazione pagine del nuovo volume`**: *Riparti da Pag. 1 (es. Pag. 1–100)* oppure *Continua dal volume precedente (es. Pag. 101–200)* in base a come sono numerati i vostri fogli vidimati.
   - Conferma il **`Numero di pagine del nuovo volume`** (es. `100`).
   - Aggiungi, se vuoi, una **`Nota di chiusura`** (es. *Completato registro cartaceo 2026 vol. 1*).
3. Fai clic su **`✅ Chiudi Volume Attuale e Apri il Nuovo`**.
4. Il vecchio volume resta sempre consultabile e stampabile scegliendolo dal menu a tendina **`📚 Volume Registro`**, ma è protetto da nuovi inserimenti accidentali (puoi anche contrassegnarlo con **`🗄️ Archivia`** quando lo riponi in archivio).

---

### 4.10 Esportare elenchi in PDF e per Excel (CSV)

- **Esportare per Excel (`.csv`):**
  - Nei registri **CDM** e **CSM**, clicca **`📊 Esporta CSV (Excel)`** sopra la tabella (rispetta eventuali filtri attivi!).
  - In **Quadratura** e **Statistiche**, clicca **`📊 Esporta CSV`** in alto a destra nella scheda.
  - Il file scaricato è già formattato per l'italiano (separatore punto e virgola `;`, pesi con la virgola decimale e lettere accentate perfette in Microsoft Excel o LibreOffice Calc).
- **Esportare PDF di consultazione:**
  - Nei registri **CDM** e **CSM**, clicca **`📥 PDF CDM`** (o **`📥 PDF CSM`**) in alto a destra.
  - In **Quadratura** e **Statistiche**, clicca **`📥 Esporta PDF`** nella barra della scheda.

---

### 4.11 Guida per l'Amministratore (Stampanti, Anagrafiche, Utenti, Forzature, Backup e Rete)

Questa sezione raccoglie le operazioni riservate a chi gestisce la configurazione dell'ufficio (scheda **`⚙️ Impostazioni`** e scheda **`🩺 Stato Sistema`**).

#### A. Calibrare millimetricamente la stampante sui fogli prestampati A3
Ogni stampante trascina il foglio con 1 o 2 millimetri di differenza. Per centrare perfettamente le scritte nelle caselle Clodia Print:
1. Vai nella scheda **`⚙️ Impostazioni`** e scorri fino al riquadro **`📐 Profili di Calibrazione Stampante`**.
2. Clicca su **`📐 Foglio Calibrazione A3`** e stampalo su un foglio bianco A3 a **Scala 100%**, poi sovrapponilo controluce a un foglio prestampato originale per verificare di quanti millimetri spostare il testo a destra/sinistra (**Offset X**) o in alto/basso (**Offset Y**).
3. Scrivi un **`Nome profilo`** riconoscibile (es. `Stampante Kyocera Ufficio A3`), scegli **`Carta A3`**, imposta **`Offset X mm`** (positivo = sposta a destra, negativo = a sinistra), **`Offset Y mm`** e **`Scala %`**, poi premi **`➕ Salva Profilo`**.
4. Più sopra, nel riquadro **`🖥️ Questa Postazione (Profili Stampante Locali)`**, puoi associare a ciascun computer dell'ufficio la propria stampante predefinita per il CDM e per il CSM senza disturbare gli altri PC.

📸 `[INSERISCI IMMAGINE: Riquadro "Profili di Calibrazione Stampante" nella scheda Impostazioni, con frecce sui pulsanti "Foglio Calibrazione A3", sui campi "Offset X mm" / "Offset Y mm" e sul pulsante "Salva Profilo"]`

#### B. Gestire le Anagrafiche (Specie, Destinatari, Fornitori/Zone, Sigle DdR)
In fondo alla scheda **`⚙️ Impostazioni`** trovi 4 riquadri dedicati:
- **`🦪 Anagrafica Specie Frutti di Mare`**
- **`🚚 Anagrafica Destinatari con Indirizzo (CSM)`**
- **`🌊 Fornitori e Zone di Produzione (CDM)`** (con Classe sanitaria A/B/C predefinita)
- **`🏷️ Sigle DdR`**

Per aggiungere una voce: scrivila nei campi e premi **`Aggiungi`**.
> 💡 **Nota di sicurezza sanitaria:** le voci già usate in passato in almeno una riga del registro non possono essere cancellate (per non alterare lo storico), ma puoi **disattivarle** con un clic in modo che non compaiano più nei menu di inserimento quotidiano.

#### C. Dati Azienda, Sedi e Veterinario Ufficiale (Frontespizio)
Nel primo riquadro **`🏢 Configurazione Azienda, Sedi e Frontespizio Ufficiale`** della scheda **`⚙️ Impostazioni`**:
- Puoi aggiornare sedi, recapiti telefonici, la qualifica/ULSS/nome del **Veterinario Ufficiale** per la copertina dei nuovi volumi (il pulsante **`↺ Veterinario Storico`** ripristina in un clic la dicitura storica originale) e i parametri predefiniti dei volumi.
- Il **Bollo CE (`UE IT/41 CDM`)** è bloccato e immodificabile per garanzia normativa.
- Ricorda di premere **`💾 Salva Impostazioni Azienda`** dopo ogni modifica.

#### D. Creare e gestire gli Utenti e i Ruoli
Nel riquadro **`👥 Utenti e Ruoli Operatori`** (scheda **`⚙️ Impostazioni`**):
1. Inserisci **`Username`**, **`Nome e cognome`**, scegli il **`Ruolo`**:
   - **Amministratore:** accesso completo a registri, impostazioni, utenti, backup e forzature.
   - **Operatore CDM:** può inserire, modificare e stampare nel CDM e leggere gli altri prospetti.
   - **Operatore CSM:** può inserire, modificare e stampare nel CSM (e trasferire dal CDM) e leggere gli altri prospetti.
   - **Sola Lettura:** può consultare e scaricare stampe di lettura senza modificare alcun dato.
2. Inserisci una **`Password`** iniziale di **almeno 12 caratteri** e premi **`➕ Crea Utente`**.
3. Dall'elenco utenti sottostante puoi in qualsiasi momento **disattivare** un ex-operatore o **reimpostargli la password** (al suo primo accesso successivo il programma lo obbligherà a sceglierne una nuova personale).

#### E. Sbloccare una riga già stampata o autorizzare un superamento giacenza (`🔓 Forzatura`)
Usare la forzatura deve essere un'eccezione assoluta (in tutti i casi normali usa lo **Storno `🚫`**). Se però occorre correggere un puro refuso materiale senza barrare la riga o forzare uno scarico oltre la giacenza calcolata:
1. Clicca **`🔓 Forzatura`** sulla riga stampata (oppure procedi nella finestra **`⚠️ Superamento Giacenza`**).
2. Inserisci un **`Motivo obbligatorio della forzatura`** chiaro e completo di **almeno 15 caratteri reali** (il sistema rifiuta frasi troppo corte o caratteri ripetuti come `"aaaaa..."`).
3. Inserisci la tua **Password personale di Amministratore** (se il login utenti è attivo) oppure la **Credenziale amministrativa di sblocco** configurata in *Impostazioni* (se il login utenti è disattivato).
4. Clicca **`🔓 Sblocca Riga con Forzatura`**: esegui subito la correzione e clicca **`🔒 Blocca`** per richiudere il lucchetto della riga. Ogni forzatura resta registrata nell'Audit Log con nome, motivo e dati prima/dopo.

📸 `[INSERISCI IMMAGINE: Finestra "Forzatura Modifica Registro Ufficiale" con evidenza sul campo "Motivo obbligatorio della forzatura (min. 15 caratteri)" e sul campo password di riautenticazione]`

> ⚠️ **Attenzione ai tentativi errati:**
> Dopo 5 password di forzatura sbagliate scatta un blocco temporaneo crescente (1 minuto, poi 5, 15, 60 minuti, fino al blocco permanente fino al riavvio del server) per impedire tentativi non autorizzati.

#### F. Controllo Integrità, Backup Automatici, Copia Esterna e Ripristino Guidato
Il programma protegge già i dati da solo creando **snapshot automatici ogni 10 minuti** durante il lavoro e **backup giornalieri** nella cartella `data/backup/`. In più, dalla scheda **`🩺 Stato Sistema`**:
1. **Stato del Sistema e Backup Esterno:** nel primo riquadro vedi lo stato dell'archivio, il numero di backup presenti e la data dell'ultima **copia esterna** (su chiavetta USB o cartella di rete NAS configurata in `data/config.json` alla voce `backup.cartellaEsterna`). Se la copia esterna manca o è più vecchia di 7 giorni, il riquadro ti avvisa.
2. **Verifica Integrità (`🔍 Verifica Integrità Ora`):** premendo questo pulsante il programma controlla al grammo tutte le partite, la numerazione, le posizioni di stampa e la catena di sicurezza del registro Audit, mostrandoti un semaforo verde se tutto è integro.
3. **Scaricare un backup manuale:** clicca **`💾 Scarica Backup Attuale (.json)`** per salvare subito una copia completa sul PC o su una chiavetta.
4. **Ripristino Guidato da Backup:**
   - Scegli un backup automatico dal menu **`1A. Scegli da cartella data/backup/`** e premi **`👁️ Mostra Anteprima`** (oppure carica un file `.json` esterno con **`📁 1B. Scegli file .json dal PC...`**).
   - Il programma ti mostra un confronto chiaro (quante righe contiene quel backup rispetto a oggi) **prima** di toccare qualsiasi dato.
   - Per confermare il ripristino ti verrà chiesta la password di Amministratore / sblocco (e una motivazione estesa se il backup scelto dovesse modificare o togliere righe che risultavano già stampate su carta). Prima di sostituire i dati, il programma salva comunque una copia di salvataggio dello stato attuale (`pre_ripristino_...`).

📸 `[INSERISCI IMMAGINE: Scheda "🩺 Stato Sistema" con i tre riquadri visibili: "Stato del Sistema e Diagnostica", "Verifica Integrità Archivio e Audit Log" con esito verde e "Ripristino Guidato da Backup"]`

#### G. Attivare l'uso da più computer in rete aziendale (Modalità LAN Sicura HTTPS)
Se più postazioni dell'ufficio o della sala spedizioni devono lavorare contemporaneamente sullo stesso registro:
1. Crea prima almeno un utente **Amministratore** e gli account per ciascun operatore.
2. Predisponi i file del certificato di sicurezza HTTPS aziendale (`.crt`/`.pem` e `.key`), obbligatori per cifrare le password sulla rete locale.
3. Nella scheda **`⚙️ Impostazioni`** → riquadro **`🔒 Rete LAN e Autenticazione (Server)`**:
   - Attiva **`Abilita HTTPS / TLS`** e inserisci i percorsi del certificato e della chiave privata;
   - Attiva **`Esponi server sulla rete LAN aziendale`**;
   - Clicca **`💾 Salva Opzioni Rete in config.json`** e riavvia il server chiudendo e riaprendo `AVVIA_REGISTRO_CLAM.bat`.
4. Dagli altri PC della rete aziendale basterà aprire il browser all'indirizzo `https://<IP-DEL-PC-PRINCIPALE>:3456` ed entrare con il proprio utente.

---

## 5. Consigli Pratici e Scorciatoie

- **1. Compila la specie con un solo clic:** usa sempre le etichette rapide sopra il modulo (*Vongole Veraci*, *Cozze*, *Ostriche*, *Fasolari*...): risparmi tempo ed eviti errori di battitura che dividerebbero le statistiche in due voci diverse.
- **2. Accodamento automatico sullo stesso Lotto / Partita:** se inserisci una nuova riga scrivendo un numero di `Partita / Lotto` già presente nel registro, il programma la posiziona in modo intelligente insieme a quel lotto. Se quel lotto era già stato superato da righe stampate su carta, il programma ti avvisa e posiziona la nuova riga sul primo rigo libero disponibile in fondo, così non rischi mai di stampare sopra una riga già scritta!
- **3. Ricerca "tollerante" senza accenti o maiuscole:** nella casella `Testo libero` puoi scrivere `chioggia`, `CHIOGGIA` o parole senza accenti: il motore trova comunque tutto all'istante, anche su archivi di decine di migliaia di righe.
- **4. Non perdi mai ciò che stai scrivendo se un collega aggiorna la stessa riga:** in modalità multi-postazione, se due colleghi modificano contemporaneamente la stessa riga, il secondo riceve un avviso cortese di conflitto, la tabella si aggiorna con gli ultimi dati e il testo che aveva appena digitato viene conservato per permettergli di verificarlo.
- **5. Tasto `Tab` per volare tra le caselle:** mentre inserisci una nuova registrazione, premi il tasto **`Tab ⇥`** sulla tastiera per passare da una casella alla successiva nell'ordine esatto del foglio cartaceo, e premi **`Invio ↵`** alla fine per aggiungere subito la riga al registro.
- **6. Nascondi l'anteprima quando lavori su tante righe:** clicca **`👁️ Anteprima`** in alto a destra per chiudere momentaneamente il PDF laterale e avere tutta la larghezza dello schermo dedicata alla tabella; ricliccalo solo prima di stampare.

---

## 6. Risoluzione dei Problemi (FAQ)

### D1. Ho fatto doppio clic su `AVVIA_REGISTRO_CLAM.bat`, ma non parte un nuovo server: cosa significa?
Significa che **il programma era già acceso** su quel computer! Per proteggere l'archivio ed evitare che due copie aperte si sovrascrivano a vicenda, il sistema blocca il secondo avvio e ti apre direttamente nel browser la pagina del registro già attivo. Puoi continuare a lavorare tranquillamente lì.

### D2. All'avvio compare un messaggio che dice che manca "Node.js": cosa devo fare?
Significa che stai avviando il programma su un PC nuovo su cui non è ancora stato installato il componente gratuito Node.js. Segui il collegamento indicato nella finestra per installare **Node.js LTS (versione 22 o superiore)** con le opzioni predefinite, poi fai di nuovo doppio clic su `AVVIA_REGISTRO_CLAM.bat`.

### D3. Non riesco a cliccare o modificare una riga della tabella e vedo l'icona `🔒🖨️`: perché?
Quella riga è **già stata confermata come stampata sul Registro Ufficiale** cartaceo ed è quindi protetta contro modifiche accidentali.
- Se devi annullarla e sostituirla seguendo la prassi sanitaria, clicca **`🚫 Storna`** (è sempre permesso senza sblocchi speciali).
- Se invece serve una correzione straordinaria autorizzata, chiedi all'Amministratore di usare **`🔓 Forzatura`**.

### D4. Ho premuto `🗑️ Elimina` su una riga non ancora stampata, ma il programma mi dice che non può eliminarla perché sposterebbe righe stampate. Come risolvo?
Succede quando quella riga si trova *prima* di altre righe che nel frattempo sono state stampate su carta: eliminarla farebbe scalare indietro i numeri di riga. Clicca invece su **`🚫 Storna`**: la riga verrà annullata restando al suo posto e le posizioni di tutte le righe già stampate rimarranno intatte.

### D5. Quando registro una vendita o un passaggio a CSM compare la finestra rossa/arancione "⚠️ Superamento Giacenza Partita CDM": cosa faccio?
Il programma si è accorto che stai scaricando più chilogrammi di quanti ne siano rimasti disponibili per quella partita CDM.
1. **Prima controlla i numeri:** nella maggior parte dei casi c'è un errore di battitura nel peso o nel numero di partita CDM scelto. Premi **`Annulla operazione`** e correggi il peso.
2. Se invece il peso maggiore è reale (ad esempio una lieve differenza di bilancia documentata), solo l'Amministratore può confermare l'operazione inserendo un motivo dettagliato (almeno 15 caratteri) e la credenziale di forzatura.

### D6. Nell'anteprima di stampa vedo un riquadro giallo che segnala caratteri adattati o scritte con i puntini `…`: posso stampare lo stesso?
Sì, ma controlla prima l'anteprima! L'avviso giallo serve ad aiutarti prima di sprecare un foglio ufficiale:
- Se una nota o una ragione sociale è lunghissima (oltre lo spazio fisico di due righe nella casella del modulo A3), il programma la abbrevia in fondo con `…` per non invadere la colonna accanto: se vuoi, accorcia leggermente la nota nella tabella prima di stampare.
- Se hai incollato caratteri speciali stranieri non presenti nei font standard di stampa europea (es. lettere dell'est europeo come `ś` o `Ł`), il programma li converte automaticamente nella lettera semplice corrispondente (`s`, `L`) avvisandoti.

### D7. Le scritte stampate sul foglio prestampato A3 risultano spostate di qualche millimetro rispetto alle righe: come le allineo?
1. Verifica innanzitutto che nella finestra di stampa di Windows/Browser sia selezionato **"Scala 100% / Dimensioni effettive"** e **non** *"Adatta alla pagina"*.
2. Se la scala è già al 100%, vai in **`⚙️ Impostazioni` → `📐 Profili di Calibrazione Stampante`** e regola di `0,5` o `1,0` mm i valori di **Offset X** (destra/sinistra) e **Offset Y** (alto/basso) per quella stampante (vedi [Sezione 4.11-A](#a-calibrare-millimetricamente-la-stampante-sui-fogli-prestampati-a3)).

### D8. In alto è comparso un avviso su "Copia di backup esterna fallita": i miei dati sono salvi?
**Sì, i dati sul computer sono salvati regolarmente.** L'avviso ti informa semplicemente che la chiavetta USB o la cartella di rete esterna configurata per la seconda copia di sicurezza in quel momento era scollegata o spenta. Ricollega la chiavetta o verifica il disco di rete: al salvataggio giornaliero successivo (o alla chiusura ordinata del programma) la copia esterna ripartirà da sola.

### D9. Ho sbagliato più volte la password e il programma dice "Troppi tentativi: riprova tra X secondi/minuti".
È una protezione automatica contro i tentativi di accesso non autorizzati. Attendi i minuti indicati senza continuare a premere e poi inserisci con calma la password corretta (controllando che sulla tastiera non sia attivo il tasto **`BLOC MAIUSC`**). Se una forzatura è entrata in blocco permanente per troppi errori consecutivi, l'Amministratore dovrà chiudere e riavviare il programma dopo aver verificato l'accaduto.

### D10. All'apertura compare una fascia rossa "Archivio mancante: ripristina un backup" (o "Ripristino automatico effettuato"): cosa significa?
È una rete di salvataggio automatica:
- Se per uno sbalzo di corrente il file principale si era rovinato, il programma **ha già recuperato da solo l'ultimo snapshot valido** (creato pochi minuti prima) conservando da parte il file danneggiato, e ti indica nell'avviso quante registrazioni recenti controllare.
- Se invece qualcuno ha spostato per errore il file dell'archivio lasciando però i backup e il registro Audit, il programma blocca la creazione di un registro vuoto per non farti perdere lo storico: vai nella scheda **`🩺 Stato Sistema` → `📂 Ripristino Guidato da Backup`**, scegli l'ultimo backup dell'elenco e ripristinalo in pochi secondi.
