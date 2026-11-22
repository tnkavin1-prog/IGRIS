#!/usr/bin/env node
/**
 * Builds downloadable, self-contained SSC CGL mock-test apps from the question
 * bank in SSC_CGL_Mock_Exam.html (repository root).
 *
 * Output (default: downloads/ssc-cgl-mock/):
 *   - SSC-CGL-Mock-Full-100Q.html            full 100-question mock, 90 minutes
 *   - SSC-CGL-Segment-1-Reasoning.html       Q1–25
 *   - SSC-CGL-Segment-2-General-Awareness.html   Q26–50
 *   - SSC-CGL-Segment-3-Quantitative-Aptitude.html  Q51–75
 *   - SSC-CGL-Segment-4-English-Comprehension.html  Q76–100
 *   - SSC-CGL-Mock-All-Apps.zip              all of the above plus README.txt
 *
 * Each HTML file works offline by double-clicking it; no server or install needed.
 *
 * Usage: node apps/ssc-cgl-mock/build.mjs [--out <dir>]
 */
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const sourcePath = join(repoRoot, 'SSC_CGL_Mock_Exam.html');
const templatePath = join(here, 'template.html');

const outArgIdx = process.argv.indexOf('--out');
const outDir = resolve(
  repoRoot,
  outArgIdx >= 0 ? process.argv[outArgIdx + 1] : join('downloads', 'ssc-cgl-mock'),
);

const EXAM_TITLE = 'SSC CGL Exam Day Based Paper (10 Oct 2026)';
const FULL_DURATION_MIN = 90;
const NEGATIVE = 0.25;

// Segments are contiguous question ranges (1-based, inclusive) in the source paper.
const SEGMENTS = [
  { slug: 'Segment-1-Reasoning', name: 'Reasoning', from: 1, to: 25 },
  { slug: 'Segment-2-General-Awareness', name: 'General Awareness', from: 26, to: 50 },
  { slug: 'Segment-3-Quantitative-Aptitude', name: 'Quantitative Aptitude', from: 51, to: 75 },
  { slug: 'Segment-4-English-Comprehension', name: 'English Comprehension', from: 76, to: 100 },
];

