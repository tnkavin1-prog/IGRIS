import { describe, it, expect } from 'vitest';
import { renderLocalIllustration } from '../../../apps/desktop-hud/src/main/local-vector-renderer.js';
import { validateIllustration } from '../../../apps/desktop-hud/src/main/svg-illustrator.js';

describe('local dynamic vector engine', () => {
  it.each([
    'Can you draw on a 3D surface? Cylinder diagram SVG.',
    'No, create SVG about a triangle.',
    'draw a sphere SVG',
    'make a cone SVG',
    'create a cuboid SVG',
    'draw a circle SVG',
    'create a rectangle SVG',
  ])('renders basic geometry with no network: %s', (request) => {
    const svg = renderLocalIllustration(request);
    expect(svg).toBeTruthy();
    expect(validateIllustration(svg)).toBeTruthy();
    expect(svg).toContain('data-igris-renderer');
  });
  it('renders a voice tool brief and a distinct triangle with correct formulas', () => {
    const cylinder = renderLocalIllustration(
      JSON.stringify({
        title: '3D Cylinder',
        design: 'Draw a shaded cylinder with radius r and height h',
        formula: 'V=πr²h',
      }),
    );
    const triangle = renderLocalIllustration(
      JSON.stringify({ title: 'Triangle', design: 'Draw a triangle with base and height' }),
    );
    expect(cylinder).toContain('V = πr²h');
    expect(cylinder).toContain('linearGradient');
    expect(triangle).toContain('½ × b × h');
    expect(triangle).not.toContain('cylinder');
  });
  it('never substitutes a generic shape for a specific composite or numerical problem', () => {
    expect(renderLocalIllustration('Draw a cylinder with radius 7 cm and height 10 cm')).toBeNull();
    expect(renderLocalIllustration('Compare a cone and a cylinder')).toBeNull();
    expect(renderLocalIllustration('Draw a triangle inscribed in a circle')).toBeNull();
    expect(renderLocalIllustration('Show me the digestive system')).toBeNull();
  });
  it('compiles an arbitrary model-planned scene rather than a fixed picture', () => {
    const request = JSON.stringify({
      title: 'Water cycle',
      scene_spec: JSON.stringify({
        elements: [
          { kind: 'rect', x: 60, y: 160, w: 230, h: 100, tone: 'blue' },
          { kind: 'text', x: 175, y: 212, text: 'Evaporation', size: 22 },
          { kind: 'line', x: 300, y: 210, x2: 610, y2: 210, arrow: true },
          { kind: 'ellipse', x: 740, y: 210, rx: 100, ry: 60, tone: 'teal' },
          { kind: 'text', x: 740, y: 215, text: 'Condensation', size: 22 },
        ],
      }),
    });
    const svg = renderLocalIllustration(request);
    expect(validateIllustration(svg)).toBeTruthy();
    expect(svg).toContain('Evaporation');
    expect(svg).toContain('Condensation');
    expect(svg).toContain('marker-end');
  });
  it('rejects untrusted markup, out-of-range geometry and empty scene', () => {
    expect(
      renderLocalIllustration(
        JSON.stringify({
          title: 'Water',
          scene_spec: '{"elements":[{"kind":"script","text":"alert(1)"}]}',
        }),
      ),
    ).toBeNull();
    expect(
      renderLocalIllustration(
        JSON.stringify({
          title: 'Water',
          scene_spec: '{"elements":[{"kind":"rect","x":999999,"y":1,"w":5,"h":5}]}',
        }),
      ),
    ).toBeNull();
    expect(
      renderLocalIllustration(JSON.stringify({ title: 'Water', scene_spec: '{"elements":[]}' })),
    ).toBeNull();
  });
});
