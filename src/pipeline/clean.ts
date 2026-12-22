/**
 * Cleanup under a production's output directory (ADR-043, docs/production/adr/ADR-043-resources-retention.md): the
 * temporary files of writers that have ended (swept at the start of every run, and by every `fae clean`), and what
 * `fae clean` removes on request: kept frames, stale shot intermediates, old unpinned versions and orphan version
 * directories, and outbox staging of confirmed sends.
 *
 * Invariants, enforced here and tested (tests/clean.test.ts):
 *   1. the kept frames of a shot are deleted only when its intermediate is verified for them: state.json records the
 *      shot as encoded from exactly this frame set (its frame key), its file still verifies (exists, frame count, size,
 *      SHA-256), and no input of the set that can be checked differs from the project now. Otherwise they are its
 *      recovery point and stay;
 *   2. a pinned version (approved, or delivered at least once) is never removed;
 *   3. unpinned draft, preview and high versions keep the newest DRAFT_HISTORY_KEEP (5) per quality; finals are
 *      archived, never pruned (catalogue.ts pruneVersionBytes);
 *   4. a stale frame set (a recorded input differs from the project now, the spec no longer has the shot, or the shot no
 *      longer asks for the backend that drew the set) is always removable, and so are frame files no manifest records;
 *   5. every category says what it frees, in bytes, and a dry run removes nothing.
 * An orphan version directory (no catalogue entry) is removed only after confirmation (`yes`): it is never adopted. A
 * production without a catalogue has no orphans (a pinned version cannot be told from one): its directories stay. An
 * outbox staging that no send records (a delivery stopped between the two) goes only after confirmation too: its files
 * may have been sent.
 * Outbox staging goes once the latest send of its version to its target is confirmed as retrieved; a staging of one send
 * (`v<NNNN>-<target>-<6 hex>`, recorded as that send's location) also goes once its own send is confirmed.
 *
 * Every function that removes something must run under the project's run lock (output/<id>/.run.lock): a run holds it
 * for its whole length, and `cleanProject` takes it at once (failing, naming the holder, while a run is in progress).
 * Holding it proves that no run of the project is alive, so the temporary files only runs write (named by their run, or
 * with no owner at all) belong to ended runs. Temporary files any process may write (`.<name>.<pid>-….fae-tmp`) are
 * removed only once their pid is gone (a record writer's name also carries its boot: of another boot, after ten
 * minutes), and so are the directories a delivery or an outbox is staged in (`.tmp-<pid>-<boot>-<hex>`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { TEMP_SUFFIX } from '../core/atomic-write.js';
import { ORIGIN_FILE, bindOutputOrigin, outDir, projectDir } from '../core/paths.js';
import type { ProductionSpec } from '../core/schema.js';
import { QUALITY, type QualityName } from '../engines/render/index.js';
import { FRAME_MANIFEST, releaseFrames } from '../lib/media/frames.js';
import { verifyShotFile } from './cache.js';
import {
  catalogueFile,
  findOrphans,
  pinned,
  pruneVersionBytes,
  readCatalogue,
  registeredHere,
  resolveStoredPath,
  storedPath,
  versionDirOf,
  versionOf,
  versionTag,
  type CatalogueDelivery,
  type CatalogueFile,
} from './catalogue.js';
import { DIR_LOCK_FILE, bootId, bootsDiffer, withDirLock } from './dir-lock.js';
import { DRAFT_HISTORY_KEEP } from './draft-history.js';
import { loadSpec } from './production.js';
import { keptFrameSets, shortFact, type KeptFrameSet } from './resources.js';
import { loadState, shotFile, type ShotState } from './state.js';

export const CLEAN_CATEGORIES = ['temp', 'frames', 'shots', 'versions', 'outbox'] as const;
export type CleanCategory = (typeof CLEAN_CATEGORIES)[number];

/** One thing `fae clean` found: removable (with what removing it does), or kept (with why). */
export interface CleanItem {
  category: CleanCategory;
  /** absolute path */
  path: string;
  /** relative to output/<id>/, `/` separators */
  rel: string;
  bytes: number;
  reason: string;
  /** how it goes: removed whole; frames released (deleted, the manifest kept as a record); a version's bytes pruned */
  action?: 'remove' | 'release' | 'prune';
  /** the version (versions, outbox) */
  version?: number;
  /** removed only with confirmation (`yes`): an orphan version directory, an outbox staging no send records */
  confirm?: boolean;
}

