'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { toLatin, toCyrillic } = require('../src/lib/serbian');
const { spokenText } = require('../src/lib/speech');

test('Serbian Cyrillic and Latin convert both ways, digraphs and case included', () => {
  assert.equal(toLatin('Колико сам потрошио на воду?'), 'Koliko sam potrošio na vodu?');
  assert.equal(toLatin('Љубичица ЊЕГОШ Џем ђак ћуп'), 'Ljubičica NJEGOŠ Džem đak ćup');
  assert.equal(toCyrillic('Ljubičica NJEGOŠ Džem đak ćup'), 'Љубичица ЊЕГОШ Џем ђак ћуп');
  assert.equal(toCyrillic('969,58 RSD!'), '969,58 RSD!'.replace('RSD', 'РСД'));
  for (const s of ['Šta sam kupio u apoteci prošle nedelje?', 'Džep, ljiljan, njiva']) assert.equal(toLatin(toCyrillic(s)), s);
});

test('answers are cleaned up before they are spoken', () => {
  assert.equal(spokenText('- You spent **RSD 1,517.96** on cleaning [receipt:ab-12].', 'en-US'), 'You spent 1,517.96 dinars on cleaning.');
  assert.equal(spokenText('Na vodu si potrošio **969,58 RSD** [receipt:x].', 'sr-RS'), 'На воду си потрошио 969,58 динара.');
  assert.equal(spokenText('Total: EUR 12.50', 'en-US'), 'Total: 12.50 euros');
});
