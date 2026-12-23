// C.L.A.M. Soc. Coop. — Frontend Applicazione Registri CDM & CSM

import {
  parseKgToGrams,
  formatGramsToIt,
  computeNetGrams,
} from '/shared/numbers.mjs';
import {
  CELL_SPECS,
  EDITABLE_ROW_FIELDS,
  DEFAULT_PLAUSIBILITY_MAX_KG,
  validateAndNormalizeRow,
  suggestNextPartitaForYear,
  composeCdmNoteForPdf,
  formatDateIt,
  getLocalTodayYmd,
} from '/shared/validation.mjs';
import { computeQuadratura } from '/shared/quadratura.mjs';
import {
  filterRegisterRows,
  hasAnyActiveFilter,
  describeActiveFiltersIt,
  findFoldHighlightRanges,
} from '/shared/search.mjs';
import { computeStatistics, generateStatsSvg } from '/shared/stats.mjs';

let appState = null;
let activeTab = 'cdm'; // 'cdm' | 'csm' | 'quadratura' | 'stats' | 'config' | 'system'
let previewOpen = true;
let saveSettingsTimer = null;
let previewTimer = null;
const rowEditTimers = new Map();
const pendingRowDraftEdits = new Map(); // rowId -> { [fieldKey]: typedValue } conservati in caso di 409/428

let uiTablePage = 0;
const UI_ROWS_PER_PAGE = 155; // 5 fogli da 31 righe per vista: fluido anche oltre 50.000 righe
let pendingGuidedBackup = null;
let entryPartitaManuallyEdited = false;
let authBootstrapMode = false;
const selectedVolumeByType = { cdm: '', csm: '' };

let pendingStorno = null;
let pendingGiacenzaAction = null;
let currentIncPlan = null;
let entryConfirmedAmbiguous = {};
const unlockedPrintedRows = new Map(); // rowId -> { password, motivo } di forzatura verificati
let pendingForzaturaTarget = null;
let pendingPrintedLottoAction = null;
let pendingReplacementContext = null;
let activeVenditeCdmRowId = null;

const CDM_FIELDS = [
  { key: 'partita', label: 'Partita / Lotto n°', placeholder: 'Es. 004/26', width: '84px', align: 'center', bold: true },
  { key: 'data', label: 'Data', type: 'date', width: '108px', align: 'center' },
  { key: 'ddtIngresso', label: 'DdT Ingr. n°', placeholder: 'N° DdT', width: '68px', align: 'center' },
  { key: 'ddrIngressoSigla', label: 'DdR Ingr. Sigla', placeholder: 'VE', list: 'datalistSigleDdr', width: '58px', align: 'center' },
  { key: 'ddrIngressoNum', label: 'DdR Ingr. n°', placeholder: '1096', width: '68px', align: 'center' },
  { key: 'specie', label: 'Specie Molluschi', placeholder: 'Vongole Veraci...', list: 'datalistSpecie', width: '135px' },
  { key: 'quantitaIngresso', label: 'Quantità Kg.', placeholder: 'Es. 1.200', width: '86px', align: 'right' },
  { key: 'numVasche', label: 'N° Bins', placeholder: 'Es. 4', width: '62px', align: 'center' },
  { key: 'durataDepurazione', label: 'Durata Depur.', placeholder: '18 ore', list: 'datalistDurate', width: '88px', align: 'center' },
  { key: 'caliMorie', label: 'Cali e morie Kg.', placeholder: '0', width: '76px', align: 'right' },
  { key: 'quantitaUscita', label: 'Uscita Kg. (Auto)', placeholder: '0', width: '86px', align: 'right', bold: true, calc: true, readonly: true },
  { key: 'alCsmNum', label: 'Al CSM n° (solo se a CSM)', placeholder: 'Vuoto se vendita diretta', width: '80px', align: 'center' },
  { key: 'alCdmNum', label: 'Al CDM n° (col. prestamp.)', placeholder: '— (non usato)', width: '74px', align: 'center' },
  { key: 'ddrUscitaSigla', label: 'Tipo/Sigla Usc. (→ DdR Sigla)', placeholder: 'DDT / FT / CL', list: 'datalistSigleDdr', width: '66px', align: 'center' },
  { key: 'ddrUscitaNum', label: 'N° DdT/Fatt./DdR (→ DdR n°)', placeholder: 'N° DdT o Fatt.', width: '74px', align: 'center' },
  { key: 'note', label: 'Note (+ Destinatario in stampa)', placeholder: 'Osservazioni aggiuntive...', wide: true, width: '195px' },
];

const CSM_FIELDS = [
  { key: 'partita', label: 'Partita / Lotto n°', placeholder: 'Es. S-005/26', width: '88px', align: 'center', bold: true },
  { key: 'data', label: 'Data', type: 'date', width: '108px', align: 'center' },
  { key: 'ddtIngresso', label: 'DdT Ingr. n°', placeholder: 'N° DdT', width: '68px', align: 'center' },
  { key: 'ddrIngressoSigla', label: 'DdR Sigla', placeholder: 'CL / VE', list: 'datalistSigleDdr', width: '60px', align: 'center' },
  { key: 'ddrIngressoNum', label: 'DdR N°', placeholder: '504', width: '68px', align: 'center' },
  { key: 'partitaCdm', label: 'Partita / Lotto CDM', placeholder: 'Es. 001/26 o -', list: 'datalistPartiteCdm', width: '98px', align: 'center' },
  { key: 'specie', label: 'Specie Molluschi', placeholder: 'Cozze, Ostriche...', list: 'datalistSpecie', width: '135px' },
  { key: 'quantitaIngresso', label: 'Quantità Kg.', placeholder: 'Es. 1.165', width: '86px', align: 'right' },
  { key: 'caliMorie', label: 'Cali e morie Kg.', placeholder: '0', width: '76px', align: 'right' },
  { key: 'pesoConfezionato', label: 'Peso Confez. Kg.', placeholder: '0', width: '88px', align: 'right', bold: true, calc: true, readonly: true },
  { key: 'ddtUscita', label: 'N° DdT / Fatt. (→ col. N° DdT)', placeholder: 'Es. 1824 o FT 310', width: '86px', align: 'center' },
  { key: 'destinatario', label: 'Destinatario Vendita', placeholder: 'Cliente, mercato o filiale...', list: 'datalistDestinatari', wide: true, width: '195px' },
  { key: 'note', label: 'Note', placeholder: 'Confezionamento, calibri, lotti...', wide: true, width: '175px' },
];

function getCurrentOperatore() {
  if (appState?.currentUser) {
    return appState.currentUser.nomeCompleto || appState.currentUser.username;
  }
  const inp = document.getElementById('operatoreInput');
  return (inp?.value || localStorage.getItem('clam_operatore') || '').trim();
}

function ensureOperatoreOrAsk() {
  let op = getCurrentOperatore();
  while (!op || op.length < 2 || /^operatore$/i.test(op)) {
    const entered = prompt(
      'Inserisci il tuo Nome e Cognome reale per tracciare la registrazione (il valore vuoto o generico "Operatore" non è consentito):'
    );
    if (!entered) return '';
    const trimmed = entered.trim();
    if (!trimmed || trimmed.length < 2 || /^operatore$/i.test(trimmed)) {
      alert('Inserisci un nome operatore valido (almeno 2 caratteri, diverso da "Operatore").');
      continue;
    }
    op = trimmed;
    localStorage.setItem('clam_operatore', op);
    const inp = document.getElementById('operatoreInput');
    if (inp) inp.value = op;
    break;
  }
  return op;
}

function apiHeaders(extra = {}) {
  const op = getCurrentOperatore();
  const h = { 'Content-Type': 'application/json', ...extra };
  if (op) h['X-Operatore'] = encodeURIComponent(op);
  return h;
}

function pickEditableRowFields(type, row) {
  const fields = EDITABLE_ROW_FIELDS[type === 'csm' ? 'csm' : 'cdm'] || [];
  const out = {};
  for (const k of fields) {
    if (row && row[k] !== undefined) out[k] = row[k];
  }
  return out;
}

function apiRowHeaders(row, extra = {}) {
  const ver = row?.rowVersion || 1;
  return apiHeaders({ 'If-Match': `"${ver}"`, ...extra });
}

function isVersionConflictResponse(res, out) {
  return (
    (res.status === 409 && out?.code === 'CONFLITTO_VERSIONE') ||
    res.status === 428 ||
    out?.code === 'VERSIONE_RICHIESTA'
  );
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 3200);
}

function setSaveStatus(text, color = '#86efac') {
  const el = document.getElementById('saveIndicator');
  el.textContent = text;
  el.style.color = color;
}

function getRowGramsSafe(row, fieldKey) {
  const gKey = `${fieldKey}Grams`;
  if (Number.isInteger(row[gKey])) return row[gKey];
  const p = parseKgToGrams(row[fieldKey], { allowEmpty: true, allowZero: true });
  if (p.ok) return p.grams;
  if (p.ambiguous && p.candidates?.length) return p.candidates[0].grams;
  return 0;
}

function formatDestDisplay(d) {
  return d.indirizzo ? `${d.nome} - ${d.indirizzo}` : d.nome;
}

function getEffectivePrinterProfileId(type) {
  const localId = localStorage.getItem(`clam_local_printer_${type}`);
  if (localId && (appState?.profiliStampante || []).some((p) => p.id === localId)) {
    return localId;
  }
  return appState?.settings?.[type]?.profiloStampanteId || '';
}

function getSelectedVolumeSummary(type) {
  const vols = (appState?.volumesSummary || []).filter((v) => v.tipo === type);
  if (vols.length === 0) return null;
  const selId = selectedVolumeByType[type];
  if (selId === 'all') return null;
  const found = vols.find((v) => v.id === selId);
  if (found) return found;
  const openV = vols.find((v) => v.stato === 'aperto') || vols[vols.length - 1];
  if (openV) selectedVolumeByType[type] = openV.id;
  return openV || null;
}

async function reloadFullState() {
  const res = await fetch('/api/state');
  if (res.status === 401) {
    await checkAuthAndPromptIfNeeded();
    return false;
  }
  appState = await res.json();
  syncHeaderBrandAndUser();
  refreshDatalists();
  renderAll();
  return true;
}

function syncHeaderBrandAndUser() {
  const cfg = appState?.config;
  if (cfg?.azienda) {
    const ragEl = document.getElementById('brandRagioneSociale');
    const indEl = document.getElementById('brandIndirizzoSede');
    if (ragEl && cfg.azienda.ragioneSociale) {
      ragEl.textContent = cfg.azienda.ragioneSociale;
    }
    if (indEl && cfg.azienda.sedi?.length) {
      indEl.textContent = `Carico e Scarico Reg. CE 853/04 • ${cfg.azienda.sedi[0].indirizzo}`;
    }
  }

  const opInput = document.getElementById('operatoreInput');
  const opLabel = document.getElementById('operatoreLabel');
  const logoutBtn = document.getElementById('btnLogout');
  const changePwdBtn = document.getElementById('btnOpenChangePassword');
  if (appState?.authEnabled && appState?.currentUser) {
    if (opLabel) opLabel.textContent = `🔐 ${appState.currentUser.ruoloLabel}:`;
    if (opInput) {
      opInput.value = appState.currentUser.nomeCompleto || appState.currentUser.username;
      opInput.readOnly = true;
    }
    logoutBtn?.classList.remove('hidden');
    changePwdBtn?.classList.remove('hidden');
    if (appState.currentUser.mustChangePassword) {
      openChangePasswordModal(true);
    }
  } else {
    if (opLabel) opLabel.textContent = '👤 Operatore:';
    if (opInput) {
      opInput.readOnly = false;
      if (!opInput.value) opInput.value = localStorage.getItem('clam_operatore') || '';
    }
    logoutBtn?.classList.add('hidden');
    changePwdBtn?.classList.add('hidden');
  }
}

function openChangePasswordModal(mandatory = false) {
  const modal = document.getElementById('modalChangePassword');
  if (!modal) return;
  document.getElementById('changePwdTitle').textContent = mandatory
    ? '🛡️ Cambio Password Obbligatorio al Primo Accesso'
    : '🔑 Cambio Password Personale';
  document.getElementById('changePwdDesc').textContent = mandatory
    ? 'La tua password è stata reimpostata da un Amministratore: imposta subito una nuova password personale (minimo 12 caratteri) per proseguire.'
    : 'Inserisci la password attuale e scegli una nuova password personale (minimo 12 caratteri, diversa da username e nome).';
  document.getElementById('btnCancelChangePwd')?.classList.toggle('hidden', mandatory);
  document.getElementById('curPwdInput').value = '';
  document.getElementById('newPwdInput').value = '';
  document.getElementById('changePwdErrorMsg')?.classList.add('hidden');
  modal.classList.remove('hidden');
}

async function checkAuthAndPromptIfNeeded() {
  const stRes = await fetch('/api/auth/status');
  const st = await stRes.json();
  if (!st.authEnabled || st.user) {
    document.getElementById('modalAuthLogin')?.classList.add('hidden');
    return true;
  }
  authBootstrapMode = Boolean(st.needsBootstrap);
  document.getElementById('authModalTitle').textContent = authBootstrapMode
    ? '🛡️ Configura Primo Utente Amministratore'
    : '🔐 Accesso Registri C.L.A.M. Soc. Coop.';
  document.getElementById('authModalDesc').textContent = authBootstrapMode
    ? 'La modalità multi-postazione / autenticazione è attiva. Crea il primo account Amministratore (password minimo 12 caratteri).'
    : 'Inserisci username e password assegnati per accedere ai registri.';
  document.getElementById('authFullNameGroup')?.classList.toggle('hidden', !authBootstrapMode);
  document.getElementById('btnSubmitAuth').textContent = authBootstrapMode
    ? 'Crea Amministratore e Accedi'
    : 'Accedi';
  document.getElementById('authErrorMsg')?.classList.add('hidden');
  document.getElementById('modalAuthLogin')?.classList.remove('hidden');
  return false;
}

async function init() {
  const savedOp = localStorage.getItem('clam_operatore') || '';
  const opInput = document.getElementById('operatoreInput');
  if (opInput && savedOp) opInput.value = savedOp;

  bindGlobalEvents();
  const canProceed = await checkAuthAndPromptIfNeeded();
  if (!canProceed) return;

  const res = await fetch('/api/state');
  appState = await res.json();
  syncHeaderBrandAndUser();
  refreshDatalists();
  if (appState?.firstRunWizardNeeded) {
    document.getElementById('modalFirstRunWizard')?.classList.remove('hidden');
  }
  renderAll();
  schedulePreviewUpdate(true);
}

function getActiveRegisterType() {
  return activeTab === 'csm' ? 'csm' : 'cdm';
}

function getFieldsFor(type) {
  return type === 'csm' ? CSM_FIELDS : CDM_FIELDS;
}

function getRowsFor(type) {
  return type === 'csm' ? appState.csmRows : appState.cdmRows;
}

function readUiFilters() {
  const regType = getActiveRegisterType();
  const selVol = selectedVolumeByType[regType];
  return {
    from: document.getElementById('filterFrom')?.value || '',
    to: document.getElementById('filterTo')?.value || '',
    partita: document.getElementById('filterPartita')?.value.trim() || '',
    specie: document.getElementById('filterSpecie')?.value.trim() || '',
    docSigla: document.getElementById('filterDocSigla')?.value.trim() || '',
    docNum: document.getElementById('filterDocNum')?.value.trim() || '',
    destinatario: document.getElementById('filterDestinatario')?.value.trim() || '',
    stato: document.getElementById('filterStato')?.value || '',
    stampata: document.getElementById('filterStampata')?.value || '',
    volumeId: selVol && selVol !== 'all' ? selVol : '',
    q: document.getElementById('filterQuery')?.value.trim() || '',
  };
}

function getFilteredRows(type) {
  return filterRegisterRows(getRowsFor(type), readUiFilters());
}

function highlightMatchHtml(text, rawTerms = []) {
  const src = String(text ?? '');
  if (!src) return '';
  const ranges = findFoldHighlightRanges(src, rawTerms);
  if (ranges.length === 0) return '';
  let out = '';
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) out += escapeHtml(src.slice(cursor, start));
    out += `<mark class="search-mark">${escapeHtml(src.slice(start, end))}</mark>`;
    cursor = end;
  }
  if (cursor < src.length) out += escapeHtml(src.slice(cursor));
  return out;
}

function getFieldHighlightTerms(fieldKey, filters) {
  const terms = [];
  if (filters.q) {
    terms.push(...filters.q.split(/\s+/).filter(Boolean));
  }
  if (filters.partita && (fieldKey === 'partita' || fieldKey === 'partitaCdm')) {
    terms.push(filters.partita);
  }
  if (filters.specie && fieldKey === 'specie') {
    terms.push(filters.specie);
  }
  if (filters.docSigla && (fieldKey === 'ddrIngressoSigla' || fieldKey === 'ddrUscitaSigla')) {
    terms.push(filters.docSigla);
  }
  if (
    filters.docNum &&
    (fieldKey === 'ddtIngresso' ||
      fieldKey === 'ddrIngressoNum' ||
      fieldKey === 'ddrUscitaNum' ||
      fieldKey === 'ddtUscita')
  ) {
    terms.push(filters.docNum);
  }
  if (filters.destinatario && (fieldKey === 'destinatario' || fieldKey === 'alCsmNum' || fieldKey === 'alCdmNum')) {
    terms.push(filters.destinatario);
  }
  return terms;
}

function recomputeLocalQuadratura() {
  const soglia = appState.settings?.quadratura?.sogliaGiorniGiacenza ?? 5;
  const qFrom = document.getElementById('quadFilterFrom')?.value || '';
  const qTo = document.getElementById('quadFilterTo')?.value || '';
  const fCdm = appState.cdmRows.filter((r) => (!qFrom || !r.data || r.data >= qFrom) && (!qTo || !r.data || r.data <= qTo));
  const fCsm = appState.csmRows.filter((r) => (!qFrom || !r.data || r.data >= qFrom) && (!qTo || !r.data || r.data <= qTo));
  appState.quadratura = computeQuadratura(appState.cdmRows, appState.csmRows, { sogliaGiorni: soglia });
  appState.quadraturaFiltered = computeQuadratura(fCdm, fCsm, { sogliaGiorni: soglia });
  return appState.quadratura;
}

// B3: Applica in locale i delta di riga restituiti dalle API di mutazione senza riscaricare l'intero array (50.000+ righe)
function applyLocalRowUpsert(type, row, targetIndex = null) {
  if (!appState || !row) return;
  const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
  if (!Array.isArray(appState[listKey])) appState[listKey] = [];
  const arr = appState[listKey];
  const existingIdx = arr.findIndex((r) => r.id === row.id);
  if (existingIdx !== -1) {
    Object.assign(arr[existingIdx], row);
  } else if (Number.isInteger(targetIndex) && targetIndex >= 0 && targetIndex <= arr.length) {
    arr.splice(targetIndex, 0, row);
  } else {
    arr.push(row);
  }
  if (row.specie && Array.isArray(appState.specie) && !appState.specie.includes(row.specie)) {
    appState.specie.push(row.specie);
  }
  if (type === 'csm' && row.destinatario && Array.isArray(appState.destinatari) && !appState.destinatari.includes(row.destinatario)) {
    appState.destinatari.push(row.destinatario);
  }
}

function applyLocalRowDelete(type, deletedId, deletedIndex = null) {
  if (!appState) return;
  const listKey = type === 'cdm' ? 'cdmRows' : 'csmRows';
  const arr = appState[listKey];
  if (!Array.isArray(arr)) return;
  const idx =
    Number.isInteger(deletedIndex) && arr[deletedIndex]?.id === deletedId
      ? deletedIndex
      : arr.findIndex((r) => r.id === deletedId);
  if (idx !== -1) {
    arr.splice(idx, 1);
  }
}

function applyLocalPrintConfirm(type, markedRows = []) {
  if (!appState || !Array.isArray(markedRows)) return;
  for (const item of markedRows) {
    if (item?.row) {
      applyLocalRowUpsert(type, item.row, item.rowIndex);
    }
  }
}

function renderSystemAlert() {
  const unauthBanner = document.getElementById('unauthenticatedBanner');
  if (unauthBanner) {
    unauthBanner.classList.toggle('hidden', Boolean(appState?.authEnabled));
  }
  const demoBanner = document.getElementById('demoModeBanner');
  if (demoBanner) {
    demoBanner.classList.toggle('hidden', !appState?.demoMode);
  }
  const lanBanner = document.getElementById('lanCleartextBanner');
  if (lanBanner) {
    lanBanner.classList.toggle('hidden', !appState?.insecureHttpLan);
  }
  const banner = document.getElementById('systemAlertBanner');
  const txt = document.getElementById('systemAlertText');
  const ackBtn = document.getElementById('btnAckSystemAlert');
  if (!banner || !txt) return;
  const alertObj = appState?.systemAlert;
  if (!alertObj) {
    banner.classList.add('hidden');
    return;
  }
  banner.classList.remove('hidden');
  banner.classList.toggle('error', alertObj.level === 'error');
  txt.textContent = `⚠️ ${alertObj.message}`;
  if (ackBtn) ackBtn.style.display = appState.readOnlyCorrupt ? 'none' : '';
}

function refreshDatalists() {
  const cats = appState.catalogs || {};
  const activeSpecie = (cats.specie || []).filter((x) => x.attivo !== false).map((x) => x.nome);
  const activeDest = (cats.destinatari || []).filter((x) => x.attivo !== false).map(formatDestDisplay);
  const activeZone = (cats.fornitoriZone || []).filter((x) => x.attivo !== false);
  const activeSigle = (cats.sigleDdr || []).filter((x) => x.attivo !== false);

  document.getElementById('datalistSpecie').innerHTML = activeSpecie
    .map((s) => `<option value="${escapeHtml(s)}"></option>`)
    .join('');

  document.getElementById('datalistDestinatari').innerHTML = activeDest
    .map((d) => `<option value="${escapeHtml(d)}"></option>`)
    .join('');

  document.getElementById('datalistZone').innerHTML = activeZone
    .map((z) => {
      const desc = [z.fornitore, z.classePredefinita ? `Classe ${z.classePredefinita}` : ''].filter(Boolean).join(' • ');
      return `<option value="${escapeHtml(z.zona)}">${escapeHtml(desc)}</option>`;
    })
    .join('');

  document.getElementById('datalistSigleDdr').innerHTML = activeSigle
    .map((s) => `<option value="${escapeHtml(s.sigla)}">${escapeHtml(s.descrizione || '')}</option>`)
    .join('');

  document.getElementById('datalistDurate').innerHTML = (appState.duratePredefinite || [])
    .map((d) => `<option value="${escapeHtml(d)}"></option>`)
    .join('');

  document.getElementById('datalistOperatori').innerHTML = (appState.operatori || [])
    .map((o) => `<option value="${escapeHtml(o)}"></option>`)
    .join('');

  const quad = appState.quadratura || recomputeLocalQuadratura();
  const recentActiveCdm = appState.cdmRows
    .filter((r) => r.stato !== 'ANNULLATA')
    .slice(-300)
    .reverse();
  document.getElementById('datalistPartiteCdm').innerHTML = recentActiveCdm
    .map((r) => {
      const qInfo = quad.giacenzaByCdmId?.[r.id];
      const dispLabel = qInfo ? `Disp: ${qInfo.giacenzaFormatted} Kg` : `${r.quantitaUscita || ''} Kg`;
      return `<option value="${escapeHtml(r.partita)}">${escapeHtml(r.specie || '')} (${escapeHtml(dispLabel)})</option>`;
    })
    .join('');

  const filterSpecie = document.getElementById('filterSpecie');
  const prevVal = filterSpecie.value;
  filterSpecie.innerHTML =
    `<option value="">Tutte le specie</option>` +
    activeSpecie.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
  filterSpecie.value = prevVal;
}

function renderAll() {
  renderSystemAlert();
  const quad = recomputeLocalQuadratura();

  document.getElementById('countBadgeCdm').textContent = appState.cdmRows.length;
  document.getElementById('countBadgeCsm').textContent = appState.csmRows.length;
  const alertsCount =
    (quad.riepilogo?.countNegative || 0) +
    (quad.riepilogo?.countFerme || 0) +
    (quad.riepilogo?.countSenzaSpedizioni || 0);
  document.getElementById('countBadgeQuad').textContent = alertsCount;

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === activeTab);
  });

  const regType = getActiveRegisterType();
  document.getElementById('downloadTypeLabel').textContent =
    activeTab === 'quadratura' ? 'QUADR.' : activeTab === 'stats' ? 'STAT.' : regType.toUpperCase();

  document.getElementById('registerSection').classList.toggle('hidden', activeTab !== 'cdm' && activeTab !== 'csm');
  document.getElementById('quadraturaSection').classList.toggle('hidden', activeTab !== 'quadratura');
  document.getElementById('statsSection').classList.toggle('hidden', activeTab !== 'stats');
  document.getElementById('configSection').classList.toggle('hidden', activeTab !== 'config');
  document.getElementById('systemSection').classList.toggle('hidden', activeTab !== 'system');

  if (activeTab === 'config') {
    renderConfigSection();
  } else if (activeTab === 'quadratura') {
    renderQuadraturaSection();
  } else if (activeTab === 'stats') {
    renderStatsSection();
  } else if (activeTab === 'system') {
    renderSystemSection();
  } else {
    renderVolumeBar(regType);
    renderKpis(regType);
    renderSpeciesChips();
    renderEntryForm(regType);
    renderRegisterTable(regType);
  }

  syncQuickPreviewControls();
}

