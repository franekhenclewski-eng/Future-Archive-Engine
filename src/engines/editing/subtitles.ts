/**
 * Captions + archive graphics as an ASS script (rendered by libass in FFmpeg).
 *
 * - Captions follow the REAL narration timing (from the audio engine), are
 *   chunked into short readable phrases and wrapped by measured pixel width.
 * - Archive overlays (header, timestamp, location card, file stamp, end card)
 *   use the mono typeface and fade in/out.
 * - Every event gets a predicted bounding box (layout.json) which Quality
 *   Control checks against the platform safe area.
 */
import type { ProductionSpec, Overlay } from '../../core/schema.js';
import type { Timeline } from '../../core/timeline.js';
import { palette, safeArea, typography } from '../../core/style.js';
import type { PlacedLine } from '../audio/index.js';
import { fontFamily, textWidth, wrap } from './text.js';

export interface LayoutBox {
  kind: string;
  text: string;
  start: number;
  end: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SubtitleBuild {
  ass: string;
  srt: string;
  boxes: LayoutBox[];
}

const CAPTION_MAX_W = safeArea.right - safeArea.left - 40;
const CAPTION_BOTTOM = 1415;
const CAPTION_X = Math.round((safeArea.left + safeArea.right) / 2);

/** #RRGGBB → ASS &HAABBGGRR */
function assColor(hex: string, alpha = 0): string {
  const h = hex.replace('#', '');
  const [r, g, b] = [h.slice(0, 2), h.slice(2, 4), h.slice(4, 6)];
  return `&H${alpha.toString(16).padStart(2, '0').toUpperCase()}${b}${g}${r}`.toUpperCase();
}

function ts(sec: number): string {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

function srtTs(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
}

const escapeAss = (s: string) => s.replace(/\\/g, '\\\\').replace(/\{/g, '(').replace(/\}/g, ')');

/** Split a narration line into caption chunks of at most `maxLines` wrapped lines. */
export function chunkCaption(text: string, maxLines = 2): string[][] {
  const file = typography.caption.file;
  const size = typography.caption.size;
  // first split at sentence/phrase punctuation, then wrap each phrase; a colon, point or comma between two digits
  // (03:54, 3.5, 1,200) is part of the number, not a break
  const phrases = text
    .match(/(?:[^.!?;:,—]|(?<=\d)[.:,](?=\d))+[.!?;:,—]*\s*/g)
    ?.map((p) => p.trim())
    .filter(Boolean) ?? [text];
  const chunks: string[][] = [];
  let current: string[] = [];
  for (const p of phrases) {
    const lines = wrap(file, p, size, CAPTION_MAX_W);
    if (current.length && current.length + lines.length <= maxLines && !/[.!?]$/.test(current[current.length - 1])) {
      // merge short phrase into the same caption if it fits on the same last line
      const merged = wrap(file, `${current.join(' ')} ${p}`, size, CAPTION_MAX_W);
      if (merged.length <= maxLines) {
        current = merged;
        continue;
      }
    }
    if (current.length) chunks.push(current);
    for (let i = 0; i < lines.length; i += maxLines) {
      const part = lines.slice(i, i + maxLines);
      if (i + maxLines < lines.length) chunks.push(part);
      else current = part;
    }
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/** Highlight tokens that carry the twist (years, numbers) in the practical-amber accent. */
function accent(line: string): string {
  return escapeAss(line).replace(/(\d(?:[\d/.,:]*\d)?)/g, `{\\1c${assColor(palette.sodiumAmber)}}$1{\\1c${assColor(typography.caption.color)}}`);
}

function header(spec: ProductionSpec): string {
  const cap = typography.caption;
  const lab = typography.label;
  const bold = typography.labelBold;
  const title = typography.title;
  const black = assColor('#0b0c0d');
  const styles = [
    // Name, Fontname, Fontsize, Primary, Secondary, Outline, Back, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
    `Style: Caption,${fontFamily(cap.file)},${cap.size},${assColor(cap.color)},${assColor(cap.color)},${black},${assColor('#000000', 0x70)},0,0,0,0,100,100,0,0,1,${cap.outline},1.5,2,0,0,0,1`,
    `Style: Label,${fontFamily(lab.file)},${lab.size},${assColor(lab.color)},${assColor(lab.color)},${black},${assColor('#000000', 0x80)},0,0,0,0,100,100,1,0,1,2,0,7,0,0,0,1`,
    `Style: LabelBold,${fontFamily(bold.file)},${bold.size},${assColor(bold.color)},${assColor(bold.color)},${black},${assColor('#000000', 0x80)},-1,0,0,0,100,100,1,0,1,2,0,7,0,0,0,1`,
    `Style: Title,${fontFamily(title.file)},${title.size},${assColor(title.color)},${assColor(title.color)},${black},${assColor('#000000', 0x80)},-1,0,0,0,100,100,2,0,1,3,0,7,0,0,0,1`,
    `Style: Stamp,${fontFamily(lab.file)},26,${assColor(palette.paperWhite)},${assColor(palette.paperWhite)},${assColor('#101214', 0x40)},${assColor('#000000', 0x80)},0,0,0,0,100,100,1,0,3,10,0,8,0,0,0,1`,
  ];
  return [
    '[Script Info]',
    `Title: ${spec.title}`,
    'ScriptType: v4.00+',
    `PlayResX: ${spec.format.width}`,
    `PlayResY: ${spec.format.height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.709',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styles,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].join('\n');
}

/**
 * Start times of caption chunks inside a narration line. Boundaries are first estimated from the
 * text share of each chunk, then snapped to the nearest real pause in the voice (detected in the
 * narration audio) when one lies within 0.45 s — so a caption changes when the narrator breathes.
 */
export function chunkTimes(start: number, end: number, weights: number[], pauses: Array<[number, number]>): number[] {
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const out = [start];
  let acc = 0;
  for (let i = 0; i < weights.length - 1; i++) {
    acc += weights[i];
    const est = start + ((end - start) * acc) / sum;
    let best = est;
    let dist = 0.45;
    for (const [ps, pe] of pauses) {
      const mid = start + (ps + pe) / 2;
      if (Math.abs(mid - est) < dist && mid > out[out.length - 1] + 0.3) ((best = start + pe - 0.03), (dist = Math.abs(mid - est)));
    }
    out.push(Math.max(best, out[out.length - 1] + 0.3));
  }
  return out;
}

export function buildSubtitles(spec: ProductionSpec, timeline: Timeline, lines: PlacedLine[]): SubtitleBuild {
  const events: string[] = [];
  const boxes: LayoutBox[] = [];
  const srt: string[] = [];
  const total = timeline.duration;
  const ev = (layer: number, start: number, end: number, style: string, text: string) => {
    events.push(`Dialogue: ${layer},${ts(start)},${ts(Math.min(end, total))},${style},,0,0,0,,${text}`);
  };

  // ---------------------------------------------------------------- captions
  const cap = typography.caption;
  let srtIndex = 1;
  for (const l of lines) {
    const chunks = chunkCaption(l.text);
    const times = chunkTimes(
      l.start,
      l.end,
      chunks.map((c) => c.join(' ').length),
      l.pauses ?? [],
    );
    chunks.forEach((c, i) => {
      const start = times[i];
      // hold the last chunk slightly after the voice ends (reading time), never into the next line
      const end = i === chunks.length - 1 ? Math.min(l.end + 0.35, l.windowEnd) : times[i + 1];
      ev(10, start, end, 'Caption', `{\\an2\\pos(${CAPTION_X},${CAPTION_BOTTOM})\\fad(70,90)}${c.map(accent).join('\\N')}`);
      const w = Math.max(...c.map((x) => textWidth(cap.file, x, cap.size))) + cap.outline * 2;
      const h = c.length * cap.size + cap.outline * 2;
      boxes.push({ kind: 'caption', text: c.join(' / '), start, end, x: CAPTION_X - w / 2, y: CAPTION_BOTTOM - h + cap.outline, w, h });
      srt.push(`${srtIndex++}\n${srtTs(start)} --> ${srtTs(end)}\n${c.join('\n')}\n`);
    });
  }

  // ---------------------------------------------------------------- overlays
  for (const [i, shot] of spec.shots.entries()) {
    const base = timeline.shots[i].start;
    for (const o of shot.overlays) addOverlay(o, base + o.at, base + o.at + o.duration);
  }

  function addOverlay(o: Overlay, start: number, end: number) {
    const lab = typography.label;
    const bold = typography.labelBold;
    const title = typography.title;
    const L = safeArea.left;
    const R = safeArea.right;
    const T = safeArea.top;
    switch (o.kind) {
      case 'archive-header': {
        const dot = `{\\1c${assColor(palette.alarmRed)}}●{\\1c${assColor(bold.color)}} `;
        ev(5, start, end, 'LabelBold', `{\\an7\\pos(${L},${T})\\fad(400,400)}${dot}${escapeAss(o.text)}`);
        const w1 = textWidth(bold.file, `● ${o.text}`, bold.size, 1);
        boxes.push({ kind: o.kind, text: o.text, start, end, x: L, y: T, w: w1, h: bold.size });
        if (o.sub) {
          ev(5, start, end, 'Label', `{\\an7\\pos(${L + textWidth(bold.file, '● ', bold.size, 1)},${T + bold.size + 6})\\fad(400,400)\\alpha&H30&}${escapeAss(o.sub)}`);
          boxes.push({ kind: o.kind + '-sub', text: o.sub, start, end, x: L, y: T + bold.size + 6, w: textWidth(lab.file, o.sub, lab.size, 1), h: lab.size });
        }
        break;
      }
      case 'timestamp': {
        ev(5, start, end, 'Label', `{\\an9\\pos(${R},${T})\\fad(150,300)}${escapeAss(o.text)}`);
        const w = textWidth(lab.file, o.text, lab.size, 1);
        boxes.push({ kind: o.kind, text: o.text, start, end, x: R - w, y: T, w, h: lab.size });
        break;
      }
      case 'location-card':
      case 'title-card': {
        const y = 1010;
        const lines = wrap(title.file, o.text, 54, R - L - 30, 2);
        ev(6, start, end, 'Title', `{\\an7\\pos(${L + 26},${y})\\fs54\\fad(350,450)}${lines.map(escapeAss).join('\\N')}`);
        const tw = Math.max(...lines.map((x) => textWidth(title.file, x, 54, 2)));
        boxes.push({ kind: o.kind, text: o.text, start, end, x: L + 26, y, w: tw, h: lines.length * 54 });
        let h = lines.length * 54;
        if (o.sub) {
          const sy = y + h + 14;
          const sl = wrap(lab.file, o.sub, 28, R - L - 30, 1);
          ev(6, start + 0.15, end, 'Label', `{\\an7\\pos(${L + 26},${sy})\\fs28\\fad(350,450)\\1c${assColor(palette.sodiumAmber)}}${sl.map(escapeAss).join('\\N')}`);
          const sw = Math.max(...sl.map((x) => textWidth(lab.file, x, 28, 1)));
          boxes.push({ kind: o.kind + '-sub', text: o.sub, start, end, x: L + 26, y: sy, w: sw, h: sl.length * 28 });
          h += 14 + sl.length * 28;
        }
        // amber rule to the left of the card
        ev(
          6,
          start,
          end,
          'Label',
          `{\\an7\\pos(${L},${y + 4})\\p1\\bord0\\shad0\\1c${assColor(palette.sodiumAmber)}\\fad(350,450)}m 0 0 l 6 0 l 6 ${Math.round(h - 4)} l 0 ${Math.round(h - 4)}{\\p0}`,
        );
        break;
      }
      case 'file-stamp': {
        const cx = Math.round((L + R) / 2);
        const y = T + 120;
        const lines = wrap(lab.file, o.text, 26, R - L - 60, 1);
        ev(6, start, end, 'Stamp', `{\\an8\\pos(${cx},${y})\\fad(200,300)}${lines.map(escapeAss).join('\\N')}`);
        const w = Math.max(...lines.map((x) => textWidth(lab.file, x, 26, 1))) + 20;
        boxes.push({ kind: o.kind, text: o.text, start, end, x: cx - w / 2, y: y - 10, w, h: lines.length * 26 + 20 });
        break;
      }
      case 'end-card': {
        const cx = Math.round((L + R) / 2);
        // lower third of the safe area: the end card must never cover the evidence framed in the shot
        const y = 1180;
        const lines = wrap(title.file, o.text, 52, R - L - 40, 2);
        ev(7, start, end, 'Title', `{\\an8\\pos(${cx},${y})\\fs52\\fad(500,0)}${lines.map(escapeAss).join('\\N')}`);
        const tw = Math.max(...lines.map((x) => textWidth(title.file, x, 52, 2)));
        boxes.push({ kind: o.kind, text: o.text, start, end, x: cx - tw / 2, y, w: tw, h: lines.length * 52 });
        if (o.sub) {
          const sy = y + lines.length * 52 + 30;
          ev(7, start + 0.35, end, 'LabelBold', `{\\an8\\pos(${cx},${sy})\\fad(400,0)\\1c${assColor(palette.alarmRed)}}${escapeAss(o.sub)}`);
          const sw = textWidth(bold.file, o.sub, bold.size, 1);
          boxes.push({ kind: o.kind + '-sub', text: o.sub, start, end, x: cx - sw / 2, y: sy, w: sw, h: bold.size });
        }
        break;
      }
    }
  }

  for (const b of boxes) b.end = Math.min(b.end, total);
  return { ass: header(spec) + '\n' + events.join('\n') + '\n', srt: srt.join('\n'), boxes };
}
