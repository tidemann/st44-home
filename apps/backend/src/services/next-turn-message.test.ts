import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextTurnBody } from './next-turn-message.js';

test('a chore starting with an infinitive produces the next-turn push', () => {
  assert.equal(
    nextTurnBody('Julie', 'Tømme oppvaskmaskinen'),
    'Julie er ferdig med å tømme oppvaskmaskinen. Det er din tur neste gang.',
  );
});

test('already lower-case infinitive', () => {
  assert.equal(
    nextTurnBody('Julie', 'tømme oppvaskmaskinen'),
    'Julie er ferdig med å tømme oppvaskmaskinen. Det er din tur neste gang.',
  );
});

test('explicit infinitive marker is removed', () => {
  assert.equal(
    nextTurnBody('Emma', 'Å rydde rommet'),
    'Emma er ferdig med å rydde rommet. Det er din tur neste gang.',
  );
});

test('short infinitive changes only the first letter', () => {
  assert.equal(
    nextTurnBody('Emma', 'Gå tur med Bella'),
    'Emma er ferdig med å gå tur med Bella. Det er din tur neste gang.',
  );
});

test('long infinitive', () => {
  assert.equal(
    nextTurnBody('Emma', 'Støvsuge'),
    'Emma er ferdig med å støvsuge. Det er din tur neste gang.',
  );
});

test('shorter long infinitive', () => {
  assert.equal(
    nextTurnBody('Emma', 'Mate katten'),
    'Emma er ferdig med å mate katten. Det er din tur neste gang.',
  );
});

test('imperative uses the quoted-task fallback', () => {
  assert.equal(
    nextTurnBody('Emma', 'Tøm oppvaskmaskinen'),
    'Emma er ferdig med «Tøm oppvaskmaskinen». Det er din tur neste gang.',
  );
});

test('noun uses the quoted-task fallback', () => {
  assert.equal(
    nextTurnBody('Emma', 'Søppel'),
    'Emma er ferdig med «Søppel». Det er din tur neste gang.',
  );
});

test('noun that looks like an infinitive uses the fallback', () => {
  assert.equal(
    nextTurnBody('Emma', 'Hage'),
    'Emma er ferdig med «Hage». Det er din tur neste gang.',
  );
});

test('outer whitespace is trimmed', () => {
  assert.equal(
    nextTurnBody('Emma', '  Rydde  '),
    'Emma er ferdig med å rydde. Det er din tur neste gang.',
  );
});