function renderVolumeBar(type) {
  const sel = document.getElementById('volumeSelector');
  const badgeEl = document.getElementById('volumeStatusBadge');
  const capEl = document.getElementById('volumeCapacityInfo');
  const noticeEl = document.getElementById('closedVolumeNotice');
  const btnRollover = document.getElementById('btnOpenRolloverModal');
  const btnArchive = document.getElementById('btnArchiveClosedVolume');
  const formEl = document.getElementById('quickEntryForm');
  const chipsBar = document.querySelector('.quick-species-bar');
  if (!sel) return;

  const vols = (appState.volumesSummary || []).filter((v) => v.tipo === type);
  const currentVol = getSelectedVolumeSummary(type);
  const selValue = selectedVolumeByType[type] || currentVol?.id || '';

  sel.innerHTML =
    vols
      .map((v) => {
        const stTag = v.stato === 'aperto' ? 'APERTO' : v.stato === 'chiuso' ? 'CHIUSO' : 'ARCHIVIATO';
        return `<option value="${escapeHtml(v.id)}" ${v.id === selValue ? 'selected' : ''}>${escapeHtml(v.etichetta)} [${stTag}]</option>`;
      })
      .join('') +
    (vols.length > 1
      ? `<option value="all" ${selValue === 'all' ? 'selected' : ''}>📚 Tutti i volumi ${type.toUpperCase()} (Consultazione globale)</option>`
      : '');

  if (!currentVol) {
    badgeEl.innerHTML = `<span class="status-pill info">TUTTI I VOLUMI</span>`;
    capEl.textContent = `${vols.length} volumi totali`;
    noticeEl?.classList.add('hidden');
    btnArchive?.classList.add('hidden');
    btnRollover?.classList.remove('hidden');
    formEl?.classList.remove('hidden');
    chipsBar?.classList.remove('hidden');
    return;
  }

  const isClosed = currentVol.stato !== 'aperto';
  if (currentVol.stato === 'aperto') {
    badgeEl.innerHTML = currentVol.isFull
      ? `<span class="status-pill danger">VOLUME COMPLETO</span>`
      : currentVol.nearFull
        ? `<span class="status-pill warn">APERTO (IN ESAURIMENTO)</span>`
        : `<span class="status-pill ok">APERTO</span>`;
  } else if (currentVol.stato === 'chiuso') {
    badgeEl.innerHTML = `<span class="status-pill warn">🔒 CHIUSO (SOLA LETTURA)</span>`;
  } else {
    badgeEl.innerHTML = `<span class="status-pill neutral">🗄️ ARCHIVIATO (SOLA LETTURA)</span>`;
  }

  capEl.innerHTML =
    `Righe: <strong>${currentVol.usedRows} / ${currentVol.maxRows}</strong> (${currentVol.pagesUsed} / ${currentVol.numPagine} pag.)` +
    (currentVol.stato === 'aperto' ? ` • Residue: <strong>${currentVol.remainingRows}</strong>` : '');

  if (isClosed) {
    noticeEl?.classList.remove('hidden');
    noticeEl.innerHTML =
      `🔒 Stai consultando <strong>${escapeHtml(currentVol.etichetta)}</strong> (stato: <strong>${escapeHtml(currentVol.stato.toUpperCase())}</strong>${currentVol.dataChiusura ? ' il ' + formatDateIt(currentVol.dataChiusura) : ''}). ` +
      `Il volume è di sola lettura ma resta interamente consultabile e stampabile in PDF (incluso il relativo frontespizio).`;
    formEl?.classList.add('hidden');
    chipsBar?.classList.add('hidden');
    btnArchive?.classList.toggle('hidden', currentVol.stato !== 'chiuso');
  } else if (currentVol.isFull || currentVol.nearFull) {
    noticeEl?.classList.remove('hidden');
    noticeEl.innerHTML = currentVol.isFull
      ? `⚠️ <strong>${escapeHtml(currentVol.etichetta)} ha esaurito tutte le ${currentVol.maxRows} righe disponibili!</strong> Clicca <strong>"📕 Chiudi e Apri Nuovo Volume"</strong> per aprire il volume successivo.`
      : `ℹ️ Attenzione: restano solo <strong>${currentVol.remainingRows}</strong> righe disponibili in questo volume prima della chiusura.`;
    formEl?.classList.toggle('hidden', currentVol.isFull);
    chipsBar?.classList.toggle('hidden', currentVol.isFull);
    btnArchive?.classList.add('hidden');
  } else {
    noticeEl?.classList.add('hidden');
    formEl?.classList.remove('hidden');
    chipsBar?.classList.remove('hidden');
    btnArchive?.classList.add('hidden');
  }
}

function renderKpis(type) {
  const rows = getFilteredRows(type);
  const activeRows = rows.filter((r) => r.stato !== 'ANNULLATA');
  const totalInG = activeRows.reduce((acc, r) => acc + getRowGramsSafe(r, 'quantitaIngresso'), 0);
  const totalCaliG = activeRows.reduce((acc, r) => acc + getRowGramsSafe(r, 'caliMorie'), 0);
  const outKey = type === 'cdm' ? 'quantitaUscita' : 'pesoConfezionato';
  const totalOutG = activeRows.reduce((acc, r) => acc + getRowGramsSafe(r, outKey), 0);
  const pagesCount = Math.max(1, Math.ceil(rows.length / 31));
  const unprintedCount = rows.filter((r) => !r.stampata).length;
  const csmClass = type === 'csm' ? 'csm-mode' : '';

  document.getElementById('kpiStrip').innerHTML = `
    <div class="kpi-card ${csmClass}">
      <span>Righe / Pagine • Da stampare</span>
      <strong>${rows.length} righe (${pagesCount} pag.) • ${unprintedCount} nuove</strong>
    </div>
    <div class="kpi-card ${csmClass}">
      <span>Totale Carico Attivo</span>
      <strong>${formatGramsToIt(totalInG)} Kg</strong>
    </div>
    <div class="kpi-card ${csmClass}">
      <span>Totale Cali e Morie</span>
      <strong>${formatGramsToIt(totalCaliG)} Kg</strong>
    </div>
    <div class="kpi-card ${csmClass}">
      <span>${type === 'cdm' ? 'Totale Uscita Depurato' : 'Totale Prodotto Confezionato'}</span>
      <strong>${formatGramsToIt(totalOutG)} Kg</strong>
    </div>
  `;
}

function renderSpeciesChips() {
  const wrap = document.getElementById('speciesChips');
  const activeSpecie = (appState.catalogs?.specie || [])
    .filter((x) => x.attivo !== false)
    .map((x) => x.nome);
  wrap.innerHTML = activeSpecie
    .map((s) => `<button type="button" class="chip" data-specie="${escapeHtml(s)}">${escapeHtml(s)}</button>`)
    .join('');

  wrap.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const inp = document.querySelector('#quickEntryForm [name="specie"]');
      if (inp) {
        inp.value = chip.dataset.specie;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.focus();
      }
      wrap.querySelectorAll('.chip').forEach((c) => c.classList.remove('selected'));
      chip.classList.add('selected');
    });
  });
}

function readFormCandidate(formEl) {
  const fd = new FormData(formEl);
  const obj = {};
  for (const [k, v] of fd.entries()) {
    obj[k] = String(v).trim();
  }
  return obj;
}

function renderEntryFieldFeedback(type, formEl, showRequiredErrors = false) {
  const candidate = readFormCandidate(formEl);
  const rows = getRowsFor(type);
  const res = validateAndNormalizeRow(type, candidate, rows, {
    consentiDateFuture: Boolean(appState.settings?.general?.consentiDateFuture),
    confirmedAmbiguous: entryConfirmedAmbiguous,
    sogliaPlausibilitaKg: appState.config?.validazione?.sogliaPlausibilitaKg ?? DEFAULT_PLAUSIBILITY_MAX_KG,
  });

  const allKeys = [
    ...Object.keys(CELL_SPECS[type]),
    ...(type === 'cdm' ? ['zonaProduzione', 'classeSanitaria', 'dataOraInizioDep', 'dataOraFineDep', 'temperaturaAcqua'] : []),
  ];

  for (const key of allKeys) {
    const inp = formEl.querySelector(`[name="${key}"]`);
    const fb = formEl.querySelector(`[data-feedback-for="${key}"]`);
    if (!inp || !fb) continue;

    const val = candidate[key] || '';
    const err = res.errors[key];
    const warn = res.warnings[key];
    const amb = res.ambiguous[key];
    const sim = res.cellPreviews[key];

    const hasTraceData =
      type === 'cdm' &&
      key === 'note' &&
      Boolean(composeCdmNoteForPdf(candidate));
    const shouldShowErr = Boolean(err) && (showRequiredErrors || val !== '' || key === 'caliMorie' || hasTraceData);
    inp.classList.toggle('input-invalid', shouldShowErr);
    inp.classList.toggle('input-warn', !shouldShowErr && Boolean(warn));

    const parts = [];
    if (shouldShowErr) {
      parts.push(`<div class="field-msg error">${escapeHtml(err)}</div>`);
      if (amb && amb.candidates?.length) {
        const btns = amb.candidates
          .map(
            (c) =>
              `<button type="button" class="ambiguous-btn" data-confirm-field="${key}" data-confirm-grams="${c.grams}" data-confirm-fmt="${escapeHtml(c.formatted)}">Usa ${escapeHtml(c.formatted)} Kg</button>`
          )
          .join('');
        parts.push(`<div class="ambiguous-choices">${btns}</div>`);
      }
    } else if (warn) {
      parts.push(`<div class="field-msg warn">${escapeHtml(warn)}</div>`);
    }

    const showSim = (val || hasTraceData) && sim && sim.lines?.length && !CELL_SPECS[type][key]?.isDate;
    if (showSim) {
      const modeTag = sim.truncated
        ? ' ⚠️ TRONCATO'
        : sim.twoLines
          ? ' (2 righe)'
          : sim.shrunk
            ? ` (${sim.effectivePt}pt)`
            : '';
      parts.push(
        `<div class="field-msg preview">Stampa PDF${modeTag}: <strong>${escapeHtml(sim.lines.join(' ⏎ '))}</strong></div>`
      );
    }

    fb.innerHTML = parts.join('');
  }

  formEl.querySelectorAll('[data-confirm-field]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fk = btn.dataset.confirmField;
      const grams = Number(btn.dataset.confirmGrams);
      const fmt = btn.dataset.confirmFmt;
      entryConfirmedAmbiguous[fk] = grams;
      const inp = formEl.querySelector(`[name="${fk}"]`);
      if (inp) inp.value = fmt;
      recalcFormNet(type, formEl);
      renderEntryFieldFeedback(type, formEl, showRequiredErrors);
    });
  });

  return res;
}

function recalcFormNet(type, formEl) {
  const qInEl = formEl.querySelector('[name="quantitaIngresso"]');
  const caliEl = formEl.querySelector('[name="caliMorie"]');
  const outKey = type === 'cdm' ? 'quantitaUscita' : 'pesoConfezionato';
  const qOutEl = formEl.querySelector(`[name="${outKey}"]`);
  if (!qInEl || !qOutEl) return;

  const qInG =
    entryConfirmedAmbiguous.quantitaIngresso !== undefined
      ? entryConfirmedAmbiguous.quantitaIngresso
      : (() => {
          const r = parseKgToGrams(qInEl.value, { allowEmpty: false, allowZero: false });
          return r.ok ? r.grams : null;
        })();

  const caliG =
    entryConfirmedAmbiguous.caliMorie !== undefined
      ? entryConfirmedAmbiguous.caliMorie
      : (() => {
          const r = parseKgToGrams(caliEl?.value || '', { allowEmpty: true, allowZero: true });
          return r.ok ? r.grams : null;
        })();

  if (qInG === null) {
    qOutEl.value = '';
    return;
  }
  const netG = computeNetGrams(qInG, caliG ?? 0);
  qOutEl.value = netG >= 0 ? formatGramsToIt(netG) : '';
}

function updateReplacementBanner() {
  const banner = document.getElementById('replacementModeBanner');
  if (!banner) return;
  const regType = getActiveRegisterType();
  if (!pendingReplacementContext || pendingReplacementContext.type !== regType) {
    banner.classList.add('hidden');
    banner.innerHTML = '';
    return;
  }
  banner.classList.remove('hidden');
  banner.innerHTML =
    `🔁 <strong>Modalità Sostituzione Riga attiva</strong> (Partita / Lotto originario: <strong>${escapeHtml(pendingReplacementContext.originalPartita)}</strong>) — ` +
    `Modifica i dati nel modulo qui sotto e clicca <strong>"➕ Aggiungi al Registro"</strong> per inserire la riga sostitutiva (oppure clicca "Pulisci campi" per annullare la posizione).`;
}

function prefillEntryFormForReplacement(type, deletedRow, insertAtIndex) {
  pendingReplacementContext = {
    type,
    insertAtIndex,
    originalPartita: deletedRow.partita || '',
  };
  renderEntryForm(type, { preserveReplacement: true });
  const formEl = document.getElementById('quickEntryForm');
  if (!formEl) return;

  const fields = getFieldsFor(type);
  for (const f of fields) {
    const inp = formEl.querySelector(`[name="${f.key}"]`);
    if (inp && deletedRow[f.key] !== undefined && deletedRow[f.key] !== null) {
      inp.value = String(deletedRow[f.key]);
    }
  }
  if (type === 'cdm') {
    for (const extraKey of ['zonaProduzione', 'classeSanitaria', 'dataOraInizioDep', 'dataOraFineDep', 'temperaturaAcqua']) {
      const inp = formEl.querySelector(`[name="${extraKey}"]`);
      if (inp && deletedRow[extraKey] !== undefined && deletedRow[extraKey] !== null) {
        inp.value = String(deletedRow[extraKey]);
      }
    }
    if (Array.isArray(deletedRow.venditeDirette) && deletedRow.venditeDirette.length === 1) {
      const v0 = deletedRow.venditeDirette[0];
      const tSel = formEl.querySelector('[name="_venditaTipoDoc"]');
      const nInp = formEl.querySelector('[name="_venditaNumDoc"]');
      const dInp = formEl.querySelector('[name="_venditaDestinatario"]');
      const qInp = formEl.querySelector('[name="_venditaQuantita"]');
      if (tSel && v0.tipoDoc) tSel.value = v0.tipoDoc;
      if (nInp && v0.numDoc) nInp.value = v0.numDoc;
      if (dInp && v0.destinatario) dInp.value = v0.destinatario;
      if (qInp && v0.quantita) qInp.value = v0.quantita;
    } else if (Array.isArray(deletedRow.venditeDirette) && deletedRow.venditeDirette.length > 1) {
      pendingReplacementContext.preservedVenditeDirette = deletedRow.venditeDirette;
    }
  }
  entryPartitaManuallyEdited = true;
  recalcFormNet(type, formEl);
  renderEntryFieldFeedback(type, formEl, false);
  updateReplacementBanner();
  formEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  formEl.querySelector('[name="specie"]')?.focus();
}

function renderEntryForm(type, opts = {}) {
  entryConfirmedAmbiguous = {};
  if (!opts.preserveReplacement) {
    pendingReplacementContext = null;
  }
  updateReplacementBanner();
  document.getElementById('entryFormTitle').textContent =
    type === 'cdm'
      ? '➕ Nuova Registrazione CDM (Centro Depurazione Molluschi)'
      : '➕ Nuova Registrazione CSM (Centro Smistamento e Spedizione)';

  const fields = getFieldsFor(type);
  const today = getLocalTodayYmd();
  const nextPartita = suggestNextPartitaForYear(type, getRowsFor(type), today);

  const container = document.getElementById('entryFieldsContainer');
  container.innerHTML = fields
    .map((f) => {
      let defaultVal = '';
      if (f.key === 'partita') defaultVal = nextPartita;
      else if (f.key === 'data') defaultVal = today;

      return `
        <div class="field-group ${f.wide ? 'wide' : ''}">
          <label>${escapeHtml(f.label)}</label>
          <input
            type="${f.type || 'text'}"
            name="${f.key}"
            value="${escapeHtml(defaultVal)}"
            placeholder="${escapeHtml(f.placeholder || '')}"
            ${f.list ? `list="${f.list}"` : ''}
            ${f.readonly ? 'readonly tabindex="-1"' : ''}
            class="${f.calc ? 'calc-highlight' : ''}"
          />
          <div class="field-feedback" data-feedback-for="${f.key}"></div>
        </div>
      `;
    })
    .join('');

  // Barra rapida Vendita Diretta CDM (DdT / Fattura) con mappatura colonne foglio prestampato Clodia Print
  const exitQuickBar = document.getElementById('cdmExitQuickBar');
  if (exitQuickBar) {
    if (type === 'cdm') {
      exitQuickBar.classList.remove('hidden');
      exitQuickBar.innerHTML = `
        <div style="grid-column:1 / -1;font-size:11.5px;color:#065f46;margin-bottom:2px;">
          🧾 <strong>Vendita Diretta immediata con DdT o Fattura (opzionale — per più vendite parziali o invio a CSM usa i pulsanti <code>🧾 Vendite</code> / <code>➡️ CSM</code> sulla riga):</strong>
          <span style="color:#334155;">Sul foglio prestampato Clodia Print: Tipo Doc. (<code>DDT</code>/<code>FT</code>) → col. <strong>"DdR Sigla"</strong> • N° Doc. → col. <strong>"DdR n°"</strong> • Destinatario → col. <strong>"Note"</strong>.</span>
        </div>
        <div class="field-group">
          <label>Tipo Doc. Vendita</label>
          <select name="_venditaTipoDoc">
            <option value="DDT">DdT (stampa "DDT")</option>
            <option value="FATTURA">Fattura (stampa "FT")</option>
          </select>
        </div>
        <div class="field-group">
          <label>N° DdT / Fattura Vendita</label>
          <input type="text" name="_venditaNumDoc" placeholder="Lascia vuoto se scarichi dopo" />
        </div>
        <div class="field-group wide">
          <label>Destinatario / Cliente (stampa in col. Note)</label>
          <input type="text" name="_venditaDestinatario" list="datalistDestinatari" placeholder="Ragione sociale cliente o mercato..." />
        </div>
        <div class="field-group">
          <label>Kg Venduti subito</label>
          <input type="text" name="_venditaQuantita" placeholder="Vuoto = intera uscita" />
        </div>
      `;
    } else {
      exitQuickBar.classList.add('hidden');
      exitQuickBar.innerHTML = '';
    }
  }

  // Sottopunto 2.3: Campi strutturati di tracciabilità per il CDM (confluiscono in Note PDF)
  const traceBar = document.getElementById('cdmTraceabilityBar');
  if (type === 'cdm') {
    traceBar.classList.remove('hidden');
    traceBar.innerHTML = `
      <div class="field-group">
        <label>🌊 Zona di produzione (2.3)</label>
        <input type="text" name="zonaProduzione" list="datalistZone" placeholder="Es. Laguna di Chioggia" />
        <div class="field-feedback" data-feedback-for="zonaProduzione"></div>
      </div>
      <div class="field-group">
        <label>Classe sanitaria</label>
        <select name="classeSanitaria">
          <option value="">— Opzionale —</option>
          <option value="A">Classe A</option>
          <option value="B">Classe B</option>
          <option value="C">Classe C</option>
        </select>
        <div class="field-feedback" data-feedback-for="classeSanitaria"></div>
      </div>
      <div class="field-group">
        <label>Inizio depurazione</label>
        <input type="datetime-local" name="dataOraInizioDep" />
        <div class="field-feedback" data-feedback-for="dataOraInizioDep"></div>
      </div>
      <div class="field-group">
        <label>Fine depurazione</label>
        <input type="datetime-local" name="dataOraFineDep" />
        <div class="field-feedback" data-feedback-for="dataOraFineDep"></div>
      </div>
      <div class="field-group">
        <label>Temp. acqua (°C)</label>
        <input type="text" name="temperaturaAcqua" placeholder="Es. 14,5" />
        <div class="field-feedback" data-feedback-for="temperaturaAcqua"></div>
      </div>
    `;
  } else {
    traceBar.classList.add('hidden');
    traceBar.innerHTML = '';
  }

  const formEl = document.getElementById('quickEntryForm');
  const dataInput = container.querySelector('[name="data"]');
  const partitaInput = container.querySelector('[name="partita"]');

  entryPartitaManuallyEdited = false;
  partitaInput?.addEventListener('input', () => {
    entryPartitaManuallyEdited = true;
  });
  dataInput?.addEventListener('change', () => {
    if (!entryPartitaManuallyEdited && partitaInput && dataInput.value) {
      partitaInput.value = suggestNextPartitaForYear(type, getRowsFor(type), dataInput.value);
    }
    renderEntryFieldFeedback(type, formEl, false);
  });

  // Selezionando una zona dall'anagrafica propone automaticamente la classe predefinita (2.4)
  if (type === 'cdm') {
    const zonaInp = traceBar.querySelector('[name="zonaProduzione"]');
    const classeSel = traceBar.querySelector('[name="classeSanitaria"]');
    zonaInp?.addEventListener('change', () => {
      const zMatch = (appState.catalogs?.fornitoriZone || []).find(
        (z) => z.attivo !== false && z.zona.toLowerCase() === zonaInp.value.trim().toLowerCase()
      );
      if (zMatch && zMatch.classePredefinita && classeSel && !classeSel.value) {
        classeSel.value = zMatch.classePredefinita;
      }
      renderEntryFieldFeedback(type, formEl, false);
    });
  }

  formEl.querySelectorAll('input, select').forEach((inp) => {
    inp.addEventListener('input', () => {
      if (inp.name === 'quantitaIngresso') delete entryConfirmedAmbiguous.quantitaIngresso;
      if (inp.name === 'caliMorie') delete entryConfirmedAmbiguous.caliMorie;
      if (inp.name === 'quantitaIngresso' || inp.name === 'caliMorie') {
        recalcFormNet(type, formEl);
      }
      renderEntryFieldFeedback(type, formEl, false);
    });
    inp.addEventListener('change', () => renderEntryFieldFeedback(type, formEl, false));
  });

  if (type === 'csm') {
    const pCdmInput = container.querySelector('[name="partitaCdm"]');
    pCdmInput?.addEventListener('change', () => {
      const match = appState.cdmRows.find(
        (r) => r.stato !== 'ANNULLATA' && (r.partita || '').trim().toLowerCase() === pCdmInput.value.trim().toLowerCase()
      );
      if (match) {
        const quadInfo = appState.quadratura?.giacenzaByCdmId?.[match.id];
        const sp = container.querySelector('[name="specie"]');
        const qi = container.querySelector('[name="quantitaIngresso"]');
        const ds = container.querySelector('[name="ddrIngressoSigla"]');
        const dn = container.querySelector('[name="ddrIngressoNum"]');
        if (sp && !sp.value) sp.value = match.specie || '';
        if (qi && !qi.value) {
          const dispG = quadInfo ? quadInfo.giacenzaGrams : getRowGramsSafe(match, 'quantitaUscita');
          qi.value = dispG > 0 ? formatGramsToIt(dispG) : '';
          recalcFormNet(type, formEl);
        }
        if (ds && !ds.value) ds.value = match.ddrUscitaSigla || '';
        if (dn && !dn.value) dn.value = match.ddrUscitaNum || '';
        renderEntryFieldFeedback(type, formEl, false);
        showToast(`Caricata Partita CDM ${match.partita} (giacenza residua proposta)`);
      }
    });
  }
}

function renderGiacenzaCellHtml(row) {
  if (row.stato === 'ANNULLATA') {
    return `<td class="align-center"><span class="status-pill danger">ANNULLATA</span></td>`;
  }
  const info = appState.quadratura?.giacenzaByCdmId?.[row.id];
  if (!info) return `<td class="align-right">—</td>`;
  let cls = 'partial';
  const detailsParts = [];
  if (info.vendutoDirettoGrams > 0) {
    detailsParts.push(`Vendita diretta: ${info.vendutoDirettoFormatted} Kg (${info.venditeDiretteCount} doc.)`);
  }
  if (info.speditoCsmGrams > 0) {
    detailsParts.push(`Inviato a CSM: ${info.speditoCsmFormatted} Kg (${info.spedizioniCount} sped.)`);
  }
  let title = detailsParts.length ? detailsParts.join(' • ') : 'Nessuna uscita ancora registrata';
  if (info.giacenzaNegativa) {
    cls = 'danger';
    title = `ATTENZIONE: superata l'uscita depurata! (${title})`;
  } else if (info.giacenzaGrams === 0) {
    cls = 'ok';
    title = `Partita interamente scaricata (${title})`;
  } else if (info.giacenzaFermaOltreSoglia) {
    cls = 'warn';
    title = `Giacenza residua ferma da ${info.giorniTrascorsi} giorni (${title})`;
  }
  return `<td class="align-right" title="${escapeHtml(title)}"><span class="status-pill ${cls}">${escapeHtml(info.giacenzaFormatted)} Kg</span></td>`;
}

