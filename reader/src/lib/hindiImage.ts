// Server-rendered PNG fallback for Devanagari text, for Kindle firmware
// whose browser cannot shape Hindi correctly. resvg shapes text with a
// HarfBuzz port, so conjuncts and matras render properly given a font.
import { Resvg } from '@resvg/resvg-js';
import fs from 'node:fs';
import { esc } from './html.js';

// Fonts searched in order: Docker image (fonts-noto-core), Ubuntu host, macOS dev machine.
const FONT_CANDIDATES = [
  { path: '/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf', family: 'Noto Sans Devanagari' },
  { path: '/usr/share/fonts/opentype/noto/NotoSansDevanagari-Regular.ttf', family: 'Noto Sans Devanagari' },
  { path: '/usr/share/fonts/truetype/noto/NotoSerifDevanagari-Regular.ttf', family: 'Noto Serif Devanagari' },
  { path: '/usr/share/fonts/truetype/freefont/FreeSerif.ttf', family: 'FreeSerif' },
  { path: '/System/Library/Fonts/Kohinoor.ttc', family: 'Kohinoor Devanagari' },
  { path: '/System/Library/Fonts/Supplemental/DevanagariMT.ttc', family: 'Devanagari MT' },
];

export function devanagariFont() {
  return FONT_CANDIDATES.find((f) => fs.existsSync(f.path)) ?? null;
}

// Greedy word wrap by estimated width (Devanagari averages ~0.6em per character).
function wrap(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\n+/)) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      if ((line + ' ' + word).trim().length > maxChars && line) {
        lines.push(line);
        line = word;
      } else line = (line + ' ' + word).trim();
    }
    if (line) lines.push(line);
    lines.push('');
  }
  return lines.slice(0, -1);
}

export function renderTextPng(text: string, opts: { width?: number; fontSize?: number } = {}): Buffer | null {
  const font = devanagariFont();
  if (!font) return null;
  const width = opts.width ?? 560;
  const size = opts.fontSize ?? 24;
  const lineH = Math.round(size * 1.6);
  const lines = wrap(text.slice(0, 3000), Math.floor(width / (size * 0.62)));
  const height = Math.max(lineH, lines.length * lineH + 12);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
<rect width="100%" height="100%" fill="#fff"/>
${lines.map((l, i) => `<text x="0" y="${(i + 1) * lineH - 8}" font-size="${size}" font-family="${esc(font.family)}" fill="#000">${esc(l)}</text>`).join('\n')}
</svg>`;
  const r = new Resvg(svg, { font: { fontFiles: [font.path], loadSystemFonts: false, defaultFontFamily: font.family }, background: '#ffffff' });
  return r.render().asPng();
}
