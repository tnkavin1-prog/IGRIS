/**
 * Deterministic, memory-only vector compiler. Gemini describes content;
 * IGRIS supplies geometry, visual design, text escaping and SVG syntax.
 * A scene is data, never executable code or raw markup.
 */
const W = 960,
  H = 640;
type Rec = Record<string, unknown>;
const escape = (v: string) =>
  v.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!,
  );
const obj = (v: unknown): Rec | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null;
const str = (v: unknown, max = 160) => (typeof v === 'string' && v.length <= max ? v : '');
const tones: Record<string, string> = {
  blue: '#6dcaf1',
  teal: '#55d5c1',
  amber: '#f6cc80',
  violet: '#b9a2f5',
  rose: '#f09aaf',
  green: '#96d99d',
  white: '#e9f4ff',
  muted: '#91b0c3',
};
const color = (v: unknown) =>
  typeof v === 'string' && Object.hasOwn(tones, v) ? tones[v]! : '#6dcaf1';
const defs =
  '<defs>' +
  '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#14253a"/><stop offset="1" stop-color="#091421"/></linearGradient>' +
  '<linearGradient id="metal" x1="0" x2="1"><stop stop-color="#174365"/><stop offset=".18" stop-color="#368bae"/><stop offset=".42" stop-color="#a0e8f5"/><stop offset=".68" stop-color="#399bc1"/><stop offset="1" stop-color="#174365"/></linearGradient>' +
  '<radialGradient id="face" cx=".35" cy=".28" r=".8"><stop stop-color="#d4f7ff"/><stop offset="1" stop-color="#4389b4"/></radialGradient>' +
  '<linearGradient id="plane" x1="0" y1="0" x2=".85" y2="1"><stop stop-color="#367c9e"/><stop offset="1" stop-color="#173c5c"/></linearGradient>' +
  '<filter id="shadow" x="-.35" y="-.5" width="1.7" height="2"><feGaussianBlur stdDeviation="12"/></filter>' +
  '<marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="#f6cc80"/></marker></defs>';
function label(
  x: number,
  y: number,
  value: string,
  size = 20,
  fill = '#e7f3ff',
  anchor = 'start',
  weight = 400,
): string {
  return (
    '<text x="' +
    x +
    '" y="' +
    y +
    '" font-size="' +
    size +
    '" font-weight="' +
    weight +
    '" text-anchor="' +
    anchor +
    '" fill="' +
    fill +
    '">' +
    escape(value) +
    '</text>'
  );
}
function line(x: number, y: number, x2: number, y2: number, arrow = false, hidden = false): string {
  return (
    '<line x1="' +
    x +
    '" y1="' +
    y +
    '" x2="' +
    x2 +
    '" y2="' +
    y2 +
    '" stroke="' +
    (arrow ? '#f6cc80' : '#8eb0c7') +
    '" stroke-width="' +
    (arrow ? 2.4 : 1.5) +
    '"' +
    (arrow ? ' marker-start="url(#arrow)" marker-end="url(#arrow)"' : '') +
    (hidden ? ' stroke-dasharray="8 6"' : '') +
    '/>'
  );
}
function frame(title: string, body: string, kind: string, subtitle: string): string {
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
    W +
    ' ' +
    H +
    '" data-igris-renderer="' +
    kind +
    '"><title>' +
    escape(title) +
    '</title>' +
    defs +
    '<rect width="960" height="640" rx="26" fill="url(#bg)"/><g font-family="Segoe UI, Arial, sans-serif">' +
    label(44, 52, subtitle, 16, '#83c9df', 'start', 600) +
    label(44, 99, title, 35, '#f1f7ff', 'start', 600) +
    '<path d="M44 119H916" stroke="#365166" stroke-width="1"/>' +
    body +
    '</g></svg>'
  );
}
function formulaPanel(heading: string, formula: string, lines: string[]): string {
  return (
    '<rect x="630" y="168" width="285" height="326" rx="20" fill="#1b3045" stroke="#456278"/>' +
    label(654, 210, heading, 17, '#9ad6e8', 'start', 600) +
    label(654, 263, formula, 32, '#f5f9ff', 'start', 600) +
    '<path d="M654 286H891" stroke="#486479"/>' +
    lines.map((t, i) => label(654, 324 + i * 38, t, 18, '#d7e7f0')).join('')
  );
}
const shadow =
  '<ellipse cx="330" cy="515" rx="202" ry="26" fill="#000" opacity=".38" filter="url(#shadow)"/>';