function renderRegisterTable(type) {
  const thead = document.getElementById('registerThead');
  const tbody = document.getElementById('registerTbody');
  const fields = getFieldsFor(type);

  if (type === 'cdm') {
    thead.innerHTML = `
      <tr class="group-header">
        <th rowspan="2">#</th>
        <th rowspan="2">Partita /<br/>Lotto n°</th>
        <th rowspan="2">Data</th>
        <th colspan="3">Estremi doc. accompagnamento</th>
        <th rowspan="2">Specie</th>
        <th rowspan="2">Quantità<br/>Kg.</th>
        <th rowspan="2">N°<br/>Bins</th>
        <th rowspan="2">Durata<br/>Depurazione</th>
        <th rowspan="2">Cali e<br/>morie Kg.</th>
        <th rowspan="2">Quantità in<br/>uscita Kg.</th>
        <th rowspan="2">Giacenza<br/>residua</th>
        <th colspan="4" title="Mappatura sul foglio prestampato Clodia Print: Vendita diretta -> Tipo (DDT/FT) in 'DdR Sigla', N° Doc in 'DdR n°', Destinatario in 'Note'; Passaggio a CSM -> 'Al CSM n°'">Dati particolareggiati spedizioni (Vendita diretta o CDM → CSM)</th>
        <th rowspan="2" title="Stampa Note, Tracciabilità e Destinatario vendita diretta sul foglio prestampato">Note / Destinatario / Tracciabilità</th>
        <th rowspan="2">Azioni</th>
      </tr>
      <tr>
        <th>DdT n°</th>
        <th>DdR Sigla</th>
        <th>DdR n°</th>
        <th title="Colonna stampa 'Al CSM n°': compilare solo se la merce passa dal CDM al CSM">Al CSM n°</th>
        <th title="Colonna prestampata Clodia Print 'Al CDM n°' (non usata per vendite dirette)">Al CDM n°</th>
        <th title="Stampa nella colonna 'DdR Sigla' del prestampato: es. DDT, FT oppure sigla DdR (CL)">Tipo / Sigla<br/><small style="font-weight:400;color:#64748b;">(col. DdR Sigla)</small></th>
        <th title="Stampa nella colonna 'DdR n°' del prestampato: N° DdT, N° Fattura o N° DdR">N° DdT/Fatt./DdR<br/><small style="font-weight:400;color:#64748b;">(col. DdR n°)</small></th>
      </tr>
    `;
  } else {
    thead.innerHTML = `
      <tr class="group-header">
        <th rowspan="2">#</th>
        <th rowspan="2">Partita /<br/>Lotto n°</th>
        <th rowspan="2">Data</th>
        <th colspan="3">Estremi doc. accompagnamento</th>
        <th rowspan="2">Partita /<br/>Lotto CDM</th>
        <th rowspan="2">Specie</th>
        <th rowspan="2">Quantità<br/>Kg.</th>
        <th rowspan="2">Cali e<br/>morie Kg.</th>
        <th rowspan="2">Peso Prodotto<br/>confezionato Kg.</th>
        <th colspan="2" title="Dal CSM la merce esce solo per vendita a cliente/destinatario (mai da CSM a CDM)">Dati particolareggiati spedizioni (Vendita — no invio a CDM)</th>
        <th rowspan="2">Note</th>
        <th rowspan="2">Azioni</th>
      </tr>
      <tr>
        <th>DdT n°</th>
        <th>DdR Sigla</th>
        <th>DdR N°</th>
        <th title="Stampa nella colonna 'N° DdT' del prestampato Clodia Print">N° DdT / Fatt.<br/><small style="font-weight:400;color:#64748b;">(col. N° DdT)</small></th>
        <th>Destinatario</th>
      </tr>
    `;
  }

  const filters = readUiFilters();
  const totalInRegister = getRowsFor(type).length;
  const rows = filterRegisterRows(getRowsFor(type), filters);
  const colSpan = fields.length + (type === 'cdm' ? 3 : 2);

  const filterBar = document.getElementById('activeFilterBar');
  const isFiltered = hasAnyActiveFilter(filters);
  const totalUiPages = Math.max(1, Math.ceil(rows.length / UI_ROWS_PER_PAGE));
  if (uiTablePage >= totalUiPages) uiTablePage = totalUiPages - 1;
  if (uiTablePage < 0) uiTablePage = 0;

  const startIdx = uiTablePage * UI_ROWS_PER_PAGE;
  const endIdx = Math.min(rows.length, startIdx + UI_ROWS_PER_PAGE);
  const visibleRows = rows.slice(startIdx, endIdx);

  if (filterBar) {
    if (!isFiltered && rows.length <= UI_ROWS_PER_PAGE) {
      filterBar.classList.add('hidden');
      filterBar.innerHTML = '';
    } else {
      filterBar.classList.remove('hidden');
      const desc = isFiltered ? describeActiveFiltersIt(filters) : ' Tutte le registrazioni';
      const countTxt = `<strong>${rows.length.toLocaleString('it-IT')}</strong> di ${totalInRegister.toLocaleString('it-IT')} righe`;
      const pagHtml =
        rows.length > UI_ROWS_PER_PAGE
          ? `<div class="pagination-controls">
              <span>Mostrate <strong>${(startIdx + 1).toLocaleString('it-IT')}–${endIdx.toLocaleString('it-IT')}</strong> (Vista ${uiTablePage + 1}/${totalUiPages})</span>
              <button type="button" class="btn btn-sm btn-outline" id="btnUiPagePrev" ${uiTablePage === 0 ? 'disabled' : ''}>◀ Prec.</button>
              <button type="button" class="btn btn-sm btn-outline" id="btnUiPageNext" ${uiTablePage >= totalUiPages - 1 ? 'disabled' : ''}>Succ. ▶</button>
            </div>`
          : '';
      filterBar.innerHTML = `<div>🔎 ${escapeHtml(desc)} — Trovate ${countTxt}</div>${pagHtml}`;

      document.getElementById('btnUiPagePrev')?.addEventListener('click', () => {
        if (uiTablePage > 0) {
          uiTablePage--;
          renderRegisterTable(type);
        }
      });
      document.getElementById('btnUiPageNext')?.addEventListener('click', () => {
        if (uiTablePage < totalUiPages - 1) {
          uiTablePage++;
          renderRegisterTable(type);
        }
      });
    }
  }

  if (rows.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="${colSpan}" style="padding:24px;text-align:center;color:#64748b;">
          Nessuna registrazione presente con i filtri attuali. Compila il modulo qui sopra o azzera i filtri.
        </td>
      </tr>
    `;
    return;
  }

  const htmlRows = [];
  visibleRows.forEach((row, localIdx) => {
    const idx = startIdx + localIdx;
    if (idx > 0 && idx % 31 === 0) {
      const pageNum = Math.floor(idx / 31) + 1;
      htmlRows.push(`
        <tr class="page-break-row">
          <td colspan="${colSpan}">📄 Inizio Pagina ${pageNum} del Registro (Riga ${idx + 1} — 31 righe per foglio A3)</td>
        </tr>
      `);
    }

    const rowVol = (appState.volumes || []).find((v) => v.id === row.volumeId);
    const isVolumeClosed = Boolean(rowVol && rowVol.stato !== 'aperto');
    const isCancelled = row.stato === 'ANNULLATA';
    const isPrinted = Boolean(row.stampata);
    const isForzaturaUnlocked = isPrinted && unlockedPrintedRows.has(row.id);
    const rowLocked = isCancelled || isVolumeClosed || (isPrinted && !isForzaturaUnlocked);

    const cellsParts = [];
    for (const f of fields) {
      let val = row[f.key] ?? '';
      let extraHint = '';
      if (type === 'cdm' && f.key === 'note') {
        const composed = composeCdmNoteForPdf(row);
        if (composed !== val) {
          extraHint = `Stampa Note PDF: ${composed}`;
        }
      }
      if (isCancelled && f.key === 'note') {
        const base = type === 'cdm' ? composeCdmNoteForPdf(row) : val;
        const mot = row.annullataMotivo ? ` (${row.annullataMotivo})` : '';
        val = `ANNULLATA${mot}${base ? ' - ' + base : ''}`;
      }

      const cellTerms = getFieldHighlightTerms(f.key, filters);
      const hitPreviewHtml = cellTerms.length > 0 ? highlightMatchHtml(val, cellTerms) : '';
      const isHit = Boolean(hitPreviewHtml);

      const classes = ['cell-input'];
      if (f.align === 'right') classes.push('align-right');
      if (f.align === 'center') classes.push('align-center');
      if (f.bold) classes.push('bold');
      if (isHit) classes.push('input-search-hit');

      const fuoriSeqBadge =
        f.key === 'partita' && row.fuoriSequenza
          ? `<div style="font-size:10px;color:#b45309;font-weight:700;margin-top:2px;" title="Riga accodata dopo righe già stampate del volume per preservare gli slot fisici del prestampato A3">⚠️ Fuori seq.</div>`
          : '';

      cellsParts.push(`
        <td style="min-width:${f.width || '75px'}" class="${isHit ? 'cell-search-hit' : ''}" ${f.key === 'note' ? 'data-col-note="1"' : ''} ${extraHint ? `title="${escapeHtml(extraHint)}"` : ''}>
          <input
            type="${f.type || 'text'}"
            class="${classes.join(' ')}"
            data-row-id="${row.id}"
            data-key="${f.key}"
            value="${escapeHtml(val)}"
            ${f.list ? `list="${f.list}"` : ''}
            ${rowLocked || f.readonly ? 'readonly' : ''}
            ${isCancelled ? 'disabled' : ''}
          />
          ${fuoriSeqBadge}
          ${isHit ? `<div class="cell-hit-preview">${hitPreviewHtml}</div>` : ''}
        </td>
      `);

      if (type === 'cdm' && f.key === 'quantitaUscita') {
        cellsParts.push(renderGiacenzaCellHtml(row));
      }
    }

    const historyPartitaTarget =
      type === 'cdm'
        ? row.partita
        : row.partitaCdm && row.partitaCdm !== '-'
          ? row.partitaCdm
          : '';
    const historyBtn = historyPartitaTarget
      ? `<button type="button" class="icon-btn" data-action="history" data-id="${row.id}" data-partita="${escapeHtml(historyPartitaTarget)}" title="Storia completa della Partita CDM ${escapeHtml(historyPartitaTarget)}">🕒</button>`
      : '';

    let actionsHtml = '';
    if (isCancelled) {
      const infoTitle = `Annullata da ${row.annullataDa || '-'} il ${row.annullataAt ? new Date(row.annullataAt).toLocaleString('it-IT') : '-'}: ${row.annullataMotivo || ''}`;
      const reprintBtn = `<button type="button" class="icon-btn" data-action="reprint" data-id="${row.id}" title="Ristampa la riga barrata sul modulo">🔄</button>`;
      actionsHtml = `<div class="row-actions"><span class="status-pill danger" title="${escapeHtml(infoTitle)}">🚫 ANNULLATA</span>${historyBtn}${reprintBtn}</div>`;
    } else if (isVolumeClosed) {
      actionsHtml = `<div class="row-actions">${historyBtn}<span class="status-pill warn" title="Volume chiuso: riga in sola lettura">🔒 Vol. chiuso</span></div>`;
    } else {
      const salesCount = Array.isArray(row.venditeDirette) ? row.venditeDirette.length : 0;
      const venditeCdmBtn =
        type === 'cdm'
          ? `<button type="button" class="icon-btn sale-btn" data-action="vendite-cdm" data-id="${row.id}" title="Registra o consulta scarichi per Vendita Diretta (DdT o Fatture) su questa partita CDM">🧾 Vendite${salesCount ? ` (${salesCount})` : ''}</button>`
          : '';
      const transferBtn =
        type === 'cdm'
          ? `<button type="button" class="icon-btn transfer-btn" data-action="to-csm" data-id="${row.id}" title="Passaggio unidirezionale CDM → CSM (tutta o parte della giacenza residua)">➡️ CSM</button>`
          : `<button type="button" class="icon-btn" data-action="split-shipment" data-id="${row.id}" title="Prepara nuovo scarico di vendita CSM per la stessa partita CDM">➕ Sped.</button>`;

      if (isPrinted && !isForzaturaUnlocked) {
        actionsHtml = `
          <div class="row-actions">
            ${historyBtn}
            <button type="button" class="icon-btn" data-action="reprint" data-id="${row.id}" title="Stampata su Registro Ufficiale (Pag. ${row.stampataPagina || '?'} riga ${row.stampataRigaFoglio || '?'}) — Clicca per ristampare">🔒🖨️</button>
            <button type="button" class="icon-btn forzatura-btn" data-action="forzatura" data-id="${row.id}" title="Sblocca modifica, sostituzione o eliminazione di questa riga stampata su Registro Ufficiale (password richiesta)">🔓 Forzatura</button>
            ${venditeCdmBtn}
            ${transferBtn}
            <button type="button" class="icon-btn danger" data-action="annulla" data-id="${row.id}" title="Storna / Annulla riga con motivazione">🚫 Storna</button>
          </div>
        `;
      } else {
        const printOrLockBtn = isForzaturaUnlocked
          ? `<button type="button" class="icon-btn forzatura-btn" data-action="relock" data-id="${row.id}" title="Termina Forzatura e riblocca la riga stampata su Registro Ufficiale">🔒 Blocca</button>`
          : `<button type="button" class="icon-btn" data-action="mark-row-printed" data-id="${row.id}" title="Segna subito questa riga come stampata su Registro Ufficiale (blocca modifiche)">🖨️</button>`;
        actionsHtml = `
          <div class="row-actions">
            ${historyBtn}
            ${printOrLockBtn}
            <button type="button" class="icon-btn replace-btn" data-action="replace" data-id="${row.id}" title="Elimina questa riga e carica i dati nel modulo sopra per sostituirla con un'altra">🔁 Sostituisci</button>
            <button type="button" class="icon-btn danger" data-action="delete" data-id="${row.id}" title="Elimina definitivamente questa riga dal registro">🗑️ Elimina</button>
            ${venditeCdmBtn}
            ${transferBtn}
            <button type="button" class="icon-btn danger" data-action="annulla" data-id="${row.id}" title="Storna / Annulla riga mantenendola barrata">🚫 Storna</button>
          </div>
        `;
      }
    }

    const trClasses = [];
    if (isCancelled) trClasses.push('row-annullata');
    else if (isForzaturaUnlocked) trClasses.push('row-forzatura-attiva');
    else if (isPrinted) trClasses.push('row-stampata');

    htmlRows.push(`
      <tr data-id="${row.id}" class="${trClasses.join(' ')}">
        <td class="row-num-cell" title="Riga ${(idx % 31) + 1} di Pag. ${Math.floor(idx / 31) + 1}">${idx + 1}</td>
        ${cellsParts.join('')}
        <td>${actionsHtml}</td>
      </tr>
    `);
  });

  tbody.innerHTML = htmlRows.join('');
}

function renderQuadraturaSection() {
  recomputeLocalQuadratura();
  const quad = appState.quadraturaFiltered || appState.quadratura;
  const sogliaInput = document.getElementById('inputSogliaGiacenza');
  if (sogliaInput) sogliaInput.value = quad.sogliaGiorni;

  const r = quad.riepilogo;
  document.getElementById('quadKpiStrip').innerHTML = `
    <div class="kpi-card">
      <span>Totale Uscita CDM Attiva</span>
      <strong>${formatGramsToIt(r.totaleUscitaCdmGrams)} Kg</strong>
    </div>
    <div class="kpi-card">
      <span>Vendita Diretta CDM (DdT / Fatt.)</span>
      <strong>${formatGramsToIt(r.totaleVendutoDirettoCdmGrams || 0)} Kg</strong>
    </div>
    <div class="kpi-card csm-mode">
      <span>Inviato a CSM (CDM → CSM)</span>
      <strong>${formatGramsToIt(r.totaleSpeditoCsmCollegatoGrams)} Kg</strong>
    </div>
    <div class="kpi-card">
      <span>Giacenza Residua • Segnalazioni</span>
      <strong>${formatGramsToIt(r.totaleGiacenzaResiduaGrams)} Kg • ${r.countNegative} neg. / ${r.countFerme} ferme</strong>
    </div>
  `;

  const statoBadge = (p) => {
    if (p.giacenzaNegativa) return `<span class="status-pill danger">Giacenza negativa</span>`;
    if (p.giacenzaFermaOltreSoglia) return `<span class="status-pill warn">Ferma (${p.giorniTrascorsi} gg)</span>`;
    if (p.senzaSpedizioni) return `<span class="status-pill warn">In giacenza (nessuna uscita)</span>`;
    if (p.giacenzaGrams === 0) return `<span class="status-pill ok">Quadrata (0 Kg)</span>`;
    return `<span class="status-pill partial">Parziale (${p.giacenzaFormatted} Kg)</span>`;
  };

  const rowsCdmHtml =
    quad.partite.length === 0
      ? `<tr><td colspan="9" style="padding:16px;text-align:center;" class="muted">Nessuna partita CDM attiva nel periodo selezionato.</td></tr>`
      : quad.partite
          .map((p) => {
            const docsLabels = [
              ...(p.venditeDiretteDocs || []),
              ...(p.spedizioniPartite || []).map((sp) => `CSM ${sp}`),
            ];
            return `
          <tr>
            <td><strong>${escapeHtml(p.partita)}</strong></td>
            <td>${escapeHtml(formatDateIt(p.data, false))}</td>
            <td>${escapeHtml(p.specie)}</td>
            <td class="align-right">${escapeHtml(p.uscitaNettaFormatted)} Kg</td>
            <td class="align-right">${escapeHtml(p.vendutoDirettoFormatted || '0')} Kg</td>
            <td class="align-right">${escapeHtml(p.speditoCsmFormatted)} Kg</td>
            <td class="align-right"><strong>${escapeHtml(p.giacenzaFormatted)} Kg</strong></td>
            <td class="align-center">${docsLabels.length ? escapeHtml(docsLabels.join(', ')) : '—'}</td>
            <td>${statoBadge(p)}</td>
          </tr>`;
          })
          .join('');

  const rowsInfoHtml =
    quad.csmSenzaPartitaCdm.length === 0
      ? `<tr><td colspan="6" style="padding:12px;text-align:center;" class="muted">Tutte le spedizioni CSM fanno riferimento a una partita CDM attiva.</td></tr>`
      : quad.csmSenzaPartitaCdm
          .map(
            (x) => `
          <tr>
            <td><strong>${escapeHtml(x.partita)}</strong></td>
            <td>${escapeHtml(formatDateIt(x.data, false))}</td>
            <td>${escapeHtml(x.specie)}</td>
            <td class="align-right">${escapeHtml(x.quantitaKgFormatted)} Kg</td>
            <td>${escapeHtml(x.destinatario || '—')}</td>
            <td><span class="status-pill info">ℹ️ Informativo: ${escapeHtml(x.motivoInformativo)}</span></td>
          </tr>`
          )
          .join('');

  document.getElementById('quadTablesContainer').innerHTML = `
    <div class="quad-section-card">
      <h3>📦 Stato Quadratura Partite CDM (${quad.partite.length})</h3>
      <div class="table-container" style="max-height:340px;">
        <table class="reg-table">
          <thead>
            <tr>
              <th>Partita / Lotto CDM</th>
              <th>Data</th>
              <th>Specie</th>
              <th>Uscita Netta CDM</th>
              <th>Vendita Diretta (DdT/Fatt.)</th>
              <th>Inviato a CSM</th>
              <th>Giacenza Residua</th>
              <th>Documenti Uscita / CSM</th>
              <th>Esito Quadratura</th>
            </tr>
          </thead>
          <tbody>${rowsCdmHtml}</tbody>
        </table>
      </div>
    </div>

    <div class="quad-section-card">
      <h3>ℹ️ Righe CSM senza Partita CDM collegata (${quad.csmSenzaPartitaCdm.length} — segnalazione informativa, non errore)</h3>
      <div class="table-container" style="max-height:240px;">
        <table class="reg-table">
          <thead>
            <tr>
              <th>Spedizione CSM</th>
              <th>Data</th>
              <th>Specie</th>
              <th>Quantità</th>
              <th>Destinatario</th>
              <th>Nota Informativa</th>
            </tr>
          </thead>
          <tbody>${rowsInfoHtml}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderCatalogTagItem(catType, item, labelText) {
  const active = item.attivo !== false;
  return `
    <li class="tag-item ${active ? '' : 'inactive'}">
      <span>${escapeHtml(labelText)}</span>
      <button type="button" data-cat-toggle="${catType}" data-id="${escapeHtml(item.id)}" data-next-active="${!active}" title="${active ? 'Disattiva voce' : 'Riattiva voce'}">
        ${active ? '⏸' : '▶'}
      </button>
      <button type="button" data-cat-del="${catType}" data-id="${escapeHtml(item.id)}" title="Elimina (solo se mai usata)">✕</button>
    </li>
  `;
}

function renderSediEditorRows(sediList = []) {
  const container = document.getElementById('cfgSediContainer');
  if (!container) return;
  container.innerHTML = sediList
    .map(
      (s, idx) => `
      <div class="sede-edit-row" data-sede-idx="${idx}">
        <input type="text" data-sede-field="nome" value="${escapeHtml(s.nome || '')}" placeholder="Nome sede / filiale" />
        <input type="text" data-sede-field="indirizzo" value="${escapeHtml(s.indirizzo || '')}" placeholder="Indirizzo completo *" />
        <input type="text" data-sede-field="telefono" value="${escapeHtml(s.telefono || '')}" placeholder="Telefono" />
        <input type="text" data-sede-field="fax" value="${escapeHtml(s.fax || '')}" placeholder="Fax (opz.)" />
        <button type="button" class="btn btn-sm btn-ghost" data-remove-sede="${idx}" title="Rimuovi sede">✕</button>
      </div>`
    )
    .join('');

  container.querySelectorAll('[data-remove-sede]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const current = collectSediFromDom();
      const idx = Number(btn.dataset.removeSede);
      if (current.length <= 1) {
        showToast('⚠️ Deve restare almeno la sede principale.');
        return;
      }
      current.splice(idx, 1);
      renderSediEditorRows(current);
    });
  });
}

function collectSediFromDom() {
  const rows = document.querySelectorAll('#cfgSediContainer .sede-edit-row');
  const out = [];
  rows.forEach((r) => {
    out.push({
      nome: r.querySelector('[data-sede-field="nome"]')?.value.trim() || '',
      indirizzo: r.querySelector('[data-sede-field="indirizzo"]')?.value.trim() || '',
      telefono: r.querySelector('[data-sede-field="telefono"]')?.value.trim() || '',
      fax: r.querySelector('[data-sede-field="fax"]')?.value.trim() || '',
    });
  });
  return out;
}

async function renderUsersManageList() {
  const box = document.getElementById('usersManageList');
  if (!box) return;
  try {
    const res = await fetch('/api/users', { headers: apiHeaders() });
    if (res.status === 403) {
      box.innerHTML = `<div class="muted">Solo gli utenti Amministratore possono gestire gli account.</div>`;
      return;
    }
    const out = await res.json();
    if (!out.ok || !out.users?.length) {
      box.innerHTML = `<div class="muted" style="margin:0;">Nessun utente creato. Crea almeno un utente <strong>Amministratore</strong> prima di abilitare la rete LAN o il login.</div>`;
      return;
    }
    box.innerHTML = out.users
      .map(
        (u) => `
        <div class="profile-row" style="${u.attivo ? '' : 'opacity:0.55;'}">
          <div>
            <strong>${escapeHtml(u.nomeCompleto)}</strong> (<code>${escapeHtml(u.username)}</code>) •
            <span class="status-pill info">${escapeHtml(u.ruoloLabel)}</span>
            ${u.attivo ? '' : '<span class="status-pill danger">DISATTIVATO</span>'}
          </div>
          <div style="display:flex;gap:5px;">
            <button type="button" class="btn btn-sm btn-outline" data-reset-pwd="${escapeHtml(u.id)}" data-uname="${escapeHtml(u.username)}">🔑 Password</button>
            <button type="button" class="btn btn-sm btn-ghost" data-toggle-user="${escapeHtml(u.id)}" data-next-active="${!u.attivo}">
              ${u.attivo ? '⏸ Disattiva' : '▶ Riattiva'}
            </button>
          </div>
        </div>`
      )
      .join('');

    box.querySelectorAll('[data-toggle-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.dataset.toggleUser;
        const nextActive = btn.dataset.nextActive === 'true';
        const r = await fetch(`/api/users/${encodeURIComponent(uid)}`, {
          method: 'PATCH',
          headers: apiHeaders(),
          body: JSON.stringify({ attivo: nextActive }),
        });
        const o = await r.json();
        if (!r.ok || !o.ok) {
          showToast(`⚠️ ${o.error || 'Operazione non riuscita'}`);
          return;
        }
        await renderUsersManageList();
        showToast(nextActive ? '✓ Utente riattivato' : '✓ Utente disattivato');
      });
    });

    box.querySelectorAll('[data-reset-pwd]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.dataset.resetPwd;
        const uname = btn.dataset.uname;
        const newPassword = prompt(`Inserisci la nuova password (minimo 8 caratteri) per "${uname}":`);
        if (!newPassword) return;
        const r = await fetch(`/api/users/${encodeURIComponent(uid)}`, {
          method: 'PATCH',
          headers: apiHeaders(),
          body: JSON.stringify({ newPassword }),
        });
        const o = await r.json();
        if (!r.ok || !o.ok) {
          showToast(`⚠️ ${o.error || 'Impossibile aggiornare la password'}`);
          return;
        }
        showToast(`✓ Password aggiornata per "${uname}"`);
      });
    });
  } catch {
    box.innerHTML = `<div class="muted">Impossibile caricare la lista utenti.</div>`;
  }
}