export interface CleanPlan {
  project: string;
  /** what would be removed (or released, or pruned) */
  remove: CleanItem[];
  /** what stays, and why */
  keep: CleanItem[];
}

export interface CleanResult extends CleanPlan {
  dryRun: boolean;
  /** what was removed (empty on a dry run) */
  removed: CleanItem[];
  /** removable only with confirmation, and not confirmed */
  unconfirmed: CleanItem[];
  /** bytes freed (or that would be, on a dry run) per category */
  freed: Record<CleanCategory, number>;
  /** what could not be removed, and why */
  errors: Array<{ item: CleanItem; error: string }>;
}

// ------------------------------------------------------------------------------------------------- sizes, names

/** The bytes of a file, or of a directory and everything in it (links not followed); 0 for what is gone. */
export function bytesOf(p: string): number {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(p);
  } catch {
    return 0;
  }
  if (!st.isDirectory()) return st.size;
  let n = 0;
  for (const e of fs.readdirSync(p)) n += bytesOf(path.join(p, e));
  return n;
}

const relOf = (base: string, p: string) => path.relative(base, p).split(path.sep).join('/');

/** A run id as it names temporary files (frames: `frameRunTag`, letters, digits and `-`): the run ids runner.ts makes. */
const RUN_TAG = /^\d{4}-\d{2}-\d{2}T[0-9-]+Z(?:-[0-9A-Za-z]+)?$/;
/** writeFileAtomic's default tag: `<pid>-<8 hex>` */
const PID_TAG = /^(\d+)-[0-9a-f]+$/;
/** a record writer's tag: `<pid>-<boot>-<8 hex>` (production.ts) */
const PID_BOOT_TAG = /^(\d+)-([bt][0-9a-f]+)-[0-9a-f]+$/;
/** a writer of another boot is left this long before its temporary file counts as abandoned (as production.ts does) */
const FOREIGN_TEMP_AGE_MS = 10 * 60_000;

/** The run tag of a run id (as frameRunTag makes it). */
const runTag = (runId: string) => runId.replace(/[^A-Za-z0-9-]/g, '-');

