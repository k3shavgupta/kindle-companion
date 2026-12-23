// Writes the generated fixture books next to the hand-written ones.
import fs from 'node:fs';
import path from 'node:path';
import { makeEpub, makePdf, PDF_PAGES } from './fixtures-lib.js';

const dir = path.resolve(import.meta.dirname, '..', 'fixtures');
fs.mkdirSync(path.join(dir, 'books'), { recursive: true });
fs.mkdirSync(path.join(dir, 'invalid'), { recursive: true });
fs.writeFileSync(path.join(dir, 'books', 'the-river-atlas.epub'), makeEpub());
fs.writeFileSync(path.join(dir, 'books', 'water-at-home.pdf'), makePdf(PDF_PAGES, 'Water at Home'));
fs.writeFileSync(path.join(dir, 'invalid', 'drm-protected.epub'), makeEpub({ drm: true }));
console.log('Fixtures written to', dir);