function renderConfigSection() {
  // 3.1 Popola campi data/config.json
  const cfg = appState.config || {};
  if (cfg.azienda) {
    document.getElementById('cfgRagioneSociale').value = cfg.azienda.ragioneSociale || '';
    document.getElementById('cfgSottotitolo').value = cfg.azienda.sottotitolo || '';
    renderSediEditorRows(cfg.azienda.sedi || []);
  }
  if (cfg.veterinario) {
    document.getElementById('cfgVetQualifica').value = cfg.veterinario.qualifica || '';
    document.getElementById('cfgVetEnte').value = cfg.veterinario.ente || '';
    document.getElementById('cfgVetNome').value = cfg.veterinario.nome || '';
  }
  if (cfg.registri?.cdm) {
    document.getElementById('cfgCdmNumReg').value = cfg.registri.cdm.numeroRegistro ?? 1;
    document.getElementById('cfgCdmAnno').value = cfg.registri.cdm.annoApertura ?? 2026;
    document.getElementById('cfgCdmPagine').value = cfg.registri.cdm.paginePerVolume ?? 100;
    document.getElementById('cfgCdmModoPagine').value = cfg.registri.cdm.numerazioneNuovoVolume || 'riparti_da_1';
  }
  if (cfg.registri?.csm) {
    document.getElementById('cfgCsmNumReg').value = cfg.registri.csm.numeroRegistro ?? 1;
    document.getElementById('cfgCsmAnno').value = cfg.registri.csm.annoApertura ?? 2026;
    document.getElementById('cfgCsmPagine').value = cfg.registri.csm.paginePerVolume ?? 100;
    document.getElementById('cfgCsmModoPagine').value = cfg.registri.csm.numerazioneNuovoVolume || 'riparti_da_1';
  }
  if (cfg.rete) {
    document.getElementById('cfgReteAbilitaLan').checked = Boolean(cfg.rete.abilitaLan);
    document.getElementById('cfgReteAuth').checked = Boolean(cfg.rete.richiediAutenticazione || cfg.rete.abilitaLan);
    document.getElementById('cfgReteBindHost').value = cfg.rete.lanBindHost || '0.0.0.0';
    document.getElementById('cfgRetePorta').value = cfg.rete.portaPreferita || 3456;
    document.getElementById('cfgReteOreSessione').value = cfg.rete.sessioneDurataOre || 12;
    const httpsChk = document.getElementById('cfgHttpsAbilitato');
    const certInp = document.getElementById('cfgHttpsCertPath');
    const keyInp = document.getElementById('cfgHttpsKeyPath');
    if (httpsChk) httpsChk.checked = Boolean(cfg.rete.https?.abilitato);
    if (certInp) certInp.value = cfg.rete.https?.certPath || '';
    if (keyInp) keyInp.value = cfg.rete.https?.keyPath || '';
  }

  // 3.5 Profili stampante locali di questa postazione
  const wsInp = document.getElementById('localWorkstationName');
  if (wsInp) wsInp.value = localStorage.getItem('clam_workstation_name') || '';
  for (const [reg, selId] of [
    ['cdm', 'localPrinterCdm'],
    ['csm', 'localPrinterCsm'],
  ]) {
    const sel = document.getElementById(selId);
    if (sel) {
      const savedLocal = localStorage.getItem(`clam_local_printer_${reg}`) || '';
      sel.innerHTML =
        `<option value="">— Usa predefinito registro —</option>` +
        (appState.profiliStampante || [])
          .map(
            (p) =>
              `<option value="${escapeHtml(p.id)}" ${savedLocal === p.id ? 'selected' : ''}>${escapeHtml(p.nome)}</option>`
          )
          .join('');
    }
  }

  renderUsersManageList();

  const forzCurInp = document.getElementById('forzaturaCurrentPwdCfg');
  const forzBtn = document.getElementById('btnSaveForzaturaUnlock');
  const forzStatusEl = document.getElementById('forzaturaSetupStatusText');
  if (forzCurInp && forzBtn && forzStatusEl) {
    const isCfg = Boolean(appState?.forzaturaConfigured);
    forzCurInp.classList.toggle('hidden', !isCfg);
    forzBtn.textContent = isCfg ? '🔄 Aggiorna Credenziale' : '🔐 Configura Credenziale';
    forzStatusEl.textContent = appState?.authEnabled
      ? 'Autenticazione utenti attiva: ogni forzatura richiede la riautenticazione (password personale) di un utente con ruolo Amministratore.'
      : isCfg
        ? 'Credenziale amministrativa di sblocco configurata (hash scrypt). Per sostituirla inserisci quella attuale e la nuova (min. 12 caratteri).'
        : 'Forzatura attualmente DISABILITATA: imposta una credenziale amministrativa di sblocco (minimo 12 caratteri) per autorizzare interventi eccezionali tracciati.';
  }

  const chkFuture = document.getElementById('chkConsentiDateFuture');
  if (chkFuture) chkFuture.checked = Boolean(appState.settings?.general?.consentiDateFuture);

  // Profili stampante (2.2)
  const profList = document.getElementById('printerProfilesList');
  if (profList) {
    profList.innerHTML = (appState.profiliStampante || [])
      .map(
        (p) => `
        <div class="profile-row">
          <div>
            <strong>${escapeHtml(p.nome)}</strong> • Formato: <strong>${escapeHtml((p.formatoCarta || 'a3').toUpperCase())}</strong> •
            Offset X: <strong>${p.offsetMmX} mm</strong> • Offset Y: <strong>${p.offsetMmY} mm</strong> • Scala: <strong>${p.scalaPercent ?? 100}%</strong>
          </div>
          <div style="display:flex;gap:6px;">
            <a href="/api/pdf/calibrazione?profileId=${encodeURIComponent(p.id)}" target="_blank" class="btn btn-sm btn-outline">📐 Stampa Prova</a>
            <button type="button" class="btn btn-sm btn-ghost" data-del-profile="${escapeHtml(p.id)}">✕ Rimuovi</button>
          </div>
        </div>`
      )
      .join('');

    profList.querySelectorAll('[data-del-profile]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.delProfile;
        appState.profiliStampante = (appState.profiliStampante || []).filter((x) => x.id !== pid);
        persistSettingsOnly();
        renderConfigSection();
        syncQuickPreviewControls();
      });
    });
  }

  renderPdfSettingBox('cdm', 'pdfSettingsCdm', 'Impostazioni PDF — Registro CDM (Mod. 1129)');
  renderPdfSettingBox('csm', 'pdfSettingsCsm', 'Impostazioni PDF — Registro CSM (Mod. 0276)');

  const cats = appState.catalogs || {};
  document.getElementById('specieManageList').innerHTML = (cats.specie || [])
    .map((x) => renderCatalogTagItem('specie', x, x.nome))
    .join('');

  document.getElementById('destManageList').innerHTML = (cats.destinatari || [])
    .map((x) => renderCatalogTagItem('destinatari', x, formatDestDisplay(x)))
    .join('');

  document.getElementById('zoneManageList').innerHTML = (cats.fornitoriZone || [])
    .map((x) => {
      const lbl = [x.zona, x.fornitore ? `(${x.fornitore})` : '', x.classePredefinita ? `[Cl.${x.classePredefinita}]` : '']
        .filter(Boolean)
        .join(' ');
      return renderCatalogTagItem('fornitoriZone', x, lbl);
    })
    .join('');

  document.getElementById('sigleManageList').innerHTML = (cats.sigleDdr || [])
    .map((x) => renderCatalogTagItem('sigleDdr', x, x.descrizione ? `${x.sigla} — ${x.descrizione}` : x.sigla))
    .join('');

  document.querySelectorAll('[data-cat-toggle]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cat = btn.dataset.catToggle;
      const id = btn.dataset.id;
      const nextActive = btn.dataset.nextActive === 'true';
      const res = await fetch(`/api/catalogs/${cat}/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: apiHeaders(),
        body: JSON.stringify({ attivo: nextActive }),
      });
      const out = await res.json();
      if (out.ok) {
        appState = { ...appState, ...out.state };
        refreshDatalists();
        renderConfigSection();
        showToast(nextActive ? 'Voce riattivata' : 'Voce disattivata (non apparirà nei nuovi inserimenti)');
      }
    });
  });

  document.querySelectorAll('[data-cat-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cat = btn.dataset.catDel;
      const id = btn.dataset.id;
      const res = await fetch(`/api/catalogs/${cat}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: apiHeaders(),
      });
      const out = await res.json();
      if (!res.ok || !out.ok) {
        showToast(`⚠️ ${out.error || 'Impossibile eliminare la voce'}`);
        return;
      }
      appState = { ...appState, ...out.state };
      refreshDatalists();
      renderConfigSection();
      showToast('Voce eliminata definitivamente');
    });
  });
}

function renderPdfSettingBox(type, containerId, heading) {
  const s = appState.settings[type];
  const el = document.getElementById(containerId);
  const profOpts =
    `<option value="">— Offset manuali sotto —</option>` +
    (appState.profiliStampante || [])
      .map(
        (p) =>
          `<option value="${escapeHtml(p.id)}" ${s.profiloStampanteId === p.id ? 'selected' : ''}>${escapeHtml(p.nome)}</option>`
      )
      .join('');

  el.innerHTML = `
    <h3>${heading}</h3>
    <div class="setting-row">
      <div class="field-group">
        <label>Profilo Stampante Associato</label>
        <select data-setting-type="${type}" data-setting-key="profiloStampanteId">${profOpts}</select>
      </div>
      <div class="field-group">
        <label>Formato Modello PDF</label>
        <select data-setting-type="${type}" data-setting-key="layoutMode">
          <option value="modulo_a3" ${s.layoutMode === 'modulo_a3' ? 'selected' : ''}>Modulo Ufficiale Pulito A3 (420×297mm)</option>
          <option value="modulo_a4" ${s.layoutMode === 'modulo_a4' ? 'selected' : ''}>Modulo Ufficiale Pulito A4 (297×210mm)</option>
          <option value="bozza_originale" ${s.layoutMode === 'bozza_originale' ? 'selected' : ''}>Bozza Originale Allegata (Clodia Print)</option>
          <option value="solo_dati_a3" ${s.layoutMode === 'solo_dati_a3' ? 'selected' : ''}>Solo Testo per Foglio Prestampato A3</option>
        </select>
      </div>
    </div>
    <div class="setting-row">
      <div class="field-group">
        <label>Frontespizio: DA PAG.</label>
        <input type="text" data-setting-type="${type}" data-setting-key="daPag" value="${escapeHtml(s.daPag)}" />
      </div>
      <div class="field-group">
        <label>Frontespizio: A PAG.</label>
        <input type="text" data-setting-type="${type}" data-setting-key="aPag" value="${escapeHtml(s.aPag)}" />
      </div>
      <div class="field-group">
        <label>Colore Testo</label>
        <select data-setting-type="${type}" data-setting-key="textColor">
          <option value="black" ${s.textColor === 'black' ? 'selected' : ''}>Nero Stampa</option>
          <option value="blue" ${s.textColor === 'blue' ? 'selected' : ''}>Blu Penna</option>
        </select>
      </div>
    </div>
    <div class="setting-row">
      <div class="field-group">
        <label>N° Prima Pagina Tabella</label>
        <input type="number" min="1" data-setting-type="${type}" data-setting-key="startPageNumber" value="${s.startPageNumber}" />
      </div>
      <div class="field-group">
        <label>Calibrazione X (mm)</label>
        <input type="number" step="0.5" data-setting-type="${type}" data-setting-key="offsetMmX" value="${s.offsetMmX}" />
      </div>
      <div class="field-group">
        <label>Calibrazione Y (mm)</label>
        <input type="number" step="0.5" data-setting-type="${type}" data-setting-key="offsetMmY" value="${s.offsetMmY}" />
      </div>
    </div>
    <div style="display:flex;gap:16px;margin-top:6px;">
      <label class="checkbox-inline">
        <input type="checkbox" data-setting-type="${type}" data-setting-key="includeCover" ${s.includeCover ? 'checked' : ''} />
        <span>Includi Frontespizio (Pag. 1)</span>
      </label>
      <label class="checkbox-inline">
        <input type="checkbox" data-setting-type="${type}" data-setting-key="showPageNumbers" ${s.showPageNumbers ? 'checked' : ''} />
        <span>Stampa "Pag. X" in alto a destra</span>
      </label>
    </div>
  `;

  el.querySelectorAll('[data-setting-key]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const t = inp.dataset.settingType;
      const k = inp.dataset.settingKey;
      if (inp.type === 'checkbox') appState.settings[t][k] = inp.checked;
      else if (inp.type === 'number') appState.settings[t][k] = Number(inp.value) || 0;
      else appState.settings[t][k] = inp.value;
      syncQuickPreviewControls();
      persistSettingsOnly();
      schedulePreviewUpdate(true);
    });
  });
}

function syncQuickPreviewControls() {
  const regType = getActiveRegisterType();
  const s = appState.settings[regType];
  const vol = getSelectedVolumeSummary(regType);
  const volSuffix = vol ? ` (Vol. ${vol.numero}, pag. ${vol.daPag}–${vol.aPag})` : '';
  document.getElementById('previewTitle').textContent = `Anteprima PDF — Registro ${regType.toUpperCase()}${volSuffix}`;
  document.getElementById('quickLayoutSelect').value = s.layoutMode;
  document.getElementById('quickCoverToggle').checked = Boolean(s.includeCover);

  const effectiveProfId = getEffectivePrinterProfileId(regType);
  const profSel = document.getElementById('quickProfileSelect');
  if (profSel) {
    profSel.innerHTML =
      `<option value="">Profilo: Manuale</option>` +
      (appState.profiliStampante || [])
        .map(
          (p) =>
            `<option value="${escapeHtml(p.id)}" ${effectiveProfId === p.id ? 'selected' : ''}>🖨️ ${escapeHtml(p.nome)}</option>`
        )
        .join('');
  }
}

function buildFilterQueryParams() {
  const params = new URLSearchParams();
  const f = readUiFilters();
  for (const [k, v] of Object.entries(f)) {
    if (v) params.set(k, v);
  }
  return params;
}

function buildStatsQueryParams() {
  const params = new URLSearchParams();
  const from = document.getElementById('statsFilterFrom')?.value || '';
  const to = document.getElementById('statsFilterTo')?.value || '';
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  return params;
}

function buildQuadQueryParams() {
  const params = new URLSearchParams();
  const from = document.getElementById('quadFilterFrom')?.value || document.getElementById('filterFrom').value;
  const to = document.getElementById('quadFilterTo')?.value || document.getElementById('filterTo').value;
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  return params;
}

function buildPdfQueryUrl(type, download = false) {
  const filteredOnly = document.getElementById('chkPdfFilteredOnly').checked;
  const params = filteredOnly ? buildFilterQueryParams() : new URLSearchParams();
  if (!filteredOnly) {
    const selVol = selectedVolumeByType[type];
    if (selVol) params.set('volumeId', selVol);
  }
  const profId = getEffectivePrinterProfileId(type);
  if (profId) params.set('profileId', profId);
  if (download) params.set('download', '1');
  params.set('_t', Date.now().toString());
  return `/api/pdf/${type}?${params.toString()}`;
}

async function refreshPdfTruncationWarnings(type) {
  const banner = document.getElementById('pdfTruncationBanner');
  if (!banner) return [];
  const filteredOnly = document.getElementById('chkPdfFilteredOnly').checked;
  const params = filteredOnly ? buildFilterQueryParams() : new URLSearchParams();
  try {
    const res = await fetch(`/api/pdf-warnings/${type}?${params.toString()}`);
    const out = await res.json();
    const warns = out.warnings || [];
    if (warns.length === 0) {
      banner.classList.add('hidden');
      banner.textContent = '';
    } else {
      banner.classList.remove('hidden');
      const truncWarns = warns.filter(
        (w) => w.tipo === 'CELLA_TRONCATA' || (!w.tipo && w.stampato)
      );
      const winAnsiWarns = warns.filter((w) => w.tipo === 'CARATTERI_NON_WINANSI');
      const seqWarns = warns.filter((w) => w.tipo === 'FUORI_SEQUENZA');
      const parts = [];
      if (truncWarns.length > 0) {
        const first = truncWarns
          .slice(0, 3)
          .map((w) => `Partita ${w.partita} (${w.colonna})`)
          .join(', ');
        parts.push(
          `${truncWarns.length} cella/e superano le 2 righe a 7 pt e vengono troncate con "…" (${first}${truncWarns.length > 3 ? '...' : ''})`
        );
      }
      if (winAnsiWarns.length > 0) {
        const firstWin = winAnsiWarns
          .slice(0, 3)
          .map((w) => w.messaggio || `Partita ${w.partita} (${w.colonna})`)
          .join(', ');
        parts.push(
          `${winAnsiWarns.length} cella/e contengono caratteri fuori codifica PDF WinAnsi (${firstWin}${winAnsiWarns.length > 3 ? '...' : ''})`
        );
      }
      if (seqWarns.length > 0) {
        const seqPartite = [...new Set(seqWarns.map((w) => w.partita))].join(', ');
        parts.push(
          `${seqWarns.length} riga/e accodata/e fuori sequenza dopo righe già stampate (Lotto/Partita: ${seqPartite})`
        );
      }
      banner.textContent = `⚠️ Avviso prima della stampa: ${parts.join(' — ')}.`;
    }
    return warns;
  } catch {
    return [];
  }
}

function schedulePreviewUpdate(immediate = false) {
  if (!previewOpen) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    const type = getActiveRegisterType();
    document.getElementById('pdfPreviewFrame').src = buildPdfQueryUrl(type, false);
    refreshPdfTruncationWarnings(type);
  }, immediate ? 40 : 420);
}

function persistSettingsOnly() {
  if (appState?.readOnlyCorrupt) {
    setSaveStatus('⚠ Archivio bloccato (ripristina backup)', '#fca5a5');
    return;
  }
  setSaveStatus('Salvataggio opzioni...', '#fde047');
  clearTimeout(saveSettingsTimer);
  saveSettingsTimer = setTimeout(async () => {
    try {
      const res = await fetch('/api/state', {
        method: 'PUT',
        headers: apiHeaders(),
        body: JSON.stringify({
          duratePredefinite: appState.duratePredefinite,
          profiliStampante: appState.profiliStampante,
          settings: appState.settings,
        }),
      });
      if (!res.ok) throw new Error('Salvataggio rifiutato');
      setSaveStatus('✓ Salvato in automatico', '#86efac');
    } catch {
      setSaveStatus('⚠ Errore salvataggio', '#fca5a5');
    }
  }, 220);
}

// MODALE STAMPA SU REGISTRO UFFICIALE (2.1 + Blocco modifiche post-stampa)
async function openIncrementalPrintModal() {
  const type = getActiveRegisterType();
  document.getElementById('incPrintTitle').textContent =
    `🖨️ Stampa su Registro Ufficiale — Registro ${type.toUpperCase()}`;

  const profSel = document.getElementById('incProfileSelect');
  const activeProfId = getEffectivePrinterProfileId(type) || '';
  profSel.innerHTML =
    `<option value="">Profilo attuale impostazioni</option>` +
    (appState.profiliStampante || [])
      .map(
        (p) =>
          `<option value="${escapeHtml(p.id)}" ${activeProfId === p.id ? 'selected' : ''}>${escapeHtml(p.nome)}</option>`
      )
      .join('');

  document.getElementById('modalIncrementalPrint').classList.remove('hidden');
  await refreshIncrementalPrintModalView();
}

async function refreshIncrementalPrintModalView() {
  const type = getActiveRegisterType();
  const profId = document.getElementById('incProfileSelect').value;
  const layoutMode = document.getElementById('incLayoutModeSelect')?.value || 'solo_dati_a3';
  document.getElementById('incCalibLink').href = profId
    ? `/api/pdf/calibrazione?profileId=${encodeURIComponent(profId)}`
    : `/api/pdf/calibrazione?formatoCarta=${layoutMode === 'modulo_a4' ? 'a4' : 'a3'}`;

  const res = await fetch(`/api/print/plan/${type}`);
  const out = await res.json();
  currentIncPlan = out.plan;

  const summaryEl = document.getElementById('incPlanSummary');
  const confirmBtn = document.getElementById('btnConfirmPrintedOk');
  const dlBtn = document.getElementById('btnDownloadIncrementalPdf');

  if (!currentIncPlan || currentIncPlan.targetRowIds.length === 0) {
    summaryEl.innerHTML = `<strong style="color:#15803d;">✓ Tutte le righe presenti nel registro ${type.toUpperCase()} risultano già stampate su registro ufficiale (modifiche bloccate)!</strong>`;
    confirmBtn.disabled = true;
    dlBtn.disabled = true;
    document.getElementById('incPreviewFrame').src = 'about:blank';
    document.getElementById('incTruncationAlert').classList.add('hidden');
    return;
  }

  confirmBtn.disabled = false;
  dlBtn.disabled = false;

  summaryEl.innerHTML =
    `<div style="margin-bottom:6px;"><strong>Righe da stampare su Registro Ufficiale e bloccare (${currentIncPlan.targetRowIds.length}):</strong></div>` +
    currentIncPlan.sheets
      .map((sh) => {
        const noteStarted = sh.sheetAlreadyStarted
          ? ' <em>(Foglio già parzialmente stampato — posizionamento automatico al rigo libero!)</em>'
          : ' <em>(Nuova pagina del registro ufficiale)</em>';
        const lines = sh.rows
          .map((r) => `Riga <strong>${r.rigaFoglio}/31</strong>: Lotto/Partita <strong>${escapeHtml(r.partita)}</strong> (${escapeHtml(r.specie)})`)
          .join(' • ');
        return `<div style="margin-bottom:4px;">📄 <strong>Pagina ${sh.paginaRegistro}</strong>${noteStarted}: ${lines}</div>`;
      })
      .join('');

  // Verifica avviso troncamento 2.6 prima della stampa
  const warnRes = await fetch(`/api/pdf-warnings/${type}?onlyUnprinted=true&layoutMode=${encodeURIComponent(layoutMode)}&profileId=${encodeURIComponent(profId)}`);
  const warnOut = await warnRes.json();
  const truncAlert = document.getElementById('incTruncationAlert');
  if (warnOut.warnings?.length) {
    truncAlert.classList.remove('hidden');
    truncAlert.textContent =
      `⚠️ Attenzione prima della stampa: ` +
      warnOut.warnings
        .map((w) =>
          w.tipo === 'FUORI_SEQUENZA' || w.tipo === 'CARATTERI_NON_WINANSI'
            ? w.messaggio || `Partita ${w.partita} (${w.colonna})`
            : `Partita ${w.partita} (${w.colonna} troncata con "…": "${w.stampato}")`
        )
        .join('; ');
  } else {
    truncAlert.classList.add('hidden');
  }

  // Anteprima visiva delle righe che andranno su registro ufficiale
  const hiIds = currentIncPlan.targetRowIds.join(',');
  const previewLayout = layoutMode === 'modulo_a4' ? 'modulo_a4' : 'modulo_a3';
  const onlyUnprintedParam = layoutMode === 'solo_dati_a3' ? '&onlyUnprinted=true' : '';
  const prevUrl = `/api/pdf/${type}?layoutMode=${previewLayout}&includeCover=false${onlyUnprintedParam}&highlightIds=${encodeURIComponent(hiIds)}&profileId=${encodeURIComponent(profId)}&_t=${Date.now()}`;
  document.getElementById('incPreviewFrame').src = prevUrl;
}

function openForzaturaClamModal(type, row, onUnlocked = null) {
  pendingForzaturaTarget = { type, row, onUnlocked };
  document.getElementById('forzaturaRowDesc').textContent =
    `Registro ${type.toUpperCase()} — Partita / Lotto "${row.partita}" (${row.specie || ''} — ${row.quantitaIngresso || 0} Kg).`;
  const motInp = document.getElementById('forzaturaMotivoInput');
  const pwdInp = document.getElementById('forzaturaPasswordInput');
  if (motInp) motInp.value = '';
  pwdInp.value = '';
  const errEl = document.getElementById('forzaturaErrorMsg');
  if (!appState?.authEnabled && !appState?.forzaturaConfigured) {
    errEl.textContent =
      'Forzatura disabilitata: imposta prima la credenziale amministrativa di sblocco in Impostazioni → Sicurezza.';
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }
  document.getElementById('modalForzaturaClam').classList.remove('hidden');
  setTimeout(() => (motInp || pwdInp).focus(), 40);
}

function closeForzaturaClamModal() {
  pendingForzaturaTarget = null;
  const motInp = document.getElementById('forzaturaMotivoInput');
  if (motInp) motInp.value = '';
  document.getElementById('forzaturaPasswordInput').value = '';
  document.getElementById('modalForzaturaClam').classList.add('hidden');
}

