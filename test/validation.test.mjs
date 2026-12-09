import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateAndNormalizeRow,
  suggestNextPartitaForYear,
} from '../src/validation.mjs';

test('1.5 Validazioni quantità, cali, date invalide/future e lunghezze celle PDF', () => {
  const today = '2026-11-30';

  // Quantità zero o cali superiori all'ingresso
  const badQty = validateAndNormalizeRow(
    'cdm',
    { partita: '001/26', data: today, specie: 'Cozze', quantitaIngresso: '100', caliMorie: '120' },
    [],
    { todayYmd: today }
  );
  assert.equal(badQty.ok, false);
  assert.ok(badQty.errors.caliMorie);

  // Data calendario inesistente (30 febbraio)
  const badDate = validateAndNormalizeRow(
    'cdm',
    { partita: '001/26', data: '30/02/2026', specie: 'Cozze', quantitaIngresso: '100', caliMorie: '0' },
    [],
    { todayYmd: today }
  );
  assert.equal(badDate.ok, false);
  assert.ok(badDate.errors.data);

  // Data futura bloccata di default ma ammessa con consentiDateFuture: true
  const futBlocked = validateAndNormalizeRow(
    'cdm',
    { partita: '001/26', data: '2026-12-05', specie: 'Cozze', quantitaIngresso: '100', caliMorie: '5' },
    [],
    { todayYmd: today, consentiDateFuture: false }
  );
  assert.equal(futBlocked.ok, false);
  assert.ok(futBlocked.errors.data);

  const futAllowed = validateAndNormalizeRow(
    'cdm',
    { partita: '001/26', data: '2026-12-05', specie: 'Cozze', quantitaIngresso: '100', caliMorie: '5' },
    [],
    { todayYmd: today, consentiDateFuture: true }
  );
  assert.equal(futAllowed.ok, true);
  assert.equal(futAllowed.normalized.quantitaUscita, '95');
  assert.equal(futAllowed.normalized.quantitaUscitaGrams, 95_000);

  // Testo troppo lungo per una cella stretta del PDF (es. N° Bins)
  const tooLongCell = validateAndNormalizeRow(
    'cdm',
    {
      partita: '001/26',
      data: today,
      specie: 'Cozze',
      quantitaIngresso: '100',
      numVasche: '1-2-3-4-5-6-7-8-9-10-11-12',
    },
    [],
    { todayYmd: today }
  );
  assert.equal(tooLongCell.ok, false);
  assert.ok(tooLongCell.errors.numVasche);
});

test('1.5 Unicità partita/spedizione per anno, azzeramento al cambio anno e warning DdT/DdR duplicati', () => {
  const existingCdm = [
    {
      id: 'c1',
      partita: '001/26',
      data: '2026-11-30',
      ddtIngresso: '412',
      ddrIngressoSigla: 'VE',
      ddrIngressoNum: '1084',
      specie: 'Vongole Veraci',
      quantitaIngresso: '1.200',
      stato: 'ATTIVA',
    },
    {
      id: 'c2',
      partita: '002/26',
      data: '2026-11-30',
      specie: 'Cozze',
      quantitaIngresso: '500',
      stato: 'ATTIVA',
    },
  ];

  // Stesso Lotto/Partita nello stesso anno: per default consentito con avviso di accodamento al lotto esistente
  const sameLotto = validateAndNormalizeRow(
    'cdm',
    { partita: '001/26', data: '2026-11-30', specie: 'Fasolari', quantitaIngresso: '200' },
    existingCdm,
    { todayYmd: '2026-11-30' }
  );
  assert.equal(sameLotto.ok, true);
  assert.equal(sameLotto.existingLottoMatch, true);
  assert.ok(sameLotto.warnings.partita);

  // Con allowExistingPartita: false rifiuta il duplicato
  const dupPartitaStrict = validateAndNormalizeRow(
    'cdm',
    { partita: '001/26', data: '2026-11-30', specie: 'Fasolari', quantitaIngresso: '200' },
    existingCdm,
    { todayYmd: '2026-11-30', allowExistingPartita: false }
  );
  assert.equal(dupPartitaStrict.ok, false);
  assert.ok(dupPartitaStrict.errors.partita);

  // Progressivo suggerito nel 2026 -> 003/26; al cambio anno (2027) -> 001/27!
  assert.equal(suggestNextPartitaForYear('cdm', existingCdm, '2026-12-31'), '003/26');
  assert.equal(suggestNextPartitaForYear('cdm', existingCdm, '2027-01-01'), '001/27');

  // Stesso DdR con stessa sigla -> warning non bloccante
  const dupDdr = validateAndNormalizeRow(
    'cdm',
    {
      partita: '003/26',
      data: '2026-11-30',
      ddtIngresso: '412',
      ddrIngressoSigla: 'VE',
      ddrIngressoNum: '1084',
      specie: 'Fasolari',
      quantitaIngresso: '200',
    },
    existingCdm,
    { todayYmd: '2026-11-30' }
  );
  assert.equal(dupDdr.ok, true);
  assert.ok(dupDdr.warnings.ddtIngresso);
  assert.ok(dupDdr.warnings.ddrIngressoNum);
});
