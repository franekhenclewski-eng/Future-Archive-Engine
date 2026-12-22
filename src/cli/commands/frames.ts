/**
 * `fae frames <id> [--quality q] [--fast] [--json]`: what the kept frames of a project are, without changing anything
 * (inspectFrames, src/lib/media/frames.ts; docs/production/adr/ADR-037-frame-persistence.md). Per shot and tier: the
 * backend, recorded / verified / missing / failed / damaged frames, unrecorded files, bytes, the runs that wrote them,
 * a release by the retention rule, and whether they still match the project (the inputs that can be checked without a
 * browser or Blender; the browser build and the Blender version are reported, not re-checked).
 */
import fs from 'node:fs';
import path from 'node:path';
import { outDir } from '../../core/paths.js';
import { buildTimeline } from '../../core/timeline.js';
import { loadRenderConfig } from '../../core/config.js';
import { QUALITY, QUALITY_ORDER, QUALITY_VERSIONS, isQualityName, profileHash, type QualityName } from '../../engines/render/index.js';
import { payloadHashOf, runtimeBuildCurrent, runtimeBundleHash } from '../../engines/render/host/index.js';
import { cyclesAssetPinsHash, cyclesSourceHash, profileFor, renderSize } from '../../engines/cycles/index.js';
import { frameName, inspectFrames, readManifest, type FrameBackend, type FrameInspection } from '../../lib/media/frames.js';
import { loadSpec } from '../../pipeline/production.js';
import { flag, opt, type CliCommand } from '../command.js';

/** One kept-frame folder as `fae frames` reports it. */
export interface FrameFolderReport {
  shot: string;
  quality: QualityName;
  backend: FrameBackend;
  dir: string;
  inspection: FrameInspection;
  /** recorded inputs that differ from the project now (fact, recorded, now) */
  stale: Array<{ fact: string; was: string; now: string }>;
  /** recorded inputs this command cannot re-check (a browser or Blender would be needed) */
  unchecked: string[];
}

/** The kept-frame folders of a project (every tier that has any, or `quality`), inspected; nothing is changed. */
export function frameFolders(id: string, quality?: QualityName, o: { hash?: boolean } = {}): FrameFolderReport[] {
  const spec = loadSpec(id);
  const timeline = buildTimeline(spec);
  const dirs = outDir(id);
  const tiers = quality ? [quality] : QUALITY_ORDER;
  const out: FrameFolderReport[] = [];
  // the inputs of the current project that can be computed without a browser or Blender
  const bundle = runtimeBuildCurrent() ? runtimeBundleHash() : null;
  let cyclesFacts: { source: string; assets: string } | null | undefined;
  const cyclesNow = () => {
    if (cyclesFacts === undefined)
      try {
        cyclesFacts = { source: cyclesSourceHash(), assets: cyclesAssetPinsHash() };
      } catch {
        cyclesFacts = null;
      }
    return cyclesFacts;
  };
  for (const q of tiers) {
    for (const s of spec.shots) {
      const timing = timeline.shots.find((t) => t.id === s.id)!;
      const folders: Array<[FrameBackend, string]> = [
        ['threejs', path.join(dirs.frames, q, s.id)],
        ['cycles', path.join(dirs.base, 'cycles', q, s.id, 'frames')],
      ];
      for (const [backend, dir] of folders) {
        if (!fs.existsSync(dir)) continue;
        // checked as the set its manifest describes, over the shot's frame count now (a manifest written before Part VI
        // recorded no count)
        const own = readManifest(dir);
        const inspection = inspectFrames(
          dir,
          own ? { key: own.key, width: own.width, height: own.height, total: timing.renderFrames, ...(own.channels ? { channels: own.channels } : {}) } : undefined,
          o,
        );
        const m = inspection.manifest;
        const facts = m?.facts ?? {};
        const now: Record<string, string> = { renderFrames: String(timing.renderFrames) };
        const unchecked: string[] = [];
        if (backend === 'threejs') {
          let models: Record<string, string> | undefined;
          try {
            models = facts.models && facts.models !== 'none' ? (JSON.parse(facts.models) as Record<string, string>) : undefined;
          } catch {
            models = undefined;
          }
          Object.assign(now, {
            fps: String(spec.format.fps),
            seed: String(spec.seed),
            qualityProfile: `${QUALITY_VERSIONS[q]} ${profileHash(QUALITY[q])}`,
            payloadHash: payloadHashOf(spec, s, QUALITY[q], models),
          });
          if (bundle) now.runtimeHash = bundle;
          else unchecked.push('runtimeHash (the runtime bundle is not built or not current)');
          unchecked.push('chromium', 'gl', 'shotKey (identity models and generated bodies)');
        } else {
          const profile = profileFor(loadRenderConfig(), q);
          const size = renderSize(spec.format.width, spec.format.height, profile.spec);
          Object.assign(now, { profile: profile.name, renderSize: `${size.width}x${size.height}` });
          const c = cyclesNow();
          if (c) Object.assign(now, c);
          unchecked.push('blender', 'scene', 'set', 'device');
        }
        const recorded = Object.keys(facts).length > 0;
        const stale = recorded ? Object.entries(now).flatMap(([fact, v]) => (facts[fact] !== undefined && facts[fact] !== v ? [{ fact, was: facts[fact], now: v }] : [])) : [];
        if (m && m.width && m.height && backend === 'threejs' && (m.width !== QUALITY[q].width || m.height !== QUALITY[q].height))
          stale.push({ fact: 'size', was: `${m.width}x${m.height}`, now: `${QUALITY[q].width}x${QUALITY[q].height}` });
        // a Cycles folder of a shot that does not ask for Cycles: no render uses it (keptFrameSets, `fae clean` frees it)
        const asked = s.render?.backend ?? loadRenderConfig().backends.default;
        if (backend === 'cycles' && asked !== backend) stale.unshift({ fact: 'backend', was: backend, now: asked });
        if (!recorded) unchecked.unshift('every input (the frames were recorded before their inputs were)');
        out.push({ shot: s.id, quality: q, backend, dir, inspection, stale, unchecked });
      }
    }
  }
  return out;
}