function openConfirmPrintedLottoModal(message, onConfirmYes) {
  pendingPrintedLottoAction = onConfirmYes;
  document.getElementById('confirmPrintedLottoDesc').textContent =
    message || 'Registro già stampato: vuoi stampare comunque e aggiungere la riga?';
  document.getElementById('modalConfirmPrintedLotto').classList.remove('hidden');
}

function closeConfirmPrintedLottoModal() {
  pendingPrintedLottoAction = null;
  document.getElementById('modalConfirmPrintedLotto').classList.add('hidden');
}

async function executeDeleteOrReplaceRow(type, row, { isReplace = false, forcedAuth = null } = {}) {
  const operatore = ensureOperatoreOrAsk();
  if (!operatore) return;

  const unlockInfo = forcedAuth || unlockedPrintedRows.get(row.id) || null;
  if (row.stampata && !unlockInfo?.password) {
    openForzaturaClamModal(type, row, async (verifiedInfo) => {
      await executeDeleteOrReplaceRow(type, row, { isReplace, forcedAuth: verifiedInfo });
    });
    return;
  }

  const confirmMsg = isReplace
    ? `Vuoi rimuovere la riga "${row.partita}" (${row.specie || ''}) dal Registro ${type.toUpperCase()} e caricarne i dati nel modulo per sostituirla con un’altra?`
    : `Confermi l’eliminazione definitiva della riga "${row.partita}" (${row.specie || ''} — ${row.quantitaIngresso || 0} Kg) dal Registro ${type.toUpperCase()}?`;
  if (!confirm(confirmMsg)) return;

  const currentVer = row.rowVersion || 1;
  const res = await fetch(`/api/rows/${type}/${row.id}`, {
    method: 'DELETE',
    headers: apiRowHeaders(row),
    body: JSON.stringify({
      operatore,
      perSostituzione: isReplace,
      expectedVersion: currentVer,
      ...(unlockInfo?.password
        ? {
            _passwordForzatura: unlockInfo.password,
            motivo: unlockInfo.motivo,
          }
        : {}),
    }),
  });
  const out = await res.json();

  if (res.status === 409 && out.code === 'RIGA_STAMPATA_UFFICIALE') {
    unlockedPrintedRows.delete(row.id);
    openForzaturaClamModal(type, row, async (verifiedInfo) => {
      await executeDeleteOrReplaceRow(type, row, { isReplace, forcedAuth: verifiedInfo });
    });
    return;
  }

  if (isVersionConflictResponse(res, out)) {
    showToast(`⚠️ ${out.error || 'La riga è stata aggiornata da un altro operatore: stato ricaricato.'}`);
    await reloadFullState();
    return;
  }

  if (!res.ok || !out.ok) {
    showToast(`⚠️ ${out.error || 'Impossibile eliminare la riga'}`);
    return;
  }

  unlockedPrintedRows.delete(row.id);
  applyLocalRowDelete(type, out.deletedRow?.id || row.id, out.deletedIndex);
  if (out.volumesSummary) appState.volumesSummary = out.volumesSummary;
  recomputeLocalQuadratura();

  refreshDatalists();
  renderAll();
  schedulePreviewUpdate(true);

  if (isReplace && out.deletedRow) {
    prefillEntryFormForReplacement(type, out.deletedRow, out.deletedIndex);
    showToast(`🔁 Riga "${out.deletedRow.partita}" rimossa e caricata nel modulo: modifica i dati e clicca Aggiungi!`);
  } else {
    showToast(`🗑️ Riga "${row.partita}" eliminata dal Registro ${type.toUpperCase()}.`);
  }
}

function openForzaGiacenzaModal(message, onConfirm) {
  pendingGiacenzaAction = onConfirm;
  document.getElementById('forzaGiacenzaDesc').textContent = message;
  document.getElementById('forzaOperatore').value = getCurrentOperatore();
  document.getElementById('forzaMotivo').value = '';
  const pwdEl = document.getElementById('forzaPasswordInput');
  if (pwdEl) pwdEl.value = '';
  const errEl = document.getElementById('forzaErrorMsg');
  if (!appState?.authEnabled && !appState?.forzaturaConfigured) {
    errEl.textContent =
      'Forzatura disabilitata: imposta prima la credenziale amministrativa di sblocco in Impostazioni → Sicurezza.';
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }
  document.getElementById('modalForzaGiacenza').classList.remove('hidden');
}

function closeForzaGiacenzaModal() {
  pendingGiacenzaAction = null;
  document.getElementById('modalForzaGiacenza').classList.add('hidden');
}

function openStornoModal(type, row) {
  pendingStorno = { type, row };
  document.getElementById('stornoRowDesc').textContent =
    `Stai annullando la registrazione ${type.toUpperCase()} "${row.partita}" (${row.specie || ''} — ${row.quantitaIngresso || 0} Kg). ` +
    `La riga resterà visibile e barrata sul registro con la dicitura ANNULLATA.`;
  document.getElementById('stornoOperatore').value = getCurrentOperatore();
  document.getElementById('stornoMotivo').value = '';
  document.getElementById('stornoCreaRettifica').checked = false;
  document.getElementById('stornoErrorMsg').classList.add('hidden');
  document.getElementById('modalStorno').classList.remove('hidden');
}

function closeStornoModal() {
  pendingStorno = null;
  document.getElementById('modalStorno').classList.add('hidden');
}

function formatBytesIt(bytes) {
  if (bytes === null || bytes === undefined || !Number.isFinite(Number(bytes))) return 'Non disponibile';
  const n = Number(bytes);
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2).replace('.', ',')} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1).replace('.', ',')} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${n} B`;
}

function renderStatsSection() {
  const from = document.getElementById('statsFilterFrom')?.value || '';
  const to = document.getElementById('statsFilterTo')?.value || '';
  const stats = computeStatistics(appState.cdmRows, appState.csmRows, {
    from,
    to,
    catalogs: appState.catalogs,
  });
  const svg = generateStatsSvg(stats);

  const excl = stats.escluseAnnullate;
  const tot = stats.totali;
  const quadOkLabel = tot.coincideConQuadratura
    ? '✓ Totali coincidenti al grammo con la Quadratura'
    : '⚠️ Verifica Quadratura';

  document.getElementById('statsExcludedBanner').innerHTML =
    `ℹ️ Righe annullate escluse dai totali: <strong>${excl.totale}</strong> (CDM: <strong>${excl.cdm}</strong>, CSM: <strong>${excl.csm}</strong>) &nbsp;•&nbsp; <span style="color:#15803d;">${quadOkLabel}</span>`;

  document.getElementById('statsKpiStrip').innerHTML = `
    <div class="kpi-card">
      <span>Ricevuti CDM (Attivi)</span>
      <strong>${formatGramsToIt(tot.ricevutiCdmGrams)} Kg</strong>
    </div>
    <div class="kpi-card">
      <span>Cali e Morie CDM (% Calo)</span>
      <strong>${formatGramsToIt(tot.caliCdmGrams)} Kg (${escapeHtml(tot.percCaloCdm)})</strong>
    </div>
    <div class="kpi-card">
      <span>In Uscita dal CDM</span>
      <strong>${formatGramsToIt(tot.uscitaCdmGrams)} Kg</strong>
    </div>
    <div class="kpi-card csm-mode">
      <span>Confezionati / Spediti CSM (% Calo)</span>
      <strong>${formatGramsToIt(tot.confezionatoCsmGrams)} Kg (Calo ${escapeHtml(tot.percCaloCsm)})</strong>
    </div>
  `;

  document.getElementById('statsSvgContainer').innerHTML = svg;

  const specieRowsHtml =
    stats.perSpecie.length === 0
      ? `<tr><td colspan="9" style="padding:14px;text-align:center;" class="muted">Nessuna registrazione attiva nel periodo selezionato.</td></tr>`
      : stats.perSpecie
          .map(
            (s) => `
          <tr>
            <td><strong>${escapeHtml(s.specie)}</strong></td>
            <td class="align-center">${s.partiteCdmCount}</td>
            <td class="align-right">${formatGramsToIt(s.ricevutiCdmGrams)} Kg</td>
            <td class="align-right">${formatGramsToIt(s.caliCdmGrams)} Kg</td>
            <td class="align-center"><strong>${escapeHtml(s.percCaloCdm)}</strong></td>
            <td class="align-right"><strong>${formatGramsToIt(s.uscitaCdmGrams)} Kg</strong></td>
            <td class="align-center">${s.spedizioniCsmCount}</td>
            <td class="align-right">${formatGramsToIt(s.caliCsmGrams)} Kg (${escapeHtml(s.percCaloCsm)})</td>
            <td class="align-right"><strong>${formatGramsToIt(s.confezionatoCsmGrams)} Kg</strong></td>
          </tr>`
          )
          .join('');

  const buildPeriodSpecieRows = (periodList) => {
    const out = [];
    for (const p of periodList) {
      for (const sp of p.dettaglioSpecie || []) {
        out.push(`
          <tr>
            <td><strong>${escapeHtml(p.periodo)}</strong></td>
            <td>${escapeHtml(sp.specie)}</td>
            <td class="align-right">${formatGramsToIt(sp.ricevutiCdmGrams)} Kg</td>
            <td class="align-right">${formatGramsToIt(sp.caliCdmGrams)} Kg (${escapeHtml(sp.percCaloCdm)})</td>
            <td class="align-right"><strong>${formatGramsToIt(sp.uscitaCdmGrams)} Kg</strong></td>
            <td class="align-right">${formatGramsToIt(sp.caliCsmGrams)} Kg (${escapeHtml(sp.percCaloCsm)})</td>
            <td class="align-right"><strong>${formatGramsToIt(sp.confezionatoCsmGrams)} Kg</strong></td>
          </tr>`);
      }
    }
    return (
      out.join('') ||
      `<tr><td colspan="7" style="padding:12px;text-align:center;" class="muted">Nessun dato nel periodo.</td></tr>`
    );
  };

  const destRowsHtml =
    stats.perDestinatario.length === 0
      ? `<tr><td colspan="5" style="padding:12px;text-align:center;" class="muted">Nessuna spedizione CSM attiva.</td></tr>`
      : stats.perDestinatario
          .map(
            (d) => `
          <tr>
            <td><strong>${escapeHtml(d.destinatario)}</strong></td>
            <td class="align-center">${d.spedizioniCount}</td>
            <td class="align-right">${formatGramsToIt(d.ingressoGrams)} Kg</td>
            <td class="align-right">${formatGramsToIt(d.caliGrams)} Kg (${escapeHtml(d.percCalo)})</td>
            <td class="align-right"><strong>${formatGramsToIt(d.confezionatoGrams)} Kg</strong></td>
          </tr>`
          )
          .join('');

  const zonaRowsHtml =
    stats.perZona.length === 0
      ? `<tr><td colspan="6" style="padding:12px;text-align:center;" class="muted">Nessuna partita CDM attiva.</td></tr>`
      : stats.perZona
          .map(
            (z) => `
          <tr>
            <td><strong>${escapeHtml(z.zona)}</strong>${z.fornitore ? ` <small class="muted">(${escapeHtml(z.fornitore)})</small>` : ''}</td>
            <td class="align-center">${escapeHtml(z.classe || '—')}</td>
            <td class="align-center">${z.partiteCount}</td>
            <td class="align-right">${formatGramsToIt(z.ricevutiGrams)} Kg</td>
            <td class="align-right">${formatGramsToIt(z.caliGrams)} Kg (${escapeHtml(z.percCalo)})</td>
            <td class="align-right"><strong>${formatGramsToIt(z.uscitaGrams)} Kg</strong></td>
          </tr>`
          )
          .join('');

  document.getElementById('statsTablesContainer').innerHTML = `
    <div class="quad-section-card">
      <h3>🦪 Riepilogo Totale per Specie (${stats.perSpecie.length})</h3>
      <div class="table-container">
        <table class="reg-table">
          <thead>
            <tr>
              <th>Specie</th>
              <th>Partite CDM</th>
              <th>Ricevuti CDM</th>
              <th>Cali e Morie CDM</th>
              <th>% Calo CDM</th>
              <th>In Uscita CDM</th>
              <th>Sped. CSM</th>
              <th>Cali CSM (%)</th>
              <th>Confez. e Spedito CSM</th>
            </tr>
          </thead>
          <tbody>${specieRowsHtml}</tbody>
        </table>
      </div>
    </div>

    <div class="config-grid" style="margin-bottom:14px;">
      <div class="quad-section-card" style="margin-bottom:0;">
        <h3>📅 Riepilogo Mensile per Specie</h3>
        <div class="table-container" style="max-height:260px;">
          <table class="reg-table">
            <thead>
              <tr>
                <th>Mese</th>
                <th>Specie</th>
                <th>Ricevuti CDM</th>
                <th>Cali CDM (%)</th>
                <th>Uscita CDM</th>
                <th>Cali CSM (%)</th>
                <th>Spedito CSM</th>
              </tr>
            </thead>
            <tbody>${buildPeriodSpecieRows(stats.mensile)}</tbody>
          </table>
        </div>
      </div>

      <div class="quad-section-card" style="margin-bottom:0;">
        <h3>📆 Riepilogo Annuale per Specie</h3>
        <div class="table-container" style="max-height:260px;">
          <table class="reg-table">
            <thead>
              <tr>
                <th>Anno</th>
                <th>Specie</th>
                <th>Ricevuti CDM</th>
                <th>Cali CDM (%)</th>
                <th>Uscita CDM</th>
                <th>Cali CSM (%)</th>
                <th>Spedito CSM</th>
              </tr>
            </thead>
            <tbody>${buildPeriodSpecieRows(stats.annuale)}</tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="config-grid">
      <div class="quad-section-card" style="margin-bottom:0;">
        <h3>🚚 Riepilogo per Destinatario (CSM)</h3>
        <div class="table-container" style="max-height:260px;">
          <table class="reg-table">
            <thead>
              <tr>
                <th>Destinatario</th>
                <th>Spedizioni</th>
                <th>Ingresso CSM</th>
                <th>Cali (%)</th>
                <th>Confezionato e Spedito</th>
              </tr>
            </thead>
            <tbody>${destRowsHtml}</tbody>
          </table>
        </div>
      </div>

      <div class="quad-section-card" style="margin-bottom:0;">
        <h3>🌊 Riepilogo per Fornitore / Zona di Produzione (CDM)</h3>
        <div class="table-container" style="max-height:260px;">
          <table class="reg-table">
            <thead>
              <tr>
                <th>Zona / Fornitore</th>
                <th>Classe</th>
                <th>Partite</th>
                <th>Ricevuti CDM</th>
                <th>Cali (%)</th>
                <th>Uscita Depurata</th>
              </tr>
            </thead>
            <tbody>${zonaRowsHtml}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderIntegrityReportHtml(report) {
  if (!report) {
    return `<div class="muted" style="margin:0;">Nessun controllo di integrità ancora eseguito in questa sessione. Clicca <strong>"Verifica Integrità Ora"</strong> per avviare la scansione completa.</div>`;
  }
  const dt = report.checkedAt ? new Date(report.checkedAt).toLocaleString('it-IT') : '-';
  const s = report.summary || {};
  const badge = report.ok
    ? `<span class="status-pill ok" style="font-size:12px;">✓ INTEGRITÀ VERIFICATA SENZA ERRORI</span>`
    : `<span class="status-pill danger" style="font-size:12px;">⚠️ RILEVATE ${s.errorsCount || 0} ANOMALIE</span>`;

  const errList = (report.errors || [])
    .map((e) => `<li style="color:#991b1b;font-weight:600;margin-bottom:3px;">❌ ${escapeHtml(e)}</li>`)
    .join('');
  const warnList = (report.warnings || [])
    .map((w) => `<li style="color:#92400e;margin-bottom:3px;">⚠️ ${escapeHtml(w)}</li>`)
    .join('');

  return `
    <div style="background:${report.ok ? '#f0fdf4' : '#fef2f2'};border:1px solid ${report.ok ? '#86efac' : '#fca5a5'};border-radius:8px;padding:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
        <div>${badge}</div>
        <small class="muted" style="margin:0;">Controllo del ${escapeHtml(dt)}</small>
      </div>
      <div style="font-size:12px;color:#334155;">
        Righe CDM analizzate: <strong>${s.cdmRowsCount ?? 0}</strong> &nbsp;•&nbsp;
        Righe CSM analizzate: <strong>${s.csmRowsCount ?? 0}</strong> &nbsp;•&nbsp;
        Eventi Audit verificati: <strong>${s.auditEventsCount ?? 0}</strong> &nbsp;•&nbsp;
        Avvisi: <strong>${s.warningsCount ?? 0}</strong>
      </div>
      ${errList || warnList ? `<ul style="margin:8px 0 0;padding-left:18px;font-size:12px;list-style:none;">${errList}${warnList}</ul>` : ''}
    </div>
  `;
}

async function renderSystemSection() {
  const grid = document.getElementById('systemStatusGrid');
  const repBox = document.getElementById('integrityReportBox');
  const sel = document.getElementById('guidedBackupSelect');
  if (!grid) return;

  try {
    const [stRes, bkRes] = await Promise.all([fetch('/api/system/status'), fetch('/api/backups')]);
    const stOut = await stRes.json();
    const bkOut = await bkRes.json();

    if (stOut.ok && stOut.status) {
      const s = stOut.status;
      const lastBk = s.latestBackup
        ? `${s.latestBackup.fileName} (${new Date(s.latestBackup.modifiedAt).toLocaleString('it-IT')} — ${formatBytesIt(s.latestBackup.sizeBytes)})`
        : 'Nessun backup presente';
      const lastInt = s.lastIntegrityReport
        ? s.lastIntegrityReport.ok
          ? `✓ Regolare (${new Date(s.lastIntegrityReport.checkedAt).toLocaleTimeString('it-IT')})`
          : `⚠️ ${s.lastIntegrityReport.summary?.errorsCount || 0} errori rilevati`
        : 'Non ancora eseguito in questa sessione';

      grid.innerHTML = `
        <div class="sys-stat-item">
          <span>Versione Software &amp; Schema</span>
          <strong>v${escapeHtml(s.appVersion)} • Schema v${escapeHtml(s.schemaVersion)} (Node ${escapeHtml(s.nodeVersion)})</strong>
        </div>
        <div class="sys-stat-item">
          <span>Indirizzo e Porta Attiva</span>
          <strong>http://${escapeHtml(s.host)}:${escapeHtml(s.port || window.location.port || '3456')} (Solo locale)</strong>
        </div>
        <div class="sys-stat-item">
          <span>Spazio Libero su Disco</span>
          <strong>${escapeHtml(formatBytesIt(s.diskFreeBytes))}${s.diskTotalBytes ? ` su ${escapeHtml(formatBytesIt(s.diskTotalBytes))}` : ''}</strong>
        </div>
        <div class="sys-stat-item">
          <span>Percorso Cartella Dati</span>
          <strong style="font-size:12px;">${escapeHtml(s.dataDir)}</strong>
        </div>
        <div class="sys-stat-item">
          <span>Ultimo Backup Locale (${s.backupsCount} disponibili)</span>
          <strong style="font-size:12px;">${escapeHtml(lastBk)}</strong>
        </div>
        <div class="sys-stat-item">
          <span>Ultima Copia Esterna Verificata</span>
          <strong style="font-size:12px;${s.externalBackupWarning ? 'color:#b45309;' : ''}">
            ${
              s.lastExternalBackupAt
                ? escapeHtml(new Date(s.lastExternalBackupAt).toLocaleString('it-IT'))
                : 'Mai eseguita'
            }
            ${s.externalBackupWarning ? `<br><span style="font-weight:500;">⚠️ ${escapeHtml(s.externalBackupWarning)}</span>` : ''}
          </strong>
        </div>
        <div class="sys-stat-item">
          <span>Esito Ultimo Controllo Integrità</span>
          <strong>${escapeHtml(lastInt)}</strong>
        </div>
      `;
      if (repBox) {
        repBox.innerHTML = renderIntegrityReportHtml(s.lastIntegrityReport);
      }
    }

    if (bkOut.ok && sel) {
      const prev = sel.value;
      sel.innerHTML =
        `<option value="">— Seleziona un backup automatico (${bkOut.backups.length} presenti) —</option>` +
        (bkOut.backups || [])
          .map((b) => {
            const dt = new Date(b.modifiedAt).toLocaleString('it-IT');
            return `<option value="${escapeHtml(b.fileName)}">${escapeHtml(b.fileName)} — ${escapeHtml(dt)} (${escapeHtml(formatBytesIt(b.sizeBytes))})</option>`;
          })
          .join('');
      if (prev) sel.value = prev;
    }
  } catch {
    grid.innerHTML = `<div class="muted">Impossibile leggere lo stato del sistema.</div>`;
  }
}

async function requestBackupPreview(payload) {
  const box = document.getElementById('backupPreviewBox');
  if (!box) return;
  const res = await fetch('/api/backups/preview', {
    method: 'POST',
    headers: apiHeaders(),
    body: JSON.stringify(payload),
  });
  const out = await res.json();
  if (!res.ok || !out.ok) {
    showToast(`⚠️ ${out.error || 'Impossibile leggere anteprima backup'}`);
    return;
  }

  pendingGuidedBackup = payload;
  const p = out.preview;
  const dtStr = p.updatedAt ? new Date(p.updatedAt).toLocaleString('it-IT') : 'Data non indicata nel file';
  const rangeStr =
    p.minDate && p.maxDate ? `dal ${formatDateIt(p.minDate)} al ${formatDateIt(p.maxDate)}` : 'Nessuna data';

  box.classList.remove('hidden');
  box.innerHTML = `
    <h3 style="margin:0 0 6px;color:#92400e;">📋 Passo 2 — Anteprima Backup Selezionato: "${escapeHtml(p.sourceName)}"</h3>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(185px,1fr));gap:8px;margin-bottom:10px;font-size:12.5px;">
      <div><strong>Data salvataggio backup:</strong><br/>${escapeHtml(dtStr)}</div>
      <div><strong>Periodo registrazioni:</strong><br/>${escapeHtml(rangeStr)} (Schema v${escapeHtml(p.version)})</div>
      <div><strong>Righe CDM nel backup:</strong><br/><strong>${p.cdmTotal}</strong> totali (${p.cdmActive} attive, ${p.cdmCancelled} annullate)</div>
      <div><strong>Righe CSM nel backup:</strong><br/><strong>${p.csmTotal}</strong> totali (${p.csmActive} attive, ${p.csmCancelled} annullate)</div>
    </div>
    <p class="muted" style="margin:0 0 10px;color:#78350f;">
      ⚠️ Confermando il ripristino, lo stato attuale verrà prima salvato in automatico in <code>data/backup/pre_ripristino_*.json</code> e l'operazione verrà tracciata con hash SHA-256 nel registro di Audit.
    </p>
    ${
      p.affectedPrintedRowsCount > 0
        ? `<div class="field-msg error" style="margin-bottom:8px;">
            🚨 <strong>Attenzione:</strong> questo backup rimuove o modifica <strong>${p.affectedPrintedRowsCount}</strong> righe già stampate sul registro ufficiale. È obbligatoria una motivazione dettagliata di forzatura (almeno 15 caratteri).
           </div>`
        : ''
    }
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;margin-bottom:10px;">
      <div class="field-group">
        <label for="restoreReauthPassword">Credenziale Amministratore / Sblocco *</label>
        <input type="password" id="restoreReauthPassword" autocomplete="off" placeholder="Inserisci password per autorizzare il ripristino..." />
      </div>
      <div class="field-group ${p.affectedPrintedRowsCount > 0 ? '' : 'hidden'}" id="restoreForceMotivoGroup">
        <label for="restoreForceMotivo">Motivo forzatura righe stampate (min. 15 car.) *</label>
        <input type="text" id="restoreForceMotivo" minlength="15" placeholder="Motivazione obbligatoria per modifica/rimozione righe stampate..." />
      </div>
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end;">
      <button type="button" class="btn btn-sm btn-ghost" id="btnCancelGuidedRestore">Annulla</button>
      <button type="button" class="btn btn-sm btn-danger-solid" id="btnConfirmGuidedRestore">
        ✅ Confermo: Ripristina questo Backup (${p.cdmTotal} CDM / ${p.csmTotal} CSM)
      </button>
    </div>
  `;

  document.getElementById('btnCancelGuidedRestore')?.addEventListener('click', () => {
    pendingGuidedBackup = null;
    box.classList.add('hidden');
    box.innerHTML = '';
  });

  document.getElementById('btnConfirmGuidedRestore')?.addEventListener('click', async () => {
    if (!pendingGuidedBackup) return;
    const operatore = ensureOperatoreOrAsk();
    if (!operatore) return;
    const pwd = document.getElementById('restoreReauthPassword')?.value || '';
    const mot = (document.getElementById('restoreForceMotivo')?.value || '').trim();
    if (!pwd) {
      showToast('⚠️ Inserisci la credenziale amministrativa per autorizzare il ripristino.');
      return;
    }
    const restoreRes = await fetch('/api/restore-backup', {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({
        ...pendingGuidedBackup,
        confirmed: true,
        operatore,
        _passwordForzatura: pwd,
        ...(p.affectedPrintedRowsCount > 0 || mot
          ? { _forzaStampata: true, _motivoForzatura: mot }
          : {}),
      }),
    });
    const restoreOut = await restoreRes.json();
    if (restoreRes.status === 409 && restoreOut.code === 'RIPRISTINO_ALTERA_RIGHE_STAMPATE') {
      document.getElementById('restoreForceMotivoGroup')?.classList.remove('hidden');
      showToast(`⚠️ ${restoreOut.error}`);
      return;
    }
    if (!restoreRes.ok || !restoreOut.ok) {
      showToast(`⚠️ ${restoreOut.error || 'Errore durante il ripristino'}`);
      return;
    }
    pendingGuidedBackup = null;
    box.classList.add('hidden');
    box.innerHTML = '';
    appState = {
      ...appState,
      ...restoreOut.state,
      systemAlert: restoreOut.systemAlert,
      readOnlyCorrupt: restoreOut.readOnlyCorrupt,
      quadratura: restoreOut.quadratura,
    };
    refreshDatalists();
    renderAll();
    schedulePreviewUpdate(true);
    showToast(`✓ Backup "${restoreOut.sourceName}" ripristinato (copia preventiva salvata e registrata in Audit)!`);
  });
}