const dimH =
  line(530, 200, 574, 200) +
  line(530, 460, 574, 460) +
  line(558, 208, 558, 452, true) +
  label(575, 338, 'h', 24, '#f6cc80', 'start', 600);
function geometry(kind: string, variant: string): string | null {
  let title: string, body: string, panel: string, note: string;
  switch (kind) {
    case 'cylinder':
      title = 'Right circular cylinder';
      body =
        shadow +
        '<path d="M150 200V460A180 61 0 0 0 510 460V200Z" fill="url(#metal)" stroke="#80cde6" stroke-width="2"/>' +
        '<ellipse cx="330" cy="200" rx="180" ry="61" fill="url(#face)" stroke="#c0effe" stroke-width="2"/>' +
        '<path d="M150 460A180 61 0 0 1 510 460" fill="none" stroke="#b9eefa" opacity=".65" stroke-width="2" stroke-dasharray="8 7"/>' +
        '<circle cx="330" cy="200" r="4" fill="#f6cc80"/>' +
        line(330, 200, 502, 200, true) +
        label(412, 188, 'r', 24, '#f6cc80', 'middle', 600) +
        dimH;
      panel = formulaPanel('VOLUME', 'V = πr²h', [
        'Base area = πr²',
        'Height = h',
        'Volume = area × height',
      ]);
      note = 'Dashed curve shows the hidden rear edge.';
      break;
    case 'cone':
      title = 'Right circular cone';
      body =
        shadow +
        '<path d="M330 145L150 460A180 61 0 0 0 510 460Z" fill="url(#metal)" stroke="#85d0e8" stroke-width="2"/>' +
        '<path d="M150 460A180 61 0 0 1 510 460" fill="none" stroke="#c0eaff" stroke-dasharray="8 7" opacity=".75"/>' +
        line(330, 145, 330, 460, false, true) +
        line(330, 460, 503, 460, true) +
        label(420, 448, 'r', 22, '#f6cc80') +
        label(340, 302, 'h', 24, '#f6cc80') +
        line(343, 148, 523, 458, true) +
        label(466, 293, 'l', 24, '#f6cc80');
      panel = formulaPanel('VOLUME', 'V = ⅓πr²h', [
        'Base radius = r',
        'Perpendicular height = h',
        'Slant height = l',
      ]);
      note = 'The axis meets the base at a right angle.';
      break;
    case 'sphere':
      title = 'Sphere';
      body =
        shadow +
        '<circle cx="330" cy="320" r="175" fill="url(#face)" stroke="#a8e6f8" stroke-width="2"/>' +
        '<path d="M155 320A175 53 0 0 0 505 320" fill="none" stroke="#d1f6ff" stroke-width="2"/><path d="M155 320A175 53 0 0 1 505 320" fill="none" stroke="#d1f6ff" stroke-dasharray="8 7" opacity=".6"/>' +
        '<circle cx="330" cy="320" r="4" fill="#f6cc80"/>' +
        line(330, 320, 500, 320, true) +
        label(417, 306, 'r', 24, '#f6cc80');
      panel = formulaPanel('VOLUME', 'V = ⁴⁄₃πr³', ['Radius = r', 'Surface area = 4πr²']);
      note = 'Every surface point is equally distant from the centre.';
      break;
    case 'cuboid':
      title = variant === 'cube' ? 'Cube' : 'Rectangular cuboid';
      {
        const x = 170,
          y = 222,
          w = variant === 'cube' ? 230 : 300,
          h = 230,
          d = 108;
        body =
          shadow +
          '<path d="M' +
          x +
          ' ' +
          y +
          'l' +
          d +
          ' -70h' +
          w +
          'l-' +
          d +
          ' 70Z" fill="#82ccdf" stroke="#b6e8f3" stroke-width="2"/>' +
          '<rect x="' +
          x +
          '" y="' +
          y +
          '" width="' +
          w +
          '" height="' +
          h +
          '" fill="url(#plane)" stroke="#9adced" stroke-width="2"/>' +
          '<path d="M' +
          (x + w) +
          ' ' +
          y +
          'l' +
          d +
          ' -70v' +
          h +
          'l-' +
          d +
          ' 70Z" fill="#1a4d70" stroke="#82bbd2" stroke-width="2"/>' +
          line(x, y + h + 22, x + w, y + h + 22, true) +
          label(x + w / 2, y + h + 51, variant === 'cube' ? 'a' : 'l', 24, '#f6cc80', 'middle') +
          line(x - 22, y, x - 22, y + h, true) +
          label(x - 45, y + h / 2, variant === 'cube' ? 'a' : 'h', 24, '#f6cc80', 'middle') +
          line(x + w + 7, y - 10, x + w + d - 6, y - 75, true) +
          label(x + w + 52, y - 48, variant === 'cube' ? 'a' : 'b', 24, '#f6cc80');
      }
      panel =
        variant === 'cube'
          ? formulaPanel('VOLUME', 'V = a³', ['All edges = a', 'Surface area = 6a²'])
          : formulaPanel('VOLUME', 'V = l × b × h', ['Length = l', 'Breadth = b', 'Height = h']);
      note = 'Parallel edges in this projection represent equal directions.';
      break;
    case 'triangle': {
      title =
        variant === 'right'
          ? 'Right triangle'
          : variant === 'equilateral'
            ? 'Equilateral triangle'
            : variant === 'isosceles'
              ? 'Isosceles triangle'
              : 'Triangle';
      const a = { x: 150, y: 460 },
        b = { x: 520, y: 460 },
        c =
          variant === 'right'
            ? { x: 150, y: 190 }
            : variant === 'equilateral'
              ? { x: 335, y: 460 - Math.round((370 * Math.sqrt(3)) / 2) }
              : variant === 'isosceles'
                ? { x: 335, y: 180 }
                : { x: 270, y: 180 };
      body =
        '<polygon points="' +
        a.x +
        ',' +
        a.y +
        ' ' +
        b.x +
        ',' +
        b.y +
        ' ' +
        c.x +
        ',' +
        c.y +
        '" fill="url(#plane)" stroke="#a3e1f3" stroke-width="3" stroke-linejoin="round"/>' +
        line(c.x, c.y, c.x, a.y, false, true) +
        '<path d="M' +
        c.x +
        ' ' +
        (a.y - 17) +
        'h17v17" fill="none" stroke="#f6cc80" stroke-width="1.7"/>' +
        label(a.x - 14, a.y + 19, 'A', 22, '#f2f7ff', 'end', 600) +
        label(b.x + 11, b.y + 20, 'B', 22, '#f2f7ff', 'start', 600) +
        label(c.x, c.y - 14, 'C', 22, '#f2f7ff', 'middle', 600) +
        line(a.x, 494, b.x, 494, true) +
        label(335, 525, 'b', 24, '#f6cc80', 'middle', 600) +
        label(c.x + 15, (c.y + a.y) / 2, 'h', 24, '#f6cc80', 'start', 600);
      panel = formulaPanel('AREA', '½ × b × h', [
        'Base = b',
        'Perpendicular height = h',
        'Angle sum = 180°',
      ]);
      note = 'Height is perpendicular to the chosen base.';
      break;
    }
    case 'circle':
      title = 'Circle';
      body =
        '<circle cx="330" cy="320" r="175" fill="url(#plane)" stroke="#a6e9f6" stroke-width="3"/><circle cx="330" cy="320" r="4" fill="#f6cc80"/>' +
        line(330, 320, 497, 320, true) +
        label(414, 307, 'r', 24, '#f6cc80');
      panel = formulaPanel('AREA', 'A = πr²', [
        'Radius = r',
        'Diameter = 2r',
        'Circumference = 2πr',
      ]);
      note = 'The radius joins the centre to any point on the circle.';
      break;
    case 'rectangle':
      title = variant === 'square' ? 'Square' : 'Rectangle';
      {
        const w = variant === 'square' ? 280 : 370;
        body =
          '<rect x="150" y="195" width="' +
          w +
          '" height="280" fill="url(#plane)" stroke="#a5e3f3" stroke-width="3"/>' +
          line(150, 500, 150 + w, 500, true) +
          label(150 + w / 2, 530, variant === 'square' ? 'a' : 'l', 24, '#f6cc80', 'middle') +
          line(128, 195, 128, 475, true) +
          label(110, 337, variant === 'square' ? 'a' : 'b', 24, '#f6cc80', 'end');
      }
      panel =
        variant === 'square'
          ? formulaPanel('AREA', 'A = a²', ['Side = a', 'Perimeter = 4a'])
          : formulaPanel('AREA', 'A = l × b', [
              'Length = l',
              'Breadth = b',
              'Perimeter = 2(l + b)',
            ]);
      note = 'All four interior angles are right angles.';
      break;
    default:
      return null;
  }
  return frame(
    title,
    body + panel + label(44, 598, note, 17, '#93b5c9'),
    'geometry',
    'GEOMETRY / MENSURATION',
  );
}