const mb = (b: number) => `${(b / 1048576).toFixed(1)} MB`;
const labels = (fs_: number[], max = 6) => {
  const shown = fs_.slice(0, max).map((f) => frameName(f).slice(0, -4));
  return fs_.length > max ? `${shown.join(', ')} … (${fs_.length})` : shown.join(', ');
};

/** The report's lines for one folder. */
export function describeFolder(r: FrameFolderReport): string[] {
  const i = r.inspection;
  const head = `  ${r.shot.padEnd(5)} ${r.quality.padEnd(7)} ${r.backend.padEnd(7)}`;
  if (!i.manifest) return [`${head} no manifest: ${i.unrecorded.length} unrecorded file(s), ${mb(i.bytes)} (a render deletes them)`];
  if (i.released) return [`${head} released after verification (retain: ${i.released.reason}, ${i.released.at}): ${i.released.frames} frames deleted; ${mb(i.bytes)} left`];
  const verified = i.total ? `${i.reusable}/${i.total} verified` : `${i.reusable} verified (frame count not recorded)`;
  const lines = [`${head} ${verified}, ${i.missing.length} missing, ${mb(i.bytes)}; runs: ${i.manifest.runs.join(', ') || '-'}`];
  if (i.corrupt.length) lines.push(`        damaged: ${labels(i.corrupt)} (deleted and rendered again by the next render)`);
  if (i.failed.length) lines.push(`        failed before: ${i.failed.map((f) => `${frameName(f).slice(0, -4)} ×${i.manifest!.failed[frameName(f)].attempts}`).join(', ')}`);
  if (i.unrecorded.length) lines.push(`        unrecorded files: ${i.unrecorded.length} (a render deletes them)`);
  if (r.stale.length) {
    const unused = r.stale.some((d) => d.fact === 'backend');
    lines.push(
      `        stale: ${r.stale.map((d) => `${d.fact} ${d.was.slice(0, 16)} → ${d.now.slice(0, 16)}`).join('; ')} (${unused ? 'no render uses these frames; fae clean frees them' : 'a render discards these frames'})`,
    );
  }
  if (r.unchecked.length) lines.push(`        not re-checked: ${r.unchecked.join(', ')}`);
  return lines;
}

export const command: CliCommand = {
  name: 'frames',
  section: 'Production',
  usage: `  frames <id> [--quality q] [--fast] [--json]           kept frames per shot: verified, missing, failed, bytes,
                                                        stale inputs (read-only; --fast checks sizes, not hashes)`,
  async run(args) {
    const id = args.positional[0];
    if (!id) throw new Error('usage: fae frames <id> [--quality q] [--fast] [--json]');
    const q = opt(args, 'quality');
    if (q !== undefined && !isQualityName(q)) throw new Error(`unknown quality "${q}" (${QUALITY_ORDER.join(', ')})`);
    const reports = frameFolders(id, q, { hash: !flag(args, 'fast') });
    if (flag(args, 'json')) {
      console.log(
        JSON.stringify(
          reports.map((r) => ({ ...r, inspection: { ...r.inspection, manifest: r.inspection.manifest ? { ...r.inspection.manifest, frames: undefined } : null } })),
          null,
          2,
        ),
      );
      return;
    }
    if (!reports.length) {
      console.log(`${id}: no kept frames${q ? ` at ${q}` : ''} (Three.js shots keep frames with --frames png or config/render.json frames.persist; Cycles shots always do)`);
      return;
    }
    console.log(`${id}: kept frames (read-only check${flag(args, 'fast') ? ', sizes only' : ', every frame re-hashed'})`);
    for (const r of reports) for (const line of describeFolder(r)) console.log(line);
    console.log(`total ${mb(reports.reduce((n, r) => n + r.inspection.bytes, 0))} in ${reports.length} folder(s)`);
  },
};
