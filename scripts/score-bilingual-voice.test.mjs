import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalize, distance, score } from './score-bilingual-voice.mjs';
const corpus = JSON.parse(
  readFileSync(
    new URL('../tests/fixtures/bilingual-voice-references.json', import.meta.url),
    'utf8',
  ),
).cases;
test('corpus has six cases per language and unique ids', () => {
  assert.equal(corpus.length, 18);
  assert.equal(new Set(corpus.map((c) => c.id)).size, 18);
  for (const language of ['english', 'tamil', 'tanglish'])
    assert.equal(corpus.filter((c) => c.language === language).length, 6);
});
test('identical synthetic control yields zero errors, not live evidence', () => {
  const result = score(
    corpus,
    corpus.map((c) => ({ id: c.id, transcript: c.reference })),
  );
  assert.equal(result.overall.wordErrorRatePct, 0);
  assert.equal(result.overall.graphemeErrorRatePct, 0);
  assert.equal(result.overall.criticalTermRecallPct, 100);
});
test('detects lost Tamil negation and changed numeric terms', () => {
  const items = corpus.map((c) => ({
    id: c.id,
    transcript:
      c.id === 'mix02'
        ? c.reference.replace('பண்ணாதீங்க', 'பண்ணுங்க')
        : c.id === 'en03'
          ? c.reference.replace('12', '21')
          : c.reference,
  }));
  const result = score(corpus, items);
  assert.ok(result.byLanguage.tanglish.wordErrorRatePct > 0);
  assert.deepEqual(result.rows.find((r) => r.id === 'mix02').missingCriticalTerms, ['பண்ணாதீங்க']);
  assert.deepEqual(result.rows.find((r) => r.id === 'en03').missingCriticalTerms, ['12']);
});
test('preserves signs, decimal numbers and Tamil combining marks', () => {
  assert.equal(normalize('தமிழ், -7 + 3.5!'), 'தமிழ் -7 + 3.5');
  assert.equal(distance(['தமிழ்'], ['தமிள்']), 1);
});
test('rejects incomplete, duplicate or blank placeholders', () => {
  const items = corpus.map((c) => ({ id: c.id, transcript: c.reference }));
  assert.throws(() => score(corpus, items.slice(1)), /Exactly one/);
  assert.throws(() => score(corpus, [items[0], ...items.slice(0, -1)]), /duplicate/);
  assert.throws(
    () => score(corpus, [{ id: items[0].id, transcript: null }, ...items.slice(1)]),
    /Invalid transcript/,
  );
});
