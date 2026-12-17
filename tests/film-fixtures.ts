/**
 * Small real films for the encode, video-validation and QC tests: a two-shot spec at 72x128, shot intermediates made
 * from ffmpeg test patterns, a 48 kHz stereo mix, and the film composed by the production compose (composeFilm). Every
 * file is a few kilobytes and takes well under a second to encode.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { buildTimeline, type Timeline } from '../src/core/timeline.js';
import { Logger } from '../src/core/logger.js';
import type { PlacedLine } from '../src/engines/audio/index.js';
import { buildSubtitles, composeFilm, type LayoutBox } from '../src/engines/editing/index.js';
import { INTERMEDIATE_ARGS } from '../src/lib/media/encoding.js';
import { critiqueSpec } from '../src/engines/story/index.js';
import { runChecks, summarize, type CheckResult, type QcReport, type RunContext } from '../src/engines/qc/index.js';

export const FIXTURE_PROJECT = 'testbed-temporal-reference';

/** The fixture project's spec with two one-second shots (its hook and its resolution) at 72x128, 30 fps (a valid 9:16 format). */
export function twoShotSpec(format: Partial<ProductionSpec['format']> = {}, extra: Record<string, unknown> = {}): ProductionSpec {
  const raw = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'testbeds', FIXTURE_PROJECT, 'project.json'), 'utf8'));
  const shots = raw.shots.filter((s: { id: string }) => s.id !== 'S02').map((s: Record<string, unknown>) => ({ ...s, duration: 1 }));
  return parseProductionSpec({ ...raw, ...extra, shots, format: { ...raw.format, width: 72, height: 128, fps: 30, minDuration: 1, maxDuration: 45, ...format } });
}