async function openPartitaHistoryModal(initialPartita = '') {
  const modal = document.getElementById('modalPartitaHistory');
  const inp = document.getElementById('historyPartitaInput');
  const body = document.getElementById('partitaHistoryBody');
  modal.classList.remove('hidden');

  const code = String(initialPartita || inp.value || '').trim();
  if (code) {
    inp.value = code;
    await loadAndRenderPartitaHistory(code);
  } else {
    body.innerHTML = `<div class="muted">Inserisci o scegli un numero di partita CDM (es. <strong>001/26</strong>) e clicca "Mostra Storia".</div>`;
    inp.focus();
  }
}

async function loadAndRenderPartitaHistory(partitaCode) {
  const body = document.getElementById('partitaHistoryBody');
  body.innerHTML = `<div class="muted">Ricostruzione cronologia e audit log per la partita <strong>${escapeHtml(partitaCode)}</strong>...</div>`;

  const res = await fetch(`/api/partita-history?partita=${encodeURIComponent(partitaCode)}`);
  const out = await res.json();
  if (!res.ok || !out.ok || !out.history?.found) {
    body.innerHTML = `<div style="color:#991b1b;font-weight:600;">Nessuna registrazione CDM o spedizione CSM trovata per la partita "${escapeHtml(partitaCode)}".</div>`;
    return;
  }

  const h = out.history;
  const g = h.giacenza;
  const giacHtml = g
    ? `<span class="status-pill ${g.giacenzaNegativa ? 'danger' : g.giacenzaGrams === 0 ? 'ok' : 'partial'}">Giacenza residua attuale: ${escapeHtml(g.giacenzaFormatted)} Kg</span>`
    : `<span class="status-pill warn">Nessuna riga CDM attiva</span>`;

  const cdmHtml = (h.cdmRows || [])
    .map((r) => {
      const st = r.stato === 'ANNULLATA' ? `<span class="status-pill danger">ANNULLATA (${escapeHtml(r.annullataMotivo || '')})</span>` : `<span class="status-pill ok">ATTIVA</span>`;
      const rettInfo = r.rettificaPartita ? ` • <em>Rettifica di ${escapeHtml(r.rettificaPartita)}</em>` : '';
      return `<div class="timeline-step ${r.stato === 'ANNULLATA' ? 'storno' : ''}">
        <strong>Ingresso CDM Partita ${escapeHtml(r.partita)}</strong> del ${escapeHtml(formatDateIt(r.data, false))} —
        Specie: <strong>${escapeHtml(r.specie)}</strong> • Ingresso: <strong>${escapeHtml(r.quantitaIngresso)} Kg</strong> •
        Cali: ${escapeHtml(r.caliMorie || '0')} Kg • Uscita netta: <strong>${escapeHtml(r.quantitaUscita)} Kg</strong>
        ${st}${rettInfo}
      </div>`;
    })
    .join('');

  const csmHtml =
    (h.csmShipments || []).length === 0
      ? `<div class="muted" style="margin:6px 0;">Nessuna spedizione CSM collegata a questa partita.</div>`
      : (h.csmShipments || [])
          .map((s) => {
            const st =
              s.stato === 'ANNULLATA'
                ? `<span class="status-pill danger">ANNULLATA (${escapeHtml(s.annullataMotivo || '')})</span>`
                : `<span class="status-pill ok">ATTIVA</span>`;
            return `<div class="timeline-step csm ${s.stato === 'ANNULLATA' ? 'storno' : ''}">
              <strong>Spedizione CSM ${escapeHtml(s.partita)}</strong> del ${escapeHtml(formatDateIt(s.data, false))} —
              Scarico: <strong>${escapeHtml(s.quantitaIngresso)} Kg</strong> • Confezionato: <strong>${escapeHtml(s.pesoConfezionato)} Kg</strong> •
              Destinatario: <strong>${escapeHtml(s.destinatario || '—')}</strong> (DdT ${escapeHtml(s.ddtUscita || '—')}) ${st}
            </div>`;
          })
          .join('');

  const auditHtml =
    (h.timeline || []).length === 0
      ? `<div class="muted">Nessun evento specifico nell'audit log (riga antecedente o importata da archivio storico).</div>`
      : (h.timeline || [])
          .map((ev) => {
            const dt = ev.timestamp ? new Date(ev.timestamp).toLocaleString('it-IT') : '-';
            const mot = ev.motivo ? ` — <em>Motivo: ${escapeHtml(ev.motivo)}</em>` : '';
            return `<div class="audit-item">
              <strong>${escapeHtml(dt)}</strong> • <span class="status-pill info">${escapeHtml(ev.azione)}</span>
              ${ev.registro ? `[${escapeHtml(ev.registro.toUpperCase())}]` : ''}
              ${ev.partita ? `<strong>${escapeHtml(ev.partita)}</strong>` : ''}
              — Operatore: <strong>${escapeHtml(ev.utente || '-')}</strong>${mot}
            </div>`;
          })
          .join('');

  const venditeDiretteList = h.venditeDirette || [];
  const venditeHtml =
    venditeDiretteList.length === 0
      ? `<div class="muted" style="margin:6px 0;">Nessuna vendita diretta (DdT o Fattura) registrata sul CDM per questa partita.</div>`
      : venditeDiretteList
          .map(
            (v) => `<div class="timeline-step">
              <strong>🧾 ${v.tipoDoc === 'FATTURA' ? 'Fattura' : 'DdT'} n° ${escapeHtml(v.numDoc)}</strong> del ${escapeHtml(formatDateIt(v.data, false))} —
              Vendita diretta: <strong>${escapeHtml(v.quantita)} Kg</strong> •
              Destinatario: <strong>${escapeHtml(v.destinatario || '—')}</strong>
            </div>`
          )
          .join('');

  body.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
      <h4 style="margin:0;font-size:14px;">📦 Partita / Lotto CDM ${escapeHtml(h.partita)}</h4>
      <div>${giacHtml}</div>
    </div>
    <h4 style="margin:10px 0 4px;font-size:12.5px;color:#0c2d48;">1. Registrazioni CDM (Ingresso ed eventuali storni/rettifiche)</h4>
    ${cdmHtml}
    <h4 style="margin:12px 0 4px;font-size:12.5px;color:#0369a1;">2. Vendite Dirette da CDM — DdT e Fatture (${venditeDiretteList.length})</h4>
    ${venditeHtml}
    <h4 style="margin:12px 0 4px;font-size:12.5px;color:#0f766e;">3. Passaggi a CSM (CDM → CSM) (${(h.csmShipments || []).length})</h4>
    ${csmHtml}
    <h4 style="margin:12px 0 4px;font-size:12.5px;color:#334155;">4. Cronologia Completa dall'Audit Log (${(h.timeline || []).length} eventi)</h4>
    <div style="border:1px solid #e2e8f0;border-radius:6px;">${auditHtml}</div>
  `;
}

function openVenditeCdmModal(cdmRowId) {
  activeVenditeCdmRowId = cdmRowId;
  renderVenditeCdmModalContent();
  document.getElementById('modalVenditeCdm').classList.remove('hidden');
  setTimeout(() => document.getElementById('saleNumDoc')?.focus(), 40);
}

function closeVenditeCdmModal() {
  activeVenditeCdmRowId = null;
  document.getElementById('modalVenditeCdm').classList.add('hidden');
}

function renderVenditeCdmModalContent({ preserveForm = false } = {}) {
  if (!activeVenditeCdmRowId) return;
  const row = appState.cdmRows.find((r) => r.id === activeVenditeCdmRowId);
  if (!row) return;
  recomputeLocalQuadratura();
  const qInfo = appState.quadratura?.giacenzaByCdmId?.[row.id];

  document.getElementById('venditeCdmTitle').textContent =
    `🧾 Scarichi Vendita Diretta (DdT / Fattura) — Partita / Lotto CDM ${row.partita} (${row.specie || ''})`;

  const dispGrams = qInfo ? qInfo.giacenzaGrams : getRowGramsSafe(row, 'quantitaUscita');
  document.getElementById('venditeCdmKpiBar').innerHTML = `
    <div class="kpi-card">
      <span>Uscita Depurata Lotto</span>
      <strong>${escapeHtml(qInfo ? qInfo.uscitaNettaFormatted : row.quantitaUscita || '0')} Kg</strong>
    </div>
    <div class="kpi-card">
      <span>Vendita Diretta (DdT/Fatt.)</span>
      <strong>${escapeHtml(qInfo ? qInfo.vendutoDirettoFormatted : '0')} Kg</strong>
    </div>
    <div class="kpi-card csm-mode">
      <span>Inviato a CSM (CDM → CSM)</span>
      <strong>${escapeHtml(qInfo ? qInfo.speditoCsmFormatted : '0')} Kg</strong>
    </div>
    <div class="kpi-card">
      <span>Giacenza Residua Disponibile</span>
      <strong>${escapeHtml(formatGramsToIt(dispGrams))} Kg</strong>
    </div>
  `;

  if (!preserveForm) {
    document.getElementById('saleData').value = row.data || getLocalTodayYmd();
    document.getElementById('saleQuantita').value = dispGrams > 0 ? formatGramsToIt(dispGrams) : '';
    document.getElementById('saleNumDoc').value = '';
    document.getElementById('saleDestinatario').value = '';
    document.getElementById('saleErrorMsg').classList.add('hidden');
  }

  const sales = Array.isArray(row.venditeDirette) ? row.venditeDirette : [];
  const linkedCsm = (appState.csmRows || []).filter(
    (s) =>
      s.stato !== 'ANNULLATA' &&
      String(s.partitaCdm || '').trim().toLowerCase() === String(row.partita || '').trim().toLowerCase()
  );

  const itemsHtml = [];
  for (const s of sales) {
    const labelDoc = s.tipoDoc === 'FATTURA' ? `Fattura (FT) n° ${s.numDoc}` : `DdT n° ${s.numDoc}`;
    itemsHtml.push(`
      <div class="audit-item" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <div>
          <strong>🧾 ${escapeHtml(labelDoc)}</strong> del ${escapeHtml(formatDateIt(s.data, false))} —
          <strong>${escapeHtml(s.quantita)} Kg</strong> •
          Cliente / Destinatario: <strong>${escapeHtml(s.destinatario || '—')}</strong>
        </div>
        <button type="button" class="btn btn-sm btn-ghost" data-del-cdm-sale="${escapeHtml(s.id)}" title="Rimuovi questo scarico">🗑️ Rimuovi</button>
      </div>
    `);
  }
  for (const c of linkedCsm) {
    itemsHtml.push(`
      <div class="audit-item" style="background:#f0fdfa;">
        <strong>➡️ Passaggio a CSM (${escapeHtml(c.partita)})</strong> del ${escapeHtml(formatDateIt(c.data, false))} —
        <strong>${escapeHtml(c.quantitaIngresso)} Kg</strong>
        ${c.destinatario ? ` • Destinatario CSM: <strong>${escapeHtml(c.destinatario)}</strong>` : ''}
      </div>
    `);
  }

  const listWrap = document.getElementById('venditeCdmListWrap');
  listWrap.innerHTML =
    itemsHtml.length > 0
      ? itemsHtml.join('')
      : `<div class="muted" style="padding:8px;">Nessuno scarico registrato finora su questa riga CDM. Compila il modulo qui sopra per registrare un DdT o una Fattura.</div>`;

  listWrap.querySelectorAll('[data-del-cdm-sale]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const saleId = btn.dataset.delCdmSale;
      const doRemove = async (forcedInfo = null) => {
        const freshRow = (appState?.cdmRows || []).find((r) => r.id === row.id) || row;
        const unlockInfo = forcedInfo || unlockedPrintedRows.get(freshRow.id) || null;
        const operatore = ensureOperatoreOrAsk();
        if (!operatore) return;
        const res = await fetch(`/api/rows/cdm/${encodeURIComponent(freshRow.id)}/vendite/${encodeURIComponent(saleId)}`, {
          method: 'DELETE',
          headers: apiRowHeaders(freshRow),
          body: JSON.stringify({
            operatore,
            expectedVersion: freshRow.rowVersion || 1,
            ...(unlockInfo?.password
              ? {
                  _passwordForzatura: unlockInfo.password,
                  _motivoForzaturaStampata: unlockInfo.motivo,
                }
              : {}),
          }),
        });
        const out = await res.json();
        if (res.status === 409 && out.code === 'RIGA_STAMPATA_UFFICIALE') {
          openForzaturaClamModal('cdm', freshRow, async (verifiedInfo) => {
            await doRemove(verifiedInfo);
          });
          return;
        }
        if (isVersionConflictResponse(res, out)) {
          showToast(`⚠️ ${out.error || 'Partita aggiornata da un altro operatore: elenco ricaricato.'}`);
          await reloadFullState();
          renderVenditeCdmModalContent({ preserveForm: true });
          return;
        }
        if (!res.ok || !out.ok) {
          showToast(`⚠️ ${out.error || 'Impossibile rimuovere lo scarico'}`);
          return;
        }
        applyLocalRowUpsert('cdm', out.row, out.rowIndex);
        recomputeLocalQuadratura();
        renderAll();
        renderVenditeCdmModalContent();
        schedulePreviewUpdate(true);
        showToast('🗑️ Scarico vendita diretta rimosso e giacenza aggiornata.');
      };
      await doRemove();
    });
  });
}

async function openAuditModal() {
  const modal = document.getElementById('modalAudit');
  const wrap = document.getElementById('auditListWrap');
  modal.classList.remove('hidden');
  wrap.innerHTML = `<div style="padding:16px;" class="muted">Caricamento eventi audit...</div>`;

  const res = await fetch('/api/audit?limit=150');
  const out = await res.json();
  if (!out.ok || !out.events?.length) {
    wrap.innerHTML = `<div style="padding:16px;" class="muted">Nessun evento registrato nell'audit log.</div>`;
    return;
  }

  wrap.innerHTML = out.events
    .map((ev) => {
      const dt = ev.timestamp ? new Date(ev.timestamp).toLocaleString('it-IT') : '-';
      const reg = ev.registro ? `[${ev.registro.toUpperCase()}] ` : '';
      const part = ev.partita ? `Partita ${ev.partita} — ` : '';
      const mot = ev.motivo ? `<div style="color:#92400e;margin-top:2px;">Motivo: ${escapeHtml(ev.motivo)}</div>` : '';
      return `
        <div class="audit-item">
          <div><strong>${escapeHtml(ev.azione)}</strong> • ${escapeHtml(reg)}${escapeHtml(part)}Operatore: <strong>${escapeHtml(ev.utente)}</strong> <span class="muted">(${escapeHtml(dt)})</span></div>
          ${mot}
        </div>
      `;
    })
    .join('');
}

async function submitNewRowRequest(type, payload) {
  const res = await fetch(`/api/rows/${type}`, {
    method: 'POST',
    headers: apiHeaders(),
    body: JSON.stringify(payload),
  });
  const out = await res.json();

  if (res.status === 409 && out.code === 'VOLUME_PIENO') {
    showToast(`⚠️ ${out.error}`);
    openRolloverVolumeModal();
    return false;
  }

  if (res.status === 409 && out.code === 'REGISTRO_GIA_STAMPATO') {
    openConfirmPrintedLottoModal(out.error, async () => {
      await submitNewRowRequest(type, {
        ...payload,
        _confermaAccodaStampato: true,
      });
    });
    return false;
  }

  if (res.status === 409 && out.code === 'GIACENZA_SUPERATA') {
    openForzaGiacenzaModal(out.error, async ({ operatore, motivo, password }) => {
      await submitNewRowRequest(type, {
        ...payload,
        operatore,
        _forzaGiacenza: true,
        _motivoForzatura: motivo,
        _passwordForzatura: password,
      });
    });
    return false;
  }

  if (!res.ok || !out.ok) {
    showToast(`⚠️ ${out.error || 'Controlla i campi evidenziati'}`);
    return false;
  }

  pendingReplacementContext = null;
  applyLocalRowUpsert(type, out.row, out.rowIndex);
  if (out.volumesSummary) appState.volumesSummary = out.volumesSummary;
  recomputeLocalQuadratura();

  refreshDatalists();
  renderAll();
  schedulePreviewUpdate(true);

  if (out.queuedToExistingLotto) {
    if (out.row?.fuoriSequenza) {
      showToast(
        `⚠️ Riga "${out.row.partita}" accodata dopo l'ultima riga già stampata del volume (fuori sequenza logica) per preservare gli slot fisici!`
      );
    } else {
      showToast(`✓ Riga aggiunta e accodata al Lotto / Partita ${out.row.partita} (${type.toUpperCase()})!`);
    }
  } else {
    const warnMsgs = Object.values(out.warnings || {});
    if (warnMsgs.length > 0) {
      showToast(`✓ Riga salvata (${warnMsgs[0]})`);
    } else {
      showToast(`✓ Riga aggiunta al Registro ${type.toUpperCase()}`);
    }
  }
  return true;
}

function openRolloverVolumeModal() {
  const type = getActiveRegisterType();
  const vols = (appState.volumesSummary || []).filter((v) => v.tipo === type);
  const openV = vols.find((v) => v.stato === 'aperto') || vols[vols.length - 1];
  const cfgReg = appState.config?.registri?.[type] || {};

  document.getElementById('rolloverModalTitle').textContent =
    `📕 Chiusura Volume e Apertura Nuovo Volume — Registro ${type.toUpperCase()}`;
  document.getElementById('rolloverModalDesc').textContent = openV
    ? `Stai chiudendo "${openV.etichetta}" (${openV.usedRows} righe registrate). Una volta chiuso, il volume resterà di sola lettura ma sempre consultabile e stampabile in PDF.`
    : `Apertura di un nuovo volume per il Registro ${type.toUpperCase()}.`;

  const modeSel = document.getElementById('rolloverModeSelect');
  const pagesInp = document.getElementById('rolloverPagesCount');
  modeSel.value = cfgReg.numerazioneNuovoVolume || 'riparti_da_1';
  pagesInp.value = cfgReg.paginePerVolume || 100;
  document.getElementById('rolloverNoteInput').value = '';

  const updatePreview = () => {
    const pages = Math.max(1, Number(pagesInp.value) || 100);
    const nextNum = openV ? openV.numero + 1 : 1;
    const pStart = modeSel.value === 'continua' && openV ? openV.paginaFinale + 1 : 1;
    const pEnd = pStart + pages - 1;
    document.getElementById('rolloverPreviewBadge').innerHTML =
      `📗 Nuovo volume che verrà aperto: <strong>Registro ${type.toUpperCase()} n° ${nextNum}, Da Pag. ${pStart} a Pag. ${pEnd}</strong> (${pages} pagine • ${pages * 31} righe max)`;
  };
  modeSel.onchange = updatePreview;
  pagesInp.oninput = updatePreview;
  updatePreview();

  document.getElementById('modalRolloverVolume').classList.remove('hidden');
}

async function saveFullConfigFromUi() {
  const fb = document.getElementById('cfgValidationFeedback');
  fb?.classList.add('hidden');
  const abilitaLan = document.getElementById('cfgReteAbilitaLan').checked;
  const payload = {
    azienda: {
      ragioneSociale: document.getElementById('cfgRagioneSociale').value.trim(),
      sottotitolo: document.getElementById('cfgSottotitolo').value.trim(),
      sedi: collectSediFromDom(),
    },
    veterinario: {
      qualifica: document.getElementById('cfgVetQualifica').value.trim(),
      ente: document.getElementById('cfgVetEnte').value.trim(),
      nome: document.getElementById('cfgVetNome').value.trim(),
    },
    registri: {
      cdm: {
        numeroRegistro: Number(document.getElementById('cfgCdmNumReg').value),
        annoApertura: Number(document.getElementById('cfgCdmAnno').value),
        paginePerVolume: Number(document.getElementById('cfgCdmPagine').value),
        numerazioneNuovoVolume: document.getElementById('cfgCdmModoPagine').value,
      },
      csm: {
        numeroRegistro: Number(document.getElementById('cfgCsmNumReg').value),
        annoApertura: Number(document.getElementById('cfgCsmAnno').value),
        paginePerVolume: Number(document.getElementById('cfgCsmPagine').value),
        numerazioneNuovoVolume: document.getElementById('cfgCsmModoPagine').value,
      },
    },
    rete: {
      ...(appState.config?.rete || {}),
      abilitaLan,
      richiediAutenticazione: abilitaLan ? true : document.getElementById('cfgReteAuth').checked,
      lanBindHost: document.getElementById('cfgReteBindHost').value.trim() || '0.0.0.0',
      portaPreferita: Number(document.getElementById('cfgRetePorta').value) || 3456,
      sessioneDurataOre: Number(document.getElementById('cfgReteOreSessione').value) || 12,
      https: {
        ...(appState.config?.rete?.https || {}),
        abilitato: Boolean(document.getElementById('cfgHttpsAbilitato')?.checked),
        certPath: (document.getElementById('cfgHttpsCertPath')?.value || '').trim(),
        keyPath: (document.getElementById('cfgHttpsKeyPath')?.value || '').trim(),
      },
    },
  };

  const res = await fetch('/api/config', {
    method: 'PUT',
    headers: apiHeaders(),
    body: JSON.stringify(payload),
  });
  const out = await res.json();
  if (!res.ok || !out.ok) {
    const details = out.errors ? Object.values(out.errors).join(' ') : '';
    const msg = [out.error, details].filter(Boolean).join(' — ');
    if (fb) {
      fb.textContent = `⚠️ ${msg}`;
      fb.classList.remove('hidden');
    }
    showToast(`⚠️ ${msg}`);
    return;
  }

  appState.config = out.config;
  if (out.volumesSummary) appState.volumesSummary = out.volumesSummary;
  syncHeaderBrandAndUser();
  renderConfigSection();
  schedulePreviewUpdate(true);
  showToast('✓ Impostazioni salvate in data/config.json e registrate nell’Audit Log!');
}

