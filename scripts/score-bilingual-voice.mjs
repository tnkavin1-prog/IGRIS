// Offline, deterministic transcript evaluation. Never contacts an ASR provider.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const segmenter = new Intl.Segmenter('ta', { granularity: 'grapheme' });
// Keep digits and mathematical signs; ignore sentence punctuation and ordinary hyphens.
export function normalize(value) {
  if (typeof value !== 'string' || value.length > 16000) throw new Error('Invalid transcript text');
  return value
    .normalize('NFC')
    .toLocaleLowerCase('en-IN')
    .replace(/(?<=\d)\.(?=\d)/gu, '\uE000')
    .replace(/[.,!?;:()[\]{}"“”‘’]/gu, ' ')
    .replace(/(?<=[\p{L}\p{M}])[-‐‑](?=[\p{L}\p{M}])/gu, ' ')
    .replace(/\uE000/gu, '.')
    .replace(/\s+/gu, ' ')
    .trim();
}
const words = (value) => normalize(value).split(' ').filter(Boolean);
const graphemes = (value) =>
  [...segmenter.segment(normalize(value).replace(/\s/gu, ''))].map((x) => x.segment);
export function distance(reference, actual) {
  let row = Array.from({ length: actual.length + 1 }, (_, i) => i);
  for (let i = 0; i < reference.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < actual.length; j++)
      next[j + 1] = Math.min(
        next[j] + 1,
        row[j + 1] + 1,
        row[j] + Number(reference[i] !== actual[j]),
      );
    row = next;
  }
  return row[actual.length];
}
const rate = (errors, count) => (count ? Number(((100 * errors) / count).toFixed(2)) : null);
export function score(cases, observations) {
  if (!Array.isArray(observations) || observations.length !== cases.length)
    throw new Error('Exactly one measured transcript is required per reference');
  const byId = new Map();
  for (const item of observations) {
    if (!item || typeof item.id !== 'string' || byId.has(item.id))
      throw new Error('Invalid or duplicate observation ID');
    normalize(item.transcript);
    byId.set(item.id, item.transcript);
  }
  const rows = cases.map((c) => {
    if (!byId.has(c.id)) throw new Error('Missing transcript ' + c.id);
    const transcript = byId.get(c.id),
      rw = words(c.reference),
      aw = words(transcript),
      rg = graphemes(c.reference),
      ag = graphemes(transcript);
    const target = ' ' + aw.join(' ') + ' ';
    const missing = c.criticalTerms.filter((t) => !target.includes(' ' + words(t).join(' ') + ' '));
    return {
      id: c.id,
      language: c.language,
      wordErrors: distance(rw, aw),
      referenceWords: rw.length,
      graphemeErrors: distance(rg, ag),
      referenceGraphemes: rg.length,
      missingCriticalTerms: missing,
      criticalTerms: c.criticalTerms.length,
    };
  });
  const summarize = (items) => {
    const sum = (key) => items.reduce((n, r) => n + r[key], 0);
    const missing = items.reduce((n, r) => n + r.missingCriticalTerms.length, 0),
      total = sum('criticalTerms');
    return {
      utterances: items.length,
      wordErrorRatePct: rate(sum('wordErrors'), sum('referenceWords')),
      graphemeErrorRatePct: rate(sum('graphemeErrors'), sum('referenceGraphemes')),
      criticalTermRecallPct: rate(total - missing, total),
      exactMatches: items.filter((r) => r.wordErrors === 0).length,
    };
  };
  return {
    method:
      'NFC normalized; script-sensitive WER and grapheme error rate; critical-term recall does not prove command safety',
    overall: summarize(rows),
    byLanguage: Object.fromEntries(
      [...new Set(cases.map((c) => c.language))].map((l) => [
        l,
        summarize(rows.filter((r) => r.language === l)),
      ]),
    ),
    rows,
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const corpus = JSON.parse(
      readFileSync(
        new URL('../tests/fixtures/bilingual-voice-references.json', import.meta.url),
        'utf8',
      ),
    );
    const arg = process.argv[2];
    if (arg === '--template') {
      console.log(
        JSON.stringify(
          {
            source: 'user-supplied-transcripts',
            observations: corpus.cases.map((c) => ({ id: c.id, transcript: null })),
          },
          null,
          2,
        ),
      );
    } else {
      if (!arg)
        throw new Error(
          'Usage: node scripts/score-bilingual-voice.mjs <measured-transcripts.json> (or --template)',
        );
      const doc = JSON.parse(readFileSync(arg, 'utf8'));
      if (doc.source !== 'user-supplied-transcripts')
        throw new Error('Missing transcript provenance');
      console.log(
        JSON.stringify(
          {
            source: doc.source,
            liveProviderVerified: false,
            ...score(corpus.cases, doc.observations),
          },
          null,
          2,
        ),
      );
    }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
