import fs from 'node:fs';
import { outDir } from '../../core/paths.js';
import { tryDirLockSync } from '../../pipeline/dir-lock.js';
import { assertCommandAllowed, productionPhase } from '../../pipeline/lifecycle.js';
import { loadRecord, loadSpec, markInterruptedRuns, updateRecordsSync, type ProductionRecord } from '../../pipeline/production.js';
import { readCatalogueOrNone } from './status.js';
import { flag, operator, opt, type CliCommand } from '../command.js';

/**
 * Retire production `id` (or, with `undo`, bring it back): recorded in production.json under the record lock, while this
 * process holds the project's run lock (taken once, at once), so no run can start or be in progress meanwhile. Returns
 * the record's `retired` field as it is now.
 */
export function retire(id: string, o: { by: string; note?: string; undo?: boolean }): ProductionRecord['retired'] {
  loadSpec(id);
  const base = outDir(id).base;
  fs.mkdirSync(base, { recursive: true });
  const r = tryDirLockSync(
    base,
    () => {
      const record = loadRecord(id);
      markInterruptedRuns(record, undefined);
      assertCommandAllowed(productionPhase(record, undefined, undefined, readCatalogueOrNone(id)), 'retire', id);
      return updateRecordsSync(id, (rec) => {
        if (o.undo) {
          if (!rec.retired) throw new Error(`${id} is not retired`);
          delete rec.retired;
          return undefined;
        }
        if (rec.retired) throw new Error(`${id} is already retired (by ${rec.retired.by}, ${rec.retired.at}); undo it first: fae retire ${id} --undo`);
        rec.retired = { at: new Date().toISOString(), by: o.by, ...(o.note ? { note: o.note } : {}) };
        return structuredClone(rec.retired);
      });
    },
    { role: 'cli' },
  );
  if (!r.taken) {
    const h = r.holder;
    throw new Error(`${id}: a run is in progress (${h ? `pid ${h.pid} on ${h.host}, since ${h.since}` : 'an unreadable run lock'}): wait for it to end, or cancel it (fae cancel ${id})`);
  }
  return r.value;
}

export const command: CliCommand = {
  name: 'retire',
  section: 'Production',
  usage: `  retire <id> [--note "..."] [--undo]                   retire a production: produce, render and resume refuse it until
                                                        --undo (its records and files stay as they are)`,
  async run(args) {
    const id = args.positional[0];
    if (!id) throw new Error('usage: retire <id> [--note "..."] [--undo]');
    const undo = flag(args, 'undo');
    const retired = retire(id, { by: operator(), note: opt(args, 'note'), undo });
    console.log(undo ? `${id}: no longer retired` : `${id}: retired (${retired!.by}, ${retired!.at}); undo with: npm run fae -- retire ${id} --undo`);
  },
};
