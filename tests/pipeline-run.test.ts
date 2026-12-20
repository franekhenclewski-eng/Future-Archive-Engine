/**
 * A whole draft run ends with its film registered in the output catalogue (ADR-040): on a scratch copy of a testbed,
 * `runPipeline` at draft quality goes `running → succeeded`, and its register stage makes version 1 with the film, a
 * half-size preview and a poster, each validated, in a read-only version directory whose manifest verifies.
 *
 * A real run: needs Chromium (Playwright) and an ffmpeg with the flite filter (the scratch voice), and is SKIPPED
 * without them (static-and-unit has no Chromium); it runs in integration-render in a vitest run of its own. About 2.5
 * minutes on 4 vCPU. Never on an ARCHIVE spec: a copy of a testbed, in its own FAE_PROJECTS_DIR and FAE_OUTPUT_DIR.
 *
 * The run logs at info level (the runner's stages and the render progress) and then each stage's seconds, so a timeout
 * in CI shows where the time went; it gets the test's `signal`, so a timeout aborts it and closes its browsers.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import { outDir, paths, projectDir } from '../src/core/paths.js';
import { catalogueFile, filmOf, readCatalogue, resolveStoredPath, verifyVersion, versionDirOf } from '../src/pipeline/catalogue.js';
import { verifyDelivery } from '../src/pipeline/deliver.js';
import { listDrafts } from '../src/pipeline/draft-history.js';
import { loadRecord } from '../src/pipeline/production.js';
import { runPipeline } from '../src/pipeline/runner.js';

const HAS_CHROMIUM = (() => {
  try {
    return fs.existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();
const filters = spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' });
const HAS_FFMPEG = filters.status === 0;
const HAS_FLITE = HAS_FFMPEG && /\bflite\b/.test(filters.stdout);

const ID = 'testbed-temporal-reference';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-pipeline-run-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

// 152 s alone locally; on CI beside other Chromium files 280–556 s while it passed, and more than its old 600 s limit
// on the slowest runner seen (run 50664050972); alone on a runner 3.0x as slow as the fastest CI runner seen, 345–489 s
// predicted (docs/TESTING.md: each limit at least 1.5x that)
const RUN_TIMEOUT = 900_000;

describe.skipIf(!HAS_CHROMIUM || !HAS_FLITE)('a whole draft run (real Chromium and ffmpeg)', () => {
  it(
    'registers version 1 with the film, preview and poster validated, and ends running → succeeded',
    async ({ signal }) => {
      const projects = path.join(tmp, 'projects');
      fs.mkdirSync(path.join(projects, ID), { recursive: true });
      fs.copyFileSync(path.join(paths.testbeds, ID, 'project.json'), path.join(projects, ID, 'project.json'));
      vi.stubEnv('FAE_PROJECTS_DIR', projects);
      vi.stubEnv('FAE_OUTPUT_DIR', path.join(tmp, 'output'));
      vi.stubEnv('FAE_CINEMATIC_IDENTITIES', '0');
      vi.stubEnv('FAE_OFFLINE', '1');
      expect(projectDir(ID).startsWith(tmp)).toBe(true);

      const t0 = performance.now();
      const res = await runPipeline(ID, { quality: 'draft', narration: 'flite', log: new Logger('pipeline-run', { minLevel: 'info' }), signal });
      const run = loadRecord(ID).history.at(-1)!;
      // where the time went, before any assertion: a failed run shows it too
      const stages = Object.entries(run.stages).map(([name, st]) => `${name} ${st.seconds ?? '?'} s`);
      console.log(`pipeline-run: ${res.status} in ${((performance.now() - t0) / 1000).toFixed(1)} s; stages ${stages.join(', ')}`);
      expect(res.status).toBe('succeeded');

      // the run: running → succeeded, on the evidence of QC, the validated film and the registered version
      expect(run).toMatchObject({ runId: res.runId, status: 'succeeded', quality: 'draft' });
      expect(run.transitions!.map((t) => [t.from, t.to])).toEqual([
        [null, 'running'],
        ['running', 'succeeded'],
      ]);
      expect(run.evidence).toMatchObject({ video: { ok: true }, registered: 1 });
      expect(['pass', 'warn']).toContain(run.evidence!.qc);
      expect(run.stages.register?.status).toBe('done');
      expect(run.output).toMatchObject({ version: 1 });
      expect(run.output).not.toHaveProperty('archived');

      // the catalogue: in the scratch projects tree, one version, in review
      expect(catalogueFile(ID)).toBe(path.join(projects, ID, 'catalogue.json'));
      expect(fs.existsSync(path.join(paths.testbeds, ID, 'catalogue.json'))).toBe(false);
      const catalogue = readCatalogue(ID)!;
      expect(catalogue.nextVersion).toBe(2);
      expect(catalogue.entries).toHaveLength(1);
      const v1 = catalogue.entries[0];
      expect(v1).toMatchObject({ version: 1, quality: 'draft', status: 'review', runId: res.runId, deliveries: [] });
      expect(v1.statusHistory.map((h) => h.to)).toEqual(['review']);
      expect(JSON.stringify(catalogue)).not.toContain(tmp); // no local path in a file that is committed

      // the film, the preview and the poster: registered, validated, of the sizes the presets say
      const film = filmOf(v1)!;
      const preview = v1.outputs.find((o) => o.kind === 'preview')!;
      const poster = v1.outputs.find((o) => o.kind === 'poster')!;
      for (const o of [film, preview, poster]) expect(o.validation, o.kind).toMatchObject({ ok: true, failed: [] });
      expect(film.sha256).toBe(run.output!.sha256);
      expect(v1.encoder.video).toMatch(/^review-h264@/);
      expect(film).toMatchObject({ container: 'mp4', codec: 'h264', audio: true, linked: true, present: true });
      expect(preview).toMatchObject({ container: 'mp4', codec: 'h264', audio: true, frameCount: film.frameCount, present: true });
      expect(poster).toMatchObject({ container: 'png', codec: 'png', present: true });
      expect([preview.width, preview.height]).toEqual([film.width! / 2, film.height! / 2]);
      expect([poster.width, poster.height]).toEqual([film.width, film.height]);
      expect(path.extname(poster.path)).toBe('.png');

      // the version directory: read-only files, the film the same inode as the working copy, a manifest that verifies
      expect(versionDirOf(v1)).toBe(`${ID}/outputs/v0001-draft`);
      const dir = resolveStoredPath(versionDirOf(v1)!);
      expect(dir).toBe(path.join(outDir(ID).base, 'outputs', 'v0001-draft'));
      for (const name of fs.readdirSync(dir)) expect(fs.statSync(path.join(dir, name)).mode & 0o222, name).toBe(0);
      expect(fs.statSync(resolveStoredPath(film.path)).ino).toBe(fs.statSync(res.finalFile!).ino);
      expect(verifyDelivery(dir).problems).toEqual([]);
      expect(listDrafts(ID)).toEqual([]); // the draft history (output/<id>/history) is not written any more

      // and the whole version verifies, decoding every frame
      const verified = await verifyVersion(ID, 1, { decode: 'strict' });
      expect(verified.ok).toBe(true);
      expect(verified.versions[0]).toMatchObject({ version: 1, present: true, failures: [] });
      expect(verified.versions[0].validations.map((v) => [v.kind, v.ok]).sort()).toEqual([
        ['final', true],
        ['poster', true],
        ['preview', true],
      ]);
      expect(verified.orphans).toEqual([]);
    },
    RUN_TIMEOUT,
  );
});
