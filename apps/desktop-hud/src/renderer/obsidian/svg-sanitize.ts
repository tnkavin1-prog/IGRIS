/**
 * SVG Sanitizer — strict allowlist for model-generated SVG.
 * Returns sanitized SVG string or throws on rejection.
 */

export interface SanitizeResult {
  svg: string;
  warnings: string[];
}

const ALLOWED_ELEMENTS = new Set(
  [
    'svg',
    'g',
    'defs',
    'use',
    'symbol',
    'rect',
    'circle',
    'ellipse',
    'line',
    'polyline',
    'polygon',
    'path',
    'text',
    'tspan',
    'tref',
    'textPath',
    'linearGradient',
    'radialGradient',
    'gradientTransform',
    'stop',
    'pattern',
    'marker',
    'clipPath',
    'mask',
    'filter',
    'feGaussianBlur',
    'feDropShadow',
    'feBlend',
    'feOffset',
    'feComposite',
    'feColorMatrix',
    'feComponentTransfer',
    'feFuncR',
    'feFuncG',
    'feFuncB',
    'feFuncA',
    'animate',
    'animateTransform',
    'animateMotion',
    'set',
    'metadata',
    'title',
    'desc',
    'style',
  ].map((name) => name.toLowerCase()),
);

const ALLOWED_ATTRIBUTES = new Set(
  [
    // structural
    'xmlns',
    'xmlns:xlink',
    'version',
    'viewBox',
    'width',
    'height',
    'preserveAspectRatio',
    'x',
    'y',
    'x1',
    'y1',
    'x2',
    'y2',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'd',
    'points',
    'pathLength',
    'xml:space',
    'role',
    'focusable',
    // transform/presentation
    'transform',
    'transform-origin',
    'opacity',
    'fill',
    'stroke',
    'stroke-width',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-dasharray',
    'stroke-dashoffset',
    'stroke-miterlimit',
    'stroke-opacity',
    'fill-opacity',
    'fill-rule',
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'text-anchor',
    'dominant-baseline',
    'alignment-baseline',
    'letter-spacing',
    'word-spacing',
    'writing-mode',
    'direction',
    'vector-effect',
    'paint-order',
    // gradients/patterns
    'gradientUnits',
    'gradientTransform',
    'spreadMethod',
    'offset',
    'stop-color',
    'stop-opacity',
    'fx',
    'fy',
    'fr',
    'color-interpolation-filters',
    'patternUnits',
    'patternContentUnits',
    'patternTransform',
    // markers/clip/mask/filter
    'markerUnits',
    'refX',
    'refY',
    'markerWidth',
    'markerHeight',
    'orient',
    'clipPathUnits',
    'maskUnits',
    'maskContentUnits',
    'filterUnits',
    'primitiveUnits',
    'filter',
    'clip-path',
    'clip-rule',
    'mask',
    'marker-start',
    'marker-mid',
    'marker-end',
    'flood-color',
    'flood-opacity',
    'color',
    'in',
    'in2',
    'result',
    'stdDeviation',
    'dx',
    'dy',
    'mode',
    'operator',
    'values',
    'keyTimes',
    'keySplines',
    'calcMode',
    'add',
    'accumulate',
    'attributeName',
    'attributeType',
    'from',
    'to',
    'by',
    'dur',
    'repeatCount',
    'begin',
    'end',
    'restart',
    'fill',
    'type',
    'values',
    // textPath
    'href',
    'startOffset',
    'method',
    'spacing',
    'side',
    // use
    'xlink:href',
    // IDs
    'id',
    'class',
    // style
    'style',
  ].map((name) => name.toLowerCase()),
);

const FORBIDDEN_PATTERNS = [/javascript:/gi, /vbscript:/gi, /expression\s*\(/gi];

const MAX_SVG_SIZE = 500_000; // 500 KB
const MAX_NODE_COUNT = 2000;
const MAX_DEPTH = 50;

function stripForbidden(svg: string): string {
  let out = svg;
  for (const re of FORBIDDEN_PATTERNS) {
    out = out.replace(re, '');
  }
  return out;
}

function parseSvg(svg: string): Document {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svg, 'image/svg+xml');
  const parseError = doc.querySelector('parsererror');
  if (parseError) {
    throw new Error('Invalid SVG markup');
  }
  return doc;
}

