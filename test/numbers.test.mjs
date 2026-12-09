import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseKgToGrams,
  formatGramsToIt,
  computeNetGrams,
} from '../src/numbers.mjs';

test('1.6 Parser numeri italiani: migliaia con punto, decimali con virgola o punto singolo (1-2 cifre), spazi e kg', () => {
  // 1.200 = 1200 kg = 1.200.000 g
  const r1 = parseKgToGrams('1.200');
  assert.equal(r1.ok, true);
  assert.equal(r1.grams, 1_200_000);
  assert.equal(r1.formatted, '1.200');

  // 1.200,5 = 1200,5 kg = 1.200.500 g
  const r2 = parseKgToGrams('1.200,5');
  assert.equal(r2.ok, true);
  assert.equal(r2.grams, 1_200_500);
  assert.equal(r2.formatted, '1.200,5');

  // 450,5 e 450.5 -> entrambi 450,5 kg = 450.500 g
  const r3 = parseKgToGrams('450,5');
  const r4 = parseKgToGrams('450.5');
  assert.equal(r3.ok, true);
  assert.equal(r4.ok, true);
  assert.equal(r3.grams, 450_500);
  assert.equal(r4.grams, 450_500);
  assert.equal(r4.formatted, '450,5');

  // 2 cifre decimali dopo il punto -> decimale (es. 12.25 -> 12.250 g)
  const r5 = parseKgToGrams('12.25');
  assert.equal(r5.ok, true);
  assert.equal(r5.grams, 12_250);
  assert.equal(r5.formatted, '12,25');

  // Spazi e suffisso "kg" / "Kg." ignorati
  const r6 = parseKgToGrams('  2.500,75 Kg. ');
  assert.equal(r6.ok, true);
  assert.equal(r6.grams, 2_500_750);
  assert.equal(r6.formatted, '2.500,75');
});

test('1.6 Parser numeri: rifiuta negativi e non numerici, segnala casi ambigui con conferma richiesta', () => {
  assert.equal(parseKgToGrams('-10').ok, false);
  assert.equal(parseKgToGrams('abc').ok, false);
  assert.equal(parseKgToGrams('0', { allowZero: false }).ok, false);
  assert.equal(parseKgToGrams('0', { allowZero: true }).ok, true);

  // Caso ambiguo "1,200" (3 cifre dopo virgola con intero >= 1)
  const amb1 = parseKgToGrams('1,200');
  assert.equal(amb1.ok, false);
  assert.equal(amb1.ambiguous, true);
  assert.equal(amb1.candidates.length, 2);

  // Caso ambiguo anglosassone "1,200.5"
  const amb2 = parseKgToGrams('1,200.5');
  assert.equal(amb2.ok, false);
  assert.equal(amb2.ambiguous, true);

  // Caso ambiguo "0.500"
  const amb3 = parseKgToGrams('0.500');
  assert.equal(amb3.ok, false);
  assert.equal(amb3.ambiguous, true);
});

test('1.6 Calcoli in grammi interi privi di imprecisioni floating-point', () => {
  // In IEEE-754 0.3 - 0.1 = 0.19999999999999998; in grammi 300 - 100 = 200 esatto
  const qIn = parseKgToGrams('0,3').grams;
  const cali = parseKgToGrams('0,1').grams;
  const net = computeNetGrams(qIn, cali);
  assert.equal(net, 200);
  assert.equal(formatGramsToIt(net), '0,2');
});
