import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DRAFT_HISTORY_KEEP, archiveDraft, listDrafts, pruneDrafts } from '../src/pipeline/draft-history.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fae-drafts-'));
}

describe('draft history', () => {
  it('keeps a copy of each draft run with a manifest bound to the film hash', () => {
    const root = tmp();
    const film = path.join(root, 'film-src.mp4');
    fs.writeFileSync(film, 'v1');
    const dir = archiveDraft({ projectId: 'p', quality: 'draft', runId: '2026-12-04T10-00-00-000Z', sha256: 'abc', files: { 'film.mp4': film, 'missing.srt': path.join(root, 'nope') }, root })!;
    expect(fs.readFileSync(path.join(dir, 'film.mp4'), 'utf8')).toBe('v1');
    fs.writeFileSync(film, 'v2'); // the next run overwrites the working file; the archived copy stays
    expect(fs.readFileSync(path.join(dir, 'film.mp4'), 'utf8')).toBe('v1');
    const [m] = listDrafts('p', root);
    expect(m).toMatchObject({ runId: '2026-12-04T10-00-00-000Z', quality: 'draft', sha256: 'abc', files: ['film.mp4'] });
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('never archives a final and prunes to the newest runs per quality', () => {
    const root = tmp();
    const film = path.join(root, 'f.mp4');
    fs.writeFileSync(film, 'x');
    expect(archiveDraft({ projectId: 'p', quality: 'final', runId: 'r', sha256: 's', files: { 'film.mp4': film }, root })).toBeNull();
    for (let i = 0; i < 7; i++) archiveDraft({ projectId: 'p', quality: 'preview', runId: `2026-12-0${i + 1}`, sha256: `s${i}`, files: { 'film.mp4': film }, keep: 3, root });
    archiveDraft({ projectId: 'p', quality: 'draft', runId: '2026-11-01', sha256: 'd', files: { 'film.mp4': film }, keep: 3, root });
    const all = listDrafts('p', root);
    expect(all.filter((d) => d.quality === 'preview').map((d) => d.runId)).toEqual(['2026-12-07', '2026-12-06', '2026-12-05']);
    expect(all.filter((d) => d.quality === 'draft')).toHaveLength(1); // per quality
    expect(pruneDrafts(path.join(root, 'missing'), 1)).toEqual([]);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('keeps the newest five runs per quality by default', () => {
    expect(DRAFT_HISTORY_KEEP).toBe(5);
    const root = tmp();
    const film = path.join(root, 'f.mp4');
    fs.writeFileSync(film, 'x');
    for (let i = 1; i <= 8; i++) archiveDraft({ projectId: 'p', quality: 'draft', runId: `2026-12-0${i}`, sha256: `s${i}`, files: { 'film.mp4': film }, root });
    expect(listDrafts('p', root).map((d) => d.runId)).toEqual(['2026-12-08', '2026-12-07', '2026-12-06', '2026-12-05', '2026-12-04']);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
