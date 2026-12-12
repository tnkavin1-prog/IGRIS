# IGRIS bilingual voice acceptance

## Scope

Tamil, Indian English and Tamil-English code-switching. Local caption processing is separate from provider ASR accuracy. The test corpus is authored reference text, not measured recognition output.

## Prerequisites

- Actual Gemini Live model access in the intended key project.
- The existing strict free-only policy requires read-only Google Cloud billing verification. Do not paste credentials into chats, logs, fixtures or reports. Keep the billing-read credential in the authorized local runtime environment only.
- Use the intended microphone, normal speaking pace and the intended native runtime. Test in a quiet room, then repeat in ordinary room noise if desired.
- Keep test commands non-mutating: disconnect or disable desktop action execution for the speech-only evaluation, or read the sentences as dictation inside a clearly designated test context. Do not execute the reference commands against real documents or tabs. Prefer an isolated test profile. Do not retain raw audio by default.
- The provider's actual recognition behavior, including language hints, must be validated with live setup and observed audio. No local scorer or synthetic transcript can establish that behavior.

## Protocol

1. Use tests/fixtures/bilingual-voice-references.json: six English, six Tamil and six Tanglish references.
2. Read one reference aloud and wait for the final user caption. Copy the caption exactly (do not correct it) to the matching observation ID. Reset between cases where context contamination would affect accuracy. Include missed turns as empty transcripts.
3. Create a template in a new PowerShell file using:
   `node scripts/score-bilingual-voice.mjs --template | Set-Content -Encoding utf8 temp/bilingual-measured.json`
   (if Windows PowerShell adds a BOM, use PowerShell 7 or save as UTF-8 without BOM).
4. Replace each null with the actual observed caption. Run:
   `node scripts/score-bilingual-voice.mjs temp/bilingual-measured.json`
5. Record quiet/noisy condition, model ID, microphone, run date, and whether observations were actually heard. Never record keys or raw audio in the report. Score separately for each language and repeat with independent utterances.

## Metrics

- WER = Levenshtein word edits / reference words. Insertions may make WER exceed 100%.
- Grapheme error rate = grapheme edits / reference graphemes (NFC normalized, whitespace ignored). This preserves Tamil character clusters.
- Critical-term recall = recognized annotated phrases / reference phrases. Negation, numbers, units, and technical terms require additional manual semantic review. Recall alone does not prove command intent or safe action selection.
- WER is script-sensitive. Romanized Tamil and alternate spellings need independent human review, not automatic correction or silent exclusion.
- Proposed initial acceptance targets (not measured results): English WER <= 10%, Tamil and Tanglish WER <= 15%, critical-term recall >= 95% in each language, and no polarity/numeric changes in safety-critical commands. The small 18-case set is a screening benchmark only; expand to varied utterances and speakers for defensible generalization.

## Local regression

`node --test scripts/score-bilingual-voice.test.mjs`
`npx vitest run tests/unit/desktop/core2-session-events.test.ts tests/unit/desktop/gemini-live-connection.test.ts`
These test the evaluator and stream-caption handling, not actual speech recognition.
