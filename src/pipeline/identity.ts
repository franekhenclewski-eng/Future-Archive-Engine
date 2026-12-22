/**
 * Retitling a film. The user decides; this only carries the decision through every place a title lives:
 *  - title, concept.title and the end card;
 *  - with `rename`: the project id, the directory projects/<id>, the output directory and production.json. A production
 *    with a catalogue version is not renamed (its entries, their paths and its version directories carry the id), nor is
 *    one with a run in progress;
 *  - without `rename`: the id stays and the title it was made from is recorded as `workingTitle`.
 * The spec changes, so an earlier script approval no longer matches (the user approves again). History entries keep
 * the paths they were written with.
 */
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../core/paths.js';
import { formatArchive, loadSeriesConfig, slugify, type SeriesConfig } from '../core/config.js';
import { parseProductionSpec } from '../core/schema.js';
import { endCardText, parseProjectId, renderScript } from '../engines/story/index.js';
import { parseCatalogue, versionTag } from './catalogue.js';
import { tryDirLockSync, type DirLockOwner } from './dir-lock.js';
import { renamingRecords, runsInProgress, serialiseRecord, writeRecord, type ProductionRecord } from './production.js';

interface RawSpec {
  id: string;
  archiveNumber: number;
  title: string;
  workingTitle?: string;
  concept?: { title?: string };
  shots: Array<{ overlays?: Array<{ kind: string; text: string }> }>;
  [k: string]: unknown;
}

/** Pure part: the new raw spec (as written in project.json, no schema defaults added) and its id. */
export function retitleRaw(raw: RawSpec, title: string, series: SeriesConfig, opts: { rename: boolean }): { raw: RawSpec; id: string; changes: string[] } {
  const t = title.trim();
  if (!t) throw new Error('title must not be empty');
  const out: RawSpec = JSON.parse(JSON.stringify(raw));
  const changes: string[] = [];
  const oldTitle = out.title;
  if (oldTitle !== t) changes.push(`title: "${oldTitle}" → "${t}"`);
  out.title = t;
  if (out.concept && out.concept.title !== t) {
    changes.push(`concept.title: "${out.concept.title}" → "${t}"`);
    out.concept.title = t;
  }
  const card = endCardText({ archiveNumber: out.archiveNumber, title: t }, series);
  for (const shot of out.shots)
    for (const o of shot.overlays ?? [])
      if (o.kind === 'end-card' && o.text !== card) {
        changes.push(`end card: "${o.text}" → "${card}"`);
        o.text = card;
      }
  let id = out.id;
  const slug = parseProjectId(out.id, series.projectIdPattern).slug;
  if (opts.rename) {
    id = formatArchive(series.projectIdPattern, out.archiveNumber, slugify(t));
    if (id !== out.id) changes.push(`id: ${out.id} → ${id}`);
    out.id = id;
    if (out.workingTitle) {
      changes.push(`workingTitle "${out.workingTitle}" removed`);
      delete out.workingTitle;
    }
  } else if (slug !== undefined && slug !== slugify(t) && !(out.workingTitle && slugify(out.workingTitle) === slug)) {
    // keep the id: record the title it was made from (the old title if it matches, else the slug in words)
    const wt = slugify(oldTitle) === slug ? oldTitle : slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    out.workingTitle = wt;
    changes.push(`workingTitle: "${wt}" (the id ${out.id} is kept)`);
  }
  return { raw: out, id, changes };
}

export interface RetitleResult {
  oldId: string;
  id: string;
  changes: string[];
  moved: string[];
}

/** The catalogue files a production may have: beside its record, and in its output directory (a protected production). */
/** The production that the last run in an output directory was of (its state.json); undefined when nothing tells. */
function ranFor(outputDir: string): unknown {
  try {
    return (JSON.parse(fs.readFileSync(path.join(outputDir, 'state.json'), 'utf8')) as { project?: unknown }).project;
  } catch {
    return undefined;
  }
}

const cataloguesOf = (dir: string, outputDir: string) => [path.join(dir, 'catalogue.json'), path.join(outputDir, 'catalogue.local.json')].filter((f) => fs.existsSync(f));

