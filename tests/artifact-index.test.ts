import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { artifactFingerprint, artifactKey, type ArtifactRecord } from '../src/core/generation/artifact.js';
import { emptyIndex, indexIssues, indexPlan, indexStatus, recordArtifact } from '../src/core/generation/artifact-index.js';
import { lookArtifact } from '../src/core/look/index.js';
import { readIndex, recordInIndexFile } from '../src/pipeline/artifact-index.js';
import { paths } from '../src/core/paths.js';

function rec(domain: ArtifactRecord['domain'], id: string, version: string, inputs: Record<string, string>, deps: ArtifactRecord[] = [], gen = { id: 'g', version: '1.0.0' }): ArtifactRecord {
  const r = {
    domain,
    id,
    version,
    generator: gen,
    inputs,
    dependencies: deps.map(artifactKey),
    provenance: { origin: 'generated' as const, assets: [] },
    values: [],
    gates: [],
    lifecycle: 'registered' as const,
  };
  const fp = Object.fromEntries(deps.map((d) => [artifactKey(d), d.fingerprint]));
  return { ...r, fingerprint: artifactFingerprint(r, (k) => fp[k] ?? 'missing') };
}

const T = '2026-12-07T00:00:00.000Z';

describe('persistent artefact index', () => {
  const body1 = rec('character-body', 'b', 'r1', { geometry: 'g1' }, [], { id: 'mh-skeletal', version: '1.3.0' });
  const mat = lookArtifact('fabric-cotton@1.0.0');
  const app1 = rec('character-appearance', 'a', 'q1', { request: 'q1' }, [body1, mat]);

  it('records, keeps one entry per key, reports unchanged records and validates the file shape', () => {
    let ix = emptyIndex();
    for (const r of [mat, body1, app1]) ix = recordArtifact(ix, r, T).index;
    expect(ix.entries.map((e) => e.key)).toEqual([artifactKey(app1), artifactKey(body1), artifactKey(mat)].sort());
    const again = recordArtifact(ix, body1, T);
    expect(again.event).toBe('unchanged');
    expect(again.index.entries).toHaveLength(3);
    expect(indexIssues(ix)).toEqual([]);
    expect(indexIssues({ schema: '9', entries: [], events: [] })[0]).toMatch(/schema/);
    expect(indexStatus(ix).map((s) => s.state)).toEqual(['current', 'current', 'current']);
  });

  it('a new version of a body retires the old one; what was built on it reads superseded', () => {
    let ix = emptyIndex();
    for (const r of [mat, body1, app1]) ix = recordArtifact(ix, r, T).index;
    const body2 = rec('character-body', 'b', 'r2', { geometry: 'g2' }, [], { id: 'mh-skeletal', version: '1.4.0' });
    ix = recordArtifact(ix, body2, T).index;
    const st = Object.fromEntries(indexStatus(ix, { 'mh-skeletal': '1.4.0' }).map((s) => [s.key, s]));
    expect(st[artifactKey(body1)]!.state).toBe('retired');
    expect(st[artifactKey(body2)]!.state).toBe('current');
    expect(st[artifactKey(app1)]!.state).toBe('superseded-dependency');
    expect(ix.events.filter((e) => e.event === 'retired').map((e) => e.key)).toEqual([artifactKey(body1)]);
  });

  it('a body regenerated under the same key with new geometry makes its dependents stale; the plan rebuilds them only', () => {
    let ix = emptyIndex();
    for (const r of [mat, body1, app1]) ix = recordArtifact(ix, r, T).index;
    const regenerated = rec('character-body', 'b', 'r1', { geometry: 'g1b' }, [], { id: 'mh-skeletal', version: '1.3.0' });
    const r = recordArtifact(ix, regenerated, T);
    expect(r.event).toBe('replaced');
    const st = Object.fromEntries(indexStatus(r.index).map((s) => [s.key, s.state]));
    expect(st[artifactKey(app1)]).toBe('stale');
    expect(st[artifactKey(mat)]).toBe('current');
    expect(indexPlan(r.index, [artifactKey(body1)])).toEqual({ regenerate: [artifactKey(body1), artifactKey(app1)], reuse: [artifactKey(mat)] });
  });

  it('flags a generator that moved on and a dependency the index does not hold', () => {
    let ix = recordArtifact(emptyIndex(), app1, T).index;
    ix = recordArtifact(ix, body1, T).index;
    const st = Object.fromEntries(indexStatus(ix, { 'mh-skeletal': '1.4.0' }).map((s) => [s.key, s]));
    expect(st[artifactKey(body1)]!.state).toBe('generator-changed');
    expect(st[artifactKey(app1)]!.state).toBe('missing-dependency');
    expect(st[artifactKey(app1)]!.reasons.join()).toMatch(/fabric-cotton/);
  });

  it('look components are authored, immutable records; a look preset depends on its parts', () => {
    expect(mat).toMatchObject({ domain: 'material', id: 'fabric-cotton', version: '1.0.0', provenance: { origin: 'authored' } });
    expect(lookArtifact('fabric-cotton@1.0.0').fingerprint).toBe(mat.fingerprint);
    const look = lookArtifact('lab-clean@1.0.0');
    expect(look.dependencies).toContain('lighting/laboratory@1.0.0');
    expect(() => lookArtifact('nope@1.0.0')).toThrow(/unknown/);
  });

  it('records a report by its repository path, or through $FAE_OUTPUT_DIR when output/ is elsewhere: never a local directory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-index-'));
    const f = path.join(dir, 'artifacts.json');
    const output = paths.output;
    try {
      recordInIndexFile(f, [{ record: mat, report: path.join(paths.root, 'output', '_characters', 'm', 'report.json') }], T);
      expect(readIndex(f).entries[0]!.report).toBe(path.join('output', '_characters', 'm', 'report.json'));
      // FAE_OUTPUT_DIR outside the checkout (persistent storage): the committed index names neither it nor the way to it
      paths.output = path.join(dir, 'renders');
      recordInIndexFile(f, [{ record: body1, report: path.join(paths.output, '_characters', 'b', 'report.json') }], T);
      expect(readIndex(f).entries.find((e) => e.key === artifactKey(body1))!.report).toBe(`$FAE_OUTPUT_DIR${path.sep}${path.join('_characters', 'b', 'report.json')}`);
      expect(fs.readFileSync(f, 'utf8')).not.toContain(dir);
      for (const e of readIndex(f).entries) expect(e.report!.split(/[\\/]/), e.key).not.toContain('..');
    } finally {
      paths.output = output;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the file is written atomically and a broken file is refused, not overwritten', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-index-'));
    const f = path.join(dir, 'artifacts.json');
    expect(recordInIndexFile(f, [{ record: mat }, { record: body1 }, { record: app1 }], T)).toEqual(['recorded', 'recorded', 'recorded']);
    expect(readIndex(f).entries).toHaveLength(3);
    expect(recordInIndexFile(f, [{ record: body1 }], T)).toEqual(['unchanged']);
    fs.writeFileSync(f, '{"schema":"0.0.1"}');
    expect(() => recordInIndexFile(f, [{ record: body1 }], T)).toThrow(/not a valid artefact index/);
    expect(fs.readFileSync(f, 'utf8')).toBe('{"schema":"0.0.1"}');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