const ff = (args: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-v', 'error', ...args]);

/** A shot intermediate as the render stage encodes one (INTERMEDIATE_ARGS), from a moving test pattern. */
export function encodeShot(file: string, o: { width: number; height: number; fps: number; frames: number; pattern?: string }): string {
  const src = `${o.pattern ?? 'testsrc2'}=size=${o.width}x${o.height}:rate=${o.fps}`;
  ff(['-f', 'lavfi', '-i', src, '-frames:v', String(o.frames), ...INTERMEDIATE_ARGS, file]);
  return file;
}

/** A 48 kHz stereo mix: a 1 kHz tone at about -14 LUFS (the mix target; the sine source's amplitude is 1/8), `seconds` long. */
export function makeMix(file: string, seconds: number): string {
  ff(['-f', 'lavfi', '-i', `sine=frequency=1000:sample_rate=48000:duration=${seconds}`, '-af', 'volume=2.26,aformat=channel_layouts=stereo', '-c:a', 'pcm_s16le', file]);
  return file;
}

/** One narration line per shot, placed inside it, with the given voice tier and provider. */
export function placedLines(timeline: Timeline, tier: PlacedLine['tier'], provider: string): PlacedLine[] {
  return timeline.shots.map((s, i) => ({
    lineId: `L${i + 1}`,
    shotId: s.id,
    text: `Line ${i + 1}.`,
    spoken: `Line ${i + 1}.`,
    start: s.start + 0.2,
    end: s.start + 0.7,
    windowEnd: s.end,
    tempo: 1,
    file: '',
    provider,
    tier,
    production: tier === 'neural' || tier === 'recorded',
    pauses: [],
  }));
}

export interface ComposedFixture {
  spec: ProductionSpec;
  timeline: Timeline;
  film: string;
  shotFiles: string[];
  mix: string;
  layout: LayoutBox[];
  lines: PlacedLine[];
}

/** The two-shot film composed by composeFilm (review or delivery encode), with burned-in captions of `lines`. */
export async function composeFixture(dir: string, o: { encode: 'review' | 'delivery'; lines?: (t: Timeline) => PlacedLine[]; spec?: ProductionSpec; name?: string }): Promise<ComposedFixture> {
  fs.mkdirSync(dir, { recursive: true });
  const spec = o.spec ?? twoShotSpec();
  const timeline = buildTimeline(spec);
  const shotFiles = timeline.shots.map((s) =>
    encodeShot(path.join(dir, `${o.name ?? 'f'}-${s.id}.mp4`), { width: spec.format.width, height: spec.format.height, fps: timeline.fps, frames: s.renderFrames, pattern: 'testsrc2' }),
  );
  const mix = makeMix(path.join(dir, `${o.name ?? 'f'}-mix.wav`), timeline.duration);
  const lines = o.lines?.(timeline) ?? [];
  const subs = buildSubtitles(spec, timeline, lines);
  const ass = path.join(dir, `${o.name ?? 'f'}.ass`);
  fs.writeFileSync(ass, subs.ass);
  const film = path.join(dir, 'final', `${o.name ?? 'f'}.mp4`);
  await composeFilm({
    timeline,
    shotFiles,
    audioFile: mix,
    subtitlesFile: ass,
    outFile: film,
    size: { width: spec.format.width, height: spec.format.height },
    encode: o.encode,
    log: new Logger('test', { quiet: true }),
  });
  return { spec, timeline, film, shotFiles, mix, layout: subs.boxes, lines };
}

/** The QC contexts the verdict-stability gate covers (legacy colour, no embedded tags in every one). */
export const VERDICT_CONTEXTS = {
  /** a draft with the narration overridden to the scratch voice (`--narration flite`), unapproved script */
  'draft-flite-override': { encode: 'review', tier: 'scratch', provider: 'flite', context: { quality: 'draft', scriptApproved: false, narrationProvider: 'flite', narrationOverride: true } },
  /** a draft with the spec's own voice, approved script */
  'draft-approved': { encode: 'review', tier: 'scratch', provider: 'flite', context: { quality: 'draft', scriptApproved: true, narrationProvider: 'flite', narrationOverride: false } },
  /** a final film: delivery encode, approved script, neural voice */
  final: { encode: 'delivery', tier: 'neural', provider: 'kokoro', context: { quality: 'final', scriptApproved: true, narrationProvider: 'kokoro', narrationOverride: false } },
} as const satisfies Record<string, { encode: 'review' | 'delivery'; tier: PlacedLine['tier']; provider: string; context: RunContext }>;

export type VerdictContext = keyof typeof VERDICT_CONTEXTS;

/**
 * QC (runChecks + summarize) of the two-shot film in each verdict context. Speech recognition is skipped the same way
 * everywhere: the caller sets FAE_OFFLINE=1 and an empty FAE_MODEL_CACHE.
 */
export async function verdictScenario(dir: string): Promise<Record<VerdictContext, { checks: CheckResult[]; report: QcReport }>> {
  const out = {} as Record<VerdictContext, { checks: CheckResult[]; report: QcReport }>;
  for (const [name, c] of Object.entries(VERDICT_CONTEXTS) as Array<[VerdictContext, (typeof VERDICT_CONTEXTS)[VerdictContext]]>) {
    const fx = await composeFixture(path.join(dir, name), { encode: c.encode, lines: (t) => placedLines(t, c.tier, c.provider), name });
    const cues = fx.timeline.shots.map((s) => ({ kind: 'ambience' as const, id: 'lab-room-tone', shotId: s.id, start: s.start, end: s.end, gainDb: -20 }));
    const shotStates = Object.fromEntries(fx.timeline.shots.map((s) => [s.id, { scene: { meshes: 12, unknownTracks: [], runtimeErrors: [] } }]));
    const checks = await runChecks({
      spec: fx.spec,
      timeline: fx.timeline,
      finalFile: fx.film,
      shotFiles: fx.shotFiles,
      layout: fx.layout,
      cueSheet: { duration: fx.timeline.duration, lines: fx.lines, cues },
      logFiles: [],
      shotStates,
      critique: critiqueSpec(fx.spec),
    });
    out[name] = { checks, report: summarize(fx.spec, fx.film, checks, {}, c.context) };
  }
  return out;
}
