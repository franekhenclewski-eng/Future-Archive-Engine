// Disk figures (src/pipeline/resources.ts, src/pipeline/estimate.ts): every figure has a basis (measured, benchmark,
// bound); an unknown size is a bound, never 0; the disk plan of a run counts what it writes item by item, and the
// verdict on free space is an error only where measured and benchmarked new files alone do not fit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRenderConfig } from '../src/core/config.js';
import { buildTimeline } from '../src/core/timeline.js';
import { blenderForRole } from '../src/engines/cycles/index.js';
import { QUALITY } from '../src/engines/render/index.js';
import { diskLine, diskSummary, estimateFilm, loadBenchmarks, type RenderBenchmarks } from '../src/pipeline/estimate.js';
import {
  DISK_BOUNDS,
  checkDisk,
  cyclesFramesFigure,
  diskPlan,
  emptyDiskPlan,
  frameBytesBound,
  freeBytes,
  intermediateBytesBound,
  shotIntermediateFigure,
  sumFigures,
  summariseItems,
  type DiskPlan,
} from '../src/pipeline/resources.js';
import { loadArchive001 } from './helpers.js';

const unsized: RenderBenchmarks = {
  machine: 'test',
  measuredAt: '2026-12-15',
  gpuAssumption: { speedup: 10, basis: 'assumed' },
  costs: [{ backend: 'threejs', quality: 'draft', secondsPerFrame: 0.3, buildSeconds: 0, source: 't' }],
};
const sized: RenderBenchmarks = { ...unsized, costs: [{ backend: 'threejs', quality: 'draft', secondsPerFrame: 0.3, buildSeconds: 0, mp4BytesPerSecond: 1_000_000, source: 't' }] };
const MB = 1e6;

