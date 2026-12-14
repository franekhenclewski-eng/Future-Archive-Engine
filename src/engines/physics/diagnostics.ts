/**
 * Diagnostics: small SVG line plots of a simulation (energy, cloth strain, any per-sample series) and a plain-text
 * contact summary. Colours come from the Visual Bible palette (src/core/style.ts): phosphor green is measurement,
 * alarm red a threshold, sodium amber and cold moon secondary series.
 */
import { palette } from '../../core/style.js';
import type { SimulationResult } from './contracts.js';

export interface Series {
  label: string;
  t: number[];
  y: number[];
}

const SERIES_COLOURS = [palette.phosphorGreen, palette.sodiumAmber, palette.coldMoon, palette.snow];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt = (v: number) => (Math.abs(v) >= 1000 || (Math.abs(v) < 0.01 && v !== 0) ? v.toExponential(2) : v.toPrecision(3));

/** One plot: series against time, optional horizontal threshold line. Pure: same input, same SVG text. */
export function linePlot(title: string, series: Series[], o: { unit?: string; threshold?: { value: number; label: string }; width?: number; height?: number } = {}): string {
  const W = o.width ?? 640;
  const H = o.height ?? 260;
  const m = { l: 64, r: 16, t: 28, b: 36 };
  const ts = series.flatMap((s) => s.t);
  const ys = series.flatMap((s) => s.y).filter(Number.isFinite);
  if (o.threshold) ys.push(o.threshold.value);
  const t0 = Math.min(...ts, 0);
  const t1 = Math.max(...ts, t0 + 1e-9);
  let y0 = Math.min(...ys, 0);
  let y1 = Math.max(...ys, 0);
  if (y1 - y0 < 1e-12) {
    y0 -= 1;
    y1 += 1;
  }
  const pad = (y1 - y0) * 0.05;
  y0 -= pad;
  y1 += pad;
  const X = (t: number) => m.l + ((t - t0) / (t1 - t0)) * (W - m.l - m.r);
  const Y = (y: number) => H - m.b - ((y - y0) / (y1 - y0)) * (H - m.t - m.b);
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="monospace" font-size="11">`);
  out.push(`<rect width="${W}" height="${H}" fill="${palette.graphite}"/>`);
  out.push(`<text x="${m.l}" y="18" fill="${palette.paperWhite}">${esc(title)}${o.unit ? ` (${esc(o.unit)})` : ''}</text>`);
  out.push(`<line x1="${m.l}" y1="${H - m.b}" x2="${W - m.r}" y2="${H - m.b}" stroke="${palette.steel}"/>`);
  out.push(`<line x1="${m.l}" y1="${m.t}" x2="${m.l}" y2="${H - m.b}" stroke="${palette.steel}"/>`);
  for (const v of [y0 + pad, (y0 + y1) / 2, y1 - pad]) out.push(`<text x="${m.l - 4}" y="${Y(v) + 4}" text-anchor="end" fill="${palette.concreteLight}">${fmt(v)}</text>`);
  out.push(`<text x="${m.l}" y="${H - 12}" fill="${palette.concreteLight}">${fmt(t0)} s</text>`);
  out.push(`<text x="${W - m.r}" y="${H - 12}" text-anchor="end" fill="${palette.concreteLight}">${fmt(t1)} s</text>`);
  if (o.threshold) {
    const y = Y(o.threshold.value);
    out.push(`<line x1="${m.l}" y1="${y}" x2="${W - m.r}" y2="${y}" stroke="${palette.alarmRed}" stroke-dasharray="4 3"/>`);
    out.push(`<text x="${W - m.r}" y="${y - 4}" text-anchor="end" fill="${palette.alarmRed}">${esc(o.threshold.label)}</text>`);
  }
  series.forEach((s, k) => {
    const pts = s.t.map((t, i) => (Number.isFinite(s.y[i]) ? `${X(t).toFixed(1)},${Y(s.y[i]).toFixed(1)}` : '')).filter(Boolean);
    const c = SERIES_COLOURS[k % SERIES_COLOURS.length];
    out.push(`<polyline fill="none" stroke="${c}" stroke-width="1.5" points="${pts.join(' ')}"/>`);
    out.push(`<text x="${W - m.r - 4}" y="${m.t + 12 + 13 * k}" text-anchor="end" fill="${c}">${esc(s.label)}</text>`);
  });
  out.push('</svg>');
  return out.join('\n') + '\n';
}

/** Standard plots of a result: total energy (when recorded) and cloth strain per sheet. */
export function resultPlots(r: SimulationResult, o: { strainLimit?: number } = {}): Record<string, string> {
  const plots: Record<string, string> = {};
  const t = r.samples.map((s) => s.t);
  if (r.samples.length && r.samples[0].kinetic !== undefined) {
    const ke = r.samples.map((s) => s.kinetic ?? NaN);
    const pe = r.samples.map((s) => s.potential ?? NaN);
    const pe0 = pe[0];
    plots['energy.svg'] = linePlot(
      `${r.id}: energy`,
      [
        { label: 'kinetic', t, y: ke },
        { label: 'potential − initial', t, y: pe.map((p) => p - pe0) },
        { label: 'total − initial', t, y: ke.map((k, i) => k + pe[i] - (ke[0] + pe0)) },
      ],
      { unit: 'J' },
    );
  }
  for (const c of r.cloths) {
    plots[`strain-${c.id}.svg`] = linePlot(`${r.id}: ${c.id} max structural strain`, [{ label: c.id, t, y: c.maxStrain.map((x) => x * 100) }], {
      unit: '%',
      threshold: o.strainLimit !== undefined ? { value: o.strainLimit * 100, label: `P12 limit ${(o.strainLimit * 100).toFixed(0)} %` } : undefined,
    });
  }
  return plots;
}

/** Contact pairs as aligned text lines, deepest first. */
export function contactTable(r: SimulationResult, limit = 20): string {
  const rows = [...r.contacts].sort((a, b) => b.maxPenetration - a.maxPenetration).slice(0, limit);
  const lines = ['pair'.padEnd(36) + 'first s'.padStart(9) + 'last s'.padStart(9) + 'max pen mm'.padStart(12) + 'last pen mm'.padStart(13) + 'steps'.padStart(8)];
  for (const p of rows)
    lines.push(
      `${p.a} – ${p.b}`.padEnd(36) +
        p.first.toFixed(3).padStart(9) +
        p.last.toFixed(3).padStart(9) +
        (p.maxPenetration * 1000).toFixed(2).padStart(12) +
        (p.lastPenetration * 1000).toFixed(2).padStart(13) +
        String(p.steps).padStart(8),
    );
  return lines.join('\n') + '\n';
}
