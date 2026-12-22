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
import { tryDirLockSync } from './dir-lock.js';
import { renamingRecords, serialiseRecord, writeRecord } from './production.js';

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
const cataloguesOf = (dir: string, outputDir: string) => [path.join(dir, 'catalogue.json'), path.join(outputDir, 'catalogue.local.json')].filter((f) => fs.existsSync(f));

/**
 * Move the production `oldId` to the id `id`: projects/<id>, its output directory and the id in its records, holding the
 * run lock of the output directory (taken at once: a run in progress refuses the rename) and the record lock. Refused,
 * with nothing moved, once the catalogue has a version: entries are immutable, and their ids, paths and version
 * directories (and the deliveries made of them) name the old id. Returns what was moved.
 */
function renameProduction(oldId: string, id: string, projectsRoot: string, outputRoot: string): string[] {
  const [dir, target] = [oldId, id].map((x) => path.join(projectsRoot, x));
  const [outOld, outNew] = [oldId, id].map((x) => path.join(outputRoot, x));
  for (const f of [target, outNew]) if (fs.existsSync(f)) throw new Error(`cannot rename: ${f} already exists`);
  const hasOutput = fs.existsSync(outOld);
  const rename = () =>
    renamingRecords(dir, target, () => {
      const catalogues = cataloguesOf(dir, outOld).map((f) => ({ f, catalogue: parseCatalogue(fs.readFileSync(f, 'utf8'), oldId, f) }));
      for (const { f, catalogue } of catalogues)
        if (catalogue.entries.length)
          throw new Error(
            `cannot rename ${oldId}: its catalogue (${path.relative(paths.root, f)}) has ${catalogue.entries.length} version(s) (${catalogue.entries.map((e) => versionTag(e.version)).join(', ')}), whose ids, paths and directories name ${oldId}; retitle it without --rename (the id stays, the title changes)`,
          );
      const moved: string[] = [];
      const move = (from: string, to: string) => {
        fs.renameSync(from, to);
        moved.push(`${path.relative(paths.root, from)} → ${path.relative(paths.root, to)}`);
      };
      move(dir, target);
      if (hasOutput) move(outOld, outNew);
      // the record, and a catalogue without versions (a number reserved for one that was never registered), name the id
      for (const f of [path.join(target, 'production.json'), ...cataloguesOf(target, outNew)])
        if (fs.existsSync(f)) writeRecord(f, serialiseRecord({ ...JSON.parse(fs.readFileSync(f, 'utf8')), project: id }));
      return moved;
    });
  if (!hasOutput) return rename(); // no output directory: no run was ever made in it
  const r = tryDirLockSync(outOld, rename, { role: 'cli', movedTo: outNew });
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
  const moved = r.id !== oldId ? renameProduction(oldId, r.id, projectsRoot, outputRoot) : [];
  const target = path.join(projectsRoot, r.id);
  // nothing changed: leave the files as they are (a rewrite would reformat project.json, `1.0` to `1`, in a tracked tree)
  if (r.changes.length) {
    fs.writeFileSync(path.join(target, 'project.json'), JSON.stringify(r.raw, null, 2) + '\n');
    fs.writeFileSync(path.join(target, 'script.md'), renderScript(spec));
  }
  return { oldId, id: r.id, changes: r.changes, moved };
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