function bindGlobalEvents() {
  const opInput = document.getElementById('operatoreInput');
  opInput?.addEventListener('change', () => {
    const v = opInput.value.trim();
    if (v) localStorage.setItem('clam_operatore', v);
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prevType = getActiveRegisterType();
      activeTab = btn.dataset.tab;
      renderAll();
      if (getActiveRegisterType() !== prevType) schedulePreviewUpdate(true);
    });
  });

  document.getElementById('btnTogglePreview').addEventListener('click', () => {
    previewOpen = !previewOpen;
    document.getElementById('workspaceGrid').classList.toggle('preview-closed', !previewOpen);
    if (previewOpen) schedulePreviewUpdate(true);
  });
  document.getElementById('btnClosePreview').addEventListener('click', () => {
    previewOpen = false;
    document.getElementById('workspaceGrid').classList.add('preview-closed');
  });
  document.getElementById('btnRefreshPreview').addEventListener('click', () => schedulePreviewUpdate(true));

  document.getElementById('quickProfileSelect').addEventListener('change', (e) => {
    const t = getActiveRegisterType();
    localStorage.setItem(`clam_local_printer_${t}`, e.target.value);
    if (activeTab === 'config') renderConfigSection();
    schedulePreviewUpdate(true);
    showToast(
      e.target.value
        ? '✓ Profilo stampante impostato per questa postazione'
        : 'Profilo stampante riportato alle impostazioni predefinite'
    );
  });

  document.getElementById('quickLayoutSelect').addEventListener('change', (e) => {
    const t = getActiveRegisterType();
    appState.settings[t].layoutMode = e.target.value;
    persistSettingsOnly();
    if (activeTab === 'config') renderConfigSection();
    schedulePreviewUpdate(true);
  });

  document.getElementById('quickCoverToggle').addEventListener('change', (e) => {
    const t = getActiveRegisterType();
    appState.settings[t].includeCover = e.target.checked;
    persistSettingsOnly();
    if (activeTab === 'config') renderConfigSection();
    schedulePreviewUpdate(true);
  });

  // Download PDF con verifica preventiva di celle troncate con "…" (2.6)
  document.getElementById('btnDownloadPdf').addEventListener('click', async () => {
    if (activeTab === 'quadratura') {
      const params = buildQuadQueryParams();
      window.location.href = `/api/pdf/quadratura?${params.toString()}`;
      showToast('Download Report Quadratura PDF avviato!');
      return;
    }
    if (activeTab === 'stats') {
      const params = buildStatsQueryParams();
      window.location.href = `/api/pdf/stats?${params.toString()}`;
      showToast('Download Report Riepiloghi e Statistiche PDF avviato!');
      return;
    }
    const t = getActiveRegisterType();
    const warns = await refreshPdfTruncationWarnings(t);
    if (warns.length > 0) {
      const proceed = confirm(
        `Attenzione prima della stampa:\n${warns.length} cella/e superano la larghezza disponibile anche su 2 righe a 7 pt e verranno troncate con "…":\n\n` +
          warns.slice(0, 5).map((w) => `- Partita ${w.partita} (${w.colonna}): "${w.stampato}"`).join('\n') +
          `\n\nVuoi scaricare comunque il PDF?`
      );
      if (!proceed) return;
    }
    window.location.href = buildPdfQueryUrl(t, true);
    showToast(`Generazione e download PDF Registro ${t.toUpperCase()} avviato!`);
  });

  // Stampa su Registro Ufficiale (2.1 + Blocco modifiche post-stampa)
  document.getElementById('btnIncrementalPrint').addEventListener('click', openIncrementalPrintModal);
  document.getElementById('btnCloseIncPrint').addEventListener('click', () => {
    document.getElementById('modalIncrementalPrint').classList.add('hidden');
  });
  document.getElementById('incProfileSelect').addEventListener('change', refreshIncrementalPrintModalView);
  document.getElementById('incLayoutModeSelect')?.addEventListener('change', refreshIncrementalPrintModalView);

  document.getElementById('btnDownloadIncrementalPdf').addEventListener('click', () => {
    if (!currentIncPlan || !currentIncPlan.targetRowIds.length) return;
    const t = getActiveRegisterType();
    const profId = document.getElementById('incProfileSelect').value;
    const layoutMode = document.getElementById('incLayoutModeSelect')?.value || 'solo_dati_a3';
    const onlyUnprintedParam = layoutMode === 'solo_dati_a3' ? '&onlyUnprinted=true' : '';
    const url = `/api/pdf/${t}?layoutMode=${encodeURIComponent(layoutMode)}&includeCover=false${onlyUnprintedParam}&profileId=${encodeURIComponent(profId)}&download=1`;
    window.open(url, '_blank');
    showToast('PDF Registro Ufficiale generato! Dopo la stampa clicca "Conferma Stampa su Registro Ufficiale".');
  });

  document.getElementById('btnConfirmPrintedOk').addEventListener('click', async () => {
    if (!currentIncPlan || !currentIncPlan.targetRowIds.length) return;
    const operatore = ensureOperatoreOrAsk();
    if (!operatore) return;
    const t = getActiveRegisterType();
    const res = await fetch(`/api/print/confirm/${t}`, {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({ operatore, rowIds: currentIncPlan.targetRowIds }),
    });
    const out = await res.json();
    if (res.ok && out.ok) {
      currentIncPlan.targetRowIds.forEach((rid) => unlockedPrintedRows.delete(rid));
      applyLocalPrintConfirm(t, out.markedRows);
      document.getElementById('modalIncrementalPrint').classList.add('hidden');
      renderAll();
      showToast(`✓ ${out.markedCount} righe confermate come STAMPATE SU REGISTRO UFFICIALE (modifiche bloccate)!`);
    } else {
      alert(out.error || 'Errore nella conferma stampa.');
    }
  });

  // Submit Nuova Registrazione (o Riga Sostitutiva)
  document.getElementById('quickEntryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const type = getActiveRegisterType();
    const formEl = e.target;
    const clientCheck = renderEntryFieldFeedback(type, formEl, true);
    if (!clientCheck.ok) {
      showToast('⚠️ Correggi i campi evidenziati in rosso prima di aggiungere la riga.');
      return;
    }

    const operatore = ensureOperatoreOrAsk();
    if (!operatore) {
      showToast('⚠️ Inserisci il nome Operatore in alto a destra per registrare la riga.');
      document.getElementById('operatoreInput')?.focus();
      return;
    }

    const formCandidate = readFormCandidate(formEl);
    const payload = {
      ...formCandidate,
      operatore,
      _autoPartita: !entryPartitaManuallyEdited,
      _confirmedAmbiguous: { ...entryConfirmedAmbiguous },
    };
    if (pendingReplacementContext && pendingReplacementContext.type === type) {
      payload._insertAtIndex = pendingReplacementContext.insertAtIndex;
      payload._keepExactPosition =
        String(formCandidate.partita || '').trim().toLowerCase() ===
        String(pendingReplacementContext.originalPartita || '').trim().toLowerCase();
      if (
        Array.isArray(pendingReplacementContext.preservedVenditeDirette) &&
        !String(formCandidate._venditaNumDoc || '').trim()
      ) {
        payload.venditeDirette = pendingReplacementContext.preservedVenditeDirette;
      }
    }
    await submitNewRowRequest(type, payload);
  });

  document.getElementById('btnResetEntry').addEventListener('click', () => {
    renderEntryForm(getActiveRegisterType());
  });

  // Modifiche inline tabella
  document.getElementById('registerTbody').addEventListener('input', (e) => {
    const inp = e.target;
    if (!inp.classList.contains('cell-input') || inp.readOnly || inp.disabled) return;
    const type = getActiveRegisterType();
    const rows = getRowsFor(type);
    const rowId = inp.dataset.rowId;
    const row = rows.find((r) => r.id === rowId);
    if (!row || row.stato === 'ANNULLATA') return;
    if (row.stampata && !unlockedPrintedRows.has(rowId)) return;

    const key = inp.dataset.key;
    row[key] = inp.value;
    let draftMap = pendingRowDraftEdits.get(rowId);
    if (!draftMap) {
      draftMap = {};
      pendingRowDraftEdits.set(rowId, draftMap);
    }
    draftMap[key] = inp.value;

    if (key === 'quantitaIngresso' || key === 'caliMorie') {
      const qInRes = parseKgToGrams(row.quantitaIngresso, { allowEmpty: false, allowZero: false });
      const caliRes = parseKgToGrams(row.caliMorie, { allowEmpty: true, allowZero: true });
      const outKey = type === 'cdm' ? 'quantitaUscita' : 'pesoConfezionato';
      const outGKey = `${outKey}Grams`;
      if (qInRes.ok && caliRes.ok && caliRes.grams <= qInRes.grams) {
        const netG = computeNetGrams(qInRes.grams, caliRes.grams);
        row.quantitaIngressoGrams = qInRes.grams;
        row.caliMorieGrams = caliRes.grams;
        row[outGKey] = netG;
        row[outKey] = formatGramsToIt(netG);
        const outInput = document.querySelector(`.cell-input[data-row-id="${rowId}"][data-key="${outKey}"]`);
        if (outInput) outInput.value = row[outKey];
      }
    }

    const localVal = validateAndNormalizeRow(type, row, rows, {
      excludeRowId: rowId,
      consentiDateFuture: Boolean(appState.settings?.general?.consentiDateFuture),
      sogliaPlausibilitaKg: appState.config?.validazione?.sogliaPlausibilitaKg ?? DEFAULT_PLAUSIBILITY_MAX_KG,
    });
    inp.classList.toggle('input-invalid', Boolean(localVal.errors[key]));
    inp.title = localVal.errors[key] || localVal.warnings[key] || '';

    renderKpis(type);
    setSaveStatus('Verifica e salvataggio...', '#fde047');

    clearTimeout(rowEditTimers.get(rowId));
    rowEditTimers.set(
      rowId,
      setTimeout(async () => {
        const operatore = ensureOperatoreOrAsk();
        if (!operatore) {
          setSaveStatus('Operatore richiesto', '#fca5a5');
          return;
        }
        const sendUpdate = async (extra = {}) => {
          const unlockInfo = unlockedPrintedRows.get(rowId);
          const currentVer = row.rowVersion || 1;
          const res = await fetch(`/api/rows/${type}/${rowId}`, {
            method: 'PUT',
            headers: apiRowHeaders(row),
            body: JSON.stringify({
              ...pickEditableRowFields(type, row),
              operatore,
              expectedVersion: currentVer,
              ...(unlockInfo?.password
                ? {
                    _passwordForzatura: unlockInfo.password,
                    _motivoForzaturaStampata: unlockInfo.motivo,
                  }
                : {}),
              ...extra,
            }),
          });
          const out = await res.json();
          if (res.status === 409 && out.code === 'RIGA_STAMPATA_UFFICIALE') {
            unlockedPrintedRows.delete(rowId);
            setSaveStatus('⚠ Autorizzazione Forzatura richiesta', '#fca5a5');
            openForzaturaClamModal(type, row, async (verifiedInfo) => {
              await sendUpdate({
                _passwordForzatura: verifiedInfo.password,
                _motivoForzaturaStampata: verifiedInfo.motivo,
              });
            });
            return;
          }
          if (isVersionConflictResponse(res, out)) {
            const savedDraft = { ...(pendingRowDraftEdits.get(rowId) || { [key]: inp.value }) };
            setSaveStatus('⚠ Conflitto versione: stato aggiornato, testo conservato', '#fca5a5');
            showToast(
              `⚠️ ${out.error || 'Conflitto di versione'}: stato ricaricato dal server. Il testo che stavi digitando è stato conservato nella cella per verifica.`
            );
            await reloadFullState();
            let lastRestoredInput = null;
            for (const [dKey, dVal] of Object.entries(savedDraft)) {
              const restoredInp = Array.from(
                document.querySelectorAll('.cell-input')
              ).find((el) => el.dataset.rowId === rowId && el.dataset.key === dKey);
              if (restoredInp && !restoredInp.readOnly && !restoredInp.disabled) {
                restoredInp.value = dVal;
                restoredInp.classList.add('input-invalid');
                restoredInp.title =
                  'Testo digitato conservato dopo conflitto di versione: verifica i valori aggiornati e modifica per risalvare.';
                lastRestoredInput = restoredInp;
              }
            }
            if (lastRestoredInput) lastRestoredInput.focus();
            return;
          }
          if (res.status === 409 && out.code === 'GIACENZA_SUPERATA') {
            setSaveStatus('⚠ Conferma giacenza richiesta', '#fca5a5');
            openForzaGiacenzaModal(out.error, async ({ operatore: opF, motivo, password }) => {
              await sendUpdate({
                operatore: opF,
                _forzaGiacenza: true,
                _motivoForzatura: motivo,
                _passwordForzatura: password,
              });
            });
            return;
          }
          if (res.status === 422 && out.ambiguous?.quantitaIngresso?.candidates?.length && !extra._confirmedAmbiguous) {
            const cand = out.ambiguous.quantitaIngresso.candidates[0];
            if (confirm(`${out.ambiguous.quantitaIngresso.error}\n\nConfermi il salvataggio di ${cand.formatted} Kg?`)) {
              await sendUpdate({
                ...extra,
                _confirmedAmbiguous: { quantitaIngresso: cand.grams },
              });
              return;
            }
          }
          if (!res.ok || !out.ok) {
            setSaveStatus('⚠ Errore validazione riga', '#fca5a5');
            showToast(`⚠️ ${out.error || Object.values(out.errors || {})[0] || 'Modifica non valida'}`);
            return;
          }
          pendingRowDraftEdits.delete(rowId);
          Object.assign(row, out.row);
          recomputeLocalQuadratura();
          setSaveStatus('✓ Salvato e tracciato', '#86efac');
          renderKpis(type);
          schedulePreviewUpdate(false);
        };
        await sendUpdate();
      }, 420)
    );
  });

  // Azioni riga (Storna, Ristampa, Trasferisci a CSM, Scarico aggiuntivo)
  document.getElementById('registerTbody').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;
    const type = getActiveRegisterType();
    const rows = getRowsFor(type);
    const row = rows.find((r) => r.id === id);
    if (!row) return;

    if (action === 'history') {
      await openPartitaHistoryModal(btn.dataset.partita || row.partita);
    } else if (action === 'forzatura') {
      openForzaturaClamModal(type, row);
    } else if (action === 'relock') {
      unlockedPrintedRows.delete(row.id);
      renderRegisterTable(type);
      showToast(`🔒 Riga "${row.partita}" nuovamente protetta da modifiche.`);
    } else if (action === 'delete') {
      await executeDeleteOrReplaceRow(type, row, { isReplace: false });
    } else if (action === 'replace') {
      await executeDeleteOrReplaceRow(type, row, { isReplace: true });
    } else if (action === 'mark-row-printed') {
      const operatore = ensureOperatoreOrAsk();
      if (!operatore) return;
      if (
        !confirm(
          `Confermi che la riga "${row.partita}" (${row.specie || ''}) è stata stampata sul Registro Ufficiale ${type.toUpperCase()}?\nDa questo momento non potrà più essere modificata o eliminata senza Forzatura.`
        )
      ) {
        return;
      }
      const res = await fetch(`/api/print/confirm/${type}`, {
        method: 'POST',
        headers: apiHeaders(),
        body: JSON.stringify({ operatore, rowIds: [row.id] }),
      });
      const out = await res.json();
      if (res.ok && out.ok) {
        unlockedPrintedRows.delete(row.id);
        applyLocalPrintConfirm(type, out.markedRows);
        renderAll();
        showToast(`🔒 Riga "${row.partita}" marcata come stampata su Registro Ufficiale!`);
      } else {
        showToast(`⚠️ ${out.error || 'Impossibile confermare la stampa'}`);
      }
    } else if (action === 'annulla') {
      openStornoModal(type, row);
    } else if (action === 'reprint') {
      const operatore = ensureOperatoreOrAsk();
      if (!operatore) return;
      const motivo = prompt(
        `Ristampa su modulo prestampato A3 della riga "${row.partita}".\nInserisci il motivo della ristampa (verrà registrato nell'Audit):`,
        'Ristampa su modulo prestampato'
      );
      if (motivo === null) return;
      const res = await fetch(`/api/print/reprint/${type}`, {
        method: 'POST',
        headers: apiRowHeaders(row),
        body: JSON.stringify({
          operatore,
          rowIds: [row.id],
          expectedVersion: row.rowVersion || 1,
          motivo: motivo.trim() || 'Ristampa riga',
        }),
      });
      const out = await res.json();
      if (isVersionConflictResponse(res, out)) {
        showToast(`⚠️ ${out.error || 'La riga è stata aggiornata: stato ricaricato. Riprova la ristampa.'}`);
        await reloadFullState();
        return;
      }
      if (res.ok && out.ok) {
        window.open(out.pdfUrl, '_blank');
        showToast(`✓ Ristampa riga ${row.partita} registrata nell'audit e avviata!`);
      } else {
        showToast(`⚠️ ${out.error || 'Errore ristampa'}`);
      }
    } else if (action === 'split-shipment' && type === 'csm') {
      const formEl = document.getElementById('quickEntryForm');
      const nextP = suggestNextPartitaForYear('csm', appState.csmRows, row.data || getLocalTodayYmd());
      formEl.querySelector('[name="partita"]').value = nextP;
      formEl.querySelector('[name="data"]').value = row.data || getLocalTodayYmd();
      formEl.querySelector('[name="partitaCdm"]').value = row.partitaCdm || '-';
      formEl.querySelector('[name="specie"]').value = row.specie || '';
      formEl.querySelector('[name="ddrIngressoSigla"]').value = row.ddrIngressoSigla || '';
      formEl.querySelector('[name="ddrIngressoNum"]').value = row.ddrIngressoNum || '';
      formEl.querySelector('[name="note"]').value = `Scarico aggiuntivo da ${row.partitaCdm && row.partitaCdm !== '-' ? 'CDM ' + row.partitaCdm : row.partita}`;
      const qi = formEl.querySelector('[name="quantitaIngresso"]');
      qi.value = '';
      qi.focus();
      showToast(`Modulo CSM precompilato con progressivo ${nextP}: inserisci il peso.`);
    } else if (action === 'vendite-cdm' && type === 'cdm') {
      openVenditeCdmModal(row.id);
    } else if (action === 'to-csm' && type === 'cdm') {
      const operatore = ensureOperatoreOrAsk();
      if (!operatore) return;

      recomputeLocalQuadratura();
      const qInfo = appState.quadratura?.giacenzaByCdmId?.[row.id];
      const dispG = qInfo ? qInfo.giacenzaGrams : getRowGramsSafe(row, 'quantitaUscita');
      const defaultQty = dispG > 0 ? formatGramsToIt(dispG) : row.quantitaUscita || '';
      const chosenQty = prompt(
        `Passaggio unidirezionale CDM → CSM per la Partita / Lotto "${row.partita}" (${row.specie || ''}).\n` +
          `Giacenza residua disponibile: ${formatGramsToIt(dispG)} Kg.\n` +
          `Inserisci i Kg da trasferire al Registro CSM:`,
        defaultQty
      );
      if (chosenQty === null || !chosenQty.trim()) return;

      const doTransfer = async (extra = {}) => {
        const freshRow = (appState?.cdmRows || []).find((r) => r.id === id) || row;
        const res = await fetch(`/api/transfer-to-csm/${id}`, {
          method: 'POST',
          headers: apiRowHeaders(freshRow),
          body: JSON.stringify({
            operatore,
            quantitaIngresso: chosenQty.trim(),
            expectedVersion: freshRow.rowVersion || 1,
            ...extra,
          }),
        });
        const out = await res.json();
        if (isVersionConflictResponse(res, out)) {
          showToast(
            `⚠️ ${out.error || 'Conflitto di versione sulla partita CDM'} — Stato ricaricato (quantità inserita: ${chosenQty.trim()} Kg). Riprova il trasferimento.`
          );
          await reloadFullState();
          return;
        }
        if (res.status === 409 && out.code === 'GIACENZA_SUPERATA') {
          openForzaGiacenzaModal(out.error, async ({ operatore: opF, motivo, password }) => {
            await doTransfer({
              operatore: opF,
              _forzaGiacenza: true,
              _motivoForzatura: motivo,
              _passwordForzatura: password,
            });
          });
          return;
        }
        if (res.status === 422 && out.ambiguous?.quantitaIngresso?.candidates?.length && !extra._confirmedAmbiguous) {
          const cand = out.ambiguous.quantitaIngresso.candidates[0];
          if (confirm(`${out.ambiguous.quantitaIngresso.error}\n\nConfermi il trasferimento di ${cand.formatted} Kg?`)) {
            await doTransfer({
              ...extra,
              _confirmedAmbiguous: { quantitaIngresso: cand.grams },
            });
            return;
          }
        }
        if (!res.ok || !out.ok) {
          showToast(`⚠️ ${out.error || 'Impossibile trasferire la partita'}`);
          return;
        }
        if (out.cdmRow) applyLocalRowUpsert('cdm', out.cdmRow, out.cdmRowIndex);
        if (out.csmRow) applyLocalRowUpsert('csm', out.csmRow, out.csmRowIndex);
        if (out.volumesSummary) appState.volumesSummary = out.volumesSummary;
        recomputeLocalQuadratura();
        refreshDatalists();
        renderAll();
        schedulePreviewUpdate(true);
        showToast(`✓ Quota di ${chosenQty.trim()} Kg della Partita ${row.partita} trasferita al CSM (${out.csmRow.partita})!`);
      };
      await doTransfer();
    }
  });

  // Storno submit
  document.getElementById('btnCancelStorno').addEventListener('click', closeStornoModal);
  document.getElementById('formStorno').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingStorno) return;
    const operatore = document.getElementById('stornoOperatore').value.trim();
    const motivo = document.getElementById('stornoMotivo').value.trim();
    const creaRettifica = document.getElementById('stornoCreaRettifica').checked;
    const errEl = document.getElementById('stornoErrorMsg');

    if (!operatore || motivo.length < 3) {
      errEl.textContent = 'Inserisci nome operatore e motivo (minimo 3 caratteri).';
      errEl.classList.remove('hidden');
      return;
    }
    localStorage.setItem('clam_operatore', operatore);
    document.getElementById('operatoreInput').value = operatore;

    const { type, row } = pendingStorno;
    const res = await fetch(`/api/rows/${type}/${row.id}/annulla`, {
      method: 'POST',
      headers: apiRowHeaders(row),
      body: JSON.stringify({
        operatore,
        motivo,
        creaRettifica,
        expectedVersion: row.rowVersion || 1,
      }),
    });
    const out = await res.json();
    if (isVersionConflictResponse(res, out)) {
      await reloadFullState();
      const refreshedRow = getRowsFor(type).find((r) => r.id === row.id);
      if (!refreshedRow || refreshedRow.stato === 'ANNULLATA') {
        closeStornoModal();
        showToast(`⚠️ ${out.error || 'La riga è già stata annullata o rimossa da un altro operatore.'}`);
        return;
      }
      pendingStorno.row = refreshedRow;
      errEl.textContent = `${out.error || 'La riga è stata aggiornata da un altro operatore.'} Lo stato è stato ricaricato senza cancellare il motivo digitato: verifica e premi di nuovo Conferma.`;
      errEl.classList.remove('hidden');
      showToast('⚠️ Riga aggiornata dal server: motivo di storno conservato, premi di nuovo Conferma.');
      return;
    }
    if (!res.ok || !out.ok) {
      errEl.textContent = out.error || 'Errore durante lo storno della riga.';
      errEl.classList.remove('hidden');
      return;
    }

    applyLocalRowUpsert(type, out.row, out.rowIndex);
    if (out.rettificaRow) {
      applyLocalRowUpsert(type, out.rettificaRow, out.rettificaIndex);
    }
    if (out.volumesSummary) appState.volumesSummary = out.volumesSummary;
    recomputeLocalQuadratura();

    closeStornoModal();
    refreshDatalists();
    renderAll();
    schedulePreviewUpdate(true);
    showToast(
      out.rettificaRow
        ? `✓ Riga ${row.partita} annullata e creata riga sostitutiva ${out.rettificaRow.partita}`
        : `✓ Riga ${row.partita} marcata come ANNULLATA`
    );
  });

  // Forzatura giacenza submit
  document.getElementById('btnCancelForza').addEventListener('click', closeForzaGiacenzaModal);
  document.getElementById('formForzaGiacenza').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingGiacenzaAction) return;
    const operatore = document.getElementById('forzaOperatore').value.trim();
    const motivo = document.getElementById('forzaMotivo').value.trim();
    const password = document.getElementById('forzaPasswordInput')?.value || '';
    const errEl = document.getElementById('forzaErrorMsg');
    if (!operatore || motivo.length < 15 || !password) {
      errEl.textContent =
        'Inserisci operatore, motivazione descrittiva (minimo 15 caratteri) e credenziale di forzatura.';
      errEl.classList.remove('hidden');
      return;
    }
    localStorage.setItem('clam_operatore', operatore);
    document.getElementById('operatoreInput').value = operatore;
    const act = pendingGiacenzaAction;
    closeForzaGiacenzaModal();
    await act({ operatore, motivo, password });
  });

  // Forzatura riga già stampata su registro ufficiale (credenziale amministrativa / riautenticazione + motivo >= 15 car.)
  document.getElementById('btnCancelForzaturaClam')?.addEventListener('click', closeForzaturaClamModal);
  document.getElementById('formForzaturaClam')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingForzaturaTarget) return;
    const motivo = (document.getElementById('forzaturaMotivoInput')?.value || '').trim();
    const pwd = document.getElementById('forzaturaPasswordInput').value;
    const errEl = document.getElementById('forzaturaErrorMsg');
    errEl.classList.add('hidden');

    if (motivo.length < 15) {
      errEl.textContent = 'Inserisci una motivazione descrittiva di almeno 15 caratteri.';
      errEl.classList.remove('hidden');
      return;
    }

    const { type, row, onUnlocked } = pendingForzaturaTarget;
    const res = await fetch('/api/forzatura/verify', {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({
        password: pwd,
        motivo,
        registro: type,
        idRiga: row.id,
      }),
    });
    const out = await res.json();
    if (!res.ok || !out.ok) {
      errEl.textContent = out.error || 'Credenziale o motivazione di forzatura non valida.';
      errEl.classList.remove('hidden');
      return;
    }

    const verifiedInfo = { password: pwd, motivo };
    unlockedPrintedRows.set(row.id, verifiedInfo);
    closeForzaturaClamModal();
    renderRegisterTable(getActiveRegisterType());
    showToast(`🔓 Forzatura attiva sulla riga "${row.partita}": ora puoi modificarla, sostituirla o eliminarla.`);
    if (typeof onUnlocked === 'function') {
      await onUnlocked(verifiedInfo);
    }
  });

  // Configurazione / modifica credenziale amministrativa di sblocco forzature (A5)
  document.getElementById('btnSaveForzaturaUnlock')?.addEventListener('click', async () => {
    const isConfigured = Boolean(appState?.forzaturaConfigured);
    const curInp = document.getElementById('forzaturaCurrentPwdCfg');
    const newInp = document.getElementById('forzaturaNewPwdCfg');
    const newPassword = newInp?.value || '';
    const currentPassword = curInp?.value || '';
    const operatore = getCurrentOperatore() || 'Amministratore';

    const endpoint = isConfigured ? '/api/forzatura/change' : '/api/forzatura/setup';
    const body = isConfigured
      ? { operatore, currentPassword, newPassword }
      : { operatore, password: newPassword };
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify(body),
    });
    const out = await res.json();
    if (!res.ok || !out.ok) {
      showToast(`⚠️ ${out.error || 'Impossibile salvare la credenziale di sblocco.'}`);
      return;
    }
    if (curInp) curInp.value = '';
    if (newInp) newInp.value = '';
    await reloadFullState();
    showToast('✓ Credenziale amministrativa di sblocco salvata in modo sicuro (hash scrypt).');
  });

  // Conferma accodamento riga su Lotto/Partita già stampato su registro ufficiale
  document.getElementById('btnCancelPrintedLotto')?.addEventListener('click', closeConfirmPrintedLottoModal);
  document.getElementById('btnConfirmPrintedLottoYes')?.addEventListener('click', async () => {
    const act = pendingPrintedLottoAction;
    closeConfirmPrintedLottoModal();
    if (typeof act === 'function') {
      await act();
    }
  });

  // Modale scarichi multipli per Vendita Diretta (DdT / Fattura) su Partita CDM
  document.getElementById('btnCloseVenditeCdm')?.addEventListener('click', closeVenditeCdmModal);
  document.getElementById('formAddVenditaCdm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeVenditeCdmRowId) return;
    const row = appState.cdmRows.find((r) => r.id === activeVenditeCdmRowId);
    if (!row) return;
    const operatore = ensureOperatoreOrAsk();
    if (!operatore) return;

    const errEl = document.getElementById('saleErrorMsg');
    errEl.classList.add('hidden');

    const baseSalePayload = {
      operatore,
      tipoDoc: document.getElementById('saleTipoDoc').value,
      numDoc: document.getElementById('saleNumDoc').value.trim(),
      data: document.getElementById('saleData').value,
      quantita: document.getElementById('saleQuantita').value.trim(),
      destinatario: document.getElementById('saleDestinatario').value.trim(),
    };

    const submitSale = async (extra = {}) => {
      const freshRow = (appState?.cdmRows || []).find((r) => r.id === activeVenditeCdmRowId) || row;
      const unlockInfo = unlockedPrintedRows.get(freshRow.id) || null;
      const pwd = extra._passwordForzatura || unlockInfo?.password || '';
      const motStamp = extra._motivoForzaturaStampata || unlockInfo?.motivo || '';
      const res = await fetch(`/api/rows/cdm/${encodeURIComponent(freshRow.id)}/vendite`, {
        method: 'POST',
        headers: apiRowHeaders(freshRow),
        body: JSON.stringify({
          ...baseSalePayload,
          expectedVersion: freshRow.rowVersion || 1,
          ...(pwd ? { _passwordForzatura: pwd } : {}),
          ...(motStamp ? { _motivoForzaturaStampata: motStamp } : {}),
          ...extra,
        }),
      });
      const out = await res.json();

      if (isVersionConflictResponse(res, out)) {
        await reloadFullState();
        renderVenditeCdmModalContent({ preserveForm: true });
        errEl.textContent = `${out.error || 'La partita è stata aggiornata da un altro operatore.'} La giacenza è stata ricaricata senza perdere i dati digitati nel modulo: verifica e premi di nuovo Registra.`;
        errEl.classList.remove('hidden');
        showToast('⚠️ Partita aggiornata dal server: dati vendita conservati nel modulo.');
        return;
      }

      if (res.status === 409 && out.code === 'RIGA_STAMPATA_UFFICIALE') {
        openForzaturaClamModal('cdm', freshRow, async (verifiedInfo) => {
          await submitSale({
            ...extra,
            _passwordForzatura: verifiedInfo.password,
            _motivoForzaturaStampata: verifiedInfo.motivo,
          });
        });
        return;
      }

      if (res.status === 409 && out.code === 'GIACENZA_SUPERATA') {
        openForzaGiacenzaModal(out.error, async ({ operatore: opF, motivo, password }) => {
          await submitSale({
            ...extra,
            operatore: opF,
            _forzaGiacenza: true,
            _motivoForzatura: motivo,
            _passwordForzatura: password,
          });
        });
        return;
      }

      if (res.status === 422 && out.ambiguous?.quantita?.candidates?.length && !extra._confirmedAmbiguousQuantita) {
        const cand = out.ambiguous.quantita.candidates[0];
        if (confirm(`${out.ambiguous.quantita.error}\n\nConfermi la registrazione di ${cand.formatted} Kg?`)) {
          await submitSale({
            ...extra,
            _confirmedAmbiguousQuantita: cand.grams,
          });
          return;
        }
      }

      if (!res.ok || !out.ok) {
        errEl.textContent = out.error || 'Controlla i dati inseriti.';
        errEl.classList.remove('hidden');
        return;
      }

      applyLocalRowUpsert('cdm', out.row, out.rowIndex);
      recomputeLocalQuadratura();
      refreshDatalists();
      renderAll();
      renderVenditeCdmModalContent();
      schedulePreviewUpdate(true);
      showToast(
        `✓ Registrata vendita diretta (${out.sale.tipoDoc === 'FATTURA' ? 'Fattura' : 'DdT'} n° ${out.sale.numDoc} — ${out.sale.quantita} Kg)!`
      );
    };

    await submitSale();
  });

  // Gestione Volumi (3.2), Impostazioni Azienda (3.1) e Autenticazione Multi-Postazione (3.5)
  document.getElementById('volumeSelector')?.addEventListener('change', (e) => {
    const t = getActiveRegisterType();
    selectedVolumeByType[t] = e.target.value;
    uiTablePage = 0;
    renderAll();
    schedulePreviewUpdate(true);
  });

  document.getElementById('btnOpenRolloverModal')?.addEventListener('click', openRolloverVolumeModal);
  document.getElementById('btnCancelRollover')?.addEventListener('click', () => {
    document.getElementById('modalRolloverVolume').classList.add('hidden');
  });

  document.getElementById('formRolloverVolume')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const operatore = ensureOperatoreOrAsk();
    if (!operatore) return;
    const type = getActiveRegisterType();
    const modalitaNumerazione = document.getElementById('rolloverModeSelect').value;
    const pagineNuovoVolume = Number(document.getElementById('rolloverPagesCount').value) || 100;
    const noteChiusura = document.getElementById('rolloverNoteInput').value.trim();

    const res = await fetch(`/api/volumes/${type}/rollover`, {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({
        operatore,
        modalitaNumerazione,
        pagineNuovoVolume,
        noteChiusura,
      }),
    });
    const out = await res.json();
    if (!res.ok || !out.ok) {
      showToast(`⚠️ ${out.error || 'Impossibile completare il cambio volume'}`);
      return;
    }
    document.getElementById('modalRolloverVolume').classList.add('hidden');
    selectedVolumeByType[type] = out.newVolume.id;
    await reloadFullState();
    schedulePreviewUpdate(true);
    showToast(`✓ Aperto Registro ${type.toUpperCase()} Vol. n° ${out.newVolume.numero} (pag. ${out.newVolume.paginaIniziale}–${out.newVolume.paginaFinale})!`);
  });

  document.getElementById('btnArchiveClosedVolume')?.addEventListener('click', async () => {
    const t = getActiveRegisterType();
    const vol = getSelectedVolumeSummary(t);
    if (!vol || vol.stato !== 'chiuso') return;
    if (!confirm(`Vuoi marcare "${vol.etichetta}" come ARCHIVIATO? Resterà comunque consultabile e stampabile.`)) return;
    const res = await fetch(`/api/volumes/${encodeURIComponent(vol.id)}`, {
      method: 'PATCH',
      headers: apiHeaders(),
      body: JSON.stringify({ stato: 'archiviato' }),
    });
    const out = await res.json();
    if (res.ok && out.ok) {
      appState.volumesSummary = out.volumesSummary;
      const vObj = (appState.volumes || []).find((x) => x.id === vol.id);
      if (vObj) vObj.stato = 'archiviato';
      renderAll();
      showToast(`✓ Volume n° ${vol.numero} marcato come ARCHIVIATO`);
    } else {
      showToast(`⚠️ ${out.error || 'Errore archiviazione volume'}`);
    }
  });

  document.getElementById('btnAddSedeRow')?.addEventListener('click', () => {
    const list = collectSediFromDom();
    list.push({ nome: '', indirizzo: '', telefono: '', fax: '' });
    renderSediEditorRows(list);
  });

  document.getElementById('btnResetHistoricalVet')?.addEventListener('click', () => {
    document.getElementById('cfgVetQualifica').value = "Visto: Il sostituto Direttore dell'U.O.C. SVET-B";
    document.getElementById('cfgVetEnte').value = 'AULSS 3 SERENISSIMA';
    document.getElementById('cfgVetNome').value = 'Dott. Dario Pandolfo';
    showToast('Dicitura storica ripristinata nei campi: clicca "Salva Impostazioni Azienda" per confermare.');
  });

  document.getElementById('btnSaveCompanyConfig')?.addEventListener('click', saveFullConfigFromUi);
  document.getElementById('btnSaveNetworkConfig')?.addEventListener('click', saveFullConfigFromUi);

  document.getElementById('localWorkstationName')?.addEventListener('change', (e) => {
    localStorage.setItem('clam_workstation_name', e.target.value.trim());
    showToast('✓ Nome postazione salvato in locale');
  });
  document.getElementById('localPrinterCdm')?.addEventListener('change', (e) => {
    localStorage.setItem('clam_local_printer_cdm', e.target.value);
    syncQuickPreviewControls();
    if (getActiveRegisterType() === 'cdm') schedulePreviewUpdate(true);
    showToast('✓ Profilo stampante CDM salvato per questa postazione');
  });
  document.getElementById('localPrinterCsm')?.addEventListener('change', (e) => {
    localStorage.setItem('clam_local_printer_csm', e.target.value);
    syncQuickPreviewControls();
    if (getActiveRegisterType() === 'csm') schedulePreviewUpdate(true);
    showToast('✓ Profilo stampante CSM salvato per questa postazione');
  });

  document.getElementById('btnCreateUser')?.addEventListener('click', async () => {
    const username = document.getElementById('newUserUsername').value.trim();
    const nomeCompleto = document.getElementById('newUserFullName').value.trim();
    const ruolo = document.getElementById('newUserRole').value;
    const password = document.getElementById('newUserPassword').value;

    const res = await fetch('/api/users', {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({ username, nomeCompleto, ruolo, password }),
    });
    const out = await res.json();
    if (!res.ok || !out.ok) {
      showToast(`⚠️ ${out.error || 'Impossibile creare utente'}`);
      return;
    }
    document.getElementById('newUserUsername').value = '';
    document.getElementById('newUserFullName').value = '';
    document.getElementById('newUserPassword').value = '';
    await renderUsersManageList();
    showToast(`✓ Utente "${out.user.username}" creato con successo!`);
  });

  document.getElementById('formAuthLogin')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('authErrorMsg');
    errEl.classList.add('hidden');
    const username = document.getElementById('authUsernameInput').value.trim();
    const password = document.getElementById('authPasswordInput').value;
    const nomeCompleto = document.getElementById('authFullNameInput').value.trim();

    const url = authBootstrapMode ? '/api/auth/bootstrap' : '/api/auth/login';
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, nomeCompleto }),
    });
    const out = await res.json();
    if (!res.ok || !out.ok) {
      errEl.textContent = out.error || 'Credenziali non valide.';
      errEl.classList.remove('hidden');
      return;
    }
    document.getElementById('authPasswordInput').value = '';
    document.getElementById('modalAuthLogin').classList.add('hidden');
    await reloadFullState();
    schedulePreviewUpdate(true);
    showToast(`✓ Benvenuto, ${out.user.nomeCompleto}!`);
  });

  document.getElementById('btnLogout')?.addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    appState = null;
    await checkAuthAndPromptIfNeeded();
  });

  document.getElementById('btnOpenChangePassword')?.addEventListener('click', () => {
    openChangePasswordModal(Boolean(appState?.currentUser?.mustChangePassword));
  });
  document.getElementById('btnCancelChangePwd')?.addEventListener('click', () => {
    if (appState?.currentUser?.mustChangePassword) return;
    document.getElementById('modalChangePassword')?.classList.add('hidden');
  });
  document.getElementById('btnLogoutAllSessions')?.addEventListener('click', async () => {
    await fetch('/api/auth/logout-all', { method: 'POST' });
    document.getElementById('modalChangePassword')?.classList.add('hidden');
    appState = null;
    await checkAuthAndPromptIfNeeded();
  });
  document.getElementById('formChangePassword')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('changePwdErrorMsg');
    errEl?.classList.add('hidden');
    const currentPassword = document.getElementById('curPwdInput')?.value || '';
    const newPassword = document.getElementById('newPwdInput')?.value || '';
    const res = await fetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    const out = await res.json();
    if (!res.ok || !out.ok) {
      if (errEl) {
        errEl.textContent = out.error || 'Impossibile aggiornare la password.';
        errEl.classList.remove('hidden');
      }
      return;
    }
    document.getElementById('curPwdInput').value = '';
    document.getElementById('newPwdInput').value = '';
    document.getElementById('modalChangePassword')?.classList.add('hidden');
    await reloadFullState();
    showToast('✓ Password aggiornata e sessione rigenerata!');
  });

  // Wizard Sicurezza Primo Avvio (M6)
  document.getElementById('wizardModeSelect')?.addEventListener('change', (e) => {
    const isEnable = e.target.value === 'enable_auth';
    document.getElementById('wizardEnableAuthFields')?.classList.toggle('hidden', !isEnable);
    document.getElementById('wizardDisableAuthFields')?.classList.toggle('hidden', isEnable);
    document.getElementById('wizardErrorMsg')?.classList.add('hidden');
  });

  document.getElementById('formFirstRunWizard')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('wizardErrorMsg');
    errEl?.classList.add('hidden');
    const mode = document.getElementById('wizardModeSelect')?.value || 'enable_auth';
    let bodyObj;
    if (mode === 'enable_auth') {
      bodyObj = {
        mode: 'enable_auth',
        username: (document.getElementById('wizardAdminUsername')?.value || '').trim(),
        nomeCompleto: (document.getElementById('wizardAdminFullName')?.value || '').trim(),
        password: document.getElementById('wizardAdminPassword')?.value || '',
      };
    } else {
      const op = (document.getElementById('wizardLocalOperatore')?.value || '').trim();
      bodyObj = {
        mode: 'keep_auth_disabled',
        operatore: op,
        unlockPassword: document.getElementById('wizardUnlockPassword')?.value || '',
      };
      if (op && !/^operatore$/i.test(op)) {
        localStorage.setItem('clam_operatore', op);
        const inp = document.getElementById('operatoreInput');
        if (inp) inp.value = op;
      }
    }

    const res = await fetch('/api/security/wizard-choice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyObj),
    });
    const out = await res.json();
    if (!res.ok || !out.ok) {
      if (errEl) {
        errEl.textContent = out.error || 'Controlla i campi del wizard.';
        errEl.classList.remove('hidden');
      }
      return;
    }
    document.getElementById('modalFirstRunWizard')?.classList.add('hidden');
    await reloadFullState();
    schedulePreviewUpdate(true);
    showToast(
      mode === 'enable_auth'
        ? `✓ Autenticazione attivata — benvenuto ${out.user?.nomeCompleto || ''}!`
        : '✓ Scelta registrata nell’audit log e credenziale di sblocco configurata.'
    );
  });

  // Audit & Storia Partita (3.3)
  document.getElementById('btnOpenAudit').addEventListener('click', openAuditModal);
  document.getElementById('btnCloseAudit').addEventListener('click', () => {
    document.getElementById('modalAudit').classList.add('hidden');
  });

  document.getElementById('btnOpenPartitaHistory')?.addEventListener('click', () => {
    const prefill = document.getElementById('filterPartita')?.value.trim() || '';
    openPartitaHistoryModal(prefill);
  });
  document.getElementById('btnClosePartitaHistory')?.addEventListener('click', () => {
    document.getElementById('modalPartitaHistory').classList.add('hidden');
  });
  document.getElementById('formSearchPartitaHistory')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = document.getElementById('historyPartitaInput').value.trim();
    if (code) await loadAndRenderPartitaHistory(code);
  });

  // Riepiloghi & Statistiche (3.4)
  ['statsFilterFrom', 'statsFilterTo'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', () => renderStatsSection());
  });
  document.getElementById('btnClearStatsFilters')?.addEventListener('click', () => {
    document.getElementById('statsFilterFrom').value = '';
    document.getElementById('statsFilterTo').value = '';
    renderStatsSection();
  });
  document.getElementById('btnExportStatsCsv')?.addEventListener('click', () => {
    const params = buildStatsQueryParams();
    window.location.href = `/api/export-csv/stats?${params.toString()}`;
  });
  document.getElementById('btnExportStatsPdf')?.addEventListener('click', () => {
    const params = buildStatsQueryParams();
    window.location.href = `/api/pdf/stats?${params.toString()}`;
  });

  // Stato Sistema, Verifica Integrità e Ripristino Guidato (3.7)
  document.getElementById('btnRefreshSystemStatus')?.addEventListener('click', () => renderSystemSection());
  document.getElementById('btnRunIntegrityCheck')?.addEventListener('click', async () => {
    const repBox = document.getElementById('integrityReportBox');
    if (repBox) repBox.innerHTML = `<div class="muted">Scansione completa archivio e audit log in corso...</div>`;
    const res = await fetch('/api/system/verify-integrity', { method: 'POST', headers: apiHeaders() });
    const out = await res.json();
    if (out.ok) {
      await renderSystemSection();
      showToast(
        out.report.ok
          ? '✓ Verifica integrità completata: nessuna anomalia!'
          : `⚠️ Verifica integrità completata: rilevate ${out.report.summary.errorsCount} anomalie.`
      );
    }
  });
  document.getElementById('btnPreviewSelectedBackup')?.addEventListener('click', async () => {
    const fileName = document.getElementById('guidedBackupSelect')?.value;
    if (!fileName) {
      showToast('⚠️ Seleziona prima un backup dall’elenco a tendina.');
      return;
    }
    await requestBackupPreview({ backupFileName: fileName });
  });
  document.getElementById('guidedBackupFileInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const rawJson = await file.text();
      await requestBackupPreview({ rawJson, sourceName: file.name });
    } finally {
      e.target.value = '';
    }
  });

  // Quadratura filtri periodo + soglia + export CSV/PDF (2.7)
  ['quadFilterFrom', 'quadFilterTo'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', () => renderQuadraturaSection());
  });

  document.getElementById('inputSogliaGiacenza').addEventListener('change', (e) => {
    const val = Math.max(1, Math.min(365, Number(e.target.value) || 5));
    e.target.value = val;
    if (!appState.settings.quadratura) appState.settings.quadratura = {};
    appState.settings.quadratura.sogliaGiorniGiacenza = val;
    persistSettingsOnly();
    renderAll();
  });

  document.getElementById('btnExportQuadCsv').addEventListener('click', () => {
    const params = buildQuadQueryParams();
    window.location.href = `/api/export-csv/quadratura?${params.toString()}`;
  });
  document.getElementById('btnExportQuadPdf').addEventListener('click', () => {
    const params = buildQuadQueryParams();
    window.location.href = `/api/pdf/quadratura?${params.toString()}`;
  });

  // Opzione date future
  document.getElementById('chkConsentiDateFuture').addEventListener('change', (e) => {
    if (!appState.settings.general) appState.settings.general = {};
    appState.settings.general.consentiDateFuture = e.target.checked;
    persistSettingsOnly();
  });

  // Nuovo profilo stampante (2.2)
  document.getElementById('btnAddPrinterProfile').addEventListener('click', () => {
    const nome = document.getElementById('profNome').value.trim();
    if (!nome) {
      showToast('⚠️ Inserisci il nome del profilo stampante (es. HP Ufficio A3).');
      return;
    }
    const formatoCarta = document.getElementById('profFormato').value;
    const offsetMmX = Number(document.getElementById('profOffsetX').value) || 0;
    const offsetMmY = Number(document.getElementById('profOffsetY').value) || 0;
    const scalaPercent = Number(document.getElementById('profScala').value) || 100;
    if (!Array.isArray(appState.profiliStampante)) appState.profiliStampante = [];
    appState.profiliStampante.push({
      id: `prof-${Date.now()}`,
      nome,
      formatoCarta,
      offsetMmX,
      offsetMmY,
      scalaPercent,
    });
    document.getElementById('profNome').value = '';
    persistSettingsOnly();
    renderConfigSection();
    syncQuickPreviewControls();
    showToast(`✓ Profilo stampante "${nome}" salvato!`);
  });

  // Filtri combinabili registri (3.3)
  const FILTER_INPUT_IDS = [
    'filterFrom',
    'filterTo',
    'filterPartita',
    'filterSpecie',
    'filterDocSigla',
    'filterDocNum',
    'filterDestinatario',
    'filterStato',
    'filterStampata',
    'filterQuery',
    'chkPdfFilteredOnly',
  ];
  FILTER_INPUT_IDS.forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const handler = () => {
      uiTablePage = 0;
      const t = getActiveRegisterType();
      renderKpis(t);
      renderRegisterTable(t);
      schedulePreviewUpdate(false);
    };
    el.addEventListener('input', handler);
    el.addEventListener('change', handler);
  });

  document.getElementById('btnClearFilters').addEventListener('click', () => {
    for (const id of FILTER_INPUT_IDS) {
      if (id === 'chkPdfFilteredOnly') continue;
      const el = document.getElementById(id);
      if (el) el.value = '';
    }
    uiTablePage = 0;
    const t = getActiveRegisterType();
    renderKpis(t);
    renderRegisterTable(t);
    schedulePreviewUpdate(true);
  });

  document.getElementById('btnExportCsv').addEventListener('click', () => {
    const t = getActiveRegisterType();
    const params = buildFilterQueryParams();
    window.location.href = `/api/export-csv/${t}?${params.toString()}`;
  });

  // Gestione Anagrafiche via API (2.4)
  document.getElementById('btnAddSpecie').addEventListener('click', async () => {
    const inp = document.getElementById('newSpecieInput');
    const nome = inp.value.trim();
    if (!nome) return;
    const res = await fetch('/api/catalogs/specie', {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({ nome }),
    });
    const out = await res.json();
    if (out.ok) {
      inp.value = '';
      appState = { ...appState, ...out.state };
      refreshDatalists();
      renderConfigSection();
      showToast(`✓ Specie "${nome}" aggiunta`);
    }
  });

  document.getElementById('btnAddDest').addEventListener('click', async () => {
    const nInp = document.getElementById('newDestNomeInput');
    const iInp = document.getElementById('newDestIndInput');
    const nome = nInp.value.trim();
    const indirizzo = iInp.value.trim();
    if (!nome) return;
    const res = await fetch('/api/catalogs/destinatari', {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({ nome, indirizzo }),
    });
    const out = await res.json();
    if (out.ok) {
      nInp.value = '';
      iInp.value = '';
      appState = { ...appState, ...out.state };
      refreshDatalists();
      renderConfigSection();
      showToast(`✓ Destinatario "${nome}" aggiunto`);
    }
  });

  document.getElementById('btnAddZona').addEventListener('click', async () => {
    const fInp = document.getElementById('newZonaFornInput');
    const zInp = document.getElementById('newZonaNomeInput');
    const cSel = document.getElementById('newZonaClasseInput');
    const zona = zInp.value.trim();
    if (!zona) return;
    const res = await fetch('/api/catalogs/fornitoriZone', {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({
        fornitore: fInp.value.trim(),
        zona,
        classePredefinita: cSel.value,
      }),
    });
    const out = await res.json();
    if (out.ok) {
      fInp.value = '';
      zInp.value = '';
      cSel.value = '';
      appState = { ...appState, ...out.state };
      refreshDatalists();
      renderConfigSection();
      showToast(`✓ Zona "${zona}" aggiunta`);
    }
  });

  document.getElementById('btnAddSigla').addEventListener('click', async () => {
    const sInp = document.getElementById('newSiglaCodeInput');
    const dInp = document.getElementById('newSiglaDescInput');
    const sigla = sInp.value.trim().toUpperCase();
    if (!sigla) return;
    const res = await fetch('/api/catalogs/sigleDdr', {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({ sigla, descrizione: dInp.value.trim() }),
    });
    const out = await res.json();
    if (out.ok) {
      sInp.value = '';
      dInp.value = '';
      appState = { ...appState, ...out.state };
      refreshDatalists();
      renderConfigSection();
      showToast(`✓ Sigla "${sigla}" aggiunta`);
    }
  });

  document.getElementById('btnAckSystemAlert')?.addEventListener('click', async () => {
    const res = await fetch('/api/ack-alert', { method: 'POST' });
    const out = await res.json();
    if (out.ok) {
      appState.systemAlert = out.systemAlert || null;
      renderSystemAlert();
    }
  });

  document.getElementById('importBackupInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const rawJson = await file.text();
      activeTab = 'system';
      renderAll();
      await requestBackupPreview({ rawJson, sourceName: file.name });
      showToast('Controlla l’anteprima del backup e clicca "Confermo" per completare il ripristino.');
    } finally {
      e.target.value = '';
    }
  });
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

init();
