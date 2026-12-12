import { requireFreeTierProject, strictFreeTierEnabled } from './free-tier-verifier.js';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { awaitWithSignal } from './live-transport.js';
import { readBoundedJson } from './bounded-http.js';

export const SVG_MODEL = 'gemini-3.8-flash';
export const SVG_DESIGN_BRIEF = [
  'You are IGRIS’s expert scientific illustrator, visual educator and SVG engineer.',
  'Think through the subject accuracy, composition, geometry, depth and label positions before coding.',
  'Make an editorial-quality, self-contained vector illustration, not a generic template or text-only sketch.',
  'Use a spacious 960x640 viewBox (adapt proportions to subject), consistent modern typography, precise labels, generous margins, strong contrast and a restrained sophisticated palette.',
  'For 3D objects use geometrically coherent projection, shaded faces, multiple stops in linear/radial gradients, highlights, subtle shadows, occlusion and correct dashed hidden edges. SVG is a 2D projection, not a real 3D scene.',
  'For educational figures prioritize correct measurements, arrows, accessible labels, formulas and spatial relationships; never invent unspecified dimensions.',
  'Use native SVG shapes, paths, groups, text, defs, gradients, markers and clip paths. Use explicit presentation attributes, local fragment references only. No style blocks, scripts, foreignObject, animation, external assets, image tags, DOCTYPE, or HTML.',
  'Return only ONE complete XML SVG root with xmlns and a finite positive viewBox. Escape XML special characters, close every tag, use unique IDs, keep text inside viewBox. Check your output for invalid XML and missing geometry before returning.',
].join('\n');

