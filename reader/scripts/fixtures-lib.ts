// Builders for small, synthetic test books (EPUB 3, DRM-flagged EPUB, text PDF).
// Used by tests and by `npm run fixtures`, which writes them to fixtures/books.
import { strToU8, zipSync } from 'fflate';

const xhtml = (title: string, paras: string[]) =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}</h1>${paras
    .map((p) => `<p>${p}</p>`)
    .join('')}<script>alert(1)</script></body></html>`;

export function makeEpub(opts: { drm?: boolean } = {}): Uint8Array {
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ),
    'OEBPS/content.opf': strToU8(`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">urn:uuid:fixture-river</dc:identifier><dc:title>The River Atlas</dc:title><dc:creator>Fixture Press</dc:creator><dc:language>en</dc:language></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="c1" href="text/one.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="text/two.xhtml" media-type="application/xhtml+xml"/></manifest>
<spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`),
    'OEBPS/nav.xhtml': strToU8(
      '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="text/one.xhtml">Sources of Rivers</a></li><li><a href="text/two.xhtml">Deltas</a></li></ol></nav></body></html>',
    ),
    'OEBPS/text/one.xhtml': strToU8(
      xhtml('Sources of Rivers', [
        'The Ganga begins at the Gangotri glacier, where meltwater gathers into the Bhagirathi stream.',
        'Rivers carry sediment downhill, and that sediment slowly builds the plains that feed millions of people.',
      ]),
    ),
    'OEBPS/text/two.xhtml': strToU8(
      xhtml('Deltas', ['A delta forms where a river slows down at the sea and drops its sediment in a fan of channels.', 'The Sundarbans is part of the largest delta in the world.']),
    ),
  };
  if (opts.drm) {
    files['META-INF/encryption.xml'] = strToU8(
      '<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:CipherData><enc:CipherReference URI="OEBPS/text/one.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>',
    );
  }
  return zipSync(files as Parameters<typeof zipSync>[0]);
}

// A valid one-font PDF with real text objects, one page per entry.
export function makePdf(pages: string[][], title = 'Fixture PDF'): Uint8Array {
  const objs: string[] = [];
  const add = (s: string) => objs.push(s) - 0; // returns new length = object number
  const pageIds: number[] = [];
  add('<< /Type /Catalog /Pages 2 0 R >>'); // 1
  add('PAGES_PLACEHOLDER'); // 2
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'); // 3
  for (const lines of pages) {
    const esc = (t: string) => t.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const stream = `BT /F1 12 Tf 14 TL 50 780 Td ${lines.map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`;
    const contentId = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    pageIds.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`));
  }
  const infoId = add(`<< /Title (${title}) /Author (Fixture Author) >>`);
  objs[1] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

export const PDF_PAGES = [
  [
    'Chapter One. Water budgets.',
    'A household water budget lists every use of water in a day: drinking, cooking, washing and cleaning.',
    'Most homes use more water for washing clothes than for cooking, which surprises many people.',
    'Rainwater harvesting can cover a large share of the washing load during the monsoon months.',
  ],
  [
    'Chapter Two. Storage.',
    'A rooftop tank should be cleaned twice a year and covered to keep out leaves and mosquitoes.',
    'Underground sumps stay cooler, which slows the growth of algae in stored water.',
    'Simple sand filters remove most visible dirt but do not make water safe to drink without boiling.',
  ],
];
