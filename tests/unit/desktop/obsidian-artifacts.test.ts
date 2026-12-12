// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import {
  sanitizeSvg,
  validateSvg,
} from '../../../apps/desktop-hud/src/renderer/obsidian/svg-sanitize.js';
import {
  parseMarkdown,
  renderMarkdownToHtml,
  renderSvgArtifact,
} from '../../../apps/desktop-hud/src/renderer/obsidian/markdown.js';
import {
  mergeStreamedText,
  mergeConversationMessage,
} from '../../../apps/desktop-hud/src/renderer/obsidian/stream-merge.js';
import type { ConversationMessage } from '../../../apps/desktop-hud/src/main/types.js';

describe('Conversation projection', () => {
  const initial: ConversationMessage = {
    id: 'asst-1',
    kind: 'assistant',
    text: 'Hello',
    svgMarkup: '<svg/>',
    at: 1,
  };
  const tool: ConversationMessage = { id: 'tool-1', kind: 'tool', title: 'Lookup', at: 2 };
  it('merges fragments across an intervening tool without losing artifacts', () => {
    const next = mergeConversationMessage([initial, tool], {
      id: 'asst-1',
      kind: 'assistant',
      text: 'world',
      at: 3,
    });
    expect(next).toEqual([{ ...initial, text: 'Hello world' }, tool]);
  });
  it('merges cumulative transcripts without repeating their prefix', () => {
    const next = mergeConversationMessage([initial], {
      id: 'asst-1',
      kind: 'assistant',
      text: 'Hello world',
      at: 2,
    });
    expect(next[0]?.text).toBe('Hello world');
    expect(
      mergeConversationMessage(next, {
        id: 'asst-1',
        kind: 'assistant',
        text: 'Hello world',
        at: 3,
      })[0]?.text,
    ).toBe('Hello world');
  });
  it('attaches a later citation to the same message without dropping its visual', () => {
    const sources = [{ title: 'Reference', url: 'https://example.test' }];
    const next = mergeConversationMessage([initial, tool], {
      id: 'asst-1',
      kind: 'assistant',
      text: '',
      sources,
      at: 3,
    });
    expect(next).toEqual([{ ...initial, sources }, tool]);
  });
  it('does not merge distinct turn identities', () => {
    const next: ConversationMessage = { id: 'asst-2', kind: 'assistant', text: 'Hello', at: 2 };
    expect(mergeConversationMessage([initial], next)).toEqual([initial, next]);
  });
});

const ART =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
  '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
  '<stop offset="0" stop-color="#e8975a"/><stop offset="1" stop-color="#ffcf9e"/>' +
  '</linearGradient></defs>' +
  '<rect width="100" height="100" fill="url(#g)"/>' +
  '</svg>';

describe('SVG sanitizer', () => {
  it('preserves viewBox, gradients and internal paint references', () => {
    const out = sanitizeSvg(ART);
    expect(out.svg).toContain('viewBox="0 0 100 100"');
    expect(out.svg).toContain('linearGradient');
    expect(out.svg).toContain('stop-color');
    expect(out.svg).toContain('url(#g)');
  });

  it('removes scripts, event handlers, foreignObject and external links', () => {
    const out = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">' +
        '<script>alert(1)</script>' +
        '<foreignObject><body xmlns="http://www.w3.org/1999/xhtml">x</body></foreignObject>' +
        '<a href="https://evil.example/x"><text>link</text></a>' +
        '<rect width="10" height="10"/>' +
        '</svg>',
    );
    expect(out.svg).not.toMatch(/<script/i);
    expect(out.svg).not.toMatch(/onload/i);
    expect(out.svg).not.toMatch(/foreignObject/i);
    expect(out.svg).not.toMatch(/evil\.example/i);
    expect(out.svg).toContain('<rect');
  });

  it('strips external url() paint references but keeps internal ones', () => {
    const out = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg">' +
        '<rect fill="url(https://evil.example/p.svg#x)" width="10" height="10"/>' +
        '<rect fill="url(#safe)" width="10" height="10"/>' +
        '</svg>',
    );
    expect(out.svg).not.toContain('evil.example');
    expect(out.svg).toContain('url(#safe)');
  });

  it('rejects a root that is not <svg>', () => {
    expect(validateSvg('<div>not svg</div>')).toBeNull();
    expect(() => sanitizeSvg('<div>not svg</div>')).toThrow();
  });

  it('rejects oversized documents', () => {
    expect(
      validateSvg('<svg xmlns="http://www.w3.org/2000/svg">' + 'x'.repeat(500_001) + '</svg>'),
    ).toBeNull();
  });
});

