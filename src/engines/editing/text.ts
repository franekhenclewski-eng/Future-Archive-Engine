/**
 * Text metrics with the exact font files used for rendering (opentype.js).
 * libass sizes fonts so that (winAscent + winDescent) equals the ASS font
 * size; we reproduce that to predict on-screen text boxes for layout and QC.
 */
import path from 'node:path';
import opentype from 'opentype.js';
import { paths } from '../../core/paths.js';

const cache = new Map<string, opentype.Font>();

export function loadFont(file: string): opentype.Font {
  let f = cache.get(file);
  if (!f) {
    f = opentype.loadSync(path.join(paths.fonts, file));
    cache.set(file, f);
  }
  return f;
}

/** Family name libass/fontconfig will match for this file. */
export function fontFamily(file: string): string {
  const f = loadFont(file);
  return f.names.fontFamily?.en ?? Object.values(f.names.fontFamily ?? {})[0] ?? 'sans-serif';
}

function cellHeightUnits(f: opentype.Font): number {
  const os2 = f.tables.os2 as { usWinAscent?: number; usWinDescent?: number } | undefined;
  const win = os2?.usWinAscent && os2?.usWinDescent ? os2.usWinAscent + os2.usWinDescent : 0;
  const hhea = f.ascender - f.descender;
  return win || hhea;
}

/** Em size in pixels for an ASS font size. */
export function emPx(file: string, assSize: number): number {
  const f = loadFont(file);
  return (assSize * f.unitsPerEm) / cellHeightUnits(f);
}

/** Advance width (px) of a string rendered at ASS font size `assSize` with optional letter spacing (px per char). */
export function textWidth(file: string, text: string, assSize: number, spacing = 0): number {
  const f = loadFont(file);
  return f.getAdvanceWidth(text, emPx(file, assSize), { kerning: true }) + spacing * Math.max(0, text.length - 1);
}

/** Greedy word wrap to a maximum pixel width. */
export function wrap(file: string, text: string, assSize: number, maxWidth: number, spacing = 0): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const cand = line ? `${line} ${w}` : w;
    if (line && textWidth(file, cand, assSize, spacing) > maxWidth) {
      lines.push(line);
      line = w;
    } else line = cand;
  }
  if (line) lines.push(line);
  return lines;
}