function pidGone(pid: number): boolean {
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** How the owner of a temporary file is judged; injectable for tests. */
export interface TempOwnerProbes {
  pidGone?: (pid: number) => boolean;
  bootId?: () => string;
  now?: () => number;
}

/**
 * The owner of a temporary atomic-write file named by its tag, and whether it has certainly ended, for a sweep under
 * the run lock: a run's tag (another run than `currentRun`: ended, as the lock proves), a pid (gone), a pid and boot
 * (gone on this boot; of another boot and older than ten minutes). An unknown tag is never judged ended.
 */
export function tempTagEnded(tag: string, file: string, currentRun: string | undefined, p: TempOwnerProbes = {}): { owner: string; ended: boolean } {
  const gone = p.pidGone ?? pidGone;
  const pb = PID_BOOT_TAG.exec(tag);
  if (pb) {
    const pid = Number(pb[1]);
    if (bootsDiffer(pb[2], (p.bootId ?? bootId)())) {
      let age = 0;
      try {
        age = (p.now ?? Date.now)() - fs.statSync(file).mtimeMs;
      } catch {
        return { owner: `pid ${pid} (another boot)`, ended: false };
      }
      return { owner: `pid ${pid} (another boot)`, ended: age > FOREIGN_TEMP_AGE_MS };
    }
    return { owner: `pid ${pid}`, ended: gone(pid) };
  }
  if (RUN_TAG.test(tag)) return { owner: `run ${tag}`, ended: currentRun === undefined || tag !== runTag(currentRun) };
  const pt = PID_TAG.exec(tag);
  if (pt) return { owner: `pid ${pt[1]}`, ended: gone(Number(pt[1])) };
  return { owner: `unknown (${tag})`, ended: false };
}

/** `.<name>.<tag>.fae-tmp` → its tag (the name itself may hold dots), or undefined. */
function atomicTempTag(name: string): string | undefined {
  if (!name.startsWith('.') || !name.endsWith(TEMP_SUFFIX)) return undefined;
  const inner = name.slice(1, -TEMP_SUFFIX.length);
  const dot = inner.lastIndexOf('.');
  if (dot <= 0) return undefined;
  const tag = inner.slice(dot + 1);
  return /^[A-Za-z0-9-]+$/.test(tag) ? tag : undefined;
}

/** `<name>.<runId>.partial.mp4` (encode from frames, Cycles) → the run id; `<name>.mp4.partial.mp4` and `<id>[.q].partial.mp4` → null (no owner). */
function partialOwner(name: string): string | null | undefined {
  if (!name.endsWith('.partial.mp4')) return undefined;
  const stem = name.slice(0, -'.partial.mp4'.length);
  const dot = stem.lastIndexOf('.');
  const tag = dot > 0 ? stem.slice(dot + 1) : '';
  return RUN_TAG.test(tag) ? tag : null;
}

/** `v0007-final.tmp-<runId>` → the run id. */
const VERSION_TEMP = /^v\d{4,}-[a-z]+\.tmp-(.+)$/;
/**
 * `delivery/.v0007-….tmp-<tag>` and `outbox/v0007-….tmp-<tag>` (deliver.ts, transports/outbox.ts), published by a rename
 * → the writer's tag: `<pid>-<boot>-<hex>`, the pid alone before 2026-12-22.
 */
const STAGING_TEMP = /^\.?v\d{4,}-.+\.tmp-(.+)$/;

/**
 * The temporary files and directories under output/<id>/ and whether their writer has ended (call it under the run
 * lock; `currentRun` is the run that holds it, whose own files are never removed):
 *   - `.<name>.<tag>.fae-tmp` (atomic writes, frames): by the tag's owner (tempTagEnded);
 *   - `*.partial.mp4` in shots/ and final/ (encodes): only runs write them, so any but the current run's has ended;
 *   - `outputs/v<NNNN>-<q>.tmp-<runId>/` (a registration that did not finish): any but the current run's;
 *   - `delivery/.v<NNNN>-….tmp-<tag>/` and `outbox/v<NNNN>-….tmp-<tag>/` (a delivery that did not finish): by the tag's
 *     owner.
 * Not looked into: the published version directories and delivery packages (immutable), and the run lock's own files
 * (dir-lock.ts sweeps them).
 */
export function findTemps(id: string, o: { currentRun?: string } & TempOwnerProbes = {}): { removable: CleanItem[]; kept: CleanItem[] } {
  const base = outDir(id).base;
  const removable: CleanItem[] = [];
  const kept: CleanItem[] = [];
  const item = (p: string, ended: boolean, reason: string) =>
    (ended ? removable : kept).push({ category: 'temp', path: p, rel: relOf(base, p), bytes: bytesOf(p), reason, ...(ended ? { action: 'remove' as const } : {}) });
  const { shots, final, outbox } = outDir(id);
  const delivery = path.join(base, 'delivery');
  const encodeDir = (dir: string) => dir === final || path.dirname(dir) === shots;
  const walk = (dir: string, top: boolean) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (top && (e.name === DIR_LOCK_FILE || e.name.startsWith(`${DIR_LOCK_FILE}.`))) continue;
      if (e.isDirectory()) {
        if (path.basename(dir) === 'outputs' && path.dirname(dir) === base) {
          const m = VERSION_TEMP.exec(e.name);
          if (m) {
            const mine = o.currentRun !== undefined && m[1] === o.currentRun;
            item(p, !mine, mine ? 'the registration of the run in progress' : `a registration of run ${m[1]} that did not finish (that run has ended)`);
          }
          continue; // a published version directory is immutable: nothing in it is a temporary file
        }
        const staging = dir === delivery || dir === outbox ? STAGING_TEMP.exec(e.name) : null;
        if (staging) {
          const t = tempTagEnded(/^\d+$/.test(staging[1]) ? `${staging[1]}-0` : staging[1], p, o.currentRun, o);
          item(p, t.ended, t.ended ? `a delivery staged by ${t.owner}, which has ended` : `a delivery staged by ${t.owner}, which may still be at work`);
          continue;
        }
        if (dir === delivery) continue; // a published package is immutable too
        walk(p, false);
        continue;
      }
      if (!e.isFile()) continue;
      const tag = atomicTempTag(e.name);
      if (tag !== undefined) {
        const t = tempTagEnded(tag, p, o.currentRun, o);
        item(p, t.ended, t.ended ? `a temporary write of ${t.owner}, which has ended` : `a temporary write of ${t.owner}, which may still be writing`);
        continue;
      }
      // an encode's partial file: only in shots/ and final/, which only runs write (look-dev and stills write elsewhere)
      const owner = encodeDir(dir) ? partialOwner(e.name) : undefined;
      if (owner === undefined) continue;
      const mine = owner !== null && o.currentRun !== undefined && owner === runTag(o.currentRun);
      item(p, !mine, mine ? 'an encode of the run in progress' : `an encode of ${owner ? `run ${owner}` : 'a run'} that did not finish (only runs write it; the run lock shows none is alive)`);
    }
  };
  walk(base, true);
  return { removable, kept };
}