function walkAndSanitize(node: Node, depth: number, warnings: string[]): void {
  if (depth > MAX_DEPTH) {
    throw new Error('SVG exceeds maximum nesting depth');
  }

  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as Element;
    const tag = el.tagName.toLowerCase();

    if (!ALLOWED_ELEMENTS.has(tag)) {
      warnings.push(`Removed disallowed element: <${tag}>`);
      el.remove();
      return;
    }

    // <style> is allowed for gradients, but its CSS must not import, execute, or leak globally.
    if (tag === 'style') {
      const scopeId = el.ownerDocument?.documentElement?.getAttribute('data-svg-scope');
      for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
          const textNode = child as Text;
          let css = textNode.data
            .replace(/@import[^;]*;?/gi, '')
            .replace(/expression\s*\([^)]*\)/gi, '')
            .replace(
              /url\s*\(\s*(['"]?)([^)'"]*)\1\s*\)/gi,
              (match, _quote: string, target: string) =>
                /^(#|data:image\/)/i.test(target.trim()) ? match : '',
            );
          if (scopeId) {
            css = scopeSvgCssRules(css, `[data-svg-scope="${scopeId}"]`);
          }
          textNode.data = css;
        }
      }
    }

    // Sanitize attributes
    const attrsToRemove: string[] = [];
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (!ALLOWED_ATTRIBUTES.has(name)) {
        // Allow data-* and aria-* but strip others
        if (!name.startsWith('data-') && !name.startsWith('aria-')) {
          attrsToRemove.push(attr.name);
          warnings.push(`Removed disallowed attribute: ${attr.name} on <${tag}>`);
        }
      } else if (name === 'style') {
        // Sanitize CSS: drop url() refs except data:image/, drop expression()
        let css = attr.value;
        css = css.replace(/url\s*\(\s*['"]?(?!#|data:image\/)[^'")]+['"]?\s*\)/gi, '');
        css = css.replace(/expression\s*\([^)]*\)/gi, '');
        el.setAttribute('style', css);
      } else if (name === 'href' || name === 'xlink:href') {
        // Only allow fragment references (#id) or data: images
        const val = attr.value.trim();
        if (!val.startsWith('#') && !val.startsWith('data:image/')) {
          attrsToRemove.push(attr.name);
          warnings.push(`Removed external reference: ${attr.name}="${val}"`);
        }
      } else if (/url\s*\(/i.test(attr.value) && !/url\s*\(\s*['"]?#/.test(attr.value)) {
        // Paint-server references may only point inside this document.
        attrsToRemove.push(attr.name);
        warnings.push(`Removed external url() from ${attr.name} on <${tag}>`);
      }
    }
    for (const name of attrsToRemove) {
      el.removeAttribute(name);
    }
  } else if (node.nodeType === Node.TEXT_NODE) {
    // Text content is safe
  } else if (node.nodeType === Node.COMMENT_NODE) {
    // Strip comments
    node.parentNode?.removeChild(node);
  }

  // Recurse children
  for (const child of Array.from(node.childNodes)) {
    walkAndSanitize(child, depth + 1, warnings);
  }
}

function scopeSvgCssRules(css: string, scopeAttrSelector: string): string {
  return css.replace(/([^{}@]+)\{([^{}]*)\}/g, (_match, rawSelectors: string, body: string) => {
    const scoped = rawSelectors
      .split(',')
      .map((sel) => sel.trim())
      .filter((sel) => sel && !/^(html|body|:root|\*)$/i.test(sel))
      .map((sel) => (sel.includes(scopeAttrSelector) ? sel : `${scopeAttrSelector} ${sel}`))
      .join(', ');
    if (!scoped) return '';
    return `${scoped} {${body}}`;
  });
}

let scopeCounter = 0;

function countNodes(node: Node): number {
  let count = 1;
  for (const child of Array.from(node.childNodes)) {
    count += countNodes(child);
  }
  return count;
}

export function sanitizeSvg(input: string): SanitizeResult {
  // Size check
  if (input.length > MAX_SVG_SIZE) {
    throw new Error(`SVG exceeds size limit (${MAX_SVG_SIZE} bytes)`);
  }

  // Pre-strip obvious malicious patterns
  const preStripped = stripForbidden(input);

  // Parse
  const doc = parseSvg(preStripped);

  const svgEl = doc.documentElement;
  if (svgEl.tagName.toLowerCase() !== 'svg') {
    throw new Error('Root element must be <svg>');
  }

  // Ensure xmlns
  if (!svgEl.hasAttribute('xmlns')) {
    svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }
  if (svgEl.querySelector('style')) {
    scopeCounter += 1;
    svgEl.setAttribute('data-svg-scope', `s${scopeCounter}`);
  }

  // Node count / depth
  const warnings: string[] = [];
  if (countNodes(svgEl) > MAX_NODE_COUNT) {
    throw new Error(`SVG exceeds node limit (${MAX_NODE_COUNT})`);
  }

  // Walk and sanitize
  walkAndSanitize(svgEl, 0, warnings);

  // Serialize
  const serializer = new XMLSerializer();
  let output = serializer.serializeToString(svgEl);

  // Ensure standalone declaration
  if (!output.startsWith('<?xml')) {
    output = '<?xml version="1.0" encoding="UTF-8"?>\n' + output;
  }

  // Final size check
  if (output.length > MAX_SVG_SIZE) {
    throw new Error('Sanitized SVG exceeds size limit');
  }

  return { svg: output, warnings };
}

/**
 * Validate SVG string without throwing; returns null if invalid.
 */
export function validateSvg(input: string): SanitizeResult | null {
  try {
    return sanitizeSvg(input);
  } catch {
    return null;
  }
}
