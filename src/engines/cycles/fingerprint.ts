/**
 * What a Cycles frame depends on, as hashes: the cache keys of production renders (the frame key `frameKey` of the
 * frames library, src/lib/media/frames.ts, which resume.ts re-exports; the shot cache salt `cyclesSalt` in
 * pipeline/render-backends/cycles.ts) and the frame reuse of `lookref --reuse-cycles` are built from these.
 *
 * A Cycles frame is a function of
 *   1. the scene contract (scene.json): camera, lens, lights, exposure, fog, look, characters and their actions,
 *      profile, seed, size. The TypeScript conversions (lighting rigs, materials, atmospheres, camera profiles,
 *      grip, contact) all end in this file, so its content covers them;
 *   2. the exported set (set.glb): geometry and materials, compared by content (resume.ts glbContentHash);
 *   3. the Blender adapter: the Python modules render_contract.py imports and the data beside them
 *      (cyclesSourceFiles / cyclesSourceHash);
 *   4. the external assets the adapter reads: the MakeHuman CC0 files, pinned by sha256 in scripts/fetch-makehuman.sh
 *      (cyclesAssetPinsHash);
 *   5. the Blender version.
 * The grade of a look is applied afterwards by the shared post stage (grade-stage.ts) from the current code, so it is
 * never part of a reused frame; a finished shot that went through that stage carries the stage's sources in its key
 * (gradeSourceHash).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { paths } from '../../core/paths.js';
import { PY_DIR } from './blender.js';
import { glbContentHash } from './resume.js';

/** Entry script of a Cycles production render. */
export const CYCLES_ENTRY = 'render_contract.py';

/**
 * The Blender-side files that can change a production Cycles render: the entry script, every module of PY_DIR it
 * imports statically (`import x` / `from x import …`, at any depth, followed transitively) and every .json beside
 * them (data the modules read, e.g. identities.json). Modules loaded by name at run time (importlib) are not
 * followed: render_contract.py loads parity.py that way, only when FAE_PARITY_PASSES is set, which production
 * renders never do — so editing parity-only code (parity.py, pose_source.py) does not invalidate cached shots.
 */
export function cyclesSourceFiles(dir = PY_DIR, entry = CYCLES_ENTRY): string[] {
  const local = new Set(
    fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.py'))
      .map((f) => f.slice(0, -3)),
  );
  const seen = new Set<string>();
  const queue = [entry.replace(/\.py$/, '')];
  while (queue.length) {
    const mod = queue.pop()!;
    if (seen.has(mod) || !local.has(mod)) continue;
    seen.add(mod);
    const src = fs.readFileSync(path.join(dir, `${mod}.py`), 'utf8');
    for (const m of src.matchAll(/^[ \t]*(?:from[ \t]+([\w.]+)[ \t]+import|import[ \t]+([\w., \t]+))/gm)) {
      const names = m[1] ? [m[1]] : m[2].split(',').map((x) => x.trim().split(/\s+/)[0]);
      for (const n of names) queue.push(n.split('.')[0]);
    }
  }
  const json = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  return [...[...seen].map((m) => `${m}.py`), ...json].sort();
}

/** Hash of everything in the Blender side that changes production pixels (cyclesSourceFiles). */
export function cyclesSourceHash(dir = PY_DIR, entry = CYCLES_ENTRY): string {
  const h = crypto.createHash('sha256');
  for (const f of cyclesSourceFiles(dir, entry)) {
    h.update(f);
    h.update(fs.readFileSync(path.join(dir, f)));
  }
  return h.digest('hex').slice(0, 16);
}

/** The shared post stage, which writes the finished file of a graded shot from its frames: neither the adapter's sources nor the runtime bundle hold it. */
export const GRADE_SOURCES = ['src/engines/cycles/grade-stage.ts', 'src/core/look/grade.ts'] as const;

/** Hash of the post stage a graded Cycles shot is encoded by (GRADE_SOURCES). */
export function gradeSourceHash(root = paths.root): string {
  const h = crypto.createHash('sha256');
  for (const f of GRADE_SOURCES) {
    h.update(f);
    h.update(fs.readFileSync(path.join(root, f)));
  }
  return h.digest('hex').slice(0, 16);
}

export const MAKEHUMAN_FETCH_SCRIPT = path.join(paths.root, 'scripts', 'fetch-makehuman.sh');

/**
 * Hash of the external assets the adapter reads, by their pins: the `<local path> <remote> <sha256>` lines of the
 * fetch script's PINS block. The fetch script refuses a file whose sha256 differs, so the pins name the bytes; a
 * comment or an unrelated edit of the script does not change the hash.
 */
export function cyclesAssetPinsHash(script = MAKEHUMAN_FETCH_SCRIPT): string {
  const src = fs.readFileSync(script, 'utf8');
  const block = /<<'PINS'\n([\s\S]*?)\nPINS/.exec(src)?.[1];
  if (!block) throw new Error(`no PINS block in ${script}`);
  const pins = block
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((f) => f.length === 3 && /^[0-9a-f]{64}$/.test(f[2]))
    .map(([local, , sha]) => `${local} ${sha}`)
    .sort();
  if (!pins.length) throw new Error(`empty PINS block in ${script}`);
  return crypto.createHash('sha256').update(pins.join('\n')).digest('hex').slice(0, 16);
}

/** The adapter-side facts of a Cycles frame key (items 3–5 above). */
export function cyclesAdapterFacts(blenderVersion: string, opts: { dir?: string; script?: string } = {}): Record<string, string> {
  return { source: cyclesSourceHash(opts.dir), assets: cyclesAssetPinsHash(opts.script), blender: blenderVersion };
}

/**
 * A scene contract without what cannot change a Cycles frame: the look's component names (`look.refs`; their values
 * are in the contract) and the minor contract version (minor versions only add optional fields: the same fields mean
 * the same frame).
 */
export function contractForReuse(c: unknown): string {
  const copy = JSON.parse(JSON.stringify(c)) as { contractVersion?: string; look?: { refs?: unknown } };
  if (copy.look) delete copy.look.refs;
  if (copy.contractVersion) copy.contractVersion = copy.contractVersion.split('.')[0];
  return JSON.stringify(copy);
}

/**
 * Key under which `lookref --reuse-cycles` may take a frame from an earlier run: the contract (contractForReuse), the
 * set's content, the frame number and the adapter facts. Two runs share a frame only if every input is equal.
 */
export function cyclesReuseKey(contract: unknown, setGlb: string, frame: number, facts: Record<string, string>): string {
  const h = crypto.createHash('sha256');
  h.update(contractForReuse(contract));
  h.update(glbContentHash(fs.readFileSync(setGlb)));
  h.update(String(frame));
  h.update(JSON.stringify(Object.entries(facts).sort()));
  return h.digest('hex').slice(0, 32);
}