describe('estimate disk figures', () => {
  const spec = loadArchive001();
  const seconds = spec.shots.reduce((a, s) => a + s.duration, 0);

  it('reports an unmeasured size as unknown with its upper bound, never as 0 MB', () => {
    const e = estimateFilm(spec, { quality: 'draft', cyclesOn: false, bench: unsized });
    expect(e.diskBytes).toBeNull();
    expect(e.disk.basis).toBe('bound');
    // the bound: 16 MB/s at 1080x1920, scaled by the square root of the draft frame's pixel count
    const q = QUALITY.draft;
    const perShot = (s: number) => Math.ceil(DISK_BOUNDS.intermediateBytesPerSecondAt1080x1920 * Math.sqrt((q.width * q.height) / (1080 * 1920)) * s);
    expect(e.disk.bytes).toBe(spec.shots.reduce((a, s) => a + perShot(s.duration), 0));
    expect(e.disk.bytes).toBeGreaterThan(0);
    for (const s of e.shots) expect(s.disk).toMatchObject({ basis: 'bound' });
    expect(diskLine(e)).toBe(`unknown (bound ${Math.ceil(e.disk.bytes / MB)} MB): no size measured for threejs at draft (${spec.shots.map((s) => s.id).join(', ')})`);
    expect(diskLine(e)).not.toMatch(/(^|\D)0 MB/);
    // the old line is unchanged
    expect(diskSummary(e)).toMatch(/^unknown: no size measured for threejs at draft/);
  });

  it('reports a benchmarked size with its basis', () => {
    const e = estimateFilm(spec, { quality: 'draft', cyclesOn: false, bench: sized });
    expect(e.diskBytes).toBeCloseTo(seconds * MB, 0);
    expect(e.disk.basis).toBe('benchmark');
    expect(e.disk.bytes).toBeGreaterThanOrEqual(e.diskBytes!);
    expect(diskLine(e)).toBe(`${seconds.toFixed(0)} MB (benchmark)`);
  });

  it('names the figures that were measured on another Blender than the production role runs on', () => {
    const production = blenderForRole('production').version;
    const cycles = { ...spec, shots: spec.shots.map((s) => ({ ...s, render: { ...s.render, backend: 'cycles' as const } })) };
    const cost = {
      backend: 'cycles' as const,
      quality: 'draft' as const,
      secondsPerFrame: 5,
      buildSeconds: 10,
      pixels: 186_624,
      samples: 8,
      frameBytes: 200_000,
      mp4BytesPerSecond: 200_000,
      source: 't',
    };
    const assumed = (blender: { times: string; sizes: string }, quality: 'draft' | 'high' = 'draft') =>
      estimateFilm(cycles, { quality, cyclesOn: true, bench: { ...unsized, costs: [{ ...cost, blender }] } }).assumptions.filter((a) => a.includes('Blender'));
    expect(assumed({ times: production, sizes: production })).toEqual([]);
    expect(assumed({ times: production, sizes: '4.5.17' })).toEqual([`Cycles draft sizes were measured on Blender 4.5.17; production runs on ${production}`]);
    expect(assumed({ times: '4.5.17', sizes: production })).toEqual([`Cycles draft times were measured on Blender 4.5.17; production runs on ${production}`]);
    // scaled to another profile: its times are used, its sizes are not
    expect(assumed({ times: '4.5.17', sizes: '4.5.17' }, 'high')).toEqual([`Cycles draft times were measured on Blender 4.5.17; production runs on ${production}`]);
    // a Three.js film uses no Cycles figure
    expect(estimateFilm(spec, { quality: 'draft', cyclesOn: false, bench: loadBenchmarks() }).assumptions).toEqual([]);
  });

  it('the recorded Cycles costs name their Blender; one without it is refused', () => {
    const rows = loadBenchmarks().costs.filter((c) => c.backend === 'cycles');
    expect(rows.map((c) => c.blender)).toEqual(rows.map(() => ({ times: expect.stringMatching(/^\d+\.\d+\.\d+$/), sizes: expect.stringMatching(/^\d+\.\d+\.\d+$/) })));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-benchmarks-'));
    try {
      const { blender: _b, ...row } = rows[0];
      fs.writeFileSync(path.join(dir, 'render-benchmarks.json'), JSON.stringify({ ...unsized, costs: [row] }));
      expect(() => loadBenchmarks(dir)).toThrow(/names the Blender versions/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('bounds every shot MP4 measured on this machine (scaling by the pixel count would not)', () => {
    // the worst shots of ARCHIVE 001–003 (bytes per second of shot), measured from their shot MP4s in December 2026
    const worst: Record<'draft' | 'preview' | 'final', number> = { draft: 2.36e6, preview: 5.8e6, final: 14.64e6 };
    for (const [quality, rate] of Object.entries(worst) as Array<['draft' | 'preview' | 'final', number]>) {
      const q = QUALITY[quality];
      expect(intermediateBytesBound(q.width, q.height, 1), quality).toBeGreaterThan(rate);
      expect(shotIntermediateFigure({ backend: 'threejs', quality, seconds: 1, bench: unsized })).toMatchObject({ basis: 'bound', bytes: intermediateBytesBound(q.width, q.height, 1) });
    }
    // the bound the plan first named (12 MB/s scaled by the pixel count) falls short at draft and preview
    const linear = (quality: 'draft' | 'preview') => 12e6 * ((QUALITY[quality].width * QUALITY[quality].height) / (1080 * 1920));
    expect(linear('draft')).toBeLessThan(worst.draft);
    expect(linear('preview')).toBeLessThan(worst.preview);
  });

  it('keeps the weakest basis when figures are summed, and never sums to 0 for an unknown', () => {
    const a = shotIntermediateFigure({ backend: 'threejs', quality: 'draft', seconds: 4, bench: sized });
    const b = shotIntermediateFigure({ backend: 'threejs', quality: 'preview', seconds: 4, bench: sized });
    expect(a).toMatchObject({ bytes: 4 * MB, basis: 'benchmark' });
    expect(b.basis).toBe('bound');
    expect(b.bytes).toBeGreaterThan(0);
    expect(sumFigures([a, b], 'x')).toMatchObject({ bytes: a.bytes + b.bytes, basis: 'bound' });
    // Cycles frames without a measured frame size: the PNG bound at the Cycles render size
    const f = cyclesFramesFigure({ spec, quality: 'draft', frames: 10, bench: unsized });
    expect(f.basis).toBe('bound');
    expect(f.bytes).toBeGreaterThan(0);
  });
});

describe('disk plan', () => {
  const spec = loadArchive001();
  const cfg = loadRenderConfig();
  const timeline = buildTimeline(spec);
  const frames = (id: string) => timeline.shots.find((t) => t.id === id)!.renderFrames;
  const base = { frames: 'none' as const, retain: 'until-shot-verified' as const, workers: 2, outputs: { film: true }, audio: true, bench: sized, cfg };

  it('lists what a full run writes, each item with its basis; no item is 0', () => {
    const plan = diskPlan(spec, 'draft', base);
    expect([...new Set(plan.items.map((i) => i.item))]).toEqual(['intermediates', 'audio', 'film']);
    for (const i of plan.items) expect(i.bytes).toBeGreaterThan(0);
    expect(plan.items.filter((i) => i.item === 'intermediates').every((i) => i.basis === 'benchmark')).toBe(true);
    expect(plan.items.find((i) => i.item === 'audio')).toMatchObject({ basis: 'bound', bytes: Math.ceil(DISK_BOUNDS.audioBytesPerSecond * timeline.duration) });
    expect(plan.need).toBe(plan.items.reduce((a, i) => a + i.bytes, 0));
    // confident: the benchmarked new files only
    expect(plan.confident).toBe(plan.items.filter((i) => i.basis === 'benchmark').reduce((a, i) => a + i.bytes, 0));
    // reserveMB is MiB
    expect(plan.reserve).toBe(cfg.frames.reserveMB * 2 ** 20);
    expect(plan.target).toBe(Math.ceil(plan.need * plan.margin + plan.reserve));
  });

  it('counts kept Three.js frames of at most one shot per worker until the shot is verified', () => {
    const plan = diskPlan(spec, 'draft', { ...base, frames: 'png' });
    const held = plan.items.filter((i) => i.item === 'frames');
    expect(held).toHaveLength(2);
    const largest = [...spec.shots].sort((a, b) => frames(b.id) - frames(a.id) || a.id.localeCompare(b.id)).slice(0, 2);
    expect(held.map((h) => h.subject)).toEqual(largest.map((s) => s.id));
    expect(held[0].bytes).toBe(frames(largest[0].id) * frameBytesBound(QUALITY.draft.width, QUALITY.draft.height));
    expect(held.every((h) => h.basis === 'bound')).toBe(true);
    // kept for the run: every shot
    expect(diskPlan(spec, 'draft', { ...base, frames: 'png', retain: 'always' as const }).items.filter((i) => i.item === 'frames')).toHaveLength(spec.shots.length);
  });

  // The kept frames the WP11 activation measured (ADR-037, amendment 2026-12-21): bytes of the 102 PNGs of one shot,
  // released once the shot verified, for ARCHIVE 001 S07, 002 S01 and 003 S01. The committed config keeps the frames
  // of every tier, so the bound that the disk plan and the job admission use must stay above each of them.
  it('bounds every kept Three.js frame set measured at the tiers the committed config keeps frames at', () => {
    const measured: Record<keyof typeof QUALITY, number[]> = {
      draft: [41_313_623, 50_984_545, 28_000_213],
      preview: [89_970_399, 111_190_299, 60_694_641],
      high: [190_370_761, 242_961_796, 128_016_679],
      final: [327_195_002, 419_600_578, 218_132_105],
    };
    expect(frames('S07')).toBe(102);
    for (const q of Object.keys(measured) as (keyof typeof QUALITY)[]) {
      expect(cfg.frames.persist[q], q).toBe('png');
      const bound = 102 * frameBytesBound(QUALITY[q].width, QUALITY[q].height);
      for (const bytes of measured[q]) expect(bytes, `${q} ${bytes} B`).toBeLessThan(bound);
      // the plan of a one-shot run counts the bound, so it covers the largest set measured at the tier
      const held = diskPlan(spec, q, { ...base, frames: 'png', shots: ['S07'] }).items.find((i) => i.item === 'frames');
      expect(held).toMatchObject({ subject: 'S07', bytes: bound, basis: 'bound' });
      expect(held!.bytes).toBeGreaterThan(Math.max(...measured[q]));
    }
  });

  it('counts a file on disk as measured and as a replacement, not as new space', () => {
    const plan = diskPlan(spec, 'draft', { ...base, existing: { shots: { S01: 5 * MB }, film: 40 * MB } });
    expect(plan.items.find((i) => i.subject === 'S01')).toMatchObject({ bytes: 5 * MB, basis: 'measured', replaces: true });
    expect(plan.items.find((i) => i.item === 'film')).toMatchObject({ bytes: 40 * MB, basis: 'measured', replaces: true });
    expect(plan.confident).toBe(plan.items.filter((i) => i.basis === 'benchmark').reduce((a, i) => a + i.bytes, 0));
  });

  it('scopes to the selected shots and the stages the run reaches', () => {
    const plan = diskPlan(spec, 'draft', { ...base, shots: ['S01'], outputs: { film: false }, audio: false });
    expect(plan.items.map((i) => `${i.item}:${i.subject ?? ''}`)).toEqual(['intermediates:S01']);
    expect(diskPlan(spec, 'draft', { ...base, render: false, outputs: { film: true, preview: true, master: true } }).items.map((i) => i.item)).toEqual(['audio', 'film', 'preview', 'master']);
  });
});

describe('free-space verdict', () => {
  const plan = (items: DiskPlan['items']): DiskPlan => {
    const need = items.reduce((a, i) => a + i.bytes, 0);
    const confident = items.filter((i) => i.basis !== 'bound' && !i.replaces).reduce((a, i) => a + i.bytes, 0);
    return { items, need, confident, margin: 1.2, reserve: 100 * MB, target: Math.ceil(need * 1.2 + 100 * MB) };
  };
  const p = plan([
    { item: 'intermediates', bytes: 50 * MB, basis: 'benchmark', detail: '' },
    { item: 'film', bytes: 30 * MB, basis: 'bound', detail: '' },
  ]);

  it('passes when free space covers need × margin + reserve', () => {
    expect(checkDisk(p, p.target, 'out')).toMatchObject({ severity: 'info' });
  });

  it('warns when the shortfall rests on bounds, the margin or the reserve', () => {
    const d = checkDisk(p, 60 * MB, 'out');
    expect(d.severity).toBe('warn');
    expect(d.detail).toContain('intermediates 50 MB (benchmark), film 30 MB (bound)');
    expect(d.remedy).toContain('FAE_OUTPUT_DIR');
    // a plan of bounds alone never errs, however short the disk
    const bounds = plan([{ item: 'frames', bytes: 900 * MB, basis: 'bound', detail: '' }]);
    expect(checkDisk(bounds, 1, 'out')).toMatchObject({ severity: 'warn' });
    expect(checkDisk(bounds, 1, 'out').remedy).toContain('--frames none');
  });

  it('errs, with the breakdown, when the measured and benchmarked new files alone do not fit', () => {
    const d = checkDisk(p, 40 * MB, 'out');
    expect(d.severity).toBe('error');
    expect(d.detail).toBe('40 MB free < 50 MB that the run writes by measured and benchmarked sizes alone (intermediates 50 MB (benchmark), film 30 MB (bound))');
  });

  it('an empty plan wants the reserve only', () => {
    const empty = emptyDiskPlan(2048);
    expect(empty).toMatchObject({ items: [], need: 0, confident: 0, reserve: 2048 * 2 ** 20, target: 2048 * 2 ** 20 });
    expect(checkDisk(empty, 2048 * 2 ** 20, 'out').severity).toBe('info');
    expect(checkDisk(empty, 1, 'out').severity).toBe('warn');
  });

  it('warns when the free space cannot be read', () => {
    expect(checkDisk(p, null, 'out')).toMatchObject({ severity: 'warn', free: null });
  });

  it('groups the breakdown by item and basis', () => {
    expect(summariseItems([])).toBe('nothing to write');
    expect(
      summariseItems([
        { item: 'intermediates', bytes: 1 * MB, basis: 'benchmark', detail: '' },
        { item: 'intermediates', bytes: 2 * MB, basis: 'benchmark', detail: '' },
        { item: 'intermediates', bytes: 3 * MB, basis: 'measured', detail: '', replaces: true },
      ]),
    ).toBe('intermediates 3 MB (benchmark), intermediates 3 MB (measured, replaces a file)');
  });

  it('reads the free space of the nearest existing directory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-free-'));
    try {
      const free = freeBytes(path.join(dir, 'not', 'yet', 'made'));
      expect(free).not.toBeNull();
      expect(free!).toBeGreaterThan(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