/**
 * Do `steps`, which hand what undoes each of them to `done`: when one fails, those done are undone, the last one first,
 * and it fails as that step did. It stops at one that cannot be undone, and says so: the steps before that one stay done,
 * as they would after a kill.
 */
function allOrNothing<T>(steps: (done: (undo: () => void) => void) => T): T {
  const undo: Array<() => void> = [];
  try {
    return steps((u) => void undo.unshift(u));
  } catch (e) {
    for (const u of undo)
      try {
        u();
      } catch (f) {
        throw new Error(`${(e as Error).message}; and what was done before it could not be undone (${(f as Error).message}): run the command again to finish it`, { cause: e });
      }
    throw e;
  }
}

/**
 * Move the production `oldId` to the id `id`: `spec` (project.json and script.md with the new id, by name), the id in its
 * records, its output directory and projects/<id>, holding the run lock of the output directory and the record lock.
 * Refused, with nothing moved:
 *  - while a run is in progress: its lock is taken at once, and a run of another output directory (whose lock is there) is
 *    told by its entry in the record, as every command tells it (markInterruptedRuns);
 *  - once the catalogue has a version that names another id than `id`: entries are immutable, and their ids, paths and
 *    version directories (and the deliveries made of them) name it.
 * A step that fails is undone with those before it. A process killed in between undoes nothing, but the files are written
 * before anything is moved, project.json last of them, so running the command again finishes it. Killed between the two
 * moves it leaves output/<id> beside projects/<oldId>: that directory is taken as already moved when its state names
 * `oldId`, and is refused as another production's otherwise. A catalogue may name the directory, the spec it
 * holds (`specId`: a directory need not be named after its spec) or, after such a kill, `id`.
 * Returns what was moved.
 */
function renameProduction(oldId: string, specId: string, id: string, spec: ReadonlyArray<[name: string, text: string]>, projectsRoot: string, outputRoot: string): string[] {
  const [dir, target] = [oldId, id].map((x) => path.join(projectsRoot, x));
  const [outOld, outNew] = [oldId, id].map((x) => path.join(outputRoot, x));
  const hasOutput = fs.existsSync(outOld);
  const outputMoved = !hasOutput && ranFor(outNew) === oldId;
  for (const f of outputMoved ? [target] : [target, outNew]) if (fs.existsSync(f)) throw new Error(`cannot rename: ${f} already exists`);
  const outputDir = outputMoved ? outNew : outOld;
  const recordFile = path.join(dir, 'production.json');
  const read = (f: string) => fs.readFileSync(f, 'utf8');
  const readCatalogueFile = (f: string) => {
    const refused: unknown[] = [];
    for (const named of [oldId, specId, id])
      try {
        return parseCatalogue(read(f), named, f);
      } catch (e) {
        refused.push(e);
      }
    throw refused[0];
  };
  const rename = (holder?: DirLockOwner) =>
    renamingRecords(dir, target, () => {
      const record = fs.existsSync(recordFile) ? (JSON.parse(read(recordFile)) as ProductionRecord) : undefined;
      const elsewhere = record && runsInProgress(record, holder)[0];
      if (elsewhere)
        throw new Error(
          `cannot rename ${oldId}: a run is in progress in another output directory (${elsewhere.runId}, pid ${elsewhere.runner!.pid} on ${elsewhere.runner!.host}, since ${elsewhere.runner!.since}): wait for it to end, or cancel it with the FAE_OUTPUT_DIR it was started with (fae cancel ${oldId})`,
        );
      const catalogues = cataloguesOf(dir, outputDir).map((f) => ({ f, catalogue: readCatalogueFile(f) }));
      for (const { f, catalogue } of catalogues)
        if (catalogue.entries.length && catalogue.project !== id)
          throw new Error(
            `cannot rename ${oldId}: its catalogue (${path.relative(paths.root, f)}) has ${catalogue.entries.length} version(s) (${catalogue.entries.map((e) => versionTag(e.version)).join(', ')}), whose ids, paths and directories name ${catalogue.project}; retitle it without --rename (the id stays, the title changes)`,
          );
      return allOrNothing((done) => {
        const write = (f: string, text: string) => {
          const was = fs.existsSync(f) ? fs.readFileSync(f) : undefined;
          writeRecord(f, text);
          done(() => (was ? writeRecord(f, was) : fs.rmSync(f)));
        };
        const move = (from: string, to: string) => {
          fs.renameSync(from, to);
          done(() => fs.renameSync(to, from));
          return `${path.relative(paths.root, from)} → ${path.relative(paths.root, to)}`;
        };
        // the record, and a catalogue without versions (a number reserved for one that was never registered), name the id
        if (record) write(recordFile, serialiseRecord({ ...record, project: id }));
        for (const { f, catalogue } of catalogues) if (catalogue.project !== id) write(f, serialiseRecord({ ...catalogue, project: id }));
        for (const [name, text] of spec) write(path.join(dir, name), text);
        const output = hasOutput ? [move(outOld, outNew)] : [];
        return [move(dir, target), ...output];
      });
    });
  if (!hasOutput && !outputMoved) return rename(); // no output directory here: no run holds a lock in it
  const r = tryDirLockSync(outputDir, rename, { role: 'cli', movedTo: outNew });
  if (!r.taken)
    throw new Error(
      `cannot rename ${oldId}: a run is in progress (${r.holder ? `pid ${r.holder.pid} on ${r.holder.host}, since ${r.holder.since}` : 'an unreadable run lock'}): wait for it to end, or cancel it (fae cancel ${oldId})`,
    );
  return r.value;
}