/** Remove the temporary files of ended writers under output/<id>/ (findTemps). Call it under the run lock. */
export function sweepTemps(id: string, o: { currentRun?: string } & TempOwnerProbes = {}): { removed: CleanItem[]; kept: CleanItem[]; bytes: number; errors: string[] } {
  const { removable, kept } = findTemps(id, o);
  const removed: CleanItem[] = [];
  const errors: string[] = [];
  for (const t of removable) {
    try {
      fs.rmSync(t.path, { recursive: true, force: true });
      removed.push(t);
    } catch (e) {
      errors.push(`${t.rel}: ${(e as Error).message}`);
    }
  }
  return { removed, kept, bytes: removed.reduce((n, t) => n + t.bytes, 0), errors };
}

// ------------------------------------------------------------------------------------------------- the plan

/** How a shot intermediate is checked (verifyShotFile; injectable: tests need no ffprobe). */
export type VerifyShot = typeof verifyShotFile;

export interface CleanOptions {
  categories: ReadonlySet<CleanCategory>;
  /** only this tier's frames and shot intermediates (default: every tier) */
  quality?: QualityName;
  /** the run in progress that holds the lock (its temporary files stay) */
  currentRun?: string;
  /** versions kept per quality other than final (default DRAFT_HISTORY_KEEP) */
  keep?: number;
  verifyShot?: VerifyShot;
  /** the runtime bundle hash (default: read when the bundle is current) */
  runtimeHash?: string | null;
  spec?: ProductionSpec;
  probes?: TempOwnerProbes;
}

/** What a recorded shot intermediate must be (old records carry no size: the tier's). */
const expectation = (st: ShotState, quality: string) => {
  const q = QUALITY[quality as QualityName];
  return { frames: st.frames, width: st.width ?? q?.width ?? 0, height: st.height ?? q?.height ?? 0, sha256: st.sha256 };
};

