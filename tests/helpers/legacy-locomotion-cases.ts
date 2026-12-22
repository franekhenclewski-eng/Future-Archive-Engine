/**
 * The legacy byte-exact cases (docs/FOOT_CONTACT.md, "Legacy locomotion"): ARCHIVE 001 S03 and S06, 002 S07 and
 * 003 S08 drawn by the runtime controller in legacy mode (contact model 1, procedural rig), sequential evaluation.
 * Recorded once at the Part VI head 14056d1 into tests/fixtures/locomotion/legacy-14056d1.json; the test recomputes
 * them on the current tree and compares the per-frame hashes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CharacterPlacement, ProductionSpec, Vec3 } from '../../src/core/schema.js';
import { characters } from '../../src/engines/character/characters.js';
import { evaluateLocomotion } from '../../src/engines/character/locomotion.js';
import { buildShot, rigState, stateHash } from './character-harness.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const LEGACY_CASES: Array<{ project: string; shot: string }> = [
  { project: 'archive-001-the-last-signal', shot: 'S03' },
  { project: 'archive-001-the-last-signal', shot: 'S06' },
  { project: 'archive-002-the-unsent-reply', shot: 'S07' },
  { project: 'archive-003-the-third-signature', shot: 'S08' },
];

/** The harness builds no props: fixed positions of the `@prop` targets these shots use (unit7 at its spec `at`). */
const TARGETS: Record<string, Vec3> = { '@unit7': [0, 1.12, -2.6], '@unit7.core': [0, 1.5, -2.6], '@unit7.plate': [0, 0.34, -2.1] };

export interface LegacyRecord {
  project: string;
  shot: string;
  fps: number;
  frames: number[];
  /** per frame: sha256 of the canonical JSON of every character's rigState */
  hashes: string[];
  /** two full frames for diagnosis */
  full: Array<{ frame: number; state: unknown }>;
}

export function recordLegacyCase(project: string, shotId: string): LegacyRecord {
  const spec = JSON.parse(fs.readFileSync(path.join(root, 'projects', project, 'project.json'), 'utf8')) as ProductionSpec;
  const shot = spec.shots.find((s) => s.id === shotId)!;
  const fps = spec.format.fps;
  const envId = shot.environment.template;
  const chars = shot.characters.map((c) => ({ character: characters[spec.cast.find((m) => m.id === c.cast)!.character], placement: c as CharacterPlacement }));
  const { rigs, step } = buildShot(chars, { envId, locomotion: 'legacy', fps, targets: TARGETS });
  const last = Math.round(shot.duration * fps);
  const frames = new Set<number>();
  for (let f = 0; f <= last; f += 3) frames.add(f);
  // walk start and arrival frames
  for (const c of shot.characters) {
    const def = characters[spec.cast.find((m) => m.id === c.cast)!.character];
    for (const w of c.actions.filter((a) => a.clip === 'walk')) {
      frames.add(Math.round(w.start * fps));
      for (let f = Math.round(w.start * fps); f <= last; f++)
        if (!evaluateLocomotion(envId, c as CharacterPlacement, f / fps, def.gait).walking && f / fps > w.start) {
          frames.add(f);
          break;
        }
    }
  }
  const order = [...frames].sort((a, b) => a - b);
  const hashes: string[] = [];
  const full: LegacyRecord['full'] = [];
  const keep = new Set([order[0], order[Math.floor(order.length / 2)]]);
  for (const f of order) {
    step(f / fps);
    const state = rigs.map(rigState);
    hashes.push(stateHash(state));
    if (keep.has(f)) full.push({ frame: f, state });
  }
  return { project, shot: shotId, fps, frames: order, hashes, full };
}
