import { describe, it, expect } from 'vitest';
import { extractPptxSlides } from '../../../apps/desktop-hud/src/main/document-reader.js';

/** Build a minimal valid ZIP archive using only stored (uncompressed) entries,
 *  which `readZipEntries` understands. Enough for `extractPptxSlides` to locate
 *  `ppt/slides/slideN.xml` parts without PowerPoint or a real OOXML toolchain. */
function buildStoredZip(entries: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(entries)) {
    const dataBuf = Buffer.from(data, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 8);
    lfh.writeUInt16LE(0, 10); // stored
    lfh.writeUInt32LE(0, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    parts.push(lfh, nameBuf, dataBuf);

    const cdfh = Buffer.alloc(46);
    cdfh.writeUInt32LE(0x02014b50, 0);
    cdfh.writeUInt16LE(20, 4);
    cdfh.writeUInt16LE(20, 6);
    cdfh.writeUInt16LE(0, 8);
    cdfh.writeUInt16LE(0, 10); // compression method (stored)
    cdfh.writeUInt32LE(0, 12); // time/date
    cdfh.writeUInt32LE(0, 16); // crc
    cdfh.writeUInt32LE(dataBuf.length, 20); // compressed size
    cdfh.writeUInt32LE(dataBuf.length, 24); // uncompressed size
    cdfh.writeUInt16LE(nameBuf.length, 28);
    cdfh.writeUInt16LE(0, 30);
    cdfh.writeUInt16LE(0, 32);
    cdfh.writeUInt16LE(0, 34);
    cdfh.writeUInt16LE(0, 36);
    cdfh.writeUInt32LE(0, 38);
    cdfh.writeUInt32LE(offset, 42);
    central.push(cdfh, nameBuf);
    offset += lfh.length + nameBuf.length + dataBuf.length;
  }
  const centralData = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  const count = Object.keys(entries).length;
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralData.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, centralData, eocd]);
}

function slideXml(slide: { title: string; body?: string }): string {
  const body = slide.body
    ? `<p:sp><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${slide.body}</a:t></a:r></a:p></p:txBody></p:sp>`
    : '';
  return `<?xml version="1.0"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${slide.title}</a:t></a:r></a:p></p:txBody></p:sp>
    ${body}
  </p:spTree></p:cSld>
</p:sld>`;
}

const deck = buildStoredZip({
  '[Content_Types].xml': '<?xml version="1.0"?><Types/>',
  'ppt/presentation.xml': '<?xml version="1.0"?><p:presentation/>',
  'ppt/slides/slide1.xml': slideXml({ title: 'First slide', body: 'Alpha point one' }),
  'ppt/slides/slide2.xml': slideXml({ title: 'Second slide' }),
  'ppt/slides/slide3.xml': slideXml({ title: 'Third slide', body: 'Gamma point' }),
});

describe('extractPptxSlides', () => {
  it('reads slide count, titles, body text and shape counts without PowerPoint', () => {
    const { slides } = extractPptxSlides(deck);
    expect(slides).toHaveLength(3);
    expect(slides[0]).toMatchObject({ index: 1, title: 'First slide', shapes: 2 });
    expect(slides[0]!.text).toContain('Alpha point one');
    expect(slides[1]!).toMatchObject({ index: 2, title: 'Second slide' });
    expect(slides[2]!).toMatchObject({
      index: 3,
      title: 'Third slide',
      text: expect.stringContaining('Gamma point'),
    });
  });

  it('orders slides by slide number regardless of map iteration order', () => {
    const shuffled = buildStoredZip({
      '[Content_Types].xml': '<?xml version="1.0"?><Types/>',
      'ppt/presentation.xml': '<?xml version="1.0"?><p:presentation/>',
      'ppt/slides/slide2.xml': slideXml({ title: 'B' }),
      'ppt/slides/slide1.xml': slideXml({ title: 'A' }),
    });
    const { slides } = extractPptxSlides(shuffled);
    expect(slides.map((s) => s.title)).toEqual(['A', 'B']);
  });

  it('returns an empty deck for an archive without slide parts', () => {
    const empty = buildStoredZip({
      '[Content_Types].xml': '<?xml version="1.0"?><Types/>',
      'ppt/presentation.xml': '<?xml version="1.0"?><p:presentation/>',
    });
    expect(extractPptxSlides(empty).slides).toEqual([]);
  });

  it('throws on a non-ZIP buffer', () => {
    expect(() => extractPptxSlides(Buffer.from('not a zip'))).toThrow(/Not a ZIP archive/);
  });
});
