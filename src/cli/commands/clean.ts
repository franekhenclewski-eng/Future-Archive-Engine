/**
 * `fae clean <id> [frames] [shots] [versions] [outbox] [--quality q] [--dry-run] [--yes] [--json]`: free disk space
 * under output/<id>/ without losing what a run, a review or a delivery still needs (src/pipeline/clean.ts;
 * docs/production/adr/ADR-043-resources-retention.md). Takes the project's run lock (a run in progress makes it fail,
 * naming the run). The temporary files of writers that have ended are always removed; each category adds its own.
 * Without a category it only shows what each would free (a dry run). An orphan version directory (`versions`) and an
 * outbox staging that no send records (`outbox`) are removed only with `--yes`.
 *
 * The categories are words after the id; `--shots`, `--versions`, `--outbox` and `--frames=all` say the same. A bare
 * `--frames` cannot be given: the argument parser reads `--frames` as an option with a value (`render --frames png`).
 */
import { QUALITY_ORDER, isQualityName } from '../../engines/render/index.js';
import { CLEAN_CATEGORIES, cleanProject, type CleanCategory, type CleanItem, type CleanResult } from '../../pipeline/clean.js';
import type { ParsedArgs } from '../args.js';
import { flag, opt, type CliCommand } from '../command.js';

const mb = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`);

const USAGE = 'fae clean <id> [frames] [shots] [versions] [outbox] [--quality q] [--dry-run] [--yes] [--json]';
const ASKABLE = ['frames', 'shots', 'versions', 'outbox'] as const;

/** The categories asked for: words after the id, or `--shots`/`--versions`/`--outbox`/`--frames=all`. Unknown words are refused. */
export function cleanCategories(words: readonly string[], args: ParsedArgs): Set<CleanCategory> {
  const out = new Set<CleanCategory>();
  for (const w of words) {
    if (!(ASKABLE as readonly string[]).includes(w)) throw new Error(`fae clean: unknown category "${w}" (${ASKABLE.join(', ')}); usage: ${USAGE}`);
    out.add(w as CleanCategory);
  }
  for (const c of ['shots', 'versions', 'outbox'] as const) if (flag(args, c)) out.add(c);
  const frames = opt(args, 'frames');
  if (frames !== undefined) {
    if (frames !== 'all') throw new Error(`fae clean: write frames (a word after the id) or --frames=all, not --frames=${frames}`);
    out.add('frames');
  }
  return out;
}

const ACTION: Record<NonNullable<CleanItem['action']>, string> = { remove: 'remove', release: 'release', prune: 'prune' };

/** The lines `fae clean` prints for a result. */
export function cleanLines(r: CleanResult, asked: ReadonlySet<CleanCategory>): string[] {
  const lines: string[] = [];
  const shown = CLEAN_CATEGORIES.filter((c) => c === 'temp' || asked.has(c));
  lines.push(`${r.project}: ${r.dryRun ? 'what fae clean would free (dry run: nothing is removed)' : 'cleaned'}`);
  for (const c of shown) {
    const removable = r.remove.filter((i) => i.category === c);
    const kept = r.keep.filter((i) => i.category === c);
    if (!removable.length && !kept.length) {
      lines.push(`  ${c}: nothing`);
      continue;
    }
    lines.push(`  ${c}: ${r.dryRun ? 'would free' : 'freed'} ${mb(r.freed[c])}`);
    for (const i of removable) {
      const done = r.removed.includes(i);
      const tag = i.confirm && !r.removed.includes(i) ? 'needs --yes' : r.dryRun ? `would ${ACTION[i.action ?? 'remove']}` : done ? ACTION[i.action ?? 'remove'] : 'not removed';
      lines.push(`    ${tag.padEnd(14)} ${i.rel}  ${mb(i.bytes)}  ${i.reason}`);
    }
    for (const i of kept) lines.push(`    ${'keep'.padEnd(14)} ${i.rel}  ${mb(i.bytes)}  ${i.reason}`);
  }
  for (const e of r.errors) lines.push(`  error: ${e.item.rel}: ${e.error}`);
  if (r.unconfirmed.length)
    lines.push(`  ${r.unconfirmed.length} unrecorded director${r.unconfirmed.length === 1 ? 'y' : 'ies'} (${mb(r.unconfirmed.reduce((n, i) => n + i.bytes, 0))}): removed only with --yes`);
  const total = CLEAN_CATEGORIES.reduce((n, c) => n + r.freed[c], 0);
  lines.push(`  total: ${r.dryRun ? 'would free' : 'freed'} ${mb(total)}`);
  return lines;
}

export const command: CliCommand = {
  name: 'clean',
  section: 'Production',
  usage: `  clean <id> [frames] [shots] [versions] [outbox]
        [--quality q] [--dry-run] [--yes] [--json]       free disk space: frames once their shot verifies, stale shot
                                                        files, old unpinned versions (5 per tier), confirmed outbox
                                                        staging (--yes for what no record names), temp files of
                                                        ended runs always`,
  async run(args) {
    const [id, ...words] = args.positional;
    if (!id) throw new Error(`usage: ${USAGE}`);
    const q = opt(args, 'quality');
    if (q !== undefined && !isQualityName(q)) throw new Error(`unknown quality "${q}" (${QUALITY_ORDER.join(', ')})`);
    const asked = cleanCategories(words, args);
    // without a category: a dry run of every category, so the first look never removes anything
    const none = asked.size === 0;
    const categories = none ? new Set<CleanCategory>(CLEAN_CATEGORIES) : asked;
    const r = await cleanProject(id, { categories, ...(q ? { quality: q } : {}), dryRun: none || flag(args, 'dry-run'), yes: flag(args, 'yes') });
    if (flag(args, 'json')) {
      console.log(JSON.stringify(r, null, 2));
      return;
    }
    for (const line of cleanLines(r, categories)) console.log(line);
    if (none) console.log(`  to remove, name the categories: npm run fae -- clean ${id} frames shots versions outbox (add --dry-run to look first)`);
  },
};