const NS = 'http://www.w3.org/2000/svg';
const allowed = new Set(
  'svg g defs symbol use rect circle ellipse line polyline polygon path text tspan textPath linearGradient radialGradient stop pattern marker clipPath mask filter feGaussianBlur feDropShadow feBlend feOffset feComposite feColorMatrix title desc'.split(
    ' ',
  ),
);
const draw = new Set('rect circle ellipse line polyline polygon path text use'.split(' '));
export function validateIllustration(raw: unknown): string | null {
  if (
    typeof raw !== 'string' ||
    raw.length > 150000 ||
    /<!|<\?|\bon[a-z]+\s*=|javascript:|vbscript:/i.test(raw)
  )
    return null;
  const value = raw
    .trim()
    .replace(/^```(?:svg|xml)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  if (!/^<svg[\s>]/.test(value) || !/<\/svg>$/.test(value)) return null;
  let malformed = false;
  try {
    const doc = new DOMParser({
      errorHandler: {
        warning: () => {
          malformed = true;
        },
        error: () => {
          malformed = true;
        },
        fatalError: () => {
          malformed = true;
        },
      },
    }).parseFromString(value, 'image/svg+xml');
    const root = doc.documentElement;
    if (
      malformed ||
      root.tagName !== 'svg' ||
      (root.namespaceURI && root.namespaceURI !== NS) ||
      doc.doctype
    )
      return null;
    for (let node = doc.firstChild; node; node = node.nextSibling) {
      if (node !== root && (node.nodeType !== 3 || node.nodeValue?.trim())) return null;
    }
    if (!root.hasAttribute('xmlns')) root.setAttribute('xmlns', NS);
    const box =
      root
        .getAttribute('viewBox')
        ?.trim()
        .split(/[\s,]+/)
        .map(Number) ?? [];
    if (
      box.length !== 4 ||
      box.some((n) => !Number.isFinite(n) || Math.abs(n) > 100000) ||
      box[2]! <= 0 ||
      box[3]! <= 0
    )
      return null;
    let nodes = 0,
      visible = 0;
    const stack = [{ el: root, depth: 0, hidden: false }];
    const ids = new Set<string>(),
      refs: string[] = [];
    while (stack.length) {
      const { el, depth, hidden } = stack.pop()!;
      if (
        ++nodes > 1500 ||
        depth > 32 ||
        !allowed.has(el.tagName) ||
        (el.namespaceURI && el.namespaceURI !== NS)
      )
        return null;
      const inDefs =
        hidden ||
        ['defs', 'symbol', 'clipPath', 'mask', 'marker', 'pattern', 'filter'].includes(el.tagName);
      if (!inDefs && draw.has(el.tagName)) visible++;
      for (let i = 0; i < el.attributes.length; i++) {
        const a = el.attributes.item(i)!;
        const k = a.name,
          v = a.value.trim();
        if (k === 'xmlns') {
          if (v !== NS) return null;
          continue;
        }
        if (k === 'xmlns:xlink') {
          if (v !== 'http://www.w3.org/1999/xlink') return null;
          continue;
        }
        if (
          k === 'style' ||
          k.startsWith('on') ||
          k === 'xml:base' ||
          (k.includes(':') && !['xlink:href', 'xml:space'].includes(k))
        )
          return null;
        if (/(?:https?:|data:|file:|javascript:|vbscript:|@import|expression\s*\()/i.test(v))
          return null;
        if (k === 'id') {
          if (!/^[A-Za-z_][\w.-]*$/.test(v) || ids.has(v)) return null;
          ids.add(v);
        }
        if (k === 'href' || k === 'xlink:href') {
          if (!/^#[A-Za-z_][\w.-]*$/.test(v) || el.tagName === 'use') return null;
          refs.push(v.slice(1));
        }
        if (/url\s*\(/i.test(v)) {
          const ref = v.match(/^url\(\s*#([A-Za-z_][\w.-]*)\s*\)$/);
          if (!ref) return null;
          refs.push(ref[1]!);
        }
      }
      for (let child = el.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 1)
          stack.push({ el: child as typeof root, depth: depth + 1, hidden: inDefs });
        else if (child.nodeType !== 3 && child.nodeType !== 4) return null;
      }
    }
    if (!visible || refs.some((id) => !ids.has(id))) return null;
    return new XMLSerializer().serializeToString(root);
  } catch {
    return null;
  }
}

export function isSvgRequest(text: string): boolean {
  return /(?:\b(?:draw|create|make|generate|render|show|design|illustrate|explain)\b[\s\S]{0,240}\b(?:svg|vector diagram)\b|\bsvg\b[\s\S]{0,120}\b(?:draw|create|make|generate|render|show)\b|(?:எஸ்விஜி|எஸ்.வி.ஜி).*(?:வேணும்|காட்டு|உருவாக்க))/i.test(
    text,
  );
}

export function svgFailureMessage(error: unknown): string {
  const e = error instanceof Error ? error : null;
  if (e?.name === 'TimeoutError') return 'SVG text model timed out. No paid fallback was used.';
  if (e?.name === 'AbortError') return 'SVG generation was cancelled.';
  const message = e?.message || '';
  const status = message.match(/^SVG model unavailable \(HTTP (\d{3})\)/)?.[1];
  if (status === '429')
    return 'SVG text model quota or rate limit reached (HTTP 429). No paid fallback was used.';
  if (status === '401' || status === '403')
    return (
      'SVG text model access denied (HTTP ' +
      status +
      '). Check the configured key and project permissions.'
    );
  if (status) return 'SVG text model returned HTTP ' + status + '. No paid fallback was used.';
  if (message.startsWith('A Gemini free-tier API key'))
    return 'SVG text generation requires a configured Gemini key.';
  if (
    message.startsWith('SVG failed validation') ||
    message.startsWith('Invalid SVG') ||
    message.startsWith('Invalid illustration')
  )
    return 'SVG validation failed. No invalid diagram was displayed.';
  return 'SVG generation failed before a valid diagram was available. The provider or network may be unavailable.';
}

export async function generateIllustration(
  key: string,
  request: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  if (!key) throw new Error('A Gemini free-tier API key is required for SVG generation.');
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(25000)]);
  if (strictFreeTierEnabled()) await requireFreeTierProject(key, deadline);
  let feedback = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    deadline.throwIfAborted();
    const response = await awaitWithSignal(
      fetcher(
        'https://generativelanguage.googleapis.com/v1beta/models/' + SVG_MODEL + ':generateContent',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          signal: deadline,
          redirect: 'error',
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SVG_DESIGN_BRIEF }] },
            contents: [{ role: 'user', parts: [{ text: request.slice(0, 12000) + feedback }] }],
            generationConfig: { maxOutputTokens: 8192, thinkingConfig: { thinkingLevel: 'LOW' } },
          }),
        },
      ),
      deadline,
    );
    if (!response.ok)
      throw new Error(
        'SVG model unavailable (HTTP ' + response.status + '). No paid fallback was used.',
      );
    const payload = (await readBoundedJson(response, deadline)) as {
      candidates?: Array<{
        finishReason?: string;
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
    };
    const candidate = payload.candidates?.[0];
    const text = (candidate?.content?.parts ?? [])
      .filter((p) => !p.thought)
      .map((p) => p.text ?? '')
      .join('');
    const svg = candidate?.finishReason === 'MAX_TOKENS' ? null : validateIllustration(text);
    if (svg) return svg;
    feedback =
      '\nPrevious attempt failed XML, viewBox, reference or drawing validation. Produce a fresh, complete safe SVG only; simplify if needed.';
  }
  throw new Error('SVG failed validation after two attempts. No image was displayed.');
}