/** Whether a kept set may go (invariants 1 and 4), and how. */
async function judgeFrames(
  id: string,
  set: KeptFrameSet,
  verify: VerifyShot,
  states: ReturnType<typeof loadState>,
): Promise<{ remove: boolean; action: 'remove' | 'release'; reason: string; bytes: number }> {
  const i = set.inspection;
  const manifestBytes = bytesOf(path.join(set.dir, FRAME_MANIFEST));
  if (set.stale.length) {
    // a shot that is gone, or that another backend draws now, is not rendered over them: only this removes them
    const unused = set.stale.some((d) => d.fact === 'shot' || d.fact === 'backend');
    return {
      remove: true,
      action: 'remove',
      bytes: i.bytes,
      reason: `stale (${set.stale.map((d) => `${d.fact} ${shortFact(d.was)} → ${shortFact(d.now)}`).join('; ')}): ${unused ? 'no render uses them' : 'the next render discards them'}`,
    };
  }
  if (!i.manifest) return { remove: true, action: 'remove', bytes: i.bytes, reason: 'frame files no manifest records: the next render deletes them' };
  if (i.released) return { remove: false, action: 'release', bytes: i.bytes, reason: `released already (${i.released.reason}, ${i.released.at}): only its record is left` };
  const st = states.shots[set.quality]?.[set.shot];
  const recovery = 'they are its recovery point';
  if (!st) return { remove: false, action: 'release', bytes: i.bytes, reason: `${set.shot} has no recorded intermediate at ${set.quality}: ${recovery}` };
  if (st.frameSet?.key !== i.manifest.key)
    return { remove: false, action: 'release', bytes: i.bytes, reason: `the recorded intermediate of ${set.shot} was not encoded from these frames: ${recovery}` };
  const problem = await verify(shotFile(outDir(id).shots, set.quality, set.shot), expectation(st, set.quality));
  if (problem) return { remove: false, action: 'release', bytes: i.bytes, reason: `the intermediate of ${set.shot} does not verify (${problem}): ${recovery}` };
  return {
    remove: true,
    action: 'release',
    bytes: Math.max(0, i.bytes - manifestBytes),
    reason: `the intermediate of ${set.shot} is verified for these frames${set.unchecked.length ? ` (not re-checked here: ${set.unchecked.join(', ')}; the intermediate is the recovery point either way)` : ''}`,
  };
}

const VERSION_QUALITIES = ['draft', 'preview', 'high', 'final'] as const;

/** A send's retrieval states that confirm it arrived: its outbox staging has done its work. */
const CONFIRMED: ReadonlySet<string> = new Set(['automated', 'user-confirmed']);

/** An outbox staging of one send, as `fae deliver --transport=outbox` names it: `v<NNNN>-<target>-<6 hex>` (ADR-041). */
const OWN_STAGING = /^v\d{4,}-.+-[0-9a-f]{6}$/;

/** The path a catalogue records for `file` (relative to the output directory), or undefined outside it. */
function storedPathOf(file: string): string | undefined {
  try {
    return storedPath(file);
  } catch {
    return undefined;
  }
}

/** The send recorded last (by its creation time; ties in record order). */
const latestSend = (sends: CatalogueDelivery[]): CatalogueDelivery | undefined =>
  sends.reduce<CatalogueDelivery | undefined>((last, d) => (!last || Date.parse(d.createdAt) >= Date.parse(last.createdAt) ? d : last), undefined);

/**
 * The catalogue that knows every version directory of the output directory, or undefined: of a protected production
 * whose local catalogue is gone, only the approved finals are left (they are committed), so any other version directory
 * would look like an orphan and any send of one like no send.
 */
const catalogueHere = (id: string) => (fs.existsSync(catalogueFile(id)) ? readCatalogue(id) : undefined);

/**
 * What `fae clean` would remove and keep, category by category (nothing is changed). Call it under the run lock (the
 * plan is applied by applyClean in the same lock).
 */
