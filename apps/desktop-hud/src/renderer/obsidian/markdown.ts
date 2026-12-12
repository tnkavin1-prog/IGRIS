/**
 * Markdown parser for Obsidian chat — typed block output, no raw HTML insertion.
 * Extracts fenced code blocks, inline SVG, and renders safe inline markdown.
 *
 * Model output is untrusted: text is escaped before any formatting, code is
 * escaped again, and every SVG passes through the strict allowlist sanitizer.
 */

import { validateSvg, type SanitizeResult } from './svg-sanitize.js';

export interface MdBlock {
  type: 'text' | 'code' | 'svg';
  lang?: string;
  code?: string;
  svg?: SanitizeResult;
  html: string;
}

export interface MdParseResult {
  blocks: MdBlock[];
  rawText: string;
}

const ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESCAPE_MAP[c] ?? c);
}

/** A fenced block is SVG when it actually contains an <svg> root, whatever the tag says. */
function looksLikeSvg(code: string): boolean {
  return /<svg[\s>]/i.test(code) && /<\/svg>/i.test(code);
}

function buildCodeCard(lang: string, code: string): string {
  const label = esc(lang || 'code');
  return `<div class="ob-code-card">
    <div class="ob-code-head">
      <span>${label}</span>
      <button type="button" class="ob-btn" data-ob-act="copy">COPY</button>
    </div>
    <pre><code>${esc(code)}</code></pre>
  </div>`;
}

function buildSvgCard(result: SanitizeResult): string {
  // The XML declaration is invalid inside HTML: keep it only for downloads.
  const inline = result.svg.replace(/^<\?xml[^>]*\?>\s*/i, '');
  return `<div class="ob-svg-card">
    <div class="ob-svg-stage">${inline}</div>
    <div class="ob-svg-actions">
      <button type="button" class="ob-btn" data-ob-act="download">⬇ SVG</button>
      <button type="button" class="ob-btn" data-ob-act="copy">COPY</button>
      <button type="button" class="ob-btn" data-ob-act="toggle-code">&lt;/&gt; CODE</button>
    </div>
    <pre class="ob-svg-code code-card" style="border:none;margin:0"><code>${esc(inline)}</code></pre>
  </div>`;
}

/**
 * Render standalone SVG markup (a blackboard lesson, a tool result) as an
 * artifact card. Returns null when the markup is not a complete, valid SVG.
 */
export function renderSvgArtifact(markup: string): string | null {
  if (!markup || !looksLikeSvg(markup)) return null;
  const svg = validateSvg(markup);
  return svg ? buildSvgCard(svg) : null;
}

/** Build the safest artifact for a fenced block; invalid SVG falls back to code. */
function buildArtifact(lang: string, code: string): MdBlock {
  if (looksLikeSvg(code)) {
    const svg = validateSvg(code);
    if (svg) return { type: 'svg', lang: lang || 'svg', code, svg, html: buildSvgCard(svg) };
  }
  return { type: 'code', lang, code, html: buildCodeCard(lang, code) };
}