function compileScene(title: string, raw: unknown): string | null {
  let scene: Rec | null;
  try {
    scene = obj(typeof raw === 'string' && raw.length <= 24000 ? JSON.parse(raw) : raw);
  } catch {
    return null;
  }
  if (
    !scene ||
    !Array.isArray(scene.elements) ||
    scene.elements.length < 1 ||
    scene.elements.length > 100
  )
    return null;
  const pieces: string[] = [];
  let drawable = 0;
  for (const item of scene.elements) {
    const e = obj(item);
    if (!e) return null;
    const k = e.kind;
    const n = (key: string, min = 0, max = 960): number | null =>
      typeof e[key] === 'number' &&
      Number.isFinite(e[key]) &&
      Number(e[key]) >= min &&
      Number(e[key]) <= max
        ? Number(e[key])
        : null;
    const x = n('x'),
      y = n('y', 0, H),
      fill = color(e.tone),
      stroke = color(e.stroke ?? 'muted');
    if (k === 'rect') {
      const w = n('w', 1),
        h = n('h', 1, H);
      if (x === null || y === null || w === null || h === null || x + w > W || y + h > H)
        return null;
      pieces.push(
        '<rect x="' +
          x +
          '" y="' +
          y +
          '" width="' +
          w +
          '" height="' +
          h +
          '" rx="12" fill="' +
          fill +
          '" fill-opacity=".18" stroke="' +
          stroke +
          '" stroke-width="2"/>',
      );
      drawable++;
    } else if (k === 'ellipse' || k === 'circle') {
      const rx = n(k === 'circle' ? 'r' : 'rx', 1),
        ry = k === 'circle' ? rx : n('ry', 1, H);
      if (
        x === null ||
        y === null ||
        rx === null ||
        ry === null ||
        x - rx < 0 ||
        x + rx > W ||
        y - ry < 0 ||
        y + ry > H
      )
        return null;
      pieces.push(
        '<ellipse cx="' +
          x +
          '" cy="' +
          y +
          '" rx="' +
          rx +
          '" ry="' +
          ry +
          '" fill="' +
          fill +
          '" fill-opacity=".24" stroke="' +
          stroke +
          '" stroke-width="2"/>',
      );
      drawable++;
    } else if (k === 'line') {
      const x2 = n('x2'),
        y2 = n('y2', 0, H);
      if (x === null || y === null || x2 === null || y2 === null) return null;
      pieces.push(
        '<line x1="' +
          x +
          '" y1="' +
          y +
          '" x2="' +
          x2 +
          '" y2="' +
          y2 +
          '" stroke="' +
          (e.arrow ? '#f6cc80' : stroke) +
          '" stroke-width="2.5"' +
          (e.arrow ? ' marker-end="url(#arrow)"' : '') +
          (e.dashed ? ' stroke-dasharray="7 5"' : '') +
          '/>',
      );
      drawable++;
    } else if (k === 'text') {
      const value = str(e.text),
        size = e.size === undefined ? 20 : n('size', 12, 42);
      if (x === null || y === null || !value || size === null) return null;
      pieces.push(
        label(
          x,
          y,
          value,
          size,
          color(e.tone ?? 'white'),
          e.align === 'start' ? 'start' : e.align === 'end' ? 'end' : 'middle',
          e.bold ? 600 : 400,
        ),
      );
    } else if (k === 'polygon' || k === 'polyline') {
      if (!Array.isArray(e.points) || e.points.length < 2 || e.points.length > 80) return null;
      const points: string[] = [];
      for (const pt of e.points) {
        if (
          !Array.isArray(pt) ||
          pt.length !== 2 ||
          pt.some((v) => typeof v !== 'number' || !Number.isFinite(v)) ||
          pt[0] < 0 ||
          pt[0] > W ||
          pt[1] < 0 ||
          pt[1] > H
        )
          return null;
        points.push(pt[0] + ',' + pt[1]);
      }
      pieces.push(
        '<' +
          k +
          ' points="' +
          points.join(' ') +
          '" fill="' +
          (k === 'polygon' ? fill : 'none') +
          '" fill-opacity=".25" stroke="' +
          stroke +
          '" stroke-width="2.5" stroke-linejoin="round"/>',
      );
      drawable++;
    } else if (k === 'path') {
      const d = str(e.d, 3000);
      if (!d || !/^[MmLlHhVvCcSsQqTtAaZz0-9.,+\-\s]+$/.test(d) || !/^M/i.test(d.trim()))
        return null;
      const numbers = d.match(/[-+]?(?:\d+\.?\d*|\.\d+)/g) ?? [];
      if (numbers.some((v) => !Number.isFinite(Number(v)) || Math.abs(Number(v)) > 2000))
        return null;
      pieces.push(
        '<path d="' +
          d +
          '" fill="' +
          (e.closed ? fill : 'none') +
          '" fill-opacity=".28" stroke="' +
          stroke +
          '" stroke-width="2.5" stroke-linejoin="round"/>',
      );
      drawable++;
    } else return null;
  }
  return drawable
    ? frame(title || 'Visual explanation', pieces.join(''), 'scene', 'IGRIS / VECTOR ILLUSTRATION')
    : null;
}

