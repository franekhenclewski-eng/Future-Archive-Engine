/**
 * Clothing and hair in productions (owner decision D7) and the look approval that gates them (decision D8, O4).
 * docs/character-system/PRODUCTION_APPEARANCE.md.
 *
 * A cast member that draws a generated body (`cast[].body`) may name an appearance (`cast[].appearance`): a JSON file
 * with the same fields as the appearance block of an e2e run (items from the catalogue, skin, eyes, colours,
 * equipment). It is never allowed in the protected productions (ARCHIVE 001–003).
 *
 * Every appearance a production names needs a look approval: a record in config/characters/look-approvals.json, made
 * by the owner after reviewing the character's sheets, for this exact character and appearance. The record holds a
 * key computed from both (`lookApprovalKey`), so any change that alters what the approved look is made of (the body or
 * head, an item, a colour, a preset, the generator or appearance version) needs a new approval. Nothing here writes
 * an approval: only the owner does.
 *
 * Drawing: the production renderers build their cast members in the sealed-suit costume (costume.py). Drawing the
 * fitted garments and hair in a production scene instead is the next integration step (STAGE3_DEPENDENCIES.md S3-9).
 * Until it exists, an approved appearance is refused with that reason rather than silently drawn as the suit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { featureFlag } from '../../core/engine.js';
import { hash16 } from '../../core/generation/artifact.js';
import { paths } from '../../core/paths.js';
import type { ProductionSpec } from '../../core/schema.js';
import { readCharacterSpec, readJsonFile } from './cast.js';
import * as cs from './system/index.js';
import { APPEARANCE_VERSION, appearanceIssues, type AppearanceSpec } from './system/appearance.js';
import { manifest } from './manifest.js';

export const LOOK_APPROVALS_FILE = 'config/characters/look-approvals.json';

/**
 * Whether the production renderers draw generated clothing and hair (S3-9). Changing it needs that integration. The
 * value is the character manifest's feature `production-appearance` (ADR-048), written there once.
 */
export const PRODUCTION_RENDERERS_DRAW_APPEARANCE = featureFlag(manifest, 'production-appearance');

const Approval = z.object({
  /** repo-relative character spec path */
  character: z.string().min(1),
  /** repo-relative appearance file path */
  appearance: z.string().min(1),
  /** lookApprovalKey(character, appearance) at the time of the review */
  key: z.string().regex(/^[0-9a-f]{16}$/),
  /** who approved: the owner */
  approvedBy: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** the sheets that were reviewed (repo-relative or output paths) */
  sheets: z.array(z.string()).default([]),
  note: z.string().optional(),
});
export type LookApproval = z.infer<typeof Approval>;

export const LookApprovals = z.object({
  schema: z.literal('0.1.0'),
  $comment: z.string().optional(),
  approvals: z.array(Approval),
});
export type LookApprovals = z.infer<typeof LookApprovals>;

export function loadLookApprovals(root = paths.root): LookApprovals {
  const file = path.join(root, LOOK_APPROVALS_FILE);
  if (!fs.existsSync(file)) return { schema: '0.1.0', approvals: [] };
  return LookApprovals.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

/** Read an appearance file (the appearance block of an e2e run, on its own). */
export function readAppearanceFile(file: string, root = paths.root): AppearanceSpec {
  const raw = readJsonFile(path.resolve(root, file)) as AppearanceSpec & { appearance?: AppearanceSpec };
  return raw.appearance ?? raw;
}

/**
 * The key an approval is recorded under: the character's identity fingerprint (id, body, head), the generator and
 * appearance versions, and everything the look is made of. Pure: computed from the files, before anything is built
 * (generation is deterministic, so equal inputs and versions build the reviewed result again).
 */
export function lookApprovalKey(characterSpec: unknown, appearance: AppearanceSpec): string {
  const spec = cs.parseCharacterSpec(characterSpec);
  const provider = cs.BODY_PROVIDERS[cs.bodyRequest(spec, { skeletalForm: cs.resolve(spec).body.skeletalForm }).provider]!;
  return hash16({
    identity: cs.fingerprints(spec).identity,
    generator: `${provider.id}@${provider.version}`,
    appearanceVersion: APPEARANCE_VERSION,
    look: {
      items: appearance.items,
      skin: appearance.skin ?? null,
      eyes: appearance.eyes ?? null,
      colours: appearance.colours ?? null,
      weightTransfer: appearance.weightTransfer ?? null,
      equipment: appearance.equipment ?? null,
      // opt-in face corrections: present only when set, so every approval recorded before them keeps its key
      ...(appearance.corrections ? { corrections: appearance.corrections } : {}),
      // wear is drawn (darker knees, elbows, seat, cuffs, hems, toes): present only above 0, so a clean look keeps its key
      ...(appearance.wear !== undefined && appearance.wear > 0 ? { wear: appearance.wear } : {}),
    },
  });
}

/** Why a production's cast appearances cannot be used (empty = they can). */
export function castAppearanceIssues(spec: ProductionSpec, protectedIds: readonly string[], approvals: LookApprovals = loadLookApprovals(), root = paths.root): string[] {
  const out: string[] = [];
  for (const m of spec.cast) {
    if (!m.appearance) continue;
    const at = `cast "${m.id}" appearance "${m.appearance}"`;
    if (protectedIds.includes(spec.id)) {
      out.push(`${at}: ${spec.id} is a protected production; its characters keep the costumes they were approved with`);
      continue;
    }
    if (!m.body) {
      out.push(`${at}: clothing and hair are fitted to a generated body; name one in cast[].body`);
      continue;
    }
    let appearance: AppearanceSpec;
    let key: string;
    try {
      appearance = readAppearanceFile(m.appearance, root);
      const issues = appearanceIssues(appearance);
      if (issues.length) {
        out.push(`${at}: ${issues.join('; ')}`);
        continue;
      }
      key = lookApprovalKey(readCharacterSpec(path.resolve(root, m.body)), appearance);
    } catch (e) {
      out.push(`${at}: ${(e as Error).message.split('\n')[0]}`);
      continue;
    }
    const approved = approvals.approvals.find((a) => a.character === m.body && a.appearance === m.appearance && a.key === key);
    if (!approved) {
      const stale = approvals.approvals.some((a) => a.character === m.body && a.appearance === m.appearance);
      out.push(
        `${at}: look not approved (decision D8): ${stale ? 'the approval on record was given for other inputs or versions' : 'no approval on record'}; ` +
          `the owner records one in ${LOOK_APPROVALS_FILE} with key ${key} after reviewing the sheets`,
      );
      continue;
    }
    if (!PRODUCTION_RENDERERS_DRAW_APPEARANCE)
      out.push(
        `${at}: approved (${approved.date}), but the production renderers do not draw generated clothing and hair yet (STAGE3_DEPENDENCIES.md S3-9); it is not replaced by the costume silently`,
      );
  }
  return out;
}