/**
 * Apply a retitle to projects/<id> (and output/<id> when renaming: renameProduction). Refuses to overwrite an existing
 * project. With no change to the spec it writes no file (a directory not named after the spec's id still moves to that
 * name).
 */
export function retitleProject(oldId: string, title: string, opts: { rename: boolean; projectsRoot?: string; outputRoot?: string; series?: SeriesConfig }): RetitleResult {
  const projectsRoot = opts.projectsRoot ?? paths.projects;
  const outputRoot = opts.outputRoot ?? paths.output;
  const series = opts.series ?? loadSeriesConfig();
  const dir = path.join(projectsRoot, oldId);
  const specFile = path.join(dir, 'project.json');
  if (!fs.existsSync(specFile)) throw new Error(`project not found: ${specFile}`);
  const raw = JSON.parse(fs.readFileSync(specFile, 'utf8')) as RawSpec;
  const r = retitleRaw(raw, title, series, opts);
  const spec = parseProductionSpec(r.raw); // the result must still be a valid spec before anything is written
  // nothing changed: leave the files as they are (a rewrite would reformat project.json, `1.0` to `1`, in a tracked tree)
  const files: Array<[name: string, text: string]> = r.changes.length
    ? [
        ['script.md', renderScript(spec)],
        ['project.json', JSON.stringify(r.raw, null, 2) + '\n'],
      ]
    : [];
  if (r.id !== oldId) return { oldId, id: r.id, changes: r.changes, moved: renameProduction(oldId, raw.id, r.id, files, projectsRoot, outputRoot) };
  for (const [name, text] of files) fs.writeFileSync(path.join(dir, name), text);
  return { oldId, id: r.id, changes: r.changes, moved: [] };
}

/** The repository's tracked spec trees (this checkout's projects/ and testbeds/; other trees in tests). */
export interface SpecTrees {
  projects: string;
  testbeds: string;
}

/**
 * What to do after `retitle --rename` moved a project in `projectsRoot` (FAE_PROJECTS_DIR; undefined: the repository's
 * projects/). A tracked tree is committed with git; a scratch tree has nothing to commit in the repository. Trees are
 * compared by real path, so a FAE_PROJECTS_DIR that reaches projects/ or testbeds/ through a link still gets the git step.
 */
export function retitleMoveNote(projectsRoot: string | undefined, trees: SpecTrees = paths): string {
  const real = (dir: string) => {
    try {
      return fs.realpathSync.native(dir);
    } catch {
      return path.resolve(dir);
    }
  };
  const tree = projectsRoot ?? trees.projects;
  const tracked = (['projects', 'testbeds'] as const).find((k) => real(trees[k]) === real(tree));
  return tracked
    ? `Commit the directory move with git (git add -A ${tracked}/). History entries keep their old paths.`
    : `The directory moved in the scratch projects tree ${tree} (FAE_PROJECTS_DIR), not in the repository's projects/: nothing there needs committing. History entries keep their old paths.`;
}