export async function planClean(id: string, o: CleanOptions): Promise<CleanPlan> {
  const base = outDir(id).base;
  const dirs = outDir(id);
  const spec = o.spec ?? loadSpec(id);
  const verify = o.verifyShot ?? verifyShotFile;
  const remove: CleanItem[] = [];
  const keep: CleanItem[] = [];
  const add = (it: CleanItem, removable: boolean) => (removable ? remove : keep).push(it);
  const want = (c: CleanCategory) => o.categories.has(c);

  if (want('temp')) {
    const t = findTemps(id, { currentRun: o.currentRun, ...o.probes });
    remove.push(...t.removable);
    keep.push(...t.kept);
  }

  if (want('frames')) {
    const states = loadState(id);
    for (const set of keptFrameSets(id, spec, { quality: o.quality, hash: false, ...(o.runtimeHash !== undefined ? { runtimeHash: o.runtimeHash } : {}) })) {
      const j = await judgeFrames(id, set, verify, states);
      add(
        { category: 'frames', path: set.dir, rel: relOf(base, set.dir), bytes: j.bytes, reason: `${set.shot} ${set.quality} ${set.backend}: ${j.reason}`, ...(j.remove ? { action: j.action } : {}) },
        j.remove,
      );
    }
  }

  if (want('shots')) {
    const states = loadState(id);
    const tiers = o.quality ? [o.quality] : VERSION_QUALITIES;
    for (const q of tiers) {
      const dir = path.join(dirs.shots, q);
      let names: string[] = [];
      try {
        names = fs.readdirSync(dir).sort();
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith('.mp4') || name.endsWith('.partial.mp4')) continue;
        const p = path.join(dir, name);
        const shot = name.slice(0, -4);
        const it = { category: 'shots' as const, path: p, rel: relOf(base, p), bytes: bytesOf(p) };
        const st = states.shots[q]?.[shot];
        if (!spec.shots.some((s) => s.id === shot)) {
          add({ ...it, action: 'remove', reason: `${shot} ${q}: the spec has no shot ${shot}` }, true);
          continue;
        }
        if (!st) {
          add({ ...it, action: 'remove', reason: `${shot} ${q}: not recorded in state.json, so no run reuses it` }, true);
          continue;
        }
        const problem = await verify(p, expectation(st, q));
        if (problem) add({ ...it, action: 'remove', reason: `${shot} ${q}: does not verify (${problem}); a run renders it again` }, true);
        else add({ ...it, reason: `${shot} ${q}: the verified render cache of the shot (a run reuses it)` }, false);
      }
    }
  }

  if (want('versions')) {
    const cat = catalogueHere(id);
    const keepN = o.keep ?? DRAFT_HISTORY_KEEP;
    for (const q of VERSION_QUALITIES) {
      // those registered in another output directory are not under this one (pruneVersionBytes leaves them alone too)
      const held = (cat?.entries ?? []).filter((e) => e.quality === q && versionDirOf(e) && registeredHere(e) && e.outputs.some((x) => x.present)).sort((a, b) => b.version - a.version);
      held.forEach((e, n) => {
        const dir = versionDirOf(e)!;
        const p = resolveStoredPath(dir);
        const it = { category: 'versions' as const, path: p, rel: relOf(base, p), bytes: bytesOf(p), version: e.version };
        if (pinned(e)) add({ ...it, reason: `${versionTag(e.version)} ${q}: pinned (${e.status === 'approved' ? 'approved' : 'delivered'}): never pruned or cleaned` }, false);
        else if (q === 'final') add({ ...it, reason: `${versionTag(e.version)} final: finals are archived, never pruned` }, false);
        else if (n < keepN) add({ ...it, reason: `${versionTag(e.version)} ${q}: one of the newest ${keepN} ${q} versions` }, false);
        else add({ ...it, action: 'prune', reason: `${versionTag(e.version)} ${q}: older than the newest ${keepN} ${q} versions and not pinned (its entry stays, marked not present)` }, true);
      });
    }
    for (const orphan of findOrphans(id, cat)) {
      const p = path.join(dirs.outputs, orphan.name);
      // a temporary registration directory is a temp file (category temp): it is swept without confirmation
      if (VERSION_TEMP.test(orphan.name)) continue;
      // without a catalogue every version directory looks like an orphan, the pinned ones too (a catalogue.json that
      // is not in this checkout, or was deleted): none can be told from a version that is approved or delivered
      if (!cat) {
        add(
          {
            category: 'versions',
            path: p,
            rel: relOf(base, p),
            bytes: bytesOf(p),
            reason: `${orphan.name}: the production has no catalogue (no ${path.basename(catalogueFile(id))}), so a pinned version cannot be told from an orphan: kept (restore the catalogue, or remove it by hand)`,
          },
          false,
        );
        continue;
      }
      add(
        {
          category: 'versions',
          path: p,
          rel: relOf(base, p),
          bytes: bytesOf(p),
          action: 'remove',
          confirm: true,
          reason: `${orphan.name}: ${orphan.reason}; never adopted, removed only with confirmation`,
        },
        true,
      );
    }
  }

  if (want('outbox')) {
    const cat = catalogueHere(id);
    let names: string[] = [];
    try {
      names = fs.readdirSync(dirs.outbox).sort();
    } catch {
      names = [];
    }
    for (const name of names) {
      if (STAGING_TEMP.test(name)) continue; // not published yet: a temp file (category temp)
      const p = path.join(dirs.outbox, name);
      const it = { category: 'outbox' as const, path: p, rel: relOf(base, p), bytes: bytesOf(p) };
      const m = /^v(\d{4,})-/.exec(name);
      if (!m) {
        add({ ...it, reason: `${name}: not an outbox staging directory (v<NNNN>-<target>)` }, false);
        continue;
      }
      const v = Number(m[1]);
      const target = name.slice(m[0].length);
      if (!cat) {
        add({ ...it, version: v, reason: `${name}: the production has no catalogue (no ${path.basename(catalogueFile(id))}): its sends cannot be read, so it stays` }, false);
        continue;
      }
      const e = versionOf(cat, v);
      if (!e) {
        add({ ...it, action: 'remove', version: v, reason: `${name}: the catalogue has no ${versionTag(v)}` }, true);
        continue;
      }
      // `fae deliver --transport=outbox` stages every send in a directory of its own, v<NNNN>-<target>-<6 hex>, and
      // records it as the send's location.path (ADR-041): that send owns the directory. It goes once its own send, or
      // the latest send of the version to the same target, is confirmed. A directory no send records (the delivery was
      // stopped before it was recorded) may have been sent by hand all the same: it goes only when confirmed.
      const stored = storedPathOf(p);
      const own = stored === undefined ? undefined : e.deliveries.find((d) => d.transport === 'outbox' && d.location.path === stored);
      if (own || OWN_STAGING.test(name)) {
        const latest = own && latestSend(e.deliveries.filter((d) => d.transport === 'outbox' && d.target === own.target));
        if (!own)
          add(
            {
              ...it,
              action: 'remove',
              confirm: true,
              version: v,
              reason: `${name}: no outbox send of ${versionTag(v)} is recorded with this directory (a delivery stopped before it was recorded; its files may have been sent): removed only with confirmation`,
            },
            true,
          );
        else if (CONFIRMED.has(own.retrieval.state))
          add(
            { ...it, action: 'remove', version: v, reason: `${name}: its send ${own.id} of ${versionTag(v)} to ${own.target} was retrieved (${own.retrieval.state}); the version keeps the bytes` },
            true,
          );
        else if (latest && CONFIRMED.has(latest.retrieval.state))
          add(
            {
              ...it,
              action: 'remove',
              version: v,
              reason: `${name}: its send ${own.id} is ${own.retrieval.state}, and a later send of ${versionTag(v)} to ${own.target} was retrieved (${latest.retrieval.state}); the version keeps the bytes`,
            },
            true,
          );
        else
          add(
            {
              ...it,
              version: v,
              reason: `${name}: its send ${own.id} of ${versionTag(v)} to ${own.target} is ${own.retrieval.state}${latest && latest !== own ? `, and the latest send to ${own.target} is ${latest.retrieval.state}` : ''}, not confirmed yet`,
            },
            false,
          );
        continue;
      }
      // a staging named v<NNNN>-<target> is the latest outbox send of this version to this target (a send to another
      // target, or by another transport, is not this one)
      const send = latestSend(e.deliveries.filter((d) => d.transport === 'outbox' && d.target === target));
      if (!send)
        add(
          {
            ...it,
            action: 'remove',
            confirm: true,
            version: v,
            reason: `${name}: no outbox send of ${versionTag(v)} to ${target || '(no target)'} is recorded (a delivery stopped before it was recorded; its files may have been sent): removed only with confirmation`,
          },
          true,
        );
      else if (CONFIRMED.has(send.retrieval.state))
        add({ ...it, action: 'remove', version: v, reason: `${name}: the latest send of ${versionTag(v)} to ${target} was retrieved (${send.retrieval.state}); the version keeps the bytes` }, true);
      else add({ ...it, version: v, reason: `${name}: the latest send of ${versionTag(v)} to ${target} is ${send.retrieval.state}, not confirmed yet` }, false);
    }
  }
  return { project: id, remove, keep };
}