export function renderLocalIllustration(request: string): string | null {
  let data: Rec | null = null;
  if (request.trim().startsWith('{')) {
    try {
      data = obj(JSON.parse(request));
    } catch {
      return null;
    }
  }
  const title = str(data?.title, 100);
  if (data && data.scene_spec !== undefined && data.scene_spec !== null && data.scene_spec !== '')
    return compileScene(title, data.scene_spec);
  const spoken = str(data?.spoken_request, 12000);
  const q = (
    data
      ? spoken &&
        /\b(?:svg|diagram|draw|create|illustrate)\b/i.test(spoken) &&
        /\b(?:cylinder|cone|sphere|cuboid|cube|triangle|circle|rectangle|square)\b/i.test(spoken)
        ? spoken
        : [title, str(data.design, 12000)].join(' ')
      : request
  ).toLowerCase();
  // Only an unambiguous single canonical shape is eligible for the geometry shortcut.
  // Specific measurements, composite figures, derivations and other custom requirements
  // must be handled by a model-planned scene or the general text illustrator.
  if (
    /\d(?!d\b)|\b(?:compare|inscribed|circumscribed|combined|composite|frustum|cross.section|net|deriv(?:e|ation)|proof|rotate|animation|cutaway|oblique|hollow|truncated|hemisphere|sector|segment|tangent|similar|congruent|pythagoras|pythagorean|trigonometry)\b/i.test(
      q,
    )
  )
    return null;
  const names = [
    ...new Set(
      (
        q.match(/\b(?:cylinder|cone|sphere|cuboid|cube|triangle|circle|rectangle|square)\b/g) ?? []
      ).map((s) => (s === 'cube' ? 'cuboid' : s === 'square' ? 'rectangle' : s)),
    ),
  ];
  if (names.length !== 1) return null;
  const shape = names[0]!;
  if (
    !data &&
    !/\b(?:draw|create|make|generate|render|show|design|illustrate|diagram|svg)\b/i.test(q)
  )
    return null;
  const variant =
    shape === 'triangle'
      ? /\bequilateral\b/.test(q)
        ? 'equilateral'
        : /\bisosceles\b/.test(q)
          ? 'isosceles'
          : /\bright(?:[- ]angled)?\b/.test(q)
            ? 'right'
            : 'scalene'
      : shape === 'cuboid' && /\bcube\b/.test(q)
        ? 'cube'
        : shape === 'rectangle' && /\bsquare\b/.test(q)
          ? 'square'
          : '';
  return geometry(shape, variant);
}