function renderInlineMarkdown(text: string): string {
  // Protect inline code first so bold/italic/table rules cannot touch it.
  const codeSpans: string[] = [];
  text = text.replace(/`([^`\n]+)`/g, (_match, code: string) => {
    const index = codeSpans.push(`<code>${code}</code>`) - 1;
    return `\u0000ICODE_${index}\u0000`;
  });

  // Tables (simple pipe tables)
  text = text.replace(/((?:^\|.*\|\r?\n?)+)/gm, (block) => {
    const rows = block
      .trim()
      .split(/\r?\n/)
      .map((r) =>
        r
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((c) => c.trim()),
      );
    if (rows.length < 2) return block;
    const header = rows[0];
    const sep = rows[1];
    if (!header || !sep) return block;
    const isTable = sep.every((c) => /^:?-{2,}:?$/.test(c));
    if (!isTable) return block;
    const head =
      '<thead><tr>' + header.map((c) => '<th>' + esc(c) + '</th>').join('') + '</tr></thead>';
    const body =
      '<tbody>' +
      rows
        .slice(2)
        .map((r) => '<tr>' + r.map((c) => '<td>' + esc(c) + '</td>').join('') + '</tr>')
        .join('') +
      '</tbody>';
    return '<table>' + head + body + '</table>';
  });

  // Headings
  text = text.replace(/^###### (.*)$/gm, '<h3>$1</h3>');
  text = text.replace(/^### (.*)$/gm, '<h3>$1</h3>');
  text = text.replace(/^## (.*)$/gm, '<h2>$1</h2>');
  text = text.replace(/^# (.*)$/gm, '<h1>$1</h1>');

  // Blockquotes
  text = text.replace(/^> (.*)$/gm, '<blockquote>$1</blockquote>');

  // Horizontal rule
  text = text.replace(
    /^---$/gm,
    '<hr style="border:none;border-top:1px solid var(--ob-line);margin:10px 0">',
  );

  // Lists
  text = text.replace(
    /(?:^|\n)((?:\s*[-*] .*(?:\n|$))+)/g,
    (_match, group: string) =>
      '\n<ul>' +
      group
        .trim()
        .split('\n')
        .map((l: string) => '<li>' + esc(l.replace(/^\s*[-*] /, '')) + '</li>')
        .join('') +
      '</ul>',
  );
  text = text.replace(
    /(?:^|\n)((?:\s*\d+\. .*(?:\n|$))+)/g,
    (_match, group: string) =>
      '\n<ol>' +
      group
        .trim()
        .split('\n')
        .map((l: string) => '<li>' + esc(l.replace(/^\s*\d+\. /, '')) + '</li>')
        .join('') +
      '</ol>',
  );

  // Bold / italic
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');

  // Links (http(s) only)
  text = text.replace(
    /\[([^\]]+)\]\((https?:[^)\s]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
  );

  // Line breaks
  text = text.replace(/\n{2,}/g, '<br><br>').replace(/\n/g, '<br>');

  // Restore inline code
  codeSpans.forEach((html, index) => {
    text = text.replace(`\u0000ICODE_${index}\u0000`, () => html);
  });

  return text;
}

/**
 * Render a text run: extract inline SVG (untrusted), escape everything else,
 * then apply the safe inline markdown subset.
 */
function renderTextRun(source: string): string {
  const svgBlocks: string[] = [];
  const withPlaceholders = source.replace(/<svg\b[\s\S]*?<\/svg>/gi, (match) => {
    const index = svgBlocks.push(match) - 1;
    return `\u0000SVG_${index}\u0000`;
  });

  let html = renderInlineMarkdown(esc(withPlaceholders));

  svgBlocks.forEach((svgSource, index) => {
    const svg = validateSvg(svgSource);
    const replacement = svg
      ? buildSvgCard(svg)
      : `<span class="ob-svg-rejected">[invalid SVG removed]</span>`;
    html = html.replace(`\u0000SVG_${index}\u0000`, () => replacement);
  });

  return html;
}

export function parseMarkdown(source: string): MdParseResult {
  const blocks: MdBlock[] = [];
  const htmlParts: string[] = [];
  const fenceRe = /```[ \t]*([^\s`]*)[ \t]*\r?\n([\s\S]*?)```/g;

  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(source)) !== null) {
    const before = source.slice(cursor, match.index);
    if (before) htmlParts.push(renderTextRun(before));

    const lang = (match[1] ?? '').toLowerCase();
    const code = (match[2] ?? '').replace(/\r\n/g, '\n').replace(/\n$/, '');
    const block = buildArtifact(lang, code);
    blocks.push(block);
    htmlParts.push(block.html);
    cursor = match.index + match[0].length;
  }

  const tail = source.slice(cursor);
  const openFence = tail.match(/```[ \t]*([^\s`]*)[ \t]*\r?\n([\s\S]*)$/);
  if (openFence) {
    const before = tail.slice(0, openFence.index);
    if (before) htmlParts.push(renderTextRun(before));
    const block = buildArtifact((openFence[1] ?? '').toLowerCase(), openFence[2] ?? '');
    blocks.push(block);
    htmlParts.push(block.html);
  } else if (tail) {
    htmlParts.push(renderTextRun(tail));
  }

  return { blocks, rawText: htmlParts.join('') };
}

/**
 * Render a markdown string to safe HTML for insertion via innerHTML.
 * This is the main function used by the chat renderer.
 */
export function renderMarkdownToHtml(source: string): string {
  return parseMarkdown(source).rawText;
}