function loadQuestions() {
  const html = readFileSync(sourcePath, 'utf8');
  const m = html.match(/const QUESTIONS = (\[[\s\S]*?\]);\n/);
  if (!m) throw new Error('Could not find QUESTIONS array in ' + sourcePath);
  const raw = JSON.parse(m[1]);
  if (raw.length !== 100) throw new Error('Expected 100 questions, found ' + raw.length);
  return raw.map((q, idx) => {
    if (q.id !== idx + 1) throw new Error('Question ids are not sequential at index ' + idx);
    if (!Array.isArray(q.options) || q.options.length === 0)
      throw new Error('Q' + q.id + ' has no options');
    if (!q.options.some((o) => o.key === q.answer))
      throw new Error('Q' + q.id + ' answer key not in options');
    return {
      id: q.id,
      question: q.question,
      options: q.options.map((o) => ({ key: o.key, text: o.text })),
      answer: q.answer,
      explanation: q.explanation || '',
      qImages: q.qImages || [],
      optImages: q.optImages || [],
    };
  });
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Serialize JSON so it is safe to inline inside a <script> element.
function jsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function durationText(min) {
  const whole = Math.floor(min);
  const secs = Math.round((min - whole) * 60);
  const parts = [];
  if (whole) parts.push(whole + ' minute' + (whole === 1 ? '' : 's'));
  if (secs) parts.push(secs + ' seconds');
  return parts.join(' ');
}

function buildApp({ title, subtitle, description, questions, sections, durationMin }) {
  const config = {
    title,
    subtitle,
    description,
    durationMin,
    negative: NEGATIVE,
    sections,
    questions,
  };
  const template = readFileSync(templatePath, 'utf8');
  const footer =
    'Based on the provided exam paper. Marking: +1 correct, \u22120.25 wrong, 0 unattempted. Time limit: ' +
    durationText(durationMin) +
    '.';
  return template
    .replaceAll('__TITLE__', escapeHtml(title))
    .replaceAll('__DURATION_TEXT__', escapeHtml(durationText(durationMin)))
    .replaceAll('__FOOTER__', escapeHtml(footer))
    .replace('__CONFIG_JSON__', () => jsonForScript(config));
}

function main() {
  const questions = loadQuestions();
  mkdirSync(outDir, { recursive: true });

  // Clean previous outputs so removed segments do not linger.
  for (const f of ['SSC-CGL-Mock-Full-100Q.html', 'SSC-CGL-Mock-All-Apps.zip', 'README.txt']) {
    const p = join(outDir, f);
    if (existsSync(p)) rmSync(p);
  }
  for (const seg of SEGMENTS) {
    const p = join(outDir, 'SSC-CGL-' + seg.slug + '.html');
    if (existsSync(p)) rmSync(p);
  }

  const outputs = [];

  // Full mock: all four segments as sections.
  const fullSections = SEGMENTS.map((s) => ({ name: s.name, start: s.from - 1, end: s.to - 1 }));
  const fullHtml = buildApp({
    title: EXAM_TITLE + ' - Full Mock',
    subtitle: 'Full Mock Test | 100 Questions | ' + FULL_DURATION_MIN + ' Minutes | +1 / -0.25',
    description:
      'Complete 100-question mock covering Reasoning, General Awareness, Quantitative Aptitude and English Comprehension. ' +
      'Use the palette to jump between questions; the palette groups questions by section.',
    questions,
    sections: fullSections,
    durationMin: FULL_DURATION_MIN,
  });
  const fullName = 'SSC-CGL-Mock-Full-100Q.html';
  writeFileSync(join(outDir, fullName), fullHtml, 'utf8');
  outputs.push(fullName);

  // Individual segments: each runs on its own clock, pro-rated from the full paper.
  for (const seg of SEGMENTS) {
    const count = seg.to - seg.from + 1;
    const durationMin = (FULL_DURATION_MIN * count) / questions.length;
    const segQuestions = questions.slice(seg.from - 1, seg.to);
    const html = buildApp({
      title: 'SSC CGL Mock - ' + seg.name,
      subtitle:
        'Segment: ' +
        seg.name +
        ' | Q' +
        seg.from +
        '\u2013Q' +
        seg.to +
        ' | ' +
        count +
        ' Questions | ' +
        durationText(durationMin) +
        ' | +1 / -0.25',
      description:
        'Practice segment from ' +
        EXAM_TITLE +
        ': questions ' +
        seg.from +
        ' to ' +
        seg.to +
        ' (' +
        seg.name +
        '). ' +
        'The time limit is pro-rated from the full paper.',
      questions: segQuestions,
      sections: [{ name: seg.name, start: 0, end: count - 1 }],
      durationMin,
    });
    const name = 'SSC-CGL-' + seg.slug + '.html';
    writeFileSync(join(outDir, name), html, 'utf8');
    outputs.push(name);
  }

  const readme = [
    'SSC CGL Mock Test Apps',
    '======================',
    '',
    'Each .html file is a standalone app. Double-click one to open it in a browser (Chrome, Edge, Firefox).',
    'No internet connection or installation is needed after download.',
    '',
    'Files:',
    '  SSC-CGL-Mock-Full-100Q.html                     Full 100-question mock (90 minutes)',
    '  SSC-CGL-Segment-1-Reasoning.html                Q1-25 (Reasoning)',
    '  SSC-CGL-Segment-2-General-Awareness.html        Q26-50 (General Awareness)',
    '  SSC-CGL-Segment-3-Quantitative-Aptitude.html    Q51-75 (Quantitative Aptitude)',
    '  SSC-CGL-Segment-4-English-Comprehension.html    Q76-100 (English Comprehension)',
    '',
    'Marking: +1 for each correct answer, -0.25 for each wrong answer, 0 for unattempted.',
    'Answers are kept only while the page stays open. Do not reload during a test.',
    'Detailed solutions appear after you submit.',
    '',
  ].join('\n');
  writeFileSync(join(outDir, 'README.txt'), readme, 'utf8');

  // Zip everything for one-click download.
  const zipName = 'SSC-CGL-Mock-All-Apps.zip';
  execFileSync('zip', [
    '-q',
    '-j',
    '-9',
    join(outDir, zipName),
    ...outputs.map((f) => join(outDir, f)),
    join(outDir, 'README.txt'),
  ]);

  console.log('Wrote to ' + outDir);
  for (const f of [...outputs, 'README.txt', zipName]) console.log('  ' + f);
}

main();