describe('markdown artifact rendering', () => {
  it('renders a fenced svg as an artifact card, not source code', () => {
    const html = renderMarkdownToHtml(`Here is your art:\n\n\`\`\`svg\n${ART}\n\`\`\`\n\nDone.`);
    expect(html).toContain('ob-svg-card');
    expect(html).toContain('ob-svg-stage"><svg');
    expect(html).not.toContain('ob-code-card');
    expect(html).not.toContain('```');
  });

  it('renders artifact actions as data hooks, never inline script', () => {
    const host = document.createElement('div');
    host.innerHTML = renderMarkdownToHtml(`\`\`\`svg\n${ART}\n\`\`\``);

    const actions = [...host.querySelectorAll('[data-ob-act]')].map((el) =>
      el.getAttribute('data-ob-act'),
    );
    expect(actions).toEqual(['download', 'copy', 'toggle-code']);
    expect(host.innerHTML).not.toContain('onclick');
    expect(host.textContent).not.toContain('XMLSerializer');
    expect(host.textContent).not.toContain('atob');

    const labels = [...host.querySelectorAll('.ob-svg-actions button')].map((el) => el.textContent);
    expect(labels).toEqual(['⬇ SVG', 'COPY', '</> CODE']);

    // The live SVG is present and the raw source lives in the hidden code panel.
    const svg = host.querySelector('.ob-svg-stage svg');
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('viewBox')).toBe('0 0 100 100');
    expect(host.querySelector('.ob-svg-code code')?.textContent).toContain('<svg');
  });

  it('gives plain code cards a copy hook without inline script', () => {
    const host = document.createElement('div');
    host.innerHTML = renderMarkdownToHtml('```js\nconst a = 1 < 2;\n```');
    const button = host.querySelector('[data-ob-act="copy"]');
    expect(button).not.toBeNull();
    expect(button?.textContent).toBe('COPY');
    expect(host.innerHTML).not.toContain('onclick');
  });

  it('tolerates a space after the fence language (stream join artifact)', () => {
    const html = renderMarkdownToHtml(`\`\`\`svg \n${ART}\n\`\`\``);
    expect(html).toContain('ob-svg-card');
  });

  it('tolerates CRLF fences', () => {
    const html = renderMarkdownToHtml(`\`\`\`svg\r\n${ART}\r\n\`\`\``);
    expect(html).toContain('ob-svg-card');
  });

  it('detects SVG inside html/xml fences and without a language tag', () => {
    expect(renderMarkdownToHtml(`\`\`\`html\n${ART}\n\`\`\``)).toContain('ob-svg-card');
    expect(renderMarkdownToHtml(`\`\`\`\n${ART}\n\`\`\``)).toContain('ob-svg-card');
    expect(renderMarkdownToHtml(`\`\`\`xml\n${ART}\n\`\`\``)).toContain('ob-svg-card');
  });

  it('detects inline <svg> outside a fence', () => {
    const html = renderMarkdownToHtml(`before ${ART} after`);
    expect(html).toContain('ob-svg-card');
  });

  it('keeps normal code fences as escaped code', () => {
    const html = renderMarkdownToHtml('```html\n<img src=x onerror=alert(1)>\n```');
    expect(html).toContain('ob-code-card');
    expect(html).toContain('&lt;img');
    expect(html).not.toContain('<img');
  });

  it('escapes raw HTML in prose', () => {
    const html = renderMarkdownToHtml('<img src=x onerror=alert(1)>');
    expect(html).toContain('&lt;img');
    expect(html).not.toContain('<img');
  });

  it('reports typed blocks for svg and code artifacts', () => {
    const result = parseMarkdown(`\`\`\`svg\n${ART}\n\`\`\`\n\n\`\`\`js\nconst a = 1 < 2;\n\`\`\``);
    expect(result.blocks.map((b) => b.type)).toEqual(['svg', 'code']);
    expect(result.rawText).toContain('ob-svg-card');
    expect(result.rawText).toContain('ob-code-card');
  });

  it('renders a tool-produced SVG string as the same artifact card', () => {
    const html = renderSvgArtifact(ART);
    expect(html).toContain('ob-svg-card');
    expect(html).toContain('ob-svg-stage"><svg');
    expect(html).toContain('data-ob-act="download"');
    expect(html).toContain('viewBox="0 0 100 100"');
  });

  it('rejects missing or malformed tool-produced SVG', () => {
    expect(renderSvgArtifact('')).toBeNull();
    expect(renderSvgArtifact('<div>not svg</div>')).toBeNull();
    expect(renderSvgArtifact('<svg><unclosed></svg>')).toBeNull();
  });

  it('sanitizes a tool-produced SVG before display', () => {
    const html = renderSvgArtifact(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">' +
        '<script>alert(1)</script><text>safe</text></svg>',
    );
    expect(html).toContain('ob-svg-card');
    expect(html).not.toMatch(/<script|onload/i);
    expect(html).toContain('safe');
  });
});

describe('stream fragment merging', () => {
  it('never injects a space between a fence opener and its language/newline', () => {
    expect(mergeStreamedText('```svg', '\n<svg>')).toBe('```svg\n<svg>');
  });

  it('appends verbatim while inside an open fence', () => {
    const existing = '```svg\n<svg';
    expect(mergeStreamedText(existing, ' viewBox="0 0 1 1">')).toBe(
      '```svg\n<svg viewBox="0 0 1 1">',
    );
  });

  it('joins split backtick runs without a space', () => {
    expect(mergeStreamedText('``', '`svg\n')).toBe('```svg\n');
  });

  it('adds a space between natural prose chunks', () => {
    expect(mergeStreamedText('Hello', 'world')).toBe('Hello world');
  });

  it('preserves existing newlines', () => {
    expect(mergeStreamedText('Line one.', '\nLine two.')).toBe('Line one.\nLine two.');
  });
});