/** Apply a plan (under the same run lock it was made in). What needs confirmation (`confirm`) is removed only when `yes`. */
export async function applyClean(id: string, plan: CleanPlan, o: { yes?: boolean; keep?: number } = {}): Promise<Pick<CleanResult, 'removed' | 'unconfirmed' | 'errors'>> {
  const removed: CleanItem[] = [];
  const unconfirmed: CleanItem[] = [];
  const errors: CleanResult['errors'] = [];
  const prune = plan.remove.filter((i) => i.action === 'prune');
  for (const it of plan.remove) {
    if (it.action === 'prune') continue;
    if (it.confirm && !o.yes) {
      unconfirmed.push(it);
      continue;
    }
    try {
      if (it.action === 'release') {
        const key = JSON.parse(fs.readFileSync(path.join(it.path, FRAME_MANIFEST), 'utf8')).key as string;
        releaseFrames(it.path, key, 'fae clean frames (intermediate verified)');
      } else fs.rmSync(it.path, { recursive: true, force: true });
      removed.push(it);
    } catch (e) {
      errors.push({ item: it, error: (e as Error).message });
    }
  }
  if (prune.length) {
    // the catalogue prunes under the record lock and never a pinned version (it reads the catalogue again)
    try {
      const done = new Set(await pruneVersionBytes(id, { keep: o.keep }));
      for (const it of prune) {
        if (done.has(it.version!)) removed.push(it);
        else errors.push({ item: it, error: 'not pruned: the catalogue changed since the plan (pinned, or pruned already)' });
      }
    } catch (e) {
      for (const it of prune) errors.push({ item: it, error: (e as Error).message });
    }
  }
  return { removed, unconfirmed, errors };
}

