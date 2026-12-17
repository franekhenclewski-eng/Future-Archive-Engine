import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { hashJson, loadRecord, loadSpec, scriptHash } from '../src/pipeline/production.js';
import { shotFile, shotKey } from '../src/pipeline/runner.js';
import { clone, loadArchive001 } from './helpers.js';
import { projectDir } from '../src/core/paths.js';
import { escapeDrawtextText } from '../src/lib/media/ffmpeg.js';

describe('production hashing & render cache keys', () => {
  const spec = loadArchive001();

  it('hashJson is independent of key order', () => {
    expect(hashJson({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(hashJson({ b: [1, { d: 3, c: 2 }], a: 1 }));
    expect(hashJson({ a: 1 })).not.toBe(hashJson({ a: 2 }));
  });

  it('any spec edit invalidates the script approval hash', () => {
    const s = clone(spec);
    s.shots[3].narration[0].text += ' Still.';
    expect(scriptHash(s)).not.toBe(scriptHash(spec));
  });

  it('editing one shot changes only that shot’s cache key', () => {
    const s = clone(spec);
    s.shots[4].camera.lens += 2;
    const changed = spec.shots.filter((sh) => shotKey(spec, sh.id, 'rt', 'final') !== shotKey(s, sh.id, 'rt', 'final')).map((sh) => sh.id);
    expect(changed).toEqual(['S05']);
  });

  it('rejects project ids and embedded project identities that do not match the requested directory', () => {
    expect(() => projectDir('../archive-001-the-last-signal')).toThrow(/Invalid project id/);
    const id = 'security-test-project';
    const dir = projectDir(id);
    fs.mkdirSync(dir, { recursive: true });
    try {
      fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({ ...spec, id: 'archive-001-the-last-signal' }));
      expect(() => loadSpec(id)).toThrow(/mismatched|spec for/);
      fs.writeFileSync(path.join(dir, 'production.json'), JSON.stringify({ project: 'archive-001-the-last-signal', approvals: {}, history: [] }));
      expect(() => loadRecord(id)).toThrow(/mismatched project field/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('escapes drawtext labels so project text cannot close the FFmpeg filter value', () => {
    const escaped = escapeDrawtextText("text':file=/etc/passwd\nnext");
    expect(escaped).not.toContain("' : ");
    expect(escaped).toContain("\\'");
    expect(escaped).toContain('\\:');
    expect(escaped).not.toContain('\n');
  });

  it('changing a transition re-renders the outgoing shot (its handle changes) only', () => {
    const s = clone(spec);
    s.shots[2].transitionOut = { type: 'dissolve', duration: 0.5 };
    const changed = spec.shots.filter((sh) => shotKey(spec, sh.id, 'rt', 'final') !== shotKey(s, sh.id, 'rt', 'final')).map((sh) => sh.id);
    expect(changed).toEqual(['S03']);
  });

  it('runtime code, quality and character definitions are part of the key', () => {
    expect(shotKey(spec, 'S03', 'rt1', 'final')).not.toBe(shotKey(spec, 'S03', 'rt2', 'final'));
    expect(shotKey(spec, 'S03', 'rt1', 'final')).not.toBe(shotKey(spec, 'S03', 'rt1', 'preview'));
    const s = clone(spec);
    s.cast[0].character = 'jonah-okafor';
    expect(shotKey(s, 'S03', 'rt', 'final')).not.toBe(shotKey(spec, 'S03', 'rt', 'final'));
    expect(shotKey(s, 'S01', 'rt', 'final')).toBe(shotKey(spec, 'S01', 'rt', 'final')); // nobody in S01
  });
});

describe('shot output files', () => {
  // Regression: `render --shot S02` looked the output up by S02's position in the whole film inside a list that held
  // only the selected shots, got undefined, and failed after every render attempt. Files are resolved by id.
  it('resolves by shot id and quality, independent of which shots a run selected', () => {
    expect(shotFile('/o/shots', 'draft', 'S02')).toBe('/o/shots/draft/S02.mp4');
    expect(shotFile('/o/shots', 'final', 'S10')).toBe('/o/shots/final/S10.mp4');
  });
});
