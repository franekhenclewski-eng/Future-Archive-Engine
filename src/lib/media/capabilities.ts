/**
 * What the configured ffmpeg can do: its encoders, filters and muxers, parsed from `ffmpeg -encoders`, `-filters` and
 * `-muxers` (the listings of ffmpeg 6.1; tests/capabilities.test.ts parses captured 6.1.1 output). The preflight checks
 * (src/pipeline/preflight.ts) compare them with what a run needs, so a missing encoder or filter is reported before the
 * render rather than at the stage that needs it.
 */
import { ffmpegBin, run } from './ffmpeg.js';

export type CapabilityKind = 'encoder' | 'filter' | 'muxer';

export interface FfmpegCapabilities {
  encoders: ReadonlySet<string>;
  filters: ReadonlySet<string>;
  muxers: ReadonlySet<string>;
}

/** The rows of a listing after its legend (the legend ends at a line of dashes). */
function rowsAfterLegend(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const end = lines.findIndex((l) => /^\s*-{2,}\s*$/.test(l));
  return end < 0 ? lines : lines.slice(end + 1);
}

/**
 * Encoder names of `ffmpeg -encoders`: rows of six flag characters (type V/A/S, then F, S, X, B, D or a dot), the
 * name and a description, after the legend.
 */
export function parseEncoders(text: string): string[] {
  const out: string[] = [];
  for (const row of rowsAfterLegend(text)) {
    const m = /^\s([VAS.][F.][S.][X.][B.][D.])\s+(\S+)\s/.exec(row);
    if (m && m[2] !== '=') out.push(m[2]);
  }
  return out;
}

/**
 * Filter names of `ffmpeg -filters`: rows of three flag characters (T, S, C or a dot), the name, the input and output
 * types (`V->V`, `A->N`, `|->A`, …) and a description. The legend has no type column, so it never matches.
 */
export function parseFilters(text: string): string[] {
  const out: string[] = [];
  for (const row of text.split(/\r?\n/)) {
    const m = /^\s([T.][S.][C.])\s+(\S+)\s+[AVN|]*->[AVN|]*\s/.exec(row);
    if (m) out.push(m[2]);
  }
  return out;
}

/**
 * Muxer names of `ffmpeg -muxers` (or of `-formats`, keeping the rows that can mux): rows of two flag characters
 * (`D` or a blank, `E` or a blank), the name (several names are separated by commas) and a description.
 */
export function parseMuxers(text: string): string[] {
  const out: string[] = [];
  for (const row of rowsAfterLegend(text)) {
    const m = /^\s([D. ])([E. ])\s(\S+)\s/.exec(row);
    if (m && m[2] === 'E' && m[3] !== '=') out.push(...m[3].split(',').filter(Boolean));
  }
  return out;
}

/** Capabilities from the three listings. */
export function parseCapabilities(listings: { encoders: string; filters: string; muxers: string }): FfmpegCapabilities {
  return { encoders: new Set(parseEncoders(listings.encoders)), filters: new Set(parseFilters(listings.filters)), muxers: new Set(parseMuxers(listings.muxers)) };
}

/** Whether `caps` has a capability of this kind and name. */
export function hasCapability(caps: FfmpegCapabilities, kind: CapabilityKind, name: string): boolean {
  return (kind === 'encoder' ? caps.encoders : kind === 'filter' ? caps.filters : caps.muxers).has(name);
}

const cache = new Map<string, Promise<FfmpegCapabilities>>();

/**
 * The capabilities of the configured ffmpeg (FAE_FFMPEG or `ffmpeg` on PATH), read once per binary and process. Fails
 * when ffmpeg cannot be started; a listing ffmpeg does not know is empty.
 */
export function ffmpegCapabilities(bin = ffmpegBin()): Promise<FfmpegCapabilities> {
  let caps = cache.get(bin);
  if (!caps) {
    caps = (async () => {
      const list = async (what: string) => (await run(bin, ['-hide_banner', `-${what}`], { allowFail: true })).stdout;
      const [encoders, filters, muxers] = await Promise.all([list('encoders'), list('filters'), list('muxers')]);
      return parseCapabilities({ encoders, filters, muxers });
    })();
    caps.catch(() => cache.delete(bin));
    cache.set(bin, caps);
  }
  return caps;
}