const sumBy = (items: CleanItem[]) => {
  const out = Object.fromEntries(CLEAN_CATEGORIES.map((c) => [c, 0])) as Record<CleanCategory, number>;
  for (const it of items) out[it.category] += it.bytes;
  return out;
};

/** Holder text for a run lock (null: a lock that cannot be read). */
const holderText = (h: { pid: number; host: string; since: string } | undefined) => (h ? `pid ${h.pid} on ${h.host}, since ${h.since}` : 'a run lock that cannot be read');

/**
 * `fae clean`: take the project's run lock at once (a run in progress makes it fail, naming the holder), plan, and
 * (unless `dryRun`) apply. Temporary files of ended writers are always in the plan.
 */
export async function cleanProject(id: string, o: Omit<CleanOptions, 'currentRun'> & { dryRun?: boolean; yes?: boolean; lockWaitMs?: number }): Promise<CleanResult> {
  // the id names a directory under output/: one that is a path (`../x`) is refused before any directory is touched
  // (projectDir checks it; outDir does not)
  projectDir(id);
  const base = outDir(id).base;
  if (!fs.existsSync(base)) {
    const empty = sumBy([]);
    return { project: id, remove: [], keep: [], dryRun: !!o.dryRun, removed: [], unconfirmed: [], freed: empty, errors: [] };
  }
  return withDirLock(
    base,
    async () => {
      // the output directory belongs to one projects tree, as for a run (bindOutputOrigin): judged against another
      // tree's spec and catalogue, valid frames would read as stale, and pruning would write that tree's catalogue. A
      // dry run writes nothing: it checks a recorded origin and binds none
      if (!o.dryRun || fs.existsSync(path.join(base, ORIGIN_FILE))) bindOutputOrigin(base, path.dirname(projectDir(id)));
      const categories = new Set<CleanCategory>([...o.categories, 'temp']);
      const plan = await planClean(id, { ...o, categories });
      if (o.dryRun) {
        return { ...plan, dryRun: true, removed: [], unconfirmed: plan.remove.filter((i) => i.confirm && !o.yes), freed: sumBy(plan.remove.filter((i) => !i.confirm || o.yes)), errors: [] };
      }
      const r = await applyClean(id, plan, { yes: o.yes, keep: o.keep });
      return { ...plan, dryRun: false, ...r, freed: sumBy(r.removed) };
    },
    {
      role: 'cli',
      pollMs: 50,
      maxWaitMs: o.lockWaitMs ?? 5_000,
      onWait: (holder) => {
        throw new Error(`${id}: a run is in progress (${holderText(holder)}): fae clean waits for it to end (fae status ${id}), or cancel it (fae cancel ${id})`);
      },
    },
  );
}

/** Re-exported for the command: the catalogue a plan's versions were judged by. */
export type { CatalogueFile };
